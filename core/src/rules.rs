//! What each change to a step, path, routine or reminder means.
//!
//! Arguments keep the shape the app has always sent: a missing field is left
//! alone and null clears it.

use crate::error::rule;
use crate::recurrence::{offset_minutes, Day, DAY};
use crate::store::Tx;
use crate::{Result, Row};
use rusqlite::params;
use serde_json::{json, Value};

pub const MAX_TITLE: usize = 200;
pub const MAX_DESCRIPTION: usize = 2000;
const MAX_DUE_OFFSET: i64 = 365;
/// Shorter sessions are accidental double taps.
const MIN_ENTRY: i64 = 5_000;
const ACTIVITY_DAYS: i64 = 365;

// --- Reading arguments ---

pub fn text<'a>(args: &'a Row, key: &str) -> Option<&'a str> {
    args.get(key).and_then(Value::as_str)
}
pub fn int(args: &Row, key: &str) -> Option<i64> {
    args.get(key)
        .and_then(|v| v.as_i64().or_else(|| v.as_f64().map(|n| n as i64)))
}
pub fn flag(args: &Row, key: &str) -> Option<bool> {
    args.get(key).and_then(Value::as_bool)
}
pub fn need<'a>(args: &'a Row, key: &str) -> Result<&'a str> {
    match text(args, key) {
        Some(v) if !v.is_empty() => Ok(v),
        _ => rule(format!("\"{key}\" is missing.")),
    }
}
fn need_int(args: &Row, key: &str) -> Result<i64> {
    int(args, key).map_or_else(|| rule(format!("\"{key}\" is missing.")), Ok)
}
fn is_on(row: &Row, key: &str) -> bool {
    flag(row, key).unwrap_or(false)
}
fn id(row: &Row) -> &str {
    text(row, "_id").unwrap_or_default()
}

/// Copy the given fields when present, null included.
fn take(args: &Row, patch: &mut Row, keys: &[&str]) {
    for k in keys {
        if let Some(v) = args.get(*k) {
            patch.insert((*k).into(), v.clone());
        }
    }
}
fn row(v: Value) -> Row {
    match v {
        Value::Object(o) => o,
        _ => Row::new(),
    }
}
fn new_id() -> String {
    format!("local_{}", uuid::Uuid::new_v4())
}

// --- Checks ---

/// Length as the app's inputs count it.
fn length(s: &str) -> usize {
    s.encode_utf16().count()
}
fn check_text(args: &Row) -> Result<()> {
    if text(args, "title").is_some_and(|t| length(t) > MAX_TITLE) {
        return rule(format!("Title must be {MAX_TITLE} characters or less"));
    }
    if text(args, "description").is_some_and(|t| length(t) > MAX_DESCRIPTION) {
        return rule(format!(
            "Description must be {MAX_DESCRIPTION} characters or less"
        ));
    }
    Ok(())
}
fn check_due_offset(args: &Row) -> Result<()> {
    match args.get("dueOffsetDays") {
        None | Some(Value::Null) => Ok(()),
        Some(v)
            if v.as_i64()
                .is_some_and(|n| (0..=MAX_DUE_OFFSET).contains(&n)) =>
        {
            Ok(())
        }
        _ => rule(format!(
            "Due offset must be a whole number from 0 to {MAX_DUE_OFFSET} days"
        )),
    }
}
fn find(tx: &Tx, table: &str, id: &str, name: &str) -> Result<Row> {
    tx.get(table, id)?
        .map_or_else(|| rule(format!("{name} not found")), Ok)
}

// --- Settings ---

/// Whether a due date moved past today takes the star. Absent means yes.
pub const POSTPONE: &str = "postponeDeprioritizes";

pub fn settings(tx: &Tx) -> Result<Option<Row>> {
    Ok(tx.query("userSettings", "ORDER BY id LIMIT 1", [])?.pop())
}

/// Day boundaries, always with the device's current offset.
pub fn day(tx: &Tx) -> Result<Day> {
    let row = settings(tx)?.unwrap_or_default();
    Ok(Day {
        offset_minutes: offset_minutes(tx.now),
        spawn_minutes: int(&row, "routineSpawnMinutes").unwrap_or(0),
        turnover_minutes: int(&row, "dayTurnoverMinutes").unwrap_or(0),
    })
}

