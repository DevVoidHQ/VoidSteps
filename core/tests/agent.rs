//! The agent command as Claude Code runs it: a process speaking MCP on
//! standard input and output, beside a database the app may have open.

mod common;
use common::*;
use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Write};
use std::path::Path;
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};

struct Agent {
    process: Child,
    input: Option<ChildStdin>,
    output: BufReader<ChildStdout>,
    id: i64,
}

impl Agent {
    fn connect(db: &Path) -> Agent {
        let mut process = Command::new(env!("CARGO_BIN_EXE_voidsteps-core"))
            .arg("mcp")
            .env("VOIDSTEPS_DB", db)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let input = process.stdin.take();
        let output = BufReader::new(process.stdout.take().unwrap());
        let mut agent = Agent {
            process,
            input,
            output,
            id: 0,
        };
        let hello = agent.request(
            "initialize",
            json!({
                "protocolVersion": "2025-06-18", "capabilities": {},
                "clientInfo": { "name": "claude-code", "version": "1" },
            }),
        );
        assert_eq!(hello["serverInfo"]["name"], "voidsteps");
        agent.send(json!({ "jsonrpc": "2.0", "method": "notifications/initialized" }));
        agent
    }

    fn send(&mut self, message: Value) {
        let input = self.input.as_mut().unwrap();
        writeln!(input, "{message}").unwrap();
        input.flush().unwrap();
    }

    fn request(&mut self, method: &str, params: Value) -> Value {
        self.id += 1;
        let id = self.id;
        self.send(json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params }));
        loop {
            let mut line = String::new();
            assert!(
                self.output.read_line(&mut line).unwrap() > 0,
                "the agent command stopped"
            );
            let message: Value = serde_json::from_str(&line).unwrap();
            if message["id"] == id {
                assert!(message.get("error").is_none(), "{message}");
                return message["result"].clone();
            }
        }
    }

    fn attempt(&mut self, tool: &str, args: Value) -> Result<Value, String> {
        let out = self.request("tools/call", json!({ "name": tool, "arguments": args }));
        let text = out["content"][0]["text"].as_str().unwrap().to_owned();
        if out["isError"] == true {
            Err(text)
        } else {
            Ok(serde_json::from_str(&text).unwrap())
        }
    }

    fn tool(&mut self, tool: &str, args: Value) -> Value {
        self.attempt(tool, args)
            .unwrap_or_else(|e| panic!("{tool}: {e}"))
    }
}

impl Drop for Agent {
    fn drop(&mut self) {
        let _ = self.process.kill();
        let _ = self.process.wait();
    }
}

fn allow(db: &mut Db, access: &str) {
    db.call("setAgentAccess", json!({ "access": access }));
}

/// A database on the real clock, as the agent command uses it.
fn with_access(access: &str) -> Db {
    let mut db = Db::ready();
    db.now = chrono::Utc::now().timestamp_millis() - 3_600_000;
    allow(&mut db, access);
    db
}

fn titles(list: &Value) -> Vec<&str> {
    list["steps"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| s["title"].as_str().unwrap())
        .collect()
}

fn day(offset: i64) -> String {
    (chrono::Local::now().date_naive() + chrono::Duration::days(offset)).to_string()
}

#[test]
fn access_is_off_until_chosen_and_follows_the_choice_on_the_next_call() {
    let mut db = Db::ready();
    assert_eq!(db.call("status", json!({}))["agentAccess"], "off");
    let id = db.step("Private");
    let mut agent = Agent::connect(&db.path());
    for (tool, args) in [
        ("list_steps", json!({})),
        ("get_step", json!({ "id": id })),
        ("list_paths", json!({})),
        ("time_report", json!({ "from": "2026-01-01" })),
        ("add_step", json!({ "title": "x" })),
    ] {
        let refused = agent.attempt(tool, args).unwrap_err();
        assert!(refused.contains("access is off"), "{tool}: {refused}");
        assert!(!refused.contains("Private"));
    }

    allow(&mut db, "read");
    assert_eq!(titles(&agent.tool("list_steps", json!({}))), ["Private"]);
    for (tool, args) in [
        ("add_step", json!({ "title": "x" })),
        ("edit_step", json!({ "id": id, "title": "x" })),
        ("set_step_status", json!({ "id": id, "status": "done" })),
        ("start_timer", json!({ "id": id })),
        ("stop_timer", json!({ "id": id })),
        ("add_path", json!({ "title": "x" })),
    ] {
        let refused = agent.attempt(tool, args).unwrap_err();
        assert!(refused.contains("can only read"), "{tool}: {refused}");
    }
    assert_eq!(db.row("steps", &id).unwrap()["title"], "Private");

    allow(&mut db, "write");
    agent.tool("edit_step", json!({ "id": id, "title": "Shared" }));
    allow(&mut db, "off");
    assert!(agent.attempt("list_steps", json!({})).is_err());
}

