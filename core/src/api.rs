//! Every call the app can make, by name.

use crate::error::rule;
use crate::rules::{self, need};
use crate::schema::{self, TABLES};
use crate::store::{meta, query, Access, Action, Caller, Store, Tx};
use crate::undo::{self, Direction};
use crate::{move_in, snapshot, Error, Result, Row};
use rusqlite::params;
use serde_json::{json, Map, Value};

const ACCESS: &str = "agent_access";
/// Named like a table, so a screen can follow it like one.
const AGENT_ACCESS: &str = "agentAccess";

/// The answer to a call, and the tables it changed.
pub struct Reply {
    pub value: Value,
    pub changed: Vec<&'static str>,
}

type Rule = fn(&mut Tx, &Row) -> Result<Value>;

/// Changes a person makes, each one entry in the undo history.
const UNDOABLE: &[(&str, &str, Rule)] = &[
    ("createStep", "Create step", rules::create_step),
    ("updateStep", "Edit step", rules::update_step),
    (
        "mergeIntoStep",
        "Merge duplicate step",
        rules::merge_into_step,
    ),
    ("deleteStep", "Delete step", rules::delete_step),
    ("toggleStepCompletion", "Complete step", rules::toggle_done),
    ("toggleStepFailed", "Mark step failed", rules::toggle_failed),
    ("reorderSteps", "Reorder steps", rules::reorder_steps),
    ("startTimer", "Start timer", rules::start_timer),
    ("stopTimer", "Stop timer", rules::stop_timer),
    ("stopTimerAt", "Stop timer", rules::stop_timer_at),
    ("discardTimer", "Discard timer", rules::discard_timer),
    ("addTimeEntry", "Add time block", rules::add_time_entry),
    (
        "updateTimeEntry",
        "Edit time block",
        rules::update_time_entry,
    ),
    (
        "deleteTimeEntry",
        "Delete time block",
        rules::delete_time_entry,
    ),
    ("createPath", "Create path", rules::create_path),
    ("updatePath", "Edit path", rules::update_path),
    ("archivePath", "Archive path", |tx, a| {
        rules::set_archived(tx, a, true)
    }),
    ("unarchivePath", "Unarchive path", |tx, a| {
        rules::set_archived(tx, a, false)
    }),
    ("deletePathWithMigration", "Delete path", rules::delete_path),
    ("createRoutine", "Create routine", rules::create_routine),
    ("updateRoutine", "Edit routine", rules::update_routine),
    ("deleteRoutine", "Delete routine", |tx, a| {
        rules::delete_row(tx, a, "routines")
    }),
    ("createReminder", "Create reminder", rules::create_reminder),
    ("updateReminder", "Edit reminder", rules::update_reminder),
    ("deleteReminder", "Delete reminder", |tx, a| {
        rules::delete_row(tx, a, "reminders")
    }),
    (
        "updateDaySettings",
        "Change day settings",
        rules::update_day_settings,
    ),
];

/// Changes that are not undone with the keyboard.
const PLAIN: &[(&str, Rule)] = &[
    ("setPreference", rules::set_preference),
    ("restoreSnapshot", |tx, a| {
        snapshot::restore(tx, a.get("snapshot").unwrap_or(&Value::Null))
    }),
    ("undo", |tx, _| undo::step(tx, Direction::Undo)),
    ("redo", |tx, _| undo::step(tx, Direction::Redo)),
    ("cancelGroup", |tx, a| {
        undo::cancel_group(tx, need(a, "group")?)
    }),
    ("clearUndoHistory", |tx, _| {
        undo::forget_all(tx).map(|()| Value::Null)
    }),
    ("spawnDueRoutines", |tx, _| rules::spawn_due(tx)),
    ("setAgentAccess", |tx, a| {
        let Some(access) = Access::parse(need(a, "access")?) else {
            return rule("Agent access is off, read or write.");
        };
        tx.set_meta(ACCESS, access.as_str())?;
        tx.touch(AGENT_ACCESS);
        Ok(Value::Null)
    }),
];

