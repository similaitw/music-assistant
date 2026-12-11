// 練習工具外框：子頁切換。節拍器物件放在這一層，切到調音器時拍子可以繼續響。

import { Metronome } from "../core/metronome.js";

export const title = "練習工具";

const TOOLS = [
  { id: "metronome", name: "節拍器", load: () => import("./practice/metronome.js") },
  { id: "tuner", name: "調音器・和弦", load: () => import("./practice/tuner.js") },
  { id: "spectrum", name: "頻譜", load: () => import("./practice/spectrum.js") },
  { id: "meter", name: "分貝計", load: () => import("./practice/meter.js") },
  { id: "tones", name: "示範音", load: () => import("./practice/tones.js") },
  { id: "file", name: "音檔分析", load: () => import("./practice/file.js") },
];

// 整個網站共用一個節拍器（離開練習工具才停）
// 設定記在 localStorage，下次打開沿用
const METRO_KEY = "ma.metronome";
const METRO_FIELDS = ["bpm", "beats", "unit", "subdivision", "sound", "accent", "volume"];
function loadMetroSettings() {
  try {
    const o = JSON.parse(localStorage.getItem(METRO_KEY) || "{}");
    return Object.fromEntries(METRO_FIELDS.filter((k) => k in o).map((k) => [k, o[k]]));
  } catch {
    return {};
  }
}
let lastSaved = "";
function saveMetroSettings() {
  const json = JSON.stringify(Object.fromEntries(METRO_FIELDS.map((k) => [k, metronome[k]])));
  if (json === lastSaved) return;
  lastSaved = json;
  try { localStorage.setItem(METRO_KEY, json); } catch { /* 無痕模式等情況存不了就算了 */ }
}
const metronome = new Metronome({ bpm: 100, beats: 4, unit: 4, ...loadMetroSettings() });
const metroListeners = new Set();
metronome.onTick = (e) => metroListeners.forEach((fn) => fn(e));

export function mount(root, rest = []) {
  root.innerHTML = `
    <div class="tool-bar">
      <nav class="subtabs" aria-label="練習工具">
        ${TOOLS.map((t) => `<a href="#/practice/${t.id}" data-tool="${t.id}">${t.name}</a>`).join("")}
      </nav>
      <button class="metro-chip" id="metroChip" hidden title="停止節拍器">
        <span class="pulse"></span><span id="metroChipText"></span> ■
      </button>
    </div>
    <div id="tool"></div>
  `;
  const toolEl = root.querySelector("#tool");
  const chip = root.querySelector("#metroChip");
  let active = null, activeId = null, token = 0;

  const ctx = {
    metronome,
    onMetroTick(fn) { metroListeners.add(fn); return () => metroListeners.delete(fn); },
    metroChanged: () => refreshChip(),
  };

  function refreshChip() {
    chip.hidden = !metronome.running || activeId === "metronome";
    root.querySelector("#metroChipText").textContent = `${metronome.bpm} BPM`;
  }
  chip.addEventListener("click", () => { metronome.stop(); refreshChip(); });

  async function show(id) {
    const tool = TOOLS.find((t) => t.id === id) ?? TOOLS[0];
    if (tool.id === activeId) return;
    const my = ++token;
    root.querySelectorAll(".subtabs a").forEach((a) => {
      if (a.dataset.tool === tool.id) a.setAttribute("aria-current", "page");
      else a.removeAttribute("aria-current");
    });
    active?.unmount?.();
    active = null;
    activeId = tool.id;
    refreshChip();
    const mod = await tool.load();
    if (my !== token) return; // 使用者在載入中又切走了
    toolEl.replaceChildren();
    document.title = `${tool.name}｜音樂助手`;
    active = mod.mount(toolEl, ctx) || null;
  }

  // 任何操作後檢查節拍器設定有沒有變，有變就存
  const saveSoon = () => setTimeout(saveMetroSettings, 0);
  ["input", "change", "click", "keyup", "pointerup"].forEach((t) => root.addEventListener(t, saveSoon));

  show(rest[0]);

  return {
    update: (r) => show(r[0]),
    unmount() {
      token++;
      active?.unmount?.();
      metronome.stop();
      saveMetroSettings();
    },
  };
}
