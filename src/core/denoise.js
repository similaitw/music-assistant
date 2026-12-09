// 降噪：頻譜減法（STFT），先從「只有雜訊」的片段學噪音輪廓，再把每個頻帶壓下去。
// 純函式，離線處理一段取樣。

import { fft } from "./fft.js";

const N = 2048, HOP = 512;

function sqrtHann(n) {
  const w = new Float64Array(n);
  for (let i = 0; i < n; i++) w[i] = Math.sqrt(0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n));
  return w;
}
const WIN = sqrtHann(N);

/** 從雜訊樣本算出每個頻帶的平均振幅（長度 N/2+1） */
export function noiseProfile(noise) {
  const prof = new Float64Array(N / 2 + 1);
  const re = new Float64Array(N), im = new Float64Array(N);
  let frames = 0;
  for (let pos = 0; pos + N <= noise.length; pos += HOP) {
    for (let i = 0; i < N; i++) { re[i] = noise[pos + i] * WIN[i]; im[i] = 0; }
    fft(re, im);
    for (let k = 0; k <= N / 2; k++) prof[k] += Math.hypot(re[k], im[k]);
    frames++;
  }
  if (!frames) throw new Error("雜訊樣本太短（至少要 0.05 秒）");
  for (let k = 0; k <= N / 2; k++) prof[k] /= frames;
  return prof;
}

/**
 * @param {Float32Array} x 要處理的取樣
 * @param {Float64Array} profile noiseProfile() 的結果
 * @param {{amount?: number, floor?: number}} o amount 0~1 強度；floor 最多壓到原本的幾倍（避免「水聲」）
 * @returns {Float32Array}
 */
export function denoise(x, profile, { amount = 0.7, floor = 0.08 } = {}) {
  const len = x.length;
  const padded = new Float32Array(len + 2 * N);
  padded.set(x, N);
  const out = new Float64Array(padded.length);
  const norm = new Float64Array(padded.length);
  const re = new Float64Array(N), im = new Float64Array(N);
  const over = 1 + amount * 1.5; // 過度減法係數
  const prevGain = new Float64Array(N / 2 + 1).fill(1);
  for (let pos = 0; pos + N <= padded.length; pos += HOP) {
    for (let i = 0; i < N; i++) { re[i] = padded[pos + i] * WIN[i]; im[i] = 0; }
    fft(re, im);
    for (let k = 0; k <= N / 2; k++) {
      const mag = Math.hypot(re[k], im[k]);
      let g = mag > 1e-12 ? 1 - (over * profile[k]) / mag : 0;
      g = Math.max(floor, g);
      g = 1 - amount * (1 - g); // amount 0 = 不處理
      // 時間平滑：增益變小時慢一點、變大時快一點，減少殘響般的雜音
      g = g < prevGain[k] ? prevGain[k] * 0.5 + g * 0.5 : g;
      prevGain[k] = g;
      re[k] *= g; im[k] *= g;
      if (k > 0 && k < N / 2) { re[N - k] = re[k]; im[N - k] = -im[k]; }
    }
    fft(re, im, true);
    for (let i = 0; i < N; i++) {
      out[pos + i] += re[i] * WIN[i];
      norm[pos + i] += WIN[i] * WIN[i];
    }
  }
  const y = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    const n = norm[i + N];
    y[i] = n > 1e-9 ? out[i + N] / n : 0;
  }
  return y;
}