pub fn save_settings(tx: &mut Tx, fields: Row) -> Result<()> {
    let existing = match settings(tx)? {
        Some(row) => row,
        None => row(json!({ "_id": new_id() })),
    };
    let mut patch = fields;
    patch.insert("updatedAt".into(), tx.now.into());
    tx.patch("userSettings", &existing, patch)?;
    Ok(())
}

pub fn update_day_settings(tx: &mut Tx, args: &Row) -> Result<Value> {
    let fields = row(json!({
        "dayTurnoverMinutes": need_int(args, "dayTurnoverMinutes")?,
        "routineSpawnMinutes": need_int(args, "routineSpawnMinutes")?,
        "utcOffsetMinutes": offset_minutes(tx.now),
    }));
    save_settings(tx, fields)?;
    let day = day(tx)?;
    for routine in tx.query("routines", "", [])? {
        let next = day.next_occurrence(&routine, tx.now);
        let patch = row(json!({ "nextOccurrence": next, "updatedAt": tx.now }));
        tx.patch("routines", &routine, patch)?;
    }
    Ok(Value::Null)
}

pub fn set_preference(tx: &mut Tx, args: &Row) -> Result<Value> {
    let Some(on) = flag(args, POSTPONE) else {
        return rule("\"postponeDeprioritizes\" is missing.");
    };
    save_settings(tx, row(json!({ POSTPONE: on })))?;
    Ok(Value::Null)
}

// --- Activity ---

/// Fields worth a line in a step's history. Order, timers and stamps are not.
const TRACKED: &[&str] = &[
    "title",
    "description",
    "dueDate",
    "startDate",
    "pathId",
    "prioritizedToday",
];
const MAX_LOGGED: usize = 80;

fn logged(v: Option<&Value>) -> Value {
    match v {
        Some(Value::String(s)) if length(s) > MAX_LOGGED => {
            let mut used = 0;
            let mut short: String = s
                .chars()
                .take_while(|c| {
                    used += c.len_utf16();
                    used <= MAX_LOGGED
                })
                .collect();
            short.push('\u{2026}');
            short.into()
        }
        Some(v) => v.clone(),
        None => Value::Null,
    }
}

/// Write the history lines a change to a step implies. Called only for changes
/// someone made, never for restored rows, or old changes would appear as new.
fn log_step(tx: &mut Tx, before: &Row, patch: &Row) -> Result<()> {
    let mut events: Vec<Row> = vec![];
    for (key, on, off) in [
        ("completed", "completed", "uncompleted"),
        ("failed", "failed", "unfailed"),
        ("archived", "archived", "unarchived"),
    ] {
        if let Some(now_on) = flag(patch, key) {
            if now_on != is_on(before, key) {
                events.push(row(json!({ "type": if now_on { on } else { off } })));
            }
        }
    }
    for key in TRACKED {
        let Some(after) = patch.get(*key) else {
            continue;
        };
        if before.get(*key).unwrap_or(&Value::Null) == after {
            continue;
        }
        // A description can be long, so only the fact is kept.
        let quiet = *key == "description";
        events.push(row(json!({
            "type": "field_changed",
            "field": key,
            "oldValue": if quiet { Value::Null } else { logged(before.get(*key)) },
            "newValue": if quiet { Value::Null } else { logged(Some(after)) },
        })));
    }
    for mut event in events {
        event.insert("_id".into(), new_id().into());
        event.insert("stepId".into(), id(before).into());
        if let Some(actor) = &tx.actor {
            event.insert("actor".into(), actor.as_str().into());
        }
        for k in ["at", "createdAt", "updatedAt"] {
            event.insert(k.into(), tx.now.into());
        }
        tx.put("activityEvents", event)?;
    }
    Ok(())
}

// --- Time ---

