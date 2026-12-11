import { test } from "node:test";
import assert from "node:assert/strict";
import { encodeProjectFile, decodeProjectFile } from "../src/sections/studio/projectfile.js";
import * as M from "../src/sections/studio/model.js";

test("專案檔：存了再讀回來，設定與音訊都一樣", () => {
  let p = M.newProject();
  p.bpm = 93;
  let r = M.addTrack(p, { name: "人聲" }); p = r.project;
  r = M.addClip(p, { trackId: r.id, bufferId: "b1", start: 1.5, offset: 0.2, duration: 0.5 }); p = r.project;
  const ch0 = Float32Array.from({ length: 1000 }, (_, i) => Math.sin(i / 10) * 0.8);
  const ch1 = Float32Array.from({ length: 1000 }, (_, i) => (i % 2 ? -1 : 1));
  const bufs = new Map([["b1", { sampleRate: 44100, channels: [ch0, ch1] }], ["unused", { sampleRate: 44100, channels: [new Float32Array(5)] }]]);
  const bytes = encodeProjectFile(p, bufs, { name: "測試專案" });
  const out = decodeProjectFile(bytes);
  assert.equal(out.extra.name, "測試專案");
  assert.deepEqual(out.project, p);
  assert.deepEqual([...out.buffers.keys()], ["b1"]); // 沒用到的不存
  const b = out.buffers.get("b1");
  assert.equal(b.sampleRate, 44100);
  for (let i = 0; i < 1000; i++) assert.ok(Math.abs(b.channels[0][i] - ch0[i]) < 1e-4);
  assert.equal(b.channels[1][1], -1);
  assert.throws(() => decodeProjectFile(new Uint8Array(20)), /專案檔/);
});
