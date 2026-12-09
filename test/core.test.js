import { test } from "node:test";
import assert from "node:assert/strict";
import { detectPitch } from "../src/core/pitch.js";
import { freqToMidi, midiToName, midiToJianpu, centsOff } from "../src/core/notes.js";
import { Metronome, createTapTempo } from "../src/core/metronome.js";
import { magnitudeSpectrum } from "../src/core/fft.js";
import { chromaFromSpectrum, detectChord, chordNotes } from "../src/core/chord.js";
import { toDb, aWeight, LeqMeter } from "../src/core/levels.js";

const sine = (f, sr = 48000, n = 2048, harmonics = false) => {
  const x = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    x[i] = Math.sin(2 * Math.PI * f * t) + (harmonics ? 0.5 * Math.sin(4 * Math.PI * f * t) + 0.3 * Math.sin(6 * Math.PI * f * t) : 0);
  }
  return x;
};

test("偵測純音音高（誤差 < 5 音分）", () => {
  for (const f of [82.41, 110, 196, 261.63, 440, 659.25, 987.77]) {
    const p = detectPitch(sine(f), 48000);
    assert.ok(p, `${f} Hz 應該偵測得到`);
    const cents = Math.abs(1200 * Math.log2(p.freq / f));
    assert.ok(cents < 5, `${f} Hz 偵測成 ${p.freq.toFixed(2)}（差 ${cents.toFixed(1)} 音分）`);
    assert.ok(p.clarity > 0.95);
  }
});

test("有泛音時仍抓基頻，不會跳八度", () => {
  const p = detectPitch(sine(220, 44100, 2048, true), 44100);
  assert.ok(Math.abs(1200 * Math.log2(p.freq / 220)) < 5);
});

test("雜訊的清晰度低", () => {
  const x = new Float32Array(2048).map(() => Math.random() * 2 - 1);
  const p = detectPitch(x, 48000);
  assert.ok(!p || p.clarity < 0.9);
});

test("音名與簡譜換算", () => {
  assert.equal(midiToName(69), "A4");
  assert.equal(midiToName(60), "C4");
  assert.equal(midiToJianpu(67), "5");
  assert.equal(midiToJianpu(67, 7), "1"); // G 調的 G 是 1
  assert.equal(Math.round(freqToMidi(440)), 69);
  assert.equal(centsOff(69.12), 12);
});

test("節拍器重音：4/4、6/8、細分", () => {
  const m = new Metronome({ beats: 4, unit: 4, subdivision: 2 });
  assert.deepEqual([0, 1, 2, 3, 8].map((i) => m.levelOf(i)), [2, 0, 1, 0, 2]);
  const c = new Metronome({ beats: 6, unit: 8 });
  assert.deepEqual([0, 1, 2, 3, 4, 5].map((i) => c.levelOf(i)), [2, 0, 0, 1, 0, 0]);
});

test("無重音：每拍一樣，細分仍較輕", () => {
  const m = new Metronome({ beats: 4, subdivision: 2, accent: false });
  assert.deepEqual([0, 1, 2, 3].map((i) => m.levelOf(i)), [1, 0, 1, 0]);
});

test("Tap tempo：平均間隔與穩定度", () => {
  const tap = createTapTempo();
  assert.equal(tap(0), null);
  tap(500); tap(1000);
  const r = tap(1500);
  assert.equal(r.bpm, 120);
  assert.equal(r.interval, 500);
  assert.equal(r.deviation, 0);
  assert.equal(r.stability, 100);
  const shaky = createTapTempo();
  [0, 450, 1000, 1420, 2000].forEach((t) => shaky(t));
  const s = shaky(2560);
  assert.ok(s.stability < 90 && s.deviation > 30);
  assert.equal(tap(5000), null); // 太久沒點，重新開始
});

const mix = (freqs, sr = 48000, n = 8192) => {
  const x = new Float32Array(n);
  for (const f of freqs) for (let i = 0; i < n; i++) x[i] += Math.sin((2 * Math.PI * f * i) / sr) / freqs.length;
  return x;
};
const hz = (m) => 440 * 2 ** ((m - 69) / 12);

test("FFT 找到正確頻率", () => {
  const mag = magnitudeSpectrum(mix([1000]));
  let best = 0;
  for (let k = 1; k < mag.length; k++) if (mag[k] > mag[best]) best = k;
  assert.ok(Math.abs((best * 48000) / 8192 - 1000) < 6);
});

test("和弦辨識：C、Am、G7、Bdim、Fmaj7", () => {
  const cases = [
    [[60, 64, 67], "C"],
    [[57, 60, 64], "Am"],
    [[55, 59, 62, 65], "G7"],
    [[59, 62, 65], "Bdim"],
    [[53, 57, 60, 64], "Fmaj7"],
    [[48, 64, 67, 72], "C"], // 開放排列、重複根音
  ];
  for (const [notes, name] of cases) {
    const { chroma } = chromaFromSpectrum(magnitudeSpectrum(mix(notes.map(hz))), 48000);
    const c = detectChord(chroma);
    assert.equal(c?.name, name, `${notes} 應為 ${name}`);
  }
  // 單音不算和弦
  const { chroma } = chromaFromSpectrum(magnitudeSpectrum(mix([440])), 48000);
  assert.equal(detectChord(chroma), null);
  assert.deepEqual(chordNotes(60, "m7"), [60, 63, 67, 70]);
});

test("音量：dBFS、A 加權、Leq", () => {
  assert.equal(Math.round(toDb(1)), 0);
  assert.equal(Math.round(toDb(0.5)), -6);
  assert.ok(Math.abs(20 * Math.log10(aWeight(1000))) < 0.1);
  assert.ok(20 * Math.log10(aWeight(100)) < -18); // 低頻被大幅衰減
  const m = new LeqMeter();
  m.add(-20); m.add(-40);
  assert.ok(Math.abs(m.leq - -23) < 0.1); // 能量平均，不是 -30
  assert.equal(m.max, -20);
});
