// Copyright 2019-2023 Tauri Programme within The Commons Conservancy
// SPDX-License-Identifier: Apache-2.0
// SPDX-License-Identifier: MIT

use std::{borrow::Cow, future::Future, pin::Pin, str::FromStr, sync::Arc, time::Duration};

use http::{HeaderMap, HeaderName, HeaderValue, Method, header};
use reqwest::redirect::Policy;
use serde::{Deserialize, Serialize, de::Error as _};
use tauri::{
    Manager, ResourceId, ResourceTable, Runtime, Webview,
    async_runtime::Mutex,
    command,
    ipc::{CommandScope, GlobalScope, InvokeBody},
};
use tokio::sync::{
    oneshot::{Receiver, Sender, channel},
    watch,
};

use crate::{
    Error, Result,
    scope::{Entry, Scope},
};

const HTTP_USER_AGENT: &str = concat!(env!("CARGO_PKG_NAME"), "/", env!("CARGO_PKG_VERSION"),);

struct ReqwestResponse {
    response: Mutex<reqwest::Response>,
    cancelled: watch::Sender<bool>,
}

impl ReqwestResponse {
    fn new(response: reqwest::Response) -> Self {
        Self {
            response: Mutex::new(response),
            cancelled: watch::channel(false).0,
        }
    }

    async fn chunk(&self) -> crate::Result<Option<Vec<u8>>> {
        let mut cancelled = self.cancelled.subscribe();
        tokio::select! {
            biased;
            _ = cancelled.wait_for(|cancelled| *cancelled) => Err(Error::RequestCanceled),
            chunk = async { self.response.lock().await.chunk().await } => {
                Ok(chunk?.map(|chunk| chunk.to_vec()))
            }
        }
    }
}

impl tauri::Resource for ReqwestResponse {
    fn close(self: Arc<Self>) {
        // Closing the table entry alone does not interrupt an in-flight read
        // holding another Arc. Wake that read so the response can be dropped.
        self.cancelled.send_replace(true);
    }
}

type CancelableResponseResult = Result<reqwest::Response>;
type CancelableResponseFuture =
    Pin<Box<dyn Future<Output = CancelableResponseResult> + Send + Sync>>;

struct FetchRequest {
    fut: Mutex<CancelableResponseFuture>,
    abort_tx_rid: ResourceId,
    abort_rx_rid: ResourceId,
}
impl tauri::Resource for FetchRequest {}

struct AbortSender(Sender<()>);
impl tauri::Resource for AbortSender {}

impl AbortSender {
    fn abort(self) {
        let _ = self.0.send(());
    }
}

struct AbortReceiver(Receiver<()>);
impl tauri::Resource for AbortReceiver {}

trait AddRequest {
    fn add_request(&mut self, fut: CancelableResponseFuture) -> ResourceId;
}

