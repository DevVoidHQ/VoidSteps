// Prevents an extra console window on Windows in release.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // `voidsteps mcp` serves an agent over standard input and output. It opens
    // no window and works whether or not the app is running.
    if std::env::args().nth(1).as_deref() == Some("mcp") {
        std::process::exit(voidsteps_lib::serve_agent());
    }
    voidsteps_lib::run()
}
