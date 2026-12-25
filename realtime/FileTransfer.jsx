import React, { useEffect, useRef, useState } from "react";
import { Camera, FileUp, Images, ClipboardPaste, X } from "lucide-react";

const MAX_BYTES = 64 * 1024 * 1024;
function uploadFile(file, signal, progress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/upload");
    xhr.setRequestHeader("Content-Type", "application/octet-stream");
    xhr.setRequestHeader("X-Remote-Intent", "1");
    xhr.setRequestHeader("X-Remote-Filename", encodeURIComponent(file.name));
    xhr.timeout = 185000;
    const abort = () => xhr.abort();
    signal.addEventListener("abort", abort, {once:true});
    xhr.onloadend = () => signal.removeEventListener("abort", abort);
    xhr.upload.onprogress = e => { if (e.lengthComputable) progress(e.loaded / Math.max(1,e.total)); };
    xhr.onload = () => {
      if(xhr.status !== 200) return reject(Error(xhr.status === 413 ? "Dosya 64 MB sınırını aşıyor." : xhr.status === 401 ? "Oturum süresi dolmuş." : "Masaüstüne kaydedilemedi (" + xhr.status + ")."));
      try {resolve(JSON.parse(xhr.responseText));} catch {reject(Error("Aktarım doğrulanamadı."));}
    };
    xhr.onerror = xhr.ontimeout = () => reject(Error("Aktarım tamamlanamadı."));
    xhr.onabort = () => reject(Error("Aktarım iptal edildi."));
    if(signal.aborted) return reject(Error("Aktarım iptal edildi."));
    xhr.send(file);
  });
}
function droppedFiles(data) {
  return Array.from(data?.files || []);
}
export default function FileTransfer({ closeStats }) {
  const [open, show] = useState(false), [busy, setBusy] = useState(false), [status, setStatus] = useState(""), [percent,setPercent] = useState(0);
  const request = useRef(null), file = useRef(null), photos = useRef(null), camera = useRef(null);
  async function sendFiles(files) {
    if(request.current || !files.length) return;
    show(true); closeStats(); setPercent(0);
    if(files.length > 10) return setStatus("Bir seferde en fazla 10 dosya seç.");
    const oversized=files.find(f => f.size>MAX_BYTES);
    if(oversized) return setStatus(oversized.name + ": 64 MB sınırını aşıyor.");
    const abort = request.current = new AbortController();
    setBusy(true);
    const saved=[];
    try {
      for(const [index,f] of files.entries()) {
        setStatus(`${index+1}/${files.length} · ${f.name}`);
        const result=await uploadFile(f,abort.signal,n=>setPercent(Math.round((index+n)/files.length*100)));
        saved.push(result.name);
      }
      setPercent(100); setStatus(`${saved.join(", ")} · Masaüstüne kaydedildi.`);
    } catch(e) {setStatus((saved.length ? `${saved.length} dosya kaydedildi. ` : "")+e.message);}
    finally {if(request.current===abort){request.current=null;setBusy(false);}}
  }
  async function pasteImage() {
    if(request.current) return;
    try {
      const items=await navigator.clipboard.read();
      const images=[];
      for(const item of items) {
        const type=item.types.find(t=>t.startsWith("image/"));
        if(type) {const blob=await item.getType(type);const ext=type.split("/")[1]?.replace(/[^a-z0-9]/gi,"")||"png";images.push(new File([blob],`Ekran-${Date.now()}.${ext}`,{type}));}
      }
      if(images.length) return sendFiles(images);
      setStatus("Panoda fotoğraf bulunamadı. Fotoğraf seç’i kullanabilirsin.");
    } catch {setStatus("Safari panoyu okuyamadı. Fotoğraf seç’i kullanabilirsin.");}
  }
  useEffect(()=>{
    const inStage=e=>e.target instanceof Element && e.target.closest(".stage");
    const over=e=>{if(inStage(e)&&Array.from(e.dataTransfer?.types||[]).includes("Files")){e.preventDefault();e.dataTransfer.dropEffect="copy";}};
    const drop=e=>{if(!e.isTrusted||!inStage(e))return;const files=droppedFiles(e.dataTransfer);if(files.length){e.preventDefault();sendFiles(files);}};
    const paste=e=>{if(!e.isTrusted||!inStage(e))return;const files=droppedFiles(e.clipboardData);if(files.length){e.preventDefault();e.stopPropagation();sendFiles(files);}};
    document.addEventListener("dragover",over);
    document.addEventListener("drop",drop);
    document.addEventListener("paste",paste,true);
    return ()=>{document.removeEventListener("dragover",over);document.removeEventListener("drop",drop);document.removeEventListener("paste",paste,true);request.current?.abort();};
  },[]);
  const selected=e=>{const files=Array.from(e.target.files||[]);e.target.value="";sendFiles(files);};
  return <>
    <button id="fileTransfer" aria-label="Masaüstüne dosya gönder" aria-expanded={open} onClick={()=>{closeStats();show(!open);}}><FileUp size={19}/></button>
    <input hidden ref={file} id="transferFiles" type="file" multiple onChange={selected}/>
    <input hidden ref={photos} id="transferPhotos" type="file" accept="image/*" multiple onChange={selected}/>
    <input hidden ref={camera} id="transferCamera" type="file" accept="image/*" capture="environment" onChange={selected}/>
    {open && <div className="scrim" onClick={()=>{if(!busy)show(false);}}><aside className="settings transferDialog" role="dialog" aria-label="Masaüstüne dosya gönder" onClick={e=>e.stopPropagation()}>
      <div className="metricTitle">Masaüstüne gönder<button disabled={busy} onClick={()=>show(false)} aria-label="Kapat"><X size={19}/></button></div>
      <p>Dosyalar orijinal halleriyle bilgisayarın masaüstüne kaydedilir. En fazla 64 MB / dosya.</p>
      <div className="transferChoices">
        <button disabled={busy} onClick={()=>file.current?.click()}><FileUp size={20}/>Dosya seç</button>
        <button disabled={busy} onClick={()=>photos.current?.click()}><Images size={20}/>Fotoğraf seç</button>
        <button disabled={busy} onClick={()=>camera.current?.click()}><Camera size={20}/>Fotoğraf çek</button>
        <button disabled={busy} onClick={pasteImage}><ClipboardPaste size={20}/>Panodan görsel</button>
      </div>
      {busy && <><progress value={percent} max={100}/><button onClick={()=>request.current?.abort()}>İptal</button></>}
      <p role="status" className="transferStatus">{status}</p>
    </aside></div>}
  </>;
}
