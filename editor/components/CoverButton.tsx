"use client";

import { useEffect, useRef, useState } from "react";
import { COVER_STYLES, coverFile, defaultCover, renderCover, setCover } from "@/lib/cover";
import { contentDuration, fmt } from "@/lib/project";
import { reportError } from "@/lib/reportError";
import { store, useEditor } from "@/lib/store";
import type { Cover } from "@/lib/types";
import { IconDownload, IconImage, IconShare, IconSparkle } from "./Icons";

const canShare = (file: File) => {
  try {
    return typeof navigator !== "undefined" && !!navigator.canShare?.({ files: [file] });
  } catch {
    return false;
  }
};

/** "Portada" button in the editor header; other parts of the app open it with the "impulsa-cover" event. */
export default function CoverButton({ disabled }: { disabled: boolean }) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const on = () => setOpen(true);
    window.addEventListener("impulsa-cover", on);
    return () => window.removeEventListener("impulsa-cover", on);
  }, []);
  return (
    <>
      <button
        className="btn !px-2.5 md:!px-3"
        disabled={disabled}
        onClick={() => setOpen(true)}
        title="Portada para Reels, TikTok y YouTube"
        aria-label="Portada"
      >
        <IconImage /> <span className="hidden lg:inline">Portada</span>
      </button>
      {open && <CoverDialog onClose={() => setOpen(false)} />}
    </>
  );
}

