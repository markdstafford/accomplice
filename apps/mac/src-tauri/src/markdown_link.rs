use std::process::{Command, Stdio};

const LAUNCH_FAILURE: &str = "markdown-link-unavailable";

fn valid(url: &str) -> bool {
    // Match JavaScript String.trim, which differs from Rust's trim for
    // NEL and BOM. Neither side repairs a rejected destination.
    let whitespace = |c: char| {
        matches!(
            c,
            '\u{0009}'..='\u{000d}' | '\u{0020}' | '\u{00a0}' | '\u{1680}'
                | '\u{2000}'..='\u{200a}' | '\u{2028}' | '\u{2029}' | '\u{202f}'
                | '\u{205f}' | '\u{3000}' | '\u{feff}'
        )
    };
    if url.trim_matches(whitespace) != url
        || url
            .bytes()
            .any(|byte| byte.is_ascii_control() || byte == b'\\')
    {
        return false;
    }
    let Some((scheme, rest)) = url.split_once(':') else {
        return false;
    };
    if scheme.eq_ignore_ascii_case("mailto") {
        return !rest.is_empty() && !rest.contains(['?', '#']);
    }
    if !scheme.eq_ignore_ascii_case("http") && !scheme.eq_ignore_ascii_case("https") {
        return false;
    }
    let Some(authority) = rest
        .strip_prefix("//")
        .and_then(|rest| rest.split(['/', '?', '#']).next())
    else {
        return false;
    };
    !authority.is_empty()
        && !authority.contains('@')
        && tauri::Url::parse(url).is_ok_and(|parsed| {
            parsed.host().is_some() && parsed.username().is_empty() && parsed.password().is_none()
        })
}

async fn dispatch(
    label: &str,
    url: String,
    launch: impl FnOnce(String) -> Result<(), &'static str> + Send + 'static,
) -> Result<(), &'static str> {
    if label != "main" {
        return Err("not-main-window");
    }
    if !valid(&url) {
        return Err("invalid-markdown-url");
    }
    tauri::async_runtime::spawn_blocking(move || launch(url))
        .await
        .map_err(|_| LAUNCH_FAILURE)?
}

#[tauri::command]
pub async fn open_markdown_link<R: tauri::Runtime>(
    window: tauri::Window<R>,
    url: String,
) -> Result<(), &'static str> {
    dispatch(window.label(), url, |url| {
        Command::new("/usr/bin/open")
            .arg(url)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .ok()
            .filter(|status| status.success())
            .map(|_| ())
            .ok_or(LAUNCH_FAILURE)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_main_dispatches_exact_accepted_destinations() {
        let cases: Vec<(String, bool)> = serde_json::from_str(include_str!(
            "../../src/live/markdown-destinations.test-fixture.json"
        ))
        .unwrap();
        tauri::async_runtime::block_on(async {
            for (url, allowed) in cases {
                let expected = url.clone();
                let result = dispatch("main", url.clone(), move |argument| {
                    assert!(allowed, "refusal reached the launcher");
                    assert_eq!(argument, expected);
                    Ok(())
                })
                .await;
                assert_eq!(
                    result,
                    if allowed {
                        Ok(())
                    } else {
                        Err("invalid-markdown-url")
                    }
                );
                assert_eq!(
                    dispatch("secondary", url, |_| panic!(
                        "wrong window reached the launcher"
                    ))
                    .await,
                    Err("not-main-window")
                );
            }
            assert_eq!(
                dispatch("main", "https://example.test/".into(), |_| Err(
                    LAUNCH_FAILURE
                ))
                .await,
                Err(LAUNCH_FAILURE)
            );
        });
    }
}
