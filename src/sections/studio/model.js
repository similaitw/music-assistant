// 音訊工作台的專案資料與剪輯操作（純函式，不碰瀏覽器 API，方便測試與復原／重做）
// 每個操作都回傳新的專案物件；音訊資料（AudioBuffer）不放在專案裡，只用 bufferId 指過去。

export const MIN_CLIP = 0.02; // 片段最短 20 ms

const TRACK_COLORS = ["#f2a65a", "#7fd6a4", "#7fb8f2", "#e58fd0", "#f2d65a", "#a99cf2", "#f28a7a", "#6fd6d6"];

let counter = 0;
export const uid = (p = "id") => `${p}${Date.now().toString(36)}${(counter++).toString(36)}${Math.random().toString(36).slice(2, 5)}`;

const clone = (o) => JSON.parse(JSON.stringify(o));

export function defaultEq() {
  return {
    on: true,
    hpf: { on: false, freq: 80 },
    bands: [
      { type: "lowshelf", freq: 100, gain: 0, q: 0.7 },
      { type: "peaking", freq: 500, gain: 0, q: 1 },
      { type: "peaking", freq: 2500, gain: 0, q: 1 },
      { type: "highshelf", freq: 8000, gain: 0, q: 0.7 },
    ],
  };
}

export function newProject() {
  return {
    version: 1,
    bpm: 120,
    beats: 4,
    gridOffset: 0, // 第 1 小節第 1 拍在時間軸上的位置（秒）
    tracks: [],
    clips: [],
    master: {
      volume: 0,
      comp: { on: false, threshold: -18, ratio: 3, attack: 0.01, release: 0.25, makeup: 0 },
      limiter: { on: true, ceiling: -1 },
    },
  };
}

export function addTrack(p, o = {}) {
  const q = clone(p);
  const id = o.id ?? uid("t");
  q.tracks.push({
    id,
    name: o.name ?? `音軌 ${q.tracks.length + 1}`,
    color: o.color ?? TRACK_COLORS[q.tracks.length % TRACK_COLORS.length],
    volume: o.volume ?? 0, // dB
    pan: o.pan ?? 0, // -1 ~ 1
    mute: false,
    solo: false,
    eq: o.eq ?? defaultEq(),
  });
  return { project: q, id };
}

export function removeTrack(p, trackId) {
  const q = clone(p);
  q.tracks = q.tracks.filter((t) => t.id !== trackId);
  q.clips = q.clips.filter((c) => c.trackId !== trackId);
  return q;
}

export function updateTrack(p, trackId, patch) {
  const q = clone(p);
  const t = q.tracks.find((x) => x.id === trackId);
  if (t) Object.assign(t, typeof patch === "function" ? patch(clone(t)) : patch);
  return q;
}

export function addClip(p, c) {
  const q = clone(p);
  const id = c.id ?? uid("c");
  q.clips.push({ gain: 0, name: "", ...c, id });
  return { project: q, id };
}

const clipEnd = (c) => c.start + c.duration;

/** 在 time 把選取的片段切開；回傳 { project, ids }（切開後兩邊都選取） */
export function splitClips(p, ids, time) {
  const q = clone(p);
  const out = [];
  const add = [];
  for (const c of q.clips) {
    if (!ids.includes(c.id)) continue;
    if (time <= c.start + MIN_CLIP || time >= clipEnd(c) - MIN_CLIP) { out.push(c.id); continue; }
    const left = time - c.start;
    const right = { ...c, id: uid("c"), start: time, offset: c.offset + left, duration: c.duration - left };
    c.duration = left;
    add.push(right);
    out.push(c.id, right.id);
  }
  q.clips.push(...add);
  return { project: q, ids: out };
}

export function deleteClips(p, ids) {
  const q = clone(p);
  q.clips = q.clips.filter((c) => !ids.includes(c.id));
  return q;
}

/** 依軌道順序位移：dTrack 是往下幾軌（負數往上），超出範圍就停在邊界 */
function shiftTrack(q, trackId, dTrack) {
  const i = q.tracks.findIndex((t) => t.id === trackId);
  const j = Math.max(0, Math.min(q.tracks.length - 1, i + dTrack));
  return q.tracks[j]?.id ?? trackId;
}

/** 可以移動的軌道位移範圍（讓整組一起移、不會有片段被擠到邊界） */
export function clampTrackDelta(p, ids, dTrack) {
  const idx = p.clips.filter((c) => ids.includes(c.id)).map((c) => p.tracks.findIndex((t) => t.id === c.trackId));
  if (!idx.length) return 0;
  const lo = -Math.min(...idx), hi = p.tracks.length - 1 - Math.max(...idx);
  return Math.max(lo, Math.min(hi, dTrack));
}

/** 時間位移的下限（不能拖到 0 秒前面） */
export function clampTimeDelta(p, ids, dt) {
  const starts = p.clips.filter((c) => ids.includes(c.id)).map((c) => c.start);
  if (!starts.length) return 0;
  return Math.max(-Math.min(...starts), dt);
}

