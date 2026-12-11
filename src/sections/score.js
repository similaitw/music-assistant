// 樂譜區外框：載入 VexFlow、模板與樣式，啟動從簡譜網站搬來的 initScoreApp()，
// 並加上存檔（瀏覽器 IndexedDB）與自動保存。
import "./score/score.css";
import template from "./score/template.html?raw";
import sampleXml from "./score/sample.musicxml?raw";
import { Flow } from "vexflow/bravura";
import { initScoreApp } from "./score/app.js";
import { dbGet, dbPut, dbDelete, dbAll, requestPersist } from "../core/storage.js";

export const title = "樂譜";

const AUTOSAVE = "autosave";
let currentId = null; // 目前對應的具名存檔

export function mount(root) {
  const wrap = document.createElement("div");
  wrap.className = "score-app";
  wrap.innerHTML = template;
  root.appendChild(wrap);

  const cleanups = [];
  const listen = (target, type, fn, opts) => {
    target.addEventListener(type, fn, opts);
    cleanups.push(() => target.removeEventListener(type, fn, opts));
  };
  const app = initScoreApp({ Flow, sampleXml, listen, onDispose: (fn) => cleanups.push(fn) });
  const $ = (id) => wrap.querySelector("#" + id);
  const showErr = (e) => ($("saveErr").textContent = e ? e.message || String(e) : "");

  // ---- 自動保存：有任何修改，1.5 秒後存一次 ----
  let ready = false, timer = 0;
  const autosave = async () => {
    timer = 0;
    const st = app.getState();
    if (!st.xml) return;
    try { await dbPut("scores", AUTOSAVE, { id: AUTOSAVE, name: st.title, updated: Date.now(), state: st, fileId: currentId }); }
    catch (e) { console.warn("自動保存失敗", e); }
  };
  const schedule = () => { if (!ready) return; clearTimeout(timer); timer = setTimeout(autosave, 1500); };
  ["input", "change", "click", "drop"].forEach((ev) => listen(wrap, ev, schedule));
  listen(document, "drop", schedule);
  cleanups.push(() => { if (timer) { clearTimeout(timer); autosave(); } });

  // ---- 存檔清單 ----
  const when = (t) => new Date(t).toLocaleString("zh-TW", { dateStyle: "short", timeStyle: "short" });
  async function drawList() {
    let list = [];
    try { list = (await dbAll("scores")).filter((r) => r.id !== AUTOSAVE).sort((a, b) => b.updated - a.updated); }
    catch (e) { return showErr(e); }
    $("saveCount").textContent = list.length ? `共 ${list.length} 份` : "";
    const box = $("saveList");
    box.innerHTML = list.length ? "" : '<div class="hint">還沒有存檔。</div>';
    for (const r of list) {
      const row = document.createElement("div");
      row.className = "save-item" + (r.id === currentId ? " cur" : "");
      row.innerHTML = `<div class="si-t"><b></b><small>${when(r.updated)}</small></div>`;
      row.querySelector("b").textContent = r.name;
      const open = Object.assign(document.createElement("button"), { type: "button", textContent: "開啟" });
      const del = Object.assign(document.createElement("button"), { type: "button", className: "alt", textContent: "刪除" });
      open.addEventListener("click", async () => {
        showErr();
        await app.setState(r.state);
        currentId = r.id;
        $("saveName").value = r.name;
        drawList(); schedule();
      });
      del.addEventListener("click", async () => {
        if (!del.dataset.armed) { del.dataset.armed = "1"; del.textContent = "確定刪除？"; return; }
        await dbDelete("scores", r.id).catch(showErr);
        if (currentId === r.id) currentId = null;
        drawList();
      });
      row.append(open, del);
      box.appendChild(row);
    }
  }
  async function save(asNew) {
    showErr();
    const st = app.getState();
    if (!st.xml) return showErr(new Error("還沒有樂譜可以存"));
    const name = $("saveName").value.trim() || st.title || "未命名樂譜";
    $("saveName").value = name;
    const id = !asNew && currentId ? currentId : "s" + Date.now().toString(36);
    try {
      requestPersist();
      await dbPut("scores", id, { id, name, updated: Date.now(), state: st });
      currentId = id;
      $("saveGo").textContent = "已存檔 ✓";
      setTimeout(() => $("saveGo") && ($("saveGo").textContent = "存檔"), 1500);
      drawList(); autosave();
    } catch (e) { showErr(e); }
  }
  $("saveGo").addEventListener("click", () => save(false));
  $("saveAs").addEventListener("click", () => save(true));
  listen(wrap.querySelector('[data-open="savePanel"]'), "click", () => {
    if (!$("saveName").value) $("saveName").value = app.getState().title;
    drawList();
  });
  listen(document, "keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") { e.preventDefault(); save(false); }
  });

  // ---- 打開時接著上次的狀態 ----
  dbGet("scores", AUTOSAVE)
    .then(async (r) => {
      if (r?.state?.xml) { await app.setState(r.state); currentId = r.fileId ?? null; }
    })
    .catch(() => {})
    .finally(() => { ready = true; });

  return {
    unmount() {
      cleanups.splice(0).forEach((fn) => { try { fn(); } catch (e) { console.error(e); } });
    },
  };
}
