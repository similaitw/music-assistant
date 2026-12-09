// 示範專案：用程式合成的鼓、貝斯、和弦墊、帶底噪的旋律（沒有用到任何外部音檔）

const hz = (m) => 440 * 2 ** ((m - 69) / 12);

function makeBuffer(ctx, sec, fill, channels = 1) {
  const sr = ctx.sampleRate;
  const buf = ctx.createBuffer(channels, Math.ceil(sec * sr), sr);
  for (let c = 0; c < channels; c++) fill(buf.getChannelData(c), sr, c);
  return buf;
}

let seed = 7;
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;

export function demoProject(ctx) {
  const bpm = 100, beat = 60 / bpm, bars = 8, lead = 0.5; // 前面留 0.5 秒空白，可以試「偵測第一拍」
  const len = lead + bars * 4 * beat + 1;

  const drums = makeBuffer(ctx, len, (d, sr) => {
    for (let b = 0; b < bars * 4; b++) {
      const t0 = lead + b * beat;
      const hit = (t, fn, dur) => { const s = Math.round(t * sr); for (let i = 0; i < dur * sr && s + i < d.length; i++) d[s + i] += fn(i / sr); };
      if (b % 4 === 0 || b % 4 === 2) hit(t0, (t) => 0.9 * Math.sin(2 * Math.PI * (50 + 90 * Math.exp(-t * 30)) * t) * Math.exp(-t * 9), 0.4); // 大鼓
      if (b % 4 === 1 || b % 4 === 3) hit(t0, (t) => (0.5 * rnd() + 0.3 * Math.sin(2 * Math.PI * 190 * t)) * Math.exp(-t * 18), 0.25); // 小鼓
      for (const h of [0, 0.5]) hit(t0 + h * beat, (t) => 0.18 * rnd() * Math.exp(-t * 60), 0.06); // 鈸
    }
  });

  const prog = [[48, 52, 55], [45, 48, 52], [41, 45, 48], [43, 47, 50]]; // C Am F G
  const bass = makeBuffer(ctx, len, (d, sr) => {
    for (let bar = 0; bar < bars; bar++) {
      const root = prog[bar % 4][0] - 12;
      for (let k = 0; k < 4; k++) {
        const m = k === 3 ? root + 7 : root, t0 = lead + (bar * 4 + k) * beat, s = Math.round(t0 * sr);
        for (let i = 0; i < beat * 0.9 * sr; i++) {
          const t = i / sr, f = hz(m);
          d[s + i] += 0.45 * (Math.sin(2 * Math.PI * f * t) + 0.3 * Math.sin(4 * Math.PI * f * t)) * Math.min(1, t * 200) * Math.exp(-t * 2.5);
        }
      }
    }
  });

  const pad = makeBuffer(ctx, len, (d, sr, ch) => {
    for (let bar = 0; bar < bars; bar++) {
      const t0 = lead + bar * 4 * beat, s = Math.round(t0 * sr), n = Math.round(4 * beat * sr);
      for (const m of prog[bar % 4]) {
        const f = hz(m + 12) * (ch ? 1.003 : 0.997);
        for (let i = 0; i < n; i++) {
          const t = i / sr, env = Math.min(1, t * 4) * Math.min(1, (n / sr - t) * 4);
          d[s + i] += 0.09 * env * (Math.sin(2 * Math.PI * f * t) + 0.4 * Math.sin(2 * Math.PI * 2 * f * t + ch));
        }
      }
    }
  }, 2);

  // 旋律：整段都有「嘶——」的底噪，前 1 秒只有雜訊，正好拿來學習降噪
  const melody = [64, 64, 65, 67, 67, 65, 64, 62, 60, 60, 62, 64, 64, 62, 62, -1, 64, 64, 65, 67, 67, 65, 64, 62, 60, 60, 62, 64, 62, 60, 60, -1];
  const vox = makeBuffer(ctx, len, (d, sr) => {
    for (let i = 0; i < d.length; i++) d[i] = 0.025 * rnd();
    melody.forEach((m, k) => {
      if (m < 0) return;
      const t0 = lead + k * beat, s = Math.round(t0 * sr), n = Math.round(beat * 0.92 * sr);
      for (let i = 0; i < n; i++) {
        const t = i / sr, vib = 1 + 0.004 * Math.sin(2 * Math.PI * 5.5 * t);
        const f = hz(m + 12) * vib, env = Math.min(1, t * 30) * Math.min(1, (n / sr - t) * 20);
        d[s + i] += 0.28 * env * (Math.sin(2 * Math.PI * f * t) + 0.35 * Math.sin(4 * Math.PI * f * t) + 0.12 * Math.sin(6 * Math.PI * f * t));
      }
    });
  });

  return {
    bpm,
    tracks: [
      { name: "鼓", buffer: drums, volume: -2 },
      { name: "貝斯", buffer: bass, volume: -4 },
      { name: "和弦", buffer: pad, volume: -6, pan: 0 },
      { name: "旋律（有底噪）", buffer: vox, volume: -3, pan: 0.1 },
    ],
  };
}
