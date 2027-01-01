//! Every table and field, in one place. It creates the tables, converts rows
//! to and from them, and checks rows that come from outside.

use crate::{Error, Result, Row};
use rusqlite::{types::Value as Sql, Connection, TransactionBehavior};
use serde_json::Value;

pub const SCHEMA_VERSION: i64 = 1;

#[derive(Clone, Copy)]
pub enum Kind {
    Text,
    /// Text that must not be empty.
    Id,
    Num,
    /// A number that is zero or more.
    Count,
    Bool,
    /// A whole number in a range.
    Int(i64, i64),
    OneOf(&'static [&'static str]),
    /// Whole numbers 0 to 6, stored as JSON.
    Weekdays,
    /// An object of strings, stored as JSON.
    Strings,
    /// Any single value, null included, stored as JSON.
    Scalar,
}
use Kind::*;

pub struct Field {
    pub name: &'static str,
    pub kind: Kind,
    pub required: bool,
}

pub struct Table {
    /// Name used by the app and in backups.
    pub name: &'static str,
    /// Name in SQLite.
    pub sql: &'static str,
    pub fields: &'static [Field],
    pub indexes: &'static [&'static str],
}

const fn req(name: &'static str, kind: Kind) -> Field {
    Field {
        name,
        kind,
        required: true,
    }
}
const fn opt(name: &'static str, kind: Kind) -> Field {
    Field {
        name,
        kind,
        required: false,
    }
}

const FREQUENCY: &[&str] = &["daily", "weekdays", "weekly", "monthly", "yearly"];
const EVENT: &[&str] = &[
    "completed",
    "uncompleted",
    "failed",
    "unfailed",
    "archived",
    "unarchived",
    "field_changed",
    "time_adjusted",
];
const EVENT_FIELD: &[&str] = &[
    "title",
    "description",
    "dueDate",
    "startDate",
    "pathId",
    "prioritizedToday",
];

/// In backup order.
pub const TABLES: &[Table] = &[
    Table {
        name: "steps",
        sql: "steps",
        fields: &[
            req("title", Text),
            opt("description", Text),
            req("completed", Bool),
            opt("completedAt", Num),
            opt("failed", Bool),
            opt("failedAt", Num),
            opt("pathId", Id),
            opt("routineId", Id),
            req("prioritizedToday", Bool),
            opt("sortOrder", Num),
            opt("dueDate", Num),
            opt("startDate", Num),
            opt("someday", Bool),
            opt("timerStartedAt", Num),
            opt("totalTimeSpentMs", Count),
            opt("archived", Bool),
            opt("archivedAt", Num),
            opt("createdBy", Text),
            req("createdAt", Num),
            req("updatedAt", Num),
        ],
        indexes: &["pathId", "routineId"],
    },
    Table {
        name: "paths",
        sql: "paths",
        fields: &[
            req("title", Text),
            opt("description", Text),
            opt("parentId", Id),
            opt("archived", Bool),
            opt("archivedAt", Num),
            req("createdAt", Num),
            req("updatedAt", Num),
        ],
        indexes: &["parentId"],
    },
    Table {
        name: "routines",
        sql: "routines",
        fields: &[
            req("title", Text),
            opt("description", Text),
            opt("pathId", Id),
            req("frequency", OneOf(FREQUENCY)),
            opt("daysOfWeek", Weekdays),
            opt("dayOfMonth", Int(1, 31)),
            opt("month", Int(1, 12)),
            opt("dayOfYear", Int(1, 31)),
            req("nextOccurrence", Num),
            opt("autoPrioritize", Bool),
            opt("dueOffsetDays", Int(0, 365)),
            req("createdAt", Num),
            req("updatedAt", Num),
        ],
        indexes: &["nextOccurrence"],
    },
    Table {
        name: "reminders",
        sql: "reminders",
        fields: &[
            req("title", Text),
            opt("note", Text),
            req("recurrence", OneOf(&["once", "yearly", "monthly"])),
            opt("date", Num),
            opt("month", Int(1, 12)),
            opt("day", Int(1, 31)),
            req("createdAt", Num),
            req("updatedAt", Num),
        ],
        indexes: &[],
    },
    Table {
        name: "notebooks",
        sql: "notebooks",
        fields: &[
            req("title", Text),
            opt("description", Text),
            opt("sortOrder", Num),
            opt("archived", Bool),
            opt("archivedAt", Num),
            req("createdAt", Num),
            req("updatedAt", Num),
        ],
        indexes: &[],
    },
    Table {
        name: "notes",
        sql: "notes",
        fields: &[
            req("notebookId", Id),
            req("title", Text),
            req("body", Text),
            opt("sortOrder", Num),
            opt("archived", Bool),
            opt("archivedAt", Num),
            req("createdAt", Num),
            req("updatedAt", Num),
        ],
        indexes: &["notebookId"],
    },
    Table {
        name: "userSettings",
        sql: "user_settings",
        fields: &[
            opt("theme", Strings),
            opt("dayTurnoverMinutes", Int(0, 1439)),
            opt("routineSpawnMinutes", Int(0, 1439)),
            opt("utcOffsetMinutes", Int(-840, 840)),
            opt("postponeDeprioritizes", Bool),
            req("updatedAt", Num),
        ],
        indexes: &[],
    },
    Table {
        name: "timeEntries",
        sql: "time_entries",
        fields: &[
            req("stepId", Id),
            req("stepTitle", Text),
            req("start", Num),
            req("end", Num),
            req("durationMs", Count),
            req("source", OneOf(&["timer", "manual"])),
            opt("stoppedBy", Text),
            req("createdAt", Num),
            req("updatedAt", Num),
        ],
        indexes: &["stepId", "start"],
    },
    Table {
        name: "activityEvents",
        sql: "activity_events",
        fields: &[
            req("stepId", Id),
            req("type", OneOf(EVENT)),
            opt("field", OneOf(EVENT_FIELD)),
            opt("oldValue", Scalar),
            opt("newValue", Scalar),
            opt("actor", Text),
            req("at", Num),
            req("createdAt", Num),
            req("updatedAt", Num),
        ],
        indexes: &["stepId", "at"],
    },
];

