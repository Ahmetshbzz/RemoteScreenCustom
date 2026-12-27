import React, { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { PictureInPicture2 } from "lucide-react";

function active(video:HTMLVideoElement) {
  return document.pictureInPictureElement===video || video.webkitPresentationMode==="picture-in-picture";
}
function supported(video:HTMLVideoElement) {
  if (!video.srcObject || video.hidden || video.readyState<2 || !video.videoWidth) return false;
  if (document.pictureInPictureEnabled && typeof video.requestPictureInPicture==="function") return true;
  try {
    return !!video.webkitSetPresentationMode && !!video.webkitSupportsPresentationMode?.("picture-in-picture");
  } catch { return false; }
}

// Only the actual Mac stream may leave the page. Do not start another
// receiver, capture the microphone, or keep an unconfirmed window alive.
function enter(video:HTMLVideoElement) {
  if (document.pictureInPictureEnabled && typeof video.requestPictureInPicture==="function")
    return video.requestPictureInPicture();
  video.webkitSetPresentationMode?.("picture-in-picture");
}

function automaticPicture(video:HTMLVideoElement) {
  const screen=document.getElementById("screen");
  const session=navigator.mediaSession;
  const action="enterpictureinpicture" as MediaSessionAction;
  let registered=false, requested=false, interacted=false, ready=false;
  function request() {
    if (requested || !ready || active(video) || !supported(video) || video.paused ||
        document.body.classList.contains("desktop")) return;
    requested=true;
    // A browser can deny even an eligible request. The normal background
    // suspension stays armed until the browser actually confirms PiP.
    try { enter(video)?.catch(()=>{}); } catch { /* Keep manual PiP available. */ }
  }
  function live() {
    ready=true;
    if (!registered && session && navigator.maxTouchPoints>0 && supported(video)) {
      try {
        session.setActionHandler(action,request);
        registered=true;
      } catch { /* Safari may expose Media Session without this action. */ }
    }
  }
  function contact(event:PointerEvent) {
    if (event.isTrusted && event.pointerType==="touch" && ready) interacted=true;
  }
  function visibility() {
    if (!document.hidden) {
      requested=false;
      return;
    }
    // Some engines retain transient activation across a quick app switch.
    // Invoke synchronously, never on blur, a timer, or a navigation.
    if (!registered && interacted && navigator.userActivation?.isActive) request();
    interacted=false;
  }
  function reset() {
    ready=requested=interacted=false;
    if (registered) {
      try { session.setActionHandler(action,null); } catch {}
      registered=false;
    }
  }
  window.addEventListener("remote-ready",live);
  window.addEventListener("remote-disconnect",reset);
  window.addEventListener("pagehide",reset);
  screen?.addEventListener("pointerup",contact);
  document.addEventListener("visibilitychange",visibility);
  return ()=>{
    reset();
    window.removeEventListener("remote-ready",live);
    window.removeEventListener("remote-disconnect",reset);
    window.removeEventListener("pagehide",reset);
    screen?.removeEventListener("pointerup",contact);
    document.removeEventListener("visibilitychange",visibility);
  };
}

// Only a real, playing remote video is eligible. No second canvas stream.
export function PictureButton({close}:{close:()=>void}) {
  const [available,setAvailable]=useState(false);
  const [open,setOpen]=useState(false);
  const [error,setError]=useState(false);
  useEffect(()=>{
    const video=document.getElementById("player") as HTMLVideoElement;
    const dispose=automaticPicture(video);
    const sync=()=>{
      setAvailable(supported(video));
      setOpen(active(video));
      setError(false);
    };
    const reset=()=>{setAvailable(false);setOpen(false);setError(false);};
    const events=["playing","loadeddata","resize","enterpictureinpicture","leavepictureinpicture","webkitpresentationmodechanged"];
    for(const event of events)video.addEventListener(event,sync);
    window.addEventListener("remote-ready",sync);
    window.addEventListener("remote-disconnect",reset);
    sync();
    return ()=>{
      dispose();
      for(const event of events)video.removeEventListener(event,sync);
      window.removeEventListener("remote-ready",sync);
      window.removeEventListener("remote-disconnect",reset);
    };
  },[]);
  if (!available) return null;
  async function toggle() {
    const video=document.getElementById("player") as HTMLVideoElement;
    if (!supported(video)) {setAvailable(false);return;}
    try {
      // Invoke inside the trusted click, before any await consumes activation.
      if (document.pictureInPictureElement===video) await document.exitPictureInPicture();
      else if (active(video)) video.webkitSetPresentationMode?.("inline");
      else await enter(video);
      close();
    } catch (cause) {
      if (cause instanceof DOMException && cause.name==="NotSupportedError") setAvailable(false);
      else setError(true);
    }
  }
  const header=document.getElementById("panelHeader");
  return <>
    {header && createPortal(<button type="button" id="pictureQuick" aria-pressed={open}
      aria-label={open?"Panele dön":"Küçük pencerede izle"} title="Resim içinde resim" onClick={toggle}>
      <PictureInPicture2 size={20}/>
    </button>,header)}
    <button type="button" id="pictureMode" aria-pressed={open} onClick={toggle}>
      <PictureInPicture2 size={18}/>{open?"Panele dön":"Resim içinde resim"}
    </button>
    {error && <span role="status" className="pictureError">Tarayıcı küçük pencereyi açamadı.</span>}
  </>;
}
