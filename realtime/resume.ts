import type { Disposer, Failure, Report, Timer } from "./panelTypes.ts";
// The cookie owns the session. Each foreground connection is disposable.
export function followSession({ open, report, end, dismiss }: {open:(report:Report,fail:Failure,dismiss:()=>void)=>Disposer;report:Report;end:(reason:string)=>void;dismiss:()=>void}) {
  let dispose:Disposer|null=null,
    pending:AbortController|null=null,
    retry:Timer|undefined,
    generation = 0,
    attempts = 0,
    recoveryStarted:number|undefined,
    stopped = false,
    away = false;
  // Keep a short switch fast, but give Safari a fresh media connection
  // after longer suspensions without navigating or reloading the document.
  const mobile = navigator.maxTouchPoints > 0;
  const graceMs = mobile ? 30000 : 12000;
  let grace:Timer|undefined, hiddenAt:number|null=null, leftAt:number|null=null, pipWait:Timer|undefined, pendingTimeout:Timer|undefined;
  let pipHeld=false;
  let lastTick = Date.now();
  function pause(preserveView=false, keepMetrics=false) {
    clearTimeout(grace);
    clearTimeout(pipWait);
    clearTimeout(pendingTimeout);
    pipHeld=false;
    hiddenAt = null;
    generation++;
    clearTimeout(retry);
    pending?.abort();
    pending = null;
    const old=dispose;
    dispose=null;
    old?.(preserveView);
    if (!keepMetrics) dismiss();
  }
  function unavailable() {
    return stopped || away || document.hidden || navigator.onLine === false;
  }
  function reconnect(cause:"failure"|"live"|"codec"="failure") {
    if (stopped) return;
    pause(true, cause === "codec");
    report({
      status: navigator.onLine === false ? "Çevrimdışı" : "Yeniden bağlanıyor…",
    });
    if (unavailable()) return;
    const now = performance.now();
    // Verify immediately on the first loss of a working stream. A single
    // frame between failures must not keep resetting the retry budget.
    const fast = cause === "codec" || (cause === "live" && recoveryStarted === undefined);
    recoveryStarted ??= now;
    if (fast) {
      void resume();
      return;
    }
    // While a Mac boots, bound the extra wait once the tunnel is back.
    // Back off further during extended outages. Hidden pages do no polling.
    const cap = now - recoveryStarted < 180000 ? 2000 : 5000;
    retry = setTimeout(() => resume(), Math.min(cap, 300 * 2 ** Math.min(attempts++, 5)));
  }
  async function resume(verified = false) {
    if (unavailable() || dispose || pending) return;
    clearTimeout(retry);
    const id = ++generation;
    if (!verified) {
      const controller = new AbortController();
      pending = controller;
      const timeout = setTimeout(() => controller.abort(), 6000);
      pendingTimeout=timeout;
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
        if (pending === controller) {
          pending = null;
          pendingTimeout=undefined;
        }
      }
    }
    if (id !== generation || unavailable()) return;
    document.body.classList.add("connected");
    try {
      let liveSince:number|undefined;
      const next = open(
        (data) => {
          if (id !== generation) return;
          if (data.presented) liveSince ??= performance.now();
          report(data);
        },
        (reason, temporary) => {
          if (id !== generation) return;
          if (temporary) {
            if (liveSince !== undefined && performance.now() - liveSince >= 8000) {
              attempts = 0;
              recoveryStarted = undefined;
            }
            return reconnect(liveSince === undefined ? "failure" : "live");
          }
          stopped = true;
          pause();
          end(reason);
        },
        dismiss,
      );
      // open() may report a synchronous failure before returning its disposer.
      // Never retain an already superseded connection.
      if(id!==generation || unavailable())next?.(!stopped);
      else dispose=next;
    } catch {
      if (id === generation) reconnect();
    }
  }
  function pictureInPictureOpen() {
    const video = document.getElementById?.("player") as HTMLVideoElement|null;
    return !!(
      video &&
      (document.pictureInPictureElement === video ||
        video.webkitPresentationMode === "picture-in-picture")
    );
  }
  const hide = () => {
    if (away) return;
    away = true;
    leftAt = Date.now();
    clearTimeout(pipWait);
    // There is no video to hand off to PiP during an HTTP retry. Abort it
    // even on a short trip so an old request cannot stall the next return.
    if (!dispose) {
      pause(true);
      return;
    }
    if (pictureInPictureOpen()) {
      pipHeld = true;
      hiddenAt = leftAt;
      return;
    }
    // Auto Picture in Picture starts just after Safari hides the page.
    pipWait = setTimeout(() => {
      if (!away || stopped) return;
      if (pictureInPictureOpen()) {
        pipHeld=true;
        hiddenAt = Date.now();
        return;
      }
      let held = false;
      try {
        held = dispose?.suspend?.()??false;
      } catch {
        // Safari may already have torn down the WebSocket.
      }
      if (held) {
        hiddenAt = Date.now();
        grace = setTimeout(() => {
          if (away && !pictureInPictureOpen()) pause(true);
        }, graceMs);
        return;
      }
      pause(true);
      report({ status: "Yeniden bağlanıyor…" });
    }, 300);
  };
  const show = () => {
    if (stopped || document.hidden) return;
    // Visibility, focus and pageshow can arrive before asynchronous PiP
    // exit resolves. Consume one transition per actual background trip.
    if (!away && dispose) return;
    // Do not poll hidden tabs at 20 Hz. visibilitychange/pageshow and
    // the existing bounded mobile heartbeat handle the real foreground return.
    clearTimeout(grace);
    clearTimeout(pipWait);
    lastTick = Date.now();
    const wasPip=away && (pipHeld || pictureInPictureOpen());
    pipHeld=false;
    // Exit only our own PiP on an actual return, never on a spurious
    // pageshow while the user is opening the floating window.
    if (away && wasPip) {
      const video = document.getElementById?.("player") as HTMLVideoElement|null;
      try {
        if (video && document.pictureInPictureElement===video)
          document.exitPictureInPicture?.().catch(() => {});
        else if (video?.webkitPresentationMode==="picture-in-picture")
          video.webkitSetPresentationMode?.("inline");
      } catch { /* Still wake the inline receiver. */ }
    }
    if (!wasPip && mobile && away && leftAt != null && lastTick - leftAt >= graceMs) {
      pause(true);
    }
    const frozen = away && leftAt!=null && hiddenAt==null && !!dispose;
    leftAt = null;
    away = false;
    if (hiddenAt != null || wasPip || frozen) {
      const recent = wasPip || frozen || Date.now() - (hiddenAt??NaN) < graceMs;
      hiddenAt = null;
      try {
        if (recent && dispose?.wake?.()) return;
      } catch {
        // A socket may close between readyState and send on iOS.
      }
      pause(true);
    }
    resume();
  };
  // Closing PiP without foregrounding Safari must release the
  // screen stream just like a normal background transition.
  const pipChanged=()=>{
    if (!away || stopped || !document.hidden) return;
    if (pictureInPictureOpen()) {
      clearTimeout(grace);
      clearTimeout(pipWait);
      if (!pipHeld && hiddenAt!==null) {
        try {
          if (!dispose?.wake?.()) return pause(true);
        } catch { return pause(true); }
      }
      pipHeld=true;
      hiddenAt=Date.now();
    } else if (pipHeld) {
      pipHeld=false;
      away=false;
      hide();
    }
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
  const listeners: [EventTarget,string,EventListener][] = [
    [document, "visibilitychange", visibility],
    [window, "pagehide", e => {
      // A real unload must release the single control slot immediately.
      if ((e as PageTransitionEvent).persisted===false && !pictureInPictureOpen()) {
        away=true;
        pause(true);
      } else hide();
    }],
    [window, "pageshow", show],
    [window, "focus", () => { if (!document.hidden && away) show(); }],
    [window, "offline", () => reconnect()],
    [window, "remote-codec-change", () => { attempts = 0; recoveryStarted = undefined; reconnect("codec"); }],
    [window, "online", show],
  ];
  const video=document.getElementById?.("player");
  if(video?.addEventListener)for(const event of ["enterpictureinpicture","leavepictureinpicture","webkitpresentationmodechanged"])
    listeners.push([video,event,pipChanged]);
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
