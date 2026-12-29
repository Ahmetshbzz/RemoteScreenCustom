use axum::serve::ListenerExt;
mod clipboard;
mod device;
mod display;
mod media;
mod turn;
mod upload;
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
    device_file: Option<std::path::PathBuf>,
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
    verifier: [u8; 32],
    remembered_until: Option<u64>,
    born: Instant,
    active: Mutex<Instant>,
    revoked: watch::Sender<bool>,
    turn_cache: tokio::sync::Mutex<Option<(Instant, Option<RTCIceServer>)>>,
    standby: Mutex<Option<tokio::sync::oneshot::Sender<()>>>,
    control: Arc<Semaphore>,
    video: Arc<Semaphore>,
    mic: Arc<Semaphore>,
    speaker: Arc<Semaphore>,
    clipboard: Semaphore,
    upload: Semaphore,
    refresh: tokio::sync::Notify,
    frames: watch::Sender<Option<Frame>>,
}
impl Session {
    fn new(verifier: [u8; 32], remembered_until: Option<u64>) -> Self {
        Self {
            verifier,
            remembered_until,
            born: Instant::now(),
            active: Mutex::new(Instant::now()),
            revoked: watch::channel(false).0,
            turn_cache: tokio::sync::Mutex::new(None),
            standby: Mutex::new(None),
            control: Arc::new(Semaphore::new(1)),
            video: Arc::new(Semaphore::new(1)),
            mic: Arc::new(Semaphore::new(1)),
            speaker: Arc::new(Semaphore::new(1)),
            clipboard: Semaphore::new(1),
            upload: Semaphore::new(1),
            refresh: tokio::sync::Notify::new(),
            frames: watch::channel(None).0,
        }
    }

