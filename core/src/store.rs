//! The open database, and the one way to write to it.

use crate::schema::{self, Table};
use crate::{Error, Result, Row};
use rusqlite::{
    params, Connection, OpenFlags, OptionalExtension, Transaction, TransactionBehavior,
};
use serde_json::Value;
use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::time::Duration;

/// What agents may do. Stored in the database, read on every agent call.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Access {
    Off,
    Read,
    Write,
}

impl Access {
    pub fn as_str(self) -> &'static str {
        match self {
            Access::Off => "off",
            Access::Read => "read",
            Access::Write => "write",
        }
    }
    pub fn parse(s: &str) -> Option<Access> {
        [Access::Off, Access::Read, Access::Write]
            .into_iter()
            .find(|a| a.as_str() == s)
    }
}

/// Who is calling, and when.
#[derive(Clone, Default)]
pub struct Caller {
    /// An agent's name. None is the person, or the app itself.
    pub actor: Option<String>,
    /// Milliseconds since 1970. None reads the clock.
    pub now: Option<i64>,
}

impl Caller {
    pub fn now(&self) -> i64 {
        self.now
            .unwrap_or_else(|| chrono::Utc::now().timestamp_millis())
    }
}

pub struct Store {
    conn: Connection,
    path: PathBuf,
    data_version: i64,
    last_seq: i64,
}

impl Store {
    /// Open the file, creating it if needed.
    pub fn open(path: &Path) -> Result<Store> {
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir)?;
        }
        Self::connect(path, OpenFlags::SQLITE_OPEN_CREATE)
    }

    /// Open a file the app has already set up.
    pub fn open_existing(path: &Path) -> Result<Store> {
        if !path.exists() {
            return Err(Error::NotReady);
        }
        Self::connect(path, OpenFlags::empty())
    }

    fn connect(path: &Path, extra: OpenFlags) -> Result<Store> {
        let flags = OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NO_MUTEX | extra;
        let mut conn = Connection::open_with_flags(path, flags)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600))?;
        }
        conn.busy_timeout(Duration::from_secs(5))?;
        schema::check_version(&conn)?;
        conn.pragma_update(None, "journal_mode", "WAL")?;
        // A finished change must survive a power cut, not only a crash.
        conn.pragma_update(None, "synchronous", "FULL")?;
        // Erased data is overwritten, not only unlinked.
        conn.pragma_update(None, "secure_delete", "ON")?;
        schema::prepare(&mut conn)?;
        let mut store = Store {
            conn,
            path: path.to_owned(),
            data_version: 0,
            last_seq: 0,
        };
        store.data_version = store.read_data_version()?;
        store.last_seq = store.read_last_seq()?;
        Ok(store)
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    pub(crate) fn conn(&self) -> &Connection {
        &self.conn
    }

    /// Fails when a newer app has upgraded the file under this process.
    pub fn check_version(&self) -> Result<()> {
        schema::check_version(&self.conn)
    }

    fn read_data_version(&self) -> Result<i64> {
        Ok(self
            .conn
            .query_row("PRAGMA data_version", [], |r| r.get(0))?)
    }

    fn read_last_seq(&self) -> Result<i64> {
        Ok(self
            .conn
            .query_row("SELECT COALESCE(MAX(seq), 0) FROM changes", [], |r| {
                r.get(0)
            })?)
    }

    /// Tables another process changed since the last call. Cheap enough to poll:
    /// SQLite's counter moves only for commits made on other connections.
    pub fn outside_changes(&mut self) -> Result<Vec<String>> {
        if self.read_data_version()? == self.data_version {
            return Ok(vec![]);
        }
        // All from one moment, or a commit in between would be counted as seen
        // without ever being reported.
        let moment = self.conn.unchecked_transaction()?;
        let last_seq = self.read_last_seq()?;
        let version = self.read_data_version()?;
        let tables = {
            let mut q = moment.prepare_cached("SELECT DISTINCT tbl FROM changes WHERE seq > ?1")?;
            let rows = q.query_map([self.last_seq], |r| r.get(0))?;
            rows.collect::<rusqlite::Result<Vec<String>>>()?
        };
        drop(moment);
        self.last_seq = last_seq;
        self.data_version = version;
        Ok(tables)
    }

    /// The last change `outside_changes` has reported.
    pub fn reported_up_to(&self) -> i64 {
        self.last_seq
    }

    /// Run `work` as one transaction: all of it is stored, or none.
    pub fn write<R>(
        &mut self,
        caller: &Caller,
        action: Option<Action>,
        work: impl FnOnce(&mut Tx) -> Result<R>,
    ) -> Result<(R, BTreeSet<&'static str>)> {
        let sql = self
            .conn
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let mut tx = Tx {
            sql,
            now: caller.now(),
            actor: caller.actor.clone(),
            action,
            action_id: None,
            touched: BTreeSet::new(),
        };
        let out = work(&mut tx)?;
        let Tx { sql, touched, .. } = tx;
        sql.commit()?;
        Ok((out, touched))
    }
}

