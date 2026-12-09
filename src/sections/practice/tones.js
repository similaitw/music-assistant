import { NOTE_NAMES, midiToFreq, midiToName, midiToJianpu } from "../../core/notes.js";
import { CHORD_TYPES, chordNotes, chordName } from "../../core/chord.js";
import { playMidi, playChord } from "../../core/synth.js";

const WAVES = [
  ["piano", "鋼琴感"],
  ["sine", "正弦波"],
  ["triangle", "三角波"],
  ["sawtooth", "鋸齒波"],
  ["square", "方波"],
];
const KEYS_LOW = 48, KEYS_HIGH = 72; // C3 ~ C5 的小鍵盤

export function mount(root) {
  root.innerHTML = `
    <div class="tool-grid">
      <article class="card">
        <header class="card-head"><h2>單音</h2><span class="tag" id="noteInfo"></span></header>
        <div class="piano" id="piano" aria-label="點琴鍵播放"></div>
        <div class="row">
          <label>音
            <select id="note">${NOTE_NAMES.map((n, i) => `<option value="${i}" ${i === 9 ? "selected" : ""}>${n}</option>`).join("")}</select>
          </label>
          <label>八度
            <select id="oct">${[1, 2, 3, 4, 5, 6, 7].map((o) => `<option ${o === 4 ? "selected" : ""}>${o}</option>`).join("")}</select>
          </label>
          <label>A4 = <input id="a4" type="number" min="415" max="466" value="440" /> Hz</label>
        </div>
        <div class="row">
          <button id="playNote" class="primary">播放</button>
          <button id="drone" class="ghost" aria-pressed="false">持續音</button>
        </div>
        <p class="hint">持續音適合用來練音準：讓它一直響，跟著唱或拉，聽兩個音有沒有「打架」。</p>
      </article>

      <article class="card">
        <header class="card-head"><h2>和弦</h2><span class="tag" id="chordInfo"></span></header>
        <div class="row">
          <label>根音
            <select id="root">${NOTE_NAMES.map((n, i) => `<option value="${i}">${n}</option>`).join("")}</select>
          </label>
          <label>種類
            <select id="type">${CHORD_TYPES.map((t) => `<option value="${t.id}">${t.label}${t.symbol ? "（" + t.symbol + "）" : ""}</option>`).join("")}</select>
          </label>
        </div>
        <div class="chord-notes" id="chordNotes"></div>
        <div class="row">
          <button id="playChord" class="primary">一起彈</button>
          <button id="arp" class="ghost">分解和弦</button>
        </div>
        <div class="field">
          <span class="field-label">常用進行（C 大調）</span>
          <div class="seg wrap" id="prog">
            ${[["C", 0, "maj"], ["Dm", 2, "min"], ["Em", 4, "min"], ["F", 5, "maj"], ["G", 7, "maj"], ["G7", 7, "7"], ["Am", 9, "min"]]
              .map(([n, r, t]) => `<button data-r="${r}" data-t="${t}">${n}</button>`).join("")}
          </div>
        </div>
      </article>

      <article class="card">
        <header class="card-head"><h2>音色</h2></header>
        <div class="seg wrap" id="wave">
          ${WAVES.map(([v, l], i) => `<button data-wave="${v}" aria-pressed="${i === 0}">${l}</button>`).join("")}
        </div>
        <div class="field">
          <span class="field-label">長度 <output id="durOut">1.5 秒</output></span>
          <input id="dur" type="range" min="3" max="40" value="15" aria-label="長度" />
        </div>
      </article>
    </div>
  `;
  const $ = (s) => root.querySelector(s);
  let wave = "piano", drone = null;
  const a4 = () => +$("#a4").value || 440;
  const dur = () => +$("#dur").value / 10;
  const curMidi = () => (+$("#oct").value + 1) * 12 + +$("#note").value;
  const opts = () => ({ type: wave, a4: a4(), dur: dur() });

  function showNote() {
    const m = curMidi();
    $("#noteInfo").textContent = `${midiToName(m)}・${midiToFreq(m, a4()).toFixed(2)} Hz・簡譜 ${midiToJianpu(m)}`;
    root.querySelectorAll(".piano button").forEach((k) => k.classList.toggle("sel", +k.dataset.m === m));
  }
  function showChord() {
    const r = +$("#root").value, t = $("#type").value;
    const type = CHORD_TYPES.find((x) => x.id === t);
    $("#chordInfo").textContent = chordName(r, type);
    $("#chordNotes").replaceChildren(...chordNotes(48 + r, t).map((m) => Object.assign(document.createElement("span"), { textContent: midiToName(m) })));
  }

  // 小鍵盤
  const piano = $("#piano");
  for (let m = KEYS_LOW; m <= KEYS_HIGH; m++) {
    const b = document.createElement("button");
    const black = [1, 3, 6, 8, 10].includes(m % 12);
    b.className = black ? "k black" : "k";
    b.dataset.m = m;
    b.setAttribute("aria-label", midiToName(m));
    if (m % 12 === 0) b.textContent = midiToName(m);
    b.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      $("#note").value = m % 12;
      $("#oct").value = Math.floor(m / 12) - 1;
      showNote();
      playMidi(m, opts());
    });
    piano.appendChild(b);
  }

  const stopDrone = () => {
    drone?.stop(); drone = null;
    $("#drone").setAttribute("aria-pressed", "false");
    $("#drone").textContent = "持續音";
  };

  $("#playNote").addEventListener("click", () => playMidi(curMidi(), opts()));
  $("#drone").addEventListener("click", async () => {
    if (drone) return stopDrone();
    drone = await playMidi(curMidi(), { ...opts(), type: wave === "piano" ? "triangle" : wave, sustain: true, gain: 0.22 });
    $("#drone").setAttribute("aria-pressed", "true");
    $("#drone").textContent = "停止持續音";
  });
  ["#note", "#oct", "#a4"].forEach((s) => $(s).addEventListener("change", () => {
    showNote();
    if (drone) { stopDrone(); $("#drone").click(); }
  }));
  ["#root", "#type"].forEach((s) => $(s).addEventListener("change", showChord));
  const chordMidis = () => chordNotes(48 + +$("#root").value, $("#type").value);
  $("#playChord").addEventListener("click", () => playChord(chordMidis(), opts()));
  $("#arp").addEventListener("click", () => playChord(chordMidis(), { ...opts(), arpeggio: true }));
  root.querySelectorAll("#prog button").forEach((b) =>
    b.addEventListener("click", () => {
      $("#root").value = b.dataset.r; $("#type").value = b.dataset.t;
      showChord();
      playChord(chordMidis(), opts());
    }),
  );
  root.querySelectorAll("[data-wave]").forEach((b) =>
    b.addEventListener("click", () => {
      wave = b.dataset.wave;
      root.querySelectorAll("[data-wave]").forEach((x) => x.setAttribute("aria-pressed", x === b));
    }),
  );
  $("#dur").addEventListener("input", () => ($("#durOut").textContent = `${dur().toFixed(1)} 秒`));

  showNote(); showChord();
  return { unmount: stopDrone };
}
