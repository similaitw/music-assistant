import { test } from "node:test";
import assert from "node:assert/strict";
import { detectPitch } from "../src/core/pitch.js";
import { freqToMidi, midiToName, midiToJianpu, centsOff } from "../src/core/notes.js";
import { Metronome, createTapTempo } from "../src/core/metronome.js";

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

test("Tap tempo", () => {
  const tap = createTapTempo();
  assert.equal(tap(0), null);
  tap(500); tap(1000);
  assert.equal(tap(1500), 120);
  assert.equal(tap(5000), null); // 太久沒點，重新開始
});
