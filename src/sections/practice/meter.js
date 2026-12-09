import { createMicAnalyser, getAudioContext } from "../../core/audio.js";
import { rms } from "../../core/pitch.js";
import { toDb, peak, aWeightingOffset, LeqMeter } from "../../core/levels.js";
import { dbToMagnitudes } from "../../core/fft.js";
import { fitCanvas, cssVar, loop, showError } from "../../ui/canvas.js";

const HISTORY_SEC = 60;
const STORE_KEY = "ma.meter.offset";

// 常見聲音大約多少分貝（給個感覺，不是精確值）
const REFS = [
  [30, "很安靜的房間"], [45, "安靜的圖書館"], [60, "一般對話"], [70, "吸塵器"],
  [85, "長時間聽要小心"], [95, "鋼琴大聲彈奏"], [105, "鼓組、演唱會"], [120, "會痛的程度"],
];

export function mount(root) {
  const saved = localStorage.getItem(STORE_KEY);
  root.innerHTML = `
    <div class="tool-grid">
      <article class="card meter-card">
        <header class="card-head">
          <h2>分貝計</h2>
          <div class="seg small" id="weight">
            <button data-w="A" aria-pressed="true">dB(A)</button>
            <button data-w="Z" aria-pressed="false">不加權</button>
          </div>
        </header>
        <div class="db-big"><output id="now">—</output><span id="unit">dB(A)</span></div>
        <p class="hint center" id="ref">按「開始量測」</p>
        <div class="vu" aria-hidden="true"><span id="bar"></span><i id="peakMark"></i></div>
        <div class="vu-scale"><span>30</span><span>60</span><span>90</span><span>120</span></div>
        <dl class="stats">
          <div><dt>最大</dt><dd id="max">—</dd></div>
          <div><dt>最小</dt><dd id="min">—</dd></div>
          <div><dt>平均 Leq</dt><dd id="leq">—</dd></div>
          <div><dt>瞬間峰值</dt><dd id="pk">—</dd></div>
        </dl>
        <div class="row">
          <button id="go" class="primary">開始量測</button>
          <button id="reset" class="ghost">重設統計</button>
        </div>
        <p class="err" id="err" role="alert"></p>
      </article>

      <article class="card">
        <header class="card-head"><h2>最近 60 秒</h2></header>
        <canvas id="hist" class="scope" aria-label="音量歷史曲線"></canvas>
        <div class="field">
          <span class="field-label">校正值 <output id="offOut"></output></span>
          <input id="offset" type="range" min="60" max="130" value="${saved ?? 100}" aria-label="校正值" />
          <p class="hint">手機和電腦的麥克風靈敏度都不一樣，這裡顯示的是<b>估計值</b>。如果手邊有分貝計，可以拿來對照，調整到兩邊數字一樣（會記在這台裝置上）。原始數位音量 = 顯示值 − 校正值（dBFS）。</p>
        </div>
      </article>
    </div>
  `;
  const $ = (s) => root.querySelector(s);
  let weighting = "A";
  let offset = +$("#offset").value;
  let an = null, stopLoop = null, timer = null;
  let buf, db, mag;
  const stats = new LeqMeter();
  const history = []; // [{t, v}]
  let fast = null, peakHold = -Infinity, peakHoldT = 0, aOff = 0;

  const fmt = (v) => (Number.isFinite(v) ? v.toFixed(1) : "—");
  const pct = (v) => Math.max(0, Math.min(100, ((v - 30) / 90) * 100));

  function measure() {
    an.getFloatTimeDomainData(buf);
    const z = toDb(rms(buf)) + offset;
    if (weighting === "A") {
      an.getFloatFrequencyData(db);
      // A 加權修正值變化不快，平滑一下
      aOff = aOff * 0.7 + aWeightingOffset(dbToMagnitudes(db, mag), getAudioContext().sampleRate) * 0.3;
    }
    const v = Math.max(0, z + (weighting === "A" ? aOff : 0));
    // 「快速」時間加權（約 125 ms）
    fast = fast == null ? v : fast + (v - fast) * 0.55;
    const pk = toDb(peak(buf)) + offset;
    return { v: fast, pk };
  }

  function tick() {
    const { v, pk } = measure();
    stats.add(v);
    const now = performance.now();
    if (v > peakHold || now - peakHoldT > 1500) { peakHold = v; peakHoldT = now; }
    $("#now").textContent = fmt(v);
    $("#bar").style.width = pct(v) + "%";
    $("#bar").dataset.zone = v >= 85 ? "loud" : v >= 70 ? "mid" : "ok";
    $("#peakMark").style.left = pct(peakHold) + "%";
    $("#max").textContent = fmt(stats.max);
    $("#min").textContent = fmt(stats.min);
    $("#leq").textContent = fmt(stats.leq);
    $("#pk").textContent = fmt(pk);
    const r = REFS.find(([d]) => v < d + 5) ?? REFS[REFS.length - 1];
    $("#ref").textContent = `大約像「${r[1]}」`;
    history.push({ t: now, v });
    while (history.length && now - history[0].t > HISTORY_SEC * 1000) history.shift();
  }

  function drawHistory() {
    const { g, w, h } = fitCanvas($("#hist"));
    g.fillStyle = cssVar("--surface-2"); g.fillRect(0, 0, w, h);
    g.strokeStyle = cssVar("--line"); g.fillStyle = cssVar("--ink-2"); g.font = "11px system-ui";
    const y = (v) => h - ((Math.max(30, Math.min(120, v)) - 30) / 90) * h;
    for (const d of [40, 60, 80, 100]) {
      const yy = Math.round(y(d)) + 0.5;
      g.beginPath(); g.moveTo(0, yy); g.lineTo(w, yy); g.stroke(); g.fillText(d, 4, yy - 3);
    }
    // 85 dB 警戒線
    g.strokeStyle = cssVar("--bad"); g.setLineDash([4, 4]);
    g.beginPath(); g.moveTo(0, y(85)); g.lineTo(w, y(85)); g.stroke(); g.setLineDash([]);
    if (history.length < 2) return;
    const now = performance.now();
    g.beginPath();
    history.forEach((p, i) => {
      const x = w - ((now - p.t) / (HISTORY_SEC * 1000)) * w;
      i ? g.lineTo(x, y(p.v)) : g.moveTo(x, y(p.v));
    });
    g.strokeStyle = cssVar("--accent"); g.lineWidth = 2; g.stroke();
  }

  async function start() {
    showError($("#err"));
    try {
      an = await createMicAnalyser(4096);
      buf = new Float32Array(an.fftSize);
      db = new Float32Array(an.frequencyBinCount);
      mag = new Float32Array(an.frequencyBinCount);
      timer = setInterval(tick, 100);
      stopLoop = loop(drawHistory);
      $("#go").textContent = "停止";
    } catch (e) {
      showError($("#err"), e);
    }
  }
  function stop() {
    clearInterval(timer); timer = null;
    stopLoop?.(); stopLoop = null;
    an?.disconnect(); an = null;
    fast = null;
    $("#go").textContent = "開始量測";
  }

  $("#go").addEventListener("click", () => (an ? stop() : start()));
  $("#reset").addEventListener("click", () => {
    stats.reset(); history.length = 0; peakHold = -Infinity;
    ["#max", "#min", "#leq", "#pk"].forEach((s) => ($(s).textContent = "—"));
    drawHistory();
  });
  root.querySelectorAll("[data-w]").forEach((b) =>
    b.addEventListener("click", () => {
      weighting = b.dataset.w;
      root.querySelectorAll("[data-w]").forEach((x) => x.setAttribute("aria-pressed", x === b));
      $("#unit").textContent = weighting === "A" ? "dB(A)" : "dB";
      stats.reset();
    }),
  );
  const showOffset = () => ($("#offOut").textContent = `+${offset} dB`);
  $("#offset").addEventListener("input", (e) => {
    offset = +e.target.value;
    localStorage.setItem(STORE_KEY, offset);
    showOffset();
  });
  showOffset();
  drawHistory();

  return { unmount: stop };
}
