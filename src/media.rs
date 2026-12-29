use super::*;
use anyhow::{Context, Result, ensure};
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
        media_engine::{MIME_TYPE_H264, MIME_TYPE_HEVC, MediaEngine},
    },
    ice_transport::ice_candidate::RTCIceCandidateInit,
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
    read_at: Instant,
}
struct ControlPacket { data: Bytes, received_at: Instant }
fn elapsed_ms(later:Instant, earlier:Instant)->f64 { later.saturating_duration_since(earlier).as_secs_f64()*1000.0 }
struct TraceFrame { rtp:u32, pts:u32, input_to_read:f64, read_to_rtp:f64, write:f64, capture_age:f64, encode:f64, skipped:u32 }
struct ProbeState { id:u64, started:Instant, route:&'static str, queue:f64, pipe:f64, native:u8, native_events:Vec<Value>, frames:std::collections::VecDeque<TraceFrame>, reported:bool }
#[derive(Default)]
struct LatencyTrace { enabled:std::sync::atomic::AtomicBool, state:Mutex<Option<ProbeState>> }
impl LatencyTrace {
    fn begin(&self,id:u64,arrived:Instant,route:&'static str)->bool {
        let mut state=self.state.lock().unwrap();
        if state.as_ref().is_some_and(|s|s.started.elapsed()<Duration::from_millis(250)){return false;}
        let now=Instant::now();
        *state=Some(ProbeState{id,started:arrived,route,queue:elapsed_ms(now,arrived),pipe:0.0,native:0,native_events:Vec::with_capacity(5),frames:std::collections::VecDeque::with_capacity(128),reported:false});
        self.enabled.store(true,std::sync::atomic::Ordering::Relaxed);true
    }
    fn clear(&self) { self.enabled.store(false,std::sync::atomic::Ordering::Relaxed);*self.state.lock().unwrap()=None; }
    fn expire(&self){let mut lock=self.state.lock().unwrap();if lock.as_ref().is_some_and(|s|s.started.elapsed()>Duration::from_secs(4)){*lock=None;self.enabled.store(false,std::sync::atomic::Ordering::Relaxed);}}
    fn pipe_written(&self,id:u64,started:Instant){
        if let Some(s)=self.state.lock().unwrap().as_mut().filter(|s|s.id==id){s.pipe=elapsed_ms(Instant::now(),started);}
    }
    fn frame(&self,f:&Frame,rtp:u32,write_started:Instant,skipped:u64){
        if !self.enabled.load(std::sync::atomic::Ordering::Relaxed){return;}
        let mut lock=self.state.lock().unwrap();let Some(s)=lock.as_mut() else {return;};
        if s.started.elapsed()>Duration::from_millis(2500)||s.reported{self.enabled.store(false,std::sync::atomic::Ordering::Relaxed);return;}
        if f.read_at<s.started{return;}
        if s.frames.len()==128{s.frames.pop_front();}
        s.frames.push_back(TraceFrame{rtp,pts:f.pts,input_to_read:elapsed_ms(f.read_at,s.started),read_to_rtp:elapsed_ms(write_started,f.read_at),write:elapsed_ms(Instant::now(),write_started),capture_age:word(&f.data,0) as f64/1000.,encode:word(&f.data,4) as f64/1000.,skipped:skipped.min(u32::MAX as u64) as u32});
    }
    fn native_event(&self,value:&Value)->Option<Value>{
        let id=value["id"].as_u64()?;
        let stage=value["stage"].as_str()?;
        let bit=match stage{"posted"=>1,"capture"=>2,"submitted"=>4,"encoded"=>8,"timeout"=>16,_=>return None};
        let duration=|name:&str|value[name].as_f64().filter(|v|v.is_finite()&&(0.0..=2000.0).contains(v));
        let elapsed=duration("elapsedMs")?;
        let mut state=self.state.lock().unwrap();let s=state.as_mut().filter(|s|s.id==id&&s.started.elapsed()<=Duration::from_secs(4))?;
        if s.native&bit !=0{return None;}s.native|=bit;
        let mut response=json!({"id":id,"stage":stage,"elapsedMs":elapsed});
        if stage=="capture"{
            for field in ["sourceMs","callbackMs","workStartMs","motionMs"] {
                if let Some(v)=duration(field){response[field]=json!(v);}
            }
        }
        if stage=="encoded" {
            if let Some(v)=value["pts"].as_u64().filter(|v|*v<=u32::MAX as u64){response["pts"]=json!(v);}
            if let Some(v)=duration("writtenMs"){response["writtenMs"]=json!(v);}
        }
        let event=json!({"latencyTrace":response});
        // Ölçüm sürerken teşhis paketleri kontrol/yakalama döngüsünü bloke etmesin.
        if s.reported {Some(event)} else {s.native_events.push(event);None}
    }
    fn report(&self,value:&Value)->Option<Vec<Value>>{
        let fields=value.as_object()?;
        if fields.is_empty()||fields.len()>2||fields.keys().any(|k|k!="id"&&k!="rtpTimestamp"){return None;}
        let id=value["id"].as_u64().filter(|v|(1..=2_147_483_647).contains(v))?;
        let rtp=if value.get("rtpTimestamp").is_some(){Some(value["rtpTimestamp"].as_u64().filter(|v|*v<=u32::MAX as u64)? as u32)}else{None};
        let mut state=self.state.lock().unwrap();let s=state.as_mut().filter(|s|s.id==id&&s.started.elapsed()<=Duration::from_secs(4)&&!s.reported)?;
        s.reported=true;self.enabled.store(false,std::sync::atomic::Ordering::Relaxed);
        let mut response=json!({"id":id,"route":s.route,"inputQueueMs":s.queue,"pipeWriteMs":s.pipe});
        if let Some(f)=rtp.and_then(|ts|s.frames.iter().find(|f|f.rtp==ts)) {
            response["frame"]=json!({"rtpTimestamp":f.rtp,"pts":f.pts,"inputToReadMs":f.input_to_read,"readToRtpMs":f.read_to_rtp,"rtpWriteMs":f.write,"captureAgeMs":f.capture_age,"encodeMs":f.encode,"skipped":f.skipped});
        }
        s.frames.clear();let mut replies=vec![json!({"latencyReport":response})];replies.append(&mut s.native_events);Some(replies)
    }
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
            read_at:Instant::now(),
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
// RFC 7798: yalnız Main, Main tier, SRST ve donanım kodlayıcımızın
// İstemcinin alım seviyesi, yakalama çözünürlüğünü ve kare hızını sınırlar.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum RtcVideoCodec {
    Avc,
    Hevc { payload: u8, level: u8 },
}
impl RtcVideoCodec {
    fn is_hevc(self) -> bool { matches!(self, Self::Hevc { .. }) }
    fn name(self) -> &'static str { if self.is_hevc() { "h265" } else { "h264" } }
    fn matches_frame(self, frame: &Frame) -> bool {
        frame.data.len() > 20 && (word(&frame.data, 8) & 2 != 0) == self.is_hevc()
    }
    fn parameters(self) -> RTCRtpCodecParameters {
        let (mime, payload_type, sdp_fmtp_line) = match self {
            Self::Avc => (MIME_TYPE_H264, 102,
                "level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f".to_owned()),
            Self::Hevc { payload, level } => (MIME_TYPE_HEVC, payload,
                format!("profile-id=1;tier-flag=0;level-id={level};tx-mode=SRST")),
        };
        RTCRtpCodecParameters {
            capability: RTCRtpCodecCapability {
                mime_type: mime.into(), clock_rate: 90000, sdp_fmtp_line,
                ..Default::default()
            },
            payload_type, ..Default::default()
        }
    }
}
fn select_rtc_codec(remote: &RTCSessionDescription, prefer_hevc: bool, prefer_detail: bool) -> RtcVideoCodec {
    if !prefer_hevc { return RtcVideoCodec::Avc; }
    let Ok(sdp) = remote.unmarshal() else { return RtcVideoCodec::Avc; };
    let Some(video) = sdp.media_descriptions.iter().find(|m| m.media_name.media == "video"
        && m.media_name.port.value != 0 && !m.has_attribute("inactive") && !m.has_attribute("sendonly"))
    else { return RtcVideoCodec::Avc; };
    let mut avc = false;
    let mut low_hevc = None;
    // Yalnız etkin m=video satırındaki payload kimlikleri kabul edilir.
    for pt in &video.media_name.formats {
        let Ok(payload) = pt.parse::<u8>() else { continue; };
        if payload > 127 { continue; }
        let attributes = |name: &'static str| video.attributes.iter().filter_map(move |a|
            (a.key == name).then_some(a.value.as_deref()?))
            .filter_map(|v| {
                let (id, value) = v.split_once(' ')?;
                (id == pt).then_some(value.trim())
            });
        let mut maps = attributes("rtpmap");
        let Some(mapping) = maps.next() else { continue; };
        if maps.next().is_some() { continue; }
        if mapping.eq_ignore_ascii_case("H264/90000") { avc = true; continue; }
        if !mapping.eq_ignore_ascii_case("H265/90000") { continue; }
        let mut lines = attributes("fmtp");
        // Safari may offer H265/90000 without fmtp. Apply the same
        // conservative Main 3.1 defaults as a profile-less SRST offer.
        let fmtp = lines.next().unwrap_or("");
        if lines.next().is_some() { continue; }
        let mut params = std::collections::HashMap::new();
        let mut valid = true;
        for param in fmtp.split(';').map(str::trim).filter(|x| !x.is_empty()) {
            let Some((key, value)) = param.split_once('=') else { valid = false; break; };
            if params.insert(key.trim().to_ascii_lowercase(), value.trim()).is_some() {
                valid = false; break;
            }
        }
        let default_level = match params.get("level-id") {
            Some(v) => match v.parse::<u8>() { Ok(v) => v, Err(_) => continue },
            None => 93,
        };
        if params.get("max-recv-level-id").is_some_and(|v| v.parse::<u8>().map_or(true, |v| v <= default_level)) { continue; }
        // Fmtp anlaşmasının varsayılan seviyesi korunur; üst alıcı sınırı
        // daha yüksek çözünürlükte kodlamayı zorunlu kılmaz.
        let level = default_level;
        if valid && matches!(default_level, 30 | 60 | 63 | 90 | 93 | 120 | 123 | 150 | 153 | 156 | 180 | 183 | 186)
            && matches!(level, 93 | 120 | 123 | 150 | 153 | 156 | 180 | 183 | 186)
            && params.get("profile-space").is_none_or(|v| *v == "0")
            && params.get("profile-id").is_none_or(|v| *v == "1")
            && params.get("tier-flag").is_none_or(|v| *v == "0")
            && params.get("tx-mode").is_none_or(|v| v.eq_ignore_ascii_case("SRST"))
            && params.get("sprop-max-don-diff").is_none_or(|v| *v == "0")
        {
            let codec = RtcVideoCodec::Hevc { payload, level };
            // Continue scanning for full-resolution HEVC before falling back to AVC.
            if !prefer_detail || level >= 150 { return codec; }
            low_hevc.get_or_insert(codec);
        }
    }
    if avc { RtcVideoCodec::Avc } else { low_hevc.unwrap_or(RtcVideoCodec::Avc) }
}
// Yalnız codec bilgisi: SDP, ICE adresleri, SDP kimlikleri ve sırlar loglanmaz.
type HevcOfferSummary = (Option<u8>, Option<u8>, Option<u8>, Option<u8>, bool);
fn hevc_offer_summary(remote: &RTCSessionDescription) -> Vec<HevcOfferSummary> {
    let Ok(sdp) = remote.unmarshal() else { return Vec::new(); };
    let Some(video) = sdp.media_descriptions.iter().find(|m| m.media_name.media == "video"
        && m.media_name.port.value != 0) else { return Vec::new(); };
    video.media_name.formats.iter().filter_map(|pt| {
        let payload = pt.parse::<u8>().ok()?;
        if payload > 127 { return None; }
        let val = |key: &str| video.attributes.iter().find_map(|attr| {
            if attr.key != key { return None; }
            let (id, value) = attr.value.as_deref()?.split_once(' ')?;
            (id == pt).then_some(value.trim())
        });
        if !val("rtpmap").is_some_and(|v| v.eq_ignore_ascii_case("H265/90000")) { return None; }
        let fmtp = val("fmtp").unwrap_or("");
        let param = |name: &str| fmtp.split(';').filter_map(|part| part.trim().split_once('='))
            .find_map(|(key,value)| key.eq_ignore_ascii_case(name).then_some(value.trim()));
        Some((param("profile-id").and_then(|v| v.parse::<u8>().ok()),
              param("level-id").and_then(|v| v.parse::<u8>().ok()),
              param("max-recv-level-id").and_then(|v| v.parse::<u8>().ok()),
              param("tier-flag").and_then(|v| v.parse::<u8>().ok()),
              param("tx-mode").is_none_or(|v| v.eq_ignore_ascii_case("SRST"))))
    }).take(8).collect()
}
// VPS ve SPS içindeki gerçek Main/Main-tier seviyesini doğrular; hatalı
// donanım çıktısı düşük seviye olarak RTP'ye taşınmaz.
fn hevc_level93_keyframe(data: &[u8]) -> bool {
    let mut verified = 0u8;
    let offsets: Vec<_> = data.windows(4).enumerate().filter_map(|(i,w)| (w == [0,0,0,1]).then_some(i)).collect();
    for (i,start) in offsets.iter().enumerate() {
        let nal = &data[start+4..offsets.get(i+1).copied().unwrap_or(data.len())];
        if nal.len() < 3 { continue; }
        let (position, flag) = match (nal[0]>>1)&63 { 32 => (15,1), 33 => (12,2), _ => continue };
        let mut rbsp = Vec::with_capacity(position + 1);
        let mut zeros = 0;
        for &byte in &nal[2..] {
            if zeros >= 2 && byte == 3 { zeros=0; continue; }
            rbsp.push(byte);
            if rbsp.len() > position { break; }
            zeros=if byte == 0 { zeros+1 } else { 0 };
        }
        if rbsp.len() <= position || rbsp[position-11] & 0x1f != 1 || rbsp[position-11] & 0xe0 != 0 || rbsp[position] > 93 { return false; }
        verified |= flag;
    }
    verified == 3
}
// Swift yardımcı süreci dört baytlı Annex B başlangıç kodları üretir.
// RFC 7798 tek NAL ve FU: VPS/SPS/PPS dahil her NAL tipi korunur;
// tam MTU katında bile son parçanın E biti doğru ayarlanır.
fn hevc_payloads(data: &Bytes, mtu: usize) -> Result<Vec<Bytes>> {
    ensure!(mtu > 3 && data.starts_with(&[0, 0, 0, 1]), "Invalid HEVC access unit");
    let mut fragments = Vec::new();
    let mut start = 4;
    loop {
        let end = data[start..].windows(4).position(|w| w == [0,0,0,1])
            .map_or(data.len(), |i| start + i);
        let nal = &data[start..end];
        ensure!(nal.len() >= 3 && nal[0] & 0x80 == 0 && nal[1] & 7 != 0, "Invalid HEVC NAL");
        let kind = (nal[0] >> 1) & 0x3f;
        ensure!(kind < 48, "Unexpected HEVC RTP packet in Annex B");
        if nal.len() <= mtu {
            fragments.push(data.slice(start..end));
        } else {
            let limit = mtu - 3;
            let source = &nal[2..];
            let chunks = source.chunks(limit);
            let count = chunks.len();
            for (i, chunk) in chunks.enumerate() {
                let mut packet = Vec::with_capacity(chunk.len() + 3);
                packet.extend_from_slice(&[(nal[0] & 0x81) | (49 << 1), nal[1],
                    kind | if i == 0 { 0x80 } else { 0 } | if i + 1 == count { 0x40 } else { 0 }]);
                packet.extend_from_slice(chunk);
                fragments.push(Bytes::from(packet));
            }
        }
        if end == data.len() { break; }
        start = end + 4;
    }
    Ok(fragments)
}
// Teşhis/bariyer kimliğinin dışında hiçbir istemci değerini geri yansıtma.
fn input_control_id(value: &Value, key: &str) -> Option<u64> {
    let fields = value.as_object()?;
    if fields.len() != 1 { return None; }
    fields.get(key)?.as_u64().filter(|id| (1..=2_147_483_647).contains(id))
}
// Only the last sanitized result on this control socket can be read back.
// Never retain the text or forward a lookup to the input helper.
fn cached_receipt(request: &Value, last: &Value) -> Option<Value> {
    for (key, ack) in [("checkPaste", "pasteAck"), ("checkBoard", "boardAck"), ("checkEdit", "editAck")] {
        if let Some(id) = input_control_id(request, key)
            && last[ack].as_u64() == Some(id) {
            return Some(last.clone());
        }
    }
    None
}
struct RtcOffer {
    description: Value,
    prefer_hevc: bool,
    prefer_detail: bool,
    trickle: bool,
}

