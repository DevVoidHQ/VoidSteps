//! What a change to a step means, where the app's own tests do not already say.

mod common;
use chrono::{Local, TimeZone};
use common::*;
use serde_json::{json, Value};

const LONG: i64 = 3_600_000;

/// The history lines a change adds, without ids and times.
fn lines(db: &mut Db, name: &str, args: Value) -> Vec<Value> {
    let before = db.rows("activityEvents");
    db.call(name, args);
    let at = json!(db.now);
    let mut new: Vec<Value> = db
        .rows("activityEvents")
        .into_iter()
        .filter(|e| !before.contains(e))
        .collect();
    for e in &mut new {
        assert_eq!((&e["createdAt"], &e["updatedAt"]), (&at, &at));
        for k in ["_id", "stepId", "at", "createdAt", "updatedAt"] {
            e.as_object_mut().unwrap().remove(k);
        }
    }
    new.sort_by_key(Value::to_string);
    new
}

fn types(lines: &[Value]) -> Vec<&str> {
    lines.iter().map(|l| l["type"].as_str().unwrap()).collect()
}

#[test]
fn finishing_and_reopening_are_logged_once_each() {
    let mut db = Db::ready();
    let id = db.step("A");
    let arg = json!({ "id": id });
    assert_eq!(
        types(&lines(&mut db, "toggleStepCompletion", arg.clone())),
        ["completed"]
    );
    assert_eq!(
        types(&lines(&mut db, "toggleStepFailed", arg.clone())),
        ["failed", "uncompleted"]
    );
    assert_eq!(
        types(&lines(&mut db, "toggleStepFailed", arg.clone())),
        ["unfailed"]
    );
    let both = json!({ "id": id, "completed": false, "failed": false });
    assert!(lines(&mut db, "updateStep", both).is_empty());
}

#[test]
fn a_changed_field_keeps_its_old_and_new_value() {
    let mut db = Db::ready();
    let id = db.step("A");
    let due = db.now;
    let set = lines(&mut db, "updateStep", json!({ "id": id, "dueDate": due }));
    assert_eq!(
        set,
        [json!({ "type": "field_changed", "field": "dueDate", "oldValue": null, "newValue": due })]
    );
    let same = json!({ "id": id, "dueDate": due, "title": "A" });
    assert!(lines(&mut db, "updateStep", same).is_empty());
    let cleared = lines(&mut db, "updateStep", json!({ "id": id, "dueDate": null }));
    assert_eq!(
        (&cleared[0]["oldValue"], &cleared[0]["newValue"]),
        (&json!(due), &Value::Null)
    );
    let starred = lines(
        &mut db,
        "updateStep",
        json!({ "id": id, "prioritizedToday": true }),
    );
    assert_eq!(
        (&starred[0]["oldValue"], &starred[0]["newValue"]),
        (&json!(false), &json!(true))
    );
}

#[test]
fn long_and_private_text_is_not_copied_into_the_history() {
    let mut db = Db::ready();
    let id = db.step(&format!("{}{}", "x".repeat(80), "a".repeat(20)));
    let secret = lines(
        &mut db,
        "updateStep",
        json!({ "id": id, "description": "my secret" }),
    );
    assert_eq!(
        secret,
        [
            json!({ "type": "field_changed", "field": "description", "oldValue": null, "newValue": null })
        ]
    );
    // Only the part past the cut differs, which still counts as a change.
    let title = format!("{}{}", "x".repeat(80), "b".repeat(20));
    let renamed = lines(&mut db, "updateStep", json!({ "id": id, "title": title }));
    assert_eq!(
        renamed[0]["newValue"],
        format!("{}\u{2026}", "x".repeat(80))
    );
}

#[test]
fn order_and_timers_are_not_history() {
    let mut db = Db::ready();
    let id = db.step("A");
    for (name, args) in [
        ("reorderSteps", json!({ "stepIds": [id] })),
        ("startTimer", json!({ "id": id })),
        ("stopTimer", json!({ "id": id })),
    ] {
        db.now += LONG;
        assert!(lines(&mut db, name, args).is_empty(), "{name}");
    }
    let spent = db.row("steps", &id).unwrap()["totalTimeSpentMs"].as_i64();
    assert!(spent >= Some(LONG), "{spent:?}");
}

#[test]
fn archiving_a_path_is_logged_on_its_steps() {
    let mut db = Db::ready();
    let path = db.call("createPath", json!({ "title": "P" }))["_id"].clone();
    db.call("createStep", json!({ "title": "A", "pathId": path }));
    assert_eq!(
        types(&lines(&mut db, "archivePath", json!({ "id": path }))),
        ["archived"]
    );
    assert_eq!(
        types(&lines(&mut db, "unarchivePath", json!({ "id": path }))),
        ["unarchived"]
    );
}

fn at(day: u32, hour: u32, minute: u32) -> i64 {
    Local
        .with_ymd_and_hms(2026, 9, day, hour, minute, 0)
        .unwrap()
        .timestamp_millis()
}

/// Whether moving a starred step from 20 August to `due` keeps its star.
fn keeps_star(now: i64, turnover: i64, due: i64) -> bool {
    let mut db = Db::ready();
    db.now = now;
    db.call(
        "updateDaySettings",
        json!({ "dayTurnoverMinutes": turnover, "routineSpawnMinutes": turnover }),
    );
    let old = at(1, 12, 0) - 12 * DAY;
    let args = json!({ "title": "A", "prioritizedToday": true, "dueDate": old });
    let id = db.call("createStep", args)["_id"].clone();
    db.call("updateStep", json!({ "id": id, "dueDate": due }));
    db.row("steps", id.as_str().unwrap()).unwrap()["prioritizedToday"] == true
}

#[test]
fn only_a_due_date_after_today_takes_the_star() {
    let noon = at(2, 12, 0);
    for (due, keeps) in [
        (at(2, 0, 0), true),
        (at(2, 23, 59), true),
        (at(1, 23, 59), true),
        (at(3, 0, 0), false),
        (at(3, 23, 59), false),
    ] {
        assert_eq!(keeps_star(noon, 0, due), keeps, "{due}");
    }
    // At 01:00 with a day that ends at 03:00, it is still yesterday.
    assert!(!keeps_star(at(2, 1, 0), 180, at(2, 23, 59)));
    assert!(keeps_star(at(2, 1, 0), 180, at(2, 2, 0)));
}
