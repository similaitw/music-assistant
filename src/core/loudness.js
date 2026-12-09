// 響度量測：ITU-R BS.1770-4／EBU R128（整合響度 LUFS、短期最大值、響度範圍 LRA、真峰值）

/** K 加權的兩段雙二階濾波器係數（依取樣率計算） */
export function kWeightingCoefs(fs) {
  // 第一段：高頻擱架
  let f0 = 1681.974450955533, G = 3.999843853973347, Q = 0.7071752369554196;
  let K = Math.tan((Math.PI * f0) / fs);
  const Vh = 10 ** (G / 20), Vb = Vh ** 0.4996667741545416;
  let a0 = 1 + K / Q + K * K;
  const s1 = {
    b: [(Vh + (Vb * K) / Q + K * K) / a0, (2 * (K * K - Vh)) / a0, (Vh - (Vb * K) / Q + K * K) / a0],
    a: [(2 * (K * K - 1)) / a0, (1 - K / Q + K * K) / a0],
  };
  // 第二段：高通
  f0 = 38.13547087602444; Q = 0.5003270373238773;
  K = Math.tan((Math.PI * f0) / fs);
  a0 = 1 + K / Q + K * K;
  const s2 = { b: [1, -2, 1], a: [(2 * (K * K - 1)) / a0, (1 - K / Q + K * K) / a0] };
  return [s1, s2];
}

function biquad(x, { b, a }) {
  const y = new Float32Array(x.length);
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < x.length; i++) {
    const v = b[0] * x[i] + b[1] * x1 + b[2] * x2 - a[0] * y1 - a[1] * y2;
    x2 = x1; x1 = x[i]; y2 = y1; y1 = v; y[i] = v;
  }
  return y;
}

const toLufs = (ms) => -0.691 + 10 * Math.log10(Math.max(ms, 1e-20));

/** 各區塊（長度 blockSec、每 stepSec 一個）的通道加總均方值 */
function blockPowers(kch, fs, blockSec, stepSec) {
  const bl = Math.round(blockSec * fs), st = Math.round(stepSec * fs), len = kch[0].length;
  const out = [];
  for (let s = 0; s + bl <= len; s += st) {
    let sum = 0;
    for (const c of kch) {
      let e = 0;
      for (let i = s; i < s + bl; i++) e += c[i] * c[i];
      sum += e / bl;
    }
    out.push(sum);
  }
  return out;
}

/**
 * @param {Float32Array[]} channels 各聲道取樣（左、右…，環繞聲道權重先不處理）
 * @param {number} fs 取樣率
 * @returns {{integrated:number, shortTermMax:number, momentaryMax:number, lra:number, truePeak:number, samplePeak:number}}
 */
export function measureLoudness(channels, fs) {
  const [s1, s2] = kWeightingCoefs(fs);
  const kch = channels.map((c) => biquad(biquad(c, s1), s2));
  // 整合響度：400 ms 區塊、75% 重疊，絕對門檻 -70、相對門檻 -10 LU
  const blocks = blockPowers(kch, fs, 0.4, 0.1);
  const abs = blocks.filter((p) => toLufs(p) > -70);
  let integrated = -Infinity;
  if (abs.length) {
    const rel = toLufs(abs.reduce((a, b) => a + b, 0) / abs.length) - 10;
    const gated = abs.filter((p) => toLufs(p) > rel);
    if (gated.length) integrated = toLufs(gated.reduce((a, b) => a + b, 0) / gated.length);
  }
  const momentaryMax = blocks.length ? toLufs(Math.max(...blocks)) : -Infinity;
  // 短期響度（3 秒）與 LRA
  const st = blockPowers(kch, fs, 3, 1).map(toLufs);
  const shortTermMax = st.length ? Math.max(...st) : -Infinity;
  let lra = 0;
  const stAbs = st.filter((l) => l > -70);
  if (stAbs.length > 1) {
    const meanPow = stAbs.reduce((a, l) => a + 10 ** ((l + 0.691) / 10), 0) / stAbs.length;
    const relGate = toLufs(meanPow) - 20;
    const g = stAbs.filter((l) => l > relGate).sort((a, b) => a - b);
    if (g.length > 1) lra = g[Math.floor((g.length - 1) * 0.95)] - g[Math.floor((g.length - 1) * 0.1)];
  }
  let samplePeak = 0;
  for (const c of channels) for (let i = 0; i < c.length; i++) samplePeak = Math.max(samplePeak, Math.abs(c[i]));
  return { integrated, shortTermMax, momentaryMax, lra, truePeak: truePeakDb(channels), samplePeak: 20 * Math.log10(Math.max(samplePeak, 1e-10)) };
}

// 真峰值：4 倍超取樣（加窗 sinc 內插）
const TP_TAPS = 12, TP_OS = 4;
const TP_KERNEL = (() => {
  const k = [];
  for (let p = 1; p < TP_OS; p++) {
    const frac = p / TP_OS, row = [];
    for (let t = -TP_TAPS + 1; t <= TP_TAPS; t++) {
      const x = t - frac;
      const sinc = Math.sin(Math.PI * x) / (Math.PI * x);
      const w = 0.5 + 0.5 * Math.cos((Math.PI * x) / TP_TAPS);
      row.push(sinc * w);
    }
    k.push(row);
  }
  return k;
})();

export function truePeakDb(channels) {
  let peak = 0;
  for (const c of channels) {
    for (let i = 0; i < c.length; i++) {
      const a = Math.abs(c[i]);
      if (a > peak) peak = a;
      // 只有在附近已經夠大的地方才內插，省時間
      if (a < peak * 0.5 || i < TP_TAPS || i + TP_TAPS >= c.length) continue;
      for (const row of TP_KERNEL) {
        let v = 0;
        for (let t = 0; t < row.length; t++) v += row[t] * c[i + t - TP_TAPS + 1];
        if (Math.abs(v) > peak) peak = Math.abs(v);
      }
    }
  }
  return 20 * Math.log10(Math.max(peak, 1e-10));
}