    fn valid(&self) -> bool {
        !*self.revoked.borrow()
            && self.remembered_until.is_none_or(|end| device::now() < end)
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
    if token.len() != 64 {
        return Err(Code::UNAUTHORIZED);
    }
    let key = device::verifier(app, token);
    let mut auth = app.auth.lock().unwrap();
    let current = auth
        .current
        .clone()
        .filter(|s| bool::from(s.verifier.ct_eq(&key)) && !*s.revoked.borrow())
        .ok_or(Code::UNAUTHORIZED)?;
    if current.valid() {
        return Ok(current);
    }
    let until = current
        .remembered_until
        .filter(|end| device::now() < *end)
        .ok_or(Code::UNAUTHORIZED)?;
    // Expired media connections are disposable. A valid remembered device
    // gets a fresh short-lived session, including after a server restart.
    current.revoked.send_replace(true);
    let fresh = Arc::new(Session::new(key, Some(until)));
    auth.current = Some(fresh.clone());
    Ok(fresh)
}
fn cookie(app: &Config, token: &str, remember: bool) -> impl IntoResponse + use<> {
    let secure = if app.origin.starts_with("https:") {
        "; Secure"
    } else {
        ""
    };
    let end = if token.is_empty() {
        "; Max-Age=0".to_owned()
    } else if remember {
        format!("; Max-Age={}", device::LIFETIME)
    } else {
        String::new()
    };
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
    // Keep the phone signed in across Safari restarts and server restarts unless
    // the user explicitly unchecks "remember". Explicit logout clears the saved device.
    let remember = app.device_file.is_some() && data["remember"].as_bool().unwrap_or(true);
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
    let verifier = device::verifier(&app, &token);
    let expires = remember.then(|| device::now().saturating_add(device::LIFETIME));
    if let Some(path) = &app.device_file {
        if let Some(until) = expires {
            device::save(path, &verifier, until)
        } else {
            device::clear(path)
        }
        .map_err(|_| Code::INTERNAL_SERVER_ERROR)?;
    }
    let fresh = Arc::new(Session::new(verifier, expires));
    if let Some(old) = a.current.replace(fresh.clone()) {
        old.revoked.send_replace(true);
    }
    turn::prepare(fresh);
    Ok(cookie(&app, &token, remember).into_response())
}
async fn logout(State(app): State<App>, h: HeaderMap) -> Result<Response, Code> {
    let current = session(&app, &h)?;
    let mut auth = app.auth.lock().unwrap();
    if auth
        .current
        .as_ref()
        .is_some_and(|s| Arc::ptr_eq(s, &current))
    {
        if let Some(path) = &app.device_file {
            device::clear(path).map_err(|_| Code::INTERNAL_SERVER_ERROR)?;
        }
        current.revoked.send_replace(true);
        auth.current = None;
    }
    Ok(cookie(&app, "", false).into_response())
}
async fn socket(
    State(app): State<App>,
    h: HeaderMap,
    ws: WebSocketUpgrade,
    uri: axum::http::Uri,
) -> Result<Response, Code> {
    let s = session(&app, &h)?;
    if uri.path() == "/video" && turn::rtc_only(turn::key_path().is_some()) {
        return Err(Code::FORBIDDEN);
    }
    let control = uri.path() == "/control";
    let mic = uri.path() == "/mic";
    let speaker = uri.path() == "/audio";
    let slot = if mic {
        &s.mic
    } else if speaker {
        &s.speaker
    } else if control {
        &s.control
    } else {
        &s.video
    }
    .clone();
    let permit = match slot.clone().try_acquire_owned() {
        Ok(permit) => permit,
        Err(_) if control => {
            // Safari may discard a suspended tab without closing its socket.
            // Only this authenticated session can reclaim its paused or
            // unresponsive control slot. The previous owner exits first.
            let old = s.standby.lock().unwrap().take().ok_or(Code::CONFLICT)?;
            let _ = old.send(());
            tokio::time::timeout(Duration::from_millis(750), slot.acquire_owned())
                .await.map_err(|_| Code::CONFLICT)?.map_err(|_| Code::CONFLICT)?
        }
        Err(_) => return Err(Code::CONFLICT),
    };
    Ok(ws
        .max_message_size(65536)
        .max_frame_size(65536)
        .on_upgrade(move |ws| async move {
            let _permit = permit;
            if mic {
                tokio::select! {_=s.expired()=>{},_=media::microphone(ws,&s)=>{}}
            } else if speaker {
                tokio::select! {_=s.expired()=>{},_=media::speaker(ws,&s)=>{}}
            } else if control {
                tokio::select! {
                    _ = s.expired() => {}
                    result = media::control(ws, &s, &app.ice) => {
                        if result.is_err() {eprintln!("Control stream ended")}
                    }
                }
                s.standby.lock().unwrap().take();
                s.frames.send_replace(None);
            } else {
                tokio::select! {
                    _ = s.expired() => {}
                    _ = media::fallback(ws, &s) => {}
                }
            }
        }))
}
const SCRIPT: &str = include_str!("../target/panel.js");
const STYLE: &str = include_str!("../realtime/style.css");

fn asset_version(content: &str) -> String {
    use sha2::{Digest, Sha256};
    format!("v={:x}", Sha256::digest(content))
}
static JS_VERSION: std::sync::LazyLock<String> = std::sync::LazyLock::new(|| asset_version(SCRIPT));
static CSS_VERSION: std::sync::LazyLock<String> = std::sync::LazyLock::new(|| asset_version(STYLE));

fn cache_policy(uri: &axum::http::Uri) -> &'static str {
    match (uri.path(), uri.query()) {
        ("/app.js", Some(v)) if v == JS_VERSION.as_str() => "private, max-age=31536000, immutable",
        ("/style.css", Some(v)) if v == CSS_VERSION.as_str() => "private, max-age=31536000, immutable",
        _ => "no-store",
    }
}

