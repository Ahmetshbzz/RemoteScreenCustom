use super::*;
use anyhow::{Result, ensure};
use axum::{
    body::Bytes,
    extract::ws::{Message, WebSocket},
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    process::Command,
    sync::mpsc,
    time::timeout,
};
use webrtc::{
    api::{
        APIBuilder,
        interceptor_registry::register_default_interceptors,
        media_engine::{MIME_TYPE_H264, MediaEngine},
    },
    interceptor::registry::Registry,
    peer_connection::{
        RTCPeerConnection, configuration::RTCConfiguration,
        peer_connection_state::RTCPeerConnectionState,
        sdp::session_description::RTCSessionDescription,
    },
    rtcp::payload_feedbacks::picture_loss_indication::PictureLossIndication,
    rtp::{codecs::h264::H264Payloader, header::Header, packet::Packet, packetizer::Payloader},
    rtp_transceiver::rtp_codec::{RTCRtpCodecCapability, RTCRtpCodecParameters, RTPCodecType},
    track::track_local::{TrackLocalWriter, track_local_static_rtp::TrackLocalStaticRTP},
};
#[derive(Clone)]
pub struct Frame {
    seq: u64,
    data: Bytes,
    key: bool,
    pts: u32,
}
fn word(data: &[u8], offset: usize) -> u32 {
    u32::from_be_bytes(data[offset..offset + 4].try_into().unwrap())
}
async fn read_frames(
    mut output: tokio::process::ChildStdout,
    s: &Session,
    paused: &std::sync::atomic::AtomicBool,
) -> Result<()> {
    for seq in 1.. {
        let n = output.read_u32().await? as usize;
        ensure!((25..=4194304).contains(&n));
        let mut data = vec![0; n];
        output.read_exact(&mut data).await?;
        if paused.load(std::sync::atomic::Ordering::Relaxed) {
            continue;
        }
        // The encoder already knows the sync status. Avoid scanning every
        // byte of every frame in the control task.
        let key = word(&data, 8) & 4 != 0;
        let pts = word(&data, 12);
        s.frames.send_replace(Some(Frame {
            seq,
            data: data.into(),
            key,
            pts,
        }));
    }
    Ok(())
}
#[derive(Default)]
struct Continuity {
    last: u64,
    waiting: bool,
    skipped: u64,
    requested: Option<Instant>,
}
impl Continuity {
    // Ask for one recovery frame immediately on a gap. Bound repeated requests
    // while the encoder is still producing the first one.
    fn refresh_due(&mut self, now: Instant) -> bool {
        if !self.waiting
            || self
                .requested
                .is_some_and(|t| now.duration_since(t) < Duration::from_millis(350))
        {
            return false;
        }
        self.requested = Some(now);
        true
    }
    fn accept(&mut self, f: &Frame) -> bool {
        if self.last == 0 || self.last + 1 != f.seq {
            if self.last > 0 {
                self.skipped += f.seq.saturating_sub(self.last + 1)
            }
            self.waiting = true;
        }
        self.last = f.seq;
        if f.key {
            self.waiting = false
        }
        if self.waiting {
            self.skipped += 1
        }
        !self.waiting
    }
}
pub async fn fallback(mut ws: WebSocket, s: &Session) -> Result<()> {
    let mut frames = s.frames.subscribe();
    let mut c = Continuity::default();
    loop {
        tokio::select! {
            _ = frames.changed() => {
                let Some(f) = frames.borrow_and_update().clone() else {return Ok(())};
                if c.accept(&f) {
                    timeout(Duration::from_millis(300), ws.send(Message::Binary(f.data))).await??;
                } else if c.refresh_due(Instant::now()){
                    s.refresh.notify_one();
                }
            }
            // A static desktop may not produce another frame after a gap.
            _ = tokio::time::sleep(Duration::from_millis(350)), if c.waiting => {
                if c.refresh_due(Instant::now()) { s.refresh.notify_one(); }
            }
            msg = ws.recv() => if !matches!(msg, Some(Ok(Message::Pong(_)))) {return Ok(())}
        }
    }
}
struct Peer(Arc<RTCPeerConnection>);
impl Drop for Peer {
    fn drop(&mut self) {
        let pc = self.0.clone();
        tokio::spawn(async move {
            let _ = pc.close().await;
        });
    }
}
// Anchor RTP to the current frame, including idle gaps. Accumulate fractional
// ticks across the 32-bit IPC microsecond counter rollover.
struct RtpClock {
    previous: Option<u32>,
    ticks: u32,
    remainder: u64,
}
impl RtpClock {
    fn stamp(&mut self, pts: u32) -> u32 {
        if let Some(previous) = self.previous.replace(pts) {
            let elapsed = pts.wrapping_sub(previous);
            let dt = if elapsed > u32::MAX / 2 { 1 } else { elapsed };
            let scaled = u64::from(dt) * 9 + self.remainder;
            self.remainder = scaled % 100;
            self.ticks = self.ticks.wrapping_add(((scaled / 100) as u32).max(1));
        }
        self.ticks
    }
}
async fn rtc(
    offer: Value,
    ice: Vec<RTCIceServer>,
    mut frames: watch::Receiver<Option<Frame>>,
    tx: mpsc::Sender<Value>,
    commands: mpsc::Sender<Bytes>,
) -> Result<()> {
    let mut engine = MediaEngine::default();
    let cap = RTCRtpCodecCapability {
        mime_type: MIME_TYPE_H264.into(),
        clock_rate: 90000,
        sdp_fmtp_line: "level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f"
            .into(),
        ..Default::default()
    };
    engine.register_codec(
        RTCRtpCodecParameters {
            capability: cap.clone(),
            payload_type: 102,
            ..Default::default()
        },
        RTPCodecType::Video,
    )?;
    let registry = register_default_interceptors(Registry::new(), &mut engine)?;
    let api = APIBuilder::new()
        .with_media_engine(engine)
        .with_interceptor_registry(registry)
        .build();
    let peer = Peer(Arc::new(
        api.new_peer_connection(RTCConfiguration {
            ice_servers: ice,
            ..Default::default()
        })
        .await?,
    ));
    let pc = &peer.0;
    pc.on_data_channel(Box::new(move |channel| {
        let commands = commands.clone();
        Box::pin(async move {
            if channel.label() != "input" {
                let _ = channel.close().await;
                return;
            }
            channel.on_message(Box::new(move |msg| {
                let commands = commands.clone();
                Box::pin(async move {
                    if msg.is_string && msg.data.len() <= 4096 {
                        let _ = commands.send(msg.data).await;
                    }
                })
            }));
        })
    }));
    let track = Arc::new(TrackLocalStaticRTP::new(cap, "screen".into(), "mac".into()));
    let sender = pc.add_track(track.clone()).await?;
    let remote: RTCSessionDescription = serde_json::from_value(offer)?;
    pc.set_remote_description(remote).await?;
    let answer = pc.create_answer(None).await?;
    let mut gathered = pc.gathering_complete_promise().await;
    pc.set_local_description(answer).await?;
    let _ = timeout(Duration::from_secs(5), gathered.recv()).await;
    tx.send(json!({"answer":pc.local_description().await}))
        .await?;
    let mut c = Continuity::default();
    let mut clock = RtpClock {
        previous: None,
        ticks: rand::random(),
        remainder: 0,
    };
    let mut sequence: u16 = rand::random();
    let mut payloader = H264Payloader::default();
    let mut connected = false;
    let mut interval = tokio::time::interval(Duration::from_millis(100));
    interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    loop {
        tokio::select! {
            _ = interval.tick() => {
                if !connected && pc.connection_state() == RTCPeerConnectionState::Connected {
                    connected = true;
                    c.waiting = true;
                }
                if matches!(pc.connection_state(),RTCPeerConnectionState::Failed | RTCPeerConnectionState::Closed){break}
            }
            packets = sender.read_rtcp() => {
                if packets?.0.iter().any(|p| p.as_any().is::<PictureLossIndication>()) {
                    c.waiting = true;
                }
            }
            _ = frames.changed(), if connected => {
                let Some(f) = frames.borrow_and_update().clone() else {break};
                if c.accept(&f) {
                    let timestamp = clock.stamp(f.pts);
                    let fragments = payloader.payload(1180, &f.data.slice(20..))?;
                    let count = fragments.len();
                    // A saturated/failed RTC write must not hold an old frame
                    // indefinitely. Abort this peer and let the existing WS
                    // fallback request a fresh sync frame.
                    timeout(Duration::from_millis(350), async {
                        for (index, payload) in fragments.into_iter().enumerate() {
                            let header = Header {
                                version: 2, marker: index + 1 == count, sequence_number: sequence,
                                timestamp, ..Default::default()
                            };
                            track.write_rtp(&Packet {header, payload}).await?;
                            sequence = sequence.wrapping_add(1);
                        }
                        Ok::<(), anyhow::Error>(())
                    }).await??;
                }
            }
        }
        if connected && c.refresh_due(Instant::now()) {
            tx.send(json!("idr")).await?;
        }
    }
    Ok(())
}
async fn send(ws: &mut WebSocket, v: Value) -> Result<()> {
    timeout(
        Duration::from_secs(2),
        ws.send(Message::Text(v.to_string().into())),
    )
    .await??;
    Ok(())
}
// Give the helper a chance to release a held mouse button on stdin EOF.
// Retain kill-on-drop as the backstop if the capture API hangs.
struct Helper(Option<tokio::process::Child>);
impl Drop for Helper {
    fn drop(&mut self) {
        if let Some(mut process) = self.0.take() {
            tokio::spawn(async move {
                let _ = timeout(Duration::from_millis(750), process.wait()).await;
            });
        }
    }
}
fn valid_input(v: &Value) -> bool {
    let point = || {
        ["x", "y"].iter().all(|key| {
            v[*key]
                .as_f64()
                .is_some_and(|n| n.is_finite() && (0.0..=1.0).contains(&n))
        })
    };
    let bounded =
        |key: &str, min: i64, max: i64| v[key].as_i64().is_some_and(|n| (min..=max).contains(&n));
    let text = || {
        v["text"]
            .as_str()
            .is_some_and(|s| s.encode_utf16().count() <= 512)
    };
    match v["kind"].as_str() {
        Some("move" | "tap" | "right" | "dragStart" | "dragMove" | "dragEnd") => point(),
        Some("scroll") => {
            point()
                && bounded("dy", -720, 720)
                && (v.get("dx").is_none() || bounded("dx", -720, 720))
        }
        Some("dragHold") => true,
        Some("text") => text(),
        Some("edit") => text() && bounded("move", -512, 512) && bounded("erase", 0, 512),
        Some("key") => {
            matches!(
                v["key"].as_str(),
                Some(
                    "Backspace"
                        | "Enter"
                        | "Escape"
                        | "Tab"
                        | "ArrowLeft"
                        | "ArrowRight"
                        | "ArrowDown"
                        | "ArrowUp"
                        | "Delete"
                        | "Space"
                        | "Home"
                        | "End"
                        | "PageUp"
                        | "PageDown"
                )
            ) && v.get("shift").is_none_or(|value| value.is_boolean())
        }
        Some("shortcut") => matches!(
            v["key"].as_str(),
            Some(
                "copy"
                    | "paste"
                    | "cut"
                    | "redo"
                    | "save"
                    | "find"
                    | "bold"
                    | "italic"
                    | "underline"
                    | "selectAll"
                    | "undo"
                    | "back"
                    | "forward"
                    | "left"
                    | "right"
                    | "mission"
                    | "windows"
            )
        ),
        _ => false,
    }
}
async fn reject_input(ws: &mut WebSocket) -> Result<()> {
    send(ws, json!({"inputRejected":true})).await
}
const PERMISSION_ERROR: &str =
    "Mac ekran kaydı veya erişilebilirlik izni eksik. İzinleri kontrol edip paneli yeniden aç.";

