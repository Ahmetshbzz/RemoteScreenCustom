import React, { useEffect, useRef, useState } from "react";
import { Volume2, VolumeX } from "lucide-react";

export default function Speaker({ connected }) {
  const session = useRef(null);
  const [on, setOn] = useState(false);
  const [error, setError] = useState("");

  function stop(message = "") {
    const current = session.current;
    session.current = null;
    current?.socket?.close();
    current?.node?.disconnect();
    current?.context?.close().catch(() => {});
    setOn(false);
    setError(message);
  }

  async function start() {
    if (session.current || !connected) return;
    const current = {};
    session.current = current;
    setError("");
    try {
      const context = (current.context = new AudioContext({
        latencyHint: "interactive",
      }));
      const unlock = () => context.resume().catch(() => {});
      unlock();
      const resume = () => unlock();
      current.resume = resume;
      window.addEventListener("pointerdown", resume);
      await context.audioWorklet.addModule("/listen.js");
      if (session.current !== current) return;
      const node = (current.node = new AudioWorkletNode(context, "listen"));
      node.connect(context.destination);
      const socket = (current.socket = new WebSocket(
        (location.protocol === "https:" ? "wss://" : "ws://") +
          location.host +
          "/audio",
      ));
      socket.binaryType = "arraybuffer";
      socket.onmessage = (event) => {
        if (session.current !== current) return;
        if (typeof event.data === "string") {
          if (event.data === "ready") setOn(true);
          return;
        }
        if (context.state !== "running") unlock();
        node.port.postMessage(event.data, [event.data]);
      };
      socket.onclose = () => {
        if (session.current === current)
          stop("Mac sesi iPhone’a gelmedi. Sesi yeniden aç.");
      };
    } catch {
      if (session.current === current)
        stop("Mac sesi başlatılamadı. Sesi yeniden aç.");
    }
  }

  useEffect(() => {
    if (!connected) {
      stop();
      return;
    }
    start();
    const hide = () => {
      if (document.hidden) stop();
    };
    const show = () => {
      if (!document.hidden && connected) start();
    };
    document.addEventListener("visibilitychange", hide);
    window.addEventListener("pageshow", show);
    window.addEventListener("remote-disconnect", stop);
    return () => {
      document.removeEventListener("visibilitychange", hide);
      window.removeEventListener("pageshow", show);
      window.removeEventListener("remote-disconnect", stop);
      const resume = session.current?.resume;
      if (resume) window.removeEventListener("pointerdown", resume);
      stop();
    };
  }, [connected]);

  if (!connected) return null;
  return (
    <>
      <button
        id="speaker"
        aria-label={on ? "Mac sesini kapat" : "Mac sesini aç"}
        aria-pressed={on}
        onClick={() => (session.current ? stop() : start())}
      >
        {on ? <Volume2 /> : <VolumeX />}
      </button>
      {error && (
        <button className="micError" onClick={() => setError("")}>
          {error} ×
        </button>
      )}
    </>
  );
}