/// Record a finished session. Returns what was recorded: 0 for a blip, or for a
/// session that is already there.
fn add_entry(tx: &mut Tx, step: &Row, start: i64, end: i64, source: &str) -> Result<i64> {
    let duration = (end - start).max(0);
    if duration == 0 || (source == "timer" && duration < MIN_ENTRY) {
        return Ok(0);
    }
    let same = tx.query(
        "timeEntries",
        "WHERE \"stepId\" = ?1 AND start = ?2",
        params![id(step), start],
    )?;
    if !same.is_empty() {
        return Ok(0);
    }
    let entry = row(json!({
        "_id": new_id(),
        "stepId": id(step),
        // Kept here so the log can still name a step that was deleted.
        "stepTitle": step.get("title"),
        "start": start,
        "end": end,
        "durationMs": duration,
        "source": source,
        "stoppedBy": tx.actor,
        "createdAt": tx.now,
        "updatedAt": tx.now,
    }));
    tx.put("timeEntries", entry)?;
    Ok(duration)
}

fn total(step: &Row) -> i64 {
    int(step, "totalTimeSpentMs").unwrap_or(0)
}

/// End a running session. Returns the step as it is now stored.
fn end_timer(tx: &mut Tx, step: &Row, end: i64) -> Result<Row> {
    let Some(start) = int(step, "timerStartedAt").filter(|s| *s != 0) else {
        return Ok(step.clone());
    };
    let recorded = add_entry(tx, step, start, end, "timer")?;
    let patch = row(json!({
        "timerStartedAt": null,
        "totalTimeSpentMs": total(step) + recorded,
        "updatedAt": tx.now,
    }));
    tx.patch("steps", step, patch)
}

pub fn start_timer(tx: &mut Tx, args: &Row) -> Result<Value> {
    let step = find(tx, "steps", need(args, "id")?, "Step")?;
    let set = |row: &Row, key| flag(row, key) == Some(true);
    if set(args, "onlyIfOpen") && (set(&step, "completed") || set(&step, "failed")) {
        return rule("That step is finished. Open it again first.");
    }
    if int(&step, "timerStartedAt").is_none() {
        // Timers run side by side: starting one never stops another.
        let patch = row(json!({ "timerStartedAt": tx.now, "updatedAt": tx.now }));
        tx.patch("steps", &step, patch)?;
    }
    Ok(Value::Null)
}

pub fn stop_timer(tx: &mut Tx, args: &Row) -> Result<Value> {
    let step = find(tx, "steps", need(args, "id")?, "Step")?;
    end_timer(tx, &step, tx.now)?;
    Ok(Value::Null)
}

pub fn stop_timer_at(tx: &mut Tx, args: &Row) -> Result<Value> {
    let Some(step) = tx.get("steps", need(args, "id")?)? else {
        return Ok(Value::Null);
    };
    if let Some(start) = int(&step, "timerStartedAt") {
        let end = need_int(args, "end")?.max(start).min(tx.now);
        end_timer(tx, &step, end)?;
    }
    Ok(Value::Null)
}

pub fn discard_timer(tx: &mut Tx, args: &Row) -> Result<Value> {
    if let Some(step) = tx.get("steps", need(args, "id")?)? {
        if step.contains_key("timerStartedAt") {
            let patch = row(json!({
                "timerStartedAt": null,
                "totalTimeSpentMs": total(&step),
                "updatedAt": tx.now,
            }));
            tx.patch("steps", &step, patch)?;
        }
    }
    Ok(Value::Null)
}

fn times(args: &Row) -> Result<(i64, i64)> {
    let (start, end) = (need_int(args, "start")?, need_int(args, "end")?);
    if end <= start {
        return rule("End must be after start");
    }
    Ok((start, end))
}

/// Move a step's total by `delta`, after one of its entries changed.
fn shift_total(tx: &mut Tx, step_id: &str, delta: i64) -> Result<()> {
    if delta == 0 {
        return Ok(());
    }
    if let Some(step) = tx.get("steps", step_id)? {
        let new = (total(&step) + delta).max(0);
        let stored = if new == 0 { Value::Null } else { new.into() };
        let patch = row(json!({ "totalTimeSpentMs": stored, "updatedAt": tx.now }));
        tx.patch("steps", &step, patch)?;
    }
    Ok(())
}

pub fn add_time_entry(tx: &mut Tx, args: &Row) -> Result<Value> {
    let (start, end) = times(args)?;
    let step = find(tx, "steps", need(args, "stepId")?, "Step")?;
    let recorded = add_entry(tx, &step, start, end, "manual")?;
    shift_total(tx, id(&step), recorded)?;
    Ok(Value::Null)
}