pub fn table(name: &str) -> Result<&'static Table> {
    TABLES
        .iter()
        .find(|t| t.name == name)
        .ok_or_else(|| Error::Rule(format!("There is no table called \"{name}\".")))
}

impl Kind {
    fn column(self) -> &'static str {
        match self {
            Bool | Int(..) => "INTEGER",
            // Times are whole numbers in practice, but a fraction must survive.
            Num | Count => "ANY",
            _ => "TEXT",
        }
    }

    /// Whether the value has the right type to be stored at all.
    fn stores(self, v: &Value) -> bool {
        match self {
            Text => v.is_string(),
            Id => v.as_str().is_some_and(|s| !s.is_empty()),
            Num | Count => v.is_number(),
            Bool => v.is_boolean(),
            Int(..) => v.as_i64().is_some(),
            OneOf(all) => v.as_str().is_some_and(|s| all.contains(&s)),
            Weekdays => v
                .as_array()
                .is_some_and(|a| a.iter().all(|d| d.as_i64().is_some())),
            Strings => v
                .as_object()
                .is_some_and(|o| o.values().all(Value::is_string)),
            Scalar => !v.is_object() && !v.is_array(),
        }
    }

    /// `stores`, plus the limits a backup file must respect.
    fn allows(self, v: &Value) -> bool {
        self.stores(v)
            && match self {
                Count => v.as_f64().is_some_and(|n| n >= 0.0),
                Int(min, max) => v.as_i64().is_some_and(|n| n >= min && n <= max),
                Weekdays => v
                    .as_array()
                    .is_some_and(|a| a.iter().all(|d| matches!(d.as_i64(), Some(0..=6)))),
                _ => true,
            }
    }

    fn sql(self, v: &Value) -> Sql {
        match self {
            Bool => Sql::Integer(v.as_bool().unwrap_or(false) as i64),
            Num | Count | Int(..) => match v.as_i64() {
                Some(n) => Sql::Integer(n),
                None => Sql::Real(v.as_f64().unwrap_or(0.0)),
            },
            Text | Id | OneOf(_) => Sql::Text(v.as_str().unwrap_or_default().to_owned()),
            Weekdays | Strings | Scalar => Sql::Text(v.to_string()),
        }
    }

    fn value(self, v: Sql) -> Option<Value> {
        Some(match (self, v) {
            (_, Sql::Null) => return None,
            (Bool, Sql::Integer(n)) => Value::Bool(n != 0),
            (_, Sql::Integer(n)) => Value::from(n),
            (_, Sql::Real(n)) => Value::from(n),
            (Weekdays | Strings | Scalar, Sql::Text(s)) => serde_json::from_str(&s).ok()?,
            (_, Sql::Text(s)) => Value::String(s),
            (_, Sql::Blob(_)) => return None,
        })
    }
}

