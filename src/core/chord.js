// 和弦辨識：振幅頻譜 → 12 音級能量（chroma）→ 和弦樣板比對。
// 純函式，即時（AnalyserNode）和音檔（fft.js）共用。

import { NOTE_NAMES, freqToMidi } from "./notes.js";

/** 和弦種類：符號、中文名、組成音（相對根音的半音數） */
export const CHORD_TYPES = [
  { id: "maj", symbol: "", label: "大三和弦", intervals: [0, 4, 7] },
  { id: "min", symbol: "m", label: "小三和弦", intervals: [0, 3, 7] },
  { id: "dim", symbol: "dim", label: "減三和弦", intervals: [0, 3, 6] },
  { id: "aug", symbol: "aug", label: "增三和弦", intervals: [0, 4, 8] },
  { id: "sus2", symbol: "sus2", label: "掛二和弦", intervals: [0, 2, 7] },
  { id: "sus4", symbol: "sus4", label: "掛四和弦", intervals: [0, 5, 7] },
  { id: "7", symbol: "7", label: "屬七和弦", intervals: [0, 4, 7, 10] },
  { id: "maj7", symbol: "maj7", label: "大七和弦", intervals: [0, 4, 7, 11] },
  { id: "m7", symbol: "m7", label: "小七和弦", intervals: [0, 3, 7, 10] },
  { id: "m7b5", symbol: "m7♭5", label: "半減七和弦", intervals: [0, 3, 6, 10] },
];

/**
 * 振幅頻譜 → chroma（12 個音級，最大值正規化為 1）。只取局部峰值，減少雜訊。
 * @param {Float32Array} mag 振幅頻譜（長度 fftSize/2）
 * @param {number} sr 取樣率
 * @returns {{chroma: Float32Array, energy: number}} energy 是納入計算的峰值總能量
 */
export function chromaFromSpectrum(mag, sr, { minFreq = 60, maxFreq = 2100, a4 = 440 } = {}) {
  const chroma = new Float32Array(12);
  const binHz = sr / (mag.length * 2);
  const k0 = Math.max(2, Math.floor(minFreq / binHz));
  const k1 = Math.min(mag.length - 2, Math.ceil(maxFreq / binHz));
  let peakMax = 0;
  for (let k = k0; k <= k1; k++) peakMax = Math.max(peakMax, mag[k]);
  const floor = peakMax * 0.05;
  let energy = 0;
  for (let k = k0; k <= k1; k++) {
    const m = mag[k];
    if (m < floor || m < mag[k - 1] || m < mag[k + 1]) continue;
    // 拋物線內插求更準的頻率
    const a = mag[k - 1], c = mag[k + 1], d = a - 2 * m + c;
    const shift = d !== 0 ? (0.5 * (a - c)) / d : 0;
    const f = (k + shift) * binHz;
    const pc = ((Math.round(freqToMidi(f, a4)) % 12) + 12) % 12;
    chroma[pc] += m * m;
    energy += m * m;
  }
  let mx = 0;
  for (const v of chroma) mx = Math.max(mx, v);
  if (mx > 0) for (let i = 0; i < 12; i++) chroma[i] = Math.sqrt(chroma[i] / mx);
  return { chroma, energy };
}

/**
 * chroma → 最像的和弦。
 * @returns {{root:number, type:object, name:string, score:number} | null} score 0~1（餘弦相似度）
 */
export function detectChord(chroma, { minScore = 0.75 } = {}) {
  let norm = 0;
  for (const v of chroma) norm += v * v;
  norm = Math.sqrt(norm);
  if (norm === 0) return null;
  // 只有一兩個音明顯時不算和弦
  const strong = [...chroma].filter((v) => v > 0.35).length;
  if (strong < 3) return null;
  let best = null;
  for (let root = 0; root < 12; root++) {
    for (const type of CHORD_TYPES) {
      let dot = 0;
      for (const iv of type.intervals) dot += chroma[(root + iv) % 12] * (iv === 0 ? 1.1 : 1);
      const score = dot / (norm * Math.sqrt(type.intervals.length + 0.21));
      if (!best || score > best.score) best = { root, type, score };
    }
  }
  if (best.score < minScore) return null;
  best.name = chordName(best.root, best.type);
  return best;
}

export function chordName(root, type) {
  return NOTE_NAMES[root] + type.symbol;
}

/** 根音 MIDI + 和弦種類 → 組成音 MIDI */
export function chordNotes(rootMidi, typeId) {
  const type = CHORD_TYPES.find((t) => t.id === typeId) ?? CHORD_TYPES[0];
  return type.intervals.map((iv) => rootMidi + iv);
}
