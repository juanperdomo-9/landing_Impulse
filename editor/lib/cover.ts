"use client";

import { loadFont } from "./brand";
import { getPlayer } from "./player";
import { contentDuration } from "./project";
import { fontStack } from "./render";
import { store } from "./store";
import type { Cover, CoverStyle } from "./types";

/**
 * Cover image (thumbnail) for Reels / TikTok / YouTube: one moment of the edited video, without the
 * subtitles, with a big title in the brand colors and typography.
 */

export const COVER_STYLES: { id: CoverStyle; label: string; hint: string }[] = [
  { id: "impacto", label: "Impacto", hint: "Título grande sobre un degradé oscuro" },
  { id: "caja", label: "Cajas", hint: "Cada línea en una caja del color de tu marca" },
  { id: "limpio", label: "Limpio", hint: "Solo el texto con sombra, sin fondo" },
];

/** A sensible starting cover: a moment near the start and the project name as title. */
export function defaultCover(): Cover {
  const s = store.get();
  const dur = contentDuration(s.project);
  const name = s.projectName && s.projectName !== "Proyecto sin título" ? s.projectName : "";
  return {
    t: dur > 0 ? Math.min(dur - 0.05, Math.max(0.5, dur * 0.25)) : 0,
    title: name,
    subtitle: "",
    style: "impacto",
    position: "abajo",
    logo: true,
  };
}

const hex = (c: string | undefined, fallback: string) => (c && /^#[0-9a-f]{6}$/i.test(c) ? c : fallback);

/** Black or white, whichever reads better on `bg`. */
function contrastOn(bg: string) {
  const n = parseInt(bg.slice(1), 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  return 0.299 * r + 0.587 * g + 0.114 * b > 160 ? "#111111" : "#ffffff";
}

type Word = { text: string; accent: boolean };

/** "LO QUE [NADIE] TE DICE" → words, with the ones in brackets marked as accent. */
function parseTitle(title: string, upper: boolean): Word[] {
  const words: Word[] = [];
  const re = /\[([^\]]+)\]|([^\s[\]]+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(title))) {
    const accent = !!m[1];
    for (const w of (m[1] ?? m[2]).split(/\s+/).filter(Boolean)) words.push({ text: upper ? w.toUpperCase() : w, accent });
  }
  return words;
}

/** Splits the words into lines that fit `maxW` at the given font. */
function wrap(ctx: CanvasRenderingContext2D, words: Word[], maxW: number): Word[][] {
  const lines: Word[][] = [];
  let line: Word[] = [];
  for (const w of words) {
    const test = [...line, w].map((x) => x.text).join(" ");
    if (line.length && ctx.measureText(test).width > maxW) {
      lines.push(line);
      line = [w];
    } else line.push(w);
  }
  if (line.length) lines.push(line);
  return lines;
}

