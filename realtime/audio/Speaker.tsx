interface SpeakerSession {context?:AudioContext;node?:AudioWorkletNode;socket?:WebSocket;resume?:(event:Event|null,force?:boolean)=>void;}
import React, { useEffect, useRef, useState } from "react";
import { audioEnabled, saveAudio } from "./preferences.ts";
import { Volume2, VolumeX } from "lucide-react";
import { speakerPower } from "./speakerPower.ts";

export default function Speaker({ connected }: {connected:boolean}) {
  const session = useRef<SpeakerSession|null>(null);
  const muted = useRef(!audioEnabled("speaker", true));
  const [on, setOn] = useState(false);
  const [error, setError] = useState("");

  function stop(message = "") {
    const current = session.current;
    session.current = null;
    if (current?.resume)
      window.removeEventListener("pointerdown", current.resume);
    current?.socket?.close();
    current?.node?.disconnect();
    current?.context?.close().catch(() => {});
    setOn(false);
    setError(typeof message === "string" ? message : "");
  }

  async function start() {
    if (session.current || !connected) return;
    const current:SpeakerSession = {};
    session.current = current;
    setError("");
    try {
      const context = (current.context = new AudioContext({
        latencyHint: "interactive",
      }));
      const power = speakerPower(context, {
        postMessage: (data,transfer) => {if(transfer)current.node?.port.postMessage(data,transfer);else current.node?.port.postMessage(data);},
      }, () => session.current === current);
      power.resume();
      current.resume = power.resume;
      window.addEventListener("pointerdown", power.resume);
      await context.audioWorklet.addModule("/listen.js");
      if (session.current !== current) return;
      const node = (current.node = new AudioWorkletNode(context, "listen"));
      node.port.onmessage = ({ data }) => power.drained(data);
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
          else if (event.data === "quiet") power.silence();
          return;
        }
        if(event.data instanceof ArrayBuffer)power.packet(event.data);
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
    // DOM listeners receive an Event. Never pass it to stop(message):
    // rendering the Event as a React child unmounts the entire panel.
    const disconnect = () => stop();
    const hide = () => {
      if (document.hidden) disconnect();
    };
    const ready = () => {
      if (!document.hidden && !muted.current) start();
    };
    document.addEventListener("visibilitychange", hide);
    window.addEventListener("pagehide", disconnect);
    window.addEventListener("remote-ready", ready);
    window.addEventListener("remote-disconnect", disconnect);
    return () => {
      document.removeEventListener("visibilitychange", hide);
      window.removeEventListener("pagehide", disconnect);
      window.removeEventListener("remote-ready", ready);
      window.removeEventListener("remote-disconnect", disconnect);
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
        onClick={() => {
          muted.current = Boolean(session.current);
          saveAudio("speaker", !muted.current);
          if (muted.current) stop();
          else start();
        }}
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
