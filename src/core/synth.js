// 示範音：簡單的合成器（單音、和弦、琶音、持續音）

import { getAudioContext, resumeAudio } from "./audio.js";
import { midiToFreq } from "./notes.js";

let master = null;

function out() {
  const ctx = getAudioContext();
  if (!master) {
    master = ctx.createGain();
    master.gain.value = 0.7;
    const comp = ctx.createDynamicsCompressor(); // 和弦疊起來不會爆音
    master.connect(comp).connect(ctx.destination);
  }
  return master;
}

/**
 * 播一個音，回傳 { stop() }。
 * @param {number} freq 頻率
 * @param {{time?:number, dur?:number, type?:OscillatorType|"piano", gain?:number, sustain?:boolean}} o
 *        sustain=true 會一直響到呼叫 stop()
 */
export async function playFreq(freq, o = {}) {
  const ctx = await resumeAudio();
  const t = o.time ?? ctx.currentTime + 0.02;
  const dur = o.dur ?? 1.2;
  const peakGain = o.gain ?? 0.3;
  const g = ctx.createGain();
  const oscs = [];
  if (o.type === "piano") {
    // 幾個泛音疊起來，加上快速衰減，聽起來比較像撥弦／鋼琴
    [[1, 1], [2, 0.45], [3, 0.2], [4, 0.1]].forEach(([h, a]) => {
      const os = ctx.createOscillator(), og = ctx.createGain();
      os.frequency.value = freq * h; og.gain.value = a;
      os.connect(og).connect(g); oscs.push(os);
    });
  } else {
    const os = ctx.createOscillator();
    os.type = o.type || "sine";
    os.frequency.value = freq;
    os.connect(g); oscs.push(os);
  }
  g.connect(out());
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(peakGain, t + 0.015);
  if (o.sustain) {
    g.gain.setTargetAtTime(peakGain * 0.8, t + 0.02, 0.2);
  } else {
    const decay = o.type === "piano" ? dur * 0.35 : dur * 0.6;
    g.gain.setTargetAtTime(peakGain * (o.type === "piano" ? 0.15 : 0.7), t + 0.03, decay);
    g.gain.setTargetAtTime(0.0001, t + dur, 0.08);
  }
  oscs.forEach((os) => { os.start(t); if (!o.sustain) os.stop(t + dur + 0.6); });
  let stopped = false;
  return {
    stop() {
      if (stopped) return;
      stopped = true;
      const now = ctx.currentTime;
      g.gain.cancelScheduledValues(now);
      g.gain.setValueAtTime(Math.max(g.gain.value, 0.0001), now);
      g.gain.exponentialRampToValueAtTime(0.0001, now + 0.12);
      oscs.forEach((os) => { try { os.stop(now + 0.15); } catch { /* 已經停了 */ } });
    },
  };
}

/** 播 MIDI 音（a4 可調） */
export const playMidi = (midi, o = {}) => playFreq(midiToFreq(midi, o.a4 ?? 440), o);

/**
 * 播和弦。arpeggio=true 時一個一個往上彈，再一起響。
 * 回傳 { stop() }。
 */
export async function playChord(midis, o = {}) {
  const ctx = await resumeAudio();
  const t0 = ctx.currentTime + 0.03;
  const step = o.arpeggio ? 0.28 : 0;
  const gain = (o.gain ?? 0.3) / Math.sqrt(midis.length);
  const voices = await Promise.all(
    midis.map((m, i) => playMidi(m, { ...o, gain, time: t0 + i * step, dur: (o.dur ?? 1.6) + (midis.length - i) * step })),
  );
  return { stop: () => voices.forEach((v) => v.stop()) };
}