function loadImage(src: string): Promise<HTMLImageElement | null> {
  return new Promise((res) => {
    const img = new Image();
    img.onload = () => res(img);
    img.onerror = () => res(null);
    img.src = src;
  });
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/** Draws the cover at full video size. */
export async function renderCover(cover: Cover): Promise<HTMLCanvasElement> {
  const player = getPlayer();
  if (!player) throw new Error("El editor todavía no está listo.");
  const canvas = await player.frameCanvas(cover.t, true);
  const ctx = canvas.getContext("2d")!;
  const W = canvas.width;
  const H = canvas.height;
  const s = store.get();
  const brand = s.brand;
  const accent = hex(brand?.primary ?? s.project.brandColor, "#FF7A1A");
  const accent2 = hex(brand?.secondary, "#FFC93C");
  const family = brand?.titleFont || brand?.font || s.project.font || "";
  if (family) await loadFont(family, brand?.fonts ?? []).catch(() => false);
  const font = fontStack(family);

  const short = Math.min(W, H);
  const upper = cover.style !== "limpio";
  const words = parseTitle(cover.title.trim(), upper);
  const maxW = W * 0.86;

  // biggest size where the title fits in 4 lines
  let size = Math.round(short * (W < H ? 0.13 : 0.1));
  let lines: Word[][] = [];
  for (; size > short * 0.05; size -= 4) {
    ctx.font = `900 ${size}px ${font}`;
    lines = wrap(ctx, words, maxW);
    if (lines.length <= 4 && lines.every((l) => ctx.measureText(l.map((w) => w.text).join(" ")).width <= maxW)) break;
  }
  const lineH = size * (cover.style === "caja" ? 1.32 : 1.08);
  const subSize = Math.round(short * 0.045);
  const sub = (cover.subtitle ?? "").trim();
  const blockH = lines.length * lineH + (sub ? subSize * 1.9 : 0);
  const margin = H * 0.1;
  const top =
    cover.position === "arriba" ? margin + (cover.logo && brand?.logo ? short * 0.12 : 0) : cover.position === "centro" ? (H - blockH) / 2 : H - margin - blockH;

  // background behind the text
  if (cover.style === "impacto" && lines.length) {
    const pad = H * 0.16;
    const y0 = Math.max(0, top - pad);
    const y1 = Math.min(H, top + blockH + pad);
    const g = ctx.createLinearGradient(0, y0, 0, y1);
    const dark = "rgba(0,0,0,0.78)";
    if (cover.position === "abajo") {
      g.addColorStop(0, "rgba(0,0,0,0)");
      g.addColorStop(0.45, dark);
      g.addColorStop(1, dark);
    } else if (cover.position === "arriba") {
      g.addColorStop(0, dark);
      g.addColorStop(0.55, dark);
      g.addColorStop(1, "rgba(0,0,0,0)");
    } else {
      g.addColorStop(0, "rgba(0,0,0,0)");
      g.addColorStop(0.3, dark);
      g.addColorStop(0.7, dark);
      g.addColorStop(1, "rgba(0,0,0,0)");
    }
    ctx.fillStyle = g;
    ctx.fillRect(0, y0, W, y1 - y0);
  }

  // title
  ctx.textBaseline = "middle";
  ctx.font = `900 ${size}px ${font}`;
  const space = ctx.measureText(" ").width;
  lines.forEach((line, i) => {
    const cy = top + i * lineH + lineH / 2;
    const widths = line.map((w) => ctx.measureText(w.text).width);
    const total = widths.reduce((a, b) => a + b, 0) + space * (line.length - 1);
    let x = (W - total) / 2;
    if (cover.style === "caja") {
      const padX = size * 0.28;
      ctx.fillStyle = accent;
      roundRect(ctx, x - padX, cy - lineH * 0.46, total + padX * 2, lineH * 0.92, size * 0.18);
      ctx.fill();
    }
    line.forEach((w, k) => {
      if (cover.style === "caja") ctx.fillStyle = w.accent ? contrastOn(accent) === "#ffffff" ? accent2 : "#111111" : contrastOn(accent);
      else ctx.fillStyle = w.accent ? accent : "#ffffff";
      if (cover.style !== "caja") {
        ctx.shadowColor = "rgba(0,0,0,0.65)";
        ctx.shadowBlur = size * (cover.style === "limpio" ? 0.35 : 0.15);
        ctx.shadowOffsetY = size * 0.05;
      }
      ctx.fillText(w.text, x, cy);
      ctx.shadowColor = "transparent";
      ctx.shadowBlur = 0;
      ctx.shadowOffsetY = 0;
      x += widths[k] + space;
    });
  });

  // subtitle
  if (sub) {
    ctx.font = `700 ${subSize}px ${font}`;
    ctx.fillStyle = "#ffffff";
    ctx.shadowColor = "rgba(0,0,0,0.7)";
    ctx.shadowBlur = subSize * 0.4;
    const y = top + lines.length * lineH + subSize * 1.05;
    let text = sub;
    while (ctx.measureText(text).width > maxW && text.length > 4) text = `${text.slice(0, -2).trimEnd()}…`;
    ctx.fillText(text, (W - ctx.measureText(text).width) / 2, y);
    ctx.shadowColor = "transparent";
    ctx.shadowBlur = 0;
  }

  // brand logo, top left
  if (cover.logo !== false && brand?.logo) {
    const img = await loadImage(brand.logo);
    if (img) {
      const lw = short * 0.2;
      const lh = (img.height / img.width) * lw;
      const p = short * 0.05;
      ctx.drawImage(img, p, p, lw, lh);
    }
  }
  return canvas;
}

/** The cover as a JPEG file, ready to download or share. */
export async function coverFile(cover: Cover): Promise<File> {
  const canvas = await renderCover(cover);
  const blob = await new Promise<Blob>((res, rej) =>
    canvas.toBlob((b) => (b ? res(b) : rej(new Error("No se pudo crear la imagen."))), "image/jpeg", 0.92),
  );
  const base = (store.get().projectName || "video")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^\w-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase()
    .slice(0, 40) || "video";
  return new File([blob], `${base}-portada.jpg`, { type: "image/jpeg" });
}

/** Saves the cover in the project (autosaved with it). Not part of undo history. */
export function setCover(patch: Partial<Cover>) {
  const p = store.get().project;
  store.set({ project: { ...p, cover: { ...(p.cover ?? defaultCover()), ...patch } } });
}
