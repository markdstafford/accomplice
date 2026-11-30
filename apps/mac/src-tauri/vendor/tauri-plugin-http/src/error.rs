// Copyright 2019-2023 Tauri Programme within The Commons Conservancy
// SPDX-License-Identifier: Apache-2.0
// SPDX-License-Identifier: MIT

use serde::{Serialize, Serializer};
use url::Url;

/// Errors that can happen while using the HTTP plugin.
///
/// The error is serialized to the frontend as its [`Display`](std::fmt::Display) string.
#[derive(Debug, thiserror::Error)]
pub enum Error {
    /// JSON serialization or deserialization error.
    #[error(transparent)]
    Json(#[from] serde_json::Error),
    /// Error from the underlying [`reqwest`] client, raised while building the client, sending the
    /// request or reading the response body.
    #[error(transparent)]
    Network(#[from] reqwest::Error),
    /// Error from the [`http`] crate, raised when handling HTTP types.
    #[error(transparent)]
    Http(#[from] http::Error),
    /// A header name given by the frontend is not a valid HTTP header name.
    #[error(transparent)]
    HttpInvalidHeaderName(#[from] http::header::InvalidHeaderName),
    /// A header value is not a valid HTTP header value.
    #[error(transparent)]
    HttpInvalidHeaderValue(#[from] http::header::InvalidHeaderValue),
    /// URL not allowed by the scope.
    #[error("url not allowed on the configured scope: {0}")]
    UrlNotAllowed(Url),
    /// Failed to parse a URL.
    #[error(transparent)]
    UrlParseError(#[from] url::ParseError),
    /// HTTP method error.
    #[error(transparent)]
    HttpMethod(#[from] http::method::InvalidMethod),
    /// The requested URL uses an unsupported scheme. Only `http` and `https` are handled.
    #[error("scheme {0} not supported")]
    SchemeNotSupport(String),
    /// The request or active response was aborted by the frontend.
    #[error("Request canceled")]
    RequestCanceled,
    /// Error from the Tauri APIs, raised for instance while resolving a path or while reading the
    /// webview resource table.
    #[error(transparent)]
    Tauri(#[from] tauri::Error),
    // TODO(v3): remove this
    /// A value is not valid UTF-8. No longer returned by this plugin: response header values are
    /// forwarded to the frontend as byte strings.
    #[error(transparent)]
    Utf8(#[from] std::string::FromUtf8Error),
}

impl Serialize for Error {
    fn serialize<S>(&self, serializer: S) -> std::result::Result<S::Ok, S::Error>
    where
        S: Serializer,
    {
        serializer.serialize_str(self.to_string().as_ref())
    }
}

/// Alias for a [`Result`](std::result::Result) with the error type [`Error`].
pub type Result<T> = std::result::Result<T, Error>;
