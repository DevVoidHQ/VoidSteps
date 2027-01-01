//! The bridge between the webview and the core. It holds the open database and
//! passes calls through: no rules here.

use serde_json::Value;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;
use tauri::{AppHandle, Emitter, State};
use voidsteps_core::{location, Caller, Error, Row, Store};

/// How often to look for changes made by an agent or another window.
const WATCH: Duration = Duration::from_millis(500);

/// Opened on the first call, so a database that cannot be opened is an answer
/// the app can show rather than a crash at startup.
#[derive(Clone, Default)]
pub struct Core(Arc<Mutex<Option<Store>>>);

impl Core {
    fn lock(&self) -> MutexGuard<'_, Option<Store>> {
        // A panic mid-call rolled its transaction back, so the store is sound.
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn call(&self, name: &str, args: &Row) -> voidsteps_core::Result<Value> {
        let mut store = self.lock();
        if store.is_none() {
            *store = Some(Store::open(&database()?)?);
        }
        let store = store.as_mut().ok_or(Error::NotReady)?;
        let reply = store.call(name, args, &Caller::default())?;
        Ok(serde_json::json!({ "value": reply.value, "changed": reply.changed }))
    }
}

fn database() -> voidsteps_core::Result<PathBuf> {
    location::default_database()
        .ok_or_else(|| Error::Rule("VoidSteps could not find your data folder.".into()))
}

/// Async, so a slow disk never freezes the window.
#[tauri::command(async)]
pub fn core_call(core: State<'_, Core>, name: String, args: Row) -> Result<Value, Value> {
    core.call(&name, &args).map_err(|e| e.to_json())
}

/// This program, for the command that connects an agent to it.
#[tauri::command]
pub fn program_path() -> Result<String, String> {
    let path = std::env::current_exe().map_err(|e| e.to_string())?;
    Ok(path.to_string_lossy().into_owned())
}

/// Tell the webview when something else changed the database.
pub fn watch(app: AppHandle, core: Core) {
    std::thread::spawn(move || loop {
        std::thread::sleep(WATCH);
        let tables = core.lock().as_mut().map(Store::outside_changes);
        if let Some(Ok(tables)) = tables {
            if !tables.is_empty() {
                let _ = app.emit("core-changed", tables);
            }
        }
    });
}