/// Makes a write undoable, as one entry named `label`.
#[derive(Clone)]
pub struct Action {
    pub label: String,
    /// Calls sharing a group become one entry.
    pub group: Option<String>,
}

/// An open transaction. Every row change goes through `put` and `delete`, which
/// is what keeps the change record complete.
pub struct Tx<'a> {
    pub(crate) sql: Transaction<'a>,
    pub now: i64,
    pub actor: Option<String>,
    action: Option<Action>,
    action_id: Option<i64>,
    touched: BTreeSet<&'static str>,
}

pub fn query(
    conn: &Connection,
    table: &Table,
    tail: &str,
    params: impl rusqlite::Params,
) -> Result<Vec<Row>> {
    let sql = format!("SELECT {} FROM {} {tail}", table.columns(), table.sql);
    let mut q = conn.prepare_cached(&sql)?;
    let rows = q.query_map(params, |r| table.read(r))?;
    Ok(rows.collect::<rusqlite::Result<Vec<Row>>>()?)
}

pub fn get(conn: &Connection, table: &Table, id: &str) -> Result<Option<Row>> {
    Ok(query(conn, table, "WHERE id = ?1", [id])?.pop())
}

pub fn meta(conn: &Connection, key: &str) -> Result<Option<String>> {
    Ok(conn
        .query_row("SELECT value FROM meta WHERE key = ?1", [key], |r| r.get(0))
        .optional()?)
}

