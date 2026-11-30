// Copyright 2019-2023 Tauri Programme within The Commons Conservancy
// SPDX-License-Identifier: Apache-2.0
// SPDX-License-Identifier: MIT

//! Access the HTTP client written in Rust.
pub use reqwest;
use tauri::{
    Runtime,
    plugin::{Builder, TauriPlugin},
};

pub use error::{Error, Result};

mod commands;
mod error;
mod scope;
/// Initializes the Accomplice-patched HTTP plugin.
pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("http")
        .invoke_handler(tauri::generate_handler![
            commands::fetch,
            commands::fetch_cancel,
            commands::fetch_send,
            commands::fetch_read_body,
            commands::fetch_cancel_body,
        ])
        .build()
}
