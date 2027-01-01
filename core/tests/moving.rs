//! The one-time move, and backups.

mod common;
use common::*;
use serde_json::{json, Value};
use std::fs;

fn old_data() -> Value {
    let t = json!({ "createdAt": 1, "updatedAt": 2 });
    let with = |mut v: Value| {
        v.as_object_mut().unwrap().extend(object(t.clone()));
        v
    };
    json!({ "format": "voidsteps-snapshot", "version": 1, "createdAt": 1, "data": {
        "steps": [
            with(json!({ "_id": "s1", "title": "Plan \u{1F680} \"it\"", "completed": false,
                "prioritizedToday": true, "pathId": "p1", "sortOrder": 1.5, "dueDate": 1790000000000i64 })),
            with(json!({ "_id": "s2", "title": "", "completed": true, "completedAt": 5,
                "prioritizedToday": false, "description": "a\nb", "oldField": { "kept": [1, null] } })),
        ],
        "paths": [with(json!({ "_id": "p1", "title": "Home" }))],
        "routines": [with(json!({ "_id": "r1", "title": "Weekly", "frequency": "weekly",
            "daysOfWeek": [1, 3], "nextOccurrence": 9 }))],
        "reminders": [with(json!({ "_id": "m1", "title": "Rent", "recurrence": "monthly", "day": 1 }))],
        "notebooks": [with(json!({ "_id": "b1", "title": "Book" }))],
        "notes": [with(json!({ "_id": "n1", "notebookId": "b1", "title": "N", "body": "[]" }))],
        "userSettings": [{ "_id": "u1", "theme": { "primary": "1 2% 3%" }, "dayTurnoverMinutes": 180,
            "updatedAt": 2 }],
        "timeEntries": [with(json!({ "_id": "t1", "stepId": "s1", "stepTitle": "Plan", "start": 10,
            "end": 20, "durationMs": 10, "source": "timer" }))],
        "activityEvents": [with(json!({ "_id": "a1", "stepId": "s1", "type": "field_changed",
            "field": "dueDate", "oldValue": null, "newValue": 5, "at": 3 }))],
    }})
}

fn backups(db: &Db) -> Vec<std::path::PathBuf> {
    fs::read_dir(db.dir.path().join("backups"))
        .map(|d| d.map(|e| e.unwrap().path()).collect())
        .unwrap_or_default()
}

#[test]
fn moves_every_row_unchanged_with_a_backup_first() {
    let mut db = Db::new();
    let old = old_data();
    let report = db.call("moveIn", json!({ "snapshot": old }));
    let moved = db.everything();
    for (table, rows) in old["data"].as_object().unwrap() {
        assert_eq!(&moved[table], rows, "{table}");
    }
    assert_eq!(report["counts"]["steps"], 2);
    let backup = backups(&db);
    assert_eq!(backup.len(), 1);
    assert_eq!(report["backup"], backup[0].to_str().unwrap());
    let written: Value = serde_json::from_slice(&fs::read(&backup[0]).unwrap()).unwrap();
    assert_eq!(written, old);
}

#[test]
fn the_backup_and_database_are_private_to_the_user() {
    use std::os::unix::fs::PermissionsExt;
    let mut db = Db::new();
    db.call("moveIn", json!({ "snapshot": old_data() }));
    for path in [db.path(), backups(&db)[0].clone()] {
        assert_eq!(
            fs::metadata(&path).unwrap().permissions().mode() & 0o777,
            0o600,
            "{path:?}"
        );
    }
}

#[test]
fn happens_once() {
    let mut db = Db::new();
    db.call("moveIn", json!({ "snapshot": old_data() }));
    db.call("deleteStep", json!({ "id": "s1" }));
    let again = db.call("moveIn", json!({ "snapshot": old_data() }));
    assert_eq!(again, json!({ "alreadyDone": true }));
    assert!(db.row("steps", "s1").is_none());
}

#[test]
fn a_new_user_needs_no_backup() {
    let mut db = Db::ready();
    assert!(backups(&db).is_empty());
    assert_eq!(db.call("status", json!({}))["ready"], true);
}

