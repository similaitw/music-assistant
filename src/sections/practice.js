// 練習工具（第 1 步只放核心示範：節拍器、調音器）
// 第 2 步會補上：拍號 2/4–7/8 完整選單、和弦辨識、頻譜、分貝計

import { Metronome, createTapTempo, delayUntil } from "../core/metronome.js";
import { PitchTracker } from "../core/pitch.js";
import { midiToName, midiToJianpu, centsOff } from "../core/notes.js";

export const title = "練習工具";

export function mount(root) {
  root.innerHTML = `
    <section class="page-head">
      <p class="eyebrow">練習工具</p>
      <h1>節拍器與調音器</h1>
      <p class="lede">兩個工具共用同一個音訊核心。麥克風只要允許一次，切到其他區也能繼續用。</p>
    </section>

    <div class="grid two">
      <article class="card" id="metro">
        <header class="card-head"><h2>節拍器</h2><span class="tag">核心示範</span></header>
        <div class="bpm">
          <button class="round" data-step="-1" aria-label="慢一點">−</button>
          <output id="bpmOut" aria-live="polite">100</output>
          <button class="round" data-step="1" aria-label="快一點">＋</button>
        </div>
        <input id="bpm" type="range" min="30" max="260" value="100" aria-label="速度 BPM" />
        <div class="beat-dots" id="dots"></div>
        <div class="row">
          <label>拍號
            <select id="sig">
              <option value="2/4">2/4</option>
              <option value="3/4">3/4</option>
              <option value="4/4" selected>4/4</option>
              <option value="6/8">6/8</option>
            </select>
          </label>
          <label>細分
            <select id="sub">
              <option value="1">不細分</option>
              <option value="2">八分</option>
              <option value="3">三連音</option>
              <option value="4">十六分</option>
            </select>
          </label>
        </div>
        <div class="row">
          <button id="metroGo" class="primary">開始</button>
          <button id="tap" class="ghost">Tap 打拍子</button>
        </div>
      </article>

      <article class="card" id="tuner">
        <header class="card-head"><h2>調音器</h2><span class="tag">核心示範</span></header>
        <div class="tuner-face">
          <div class="note" id="tNote">–</div>
          <div class="sub" id="tSub">按「開始聽」，對著麥克風發出一個音</div>
          <div class="meter" aria-hidden="true">
            <span class="tick c"></span><span class="needle" id="needle"></span>
          </div>
          <div class="scale"><span>−50</span><span>0</span><span>+50 音分</span></div>
        </div>
        <div class="level"><span id="tLevel"></span></div>
        <div class="row">
          <button id="tunerGo" class="primary">開始聽</button>
          <label>標準音 A4
            <input id="a4" type="number" min="415" max="466" value="440" /> Hz
          </label>
        </div>
        <p class="err" id="tErr" role="alert"></p>
      </article>
    </div>
  `;

  const $ = (s) => root.querySelector(s);

  // ---- 節拍器 ----
  const dots = $("#dots");
  const metro = new Metronome({
    onTick: ({ time, beat, sub }) => {
      if (sub !== 0) return;
      delayUntil(time, () => {
        [...dots.children].forEach((d, i) => d.classList.toggle("on", i === beat));
      });
    },
  });
  const drawDots = () => {
    dots.replaceChildren(...Array.from({ length: metro.beats }, (_, i) => {
      const d = document.createElement("i");
      if (i === 0) d.className = "accent";
      return d;
    }));
  };
  drawDots();
  const setBpm = (v) => {
    const bpm = Math.max(30, Math.min(260, Math.round(v)));
    metro.bpm = bpm;
    $("#bpm").value = bpm;
    $("#bpmOut").textContent = bpm;
  };
  $("#bpm").addEventListener("input", (e) => setBpm(+e.target.value));
  root.querySelectorAll("[data-step]").forEach((b) =>
    b.addEventListener("click", () => setBpm(metro.bpm + +b.dataset.step)),
  );
  $("#sig").addEventListener("change", (e) => {
    const [n, u] = e.target.value.split("/").map(Number);
    metro.beats = n; metro.unit = u;
    drawDots();
  });
  $("#sub").addEventListener("change", (e) => (metro.subdivision = +e.target.value));
  $("#metroGo").addEventListener("click", async () => {
    if (metro.running) {
      metro.stop();
      $("#metroGo").textContent = "開始";
      [...dots.children].forEach((d) => d.classList.remove("on"));
    } else {
      await metro.start();
      $("#metroGo").textContent = "停止";
    }
  });
  const tap = createTapTempo();
  $("#tap").addEventListener("click", () => {
    const bpm = tap();
    if (bpm) setBpm(bpm);
  });

  // ---- 調音器 ----
  const needle = $("#needle");
  const tracker = new PitchTracker({
    onPitch: ({ midi, rms }) => {
      $("#tLevel").style.width = Math.min(100, rms * 500) + "%";
      if (midi == null) {
        $("#tSub").textContent = rms > 0.01 ? "音高不清楚" : "沒有聲音";
        needle.classList.remove("in-tune");
        return;
      }
      const c = centsOff(midi);
      $("#tNote").textContent = midiToName(midi);
      $("#tSub").textContent = `簡譜 ${midiToJianpu(midi)}（C 調）　${c > 0 ? "+" : ""}${c} 音分`;
      needle.style.left = 50 + c + "%";
      needle.classList.toggle("in-tune", Math.abs(c) <= 5);
    },
  });
  $("#a4").addEventListener("change", (e) => (tracker.a4 = +e.target.value || 440));
  $("#tunerGo").addEventListener("click", async () => {
    $("#tErr").textContent = "";
    if (tracker.running) {
      tracker.stop();
      $("#tunerGo").textContent = "開始聽";
      return;
    }
    try {
      await tracker.start();
      $("#tunerGo").textContent = "停止";
    } catch (e) {
      $("#tErr").textContent = e.message;
    }
  });

  return {
    unmount() {
      metro.stop();
      tracker.stop(); // 只停止取樣，麥克風本身留著給其他區用
    },
  };
}
