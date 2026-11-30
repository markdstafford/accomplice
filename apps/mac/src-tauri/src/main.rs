#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod connection;
mod local_service_settings;
mod power;
mod startup;

use tauri::{
    menu::{MenuBuilder, MenuItem, SubmenuBuilder},
    Emitter, Manager, RunEvent,
};

const SETTINGS: &str = "settings";

// This command takes no URL from the WebView.
#[tauri::command]
async fn open_slack_setup() -> Result<(), &'static str> {
    tauri::async_runtime::spawn_blocking(|| {
        std::process::Command::new("/usr/bin/open")
            .arg("https://api.slack.com/apps")
            .status()
            .ok()
            .filter(|status| status.success())
            .map(|_| ())
            .ok_or("browser-unavailable")
    })
    .await
    .map_err(|_| "browser-unavailable")?
}

// Generate the context once: on macOS this macro also embeds the Info.plist
// symbol. Tests use the same capability manifest with the mock runtime.
fn app_context<R: tauri::Runtime>() -> tauri::Context<R> {
    tauri::generate_context!()
}

fn main() {
    startup::install_capability_failure_hook();
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_http::init())
        .invoke_handler(tauri::generate_handler![
            connection::connection_info,
            connection::start_service,
            open_slack_setup
        ])
        .menu(|app| {
            let settings = MenuItem::with_id(app, SETTINGS, "Settings…", true, Some("Cmd+,"))?;
            let app_menu = SubmenuBuilder::new(app, "Accomplice")
                .about(None)
                .separator()
                .item(&settings)
                .separator()
                .quit()
                .build()?;
            let edit = SubmenuBuilder::new(app, "Edit")
                .undo()
                .redo()
                .separator()
                .cut()
                .copy()
                .paste()
                .select_all()
                .build()?;
            MenuBuilder::new(app).items(&[&app_menu, &edit]).build()
        })
        .on_menu_event(|app, event| {
            if event.id().as_ref() == SETTINGS {
                let _ = app.emit_to("main", "open-settings", ());
            }
        })
        .setup(|app| {
            // Resolve once, off the event loop, before any WebView IPC.
            let connection = tauri::async_runtime::block_on(tauri::async_runtime::spawn_blocking(
                connection::Connection::discover,
            ))?;
            startup::open_main(app, connection, |capability| app.add_capability(capability))?;
            Ok(())
        })
        .build(app_context())
        .expect("failed to build Accomplice");
    let mut power = None;
    app.run(move |handle, event| match event {
        RunEvent::Ready => power = Some(power::observe_workspace(handle.clone())),
        RunEvent::Exit => drop(power.take()),
        _ => {}
    });
}
