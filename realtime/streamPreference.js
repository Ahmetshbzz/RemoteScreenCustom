// Yalnız doğrulanmış kullanıcı tercihleri saklanır; gerçek codec anlaşması ayrı kalır.
const values = { codec: ["auto", "h264", "h265"], quality: ["auto", "5", "4", "3", "1", "0"], idleFps: ["4", "6", "8", "10"] };
export function streamPreference(key, value) {
  return values[key]?.includes(value) ? value : key === "idleFps" ? "4" : key === "codec" && value == null ? "h264" : "auto";
}
export function readStreamPreference(key) {
  try { return streamPreference(key, localStorage.getItem("rs-stream-" + key)); }
  catch { return streamPreference(key, null); }
}
export function saveStreamPreference(key, value) {
  try { localStorage.setItem("rs-stream-" + key, streamPreference(key, value)); }
  catch {}
}
export function wantsHevc(preference, blocked) {
  return preference !== "h264" && !blocked;
}