#[test]
fn nothing_can_be_deleted() {
    let db = with_access("write");
    let mut agent = Agent::connect(&db.path());
    let tools = agent.request("tools/list", json!({}));
    let mut names: Vec<&str> = tools["tools"]
        .as_array()
        .unwrap()
        .iter()
        .map(|t| t["name"].as_str().unwrap())
        .collect();
    names.sort();
    assert_eq!(
        names,
        [
            "add_path",
            "add_step",
            "edit_step",
            "get_step",
            "list_paths",
            "list_steps",
            "set_step_status",
            "start_timer",
            "stop_timer",
            "time_report",
        ]
    );
}

#[test]
fn reads_steps_by_view_path_and_text() {
    let mut db = with_access("read");
    let home = db.call("createPath", json!({ "title": "Home" }))["_id"].clone();
    let garden =
        db.call("createPath", json!({ "title": "Garden", "parentId": home }))["_id"].clone();
    db.call(
        "createStep",
        json!({ "title": "Water", "pathId": garden, "prioritizedToday": true }),
    );
    db.call(
        "createStep",
        json!({ "title": "Late", "dueDate": db.now - 3 * DAY }),
    );
    db.call("createStep", json!({ "title": "One day", "someday": true }));
    let done = db.step("Finished");
    db.call("toggleStepCompletion", json!({ "id": done }));

    let mut agent = Agent::connect(&db.path());
    let mut list = |args: Value| {
        let out = agent.tool("list_steps", args);
        titles(&out)
            .into_iter()
            .map(str::to_owned)
            .collect::<Vec<_>>()
    };
    assert_eq!(list(json!({})), ["Late", "Water"]);
    assert_eq!(list(json!({ "view": "today" })), ["Water"]);
    assert_eq!(list(json!({ "view": "overdue" })), ["Late"]);
    assert_eq!(list(json!({ "view": "someday" })), ["One day"]);
    assert_eq!(list(json!({ "view": "done" })), ["Finished"]);
    assert_eq!(list(json!({ "path": "home" })), ["Water"]);
    assert_eq!(list(json!({ "path": "Home > Garden" })), ["Water"]);
    assert_eq!(list(json!({ "search": "LAT" })), ["Late"]);
    assert_eq!(list(json!({ "limit": 1 })), ["Late"]);
    let missing = agent
        .attempt("list_steps", json!({ "path": "Nowhere" }))
        .unwrap_err();
    assert!(missing.contains("no path called"));
    let paths = agent.tool("list_paths", json!({}));
    assert_eq!(paths["paths"][1]["path"], "Home > Garden");
    assert_eq!(paths["paths"][1]["open_steps"], 1);
}

#[test]
fn reports_time_inside_the_days_asked_for() {
    let mut db = with_access("read");
    let id = db.step("Write");
    let midnight = chrono::Local::now()
        .date_naive()
        .and_hms_opt(0, 0, 0)
        .unwrap()
        .and_local_timezone(chrono::Local)
        .earliest()
        .unwrap()
        .timestamp_millis();
    // Half before midnight, half after.
    let args = json!({ "stepId": id, "start": midnight - 1_800_000, "end": midnight + 1_800_000 });
    db.call("addTimeEntry", args);
    let mut agent = Agent::connect(&db.path());
    let today = agent.tool("time_report", json!({ "from": day(0) }));
    assert_eq!(today["total_minutes"], 30.0);
    assert_eq!(today["by_step"][0]["title"], "Write");
    let both = agent.tool("time_report", json!({ "from": day(-1), "to": day(0) }));
    assert_eq!(both["total_minutes"], 60.0);
    assert!(agent
        .attempt("time_report", json!({ "from": "yesterday" }))
        .is_err());
}