pub fn update_time_entry(tx: &mut Tx, args: &Row) -> Result<Value> {
    let (start, end) = times(args)?;
    let entry = find(tx, "timeEntries", need(args, "id")?, "Time entry")?;
    let delta = (end - start) - int(&entry, "durationMs").unwrap_or(0);
    let patch = row(json!({
        "start": start, "end": end, "durationMs": end - start, "updatedAt": tx.now,
    }));
    tx.patch("timeEntries", &entry, patch)?;
    shift_total(tx, need(&entry, "stepId")?, delta)?;
    Ok(Value::Null)
}

pub fn delete_time_entry(tx: &mut Tx, args: &Row) -> Result<Value> {
    if let Some(entry) = tx.get("timeEntries", need(args, "id")?)? {
        tx.delete("timeEntries", id(&entry))?;
        let delta = -int(&entry, "durationMs").unwrap_or(0);
        shift_total(tx, need(&entry, "stepId")?, delta)?;
    }
    Ok(Value::Null)
}

// --- Steps ---

pub fn create_step(tx: &mut Tx, args: &Row) -> Result<Value> {
    check_text(args)?;
    need(args, "title")?;
    // New steps go on top of the open ones.
    let top: Option<f64> = tx.sql.query_row(
        "SELECT MIN(COALESCE(\"sortOrder\", \"createdAt\")) FROM steps WHERE completed = 0",
        [],
        |r| r.get(0),
    )?;
    let top = top.map_or(tx.now, |t| (t.floor() as i64).min(tx.now));
    let someday = is_on(args, "someday");

    let mut step = row(json!({
        "_id": new_id(),
        "completed": false,
        "failed": false,
        "prioritizedToday": !someday && is_on(args, "prioritizedToday"),
        "sortOrder": top - 1,
        "createdAt": tx.now,
        "updatedAt": tx.now,
    }));
    take(
        args,
        &mut step,
        &["title", "description", "pathId", "routineId"],
    );
    if someday {
        step.insert("someday".into(), true.into());
    } else {
        take(args, &mut step, &["dueDate", "startDate"]);
    }
    if let Some(actor) = &tx.actor {
        step.insert("createdBy".into(), actor.as_str().into());
    }
    step.retain(|_, v| !v.is_null());
    tx.put("steps", step.clone())?;
    Ok(Value::Object(step))
}

pub fn update_step(tx: &mut Tx, args: &Row) -> Result<Value> {
    check_text(args)?;
    let mut step = find(tx, "steps", need(args, "id")?, "Step")?;
    let before = step.clone();
    let mut patch = Row::new();
    take(
        args,
        &mut patch,
        &[
            "title",
            "description",
            "prioritizedToday",
            "dueDate",
            "startDate",
        ],
    );
    // Joined here rather than by the caller, so two writers both keep their text.
    if let Some(more) = text(args, "addToDescription") {
        let current = match patch.get("description") {
            Some(new) => new.as_str(),
            None => text(&before, "description"),
        };
        patch.insert("description".into(), join(current, more).into());
        check_text(&patch)?;
    }
    for k in ["title", "prioritizedToday"] {
        if patch.get(k).is_some_and(Value::is_null) {
            patch.shift_remove(k);
        }
    }
    if let Some(path) = args.get("pathId") {
        let clear = path.as_str() == Some("");
        patch.insert(
            "pathId".into(),
            if clear { Value::Null } else { path.clone() },
        );
    }

    let due = int(args, "dueDate");
    let star = flag(args, "prioritizedToday");

    // A due date moved past today means "not today", so the step also leaves
    // Today, unless the caller chose the star or the person turned this off.
    // The editor sends the date on every save, so only a new day counts.
    if let (Some(due), None) = (due, star) {
        let row = settings(tx)?.unwrap_or_default();
        if flag(&row, POSTPONE).unwrap_or(true) {
            let day = day(tx)?;
            let moved = int(&before, "dueDate").is_none_or(|old| day.start(old) != day.start(due));
            if moved && day.is_after_today(due, tx.now) {
                patch.insert("prioritizedToday".into(), false.into());
            }
        }
    }

    // Someday has no star and no dates. A star or a due date brings a step out.
    let someday = flag(args, "someday");
    if someday == Some(true) {
        patch.insert("someday".into(), true.into());
        patch.insert("prioritizedToday".into(), false.into());
        patch.insert("dueDate".into(), Value::Null);
        patch.insert("startDate".into(), Value::Null);
    } else if (someday == Some(false) || star == Some(true) || due.is_some())
        && (is_on(&before, "someday") || int(&before, "startDate").is_some_and(|d| d != 0))
    {
        patch.insert("someday".into(), Value::Null);
        patch.insert("startDate".into(), Value::Null);
    }

    if let Some(done) = flag(args, "completed") {
        patch.insert("completed".into(), done.into());
        if done && !is_on(&before, "completed") {
            patch.insert("completedAt".into(), tx.now.into());
            patch.insert("failed".into(), false.into());
            patch.insert("failedAt".into(), Value::Null);
        } else if !done && is_on(&before, "completed") {
            patch.insert("completedAt".into(), Value::Null);
        }
    }
    if let Some(failed) = flag(args, "failed") {
        patch.insert("failed".into(), failed.into());
        if failed && !is_on(&before, "failed") {
            patch.insert("failedAt".into(), tx.now.into());
        } else if !failed && is_on(&before, "failed") {
            patch.insert("failedAt".into(), Value::Null);
        }
    }

    // Finishing a step ends its session.
    if flag(&patch, "completed") == Some(true) {
        step = end_timer(tx, &step, tx.now)?;
    }
    log_step(tx, &before, &patch)?;
    patch.insert("updatedAt".into(), tx.now.into());
    tx.patch("steps", &step, patch)?;
    Ok(Value::Null)
}

