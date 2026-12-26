// Yalnız doğrulanmış kullanıcı tercihleri saklanır; gerçek codec anlaşması ayrı kalır.
const values = { codec: ["auto", "h264", "h265", "hevc-low"], quality: ["auto", "5", "4", "3", "1", "0"], idleFps: ["auto", "4", "6", "8", "10"] };
export type StreamKey = keyof typeof values;
export function streamPreference(key: string, value: unknown): string {
  return typeof value==="string" && Object.hasOwn(values,key) && values[key as StreamKey].includes(value) ? value : key === "idleFps" ? "4" : key === "codec" && value == null ? "h265" : "auto";
}
export function readStreamPreference(key: StreamKey) {
  try {
    const saved=localStorage.getItem("rs-stream-" + key);
    if (key==="idleFps" && saved==null && globalThis.navigator?.maxTouchPoints>0) return "auto";
    return streamPreference(key,saved);
  }
  catch { return streamPreference(key, null); }
}
export function saveStreamPreference(key: StreamKey, value: string) {
  try { localStorage.setItem("rs-stream-" + key, streamPreference(key, value)); }
  catch {}
}
export function wantsHevc(preference: string, blocked: boolean) {
  return preference !== "h264" && !blocked;
}