impl Store {
    pub fn call(&mut self, name: &str, args: &Row, caller: &Caller) -> Result<Reply> {
        // Another build may have upgraded the file while this one was open.
        self.check_version()?;
        match name {
            "status" => {
                return Ok(read(json!({
                    "ready": move_in::is_ready(self)?,
                    "agentAccess": self.agent_access()?.as_str(),
                    "path": self.path().to_string_lossy(),
                })))
            }
            "moveIn" => {
                return Ok(Reply {
                    value: move_in::run(self, caller, args)?,
                    changed: TABLES.iter().map(|t| t.name).collect(),
                })
            }
            _ if !move_in::is_ready(self)? => return Err(Error::NotReady),
            _ => {}
        }
        if let Some((_, label, run)) = UNDOABLE.iter().find(|(n, ..)| *n == name) {
            let action = Action {
                label: rules::text(args, "$label").unwrap_or(label).to_owned(),
                group: rules::text(args, "$group").map(str::to_owned),
            };
            return changed(self.write(caller, Some(action), |tx| run(tx, args))?);
        }
        if let Some((_, run)) = PLAIN.iter().find(|(n, _)| *n == name) {
            return changed(self.write(caller, None, |tx| run(tx, args))?);
        }
        if name == "wipe" {
            let reply = changed(self.write(caller, None, |tx| rules::wipe(tx, args))?)?;
            let tables: Vec<&str> = reply
                .value
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(Value::as_str)
                .collect();
            move_in::erase_from_backups(self.path(), &tables)?;
            return Ok(reply);
        }
        if name == "runMaintenance" {
            return changed(self.write(caller, None, |tx| {
                rules::spawn_due(tx)?;
                rules::star_due_today(tx)?;
                rules::tidy(tx)?;
                Ok(Value::Null)
            })?);
        }
        self.read_call(name, args, caller).map(read)
    }

    pub fn agent_access(&self) -> Result<Access> {
        Ok(meta(self.conn(), ACCESS)?
            .and_then(|a| Access::parse(&a))
            .unwrap_or(Access::Off))
    }

    fn read_call(&self, name: &str, args: &Row, caller: &Caller) -> Result<Value> {
        let conn = self.conn();
        Ok(match name {
            "rows" => {
                let t = schema::table(need(args, "table")?)?;
                json!(query(conn, t, "ORDER BY id", [])?)
            }
            // A step's time entries or history.
            "rowsOfStep" => {
                let t = schema::table(need(args, "table")?)?;
                if t.field("stepId").is_none() {
                    return rule(format!("\"{}\" does not belong to steps.", t.name));
                }
                json!(query(
                    conn,
                    t,
                    "WHERE \"stepId\" = ?1 ORDER BY id",
                    [need(args, "stepId")?]
                )?)
            }
            "entriesBetween" => {
                let bound = |k| rules::int(args, k).unwrap_or(0);
                json!(query(
                    conn,
                    schema::table("timeEntries")?,
                    "WHERE start < ?2 AND \"end\" > ?1 ORDER BY start, id",
                    params![bound("from"), bound("to")],
                )?)
            }
            "counts" => {
                let mut counts = Map::new();
                for t in TABLES {
                    let n: i64 =
                        conn.query_row(&format!("SELECT COUNT(*) FROM {}", t.sql), [], |r| {
                            r.get(0)
                        })?;
                    counts.insert(t.name.into(), n.into());
                }
                let filed: i64 = conn.query_row(
                    "SELECT COUNT(*) FROM steps WHERE \"pathId\" IS NOT NULL",
                    [],
                    |r| r.get(0),
                )?;
                counts.insert("stepsInPaths".into(), filed.into());
                Value::Object(counts)
            }
            "exportSnapshot" => snapshot::export(
                conn,
                rules::text(args, "source").unwrap_or("manual export"),
                caller.now(),
            )?,
            _ => return rule(format!("There is no call named \"{name}\".")),
        })
    }
}

fn read(value: Value) -> Reply {
    Reply {
        value,
        changed: vec![],
    }
}

fn changed((value, tables): (Value, std::collections::BTreeSet<&'static str>)) -> Result<Reply> {
    Ok(Reply {
        value,
        changed: tables.into_iter().collect(),
    })
}
