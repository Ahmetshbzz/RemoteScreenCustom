import React, { useState, useRef, useEffect } from "react";
import { audioEnabled, saveAudio } from "./preferences.js";
import { Mic, MicOff } from "lucide-react";

import { createPortal } from "react-dom";
export default function Microphone({ surface }) {
  const [ask, setAsk] = useState(false);
  const [remember, setRemember] = useState(true);

  const lastDecision = useRef(-Infinity);
  useEffect(() => {
    if (!ask) return;
    const id = setTimeout(() => setAsk(false), 25000);
    return () => clearTimeout(id);
  }, [ask]);
  const session = useRef(null);
  const retries = useRef(0);
  const enabled = useRef(audioEnabled("mic", false));
  const [state, setState] = useState("off"),
    [error, setError] = useState("");
  function stop(message = "") {
    setAsk(false);
    const current = session.current;
    if (current) lastDecision.current = performance.now();
    session.current = null;
    current?.stream?.getTracks().forEach((t) => t.stop());
    current?.socket?.close();
    current?.node?.disconnect();
    current?.mute?.disconnect();
    current?.context?.close().catch(() => {});
    clearTimeout(current?.timer);
    clearTimeout(current?.limit);
    setState("off");
    setError(message);
  }
  useEffect(() => {
    let generation = 0;
    const hide = () => {
      if (document.hidden) end();
    };
    const end = () => {
      generation++;
      stop();
    };
    const restore = async () => {
      if (!enabled.current || document.hidden || session.current) return;
      const id = ++generation;
      // A saved preference cannot grant access. Do not generate prompts on
      // reconnect if Safari needs a user gesture or a new permission.
      let permission;
      try {
        permission = await navigator.permissions.query({ name: "microphone" });
      } catch {}
      if (id !== generation || !enabled.current || document.hidden || session.current) return;
      if (permission?.state === "denied") {
        setError("Mikrofonu sürdürmek için mikrofon simgesine dokun.");
        return;
      }
      toggle(false, false, true);
    };
    const stopAutomatic = () => {
      if (session.current?.auto) stop();
    };
    function micTap({ detail }) {
      if (document.hidden) return;
      if (detail === 4 || session.current?.auto) return stopAutomatic();
      if (detail === 3 && !session.current) toggle(true);
    }
    function prompt({ detail }) {
      if (document.hidden) return;
      if (detail === 4) {
        setAsk(false);
        stopAutomatic();
        return;
      }
      if (!session.current) setAsk(true);
    }
    function dictation({ detail }) {
      if (document.hidden) return;

      if (!detail.active) {
        setAsk(false);
        stopAutomatic();
        return;
      }
      if (session.current || performance.now() - lastDecision.current < 1800)
        return;
      if (detail.recent && surface.current.prefs.autoMic) toggle(true);
      else setAsk(true);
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
      generation++;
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
    const current = { auto };
    session.current = current;
    setError("");
    setState("waiting");
    const fail = (msg) => {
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
      if (save) surface.current.preference("autoMic", true);
      stream.getAudioTracks()[0].onended = () => {
        if (current !== session.current) return;
        const auto = current.auto;
        stop();
        if (!document.hidden && (enabled.current || auto)) {
          setTimeout(() => {
            if (!session.current && !document.hidden) toggle(auto, false, true);
          }, 400);
          return;
        }
        setError("Mikrofon kapandı");
      };
      if (!(await running)) return fail("Ses başlatılamadı. Yeniden dene.");
      await context.audioWorklet.addModule("/voice.js");
      if (current !== session.current) return;
      const socket = (current.socket = new WebSocket(
        (location.protocol === "https:" ? "wss://" : "ws://") +
          location.host +
          "/mic",
      ));
      clearTimeout(current.timer);
      current.timer = setTimeout(
        () => fail("Mikrofon bağlantısı kurulamadı"),
        8000,
      );
      socket.onclose = () => {
        if (current !== session.current) return;
        const auto = current.auto;
        stop();
        if (!document.hidden && retries.current < 3 && (enabled.current || auto)) {
          retries.current += 1;
          setTimeout(() => {
            if (!session.current && !document.hidden) toggle(auto, false, true);
          }, 500);
          return;
        }
        retries.current = 0;
        setError("Mac’te BlackHole 2ch bağlantısını kontrol et");
      };
      socket.onmessage = (e) => {
        if (current !== session.current || e.data !== "ready" || current.node)
          return;
        clearTimeout(current.timer);
        try {
          const node = (current.node = new AudioWorkletNode(context, "voice"));
          node.onprocessorerror = () => fail("Mikrofon akışı durdu");
          node.port.onmessage = ({ data }) => {
            if (socket.readyState === 1 && socket.bufferedAmount < 48000)
              socket.send(data);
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
          retries.current = 0;
          setState("on");
        } catch {
          fail("Mikrofon akışı başlatılamadı");
        }
      };
    } catch {
      if (current !== session.current) return;
      fail("Safari’de mikrofon iznini kontrol et");
      if (auto && !document.hidden) setAsk(true);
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
                <button
                  onClick={() => {
                    lastDecision.current = performance.now();
                    setAsk(false);
                  }}
                >
                  Şimdi değil
                </button>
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
            <button onClick={() => {
              enabled.current = false;
              saveAudio("mic", false);
              stop();
            }}>Kapalı tut</button>
          )}
        </div>
      )}
    </>
  );
}
