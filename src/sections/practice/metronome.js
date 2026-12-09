import { createTapTempo, delayUntil } from "../../core/metronome.js";

const SIGS = ["2/4", "3/4", "4/4", "5/4", "6/4", "7/4", "3/8", "5/8", "6/8", "7/8", "9/8", "12/8"];
const SUBS = [
  [1, "不細分"],
  [2, "八分音符"],
  [3, "三連音"],
  [4, "十六分音符"],
];
// 常見速度術語（大約範圍）
const TEMPO_TERMS = [
  [40, "Grave 極慢板"], [60, "Largo 廣板"], [66, "Larghetto 小廣板"], [76, "Adagio 慢板"],
  [108, "Andante 行板"], [120, "Moderato 中板"], [156, "Allegro 快板"], [176, "Vivace 活潑的快板"],
  [200, "Presto 急板"], [999, "Prestissimo 最急板"],
];
const term = (bpm) => TEMPO_TERMS.find(([max]) => bpm < max)[1];

export function mount(root, { metronome: m, onMetroTick, metroChanged }) {
  root.innerHTML = `
    <div class="tool-grid">
      <article class="card metro-main">
        <div class="metro-display">
          <button class="round big" data-step="-1" aria-label="慢 1">−</button>
          <div class="bpm-read">
            <output id="bpmOut" aria-live="polite"></output>
            <span class="unit">BPM</span>
            <span class="term" id="term"></span>
          </div>
          <button class="round big" data-step="1" aria-label="快 1">＋</button>
        </div>
        <input id="bpm" type="range" min="20" max="300" aria-label="速度 BPM" />
        <div class="beat-row" id="beats" aria-hidden="true"></div>
        <div class="metro-actions">
          <button id="go" class="primary xl">開始</button>
          <button id="tap" class="ghost xl">Tap</button>
        </div>
        <p class="tap-info" id="tapInfo">連續點 Tap（或按 T）來量速度</p>
      </article>

      <article class="card">
        <header class="card-head"><h2>設定</h2></header>
        <div class="field">
          <span class="field-label">拍號</span>
          <div class="seg wrap" id="sig">
            ${SIGS.map((s) => `<button data-sig="${s}">${s}</button>`).join("")}
          </div>
        </div>
        <div class="field">
          <span class="field-label">每拍細分</span>
          <div class="seg" id="sub">
            ${SUBS.map(([v, l]) => `<button data-sub="${v}">${l}</button>`).join("")}
          </div>
        </div>
        <div class="field">
          <label class="switch"><input type="checkbox" id="accent" /> <span>首拍重音</span></label>
          <p class="hint">關掉就是無重音循環：每一拍聲音都一樣。</p>
        </div>
        <div class="field">
          <span class="field-label">音量 <output id="volOut"></output></span>
          <input id="vol" type="range" min="0" max="100" aria-label="音量" />
        </div>
        <details class="keys">
          <summary>鍵盤快捷鍵</summary>
          <dl>
            <dt>空白鍵</dt><dd>開始／停止</dd>
            <dt>T</dt><dd>Tap 打拍子</dd>
            <dt>↑ ↓</dt><dd>速度 ±1（按住 Shift ±10）</dd>
            <dt>A</dt><dd>首拍重音開關</dd>
            <dt>1–4</dt><dd>細分</dd>
          </dl>
        </details>
      </article>
    </div>
  `;
  const $ = (s) => root.querySelector(s);
  const beatsEl = $("#beats");

  function drawBeats() {
    const cells = [];
    for (let b = 0; b < m.beats; b++) {
      const c = document.createElement("div");
      c.className = "beat" + (m.levelOf(b * m.subdivision) === 2 ? " accent" : m.levelOf(b * m.subdivision) === 1 ? "" : " weak");
      for (let s = 0; s < m.subdivision; s++) c.appendChild(document.createElement("i"));
      cells.push(c);
    }
    beatsEl.replaceChildren(...cells);
  }

  function sync() {
    $("#bpm").value = m.bpm;
    $("#bpmOut").textContent = m.bpm;
    $("#term").textContent = term(m.bpm);
    $("#go").textContent = m.running ? "停止" : "開始";
    $("#go").classList.toggle("on", m.running);
    $("#accent").checked = m.accent;
    $("#vol").value = Math.round(m.volume * 100);
    $("#volOut").textContent = Math.round(m.volume * 100) + "%";
    root.querySelectorAll("[data-sig]").forEach((b) => b.setAttribute("aria-pressed", b.dataset.sig === `${m.beats}/${m.unit}`));
    root.querySelectorAll("[data-sub]").forEach((b) => b.setAttribute("aria-pressed", +b.dataset.sub === m.subdivision));
    drawBeats();
    metroChanged();
  }

  const setBpm = (v) => {
    m.bpm = Math.max(20, Math.min(300, Math.round(v)));
    sync();
  };
  const toggle = async () => {
    if (m.running) m.stop();
    else await m.start();
    if (!m.running) clearLit();
    sync();
  };
  const clearLit = () => beatsEl.querySelectorAll("i.on").forEach((i) => i.classList.remove("on"));

  const offTick = onMetroTick(({ time, beat, sub }) => {
    delayUntil(time, () => {
      clearLit();
      beatsEl.children[beat]?.children[sub]?.classList.add("on");
    });
  });

  $("#bpm").addEventListener("input", (e) => setBpm(+e.target.value));
  root.querySelectorAll("[data-step]").forEach((b) => b.addEventListener("click", () => setBpm(m.bpm + +b.dataset.step)));
  root.querySelectorAll("[data-sig]").forEach((b) =>
    b.addEventListener("click", () => {
      [m.beats, m.unit] = b.dataset.sig.split("/").map(Number);
      sync();
    }),
  );
  root.querySelectorAll("[data-sub]").forEach((b) => b.addEventListener("click", () => { m.subdivision = +b.dataset.sub; sync(); }));
  $("#accent").addEventListener("change", (e) => { m.accent = e.target.checked; sync(); });
  $("#vol").addEventListener("input", (e) => { m.setVolume(+e.target.value / 100); $("#volOut").textContent = e.target.value + "%"; });
  $("#go").addEventListener("click", toggle);

  const tap = createTapTempo();
  const doTap = () => {
    const r = tap();
    const btn = $("#tap");
    btn.classList.remove("flash"); void btn.offsetWidth; btn.classList.add("flash");
    if (!r) { $("#tapInfo").textContent = "再點幾下…"; return; }
    setBpm(r.bpm);
    const st = r.stability == null ? "" : `　穩定度 ${r.stability}%`;
    $("#tapInfo").innerHTML = `平均間隔 <b>${r.interval} ms</b>　誤差 ±${r.deviation} ms${st}　（${r.count} 下）`;
  };
  $("#tap").addEventListener("click", doTap);

  const onKey = (e) => {
    const tag = e.target.tagName;
    if (tag === "INPUT" && e.target.type !== "range" && e.target.type !== "checkbox") return;
    if (tag === "SELECT" || tag === "TEXTAREA" || e.metaKey || e.ctrlKey || e.altKey) return;
    const k = e.key;
    if (e.target.type === "range" && k.startsWith("Arrow")) return; // 滑桿自己會處理方向鍵
    if (k === " ") { e.preventDefault(); toggle(); }
    else if (k === "t" || k === "T") doTap();
    else if (k === "ArrowUp" || k === "ArrowRight") { e.preventDefault(); setBpm(m.bpm + (e.shiftKey ? 10 : 1)); }
    else if (k === "ArrowDown" || k === "ArrowLeft") { e.preventDefault(); setBpm(m.bpm - (e.shiftKey ? 10 : 1)); }
    else if (k === "a" || k === "A") { m.accent = !m.accent; sync(); }
    else if ("1234".includes(k)) { m.subdivision = +k; sync(); }
  };
  // 焦點在按鈕上時，空白鍵放開會「按下」那顆按鈕，擋掉避免重複觸發
  const onKeyUp = (e) => { if (e.key === " " && e.target.tagName === "BUTTON") e.preventDefault(); };
  document.addEventListener("keydown", onKey);
  document.addEventListener("keyup", onKeyUp);

  sync();
  return {
    unmount() {
      offTick();
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("keyup", onKeyUp);
    },
  };
}
