import type { bindSurface } from "./app.ts";
import { isRecord } from "./panelTypes.ts";
import type { LucideIcon } from "lucide-react";
interface ClipboardNotice {done?:string; revision?:number;}
type ClipboardOperation = "copy"|"paste"|"selection";
async function clipboardRequest(operation: ClipboardOperation, signal:AbortSignal, text?:string, revision?:number):Promise<{text?:string;revision:number;verified:boolean}> {
  const result=await post("clipboard",{operation,...(text!==undefined?{text}:{}),...(revision!==undefined?{revision}:{})},signal);
  if(!isRecord(result)||typeof result.revision!=="number"||!Number.isSafeInteger(result.revision))throw Error("Pano yanıtı doğrulanamadı.");
  return {revision:result.revision,verified:result.verified === true,...(typeof result.text==="string"?{text:result.text}:{})};
}
import { desktopLabels } from "./desktopLabels.ts";
import React, { useState, useRef, useEffect } from "react";
import {
  SlidersHorizontal,
  ArrowLeft,
  ArrowRight,
  ClipboardCopy,
  ClipboardPaste,
  X,
  Copy,
  Undo2,
  Scan,
  PanelsTopLeft,
} from "lucide-react";
import { createPortal } from "react-dom";
import { post } from "./app.ts";

