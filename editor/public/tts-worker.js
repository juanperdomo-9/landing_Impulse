// Text-to-speech worker: the free voice-over, generated fully in the browser.
//
// Main voice: Piper (rhasspy/piper-voices, MIT) — "Daniela", Argentine Spanish, much more natural than
// the old MMS voice. The model (~110 MB) is downloaded once and kept by the browser (OPFS).
// If Piper cannot load on this device, it falls back to the old MMS voice (Transformers.js).

// onnxruntime-web pinned to the version whose WASM files the library loads (cdnjs 1.18.0)
const PIPER_LIB = "https://esm.sh/@mintplex-labs/piper-tts-web@1.0.5?deps=onnxruntime-web@1.18.0";
const RHASSPY = "https://huggingface.co/rhasspy/piper-voices/resolve/main";
// voices that are not in the library's mirror are read from the original Piper repository
const EXTRA_VOICES = {
  "es_AR-daniela-high": "es/es_AR/daniela/high/es_AR-daniela-high.onnx",
};
const PIPER_VOICE = { es: "es_AR-daniela-high", en: "en_US-hfc_female-medium" };
const MMS_MODEL = { es: "Xenova/mms-tts-spa", en: "Xenova/mms-tts-eng" };

let piperP = null;
function loadPiper() {
  piperP ??= import(PIPER_LIB).then((piper) => {
    Object.assign(piper.PATH_MAP, EXTRA_VOICES);
    const extra = Object.values(EXTRA_VOICES).map((p) => `${piper.HF_BASE}/${p}`);
    const baseFetch = self.fetch.bind(self);
    self.fetch = (input, init) => {
      const url = typeof input === "string" ? input : input.url;
      if (extra.some((u) => url.startsWith(u))) return baseFetch(url.replace(piper.HF_BASE, RHASSPY), init);
      return baseFetch(input, init);
    };
    return piper;
  });
  piperP.catch(() => (piperP = null));
  return piperP;
}

/** WAV (16-bit PCM, as Piper returns it) → Float32 samples. */
async function wavToFloat(blob) {
  const buf = await blob.arrayBuffer();
  const view = new DataView(buf);
  const sampleRate = view.getUint32(24, true);
  // find the "data" chunk
  let p = 12;
  while (p < view.byteLength - 8) {
    const id = String.fromCharCode(view.getUint8(p), view.getUint8(p + 1), view.getUint8(p + 2), view.getUint8(p + 3));
    const size = view.getUint32(p + 4, true);
    if (id === "data") {
      const n = Math.floor(Math.min(size, view.byteLength - p - 8) / 2);
      const out = new Float32Array(n);
      for (let i = 0; i < n; i++) out[i] = view.getInt16(p + 8 + i * 2, true) / 32768;
      return { audio: out, sampling_rate: sampleRate };
    }
    p += 8 + size;
  }
  throw new Error("Audio de voz inválido");
}

async function speakPiper(id, texts, lang) {
  const piper = await loadPiper();
  const voiceId = PIPER_VOICE[lang] ?? PIPER_VOICE.es;
  const progress = (p) => {
    if (!p || !p.total || !/\.onnx$/.test(String(p.url))) return;
    self.postMessage({ type: "progress", id, progress: { status: "progress", file: "onnx/model.onnx", progress: (p.loaded * 100) / p.total } });
  };
  const out = [];
  for (let i = 0; i < texts.length; i++) {
    self.postMessage({ type: "status", id, status: texts.length > 1 ? `Generando voz ${i + 1} de ${texts.length}…` : "Generando la voz…" });
    const t = texts[i];
    if (!t) {
      out.push({ audio: new Float32Array(0), sampling_rate: 22050 });
      continue;
    }
    const wav = await piper.predict({ text: t, voiceId }, progress);
    out.push(await wavToFloat(wav));
  }
  return out;
}

// ---------- fallback: the old MMS voice ----------

let mmsLib = null;
const mmsVoices = new Map();
async function speakMms(id, texts, lang) {
  mmsLib ??= import("https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2");
  const { pipeline } = await mmsLib;
  const model = MMS_MODEL[lang] ?? MMS_MODEL.es;
  if (!mmsVoices.has(model)) {
    const progress_callback = (progress) => self.postMessage({ type: "progress", id, progress });
    mmsVoices.set(model, pipeline("text-to-speech", model, { device: "wasm", dtype: "q8", progress_callback }));
  }
  const tts = await mmsVoices.get(model);
  const out = [];
  for (let i = 0; i < texts.length; i++) {
    self.postMessage({ type: "status", id, status: `Generando voz ${i + 1} de ${texts.length}…` });
    const t = texts[i];
    if (!t) {
      out.push({ audio: new Float32Array(0), sampling_rate: 16000 });
      continue;
    }
    const r = await tts(t);
    out.push({ audio: new Float32Array(r.audio ?? r.data), sampling_rate: r.sampling_rate ?? 16000 });
  }
  return out;
}

self.onmessage = async (e) => {
  const { id, texts, lang = "es" } = e.data;
  try {
    self.postMessage({ type: "status", id, status: "Cargando la voz…" });
    let out;
    try {
      out = await speakPiper(id, texts, lang);
    } catch (err) {
      console.warn("Piper no disponible, uso la voz básica:", err);
      out = await speakMms(id, texts, lang);
    }
    self.postMessage({ type: "result", id, result: out }, out.map((o) => o.audio.buffer));
  } catch (err) {
    self.postMessage({ type: "error", id, error: String((err && err.message) || err) });
  }
};
