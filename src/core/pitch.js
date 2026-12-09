// 音高偵測：McLeod Pitch Method（NSDF），從 jianpu-private 的唱歌轉譜抽出來共用。
// detectPitch 是純函式，可以在 Node 測試；PitchTracker 負責接麥克風定時取樣。

import { createMicAnalyser, getAudioContext } from "./audio.js";
import { freqToMidi } from "./notes.js";

/**
 * 從一段波形估計基頻。
 * @param {Float32Array} x 時域取樣
 * @param {number} sr 取樣率
 * @param {{minFreq?: number, maxFreq?: number}} [range]
 * @returns {{freq: number, clarity: number} | null} clarity 0~1，越接近 1 越像純音高
 */
export function detectPitch(x, sr, range = {}) {
  const minFreq = range.minFreq ?? 60;
  const maxFreq = range.maxFreq ?? 1500;
  let n = x.length, y = x, rate = sr;
  // 高取樣率先降一半，運算量少四倍，人聲和一般樂器都夠用
  if (sr >= 32000 && maxFreq <= 2000) {
    const m = n >> 1;
    y = new Float32Array(m);
    for (let i = 0; i < m; i++) y[i] = (x[2 * i] + x[2 * i + 1]) * 0.5;
    n = m; rate = sr / 2;
  }
  const maxLag = Math.min(n - 2, Math.floor(rate / minFreq));
  const minLag = Math.max(2, Math.floor(rate / maxFreq));
  const pre = new Float64Array(n + 1);
  for (let j = 0; j < n; j++) pre[j + 1] = pre[j] + y[j] * y[j];
  const nsdf = new Float32Array(maxLag + 1);
  for (let t = 0; t <= maxLag; t++) {
    const mp = pre[n - t] + (pre[n] - pre[t]);
    let r = 0;
    for (let j = 0, e = n - t; j < e; j++) r += y[j] * y[j + t];
    nsdf[t] = mp > 1e-9 ? (2 * r) / mp : 0;
  }
  // 找每段正值區間的最高點（key maxima）
  let t = 1;
  while (t < maxLag && nsdf[t] > 0) t++;
  const peaks = [];
  while (t < maxLag) {
    while (t < maxLag && nsdf[t] <= 0) t++;
    let best = -1, bv = -2;
    while (t < maxLag && nsdf[t] > 0) {
      if (nsdf[t] > bv) { bv = nsdf[t]; best = t; }
      t++;
    }
    if (best >= minLag) peaks.push(best);
  }
  if (!peaks.length) return null;
  let mx = 0;
  for (const p of peaks) mx = Math.max(mx, nsdf[p]);
  const p = peaks.find((q) => nsdf[q] >= 0.9 * mx);
  // 拋物線內插，求更精確的週期
  const a = nsdf[p - 1], b = nsdf[p], c = nsdf[p + 1], d = a - 2 * b + c;
  const shift = d !== 0 ? (0.5 * (a - c)) / d : 0;
  return { freq: rate / (p + shift), clarity: nsdf[p] };
}

/** 均方根音量 */
export function rms(buf) {
  let s = 0;
  for (let i = 0; i < buf.length; i++) s += buf[i] * buf[i];
  return Math.sqrt(s / buf.length);
}

/**
 * 接麥克風持續偵測音高。
 * const tr = new PitchTracker({ onPitch: (r) => ... }); await tr.start(); tr.stop();
 * onPitch 收到 { freq, midi, clarity, rms, time }，沒聲音或音高不清楚時 freq/midi 為 null。
 */
export class PitchTracker {
  constructor({ onPitch, fftSize = 2048, interval = 30, minRms = 0.01, minClarity = 0.9, a4 = 440, minFreq, maxFreq } = {}) {
    Object.assign(this, { onPitch, fftSize, interval, minRms, minClarity, a4, minFreq, maxFreq });
    this.analyser = null;
    this.timer = null;
  }

  async start() {
    if (this.timer) return;
    this.analyser = await createMicAnalyser(this.fftSize);
    const buf = new Float32Array(this.analyser.fftSize);
    const sr = getAudioContext().sampleRate;
    this.timer = setInterval(() => {
      this.analyser.getFloatTimeDomainData(buf);
      const level = rms(buf);
      let freq = null, midi = null, clarity = 0;
      if (level >= this.minRms) {
        const p = detectPitch(buf, sr, { minFreq: this.minFreq, maxFreq: this.maxFreq });
        if (p && p.clarity >= this.minClarity) {
          freq = p.freq; clarity = p.clarity; midi = freqToMidi(freq, this.a4);
        }
      }
      this.onPitch?.({ freq, midi, clarity, rms: level, time: getAudioContext().currentTime });
    }, this.interval);
  }

  stop() {
    clearInterval(this.timer);
    this.timer = null;
    if (this.analyser) this.analyser.disconnect();
    this.analyser = null;
  }

  get running() {
    return !!this.timer;
  }
}