export function moveClips(p, ids, dt, dTrack = 0) {
  const q = clone(p);
  dt = clampTimeDelta(p, ids, dt);
  dTrack = clampTrackDelta(p, ids, dTrack);
  for (const c of q.clips) {
    if (!ids.includes(c.id)) continue;
    c.start = Math.max(0, c.start + dt);
    c.trackId = shiftTrack(q, c.trackId, dTrack);
  }
  return q;
}

/** 複製一份並位移（Alt 拖曳、Ctrl+D）；回傳新片段的 ids */
export function duplicateClips(p, ids, dt, dTrack = 0) {
  dt = clampTimeDelta(p, ids, dt);
  dTrack = clampTrackDelta(p, ids, dTrack);
  const q = clone(p);
  const out = [];
  for (const c of p.clips) {
    if (!ids.includes(c.id)) continue;
    const n = { ...clone(c), id: uid("c"), start: Math.max(0, c.start + dt), trackId: shiftTrack(q, c.trackId, dTrack) };
    q.clips.push(n);
    out.push(n.id);
  }
  return { project: q, ids: out };
}

/**
 * 修剪片段邊緣。edge="start" 改左邊（start 與 offset 一起動），edge="end" 改長度。
 * bufferDuration 用來限制不能超出原始音檔。
 */
export function trimClip(p, id, edge, time, bufferDuration) {
  const q = clone(p);
  const c = q.clips.find((x) => x.id === id);
  if (!c) return q;
  if (edge === "start") {
    const end = clipEnd(c);
    let t = Math.min(time, end - MIN_CLIP);
    t = Math.max(t, c.start - c.offset, 0); // 不能早於音檔開頭
    c.offset += t - c.start;
    c.duration = end - t;
    c.start = t;
  } else {
    let e = Math.max(time, c.start + MIN_CLIP);
    e = Math.min(e, c.start + (bufferDuration - c.offset));
    c.duration = e - c.start;
  }
  return q;
}

/** 複製到剪貼簿：記住相對時間與相對軌道 */
export function copyClips(p, ids) {
  const sel = p.clips.filter((c) => ids.includes(c.id));
  if (!sel.length) return null;
  const t0 = Math.min(...sel.map((c) => c.start));
  const idx = (c) => p.tracks.findIndex((t) => t.id === c.trackId);
  const top = Math.min(...sel.map(idx));
  return sel.map((c) => ({ ...clone(c), rel: c.start - t0, dTrack: idx(c) - top }));
}

/** 貼上到 time、從 trackId 那一軌開始往下排；軌道不夠就停在最後一軌 */
export function pasteClips(p, clipboard, time, trackId) {
  if (!clipboard?.length) return { project: p, ids: [] };
  const q = clone(p);
  const base = Math.max(0, q.tracks.findIndex((t) => t.id === trackId));
  const ids = [];
  for (const c of clipboard) {
    const t = q.tracks[Math.min(q.tracks.length - 1, base + c.dTrack)];
    if (!t) continue;
    const { rel, dTrack, ...rest } = c;
    const n = { ...rest, id: uid("c"), start: Math.max(0, time + rel), trackId: t.id };
    q.clips.push(n);
    ids.push(n.id);
  }
  return { project: q, ids };
}

/** 吸附到最近的拍子 */
export function snapTime(p, t, enabled = true) {
  if (!enabled) return t;
  const beat = 60 / p.bpm;
  return Math.max(0, p.gridOffset + Math.round((t - p.gridOffset) / beat) * beat);
}

export function projectDuration(p) {
  return p.clips.reduce((m, c) => Math.max(m, clipEnd(c)), 0);
}

/** 秒 → 「小節.拍」 */
export function barBeat(p, t) {
  const beat = 60 / p.bpm;
  const b = Math.floor((t - p.gridOffset) / beat + 1e-6);
  const bar = Math.floor(b / p.beats) + 1;
  const inBar = ((b % p.beats) + p.beats) % p.beats + 1;
  return `${bar}.${inBar}`;
}

/** 是否有軌道開了獨奏；有的話其他軌靜音 */
export function audibleTracks(p) {
  const anySolo = p.tracks.some((t) => t.solo);
  return new Set(p.tracks.filter((t) => !t.mute && (!anySolo || t.solo)).map((t) => t.id));
}

/** 復原／重做 */
export class History {
  constructor(limit = 100) {
    this.limit = limit;
    this.past = [];
    this.future = [];
  }
  push(prev) {
    this.past.push(JSON.stringify(prev));
    if (this.past.length > this.limit) this.past.shift();
    this.future = [];
  }
  undo(cur) {
    if (!this.past.length) return null;
    this.future.push(JSON.stringify(cur));
    return JSON.parse(this.past.pop());
  }
  redo(cur) {
    if (!this.future.length) return null;
    this.past.push(JSON.stringify(cur));
    return JSON.parse(this.future.pop());
  }
  get canUndo() { return this.past.length > 0; }
  get canRedo() { return this.future.length > 0; }
}
