use std::cell::Cell;

use tauri::{
    ipc::CapabilityBuilder,
    webview::{NewWindowResponse, WebviewWindowBuilder},
    App, Manager, Runtime,
};

use crate::connection::Connection;

thread_local! {
    static REGISTERING_CAPABILITY: Cell<bool> = const { Cell::new(false) };
}

fn capability_failed() -> ! {
    eprintln!("native-http-capability-registration-failed");
    std::process::exit(1);
}

pub(crate) fn install_capability_failure_hook() {
    // Tauri 2.13 unwraps its ACL resolution even though add_capability returns
    // Result. Handle that panic at the same boundary, without printing the
    // upstream error. Leave panics outside this startup operation alone.
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        if REGISTERING_CAPABILITY.try_with(Cell::get).unwrap_or(false) {
            capability_failed();
        }
        previous(info);
    }));
}

fn http_capability(origin: &str) -> CapabilityBuilder {
    // Settings generate a canonical IPv4 URL. URL serialization elides port 80;
    // the plugin's URLPattern treats that as the HTTP default, not a wildcard.
    let url = tauri_plugin_http::reqwest::Url::parse(origin)
        .expect("connection discovery must generate a URL");
    CapabilityBuilder::new("main-native-http")
        .window("main")
        .permission_scoped(
            "http:allow-fetch",
            vec![url.origin().ascii_serialization()],
            Vec::<String>::new(),
        )
        .permission("http:allow-fetch-send")
        .permission("http:allow-fetch-read-body")
        .permission("http:allow-fetch-cancel")
        .permission("http:allow-fetch-cancel-body")
}

pub(crate) fn open_main<R: Runtime>(
    app: &App<R>,
    connection: Connection,
    register: impl FnOnce(CapabilityBuilder) -> tauri::Result<()>,
) -> tauri::Result<()> {
    if let Ok(origin) = connection.origin() {
        REGISTERING_CAPABILITY.set(true);
        let registered = register(http_capability(origin));
        REGISTERING_CAPABILITY.set(false);
        if registered.is_err() {
            capability_failed();
        }
    }
    app.manage(connection);
    let dev_url = app.config().build.dev_url.clone();
    let window = &app.config().app.windows[0];
    WebviewWindowBuilder::from_config(app, window)?
        .on_navigation(move |url| {
            if !url.username().is_empty() || url.password().is_some() {
                return false;
            }
            if tauri::is_dev() {
                if let Some(dev_url) = &dev_url {
                    return url.origin() == dev_url.origin();
                }
            }
            url.scheme() == "tauri" && url.host_str() == Some("localhost") && url.port().is_none()
        })
        .on_new_window(|_, _| NewWindowResponse::Deny)
        .build()?;
    Ok(())
}

#[cfg(test)]
mod tests;