#[test]
fn follows_the_same_rules_as_the_app() {
    let mut db = with_access("write");
    db.call("createPath", json!({ "title": "Work" }));
    let mut agent = Agent::connect(&db.path());
    let made = agent.tool(
        "add_step",
        json!({
            "title": " Ship it ", "path": "work", "due_date": day(0), "starred": true,
        }),
    );
    assert_eq!(
        (&made["title"], &made["path"]),
        (&json!("Ship it"), &json!("Work"))
    );
    assert_eq!(made["due_date"], day(0));
    let id = made["id"].clone();

    // A date after today takes it off Today.
    let moved = agent.tool("edit_step", json!({ "id": id, "due_date": day(5) }));
    assert_eq!(moved["starred"], false);
    // A star brings it out of Someday.
    agent.tool("edit_step", json!({ "id": id, "someday": true }));
    let back = agent.tool("edit_step", json!({ "id": id, "starred": true }));
    assert!(back.get("someday").is_none());
    let cleared = agent.tool(
        "edit_step",
        json!({
            "id": id, "add_to_description": "Note", "clear": ["path"],
        }),
    );
    assert_eq!(cleared["description"], "Note");
    assert!(cleared.get("path").is_none());

    assert!(agent
        .tool("start_timer", json!({ "id": id }))
        .get("timer_running_since")
        .is_some());
    let started = db.row("steps", id.as_str().unwrap()).unwrap()["timerStartedAt"].clone();
    db.sql()
        .execute(
            "UPDATE steps SET \"timerStartedAt\" = ?1",
            [started.as_i64().unwrap() - 600_000],
        )
        .unwrap();
    // Finishing stops the timer and records the session.
    let done = agent.tool("set_step_status", json!({ "id": id, "status": "done" }));
    assert_eq!(done["status"], "done");
    assert!(done.get("timer_running_since").is_none());
    assert_eq!(db.rows("timeEntries").len(), 1);
    for status in ["failed", "done", "open", "failed", "open"] {
        let out = agent.tool("set_step_status", json!({ "id": id, "status": status }));
        assert_eq!(out["status"], status);
    }

    let long = "x".repeat(201);
    let refused = agent
        .attempt("add_step", json!({ "title": long }))
        .unwrap_err();
    assert!(refused.contains("200 characters"));
    assert!(agent.attempt("add_step", json!({ "title": "  " })).is_err());
    assert!(agent
        .attempt("edit_step", json!({ "id": "nope", "title": "x" }))
        .is_err());
}

#[test]
fn its_changes_carry_its_name_and_can_be_undone_in_the_app() {
    let mut db = with_access("write");
    let mine = db.step("Mine");
    let before = db.everything();
    let mut agent = Agent::connect(&db.path());
    agent.tool("edit_step", json!({ "id": mine, "title": "Renamed" }));
    let history = agent.tool("get_step", json!({ "id": mine }))["history"].clone();
    assert_eq!(history[0]["by"], "Claude Code");
    assert_eq!(history[0]["to"], "Renamed");
    assert_eq!(db.rows("activityEvents")[0]["actor"], "Claude Code");
    let undone = db.call("undo", json!({}));
    assert_eq!(
        undone,
        json!({ "status": "done", "label": "Claude Code: Edit step" })
    );
    let mut after = db.everything();
    // Housekeeping may have noted the time zone.
    after["userSettings"] = before["userSettings"].clone();
    assert_eq!(after, before);

    let made = agent.tool("add_step", json!({ "title": "From the agent" }));
    assert_eq!(made["created_by"], "Claude Code");
}

#[test]
fn the_open_app_notices_an_agents_change() {
    let mut db = with_access("write");
    let mut agent = Agent::connect(&db.path());
    db.store.outside_changes().unwrap();
    agent.tool("add_step", json!({ "title": "From outside" }));
    assert!(db
        .store
        .outside_changes()
        .unwrap()
        .contains(&"steps".to_owned()));
}

