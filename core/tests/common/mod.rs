#![allow(dead_code)]

use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use tempfile::TempDir;
use voidsteps_core::{Caller, Error, Row, Store};

pub const NOW: i64 = 1_790_000_000_000;
pub const DAY: i64 = 86_400_000;

pub fn object(v: Value) -> Row {
    v.as_object().cloned().expect("an object")
}

pub fn empty_snapshot() -> Value {
    json!({ "format": "voidsteps-snapshot", "version": 1, "data": {} })
}

/// A database in its own folder, with a clock the test moves.
pub struct Db {
    pub dir: TempDir,
    pub store: Store,
    pub now: i64,
    pub actor: Option<String>,
}

impl Db {
    /// A file the app has not set up yet.
    pub fn new() -> Db {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(&dir.path().join("voidsteps.db")).unwrap();
        Db {
            dir,
            store,
            now: NOW,
            actor: None,
        }
    }

    pub fn ready() -> Db {
        let mut db = Db::new();
        db.call("moveIn", json!({ "snapshot": empty_snapshot() }));
        db
    }

    pub fn path(&self) -> PathBuf {
        self.dir.path().join("voidsteps.db")
    }

    pub fn reopen(self) -> Db {
        let Db {
            dir,
            store,
            now,
            actor,
        } = self;
        drop(store);
        let store = Store::open(&dir.path().join("voidsteps.db")).unwrap();
        Db {
            dir,
            store,
            now,
            actor,
        }
    }

    pub fn attempt(&mut self, name: &str, args: Value) -> Result<Value, Error> {
        self.now += 1;
        let caller = Caller {
            actor: self.actor.clone(),
            now: Some(self.now),
        };
        self.store
            .call(name, &object(args), &caller)
            .map(|r| r.value)
    }

    pub fn call(&mut self, name: &str, args: Value) -> Value {
        self.attempt(name, args)
            .unwrap_or_else(|e| panic!("{name}: {e}"))
    }

    pub fn rows(&mut self, table: &str) -> Vec<Value> {
        self.call("rows", json!({ "table": table }))
            .as_array()
            .unwrap()
            .clone()
    }

    pub fn row(&mut self, table: &str, id: &str) -> Option<Value> {
        self.rows(table).into_iter().find(|r| r["_id"] == id)
    }

    pub fn step(&mut self, title: &str) -> String {
        self.call("createStep", json!({ "title": title }))["_id"]
            .as_str()
            .unwrap()
            .to_owned()
    }

    /// Everything stored, for comparing two moments.
    pub fn everything(&mut self) -> Value {
        self.call("exportSnapshot", json!({}))["data"].clone()
    }

    /// SQL beside the core, to look at a file or to break it on purpose.
    pub fn sql(&self) -> rusqlite::Connection {
        raw(&self.path())
    }
}

pub fn raw(path: &Path) -> rusqlite::Connection {
    rusqlite::Connection::open(path).unwrap()
}
