//! The core without the app, for development and tests. Never shipped.
//!
//! `mcp` is the agent command. `rpc` answers JSON lines on standard input, for
//! the browser build and the app's tests: `{id, db, name, args, now}`. Names
//! starting with `test.` write rows directly, as test setup.

use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{BufRead, Write};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use voidsteps_core::{mcp, Caller, Error, Reply, Result, Row, Store};

type Stores = Arc<Mutex<HashMap<String, Store>>>;

fn main() {
    let code = match std::env::args().nth(1).as_deref() {
        Some("mcp") => mcp::serve("dev"),
        Some("rpc") => rpc(),
        _ => {
            eprintln!("usage: voidsteps-core mcp | rpc");
            2
        }
    };
    std::process::exit(code);
}

fn say(line: Value) {
    let mut out = std::io::stdout().lock();
    let _ = writeln!(out, "{line}");
    let _ = out.flush();
}

fn rpc() -> i32 {
    let stores: Stores = Arc::default();
    let watched = stores.clone();
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_millis(250));
        let mut stores = watched.lock().unwrap_or_else(|e| e.into_inner());
        for (db, store) in stores.iter_mut() {
            if let Ok(tables) = store.outside_changes() {
                if !tables.is_empty() {
                    say(json!({ "event": "changed", "db": db, "tables": tables }));
                }
            }
        }
    });
    for line in std::io::stdin().lock().lines() {
        let Ok(line) = line else { break };
        let Ok(Value::Object(request)) = serde_json::from_str(&line) else {
            say(json!({ "error": { "code": "rule", "message": "That line is not JSON." } }));
            continue;
        };
        let mut stores = stores.lock().unwrap_or_else(|e| e.into_inner());
        let answer = match handle(&mut stores, &request) {
            Ok(r) => json!({ "id": request.get("id"), "value": r.value, "changed": r.changed }),
            Err(e) => json!({ "id": request.get("id"), "error": e.to_json() }),
        };
        drop(stores);
        say(answer);
    }
    0
}

fn handle(stores: &mut HashMap<String, Store>, request: &Row) -> Result<Reply> {
    let text = |k: &str| request.get(k).and_then(Value::as_str).unwrap_or_default();
    let (db, name) = (text("db"), text("name"));
    if !stores.contains_key(db) {
        stores.insert(db.to_owned(), Store::open(&PathBuf::from(db))?);
    }
    let Some(store) = stores.get_mut(db) else {
        return Err(Error::NotReady);
    };
    let args = request
        .get("args")
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default();
    let caller = Caller {
        actor: request
            .get("actor")
            .and_then(Value::as_str)
            .map(str::to_owned),
        now: request.get("now").and_then(Value::as_i64),
    };
    let arg = |k: &str| {
        args.get(k)
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_owned()
    };
    let (value, changed) = match name {
        "test.put" => store.write(&caller, None, |tx| {
            for row in args
                .get("rows")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
            {
                tx.put(&arg("table"), row.as_object().cloned().unwrap_or_default())?;
            }
            Ok(Value::Null)
        })?,
        "test.delete" => store.write(&caller, None, |tx| {
            tx.delete(&arg("table"), &arg("id")).map(|()| Value::Null)
        })?,
        "test.clear" => store.write(&caller, None, |tx| {
            tx.clear(&arg("table")).map(|_| Value::Null)
        })?,
        // Make the disk refuse to touch a table, and allow it again.
        "test.break" | "test.mend" => {
            let table: String = arg("table")
                .chars()
                .flat_map(|c| match c {
                    'A'..='Z' => vec!['_', c.to_ascii_lowercase()],
                    _ => vec![c],
                })
                .collect();
            let sql = rusqlite::Connection::open(store.path())?;
            for op in ["INSERT", "DELETE"] {
                sql.execute_batch(&if name == "test.break" {
                    format!(
                        "CREATE TRIGGER broken_{op} BEFORE {op} ON {table}
                             BEGIN SELECT RAISE(ABORT, 'Storage failed'); END;"
                    )
                } else {
                    format!("DROP TRIGGER IF EXISTS broken_{op};")
                })?;
            }
            return Ok(Reply {
                value: Value::Null,
                changed: vec![],
            });
        }
        _ => return store.call(name, &args, &caller),
    };
    Ok(Reply {
        value,
        changed: changed.into_iter().collect(),
    })
}
