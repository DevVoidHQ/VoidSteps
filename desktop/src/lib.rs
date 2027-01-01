mod core;

/// Serve an agent over standard input and output until it hangs up.
pub fn serve_agent() -> i32 {
    voidsteps_core::mcp::serve(env!("CARGO_PKG_VERSION"))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let core = core::Core::default();
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .manage(core.clone())
        .invoke_handler(tauri::generate_handler![
            core::core_call,
            core::program_path
        ])
        .setup(move |app| {
            core::watch(app.handle().clone(), core);
            Ok(())
        });

    // The update check is the app's only network call, and it lives on the
    // Rust side, so the webview's CSP stays closed to every origin.
    #[cfg(desktop)]
    let builder = builder
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init());

    builder
        .run(tauri::generate_context!())
        .expect("error while running VoidSteps");
}
