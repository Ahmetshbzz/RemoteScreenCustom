// Only the local LaunchAgent can choose a display mode. Never accept a
// display preference, binary path or arguments over the network.
#[cfg(target_os = "macos")]
pub async fn prepare() -> Option<String> {
    use std::{process::Stdio, time::Duration};
    use tokio::{process::Command, time::timeout};
    let target = std::env::var("RS_DISPLAY_MODE").ok()?;
    if !matches!(target.as_str(), "2048x1280" | "1920x1200") {
        return None;
    }
    let tool = std::env::current_exe().ok()?.parent()?.parent()?.join("display-mode");
    if !tool.is_file() {
        eprintln!("[display] no display helper installed");
        return None;
    }
    let mut command = Command::new(tool);
    command.env_clear().arg(&target).stdin(Stdio::null()).kill_on_drop(true);
    let Ok(Ok(output)) = timeout(Duration::from_secs(2), command.output()).await else {
        eprintln!("[display] mode check unavailable; continuing with current display");
        return None;
    };
    let actual = std::str::from_utf8(&output.stdout).ok()?.trim();
    if !output.status.success() || !valid_size(actual) {
        eprintln!("[display] unconfirmed screen dimensions");
        return None;
    }
    eprintln!("[display] requested={target} actual={actual}");
    Some(actual.to_owned())
}

#[cfg(not(target_os = "macos"))]
pub async fn prepare() -> Option<String> {
    None
}

#[cfg(any(target_os = "macos", test))]
fn valid_size(value: &str) -> bool {
    let dimension = |n: &str| {
        n.len() <= 5 && n.bytes().all(|b| b.is_ascii_digit())
            && n.parse::<u16>().is_ok_and(|d| d > 0)
    };
    value.split_once('x').is_some_and(|(w,h)| dimension(w) && dimension(h))
}

#[test]
fn only_valid_screen_dimensions_leave_the_helper() {
    assert!(valid_size("2048x1280"));
    for bad in ["", "x1", "0x1280", "2048x1280x1", "2048x1280\nextra", "-1x8", "1x99999"] {
        assert!(!valid_size(bad));
    }
}
