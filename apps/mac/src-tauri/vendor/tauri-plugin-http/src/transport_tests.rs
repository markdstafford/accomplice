use std::{
    io::{BufRead, BufReader, Read, Write},
    net::{TcpListener, TcpStream},
    process::Command,
    thread,
    time::{Duration, Instant},
};

use super::*;

const WAIT: Duration = Duration::from_secs(3);

fn listener() -> TcpListener {
    let listener = TcpListener::bind("127.0.0.1:0").expect("native transport tests need loopback");
    listener.set_nonblocking(true).unwrap();
    listener
}

fn accept(listener: &TcpListener) -> TcpStream {
    let start = Instant::now();
    loop {
        match listener.accept() {
            Ok((stream, _)) => {
                // On macOS the accepted stream inherits the listener's nonblocking mode.
                stream.set_nonblocking(false).unwrap();
                stream.set_read_timeout(Some(WAIT)).unwrap();
                stream.set_write_timeout(Some(WAIT)).unwrap();
                return stream;
            }
            Err(error)
                if error.kind() == std::io::ErrorKind::WouldBlock && start.elapsed() < WAIT =>
            {
                thread::sleep(Duration::from_millis(5));
            }
            Err(error) => panic!("failed to accept synthetic connection: {error}"),
        }
    }
}

fn read_headers(stream: &mut TcpStream) -> String {
    let mut request = String::new();
    let mut reader = BufReader::new(stream);
    loop {
        let n = reader.read_line(&mut request).unwrap();
        if n == 0 || request.ends_with("\r\n\r\n") {
            return request.to_ascii_lowercase();
        }
    }
}

#[test]
fn loopback_host_is_derived_and_neither_redirects_nor_proxies_are_used() {
    const CHILD: &str = "ACCOMPLICE_TEST_HTTP_POLICY_ORIGIN";
    if let Ok(origin) = std::env::var(CHILD) {
        let proxy = std::env::var("ALL_PROXY").unwrap();
        let config = serde_json::from_value(serde_json::json!({
            "method": "GET",
            "url": format!("{origin}/health"),
            "headers": [["HoSt", "wrong.invalid"], ["ORiGIN", ""], ["Authorization", "Bearer synthetic"]],
            "maxRedirections": 9,
            "proxy": {"all": proxy},
            "connectTimeout": 1000
        }))
        .unwrap();
        let (client, request) =
            prepare_request(config, None, Some("tauri://localhost".parse().unwrap())).unwrap();
        let status = tauri::async_runtime::block_on(async move {
            tokio::time::timeout(WAIT, client.execute(request))
                .await
                .unwrap()
                .unwrap()
                .status()
        });
        assert_eq!(status, http::StatusCode::FOUND);
        return;
    }

    let service = listener();
    let addr = service.local_addr().unwrap();
    let expected_host = format!("\r\nhost: {addr}\r\n");
    let proxy = listener();
    let proxy_url = format!("http://{}", proxy.local_addr().unwrap());
    let redirect = listener();
    let redirect_addr = redirect.local_addr().unwrap();
    let server = thread::spawn(move || {
        let mut stream = accept(&service);
        let headers = read_headers(&mut stream);
        assert!(headers.starts_with("get /health http/1.1\r\n"));
        assert!(headers.contains(&expected_host));
        assert!(!headers.contains("\r\norigin:"));
        assert!(headers.contains("\r\nauthorization: bearer synthetic\r\n"));
        write!(
            stream,
            "HTTP/1.1 302 Found\r\nLocation: http://{redirect_addr}/redirect\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
        )
        .unwrap();
    });

    let output = Command::new(std::env::current_exe().unwrap())
        .env(CHILD, format!("http://{addr}"))
        .env("ALL_PROXY", &proxy_url)
        .env("HTTP_PROXY", &proxy_url)
        .env("all_proxy", &proxy_url)
        .env("http_proxy", &proxy_url)
        .env_remove("NO_PROXY")
        .env_remove("no_proxy")
        .args(["--exact", "commands::transport_tests::loopback_host_is_derived_and_neither_redirects_nor_proxies_are_used"])
        .output()
        .unwrap();

    server.join().unwrap();
    assert!(output.status.success());
    for listener in [redirect, proxy] {
        assert!(
            matches!(listener.accept(), Err(error) if error.kind() == std::io::ErrorKind::WouldBlock)
        );
    }
}

#[test]
fn loopback_cancelling_a_pending_native_body_read_closes_the_same_response() {
    let service = listener();
    let addr = service.local_addr().unwrap();
    let server = thread::spawn(move || {
        let mut stream = accept(&service);
        let _ = read_headers(&mut stream);
        // Keep the original SSE response open after one chunk; send no EOF.
        stream
            .write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nTransfer-Encoding: chunked\r\n\r\n9\r\ndata: 1\n\n\r\n")
            .unwrap();
        // The service remains running; only the client can close this response.
        match stream.read(&mut [0]) {
            Ok(0) => (),
            Err(error) if error.kind() == std::io::ErrorKind::ConnectionReset => (),
            _ => panic!("active stream was not closed by the client"),
        }
    });

    let config = serde_json::from_value(serde_json::json!({
        "method": "GET", "url": format!("http://{addr}/v1/stream"), "headers": [],
    }))
    .unwrap();
    let (client, request) = prepare_request(config, None, None).unwrap();
    tauri::async_runtime::block_on(async move {
        let response = tokio::time::timeout(WAIT, client.execute(request))
            .await
            .unwrap()
            .unwrap();
        let mut table = ResourceTable::default();
        let rid = table.add(ReqwestResponse::new(response));
        let response = table.get::<ReqwestResponse>(rid).unwrap();
        let mut frame = Vec::new();
        while frame.len() < b"data: 1\n\n".len() {
            frame.extend(
                tokio::time::timeout(WAIT, response.chunk())
                    .await
                    .unwrap()
                    .unwrap()
                    .unwrap(),
            );
        }
        assert_eq!(frame, b"data: 1\n\n");

        let read = response.chunk();
        tokio::pin!(read);
        // First prove that the second read is waiting on the open response.
        assert!(
            tokio::time::timeout(Duration::from_millis(30), read.as_mut())
                .await
                .is_err()
        );
        table.close(rid).unwrap();
        let result = tokio::time::timeout(WAIT, read.as_mut()).await.unwrap();
        assert!(matches!(result, Err(Error::RequestCanceled)));
    });
    server.join().unwrap();
}
