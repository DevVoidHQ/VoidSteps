use serde_json::{json, Value};

pub type Result<T> = std::result::Result<T, Error>;

#[derive(Debug)]
pub enum Error {
    /// A rule said no. The text is written for the person.
    Rule(String),
    /// Rows that do not fit the schema, found while moving data in.
    InvalidRows(Vec<String>),
    /// The file was written by a newer build.
    Newer,
    /// The app has not moved its data into this file yet.
    NotReady,
    Sql(rusqlite::Error),
    Io(std::io::Error),
}

impl Error {
    pub fn code(&self) -> &'static str {
        match self {
            Error::Rule(_) => "rule",
            Error::InvalidRows(_) => "invalid_rows",
            Error::Newer => "newer",
            Error::NotReady => "not_ready",
            Error::Sql(_) | Error::Io(_) => "storage",
        }
    }

    pub fn to_json(&self) -> Value {
        let rows = match self {
            Error::InvalidRows(rows) => rows.clone(),
            _ => vec![],
        };
        json!({ "code": self.code(), "message": self.to_string(), "rows": rows })
    }
}

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Error::Rule(m) => f.write_str(m),
            Error::InvalidRows(rows) if rows.len() == 1 => {
                write!(f, "1 row could not be read: {}", rows[0])
            }
            Error::InvalidRows(rows) => write!(
                f,
                "{} rows could not be read. The first: {}",
                rows.len(),
                rows[0]
            ),
            Error::Newer => f.write_str(
                "This data was written by a newer version of VoidSteps. Update the app first.",
            ),
            Error::NotReady => f.write_str("VoidSteps has not been set up yet. Open the app once."),
            Error::Sql(e) => write!(f, "The database reported an error: {e}"),
            Error::Io(e) => write!(f, "A file could not be written or read: {e}"),
        }
    }
}

impl std::error::Error for Error {}

impl From<rusqlite::Error> for Error {
    fn from(e: rusqlite::Error) -> Self {
        Error::Sql(e)
    }
}

impl From<std::io::Error> for Error {
    fn from(e: std::io::Error) -> Self {
        Error::Io(e)
    }
}

/// `Err` with a message meant to be shown as is.
pub fn rule<T>(message: impl Into<String>) -> Result<T> {
    Err(Error::Rule(message.into()))
}
