import { test } from "node:test";
import assert from "node:assert/strict";
import * as M from "../src/sections/studio/model.js";

function setup() {
  let p = M.newProject();
  let r = M.addTrack(p, { name: "A" }); p = r.project; const a = r.id;
  r = M.addTrack(p, { name: "B" }); p = r.project; const b = r.id;
  r = M.addClip(p, { trackId: a, bufferId: "buf1", start: 1, offset: 0, duration: 4 }); p = r.project; const c1 = r.id;
  r = M.addClip(p, { trackId: b, bufferId: "buf2", start: 2, offset: 0.5, duration: 2 }); p = r.project; const c2 = r.id;
  return { p, a, b, c1, c2 };
}

test("切開片段：位置、offset、長度正確，原專案不變", () => {
  const { p, c1 } = setup();
  const { project: q, ids } = M.splitClips(p, [c1], 2.5);
  assert.equal(ids.length, 2);
  const [l, r] = ids.map((id) => q.clips.find((c) => c.id === id));
  assert.deepEqual([l.start, l.offset, l.duration], [1, 0, 1.5]);
  assert.deepEqual([r.start, r.offset, r.duration], [2.5, 1.5, 2.5]);
  assert.equal(p.clips.length, 2); // 不可變
  // 切在片段外不動
  assert.equal(M.splitClips(p, [c1], 10).project.clips.length, 2);
});

test("移動：時間不能小於 0、整組一起換軌且不出界", () => {
  const { p, a, b, c1, c2 } = setup();
  let q = M.moveClips(p, [c1, c2], -5, 0);
  assert.deepEqual(q.clips.map((c) => c.start), [0, 1]); // 整組最多往前 1 秒
  q = M.moveClips(p, [c1], 0.5, 1);
  assert.equal(q.clips.find((c) => c.id === c1).trackId, b);
  q = M.moveClips(p, [c1, c2], 0, 1); // c2 已在最後一軌，所以整組不能往下
  assert.equal(q.clips.find((c) => c.id === c1).trackId, a);
});

test("複製（Alt 拖曳）與刪除", () => {
  const { p, c1 } = setup();
  const { project: q, ids } = M.duplicateClips(p, [c1], 4, 0);
  assert.equal(q.clips.length, 3);
  assert.equal(q.clips.find((c) => c.id === ids[0]).start, 5);
  assert.equal(M.deleteClips(q, ids).clips.length, 2);
});

test("修剪：左右邊界與音檔長度限制", () => {
  const { p, c2 } = setup(); // start 2, offset .5, dur 2, 音檔 3 秒
  let q = M.trimClip(p, c2, "start", 1, 3);
  let c = q.clips.find((x) => x.id === c2);
  assert.deepEqual([c.start, c.offset, c.duration], [1.5, 0, 2.5]); // 最多拉到音檔開頭
  q = M.trimClip(p, c2, "end", 10, 3);
  c = q.clips.find((x) => x.id === c2);
  assert.equal(c.duration, 2.5); // offset .5 + 2.5 = 音檔結尾
  q = M.trimClip(p, c2, "end", 0, 3);
  assert.ok(Math.abs(q.clips.find((x) => x.id === c2).duration - M.MIN_CLIP) < 1e-9);
});

test("剪下／複製／貼上保留相對位置", () => {
  const { p, a, b, c1, c2 } = setup();
  const cb = M.copyClips(p, [c1, c2]);
  const { project: q, ids } = M.pasteClips(p, cb, 10, a);
  const pasted = ids.map((id) => q.clips.find((c) => c.id === id));
  assert.deepEqual(pasted.map((c) => [c.start, c.trackId]), [[10, a], [11, b]]);
  // 從第二軌貼，超出的放最後一軌
  const r = M.pasteClips(p, cb, 0, b);
  assert.ok(r.ids.every((id) => r.project.clips.find((c) => c.id === id).trackId === b));
});

test("吸附、小節拍數、獨奏", () => {
  let { p, a } = setup();
  p = { ...p, bpm: 120, gridOffset: 0.1 };
  assert.ok(Math.abs(M.snapTime(p, 0.84) - 0.6) < 1e-9);
  assert.equal(M.snapTime(p, 0.84, false), 0.84);
  assert.equal(M.barBeat(p, 0.1), "1.1");
  assert.equal(M.barBeat(p, 0.1 + 0.5 * 5), "2.2");
  assert.equal(M.audibleTracks(p).size, 2);
  p = M.updateTrack(p, a, { solo: true });
  assert.deepEqual([...M.audibleTracks(p)], [a]);
  assert.equal(M.projectDuration(p), 5);
});

test("復原／重做", () => {
  const { p, c1 } = setup();
  const h = new M.History();
  h.push(p);
  const q = M.deleteClips(p, [c1]);
  const back = h.undo(q);
  assert.equal(back.clips.length, 2);
  assert.equal(h.redo(back).clips.length, 1);
  assert.equal(h.redo(back), null);
});