function CoverDialog({ onClose }: { onClose: () => void }) {
  const saved = useEditor((s) => s.project.cover);
  const hasLogo = useEditor((s) => !!s.brand?.logo);
  const duration = useEditor((s) => contentDuration(s.project));
  const cover: Cover = saved ?? defaultCover();
  const [preview, setPreview] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const job = useRef(0);

  // the cover is saved in the project as soon as the dialog opens, so the AI and autosave see it
  useEffect(() => {
    if (!store.get().project.cover) setCover(defaultCover());
  }, []);

  // live preview (debounced)
  useEffect(() => {
    const id = ++job.current;
    const timer = setTimeout(async () => {
      try {
        const canvas = await renderCover(cover);
        if (id === job.current) setPreview(canvas.toDataURL("image/jpeg", 0.8));
      } catch (e) {
        if (id === job.current) setError((e as Error).message);
      }
    }, 200);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cover.t, cover.title, cover.subtitle, cover.style, cover.position, cover.logo]);

  const save = async (share: boolean) => {
    setBusy(true);
    setError("");
    try {
      const file = await coverFile(cover);
      if (share && canShare(file)) {
        await navigator.share({ files: [file], title: file.name }).catch((e) => {
          if ((e as Error).name !== "AbortError") throw e;
        });
      } else {
        const url = URL.createObjectURL(file);
        const a = document.createElement("a");
        a.href = url;
        a.download = file.name;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 10_000);
      }
    } catch (e) {
      reportError("portada", e);
      setError(`No se pudo guardar la portada: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  const askAi = () => {
    window.dispatchEvent(
      new CustomEvent("impulsa-chat", {
        detail: "Haceme la portada del video: elegí el mejor momento y escribí un título gancho corto.",
      }),
    );
    onClose();
  };

  const isPhone = typeof navigator !== "undefined" && /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);

  return (
    <div className="fixed inset-0 z-50 grid place-items-center overflow-y-auto bg-black/70 p-3 md:p-4" onClick={onClose}>
      <div className="panel w-full max-w-3xl rounded-2xl p-4 md:p-5" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between gap-3">
          <div>
            <div className="text-lg font-bold">Portada del video</div>
            <p className="text-xs text-[var(--muted)]">La imagen que se ve antes de darle play en Reels, TikTok y YouTube.</p>
          </div>
          <button className="btn" onClick={onClose}>
            Cerrar
          </button>
        </div>

        <div className="mt-4 flex flex-col gap-4 md:flex-row">
          <div className="flex shrink-0 justify-center md:w-[42%]">
            {preview ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={preview} alt="Vista previa de la portada" className="max-h-[52dvh] w-auto rounded-lg border border-[var(--line)]" />
            ) : (
              <div className="grid h-64 w-full place-items-center rounded-lg bg-[var(--panel-2)] text-sm text-[var(--muted)]">Armando…</div>
            )}
          </div>

          <div className="min-w-0 flex-1 space-y-3">
            <button className="btn btn-primary w-full justify-center !py-2.5" onClick={askAi}>
              <IconSparkle /> Que la IA elija el momento y el título
            </button>

            <label className="block space-y-1">
              <span className="label block">Momento del video · {fmt(cover.t)}</span>
              <input
                type="range"
                className="seek w-full"
                min={0}
                max={Math.max(0.1, duration - 0.05)}
                step={0.1}
                value={Math.min(cover.t, Math.max(0, duration - 0.05))}
                onChange={(e) => setCover({ t: Number(e.target.value) })}
              />
            </label>

            <label className="block space-y-1">
              <span className="label block">Título</span>
              <input
                id="cover-title"
                className="input"
                value={cover.title}
                maxLength={90}
                placeholder="Ej: 3 errores que [te hacen perder] clientes"
                onChange={(e) => setCover({ title: e.target.value })}
              />
              <span className="block text-[11px] text-[var(--muted)]">Poné entre [corchetes] las palabras que van en el color de tu marca.</span>
            </label>

            <label className="block space-y-1">
              <span className="label block">Texto chico (opcional)</span>
              <input
                id="cover-subtitle"
                className="input"
                value={cover.subtitle ?? ""}
                maxLength={80}
                placeholder="Ej: Parte 1 · @tumarca"
                onChange={(e) => setCover({ subtitle: e.target.value })}
              />
            </label>

            <div className="space-y-1">
              <span className="label block">Estilo</span>
              <div className="grid grid-cols-3 gap-2">
                {COVER_STYLES.map((st) => (
                  <button
                    key={st.id}
                    title={st.hint}
                    className={`btn justify-center !py-2 text-xs ${cover.style === st.id ? "!border-[var(--sun)] text-[var(--sun)]" : ""}`}
                    onClick={() => setCover({ style: st.id })}
                  >
                    {st.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-1">
              <span className="label block">Lugar del título</span>
              <div className="grid grid-cols-3 gap-2">
                {(["arriba", "centro", "abajo"] as const).map((pos) => (
                  <button
                    key={pos}
                    className={`btn justify-center !py-2 text-xs capitalize ${cover.position === pos ? "!border-[var(--sun)] text-[var(--sun)]" : ""}`}
                    onClick={() => setCover({ position: pos })}
                  >
                    {pos}
                  </button>
                ))}
              </div>
            </div>

            {hasLogo && (
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={cover.logo !== false} onChange={(e) => setCover({ logo: e.target.checked })} />
                Mostrar el logo de la marca
              </label>
            )}

            <div className="flex flex-col gap-2 pt-1 sm:flex-row">
              {isPhone && (
                <button className="btn btn-primary flex-1 justify-center !py-2.5" disabled={busy} onClick={() => save(true)}>
                  <IconShare /> Guardar en el celular
                </button>
              )}
              <button
                className={`btn flex-1 justify-center !py-2.5 ${isPhone ? "" : "btn-primary"}`}
                disabled={busy}
                onClick={() => save(false)}
              >
                <IconDownload /> Descargar imagen
              </button>
            </div>
            {error && <p className="text-xs text-red-300">{error}</p>}
            <p className="text-[11px] text-[var(--muted)]">
              En Instagram: al publicar el Reel tocá «Editar portada» → «Agregar desde la galería». En TikTok: «Seleccionar
              portada» → «Subir». En YouTube: «Miniatura personalizada».
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
