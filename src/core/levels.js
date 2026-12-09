// 音量量測：dBFS、A 加權、等效連續音量（Leq）

/** 振幅（RMS 或峰值）→ dBFS，0 dBFS 是數位滿刻度 */
export const toDb = (amp) => 20 * Math.log10(Math.max(amp, 1e-10));

/** 峰值 */
export function peak(buf) {
  let p = 0;
  for (let i = 0; i < buf.length; i++) {
    const a = Math.abs(buf[i]);
    if (a > p) p = a;
  }
  return p;
}

/** IEC 61672 A 加權（線性振幅增益，1 kHz ≈ 1） */
export function aWeight(f) {
  const f2 = f * f;
  const ra =
    (12194 ** 2 * f2 * f2) /
    ((f2 + 20.6 ** 2) * Math.sqrt((f2 + 107.7 ** 2) * (f2 + 737.9 ** 2)) * (f2 + 12194 ** 2));
  return ra * 1.2589; // +2.0 dB，讓 1 kHz 為 0 dB
}

/**
 * 由振幅頻譜算出「A 加權相對未加權」差多少 dB，
 * 加到未加權的 dB 上就得到 dB(A)。安靜時回傳 0。
 */
export function aWeightingOffset(mag, sr) {
  const binHz = sr / (mag.length * 2);
  let raw = 0, weighted = 0;
  for (let k = 1; k < mag.length; k++) {
    const p = mag[k] * mag[k];
    raw += p;
    const g = aWeight(k * binHz);
    weighted += p * g * g;
  }
  return raw > 1e-20 ? 10 * Math.log10(weighted / raw) : 0;
}

/** 等效連續音量 Leq：以能量平均，而不是直接平均 dB */
export class LeqMeter {
  constructor() { this.reset(); }
  reset() {
    this.sum = 0; this.count = 0; this.min = Infinity; this.max = -Infinity;
  }
  add(db) {
    this.sum += 10 ** (db / 10);
    this.count++;
    this.min = Math.min(this.min, db);
    this.max = Math.max(this.max, db);
  }
  get leq() {
    return this.count ? 10 * Math.log10(this.sum / this.count) : -Infinity;
  }
}