impl Table {
    pub fn field(&self, name: &str) -> Option<&'static Field> {
        self.fields.iter().find(|f| f.name == name)
    }

    pub fn columns(&self) -> String {
        let mut out = String::from("id");
        for f in self.fields {
            out.push_str(&format!(", \"{}\"", f.name));
        }
        out.push_str(", extra");
        out
    }

    fn create(&self) -> String {
        let mut sql = format!("CREATE TABLE {} (id TEXT PRIMARY KEY NOT NULL", self.sql);
        for f in self.fields {
            let null = if f.required { " NOT NULL" } else { "" };
            sql.push_str(&format!(", \"{}\" {}{null}", f.name, f.kind.column()));
        }
        // Fields written by another build are kept, never dropped.
        sql.push_str(", extra TEXT) STRICT;\n");
        for i in self.indexes {
            sql.push_str(&format!(
                "CREATE INDEX {0}_{i} ON {0} (\"{i}\");\n",
                self.sql
            ));
        }
        sql
    }

    /// The same row with unset fields removed, so two rows compare by meaning.
    pub fn normalize(&self, mut row: Row) -> Row {
        row.retain(|k, v| {
            !v.is_null() || matches!(self.field(k), Some(Field { kind: Scalar, .. }))
        });
        row
    }

    /// The first field that cannot be stored, if any. `strict` adds the limits
    /// that only apply to files from outside.
    pub fn problem(&self, row: &Row, strict: bool) -> Option<&'static str> {
        self.fields
            .iter()
            .find(|f| match row.get(f.name) {
                None => f.required,
                Some(v) if strict => !f.kind.allows(v),
                Some(v) => !f.kind.stores(v),
            })
            .map(|f| f.name)
    }

    pub fn to_params(&self, id: &str, row: &Row) -> Result<Vec<Sql>> {
        if let Some(field) = self.problem(row, false) {
            return Err(Error::Rule(format!("\"{field}\" is not valid here.")));
        }
        let mut out = vec![Sql::Text(id.to_owned())];
        for f in self.fields {
            out.push(row.get(f.name).map_or(Sql::Null, |v| f.kind.sql(v)));
        }
        let extra: Row = row
            .iter()
            .filter(|(k, _)| *k != "_id" && self.field(k).is_none())
            .map(|(k, v)| (k.clone(), v.clone()))
            .collect();
        out.push(if extra.is_empty() {
            Sql::Null
        } else {
            Sql::Text(Value::Object(extra).to_string())
        });
        Ok(out)
    }

    pub fn read(&self, r: &rusqlite::Row<'_>) -> rusqlite::Result<Row> {
        let mut row = Row::new();
        row.insert("_id".into(), Value::String(r.get(0)?));
        for (i, f) in self.fields.iter().enumerate() {
            if let Some(v) = f.kind.value(r.get::<_, Sql>(i + 1)?) {
                row.insert(f.name.into(), v);
            }
        }
        if let Some(extra) = r.get::<_, Option<String>>(self.fields.len() + 1)? {
            if let Ok(Value::Object(o)) = serde_json::from_str(&extra) {
                row.extend(o);
            }
        }
        Ok(row)
    }
}

const HISTORY: &str = "
CREATE TABLE meta (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL) STRICT;
-- One undoable action. `undone` is 1 while it waits to be redone.
CREATE TABLE actions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL,
  actor TEXT,
  label TEXT NOT NULL,
  group_id TEXT,
  undone INTEGER NOT NULL DEFAULT 0
) STRICT;
-- Every row change, by anyone. A null actor is the person or the app itself.
-- `before` and `after` are whole rows, kept only while the action can be undone.
CREATE TABLE changes (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  action_id INTEGER,
  at INTEGER NOT NULL,
  actor TEXT,
  tbl TEXT NOT NULL,
  row_id TEXT NOT NULL,
  op TEXT NOT NULL CHECK (op IN ('put', 'delete')),
  fields TEXT NOT NULL,
  before TEXT,
  after TEXT
) STRICT;
CREATE INDEX changes_action ON changes (action_id) WHERE action_id IS NOT NULL;
CREATE INDEX changes_at ON changes (at);
";

/// Create or upgrade the tables. Add a step per version, never edit an old one.
pub fn prepare(conn: &mut Connection) -> Result<()> {
    check_version(conn)?;
    if version(conn)? == SCHEMA_VERSION {
        return Ok(());
    }
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    // Another process may have done it while this one waited.
    if version(&tx)? < 1 {
        for t in TABLES {
            tx.execute_batch(&t.create())?;
        }
        tx.execute_batch(HISTORY)?;
        tx.pragma_update(None, "user_version", 1)?;
    }
    tx.commit()?;
    Ok(())
}

fn version(conn: &Connection) -> Result<i64> {
    Ok(conn.query_row("PRAGMA user_version", [], |r| r.get(0))?)
}

pub fn check_version(conn: &Connection) -> Result<()> {
    if version(conn)? > SCHEMA_VERSION {
        return Err(Error::Newer);
    }
    Ok(())
}
