// 音訊工作台的存檔：專案設定放 studio，音訊放 studioBuffers（以 bufferId 為鍵，同一段音訊只存一次）
import { dbGet, dbPut, dbDelete, dbKeys, dbAll, requestPersist } from "../../core/storage.js";
import { getAudioContext } from "../../core/audio.js";

export const AUTOSAVE_ID = "autosave";

const toPlain = (buf) => ({ sampleRate: buf.sampleRate, channels: Array.from({ length: buf.numberOfChannels }, (_, c) => buf.getChannelData(c).slice()) });

export function toAudioBuffer(plain) {
  const ctx = getAudioContext();
  const b = ctx.createBuffer(plain.channels.length, plain.channels[0].length, plain.sampleRate);
  plain.channels.forEach((ch, c) => b.copyToChannel(ch, c));
  return b;
}

/** 存一個專案（id 相同就覆蓋） */
export async function saveProject({ id, name, project, buffers, extra = {} }) {
  requestPersist();
  const bufferIds = [...new Set(project.clips.map((c) => c.bufferId))].filter((b) => buffers.has(b));
  const have = new Set(await dbKeys("studioBuffers"));
  for (const b of bufferIds) if (!have.has(b)) await dbPut("studioBuffers", b, toPlain(buffers.get(b)));
  const duration = project.clips.reduce((m, c) => Math.max(m, c.start + c.duration), 0);
  await dbPut("studio", id, { ...extra, id, name, updated: Date.now(), project, bufferIds, duration, tracks: project.tracks.length });
  await collectGarbage();
}

export async function listProjects() {
  const all = await dbAll("studio");
  return all.filter((r) => r.id !== AUTOSAVE_ID).sort((a, b) => b.updated - a.updated);
}

export const getAutosave = () => dbGet("studio", AUTOSAVE_ID);

/** 讀回專案與音訊（AudioBuffer） */
export async function loadProject(id) {
  const rec = await dbGet("studio", id);
  if (!rec) throw new Error("找不到這個存檔");
  const buffers = new Map();
  for (const b of rec.bufferIds) {
    const plain = await dbGet("studioBuffers", b);
    if (plain) buffers.set(b, toAudioBuffer(plain));
  }
  return { record: rec, buffers };
}

export async function deleteProject(id) {
  await dbDelete("studio", id);
  await collectGarbage();
}

/** 沒有任何存檔用到的音訊就刪掉 */
async function collectGarbage() {
  const used = new Set((await dbAll("studio")).flatMap((r) => r.bufferIds));
  for (const k of await dbKeys("studioBuffers")) if (!used.has(k)) await dbDelete("studioBuffers", k);
}

export { toPlain };
