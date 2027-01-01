#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod app_icon;
mod connection;
mod local_service_settings;
mod markdown_link;
mod power;
// Use the same command registration for the app and the mock IPC harness.
macro_rules! app_commands {
    ($($additional:path),* $(,)?) => {
        tauri::generate_handler![
            crate::connection::connection_info,
            crate::connection::start_service,
            crate::connection::installed_health,
            crate::connection::replacement_display,
            crate::connection::update::release_update,
            crate::connection::update::cancel_update,
            crate::connection::update::resume_update,
            crate::connection::update::open_release_changelog,
            crate::connection::show_in_applications,
            crate::markdown_link::open_markdown_link,
            crate::open_source_place,
            $($additional),*
        ]
    };
}
mod startup;

use tauri::{
    menu::{MenuBuilder, MenuItem, SubmenuBuilder},
    Emitter, Manager, RunEvent,
};

const SETTINGS: &str = "settings";
const SHORTCUTS: &str = "keyboard-shortcuts";
const UNDO_CHOICE: &str = "undo-choice";

struct ShortcutMenus {
    settings: MenuItem<tauri::Wry>,
    shortcuts: MenuItem<tauri::Wry>,
}

fn shortcut_title(base: &str, hint: &str) -> Option<String> {
    if hint.chars().count() > 96
        || !hint
            .chars()
            .all(|ch| matches!(ch, ' '..='~' | '⌘' | '⇧' | '⌃'))
    {
        return None;
    }
    Some(if hint.is_empty() {
        base.to_owned()
    } else {
        format!("{base} ({hint})")
    })
}

// This is not a general menu API. Only the two shortcut labels can change.
#[tauri::command]
fn update_shortcut_hints(
    window: tauri::WebviewWindow,
    menus: tauri::State<'_, ShortcutMenus>,
    settings: String,
    shortcuts: String,
) -> Result<(), &'static str> {
    if window.label() != "main" {
        return Err("not-main-window");
    }
    let settings = shortcut_title("Settings…", &settings).ok_or("invalid-shortcut-hint")?;
    let shortcuts =
        shortcut_title("Keyboard shortcuts", &shortcuts).ok_or("invalid-shortcut-hint")?;
    menus
        .settings
        .set_text(settings)
        .map_err(|_| "menu-unavailable")?;
    menus
        .shortcuts
        .set_text(shortcuts)
        .map_err(|_| "menu-unavailable")
}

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

// Accept only canonical Slack message permalinks, never a general shell URL.
fn is_slack_permalink(url: &str) -> bool {
    let Some((channel, message)) = url
        .strip_prefix("https://app.slack.com/archives/")
        .and_then(|rest| rest.split_once("/p"))
    else {
        return false;
    };
    (1..=32).contains(&channel.len())
        && channel
            .bytes()
            .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit())
        && (7..=24).contains(&message.len())
        && message.bytes().all(|b| b.is_ascii_digit())
}

fn is_slack_place(url: &str) -> bool {
    url.strip_prefix("https://app.slack.com/archives/")
        .is_some_and(|id| {
            (1..=32).contains(&id.len())
                && id
                    .bytes()
                    .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit())
        })
}

#[tauri::command]
async fn open_source_place<R: tauri::Runtime>(
    window: tauri::Window<R>,
    url: String,
) -> Result<(), &'static str> {
    if window.label() != "main" {
        return Err("not-main-window");
    }
    if !is_slack_place(&url) {
        return Err("invalid-source-url");
    }
    open_slack_url(url).await
}

#[tauri::command]
async fn open_source(window: tauri::Window, url: String) -> Result<(), &'static str> {
    if window.label() != "main" {
        return Err("not-main-window");
    }
    if !is_slack_permalink(&url) {
        return Err("invalid-source-url");
    }
    open_slack_url(url).await
}

async fn open_slack_url(url: String) -> Result<(), &'static str> {
    tauri::async_runtime::spawn_blocking(move || {
        std::process::Command::new("/usr/bin/open")
            .arg(url)
            .status()
            .ok()
            .filter(|status| status.success())
            .map(|_| ())
            .ok_or("browser-unavailable")
    })
    .await
    .map_err(|_| "browser-unavailable")?
}

#[test]
fn opens_only_canonical_slack_place_links() {
    assert!(is_slack_place("https://app.slack.com/archives/C999"));
    assert!(is_slack_place(&format!(
        "https://app.slack.com/archives/{}",
        "C".repeat(32)
    )));
    for invalid in [
        "http://app.slack.com/archives/C999",
        "https://app.slack.com.evil/archives/C999",
        "https://user@app.slack.com/archives/C999",
        "https://app.slack.com:443/archives/C999",
        "https://app.slack.com/archives/",
        "https://app.slack.com/archives/C999/",
        "https://app.slack.com/archives/C999/p1234567",
        "https://app.slack.com/archives/c999",
        "https://app.slack.com/archives/%43999",
        "https://app.slack.com/archives/C999?foo",
        "https://app.slack.com/archives/C999#foo",
        "https://app.slack.com/archives/C999\n",
        "https://app.slack.com/archives/ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456",
    ] {
        assert!(!is_slack_place(invalid), "{invalid}");
    }
}

