//! The one-time move of existing data into this database.
//!
//! The app reads its old in-browser store and hands everything over. A backup
//! is on disk before anything is stored, every row is read back and compared,
//! and it all happens in one transaction. The old store is never changed.

use crate::error::rule;
use crate::rules;
use crate::schema::TABLES;
use crate::store::{meta, Caller, Store};
use crate::{Error, Result, Row};
use serde_json::{json, Map, Value};
use std::fs::{self, File};
use std::io::Write;
use std::path::{Path, PathBuf};

pub const READY: &str = "ready";

pub fn is_ready(store: &Store) -> Result<bool> {
    Ok(meta(store.conn(), READY)?.is_some())
}

/// `args`: `snapshot` with every old row, `preferences` to carry over, and
/// `skipInvalid` once the person has agreed to leave unreadable rows behind.
pub fn run(store: &mut Store, caller: &Caller, args: &Row) -> Result<Value> {
    if is_ready(store)? {
        return Ok(json!({ "alreadyDone": true }));
    }
    let snapshot = args.get("snapshot").cloned().unwrap_or_default();
    let Some(data) = snapshot.get("data").and_then(Value::as_object) else {
        return rule("There was no data to move.");
    };
    let total: usize = data
        .values()
        .filter_map(Value::as_array)
        .map(Vec::len)
        .sum();
    let backup = match total {
        0 => None,
        _ => Some(write_backup(store.path(), &snapshot, caller.now())?),
    };

    let skip = rules::flag(args, "skipInvalid").unwrap_or(false);
    let preferences = args.get("preferences").and_then(Value::as_object).cloned();
    let (mut report, _) = store.write(caller, None, |tx| {
        if crate::store::meta(&tx.sql, READY)?.is_some() {
            return Ok(json!({ "alreadyDone": true }));
        }
        let mut problems = vec![];
        let mut counts = Map::new();
        for t in TABLES {
            tx.clear(t.name)?;
            let mut stored = 0;
            for value in data
                .get(t.name)
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
            {
                let row = value.as_object().cloned().unwrap_or_default();
                let row = t.normalize(row);
                let id = rules::text(&row, "_id").unwrap_or_default().to_owned();
                let problem = if id.is_empty() {
                    Some("_id")
                } else {
                    t.problem(&row, false)
                };
                if let Some(field) = problem {
                    problems.push(format!("{} \"{id}\" has an unreadable \"{field}\"", t.name));
                    continue;
                }
                tx.put(t.name, row.clone())?;
                if tx.get(t.name, &id)?.as_ref() != Some(&row) {
                    return rule(format!("{} \"{id}\" did not read back the same.", t.name));
                }
                stored += 1;
            }
            if tx.ids(t.name)?.len() != stored {
                return rule(format!("The number of {} did not match.", t.name));
            }
            counts.insert(t.name.into(), stored.into());
        }
        if !problems.is_empty() && !skip {
            return Err(Error::InvalidRows(problems));
        }
        if let Some(on) = preferences
            .as_ref()
            .and_then(|p| rules::flag(p, rules::POSTPONE))
        {
            let mut fields = Row::new();
            fields.insert(rules::POSTPONE.into(), on.into());
            rules::save_settings(tx, fields)?;
        }
        // The move is where this file's history starts.
        tx.sql.execute("DELETE FROM changes", [])?;
        tx.set_meta(READY, &tx.now.to_string())?;
        Ok(json!({ "counts": counts, "skipped": problems }))
    })?;
    if let (Some(path), Some(report)) = (backup, report.as_object_mut()) {
        report.insert("backup".into(), path.to_string_lossy().into());
    }
    Ok(report)
}

/// Take what was just erased out of the copies made before the move too. Erasing
/// data must not leave it in a file the person has forgotten about.
pub fn erase_from_backups(database: &Path, erased: &Value) -> Result<()> {
    let list = |key: &str| -> Vec<&str> {
        let all = erased[key].as_array().into_iter().flatten();
        all.filter_map(Value::as_str).collect()
    };
    let (tables, steps) = (list("tables"), list("steps"));
    let Ok(files) = fs::read_dir(backups_dir(database)) else {
        return Ok(());
    };
    for file in files {
        let path = file?.path();
        let backup = match path.extension() {
            Some(e) if e == "json" => serde_json::from_slice::<Value>(&fs::read(&path)?).ok(),
            // Left by a write that never finished.
            Some(e) if e == "partial" => None,
            _ => continue,
        };
        let mut left = 0;
        let backup = backup.map(|mut backup| {
            for (table, rows) in backup["data"].as_object_mut().into_iter().flatten() {
                let Some(rows) = rows.as_array_mut() else {
                    continue;
                };
                if tables.contains(&table.as_str()) {
                    rows.clear();
                }
                let owner = match table.as_str() {
                    "steps" => "_id",
                    t if rules::STEP_CHILDREN.contains(&t) => "stepId",
                    _ => "",
                };
                rows.retain(|r| !r[owner].as_str().is_some_and(|id| steps.contains(&id)));
                left += rows.len();
            }
            backup
        });
        match backup {
            Some(backup) if left > 0 => {
                // Written beside it and swapped in, so a crash cannot lose it.
                let partial = path.with_extension("partial");
                write_private(&partial, backup.to_string().as_bytes())?;
                fs::rename(&partial, &path)?;
            }
            _ => fs::remove_file(&path)?,
        }
    }
    Ok(())
}

fn backups_dir(database: &Path) -> PathBuf {
    database
        .parent()
        .unwrap_or_else(|| Path::new("."))
        .join("backups")
}

fn write_private(path: &Path, bytes: &[u8]) -> Result<()> {
    let mut file = File::create(path)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(path, fs::Permissions::from_mode(0o600))?;
    }
    file.write_all(bytes)?;
    file.sync_all()?;
    Ok(())
}

/// Write the backup beside the database and make sure it reached the disk.
fn write_backup(database: &Path, snapshot: &Value, now: i64) -> Result<PathBuf> {
    let dir = backups_dir(database);
    fs::create_dir_all(&dir)?;
    let path = dir.join(format!("before-move-{now}.json"));
    let partial = dir.join(format!("before-move-{now}.partial"));
    let bytes = snapshot.to_string();
    write_private(&partial, bytes.as_bytes())?;
    if fs::read(&partial)? != bytes.as_bytes() {
        return rule("The backup could not be read back, so nothing was moved.");
    }
    fs::rename(&partial, &path)?;
    #[cfg(unix)]
    File::open(&dir)?.sync_all()?;
    Ok(path)
}