impl AddRequest for ResourceTable {
    fn add_request(&mut self, fut: CancelableResponseFuture) -> ResourceId {
        let (tx, rx) = channel::<()>();
        let (tx, rx) = (AbortSender(tx), AbortReceiver(rx));
        let req = FetchRequest {
            fut: Mutex::new(fut),
            abort_tx_rid: self.add(tx),
            abort_rx_rid: self.add(rx),
        };
        self.add(req)
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FetchResponse {
    status: u16,
    status_text: String,
    headers: Vec<(String, String)>,
    url: String,
    rid: ResourceId,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClientConfig {
    method: String,
    url: url::Url,
    headers: Vec<(String, String)>,
    connect_timeout: Option<u64>,
}

/// IPC header carrying the percent-encoded JSON [`ClientConfig`].
const CLIENT_CONFIG_HEADER: &str = "client-config";

/// Reads the options from the IPC header.
fn read_client_config(headers: &HeaderMap) -> serde_json::Result<ClientConfig> {
    let header = headers
        .get(CLIENT_CONFIG_HEADER)
        .ok_or_else(|| serde_json::Error::custom("missing client-config header"))?;
    let header: Cow<'_, [u8]> = percent_encoding::percent_decode(header.as_bytes()).into();
    serde_json::from_slice(&header)
}

// Used by the IPC command and transport tests. No caller-controlled setting
// may re-enable proxies (including system/environment defaults) or redirects.
fn prepare_request(
    config: ClientConfig,
    data: Option<Vec<u8>>,
    webview_url: Option<url::Url>,
) -> crate::Result<(reqwest::Client, reqwest::Request)> {
    let ClientConfig {
        method,
        url,
        headers: headers_raw,
        connect_timeout,
    } = config;
    let method = Method::from_bytes(method.as_bytes())?;
    let mut headers = HeaderMap::new();
    for (name, value) in headers_raw {
        let name = HeaderName::from_str(&name)?;
        if is_unsafe_header(&name) {
            continue;
        }
        headers.append(name, byte_string_to_header_value(&value)?);
    }

    let mut builder = reqwest::ClientBuilder::new()
        .no_proxy()
        .redirect(Policy::none());
    if let Some(timeout) = connect_timeout {
        builder = builder.connect_timeout(Duration::from_millis(timeout));
    }
    let client = builder.build()?;
    let mut request = client.request(method.clone(), url);

    if data.is_none() && matches!(method, Method::POST | Method::PUT) {
        headers.append(header::CONTENT_LENGTH, HeaderValue::from_static("0"));
    }

    if headers.contains_key(header::RANGE) {
        headers.append(
            header::ACCEPT_ENCODING,
            HeaderValue::from_static("identity"),
        );
    }

    if !headers.contains_key(header::USER_AGENT) {
        headers.append(
            header::USER_AGENT,
            HeaderValue::from_static(HTTP_USER_AGENT),
        );
    }

    // Upstream default WebView Origin injection.
    if let Some(url) = webview_url {
        let origin = if url.scheme() == "tauri" {
            "tauri://localhost".to_string()
        } else {
            url.origin().ascii_serialization()
        };
        headers.append(header::ORIGIN, HeaderValue::from_str(&origin)?);
    }

    if let Some(data) = data {
        request = request.body(data);
    }

    let mut request = request.headers(headers).build()?;
    // Accomplice's service rejects even an empty Origin. Strip all values after
    // injection and never let the caller choose Host.
    request.headers_mut().remove(header::ORIGIN);
    request.headers_mut().remove(header::HOST);
    // Reqwest normally derives Host itself. For the canonical default port,
    // the URL omits :80 but the service guard requires the effective port.
    let target = request.url();
    if target.scheme() == "http" && target.port().is_none() {
        let host = &target[url::Position::BeforeHost..url::Position::AfterHost];
        let authority = HeaderValue::from_str(&format!("{host}:80"))?;
        request.headers_mut().insert(header::HOST, authority);
    }
    Ok((client, request))
}

#[command]
pub async fn fetch<R: Runtime>(
    webview: Webview<R>,
    request: tauri::ipc::Request<'_>,
    command_scope: CommandScope<Entry>,
    global_scope: GlobalScope<Entry>,
) -> crate::Result<ResourceId> {
    let config = read_client_config(request.headers())?;
    // Even though JS sends a raw payload, the postMessage fallback delivers a JSON array.
    let data = match request.body() {
        InvokeBody::Raw(data) => data.clone(),
        InvokeBody::Json(data) => Vec::<u8>::deserialize(data)?,
    };
    let data = (!data.is_empty()).then_some(data);

    if !matches!(config.url.scheme(), "http" | "https") {
        return Err(Error::SchemeNotSupport(config.url.scheme().to_string()));
    }

    let scope = Scope::new(
        command_scope
            .allows()
            .iter()
            .chain(global_scope.allows())
            .cloned()
            .collect(),
        command_scope
            .denies()
            .iter()
            .chain(global_scope.denies())
            .cloned()
            .collect(),
    );

    if !scope.is_allowed(&config.url) {
        return Err(Error::UrlNotAllowed(config.url));
    }

    let (client, request) = prepare_request(config, data, webview.url().ok())?;
    let fut = async move { client.execute(request).await.map_err(Error::Network) };

    Ok(webview.resources_table().add_request(Box::pin(fut)))
}

#[command]
pub fn fetch_cancel<R: Runtime>(webview: Webview<R>, rid: ResourceId) -> crate::Result<()> {
    let mut resources_table = webview.resources_table();
    // Also release the unsent request when abort wins before fetch_send.
    let req = resources_table.take::<FetchRequest>(rid)?;
    let _ = resources_table.take::<AbortReceiver>(req.abort_rx_rid);
    let abort_tx = resources_table.take::<AbortSender>(req.abort_tx_rid)?;
    if let Some(abort_tx) = Arc::into_inner(abort_tx) {
        abort_tx.abort();
    }
    Ok(())
}

// Header values are byte strings. Decode as ISO-8859-1 so the raw bytes survive
// as a valid ByteString for `new Headers()` on the JS side.
fn header_value_to_byte_string(value: &HeaderValue) -> String {
    value.as_bytes().iter().map(|&b| b as char).collect()
}

// The inverse of `header_value_to_byte_string`: a ByteString from `Headers` on the
// JS side carries one byte per char, so send those bytes as-is like a browser does.
// Values with chars above U+00FF can't come from `Headers`; keep encoding those as UTF-8.
fn byte_string_to_header_value(value: &str) -> crate::Result<HeaderValue> {
    let bytes = value
        .chars()
        .map(|c| u8::try_from(c).ok())
        .collect::<Option<Vec<u8>>>();
    Ok(match bytes {
        Some(bytes) => HeaderValue::from_bytes(&bytes)?,
        None => HeaderValue::from_str(value)?,
    })
}

#[command]
pub async fn fetch_send<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
) -> crate::Result<FetchResponse> {
    let (req, abort_rx) = {
        let mut resources_table = webview.resources_table();
        let req = resources_table.get::<FetchRequest>(rid)?;
        let abort_rx = resources_table.take::<AbortReceiver>(req.abort_rx_rid)?;
        (req, abort_rx)
    };

    let Some(abort_rx) = Arc::into_inner(abort_rx) else {
        return Err(Error::RequestCanceled);
    };

    let mut fut = req.fut.lock().await;

    let res = tokio::select! {
        res = fut.as_mut() => res,
        _ = abort_rx.0 => Err(Error::RequestCanceled),
    };

    // Release resources
    {
        let mut resources_table = webview.resources_table();
        let _ = resources_table.take::<AbortSender>(req.abort_tx_rid);
        let _ = resources_table.close(rid);
    }

    let res = res?;

    let status = res.status();
    let url = res.url().to_string();
    let mut headers = Vec::new();
    for (key, val) in res.headers().iter() {
        headers.push((key.as_str().into(), header_value_to_byte_string(val)));
    }

    let mut resources_table = webview.resources_table();
    let rid = resources_table.add(ReqwestResponse::new(res));

    Ok(FetchResponse {
        status: status.as_u16(),
        status_text: status.canonical_reason().unwrap_or_default().to_string(),
        headers,
        url,
        rid,
    })
}

#[command]
pub async fn fetch_read_body<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
) -> crate::Result<tauri::ipc::Response> {
    let res = {
        let resources_table = webview.resources_table();
        resources_table.get::<ReqwestResponse>(rid)?
    };

    let Some(mut chunk) = res.chunk().await? else {
        let mut resources_table = webview.resources_table();
        resources_table.close(rid)?;

        // return a response with a single byte to indicate that the body is empty
        return Ok(tauri::ipc::Response::new(vec![1]));
    };

    // append a 0 byte to indicate that the body is not empty
    chunk.push(0);

    Ok(tauri::ipc::Response::new(chunk))
}

#[command]
pub async fn fetch_cancel_body<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
) -> crate::Result<()> {
    let mut resources_table = webview.resources_table();
    resources_table.close(rid)?;
    Ok(())
}

