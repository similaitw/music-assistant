// 播放引擎：把專案接成 Web Audio 圖。即時播放和離線匯出用同一個 buildGraph()。
//
// 每一軌：片段 → 軌道輸入 ┬→ 低切 → EQ 4 段 → wet ┐
//                         ├→ dry（旁通／EQ 關閉）─┤→ 音量 → 聲像 → 母帶輸入
//                         └→ 單獨聽的帶通 → solo ┘
// 母帶：輸入 ┬→ 壓縮 → 補償增益 → 限制器 → wet ┐→ 母帶音量 → 輸出
//            └→ dry（A/B 旁通）────────────────┘

import { getAudioContext, resumeAudio } from "../../core/audio.js";
import { playClick } from "../../core/metronome.js";
import { audibleTracks, projectDuration } from "./model.js";

const dbToGain = (db) => 10 ** (db / 20);
const RAMP = 0.015;

function setParam(param, value, ctx, live) {
  if (live) param.setTargetAtTime(value, ctx.currentTime, RAMP);
  else param.value = value;
}

function buildTrack(ctx, t, dest) {
  const n = { input: ctx.createGain() };
  n.hpf = ctx.createBiquadFilter();
  n.hpf.type = "highpass";
  n.bands = t.eq.bands.map(() => ctx.createBiquadFilter());
  n.wet = ctx.createGain();
  n.dry = ctx.createGain();
  n.soloFilter = ctx.createBiquadFilter();
  n.solo = ctx.createGain();
  n.vol = ctx.createGain();
  n.pan = ctx.createStereoPanner();
  let x = n.input.connect(n.hpf);
  for (const b of n.bands) x = x.connect(b);
  x.connect(n.wet).connect(n.vol);
  n.input.connect(n.dry).connect(n.vol);
  n.input.connect(n.soloFilter).connect(n.solo).connect(n.vol);
  n.vol.connect(n.pan).connect(dest);
  return n;
}

function buildMaster(ctx, dest) {
  const m = { input: ctx.createGain() };
  m.comp = ctx.createDynamicsCompressor();
  m.makeup = ctx.createGain();
  m.limiter = ctx.createDynamicsCompressor();
  m.wet = ctx.createGain();
  m.dry = ctx.createGain();
  m.vol = ctx.createGain();
  m.input.connect(m.comp).connect(m.makeup).connect(m.limiter).connect(m.wet).connect(m.vol);
  m.input.connect(m.dry).connect(m.vol);
  m.vol.connect(dest);
  return m;
}

/** 把專案的參數套到節點上（live=true 時平滑變化，避免爆音） */
export function applyParams(ctx, graph, p, { bypass = false, eqSolo = null } = {}, live = false) {
  const audible = audibleTracks(p);
  for (const t of p.tracks) {
    const n = graph.tracks.get(t.id);
    if (!n) continue;
    const eq = t.eq;
    setParam(n.hpf.frequency, eq.hpf.on ? eq.hpf.freq : 10, ctx, live);
    n.hpf.Q.value = 0.707;
    eq.bands.forEach((b, i) => {
      const f = n.bands[i];
      f.type = b.type;
      setParam(f.frequency, b.freq, ctx, live);
      setParam(f.gain, b.gain, ctx, live);
      setParam(f.Q, b.q, ctx, live);
    });
    const soloBand = eqSolo && eqSolo.trackId === t.id ? eqSolo.band : null;
    if (soloBand != null) {
      const b = eq.bands[soloBand];
      n.soloFilter.type = b.type === "lowshelf" ? "lowpass" : b.type === "highshelf" ? "highpass" : "bandpass";
      setParam(n.soloFilter.frequency, b.freq, ctx, live);
      setParam(n.soloFilter.Q, b.type === "peaking" ? Math.max(1.4, b.q) : 0.707, ctx, live);
    }
    const useEq = eq.on && !bypass;
    setParam(n.solo.gain, soloBand != null ? 1 : 0, ctx, live);
    setParam(n.wet.gain, soloBand == null && useEq ? 1 : 0, ctx, live);
    setParam(n.dry.gain, soloBand == null && !useEq ? 1 : 0, ctx, live);
    setParam(n.vol.gain, audible.has(t.id) ? dbToGain(t.volume) : 0, ctx, live);
    setParam(n.pan.pan, t.pan, ctx, live);
  }
  const m = graph.master, mp = p.master;
  const c = m.comp;
  setParam(c.threshold, mp.comp.on ? mp.comp.threshold : 0, ctx, live);
  setParam(c.ratio, mp.comp.on ? mp.comp.ratio : 1, ctx, live);
  setParam(c.attack, mp.comp.attack, ctx, live);
  setParam(c.release, mp.comp.release, ctx, live);
  setParam(c.knee, 6, ctx, live);
  setParam(m.makeup.gain, mp.comp.on ? dbToGain(mp.comp.makeup) : 1, ctx, live);
  const l = m.limiter;
  setParam(l.threshold, mp.limiter.on ? mp.limiter.ceiling - 0.3 : 0, ctx, live);
  setParam(l.ratio, mp.limiter.on ? 20 : 1, ctx, live);
  setParam(l.knee, 0, ctx, live);
  setParam(l.attack, 0.001, ctx, live);
  setParam(l.release, 0.08, ctx, live);
  setParam(m.wet.gain, bypass ? 0 : 1, ctx, live);
  setParam(m.dry.gain, bypass ? 1 : 0, ctx, live);
  setParam(m.vol.gain, dbToGain(bypass ? 0 : mp.volume), ctx, live);
}

