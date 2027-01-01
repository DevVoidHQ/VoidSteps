//! When a day starts and when a routine comes next.
//!
//! `app/lib/recurrence.ts` holds the same rules for what the calendar draws.
//! Both are tested against `core/tests/recurrence-cases.json`; a change to one
//! needs the other and a new case.
//!
//! The maths runs on UTC calendar dates after shifting by the local offset in
//! force now, so a date across a clock change can be an hour off until the next
//! recompute, which happens every time the app opens.

use crate::Row;
use chrono::{Datelike, Days, Local, NaiveDate, NaiveTime, TimeZone, Timelike, Utc};
use serde_json::Value;

const MIN: i64 = 60_000;
pub const DAY: i64 = 86_400_000;

#[derive(Clone, Copy)]
pub struct Day {
    pub offset_minutes: i64,
    pub spawn_minutes: i64,
    pub turnover_minutes: i64,
}

/// The device's offset from UTC at an instant, east positive.
pub fn offset_minutes(now: i64) -> i64 {
    local(now).map_or(0, |d| i64::from(d.offset().local_minus_utc()) / 60)
}

fn local(at: i64) -> Option<chrono::DateTime<Local>> {
    Local.timestamp_millis_opt(at).single()
}

/// Midnight UTC of a date, where month and day may overflow as in JavaScript.
fn utc(year: i64, month0: i64, day: i64) -> NaiveDate {
    let year = year + month0.div_euclid(12);
    let first = NaiveDate::from_ymd_opt(year as i32, month0.rem_euclid(12) as u32 + 1, 1)
        .unwrap_or(NaiveDate::MAX);
    if day >= 1 {
        first.checked_add_days(Days::new(day as u64 - 1))
    } else {
        first.checked_sub_days(Days::new((1 - day) as u64))
    }
    .unwrap_or(first)
}

fn millis(d: NaiveDate) -> i64 {
    d.and_time(NaiveTime::MIN).and_utc().timestamp_millis()
}

impl Day {
    fn frame(&self, at: i64) -> NaiveDate {
        let shifted = at + (self.offset_minutes - self.turnover_minutes) * MIN;
        Utc.timestamp_millis_opt(shifted)
            .single()
            .map_or(NaiveDate::MIN, |d| d.date_naive())
    }

    /// The moment the day containing `at` began, by the person's own turnover.
    pub fn start(&self, at: i64) -> i64 {
        millis(self.frame(at)) - (self.offset_minutes - self.turnover_minutes) * MIN
    }

    pub fn is_after_today(&self, due: i64, now: i64) -> bool {
        self.start(due) > self.start(now)
    }

    fn occurrence(&self, d: NaiveDate) -> i64 {
        millis(d) + (self.spawn_minutes - self.offset_minutes) * MIN
    }

    pub fn next_occurrence(&self, routine: &Row, now: i64) -> i64 {
        let int = |k: &str| routine.get(k).and_then(Value::as_i64).filter(|n| *n != 0);
        let today = self.frame(now);
        let (y, m, d) = (
            i64::from(today.year()),
            i64::from(today.month0()),
            i64::from(today.day()),
        );
        let weekday = |d: NaiveDate| i64::from(d.weekday().num_days_from_sunday());

        match routine.get("frequency").and_then(Value::as_str) {
            Some("weekdays") => {
                let mut next = utc(y, m, d + 1);
                while matches!(weekday(next), 0 | 6) {
                    next = next.succ_opt().unwrap_or(next);
                }
                self.occurrence(next)
            }
            Some("weekly") => {
                let mut days: Vec<i64> = routine
                    .get("daysOfWeek")
                    .and_then(Value::as_array)
                    .map(|a| a.iter().filter_map(Value::as_i64).collect())
                    .unwrap_or_default();
                if days.is_empty() {
                    return self.occurrence(utc(y, m, d + 8));
                }
                days.sort_unstable();
                // Tomorrow counts: today has already been handled.
                let from = weekday(utc(y, m, d + 1));
                let ahead = match days.iter().find(|n| **n >= from) {
                    Some(next) => next - from,
                    None => 7 - from + days[0],
                };
                self.occurrence(utc(y, m, d + 1 + ahead))
            }
            Some("monthly") => {
                let day = int("dayOfMonth").unwrap_or(d);
                // The 31st falls on the last day of a shorter month.
                let at = |m: i64| {
                    let last = i64::from(utc(y, m + 1, 0).day());
                    self.occurrence(utc(y, m, day.min(last)))
                };
                let next = at(m);
                if next <= now {
                    at(m + 1)
                } else {
                    next
                }
            }
            Some("yearly") => {
                // 29 February falls on 1 March in other years.
                let at = |y| {
                    self.occurrence(utc(
                        y,
                        int("month").unwrap_or(1) - 1,
                        int("dayOfYear").unwrap_or(1),
                    ))
                };
                let next = at(y);
                if next <= now {
                    at(y + 1)
                } else {
                    next
                }
            }
            _ => self.occurrence(utc(y, m, d + 1)),
        }
    }

    /// When a step made by a routine is due: the end of today plus some days.
    /// Counted from now, so a late catch-up never arrives already overdue.
    pub fn due_after(&self, now: i64, days: i64) -> Option<i64> {
        let date = local(self.start(now))?.date_naive();
        end_of_day(date.checked_add_days(Days::new(days.max(0) as u64))?)
    }
}

/// The last millisecond of a date in the device's time zone.
pub fn end_of_day(date: NaiveDate) -> Option<i64> {
    let end = date.and_hms_milli_opt(23, 59, 59, 999)?;
    let at = match Local.from_local_datetime(&end).earliest() {
        Some(at) => at,
        // The clock jumps over this minute: use the one an hour earlier.
        None => Local.from_local_datetime(&end.with_hour(22)?).earliest()?,
    };
    Some(at.timestamp_millis())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn check(cases: &str) -> usize {
        let cases: Vec<Value> = serde_json::from_str(cases).unwrap();
        for c in &cases {
            let n = |k: &str| c["day"][k].as_i64().unwrap();
            let day = Day {
                offset_minutes: n("offset"),
                spawn_minutes: n("spawn"),
                turnover_minutes: n("turnover"),
            };
            let now = c["now"].as_i64().unwrap();
            let routine = c["routine"].as_object().unwrap();
            assert_eq!(
                Some(day.start(now)),
                c["start"].as_i64(),
                "start of day: {c}"
            );
            assert_eq!(
                Some(day.next_occurrence(routine, now)),
                c["next"].as_i64(),
                "next: {c}"
            );
        }
        cases.len()
    }

    #[test]
    fn agrees_with_the_calendar() {
        assert!(check(include_str!("../tests/recurrence-cases.json")) > 200);
    }

    /// For a longer run: `RECURRENCE_CASES=file cargo test -- --ignored`.
    #[test]
    #[ignore]
    fn agrees_with_the_calendar_on_a_given_file() {
        let path = std::env::var("RECURRENCE_CASES").unwrap();
        check(&std::fs::read_to_string(path).unwrap());
    }
}
