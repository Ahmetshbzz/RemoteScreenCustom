const commands = new Map([
  ["a", "selectAll"],
  ["c", "copy"],
  ["v", "paste"],
  ["x", "cut"],
  ["z", "undo"],
  ["y", "redo"],
  ["f", "find"],
  ["s", "save"],
  ["b", "bold"],
  ["i", "italic"],
  ["u", "underline"],
]);
const spaces = new Map([
  ["ArrowLeft", "left"],
  ["ArrowRight", "right"],
  ["ArrowUp", "mission"],
  ["ArrowDown", "windows"],
]);
const keys = new Set([
  ...spaces.keys(),
  "Enter",
  "Tab",
  "Escape",
  "Backspace",
  "Delete",
  "Home",
  "End",
  "PageUp",
  "PageDown",
]);

export function desktopKey(event) {
  if (event.isComposing || event.defaultPrevented) return;
  const { key, ctrlKey, metaKey, altKey, shiftKey } = event;
  if (event.getModifierState?.("AltGraph") && Array.from(key).length === 1)
    return { kind: "text", text: key };
  if (altKey) return;
  if (ctrlKey || metaKey) {
    if (ctrlKey && !metaKey && !shiftKey && spaces.has(key))
      return { kind: "shortcut", key: spaces.get(key) };
    const letter = key.toLowerCase();
    const command = shiftKey
      ? letter === "z"
        ? "redo"
        : null
      : commands.get(letter);
    if (command) return { kind: "shortcut", key: command };
    return;
  }
  if (keys.has(key)) return { kind: "key", key, shift: Boolean(shiftKey) };
  if (Array.from(key).length === 1) return { kind: "text", text: key };
}

// Fare ve tekerlek olaylarının son konumunu koru, küçük kaydırma farklarını biriktir.
export function desktopMotion(send) {
  let timer,
    pending,
    last = -Infinity,
    dx = 0,
    dy = 0;
  function cancel() {
    clearTimeout(timer);
    timer = pending = null;
    dx = dy = 0;
  }
  function flush() {
    timer = null;
    const event = pending;
    pending = null;
    if (!event) return;
    if (event.kind === "scroll") {
      event.dx = Math.max(-720, Math.min(720, Math.round(dx)));
      event.dy = Math.max(-720, Math.min(720, Math.round(dy)));
      dx -= Math.round(dx);
      dy -= Math.round(dy);
      if (!event.dx && !event.dy) return;
    }
    last = performance.now();
    send(event);
  }
  function queue(kind, point, x = 0, y = 0) {
    if (kind === "move" && pending?.kind === "scroll") return;
    pending = { kind, ...point };
    dx += x;
    dy += y;
    if (timer != null) return;
    const delay = 1000 / 60 - (performance.now() - last);
    if (delay <= 0) flush();
    else timer = setTimeout(flush, Math.ceil(delay));
  }
  return { queue, cancel };
}