pub async fn control(mut ws: WebSocket, s: &Session, ice: &[RTCIceServer]) -> Result<()> {
    use std::process::Stdio;
    let path = std::env::current_exe()?
        .parent()
        .unwrap()
        .join("../capture");
    let mut helper = Command::new(path);
    helper.env_clear();
    let mut child = helper
        .stderr(Stdio::piped())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .kill_on_drop(true)
        .spawn()?;
    let mut events =
        tokio::io::AsyncBufReadExt::lines(tokio::io::BufReader::new(child.stderr.take().unwrap()));
    let mut input = child.stdin.take().unwrap();
    let paused = std::sync::atomic::AtomicBool::new(false);
    let reader = read_frames(child.stdout.take().unwrap(), s, &paused);
    let mut helper_guard = Helper(Some(child));
    let (commands, mut direct) = mpsc::channel::<Bytes>(16);
    let mut drag: Option<Instant> = None;
    tokio::pin!(reader);
    let (tx, mut rx) = mpsc::channel(8);
    // Poll packetization and ICE separately from the input loop. Dropping
    // the JoinSet on logout also cancels a pending offer or RTP write.
    let mut stream = tokio::task::JoinSet::new();
    let mut offered = false;
    let mut websocket_only = false;
    let mut hevc_requested = false;
    send(&mut ws, json!({"ice":ice})).await?;
    let mut window = Instant::now();
    let mut count = 0;
    let mut last_level = Instant::now() - Duration::from_secs(5);
    let mut heartbeat = Instant::now();
    let mut timer = tokio::time::interval(Duration::from_millis(250));
    loop {
        let v = tokio::select! {
            Ok(Some(line)) = events.next_line() => {
                if let Some(payload) = line.strip_prefix("event:")
                    && let Ok(value) = serde_json::from_str::<Value>(payload)
                {
                    if value["permissionLost"] == true {
                        send(&mut ws, json!({"error":PERMISSION_ERROR})).await?;
                        break;
                    }
                    if value["permissionPending"] == true {
                        send(&mut ws, json!({"permissionPending":true})).await?;
                    } else if value["inputRejected"] == true {
                        reject_input(&mut ws).await?;
                    } else if !paused.load(std::sync::atomic::Ordering::Relaxed)
                        && (value["fields"].is_array() || value["fieldTap"].is_number() || value["clipboard"].is_i64() || value["dictation"].is_boolean()) {
                        send(&mut ws,value).await?;
                    }
                }
                continue
            }
            _ = &mut reader => {
                // Capture EOF and stderr are independent pipes. If the
                // process has exited because of permissions, preserve the
                // reason even when EOF wins the select race.
                if let Some(process) = helper_guard.0.as_mut()
                    && let Ok(Ok(status)) = timeout(Duration::from_secs(1), process.wait()).await
                    && status.code() == Some(2)
                {
                    send(&mut ws, json!({"error":PERMISSION_ERROR})).await?;
                }
                break
            }
            _ = timer.tick() => {
                ensure!(heartbeat.elapsed().as_secs() < 20);
                if drag.is_some_and(|t| t.elapsed().as_secs()>=3) {
                    input.write_all(b"release\n").await?;
                    drag=None;
                }
                continue
            }
            _ = s.refresh.notified() => {json!({"idr":true})}
            _ = stream.join_next(), if !stream.is_empty() => {
                input.write_all(b"release\n").await?;
                drag=None;
                send(&mut ws, json!({"fallback":true})).await?;
                continue
            }
            Some(v) = rx.recv() => {
                if v == "idr" {json!({"idr":true})}
                else {send(&mut ws,v).await?; continue}
            }
            Some(message) = direct.recv() => {
                if stream.is_empty(){continue}
                let v:Value=serde_json::from_slice(&message).unwrap_or(Value::Null);
                if ["level","idr","hevc","budget","offer","suspend","fallback","ping"].iter().any(|key| v.get(*key).is_some()) {
                    Value::Null
                } else {v}
            }
            message = ws.recv() => {
                let Some(Ok(Message::Text(text))) = message else {break};
                ensure!(s.valid());
                let v: Value = serde_json::from_str(&text).unwrap_or(Value::Null);
                if v["offer"].is_object() {
                    if !offered && !websocket_only {
                        offered=true;
                        stream.spawn(rtc(v["offer"].clone(),ice.to_vec(),s.frames.subscribe(),tx.clone(),commands.clone()));
                    }
                    continue
                }
                if v["fallback"] == true {
                    input.write_all(b"release\n").await?;
                    drag=None;
                    websocket_only = true;
                    stream.shutdown().await;
                    continue
                }
                if let Some(hidden)=v["suspend"].as_bool(){
                    if hidden { drag = None; }
                    paused.store(hidden,std::sync::atomic::Ordering::Relaxed);
                    heartbeat=Instant::now();
                    input.write_all(if hidden{b"suspend\n".as_slice()}else{b"resume\n".as_slice()}).await?;
                    continue
                }
                if v["ping"].is_number() {
                    heartbeat = Instant::now();
                    let stats = s.frames.borrow().as_ref().map(|f| json!({
                        "capture": word(&f.data,0), "encode": word(&f.data,4),
                        "hw": word(&f.data,8) & 1, "hevc": word(&f.data,8) & 2 != 0, "drops": word(&f.data,16),
                        "seq": f.seq, "time": s.born.elapsed().as_millis(),
                        "idle": word(&f.data,8) & 8 != 0
                    }));
                    send(&mut ws, json!({"pong":v["ping"], "stats":stats})).await?;
                    continue
                }
                v
            }
        };
        if window.elapsed().as_secs() >= 1 {
            count = 0;
            window = Instant::now()
        }
        count += 1;
        // Bursts of buffered motion should not evict a drag release or a click.
        ensure!(count <= 240 && s.valid());
        if count > 90 && matches!(v["kind"].as_str(), Some("scroll" | "dragMove" | "move")) {
            continue;
        }
        let line = if v["idr"] == true {
            if paused.load(std::sync::atomic::Ordering::Relaxed) {
                continue;
            }
            "idr".into()
        } else if let Some(hevc) = v["hevc"].as_bool() {
            // H.264 is the negotiated RTP payload. Only change the encoder
            // after RTC has been shut down, once per connection plus rollback.
            if !websocket_only || (hevc && hevc_requested) {
                continue;
            }
            if hevc {
                hevc_requested = true;
                "hevc".into()
            } else {
                "avc".into()
            }
        } else if let Some(budget) = v["budget"].as_u64() {
            if !(45..=100).contains(&budget) {
                continue;
            }
            format!("budget:{budget}")
        } else if let Some(level) = v["level"].as_u64() {
            if level > 5 || last_level.elapsed().as_millis() < 250 {
                continue;
            }
            last_level = Instant::now();
            level.to_string()
        } else {
            if !valid_input(&v) {
                reject_input(&mut ws).await?;
                continue;
            }
            match v["kind"].as_str() {
                // Refresh a held press without sending fake motion to macOS.
                // An expired or suspended drag can never be revived this way.
                Some("dragHold") => {
                    if let Some(t) = drag.as_mut() {
                        *t = Instant::now();
                    }
                    continue;
                }
                Some("dragStart") => drag = Some(Instant::now()),
                Some("dragMove") if drag.is_some() => drag = Some(Instant::now()),
                Some("dragEnd") => drag = None,
                _ => {}
            }
            *s.active.lock().unwrap() = Instant::now();
            let mut command = v.clone();
            command["action"] = json!("input");
            command.to_string()
        };
        timeout(
            Duration::from_millis(250),
            input.write_all(format!("{line}\n").as_bytes()),
        )
        .await??;
    }
    Ok(())
}