#[test]
fn nothing_works_before_the_move() {
    let mut db = Db::new();
    assert_eq!(db.call("status", json!({}))["ready"], false);
    let read = db.attempt("rows", json!({ "table": "steps" }));
    assert_eq!(read.unwrap_err().code(), "not_ready");
    let write = db.attempt("createStep", json!({ "title": "Lost" }));
    assert_eq!(write.unwrap_err().code(), "not_ready");
}

#[test]
fn an_unreadable_row_stops_the_move_until_the_person_agrees() {
    let mut db = Db::new();
    let mut old = old_data();
    old["data"]["steps"][1]["completed"] = json!("yes");
    let err = db
        .attempt("moveIn", json!({ "snapshot": old }))
        .unwrap_err();
    assert_eq!(err.code(), "invalid_rows");
    assert_eq!(
        err.to_json()["rows"],
        json!(["steps \"s2\" has an unreadable \"completed\""])
    );
    assert_eq!(db.call("status", json!({}))["ready"], false);
    let stored: i64 = db
        .sql()
        .query_row("SELECT COUNT(*) FROM steps", [], |r| r.get(0))
        .unwrap();
    assert_eq!(stored, 0);

    let report = db.call("moveIn", json!({ "snapshot": old, "skipInvalid": true }));
    assert_eq!(report["skipped"].as_array().unwrap().len(), 1);
    assert_eq!(report["counts"]["steps"], 1);
    // The row that was left behind is still in the backup.
    let text = fs::read_to_string(report["backup"].as_str().unwrap()).unwrap();
    assert!(text.contains("\"s2\""));
}

#[test]
fn a_backup_that_cannot_be_written_stops_the_move() {
    let mut db = Db::new();
    // A file where the folder should be.
    fs::write(db.dir.path().join("backups"), "in the way").unwrap();
    let err = db
        .attempt("moveIn", json!({ "snapshot": old_data() }))
        .unwrap_err();
    assert_eq!(err.code(), "storage");
    assert_eq!(db.call("status", json!({}))["ready"], false);
    fs::remove_file(db.dir.path().join("backups")).unwrap();
    db.call("moveIn", json!({ "snapshot": old_data() }));
    assert_eq!(db.rows("steps").len(), 2);
}

#[test]
fn a_database_error_halfway_leaves_nothing_moved() {
    let mut db = Db::new();
    let sql = db.sql();
    sql.execute_batch(
        "CREATE TRIGGER broken BEFORE INSERT ON activity_events
         BEGIN SELECT RAISE(ABORT, 'disk full'); END;",
    )
    .unwrap();
    assert!(db
        .attempt("moveIn", json!({ "snapshot": old_data() }))
        .is_err());
    let stored: i64 = sql
        .query_row("SELECT COUNT(*) FROM steps", [], |r| r.get(0))
        .unwrap();
    assert_eq!(stored, 0);
    assert_eq!(db.call("status", json!({}))["ready"], false);
    sql.execute_batch("DROP TRIGGER broken").unwrap();
    db.call("moveIn", json!({ "snapshot": old_data() }));
    assert_eq!(db.rows("activityEvents").len(), 1);
}

#[test]
fn a_row_that_does_not_read_back_the_same_stops_the_move() {
    let mut db = Db::new();
    db.sql()
        .execute_batch(
            "CREATE TRIGGER quiet AFTER INSERT ON steps
             BEGIN UPDATE steps SET title = 'wrong' WHERE id = NEW.id; END;",
        )
        .unwrap();
    let err = db
        .attempt("moveIn", json!({ "snapshot": old_data() }))
        .unwrap_err();
    assert!(err.to_string().contains("did not read back"), "{err}");
    assert_eq!(db.call("status", json!({}))["ready"], false);
}

#[test]
fn the_postpone_preference_comes_along() {
    for (stored, leaves_today) in [(true, true), (false, false)] {
        let mut db = Db::new();
        db.call(
            "moveIn",
            json!({
                "snapshot": old_data(), "preferences": { "postponeDeprioritizes": stored },
            }),
        );
        let next_week = db.now + 7 * DAY;
        db.call("updateStep", json!({ "id": "s1", "dueDate": next_week }));
        assert_eq!(
            db.row("steps", "s1").unwrap()["prioritizedToday"],
            !leaves_today
        );
    }
}

