import { createMicAnalyser, getAudioContext } from "../../core/audio.js";
import { freqToMidi, midiToName, centsOff } from "../../core/notes.js";
import { fitCanvas, cssVar, loop, showError } from "../../ui/canvas.js";

const F_MIN = 20, F_MAX = 20000, DB_MIN = -110, DB_MAX = -10;

export function mount(root) {
  root.innerHTML = `
    <article class="card">
      <header class="card-head">
        <h2>頻譜</h2>
        <div class="readout"><b id="peakF">—</b><span id="peakN"></span></div>
      </header>
      <div class="scope-wrap">
        <canvas id="spec" class="scope" aria-label="即時頻譜圖"></canvas>
        <canvas id="wf" class="scope short" aria-label="頻譜瀑布圖"></canvas>
      </div>
      <div class="row">
        <button id="go" class="primary">開始</button>
        <button id="freeze" class="ghost" disabled>暫停畫面</button>
        <label>解析度
          <select id="fft">
            <option value="2048">快（2048）</option>
            <option value="8192" selected>標準（8192）</option>
            <option value="16384">細（16384）</option>
          </select>
        </label>
        <label>平滑
          <input id="smooth" type="range" min="0" max="95" value="70" style="width:110px" />
        </label>
        <label class="switch"><input type="checkbox" id="hold" checked /> <span>峰值保持</span></label>
      </div>
      <p class="hint">橫軸是對數頻率（20 Hz – 20 kHz），縱軸是 dBFS。下方瀑布圖越亮代表該頻率越強。</p>
      <p class="err" id="err" role="alert"></p>
    </article>
  `;
  const $ = (s) => root.querySelector(s);
  const spec = $("#spec"), wf = $("#wf");
  let an = null, stopLoop = null, frozen = false;
  let data = null, holdArr = null;

  const sr = () => getAudioContext().sampleRate;
  const fMax = () => Math.min(F_MAX, sr() / 2);
  const xOf = (f, w) => (Math.log10(f / F_MIN) / Math.log10(fMax() / F_MIN)) * w;
  const yOf = (db, h) => h - ((db - DB_MIN) / (DB_MAX - DB_MIN)) * h;

  function drawGrid(g, w, h) {
    g.fillStyle = cssVar("--surface-2");
    g.fillRect(0, 0, w, h);
    g.strokeStyle = cssVar("--line");
    g.fillStyle = cssVar("--ink-2");
    g.font = "11px system-ui";
    g.lineWidth = 1;
    for (const f of [50, 100, 200, 500, 1000, 2000, 5000, 10000]) {
      const x = Math.round(xOf(f, w)) + 0.5;
      g.beginPath(); g.moveTo(x, 0); g.lineTo(x, h); g.stroke();
      g.fillText(f >= 1000 ? f / 1000 + "k" : f, x + 3, h - 4);
    }
    for (let db = -100; db <= -20; db += 20) {
      const y = Math.round(yOf(db, h)) + 0.5;
      g.beginPath(); g.moveTo(0, y); g.lineTo(w, y); g.stroke();
      g.fillText(db, 3, y - 3);
    }
  }

  function drawIdle() {
    const { g, w, h } = fitCanvas(spec);
    drawGrid(g, w, h);
    const r = fitCanvas(wf);
    r.g.fillStyle = cssVar("--surface-2");
    r.g.fillRect(0, 0, r.w, r.h);
  }

  function frame() {
    if (!an) return;
    if (!frozen) an.getFloatFrequencyData(data);
    const { g, w, h } = fitCanvas(spec);
    drawGrid(g, w, h);
    const binHz = sr() / an.fftSize;
    // 峰值保持（慢慢掉下來）
    if ($("#hold").checked) {
      for (let k = 0; k < data.length; k++) holdArr[k] = Math.max(data[k], holdArr[k] - 0.4);
      g.strokeStyle = cssVar("--ink-2");
      g.globalAlpha = 0.5;
      path(g, holdArr, w, h, binHz);
      g.stroke();
      g.globalAlpha = 1;
    }
    // 主曲線
    const accent = cssVar("--accent");
    path(g, data, w, h, binHz);
    g.lineTo(w, h); g.lineTo(0, h); g.closePath();
    const grad = g.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, accent + "88"); grad.addColorStop(1, accent + "05");
    g.fillStyle = grad; g.fill();
    path(g, data, w, h, binHz);
    g.strokeStyle = accent; g.lineWidth = 1.5; g.stroke();

    // 最強的頻率
    let best = -1, bv = -Infinity;
    for (let k = Math.ceil(F_MIN / binHz); k < data.length - 1; k++) if (data[k] > bv) { bv = data[k]; best = k; }
    if (best > 0 && bv > -85) {
      const a = data[best - 1], b = data[best], c = data[best + 1], d = a - 2 * b + c;
      const f = (best + (d ? (0.5 * (a - c)) / d : 0)) * binHz;
      const m = freqToMidi(f);
      $("#peakF").textContent = f < 1000 ? `${f.toFixed(1)} Hz` : `${(f / 1000).toFixed(2)} kHz`;
      const c2 = centsOff(m);
      $("#peakN").textContent = ` ${midiToName(m)} ${c2 > 0 ? "+" : ""}${c2}¢　${bv.toFixed(0)} dB`;
      g.fillStyle = cssVar("--ink");
      g.beginPath(); g.arc(xOf(f, w), yOf(bv, h), 3.5, 0, 7); g.fill();
    } else {
      $("#peakF").textContent = "—"; $("#peakN").textContent = "";
    }
    if (!frozen) waterfall(binHz);
  }

  function path(g, arr, w, h, binHz) {
    g.beginPath();
    let started = false, lastX = -1;
    for (let k = 1; k < arr.length; k++) {
      const f = k * binHz;
      if (f < F_MIN || f > fMax()) continue;
      const x = xOf(f, w);
      if (x - lastX < 0.5 && started) continue; // 高頻區很多 bin 擠在同一像素
      const y = yOf(Math.max(DB_MIN, arr[k]), h);
      if (!started) { g.moveTo(x, y); started = true; } else g.lineTo(x, y);
      lastX = x;
    }
  }

  function waterfall(binHz) {
    const { g, w, h } = fitCanvas(wf);
    const dpr = window.devicePixelRatio || 1;
    // 整張往下移 1 列，最上面畫新的一列
    g.save(); g.setTransform(1, 0, 0, 1, 0, 0);
    g.drawImage(wf, 0, 0, wf.width, wf.height - dpr, 0, dpr, wf.width, wf.height - dpr);
    g.restore();
    const cols = Math.ceil(w);
    for (let x = 0; x < cols; x++) {
      const f = F_MIN * (fMax() / F_MIN) ** (x / w);
      const db = data[Math.min(data.length - 1, Math.round(f / binHz))];
      const v = Math.max(0, Math.min(1, (db - DB_MIN) / (DB_MAX - DB_MIN)));
      g.fillStyle = `hsl(${30 - v * 10} ${40 + v * 55}% ${8 + v * 62}%)`;
      g.fillRect(x, 0, 1, 1);
    }
  }

  async function start() {
    showError($("#err"));
    try {
      an = await createMicAnalyser(+$("#fft").value);
      an.smoothingTimeConstant = +$("#smooth").value / 100;
      data = new Float32Array(an.frequencyBinCount).fill(DB_MIN);
      holdArr = new Float32Array(an.frequencyBinCount).fill(DB_MIN);
      stopLoop = loop(frame);
      $("#go").textContent = "停止";
      $("#freeze").disabled = false;
    } catch (e) {
      showError($("#err"), e);
    }
  }
  function stop() {
    stopLoop?.(); stopLoop = null;
    an?.disconnect(); an = null;
    frozen = false;
    $("#go").textContent = "開始";
    $("#freeze").textContent = "暫停畫面";
    $("#freeze").disabled = true;
  }

  $("#go").addEventListener("click", () => (an ? stop() : start()));
  $("#freeze").addEventListener("click", () => {
    frozen = !frozen;
    $("#freeze").textContent = frozen ? "繼續" : "暫停畫面";
  });
  $("#fft").addEventListener("change", () => { if (an) { stop(); start(); } });
  $("#smooth").addEventListener("input", (e) => { if (an) an.smoothingTimeConstant = +e.target.value / 100; });

  drawIdle();
  const onResize = () => { if (!an) drawIdle(); };
  window.addEventListener("resize", onResize);
  return {
    unmount() {
      stop();
      window.removeEventListener("resize", onResize);
    },
  };
}