// 48 kHz mono, 20 ms. Kısa duraklamalarda oynatma tamponunu koru.
// Sadece tam sıfır paketlerini at, düşük seviyeli sesleri kesme.
#[derive(Default)]
struct SpeakerStream {
    silent_frames: u16,
}

impl SpeakerStream {
    fn packet(&mut self, frame: &[u8; 1920]) -> Option<Message> {
        if frame.iter().any(|&byte| byte != 0) {
            self.silent_frames = 0;
        } else {
            self.silent_frames += 1;
            // 200 ms sessizlikten sonra iPhone tamponunu boşaltıp
            // hoparlörün ses bağlamını uyutabilir. 10 sn'de bir keepalive.
            if self.silent_frames == 11 {
                return Some(Message::Text("quiet".into()));
            }
            if self.silent_frames == 511 {
                self.silent_frames = 11;
                return Some(Message::Text("quiet".into()));
            }
            if self.silent_frames > 10 {
                return None;
            }
        }
        Some(Message::Binary(Bytes::copy_from_slice(frame)))
    }
}

pub async fn speaker(mut ws: WebSocket, s: &Session) -> Result<()> {
    use std::process::Stdio;
    ensure!(s.control.available_permits() == 0);
    let path = std::env::current_exe()?
        .parent()
        .unwrap()
        .join("../speaker");
    let mut child = Command::new(path)
        .env_clear()
        .stdout(Stdio::piped())
        .kill_on_drop(true)
        .spawn()?;
    let mut output = child.stdout.take().unwrap();
    ensure!(timeout(Duration::from_secs(5), output.read_u8()).await?? == 1);
    ws.send(Message::Text("ready".into())).await?;
    let mut stream = SpeakerStream::default();
    let mut frame = [0; 1920];
    let mut filled = 0;
    loop {
        tokio::select! {
            read = output.read(&mut frame[filled..]) => {
                let n = read?;
                ensure!(n > 0, "speaker disconnected");
                filled += n;
                if filled == frame.len() {
                    filled = 0;
                    if let Some(packet) = stream.packet(&frame) {
                        timeout(Duration::from_millis(200), ws.send(packet)).await??;
                    }
                }
            }
            message = ws.recv() => {
                match message {
                    Some(Ok(Message::Close(_))) | None => break,
                    Some(Ok(_)) => {}
                    Some(Err(error)) => return Err(error.into()),
                }
            }
        }
        ensure!(s.valid() && s.control.available_permits() == 0);
    }
    Ok(())
}

