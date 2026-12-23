import React, { useState, useRef, useEffect } from "react";
import {
  SlidersHorizontal,
  ClipboardCopy,
  ClipboardPaste,
  X,
  Copy,
  Undo2,
  Scan,
  PanelsTopLeft,
} from "lucide-react";
import { post } from "./app.js";

export default function Tools({ surface, closeStats }) {
  const [open, show] = useState(false),
    [msg, setMsg] = useState(""),
    [busy, setBusy] = useState(false);
  const request = useRef(null);
  const close = () => {
    request.current?.abort();
    request.current = null;
    setBusy(false);
    setMsg("");
    show(false);
  };
  useEffect(() => {
    const hide = () => {
      if (document.hidden) close();
    };
    window.addEventListener("remote-disconnect", close);
    document.addEventListener("visibilitychange", hide);
    return () => {
      document.removeEventListener("visibilitychange", hide);
      window.removeEventListener("remote-disconnect", close);
      request.current?.abort();
    };
  }, []);
  async function transfer(operation) {
    if (request.current) return;
    const abort = (request.current = new AbortController());
    const { signal } = abort;
    setBusy(true);
    setMsg("");
    try {
      if (operation === "paste") {
        const text = await navigator.clipboard.readText();
        if (signal.aborted || document.hidden) return;
        if (!text || new Blob([text]).size > 16384) {
          setMsg("En fazla 16 KB düz metin kopyala.");
          return;
        }
        await post("clipboard", { operation, text }, signal);
        if (!signal.aborted) setMsg("Mac’e yapıştırma komutu gönderildi.");
      } else {
        // Safari requires write() inside the original activation. Resolve data later.
        if (!navigator.clipboard?.write || !window.ClipboardItem) throw Error();
        const blob = post("clipboard", { operation }, signal).then(
          ({ text }) => {
            if (signal.aborted || document.hidden || !text) throw Error();
            return new Blob([text], { type: "text/plain" });
          },
        );
        await navigator.clipboard.write([
          new ClipboardItem({ "text/plain": blob }),
        ]);
        if (!signal.aborted) setMsg("iPhone panosuna kopyalandı.");
      }
    } catch {
      if (!signal.aborted)
        setMsg("Düz metin, bağlantı ve pano iznini kontrol et.");
    } finally {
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
          show(true);
        }}
      >
        <SlidersHorizontal size={19} />
      </button>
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
            <div className="shortcuts">
              {[
                [Scan, "selectAll", "Tümünü seç"],
                [Copy, "copy", "Kopyala"],
                [Undo2, "undo", "Geri al"],
                [PanelsTopLeft, "mission", "Pencereler"],
              ].map(([Icon, key, name]) => (
                <button key={key} onClick={() => surface.current.shortcut(key)}>
                  <Icon />
                  {name}
                </button>
              ))}
            </div>
            <h2>İki parmakla kaydır</h2>
            {[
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
            ].map(([key, name, options]) => (
              <label className="quality" key={key}>
                {name}
                <select
                  defaultValue={surface.current.prefs[key]}
                  onChange={(e) =>
                    surface.current.preference(key, e.target.value)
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
              Kaydırma hızı
              <input
                type="range"
                min="0.5"
                max="3.5"
                step="0.1"
                defaultValue={surface.current.prefs.speed}
                onChange={(e) =>
                  surface.current.preference("speed", Number(e.target.value))
                }
              />
            </label>
            <label className="quality">
              Doğal kaydırma
              <input
                type="checkbox"
                defaultChecked={surface.current.prefs.natural}
                onChange={(e) =>
                  surface.current.preference("natural", e.target.checked)
                }
              />
            </label>
            <p>
              Parmaklarını açıp kapatarak yakınlaştır. İki parmakla dokunarak
              sağ tıkla.
            </p>
          </aside>
        </div>
      )}
    </>
  );
}
