import type { RttSource } from "./inputRoute.ts";
import type { InputCommand } from "./desktop.ts";
export type Timer = ReturnType<typeof setTimeout>;
export type Cursor = {clientX:number;clientY:number};
export type Metrics = {status:string; presented?:boolean; summary?:{fps:string; mbps:string; rtt:string; source?:RttSource|undefined; idle?:boolean|undefined}; codecNote?:string|undefined; history?: number[]|undefined; idleFpsSupported?:boolean|undefined; codec?:string|undefined; resolution?:string|undefined; rows?:string[][]|undefined};
export type Report = (data:Metrics)=>void;
export type Failure = (reason:string, temporary?: boolean)=>void;
export type Disposer = ((preserveView?:boolean)=>void)&{suspend?:()=>boolean;wake?:()=>boolean};
export interface Connection {close:()=>void;input:(message:InputCommand)=>boolean|void;suspend:()=>boolean;wake:()=>boolean;traceKeyboard:(event:string)=>void;traceScroll:(event:string)=>void;
  checkReceipt:(type:"paste"|"board"|"edit",id:number)=>void;
}
export interface Surface {open:(report:Report,fail:Failure,hideMetrics:()=>void)=>Disposer;prefs:Preferences;preference:(key:string,value:unknown,save?:boolean)=>void;forgetView:()=>void;typeText:(text:string)=>unknown;}
export interface Preferences {horizontal:string;vertical:string;gestureVersion:number;speed:number;natural:boolean;autoMic:boolean;}
export const finite=(v:unknown):v is number=>typeof v==="number"&&Number.isFinite(v);
export const isRecord=(v:unknown):v is Record<string,unknown>=>typeof v==="object"&&v!==null&&!Array.isArray(v);
export const messageOf=(e:unknown)=>e instanceof Error?e.message:String(e);
export type PanelScreen = HTMLDivElement & {naturalWidth:number;naturalHeight:number};
export interface PanelElements {screen:PanelScreen;canvas:HTMLCanvasElement;player:HTMLVideoElement;text:HTMLTextAreaElement;codec:HTMLSelectElement;quality:HTMLSelectElement;idleFps:HTMLSelectElement;[id:string]: HTMLElement;}