pub async fn microphone(mut ws: WebSocket, s: &Session) -> Result<()> {
    use std::process::Stdio;
    ensure!(s.control.available_permits() == 0);
    let path = std::env::current_exe()?
        .parent()
        .unwrap()
        .join("../receiver");
    let mut child = Command::new(path)
        .env_clear()
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .kill_on_drop(true)
        .spawn()?;
    let mut input = child.stdin.take().unwrap();
    ensure!(
        timeout(
            Duration::from_secs(5),
            child.stdout.take().unwrap().read_u8()
        )
        .await??
            == 1
    );
    ws.send(Message::Text("ready".into())).await?;
    let mut start = Instant::now();
    let mut packets = 0;
    // Phone audio can pause briefly when Safari stalls the audio thread.
    // Closing after five seconds made a live call die in the middle.
    while let Some(Ok(Message::Binary(frame))) = timeout(Duration::from_secs(30), ws.recv()).await?
    {
        if start.elapsed().as_secs() >= 1 {
            start = Instant::now();
            packets = 0
        }
        packets += 1;
        ensure!(
            s.valid() && s.control.available_permits() == 0 && frame.len() == 960 && packets <= 100
        );
        timeout(Duration::from_millis(150), input.write_all(&frame)).await??;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rejects_invalid_actions_without_touching_drag_state() {
        for v in [
            Value::Null,
            json!({}),
            json!({"kind":"tap","x":2,"y":0}),
            json!({"kind":"dragEnd","x":0.5}),
            json!({"kind":"scroll","x":0.5,"y":0.5,"dy":721}),
            json!({"kind":"key","key":"unknown"}),
            json!({"kind":"shortcut","key":"unknown"}),
            json!({"kind":"text","text":"😀".repeat(257)}),
        ] {
            assert!(!valid_input(&v));
        }
        for v in [
            json!({"kind":"dragStart","x":0.5,"y":0.5}),
            json!({"kind":"dragEnd","x":0.5,"y":0.5}),
            json!({"kind":"move","x":0,"y":1}),
            json!({"kind":"key","key":"Home","shift":true}),
            json!({"kind":"shortcut","key":"redo"}),
            json!({"kind":"scroll","x":0.5,"y":0.5,"dx":720,"dy":-719}),
            json!({"kind":"text","text":"😀".repeat(256)}),
        ] {
            assert!(valid_input(&v));
        }
    }
    #[test]
    fn silence_keeps_socket_alive_and_preserves_first_sample() {
        let mut stream = SpeakerStream::default();
        let mut audio = [0; 1920];
        let mut binary = 0;
        let mut keepalive = 0;
        for _ in 0..3000 {
            match stream.packet(&audio) {
                Some(Message::Binary(_)) => binary += 1,
                Some(Message::Text(text)) if text == "quiet" => keepalive += 1,
                None => {}
                _ => panic!("unexpected audio message"),
            }
        }
        assert_eq!((binary, keepalive), (10, 6));
        audio[1918] = 1;
        assert_eq!(
            stream.packet(&audio),
            Some(Message::Binary(Bytes::copy_from_slice(&audio)))
        );
        for _ in 0..10 {
            assert!(matches!(
                stream.packet(&[0; 1920]),
                Some(Message::Binary(_))
            ));
        }
        assert_eq!(
            stream.packet(&[0; 1920]),
            Some(Message::Text("quiet".into()))
        );
        assert_eq!(stream.packet(&[0; 1920]), None);
    }

    #[test]
    fn gaps_require_idr() {
        let mut c = Continuity::default();
        let mut f = Frame {
            seq: 1,
            key: false,
            pts: 0,
            data: Bytes::new(),
        };
        assert!(!c.accept(&f));
        f.seq = 2;
        f.key = true;
        assert!(c.accept(&f));
        f.seq = 4;
        f.key = false;
        assert!(!c.accept(&f));
        f.seq = 5;
        assert!(!c.accept(&f));
        f.seq = 6;
        f.key = true;
        assert!(c.accept(&f));
        assert_eq!(c.skipped, 4);
    }
    #[test]
    fn keyframe_feedback_is_immediate_and_bounded() {
        let mut c = Continuity::default();
        let t = Instant::now();
        assert!(!c.refresh_due(t));
        c.waiting = true;
        assert!(c.refresh_due(t));
        assert!(!c.refresh_due(t + Duration::from_millis(349)));
        assert!(c.refresh_due(t + Duration::from_millis(350)));
        c.waiting = false;
        assert!(!c.refresh_due(t + Duration::from_secs(1)));
    }
    #[test]
    fn timestamps_follow_source_across_rollover() {
        let mut clock = RtpClock {
            previous: None,
            ticks: u32::MAX - 89,
            remainder: 0,
        };
        assert_eq!(clock.stamp(u32::MAX - 999), u32::MAX - 89);
        assert_eq!(clock.stamp(0), 0);
        assert_eq!(clock.stamp(16667), 1500);
        assert_eq!(clock.stamp(1000000), 90000);
    }
    #[test]
    fn idle_cadence_keeps_continuity_and_rtp_time() {
        let mut clock = RtpClock {
            previous: None,
            ticks: 0,
            remainder: 0,
        };
        let mut continuity = Continuity::default();
        for (index, pts) in [0, 250_000, 500_000, 750_000, 766_667, 783_334]
            .into_iter()
            .enumerate()
        {
            let frame = Frame {
                seq: index as u64 + 1,
                data: Bytes::new(),
                key: index == 0,
                pts,
            };
            assert!(
                continuity.accept(&frame),
                "Slower timestamps are not lost frames"
            );
            assert_eq!(clock.stamp(pts), (u64::from(pts) * 9 / 100) as u32);
        }
        assert_eq!(continuity.skipped, 0);
    }
}
