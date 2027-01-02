//! The cloud browser: the MCP server `cloud_browser` of every chat (cloud_browser.py, Streamable
//! HTTP on 127.0.0.1). It drives a Lizard Browser where the account has them, else Camoufox on the
//! sandbox's desktop. Only where the sandbox has Playwright (the desktop-camoufox template):
//! elsewhere chats have no such server.
//!
//! The host runs the server and starts it again if it stops; the server ends with the host.

use crate::util::{read_json, write_private};
use serde_json::{json, Value};
use std::path::Path;
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::process::Command;

pub const NAME: &str = "cloud_browser";
const SCRIPT: &str = include_str!("cloud_browser.py");
/// Where the template keeps Camoufox's browser.
const CAMOUFOX: &str = "/usr/local/share/camoufox";
/// Where pip puts Playwright: the template's, or one the user installed.
const PLAYWRIGHT: &[&str] = &["/usr/local/lib/python3.11/dist-packages/playwright", "/usr/local/lib/python3.12/dist-packages/playwright", "/usr/local/lib/python3.13/dist-packages/playwright"];
/// The log starts anew past this: a fault once wrote 31 MB in three days.
const LOG_MAX: u64 = 4 << 20;

/// Starts the server when this sandbox can run it; answers its entry for claude's --mcp-config
/// (the token rides in that owner-only file, never on argv).
pub fn start(state: &Path, host_port: u16) -> Option<Value> {
    // LIZARD_CLOUD_BROWSER: the tests' machines, which have neither.
    if !Path::new(CAMOUFOX).is_dir() && !PLAYWRIGHT.iter().any(|p| Path::new(p).is_dir()) && std::env::var_os("LIZARD_CLOUD_BROWSER").is_none() {
        return None;
    }
    let script = state.join("cloud_browser.py");
    if let Err(e) = std::fs::write(&script, SCRIPT) {
        crate::log!("cloud browser: can't write {}: {e}", script.display());
        return None;
    }
    let token = crate::daemon::random_hex(24);
    // 8793 beside the host's 8790: a second host here (a test's) has a port of its own.
    let port = host_port.saturating_add(3);
    let log_path = state.join("cloud-browser.log");
    if std::fs::metadata(&log_path).is_ok_and(|m| m.len() > LOG_MAX) { let _ = std::fs::remove_file(&log_path); }
    {
        let (token, state) = (token.clone(), state.to_path_buf());
        tokio::spawn(async move {
            let mut wait = Duration::from_secs(1);
            loop {
                let log = std::fs::OpenOptions::new().create(true).append(true).open(&log_path);
                let mut cmd = Command::new("python3");
                // -I: the script's folder is not on sys.path, so nothing there shadows a package.
                cmd.arg("-I").arg(&script).args(["--port", &port.to_string()])
                    .env("LIZARD_CAMOUFOX_TOKEN", &token)
                    .env("LIZARD_BOT_STATE", &state)
                    .env("LIZARD_HOST_PID", std::process::id().to_string())
                    .env("DISPLAY", ":1")
                    .stdin(std::process::Stdio::null())
                    .kill_on_drop(true);
                crate::acp::end_with_host(&mut cmd);
                if let Ok(f) = log {
                    if let Ok(f2) = f.try_clone() { cmd.stdout(f2); }
                    cmd.stderr(f);
                }
                let began = std::time::Instant::now();
                match cmd.spawn() {
                    Ok(mut child) => {
                        let status = child.wait().await;
                        crate::log!("cloud browser server stopped: {status:?}");
                    }
                    Err(e) => crate::log!("cloud browser server did not start: {e}"),
                }
                // One that ran a while starts again at once; one that can't start, ever later.
                wait = if began.elapsed() > Duration::from_secs(60) { Duration::from_secs(1) } else { (wait * 2).min(Duration::from_secs(300)) };
                tokio::time::sleep(wait).await;
            }
        });
    }
    crate::log!("cloud browser on 127.0.0.1:{port}");
    let _ = SERVER.set((port, token.clone()));
    Some(json!({
        "type": "http",
        "url": format!("http://127.0.0.1:{port}/mcp"),
        "headers": { "Authorization": format!("Bearer {token}") },
    }))
}

static SERVER: std::sync::OnceLock<(u16, String)> = std::sync::OnceLock::new();

/// Waits until our own server answers, or `most`: a claude that starts sooner has no cloud browser
/// until it ends. An open port is not enough: it may be another host's server, with another token.
pub async fn ready(most: Duration) {
    let Some((port, token)) = SERVER.get() else { return };
    let _ = tokio::time::timeout(most, async {
        while !answers(*port, token).await { tokio::time::sleep(Duration::from_millis(100)).await; }
    }).await;
}

async fn answers(port: u16, token: &str) -> bool {
    let Ok(mut s) = tokio::net::TcpStream::connect(("127.0.0.1", port)).await else { return false };
    let body = r#"{"jsonrpc":"2.0","id":1,"method":"ping"}"#;
    let req = format!("POST /mcp HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer {token}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
    if s.write_all(req.as_bytes()).await.is_err() { return false; }
    let mut head = [0u8; 12];
    s.read_exact(&mut head).await.is_ok() && &head == b"HTTP/1.1 200"
}

/// The same entry as Codex has it: `http_headers`, and no `type`.
pub fn for_codex(entry: &Value) -> Value {
    json!({ "url": entry["url"], "http_headers": entry["headers"], "tool_timeout_sec": 180 })
}

// ---- Settings → Computer → Browser -------------------------------------------------------------

const KEYS: [&str; 6] = ["size", "country", "city", "staticIp", "solveCaptchas", "idleMinutes"];

/// What the browser the chats share starts with (browser.json, read by the server at each launch).
pub fn settings(state: &Path) -> Value {
    let saved = read_json(&state.join("browser.json"));
    Value::Object(KEYS.iter().filter_map(|k| saved.get(*k).filter(|v| !v.is_null()).map(|v| (k.to_string(), v.clone()))).collect())
}

/// Takes over the keys `change` has; null puts one back to its default.
pub fn change_settings(state: &Path, change: &Value) -> std::io::Result<()> {
    let mut all = settings(state);
    for k in KEYS { if let Some(v) = change.get(k) { all[k] = v.clone(); } }
    write_private(&state.join("browser.json"), all.to_string().as_bytes())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn settings_keep_what_a_change_does_not_name() {
        let dir = std::env::temp_dir().join(format!("crew-browser-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        assert_eq!(settings(&dir), json!({}));
        change_settings(&dir, &json!({ "country": "de", "size": "large", "other": 1 })).unwrap();
        change_settings(&dir, &json!({ "country": null, "solveCaptchas": false })).unwrap();
        assert_eq!(settings(&dir), json!({ "size": "large", "solveCaptchas": false }));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn codex_gets_the_token_in_its_own_field() {
        let e = json!({ "type": "http", "url": "http://127.0.0.1:8793/mcp", "headers": { "Authorization": "Bearer t" } });
        assert_eq!(for_codex(&e), json!({ "url": "http://127.0.0.1:8793/mcp", "http_headers": { "Authorization": "Bearer t" }, "tool_timeout_sec": 180 }));
    }
}
