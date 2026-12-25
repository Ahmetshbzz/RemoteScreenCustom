interface HTMLVideoElement {
  webkitPresentationMode?: "inline"|"picture-in-picture"|"fullscreen";
  webkitSetPresentationMode?(mode: "inline"|"picture-in-picture"|"fullscreen"): void;
  webkitSupportsPresentationMode?(mode: "inline"|"picture-in-picture"|"fullscreen"): boolean;
  autoPictureInPicture?: boolean;
}
interface Window {
  webkitAudioContext?: typeof AudioContext;
}
interface GlobalEventHandlersEventMap {
  gesturestart: Event & {scale?:number;clientX?:number;clientY?:number};
  gesturechange: Event & {scale?:number;clientX?:number;clientY?:number};
  gestureend: Event & {scale?:number;clientX?:number;clientY?:number};
}

interface WindowEventMap {
  "clipboard-change": CustomEvent<{clipboard:number;available:boolean}>;
  "mic-request": CustomEvent<number>;
  "mic-tap": CustomEvent<number>;
  "dictation": CustomEvent<{active:boolean;recent:boolean}>;
}
