import { test } from "node:test";
import assert from "node:assert/strict";
import { fft } from "../src/core/fft.js";
import { noiseProfile, denoise } from "../src/core/denoise.js";
import { measureLoudness } from "../src/core/loudness.js";
import { encodeWav } from "../src/core/wav.js";
import { detectFirstOnset, estimateTempo } from "../src/core/tempo.js";

const sr = 48000;
const sine = (f, sec, amp = 1, rate = sr) => Float32Array.from({ length: Math.round(sec * rate) }, (_, i) => amp * Math.sin((2 * Math.PI * f * i) / rate));
let seed = 1;
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
const noise = (sec, amp) => Float32Array.from({ length: Math.round(sec * sr) }, () => amp * rnd());
const rms = (x, a = 0, b = x.length) => { let s = 0; for (let i = a; i < b; i++) s += x[i] * x[i]; return Math.sqrt(s / (b - a)); };

test("FFT 正反轉換還原", () => {
  const re = Float64Array.from({ length: 64 }, (_, i) => Math.sin(i) + i * 0.01), im = new Float64Array(64);
  const orig = re.slice();
  fft(re, im); fft(re, im, true);
  for (let i = 0; i < 64; i++) assert.ok(Math.abs(re[i] - orig[i]) < 1e-9);
});

test("降噪：雜訊明顯變小，音樂本身大致保留", () => {
  const n = noise(2, 0.05), tone = sine(440, 2, 0.3);
  const mix = n.map((v, i) => v + tone[i]);
  const prof = noiseProfile(noise(1, 0.05));
  const out = denoise(mix, prof, { amount: 0.9 });
  // 和純音相減，看殘差（雜訊）降了多少
  const before = rms(mix.map((v, i) => v - tone[i]), 4800, 91200);
  const after = rms(out.map((v, i) => v - tone[i]), 4800, 91200);
  assert.ok(20 * Math.log10(before / after) > 8, `只降了 ${(20 * Math.log10(before / after)).toFixed(1)} dB`);
  const keep = 20 * Math.log10(rms(out, 4800, 91200) / rms(tone, 4800, 91200));
  assert.ok(Math.abs(keep) < 1.5, `音量變了 ${keep.toFixed(2)} dB`);
  // amount 0 幾乎不變
  const same = denoise(mix, prof, { amount: 0 });
  assert.ok(rms(same.map((v, i) => v - mix[i]), 4800, 91200) < 1e-3);
});

test("LUFS：EBU 3341 測試訊號（1 kHz 立體聲 -23 dBFS → -23 LUFS）", () => {
  const a = 10 ** (-23 / 20);
  const s = sine(1000, 10, a);
  const r = measureLoudness([s, s], sr);
  assert.ok(Math.abs(r.integrated - -23) < 0.15, `得到 ${r.integrated}`);
  assert.ok(Math.abs(r.truePeak - -23) < 0.3);
  // 44.1k 也要對
  const s2 = sine(1000, 10, a, 44100);
  assert.ok(Math.abs(measureLoudness([s2, s2], 44100).integrated - -23) < 0.15);
});

test("LUFS：門檻會忽略安靜段落；LRA", () => {
  const a = 10 ** (-20 / 20);
  const loud = sine(1000, 10, a), quiet = new Float32Array(10 * sr);
  const both = new Float32Array(20 * sr); both.set(loud); both.set(quiet, 10 * sr);
  const r = measureLoudness([both, both], sr);
  assert.ok(Math.abs(r.integrated - -20) < 0.2, `${r.integrated}`);
  const steps = new Float32Array(20 * sr);
  steps.set(sine(1000, 10, 10 ** (-30 / 20))); steps.set(sine(1000, 10, 10 ** (-20 / 20)), 10 * sr);
  const r2 = measureLoudness([steps, steps], sr);
  assert.ok(Math.abs(r2.lra - 10) < 1, `LRA ${r2.lra}`);
});

test("真峰值抓得到取樣點之間的峰值", () => {
  // fs/4 的正弦，相位 45°：取樣點只到 0.707，真峰值是 1
  const x = Float32Array.from({ length: 4800 }, (_, i) => Math.sin((Math.PI / 2) * i + Math.PI / 4));
  const r = measureLoudness([x], sr);
  assert.ok(r.samplePeak < -2.9);
  assert.ok(r.truePeak > -0.5, `真峰值 ${r.truePeak}`);
});

test("WAV 檔頭與資料", () => {
  const buf = encodeWav([Float32Array.of(0, 1, -1), Float32Array.of(0.5, 0, 0)], 44100, 16);
  const v = new DataView(buf);
  assert.equal(String.fromCharCode(...new Uint8Array(buf, 0, 4)), "RIFF");
  assert.equal(v.getUint16(22, true), 2);
  assert.equal(v.getUint32(24, true), 44100);
  assert.equal(v.getUint32(40, true), 12);
  assert.equal(v.getInt16(44 + 4, true), 32767);
  assert.equal(v.getInt16(44 + 8, true), -32768);
  assert.equal(encodeWav([new Float32Array(10)], 48000, 24).byteLength, 44 + 30);
});

test("第一拍與速度偵測", () => {
  const sec = 12, x = noise(sec, 0.002);
  const bpm = 100, first = 0.83;
  for (let t = first; t < sec; t += 60 / bpm) {
    const s = Math.round(t * sr);
    for (let i = 0; i < 2400 && s + i < x.length; i++) x[s + i] += 0.8 * Math.exp(-i / 400) * Math.sin(i * 0.3);
  }
  const on = detectFirstOnset(x, sr);
  assert.ok(Math.abs(on - first) < 0.02, `第一拍 ${on}`);
  const t = estimateTempo(x, sr);
  assert.ok(Math.abs(t.bpm - bpm) < 2, `速度 ${t.bpm}`);
  assert.equal(detectFirstOnset(new Float32Array(sr), sr), null);
});
