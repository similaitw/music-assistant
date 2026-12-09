// 錄音：用共用麥克風，MediaRecorder 錄好再解碼成 AudioBuffer
import { getAudioContext, getMicSource } from "../../core/audio.js";

export async function startRecording() {
  if (!window.MediaRecorder) throw new Error("這個瀏覽器不支援錄音");
  const src = await getMicSource();
  const ctx = getAudioContext();
  const dest = ctx.createMediaStreamDestination();
  src.connect(dest);
  const rec = new MediaRecorder(dest.stream);
  const chunks = [];
  rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  const startedAt = ctx.currentTime;
  rec.start();
  return {
    startedAt,
    async stop() {
      const done = new Promise((r) => (rec.onstop = r));
      rec.stop();
      await done;
      src.disconnect(dest);
      const blob = new Blob(chunks, { type: rec.mimeType });
      return ctx.decodeAudioData(await blob.arrayBuffer());
    },
  };
}