// forbidden headers per fetch spec https://fetch.spec.whatwg.org/#terminology-headers
fn is_unsafe_header(header: &HeaderName) -> bool {
    matches!(
        *header,
        header::ACCEPT_CHARSET
            | header::ACCEPT_ENCODING
            | header::ACCESS_CONTROL_REQUEST_HEADERS
            | header::ACCESS_CONTROL_REQUEST_METHOD
            | header::CONNECTION
            | header::CONTENT_LENGTH
            | header::COOKIE
            | header::DATE
            | header::DNT
            | header::EXPECT
            | header::REFERER
            | header::SET_COOKIE
            | header::TE
            | header::TRAILER
            | header::TRANSFER_ENCODING
            | header::UPGRADE
            | header::VIA
    ) || {
        let lower = header.as_str().to_lowercase();
        lower.starts_with("proxy-") || lower.starts_with("sec-")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn config(url: &str, extra_headers: &[(&str, &str)]) -> ClientConfig {
        let headers = [
            ("Authorization", "Bearer synthetic"),
            ("Content-Type", "application/json"),
            ("Idempotency-Key", "synthetic-action"),
        ]
        .into_iter()
        .chain(extra_headers.iter().copied())
        .collect::<Vec<_>>();
        serde_json::from_value(serde_json::json!({
            "method": "POST", "url": url, "headers": headers, "connectTimeout": 1000,
            "maxRedirections": 9, "proxy": {"all": "http://127.0.0.1:1"}
        }))
        .unwrap()
    }

    #[test]
    fn builds_authorized_request_without_injected_or_caller_origin_or_host() {
        let body = br#"{"synthetic":true}"#;
        for webview in ["tauri://localhost", "http://127.0.0.1:1420"] {
            for extra in [
                vec![],
                vec![
                    ("ORiGIN", ""),
                    ("origin", "http://example.invalid"),
                    ("hOSt", "example.invalid"),
                ],
            ] {
                let (_, request) = prepare_request(
                    config("http://127.0.0.1:43129/v1/test", &extra),
                    Some(body.to_vec()),
                    Some(webview.parse().unwrap()),
                )
                .unwrap();

                assert_eq!(*request.method(), Method::POST);
                assert_eq!(
                    request.body().and_then(reqwest::Body::as_bytes),
                    Some(body.as_slice())
                );
                let headers = request.headers();
                assert!(!headers.contains_key(header::ORIGIN));
                assert!(!headers.contains_key(header::HOST));
                assert_eq!(headers[header::AUTHORIZATION], "Bearer synthetic");
                assert_eq!(headers[header::CONTENT_TYPE], "application/json");
                assert_eq!(headers["idempotency-key"], "synthetic-action");
            }
        }
    }

    #[test]
    fn default_port_host_is_derived_from_the_effective_http_authority() {
        let (_, request) = prepare_request(
            config("http://127.0.0.1:80/health", &[("HoSt", "example.invalid")]),
            None,
            Some("tauri://localhost".parse().unwrap()),
        )
        .unwrap();
        assert_eq!(request.url().port(), None);
        assert_eq!(request.headers()[header::HOST], "127.0.0.1:80");
    }

    fn assert_byte_string(value: &HeaderValue) {
        let decoded = header_value_to_byte_string(value);
        assert!(
            decoded.chars().all(|c| u32::from(c) <= 255),
            "header value must be a JS ByteString (every code point <= 255)"
        );
        assert_eq!(
            decoded.chars().map(|c| c as u8).collect::<Vec<_>>(),
            value.as_bytes(),
            "ISO-8859-1 decode must preserve the wire bytes"
        );
        let json = serde_json::to_string(&decoded).unwrap();
        let roundtrip: String = serde_json::from_str(&json).unwrap();
        assert_eq!(roundtrip, decoded);
    }

    #[test]
    fn utf8_content_disposition_filename_is_byte_string() {
        // Issue #2898: `filename="中文-EN.pdf"` sent as raw UTF-8 on the wire.
        let value =
            HeaderValue::from_bytes(b"attachment; filename=\"\xe4\xb8\xad\xe6\x96\x87-EN.pdf\"")
                .unwrap();
        assert_byte_string(&value);
    }

    #[test]
    fn non_utf8_header_bytes_are_preserved() {
        let value = HeaderValue::from_bytes(b"x\xff").unwrap();
        assert_byte_string(&value);
    }

    #[test]
    fn request_byte_string_is_sent_as_raw_bytes() {
        let wire = b"attachment; filename=\"\xe4\xb8\xad\xe6\x96\x87-EN.pdf\"";
        let byte_string = header_value_to_byte_string(&HeaderValue::from_bytes(wire).unwrap());
        let value = byte_string_to_header_value(&byte_string).unwrap();
        assert_eq!(value.as_bytes(), wire);

        let value = byte_string_to_header_value("x\u{ff}").unwrap();
        assert_eq!(value.as_bytes(), b"x\xff");
    }

    #[test]
    fn request_non_byte_string_falls_back_to_utf8() {
        let value = byte_string_to_header_value("中文").unwrap();
        assert_eq!(value.as_bytes(), "中文".as_bytes());
    }
}

#[cfg(test)]
#[path = "transport_tests.rs"]
mod transport_tests;
