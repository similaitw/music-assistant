// 音檔分析：全部在瀏覽器裡算，不上傳。
// 結果：基本資訊、音量、音高曲線、和弦時間軸、平均頻譜，並可播放。

import { resumeAudio } from "../../core/audio.js";
import { detectPitch, rms } from "../../core/pitch.js";
import { magnitudeSpectrum } from "../../core/fft.js";
import { chromaFromSpectrum, detectChord } from "../../core/chord.js";
import { toDb, peak } from "../../core/levels.js";
import { freqToMidi, midiToName, NOTE_NAMES } from "../../core/notes.js";
import { fitCanvas, cssVar, showError } from "../../ui/canvas.js";

const MAX_SEC = 600; // 最多分析 10 分鐘
const PITCH_HOP = 0.04, PITCH_WIN = 2048;
const CHORD_HOP = 0.25, CHORD_WIN = 8192;

const fmtTime = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
const yieldUI = () => new Promise((r) => setTimeout(r, 0));

export function mount(root) {
  root.innerHTML = `
    <article class="card">
      <header class="card-head"><h2>音檔分析</h2><span class="tag">不會上傳</span></header>
      <label class="drop" id="drop">
        <input type="file" id="file" accept="audio/*,.mp3,.wav,.m4a,.ogg,.flac,.aac" />
        <span>把音檔拖到這裡，或<b>點一下選擇檔案</b></span>
        <small>MP3、WAV、M4A、OGG、FLAC（依瀏覽器支援）</small>
      </label>
      <div class="progress" id="prog" hidden><span></span><em></em></div>
      <p class="err" id="err" role="alert"></p>
    </article>
    <div id="result" hidden>
      <article class="card">
        <header class="card-head"><h2 id="fname"></h2>
          <div class="row tight"><button id="play" class="primary">播放</button></div>
        </header>
        <dl class="stats" id="info"></dl>
      </article>
      <article class="card">
        <header class="card-head"><h2>音高曲線</h2><span class="hint" id="range"></span></header>
        <div class="scope-wrap"><canvas id="pitch" class="scope tall" aria-label="音高隨時間變化"></canvas></div>
        <p class="hint">適合單一旋律（人聲、獨奏樂器）。點圖可以從那個位置播放。</p>
      </article>
      <article class="card">
        <header class="card-head"><h2>和弦時間軸</h2><span class="hint" id="keyGuess"></span></header>
        <div class="chord-line" id="chords"></div>
      </article>
      <article class="card">
        <header class="card-head"><h2>平均頻譜</h2></header>
        <canvas id="spec" class="scope short" aria-label="整首平均頻譜"></canvas>
      </article>
    </div>
  `;
  const $ = (s) => root.querySelector(s);
  let audio = null; // { buffer, mono, pitches, chords, spectrum }
  let source = null, playStart = 0, playOffset = 0, raf = 0, cancelled = false;

  async function analyze(file) {
    showError($("#err"));
    stopPlay();
    $("#result").hidden = true;
    const prog = $("#prog");
    const setProg = (p, label) => {
      prog.hidden = false;
      prog.querySelector("span").style.width = Math.round(p * 100) + "%";
      prog.querySelector("em").textContent = label;
    };
    try {
      setProg(0.02, "讀取檔案…");
      const ctx = await resumeAudio();
      const buffer = await ctx.decodeAudioData(await file.arrayBuffer());
      const sr = buffer.sampleRate;
      const len = Math.min(buffer.length, MAX_SEC * sr);
      const mono = new Float32Array(len);
      for (let c = 0; c < buffer.numberOfChannels; c++) {
        const d = buffer.getChannelData(c);
        for (let i = 0; i < len; i++) mono[i] += d[i] / buffer.numberOfChannels;
      }
      // 音量
      let pk = 0, sum = 0;
      for (let c = 0; c < buffer.numberOfChannels; c++) pk = Math.max(pk, peak(buffer.getChannelData(c)));
      for (let i = 0; i < len; i++) sum += mono[i] * mono[i];
      const loudness = { peak: toDb(pk), rms: toDb(Math.sqrt(sum / len)) };

      // 音高
      const pitches = [];
      const hop = Math.round(PITCH_HOP * sr);
      const win = new Float32Array(PITCH_WIN);
      const total = Math.floor((len - PITCH_WIN) / hop);
      for (let i = 0; i <= total; i++) {
        if (cancelled) return;
        win.set(mono.subarray(i * hop, i * hop + PITCH_WIN));
        let midi = null;
        if (rms(win) > 0.01) {
          const p = detectPitch(win, sr);
          if (p && p.clarity > 0.88) midi = freqToMidi(p.freq);
        }
        pitches.push(midi);
        if (i % 200 === 0) { setProg(0.05 + 0.6 * (i / total), "分析音高…"); await yieldUI(); }
      }

      // 和弦＋平均頻譜
      const chords = [];
      const spectrum = new Float32Array(CHORD_WIN / 2);
      const chop = Math.round(CHORD_HOP * sr);
      const cwin = new Float32Array(CHORD_WIN);
      const ctotal = Math.max(0, Math.floor((len - CHORD_WIN) / chop));
      const keyChroma = new Float32Array(12);
      let smooth = new Float32Array(12);
      for (let i = 0; i <= ctotal; i++) {
        if (cancelled) return;
        cwin.set(mono.subarray(i * chop, i * chop + CHORD_WIN));
        const mag = magnitudeSpectrum(cwin);
        for (let k = 0; k < mag.length; k++) spectrum[k] += (mag[k] * mag[k]) / (ctotal + 1);
        const { chroma, energy } = chromaFromSpectrum(mag, sr);
        const loud = energy > 1e-6;
        for (let k = 0; k < 12; k++) {
          smooth[k] = smooth[k] * 0.5 + (loud ? chroma[k] : 0) * 0.5;
          keyChroma[k] += loud ? chroma[k] : 0;
        }
        const c = loud ? detectChord(smooth) : null;
        chords.push({ t: (i * chop + CHORD_WIN / 2) / sr, name: c?.name ?? null });
        if (i % 40 === 0) { setProg(0.65 + 0.33 * (i / Math.max(1, ctotal)), "辨識和弦…"); await yieldUI(); }
      }

      audio = { file, buffer, len, sr, loudness, pitches, chords, spectrum, keyChroma };
      prog.hidden = true;
      render();
    } catch (e) {
      prog.hidden = true;
      showError($("#err"), e?.name === "EncodingError" ? new Error("這個檔案格式瀏覽器讀不了，換成 MP3 或 WAV 試試") : e);
    }
  }

  function render() {
    const a = audio;
    $("#result").hidden = false;
    $("#fname").textContent = a.file.name;
    const dur = a.buffer.duration;
    const cut = a.len < a.buffer.length ? `（只分析前 ${MAX_SEC / 60} 分鐘）` : "";
    const voiced = a.pitches.filter((m) => m != null);
    const sorted = voiced.slice().sort((x, y) => x - y);
    const lo = sorted[Math.floor(sorted.length * 0.03)], hi = sorted[Math.floor(sorted.length * 0.97)];
    $("#info").innerHTML = [
      ["長度", fmtTime(dur) + cut],
      ["取樣率", `${(a.sr / 1000).toFixed(1)} kHz`],
      ["聲道", a.buffer.numberOfChannels === 1 ? "單聲道" : `${a.buffer.numberOfChannels} 聲道`],
      ["峰值", `${a.loudness.peak.toFixed(1)} dBFS`],
      ["平均音量 RMS", `${a.loudness.rms.toFixed(1)} dBFS`],
      ["音域", voiced.length > 10 ? `${midiToName(lo)} – ${midiToName(hi)}` : "—"],
    ].map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join("");
    $("#range").textContent = voiced.length ? `有音高的部分約佔 ${Math.round((voiced.length / a.pitches.length) * 100)}%` : "沒有偵測到清楚的音高";

    // 調性猜測（Krumhansl 音級分布比對）
    $("#keyGuess").textContent = guessKey(a.keyChroma);

    // 和弦時間軸：合併相同、去掉太短的
    const segs = [];
    for (const c of a.chords) {
      const last = segs[segs.length - 1];
      if (last && last.name === c.name) last.end = c.t + CHORD_HOP;
      else segs.push({ name: c.name, start: Math.max(0, c.t - CHORD_HOP / 2), end: c.t + CHORD_HOP / 2 });
    }
    const merged = [];
    for (const s of segs) {
      if (s.end - s.start < 0.6 && merged.length) { merged[merged.length - 1].end = s.end; continue; }
      const last = merged[merged.length - 1];
      if (last && last.name === s.name) last.end = s.end;
      else merged.push({ ...s });
    }
    const shown = merged.filter((s) => s.name);
    $("#chords").replaceChildren(...(shown.length ? shown.map((s) => {
      const b = document.createElement("button");
      b.className = "chord-chip";
      b.innerHTML = `<b>${s.name}</b><small>${fmtTime(s.start)}</small>`;
      b.title = `從 ${fmtTime(s.start)} 播放`;
      b.addEventListener("click", () => play(s.start));
      return b;
    }) : [Object.assign(document.createElement("p"), { className: "hint", textContent: "沒有辨識到明顯的和弦（可能是單音旋律或打擊樂）" })]));

    drawPitch();
    drawSpectrum();
  }

  function drawPitch(playhead = null) {
    const a = audio;
    const { g, w, h } = fitCanvas($("#pitch"));
    g.fillStyle = cssVar("--surface-2"); g.fillRect(0, 0, w, h);
    const voiced = a.pitches.filter((m) => m != null);
    let lo = 48, hi = 72;
    if (voiced.length) {
      const s = voiced.slice().sort((x, y) => x - y);
      lo = Math.floor(s[Math.floor(s.length * 0.02)]) - 2;
      hi = Math.ceil(s[Math.floor(s.length * 0.98)]) + 2;
      if (hi - lo < 12) { const mid = (hi + lo) / 2; lo = Math.floor(mid - 6); hi = Math.ceil(mid + 6); }
    }
    const y = (m) => h - ((m - lo) / (hi - lo)) * h;
    g.font = "11px system-ui";
    for (let m = Math.ceil(lo); m <= hi; m++) {
      const pc = ((m % 12) + 12) % 12;
      if (pc === 0 || pc === 7 || hi - lo <= 16) {
        g.strokeStyle = cssVar("--line"); g.globalAlpha = pc === 0 ? 1 : 0.5;
        g.beginPath(); g.moveTo(0, Math.round(y(m)) + 0.5); g.lineTo(w, Math.round(y(m)) + 0.5); g.stroke();
        g.globalAlpha = 1; g.fillStyle = cssVar("--ink-2");
        g.fillText(midiToName(m), 4, y(m) - 2);
      }
    }
    const dur = a.len / a.sr;
    g.fillStyle = cssVar("--accent");
    a.pitches.forEach((m, i) => {
      if (m == null || m < lo || m > hi) return;
      g.fillRect((i * PITCH_HOP / dur) * w, y(m) - 1.5, Math.max(1.5, (PITCH_HOP / dur) * w), 3);
    });
    if (playhead != null) {
      g.fillStyle = cssVar("--ink");
      g.fillRect((playhead / dur) * w, 0, 2, h);
    }
  }

  function drawSpectrum() {
    const a = audio;
    const { g, w, h } = fitCanvas($("#spec"));
    g.fillStyle = cssVar("--surface-2"); g.fillRect(0, 0, w, h);
    const binHz = a.sr / CHORD_WIN, fMax = Math.min(20000, a.sr / 2);
    const x = (f) => (Math.log10(f / 20) / Math.log10(fMax / 20)) * w;
    const dbs = Array.from(a.spectrum, (p) => 10 * Math.log10(p + 1e-14));
    const top = Math.max(...dbs.slice(2)), bottom = top - 80;
    const y = (d) => h - ((Math.max(bottom, d) - bottom) / 80) * h;
    g.strokeStyle = cssVar("--line"); g.fillStyle = cssVar("--ink-2"); g.font = "11px system-ui";
    for (const f of [50, 100, 200, 500, 1000, 2000, 5000, 10000]) {
      if (f > fMax) continue;
      g.beginPath(); g.moveTo(x(f), 0); g.lineTo(x(f), h); g.stroke();
      g.fillText(f >= 1000 ? f / 1000 + "k" : f, x(f) + 3, h - 4);
    }
    g.beginPath();
    let started = false;
    for (let k = 1; k < dbs.length; k++) {
      const f = k * binHz;
      if (f < 20 || f > fMax) continue;
      started ? g.lineTo(x(f), y(dbs[k])) : (g.moveTo(x(f), y(dbs[k])), (started = true));
    }
    g.strokeStyle = cssVar("--accent"); g.lineWidth = 1.5; g.stroke();
  }

  // ---- 播放 ----
  async function play(from = 0) {
    stopPlay();
    const ctx = await resumeAudio();
    source = ctx.createBufferSource();
    source.buffer = audio.buffer;
    source.connect(ctx.destination);
    source.onended = () => { if (source && ctx.currentTime - playStart + playOffset >= audio.buffer.duration - 0.05) stopPlay(); };
    playOffset = from;
    playStart = ctx.currentTime;
    source.start(0, from);
    $("#play").textContent = "停止";
    const step = () => {
      const t = playOffset + (ctx.currentTime - playStart);
      if (t <= audio.len / audio.sr) drawPitch(t);
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
  }
  function stopPlay() {
    cancelAnimationFrame(raf);
    if (source) { source.onended = null; try { source.stop(); } catch { /* 已經停了 */ } source.disconnect(); }
    source = null;
    $("#play").textContent = "播放";
    if (audio) drawPitch();
  }

  $("#file").addEventListener("change", (e) => e.target.files[0] && analyze(e.target.files[0]));
  const drop = $("#drop");
  drop.addEventListener("dragover", (e) => { e.preventDefault(); drop.classList.add("over"); });
  drop.addEventListener("dragleave", () => drop.classList.remove("over"));
  drop.addEventListener("drop", (e) => {
    e.preventDefault(); drop.classList.remove("over");
    const f = e.dataTransfer.files[0];
    if (f) analyze(f);
  });
  $("#play").addEventListener("click", () => (source ? stopPlay() : play(0)));
  $("#pitch").addEventListener("click", (e) => {
    if (!audio) return;
    const r = e.currentTarget.getBoundingClientRect();
    play(((e.clientX - r.left) / r.width) * (audio.len / audio.sr));
  });
  const onResize = () => { if (audio && !$("#result").hidden) { drawPitch(); drawSpectrum(); } };
  window.addEventListener("resize", onResize);

  return {
    unmount() {
      cancelled = true;
      stopPlay();
      window.removeEventListener("resize", onResize);
    },
  };
}

// Krumhansl–Kessler 調性輪廓
const MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const MINOR = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
export function guessKey(chroma) {
  if (!chroma.some((v) => v > 0)) return "";
  const corr = (prof, root) => {
    const xs = [...Array(12)].map((_, i) => chroma[(i + root) % 12]);
    const mx = xs.reduce((a, b) => a + b) / 12, mp = prof.reduce((a, b) => a + b) / 12;
    let n = 0, dx = 0, dp = 0;
    for (let i = 0; i < 12; i++) { n += (xs[i] - mx) * (prof[i] - mp); dx += (xs[i] - mx) ** 2; dp += (prof[i] - mp) ** 2; }
    return n / Math.sqrt(dx * dp || 1);
  };
  let best = { r: -2 };
  for (let root = 0; root < 12; root++) {
    const a = corr(MAJOR, root), b = corr(MINOR, root);
    if (a > best.r) best = { r: a, name: `${NOTE_NAMES[root]} 大調` };
    if (b > best.r) best = { r: b, name: `${NOTE_NAMES[root]} 小調` };
  }
  return best.r > 0.5 ? `可能是 ${best.name}` : "";
}
