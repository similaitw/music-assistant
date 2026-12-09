// 波形資料：每個音檔先算好「每 1/200 秒的最大／最小值」，畫圖時直接取用
const PPS = 200;
const cache = new WeakMap();

export function peaksOf(buffer) {
  if (cache.has(buffer)) return cache.get(buffer);
  const n = Math.ceil(buffer.duration * PPS);
  const step = buffer.sampleRate / PPS;
  const min = new Float32Array(n), max = new Float32Array(n);
  const chs = Array.from({ length: buffer.numberOfChannels }, (_, c) => buffer.getChannelData(c));
  for (let i = 0; i < n; i++) {
    let lo = 0, hi = 0;
    const a = Math.floor(i * step), b = Math.min(buffer.length, Math.floor((i + 1) * step));
    for (const d of chs) for (let j = a; j < b; j++) { const v = d[j]; if (v < lo) lo = v; if (v > hi) hi = v; }
    min[i] = lo; max[i] = hi;
  }
  const p = { min, max, pps: PPS };
  cache.set(buffer, p);
  return p;
}

/** 在 canvas 上畫片段的波形（offset~offset+duration 這一段） */
export function drawWave(canvas, buffer, offset, duration, color) {
  const dpr = window.devicePixelRatio || 1;
  const w = Math.max(1, Math.min(8000, Math.round(canvas.clientWidth * dpr)));
  const h = Math.max(1, Math.round(canvas.clientHeight * dpr));
  if (canvas.width !== w) canvas.width = w;
  if (canvas.height !== h) canvas.height = h;
  const g = canvas.getContext("2d");
  g.clearRect(0, 0, w, h);
  const { min, max, pps } = peaksOf(buffer);
  g.fillStyle = color;
  const mid = h / 2;
  for (let x = 0; x < w; x++) {
    const a = Math.floor((offset + (x / w) * duration) * pps);
    const b = Math.max(a + 1, Math.floor((offset + ((x + 1) / w) * duration) * pps));
    let lo = 0, hi = 0;
    for (let i = a; i < b && i < min.length; i++) { if (min[i] < lo) lo = min[i]; if (max[i] > hi) hi = max[i]; }
    const y1 = mid - hi * mid * 0.95, y2 = mid - lo * mid * 0.95;
    g.fillRect(x, y1, 1, Math.max(1, y2 - y1));
  }
}
