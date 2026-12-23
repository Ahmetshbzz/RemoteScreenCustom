// The cookie owns the session. Each foreground connection is disposable.
export function followSession({ open, report, end, dismiss }) {
  let dispose,
    pending,
    retry,
    generation = 0,
    attempts = 0,
    stopped = false,
    away = false;
  // Keep a short switch fast, but give Safari a fresh media connection
  // after longer suspensions without navigating or reloading the document.
  const mobile = navigator.maxTouchPoints > 0;
  const graceMs = mobile ? 3000 : 12000;
  let grace, hiddenAt, leftAt;
  let lastTick = Date.now();
  function pause() {
    clearTimeout(grace);
    hiddenAt = null;
    generation++;
    clearTimeout(retry);
    pending?.abort();
    pending = null;
    dispose?.();
    dispose = null;
    dismiss();
  }
  function unavailable() {
    return stopped || away || document.hidden || navigator.onLine === false;
  }
  function reconnect() {
    pause();
    report({
      status: navigator.onLine === false ? "Çevrimdışı" : "Yeniden bağlanıyor…",
    });
    if (!unavailable())
      retry = setTimeout(
        () => resume(),
        Math.min(5000, 300 * 2 ** Math.min(attempts++, 5)),
      );
  }
  async function resume(verified = false) {
    if (unavailable() || dispose || pending) return;
    clearTimeout(retry);
    const id = ++generation;
    if (!verified) {
      const controller = new AbortController();
      pending = controller;
      const timeout = setTimeout(() => controller.abort(), 6000);
      try {
        const response = await fetch("/api/status", {
          cache: "no-store",
          credentials: "same-origin",
          signal: controller.signal,
        });
        if (id !== generation) return;
        if (response.status === 401) {
          stopped = true;
          end("Oturum sona erdi. Tekrar giriş yap.");
          return;
        }
        if (!response.ok) return reconnect();
      } catch {
        if (id === generation) reconnect();
        return;
      } finally {
        clearTimeout(timeout);
        if (pending === controller) pending = null;
      }
    }
    if (id !== generation || unavailable()) return;
    document.body.classList.add("connected");
    try {
      dispose = open(
        (data) => {
          if (id !== generation) return;
          if (data.status.includes("Bağlı")) attempts = 0;
          report(data);
        },
        (reason, temporary) => {
          if (id !== generation) return;
          if (temporary) return reconnect();
          stopped = true;
          pause();
          end(reason);
        },
        dismiss,
      );
    } catch {
      if (id === generation) reconnect();
    }
  }
  function pictureInPictureOpen() {
    const video = document.getElementById?.("player");
    return !!(
      video &&
      (document.pictureInPictureElement === video ||
        video.webkitPresentationMode === "picture-in-picture")
    );
  }
  let pipWait;
  const hide = () => {
    if (away) return;
    away = true;
    leftAt = Date.now();
    clearTimeout(pipWait);
    // Auto Picture in Picture starts just after Safari hides the page.
    pipWait = setTimeout(() => {
      if (!away || stopped) return;
      if (pictureInPictureOpen()) {
        hiddenAt = Date.now();
        return;
      }
      let held = false;
      try {
        held = dispose?.suspend?.();
      } catch {
        // Safari may already have torn down the WebSocket.
      }
      if (held) {
        hiddenAt = Date.now();
        grace = setTimeout(() => {
          if (away && !pictureInPictureOpen()) pause();
        }, graceMs);
        return;
      }
      pause();
      report({ status: "Yeniden bağlanıyor…" });
    }, 300);
  };
  const show = () => {
    if (stopped) return;
    clearTimeout(grace);
    clearTimeout(pipWait);
    // pageshow can arrive before Safari clears document.hidden.
    if (document.hidden) {
      clearTimeout(retry);
      retry = setTimeout(show, 50);
      return;
    }
    lastTick = Date.now();
    if (document.pictureInPictureElement)
      document.exitPictureInPicture?.().catch(() => {});
    else {
      const video = document.getElementById?.("player");
      if (video?.webkitPresentationMode === "picture-in-picture")
        video.webkitSetPresentationMode?.("inline");
    }
    if (mobile && away && leftAt != null && lastTick - leftAt >= graceMs) {
      pause();
    }
    leftAt = null;
    away = false;
    if (hiddenAt != null) {
      const recent = Date.now() - hiddenAt < graceMs;
      hiddenAt = null;
      try {
        if (recent && dispose?.wake?.()) return;
      } catch {
        // A socket may close between readyState and send on iOS.
      }
      pause();
    }
    resume();
  };
  const visibility = () => (document.hidden ? hide() : show());
  // Some iOS restores skip pageshow or visibilitychange. Detect a frozen
  // event loop and recheck connectivity only when the page is visible.
  const heartbeat = mobile && setInterval(() => {
    const now = Date.now();
    if (!document.hidden) {
      if (!away && dispose && now - lastTick >= 4500) {
        away = true;
        leftAt = lastTick;
      }
      if (away && !pictureInPictureOpen()) show();
    }
    lastTick = now;
  }, 1000);
  const listeners = [
    [document, "visibilitychange", visibility],
    [window, "pagehide", hide],
    [window, "pageshow", show],
    [window, "focus", () => { if (!document.hidden && away) show(); }],
    [window, "offline", reconnect],
    [window, "online", show],
  ];
  for (const [target, event, fn] of listeners)
    target.addEventListener(event, fn);
  resume(true);
  return () => {
    stopped = true;
    clearTimeout(pipWait);
    if (heartbeat) clearInterval(heartbeat);
    for (const [target, event, fn] of listeners)
      target.removeEventListener(event, fn);
    pause();
  };
}
