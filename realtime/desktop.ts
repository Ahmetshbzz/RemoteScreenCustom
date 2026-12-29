import type { Point } from "./fieldKeyboard.ts";
export type InputKind = "tap"|"right"|"move"|"scroll"|"dragStart"|"dragMove"|"dragEnd"|"dragHold"|"fieldProbe"|"text"|"key"|"edit"|"shortcut"|"boardPaste"|"finishDelete";
export type InputCommand = { kind: InputKind; key?: string|undefined; text?: string|undefined; shift?: boolean|undefined; move?: number|undefined; erase?: number|undefined; expected?: string|undefined; previousID?: number|undefined; editID?: number|undefined; boardID?: number|undefined; pasteID?: number|undefined; endOffset?: number|undefined; x?: number|undefined; y?: number|undefined; dx?: number|undefined; dy?: number|undefined; tapID?: number|undefined; probeID?: number|undefined; clicks?: number|undefined; latencyProbe?: number|undefined };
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

export function desktopKey(event: KeyboardEvent): InputCommand | undefined {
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
export function desktopMotion(send: (event: InputCommand)=>unknown) {
  let timer: ReturnType<typeof setTimeout> | null = null,
    pending: InputCommand | null = null,
    trailingMove: InputCommand | null = null,
    last = -Infinity,
    dx = 0,
    dy = 0;
  function cancel() {
    if(timer!==null)clearTimeout(timer);
    timer = null; pending = trailingMove = null;
    dx = dy = 0;
  }
  // Math.round(-0.5) is -0. With an absolute remainder threshold of 0.5
  // that leaves a half-pixel queued forever on high-resolution trackpads.
  // Round exact ties toward zero, even when the other axis has a large
  // backlog. A residual half pixel then waits for the next physical delta.
  const pixels = (value:number) => Math.sign(value) * Math.min(720,Math.ceil(Math.abs(value)-0.5)) || 0;
  function flush() {
    timer = null;
    const event = pending;
    pending = null;
    if (!event) return;
    if (event.kind === "scroll") {
      event.dx = pixels(dx);
      event.dy = pixels(dy);
      // Büyük tekerlek farklarını tek bir pakete kırpıp kaybetme.
      dx -= event.dx;
      dy -= event.dy;
      if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) {
        pending = { kind: "scroll", x: event.x, y: event.y };
      } else if (trailingMove) {
        pending = trailingMove;
        trailingMove = null;
      }
      if (pending) timer = setTimeout(flush, Math.ceil(1000 / 60));
      if (!event.dx && !event.dy) return;
    }
    last = performance.now();
    send(event);
  }
  function queue(kind: "move" | "scroll", point: Point, x = 0, y = 0) {
    if (kind === "move" && pending?.kind === "scroll") {
      trailingMove = { kind, ...point };
      return;
    }
    trailingMove = null;
    pending = { kind, ...point };
    // Ağ tıkandığında sınırsız kuyruk veya saniyelerce gecikmiş kaydırma oluşturma.
    dx = Math.max(-2880, Math.min(2880, dx + (Number.isFinite(x) ? x : 0)));
    dy = Math.max(-2880, Math.min(2880, dy + (Number.isFinite(y) ? y : 0)));
    if (timer != null) return;
    const delay = 1000 / 60 - (performance.now() - last);
    if (delay <= 0) flush();
    else timer = setTimeout(flush, Math.ceil(delay));
  }
  return { queue, cancel };
}