export default function Tools({ surface, closeStats }: {surface:React.RefObject<ReturnType<typeof bindSurface>|null>;closeStats:()=>void}) {
  const [open, show] = useState(false),
    [msg, setMsg] = useState(""),
    [busy, setBusy] = useState(false);
  const request = useRef<AbortController|null>(null);
  const autoCopy = useRef<AbortController|null>(null);
  const handled = useRef<number|null>(null);
  const latest = useRef<number|null>(null);
  const [sync, setSync] = useState(() => {
    try {
      return localStorage.getItem("rs-sync-copy") !== "off";
    } catch {
      return true;
    }
  });
  const syncRef = useRef(sync);
  syncRef.current = sync;
  const [notice, notify] = useState<ClipboardNotice|null>(null);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => notify(null), notice.done ? 2200 : 12000);
    return () => clearTimeout(timer);
  }, [notice]);
  function received(revision:number|undefined) {
    handled.current = revision??null;
    notify((n) => (n?.revision === revision ? null : n));
  }
  const manual = useRef<HTMLTextAreaElement|null>(null);
  const [speed, setSpeed] = useState<number>();
  const [expanded, expand] = useState(false);
  const close = () => {
    request.current?.abort();
    request.current = null;
    setBusy(false);
    setMsg("");
    expand(false);
    show(false);
  };
  useEffect(() => {
    const reset = () => {
      close();
      notify(null);
      handled.current = null;
      latest.current = null;
    };
    const hide = () => {
      if (document.hidden) reset();
    };
    const changed = async ({ detail }: WindowEventMap["clipboard-change"]) => {
      const revision = (latest.current = detail.clipboard);
      if (document.hidden || revision === handled.current) return;
      notify(detail.available ? { revision } : null);
      if (
        !detail.available ||
        !syncRef.current ||
        request.current ||
        !document.hasFocus()
      )
        return;
      // Kullanıcının uzak kopyalama dokunuşu hâlâ geçerliyse tarayıcıya
      // doğrudan yazma isteği gönder. İzin yoksa tek dokunuşluk yedek kalır.
      if (navigator.userActivation?.isActive && typeof navigator.clipboard?.write === "function" && typeof window.ClipboardItem === "function") {
        void transfer("copy", undefined, revision, true);
        return;
      }
      // Etkileşim süresi bittiyse yalnız açık arka plan izniyle otomatik aktar.
      try {
        const access = await navigator.permissions.query({
          name: "clipboard-write",
          allowWithoutGesture: true,
          // Chromium'un ek izin alanı DOM tiplerinde tanımlı değildir; destek yoksa catch çalışır.
        } as unknown as PermissionDescriptor);
        if (
          access.state === "granted" &&
          syncRef.current &&
          !document.hidden &&
          document.hasFocus() &&
          latest.current === revision &&
          handled.current !== revision &&
          !request.current
        )
          transfer("copy", undefined, revision, true);
      } catch {
        /* Keep the one-tap action. */
      }
    };
    const paste = (event:ClipboardEvent) => {
      if ((event.target as HTMLElement|null)?.id !== "text" || document.hidden || !event.isTrusted)
        return;
      const value = event.clipboardData?.getData("text/plain");
      if (!value) return;
      event.preventDefault();
      transfer("paste", value, undefined, false, true);
    };
    const pastePhone = () => {
      if (!document.hidden)
        transfer("paste", undefined, undefined, false, true);
    };
    window.addEventListener("paste-request", pastePhone);
    document.addEventListener("paste", paste);
    window.addEventListener("clipboard-change", changed);
    window.addEventListener("pagehide", reset);
    window.addEventListener("remote-disconnect", reset);
    document.addEventListener("visibilitychange", hide);
    return () => {
      document.removeEventListener("visibilitychange", hide);
      window.removeEventListener("clipboard-change", changed);
      window.removeEventListener("paste-request", pastePhone);
      document.removeEventListener("paste", paste);
      window.removeEventListener("pagehide", reset);
      window.removeEventListener("remote-disconnect", reset);
      request.current?.abort();
    };
  }, []);
  async function transfer(
    operation:ClipboardOperation,
    supplied?:string,
    revision?:number,
    automatic = false,
    inline = false,
  ) {
    // A background clipboard read must not swallow a deliberate paste.
    if (operation === "paste" && autoCopy.current && request.current === autoCopy.current) {
      autoCopy.current.abort();
      request.current = null;
    }
    if (request.current) {
      if (inline) notify({done:"Pano işlemi sürüyor. Biraz bekle."});
      return;
    }
    const abort = (request.current = new AbortController());
    if (automatic) autoCopy.current = abort;
    const { signal } = abort;
    const quick = revision !== undefined;
    const timeout = setTimeout(() => {
      if (request.current !== abort) return;
      close();
      notify({ done: "Pano zaman aşımına uğradı." });
    }, 12000);
    setBusy(true);
    setMsg("");
    try {
      if (operation === "paste") {
        const target = surface.current?.pasteTarget(inline);
        let text = supplied;
        if (text === undefined) {
          try {
            text = await navigator.clipboard.readText();
          } catch {
            if (!signal.aborted) {
              if (inline)
                return notify({
                  done: "Mac’e yaz alanına basılı tutup Yapıştır’ı seç.",
                });
              expand(true);
              setMsg(
                "Safari panoyu okuyamadı. Aşağıdaki alana basılı tutup Yapıştır’ı seç.",
              );
            }
            return;
          }
        }
        if (signal.aborted || document.hidden) return;
        if (!text || new Blob([text]).size > 16384) {
          if (inline)
            return notify({ done: "En fazla 16 KB düz metin yapıştır." });
          expand(true);
          setMsg("En fazla 16 KB düz metin kopyala.");
          return;
        }
        const finish = target?.(text);
        if (finish === "typed") {
          notify(null);
          if (!inline) close();
          return;
        }
        if (!finish) {
          const warning = "İmleci Mac’teki hedefe yerleştirip tekrar dene.";
          if (inline) notify({done:warning});
          else setMsg(warning);
          return;
        }
        let delivered = false;
        let completed = false;
        try {
          const result = await (surface.current?.orderedPaste(text, signal)
            ?? clipboardRequest(operation, signal, text));
          if (!signal.aborted) {
            delivered = result.verified;
            completed = true;
            const hasDraft = finish(delivered);
            if (result.revision !== undefined) received(result.revision);
            if (!inline) close();
            notify(hasDraft ? null : { done: delivered ? "Metin Mac’teki alana eklendi." :
              "Yapıştırma doğrulanamadı. Mac’teki alanı kontrol et." });
          }
        } finally {
          if (!completed) finish(false);
        }
      } else {
        // Safari requires write() inside the original activation. Resolve data later.

        let copied:number|undefined;
        const blob = clipboardRequest(operation,signal,undefined,revision).then(
          ({ text, revision: version }) => {
            copied = version;
            if (
              signal.aborted ||
              document.hidden ||
              !text ||
              (automatic &&
                (!syncRef.current ||
                  !document.hasFocus() ||
                  latest.current !== revision))
            )
              throw Error();
            return new Blob([text], { type: "text/plain" });
          },
        );
        // A browser may reject the write before consuming the promised Blob.
        blob.catch(() => {});
        try {
          if (navigator.clipboard?.write && window.ClipboardItem)
            await navigator.clipboard.write([
              new ClipboardItem({ "text/plain": blob }),
            ]);
          else await navigator.clipboard.writeText(await (await blob).text());
        } catch {
          // Even if iOS refuses the write, finish the explicit Mac copy.
          await blob;
          if (signal.aborted || automatic) return;
          if (operation === "selection") {
            setMsg("Mac’e kopyalandı. iPhone için Mac’ten kopyala’ya dokun.");
            return;
          }
          throw Error();
        }
        if (!signal.aborted) {
          received(copied);
          if (quick)
            notify((n) =>
              n?.revision && n.revision !== revision
                ? n
                : { done: "iPhone’a kopyalandı" },
            );
          else
            setMsg(
              operation === "selection"
                ? "Mac ve iPhone’a kopyalandı."
                : "iPhone panosuna kopyalandı.",
            );
        }
      }
    } catch {
      if (!signal.aborted) {
        if (automatic) return;
        if (inline)
          return notify({
            done: "Yapıştırılamadı. Pano ayarlarından tekrar dene.",
          });
        if (quick) {
          notify((n) =>
            n?.revision === revision
              ? { done: "Aktarılamadı. Panoyu ve izni kontrol et." }
              : n,
          );
          return;
        }
        if (operation === "selection") {
          setMsg(
            "Metni seçip tekrar dene. Mac’te kopyalandıysa Mac’ten kopyala’yı kullan.",
          );
          return;
        }
        if (operation === "paste") expand(true);
        setMsg(
          operation === "paste"
            ? "Mac’e aktarılamadı. Bağlantıyı kontrol et veya doğrudan yaz."
            : "Düz metin, bağlantı ve pano iznini kontrol et.",
        );
      }
    } finally {
      clearTimeout(timeout);
      if (autoCopy.current === abort) autoCopy.current = null;
      if (request.current === abort) {
        request.current = null;
        setBusy(false);
      }
    }
  }
  return (
    <>
      <button
        aria-label="Trackpad ve pano"
        id="settings"
        aria-expanded={open}
        onClick={() => {
          if (open) return close();
          closeStats();
          setSpeed(surface.current?.prefs.speed);
          show(true);
        }}
      >
        <SlidersHorizontal size={19} />
      </button>
      {!open &&
        notice &&
        createPortal(
          <div
            className="clipNotice"
            role="status"
            onMouseDown={(e) => e.preventDefault()}
          >
            {notice.done ? (
              <span>{notice.done}</span>
            ) : (
              <>
                <button
                  disabled={busy}
                  onClick={() => transfer("copy", undefined, notice.revision)}
                >
                  <ClipboardCopy size={18} />
                  <span>Mac’te yeni metin</span>
                  <b>{busy ? "Aktarılıyor…" : "iPhone’a kopyala"}</b>
                </button>
                <button
                  aria-label="Bildirimi kapat"
                  onClick={() => notify(null)}
                >
                  <X size={16} />
                </button>
              </>
            )}
          </div>,
          document.querySelector(".stage")??document.body,
        )}
      {open && (
        <div className="scrim" onClick={close}>
          <aside
            className="settings"
            role="dialog"
            aria-label="Trackpad ve pano"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="metricTitle">
              Trackpad ve pano
              <button onClick={close} aria-label="Kapat">
                <X size={19} />
              </button>
            </div>
            <div className="clipActions">
              <button disabled={busy} onClick={() => transfer("copy")}>
                <ClipboardCopy />
                Mac’ten kopyala
              </button>
              <button disabled={busy} onClick={() => transfer("paste")}>
                <ClipboardPaste />
                Mac’e yapıştır
              </button>
            </div>
            <p role="status">
              {msg ||
                "Düz metin · En fazla 16 KB. Yapıştırma Mac panosunu değiştirir."}
            </p>
            <label className="quality">
              Mac’ten otomatik kopyala
              <input
                type="checkbox"
                checked={sync}
                onChange={(e) => {
                  setSync(e.target.checked);
                  try {
                    localStorage.setItem(
                      "rs-sync-copy",
                      e.target.checked ? "on" : "off",
                    );
                  } catch {}
                }}
              />
            </label>
            <p>Safari dokunma isterse yeni metin bildirimine dokun.</p>
            <button
              className="manualToggle"
              aria-expanded={expanded}
              onClick={() => expand(!expanded)}
            >
              {expanded ? "Elle aktarımı kapat" : "Elle aktar"}
            </button>
            {expanded && (
              <div className="manualPaste">
                <textarea
                  ref={manual}
                  onPaste={(e) => {
                    const text = e.clipboardData.getData("text/plain");
                    if (text && !busy) {
                      e.preventDefault();
                      transfer("paste", text);
                    }
                  }}
                  rows={2}
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="off"
                  spellCheck={false}
                  aria-label="Telefondan aktarılacak metin"
                  placeholder="Yapıştırınca doğrudan Mac’e gönderilir"
                />
                <div className="clipActions">
                  <button
                    disabled={busy}
                    onClick={() => transfer("paste", manual.current?.value??"")}
                  >
                    ⌘V ile yapıştır
                  </button>
                  <button
                    disabled={busy}
                    onClick={() => {
                      const text = manual.current?.value??"";
                      if (
                        !text ||
                        text.length > 512 ||
                        /[\x00-\x1f\x7f-\x9f\u2028\u2029]/.test(text)
                      )
                        return setMsg(
                          "Doğrudan yazma için en fazla 512 karakterlik tek satır kullan.",
                        );
                      if (surface.current?.typeText(text)) close();
                      else setMsg("Bağlantı hazır değil.");
                    }}
                  >
                    Doğrudan yaz
                  </button>
                </div>
              </div>
            )}
            <div className="shortcuts">
              {([
                [Scan, "selectAll", "Tümünü seç"],
                [Copy, "copy", "Kopyala"],
                [Undo2, "undo", "Geri al"],
                [PanelsTopLeft, "mission", "Pencereler"],
              ] as [LucideIcon,string,string][]).map(([Icon, key, name]) => (
                <button
                  key={key}
                  disabled={busy}
                  onClick={() =>
                    key === "copy"
                      ? transfer("selection")
                      : surface.current?.shortcut(key)
                  }
                >
                  <Icon />
                  {name}
                </button>
              ))}
            </div>
            <div className="clipActions">
              <button onClick={() => surface.current?.shortcut("left")}>
                <ArrowLeft /> {desktopLabels.previous}
              </button>
              <button onClick={() => surface.current?.shortcut("right")}>
                {desktopLabels.next} <ArrowRight />
              </button>
            </div>
            <label className="quality">
              Otomatik mikrofon
              <input
                type="checkbox"
                id="autoMic"
                defaultChecked={surface.current?.prefs.autoMic}
                onChange={(e) =>
                  surface.current?.preference("autoMic", e.target.checked)
                }
              />
            </label>
            <p>
              Mac’teki tanınan dikte veya mikrofon düğmesine dokunduğunda iPhone
              sesi en fazla 2 dakika iletilir. Kırmızı simgeye dokunarak kapat.
            </p>
            <h2>İki parmakla kaydır</h2>
            {([
              [
                "horizontal",
                "Yatay",
                [
                  ["scroll", "Kaydır"],
                  ["history", "Geri / ileri"],
                  ["spaces", "Masaüstleri"],
                ],
              ],
              [
                "vertical",
                "Dikey",
                [
                  ["scroll", "Kaydır"],
                  ["windows", "Mission Control"],
                ],
              ],
            ] as ["horizontal"|"vertical",string,[string,string][]][]).map(([key, name, options]) => (
              <label className="quality" key={key}>
                {name}
                <select
                  defaultValue={surface.current?.prefs[key]}
                  onChange={(e) =>
                    surface.current?.preference(key, e.target.value)
                  }
                >
                  {options.map(([id, label]) => (
                    <option key={id} value={id}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
            ))}
            <label className="quality">
              <span>Kaydırma hassasiyeti <strong>{speed?.toFixed(1).replace(".", ",")}</strong></span>
              <input
                aria-label="Kaydırma hassasiyeti"
                style={{minWidth:0,flex:1,marginLeft:8}}
                type="range"
                min="0.2"
                max="3.5"
                step="0.1"
                defaultValue={surface.current?.prefs.speed}
                onChange={(e) => {
                  setSpeed(e.target.valueAsNumber);
                  surface.current?.preference("speed", e.target.valueAsNumber);
                }}
              />
            </label>
            <label className="quality">
              Doğal kaydırma
              <input
                type="checkbox"
                defaultChecked={surface.current?.prefs.natural}
                onChange={(e) =>
                  surface.current?.preference("natural", e.target.checked)
                }
              />
            </label>
            <p>
              Bu ayarlar tam görünümde geçerli. Masaüstü geçişi için Mac’te en
              az iki alan aç. Yakınlaştırınca iki parmakla görüntüyü taşı, tek
              parmakla yukarı veya aşağı kaydır.
            </p>
          </aside>
        </div>
      )}
    </>
  );
}
