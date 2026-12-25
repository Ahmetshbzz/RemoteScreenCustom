import { isRecord, messageOf } from "./panelTypes.ts";
import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { FileUp, X, CircleCheck, CircleAlert } from "lucide-react";

const MAX_BYTES = 64 * 1024 * 1024;
function uploadFile(file:File, signal:AbortSignal, progress:(value:number)=>void):Promise<{name:string}> {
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
      try {const result:unknown=JSON.parse(xhr.responseText);if(!isRecord(result)||typeof result.name!=="string")throw Error();resolve({name:result.name});} catch {reject(Error("Aktarım doğrulanamadı."));}
    };
    xhr.onerror = xhr.ontimeout = () => reject(Error("Aktarım tamamlanamadı."));
    xhr.onabort = () => reject(Error("Aktarım iptal edildi."));
    if(signal.aborted) return reject(Error("Aktarım iptal edildi."));
    xhr.send(file);
  });
}
function droppedFiles(data:DataTransfer|null|undefined) {
  return Array.from(data?.files || []);
}
export default function FileTransfer({ closeStats }: {closeStats:()=>void}) {
  const [busy, setBusy] = useState(false), [status, setStatus] = useState(""), [percent,setPercent] = useState(0), [kind,setKind] = useState("success");
  const request = useRef<AbortController|null>(null), file = useRef<HTMLInputElement|null>(null);
  async function sendFiles(files:File[]) {
    if(request.current || !files.length) return;
    closeStats(); setPercent(0);
    if(files.length > 10) {setKind("error");return setStatus("Bir seferde en fazla 10 dosya seç.");}
    const oversized=files.find(f => f.size>MAX_BYTES);
    if(oversized) {setKind("error");return setStatus(oversized.name + ": 64 MB sınırını aşıyor.");}
    const abort = request.current = new AbortController();
    setKind("progress");setBusy(true);
    const saved=[];
    try {
      for(const [index,f] of files.entries()) {
        setStatus(`${index+1}/${files.length} · ${f.name}`);
        const result=await uploadFile(f,abort.signal,n=>setPercent(Math.round((index+n)/files.length*100)));
        saved.push(result.name);
      }
      setPercent(100); setKind("success");setStatus(saved.join(", "));
    } catch(e) {setKind("error");setStatus((saved.length ? `${saved.length} dosya kaydedildi. ` : "")+messageOf(e));}
    finally {if(request.current===abort){request.current=null;setBusy(false);}}
  }
  useEffect(()=>{
    const inStage=(e:Event)=>e.target instanceof Element && e.target.closest(".stage");
    const over=(e:DragEvent)=>{if(inStage(e)&&Array.from(e.dataTransfer?.types||[]).includes("Files")){e.preventDefault();if(e.dataTransfer)e.dataTransfer.dropEffect="copy";}};
    const drop=(e:DragEvent)=>{if(!e.isTrusted||!inStage(e))return;const files=droppedFiles(e.dataTransfer);if(files.length){e.preventDefault();sendFiles(files);}};
    const paste=(e:ClipboardEvent)=>{if(!e.isTrusted||!inStage(e))return;const files=droppedFiles(e.clipboardData);if(files.length){e.preventDefault();e.stopPropagation();sendFiles(files);}};
    document.addEventListener("dragover",over);
    document.addEventListener("drop",drop);
    document.addEventListener("paste",paste,true);
    return ()=>{document.removeEventListener("dragover",over);document.removeEventListener("drop",drop);document.removeEventListener("paste",paste,true);request.current?.abort();};
  },[]);
  const selected=(e:React.ChangeEvent<HTMLInputElement>)=>{const files=Array.from(e.target.files||[]);e.target.value="";sendFiles(files);};
  // iOS kendi dosya/fotoğraf/kamera menüsünü doğrudan açar. Asenkron işlem
  // başlamadan önce, kullanıcının aynı tıklamasında yerel seçici tetiklenir.
  const choose=()=>{if(!request.current){closeStats();file.current?.click();}};
  useEffect(()=>{
    if(busy || !status) return;
    const timer=setTimeout(()=>setStatus(""),kind === "success" ? 4000 : 8000);
    return ()=>clearTimeout(timer);
  },[busy,status,kind]);
  const notice=document.getElementById("transferNotice");
  return <>
    <button id="fileTransfer" disabled={busy} aria-label="Masaüstüne dosya gönder" onClick={choose}><FileUp size={19}/></button>
    <input hidden ref={file} id="transferFiles" type="file" multiple onChange={selected}/>
    {notice && status && createPortal(<div className={"transferNotice" + (busy ? "" : " transferToast " + kind)}>
      {!busy && <span className="transferToastIcon" aria-hidden="true">{kind === "success" ? <CircleCheck size={23}/> : <CircleAlert size={23}/>}</span>}
      <div role="status" className="transferStatus">
        {!busy && <strong>{kind === "success" ? "Masaüstüne kaydedildi" : "Aktarım tamamlanamadı"}</strong>}
        <span>{status}</span>
        {busy && <><progress aria-label="Dosya aktarımı" value={percent} max={100}/>
          {percent===100 && <span>Mac kaydı bekleniyor. İzin penceresi açıksa ekrandan onaylayabilirsin.</span>}</>}
      </div>
      <button onClick={()=>busy?request.current?.abort():setStatus("")} aria-label={busy?"Aktarımı iptal et":"Bildirimi kapat"}>
        {busy?"İptal":<X size={15}/>}
      </button>
    </div>,notice)}
  </>;
}
