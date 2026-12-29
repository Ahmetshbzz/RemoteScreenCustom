use super::{App, Code, HeaderMap, Json, State, Value, json, session};
use std::{process::Stdio, time::Duration};
use tokio::{io::AsyncWriteExt, process::Command, time::timeout};

pub async fn transfer(
    State(app): State<App>,
    h: HeaderMap,
    Json(data): Json<Value>,
) -> Result<Json<Value>, Code> {
    let s = session(&app, &h)?;
    if s.control.available_permits() != 0 || s.frames.borrow().is_none() {
        return Err(Code::CONFLICT);
    }
    let _permit = s
        .clipboard
        .try_acquire()
        .map_err(|_| Code::TOO_MANY_REQUESTS)?;
    let (op, text) = match data["operation"].as_str() {
        Some("selection") => ("--selection", ""),
        Some("copy") => ("--copy", ""),
        Some("paste") => (
            "--paste",
            data["text"]
                .as_str()
                .filter(|t| (1..=16384).contains(&t.len()))
                .ok_or(Code::BAD_REQUEST)?,
        ),
        _ => return Err(Code::BAD_REQUEST),
    };
    let revision = data
        .get("revision")
        .map(|n| n.as_i64().ok_or(Code::BAD_REQUEST))
        .transpose()?;
    let run = async {
        let exe = std::env::current_exe()?;
        let mut child = Command::new(exe.parent().unwrap().join("../capture"))
            .arg(op)
            .args(revision.map(|n| n.to_string()))
            .env_clear()
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .kill_on_drop(true)
            .spawn()?;
        child
            .stdin
            .take()
            .unwrap()
            .write_all(text.as_bytes())
            .await?;
        child.wait_with_output().await
    };
    let result = tokio::select! {
        _=s.expired()=>return Err(Code::UNAUTHORIZED),
        out=timeout(Duration::from_secs(4),run)=>out.map_err(|_|Code::GATEWAY_TIMEOUT)?.map_err(|_|Code::BAD_GATEWAY)?
    };
    if !s.valid() || s.control.available_permits() != 0 {
        return Err(Code::UNAUTHORIZED);
    }
    if !result.status.success() {
        return Err(Code::UNPROCESSABLE_ENTITY);
    }
    let value = String::from_utf8(result.stdout).map_err(|_| Code::BAD_GATEWAY)?;
    let (revision, text) = value.split_once('\n').ok_or(Code::BAD_GATEWAY)?;
    let revision = revision.parse::<i64>().map_err(|_| Code::BAD_GATEWAY)?;
    *s.active.lock().unwrap() = std::time::Instant::now();
    if op == "--paste" {
        // A board revision alone says nothing about insertion in the editor.
        return Ok(Json(json!({"verified": text == "verified", "revision": revision})));
    }
    Ok(Json(json!({"text":text,"revision":revision})))
}
