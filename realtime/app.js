export async function post(path, data) {
  const res = await fetch("/api/" + path, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Remote-Intent": "1" },
    body: JSON.stringify(data),
    credentials: "same-origin",
    cache: "no-store",
  });
  if (res.status === 401) throw Error("Parola yanlış");
  if (res.status === 429) throw Error("Çok fazla deneme. Bir dakika bekle.");
  if (!res.ok)
    throw Error(
      (await res.json().catch(() => ({}))).error || "Bağlantı hatası",
    );
  return res.json();
}
("use strict");
export function bindSurface() {
  const $ = (id) => document.getElementById(id);
  let mode = "tap",
    last = { x: 0.5, y: 0.5 },
    composing = false;
  let tipTimer;
  function feedback(msg) {
    $("feedback").textContent = msg;
    clearTimeout(tipTimer);
    tipTimer = setTimeout(() => {
      $("feedback").textContent = "";
    }, 4000);
  }
  let live;
  const player = $("player"),
    canvas = $("canvas"),
    screenBox = $("screen");
  function dimensions(w, h) {
    if (
      !w ||
      !h ||
      (screenBox.naturalWidth === w && screenBox.naturalHeight === h)
    )
      return;
    screenBox.naturalWidth = w;
    screenBox.naturalHeight = h;
    fitKeyboardFrame();
  }
  function send(data) {
    live?.input(data);
  }
  function reset() {
    screenBox.naturalWidth = screenBox.naturalHeight = 0;
    pointers.clear();
    pinch = gesture = null;
    blockSingle = false;
    zoomScale = 1;
    screenBox.style.width = screenBox.style.height = "";
    $("viewport").classList.remove("zoom");
    $("zoom").classList.remove("active");
    $("zoomValue").textContent = "2×";
    setMode(mode);
    document.body.classList.remove("connected", "immersive", "typing-open");
    $("typing").hidden = true;
    $("keyboard").classList.remove("active");
    $("text").blur();
    resetTextBuffer();
  }
  function open(report, fail, hideMetrics) {
    live = connect(report, fail, hideMetrics);
    return () => {
      live.close();
      live = null;
      reset();
    };
  }
  function connect(report, onError, hideMetrics) {
    const url =
      (location.protocol === "https:" ? "wss://" : "ws://") + location.host;
    const control = new WebSocket(url + "/control");
    let lastReply = performance.now();
    let wsOnly = false,
      rtcReady = false;
    const firstFrameTimer = setTimeout(() => {
      if (!frames) fail("Görüntü alınamadı", true);
    }, 15000);
    let channel,
      route,
      pc,
      video,
      decoder,
      timeout,
      callback,
      closed = false,
      stalls = 0;
    let frames = 0,
      bytes = 0,
      drops = 0,
      decode,
      stats,
      rtt,
      mediaRTT,
      inputMs,
      probe,
      armed = false,
      submitted = new Map();
    let previous = { time: performance.now(), frames, bytes, drops },
      level = 3,
      good = 0,
      bad = 0;
    function signal(data) {
      if (control.readyState === 1 && !closed)
        control.send(JSON.stringify(data));
    }
    function close() {
      if (closed) return;
      closed = true;
      screenBox.removeEventListener("pointerdown", resume);
      clearInterval(timer);
      clearTimeout(timeout);
      control.close();
      clearTimeout(firstFrameTimer);
      stopPreview();
      pc?.close();
      if (decoder?.state === "configured") decoder.close();
      if (callback) player.cancelVideoFrameCallback(callback);
      player.srcObject = null;
      canvas.width = 0;
      canvas.hidden = true;
      player.hidden = false;
    }
    function fail(message, temporary = false) {
      if (closed) return;
      onError(message, temporary);
    }
    control.onclose = () => fail("Bağlantı kesildi. Yeniden bağlan.", true);
    const probeCtx = document
      .createElement("canvas")
      .getContext("2d", { willReadFrequently: true });
    const history = [];
    function pixel(point) {
      const ctx = probeCtx;
      const source = video ? canvas : player;
      ctx.drawImage(
        source,
        Math.floor(point.x * screenBox.naturalWidth) +
          (point.x < 0.9 ? 24 : -24),
        Math.floor(point.y * screenBox.naturalHeight) - 3,
        7,
        7,
        0,
        0,
        1,
        1,
      );
      return ctx.getImageData(0, 0, 1, 1).data;
    }
    $("probe").onclick = () => {
      armed = true;
      hideMetrics();
      setMode(mode);
      feedback("Rengi değişen bir hedefe dokun");
    };
    function input(data) {
      if (
        (!video && pc?.connectionState !== "connected") ||
        control.readyState !== 1 ||
        !frames ||
        control.bufferedAmount > 32768
      ) {
        feedback("Bağlantı hazır değil");
        return;
      }
      if (armed && data.kind === "tap") {
        armed = false;
        inputMs = undefined;
        probe = { point: data, color: pixel(data), start: performance.now() };
      }
      // Keep one ordered path for the entire gesture and keyboard sequence.
      route ??= channel?.readyState === "open" ? channel : control;
      if (route.readyState !== "open" && route.readyState !== 1)
        return fail("Giriş bağlantısı kesildi", true);
      if (route.bufferedAmount > 8192) {
        if (data.kind === "dragMove" || data.kind === "scroll") return;
        return fail("Giriş kuyruğu doldu");
      }
      route.send(JSON.stringify(data));
    }
    function presented(display) {
      if (!frames) {
        clearTimeout(firstFrameTimer);
        report({ status: video ? "WS · Bağlı" : "RTC · Bağlı" });
      }
      frames++;
      if (!probe) return;
      const color = pixel(probe.point);
      if (display - probe.start > 2000) {
        probe = null;
        feedback("Değişim algılanmadı");
      } else if (
        display > probe.start &&
        [0, 1, 2].some((i) => Math.abs(color[i] - probe.color[i]) > 65)
      ) {
        inputMs = display - probe.start;
        probe = null;
        feedback("Renk değişimi algılandı");
      }
    }
    function frame(now, meta) {
      if (wsOnly || closed) return;
      clearTimeout(timeout);
      if (!rtcReady) {
        rtcReady = true;
        stopPreview();
        bytes = previous.bytes = 0;
        decode = undefined;
      }
      dimensions(player.videoWidth, player.videoHeight);
      presented(meta.expectedDisplayTime ?? now);
      callback = player.requestVideoFrameCallback(frame);
    }
    async function start(ice) {
      timeout = setTimeout(fallback, 12000);
      pc = new RTCPeerConnection({ iceServers: ice });
      channel = pc.createDataChannel("input", { ordered: true });
      channel.onclose = () => {
        if (route === channel && !wsOnly) fail("Giriş kanalı kapandı", true);
      };
      const tr = pc.addTransceiver("video", { direction: "recvonly" });
      const codecs = RTCRtpReceiver.getCapabilities?.("video")?.codecs.filter(
        (c) =>
          c.mimeType.toLowerCase() === "video/h264" &&
          c.sdpFmtpLine?.includes("packetization-mode=1"),
      );
      if (codecs?.length) tr.setCodecPreferences?.(codecs);
      pc.ontrack = (e) => {
        if (wsOnly || closed) return;
        try {
          if ("jitterBufferTarget" in e.receiver)
            e.receiver.jitterBufferTarget = 0;
        } catch {}
        player.srcObject = new MediaStream([e.track]);
        player.play().catch(() => feedback("Oynatmak için dokun"));
        callback = player.requestVideoFrameCallback(frame);
      };
      pc.onconnectionstatechange = () => {
        if (pc.connectionState === "failed") fallback();
      };
      await pc.setLocalDescription(await pc.createOffer());
      if (pc.iceGatheringState !== "complete")
        await new Promise((resolve) => {
          pc.onicegatheringstatechange = () => {
            if (pc.iceGatheringState === "complete") resolve();
          };
          setTimeout(resolve, 3500);
        });
      if (!wsOnly && !closed) signal({ offer: pc.localDescription });
    }
    function fallback() {
      if (wsOnly || closed) return;
      clearTimeout(timeout);
      wsOnly = true;
      route = control;
      signal({ fallback: true });
      pc?.close();
      player.srcObject = null;
      if (video) return;
      frames = 0;
      bytes = 0;
      previous.bytes = previous.frames = 0;
      if (!globalThis.VideoDecoder)
        return fail(
          "WebRTC bağlantısı kurulamadı. TURN ayarlarını kontrol et.",
        );
      startPreview();
    }
    function stopPreview() {
      if (!video) return;
      video.onopen = video.onclose = video.onmessage = null;
      video.close();
      video = null;
      if (decoder && decoder.state !== "closed") decoder.close();
      submitted.clear();
      canvas.hidden = true;
      canvas.width = 0;
    }
    // Bootstrap over the tunnel while ICE gathers. Keep the video element
    // visible beneath the canvas so WebKit can present its first RTC frame.
    control.onopen = () => {
      if (!closed && globalThis.VideoDecoder) startPreview();
    };
    function startPreview() {
      if (closed || video) return;
      video = new WebSocket(url + "/video");
      const socket = video;
      function previewFailed() {
        if (closed || video !== socket) return;
        stopPreview();
        if (wsOnly) fail("Video bağlantısı kesildi", true);
      }
      video.binaryType = "arraybuffer";

      let needKey = true,
        pts = 0,
        lastPTS,
        config,
        decoderConfig;
      const ctx = canvas.getContext("2d", { alpha: false });
      decoder = new VideoDecoder({
        output: (f) => {
          if (closed || socket !== video) {
            f.close();
            return;
          }
          canvas.hidden = false;
          decode = performance.now() - submitted.get(f.timestamp);
          submitted.delete(f.timestamp);
          if (
            canvas.width !== f.displayWidth ||
            canvas.height !== f.displayHeight
          ) {
            canvas.width = f.displayWidth;
            canvas.height = f.displayHeight;
            dimensions(canvas.width, canvas.height);
          }
          ctx.drawImage(f, 0, 0);
          f.close();
          presented(performance.now());
        },
        error: previewFailed,
      });
      video.onopen = () => signal({ idr: true });
      video.onclose = previewFailed;
      video.onmessage = (e) => {
        if (closed || video !== socket) return;
        const data = new Uint8Array(e.data, 20),
          t = new DataView(e.data).getUint32(12);
        bytes += data.length;
        pts += lastPTS === undefined ? 1 : (t - lastPTS) >>> 0;
        lastPTS = t;
        let key = false;
        for (let i = 0; i + 7 < data.length; i++) {
          if (data[i] || data[i + 1] || data[i + 2] || data[i + 3] !== 1)
            continue;
          const type = data[i + 4] & 31;
          if (type === 7)
            config =
              "avc1." +
              Array.from(data.slice(i + 5, i + 8), (x) =>
                x.toString(16).padStart(2, "0"),
              ).join("");
          if (type === 5) {
            key = true;
            break;
          }
          if (type === 1) break;
        }
        if (decoder.decodeQueueSize > 2 || submitted.size > 6) {
          drops += submitted.size;
          decoder.reset();
          submitted.clear();
          needKey = true;
          signal({ idr: true });
        }
        if (needKey && !key) {
          drops++;
          return;
        }
        if (needKey || (key && config !== decoderConfig)) {
          decoderConfig = config;
          try {
            decoder.configure({ codec: config, optimizeForLatency: true });
          } catch {
            return previewFailed();
          }
          needKey = false;
        }
        submitted.set(pts, performance.now());
        decoder.decode(
          new EncodedVideoChunk({
            type: key ? "key" : "delta",
            timestamp: pts,
            data,
          }),
        );
      };
    }
    control.onmessage = async (e) => {
      const m = JSON.parse(e.data);
      if (closed) return;
      if (m.error) return fail(m.error);
      if (m.ice) {
        try {
          await start(m.ice);
        } catch {
          fallback();
        }
      }
      if (m.answer && !wsOnly) {
        try {
          await pc.setRemoteDescription(m.answer);
        } catch {
          fallback();
        }
      }
      if (m.fallback) fallback();
      if (m.pong != null) {
        lastReply = performance.now();
        rtt = lastReply - m.pong;
        stats = m.stats;
      }
    };
    screenBox.addEventListener("pointerdown", resume);
    function resume() {
      if (!wsOnly && player.paused && player.srcObject)
        player.play().catch(() => {});
    }
    const fmt = (v) => (Number.isFinite(v) ? v.toFixed(1) : "—");
    async function sample() {
      if (closed) return;
      if (performance.now() - lastReply > 10000)
        return fail("Bağlantı zaman aşımına uğradı", true);
      if (control.readyState !== 1) return;
      signal({ ping: performance.now() });
      let total, count, lost;
      if (pc && !video) {
        const report = await pc.getStats();
        if (closed || video) return;
        report.forEach((s) => {
          if (s.type === "inbound-rtp" && s.kind === "video") {
            bytes = s.bytesReceived;
            drops = s.framesDropped ?? 0;
            total = s.totalDecodeTime;
            count = s.framesDecoded;
            lost = s.packetsLost;
            decode =
              ((total - previous.total) * 1000) / (count - previous.count);
          }
          if (
            s.type === "candidate-pair" &&
            s.nominated &&
            s.state === "succeeded"
          )
            mediaRTT = s.currentRoundTripTime * 1000;
        });
      }
      const time = performance.now(),
        seconds = (time - previous.time) / 1000;
      const fps = (frames - previous.frames) / seconds,
        mbps = ((bytes - previous.bytes) * 8) / seconds / 1e6;
      const captureFPS =
        ((stats?.seq - previous.seq) * 1000) /
        (stats?.time - previous.sourceTime);
      history.push(fps);
      if (history.length > 60) history.shift();
      if (stats && frames && !document.hidden) {
        stalls = captureFPS > 5 && fps === 0 ? stalls + 1 : 0;
        if (stalls === 2) signal({ idr: true });
        if (stalls >= 4 && !video) {
          fallback();
          return;
        }
        const congested =
          (video ? rtt : (mediaRTT ?? rtt)) > 180 ||
          drops - previous.drops > 2 ||
          lost - previous.lost > 4 ||
          (captureFPS > 15 && fps < captureFPS * 0.72);
        bad = congested ? bad + 1 : 0;
        good = !congested && fps > 10 ? good + 1 : 0;
        if ((bad >= 2 && level > 0) || (good >= 10 && level < 3)) {
          level += bad >= 2 ? -1 : 1;
          signal({ level });
          good = bad = 0;
        }
      }
      previous = {
        time,
        frames,
        bytes,
        drops,
        total,
        count,
        lost,
        seq: stats?.seq,
        sourceTime: stats?.time,
      };
      if (!closed)
        report({
          status: frames
            ? (video ? "WS" : "RTC") + " · " + Math.round(fps) + " fps"
            : "Bağlanıyor…",
          history: [...history],
          codec:
            (video ? "WebSocket" : "WebRTC") +
            " · H.264" +
            (stats ? (stats.hw ? " HW" : " SW") : ""),
          resolution:
            (screenBox.naturalWidth || 0) +
            "×" +
            (screenBox.naturalHeight || 0),
          rows: [
            [
              "Giriş",
              route === control || wsOnly
                ? "WebSocket"
                : channel?.readyState === "open"
                  ? "DataChannel"
                  : "WebSocket",
            ],
            ["Veri hızı", fmt(mbps) + " Mb/s"],
            ["Kaynak / sunum", fmt(captureFPS) + " / " + fmt(fps) + " fps"],
            [
              "RTT kontrol / ICE",
              fmt(rtt) + " / " + fmt(video ? NaN : mediaRTT) + " ms",
            ],
            ["Düşen kaynak / alıcı", (stats?.drops ?? "—") + " / " + drops],
            ["Yakalama yaşı", fmt((stats?.capture || NaN) / 1000) + " ms"],
            [
              "Kodlama / çözme",
              fmt(stats?.encode / 1000) + " / " + fmt(decode) + " ms",
            ],
            ["Tık → renk", fmt(inputMs) + " ms"],
          ],
        });
    }
    const timer = setInterval(
      () => sample().catch(() => feedback("Ölçüm alınamadı")),
      1000,
    );
    return { close, input };
  }
  function imageGeometry() {
    const img = $("screen"),
      r = img.getBoundingClientRect(),
      ratio = img.naturalWidth / img.naturalHeight;
    if (!ratio || !r.width || !r.height) return null;
    let w = r.width,
      h = r.height;
    if (w / h > ratio) w = h * ratio;
    else h = w / ratio;
    return {
      left: r.left + (r.width - w) / 2,
      top: r.top + (r.height - h) / 2,
      width: w,
      height: h,
    };
  }
  const clamp = (n, min, max) => Math.max(min, Math.min(max, n));
  function norm(e, clamped = false) {
    const r = imageGeometry();
    if (!r) return null;
    let x = (e.clientX - r.left) / r.width,
      y = (e.clientY - r.top) / r.height;
    if (clamped) return { x: clamp(x, 0, 1), y: clamp(y, 0, 1) };
    return x >= 0 && x <= 1 && y >= 0 && y <= 1 ? { x, y } : null;
  }
  let zoomScale = 1,
    pinch = null,
    blockSingle = false;
  const pointers = new Map();
  function pair() {
    const [a, b] = [...pointers.values()];
    return a && b
      ? {
          distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
          mid: { clientX: (a.x + b.x) / 2, clientY: (a.y + b.y) / 2 },
        }
      : null;
  }
  function applyZoom(scale, focus = null, anchor = null) {
    const viewport = $("viewport"),
      img = $("screen"),
      rect = viewport.getBoundingClientRect();
    const ratio = img.naturalWidth / img.naturalHeight;
    if (!ratio || !rect.width || !rect.height) return;
    focus = focus || {
      clientX: rect.left + rect.width / 2,
      clientY: rect.top + rect.height / 2,
    };
    anchor = anchor || norm(focus, true);
    if (!anchor) return;
    zoomScale = clamp(scale, 1, 5);
    if (zoomScale < 1.015) zoomScale = 1;
    const zoom = zoomScale > 1;
    viewport.classList.toggle("zoom", zoom);
    $("zoom").classList.toggle("active", zoom);
    $("zoomValue").textContent = zoom ? zoomScale.toFixed(1) + "×" : "2×";
    $("hint").textContent = zoom
      ? "İki parmak: zoom · Tek parmak: ekran"
      : "Dokun: tıkla · Kaydır: scroll · İki parmak: zoom";
    if (zoom) {
      const baseWidth = Math.min(
        viewport.clientWidth || rect.width,
        (viewport.clientHeight || rect.height) * ratio,
      );
      img.style.width = baseWidth * zoomScale + "px";
      img.style.height = (baseWidth * zoomScale) / ratio + "px";
      const g = imageGeometry();
      if (g) {
        viewport.scrollLeft += g.left + anchor.x * g.width - focus.clientX;
        viewport.scrollTop += g.top + anchor.y * g.height - focus.clientY;
      }
    } else {
      img.style.width = "";
      img.style.height = "";
      viewport.scrollLeft = 0;
      viewport.scrollTop = 0;
    }
  }
  function finishDrag(g, point) {
    if (!g?.dragging) return;
    g.dragging = false;
    send({ kind: "dragEnd", ...(point || g.current || g.point) });
  }
  function beginPinch() {
    finishDrag(gesture);
    const p = pair();
    if (!p) return;
    gesture = null;
    blockSingle = true;
    pinch = {
      distance: p.distance,
      scale: zoomScale,
      anchor: norm(p.mid, true),
    };
  }
  function updatePinch() {
    const p = pair();
    if (!p || !pinch || !pinch.anchor) return;
    applyZoom((pinch.scale * p.distance) / pinch.distance, p.mid, pinch.anchor);
  }
  // A short tap clicks; a vertical touch swipe scrolls the Mac under the
  // initial finger location. CSS-pixel deltas keep sensitivity independent of
  // the remote display resolution and image scaling.
  const SWIPE_THRESHOLD = 10,
    MOVE_INTERVAL = 1000 / 65;
  let gesture = null;
  function scrollGesture(e, finish = false) {
    const g = gesture;
    if (
      !g ||
      g.id !== e.pointerId ||
      g.mode !== "tap" ||
      g.type === "mouse" ||
      g.zoom
    )
      return false;
    const dx = e.clientX - g.x,
      dy = e.clientY - g.y;
    if (!g.scrolling) {
      if (Math.abs(dy) < SWIPE_THRESHOLD || Math.abs(dy) < Math.abs(dx))
        return false;
      g.scrolling = true;
      g.sentY = g.y;
    }
    const now = performance.now();
    if (finish || now - g.sentAt >= MOVE_INTERVAL) {
      const delta = e.clientY - g.sentY;
      const pixels = clamp(Math.round(delta * 1.8), -720, 720);
      if (pixels) {
        send({ kind: "scroll", ...g.point, dy: pixels });
        g.sentY += pixels / 1.8;
        g.sentAt = now;
      }
    }
    return true;
  }
  $("screen").addEventListener("pointerdown", (e) => {
    if (e.pointerType === "mouse" && !e.isPrimary) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    $("screen").setPointerCapture(e.pointerId);
    e.preventDefault();
    if (pointers.size >= 2) {
      if (!pinch) beginPinch();
      return;
    }
    if (blockSingle) return;
    const point = norm(e);
    if (!point) return;
    gesture = {
      id: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      point,
      mode,
      type: e.pointerType,
      zoom: zoomScale > 1,
      scrolling: false,
      sentY: e.clientY,
      sentAt: -Infinity,
      panX: e.clientX,
      panY: e.clientY,
      panning: false,
    };
  });
  $("screen").addEventListener("pointermove", (e) => {
    if (!pointers.has(e.pointerId)) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size >= 2) {
      updatePinch();
      e.preventDefault();
      return;
    }
    if (blockSingle || !gesture || gesture.id !== e.pointerId) return;
    const g = gesture;
    if (g.mode === "drag") {
      const t = performance.now();
      if (!g.dragging) {
        if (Math.hypot(e.clientX - g.x, e.clientY - g.y) < 3) return;
        g.dragging = true;
        send({ kind: "dragStart", ...g.point });
      }
      g.current = norm(e, true);
      if (t - g.sentAt >= MOVE_INTERVAL) {
        g.sentAt = t;
        send({ kind: "dragMove", ...g.current });
      }
      e.preventDefault();
      return;
    }
    if (g.zoom && g.mode === "tap" && g.type !== "mouse") {
      if (
        g.panning ||
        Math.hypot(e.clientX - g.x, e.clientY - g.y) >= SWIPE_THRESHOLD
      ) {
        g.panning = true;
        $("viewport").scrollLeft -= e.clientX - g.panX;
        $("viewport").scrollTop -= e.clientY - g.panY;
        g.panX = e.clientX;
        g.panY = e.clientY;
        e.preventDefault();
      }
    } else if (scrollGesture(e)) e.preventDefault();
  });
  function cancelAll() {
    finishDrag(gesture);
    gesture = pinch = null;
    pointers.clear();
    blockSingle = false;
  }
  globalThis.addEventListener?.("blur", cancelAll);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) cancelAll();
  });
  function cancelPointer(e) {
    if (!pointers.has(e.pointerId)) return;
    pointers.delete(e.pointerId);
    if (gesture?.id === e.pointerId) {
      finishDrag(gesture);
      gesture = null;
    }
    if (pointers.size < 2) pinch = null;
    if (!pointers.size) blockSingle = false;
  }
  $("screen").addEventListener("pointercancel", cancelPointer);
  $("screen").addEventListener("lostpointercapture", cancelPointer);
  $("screen").addEventListener("pointerup", (e) => {
    const g = gesture;
    const blocked = blockSingle || pointers.size >= 2;
    pointers.delete(e.pointerId);
    if (pointers.size < 2) pinch = null;
    if (!pointers.size) blockSingle = false;
    if (blocked) {
      gesture = null;
      return;
    }
    if (!g || g.id !== e.pointerId) return;
    if (g.panning || scrollGesture(e, true)) {
      gesture = null;
      last = g.point;
      return;
    }
    gesture = null;
    const end = norm(e, g.mode === "drag");
    if (g.dragging) {
      finishDrag(g, end);
      return;
    }
    if (!end) return;
    const distance = Math.hypot(e.clientX - g.x, e.clientY - g.y);
    last = end;
    if (g.mode === "drag") {
      send({ kind: "dragStart", ...g.point });
      send({ kind: "dragEnd", ...end });
    } else if (distance < SWIPE_THRESHOLD) send({ kind: g.mode, ...end });
  });
  for (const event of ["gesturestart", "gesturechange", "gestureend"]) {
    $("screen").addEventListener(event, (e) => e.preventDefault(), {
      passive: false,
    });
  }
  globalThis.addEventListener?.("resize", () => {
    if (zoomScale > 1) applyZoom(zoomScale);
  });
  function setMode(m) {
    mode = mode === m ? "tap" : m;
    $("right").classList.toggle("active", mode === "right");
    $("drag").classList.toggle("active", mode === "drag");
  }
  $("right").onclick = () => setMode("right");
  $("drag").onclick = () => setMode("drag");
  $("zoom").onclick = () => applyZoom(zoomScale > 1 ? 1 : 2);
  function fitKeyboardFrame() {
    const body = document.body,
      viewport = $("viewport"),
      remote = $("remote"),
      img = $("screen");
    if (
      !body.classList.contains("typing-open") ||
      !img.naturalWidth ||
      !img.naturalHeight
    )
      return;
    const available =
      remote.clientHeight -
      document.querySelector(".controls").offsetHeight -
      $("typing").offsetHeight -
      document.querySelector(".bottom").offsetHeight;
    const ideal = (viewport.clientWidth * img.naturalHeight) / img.naturalWidth;
    viewport.style.setProperty(
      "--keyboard-frame-height",
      Math.max(1, Math.min(available, ideal)) + "px",
    );
  }
  function syncVisualViewport() {
    const v = globalThis.visualViewport;
    if (v) {
      document.body.style.setProperty(
        "--app-height",
        Math.floor(v.height) + "px",
      );
      document.body.style.setProperty(
        "--app-top",
        Math.floor(v.offsetTop) + "px",
      );
    }
    fitKeyboardFrame();
    if (zoomScale > 1) applyZoom(zoomScale);
  }
  $("screen").addEventListener("load", fitKeyboardFrame);
  globalThis.visualViewport?.addEventListener("resize", syncVisualViewport);
  globalThis.visualViewport?.addEventListener("scroll", syncVisualViewport);
  globalThis.addEventListener?.("resize", syncVisualViewport);
  if (globalThis.visualViewport) syncVisualViewport();
  $("keyboard").onclick = () => {
    const box = $("typing");
    box.hidden = !box.hidden;
    document.body.classList.toggle("typing-open", !box.hidden);
    $("keyboard").classList.toggle("active", !box.hidden);
    if (!box.hidden) {
      if (zoomScale > 1) applyZoom(1);
      fitKeyboardFrame();
      resetTextBuffer();
      $("text").focus({ preventScroll: true });
      // Safari recomputes visual viewport asynchronously when the keyboard opens.
      globalThis.requestAnimationFrame?.(syncVisualViewport);
    } else {
      $("text").blur();
      $("viewport").style.removeProperty("--keyboard-frame-height");
      globalThis.requestAnimationFrame?.(syncVisualViewport);
    }
  };
  // Keep real, invisible content under the iOS keyboard caret. An emptied
  // textarea disables native Backspace repeat on some software keyboards.
  // Sentinel text is never transmitted to the Mac.
  const SENTINEL_CHAR = "\u200b",
    SENTINEL = SENTINEL_CHAR.repeat(32);
  function resetTextBuffer() {
    const el = $("text");
    if (el.value !== SENTINEL) el.value = SENTINEL;
    if (
      el.selectionStart !== SENTINEL.length ||
      el.selectionEnd !== SENTINEL.length
    )
      el.setSelectionRange?.(SENTINEL.length, SENTINEL.length);
  }
  function flushText() {
    const el = $("text");
    let text = (el.value || "").split(SENTINEL_CHAR).join("");
    resetTextBuffer();
    while (text.length) {
      let end = Math.min(text.length, 256);
      if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1])) end--;
      send({ kind: "text", text: text.slice(0, end) });
      text = text.slice(end);
    }
  }
  function backspace() {
    send({ kind: "key", key: "Backspace" });
  }
  const isBackwardDelete = (e) =>
    e.inputType === "deleteContentBackward" ||
    e.inputType === "deleteWordBackward" ||
    e.inputType === "deleteSoftLineBackward" ||
    e.inputType === "deleteHardLineBackward";
  $("text").addEventListener("focus", () => {
    if (!composing) resetTextBuffer();
  });
  $("text").addEventListener("compositionstart", () => {
    composing = true;
  });
  $("text").addEventListener("compositionend", () => {
    composing = false;
    flushText();
  });
  $("text").addEventListener("beforeinput", (e) => {
    if (composing || e.isComposing) return;
    if (isBackwardDelete(e) && e.cancelable) {
      e.preventDefault();
      backspace();
      resetTextBuffer();
    }
  });
  $("text").addEventListener("input", (e) => {
    if (composing || e.isComposing) return;
    // Fallback for non-cancelable beforeinput and keyboards that emit input only.
    const value = $("text").value || "";
    if (
      isBackwardDelete(e) ||
      (!e.inputType &&
        value.length < SENTINEL.length &&
        !value.split(SENTINEL_CHAR).join(""))
    ) {
      backspace();
      resetTextBuffer();
      return;
    }
    flushText();
  });
  $("text").addEventListener("keydown", (e) => {
    if (composing || e.isComposing) return;
    // Native Backspace goes through beforeinput/input, avoiding a duplicate
    // keydown plus input delete and retaining the keyboard's own repeat.
    if (
      [
        "Enter",
        "Tab",
        "Escape",
        "ArrowLeft",
        "ArrowRight",
        "ArrowUp",
        "ArrowDown",
        "Delete",
      ].includes(e.key)
    ) {
      e.preventDefault();
      send({ kind: "key", key: e.key });
    }
  });
  resetTextBuffer();
  document.querySelectorAll("[data-key]").forEach((b) => {
    if (b.dataset.key !== "Backspace") {
      b.onclick = () => send({ kind: "key", key: b.dataset.key });
      return;
    }
    let delay = null,
      repeat = null,
      held = false;
    function stop() {
      if (delay !== null) clearTimeout(delay);
      if (repeat !== null) clearInterval(repeat);
      delay = repeat = null;
      held = false;
    }
    b.addEventListener("pointerdown", (e) => {
      if (!e.isPrimary || held) return;
      e.preventDefault();
      held = true;
      b.setPointerCapture?.(e.pointerId);
      backspace();
      delay = setTimeout(() => {
        if (held) {
          backspace();
          repeat = setInterval(backspace, 75);
        }
      }, 350);
    });
    for (const name of ["pointerup", "pointercancel", "lostpointercapture"])
      b.addEventListener(name, stop);
    b.addEventListener("contextmenu", (e) => e.preventDefault());
    // Pointer activation already fired on down; keyboard/AT click has detail=0.
    b.addEventListener("click", (e) => {
      if (e.detail === 0 && !held) backspace();
    });
    globalThis.addEventListener?.("blur", stop);
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) stop();
    });
  });

  return { open };
}