async fn guard(State(app): State<App>, req: Request<Body>, next: Next) -> Response {
    let h = req.headers();
    let post = req.method() == "POST";
    let required_type = if req.uri().path() == "/api/upload" { "application/octet-stream" } else { "application/json" };
    let socket = matches!(req.uri().path(), "/control" | "/video" | "/mic" | "/audio");
    if header(h, "host") != app.origin.split_once("://").unwrap().1
        || ((post || socket || h.contains_key("origin")) && header(h, "origin") != app.origin)
        || (post
            && (header(h, "x-remote-intent") != "1"
                || header(h, "content-type") != required_type))
        || (!socket && h.contains_key("upgrade"))
    {
        return Code::FORBIDDEN.into_response();
    }
    let cache = cache_policy(req.uri());
    let mut r = next.run(req).await;
    // Explicit WS scheme for browsers that do not match it with 'self'.
    let ws_origin = app.origin.replacen("http", "ws", 1);
    let csp = format!(
        "default-src 'none'; script-src 'self'; style-src 'self'; media-src 'self' blob:; connect-src 'self' {ws_origin}; form-action 'none'; frame-ancestors 'none'; base-uri 'none'"
    );
    r.headers_mut()
        .insert("content-security-policy", csp.parse().unwrap());
    for (k, v) in [
        ("cache-control", if r.status() == Code::OK { cache } else { "no-store" }),
        ("x-content-type-options", "nosniff"),
        ("x-frame-options", "DENY"),
        ("referrer-policy", "no-referrer"),
    ] {
        r.headers_mut().insert(k, v.parse().unwrap());
    }
    r
}
fn credentials(external: bool) -> anyhow::Result<([u8; 32], [u8; 32])> {
    use std::io::{Read, Write};
    use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
    let path = std::env::var_os("RS_AUTH_FILE");
    if let Some(ref file) = path {
        anyhow::ensure!(!std::path::Path::new(file).is_symlink(), "Unexpected verifier symlink");
    }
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
    // Only the standalone, loopback-only demo may use its sample password.
    // An interrupted install must never create a default login on a live tunnel.
    let password = match std::env::var("RS_PANEL_PASSWORD") {
        Ok(value) => value,
        Err(std::env::VarError::NotPresent) if !external && path.is_none() => "808080".into(),
        Err(_) => anyhow::bail!("Missing panel credentials. Run setup or supply RS_PANEL_PASSWORD."),
    };
    anyhow::ensure!(
        !password.is_empty() && password.len() <= 256,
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
    let started = Instant::now();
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
    let (salt, digest) = credentials(external.is_some())?;
    let device_file = std::env::var_os("RS_AUTH_FILE").map(|mut name| {
        name.push(".device.secret");
        std::path::PathBuf::from(name)
    });
    let current = device_file
        .as_deref()
        .and_then(device::load)
        .map(|(key, until)| Arc::new(Session::new(key, Some(until))));
    let state = Arc::new(Config {
        device_file,
        cookie: if external.is_some() {
            "__Host-rs_session"
        } else {
            "rs_session"
        },
        origin: external.unwrap_or_else(|| format!("http://127.0.0.1:{port}")),
        salt,
        hash: digest,
        login: Semaphore::new(1),
        auth: Mutex::new(Auth {
            current,
            failures: vec![],
        }),
        ice,
    });
    let routes = Router::new()
        .route(
            "/",
            get(|State(app): State<App>, h: HeaderMap| async move {
                let html = include_str!("../realtime/index.html")
                    .replace("/app.js", &format!("/app.js?{}", *JS_VERSION))
                    .replace("/style.css", &format!("/style.css?{}", *CSS_VERSION));
                axum::response::Html(if let Ok(current) = session(&app, &h) {
                    turn::prepare(current);
                    let remember = u8::from(app.device_file.is_some());
                    html.replacen("<html ", &format!("<html data-session=\"active\" data-remember=\"{remember}\" "), 1)
                } else {
                    html
                })
            }),
        )
        .route(
            "/app.js",
            get(|| async {
                (
                    [("content-type", "application/javascript")],
                    SCRIPT,
                )
            }),
        )
        .route(
            "/style.css",
            get(|| async {
                (
                    [("content-type", "text/css")],
                    STYLE,
                )
            }),
        )
        .route("/api/login", post(login))
        .route("/api/logout", post(logout))
        .route("/api/upload", post(upload::receive))
        .route(
            "/api/clipboard",
            post(clipboard::transfer).layer(DefaultBodyLimit::max(100_000)),
        )
        .route(
            "/api/status",
            get(|State(app): State<App>, h: HeaderMap| async move {
                (
                    [(
                        "x-remember-device",
                        if app.device_file.is_some() { "1" } else { "0" },
                    )],
                    session(&app, &h).map(|current| {
                        // After a reboot the remembered device has a cold TURN cache.
                        turn::prepare(current);
                        Json(json!({"ok":true}))
                    }),
                )
            }),
        )
        .route("/control", get(socket))
        .route("/video", get(socket))
        .route("/mic", get(socket))
        .route("/audio", get(socket))
        .route(
            "/listen.js",
            get(|| async {
                (
                    [("content-type", "application/javascript")],
                    include_str!("../target/listen.js"),
                )
            }),
        )
        .route(
            "/voice.js",
            get(|| async {
                (
                    [("content-type", "application/javascript")],
                    include_str!("../target/worklet.js"),
                )
            }),
        )
        .layer(DefaultBodyLimit::max(2048))
        .layer(middleware::from_fn_with_state(state.clone(), guard))
        .with_state(state);
    let listener = tokio::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, port)).await?;
    // Serve the login page and session checks while the virtual display settles.
    display::warm_up();
    eprintln!("Listening on loopback port {port} init_ms={}", started.elapsed().as_millis());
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
                device_file: None,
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
    #[test]
    fn cache_only_current_static_assets() {
        for (path, body) in [("/app.js", SCRIPT), ("/style.css", STYLE)] {
            let uri = format!("{path}?{}", asset_version(body)).parse().unwrap();
            assert!(cache_policy(&uri).contains("immutable"));
            assert_eq!(cache_policy(&path.parse().unwrap()), "no-store");
        }
        for path in ["/", "/api/status", "/app.js?v=old", "/control"] {
            assert_eq!(cache_policy(&path.parse().unwrap()), "no-store");
        }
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
    async fn upload_rejects_missing_session_and_unsafe_filename_before_body() {
        use tower::ServiceExt;
        let (app, p) = fixture();
        let router = Router::new().route("/api/upload", post(upload::receive))
            .layer(middleware::from_fn_with_state(app.clone(), guard)).with_state(app.clone());
        let submit = |cookie: &str, origin: &str, name: &str| Request::builder()
            .method("POST").uri("/api/upload").header("host", "example.invalid")
            .header("origin", origin).header("x-remote-intent", "1")
            .header("content-type", "application/octet-stream").header("cookie", cookie)
            .header("x-remote-filename", name).body(Body::from("fixture")).unwrap();
        assert_eq!(router.clone().oneshot(submit("", "https://example.invalid", "safe.png")).await.unwrap().status(), Code::UNAUTHORIZED);
        let h=signin(&app,&p).await;
        let cookie=header(&h,"cookie");
        assert_eq!(router.clone().oneshot(submit(cookie,"https://foreign.invalid","safe.png")).await.unwrap().status(), Code::FORBIDDEN);
        assert_eq!(router.oneshot(submit(cookie,"https://example.invalid","..%2Fsecret")).await.unwrap().status(), Code::BAD_REQUEST);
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
    async fn remembered_device_survives_refresh_and_is_revocable() {
        let (mut app, p) = fixture();
        let path = std::env::temp_dir().join(format!("rs-{}.secret", rand::random::<u128>()));
        Arc::get_mut(&mut app).unwrap().device_file = Some(path.clone());
        let r = login(
            State(app.clone()),
            Json(json!({"password":p,"remember":false})),
        )
        .await
        .unwrap();
        assert!(!header(r.headers(), "set-cookie").contains("Max-Age="));
        assert!(!path.exists());
        let r = login(
            State(app.clone()),
            Json(json!({"password":p,"remember":true})),
        )
        .await
        .unwrap();
        let cookie = header(r.headers(), "set-cookie");
        assert!(cookie.contains("Max-Age=2592000"));
        let mut h = HeaderMap::new();
        h.insert("cookie", cookie.split(';').next().unwrap().parse().unwrap());
        let (key, until) = device::load(&path).unwrap();
        app.auth.lock().unwrap().current = Some(Arc::new(Session::new(key, Some(until))));
        let restored = session(&app, &h).unwrap();
        *restored.active.lock().unwrap() -= Duration::from_secs(1801);
        assert!(session(&app, &h).is_ok());
        assert!(!restored.valid());
        Arc::get_mut(&mut app).unwrap().hash[0] ^= 1;
        assert!(session(&app, &h).is_err());
        Arc::get_mut(&mut app).unwrap().hash[0] ^= 1;
        logout(State(app.clone()), h.clone()).await.unwrap();
        assert!(!path.exists() && session(&app, &h).is_err());
        device::save(&path, &key, device::now() - 1).unwrap();
        assert!(device::load(&path).is_none());
        device::clear(&path).unwrap();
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
