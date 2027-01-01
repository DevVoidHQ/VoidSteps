//! Undo, redo, and the record of every change.

mod common;
use common::*;
use serde_json::{json, Value};
use voidsteps_core::Store;

#[test]
fn undo_and_redo_restore_every_row_an_action_touched() {
    let mut db = Db::ready();
    let id = db.step("Write");
    db.call("startTimer", json!({ "id": id }));
    db.now += 60_000;
    let before = db.everything();
    db.call("toggleStepCompletion", json!({ "id": id }));
    let after = db.everything();
    assert_eq!(db.rows("timeEntries").len(), 1);
    assert_eq!(db.rows("activityEvents").len(), 1);

    assert_eq!(
        db.call("undo", json!({})),
        json!({ "status": "done", "label": "Complete step" })
    );
    assert_eq!(db.everything(), before);
    assert_eq!(db.call("redo", json!({}))["status"], "done");
    assert_eq!(db.everything(), after);
}

#[test]
fn undo_history_survives_a_restart() {
    let mut db = Db::ready();
    db.step("Kept");
    let gone = db.step("Taken back");
    db.call("undo", json!({}));
    let mut db = db.reopen();
    assert_eq!(db.rows("steps").len(), 1);
    db.call("redo", json!({}));
    assert!(db.row("steps", &gone).is_some());
    db.call("undo", json!({}));
    db.call("undo", json!({}));
    assert!(db.rows("steps").is_empty());
    assert_eq!(db.call("undo", json!({})), json!({ "status": "empty" }));
}

#[test]
fn a_group_is_one_entry() {
    let mut db = Db::ready();
    let ids: Vec<String> = (0..3).map(|i| db.step(&format!("Step {i}"))).collect();
    let before = db.everything();
    for id in &ids {
        let args = json!({ "id": id, "$group": "g", "$label": "Complete 3 steps" });
        db.call("toggleStepCompletion", args);
    }
    let after = db.everything();
    assert_eq!(db.call("undo", json!({}))["label"], "Complete 3 steps");
    assert_eq!(db.everything(), before);
    db.call("redo", json!({}));
    assert_eq!(db.everything(), after);
}

#[test]
fn cancelling_a_group_takes_back_what_it_did_and_leaves_no_entry() {
    let mut db = Db::ready();
    let (a, b) = (db.step("A"), db.step("B"));
    let before = db.everything();
    db.call(
        "updateStep",
        json!({ "id": a, "title": "A2", "$group": "g" }),
    );
    db.call(
        "updateStep",
        json!({ "id": b, "title": "B2", "$group": "g" }),
    );
    assert_eq!(
        db.call("cancelGroup", json!({ "group": "g" }))["status"],
        "done"
    );
    assert_eq!(db.everything(), before);
    // The next undo is the step before the group.
    assert_eq!(db.call("undo", json!({}))["label"], "Create step");
}

#[test]
fn undo_refuses_when_a_row_changed_since_and_changes_nothing() {
    let mut db = Db::ready();
    let (a, b) = (db.step("A"), db.step("B"));
    db.call(
        "updateStep",
        json!({ "id": a, "title": "A2", "$group": "g" }),
    );
    db.call(
        "updateStep",
        json!({ "id": b, "title": "B2", "$group": "g" }),
    );
    // Background work, which has no entry of its own.
    let row = db.row("steps", &b).unwrap();
    let mut changed = object(row);
    changed.insert("title".into(), "Changed elsewhere".into());
    db.store
        .write(&Default::default(), None, |tx| tx.put("steps", changed))
        .unwrap();
    let before = db.everything();
    assert_eq!(db.call("undo", json!({}))["status"], "conflict");
    assert_eq!(db.everything(), before);
}

#[test]
fn a_new_change_ends_the_redo_branch() {
    let mut db = Db::ready();
    db.step("One");
    db.call("undo", json!({}));
    db.step("Two");
    assert_eq!(db.call("redo", json!({})), json!({ "status": "empty" }));
}

#[test]
fn a_change_that_alters_nothing_leaves_the_history_alone() {
    let mut db = Db::ready();
    let id = db.step("One");
    db.call("undo", json!({}));
    db.call("discardTimer", json!({ "id": id }));
    assert_eq!(db.call("redo", json!({}))["status"], "done");
}

