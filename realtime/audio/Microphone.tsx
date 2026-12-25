import type { bindSurface } from "../app.ts";
import type { Timer } from "../panelTypes.ts";
interface MicSession {auto:boolean;retries:number;stream?:MediaStream;socket?:WebSocket|null;node?:AudioWorkletNode;mute?:GainNode;context?:AudioContext;timer?:Timer;limit?:Timer;retry?:Timer;ready?:boolean;}
import React, { useState, useRef, useEffect } from "react";
import { audioEnabled, saveAudio } from "./preferences.ts";
import { Mic, MicOff } from "lucide-react";

import { createPortal } from "react-dom";
export default function Microphone({ surface }: {surface:React.RefObject<ReturnType<typeof bindSurface>|null>}) {
  const [ask, setAsk] = useState(false);
  const [remember, setRemember] = useState(true);

  const generation = useRef(0);
  const blocked = useRef(false);
  const lastStop = useRef(-Infinity);
  const dismissed = useRef(false);
  useEffect(() => {
    try {
      dismissed.current = sessionStorage.getItem("rs-mic-dismissed") === "1";
    } catch {
      // Sekme deposu kapalıysa yalnızca bu panel açıkken hatırla.
    }
  }, []);
  function dismiss() {
    dismissed.current = true;
    try {
      sessionStorage.setItem("rs-mic-dismissed", "1");
    } catch {
      // Bellekteki tercih panel kapanana kadar geçerli.
    }
    setAsk(false);
  }
  useEffect(() => {
    if (!ask) return;
    const id = setTimeout(dismiss, 25000);
    return () => clearTimeout(id);
  }, [ask]);
  const session = useRef<MicSession|null>(null);
  const enabled = useRef(audioEnabled("mic", false));
  const [state, setState] = useState("off"),
    [error, setError] = useState("");
  function stop(message = "") {
    setAsk(false);
    const current = session.current;
    generation.current++;
    if (current) lastStop.current = performance.now();
    session.current = null;
    current?.stream?.getTracks().forEach((t) => t.stop());
    current?.socket?.close();
    current?.node?.disconnect();
    current?.mute?.disconnect();
    current?.context?.close().catch(() => {});
    clearTimeout(current?.timer);
    clearTimeout(current?.limit);
    clearTimeout(current?.retry);
    setState("off");
    setError(message);
  }
  useEffect(() => {
    const end = () => stop();
    const hide = () => {
      if (document.hidden) end();
    };
    // Kayıtlı tercih izin yerine geçmez. Arka plandan dönüş ve Mac bildirimleri
    // yalnızca tarayıcı izni kesin olarak doğruladığında mikrofonu açabilir.
    async function resumeGranted(auto:boolean) {
      if (blocked.current || document.hidden || session.current) return;
      const id = ++generation.current;
      let permission;
      try {
        permission = await navigator.permissions.query({ name: "microphone" });
      } catch {
        return;
      }
      if (
        id !== generation.current ||
        document.hidden ||
        session.current ||
        permission?.state !== "granted"
      )
        return;
      if (auto ? surface.current?.prefs.autoMic : enabled.current)
        toggle(auto, false, true);
    }
    const restore = () => {
      if (enabled.current) resumeGranted(false);
    };
    function stopAutomatic() {
      generation.current++;
      setAsk(false);
      if (session.current?.auto) stop();
    }
    function micTap({ detail }:WindowEventMap["mic-tap"]) {
      if (document.hidden) return;
      if (detail === 4 || session.current?.auto) return stopAutomatic();
      if (detail === 3 && !session.current && !blocked.current) toggle(true);
    }
    function prompt({ detail }:WindowEventMap["mic-request"]) {
      if (detail === 4) return stopAutomatic();
      if (
        detail === 3 &&
        !document.hidden &&
        !session.current &&
        !dismissed.current &&
        !blocked.current
      )
        setAsk(true);
    }
    function dictation({ detail }:WindowEventMap["dictation"]) {
      if (!detail.active) return stopAutomatic();
      if (
        !detail.recent ||
        performance.now() - lastStop.current < 1800 ||
        document.hidden ||
        session.current ||
        blocked.current
      )
        return;
      if (surface.current?.prefs.autoMic) resumeGranted(true);
      else if (!dismissed.current) setAsk(true);
    }
    window.addEventListener("remote-ready", restore);
    window.addEventListener("dictation", dictation);
    window.addEventListener("mic-request", prompt);
    window.addEventListener("mic-tap", micTap);
    window.addEventListener("auto-mic-off", stopAutomatic);
    document.addEventListener("visibilitychange", hide);
    window.addEventListener("pagehide", end);
    window.addEventListener("remote-disconnect", end);
    return () => {
      document.removeEventListener("visibilitychange", hide);
      window.removeEventListener("remote-ready", restore);
      window.removeEventListener("dictation", dictation);
      window.removeEventListener("mic-request", prompt);
      window.removeEventListener("mic-tap", micTap);
      window.removeEventListener("auto-mic-off", stopAutomatic);
      window.removeEventListener("pagehide", end);
      window.removeEventListener("remote-disconnect", end);
      stop();
    };
  }, []);
  async function toggle(auto = false, save = false, restoring = false) {
    setAsk(false);
    if (session.current) {
      if (!auto) {
        enabled.current = false;
        saveAudio("mic", false);
      }
      return stop();
    }
    generation.current++;
    if (!auto && !restoring) blocked.current = false;
    const current:MicSession = { auto, retries: 0 };
    session.current = current;
    setError("");
    setState("waiting");
    const fail = (msg:string) => {
      if (current === session.current) stop(msg);
    };
    try {
      const context = (current.context = new AudioContext({
        latencyHint: "interactive",
      }));
      const running = context.resume().then(
        () => true,
        () => false,
      );
      current.timer = setTimeout(
        () => fail("Mikrofon başlatılamadı. Tekrar dokun."),
        20000,
      );
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
        },
      });
      if (current !== session.current) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      current.stream = stream;
      if (save) surface.current?.preference("autoMic", true);
      const audioTrack=stream.getAudioTracks()[0];
      if(!audioTrack)return fail("Mikrofon akışı yok");
      audioTrack.onended = () => {
        if (current !== session.current) return;
        blocked.current = true;
        fail("Mikrofon kapandı");
      };
      if (!(await running)) return fail("Ses başlatılamadı. Yeniden dene.");
      await context.audioWorklet.addModule("/voice.js");
      if (current !== session.current) return;
      clearTimeout(current.timer);
      function connect() {
        if (current !== session.current) return;
        if (document.hidden) return stop();
        let socket;
        try {
          socket = current.socket = new WebSocket(
            (location.protocol === "https:" ? "wss://" : "ws://") +
              location.host +
              "/mic",
          );
        } catch {
          return fail("Mikrofon bağlantısı kurulamadı");
        }
        current.timer = setTimeout(
          () => fail("Mikrofon bağlantısı kurulamadı"),
          8000,
        );
        socket.onclose = () => {
          if (current !== session.current || current.socket !== socket) return;
          clearTimeout(current.timer);
          current.socket = null;
          current.ready = false;
          if (document.hidden || current.retries >= 3)
            return fail("Mac’te BlackHole 2ch bağlantısını kontrol et");
          // Yalnızca soketi yenile. Ses iznini ve iki dakikalık sınırı yenileme.
          setState("waiting");
          current.retry = setTimeout(connect, 300 * 2 ** current.retries++);
        };
        socket.onmessage = (e) => {
          if (
            current !== session.current ||
            current.socket !== socket ||
            e.data !== "ready"
          )
            return;
          clearTimeout(current.timer);
          current.ready = true;
          if (!current.node) attach();
          if (current === session.current) setState("on");
        };
      }
      function attach() {
        try {
          const node = (current.node = new AudioWorkletNode(context, "voice"));
          node.onprocessorerror = () => fail("Mikrofon akışı durdu");
          node.port.onmessage = ({ data }) => {
            const socket = current.socket;
            if (
              current === session.current &&
              current.ready &&
              socket?.readyState === 1 &&
              socket.bufferedAmount < 48000
            )
              if(data instanceof ArrayBuffer)socket.send(data);
          };
          context.createMediaStreamSource(stream).connect(node);
          // Keep the worklet alive without playing the phone microphone back
          // through the iPhone speaker. That local monitor is heard as echo.
          const mute = (current.mute = context.createGain());
          mute.gain.value = 0;
          node.connect(mute);
          mute.connect(context.destination);
          if (auto)
            current.limit = setTimeout(
              () => fail("Otomatik mikrofon süresi doldu"),
              120000,
            );
          if (!auto && !restoring) {
            enabled.current = true;
            saveAudio("mic", true);
          }
        } catch {
          fail("Mikrofon akışı başlatılamadı");
        }
      }
      connect();
    } catch {
      if (current !== session.current) return;
      blocked.current = true;
      fail("Safari’de mikrofon iznini kontrol et");
    }
  }
  return (
    <>
      {ask &&
        createPortal(
          <div className="voiceShade">
            <section
              className="voicePrompt"
              role="dialog"
              aria-modal="true"
              aria-labelledby="voiceTitle"
            >
              <Mic size={26} />
              <h2 id="voiceTitle">Mac için iPhone mikrofonu kullanılsın mı?</h2>
              <p>
                Remote Screen, sesini bu Mac’e canlı gönderir. Kırmızı mikrofon
                simgesinden durdurabilirsin.
              </p>
              <label>
                <input
                  type="checkbox"
                  checked={remember}
                  onChange={(e) => setRemember(e.target.checked)}
                />
                Sonraki dikte dokunuşlarında otomatik aç
              </label>
              <div className="clipActions">
                <button onClick={dismiss}>Şimdi değil</button>
                <button onClick={() => toggle(true, remember)}>
                  Mikrofonu kullan
                </button>
              </div>
            </section>
          </div>,
          document.body,
        )}
      <button
        id="mic"
        onClick={() => toggle()}
        aria-label={
          state === "off" ? "iPhone mikrofonunu aç" : "Mikrofonu kapat"
        }
        aria-pressed={state !== "off"}
      >
        {state === "on" ? <Mic /> : <MicOff />}
        {state === "waiting" ? "…" : ""}
      </button>
      {error && (
        <div className="micError" role="status">
          <button onClick={() => setError("")}>{error} ×</button>
          {enabled.current && (
            <button
              onClick={() => {
                enabled.current = false;
                saveAudio("mic", false);
                stop();
              }}
            >
              Kapalı tut
            </button>
          )}
        </div>
      )}
    </>
  );
}
