use axum::serve::ListenerExt;
mod clipboard;
mod media;
use axum::{
    Json, Router,
    body::Body,
    extract::{DefaultBodyLimit, Request, State, WebSocketUpgrade},
    http::{HeaderMap, StatusCode as Code},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use media::Frame;
use serde_json::{Value, json};
use std::{
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use subtle::ConstantTimeEq;
use tokio::sync::{Semaphore, watch};
use webrtc::ice_transport::ice_server::RTCIceServer;
type App = Arc<Config>;
struct Config {
    origin: String,
    cookie: &'static str,
    salt: [u8; 32],
    hash: [u8; 32],
    auth: Mutex<Auth>,
    login: Semaphore,
    ice: Vec<RTCIceServer>,
}
#[derive(Default)]
struct Auth {
    failures: Vec<Instant>,
    current: Option<Arc<Session>>,
}
struct Session {
    token: String,
    born: Instant,
    active: Mutex<Instant>,
    revoked: watch::Sender<bool>,
    control: Arc<Semaphore>,
    video: Arc<Semaphore>,
    mic: Arc<Semaphore>,
    clipboard: Semaphore,
    frames: watch::Sender<Option<Frame>>,
}
impl Session {
    fn valid(&self) -> bool {
        !*self.revoked.borrow()
            && self.born.elapsed().as_secs() < 14400
            && self.active.lock().unwrap().elapsed().as_secs() < 1800
    }
    async fn expired(&self) {
        let mut rx = self.revoked.subscribe();
        while self.valid() {
            tokio::select! {_=rx.changed()=>break,_=tokio::time::sleep(Duration::from_secs(1))=>{}}
        }
    }
}
fn hash(secret: &str, salt: &[u8]) -> [u8; 32] {
    let mut out = [0; 32];
    pbkdf2::pbkdf2_hmac::<sha2::Sha256>(secret.as_bytes(), salt, 300000, &mut out);
    out
}
fn header<'a>(h: &'a HeaderMap, k: &str) -> &'a str {
    h.get(k).and_then(|v| v.to_str().ok()).unwrap_or_default()
}
fn session(app: &Config, h: &HeaderMap) -> Result<Arc<Session>, Code> {
    let token = header(h, "cookie")
        .split(';')
        .filter_map(|v| v.trim().split_once('='))
        .find(|v| v.0 == app.cookie)
        .ok_or(Code::UNAUTHORIZED)?
        .1;
    app.auth
        .lock()
        .unwrap()
        .current
        .clone()
        .filter(|s| s.valid() && bool::from(s.token.as_bytes().ct_eq(token.as_bytes())))
        .ok_or(Code::UNAUTHORIZED)
}
fn cookie(app: &Config, token: &str) -> impl IntoResponse + use<> {
    let secure = if app.origin.starts_with("https:") {
        "; Secure"
    } else {
        ""
    };
    let end = if token.is_empty() { "; Max-Age=0" } else { "" };
    (
        [(
            "set-cookie",
            format!(
                "{}={token}; Path=/; HttpOnly; SameSite=Strict{secure}{end}",
                app.cookie
            ),
        )],
        Json(json!({"ok":true})),
    )
}
async fn login(State(app): State<App>, Json(data): Json<Value>) -> Result<Response, Code> {
    let _guard = app
        .login
        .try_acquire()
        .map_err(|_| Code::TOO_MANY_REQUESTS)?;
    {
        let mut a = app.auth.lock().unwrap();
        a.failures.retain(|t| t.elapsed().as_secs() < 60);
        if a.failures.len() >= 5 {
            return Err(Code::TOO_MANY_REQUESTS);
        }
    }
    let salt = app.salt;
    let key = tokio::task::spawn_blocking(move || {
        hash(data["password"].as_str().unwrap_or_default(), &salt)
    })
    .await
    .unwrap();
    let mut a = app.auth.lock().unwrap();
    if !bool::from(key.ct_eq(&app.hash)) {
        a.failures.push(Instant::now());
        return Err(Code::UNAUTHORIZED);
    }
    a.failures.clear();
    let token = rand::random::<[u8; 32]>()
        .iter()
        .map(|v| format!("{v:02x}"))
        .collect::<String>();
    if let Some(old) = a.current.replace(Arc::new(Session {
        token: token.clone(),
        born: Instant::now(),
        active: Mutex::new(Instant::now()),
        revoked: watch::channel(false).0,
        control: Arc::new(Semaphore::new(1)),
        video: Arc::new(Semaphore::new(1)),
        mic: Arc::new(Semaphore::new(1)),
        clipboard: Semaphore::new(1),
        frames: watch::channel(None).0,
    })) {
        old.revoked.send_replace(true);
    }
    Ok(cookie(&app, &token).into_response())
}
async fn logout(State(app): State<App>, h: HeaderMap) -> Result<Response, Code> {
    session(&app, &h)?.revoked.send_replace(true);
    Ok(cookie(&app, "").into_response())
}
async fn socket(
    State(app): State<App>,
    h: HeaderMap,
    ws: WebSocketUpgrade,
    uri: axum::http::Uri,
) -> Result<Response, Code> {
    let s = session(&app, &h)?;
    let control = uri.path() == "/control";
    let mic = uri.path() == "/mic";
    let permit = if mic {
        &s.mic
    } else if control {
        &s.control
    } else {
        &s.video
    }
    .clone()
    .try_acquire_owned()
    .map_err(|_| Code::CONFLICT)?;
    Ok(ws
        .max_message_size(65536)
        .max_frame_size(65536)
        .on_upgrade(move |ws| async move {
            let _permit = permit;
            if mic {
                tokio::select! {_=s.expired()=>{},_=media::microphone(ws,&s)=>{}}
            } else if control {
                tokio::select! {
                    _ = s.expired() => {}
                    result = media::control(ws, &s, &app.ice) => {
                        if result.is_err() {eprintln!("Control stream ended")}
                    }
                }
                s.frames.send_replace(None);
            } else {
                tokio::select! {
                    _ = s.expired() => {}
                    _ = media::fallback(ws, &s) => {}
                }
            }
        }))
}
async fn guard(State(app): State<App>, req: Request<Body>, next: Next) -> Response {
    let h = req.headers();
    let post = req.method() == "POST";
    let socket = matches!(req.uri().path(), "/control" | "/video" | "/mic");
    if header(h, "host") != app.origin.split_once("://").unwrap().1
        || ((post || socket || h.contains_key("origin")) && header(h, "origin") != app.origin)
        || (post
            && (header(h, "x-remote-intent") != "1"
                || header(h, "content-type") != "application/json"))
        || (!socket && h.contains_key("upgrade"))
    {
        return Code::FORBIDDEN.into_response();
    }
    let mut r = next.run(req).await;
    // Explicit WS scheme for browsers that do not match it with 'self'.
    let ws_origin = app.origin.replacen("http", "ws", 1);
    let csp = format!(
        "default-src 'none'; script-src 'self'; style-src 'self'; media-src 'self' blob:; connect-src 'self' {ws_origin}; form-action 'none'; frame-ancestors 'none'; base-uri 'none'"
    );
    r.headers_mut()
        .insert("content-security-policy", csp.parse().unwrap());
    for (k, v) in [
        ("cache-control", "no-store"),
        ("x-content-type-options", "nosniff"),
        ("x-frame-options", "DENY"),
        ("referrer-policy", "no-referrer"),
    ] {
        r.headers_mut().insert(k, v.parse().unwrap());
    }
    r
}
fn credentials() -> anyhow::Result<([u8; 32], [u8; 32])> {
    use std::io::{Read, Write};
    use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
    let path = std::env::var_os("RS_AUTH_FILE");
    if let Some(ref file) = path
        && std::path::Path::new(file).try_exists()?
    {
        let mut reader = std::fs::File::open(file)?;
        let metadata = reader.metadata()?;
        anyhow::ensure!(
            metadata.is_file()
                && metadata.permissions().mode() & 0o077 == 0
                && metadata.len() == 64,
            "Expected a private 64-byte verifier"
        );
        let (mut salt, mut digest) = ([0; 32], [0; 32]);
        reader.read_exact(&mut salt)?;
        reader.read_exact(&mut digest)?;
        return Ok((salt, digest));
    }
    let password = rpassword::prompt_password("Password (16+ characters): ")?;
    anyhow::ensure!(
        password.chars().count() >= 16 && password.len() <= 256,
        "Invalid length"
    );
    let salt: [u8; 32] = rand::random();
    let digest = hash(&password, &salt);
    if let Some(file) = path {
        let mut writer = std::fs::OpenOptions::new()
            .mode(0o600)
            .create_new(true)
            .write(true)
            .open(file)?;
        writer.write_all(&salt)?;
        writer.write_all(&digest)?;
        writer.sync_all()?;
    }
    Ok((salt, digest))
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let port = match std::env::var("RS_PORT") {
        Ok(value) => value.parse::<u16>()?,
        Err(std::env::VarError::NotPresent) => 8790,
        Err(error) => return Err(error.into()),
    };
    anyhow::ensure!(port >= 1024, "Choose an unprivileged TCP port");
    let external = std::env::var("RS_ORIGIN").ok();
    if let Some(ref o) = external {
        let host = o.strip_prefix("https://").unwrap_or("");
        anyhow::ensure!(
            host.contains('.')
                && host.split('.').all(|s| !s.is_empty()
                    && s.bytes()
                        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-'))
                && !host.ends_with(".localhost")
                && host.parse::<std::net::IpAddr>().is_err(),
            "Invalid HTTPS origin"
        );
    }
    let ice = if let Ok(value) = std::env::var("RS_ICE") {
        serde_json::from_str(&value)?
    } else {
        vec![]
    };
    let (salt, digest) = credentials()?;
    let state = Arc::new(Config {
        cookie: if external.is_some() {
            "__Host-rs_session"
        } else {
            "rs_session"
        },
        origin: external.unwrap_or_else(|| format!("http://127.0.0.1:{port}")),
        salt,
        hash: digest,
        login: Semaphore::new(1),
        auth: Mutex::default(),
        ice,
    });
    let routes = Router::new()
        .route(
            "/",
            get(|| async { axum::response::Html(include_str!("../realtime/index.html")) }),
        )
        .route(
            "/app.js",
            get(|| async {
                (
                    [("content-type", "application/javascript")],
                    include_str!("../target/panel.js"),
                )
            }),
        )
        .route(
            "/style.css",
            get(|| async {
                (
                    [("content-type", "text/css")],
                    include_str!("../realtime/style.css"),
                )
            }),
        )
        .route("/api/login", post(login))
        .route("/api/logout", post(logout))
        .route(
            "/api/clipboard",
            post(clipboard::transfer).layer(DefaultBodyLimit::max(100_000)),
        )
        .route(
            "/api/status",
            get(|State(app): State<App>, h: HeaderMap| async move {
                session(&app, &h).map(|_| Json(json!({"ok":true})))
            }),
        )
        .route("/control", get(socket))
        .route("/video", get(socket))
        .route("/mic", get(socket))
        .route(
            "/voice.js",
            get(|| async {
                (
                    [("content-type", "application/javascript")],
                    include_str!("../realtime/audio/worklet.js"),
                )
            }),
        )
        .layer(DefaultBodyLimit::max(2048))
        .layer(middleware::from_fn_with_state(state.clone(), guard))
        .with_state(state);
    let listener = tokio::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, port)).await?;
    eprintln!("Listening on loopback port {port}");
    axum::serve(
        listener.tap_io(|s| {
            let _ = s.set_nodelay(true);
        }),
        routes,
    )
    .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn fixture() -> (App, String) {
        let pass = format!("{:032x}", rand::random::<u128>());
        let salt = rand::random::<[u8; 32]>();
        (
            Arc::new(Config {
                origin: "https://example.invalid".into(),
                cookie: "__Host-rs_session",
                salt,
                hash: hash(&pass, &salt),
                auth: Mutex::default(),
                login: Semaphore::new(1),
                ice: vec![],
            }),
            pass,
        )
    }
    async fn signin(app: &App, pass: &str) -> HeaderMap {
        let response = login(State(app.clone()), Json(json!({"password":pass})))
            .await
            .unwrap();
        let cookie = header(response.headers(), "set-cookie");
        for flag in [
            "__Host-rs_session=",
            "HttpOnly",
            "SameSite=Strict",
            "Secure",
            "Path=/",
        ] {
            assert!(cookie.contains(flag))
        }
        let mut headers = HeaderMap::new();
        headers.insert("cookie", cookie.split(';').next().unwrap().parse().unwrap());
        headers
    }
    #[tokio::test]
    async fn reject_foreign_hosts_origins_and_unauthenticated_upgrades() {
        use tower::ServiceExt;
        let (state, _) = fixture();
        let routes = Router::new()
            .route(
                "/control",
                get(|State(app): State<App>, h: HeaderMap| async move {
                    session(&app, &h).map(|_| Code::OK)
                }),
            )
            .layer(middleware::from_fn_with_state(state.clone(), guard))
            .with_state(state);
        for (host, origin, expected) in [
            ("example.invalid", "https://other.invalid", Code::FORBIDDEN),
            ("other.invalid", "https://example.invalid", Code::FORBIDDEN),
            ("example.invalid", "", Code::FORBIDDEN),
            (
                "example.invalid",
                "https://example.invalid",
                Code::UNAUTHORIZED,
            ),
        ] {
            let request = Request::builder()
                .uri("/control")
                .header("host", host)
                .header("origin", origin)
                .header("upgrade", "websocket")
                .header("connection", "upgrade")
                .header("sec-websocket-version", "13")
                .header("sec-websocket-key", "test")
                .body(Body::empty())
                .unwrap();

            let response = routes.clone().oneshot(request).await.unwrap();
            assert_eq!(response.status(), expected);
        }
    }
    #[tokio::test]
    async fn clipboard_requires_session_and_active_control() {
        let (app, p) = fixture();
        for (headers, code) in [
            (HeaderMap::new(), Code::UNAUTHORIZED),
            (signin(&app, &p).await, Code::CONFLICT),
        ] {
            for op in ["copy", "paste", "selection"] {
                let result = clipboard::transfer(
                    State(app.clone()),
                    headers.clone(),
                    Json(json!({"operation":op})),
                )
                .await;
                assert_eq!(result.unwrap_err(), code);
            }
        }
    }
    #[tokio::test]
    async fn rotation_expiry_and_logout() {
        let (app, p) = fixture();
        assert!(session(&app, &HeaderMap::new()).is_err());
        let first = signin(&app, &p).await;
        let old = session(&app, &first).unwrap();
        let second = signin(&app, &p).await;
        assert!(!old.valid() && session(&app, &first).is_err());
        let current = session(&app, &second).unwrap();
        logout(State(app.clone()), second.clone()).await.unwrap();
        assert!(!current.valid() && session(&app, &second).is_err());
        let third = signin(&app, &p).await;
        *session(&app, &third).unwrap().active.lock().unwrap() -= Duration::from_secs(1801);
        assert!(session(&app, &third).is_err());
    }
    #[tokio::test]
    async fn login_throttle() {
        let (app, _) = fixture();
        app.auth.lock().unwrap().failures = vec![Instant::now(); 4];
        for code in [Code::UNAUTHORIZED, Code::TOO_MANY_REQUESTS] {
            assert_eq!(
                login(State(app.clone()), Json(json!({})))
                    .await
                    .unwrap_err(),
                code
            )
        }
    }
}
