use std::process::Command;

use serde_json::{json, Value};
use tauri::{
    ipc::{CallbackFn, InvokeBody, InvokeResponseBody},
    test::{get_ipc_response, mock_builder, MockRuntime, INVOKE_KEY},
    webview::InvokeRequest,
    WebviewWindow,
};

use super::*;
use crate::connection::NativeError;

fn app() -> App<MockRuntime> {
    mock_builder()
        .plugin(tauri_plugin_http::init())
        .invoke_handler(app_commands![])
        .build(crate::app_context())
        .unwrap()
}

fn invoke(
    window: &WebviewWindow<MockRuntime>,
    cmd: &str,
    client_config: Option<&str>,
    body: Value,
) -> Result<InvokeResponseBody, Value> {
    let packaged = "tauri://localhost".parse().unwrap();
    let caller = if tauri::is_dev() {
        window
            .app_handle()
            .config()
            .build
            .dev_url
            .clone()
            .unwrap_or(packaged)
    } else {
        packaged
    };
    invoke_from(window, cmd, caller, client_config, body)
}

fn invoke_from(
    window: &WebviewWindow<MockRuntime>,
    cmd: &str,
    caller: tauri_plugin_http::reqwest::Url,
    client_config: Option<&str>,
    body: Value,
) -> Result<InvokeResponseBody, Value> {
    let mut request = InvokeRequest {
        cmd: cmd.into(),
        callback: CallbackFn(0),
        error: CallbackFn(1),
        url: caller,
        body: InvokeBody::Json(body),
        headers: Default::default(),
        invoke_key: INVOKE_KEY.into(),
    };
    if let Some(url) = client_config {
        // Raw JSON is sufficient for the plugin's percent decoder for these URLs.
        request.headers.insert(
            "client-config",
            json!({"method": "GET", "url": url, "headers": []})
                .to_string()
                .parse()
                .unwrap(),
        );
    }
    get_ipc_response(window, request)
}

fn fetch(window: &WebviewWindow<MockRuntime>, url: &str) -> Result<InvokeResponseBody, Value> {
    invoke(window, "plugin:http|fetch", Some(url), json!([]))
}

#[test]
fn preview_opener_ipc_permissions_are_main_only() {
    let app = app();
    open_main(
        &app,
        Connection::new(Ok("http://127.0.0.1:43129".into()), 0),
        |capability| app.add_capability(capability),
    )
    .unwrap();
    let main = app.get_webview_window("main").unwrap();
    let other = WebviewWindowBuilder::new(&app, "secondary", Default::default())
        .build()
        .unwrap();
    let body = json!({"url": "file:///tmp/synthetic"});
    assert_eq!(
        invoke(&main, "open_markdown_link", None, body.clone()).unwrap_err(),
        json!("invalid-markdown-url")
    );
    let denied = invoke(&other, "open_markdown_link", None, body).unwrap_err();
    assert!(denied.as_str().unwrap().contains("not allowed"), "{denied}");
    assert_eq!(
        invoke(
            &main,
            "open_source_place",
            None,
            json!({"url": "file:///tmp/synthetic"})
        )
        .unwrap_err(),
        json!("invalid-source-url")
    );
    let denied = invoke(
        &other,
        "open_source_place",
        None,
        json!({"url": "https://app.slack.com/archives/C999"}),
    )
    .unwrap_err();
    assert!(denied.as_str().unwrap().contains("not allowed"), "{denied}");
}

