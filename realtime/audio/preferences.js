// Save only manual device choices on this browser. A suspended stream, failed
// connection or temporary dictation request is not a change of preference.
export function audioEnabled(device, fallback) {
  try {
    const value = localStorage.getItem("rs-audio-" + device);
    if (value === "on" || value === "off") return value === "on";
  } catch {}
  return fallback;
}

export function saveAudio(device, enabled) {
  try {
    localStorage.setItem("rs-audio-" + device, enabled ? "on" : "off");
  } catch {}
}
