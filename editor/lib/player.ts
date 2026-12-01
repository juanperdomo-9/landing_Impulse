"use client";

import { canvasSize, clipAt, clipStarts, contentDuration } from "./project";
import { drawFrame } from "./render";
import { sfxBuffer } from "./sfx";
import { store } from "./store";
import type { Asset, Project } from "./types";

interface VideoSlot {
  el: HTMLVideoElement;
  gain?: GainNode;
}

/**
 * Playback + export engine. Renders the project to a canvas and mixes audio with WebAudio.
 * Each video asset gets two <video> elements so the next clip can be pre-seeked while the
 * current one plays (seamless cuts).
 */
/** Thrown by exportVideo when the user presses "Detener". */
export class ExportCancelled extends Error {
  constructor() {
    super("Exportación cancelada");
    this.name = "ExportCancelled";
  }
}

export class Player {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  videos = new Map<string, VideoSlot[]>();
  images = new Map<string, HTMLImageElement>();
  buffers = new Map<string, AudioBuffer>();
  audio: AudioContext | null = null;
  master: GainNode | null = null;
  monitor: GainNode | null = null;
  recordDest: MediaStreamAudioDestinationNode | null = null;
  scheduled: AudioScheduledSourceNode[] = [];

  playing = false;
  time = 0;
  private clockStart = 0;
  private clockT0 = 0;
  private activeIdx = -1;
  private raf = 0;
  private lastPublish = 0;
  private onEnd: (() => void) | null = null;
  private destroyed = false;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d")!;
    this.loop = this.loop.bind(this);
    // make sure the canvas font is loaded (the canvas redraws every frame, so it shows up as soon as it's ready)
    document.fonts?.load('900 40px "Inter Variable"').catch(() => undefined);
    this.raf = requestAnimationFrame(this.loop);
  }

  destroy() {
    this.destroyed = true;
    cancelAnimationFrame(this.raf);
    this.stopAudio();
    this.videos.forEach((s) => s.forEach((v) => v.el.pause()));
    this.audio?.close();
  }

  get project(): Project {
    return store.get().project;
  }

  async addAsset(a: Asset) {
    if (a.kind === "video") {
      const mk = () => {
        const el = document.createElement("video");
        el.src = a.url;
        el.preload = "auto";
        el.playsInline = true;
        el.crossOrigin = "anonymous";
        const slot: VideoSlot = { el };
        if (this.audio) this.connectVideo(slot);
        return slot;
      };
      this.videos.set(a.id, [mk(), mk()]);
    } else if (a.kind === "image") {
      const img = new Image();
      img.src = a.url;
      await img.decode().catch(() => undefined);
      this.images.set(a.id, img);
    } else if (a.kind === "audio") {
      const ctx = this.ensureAudio();
      const buf = await ctx.decodeAudioData(await a.file.arrayBuffer());
      this.buffers.set(a.id, buf);
    }
  }

  ensureAudio(): AudioContext {
    if (!this.audio) {
      this.audio = new AudioContext();
      this.master = this.audio.createGain();
      this.monitor = this.audio.createGain();
      this.master.connect(this.monitor).connect(this.audio.destination);
      this.videos.forEach((slots) => slots.forEach((s) => this.connectVideo(s)));
    }
    if (this.audio.state === "suspended") this.audio.resume();
    return this.audio;
  }

  private connectVideo(slot: VideoSlot) {
    if (!this.audio || slot.gain) return;
    const src = this.audio.createMediaElementSource(slot.el);
    slot.gain = this.audio.createGain();
    src.connect(slot.gain).connect(this.master!);
  }

  private slotFor(index: number): VideoSlot | null {
    const c = this.project.clips[index];
    if (!c) return null;
    const slots = this.videos.get(c.assetId);
    return slots ? slots[index % 2] : null;
  }

  get duration() {
    return contentDuration(this.project);
  }

  seek(t: number) {
    const wasPlaying = this.playing;
    if (wasPlaying) this.pause();
    this.time = Math.max(0, Math.min(t, this.duration));
    this.activeIdx = -1;
    store.set({ time: this.time });
    if (wasPlaying) this.play();
  }

  play() {
    if (this.playing) return;
    if (this.time >= this.duration - 0.02) this.time = 0;
    this.ensureAudio();
    this.playing = true;
    this.clockStart = performance.now();
    this.clockT0 = this.time;
    this.activeIdx = -1;
    this.scheduleAudio(this.time);
    store.set({ playing: true });
  }

  pause() {
    if (!this.playing) return;
    this.playing = false;
    this.stopAudio();
    this.videos.forEach((s) => s.forEach((v) => v.el.pause()));
    store.set({ playing: false, time: this.time });
  }

  toggle() {
    if (this.playing) this.pause();
    else this.play();
  }

  private stopAudio() {
    for (const s of this.scheduled) {
      try {
        s.stop();
      } catch {
        /* already stopped */
      }
    }
    this.scheduled = [];
  }

  private async scheduleAudio(from: number) {
    const ctx = this.audio!;
    const now = ctx.currentTime + 0.03;
    for (const item of this.project.audio) {
      const end = item.start + item.duration;
      if (end <= from) continue;
      const buf =
        item.kind === "sfx" && item.sfx ? await sfxBuffer(item.sfx) : this.buffers.get(item.assetId ?? "");
      if (!buf || !this.playing) continue;
      const delay = Math.max(0, item.start - from);
      const into = Math.max(0, from - item.start);
      const remaining = item.duration - into;
      const src = ctx.createBufferSource();
      src.buffer = buf;
      let offset = item.offset + into;
      if (item.loop) {
        src.loop = true;
        offset = offset % buf.duration;
      } else if (offset >= buf.duration) continue;
      const g = ctx.createGain();
      const t0 = now + delay;
      const v = item.volume;
      // fades (in timeline coordinates)
      const fi = Math.max(0, item.fadeIn - into);
      g.gain.setValueAtTime(fi > 0 ? 0.0001 : v, t0);
      if (fi > 0) g.gain.linearRampToValueAtTime(v, t0 + fi);
      if (item.fadeOut > 0 && remaining > item.fadeOut) {
        g.gain.setValueAtTime(v, t0 + remaining - item.fadeOut);
        g.gain.linearRampToValueAtTime(0.0001, t0 + remaining);
      }
      src.connect(g).connect(this.master!);
      src.start(t0, offset, remaining);
      this.scheduled.push(src);
    }
  }

  private loop(now: number) {
    if (this.destroyed) return;
    this.raf = requestAnimationFrame(this.loop);
    const p = this.project;
    const { w, h } = canvasSize(p.aspect);
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }

    if (this.playing) {
      this.time = this.clockT0 + (now - this.clockStart) / 1000;
      if (this.time >= this.duration) {
        this.time = this.duration;
        this.pause();
        this.onEnd?.();
      }
    }

    const hit = clipAt(p, this.time);
    let video: HTMLVideoElement | null = null;
    if (hit) {
      const slot = this.slotFor(hit.index);
      if (slot) {
        video = slot.el;
        const target = hit.clip.in + (this.time - hit.start);
        if (slot.gain) slot.gain.gain.value = hit.clip.volume;
        if (this.playing) {
          if (this.activeIdx !== hit.index) {
            // switch clip
            this.videos.forEach((s) => s.forEach((v) => v.el !== video && v.el.pause()));
            if (Math.abs(video.currentTime - target) > 0.08) video.currentTime = target;
            video.play().catch(() => undefined);
            this.activeIdx = hit.index;
            const next = this.slotFor(hit.index + 1);
            const nc = p.clips[hit.index + 1];
            if (next && nc && next.el !== video) {
              next.el.pause();
              next.el.currentTime = nc.in;
            }
          } else if (video.seeking || video.readyState < 3) {
            // stall: freeze the clock while the video catches up
            this.clockStart += now - (this.lastFrame || now);
            this.time = this.clockT0 + (now - this.clockStart) / 1000;
          } else if (Math.abs(video.currentTime - target) > 0.3) {
            video.currentTime = target;
          }
        } else if (Math.abs(video.currentTime - target) > 0.02 && !video.seeking) {
          video.currentTime = target;
        }
      }
    }
    this.lastFrame = now;

    if (!video || video.readyState >= 2 || !hit) {
      drawFrame(this.ctx, { project: p, t: this.time, W: w, H: h, video, images: this.images });
    }

    if (this.playing && now - this.lastPublish > 100) {
      this.lastPublish = now;
      store.set({ time: this.time });
    }
  }
  private lastFrame = 0;

  /** Formats to record in, best first. avc1.640028 = H.264 High level 4.0, enough for 1080x1920
   * (the baseline 3.0 profile "avc1.42E01E" only goes up to SD and makes some encoders fail). */
  private static readonly MIMES = [
    "video/mp4;codecs=avc1.640028,mp4a.40.2",
    "video/mp4;codecs=avc1.4D4028,mp4a.40.2",
    "video/webm;codecs=vp9,opus",
    "video/webm;codecs=vp8,opus",
    "video/webm",
  ];
  /** Formats that already failed on this device (not tried again until the page reloads). */
  private badMimes = new Set<string>();
  private exportCancelled = false;

  /**
   * Real-time export: plays the whole timeline while recording canvas + mixed audio.
   * If the recorder fails halfway (some video encoders do), it starts over with the next format.
   */
  async exportVideo(onProgress: (p: number) => void): Promise<{ blob: Blob; ext: string }> {
    this.exportCancelled = false;
    const candidates = Player.MIMES.filter((m) => MediaRecorder.isTypeSupported(m) && !this.badMimes.has(m));
    if (!candidates.length) candidates.push("");
    let lastError: Error | null = null;
    for (const mime of candidates) {
      try {
        return await this.recordOnce(mime, onProgress);
      } catch (e) {
        if (this.exportCancelled) throw new ExportCancelled();
        lastError = e as Error;
        if (mime) this.badMimes.add(mime);
        onProgress(0); // next format: start the progress bar over
      }
    }
    throw lastError ?? new Error("Este navegador no puede grabar el video.");
  }

  private async recordOnce(mime: string, onProgress: (p: number) => void): Promise<{ blob: Blob; ext: string }> {
    this.pause();
    const ctx = this.ensureAudio();
    const dest = ctx.createMediaStreamDestination();
    this.recordDest = dest;
    this.master!.connect(dest);
    this.monitor!.gain.value = 0; // mute speakers while exporting

    const stream = new MediaStream([...this.canvas.captureStream(30).getVideoTracks(), ...dest.stream.getAudioTracks()]);
    const chunks: Blob[] = [];
    const state: { failure: Error | null } = { failure: null };
    let timer: ReturnType<typeof setInterval> | null = null;
    let rec: MediaRecorder | null = null;
    try {
      rec = new MediaRecorder(stream, { mimeType: mime || undefined, videoBitsPerSecond: 8_000_000 });
      const r = rec;
      r.ondataavailable = (e) => e.data.size && chunks.push(e.data);
      const stopped = new Promise<void>((res) => (r.onstop = () => res()));

      // prime first clip
      this.seek(0);
      const first = this.slotFor(0);
      if (first) {
        first.el.currentTime = this.project.clips[0].in;
        await new Promise((res) => setTimeout(res, 400));
      }

      // ends when the timeline reaches the end, the user presses "Detener", or the recorder fails
      const done = new Promise<void>((resolve) => {
        this.onEnd = resolve;
        r.onerror = (e) => {
          state.failure = (e as Event & { error?: Error }).error ?? new Error("Falló la grabación del video.");
          resolve();
        };
        // the recorder stopped on its own before the end (encoder crash without an error event)
        r.addEventListener("stop", () => {
          if (!state.failure && this.playing) state.failure = new Error("La grabación se cortó antes del final.");
          resolve();
        });
      });
      r.start(500);
      this.play();
      timer = setInterval(() => onProgress(Math.min(0.99, this.time / Math.max(0.01, this.duration))), 250);
      await done;
      this.pause();
      clearInterval(timer);
      timer = null;

      if (r.state !== "inactive") {
        await new Promise((res) => setTimeout(res, 300));
        r.stop();
      }
      // never wait forever for the recorder
      await Promise.race([stopped, new Promise((res) => setTimeout(res, 4000))]);

      if (this.exportCancelled) throw new ExportCancelled();
      if (state.failure) throw state.failure;
      if (!chunks.length) throw new Error("No se grabó nada.");
      onProgress(1);
      const type = (r.mimeType || mime || "video/webm").split(";")[0];
      return { blob: new Blob(chunks, { type }), ext: type.includes("mp4") ? "mp4" : "webm" };
    } finally {
      if (timer) clearInterval(timer);
      if (rec && rec.state !== "inactive") {
        try {
          rec.stop();
        } catch {
          /* already stopped */
        }
      }
      stream.getTracks().forEach((t) => t.stop());
      this.onEnd = null;
      try {
        this.master!.disconnect(dest);
      } catch {
        /* already disconnected */
      }
      this.recordDest = null;
      this.monitor!.gain.value = 1;
    }
  }

  /** "Detener": stops the export and discards it. */
  cancelExport() {
    this.exportCancelled = true;
    this.pause();
    this.onEnd?.();
  }

  /** Snapshot of the current frame (used to show the AI what the video looks like). */
  snapshot(maxSide = 384): string {
    const s = Math.min(1, maxSide / Math.max(this.canvas.width, this.canvas.height));
    const c = document.createElement("canvas");
    c.width = Math.round(this.canvas.width * s);
    c.height = Math.round(this.canvas.height * s);
    c.getContext("2d")!.drawImage(this.canvas, 0, 0, c.width, c.height);
    return c.toDataURL("image/jpeg", 0.7).split(",")[1];
  }

  private snapVideos = new Map<string, HTMLVideoElement>();

  private async snapVideo(assetId: string): Promise<HTMLVideoElement | null> {
    let v = this.snapVideos.get(assetId);
    if (!v) {
      const asset = store.get().assets.find((a) => a.id === assetId);
      if (!asset) return null;
      v = document.createElement("video");
      v.muted = true;
      v.playsInline = true;
      v.preload = "auto";
      v.crossOrigin = "anonymous";
      v.src = asset.url;
      this.snapVideos.set(assetId, v);
    }
    if (v.readyState < 2) {
      await new Promise<void>((res) => {
        const done = () => res();
        v!.addEventListener("loadeddata", done, { once: true });
        setTimeout(done, 4000);
      });
    }
    return v;
  }

  /**
   * One moment of the edited video at full size (used for the cover). `clean` hides the subtitles,
   * so the cover's own title is the only big text.
   */
  async frameCanvas(t: number, clean = true): Promise<HTMLCanvasElement> {
    const p = clean ? { ...this.project, cues: [] } : this.project;
    const { w, h } = canvasSize(p.aspect);
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const hit = clipAt(p, t);
    let video: HTMLVideoElement | null = null;
    if (hit) {
      video = await this.snapVideo(hit.clip.assetId);
      if (video) {
        const target = hit.clip.in + (t - hit.start);
        await new Promise<void>((res) => {
          const done = () => res();
          video!.addEventListener("seeked", done, { once: true });
          video!.currentTime = Math.min(Math.max(0, target), Math.max(0, (video!.duration || target) - 0.05));
          setTimeout(done, 2500);
        });
      }
    }
    drawFrame(canvas.getContext("2d")!, { project: p, t, W: w, H: h, video, images: this.images });
    return canvas;
  }

  /**
   * Renders the edited video (with texts, subtitles and effects) at the given timeline times,
   * without touching playback. Used so the AI can "see" the whole video.
   */
  async renderFrames(times: number[], maxSide = 360): Promise<{ t: number; data: string }[]> {
    const p = this.project;
    const { w, h } = canvasSize(p.aspect);
    const full = document.createElement("canvas");
    full.width = w;
    full.height = h;
    const fctx = full.getContext("2d")!;
    const s = Math.min(1, maxSide / Math.max(w, h));
    const small = document.createElement("canvas");
    small.width = Math.round(w * s);
    small.height = Math.round(h * s);
    const sctx = small.getContext("2d")!;
    const out: { t: number; data: string }[] = [];
    for (const t of times) {
      const hit = clipAt(p, t);
      let video: HTMLVideoElement | null = null;
      if (hit) {
        video = await this.snapVideo(hit.clip.assetId);
        if (video) {
          const target = hit.clip.in + (t - hit.start);
          await new Promise<void>((res) => {
            const done = () => res();
            video!.addEventListener("seeked", done, { once: true });
            video!.currentTime = Math.min(Math.max(0, target), Math.max(0, (video!.duration || target) - 0.05));
            setTimeout(done, 2500);
          });
        }
      }
      drawFrame(fctx, { project: p, t, W: w, H: h, video, images: this.images });
      sctx.drawImage(full, 0, 0, small.width, small.height);
      out.push({ t, data: small.toDataURL("image/jpeg", 0.7).split(",")[1] });
    }
    return out;
  }

  clipStarts() {
    return clipStarts(this.project);
  }
}

let instance: Player | null = null;
export const getPlayer = () => instance;
export const setPlayer = (p: Player | null) => {
  instance = p;
};
