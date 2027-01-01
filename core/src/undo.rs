//! Undo and redo. One history for the person and for agents.
//!
//! An action keeps a copy of each row it touched, before and after, so undo
//! needs no logic of its own. It refuses when a row has changed since, rather
//! than overwrite something it knows nothing about.

use crate::store::{Action, Tx};
use crate::{Result, Row};
use rusqlite::{params, OptionalExtension};
use serde_json::{json, Value};

const MAX_ACTIONS: i64 = 50;

#[derive(Clone, Copy, PartialEq)]
pub enum Direction {
    Undo,
    Redo,
}

/// The history entry for a new change: a fresh one, or the latest when it
/// belongs to the same group. An entry with a newer one after it, an agent's
/// say, is closed: adding to it would leave neither possible to undo. Ends the redo branch and trims old entries.
pub fn begin(tx: &Tx, action: &Action) -> Result<i64> {
    drop_actions(tx, "undone = 1", [])?;
    if let Some(group) = &action.group {
        let open: Option<i64> = tx
            .sql
            .query_row(
                "SELECT id FROM actions WHERE group_id = ?1
                 AND id = (SELECT MAX(id) FROM actions)",
                [group],
                |r| r.get(0),
            )
            .optional()?;
        if let Some(id) = open {
            return Ok(id);
        }
    }
    let label = match &tx.actor {
        Some(actor) => format!("{actor}: {}", action.label),
        None => action.label.clone(),
    };
    tx.sql.execute(
        "INSERT INTO actions (at, actor, label, group_id) VALUES (?1, ?2, ?3, ?4)",
        params![tx.now, tx.actor, label, action.group],
    )?;
    let id = tx.sql.last_insert_rowid();
    drop_actions(
        tx,
        "id NOT IN (SELECT id FROM actions ORDER BY id DESC LIMIT ?1)",
        [MAX_ACTIONS],
    )?;
    Ok(id)
}

/// Forget actions but keep the record that their rows changed.
fn drop_actions(tx: &Tx, which: &str, params: impl rusqlite::Params) -> Result<()> {
    let ids: Vec<i64> = {
        let mut q = tx
            .sql
            .prepare_cached(&format!("SELECT id FROM actions WHERE {which}"))?;
        let ids = q.query_map(params, |r| r.get(0))?;
        ids.collect::<rusqlite::Result<_>>()?
    };
    for id in ids {
        tx.sql.execute(
            "UPDATE changes SET action_id = NULL, before = NULL, after = NULL WHERE action_id = ?1",
            [id],
        )?;
        tx.sql.execute("DELETE FROM actions WHERE id = ?1", [id])?;
    }
    Ok(())
}

pub fn forget_all(tx: &Tx) -> Result<()> {
    drop_actions(tx, "1", [])
}

pub fn step(tx: &mut Tx, direction: Direction) -> Result<Value> {
    let which = match direction {
        Direction::Undo => "undone = 0 ORDER BY id DESC",
        Direction::Redo => "undone = 1 ORDER BY id",
    };
    let Some((id, label)) = find(tx, which, [])? else {
        return Ok(json!({ "status": "empty" }));
    };
    if !swap(tx, id, direction)? {
        return Ok(json!({ "status": "conflict", "label": label }));
    }
    tx.sql.execute(
        "UPDATE actions SET undone = ?1 WHERE id = ?2",
        params![(direction == Direction::Undo) as i64, id],
    )?;
    Ok(json!({ "status": "done", "label": label }))
}

/// Take back what a group has done so far, when a later part of it failed.
pub fn cancel_group(tx: &mut Tx, group: &str) -> Result<Value> {
    let mut status = json!({ "status": "empty" });
    while let Some((id, label)) = find(tx, "group_id = ?1 ORDER BY id DESC", [group])? {
        if !swap(tx, id, Direction::Undo)? {
            return Ok(json!({ "status": "conflict", "label": label }));
        }
        drop_actions(tx, "id = ?1", [id])?;
        status = json!({ "status": "done", "label": label });
    }
    Ok(status)
}

fn find(tx: &Tx, which: &str, params: impl rusqlite::Params) -> Result<Option<(i64, String)>> {
    Ok(tx
        .sql
        .query_row(
            &format!("SELECT id, label FROM actions WHERE {which} LIMIT 1"),
            params,
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?)
}

/// Put every row back to one side of an action. False, and nothing changed, if
/// any row is not as the action left it.
fn swap(tx: &mut Tx, action: i64, direction: Direction) -> Result<bool> {
    type Change = (String, String, Option<String>, Option<String>);
    let changes: Vec<Change> = {
        let mut q = tx.sql.prepare_cached(
            "SELECT tbl, row_id, before, after FROM changes WHERE action_id = ?1 ORDER BY seq",
        )?;
        let rows = q.query_map([action], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))
        })?;
        rows.collect::<rusqlite::Result<_>>()?
    };
    let parse = |s: &Option<String>| s.as_ref().and_then(|s| serde_json::from_str::<Row>(s).ok());
    let mut targets = vec![];
    for (table, id, before, after) in &changes {
        let (from, to) = match direction {
            Direction::Undo => (after, before),
            Direction::Redo => (before, after),
        };
        if tx.get(table, id)? != parse(from) {
            return Ok(false);
        }
        targets.push((table, id, parse(to)));
    }
    for (table, id, to) in targets {
        match to {
            Some(row) => tx.put(table, row)?,
            None => tx.delete(table, id)?,
        }
    }
    Ok(true)
}