#[test]
fn a_backup_restores_exactly_and_a_bad_one_changes_nothing() {
    let mut db = Db::new();
    db.call("moveIn", json!({ "snapshot": old_data() }));
    let backup = db.call("exportSnapshot", json!({}));
    let before = db.everything();
    db.call("deleteStep", json!({ "id": "s1" }));
    db.step("Later");
    db.call("restoreSnapshot", json!({ "snapshot": backup }));
    assert_eq!(db.everything(), before);

    for (path, value, says) in [
        ("/version", json!(2), "newer version"),
        ("/format", json!("x"), "isn't a VoidSteps snapshot"),
        ("/data/steps/0/completed", json!(1), "\"completed\""),
        (
            "/data/routines/0/dueOffsetDays",
            json!(400),
            "\"dueOffsetDays\"",
        ),
        ("/data/timeEntries/0/durationMs", json!(11), "inconsistent"),
        ("/data/paths/0/parentId", json!("p1"), "circular"),
    ] {
        let mut bad = backup.clone();
        let (parent, key) = path.rsplit_once('/').unwrap();
        bad.pointer_mut(parent).unwrap()[key] = value;
        let err = db
            .attempt("restoreSnapshot", json!({ "snapshot": bad }))
            .unwrap_err();
        assert!(err.to_string().contains(says), "{path}: {err}");
        assert_eq!(db.everything(), before);
    }
}

#[test]
fn erasing_also_erases_from_the_copy_made_before_the_move() {
    let mut old = old_data();
    let mut unfiled = old["data"]["steps"][0].clone();
    unfiled["_id"] = json!("loose");
    unfiled.as_object_mut().unwrap().remove("pathId");
    old["data"]["steps"].as_array_mut().unwrap().push(unfiled);
    let ids = |v: &Value| -> Vec<String> {
        v.as_array()
            .unwrap()
            .iter()
            .map(|r| r["_id"].as_str().unwrap().into())
            .collect()
    };
    let copy =
        |db: &Db| -> Value { serde_json::from_slice(&fs::read(&backups(db)[0]).unwrap()).unwrap() };

    let mut db = Db::new();
    db.call("moveIn", json!({ "snapshot": old }));
    // Paths with their steps: only those steps go.
    db.call("wipe", json!({ "names": ["paths"], "cascade": true }));
    assert_eq!(ids(&copy(&db)["data"]["steps"]), ["s2", "loose"]);
    assert_eq!(copy(&db)["data"]["paths"], json!([]));
    assert_eq!(copy(&db)["data"]["timeEntries"], json!([]));
    assert_eq!(copy(&db)["data"]["notes"].as_array().unwrap().len(), 1);

    db.call("wipe", json!({ "names": ["steps"] }));
    assert_eq!(copy(&db)["data"]["steps"], json!([]));
    let all = json!([
        "steps",
        "paths",
        "routines",
        "reminders",
        "notebooks",
        "notes"
    ]);
    db.call("wipe", json!({ "names": all }));
    assert_eq!(
        copy(&db)["data"]["userSettings"].as_array().unwrap().len(),
        1
    );
}

#[test]
fn restoring_an_older_backup_keeps_the_postpone_setting() {
    let mut db = Db::new();
    db.call(
        "moveIn",
        json!({
            "snapshot": old_data(), "preferences": { "postponeDeprioritizes": false },
        }),
    );
    db.call("restoreSnapshot", json!({ "snapshot": old_data() }));
    assert_eq!(db.rows("userSettings")[0]["postponeDeprioritizes"], false);
    assert_eq!(db.rows("userSettings")[0]["dayTurnoverMinutes"], 180);
    // A backup that does carry it decides.
    let mut with = old_data();
    with["data"]["userSettings"][0]["postponeDeprioritizes"] = json!(true);
    db.call("restoreSnapshot", json!({ "snapshot": with }));
    assert_eq!(db.rows("userSettings")[0]["postponeDeprioritizes"], true);
}
