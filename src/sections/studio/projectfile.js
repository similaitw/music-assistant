// 專案檔（.maproj）：一個檔案包含專案設定和所有用到的音訊。純函式，方便測試。
// 格式：前 8 位元組 "MAPROJ01"、4 位元組 JSON 長度（little endian）、JSON（UTF-8）、
// 之後依序是每個音訊的 16 位元 PCM（各聲道依序排列）。

const MAGIC = "MAPROJ01";

/**
 * @param {object} project 專案（model.js）
 * @param {Map<string, {sampleRate:number, channels:Float32Array[]}>} buffers 只需要專案用到的
 * @param {object} [extra] 其他要一起存的資訊（例如專案名稱）
 * @returns {Uint8Array}
 */
export function encodeProjectFile(project, buffers, extra = {}) {
  const used = [...new Set(project.clips.map((c) => c.bufferId))].filter((id) => buffers.has(id));
  const metas = [];
  let size = 0;
  for (const id of used) {
    const b = buffers.get(id);
    const length = b.channels[0].length;
    metas.push({ id, sampleRate: b.sampleRate, channels: b.channels.length, length, offset: size });
    size += length * b.channels.length * 2;
  }
  const json = new TextEncoder().encode(JSON.stringify({ ...extra, project, buffers: metas }));
  const out = new Uint8Array(12 + json.length + size);
  for (let i = 0; i < 8; i++) out[i] = MAGIC.charCodeAt(i);
  new DataView(out.buffer).setUint32(8, json.length, true);
  out.set(json, 12);
  const pcm = new DataView(out.buffer, 12 + json.length);
  for (const m of metas) {
    const b = buffers.get(m.id);
    let o = m.offset;
    for (const ch of b.channels) {
      for (let i = 0; i < ch.length; i++) {
        const s = Math.max(-1, Math.min(1, ch[i]));
        pcm.setInt16(o, Math.round(s < 0 ? s * 32768 : s * 32767), true);
        o += 2;
      }
    }
  }
  return out;
}

/** @returns {{project:object, buffers: Map<string,{sampleRate:number, channels:Float32Array[]}>, extra:object}} */
export function decodeProjectFile(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const magic = String.fromCharCode(...u8.subarray(0, 8));
  if (magic !== MAGIC) throw new Error("這不是音樂助手的專案檔");
  const len = new DataView(u8.buffer, u8.byteOffset).getUint32(8, true);
  const head = JSON.parse(new TextDecoder().decode(u8.subarray(12, 12 + len)));
  const pcm = new DataView(u8.buffer, u8.byteOffset + 12 + len);
  const buffers = new Map();
  for (const m of head.buffers) {
    const channels = [];
    let o = m.offset;
    for (let c = 0; c < m.channels; c++) {
      const ch = new Float32Array(m.length);
      for (let i = 0; i < m.length; i++) { const v = pcm.getInt16(o, true); ch[i] = v < 0 ? v / 32768 : v / 32767; o += 2; }
      channels.push(ch);
    }
    buffers.set(m.id, { sampleRate: m.sampleRate, channels });
  }
  const { project, buffers: _b, ...extra } = head;
  return { project, buffers, extra };
}
