// 基本的實數 FFT（radix-2），給離線分析音檔用；即時分析用 AnalyserNode 就好。

const windows = new Map();

/** Hann 視窗（同長度會快取） */
export function hann(n) {
  if (!windows.has(n)) {
    const w = new Float32Array(n);
    for (let i = 0; i < n; i++) w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1));
    windows.set(n, w);
  }
  return windows.get(n);
}

/**
 * 原地複數 FFT（radix-2）。inverse=true 時做反轉換（含 1/n）。
 * @param {Float64Array|Float32Array} re 實部
 * @param {Float64Array|Float32Array} im 虛部
 */
export function fft(re, im, inverse = false) {
  const n = re.length;
  if (n & (n - 1)) throw new Error("FFT 長度必須是 2 的次方");
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      let t = re[i]; re[i] = re[j]; re[j] = t;
      t = im[i]; im[i] = im[j]; im[j] = t;
    }
  }
  const sign = inverse ? 1 : -1;
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (sign * 2 * Math.PI) / len;
    const wr = Math.cos(ang), wi = Math.sin(ang);
    const half = len >> 1;
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < half; k++) {
        const a = i + k, b = a + half;
        const tr = re[b] * cr - im[b] * ci;
        const ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr; im[b] = im[a] - ti;
        re[a] += tr; im[a] += ti;
        const nr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr; cr = nr;
      }
    }
  }
  if (inverse) for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n; }
}

/**
 * 回傳振幅頻譜（長度 n/2）。n 必須是 2 的次方。
 * @param {Float32Array} input 時域取樣（會先乘 Hann 視窗）
 */
export function magnitudeSpectrum(input) {
  const n = input.length;
  const w = hann(n);
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  for (let i = 0; i < n; i++) re[i] = input[i] * w[i];
  fft(re, im);
  const mag = new Float32Array(n / 2);
  for (let k = 0; k < n / 2; k++) mag[k] = Math.hypot(re[k], im[k]) * (2 / n);
  return mag;
}

/** AnalyserNode 的 dB 頻譜 → 線性振幅 */
export function dbToMagnitudes(db, out = new Float32Array(db.length)) {
  for (let i = 0; i < db.length; i++) out[i] = db[i] > -200 ? 10 ** (db[i] / 20) : 0;
  return out;
}
