// 節奏分析：找第一個起音（第一拍）、估計速度

/** 10 ms 一格的 RMS 包絡 */
export function envelope(x, sr, frameSec = 0.01) {
  const n = Math.max(1, Math.round(frameSec * sr));
  const env = new Float32Array(Math.floor(x.length / n));
  for (let f = 0; f < env.length; f++) {
    let s = 0;
    for (let i = f * n; i < (f + 1) * n; i++) s += x[i] * x[i];
    env[f] = Math.sqrt(s / n);
  }
  return env;
}

/**
 * 第一個明顯起音的時間（秒），找不到回傳 null。
 * 門檻：比開頭的底噪大很多，且至少是最大音量的 1/10。
 */
export function detectFirstOnset(x, sr) {
  const env = envelope(x, sr);
  if (!env.length) return null;
  let max = 0;
  for (const v of env) max = Math.max(max, v);
  if (max < 1e-4) return null;
  const sorted = Array.from(env).sort((a, b) => a - b);
  const floor = sorted[Math.floor(sorted.length * 0.05)];
  const th = Math.max(max * 0.1, floor * 6);
  for (let f = 0; f < env.length; f++) {
    if (env[f] >= th) {
      // 往回找到開始上升的位置
      let g = f;
      while (g > 0 && env[g - 1] < env[g] && env[g - 1] > floor * 2) g--;
      return (g * Math.round(0.01 * sr)) / sr;
    }
  }
  return null;
}

/** 估計 BPM（60–200），用起音強度的自相關。回傳 { bpm, confidence } 或 null */
export function estimateTempo(x, sr) {
  const env = envelope(x, sr);
  if (env.length < 300) return null;
  const flux = new Float32Array(env.length);
  for (let i = 1; i < env.length; i++) flux[i] = Math.max(0, env[i] - env[i - 1]);
  const mean = flux.reduce((a, b) => a + b, 0) / flux.length;
  for (let i = 0; i < flux.length; i++) flux[i] -= mean;
  const fps = 100;
  const minLag = Math.floor((60 / 200) * fps), maxLag = Math.ceil((60 / 60) * fps);
  let best = 0, bestLag = 0, zero = 0;
  for (let i = 0; i < flux.length; i++) zero += flux[i] * flux[i];
  const scores = [];
  for (let lag = minLag; lag <= maxLag; lag++) {
    let s = 0;
    for (let i = lag; i < flux.length; i++) s += flux[i] * flux[i - lag];
    // 偏好 80–160 BPM 一帶，減少抓到一半或兩倍
    const bpm = (60 * fps) / lag;
    const w = Math.exp(-0.5 * (Math.log2(bpm / 115) / 0.9) ** 2);
    scores[lag] = s;
    if (s * w > best) { best = s * w; bestLag = lag; }
  }
  if (!bestLag || zero <= 0) return null;
  // 拋物線內插求小數 lag
  const a = scores[bestLag - 1] ?? scores[bestLag], b = scores[bestLag], c = scores[bestLag + 1] ?? scores[bestLag];
  const d = a - 2 * b + c;
  const lag = bestLag + (d ? (0.5 * (a - c)) / d : 0);
  return { bpm: Math.round(((60 * fps) / lag) * 10) / 10, confidence: Math.max(0, Math.min(1, b / zero)) };
}