#[test]
fn runtime_scope_matches_only_the_resolved_origin_in_main() {
    for (port, other_port) in [(43129, 43130), (80, 81)] {
        let app = app();
        let origin = format!("http://127.0.0.1:{port}");
        open_main(&app, Connection::new(Ok(origin.clone()), 0), |capability| {
            app.add_capability(capability)
        })
        .unwrap();
        let main = app.get_webview_window("main").unwrap();
        let other = WebviewWindowBuilder::new(&app, "secondary", Default::default())
            .build()
            .unwrap();

        // The first IPC validates and prepares the request without sending it.
        // Cancel each unsent request rather than invoking fetch_send.
        for url in [
            format!("{origin}/health"),
            format!("{origin}/v1/stream?view=scratch"),
            format!("{origin}/v1/items/r-test/preview/emoji?view=local-all"),
            if port == 80 {
                "http://127.0.0.1/v1/scratch".into()
            } else {
                format!("{origin}/v1/scratch")
            },
        ] {
            let rid = fetch(&main, &url).unwrap().deserialize::<u32>().unwrap();
            invoke(
                &main,
                "plugin:http|fetch_cancel",
                None,
                json!({ "rid": rid }),
            )
            .unwrap();
            assert!(invoke(&main, "plugin:http|fetch_send", None, json!({ "rid": rid })).is_err());
        }
        for url in [
            format!("http://127.0.0.1:{other_port}/health"),
            format!("https://127.0.0.1:{port}/health"),
            format!("http://localhost:{port}/health"),
            format!("http://127.0.0.2:{port}/health"),
        ] {
            let error = fetch(&main, &url).unwrap_err();
            assert!(error
                .as_str()
                .unwrap()
                .starts_with("url not allowed on the configured scope"));
        }
        assert!(fetch(&other, &format!("{origin}/health")).is_err());
        assert!(invoke_from(
            &main,
            "plugin:http|fetch",
            origin.parse().unwrap(),
            Some(&format!("{origin}/health")),
            json!([]),
        )
        .is_err());
        assert!(fetch(&main, "data:text/plain,no-scope").is_err());
    }
}

#[test]
fn invalid_settings_open_the_window_without_transport_or_native_side_effects() {
    for (error, wire_error) in [
        (NativeError::InvalidPort, "invalid-port"),
        (NativeError::ConflictingPort, "conflicting-port"),
    ] {
        let app = app();
        open_main(&app, Connection::new(Err(error), 0), |_| {
            panic!("invalid settings must not register any capability")
        })
        .unwrap();
        let main = app.get_webview_window("main").unwrap();
        for command in ["connection_info", "start_service"] {
            assert_eq!(
                invoke(&main, command, None, json!({})).unwrap_err(),
                wire_error
            );
        }
        let error = fetch(&main, "http://127.0.0.1:43129/health").unwrap_err();
        assert!(error.as_str().unwrap().contains("not allowed"));
    }
}

#[test]
fn registration_failure_exits_with_one_line_before_window_creation() {
    const CHILD: &str = "ACCOMPLICE_TEST_REGISTRATION_FAILURE_CHILD";
    if let Ok(failure) = std::env::var(CHILD) {
        install_capability_failure_hook();
        let app = app();
        let _ = open_main(
            &app,
            Connection::new(Ok("http://127.0.0.1:43129".into()), 0),
            |capability| {
                if !app.webview_windows().is_empty() || app.try_state::<Connection>().is_some() {
                    std::process::exit(2);
                }
                match failure.as_str() {
                    "error" => Err(tauri::Error::UnknownPath),
                    "acl" => {
                        app.add_capability(capability.permission("http:allow-missing-for-test"))
                    }
                    _ => std::process::exit(2),
                }
            },
        );
        panic!("startup returned instead of exiting");
    }

    for failure in ["error", "acl"] {
        let output = Command::new(std::env::current_exe().unwrap())
            .env(CHILD, failure)
            .args([
                "--quiet",
                "--nocapture",
                "--exact",
                "startup::tests::registration_failure_exits_with_one_line_before_window_creation",
            ])
            .output()
            .unwrap();
        assert_eq!(output.status.code(), Some(1));
        assert_eq!(
            output.stderr,
            b"native-http-capability-registration-failed\n"
        );
    }
}

#[test]
fn main_window_uses_native_controls_with_an_overlay_and_a_fixed_system_title() {
    let app = app();
    let window = &app.config().app.windows[0];
    assert_eq!(window.title, "Accomplice");
    assert!(window.hidden_title);
    assert!(window.decorations && window.resizable);
    assert_eq!(window.title_bar_style, tauri::TitleBarStyle::Overlay);
    // With the overlay, Tauri inset 22 puts the button centers at 20 pt.
    let position = window.traffic_light_position.as_ref().unwrap();
    assert_eq!((position.x, position.y), (16.0, 22.0));
}