/// Text added to a description, as its own paragraph.
fn join(current: Option<&str>, more: &str) -> String {
    match current {
        Some(d) if !d.is_empty() => format!("{d}\n\n{more}"),
        _ => more.to_owned(),
    }
}

/// Fold a would-be duplicate into an existing step. The existing step wins; the
/// typed values only fill what it has none of.
pub fn merge_into_step(tx: &mut Tx, args: &Row) -> Result<Value> {
    let step = find(tx, "steps", need(args, "id")?, "Step")?;
    let title = need(args, "title")?;
    let description = join(text(&step, "description"), title);
    let mut patch = row(json!({ "id": id(&step), "description": description }));
    if text(args, "pathId").is_some_and(|p| !p.is_empty()) && !step.contains_key("pathId") {
        take(args, &mut patch, &["pathId"]);
    }
    if int(args, "dueDate").is_some() && !step.contains_key("dueDate") {
        take(args, &mut patch, &["dueDate"]);
    }
    if is_on(args, "prioritizedToday") && !is_on(&step, "prioritizedToday") {
        patch.insert("prioritizedToday".into(), true.into());
    }
    update_step(tx, &patch)
}

pub fn delete_step(tx: &mut Tx, args: &Row) -> Result<Value> {
    if let Some(step) = tx.get("steps", need(args, "id")?)? {
        // A running session is real time, so it is recorded first. Entries and
        // history stay behind on purpose: the log shows them by title.
        end_timer(tx, &step, tx.now)?;
        tx.delete("steps", id(&step))?;
    }
    Ok(Value::Null)
}

pub fn toggle_done(tx: &mut Tx, args: &Row) -> Result<Value> {
    let step = find(tx, "steps", need(args, "id")?, "Step")?;
    let done = !is_on(&step, "completed");
    let patch = row(json!({
        "completed": done,
        "completedAt": done.then_some(tx.now),
        "failed": false,
        "failedAt": null,
    }));
    finish(tx, &step, patch, done)
}

pub fn toggle_failed(tx: &mut Tx, args: &Row) -> Result<Value> {
    let step = find(tx, "steps", need(args, "id")?, "Step")?;
    let failed = !is_on(&step, "failed");
    let patch = row(json!({
        "failed": failed,
        "failedAt": failed.then_some(tx.now),
        "completed": false,
        "completedAt": null,
    }));
    finish(tx, &step, patch, failed)
}

