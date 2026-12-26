use super::*;
use anyhow::{Result, ensure};
use std::{os::unix::fs::PermissionsExt, path::Path, process::Stdio};
use tokio::{io::AsyncWriteExt, process::Command};

pub fn rtc_only(has_turn: bool) -> bool {
    has_turn || std::env::var("RS_RTC_ONLY").as_deref() == Ok("1")
}

pub fn key_path() -> Option<std::path::PathBuf> {
    let path = std::path::PathBuf::from(std::env::var_os("RS_AUTH_FILE")?)
        .with_file_name("turn.secret");
    path.exists().then_some(path)
}

// Only called after authentication. Keep the long-lived bearer token out of
// process arguments, environment variables, browser messages and logs.
pub async fn credentials(path: &Path) -> Result<RTCIceServer> {
    let meta = std::fs::symlink_metadata(path)?;
    ensure!(meta.is_file() && meta.permissions().mode() & 0o077 == 0 && meta.len() <= 1024);
    let key = std::fs::read_to_string(path)?;
    let mut lines = key.lines();
    let id = lines.next().unwrap_or_default();
    let token = lines.next().unwrap_or_default();
    ensure!(!id.is_empty() && id.bytes().all(|b| b.is_ascii_alphanumeric()));
    ensure!(!token.is_empty() && token.bytes().all(|b| b.is_ascii_alphanumeric() || b"_.=-".contains(&b)));
    let mut child = Command::new("/usr/bin/curl")
        .args(["-q","-fsS","--max-time","4","--max-filesize","16384","-K","-",
            "-H","Content-Type: application/json","-d",r#"{"ttl":3600}"#])
        .arg(format!("https://rtc.live.cloudflare.com/v1/turn/keys/{id}/credentials/generate-ice-servers"))
        .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null())
        .kill_on_drop(true).spawn()?;
    child.stdin.take().unwrap().write_all(format!("header = \"Authorization: Bearer {token}\"\n").as_bytes()).await?;
    let output = child.wait_with_output().await?;
    ensure!(output.status.success());
    let response: Value = serde_json::from_slice(&output.stdout)?;
    for server in response["iceServers"].as_array().into_iter().flatten() {
        if let Ok(mut relay) = serde_json::from_value::<RTCIceServer>(server.clone()) {
            relay.urls.retain(|url| matches!(url.as_str(),
                "turn:turn.cloudflare.com:3478?transport=udp" |
                "turn:turn.cloudflare.com:3478?transport=tcp" |
                "turns:turn.cloudflare.com:443?transport=tcp" |
                "turns:turn.cloudflare.com:5349?transport=tcp"));
            if !relay.urls.is_empty() && !relay.username.is_empty() && !relay.credential.is_empty() {
                return Ok(relay);
            }
        }
    }
    anyhow::bail!("No TURN credentials")
}

pub fn udp_only(mut relay: RTCIceServer) -> RTCIceServer {
    relay.urls.retain(|url| url.ends_with("transport=udp"));
    relay
}
