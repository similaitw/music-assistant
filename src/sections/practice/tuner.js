import { PitchTracker } from "../../core/pitch.js";
import { createMicAnalyser, getAudioContext } from "../../core/audio.js";
import { chromaFromSpectrum, detectChord } from "../../core/chord.js";
import { dbToMagnitudes } from "../../core/fft.js";
import { NOTE_NAMES, midiToName, midiToJianpu, centsOff, midiToFreq } from "../../core/notes.js";
import { playFreq } from "../../core/synth.js";
import { showError } from "../../ui/canvas.js";

// 常用調音（低音到高音，MIDI）
const TUNINGS = {
  chromatic: { name: "半音階（任何音）", notes: [] },
  guitar: { name: "吉他 E A D G B E", notes: [40, 45, 50, 55, 59, 64] },
  ukulele: { name: "烏克麗麗 G C E A", notes: [67, 60, 64, 69] },
  bass: { name: "貝斯 E A D G", notes: [28, 33, 38, 43] },
  violin: { name: "小提琴 G D A E", notes: [55, 62, 69, 76] },
};

export function mount(root) {
  root.innerHTML = `
    <div class="tool-grid">
      <article class="card tuner-card">
        <header class="card-head">
          <h2>調音器</h2>
          <select id="tuning" aria-label="調音模式">
            ${Object.entries(TUNINGS).map(([k, t]) => `<option value="${k}">${t.name}</option>`).join("")}
          </select>
        </header>
        <div class="dial">
          <svg viewBox="0 0 200 110" aria-hidden="true">
            <path class="arc" d="M15 100 A85 85 0 0 1 185 100" />
            <path class="arc-good" d="M91.1 15.5 A85 85 0 0 1 108.9 15.5" />
            ${[-50, -25, 0, 25, 50].map((c) => {
              const a = (c / 50) * 80 * (Math.PI / 180);
              const x1 = 100 + Math.sin(a) * 78, y1 = 100 - Math.cos(a) * 78;
              const x2 = 100 + Math.sin(a) * 90, y2 = 100 - Math.cos(a) * 90;
              return `<line class="tick" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" />`;
            }).join("")}
            <line id="needle" class="needle-line" x1="100" y1="100" x2="100" y2="22" />
            <circle cx="100" cy="100" r="5" class="hub" />
          </svg>
          <div class="dial-read">
            <div class="note" id="note">–</div>
            <div class="cents" id="cents">&nbsp;</div>
          </div>
        </div>
        <div class="tuner-meta">
          <span id="freq">— Hz</span>
          <span id="jp">簡譜 —</span>
          <span id="target"></span>
        </div>
        <div class="strings" id="strings"></div>
        <div class="level"><span id="level"></span></div>
        <div class="row">
          <button id="go" class="primary">開始聽</button>
          <label>A4 = <input id="a4" type="number" min="415" max="466" value="440" /> Hz</label>
          <label>簡譜調性
            <select id="key">${NOTE_NAMES.map((n, i) => `<option value="${i}">${n}</option>`).join("")}</select>
          </label>
        </div>
        <p class="err" id="err" role="alert"></p>
      </article>

      <article class="card">
        <header class="card-head"><h2>和弦辨識</h2><span class="tag" id="chordConf"></span></header>
        <div class="chord-big" id="chord">–</div>
        <p class="hint center" id="chordSub">彈一個和弦，讓它響一下</p>
        <div class="chroma" id="chroma">
          ${NOTE_NAMES.map((n) => `<div class="cbar"><span style="height:0"></span><em>${n}</em></div>`).join("")}
        </div>
        <ol class="chord-history" id="history" aria-label="最近辨識到的和弦"></ol>
      </article>
    </div>
  `;
  const $ = (s) => root.querySelector(s);
  let tuning = TUNINGS.chromatic;
  let a4 = 440, tonic = 0;
  let smoothMidi = null;

  function drawStrings() {
    $("#strings").replaceChildren(...tuning.notes.map((m) => {
      const b = document.createElement("button");
      b.className = "string";
      b.dataset.midi = m;
      b.textContent = midiToName(m);
      b.title = "播放參考音";
      b.addEventListener("click", () => playFreq(midiToFreq(m, a4), { type: "piano", dur: 1.5 }));
      return b;
    }));
  }

  const setNeedle = (c) => {
    const deg = Math.max(-50, Math.min(50, c)) / 50 * 80;
    $("#needle").style.transform = `rotate(${deg}deg)`;
  };

  const tracker = new PitchTracker({
    minFreq: 25,
    fftSize: 4096, // 低音（貝斯 E1 約 41 Hz）需要較長的視窗
    onPitch: ({ midi, freq, rms }) => {
      $("#level").style.width = Math.min(100, rms * 500) + "%";
      if (midi == null) {
        smoothMidi = null;
        root.querySelector(".tuner-card").classList.remove("in-tune");
        $("#cents").textContent = rms > tracker.minRms ? "音高不清楚" : "等待聲音…";
        return;
      }
      // 輕微平滑，指針比較不會抖
      smoothMidi = smoothMidi == null || Math.abs(midi - smoothMidi) > 0.5 ? midi : smoothMidi * 0.6 + midi * 0.4;
      let target = Math.round(smoothMidi);
      if (tuning.notes.length) {
        target = tuning.notes.reduce((a, b) => (Math.abs(b - smoothMidi) < Math.abs(a - smoothMidi) ? b : a));
      }
      const c = Math.round((smoothMidi - target) * 100);
      const shown = tuning.notes.length ? target : smoothMidi;
      $("#note").textContent = midiToName(shown);
      $("#cents").textContent = tuning.notes.length && Math.abs(c) > 50
        ? (c > 0 ? "太高了，往下調" : "太低了，往上調")
        : `${c > 0 ? "+" : ""}${tuning.notes.length ? c : centsOff(smoothMidi)} 音分`;
      $("#freq").textContent = `${freq.toFixed(1)} Hz`;
      $("#jp").textContent = `簡譜 ${midiToJianpu(shown, tonic)}（1 = ${NOTE_NAMES[tonic]}）`;
      $("#target").textContent = tuning.notes.length ? `目標 ${midiToFreq(target, a4).toFixed(1)} Hz` : "";
      const cc = tuning.notes.length ? c : centsOff(smoothMidi);
      setNeedle(cc);
      root.querySelector(".tuner-card").classList.toggle("in-tune", Math.abs(cc) <= 5);
      root.querySelectorAll(".string").forEach((b) => b.classList.toggle("active", +b.dataset.midi === target));
    },
  });

  // ---- 和弦 ----
  let chordAn = null, chordTimer = null, chromaAvg = new Float32Array(12);
  let lastChord = null, sameCount = 0;
  const history = [];
  async function startChord() {
    chordAn = await createMicAnalyser(8192);
    chordAn.smoothingTimeConstant = 0.5;
    const db = new Float32Array(chordAn.frequencyBinCount);
    const mag = new Float32Array(db.length);
    const sr = getAudioContext().sampleRate;
    const bars = [...root.querySelectorAll(".cbar span")];
    chordTimer = setInterval(() => {
      chordAn.getFloatFrequencyData(db);
      dbToMagnitudes(db, mag);
      const { chroma, energy } = chromaFromSpectrum(mag, sr, { a4 });
      const loud = energy > 1e-6;
      for (let i = 0; i < 12; i++) chromaAvg[i] = chromaAvg[i] * 0.55 + (loud ? chroma[i] : 0) * 0.45;
      bars.forEach((b, i) => (b.style.height = Math.round(chromaAvg[i] * 100) + "%"));
      const c = loud ? detectChord(chromaAvg) : null;
      const name = c?.name ?? null;
      sameCount = name === lastChord ? sameCount + 1 : 0;
      lastChord = name;
      if (name && sameCount === 2) {
        $("#chord").textContent = name;
        $("#chordSub").textContent = `${c.type.label}　組成音：${c.type.intervals.map((iv) => NOTE_NAMES[(c.root + iv) % 12]).join("・")}`;
        $("#chordConf").textContent = `吻合度 ${Math.round(c.score * 100)}%`;
        if (history[0] !== name) {
          history.unshift(name);
          history.length = Math.min(history.length, 8);
          $("#history").replaceChildren(...history.map((h) => Object.assign(document.createElement("li"), { textContent: h })));
        }
      } else if (!loud && sameCount === 6) {
        $("#chordSub").textContent = "等待聲音…";
      }
    }, 120);
  }
  function stopChord() {
    clearInterval(chordTimer);
    chordTimer = null;
    chordAn?.disconnect();
    chordAn = null;
  }

  $("#tuning").addEventListener("change", (e) => { tuning = TUNINGS[e.target.value]; drawStrings(); });
  $("#a4").addEventListener("change", (e) => { a4 = +e.target.value || 440; tracker.a4 = a4; });
  $("#key").addEventListener("change", (e) => (tonic = +e.target.value));
  $("#go").addEventListener("click", async () => {
    showError($("#err"));
    if (tracker.running) {
      tracker.stop(); stopChord();
      $("#go").textContent = "開始聽";
      return;
    }
    try {
      await tracker.start();
      await startChord();
      $("#go").textContent = "停止";
    } catch (e) {
      tracker.stop(); stopChord();
      showError($("#err"), e);
    }
  });

  drawStrings();
  return {
    unmount() {
      tracker.stop();
      stopChord();
    },
  };
}