impl Tx<'_> {
    pub fn get(&self, table: &str, id: &str) -> Result<Option<Row>> {
        get(&self.sql, schema::table(table)?, id)
    }

    pub fn query(
        &self,
        table: &str,
        tail: &str,
        params: impl rusqlite::Params,
    ) -> Result<Vec<Row>> {
        query(&self.sql, schema::table(table)?, tail, params)
    }

    pub fn set_meta(&self, key: &str, value: &str) -> Result<()> {
        self.sql.execute(
            "INSERT INTO meta (key, value) VALUES (?1, ?2)
             ON CONFLICT (key) DO UPDATE SET value = excluded.value",
            [key, value],
        )?;
        Ok(())
    }

    /// Report something other than a table as changed.
    pub(crate) fn touch(&mut self, name: &'static str) {
        self.touched.insert(name);
    }

    /// Store a whole row, replacing any row with its id.
    pub fn put(&mut self, table: &str, row: Row) -> Result<()> {
        let t = schema::table(table)?;
        let row = t.normalize(row);
        let Some(id) = row
            .get("_id")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
        else {
            return crate::error::rule("A row needs an id.");
        };
        let id = id.to_owned();
        let before = get(&self.sql, t, &id)?;
        if before.as_ref() == Some(&row) {
            return Ok(());
        }
        let params = t.to_params(&id, &row)?;
        let marks = vec!["?"; params.len()].join(", ");
        self.sql
            .prepare_cached(&format!(
                "INSERT OR REPLACE INTO {} ({}) VALUES ({marks})",
                t.sql,
                t.columns()
            ))?
            .execute(rusqlite::params_from_iter(params))?;
        self.record(t, &id, before, Some(row))
    }

    /// Change some fields. Null clears a field.
    pub fn patch(&mut self, table: &str, before: &Row, patch: Row) -> Result<Row> {
        let mut row = before.clone();
        for (k, v) in patch {
            if v.is_null() {
                row.shift_remove(&k);
            } else {
                row.insert(k, v);
            }
        }
        self.put(table, row.clone())?;
        Ok(row)
    }

    pub fn delete(&mut self, table: &str, id: &str) -> Result<()> {
        let t = schema::table(table)?;
        let Some(before) = get(&self.sql, t, id)? else {
            return Ok(());
        };
        self.sql
            .prepare_cached(&format!("DELETE FROM {} WHERE id = ?1", t.sql))?
            .execute([id])?;
        self.record(t, id, Some(before), None)
    }

    /// Delete every row. Returns the ids.
    pub fn clear(&mut self, table: &str) -> Result<Vec<String>> {
        let ids = self.ids(table)?;
        for id in &ids {
            self.delete(table, id)?;
        }
        Ok(ids)
    }

    pub fn ids(&self, table: &str) -> Result<Vec<String>> {
        let t = schema::table(table)?;
        let mut q = self
            .sql
            .prepare_cached(&format!("SELECT id FROM {} ORDER BY id", t.sql))?;
        let ids = q.query_map([], |r| r.get(0))?;
        Ok(ids.collect::<rusqlite::Result<_>>()?)
    }

    fn record(
        &mut self,
        t: &'static Table,
        id: &str,
        before: Option<Row>,
        after: Option<Row>,
    ) -> Result<()> {
        self.touched.insert(t.name);
        let op = if after.is_some() { "put" } else { "delete" };
        let fields = changed_fields(before.as_ref(), after.as_ref());
        let json = |r: Option<Row>| r.map(|r| Value::Object(r).to_string());

        let (mut before, mut after) = (json(before), json(after));
        let action_id = self.action_id()?;
        let mut fields: BTreeSet<String> = fields.into_iter().collect();
        if let Some(action) = action_id {
            // Several writes to one row in one action: keep the first before.
            // Written again as a new record, so a reader following `seq` sees it.
            let earlier: Option<(i64, Option<String>, String)> = self
                .sql
                .prepare_cached(
                    "SELECT seq, before, fields FROM changes
                     WHERE action_id = ?1 AND tbl = ?2 AND row_id = ?3",
                )?
                .query_row(params![action, t.name, id], |r| {
                    Ok((r.get(0)?, r.get(1)?, r.get(2)?))
                })
                .optional()?;
            if let Some((seq, first, names)) = earlier {
                self.sql
                    .execute("DELETE FROM changes WHERE seq = ?1", [seq])?;
                before = first;
                fields.extend(serde_json::from_str::<Vec<String>>(&names).unwrap_or_default());
            }
        } else {
            before = None;
            after = None;
        }
        self.sql
            .prepare_cached(
                "INSERT INTO changes (action_id, at, actor, tbl, row_id, op, fields, before, after)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            )?
            .execute(params![
                action_id,
                self.now,
                self.actor,
                t.name,
                id,
                op,
                serde_json::to_string(&fields).unwrap_or_default(),
                before,
                after
            ])?;
        Ok(())
    }

    /// The history entry this transaction writes to, made on its first change,
    /// so an action that changes nothing leaves the history alone.
    fn action_id(&mut self) -> Result<Option<i64>> {
        if self.action_id.is_some() {
            return Ok(self.action_id);
        }
        let Some(action) = self.action.clone() else {
            return Ok(None);
        };
        let id = crate::undo::begin(self, &action)?;
        self.action_id = Some(id);
        Ok(Some(id))
    }
}

fn changed_fields(before: Option<&Row>, after: Option<&Row>) -> Vec<String> {
    let empty = Row::new();
    let (b, a) = (before.unwrap_or(&empty), after.unwrap_or(&empty));
    if after.is_none() {
        return vec![];
    }
    b.keys()
        .chain(a.keys().filter(|k| !b.contains_key(*k)))
        .filter(|k| *k != "_id" && b.get(*k) != a.get(*k))
        .cloned()
        .collect()
}