/// Make a step open, done or failed, whatever it is now. A caller that toggled
/// instead could undo what someone else did a moment before.
pub fn set_status(tx: &mut Tx, args: &Row) -> Result<Value> {
    let step = find(tx, "steps", need(args, "id")?, "Step")?;
    let (done, failed) = (is_on(&step, "completed"), is_on(&step, "failed"));
    match need(args, "status")? {
        "done" if !done => toggle_done(tx, args),
        "failed" if done || !failed => toggle_failed(tx, args),
        "open" if done => toggle_done(tx, args),
        "open" if failed => toggle_failed(tx, args),
        "done" | "failed" | "open" => Ok(Value::Null),
        other => rule(format!("\"{other}\" is not a status.")),
    }
}

fn finish(tx: &mut Tx, step: &Row, mut patch: Row, stop: bool) -> Result<Value> {
    let current = if stop {
        end_timer(tx, step, tx.now)?
    } else {
        step.clone()
    };
    log_step(tx, step, &patch)?;
    patch.insert("updatedAt".into(), tx.now.into());
    tx.patch("steps", &current, patch)?;
    Ok(Value::Null)
}

pub fn reorder_steps(tx: &mut Tx, args: &Row) -> Result<Value> {
    let ids = args
        .get("stepIds")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    for (i, step_id) in ids.iter().filter_map(Value::as_str).enumerate() {
        if let Some(step) = tx.get("steps", step_id)? {
            let patch = row(json!({ "sortOrder": i, "updatedAt": tx.now }));
            tx.patch("steps", &step, patch)?;
        }
    }
    Ok(Value::Null)
}

// --- Paths ---

pub fn create_path(tx: &mut Tx, args: &Row) -> Result<Value> {
    check_text(args)?;
    need(args, "title")?;
    let mut path = row(json!({ "_id": new_id(), "createdAt": tx.now, "updatedAt": tx.now }));
    take(args, &mut path, &["title", "description", "parentId"]);
    path.retain(|_, v| !v.is_null());
    tx.put("paths", path.clone())?;
    Ok(Value::Object(path))
}

pub fn update_path(tx: &mut Tx, args: &Row) -> Result<Value> {
    check_text(args)?;
    let path = find(tx, "paths", need(args, "id")?, "Path")?;
    let mut above = text(args, "parentId").map(str::to_owned);
    let mut seen = vec![];
    while let Some(current) = above {
        if current == id(&path) {
            return rule("Cannot set parent: would create circular reference");
        }
        if seen.contains(&current) {
            break;
        }
        above = tx
            .get("paths", &current)?
            .and_then(|p| text(&p, "parentId").map(str::to_owned));
        seen.push(current);
    }
    let mut patch = row(json!({ "updatedAt": tx.now }));
    take(args, &mut patch, &["title", "description", "parentId"]);
    tx.patch("paths", &path, patch)?;
    Ok(Value::Null)
}

/// Archive or bring back a path with everything under it, as one unit.
pub fn set_archived(tx: &mut Tx, args: &Row, archived: bool) -> Result<Value> {
    let mut ids = vec![need(args, "id")?.to_owned()];
    let mut next = 0;
    while next < ids.len() {
        for child in tx.query("paths", "WHERE \"parentId\" = ?1 ORDER BY id", [&ids[next]])? {
            let child = id(&child).to_owned();
            if !ids.contains(&child) {
                ids.push(child);
            }
        }
        next += 1;
    }
    let patch = row(json!({
        "archived": archived,
        "archivedAt": archived.then_some(tx.now),
        "updatedAt": tx.now,
    }));
    for path_id in &ids {
        if let Some(path) = tx.get("paths", path_id)? {
            tx.patch("paths", &path, patch.clone())?;
        }
        for step in tx.query("steps", "WHERE \"pathId\" = ?1 ORDER BY id", [path_id])? {
            if archived || is_on(&step, "archived") {
                log_step(tx, &step, &patch)?;
                tx.patch("steps", &step, patch.clone())?;
            }
        }
    }
    Ok(Value::Null)
}