#[test]
fn works_with_the_app_closed_and_creates_todays_routine_step() {
    let mut db = with_access("write");
    db.call(
        "createRoutine",
        json!({ "title": "Stretch", "frequency": "daily" }),
    );
    db.sql()
        .execute("UPDATE routines SET \"nextOccurrence\" = 1", [])
        .unwrap();
    let Db { dir, store, .. } = db;
    drop(store);
    let mut agent = Agent::connect(&dir.path().join("voidsteps.db"));
    assert_eq!(titles(&agent.tool("list_steps", json!({}))), ["Stretch"]);
}

#[test]
fn a_read_only_agent_changes_nothing_at_all() {
    let mut db = with_access("read");
    db.step("A");
    db.call(
        "createRoutine",
        json!({ "title": "Stretch", "frequency": "daily" }),
    );
    db.sql()
        .execute("UPDATE routines SET \"nextOccurrence\" = 1", [])
        .unwrap();
    let before = db.everything();
    let mut agent = Agent::connect(&db.path());
    assert_eq!(titles(&agent.tool("list_steps", json!({}))), ["A"]);
    agent.tool("list_paths", json!({}));
    assert_eq!(db.everything(), before);
}

#[test]
fn says_what_to_do_when_the_app_was_never_opened_or_was_updated() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("none.db");
    let mut agent = Agent::connect(&path);
    assert!(agent
        .attempt("list_steps", json!({}))
        .unwrap_err()
        .contains("open the app once"));
    assert!(!path.exists());

    let db = with_access("read");
    let mut agent = Agent::connect(&db.path());
    agent.tool("list_steps", json!({}));
    db.sql().pragma_update(None, "user_version", 99).unwrap();
    assert!(agent
        .attempt("list_steps", json!({}))
        .unwrap_err()
        .contains("reconnect"));
}

#[test]
fn leaves_when_the_agent_hangs_up() {
    let db = with_access("read");
    let mut agent = Agent::connect(&db.path());
    agent.input = None;
    for _ in 0..50 {
        if let Some(status) = agent.process.try_wait().unwrap() {
            assert!(status.success());
            return;
        }
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
    panic!("still running 5 seconds after the agent left");
}

#[test]
fn the_app_and_agents_can_write_at_the_same_time() {
    let mut db = with_access("write");
    let path = db.path();
    let threads: Vec<_> = (0..3)
        .map(|n| {
            let path = path.clone();
            std::thread::spawn(move || {
                let mut agent = Agent::connect(&path);
                for i in 0..15 {
                    agent.tool("add_step", json!({ "title": format!("{n}-{i}") }));
                }
            })
        })
        .collect();
    for i in 0..15 {
        db.step(&format!("app-{i}"));
    }
    threads.into_iter().for_each(|t| t.join().unwrap());
    assert_eq!(db.rows("steps").len(), 60);
}

#[test]
fn agents_working_on_one_step_keep_each_others_work() {
    let mut db = with_access("write");
    let path = db.path();
    let id = db.step("Shared");
    let each = |work: fn(&mut Agent, &str, usize)| {
        let threads: Vec<_> = (0..2)
            .map(|n| {
                let (path, id) = (path.clone(), id.clone());
                std::thread::spawn(move || {
                    let mut agent = Agent::connect(&path);
                    (0..40).for_each(|i| work(&mut agent, &id, n * 100 + i));
                })
            })
            .collect();
        threads.into_iter().for_each(|t| t.join().unwrap());
    };
    each(|agent, id, n| {
        let note = format!("note {n}");
        agent.tool("edit_step", json!({ "id": id, "add_to_description": note }));
    });
    let description = db.row("steps", &id).unwrap()["description"].clone();
    assert_eq!(description.as_str().unwrap().split("\n\n").count(), 80);

    each(|agent, id, _| {
        let done = agent.tool("set_step_status", json!({ "id": id, "status": "done" }));
        assert_eq!(done["status"], "done");
    });
    assert_eq!(db.row("steps", &id).unwrap()["completed"], true);
}

#[test]
fn a_timer_it_stopped_says_so() {
    let mut db = with_access("write");
    let id = db.step("A");
    db.call("startTimer", json!({ "id": id }));
    let mut agent = Agent::connect(&db.path());
    agent.tool("stop_timer", json!({ "id": id }));
    let sessions = agent.tool("get_step", json!({ "id": id }))["sessions"].clone();
    assert_eq!(sessions[0]["stopped_by"], "Claude Code");
    assert_eq!(db.rows("timeEntries")[0]["stoppedBy"], "Claude Code");
}
