//! The VoidSteps core: one SQLite database and every rule that changes it.
//!
//! Nothing here may depend on Tauri, macOS or a window. The desktop app, the
//! agent command and the tests all call the same [`Store::call`].

mod api;
mod error;
pub mod location;
pub mod mcp;
mod move_in;
mod recurrence;
mod rules;
mod schema;
mod snapshot;
mod store;
mod undo;

pub use api::Reply;
pub use error::{Error, Result};
pub use store::{Access, Caller, Store, Tx};

/// A stored row, in the shape the app has always used: absent means unset.
pub type Row = serde_json::Map<String, serde_json::Value>;
