// Bir bağlantıda WS→RTC geçişi için sıralı ve kesilebilir bariyer.
// Bariyer beklerken girişleri durdurmayız. Yeni WS girişi eski ACK'yi geçersiz kılar.
export class InputRouteFence {
  private next=0;
  private pending:{id:number;deadline:number}|null=null;
  begin(now:number):number|undefined {
    if(this.pending&&now<=this.pending.deadline)return;
    this.next=this.next%2147483647+1;
    this.pending={id:this.next,deadline:now+750};
    return this.pending.id;
  }
  cancel(){this.pending=null;}
  acknowledge(id:number,now:number):boolean {
    const pending=this.pending;
    if(!pending||id!==pending.id)return false;
    this.pending=null;
    return now<=pending.deadline;
  }
}
export function probeId(value:unknown):value is number {
  return typeof value==="number"&&Number.isInteger(value)&&value>=1&&value<=2147483647;
}
export class InputEcho {
  private next=0;
  private pending:{id:number;at:number}|null=null;
  private sample:{rtt:number;at:number}|null=null;
  begin(now:number):number|undefined {
    if(this.pending&&now-this.pending.at<3000)return;
    this.next=this.next%2147483647+1;
    this.pending={id:this.next,at:now};return this.pending.id;
  }
  receive(data:unknown,now:number):boolean {
    if(typeof data!=="string"||data.length>64)return false;
    let id:unknown;try{id=JSON.parse(data)?.inputPong;}catch{return false;}
    if(!probeId(id)||!this.pending||id!==this.pending.id)return false;
    const delta=now-this.pending.at;this.pending=null;
    if(delta<0||delta>3000)return false;
    this.sample={rtt:delta,at:now};return true;
  }
  value(now:number):number|undefined {
    if(this.sample&&now-this.sample.at<=3500)return this.sample.rtt;
  }
  reset(){this.pending=this.sample=null;}
}
// ICE raporunda yalnız enum değerleri sunulur; IP, aday kimliği ve URL gösterilmez.
function typeLabel(value:unknown):string {return value==="host"||value==="srflx"||value==="prflx"||value==="relay"?value:"—";}
function protocolLabel(value:unknown):string {return value==="udp"||value==="tcp"||value==="tls"?value:"—";}
export function icePath(local:unknown,remote:unknown):string|undefined {
  const describe=(value:unknown)=>{
    if(typeof value!=="object"||value===null)return "—";
    const candidate=value as Record<string,unknown>;
    const type=typeLabel(candidate.candidateType??candidate.type),protocol=protocolLabel(candidate.protocol);
    const relay=type==="relay"?protocolLabel(candidate.relayProtocol):"—";
    return `${type}/${protocol}${relay!=="—"?` (TURN ${relay})`:""}`;
  };
  if(!local||!remote)return;
  return `${describe(local)} ↔ ${describe(remote)}`;
}
export function selectedIcePair(report:RTCStatsReport,transportId?:string):RTCIceCandidatePairStats|undefined {
  const valid=(value:unknown):value is RTCIceCandidatePairStats=>typeof value==="object"&&value!==null&&(value as RTCIceCandidatePairStats).type==="candidate-pair"&&(value as RTCIceCandidatePairStats).state==="succeeded";
  const fromTransport=(transport:RTCTransportStats|undefined)=>{
    if(!transport||transport.type!=="transport"||!transport.selectedCandidatePairId)return;
    const pair:unknown=report.get(transport.selectedCandidatePairId);if(valid(pair))return pair;
  };
  const direct=transportId===undefined?undefined:fromTransport(report.get(transportId));
  if(direct)return direct;
  const selected=new Map<string,RTCIceCandidatePairStats>();
  const nominated:RTCIceCandidatePairStats[]=[];
  report.forEach(value=>{
    if(value.type==="transport"&&(transportId===undefined||value.id===transportId)){
      const pair=fromTransport(value);if(pair)selected.set(pair.id,pair);
    }
    if(valid(value)&&value.nominated&&(transportId===undefined||value.transportId===transportId))nominated.push(value);
  });
  if(selected.size===1)return selected.values().next().value;
  if(selected.size===0&&nominated.length===1)return nominated[0];
}

// ICE measures the video route. DC echoes measure input; WS only measures
// signaling on RTC sessions. Never feed a signaling RTT into video adaptation.
export type RttSource = "ICE" | "DC" | "WS";
export function roundTrip(ice:number|undefined,dc:number|undefined,ws:number|undefined):
  {source:RttSource; ms:number}|undefined {
  const valid=(n:number|undefined):n is number=>n!==undefined && Number.isFinite(n) && n>=0;
  if (valid(ice)) return {source:"ICE",ms:ice};
  if (valid(dc)) return {source:"DC",ms:dc};
  if (valid(ws)) return {source:"WS",ms:ws};
}

// A direct channel can still be slower than the tunnel. Prefer ordered DC
// when the difference is small. Never wait for a measurement to send a key.
export function preferInputChannel(ws:number|undefined, dc:number|undefined):boolean {
  return ws===undefined || dc===undefined || dc<=ws+15;
}
