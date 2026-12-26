import React, { useEffect, useState } from "react";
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

// Only a real, playing remote video is eligible. No second canvas stream.
export function PictureButton({close}:{close:()=>void}) {
  const [available,setAvailable]=useState(false);
  const [open,setOpen]=useState(false);
  const [error,setError]=useState(false);
  useEffect(()=>{
    const video=document.getElementById("player") as HTMLVideoElement;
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
      else if (document.pictureInPictureEnabled && typeof video.requestPictureInPicture==="function")
        await video.requestPictureInPicture();
      else video.webkitSetPresentationMode?.("picture-in-picture");
      close();
    } catch (cause) {
      if (cause instanceof DOMException && cause.name==="NotSupportedError") setAvailable(false);
      else setError(true);
    }
  }
  return <>
    <button type="button" id="pictureMode" aria-pressed={open} onClick={toggle}>
      <PictureInPicture2 size={18}/>{open?"Panele dön":"Resim içinde resim"}
    </button>
    {error && <span role="status" className="pictureError">Tarayıcı küçük pencereyi açamadı.</span>}
  </>;
}
