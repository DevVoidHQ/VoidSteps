//! Backups: the whole database as one JSON document, in and out.

use crate::error::rule;
use crate::rules::{self, text, POSTPONE};
use crate::schema::{Table, TABLES};
use crate::store::{query, Tx};
use crate::{Result, Row};
use rusqlite::Connection;
use serde_json::{json, Map, Value};
use std::collections::{HashMap, HashSet};

pub const FORMAT: &str = "voidsteps-snapshot";
pub const VERSION: i64 = 1;

pub fn export(conn: &Connection, source: &str, now: i64) -> Result<Value> {
    // One read transaction, so every table is from the same moment.
    let tx = conn.unchecked_transaction()?;
    let mut data = Map::new();
    for t in TABLES {
        let rows = query(&tx, t, "ORDER BY id", [])?;
        data.insert(t.name.into(), json!(rows));
    }
    Ok(json!({
        "format": FORMAT, "version": VERSION, "createdAt": now, "source": source, "data": data,
    }))
}

/// Check a backup without changing anything. Messages are shown as they are.
pub fn check(snapshot: &Value) -> Result<HashMap<&'static str, Vec<Row>>> {
    if snapshot.get("format").and_then(Value::as_str) != Some(FORMAT) {
        return rule("That file isn't a VoidSteps snapshot.");
    }
    let version = match snapshot.get("version").and_then(Value::as_i64) {
        Some(v) if v >= 1 => v,
        _ => return rule("That snapshot has no version and cannot be read."),
    };
    if version > VERSION {
        return rule(format!(
            "That snapshot was written by a newer version of VoidSteps (format {version}, this build reads {VERSION}). Update the app first."
        ));
    }
    let Some(data) = snapshot.get("data").and_then(Value::as_object) else {
        return rule("That snapshot has no data in it.");
    };
    let mut out = HashMap::new();
    for t in TABLES {
        let rows = match data.get(t.name) {
            // Written before this table existed.
            None => vec![],
            Some(Value::Array(rows)) => check_rows(t, rows)?,
            Some(_) => {
                return rule(format!(
                    "That snapshot's \"{}\" section is malformed.",
                    t.name
                ))
            }
        };
        out.insert(t.name, rows);
    }
    check_hierarchy(&out["paths"])?;
    Ok(out)
}

fn check_rows(t: &Table, rows: &[Value]) -> Result<Vec<Row>> {
    let mut ids = HashSet::new();
    let mut out = Vec::with_capacity(rows.len());
    for value in rows {
        let id = value.get("_id").and_then(Value::as_str).unwrap_or_default();
        let (Some(row), false) = (value.as_object(), id.is_empty()) else {
            return rule(format!(
                "That snapshot has a row in \"{}\" with no id.",
                t.name
            ));
        };
        if !ids.insert(id) {
            return rule(format!(
                "That snapshot has duplicate ids in \"{}\".",
                t.name
            ));
        }
        // Null means unset here, as it does everywhere else.
        let row = &t.normalize(row.clone());
        if let Some(field) = t.problem(row, true) {
            return rule(format!(
                "That snapshot has an invalid \"{field}\" in \"{}\".",
                t.name
            ));
        }
        if t.name == "timeEntries" {
            let n = |k: &str| row.get(k).and_then(Value::as_f64).unwrap_or(0.0);
            if n("end") < n("start") || n("durationMs") != n("end") - n("start") {
                return rule("That snapshot has an inconsistent time entry.");
            }
        }
        out.push(row.clone());
    }
    Ok(out)
}

fn check_hierarchy(paths: &[Row]) -> Result<()> {
    let parents: HashMap<&str, Option<&str>> = paths
        .iter()
        .map(|p| (text(p, "_id").unwrap_or_default(), text(p, "parentId")))
        .collect();
    let mut checked = HashSet::new();
    for start in parents.keys() {
        let mut chain = HashSet::new();
        let mut current = Some(*start);
        while let Some(id) = current.filter(|id| !checked.contains(id)) {
            if !chain.insert(id) {
                return rule("That snapshot has a circular path hierarchy.");
            }
            current = parents.get(id).copied().flatten();
        }
        checked.extend(chain);
    }
    Ok(())
}

/// Replace everything with a backup. Total, not a merge.
pub fn restore(tx: &mut Tx, snapshot: &Value) -> Result<Value> {
    let mut data = check(snapshot)?;
    // Undo describes the data being replaced.
    crate::undo::forget_all(tx)?;
    let postpone = rules::settings(tx)?.and_then(|s| rules::flag(&s, POSTPONE));
    let mut counts = Map::new();
    for t in TABLES {
        let rows = data.remove(t.name).unwrap_or_default();
        counts.insert(t.name.into(), rows.len().into());
        let keep: HashSet<&str> = rows.iter().filter_map(|r| text(r, "_id")).collect();
        for id in tx.ids(t.name)? {
            if !keep.contains(id.as_str()) {
                tx.delete(t.name, &id)?;
            }
        }
        for row in rows {
            tx.put(t.name, row)?;
        }
    }
    // Backups made before this setting was stored here do not carry it, and a
    // file that does not mention it must not change it.
    let silent = !rules::settings(tx)?.is_some_and(|s| s.contains_key(POSTPONE));
    if let (Some(on), true) = (postpone, silent) {
        let mut fields = Row::new();
        fields.insert(POSTPONE.into(), on.into());
        rules::save_settings(tx, fields)?;
    }
    Ok(Value::Object(counts))
}