#[cfg(test)]
#[test]
fn opens_only_canonical_slack_message_links() {
    assert!(is_slack_permalink(
        "https://app.slack.com/archives/C999/p1234567890123456"
    ));
    for invalid in [
        "http://app.slack.com/archives/C999/p1234567890123456",
        "https://app.slack.com.example.com/archives/C999/p1234567890123456",
        "https://app.slack.com/archives/C999/p1234567890123456?thread=x",
        "https://app.slack.com/archives/C999/p%311234567890123456",
        "https://app.slack.com/archives/../p1234567890123456",
    ] {
        assert!(!is_slack_permalink(invalid));
    }
}

// Generate the context once: on macOS this macro also embeds the Info.plist
// symbol. Tests use the same capability manifest with the mock runtime.
fn app_context<R: tauri::Runtime>() -> tauri::Context<R> {
    tauri::generate_context!()
}

fn main() {
    let args: Vec<_> = std::env::args_os().skip(1).collect();
    if cfg!(feature = "installed") && args.len() == 1 && args[0] == "--release-version" {
        println!("{}", connection::release_version());
        return;
    }
    if let Some(result) = connection::maintenance_cli(&args) {
        if let Err(error) = result {
            eprintln!("Background service maintenance did not complete: {error:?}");
            std::process::exit(1);
        }
        if !args.get(1).is_some_and(|command| {
            matches!(
                command.to_str(),
                Some(
                    "probe-replacement"
                        | "request-start-after-replacement"
                        | "resume-start-after-replacement"
                        | "observe-start-after-replacement"
                        | "retire-replacement"
                        | "recovery-boot"
                )
            )
        }) && !args.first().is_some_and(|command| {
            command == "maintenance-process-start" || command == "maintenance-data-identity"
        }) {
            println!("Background service maintenance completed.");
        }
        return;
    }
    startup::install_capability_failure_hook();
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_http::init())
        .manage(connection::update::Updater::default())
        .invoke_handler(app_commands![
            connection::background_status,
            connection::remove_background_service,
            connection::setup_background_service,
            connection::open_login_items,
            open_slack_setup,
            open_source,
            update_shortcut_hints,
            app_icon::set_app_icon
        ])
        .menu(|app| {
            let settings = MenuItem::with_id(app, SETTINGS, "Settings…", true, None::<&str>)?;
            let app_menu = SubmenuBuilder::new(app, "Accomplice")
                .about(None)
                .separator()
                .item(&settings)
                .separator()
                .quit()
                .build()?;
            // Keep the platform's native text Undo. Choice Undo uses the
            // WebView registry for keyboard input, so this entry has no accelerator.
            let undo_choice =
                MenuItem::with_id(app, UNDO_CHOICE, "Undo item action", true, None::<&str>)?;
            let edit = SubmenuBuilder::new(app, "Edit")
                .undo()
                .redo()
                .separator()
                .item(&undo_choice)
                .separator()
                .cut()
                .copy()
                .paste()
                .select_all()
                .build()?;
            let shortcuts =
                MenuItem::with_id(app, SHORTCUTS, "Keyboard shortcuts", true, None::<&str>)?;
            let help = SubmenuBuilder::new(app, "Help").item(&shortcuts).build()?;
            app.manage(ShortcutMenus {
                settings,
                shortcuts,
            });
            MenuBuilder::new(app)
                .items(&[&app_menu, &edit, &help])
                .build()
        })
        .on_menu_event(|app, event| {
            let name = match event.id().as_ref() {
                SETTINGS => "open-settings",
                SHORTCUTS => "open-shortcuts",
                UNDO_CHOICE => "undo-choice",
                _ => return,
            };
            let _ = app.emit_to("main", name, ());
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

#[cfg(test)]
mod shortcut_menu_tests {
    use super::shortcut_title;

    #[test]
    fn accepts_only_bounded_display_text() {
        assert_eq!(
            shortcut_title("Settings…", "⌘,"),
            Some("Settings… (⌘,)".to_owned())
        );
        assert_eq!(
            shortcut_title("Keyboard shortcuts", ""),
            Some("Keyboard shortcuts".to_owned())
        );
        for bad in ["J\nK", "J\tK", "J\u{202e}K", &"J".repeat(97)] {
            assert_eq!(shortcut_title("Settings…", bad), None);
        }
    }
}