/// Delete a path. Its steps move to another path or to none, and its child
/// paths move up to its parent.
pub fn delete_path(tx: &mut Tx, args: &Row) -> Result<Value> {
    let path = find(tx, "paths", need(args, "id")?, "Path")?;
    let to = text(args, "destinationPathId").filter(|d| !d.is_empty());
    for step in tx.query("steps", "WHERE \"pathId\" = ?1 ORDER BY id", [id(&path)])? {
        let mut patch = row(json!({ "pathId": to }));
        log_step(tx, &step, &patch)?;
        patch.insert("updatedAt".into(), tx.now.into());
        tx.patch("steps", &step, patch)?;
    }
    for child in tx.query("paths", "WHERE \"parentId\" = ?1 ORDER BY id", [id(&path)])? {
        let patch = row(json!({ "parentId": path.get("parentId"), "updatedAt": tx.now }));
        tx.patch("paths", &child, patch)?;
    }
    tx.delete("paths", id(&path))?;
    Ok(Value::Null)
}

// --- Routines ---

const SCHEDULE: &[&str] = &[
    "frequency",
    "daysOfWeek",
    "dayOfMonth",
    "month",
    "dayOfYear",
];
const ROUTINE: &[&str] = &[
    "title",
    "description",
    "pathId",
    "autoPrioritize",
    "dueOffsetDays",
];

pub fn create_routine(tx: &mut Tx, args: &Row) -> Result<Value> {
    check_text(args)?;
    check_due_offset(args)?;
    need(args, "title")?;
    let mut routine = row(json!({ "_id": new_id(), "createdAt": tx.now, "updatedAt": tx.now }));
    take(args, &mut routine, ROUTINE);
    take(args, &mut routine, SCHEDULE);
    routine.retain(|_, v| !v.is_null());
    let next = day(tx)?.next_occurrence(&routine, tx.now);
    routine.insert("nextOccurrence".into(), next.into());
    tx.put("routines", routine.clone())?;
    Ok(Value::Object(routine))
}

pub fn update_routine(tx: &mut Tx, args: &Row) -> Result<Value> {
    check_text(args)?;
    check_due_offset(args)?;
    let routine = find(tx, "routines", need(args, "id")?, "Routine")?;
    let mut patch = row(json!({ "updatedAt": tx.now }));
    take(args, &mut patch, ROUTINE);
    take(args, &mut patch, SCHEDULE);
    let updated = tx.patch("routines", &routine, patch)?;
    if SCHEDULE.iter().any(|k| args.contains_key(*k)) {
        let next = day(tx)?.next_occurrence(&updated, tx.now);
        tx.patch("routines", &updated, row(json!({ "nextOccurrence": next })))?;
    }
    Ok(Value::Null)
}

pub fn delete_row(tx: &mut Tx, args: &Row, table: &str) -> Result<Value> {
    tx.delete(table, need(args, "id")?)?;
    Ok(Value::Null)
}

/// Create today's step for each routine that is due and move its schedule on,
/// together, so two windows or an agent cannot both create it.
pub fn spawn_due(tx: &mut Tx) -> Result<Value> {
    let day = day(tx)?;
    let today = day.start(tx.now);
    let due = tx.query(
        "routines",
        "WHERE \"nextOccurrence\" <= ?1 ORDER BY \"nextOccurrence\", id",
        [tx.now],
    )?;
    for routine in due {
        let made = tx.query(
            "steps",
            "WHERE \"routineId\" = ?1 AND \"createdAt\" >= ?2 LIMIT 1",
            params![id(&routine), today],
        )?;
        if made.is_empty() {
            let mut step = row(json!({
                "_id": new_id(),
                "completed": false,
                "failed": false,
                "routineId": id(&routine),
                "prioritizedToday": is_on(&routine, "autoPrioritize"),
                "dueDate": int(&routine, "dueOffsetDays").and_then(|n| day.due_after(tx.now, n)),
                "sortOrder": tx.now,
                "createdAt": tx.now,
                "updatedAt": tx.now,
            }));
            take(&routine, &mut step, &["title", "description", "pathId"]);
            tx.put("steps", step)?;
        }
        // Also when today's step exists, or the routine stays due and repeats.
        let next = day.next_occurrence(&routine, tx.now);
        let patch = row(json!({ "nextOccurrence": next, "updatedAt": tx.now }));
        tx.patch("routines", &routine, patch)?;
    }
    Ok(Value::Null)
}

