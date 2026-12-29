import { finite, isRecord } from "./panelTypes.ts";
import { probeId } from "./inputRoute.ts";
import { nativeLatency,serverLatency } from "./latencyTrace.ts";
import type { NativeLatency,ServerLatency } from "./latencyTrace.ts";
import { validFieldRect } from "./fieldKeyboard.ts";
import type { FieldRect } from "./fieldKeyboard.ts";
export interface CaptureStats {capture?:number;encode?:number;drops?:number;seq?:number;time?:number;hw?:boolean;hevc?:boolean;idle?:boolean;focused?:boolean;}
export interface ControlMessage {
  displayPixels?:string; detailFallback?:boolean;
  panelAssets?:[string,string];
  boardPasteSupported?:boolean; boardAck?:number; revision?:number; verified?:boolean;
  pasteAckSupported?:boolean; pasteAck?:number; receipt?:"verified"|"unavailable"|"mismatch";
  editAckSupported?:boolean; editAck?:number; accepted?:boolean; canFinishDelete?:boolean;
  error?:string; permissionPending?:boolean; inputRejected?:boolean; textChanged?:boolean; dictation?:boolean; known?:boolean; initial?:boolean;
  clipboard?:number; available?:boolean; fields?:FieldRect[]; fieldProbe?:number; fieldTap?:number; fieldType?:number; fieldRect?:FieldRect;
  idleFps?:number; ice?:RTCIceServer[]; rtcOnly?:boolean; idleFpsSupported?:boolean; focusSupported?:boolean; fieldProbeSupported?:boolean; inputFenceSupported?:boolean; inputBarrierAck?:number;
  latencyTraceSupported?:boolean; latencyTrace?:NativeLatency; latencyReport?:ServerLatency;
  candidate?:string; answer?:RTCSessionDescriptionInit; rtcCodec?:string; rtcHevcLevel?:number; fallback?:boolean; pong?:number; stats?:CaptureStats;
}
function iceServers(value:unknown):RTCIceServer[]|undefined {
  if(!Array.isArray(value))return;
  const result:RTCIceServer[]=[];
  for(const entry of value){
    if(!isRecord(entry))return;
    const urls=entry.urls;
    if(typeof urls!=="string" && !(Array.isArray(urls)&&urls.every((u:unknown):u is string=>typeof u==="string")))return;
    const server:RTCIceServer={urls};
    if(typeof entry.username==="string")server.username=entry.username;
    if(typeof entry.credential==="string")server.credential=entry.credential;
    result.push(server);
  }
  return result;
}
function captureStats(value:unknown):CaptureStats|undefined {
  if(!isRecord(value))return;
  const result:CaptureStats={};
  for(const key of ["capture","encode","drops","seq","time"] as const){const v=value[key];if(finite(v))result[key]=v;}
  for(const key of ["hw","hevc","idle","focused"] as const){const v=value[key];if(typeof v==="boolean"||v===0||v===1)result[key]=Boolean(v);}
  return result;
}
// Wire verisi yalnız kullanılabilir, tanımlı alanlarıyla panele girer.
export function decodeControlMessage(data:unknown):ControlMessage|null {
  if(typeof data!=="string")return null;
  let value:unknown;try{value=JSON.parse(data);}catch{return null;}
  if(!isRecord(value))return null;
  const result:ControlMessage={};
  if(typeof value.displayPixels==="string" && /^[1-9]\d{0,4}x[1-9]\d{0,4}$/.test(value.displayPixels))
    result.displayPixels=value.displayPixels;
  if(typeof value.detailFallback==="boolean")result.detailFallback=value.detailFallback;
  for(const key of ["error","rtcCodec"] as const){const v=value[key];if(typeof v==="string")result[key]=v;}
  for(const key of ["permissionPending","editAckSupported","inputRejected","textChanged","dictation","known","initial","available","idleFpsSupported","focusSupported","fieldProbeSupported","inputFenceSupported","latencyTraceSupported","rtcOnly","fallback"] as const){const v=value[key];if(typeof v==="boolean")result[key]=v;}
  for(const key of ["clipboard","fieldProbe","fieldTap","fieldType","idleFps","rtcHevcLevel","pong"] as const){const v=value[key];if(finite(v))result[key]=v;}
  if(Array.isArray(value.panelAssets) && value.panelAssets.length===2 &&
      value.panelAssets.every(v=>typeof v==="string" && /^v=[a-f0-9]{64}$/.test(v))){
    result.panelAssets=[value.panelAssets[0],value.panelAssets[1]];
  }
  if(typeof value.pasteAckSupported==="boolean")result.pasteAckSupported=value.pasteAckSupported;
  if(typeof value.boardPasteSupported==="boolean")result.boardPasteSupported=value.boardPasteSupported;
  if(probeId(value.boardAck) && typeof value.verified==="boolean"){
    const revision = value.revision;
    if(typeof revision==="number" && Number.isSafeInteger(revision)){
      result.boardAck=value.boardAck;
      result.revision=revision;
      result.verified=value.verified;
    } else if(!value.verified && revision==null){
      result.boardAck=value.boardAck;
      result.verified=false;
    }
  }
  if(probeId(value.pasteAck) &&
      (value.receipt==="verified" || value.receipt==="unavailable" || value.receipt==="mismatch")){
    result.pasteAck=value.pasteAck;
    result.receipt=value.receipt;
  }
  if(probeId(value.editAck)&&typeof value.accepted==="boolean"){
    result.editAck=value.editAck;
    result.accepted=value.accepted;
    if (!value.accepted && value.canFinishDelete===true) result.canFinishDelete=true;
  }
  if(probeId(value.inputBarrierAck))result.inputBarrierAck=value.inputBarrierAck;
  const native=nativeLatency(value.latencyTrace);if(native)result.latencyTrace=native;
  const server=serverLatency(value.latencyReport);if(server)result.latencyReport=server;
  if(Array.isArray(value.fields))result.fields=value.fields.filter(validFieldRect);
  if(validFieldRect(value.fieldRect))result.fieldRect=value.fieldRect;
  const ice=iceServers(value.ice);if(ice)result.ice=ice;
  if(typeof value.candidate==="string" && value.candidate.startsWith("candidate:") && value.candidate.length<=2048)
    result.candidate=value.candidate;
  if(isRecord(value.answer)&&value.answer.type==="answer"&&typeof value.answer.sdp==="string")result.answer={type:"answer",sdp:value.answer.sdp};
  const stats=captureStats(value.stats);if(stats)result.stats=stats;
  return result;
}