#[test]
fn only_the_last_fifty_actions_can_be_undone() {
    let mut db = Db::ready();
    for i in 0..55 {
        db.step(&format!("Step {i}"));
    }
    let mut undone = 0;
    while db.call("undo", json!({}))["status"] == "done" {
        undone += 1;
    }
    assert_eq!(undone, 50);
    assert_eq!(db.rows("steps").len(), 5);
    // What can no longer be undone is still recorded.
    let recorded: i64 = db
        .sql()
        .query_row(
            "SELECT COUNT(DISTINCT row_id) FROM changes WHERE op = 'put'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(recorded, 55);
}

/// What, when and who, for every change after `seq`.
fn log(db: &Db, after: i64) -> Vec<(String, String, String, i64, Option<String>, Value)> {
    let sql = db.sql();
    let mut q = sql
        .prepare(
            "SELECT tbl, row_id, op, at, actor, fields FROM changes WHERE seq > ?1 ORDER BY seq",
        )
        .unwrap();
    let rows = q
        .query_map([after], |r| {
            let fields: String = r.get(5)?;
            let fields = serde_json::from_str(&fields).unwrap();
            Ok((
                r.get(0)?,
                r.get(1)?,
                r.get(2)?,
                r.get(3)?,
                r.get(4)?,
                fields,
            ))
        })
        .unwrap();
    rows.map(Result::unwrap).collect()
}

fn last(db: &Db) -> i64 {
    db.sql()
        .query_row("SELECT COALESCE(MAX(seq), 0) FROM changes", [], |r| {
            r.get(0)
        })
        .unwrap()
}

#[test]
fn every_change_is_recorded_with_what_when_and_who() {
    let mut db = Db::ready();
    let id = db.step("Write");
    let seq = last(&db);
    db.actor = Some("Claude Code".into());
    db.call("updateStep", json!({ "id": id, "title": "Write it" }));
    let at = db.now;
    let changes = log(&db, seq);
    let step = changes.iter().find(|c| c.0 == "steps").unwrap();
    assert_eq!(
        (step.1.as_str(), step.2.as_str(), step.3),
        (id.as_str(), "put", at)
    );
    assert_eq!(step.4.as_deref(), Some("Claude Code"));
    assert_eq!(step.5, json!(["title", "updatedAt"]));
    assert!(changes.iter().any(|c| c.0 == "activityEvents"));

    let seq = last(&db);
    db.actor = None;
    db.call("deleteStep", json!({ "id": id }));
    let changes = log(&db, seq);
    assert_eq!(changes.len(), 1);
    assert_eq!(
        (changes[0].1.as_str(), changes[0].2.as_str()),
        (id.as_str(), "delete")
    );
    assert_eq!(changes[0].4, None);
}

#[test]
fn undo_erase_and_restore_are_recorded_too() {
    let mut db = Db::ready();
    let id = db.step("One");
    let backup = db.call("exportSnapshot", json!({}));
    let seq = last(&db);
    db.call("undo", json!({}));
    assert_eq!(log(&db, seq)[0].2, "delete");
    let seq = last(&db);
    db.call("restoreSnapshot", json!({ "snapshot": backup }));
    assert_eq!(
        (log(&db, seq)[0].1.clone(), log(&db, seq)[0].2.clone()),
        (id, "put".into())
    );
    let seq = last(&db);
    db.call("wipe", json!({ "names": ["steps"] }));
    assert_eq!(log(&db, seq)[0].2, "delete");
}

#[test]
fn deletes_outlive_the_yearly_tidy() {
    let mut db = Db::ready();
    let id = db.step("One");
    db.call("deleteStep", json!({ "id": id }));
    db.call("clearUndoHistory", json!({}));
    db.now += 400 * DAY;
    db.call("runMaintenance", json!({}));
    let kept = log(&db, 0);
    assert!(kept.iter().any(|c| c.1 == id && c.2 == "delete"));
    assert!(!kept.iter().any(|c| c.1 == id && c.2 == "put"));
}

#[test]
fn erasing_leaves_no_copy_behind_in_the_history() {
    let mut db = Db::ready();
    db.step("My secret plan");
    db.call("wipe", json!({ "names": ["steps"] }));
    let copies: i64 = db
        .sql()
        .query_row(
            "SELECT COUNT(*) FROM changes WHERE before LIKE '%secret%' OR after LIKE '%secret%'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(copies, 0);
    assert_eq!(db.call("undo", json!({})), json!({ "status": "empty" }));
}

#[test]
fn another_process_is_noticed_and_own_writes_are_not() {
    let mut db = Db::ready();
    let mut other = Store::open(&db.path()).unwrap();
    db.step("Mine");
    assert!(db.store.outside_changes().unwrap().is_empty());
    let args = object(json!({ "title": "Theirs" }));
    other
        .call("createStep", &args, &Default::default())
        .unwrap();
    assert_eq!(db.store.outside_changes().unwrap(), ["steps"]);
    assert!(db.store.outside_changes().unwrap().is_empty());
}

#[test]
fn a_failure_halfway_stores_nothing() {
    let mut db = Db::ready();
    let id = db.step("One");
    db.call("startTimer", json!({ "id": id }));
    db.now += 60_000;
    // The disk refuses the last write of the action, after the time entry.
    db.sql()
        .execute_batch(
            "CREATE TRIGGER broken BEFORE INSERT ON activity_events
             BEGIN SELECT RAISE(ABORT, 'disk full'); END;",
        )
        .unwrap();
    let before = db.everything();
    let err = db
        .attempt("toggleStepCompletion", json!({ "id": id }))
        .unwrap_err();
    assert_eq!(err.code(), "storage");
    assert_eq!(db.everything(), before);
    assert_eq!(db.call("undo", json!({}))["label"], "Start timer");
}

#[test]
fn a_file_from_a_newer_build_is_refused_even_while_open() {
    let mut db = Db::ready();
    db.sql().pragma_update(None, "user_version", 99).unwrap();
    assert_eq!(
        db.attempt("rows", json!({ "table": "steps" }))
            .unwrap_err()
            .code(),
        "newer"
    );
    assert_eq!(Store::open(&db.path()).err().unwrap().code(), "newer");
}

#[test]
fn an_agents_change_inside_a_group_leaves_everything_possible_to_undo() {
    let mut db = Db::ready();
    let id = db.step("A");
    let before = db.everything();
    db.call(
        "updateStep",
        json!({ "id": id, "title": "A1", "$group": "g" }),
    );
    db.actor = Some("Bot".into());
    db.call("updateStep", json!({ "id": id, "description": "note" }));
    db.actor = None;
    db.call(
        "updateStep",
        json!({ "id": id, "title": "A2", "$group": "g" }),
    );
    for label in ["Edit step", "Bot: Edit step", "Edit step"] {
        assert_eq!(
            db.call("undo", json!({})),
            json!({ "status": "done", "label": label })
        );
    }
    assert_eq!(db.everything(), before);
}

#[test]
fn no_change_of_another_process_goes_unreported() {
    let mut db = Db::ready();
    let path = db.path();
    let rounds = 2_000;
    let writer = std::thread::spawn(move || {
        let mut other = Store::open(&path).unwrap();
        for i in 0..rounds {
            let name = if i % 2 == 0 {
                "createStep"
            } else {
                "createPath"
            };
            other
                .call(name, &object(json!({ "title": "x" })), &Default::default())
                .unwrap();
        }
    });
    // Each report must name every table changed since the one before it.
    let sql = db.sql();
    let mut seen = 0i64;
    loop {
        let finished = writer.is_finished();
        let reported = db.store.outside_changes().unwrap();
        let upto = db.store.reported_up_to();
        let mut q = sql
            .prepare_cached("SELECT DISTINCT tbl FROM changes WHERE seq > ?1 AND seq <= ?2")
            .unwrap();
        for table in q
            .query_map([seen, upto], |r| r.get::<_, String>(0))
            .unwrap()
        {
            let table = table.unwrap();
            assert!(
                reported.contains(&table),
                "{table} changed unreported after {seen}"
            );
        }
        seen = upto;
        if finished {
            break;
        }
    }
    assert_eq!(seen, last(&db));
    writer.join().unwrap();
}