/// Star open steps that are due today.
pub fn star_due_today(tx: &mut Tx) -> Result<()> {
    let start = day(tx)?.start(tx.now);
    let steps = tx.query(
        "steps",
        "WHERE completed = 0 AND COALESCE(failed, 0) = 0 AND COALESCE(archived, 0) = 0
         AND \"prioritizedToday\" = 0 AND \"dueDate\" >= ?1 AND \"dueDate\" < ?2",
        params![start, start + DAY],
    )?;
    for step in steps {
        let patch = row(json!({ "prioritizedToday": true, "updatedAt": tx.now }));
        tx.patch("steps", &step, patch)?;
    }
    Ok(())
}

/// Drop history older than a year, and follow the device's time zone.
pub fn tidy(tx: &mut Tx) -> Result<()> {
    let cutoff = tx.now - ACTIVITY_DAYS * DAY;
    for event in tx.query("activityEvents", "WHERE at < ?1", [cutoff])? {
        tx.delete("activityEvents", id(&event))?;
    }
    // Deletes are kept: a device that was away for long must still learn them.
    tx.sql.execute(
        "DELETE FROM changes WHERE at < ?1 AND op = 'put' AND action_id IS NULL",
        [cutoff],
    )?;
    if let Some(row) = settings(tx)? {
        let offset = offset_minutes(tx.now);
        if int(&row, "utcOffsetMinutes") != Some(offset) {
            save_settings(tx, self::row(json!({ "utcOffsetMinutes": offset })))?;
        }
    }
    Ok(())
}

// --- Reminders ---

const REMINDER: &[&str] = &["title", "note", "recurrence", "date", "month", "day"];

pub fn create_reminder(tx: &mut Tx, args: &Row) -> Result<Value> {
    check_text(args)?;
    need(args, "title")?;
    let mut reminder = row(json!({ "_id": new_id(), "createdAt": tx.now, "updatedAt": tx.now }));
    take(args, &mut reminder, REMINDER);
    reminder.retain(|_, v| !v.is_null());
    tx.put("reminders", reminder.clone())?;
    Ok(Value::Object(reminder))
}

pub fn update_reminder(tx: &mut Tx, args: &Row) -> Result<Value> {
    check_text(args)?;
    let reminder = find(tx, "reminders", need(args, "id")?, "Reminder")?;
    let mut patch = row(json!({ "updatedAt": tx.now }));
    take(args, &mut patch, REMINDER);
    tx.patch("reminders", &reminder, patch)?;
    Ok(Value::Null)
}

// --- Erasing ---

/// Tables whose rows belong to a step.
pub const STEP_CHILDREN: [&str; 2] = ["timeEntries", "activityEvents"];
const ERASABLE: &[&str] = &[
    "steps",
    "paths",
    "routines",
    "reminders",
    "notebooks",
    "notes",
];

/// Erase whole kinds of data. Notebooks take their notes, steps take their time
/// and history, and paths take their steps only when `cascade` is set. Returns
/// what to erase from older copies too: whole `tables`, and single `steps`.
pub fn wipe(tx: &mut Tx, args: &Row) -> Result<Value> {
    let mut names: Vec<&str> = args
        .get("names")
        .and_then(Value::as_array)
        .map(|a| a.iter().filter_map(Value::as_str).collect())
        .unwrap_or_default();
    if let Some(bad) = names.iter().find(|n| !ERASABLE.contains(n)) {
        return rule(format!("\"{bad}\" cannot be erased."));
    }
    // Undo holds copies of rows, which would bring erased data back.
    crate::undo::forget_all(tx)?;
    if names.contains(&"notebooks") {
        names.push("notes");
    }
    let mut steps = vec![];
    if names.contains(&"steps") {
        // Also erases what steps deleted earlier left behind.
        names.extend(STEP_CHILDREN);
    } else if names.contains(&"paths") && is_on(args, "cascade") {
        for step in tx.query("steps", "WHERE \"pathId\" IS NOT NULL", [])? {
            tx.delete("steps", id(&step))?;
            for table in STEP_CHILDREN {
                for child in tx.query(table, "WHERE \"stepId\" = ?1", [id(&step)])? {
                    tx.delete(table, id(&child))?;
                }
            }
            steps.push(id(&step).to_owned());
        }
    }
    for name in &names {
        tx.clear(name)?;
    }
    Ok(json!({ "tables": names, "steps": steps }))
}