async fn rtc(
    offer: RtcOffer,
    ice: Vec<RTCIceServer>,
    mut candidates: mpsc::Receiver<RTCIceCandidateInit>,
    mut frames: watch::Receiver<Option<Frame>>,
    tx: mpsc::Sender<Value>,
    commands: mpsc::Sender<ControlPacket>,
    latency:Arc<LatencyTrace>,
) -> Result<()> {
    let offered = Instant::now();
    let RtcOffer { description, prefer_hevc, prefer_detail, trickle } = offer;
    let remote: RTCSessionDescription = serde_json::from_value(description)?;
    let codec = select_rtc_codec(&remote, prefer_hevc && cfg!(target_os = "macos"), prefer_detail);
    let detail_fallback = cfg!(target_os = "macos") && prefer_detail && prefer_hevc
        && codec == RtcVideoCodec::Avc
        && matches!(select_rtc_codec(&remote, true, false), RtcVideoCodec::Hevc { .. });
    eprintln!("[rtc] preferred_hevc={prefer_hevc} selected={} offered_hevc_profile_level_maxrecv_tier_srst={:?}", codec.name(), hevc_offer_summary(&remote));
    let mut engine = MediaEngine::default();
    let parameters = codec.parameters();
    let cap = parameters.capability.clone();
    engine.register_codec(parameters, RTPCodecType::Video)?;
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
    // Wake the packetizer immediately on DTLS readiness. Notify retains a
    // permit even when the transition races with sending the SDP answer.
    let state_changed = Arc::new(tokio::sync::Notify::new());
    let wake = state_changed.clone();
    pc.on_peer_connection_state_change(Box::new(move |_| {
        wake.notify_one();
        Box::pin(async {})
    }));
    let last_echo = Arc::new(Mutex::new(Instant::now() - Duration::from_secs(1)));
    pc.on_data_channel(Box::new(move |channel| {
        let commands = commands.clone();
        let last_echo = last_echo.clone();
        Box::pin(async move {
            if channel.label() != "input" {
                let _ = channel.close().await;
                return;
            }
            let echo_channel = Arc::downgrade(&channel);
            channel.on_message(Box::new(move |msg| {
                let commands = commands.clone();
                let echo_channel = echo_channel.clone();
                let last_echo = last_echo.clone();
                Box::pin(async move {
                    if msg.is_string && input_packet_allowed(&msg.data) {
                        if msg.data.len() <= 64 && let Ok(v)=serde_json::from_slice::<Value>(&msg.data)
                            && v.get("inputPing").is_some() {
                            if let Some(id) = input_control_id(&v,"inputPing") {
                                let allowed = {
                                    let mut last = last_echo.lock().unwrap();
                                    if last.elapsed() < Duration::from_millis(250) { false }
                                    else { *last = Instant::now(); true }
                                };
                                if allowed && let Some(ch) = echo_channel.upgrade() {
                                    let _ = timeout(Duration::from_millis(100), ch.send_text(json!({"inputPong":id}).to_string())).await;
                                }
                            }
                            return;
                        }
                        let _ = commands.send(ControlPacket{data:msg.data,received_at:Instant::now()}).await;
                    }
                })
            }));
        })
    }));
    let track = Arc::new(TrackLocalStaticRTP::new(cap, "screen".into(), "mac".into()));
    let sender = pc.add_track(track.clone()).await?;
    pc.set_remote_description(remote).await?;
    let answer = pc.create_answer(None).await?;
    // Queue local candidates separately so the answer always precedes them.
    // Older clients still expect the candidates embedded in the SDP.
    let (local_tx, mut local_rx) = mpsc::channel(64);
    let description = if trickle {
        pc.on_ice_candidate(Box::new(move |candidate| {
            let local_tx = local_tx.clone();
            Box::pin(async move {
                if let Some(candidate) = candidate && let Ok(init) = candidate.to_json() {
                    let _ = local_tx.send(init.candidate).await;
                }
            })
        }));
        pc.set_local_description(answer.clone()).await?;
        answer
    } else {
        let mut gathered = pc.gathering_complete_promise().await;
        pc.set_local_description(answer).await?;
        let _ = timeout(Duration::from_secs(5), gathered.recv()).await;
        pc.local_description().await.context("Missing local answer")?
    };
    tx.send(json!({"answer":description,"rtcCodec":codec.name(),"detailFallback":detail_fallback,"rtcHevcLevel":match codec { RtcVideoCodec::Hevc {level,..}=>Some(level), _=>None }}))
        .await?;
    let answered = Instant::now();
    let mut first_write = true;
    let mut c = Continuity::default();
    let mut clock = RtpClock {
        previous: None,
        ticks: rand::random(),
        remainder: 0,
    };
    let mut sequence: u16 = rand::random();
    let mut payloader = H264Payloader::default();
    let mut connected = false;
    let mut mismatch_since = None;
    let mut interval = tokio::time::interval(Duration::from_millis(100));
    interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    loop {
        tokio::select! {
            Some(candidate) = local_rx.recv(), if trickle => {
                tx.send(json!({"candidate":candidate})).await?;
            }
            Some(candidate) = candidates.recv() => {
                if pc.add_ice_candidate(candidate).await.is_err() {
                    eprintln!("[rtc] rejected ICE candidate");
                }
            }
            _ = state_changed.notified() => {}
            // Frame, RTCP and state events drive a healthy stream. Only poll
            // during negotiation or while waiting for a recovery keyframe.
            _ = interval.tick(), if !connected || c.waiting => {}
            packets = sender.read_rtcp() => {
                if packets?.0.iter().any(|p| p.as_any().is::<PictureLossIndication>()) {
                    c.waiting = true;
                }
            }
            _ = frames.changed(), if connected => {
                let Some(f) = frames.borrow_and_update().clone() else {break};
                // Kodlayıcı geçişindeki eski kareler yanlış RTP codec etiketiyle asla gönderilmez.
                if !codec.matches_frame(&f) {
                    c.waiting = true;
                    let since = mismatch_since.get_or_insert_with(Instant::now);
                    ensure!(since.elapsed() < Duration::from_secs(3), "Negotiated RTC encoder unavailable");
                    continue;
                }
                mismatch_since = None;
                if c.accept(&f) {
                    let timestamp = clock.stamp(f.pts);
                    let annex_b = f.data.slice(20..);
                    if matches!(codec, RtcVideoCodec::Hevc {level,..} if level < 150) && f.key {
                        ensure!(hevc_level93_keyframe(&annex_b), "HEVC Main 3.1 encoder level exceeded");
                    }
                    let fragments = if codec.is_hevc() { hevc_payloads(&annex_b, 1180)? }
                        else { payloader.payload(1180, &annex_b)? };
                    let count = fragments.len();
                    let write_started=Instant::now();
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
                    if first_write && count > 0 {
                        first_write = false;
                        eprintln!("[rtc] offer_to_first_rtp_ms={}", offered.elapsed().as_millis());
                    }
                    latency.frame(&f,timestamp,write_started,c.skipped);
                }
            }
        }
        match pc.connection_state() {
            RTCPeerConnectionState::Connected if !connected => {
                connected = true;
                eprintln!("[rtc] connected codec={} offer_to_connected_ms={} answer_ready_ms={}",
                    codec.name(), offered.elapsed().as_millis(), answered.duration_since(offered).as_millis());
                c.waiting = true;
            }
            RTCPeerConnectionState::Failed | RTCPeerConnectionState::Closed => break,
            _ => {}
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
fn keyboard_diag_allowed(event: &str) -> bool {
    matches!(event, "pending_mapped" | "pending_late" | "visible" | "timeout" | "blocked_pending" |
        "ignored_late_block" | "viewport_dismissed" | "blur_closed" |
        "paste_mismatch" | "paste_unavailable" | "paste_timeout" | "board_unconfirmed" | "draft_resume")
}
// A 16 KiB paste can double in JSON when escaping quotes, tabs or newlines.
// Keep the ordinary DataChannel limit unchanged for all other messages.
fn input_packet_allowed(data: &[u8]) -> bool {
    data.len() <= 4096 || (data.len() <= 33 * 1024
        && serde_json::from_slice::<Value>(data)
            .is_ok_and(|v| v["kind"] == "boardPaste" && valid_input(&v)))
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
            .is_some_and(|s| s.encode_utf16().count() <= 512
                && !s.chars().any(|ch| ch.is_control() || matches!(ch, '\u{2028}' | '\u{2029}')))
    };
    if v["kind"] == "boardPaste" || v.get("boardID").is_some() {
        return v["kind"] == "boardPaste" && bounded("boardID", 1, 2_147_483_647)
            && v.as_object().is_some_and(|fields| fields.len() == 3)
            && v["text"].as_str().is_some_and(|text| (1..=16384).contains(&text.len())
                && text.bytes().all(|b| b >= 32 || matches!(b, b'\t' | b'\n' | b'\r')));
    }
    if v["kind"] == "finishDelete" || v.get("previousID").is_some() {
        return v["kind"] == "finishDelete" && v.as_object().is_some_and(|fields| fields.len() == 3)
            && bounded("editID", 1, 2_147_483_647) && bounded("previousID", 1, 2_147_483_647)
            && v["editID"] != v["previousID"];
    }
    if v.get("latencyProbe").is_some() && (v["kind"]!="tap" || !bounded("latencyProbe",1,2_147_483_647)){return false;}
    if v.get("pasteID").is_some()
        && (v["kind"] != "text" || !bounded("pasteID", 1, 2_147_483_647)
            || !v["text"].as_str().is_some_and(|s| {
                !s.is_empty() && !s.chars().any(|ch| {
                    matches!(ch, '\0'..='\x1f' | '\x7f' | '\u{200b}' | '\u{2028}' | '\u{2029}')
                })
            }))
    {
        return false;
    }
    if let Some(offset) = v.get("endOffset") {
        if v.get("editID").is_none() || !bounded("endOffset", -512, 512) || !bounded("move", -512, 512) {
            return false;
        }
        let offset = offset.as_i64().unwrap();
        let movement = v["move"].as_i64().unwrap();
        if offset.signum() != movement.signum() || offset.abs() < movement.abs() {
            return false;
        }
    }
    if v.get("editID").is_some()
        && (v["kind"] != "edit" || v.get("expected").is_none() || !bounded("editID", 1, 2_147_483_647))
    {
        return false;
    }
    match v["kind"].as_str() {
        Some("move" | "right" | "dragMove" | "dragEnd") => point(),
        Some("dragStart") => point() && (v.get("clicks").is_none() || bounded("clicks",1,2)),
        Some("tap") => point() && (v.get("tapID").is_none() || bounded("tapID", 1, 2_147_483_647)),
        Some("scroll") => {
            point()
                && bounded("dy", -720, 720)
                && (v.get("dx").is_none() || bounded("dx", -720, 720))
        }
        Some("fieldProbe") => point() && bounded("probeID", 1, 2_147_483_647),
        Some("dragHold") => true,
        Some("text") => text(),
        Some("edit") => text() && bounded("move", -512, 512) && bounded("erase", 0, 512)
            && v.get("expected").is_none_or(|expected| {
                (v["move"] == 0 || v.get("endOffset").is_some()) && bounded("erase", 2, 512) && expected.as_str()
                    .is_some_and(|text| (1..=512).contains(&text.encode_utf16().count()))
            }),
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

fn focus_command(v: &Value) -> Option<String> {
    if v == false { return Some("focus:off".into()); }
    let [x, y, right, bottom]: [u16; 4] = serde_json::from_value(v.clone()).ok()?;
    if x >= right || y >= bottom || right > 1000 || bottom > 1000 { return None; }
    Some(format!("focus:{x},{y},{right},{bottom}"))
}

fn idle_fps(v: &Value) -> Option<u64> {
    v.as_u64().filter(|fps| matches!(fps, 2 | 4 | 6 | 8 | 10))
}

// Safari can freeze before sending suspend or closing the previous socket.
// Offer a handoff after six missed pings, without closing a quiet connection.
// A fresh heartbeat or real input takes the offer back unless a replacement
// already claimed it. In that case the old owner must not dispatch more input.
fn allow_handoff(s: &Session, owner: &mut Option<tokio::sync::oneshot::Sender<()>>, allow: bool) -> bool {
    if allow {
        if let Some(sender) = owner.take() {
            *s.standby.lock().unwrap() = Some(sender);
        }
    } else if owner.is_none() {
        *owner = s.standby.lock().unwrap().take();
        if owner.is_none() { return false; }
    }
    true
}

pub async fn control(mut ws: WebSocket, s: &Session, ice: &[RTCIceServer]) -> Result<()> {
    use std::process::Stdio;
    let path = std::env::current_exe()?
        .parent()
        .unwrap()
        .join("../capture");
    let mut browser_ice = ice.to_vec();
    let mut server_ice = ice.to_vec();
    let key = turn::key_path();
    let rtc_only = turn::rtc_only(key.is_some());
    let preparing = Instant::now();
    let (display_pixels, relay) = tokio::join!(display::prepare(), async {
        match &key {
            Some(path) => {
                let start = Instant::now();
                let relay = turn::cached(s, path).await;
                eprintln!("[rtc] turn_wait_ms={}", start.elapsed().as_millis());
                relay
            }
            None => None,
        }
    });
    if key.is_some() {
        match relay {
            Some(relay) => {
                browser_ice.push(relay.clone());
                let udp = turn::udp_only(relay);
                if !udp.urls.is_empty() { server_ice.push(udp); }
                eprintln!("[rtc] TURN ready");
            }
            None => eprintln!("[rtc] TURN unavailable, trying direct ICE"),
        }
    }
    let mut helper = Command::new(path);
    helper.env_clear();
    let mut child = helper
        .stderr(Stdio::piped())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .kill_on_drop(true)
        .spawn()?;
    eprintln!("[control] capture_spawn_ms={}", preparing.elapsed().as_millis());
    let mut events =
        tokio::io::AsyncBufReadExt::lines(tokio::io::BufReader::new(child.stderr.take().unwrap()));
    let mut input = child.stdin.take().unwrap();
    let paused = std::sync::atomic::AtomicBool::new(false);
    let reader = read_frames(child.stdout.take().unwrap(), s, &paused);
    let mut helper_guard = Helper(Some(child));
    let (commands, mut direct) = mpsc::channel::<ControlPacket>(16);
    let latency=Arc::new(LatencyTrace::default());
    let mut drag: Option<Instant> = None;
    let mut board_supported = false;
    let mut last_receipt = Value::Null;
    let mut last_lookup = Instant::now() - Duration::from_secs(1);
    let mut board_pending: Option<(u64, Instant, tokio::sync::SemaphorePermit<'_>)> = None;
    tokio::pin!(reader);
    let (tx, mut rx) = mpsc::channel::<Value>(8);
    // Poll packetization and ICE separately from the input loop. Dropping
    // the JoinSet on logout also cancels a pending offer or RTP write.
    let mut stream = tokio::task::JoinSet::new();
    let (candidate_tx, candidate_rx) = mpsc::channel(64);
    let mut candidate_rx = Some(candidate_rx);
    let mut websocket_only = false;
    let mut hevc_requested = false;
    let mut rtc_hevc_active = false;
    send(&mut ws, json!({"ice":browser_ice,
        "panelAssets":[super::JS_VERSION.as_str(), super::CSS_VERSION.as_str()],
        "pasteAckSupported":cfg!(target_os = "macos"),
        "displayPixels":display_pixels,"rtcOnly":rtc_only,"focusSupported":cfg!(target_os = "macos"),"idleFpsSupported":cfg!(target_os = "macos"),"fieldProbeSupported":cfg!(target_os = "macos"),"inputFenceSupported":true,"editAckSupported":cfg!(target_os = "macos"),"latencyTraceSupported":cfg!(target_os = "macos")})).await?;
    let mut window = Instant::now();
    let mut count = 0;
    let mut last_level = Instant::now() - Duration::from_secs(5);
    let mut last_field_probe = Instant::now() - Duration::from_secs(1);
    let mut last_input_barrier = Instant::now() - Duration::from_secs(1);
    let mut field_log_at = Instant::now() - Duration::from_secs(5);
    let mut field_taps = [0_u32; 3];
    let mut keyboard_diag_start = Instant::now();
    let mut keyboard_diag_count = 0_u8;
    let (handoff_tx, mut handoff_rx) = tokio::sync::oneshot::channel();
    let mut handoff = Some(handoff_tx);
    let mut heartbeat = Instant::now();
    let mut last_input = heartbeat;
    let mut timer = tokio::time::interval(Duration::from_millis(250));
    loop {
        let mut arrival=Instant::now();
        let mut input_route="ws";
        let v = tokio::select! {
            _ = &mut handoff_rx => break,
            Ok(Some(line)) = events.next_line() => {
                if let Some(payload) = line.strip_prefix("event:")
                    && let Ok(value) = serde_json::from_str::<Value>(payload)
                {
                    if let Some(native)=value.get("latencyTrace") {
                        if let Some(message)=latency.native_event(native){send(&mut ws,message).await?;}
                        continue;
                    }
                    if value["permissionLost"] == true {
                        send(&mut ws, json!({"error":PERMISSION_ERROR})).await?;
                        break;
                    }
                    if value["codecUnavailable"] == "h265" && rtc_hevc_active && !websocket_only {
                        eprintln!("[rtc] fallback=encoder_unavailable codec=h265");
                        stream.shutdown().await;
                        input.write_all(b"release\n").await?;
                        drag = None;
                        rtc_hevc_active = false;
                        send(&mut ws, json!({"fallback":true})).await?;
                    } else if value["permissionPending"] == true {
                        send(&mut ws, json!({"permissionPending":true})).await?;
                    } else if cfg!(target_os = "macos") && let Some(fps) = idle_fps(&value["idleFps"]) {
                        send(&mut ws,json!({"idleFps":fps})).await?;
                    } else if cfg!(target_os = "macos") && value["boardPasteSupported"] == true {
                        board_supported = true;
                        send(&mut ws, json!({"boardPasteSupported":true})).await?;
                    } else if let Some(id) = value["boardAck"].as_u64()
                        && board_pending.as_ref().is_some_and(|p| p.0 == id)
                        && let Some(verified) = value["verified"].as_bool() {
                        board_pending = None;
                        let revision = value["revision"].as_i64();
                        last_receipt = json!({"boardAck":id,"revision":revision,
                            "verified":verified && revision.is_some()});
                        send(&mut ws, last_receipt.clone()).await?;
                    } else if let Some(id) = value["pasteAck"].as_u64().filter(|n| (1..=2_147_483_647).contains(n))
                        && let Some(receipt @ ("verified" | "unavailable" | "mismatch")) = value["receipt"].as_str() {
                        last_receipt = json!({"pasteAck":id,"receipt":receipt});
                        send(&mut ws, last_receipt.clone()).await?;
                    } else if let Some(id) = value["editAck"].as_u64().filter(|n| (1..=2_147_483_647).contains(n))
                        && let Some(accepted) = value["accepted"].as_bool() {
                        let mut ack = json!({"editAck":id,"accepted":accepted});
                        if !accepted && value["canFinishDelete"] == true {
                            ack["canFinishDelete"] = json!(true);
                        }
                        last_receipt = ack;
                        send(&mut ws, last_receipt.clone()).await?;
                    } else if value["textChanged"] == true {
                        send(&mut ws, json!({"textChanged":true})).await?;
                    } else if value["inputRejected"] == true {
                        reject_input(&mut ws).await?;
                    } else if !paused.load(std::sync::atomic::Ordering::Relaxed)
                        && (value["fields"].is_array() || value["fieldTap"].is_number() || value["fieldProbe"].is_number() || value["clipboard"].is_i64() || value["dictation"].is_boolean()) {
                        // Yalnız toplu sayımlar: koordinat, alan içeriği veya uygulama adı yok.
                        if value["fieldTap"].is_number() {
                            let bucket = match value["fieldType"].as_i64() {
                                Some(1 | 2) => 0, Some(0) => 1, _ => 2
                            };
                            field_taps[bucket] = field_taps[bucket].saturating_add(1);
                        }
                        if field_log_at.elapsed() >= Duration::from_secs(5)
                            && field_taps.iter().any(|n| *n != 0)
                            && let Some(rows) = value["fields"].as_array() {
                            let mut counts = [0_u32; 3];
                            for row in rows.iter().take(128) {
                                match row.get(4).and_then(Value::as_i64)
                                    .or_else(||row.get(4).and_then(Value::as_f64).map(|n|n as i64)) {
                                    Some(1 | 2) => counts[0] += 1, Some(0) => counts[1] += 1,
                                    Some(3 | 4) => counts[2] += 1, _ => {}
                                }
                            }
                            eprintln!("[keyboard] mapped_text={} blocked={} mic={} taps_text={} blocked={} unknown={}",
                                counts[0],counts[1],counts[2],field_taps[0],field_taps[1],field_taps[2]);
                            field_log_at = Instant::now();
                            field_taps = [0; 3];
                        }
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
                latency.expire();
                if let Some((id, started, _)) = &board_pending
                    && started.elapsed() >= Duration::from_secs(4) {
                    send(&mut ws, json!({"boardAck":id,"verified":false})).await?;
                    board_pending = None;
                }
                let hidden = paused.load(std::sync::atomic::Ordering::Relaxed);
                let limit = if hidden { 35 } else { 20 };
                ensure!(heartbeat.elapsed().as_secs() < limit);
                if !hidden && heartbeat.max(last_input).elapsed() >= Duration::from_secs(6) {
                    allow_handoff(s, &mut handoff, true);
                }
                if drag.is_some_and(|t| t.elapsed().as_secs()>=3) {
                    input.write_all(b"release\n").await?;
                    drag=None;
                }
                continue
            }
            _ = s.refresh.notified() => {json!({"idr":true})}
            _ = stream.join_next(), if !stream.is_empty() => {
                eprintln!("[rtc] peer_ended hevc_active={rtc_hevc_active}");
                input.write_all(b"release\n").await?;
                drag=None;
                send(&mut ws, json!({"fallback":true})).await?;
                continue
            }
            Some(v) = rx.recv() => {
                if v == "idr" {json!({"idr":true})}
                else {
                    if v["answer"].is_object() {
                        if websocket_only || stream.is_empty() { continue; }
                        if v["rtcCodec"] == "h265" {
                            let level = v["rtcHevcLevel"].as_u64().context("Missing HEVC receive level")?;
                            let command = if level < 150 { "hevc:93\n" } else { "hevc\n" };
                            timeout(Duration::from_millis(250), input.write_all(command.as_bytes())).await??;
                            rtc_hevc_active = true;
                        }
                    }
                    send(&mut ws,v).await?; continue
                }
            }
            Some(message) = direct.recv() => {
                if stream.is_empty(){continue}
                arrival=message.received_at;input_route="rtc";
                let v:Value=serde_json::from_slice(&message.data).unwrap_or(Value::Null);
                if ["level","idr","hevc","budget","idleFps","focus","offer","suspend","fallback","ping","inputBarrier","inputPing","latencyReport"].iter().any(|key| v.get(*key).is_some()) {
                    Value::Null
                } else {v}
            }
            message = ws.recv() => {
                let Some(Ok(Message::Text(text))) = message else {break};
                ensure!(s.valid());
                arrival=Instant::now();
                let v: Value = serde_json::from_str(&text).unwrap_or(Value::Null);
                if let Some(report)=v.get("latencyReport") {
                    if let Some(replies)=latency.report(report){for reply in replies{send(&mut ws,reply).await?;}}
                    continue;
                }
                if ["checkPaste","checkBoard","checkEdit"].iter().any(|key| v.get(*key).is_some()) {
                    if !paused.load(std::sync::atomic::Ordering::Relaxed)
                        && last_lookup.elapsed() >= Duration::from_millis(250)
                        && let Some(result) = cached_receipt(&v, &last_receipt) {
                        last_lookup = Instant::now();
                        send(&mut ws, result).await?;
                    }
                    continue;
                }
                if v.get("inputBarrier").is_some() {
                    // Bu WS mesajını ancak önceki WS girişleri sırayla native stdin'e
                    // yazıldıktan sonra görüyoruz. İstemci yeni WS girişi yaptıysa ACK'yi atar.
                    if let Some(id) = input_control_id(&v,"inputBarrier")
                        && !websocket_only && !stream.is_empty() && drag.is_none()
                        && !paused.load(std::sync::atomic::Ordering::Relaxed)
                        && last_input_barrier.elapsed() >= Duration::from_millis(250) {
                        last_input_barrier=Instant::now();
                        send(&mut ws,json!({"inputBarrierAck":id})).await?;
                    }
                    continue;
                }
                if v.get("scrollDiag").is_some() {
                    if keyboard_diag_start.elapsed() >= Duration::from_secs(1) {
                        keyboard_diag_start = Instant::now();
                        keyboard_diag_count = 0;
                    }
                    if keyboard_diag_count < 8 && let Some(event) = v["scrollDiag"].as_str().filter(|e| matches!(*e, "input_blocked" | "release_stale" | "release_slow" | "fling_started" | "fling_done" | "fling_blocked")) {
                        eprintln!("[scroll-ui] {event}");
                        keyboard_diag_count += 1;
                    }
                    continue;
                }
                if v.get("keyboardDiag").is_some() {
                    if keyboard_diag_start.elapsed() >= Duration::from_secs(1) {
                        keyboard_diag_start = Instant::now();
                        keyboard_diag_count = 0;
                    }
                    if keyboard_diag_count < 8 && let Some(event) = v["keyboardDiag"].as_str().filter(|e| keyboard_diag_allowed(e)) {
                        eprintln!("[keyboard-ui] {event}");
                        keyboard_diag_count += 1;
                    }
                    continue;
                }
                if let Some(candidate) = v.get("candidate") {
                    if !websocket_only && candidate_rx.is_none()
                        && let Ok(init) = serde_json::from_value::<RTCIceCandidateInit>(candidate.clone())
                        && !init.candidate.is_empty() && init.candidate.len() <= 2048
                    {
                        let _ = candidate_tx.try_send(init);
                    }
                    continue
                }
                if v["offer"].is_object() {
                    if !websocket_only && let Some(candidates) = candidate_rx.take() {
                        eprintln!("[rtc] browser_hevc_capability={} hevc_blocked={} prefer_hevc={}", v["hevcCapability"] == true, v["hevcBlocked"] == true, v["preferHevc"] == true);
                        let offer = RtcOffer {
                            description: v["offer"].clone(),
                            prefer_hevc: v["preferHevc"] == true,
                            prefer_detail: v["preferDetail"] != false,
                            trickle: v["trickle"] == true,
                        };
                        stream.spawn(rtc(
                            offer, server_ice.clone(), candidates, s.frames.subscribe(),
                            tx.clone(), commands.clone(), latency.clone(),
                        ));
                    }
                    continue
                }
                if v["fallback"] == true {
                    ensure!(!rtc_only, "WebRTC required");
                    let state = v["iceState"].as_str().filter(|s| matches!(*s,
                        "new" | "checking" | "connected" | "completed" | "failed" | "disconnected" | "closed"
                    )).unwrap_or("unknown");
                    eprintln!("[rtc] browser_requested_websocket ice={state} hevc_active={rtc_hevc_active}");
                    input.write_all(b"release\n").await?;
                    drag=None;
                    websocket_only = true;
                    latency.clear();
                    stream.shutdown().await;
                    if rtc_hevc_active {
                        timeout(Duration::from_millis(250), input.write_all(b"avc\n")).await??;
                        rtc_hevc_active = false;
                    }
                    continue
                }
                if let Some(hidden)=v["suspend"].as_bool(){
                    if !allow_handoff(s, &mut handoff, hidden) { break; }
                    if hidden {
                        drag = None;
                        latency.clear();
                    }
                    paused.store(hidden,std::sync::atomic::Ordering::Relaxed);
                    heartbeat=Instant::now();
                    input.write_all(if hidden{b"suspend\n".as_slice()}else{b"resume\n".as_slice()}).await?;
                    continue
                }
                if v["ping"].is_number() {
                    if !paused.load(std::sync::atomic::Ordering::Relaxed)
                        && !allow_handoff(s, &mut handoff, false) { break; }
                    heartbeat = Instant::now();
                    let stats = s.frames.borrow().as_ref().map(|f| json!({
                        "capture": word(&f.data,0), "encode": word(&f.data,4),
                        "hw": word(&f.data,8) & 1, "hevc": word(&f.data,8) & 2 != 0, "drops": word(&f.data,16),
                        "seq": f.seq, "time": s.born.elapsed().as_millis(),
                        "focused": word(&f.data,8) & 16 != 0, "idle": word(&f.data,8) & 8 != 0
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
        let mut trace_id=None;
        let line = if v["idr"] == true {
            if paused.load(std::sync::atomic::Ordering::Relaxed) {
                continue;
            }
            "idr".into()
        } else if let Some(hevc) = v["hevc"].as_bool() {
            // WebSocket codec isteği yalnız RTC kapandıktan sonra geçerlidir.
            // RTC kodlayıcısı, sadece doğrulanmış SDP seçimine göre değişir.
            if !websocket_only || (hevc && hevc_requested) {
                continue;
            }
            if hevc {
                hevc_requested = true;
                "hevc".into()
            } else {
                "avc".into()
            }
        } else if let Some(bounds) = v.get("focus") {
            if !cfg!(target_os = "macos") { continue; }
            let Some(line) = focus_command(bounds) else { continue };
            line
        } else if v.get("idleFps").is_some() {
            if !cfg!(target_os = "macos") { continue; }
            let Some(fps) = idle_fps(&v["idleFps"]) else { continue };
            format!("idle-fps:{fps}")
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
            if paused.load(std::sync::atomic::Ordering::Relaxed) { continue; }
            if !allow_handoff(s, &mut handoff, false) { break; }
            last_input = Instant::now();
            match v["kind"].as_str() {
                Some("boardPaste") => {
                    let id = v["boardID"].as_u64().unwrap();
                    if board_supported && s.frames.borrow().is_some() && let Ok(permit) = s.clipboard.try_acquire() {
                        board_pending = Some((id, Instant::now(), permit));
                    } else {
                        send(&mut ws, json!({"boardAck":id,"verified":false})).await?;
                        continue;
                    }
                }
                Some("fieldProbe") => {
                    if !cfg!(target_os = "macos") || last_field_probe.elapsed().as_millis() < 80 { continue; }
                    last_field_probe = Instant::now();
                }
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
            if let Some(id)=v["latencyProbe"].as_u64(){
                if cfg!(target_os="macos")&&latency.begin(id,arrival,input_route){trace_id=Some(id);}
                else if let Some(fields)=command.as_object_mut(){fields.remove("latencyProbe");}
            }
            command["action"] = json!("input");
            command.to_string()
        };
        let write_started=Instant::now();
        timeout(
            Duration::from_millis(250),
            input.write_all(format!("{line}\n").as_bytes()),
        )
        .await??;
        if let Some(id)=trace_id {latency.pipe_written(id,write_started);}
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
    fn idle_fps_accepts_only_supported_integer_rates() {
        for fps in [2, 4, 6, 8, 10] { assert_eq!(idle_fps(&json!(fps)), Some(fps)); }
        for invalid in [json!(0), json!(-4), json!(5), json!(60), json!(6.5), json!("8"), Value::Null] {
            assert_eq!(idle_fps(&invalid), None);
        }
    }
    fn offer_for_hevc(fmtp: &str, payload: u8) -> RTCSessionDescription {
        RTCSessionDescription::offer(format!(
            "v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\nm=video 9 UDP/TLS/RTP/SAVPF {payload} 102\r\nc=IN IP4 0.0.0.0\r\na=recvonly\r\na=rtpmap:{payload} H265/90000\r\na=fmtp:{payload} {fmtp}\r\na=rtpmap:102 H264/90000\r\na=fmtp:102 packetization-mode=1;profile-level-id=42e01f\r\n"
        )).unwrap()
    }
    #[test]
    fn hevc_offer_requires_compatible_profile_and_level() {
        let mut safari = offer_for_hevc("tx-mode=SRST", 49);
        safari.sdp = safari.sdp.replace("a=fmtp:49 tx-mode=SRST\r\n", "");
        assert!(!safari.sdp.contains("a=fmtp:49"));
        assert_eq!(select_rtc_codec(&safari,true,true),RtcVideoCodec::Avc);
        assert_eq!(select_rtc_codec(&safari,true,false),RtcVideoCodec::Hevc{payload:49,level:93});
        assert_eq!(select_rtc_codec(&offer_for_hevc("level-id=153",49),true,true),RtcVideoCodec::Hevc{payload:49,level:153});
        safari.sdp = safari.sdp.replace("SAVPF 49 102", "SAVPF 49");
        assert_eq!(select_rtc_codec(&safari,true,true),RtcVideoCodec::Hevc{payload:49,level:93});
        let good = "level-id=153;profile-id=1;tier-flag=0;tx-mode=SRST";
        assert_eq!(select_rtc_codec(&offer_for_hevc(good, 45), true, false),
            RtcVideoCodec::Hevc {payload:45, level:153});
        assert_eq!(select_rtc_codec(&offer_for_hevc(good, 45), false, false), RtcVideoCodec::Avc);
        for fmtp in ["level-id=93;tx-mode=SRST", "tx-mode=SRST"] {
            assert_eq!(select_rtc_codec(&offer_for_hevc(fmtp,49),true,false),RtcVideoCodec::Hevc{payload:49,level:93});
        }
        assert_eq!(select_rtc_codec(&offer_for_hevc("level-id=93;max-recv-level-id=153",49),true,false),RtcVideoCodec::Hevc{payload:49,level:93});
        for bad in [
            "level-id=90;profile-id=1;tier-flag=0;tx-mode=SRST",
            "level-id=153;max-recv-level-id=93",
            "level-id=153;profile-id=2;tier-flag=0;tx-mode=SRST",
            "level-id=153;profile-id=1;tier-flag=1;tx-mode=SRST",
            "level-id=153;profile-id=1;tx-mode=MRST",
            "level-id=153;profile-id=1;sprop-max-don-diff=1",
            "level-id=153;level-id=90",
            "profile-id=1;profile-space=1",
        ] {
            assert_eq!(select_rtc_codec(&offer_for_hevc(bad, 45), true, false), RtcVideoCodec::Avc, "{bad}");
        }
    }
    #[test]
    fn low_hevc_level_checks_both_parameter_sets() {
        let mut vps = vec![0x40,1,0x0c,1,0xff,0xff,1,0x60,0,0,0,0xb0,0,0,0,0,0,93];
        let sps = [0x42,1,1,1,0x60,0,0,0,0xb0,0,0,0,0,0,93];
        let key = |v:&[u8]| [vec![0,0,0,1],v.to_vec(),vec![0,0,0,1],sps.to_vec()].concat();
        assert!(hevc_level93_keyframe(&key(&vps)));
        *vps.last_mut().unwrap() = 120;
        assert!(!hevc_level93_keyframe(&key(&vps)));
        assert!(!hevc_level93_keyframe(&[0,0,0,1,0x42,1]));
    }
    #[test]
    fn hevc_packetization_preserves_parameter_sets_and_exact_mtu_tail() {
        let mut raw = vec![0,0,0,1, 0x40,1,0x55, 0,0,0,1,0x42,1,0x55, 0,0,0,1,0x44,1,0x55];
        // NAL type 20 (IDR_N_LP) and non-zero layer id; three exact 9-byte chunks.
        let nal = [vec![(20<<1)|1,0x29], vec![0x88; 27]].concat();
        raw.extend_from_slice(&[0,0,0,1]); raw.extend_from_slice(&nal);
        let packets = hevc_payloads(&Bytes::from(raw),12).unwrap();
        assert_eq!(packets.len(),6);
        for (i,p) in packets[..3].iter().enumerate() {
            assert_eq!(p[0], (32+i as u8)<<1);
        }
        let mut recovered = vec![nal[0],nal[1]];
        for (i,p) in packets[3..].iter().enumerate() {
            assert_eq!(p.len(),12);
            assert_eq!(p[0],(49<<1)|1); assert_eq!(p[1],0x29);
            assert_eq!(p[2]&0x3f,20);
            assert_eq!(p[2]&0x80!=0,i==0);
            assert_eq!(p[2]&0x40!=0,i==2);
            recovered.extend_from_slice(&p[3..]);
        }
        assert_eq!(recovered,nal);
        for bad in [vec![0,0,0,1], vec![0,0,0,1, 0x40], vec![0,0,0,1,0x40,0,1],
                    vec![0,0,0,1,0x62,1,1], vec![1,2,3], vec![0,0,0,1,0x40,1,1,0,0,0,1]] {
            assert!(hevc_payloads(&Bytes::from(bad),12).is_err());
        }
    }
    fn fixture_frame(seq: u64, hevc: bool, nal: &[u8]) -> Frame {
        let mut data = vec![0;20];
        data[8..12].copy_from_slice(&(if hevc { 6u32 } else { 4u32 }).to_be_bytes());
        data.extend_from_slice(&[0,0,0,1]); data.extend_from_slice(nal);
        Frame { seq, data: Bytes::from(data), key: true, pts: seq as u32 * 16667,read_at:Instant::now() }
    }
    #[test]
    fn latency_trace_matches_exact_rtp_and_defers_sanitized_native_events() {
        let trace=LatencyTrace::default();
        assert!(trace.begin(7,Instant::now(),"rtc"));
        assert!(!trace.begin(8,Instant::now(),"rtc"));
        trace.pipe_written(7,Instant::now());
        let first=fixture_frame(1,false,&[0x65,0x55]);
        trace.frame(&first,123,Instant::now(),1);
        let second=fixture_frame(2,false,&[0x65,0x44]);
        trace.frame(&second,456,Instant::now(),2);
        assert!(trace.native_event(&json!({"id":7,"stage":"posted","elapsedMs":0.3,"coords":[1,2]})).is_none());
        assert!(trace.native_event(&json!({"id":7,"stage":"posted","elapsedMs":0.4})).is_none());
        assert!(trace.native_event(&json!({"id":8,"stage":"encoded","elapsedMs":30})).is_none());
        assert!(trace.report(&json!({"id":7,"rtpTimestamp":456,"extra":"no"})).is_none());
        let result=trace.report(&json!({"id":7,"rtpTimestamp":456})).unwrap();
        assert_eq!(result.len(),2);
        assert_eq!(result[0]["latencyReport"]["frame"]["pts"],second.pts);
        assert_eq!(result[0]["latencyReport"]["frame"]["rtpTimestamp"],456);
        assert_eq!(result[0]["latencyReport"]["frame"]["skipped"],2);
        assert_eq!(result[1],json!({"latencyTrace":{"id":7,"stage":"posted","elapsedMs":0.3}}));
        assert!(trace.report(&json!({"id":7,"rtpTimestamp":123})).is_none());
        let capture=trace.native_event(&json!({"id":7,"stage":"capture","elapsedMs":20.0,"sourceMs":2.0,"callbackMs":8.0,"workStartMs":10.0,"motionMs":3.0,"private":"no"})).unwrap();
        assert_eq!(capture,json!({"latencyTrace":{"id":7,"stage":"capture","elapsedMs":20.0,"sourceMs":2.0,"callbackMs":8.0,"workStartMs":10.0,"motionMs":3.0}}));
        let late=trace.native_event(&json!({"id":7,"stage":"encoded","elapsedMs":30.0,"pts":second.pts,"writtenMs":31.0})).unwrap();
        assert_eq!(late["latencyTrace"]["pts"],second.pts);
        trace.clear();
        assert!(trace.begin(9,Instant::now(),"ws"));
        assert!(trace.report(&json!({"id":9})).unwrap()[0]["latencyReport"].get("frame").is_none());
        assert!(valid_input(&json!({"kind":"tap","x":0.5,"y":0.5,"latencyProbe":7})));
        assert!(!valid_input(&json!({"kind":"tap","x":0.5,"y":0.5,"latencyProbe":0})));
        assert!(!valid_input(&json!({"kind":"text","text":"test","latencyProbe":7})));
        assert!(valid_input(&json!({"kind":"edit","move":0,"erase":3,"text":"","expected":"İ😀x"})));
        assert!(!valid_input(&json!({"kind":"edit","move":1,"erase":3,"text":"","expected":"İ😀x"})));
        assert!(!valid_input(&json!({"kind":"edit","move":0,"erase":3,"text":"","expected":"😀".repeat(257)})));
    }
    #[test]
    fn finish_delete_only_accepts_two_distinct_ids() {
        let valid = json!({"kind":"finishDelete","editID":13,"previousID":12});
        assert!(valid_input(&valid));
        for bad in [json!(13),json!(true),json!(0),json!(null),json!("12")] {
            let mut command = valid.clone();
            command["previousID"] = bad;
            assert!(!valid_input(&command));
        }
        let mut command = valid;
        command["text"] = json!("x");
        assert!(!valid_input(&command));
    }
    #[test]
    fn silent_control_handoff_is_revocable_until_claimed_by_its_session() {
        let session = Session::new([0;32], None);
        let (tx, mut rx) = tokio::sync::oneshot::channel();
        let mut owner = Some(tx);
        assert!(allow_handoff(&session, &mut owner, true));
        assert!(owner.is_none());
        assert!(allow_handoff(&session, &mut owner, false));
        assert!(session.standby.lock().unwrap().is_none());
        assert!(owner.is_some());
        assert!(allow_handoff(&session, &mut owner, true));
        let replacement = session.standby.lock().unwrap().take().unwrap();
        assert!(!allow_handoff(&session, &mut owner, false));
        replacement.send(()).unwrap();
        assert_eq!(rx.try_recv(), Ok(()));
    }

    #[test]
    fn only_bounded_plain_board_pastes_can_use_large_packets() {
        let paste = |text: &str| json!({"kind":"boardPaste","text":text,"boardID":1});
        for text in ["Türkçe\t😀\n", &"\n".repeat(16384), &"😀".repeat(4096)] {
            assert!(valid_input(&paste(text)));
            assert!(input_packet_allowed(paste(text).to_string().as_bytes()));
        }
        for text in ["", "\0", &"a".repeat(16385), &"😀".repeat(4097)] {
            assert!(!valid_input(&paste(text)));
        }
        for id in [json!(0), json!(true), json!("1"), json!(2_147_483_648_u64)] {
            let mut v = paste("x");
            v["boardID"] = id;
            assert!(!valid_input(&v));
        }
        let mut large = paste(&"x".repeat(8000));
        large["editID"] = json!(1);
        assert!(!input_packet_allowed(large.to_string().as_bytes()));
        assert!(!input_packet_allowed(&[b'x'; 4097]));
        assert!(!valid_input(&json!({"kind":"text","text":"a","boardID":1})));
    }
    #[test]
    fn inline_paste_requires_a_valid_id_and_one_printable_line() {
        for text in ["İş😀", "a".repeat(512).as_str()] {
            assert!(valid_input(&json!({"kind":"text", "text":text, "pasteID":1})));
        }
        for text in ["", "x\n", "\t", "a\u{200b}", "z".repeat(513).as_str()] {
            assert!(!valid_input(&json!({"kind":"text", "text":text, "pasteID":1})));
        }
        for bad in [json!(0), json!(2147483648_u64), json!(true), json!("1"), json!(-3)] {
            assert!(!valid_input(&json!({"kind":"text", "text":"x", "pasteID":bad})));
        }
        assert!(!valid_input(&json!({"kind":"key","key":"Enter","pasteID":1})));
        assert!(!valid_input(&json!({"kind":"text","text":"x","editID":3,"pasteID":1})));
    }

    #[test]
    fn only_verified_range_edits_can_request_an_ack() {
        let mut v = json!({"kind":"edit","move":0,"erase":3,"text":"","expected":"İ😀x","editID":1});
        assert!(valid_input(&v));
        v["move"] = json!(-2);
        v["endOffset"] = json!(-3);
        assert!(valid_input(&v));
        for invalid in [json!(1), json!(0), json!(-1), json!(-513), json!("3")] {
            v["endOffset"] = invalid;
            assert!(!valid_input(&v));
        }
        v["endOffset"] = json!(-3);
        for id in [json!(0), json!(-1), json!(true), json!(1.1), json!(2_147_483_648_u64)] {
            v["editID"] = id;
            assert!(!valid_input(&v));
        }
        assert!(!valid_input(&json!({"kind":"edit","move":0,"erase":2,"text":"","editID":2})));
        assert!(!valid_input(&json!({"kind":"text","text":"x","expected":"ab","editID":2})));
    }
    #[test]
    fn hevc_and_avc_frames_cannot_cross_negotiated_codec() {
        let hevc = fixture_frame(1,true,&[0x26,1,0x55]);
        let avc = fixture_frame(1,false,&[0x65,0x55]);
        let codec = RtcVideoCodec::Hevc{payload:45, level:153};
        assert!(codec.matches_frame(&hevc));
        assert!(!codec.matches_frame(&avc));
        assert!(RtcVideoCodec::Avc.matches_frame(&avc));
        assert!(!RtcVideoCodec::Avc.matches_frame(&hevc));
    }
    #[cfg(target_os = "macos")]
    #[test]
    fn viewport_bounds_are_strict() {
        assert_eq!(focus_command(&json!([0,12,800,1000])).as_deref(),Some("focus:0,12,800,1000"));
        assert_eq!(focus_command(&json!(false)).as_deref(),Some("focus:off"));
        for v in [json!([1,2,3]),json!([1,1,1,2]),json!([-1,0,5,6]),json!([0,0,1001,20]),
                  json!([0,0,4.5,6]),json!("1,2,3,4"),json!(null)] {
            assert!(focus_command(&v).is_none());
        }
    }

    #[tokio::test]
    async fn real_webrtc_negotiates_and_delivers_hevc_and_avc() -> Result<()> {
        // Gerçek iki ICE/DTLS/SRTP eş, yalnız sentetik NAL; ekran ya da giriş yok.
        use webrtc::rtp_transceiver::{RTCRtpTransceiverInit,
            rtp_transceiver_direction::RTCRtpTransceiverDirection};
        for prefer_hevc in [true,false] {
            let codec = if prefer_hevc { RtcVideoCodec::Hevc{payload:110,level:153} } else {RtcVideoCodec::Avc};
            let mut engine = MediaEngine::default();
            engine.register_codec(RtcVideoCodec::Hevc{payload:110,level:153}.parameters(), RTPCodecType::Video)?;
            engine.register_codec(RtcVideoCodec::Avc.parameters(), RTPCodecType::Video)?;
            let registry = register_default_interceptors(Registry::new(), &mut engine)?;
            let api = APIBuilder::new().with_media_engine(engine).with_interceptor_registry(registry).build();
            let mut config = RTCConfiguration::default();
            let mut server_ice = vec![];
            if let Some(path) = std::env::var_os("RS_TEST_TURN_FILE") {
                let relay = turn::udp_only(turn::credentials(std::path::Path::new(&path)).await?);
                config.ice_servers.push(relay.clone());
                config.ice_transport_policy = webrtc::peer_connection::policy::ice_transport_policy::RTCIceTransportPolicy::Relay;
                server_ice.push(relay);
            }
            let client = Arc::new(api.new_peer_connection(config).await?);
            client.add_transceiver_from_kind(RTPCodecType::Video, Some(RTCRtpTransceiverInit{
                direction: RTCRtpTransceiverDirection::Recvonly, send_encodings: vec![]
            })).await?;
            let dc = client.create_data_channel("input",None).await?;
            let (echo_tx,mut echo_rx)=mpsc::channel(2);
            dc.on_message(Box::new(move |message| {
                let echo_tx=echo_tx.clone();Box::pin(async move {let _=echo_tx.send(message.data).await;})
            }));
            let (received_tx,mut received_rx)=mpsc::channel(16);
            client.on_track(Box::new(move |track,_,_| {
                let received_tx=received_tx.clone();
                Box::pin(async move {
                    if let Ok((packet,_))=track.read_rtp().await {
                        let _ = received_tx.send((track.codec().capability.mime_type,packet)).await;
                    }
                })
            }));
            let offer=client.create_offer(None).await?;
            let mut gather=client.gathering_complete_promise().await;
            client.set_local_description(offer).await?;
            let _=timeout(Duration::from_secs(5),gather.recv()).await;
            let (candidate_tx,candidates)=mpsc::channel(64);
            let mut local=client.local_description().await.unwrap();
            if !prefer_hevc {
                let mut stripped=String::new();
                for line in local.sdp.lines() {
                    if let Some(candidate)=line.strip_prefix("a=candidate:") {
                        candidate_tx.try_send(RTCIceCandidateInit {
                            candidate:format!("candidate:{candidate}"), ..Default::default()
                        })?;
                    } else if line!="a=end-of-candidates" {
                        stripped.push_str(line);
                        stripped.push_str("\r\n");
                    }
                }
                assert!(candidate_tx.capacity()<64);
                local.sdp=stripped;
            }
            let offer=serde_json::to_value(local)?;
            let (frames_tx,frames_rx)=watch::channel(None);
            let (answer_tx,mut answer_rx)=mpsc::channel(16);
            let (commands_tx,mut commands_rx)=mpsc::channel(16);
            let server_needs_relay = !server_ice.is_empty();
            let task = tokio::spawn(rtc(
                RtcOffer { description: offer, prefer_hevc, prefer_detail: true, trickle: !prefer_hevc },
                server_ice, candidates, frames_rx, answer_tx, commands_tx, Arc::new(LatencyTrace::default()),
            ));
            let message=timeout(Duration::from_secs(8),answer_rx.recv()).await?.unwrap();
            assert_eq!(message["rtcCodec"],codec.name());
            let answer:RTCSessionDescription=serde_json::from_value(message["answer"].clone())?;
            assert!(answer.sdp.contains(if prefer_hevc {"H265/90000"} else {"H264/90000"}));
            if !prefer_hevc { assert!(!answer.sdp.contains("a=candidate:")); }
            client.set_remote_description(answer).await?;
            if !prefer_hevc {
                timeout(Duration::from_secs(5), async {
                    while let Some(event) = answer_rx.recv().await {
                        if let Some(value) = event["candidate"].as_str() {
                            client.add_ice_candidate(RTCIceCandidateInit {
                                candidate: value.to_owned(), ..Default::default()
                            }).await?;
                            if server_needs_relay && !value.contains(" typ relay") { continue; }
                            return Ok::<(),anyhow::Error>(());
                        }
                    }
                    anyhow::bail!("No server candidate")
                }).await??;
            }
            timeout(Duration::from_secs(8),async{
                while dc.ready_state()!=webrtc::data_channel::data_channel_state::RTCDataChannelState::Open {
                    tokio::time::sleep(Duration::from_millis(10)).await;
                }
            }).await?;
            dc.send_text(r#"{"inputPing":73}"#).await?;
            let echo=timeout(Duration::from_secs(2),echo_rx.recv()).await?.unwrap();
            assert_eq!(serde_json::from_slice::<Value>(&echo)?,json!({"inputPong":73}));
            assert!(commands_rx.try_recv().is_err());
            let large = json!({"kind":"boardPaste","boardID":77,"text":"\n".repeat(16384)}).to_string();
            dc.send_text(large.clone()).await?;
            let message = timeout(Duration::from_secs(3), commands_rx.recv()).await?.unwrap();
            assert_eq!(message.data, large.as_bytes());
            for id in ["tap","text","dragEnd"] { dc.send_text(json!({"kind":id}).to_string()).await?; }
            for id in ["tap","text","dragEnd"] {
                let message=timeout(Duration::from_secs(2),commands_rx.recv()).await?.unwrap();
                assert_eq!(serde_json::from_slice::<Value>(&message.data)?["kind"],id);
            }
            let source = if prefer_hevc { vec![0x26,1,0x55] } else {vec![0x65,0x55]};
            let wrong = if prefer_hevc { vec![0x65,0xaa] } else {vec![0x26,1,0xaa]};
            let mut seen=None;
            for seq in 1..=80 {
                frames_tx.send_replace(Some(fixture_frame(seq,!prefer_hevc,&wrong)));
                tokio::time::sleep(Duration::from_millis(20)).await;
                frames_tx.send_replace(Some(fixture_frame(seq,prefer_hevc,&source)));
                if let Ok(Some(value))=timeout(Duration::from_millis(80),received_rx.recv()).await {
                    seen=Some(value);break;
                }
            }
            client.close().await?;
            task.abort(); let _=task.await;
            let (mime,packet)=seen.expect("No negotiated RTP frame received");
            assert_eq!(mime,codec.parameters().capability.mime_type);
            assert_eq!(&packet.payload[..],&source[..]);
            assert!(packet.header.marker);
        }
        Ok(())
    }
    #[test]
    fn receipt_lookup_requires_same_type_and_id() {
        let last = json!({"pasteAck":7,"receipt":"verified"});
        assert_eq!(cached_receipt(&json!({"checkPaste":7}), &last), Some(last.clone()));
        for request in [json!({"checkPaste":6}),json!({"checkBoard":7}),json!({"checkEdit":7}),
                        json!({"checkPaste":7,"text":"extra"}),json!({"checkPaste":"7"})] {
            assert!(cached_receipt(&request, &last).is_none());
        }
        assert!(cached_receipt(&json!({"checkPaste":7}), &Value::Null).is_none());
    }
    #[test]
    fn keyboard_diagnostics_are_fixed_enums() {
        for event in ["pending_mapped","pending_late","visible","timeout","blocked_pending","ignored_late_block","viewport_dismissed","blur_closed"] {
            assert!(keyboard_diag_allowed(event));
        }
        for event in ["text", "pending_mapped\nsecret", "", "VISIBLE", "42"] {
            assert!(!keyboard_diag_allowed(event));
        }
    }

    #[test]
    fn text_edits_cannot_smuggle_return_or_control_keys() {
        for text in ["a\n", "\r", "\t", "\u{3}", "\u{85}", "\u{2028}", "\u{2029}"] {
            assert!(!valid_input(&json!({"kind":"text","text":text})));
            assert!(!valid_input(&json!({"kind":"edit","move":0,"erase":1,"text":text})));
        }
        assert!(valid_input(&json!({"kind":"key","key":"Enter"})));
        assert!(valid_input(&json!({"kind":"boardPaste","boardID":1,"text":"a\nb"})));
        assert!(valid_input(&json!({"kind":"edit","move":0,"erase":3,"expected":"a\nb","text":"c"})));
    }
    #[test]
    fn rejects_invalid_actions_without_touching_drag_state() {
        for v in [
            Value::Null,
            json!({}),
            json!({"kind":"tap","x":2,"y":0}),
            json!({"kind":"fieldProbe","x":0.5,"y":0.5,"probeID":0}),
            json!({"kind":"fieldProbe","x":-0.1,"y":0.5,"probeID":4}),
            json!({"kind":"fieldProbe","x":1,"y":1,"probeID":2147483648_i64}),
            json!({"kind":"fieldProbe","x":0,"y":0,"probeID":true}),
            json!({"kind":"tap","x":0,"y":0,"tapID":-9}),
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
            json!({"kind":"dragStart","x":0.5,"y":0.5,"clicks":2}),
            json!({"kind":"fieldProbe","x":0.5,"y":0.5,"probeID":7}),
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
            read_at:Instant::now(),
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
                read_at:Instant::now(),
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