/**
 * 建立整個圖並排好片段。from 是時間軸上的起點（秒），when 是 ctx 時間。
 * 回傳 { tracks: Map, master, sources: [] }
 */
export function buildGraph(ctx, p, buffers, dest, from, when, opts = {}) {
  const graph = { tracks: new Map(), master: buildMaster(ctx, dest), sources: [] };
  for (const t of p.tracks) graph.tracks.set(t.id, buildTrack(ctx, t, graph.master.input));
  applyParams(ctx, graph, p, opts, false);
  for (const c of p.clips) {
    const buf = buffers.get(c.bufferId);
    const n = graph.tracks.get(c.trackId);
    if (!buf || !n) continue;
    const end = c.start + c.duration;
    if (end <= from) continue;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const g = ctx.createGain();
    g.gain.value = dbToGain(c.gain || 0);
    src.connect(g).connect(n.input);
    const skip = Math.max(0, from - c.start);
    const startAt = when + Math.max(0, c.start - from);
    // 片段頭尾加 3 ms 淡入淡出，切開的地方才不會「啪」一聲
    const dur = c.duration - skip;
    const fade = Math.min(0.003, dur / 4);
    g.gain.setValueAtTime(0, startAt);
    g.gain.linearRampToValueAtTime(dbToGain(c.gain || 0), startAt + fade);
    g.gain.setValueAtTime(dbToGain(c.gain || 0), startAt + dur - fade);
    g.gain.linearRampToValueAtTime(0, startAt + dur);
    src.start(startAt, c.offset + skip, dur);
    graph.sources.push(src);
  }
  return graph;
}

/** 離線輸出整個專案（或指定範圍） */
export async function renderProject(p, buffers, { sampleRate, from = 0, to, bypass = false } = {}) {
  const end = to ?? projectDuration(p) + 0.3;
  const sr = sampleRate ?? getAudioContext().sampleRate;
  const len = Math.max(1, Math.ceil((end - from) * sr));
  const ctx = new OfflineAudioContext(2, len, sr);
  buildGraph(ctx, p, buffers, ctx.destination, from, 0, { bypass });
  return ctx.startRendering();
}

/** 即時播放 */
export class Engine {
  constructor() {
    this.playing = false;
    this.startPos = 0;
    this.startCtx = 0;
    this.graph = null;
    this.opts = { bypass: false, eqSolo: null };
    this.click = false;
    this.clickTimer = null;
    this.onEnd = null;
    this.analyser = null;
    this.out = null;
  }

  ensureOut() {
    const ctx = getAudioContext();
    if (!this.out) {
      this.out = ctx.createGain();
      this.analyser = ctx.createAnalyser();
      this.analyser.fftSize = 2048;
      this.out.connect(this.analyser);
      this.out.connect(ctx.destination);
    }
    return ctx;
  }

  get position() {
    if (!this.playing) return this.startPos;
    return this.startPos + (getAudioContext().currentTime - this.startCtx);
  }

  async play(p, buffers, from) {
    this.stop(true);
    await resumeAudio();
    const ctx = this.ensureOut();
    this.project = p;
    this.startPos = from;
    this.startCtx = ctx.currentTime + 0.05;
    this.graph = buildGraph(ctx, p, buffers, this.out, from, this.startCtx, this.opts);
    this.playing = true;
    this.endAt = Math.max(projectDuration(p), from) + 0.2;
    this.scheduleClicks(p);
  }

  /** 停止；keepPos=false 時位置停在目前播到的地方 */
  stop(keepPos = false) {
    if (this.playing && !keepPos) this.startPos = this.position;
    this.playing = false;
    clearInterval(this.clickTimer);
    this.clickTimer = null;
    if (this.graph) {
      for (const s of this.graph.sources) { try { s.stop(); } catch { /* 還沒開始 */ } }
      this.graph.master.vol.disconnect();
      this.graph = null;
    }
  }

  seek(t) {
    this.startPos = Math.max(0, t);
  }

  /** 參數改變（音量、EQ…）：不用重新開始，直接平滑套用 */
  update(p) {
    this.project = p;
    if (this.graph) applyParams(getAudioContext(), this.graph, p, this.opts, true);
  }

  setOpts(o, p) {
    Object.assign(this.opts, o);
    this.update(p ?? this.project);
  }

  scheduleClicks(p) {
    if (!this.click) return;
    const ctx = getAudioContext();
    const beat = 60 / p.bpm;
    let k = Math.ceil((this.startPos - p.gridOffset) / beat - 1e-6);
    const pump = () => {
      if (!this.playing) return;
      for (;;) {
        const tl = p.gridOffset + k * beat; // 時間軸上的位置
        const at = this.startCtx + (tl - this.startPos);
        if (at > ctx.currentTime + 0.15) break;
        if (at >= ctx.currentTime - 0.01) playClick(ctx, at, ((k % p.beats) + p.beats) % p.beats === 0 ? 2 : 1, this.out);
        k++;
      }
    };
    pump();
    this.clickTimer = setInterval(pump, 25);
  }

  setClick(on, p) {
    this.click = on;
    clearInterval(this.clickTimer);
    this.clickTimer = null;
    if (this.playing && on) this.scheduleClicks(p ?? this.project);
  }
}
