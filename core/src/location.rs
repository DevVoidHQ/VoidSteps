//! Where the database lives. The app and the agent command must agree.

use std::path::PathBuf;

/// Matches `identifier` in desktop/tauri.conf.json, which names the data folder.
pub const APP_ID: &str = "com.devvoid.voidsteps";

/// `VOIDSTEPS_DB` overrides the file, for development and tests.
pub fn database_override() -> Option<PathBuf> {
    std::env::var_os("VOIDSTEPS_DB")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
}

/// The same folder Tauri's `app_data_dir` returns on each desktop platform.
pub fn default_database() -> Option<PathBuf> {
    if let Some(path) = database_override() {
        return Some(path);
    }
    let var = |name| {
        std::env::var_os(name)
            .filter(|v| !v.is_empty())
            .map(PathBuf::from)
    };
    let data = if cfg!(target_os = "macos") {
        var("HOME")?.join("Library/Application Support")
    } else if cfg!(windows) {
        var("APPDATA")?
    } else {
        var("XDG_DATA_HOME").or_else(|| Some(var("HOME")?.join(".local/share")))?
    };
    let folder = data.join(APP_ID);
    // A development build must never touch the data of the installed app.
    let folder = if cfg!(debug_assertions) {
        folder.join("dev")
    } else {
        folder
    };
    Some(folder.join("voidsteps.db"))
}
