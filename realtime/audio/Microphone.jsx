import React, { useState, useRef, useEffect } from "react";
import { Mic, MicOff } from "lucide-react";

export default function Microphone() {
  const session = useRef(null);
  const [state, setState] = useState("off"),
    [error, setError] = useState("");
  function stop(message = "") {
    const current = session.current;
    session.current = null;
    current?.stream?.getTracks().forEach((t) => t.stop());
    current?.socket?.close();
    current?.node?.disconnect();
    current?.context?.close().catch(() => {});
    clearTimeout(current?.timer);
    clearTimeout(current?.limit);
    setState("off");
    setError(message);
  }
  useEffect(() => {
    const hide = () => {
      if (document.hidden) stop();
    };
    const end = () => stop();
    const stopAutomatic = () => {
      if (session.current?.auto) stop();
    };
    function micTap({ detail }) {
      if (document.hidden) return;
      if (detail === 4 || session.current?.auto) return stopAutomatic();
      if (detail === 3 && !session.current) toggle(true);
    }
    window.addEventListener("mic-tap", micTap);
    window.addEventListener("auto-mic-off", stopAutomatic);
    document.addEventListener("visibilitychange", hide);
    window.addEventListener("pagehide", end);
    window.addEventListener("remote-disconnect", end);
    return () => {
      document.removeEventListener("visibilitychange", hide);
      window.removeEventListener("mic-tap", micTap);
      window.removeEventListener("auto-mic-off", stopAutomatic);
      window.removeEventListener("pagehide", end);
      window.removeEventListener("remote-disconnect", end);
      stop();
    };
  }, []);
  async function toggle(auto = false) {
    if (session.current) return stop();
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
      stream.getAudioTracks()[0].onended = () => fail("Mikrofon kapandı");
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
      socket.onclose = () =>
        fail("Mac’te BlackHole 2ch bağlantısını kontrol et");
      socket.onmessage = (e) => {
        if (current !== session.current || e.data !== "ready" || current.node)
          return;
        clearTimeout(current.timer);
        try {
          const node = (current.node = new AudioWorkletNode(context, "voice"));
          node.onprocessorerror = () => fail("Mikrofon akışı durdu");
          node.port.onmessage = ({ data }) => {
            if (socket.readyState === 1 && socket.bufferedAmount < 4800)
              socket.send(data);
          };
          context.createMediaStreamSource(stream).connect(node);
          node.connect(context.destination);
          if (auto)
            current.limit = setTimeout(
              () => fail("Otomatik mikrofon süresi doldu"),
              120000,
            );
          setState("on");
        } catch {
          fail("Mikrofon akışı başlatılamadı");
        }
      };
    } catch {
      fail("Safari’de mikrofon iznini kontrol et");
    }
  }
  return (
    <>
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
        <button className="micError" onClick={() => setError("")}>
          {error} ×
        </button>
      )}
    </>
  );
}
