// Kullanıcının elle başlattığı tek ölçüm; içerik, koordinat veya ağ adresi saklamaz.
import {finite,isRecord} from "./panelTypes.ts";
import {probeId} from "./inputRoute.ts";
export type TraceStage="posted"|"capture"|"submitted"|"encoded"|"timeout";
export type NativeLatency={id:number;stage:TraceStage;elapsedMs:number;pts?:number;sourceMs?:number;callbackMs?:number;workStartMs?:number;motionMs?:number;writtenMs?:number};
export type RtpLatency={rtpTimestamp:number;pts:number;inputToReadMs:number;readToRtpMs:number;rtpWriteMs:number;captureAgeMs:number;encodeMs:number;skipped:number;};
export type ServerLatency={id:number;route:"rtc"|"ws";inputQueueMs:number;pipeWriteMs:number;frame?:RtpLatency;};
export type FrameLatencyMetadata={rtpTimestamp?:number;receiveTime?:number;captureTime?:number;presentationTime?:number;processingDuration?:number};
type BrowserLatency={totalMs:number;rtpTimestamp?:number;receiveToDisplayMs?:number;decodeMs?:number;presentWaitMs?:number;captureToReceiveMs?:number};
export type LatencyResult={id:number;browser?:BrowserLatency;server?:ServerLatency;native:Partial<Record<TraceStage,NativeLatency>>};
function ms(value:unknown,limit=4000):value is number{return finite(value)&&value>=0&&value<=limit;}
function u32(value:unknown):value is number{return typeof value==="number"&&Number.isInteger(value)&&value>=0&&value<=0xffffffff;}
export function nativeLatency(value:unknown):NativeLatency|undefined {
 if(!isRecord(value)||!probeId(value.id)||!ms(value.elapsedMs,2000))return;
 const stage=value.stage;
 if(stage!=="posted"&&stage!=="capture"&&stage!=="submitted"&&stage!=="encoded"&&stage!=="timeout")return;
 const result:NativeLatency={id:value.id,stage,elapsedMs:value.elapsedMs};
 if(stage==="encoded"&&u32(value.pts))result.pts=value.pts;
 if(stage==="capture"){
  for(const key of ["sourceMs","callbackMs","workStartMs","motionMs"] as const){const v=value[key];if(ms(v,2000))result[key]=v;}
 }
 if(stage==="encoded"&&ms(value.writtenMs,2000))result.writtenMs=value.writtenMs;
 return result;
}
export function serverLatency(value:unknown):ServerLatency|undefined {
 if(!isRecord(value)||!probeId(value.id)||(value.route!=="rtc"&&value.route!=="ws")||!ms(value.inputQueueMs)||!ms(value.pipeWriteMs))return;
 const result:ServerLatency={id:value.id,route:value.route,inputQueueMs:value.inputQueueMs,pipeWriteMs:value.pipeWriteMs};
 const f=value.frame;
 if(isRecord(f)&&u32(f.rtpTimestamp)&&u32(f.pts)&&ms(f.inputToReadMs)&&ms(f.readToRtpMs)&&ms(f.rtpWriteMs)&&ms(f.captureAgeMs)&&ms(f.encodeMs)&&u32(f.skipped)){
  result.frame={rtpTimestamp:f.rtpTimestamp,pts:f.pts,inputToReadMs:f.inputToReadMs,readToRtpMs:f.readToRtpMs,rtpWriteMs:f.rtpWriteMs,captureAgeMs:f.captureAgeMs,encodeMs:f.encodeMs,skipped:f.skipped};
 }
 return result;
}
export class LatencyTrace {
 private next=0;
 private start=0;
 private result:LatencyResult|null=null;
 begin(now:number):number {
  this.next=this.next%2147483647+1;
  this.start=now;this.result={id:this.next,native:{}};return this.next;
 }
 clear(){this.result=null;}
 acceptNative(value:NativeLatency,now:number){
  if(this.result?.id===value.id&&now-this.start<=4500&&!this.result.native[value.stage])this.result.native[value.stage]=value;
 }
 acceptServer(value:ServerLatency,now:number){
  if(this.result?.id!==value.id||now-this.start>4500)return;
  const {frame,...rest}=value;
  this.result.server={...rest,...(frame&&this.result.browser?.rtpTimestamp===frame.rtpTimestamp?{frame}:{})};
 }
 complete(display:number,meta?:FrameLatencyMetadata):{id:number;rtpTimestamp?:number}|undefined {
  if(!this.result||this.result.browser||!ms(display-this.start,2500))return;
  const browser:BrowserLatency={totalMs:display-this.start};
  if(u32(meta?.rtpTimestamp))browser.rtpTimestamp=meta.rtpTimestamp;
  if(finite(meta?.receiveTime)&&ms(display-meta.receiveTime))browser.receiveToDisplayMs=display-meta.receiveTime;
  if(ms(meta?.processingDuration,4))browser.decodeMs=meta.processingDuration*1000;
  if(finite(meta?.presentationTime)&&ms(display-meta.presentationTime))browser.presentWaitMs=display-meta.presentationTime;
  if(finite(meta?.captureTime)&&finite(meta?.receiveTime)&&ms(meta.receiveTime-meta.captureTime))browser.captureToReceiveMs=meta.receiveTime-meta.captureTime;
  this.result.browser=browser;
  return {id:this.result.id,...(browser.rtpTimestamp===undefined?{}:{rtpTimestamp:browser.rtpTimestamp})};
 }
 snapshot():LatencyResult|null {return this.result;}
 rows():string[][] {
  const r=this.result;if(!r)return [];
  const fmt=(v:number|undefined)=>v===undefined?"—":v.toFixed(1);
  const rows:string[][]=[];
  if(r.server)rows.push(["Ölçüm rota / giriş kuyruğu / pipe",`${r.server.route.toUpperCase()} · ${fmt(r.server.inputQueueMs)} / ${fmt(r.server.pipeWriteMs)} ms`]);
  const n=r.native;
  if(Object.keys(n).length)rows.push(["Native post / ilk yakalama / submit / encode",`${fmt(n.posted?.elapsedMs)} / ${fmt(n.capture?.elapsedMs)} / ${fmt(n.submitted?.elapsedMs)} / ${fmt(n.encoded?.elapsedMs)} ms`]);
  if(n.capture?.sourceMs!==undefined||n.encoded?.writtenMs!==undefined)rows.push(["Native kaynak / çıktı yazıldı",`${fmt(n.capture?.sourceMs)} / ${fmt(n.encoded?.writtenMs)} ms`]);
  const c=n.capture;
  const difference=(a:number|undefined,b:number|undefined)=>a!==undefined&&b!==undefined&&a>=b?a-b:undefined;
  if(c&&(c.callbackMs!==undefined||c.workStartMs!==undefined||c.motionMs!==undefined)){
   rows.push(["SCK kaynak → callback / callback → worker",`${fmt(difference(c.callbackMs,c.sourceMs))} / ${fmt(difference(c.workStartMs,c.callbackMs))} ms`]);
   rows.push(["Native worker → gözlem / hareket kontrolü",`${fmt(difference(c.elapsedMs,c.workStartMs))} / ${fmt(c.motionMs)} ms`]);
  }
  const f=r.server?.frame;
  if(f){rows.push(["RTP eşleşen kare: giriş → Rust okuma",`${fmt(f.inputToReadMs)} ms`]);rows.push(["RTP okuma → paketleme / yazma",`${fmt(f.readToRtpMs)} / ${fmt(f.rtpWriteMs)} ms`]);rows.push(["RTP kare yakalama / kodlama",`${fmt(f.captureAgeMs)} / ${fmt(f.encodeMs)} ms`]);rows.push(["RTP atlanan kare (oturum)",String(f.skipped)]);}
  if(r.browser){const b=r.browser;rows.push(["Tarayıcı alım → sunum / çözme",`${fmt(b.receiveToDisplayMs)} / ${fmt(b.decodeMs)} ms`]);rows.push(["Tarayıcı sunum bekleme / kaynak → alım (tahmini)",`${fmt(b.presentWaitMs)} / ${fmt(b.captureToReceiveMs)} ms`]);}
  return rows;
 }
}
