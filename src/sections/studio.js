// 音訊工作台：多軌剪輯、降噪、EQ、混音、母帶、響度、匯出。全部在瀏覽器裡處理，不上傳。
// 專案狀態放在模組層級，離開再回來時還在（重新整理頁面才會清掉）。

import "./studio/studio.css";
import { getAudioContext, resumeAudio } from "../core/audio.js";
import { noiseProfile, denoise } from "../core/denoise.js";
import { measureLoudness } from "../core/loudness.js";
import { encodeWav } from "../core/wav.js";
import { detectFirstOnset, estimateTempo } from "../core/tempo.js";
import * as M from "./studio/model.js";
import { Engine, renderProject } from "./studio/engine.js";
import { drawWave } from "./studio/peaks.js";
import { demoProject } from "./studio/demo.js";
import { startRecording } from "./studio/recorder.js";
import * as P from "./studio/persist.js";
import { storageEstimate } from "../core/storage.js";
import { encodeProjectFile, decodeProjectFile } from "./studio/projectfile.js";

export const title = "音訊工作台";

const S = {
  project: M.newProject(),
  buffers: new Map(), // bufferId → AudioBuffer
  history: new M.History(),
  selected: new Set(),
  selTrack: null,
  clipboard: null,
  pps: 60, // 每秒幾像素
  trackH: 88,
  snap: true,
  engine: new Engine(),
  tab: "track",
  loudness: null,
  file: { id: null, name: "未命名專案", dirty: false, savedAt: 0 },
};

const HEAD_W = () => (window.innerWidth < 640 ? 112 : 176);
const RULER_H = 30;
const fmt = (t) => `${Math.floor(t / 60)}:${(t % 60).toFixed(2).padStart(5, "0")}`;
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const db = (v, d = 1) => (Number.isFinite(v) ? v.toFixed(d) : "—");

export function mount(root) {
  root.innerHTML = `
  <div class="studio">
    <div class="st-transport">
      <div class="grp file">
        <details class="st-file" id="stFile"><summary>檔案</summary>
          <div class="st-menu">
            <button data-f="new">新專案</button>
            <button data-f="save">存檔<kbd>Ctrl+S</kbd></button>
            <button data-f="saveas">另存新檔…</button>
            <button data-f="open">開啟存檔…</button>
            <hr />
            <button data-f="export">匯出專案檔（.maproj）</button>
            <label class="st-mbtn">匯入專案檔…<input id="stProjFile" type="file" accept=".maproj" hidden /></label>
          </div>
        </details>
        <div class="pname"><b id="stPName"></b><span id="stSaved"></span></div>
      </div>
      <div class="grp">
        <button id="stHome" class="icon" title="回到開頭（Home）" aria-label="回到開頭">⏮</button>
        <button id="stPlay" class="icon primary" title="播放／暫停（空白鍵）" aria-label="播放">▶</button>
        <button id="stRec" class="icon rec" title="錄音到選取的音軌（R）" aria-label="錄音">●</button>
        <div class="time"><b id="stTime">0:00.00</b><span id="stBar">1.1</span></div>
      </div>
      <div class="grp">
        <label>速度 <input id="stBpm" type="number" min="30" max="300" step="0.1" /></label>
        <label>拍號 <select id="stBeats">${[2, 3, 4, 5, 6, 7].map((b) => `<option value="${b}">${b}/4</option>`).join("")}</select></label>
        <button id="stClick" class="toggle" title="節拍器（K）">節拍器</button>
        <button id="stSnap" class="toggle" title="吸附到拍子（G）">吸附</button>
      </div>
      <div class="grp">
        <button id="stUndo" class="icon" title="復原（Ctrl+Z）" aria-label="復原">↶</button>
        <button id="stRedo" class="icon" title="重做（Ctrl+Shift+Z）" aria-label="重做">↷</button>
        <button id="stAB" class="toggle ab" title="A/B 比較：旁通所有 EQ 與母帶處理（B）">A/B 原音</button>
      </div>
      <div class="grp grow">
        <label class="zoom">縮放 <input id="stZoom" type="range" min="8" max="400" /></label>
        <label class="zoom">軌高 <input id="stHeight" type="range" min="44" max="180" /></label>
        <canvas id="stMeter" class="meter" title="母帶輸出音量"></canvas>
      </div>
    </div>

    <div class="st-body">
      <div class="st-arrange" id="stArrange">
        <div class="st-scroll" id="stScroll">
          <div class="st-inner" id="stInner">
            <div class="st-ruler-row">
              <div class="st-corner">
                <button id="stAddTrack" class="mini" title="新增空白音軌">＋ 音軌</button>
                <label class="mini btnlike" title="匯入音檔">匯入<input id="stImport" type="file" accept="audio/*" multiple hidden /></label>
              </div>
              <div class="st-ruler" id="stRuler"><canvas id="stRulerCv"></canvas></div>
            </div>
            <div id="stRows"></div>
            <div class="st-playhead" id="stPlayhead"></div>
          </div>
        </div>
        <div class="st-empty" id="stEmpty">
          <p>把音檔拖進來，或</p>
          <div class="row">
            <label class="btnlike primary">匯入音檔<input id="stImport2" type="file" accept="audio/*" multiple hidden /></label>
            <button id="stResume" class="ghost" hidden>繼續上次的工作</button>
            <button id="stOpen2" class="ghost">開啟存檔</button>
            <button id="stDemo" class="ghost">載入示範專案</button>
            <button id="stBlank" class="ghost">新增空白音軌</button>
          </div>
          <p class="hint">所有聲音都在你的瀏覽器裡處理，不會上傳。</p>
        </div>
      </div>

      <aside class="st-inspector">
        <nav class="st-tabs" role="tablist">
          <button data-tab="track" role="tab">音軌</button>
          <button data-tab="master" role="tab">母帶</button>
          <button data-tab="export" role="tab">響度・匯出</button>
        </nav>
        <div id="stPanel"></div>
      </aside>
    </div>

    <details class="st-keys">
      <summary>操作方式與快捷鍵</summary>
      <div class="cols">
        <dl>
          <dt>點片段</dt><dd>選取（Shift／Ctrl 加選）</dd>
          <dt>拖曳片段</dt><dd>移動，可拖到別軌</dd>
          <dt>Alt＋拖曳</dt><dd>複製一份</dd>
          <dt>拖片段左右邊緣</dt><dd>修剪</dd>
          <dt>點尺規或空白處</dt><dd>移動播放位置</dd>
        </dl>
        <dl>
          <dt>空白鍵</dt><dd>播放／暫停</dd>
          <dt>S</dt><dd>在播放位置切開</dd>
          <dt>Delete</dt><dd>刪除選取片段</dd>
          <dt>Ctrl＋X／C／V</dt><dd>剪下／複製／貼上（貼到播放位置）</dd>
          <dt>Ctrl＋D</dt><dd>原地往後複製</dd>
        </dl>
        <dl>
          <dt>Ctrl＋Z／Shift＋Z</dt><dd>復原／重做</dd>
          <dt>Ctrl＋A</dt><dd>全選</dd>
          <dt>B</dt><dd>A/B 原音比較</dd>
          <dt>K／G</dt><dd>節拍器／吸附</dd>
          <dt>＋／－、Ctrl＋滾輪</dt><dd>縮放</dd>
        </dl>
      </div>
    </details>
    <p class="err" id="stErr" role="alert"></p>
    <dialog class="st-dlg" id="stDlg"></dialog>
  </div>`;

  const $ = (s) => root.querySelector(s);
  const E = S.engine;
  const cleanups = [];
  const on = (el, ev, fn, o) => { el.addEventListener(ev, fn, o); cleanups.push(() => el.removeEventListener(ev, fn, o)); };
  const err = (e) => { $("#stErr").textContent = e ? e.message || String(e) : ""; if (e) console.error(e); };

  // ---------- 狀態更新 ----------
  let pending = null; // 拖動滑桿時，開始前的專案（放進復原紀錄用）
  function commit(next, { sel, restart = true, keepInspector = false } = {}) {
    S.history.push(S.project);
    S.project = next;
    markDirty();
    if (sel) S.selected = new Set(sel);
    pruneSelection();
    render({ keepInspector });
    if (E.playing && restart) E.play(S.project, S.buffers, E.position);
    else E.update(S.project);
  }
  function live(next) { // 不記錄復原：拖滑桿過程中
    if (!pending) pending = S.project;
    S.project = next;
    E.update(S.project);
  }
  function endLive() {
    if (pending) { S.history.push(pending); pending = null; markDirty(); }
    renderTracks(); updateButtons();
  }
  function pruneSelection() {
    const ids = new Set(S.project.clips.map((c) => c.id));
    S.selected = new Set([...S.selected].filter((id) => ids.has(id)));
    if (!S.project.tracks.some((t) => t.id === S.selTrack)) S.selTrack = S.project.tracks[0]?.id ?? null;
  }
  function undo() { const p = S.history.undo(S.project); if (p) { S.project = p; afterHistory(); } }
  function redo() { const p = S.history.redo(S.project); if (p) { S.project = p; afterHistory(); } }
  function afterHistory() {
    markDirty();
    pruneSelection(); render();
    if (E.playing) E.play(S.project, S.buffers, E.position); else E.update(S.project);
  }

  // ---------- 匯入 ----------
  async function decodeFile(f) {
    const ctx = await resumeAudio();
    try { return await ctx.decodeAudioData(await f.arrayBuffer()); }
    catch { throw new Error(`「${f.name}」讀不了，換成 WAV 或 MP3 試試`); }
  }
  function addBuffer(buf) { const id = M.uid("b"); S.buffers.set(id, buf); return id; }
  async function importFiles(files, { trackId = null, at = null } = {}) {
    err();
    const list = [...files].filter((f) => /^audio\//.test(f.type) || /\.(wav|mp3|m4a|aac|ogg|oga|flac|webm|aiff?)$/i.test(f.name));
    if (!list.length) return err(new Error("沒有可以匯入的音檔"));
    let p = S.project;
    const sel = [];
    const start = at ?? M.snapTime(p, E.position, S.snap);
    for (const f of list) {
      try {
        const buf = await decodeFile(f);
        let tid = trackId;
        if (!tid) { const r = M.addTrack(p, { name: f.name.replace(/\.[^.]+$/, "") }); p = r.project; tid = r.id; }
        const r = M.addClip(p, { trackId: tid, bufferId: addBuffer(buf), start, offset: 0, duration: buf.duration, name: f.name.replace(/\.[^.]+$/, "") });
        p = r.project; sel.push(r.id);
        trackId = null; // 第二個檔案開始放新的音軌
        S.selTrack = tid;
      } catch (e) { err(e); }
    }
    if (sel.length) commit(p, { sel });
  }

  async function loadDemo() {
    err();
    const ctx = await resumeAudio();
    const d = demoProject(ctx);
    let p = M.newProject();
    p.bpm = d.bpm;
    const sel = [];
    for (const t of d.tracks) {
      let r = M.addTrack(p, { name: t.name, volume: t.volume, pan: t.pan ?? 0 }); p = r.project;
      r = M.addClip(p, { trackId: r.id, bufferId: addBuffer(t.buffer), start: 0, offset: 0, duration: t.buffer.duration, name: t.name }); p = r.project;
      sel.push(r.id);
    }
    S.selTrack = p.tracks[3].id;
    S.selected = new Set([sel[3]]);
    S.tab = "track";
    S.file = { id: null, name: "示範專案", dirty: false, savedAt: 0 };
    commit(p, { restart: false });
  }

  // ---------- 存檔 ----------
  let autoTimer = 0;
  function markDirty() {
    S.file.dirty = true;
    showFile();
    clearTimeout(autoTimer);
    autoTimer = setTimeout(autosave, 2500);
  }
  async function autosave() {
    autoTimer = 0;
    if (!S.project.tracks.length) return;
    try {
      // 一併記住對應到哪個具名存檔，還原時接得回去
      await P.saveProject({ id: P.AUTOSAVE_ID, name: S.file.name, project: S.project, buffers: S.buffers, extra: { fileId: S.file.id, dirty: S.file.dirty } });
    } catch (e) { console.warn("自動存檔失敗", e); }
  }
  function showFile() {
    const n = root.querySelector("#stPName");
    if (!n) return;
    n.textContent = S.file.name;
    root.querySelector("#stSaved").textContent = S.file.dirty ? "●未存檔" : S.file.savedAt ? "已存檔" : "";
    root.querySelector("#stSaved").className = S.file.dirty ? "dirty" : "";
  }
  const dlg = $("#stDlg");
  function dialog(html, bind) {
    dlg.innerHTML = `<form method="dialog">${html}</form>`;
    bind?.(dlg);
    if (!dlg.open) dlg.showModal();
    return dlg;
  }
  function askName(title, init) {
    return new Promise((resolve) => {
      dialog(`<h3>${title}</h3><input id="dlgName" class="dlg-in" maxlength="60" value="${esc(init)}" />
        <div class="dlg-row"><button value="cancel" class="ghost">取消</button><button value="ok" class="primary">存檔</button></div>`, (d) => {
        const inp = d.querySelector("#dlgName");
        setTimeout(() => { inp.focus(); inp.select(); }, 30);
        d.onclose = () => resolve(d.returnValue === "ok" ? inp.value.trim() || init : null);
      });
    });
  }
  function confirmDlg(msg, okText) {
    return new Promise((resolve) => {
      dialog(`<p>${msg}</p><div class="dlg-row"><button value="cancel" class="ghost">取消</button><button value="ok" class="primary">${okText}</button></div>`, (d) => {
        d.onclose = () => resolve(d.returnValue === "ok");
      });
    });
  }
  async function saveFile(asNew = false) {
    err();
    if (!S.project.tracks.length) return err(new Error("專案是空的，沒有東西可以存"));
    let { id, name } = S.file;
    if (asNew || !id) {
      const n = await askName(asNew ? "另存新檔" : "存檔", name === "未命名專案" ? `我的專案 ${new Date().toLocaleDateString("zh-TW")}` : name);
      if (!n) return;
      name = n; id = M.uid("p");
    }
    try {
      $("#stSaved").textContent = "存檔中…";
      await P.saveProject({ id, name, project: S.project, buffers: S.buffers });
      S.file = { id, name, dirty: false, savedAt: Date.now() };
      showFile();
      autosave();
    } catch (e) { err(e); showFile(); }
  }
  function applyLoaded(project, buffers, file) {
    E.stop(); E.seek(0);
    for (const [k, v] of buffers) S.buffers.set(k, v);
    S.project = project;
    S.history = new M.History();
    S.selected = new Set();
    S.selTrack = project.tracks[0]?.id ?? null;
    S.loudness = null;
    S.file = file;
    render(); showFile();
    scroll.scrollLeft = 0;
  }
  async function guardDirty() {
    if (!S.file.dirty || !S.project.tracks.length) return true;
    return confirmDlg(`「${esc(S.file.name)}」還有沒存檔的修改，確定要離開這個專案嗎？（最近的內容仍保留在自動存檔，可以從「繼續上次的工作」找回）`, "確定");
  }
  async function openList() {
    err();
    let list = [];
    try { list = await P.listProjects(); } catch (e) { return err(e); }
    const est = await storageEstimate().catch(() => null);
    const when = (t) => new Date(t).toLocaleString("zh-TW", { dateStyle: "short", timeStyle: "short" });
    dialog(`<h3>開啟存檔</h3>
      ${list.length ? `<ul class="dlg-list">${list.map((r) => `<li data-id="${r.id}"><div><b>${esc(r.name)}</b><small>${when(r.updated)}・${r.tracks} 軌・${fmt(r.duration)}</small></div>
        <button type="button" class="primary" data-open="${r.id}">開啟</button><button type="button" class="ghost danger" data-del="${r.id}">刪除</button></li>`).join("")}</ul>`
        : `<p class="hint">還沒有存檔。按「檔案 → 存檔」就會存在這個瀏覽器裡。</p>`}
      ${est ? `<p class="hint">已用約 ${est.usedMB.toFixed(1)} MB（上限約 ${Math.round(est.quotaMB)} MB）。存檔只在這台裝置的這個瀏覽器；要換電腦請用「匯出專案檔」。</p>` : ""}
      <div class="dlg-row"><button value="cancel" class="ghost">關閉</button></div>`, (d) => {
      d.querySelectorAll("[data-open]").forEach((b) => b.addEventListener("click", async () => {
        if (!(await guardDirty())) return openList();
        try {
          const { record, buffers } = await P.loadProject(b.dataset.open);
          d.close();
          applyLoaded(record.project, buffers, { id: record.id, name: record.name, dirty: false, savedAt: record.updated });
        } catch (e) { d.close(); err(e); }
      }));
      d.querySelectorAll("[data-del]").forEach((b) => b.addEventListener("click", async () => {
        if (b.dataset.armed) {
          await P.deleteProject(b.dataset.del).catch(err);
          if (S.file.id === b.dataset.del) { S.file.id = null; S.file.dirty = true; showFile(); }
          openList();
        } else { b.dataset.armed = "1"; b.textContent = "確定刪除？"; }
      }));
    });
  }
  async function newProjectFlow() {
    if (!(await guardDirty())) return;
    applyLoaded(M.newProject(), new Map(), { id: null, name: "未命名專案", dirty: false, savedAt: 0 });
  }
  function exportProjectFile() {
    err();
    if (!S.project.tracks.length) return err(new Error("專案是空的"));
    const plain = new Map([...S.buffers].map(([k, v]) => [k, P.toPlain(v)]));
    const bytes = encodeProjectFile(S.project, plain, { name: S.file.name, app: "音樂助手", saved: new Date().toISOString() });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([bytes], { type: "application/octet-stream" }));
    a.download = `${S.file.name.replace(/[\\/:*?"<>|]/g, "_")}.maproj`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }
  async function importProjectFile(f) {
    err();
    try {
      if (!(await guardDirty())) return;
      const { project, buffers, extra } = decodeProjectFile(new Uint8Array(await f.arrayBuffer()));
      const ab = new Map([...buffers].map(([k, v]) => [k, P.toAudioBuffer(v)]));
      applyLoaded(project, ab, { id: null, name: extra.name || f.name.replace(/\.maproj$/i, ""), dirty: true, savedAt: 0 });
      markDirty();
    } catch (e) { err(e); }
  }
  async function resumeAutosave() {
    try {
      const { record, buffers } = await P.loadProject(P.AUTOSAVE_ID);
      applyLoaded(record.project, buffers, { id: record.fileId ?? null, name: record.name, dirty: !!record.dirty, savedAt: record.updated });
    } catch (e) { err(e); }
  }

  // ---------- 時間軸繪製 ----------
  const rows = $("#stRows"), inner = $("#stInner"), scroll = $("#stScroll");
  function laneWidth() {
    const dur = Math.max(M.projectDuration(S.project) + 20, 60);
    return Math.max(dur * S.pps, scroll.clientWidth - HEAD_W());
  }

  function render({ keepInspector = false } = {}) {
    $("#stEmpty").hidden = S.project.tracks.length > 0;
    $("#stBpm").value = S.project.bpm;
    $("#stBeats").value = S.project.beats;
    renderTracks();
    if (!keepInspector) renderInspector();
    updateButtons();
  }

  function gridBackground() {
    const beat = (60 / S.project.bpm) * S.pps, bar = beat * S.project.beats;
    const off = S.project.gridOffset * S.pps;
    const lines = [];
    if (beat >= 6) lines.push(`repeating-linear-gradient(90deg, var(--grid-beat) 0 1px, transparent 1px ${beat}px)`);
    lines.push(`repeating-linear-gradient(90deg, var(--grid-bar) 0 1px, transparent 1px ${bar}px)`);
    return { image: lines.join(","), pos: `${off % bar}px 0, ${off % (beat >= 6 ? beat : bar)}px 0` };
  }

  function renderTracks() {
    const p = S.project, hw = HEAD_W(), lw = laneWidth();
    inner.style.width = hw + lw + "px";
    inner.style.setProperty("--head-w", hw + "px");
    const g = gridBackground();
    const audible = M.audibleTracks(p);
    rows.replaceChildren(...p.tracks.map((t) => {
      const row = document.createElement("div");
      row.className = "st-row" + (t.id === S.selTrack ? " cur" : "") + (audible.has(t.id) ? "" : " silent");
      row.style.height = S.trackH + "px";
      row.style.setProperty("--c", t.color);
      row.dataset.track = t.id;
      row.innerHTML = `
        <div class="st-head">
          <div class="nm" title="${esc(t.name)}">${esc(t.name)}</div>
          <div class="ms">
            <button class="ms-b ${t.mute ? "on" : ""}" data-act="mute" title="靜音">M</button>
            <button class="ms-b solo ${t.solo ? "on" : ""}" data-act="solo" title="獨奏">S</button>
          </div>
          <input class="vol" type="range" min="-40" max="6" step="0.5" value="${t.volume}" data-act="vol" title="音量 ${t.volume} dB" aria-label="${esc(t.name)} 音量" />
        </div>
        <div class="st-lane" style="width:${lw}px;background-image:${g.image};background-position:${g.pos}"></div>`;
      const lane = row.querySelector(".st-lane");
      for (const c of p.clips.filter((c) => c.trackId === t.id)) lane.appendChild(clipEl(c, t));
      return row;
    }));
    drawRuler();
    placePlayhead();
  }

  function clipEl(c, t) {
    const el = document.createElement("div");
    el.className = "st-clip" + (S.selected.has(c.id) ? " sel" : "");
    el.dataset.id = c.id;
    el.style.left = c.start * S.pps + "px";
    el.style.width = Math.max(2, c.duration * S.pps) + "px";
    el.style.setProperty("--c", t.color);
    el.innerHTML = `<canvas></canvas><span class="cn">${esc(c.name || "")}</span><i class="edge l"></i><i class="edge r"></i>`;
    const buf = S.buffers.get(c.bufferId);
    if (buf) requestAnimationFrame(() => drawWave(el.querySelector("canvas"), buf, c.offset, c.duration, t.color));
    return el;
  }

  function drawRuler() {
    const cv = $("#stRulerCv"), w = Math.min(laneWidth(), 32000);
    const dpr = window.devicePixelRatio || 1;
    cv.style.width = w + "px";
    cv.width = Math.round(w * dpr); cv.height = RULER_H * dpr;
    const g = cv.getContext("2d");
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const cs = getComputedStyle(document.documentElement);
    g.fillStyle = cs.getPropertyValue("--ink-2"); g.strokeStyle = cs.getPropertyValue("--line");
    g.font = "11px system-ui";
    const p = S.project, beat = 60 / p.bpm, barSec = beat * p.beats, barPx = barSec * S.pps;
    const every = barPx < 28 ? Math.ceil(28 / barPx) : 1;
    for (let b = Math.floor(-p.gridOffset / barSec); ; b++) {
      const x = (p.gridOffset + b * barSec) * S.pps;
      if (x > w) break;
      if (x < 0) continue;
      g.beginPath(); g.moveTo(x + 0.5, 12); g.lineTo(x + 0.5, RULER_H); g.stroke();
      if (b % every === 0) g.fillText(String(b + 1), x + 3, 11);
      if (barPx / p.beats > 10) for (let k = 1; k < p.beats; k++) {
        const xx = x + (k * barPx) / p.beats;
        g.beginPath(); g.moveTo(xx + 0.5, 22); g.lineTo(xx + 0.5, RULER_H); g.stroke();
      }
    }
  }

  function placePlayhead() {
    const t = E.position;
    $("#stPlayhead").style.transform = `translateX(${HEAD_W() + t * S.pps}px)`;
    $("#stTime").textContent = fmt(t);
    $("#stBar").textContent = M.barBeat(S.project, t);
  }

  function updateButtons() {
    $("#stUndo").disabled = !S.history.canUndo;
    $("#stRedo").disabled = !S.history.canRedo;
    $("#stPlay").textContent = E.playing ? "❚❚" : "▶";
    $("#stPlay").setAttribute("aria-label", E.playing ? "暫停" : "播放");
    $("#stClick").setAttribute("aria-pressed", E.click);
    $("#stSnap").setAttribute("aria-pressed", S.snap);
    $("#stAB").setAttribute("aria-pressed", E.opts.bypass);
    $("#stAB").textContent = E.opts.bypass ? "B：原音" : "A：處理後";
    $("#stRec").classList.toggle("on", !!recording);
    root.querySelectorAll(".st-tabs button").forEach((b) => b.setAttribute("aria-selected", b.dataset.tab === S.tab));
  }

  // ---------- 播放 ----------
  async function togglePlay() {
    err();
    if (recording) return stopRecording();
    if (E.playing) { E.stop(); updateButtons(); return; }
    if (E.position >= M.projectDuration(S.project) && M.projectDuration(S.project) > 0) E.seek(0);
    await E.play(S.project, S.buffers, E.position);
    updateButtons();
  }
  function seek(t) {
    t = Math.max(0, t);
    if (E.playing) E.play(S.project, S.buffers, t); else E.seek(t);
    placePlayhead();
  }

  let raf = 0;
  const meterBuf = new Float32Array(2048);
  let meterPeak = 0;
  function frame() {
    if (E.playing) {
      if (E.position > E.endAt && !recording) { E.stop(); E.seek(0); updateButtons(); }
      placePlayhead();
      // 自動捲動跟著播放位置
      const x = E.position * S.pps, view = scroll.scrollLeft, w = scroll.clientWidth - HEAD_W();
      if (x < view || x > view + w - 40) scroll.scrollLeft = Math.max(0, x - w * 0.2);
    }
    drawMeter();
    raf = requestAnimationFrame(frame);
  }
  function drawMeter() {
    const cv = $("#stMeter");
    const w = cv.clientWidth, h = cv.clientHeight, dpr = window.devicePixelRatio || 1;
    if (cv.width !== w * dpr) { cv.width = w * dpr; cv.height = h * dpr; }
    const g = cv.getContext("2d");
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    let pk = 0, sum = 0;
    if (E.analyser && E.playing) {
      E.analyser.getFloatTimeDomainData(meterBuf);
      for (const v of meterBuf) { pk = Math.max(pk, Math.abs(v)); sum += v * v; }
    }
    const rmsDb = 20 * Math.log10(Math.sqrt(sum / meterBuf.length) || 1e-6), pkDb = 20 * Math.log10(pk || 1e-6);
    meterPeak = Math.max(pkDb, meterPeak - 0.5);
    const x = (d) => Math.max(0, Math.min(1, (d + 48) / 48)) * w;
    g.clearRect(0, 0, w, h);
    g.fillStyle = "rgba(255,255,255,.06)"; g.fillRect(0, 0, w, h);
    g.fillStyle = pkDb > -1 ? "#ff8a7a" : "#7fd6a4"; g.fillRect(0, 2, x(rmsDb), h - 4);
    g.fillStyle = "rgba(255,255,255,.35)"; g.fillRect(0, h / 2 - 1, x(pkDb), 2);
    g.fillStyle = meterPeak > -1 ? "#ff8a7a" : "#eef3ef"; g.fillRect(x(meterPeak) - 1, 0, 2, h);
  }

  // ---------- 錄音 ----------
  let recording = null;
  async function startRecordingFlow() {
    err();
    try {
      let p = S.project, tid = S.selTrack;
      if (!tid) { const r = M.addTrack(p, { name: "錄音" }); p = r.project; tid = r.id; S.selTrack = tid; commit(p, { restart: false }); }
      const from = E.position;
      const rec = await startRecording();
      await E.play(S.project, S.buffers, from);
      recording = { rec, from, trackId: tid };
      updateButtons();
    } catch (e) { err(e); recording = null; updateButtons(); }
  }
  async function stopRecording() {
    const r = recording;
    recording = null;
    const startCtx = E.startCtx;
    E.stop(); updateButtons();
    try {
      const buf = await r.rec.stop();
      const ctx = getAudioContext();
      const lat = (ctx.baseLatency || 0) + (ctx.outputLatency || 0);
      // 錄音開始時間對應到時間軸上的位置（扣掉延遲）
      let start = r.from + (r.rec.startedAt - startCtx) - lat;
      let offset = 0;
      if (start < 0) { offset = -start; start = 0; }
      const res = M.addClip(S.project, { trackId: r.trackId, bufferId: addBuffer(buf), start, offset, duration: Math.max(M.MIN_CLIP, buf.duration - offset), name: "錄音" });
      commit(res.project, { sel: [res.id], restart: false });
    } catch (e) { err(e); }
  }

  // ---------- 剪輯動作 ----------
  const selIds = () => [...S.selected];
  function splitAtPlayhead() {
    const t = E.position;
    let ids = selIds().filter((id) => { const c = S.project.clips.find((x) => x.id === id); return c && t > c.start && t < c.start + c.duration; });
    if (!ids.length) ids = S.project.clips.filter((c) => c.trackId === S.selTrack && t > c.start && t < c.start + c.duration).map((c) => c.id);
    if (!ids.length) return;
    const r = M.splitClips(S.project, ids, t);
    commit(r.project, { sel: r.ids });
  }
  function deleteSel() { if (S.selected.size) commit(M.deleteClips(S.project, selIds()), { sel: [] }); }
  function copySel() { const cb = M.copyClips(S.project, selIds()); if (cb) S.clipboard = cb; return !!cb; }
  function cutSel() { if (copySel()) deleteSel(); }
  function paste() {
    if (!S.clipboard) return;
    const tid = S.selTrack ?? S.project.tracks[0]?.id;
    if (!tid) return;
    const r = M.pasteClips(S.project, S.clipboard, E.position, tid);
    commit(r.project, { sel: r.ids });
  }
  function duplicateSel() {
    const ids = selIds();
    if (!ids.length) return;
    const cs = S.project.clips.filter((c) => S.selected.has(c.id));
    const span = Math.max(...cs.map((c) => c.start + c.duration)) - Math.min(...cs.map((c) => c.start));
    const r = M.duplicateClips(S.project, ids, span, 0);
    commit(r.project, { sel: r.ids });
  }
  function setZoom(pps, anchorT) {
    const view = scroll.scrollLeft;
    const t = anchorT ?? (view + (scroll.clientWidth - HEAD_W()) / 2) / S.pps;
    const px = t * S.pps - view;
    S.pps = Math.max(8, Math.min(400, pps));
    $("#stZoom").value = S.pps;
    renderTracks();
    scroll.scrollLeft = Math.max(0, t * S.pps - px);
  }

  // ---------- 時間軸互動（拖曳、修剪、選取） ----------
  let drag = null;
  const timeAt = (clientX) => (clientX - rows.getBoundingClientRect().left - HEAD_W()) / S.pps;

  on(rows, "pointerdown", (e) => {
    if (e.button !== 0) return;
    const head = e.target.closest(".st-head");
    const row = e.target.closest(".st-row");
    if (!row) return;
    const trackId = row.dataset.track;
    if (head) {
      if (e.target.dataset.act) return; // 交給按鈕／滑桿
      if (S.selTrack !== trackId) { S.selTrack = trackId; S.tab = "track"; render(); }
      return;
    }
    const clip = e.target.closest(".st-clip");
    if (!clip) {
      // 空白處：移動播放位置、清除選取
      S.selTrack = trackId;
      if (!e.shiftKey) S.selected.clear();
      seek(M.snapTime(S.project, timeAt(e.clientX), S.snap));
      render();
      return;
    }
    const id = clip.dataset.id;
    const c = S.project.clips.find((x) => x.id === id);
    if (e.shiftKey || e.ctrlKey || e.metaKey) {
      S.selected.has(id) ? S.selected.delete(id) : S.selected.add(id);
    } else if (!S.selected.has(id)) {
      S.selected = new Set([id]);
    }
    const trackChanged = S.selTrack !== c.trackId;
    S.selTrack = c.trackId;
    root.querySelectorAll(".st-clip").forEach((el) => el.classList.toggle("sel", S.selected.has(el.dataset.id)));
    root.querySelectorAll(".st-row").forEach((el) => el.classList.toggle("cur", el.dataset.track === S.selTrack));
    if (trackChanged || S.tab === "track") renderInspector();
    if (!S.selected.has(id)) return;
    const r = clip.getBoundingClientRect();
    const edge = e.clientX - r.left < 7 ? "start" : r.right - e.clientX < 7 ? "end" : null;
    drag = { mode: edge ? "trim" : "move", edge, id, ids: selIds(), x0: e.clientX, y0: e.clientY, clip: c, alt: e.altKey, moved: false };
    rows.setPointerCapture(e.pointerId);
    e.preventDefault();
  });

  on(rows, "pointermove", (e) => {
    if (!drag) {
      const clip = e.target.closest(".st-clip");
      if (clip) {
        const r = clip.getBoundingClientRect();
        clip.style.cursor = e.clientX - r.left < 7 || r.right - e.clientX < 7 ? "ew-resize" : "grab";
      }
      return;
    }
    const dx = e.clientX - drag.x0, dy = e.clientY - drag.y0;
    if (!drag.moved && Math.abs(dx) < 3 && Math.abs(dy) < 3) return;
    drag.moved = true;
    if (drag.mode === "move") {
      let dt = dx / S.pps;
      if (S.snap) dt = M.snapTime(S.project, drag.clip.start + dt) - drag.clip.start;
      dt = M.clampTimeDelta(S.project, drag.ids, dt);
      const dTrack = M.clampTrackDelta(S.project, drag.ids, Math.round(dy / S.trackH));
      drag.dt = dt; drag.dTrack = dTrack; drag.alt = e.altKey;
      for (const id of drag.ids) {
        const el = rows.querySelector(`.st-clip[data-id="${id}"]`);
        if (el) { el.style.transform = `translate(${dt * S.pps}px, ${dTrack * S.trackH}px)`; el.classList.toggle("ghost", e.altKey); }
      }
      rows.classList.toggle("copying", e.altKey);
    } else {
      let t = timeAt(e.clientX);
      if (S.snap) t = M.snapTime(S.project, t);
      const buf = S.buffers.get(drag.clip.bufferId);
      const q = M.trimClip(S.project, drag.id, drag.edge, t, buf?.duration ?? Infinity);
      const c = q.clips.find((x) => x.id === drag.id);
      drag.preview = q;
      const el = rows.querySelector(`.st-clip[data-id="${drag.id}"]`);
      el.style.left = c.start * S.pps + "px";
      el.style.width = c.duration * S.pps + "px";
      const tr = S.project.tracks.find((x) => x.id === c.trackId);
      if (buf) drawWave(el.querySelector("canvas"), buf, c.offset, c.duration, tr.color);
    }
  });

  const endDrag = () => {
    if (!drag) return;
    const d = drag;
    drag = null;
    rows.classList.remove("copying");
    if (!d.moved) return;
    if (d.mode === "move") {
      if (!d.dt && !d.dTrack && !d.alt) { renderTracks(); return; }
      if (d.alt) { const r = M.duplicateClips(S.project, d.ids, d.dt || 0, d.dTrack || 0); commit(r.project, { sel: r.ids }); }
      else commit(M.moveClips(S.project, d.ids, d.dt || 0, d.dTrack || 0));
    } else if (d.preview) commit(d.preview);
  };
  on(rows, "pointerup", endDrag);
  on(rows, "pointercancel", () => { drag = null; renderTracks(); });

  // 軌道標頭的按鈕與滑桿
  on(rows, "click", (e) => {
    const act = e.target.dataset.act;
    if (!act || e.target.tagName !== "BUTTON") return;
    const tid = e.target.closest(".st-row").dataset.track;
    commit(M.updateTrack(S.project, tid, (t) => ({ [act]: !t[act] })), { restart: false });
  });
  on(rows, "input", (e) => {
    if (e.target.dataset.act !== "vol") return;
    const tid = e.target.closest(".st-row").dataset.track;
    e.target.title = `音量 ${e.target.value} dB`;
    live(M.updateTrack(S.project, tid, { volume: +e.target.value }));
  });
  on(rows, "change", (e) => { if (e.target.dataset.act === "vol") { endLive(); renderInspector(); } });

  // 尺規：點或拖曳移動播放位置
  const ruler = $("#stRuler");
  on(ruler, "pointerdown", (e) => {
    const go = (ev) => seek(M.snapTime(S.project, (ev.clientX - ruler.getBoundingClientRect().left) / S.pps, S.snap && !ev.shiftKey));
    go(e);
    ruler.setPointerCapture(e.pointerId);
    const mv = (ev) => go(ev);
    ruler.addEventListener("pointermove", mv);
    ruler.addEventListener("pointerup", () => ruler.removeEventListener("pointermove", mv), { once: true });
  });

  // Ctrl＋滾輪縮放
  on(scroll, "wheel", (e) => {
    if (!e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    setZoom(S.pps * (e.deltaY < 0 ? 1.15 : 1 / 1.15), timeAt(e.clientX));
  }, { passive: false });

  // 拖檔案進來
  const arrange = $("#stArrange");
  on(arrange, "dragover", (e) => { e.preventDefault(); arrange.classList.add("drop"); });
  on(arrange, "dragleave", () => arrange.classList.remove("drop"));
  on(arrange, "drop", (e) => {
    e.preventDefault();
    arrange.classList.remove("drop");
    const row = e.target.closest?.(".st-row");
    const at = row ? M.snapTime(S.project, Math.max(0, timeAt(e.clientX)), S.snap) : null;
    importFiles(e.dataTransfer.files, { trackId: row?.dataset.track ?? null, at });
  });

  // ---------- 工具列 ----------
  on($("#stPlay"), "click", togglePlay);
  on($("#stHome"), "click", () => { seek(0); scroll.scrollLeft = 0; });
  on($("#stRec"), "click", () => (recording ? stopRecording() : startRecordingFlow()));
  on($("#stUndo"), "click", undo);
  on($("#stRedo"), "click", redo);
  const toggleAB = () => { E.setOpts({ bypass: !E.opts.bypass }, S.project); updateButtons(); };
  on($("#stAB"), "click", toggleAB);
  const toggleClick = () => { E.setClick(!E.click, S.project); updateButtons(); };
  on($("#stClick"), "click", toggleClick);
  const toggleSnap = () => { S.snap = !S.snap; updateButtons(); };
  on($("#stSnap"), "click", toggleSnap);
  on($("#stBpm"), "change", (e) => { const v = Math.max(30, Math.min(300, +e.target.value || 120)); commit({ ...S.project, bpm: v }, { restart: false }); E.setClick(E.click, S.project); });
  on($("#stBeats"), "change", (e) => commit({ ...S.project, beats: +e.target.value }, { restart: false }));
  on($("#stZoom"), "input", (e) => setZoom(+e.target.value));
  on($("#stHeight"), "input", (e) => { S.trackH = +e.target.value; renderTracks(); });
  on($("#stAddTrack"), "click", () => { const r = M.addTrack(S.project); S.selTrack = r.id; commit(r.project, { restart: false }); });
  on($("#stBlank"), "click", () => { const r = M.addTrack(S.project); S.selTrack = r.id; commit(r.project, { restart: false }); });
  on($("#stDemo"), "click", loadDemo);
  on($("#stResume"), "click", resumeAutosave);
  on($("#stOpen2"), "click", openList);
  root.querySelectorAll("[data-f]").forEach((b) => on(b, "click", () => {
    $("#stFile").open = false;
    ({ new: newProjectFlow, save: () => saveFile(false), saveas: () => saveFile(true), open: openList, export: exportProjectFile })[b.dataset.f]();
  }));
  on($("#stProjFile"), "change", (e) => { $("#stFile").open = false; const f = e.target.files[0]; e.target.value = ""; if (f) importProjectFile(f); });
  on(document, "click", (e) => { const f = $("#stFile"); if (f.open && !f.contains(e.target)) f.open = false; });
  for (const id of ["#stImport", "#stImport2"]) on($(id), "change", (e) => { importFiles(e.target.files); e.target.value = ""; });
  root.querySelectorAll(".st-tabs button").forEach((b) => on(b, "click", () => { S.tab = b.dataset.tab; renderInspector(); updateButtons(); }));

  // ---------- 鍵盤 ----------
  on(document, "keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") { e.preventDefault(); saveFile(e.shiftKey); return; }
    if (dlg.open) return;
    const tag = e.target.tagName;
    if ((tag === "INPUT" && e.target.type !== "range" && e.target.type !== "checkbox") || tag === "SELECT" || tag === "TEXTAREA") return;
    const mod = e.ctrlKey || e.metaKey, k = e.key.toLowerCase();
    if (k === " " && !mod) { e.preventDefault(); togglePlay(); }
    else if (mod && k === "s") { e.preventDefault(); saveFile(e.shiftKey); }
    else if (mod && k === "z") { e.preventDefault(); e.shiftKey ? redo() : undo(); }
    else if (mod && k === "y") { e.preventDefault(); redo(); }
    else if (mod && k === "c") { if (copySel()) e.preventDefault(); }
    else if (mod && k === "x") { e.preventDefault(); cutSel(); }
    else if (mod && k === "v") { e.preventDefault(); paste(); }
    else if (mod && k === "d") { e.preventDefault(); duplicateSel(); }
    else if (mod && k === "a") { e.preventDefault(); S.selected = new Set(S.project.clips.map((c) => c.id)); renderTracks(); }
    else if (mod) return;
    else if (k === "s") splitAtPlayhead();
    else if (k === "delete" || k === "backspace") { e.preventDefault(); deleteSel(); }
    else if (k === "b") toggleAB();
    else if (k === "k") toggleClick();
    else if (k === "g") toggleSnap();
    else if (k === "r") recording ? stopRecording() : startRecordingFlow();
    else if (k === "home") seek(0);
    else if (k === "+" || k === "=") setZoom(S.pps * 1.25);
    else if (k === "-") setZoom(S.pps / 1.25);
    else if (k === "escape") { S.selected.clear(); renderTracks(); }
  });
  on(document, "keyup", (e) => { if (e.key === " " && e.target.tagName === "BUTTON") e.preventDefault(); });
  on(window, "resize", () => renderTracks());

  // ---------- 右側面板 ----------
  const panel = $("#stPanel");
  function renderInspector() {
    if (S.tab === "track") renderTrackPanel();
    else if (S.tab === "master") renderMasterPanel();
    else renderExportPanel();
    updateButtons();
  }

  // 滑桿綁定：拖動時即時套用，放開才記一筆復原
  function slider(el, apply, show) {
    el.addEventListener("input", () => { live(apply(+el.value)); show?.(+el.value); });
    el.addEventListener("change", endLive);
  }
  const logToFreq = (v) => Math.round(20 * 1000 ** v); // 0..1 → 20 Hz..20 kHz
  const freqToLog = (f) => Math.log(f / 20) / Math.log(1000);
  const fmtHz = (f) => (f >= 1000 ? (f / 1000).toFixed(f >= 10000 ? 0 : 1) + " kHz" : Math.round(f) + " Hz");
  const BAND_NAMES = ["低頻", "中低頻", "中高頻", "高頻"];

  function renderTrackPanel() {
    const t = S.project.tracks.find((x) => x.id === S.selTrack);
    if (!t) { panel.innerHTML = `<p class="hint">先新增或選一個音軌。</p>`; return; }
    const selClips = S.project.clips.filter((c) => S.selected.has(c.id));
    const solo = E.opts.eqSolo?.trackId === t.id ? E.opts.eqSolo.band : null;
    panel.innerHTML = `
      <section class="ip">
        <div class="ip-row"><input id="tName" class="tname" value="${esc(t.name)}" aria-label="音軌名稱" />
          <input id="tColor" type="color" value="${t.color}" aria-label="顏色" /></div>
        <label class="sl">音量 <output id="tVolO">${t.volume} dB</output><input id="tVol" type="range" min="-40" max="6" step="0.5" value="${t.volume}" /></label>
        <label class="sl">聲像 <output id="tPanO"></output><input id="tPan" type="range" min="-1" max="1" step="0.05" value="${t.pan}" /></label>
        <div class="ip-row"><button id="tDel" class="ghost danger">刪除音軌</button></div>
      </section>
      <section class="ip">
        <header><h3>EQ 等化器</h3><label class="sw"><input id="eqOn" type="checkbox" ${t.eq.on ? "checked" : ""} /> 啟用</label></header>
        <canvas id="eqCurve" class="eq-curve"></canvas>
        <div class="eq-hpf"><label class="sw"><input id="hpfOn" type="checkbox" ${t.eq.hpf.on ? "checked" : ""} /> 低切</label>
          <input id="hpf" type="range" min="0" max="0.5" step="0.001" value="${freqToLog(t.eq.hpf.freq)}" /><output id="hpfO">${fmtHz(t.eq.hpf.freq)}</output></div>
        ${t.eq.bands.map((b, i) => `
          <div class="band ${solo === i ? "soloing" : ""}" data-band="${i}">
            <div class="bh"><b>${BAND_NAMES[i]}</b><span class="bt">${b.type === "peaking" ? "鐘形" : b.type === "lowshelf" ? "低架" : "高架"}</span>
              <button class="mini ${solo === i ? "on" : ""}" data-solo="${i}" title="只聽這個頻段附近的聲音">單獨聽</button></div>
            <label>頻率 <output>${fmtHz(b.freq)}</output><input type="range" data-k="freq" min="0" max="1" step="0.001" value="${freqToLog(b.freq)}" /></label>
            <label>增益 <output>${b.gain > 0 ? "+" : ""}${b.gain} dB</output><input type="range" data-k="gain" min="-18" max="18" step="0.5" value="${b.gain}" /></label>
            ${b.type === "peaking" ? `<label>寬度 Q <output>${b.q}</output><input type="range" data-k="q" min="0.3" max="8" step="0.1" value="${b.q}" /></label>` : ""}
          </div>`).join("")}
        <button id="eqReset" class="ghost">EQ 歸零</button>
      </section>
      <section class="ip">
        <header><h3>降噪</h3></header>
        <p class="hint">先選一段（或片段的開頭）只有雜訊、沒有音樂的部分讓它學習，再套用到選取的片段。套用後可以復原。</p>
        <label class="sl">學習長度 <output id="dnLenO">0.8 秒</output><input id="dnLen" type="range" min="0.2" max="3" step="0.1" value="0.8" /></label>
        <label class="sl">學習位置 <select id="dnFrom"><option value="start">選取片段的開頭</option><option value="playhead">播放位置之後</option></select></label>
        <label class="sl">強度 <output id="dnAmtO">70%</output><input id="dnAmt" type="range" min="0.1" max="1" step="0.05" value="0.7" /></label>
        <button id="dnGo" class="primary" ${selClips.length ? "" : "disabled"}>套用到選取的 ${selClips.length} 個片段</button>
      </section>
      <section class="ip">
        <header><h3>節拍對齊</h3></header>
        <p class="hint">讓節拍器和小節線對齊錄好的音樂。</p>
        <div class="ip-row wrap">
          <button id="rhFirst" class="ghost" ${selClips.length ? "" : "disabled"}>偵測第一拍</button>
          <button id="rhTempo" class="ghost" ${selClips.length ? "" : "disabled"}>偵測速度</button>
          <button id="rhHere" class="ghost">第一拍設在播放位置</button>
        </div>
        <p class="hint" id="rhInfo">第 1 小節從 ${S.project.gridOffset.toFixed(3)} 秒開始</p>
      </section>`;
    const q = (s) => panel.querySelector(s);
    q("#tName").addEventListener("change", (e) => commit(M.updateTrack(S.project, t.id, { name: e.target.value.trim() || t.name }), { restart: false, keepInspector: true }));
    q("#tColor").addEventListener("change", (e) => commit(M.updateTrack(S.project, t.id, { color: e.target.value }), { restart: false, keepInspector: true }));
    const panTxt = (v) => (Math.abs(v) < 0.01 ? "中" : v < 0 ? `左 ${Math.round(-v * 100)}` : `右 ${Math.round(v * 100)}`);
    q("#tPanO").textContent = panTxt(t.pan);
    slider(q("#tVol"), (v) => M.updateTrack(S.project, t.id, { volume: v }), (v) => (q("#tVolO").textContent = `${v} dB`));
    slider(q("#tPan"), (v) => M.updateTrack(S.project, t.id, { pan: v }), (v) => (q("#tPanO").textContent = panTxt(v)));
    q("#tDel").addEventListener("click", () => commit(M.removeTrack(S.project, t.id)));
    q("#eqOn").addEventListener("change", (e) => commit(M.updateTrack(S.project, t.id, (x) => ({ eq: { ...x.eq, on: e.target.checked } })), { restart: false, keepInspector: true }));
    q("#hpfOn").addEventListener("change", (e) => commit(M.updateTrack(S.project, t.id, (x) => ({ eq: { ...x.eq, hpf: { ...x.eq.hpf, on: e.target.checked } } })), { restart: false, keepInspector: true }));
    slider(q("#hpf"), (v) => M.updateTrack(S.project, t.id, (x) => ({ eq: { ...x.eq, hpf: { ...x.eq.hpf, freq: logToFreq(v) } } })), (v) => { q("#hpfO").textContent = fmtHz(logToFreq(v)); drawEq(); });
    panel.querySelectorAll(".band").forEach((el) => {
      const i = +el.dataset.band;
      el.querySelectorAll("input[type=range]").forEach((inp) => {
        const k = inp.dataset.k;
        const val = (v) => (k === "freq" ? logToFreq(v) : v);
        slider(inp, (v) => M.updateTrack(S.project, t.id, (x) => {
          const bands = x.eq.bands.map((b, j) => (j === i ? { ...b, [k]: val(v) } : b));
          return { eq: { ...x.eq, bands } };
        }), (v) => {
          const o = inp.previousElementSibling;
          o.textContent = k === "freq" ? fmtHz(val(v)) : k === "gain" ? `${v > 0 ? "+" : ""}${v} dB` : v;
          drawEq();
        });
      });
    });
    panel.querySelectorAll("[data-solo]").forEach((b) => b.addEventListener("click", () => {
      const i = +b.dataset.solo;
      const cur = E.opts.eqSolo;
      E.setOpts({ eqSolo: cur && cur.trackId === t.id && cur.band === i ? null : { trackId: t.id, band: i } }, S.project);
      renderTrackPanel();
    }));
    q("#eqReset").addEventListener("click", () => commit(M.updateTrack(S.project, t.id, { eq: M.defaultEq() }), { restart: false }));
    q("#dnLen").addEventListener("input", (e) => (q("#dnLenO").textContent = `${(+e.target.value).toFixed(1)} 秒`));
    q("#dnAmt").addEventListener("input", (e) => (q("#dnAmtO").textContent = `${Math.round(e.target.value * 100)}%`));
    q("#dnGo").addEventListener("click", () => applyDenoise(+q("#dnLen").value, +q("#dnAmt").value, q("#dnFrom").value, q("#dnGo")));
    q("#rhFirst").addEventListener("click", () => rhythm("first", q("#rhInfo")));
    q("#rhTempo").addEventListener("click", () => rhythm("tempo", q("#rhInfo")));
    q("#rhHere").addEventListener("click", () => commit({ ...S.project, gridOffset: E.position }, { restart: false }));
    drawEq();
  }

  function drawEq() {
    const cv = panel.querySelector("#eqCurve");
    if (!cv) return;
    const t = S.project.tracks.find((x) => x.id === S.selTrack);
    const ctx = getAudioContext();
    const w = cv.clientWidth, h = cv.clientHeight, dpr = window.devicePixelRatio || 1;
    cv.width = w * dpr; cv.height = h * dpr;
    const g = cv.getContext("2d");
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const cs = getComputedStyle(document.documentElement);
    g.fillStyle = cs.getPropertyValue("--surface-2"); g.fillRect(0, 0, w, h);
    const n = Math.max(2, Math.floor(w));
    const freqs = new Float32Array(n);
    for (let i = 0; i < n; i++) freqs[i] = 20 * 1000 ** (i / (n - 1));
    const total = new Float32Array(n).fill(0);
    const mag = new Float32Array(n), ph = new Float32Array(n);
    const filters = [];
    if (t.eq.hpf.on) filters.push({ type: "highpass", freq: t.eq.hpf.freq, gain: 0, q: 0.707 });
    filters.push(...t.eq.bands);
    for (const b of filters) {
      const f = ctx.createBiquadFilter();
      f.type = b.type; f.frequency.value = b.freq; f.gain.value = b.gain; f.Q.value = b.q;
      f.getFrequencyResponse(freqs, mag, ph);
      for (let i = 0; i < n; i++) total[i] += 20 * Math.log10(Math.max(mag[i], 1e-6));
    }
    const y = (d) => h / 2 - (Math.max(-24, Math.min(24, d)) / 24) * (h / 2 - 4);
    g.strokeStyle = cs.getPropertyValue("--line");
    for (const f of [100, 1000, 10000]) { const x = (Math.log(f / 20) / Math.log(1000)) * w; g.beginPath(); g.moveTo(x, 0); g.lineTo(x, h); g.stroke(); }
    g.beginPath(); g.moveTo(0, h / 2); g.lineTo(w, h / 2); g.stroke();
    g.strokeStyle = t.eq.on ? t.color : cs.getPropertyValue("--ink-2"); g.lineWidth = 2;
    g.beginPath();
    for (let i = 0; i < n; i++) i ? g.lineTo(i, y(total[i])) : g.moveTo(i, y(total[i]));
    g.stroke();
    g.fillStyle = cs.getPropertyValue("--ink-2"); g.font = "10px system-ui";
    g.fillText("100", (Math.log(5) / Math.log(1000)) * w + 2, h - 3);
    g.fillText("1k", (Math.log(50) / Math.log(1000)) * w + 2, h - 3);
    g.fillText("10k", (Math.log(500) / Math.log(1000)) * w + 2, h - 3);
  }

  async function applyDenoise(learnSec, amount, from, btn) {
    err();
    const clips = S.project.clips.filter((c) => S.selected.has(c.id));
    if (!clips.length) return;
    btn.disabled = true;
    btn.textContent = "處理中…";
    await new Promise((r) => setTimeout(r, 30));
    try {
      const ctx = getAudioContext();
      // 學習雜訊
      const c0 = clips[0], b0 = S.buffers.get(c0.bufferId), sr = b0.sampleRate;
      const learnStart = from === "playhead" ? c0.offset + Math.max(0, E.position - c0.start) : c0.offset;
      const a = Math.floor(learnStart * sr), b = Math.min(b0.length, a + Math.floor(learnSec * sr));
      if (b - a < 2048) throw new Error("學習範圍太短或超出片段");
      const profiles = Array.from({ length: b0.numberOfChannels }, (_, ch) => noiseProfile(b0.getChannelData(ch).subarray(a, b)));
      let p = S.project;
      for (const c of clips) {
        const src = S.buffers.get(c.bufferId);
        const s0 = Math.floor(c.offset * src.sampleRate), s1 = Math.min(src.length, s0 + Math.ceil(c.duration * src.sampleRate));
        const out = ctx.createBuffer(src.numberOfChannels, s1 - s0, src.sampleRate);
        for (let ch = 0; ch < src.numberOfChannels; ch++) {
          const prof = profiles[Math.min(ch, profiles.length - 1)];
          out.copyToChannel(denoise(src.getChannelData(ch).subarray(s0, s1), prof, { amount }), ch);
        }
        const id = addBuffer(out);
        p = { ...p, clips: p.clips.map((x) => (x.id === c.id ? { ...x, bufferId: id, offset: 0, name: (x.name || "") + "（降噪）" } : x)) };
        await new Promise((r) => setTimeout(r, 0));
      }
      commit(p);
    } catch (e) { err(e); }
    btn.disabled = false;
    btn.textContent = "套用到選取的片段";
  }

  function rhythm(kind, info) {
    const c = S.project.clips.find((x) => S.selected.has(x.id));
    if (!c) return;
    const buf = S.buffers.get(c.bufferId);
    const sr = buf.sampleRate;
    const mono = new Float32Array(Math.ceil(c.duration * sr));
    for (let ch = 0; ch < buf.numberOfChannels; ch++) {
      const d = buf.getChannelData(ch), s0 = Math.floor(c.offset * sr);
      for (let i = 0; i < mono.length && s0 + i < d.length; i++) mono[i] += d[s0 + i] / buf.numberOfChannels;
    }
    if (kind === "first") {
      const on = detectFirstOnset(mono, sr);
      if (on == null) { info.textContent = "找不到明顯的起音"; return; }
      commit({ ...S.project, gridOffset: c.start + on }, { restart: false });
      E.seek(c.start + on); placePlayhead();
    } else {
      const r = estimateTempo(mono, sr);
      if (!r) { info.textContent = "片段太短，至少要 3 秒"; return; }
      commit({ ...S.project, bpm: r.bpm }, { restart: false });
      panel.querySelector("#rhInfo").textContent = `偵測到約 ${r.bpm} BPM（可信度 ${Math.round(r.confidence * 100)}%）。如果是一半或兩倍，請直接改上方的速度。`;
    }
  }

  function renderMasterPanel() {
    const m = S.project.master;
    panel.innerHTML = `
      <section class="ip">
        <header><h3>A/B 比較</h3></header>
        <p class="hint">按下會暫時旁通所有音軌 EQ 和母帶處理（音量維持 0 dB），聽聽處理前後差在哪。快捷鍵 B。</p>
        <button id="mAB" class="toggle ab big" aria-pressed="${E.opts.bypass}">${E.opts.bypass ? "B：原音" : "A：處理後"}</button>
      </section>
      <section class="ip">
        <header><h3>壓縮器</h3><label class="sw"><input id="cOn" type="checkbox" ${m.comp.on ? "checked" : ""} /> 啟用</label></header>
        <label class="sl">門檻 <output>${m.comp.threshold} dB</output><input data-c="threshold" type="range" min="-50" max="0" step="0.5" value="${m.comp.threshold}" /></label>
        <label class="sl">比例 <output>${m.comp.ratio}:1</output><input data-c="ratio" type="range" min="1" max="20" step="0.1" value="${m.comp.ratio}" /></label>
        <label class="sl">起始 <output>${Math.round(m.comp.attack * 1000)} ms</output><input data-c="attack" type="range" min="0.001" max="0.2" step="0.001" value="${m.comp.attack}" /></label>
        <label class="sl">釋放 <output>${Math.round(m.comp.release * 1000)} ms</output><input data-c="release" type="range" min="0.02" max="1" step="0.01" value="${m.comp.release}" /></label>
        <label class="sl">補償增益 <output>${m.comp.makeup} dB</output><input data-c="makeup" type="range" min="0" max="18" step="0.5" value="${m.comp.makeup}" /></label>
      </section>
      <section class="ip">
        <header><h3>限制器</h3><label class="sw"><input id="lOn" type="checkbox" ${m.limiter.on ? "checked" : ""} /> 啟用</label></header>
        <label class="sl">上限 <output>${m.limiter.ceiling} dB</output><input id="lCeil" type="range" min="-12" max="0" step="0.1" value="${m.limiter.ceiling}" /></label>
      </section>
      <section class="ip">
        <header><h3>母帶音量</h3></header>
        <label class="sl">音量 <output id="mVolO">${m.volume} dB</output><input id="mVol" type="range" min="-24" max="12" step="0.1" value="${m.volume}" /></label>
      </section>`;
    const q = (s) => panel.querySelector(s);
    const setM = (fn) => { const p = JSON.parse(JSON.stringify(S.project)); fn(p.master); return p; };
    q("#mAB").addEventListener("click", () => { toggleAB(); renderMasterPanel(); });
    q("#cOn").addEventListener("change", (e) => commit(setM((m) => (m.comp.on = e.target.checked)), { restart: false, keepInspector: true }));
    q("#lOn").addEventListener("change", (e) => commit(setM((m) => (m.limiter.on = e.target.checked)), { restart: false, keepInspector: true }));
    panel.querySelectorAll("[data-c]").forEach((inp) => {
      const k = inp.dataset.c;
      const show = (v) => (inp.previousElementSibling.textContent = k === "ratio" ? `${v}:1` : k === "attack" || k === "release" ? `${Math.round(v * 1000)} ms` : `${v} dB`);
      slider(inp, (v) => setM((m) => (m.comp[k] = v)), show);
    });
    slider(q("#lCeil"), (v) => setM((m) => (m.limiter.ceiling = v)), (v) => (q("#lCeil").previousElementSibling.textContent = `${v} dB`));
    slider(q("#mVol"), (v) => setM((m) => (m.volume = v)), (v) => (q("#mVolO").textContent = `${v} dB`));
  }

  function renderExportPanel() {
    const L = S.loudness;
    panel.innerHTML = `
      <section class="ip">
        <header><h3>響度（LUFS）</h3></header>
        <p class="hint">把整個專案（含所有處理）算一遍，量 EBU R128／ITU-R BS.1770 響度。</p>
        <button id="lzGo" class="primary" ${S.project.clips.length ? "" : "disabled"}>分析響度</button>
        ${L ? `<dl class="stats">
          <div><dt>整合響度</dt><dd>${db(L.integrated)} LUFS</dd></div>
          <div><dt>短期最大</dt><dd>${db(L.shortTermMax)} LUFS</dd></div>
          <div><dt>響度範圍</dt><dd>${db(L.lra)} LU</dd></div>
          <div><dt>真峰值</dt><dd class="${L.truePeak > -1 ? "warn" : ""}">${db(L.truePeak)} dBTP</dd></div>
        </dl>` : ""}
        <div class="ip-row wrap">
          <label class="sl">目標 <select id="lzTarget">
            <option value="-14">-14 LUFS（YouTube、Spotify）</option>
            <option value="-16">-16 LUFS（Apple Music、Podcast）</option>
            <option value="-23">-23 LUFS（廣播 EBU R128）</option>
          </select></label>
          <button id="lzMatch" class="ghost" ${L && Number.isFinite(L.integrated) ? "" : "disabled"}>調整母帶音量到目標</button>
        </div>
        <p class="hint" id="lzInfo">${L && L.truePeak > -1 ? "真峰值超過 -1 dBTP，上傳串流平台轉檔後可能破音，建議開啟限制器。" : ""}</p>
      </section>
      <section class="ip">
        <header><h3>匯出</h3></header>
        <div class="ip-row wrap">
          <label class="sl">格式 <select id="exBits"><option value="16">WAV 16 位元</option><option value="24">WAV 24 位元</option></select></label>
          <label class="sl">範圍 <select id="exRange"><option value="all">整個專案</option><option value="sel">選取的片段範圍</option></select></label>
        </div>
        <button id="exGo" class="primary" ${S.project.clips.length ? "" : "disabled"}>匯出 WAV</button>
        <p class="hint" id="exInfo">匯出的聲音和「A：處理後」一樣（含 EQ、混音、母帶）。</p>
      </section>`;
    const q = (s) => panel.querySelector(s);
    q("#lzGo").addEventListener("click", async () => {
      err();
      q("#lzGo").disabled = true; q("#lzGo").textContent = "分析中…";
      try {
        const out = await renderProject(S.project, S.buffers, {});
        await new Promise((r) => setTimeout(r, 0));
        S.loudness = measureLoudness([out.getChannelData(0), out.getChannelData(1)], out.sampleRate);
      } catch (e) { err(e); }
      renderExportPanel();
    });
    q("#lzMatch").addEventListener("click", () => {
      const target = +q("#lzTarget").value;
      const delta = target - S.loudness.integrated;
      const p = JSON.parse(JSON.stringify(S.project));
      p.master.volume = Math.round((p.master.volume + delta) * 10) / 10;
      commit(p, { restart: false, keepInspector: true });
      q("#lzInfo").textContent = `母帶音量調了 ${delta > 0 ? "+" : ""}${delta.toFixed(1)} dB。限制器會影響結果，建議再分析一次確認。`;
    });
    q("#exGo").addEventListener("click", async () => {
      err();
      const btn = q("#exGo");
      btn.disabled = true; btn.textContent = "輸出中…";
      try {
        let from = 0, to;
        if (q("#exRange").value === "sel") {
          const cs = S.project.clips.filter((c) => S.selected.has(c.id));
          if (!cs.length) throw new Error("沒有選取片段");
          from = Math.min(...cs.map((c) => c.start)); to = Math.max(...cs.map((c) => c.start + c.duration));
        }
        const out = await renderProject(S.project, S.buffers, { from, to });
        const wav = encodeWav([out.getChannelData(0), out.getChannelData(1)], out.sampleRate, +q("#exBits").value);
        const a = document.createElement("a");
        a.href = URL.createObjectURL(new Blob([wav], { type: "audio/wav" }));
        a.download = `音樂助手-${new Date().toISOString().slice(0, 16).replace(/[-:T]/g, "")}.wav`;
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 5000);
        q("#exInfo").textContent = `已匯出 ${(out.duration).toFixed(1)} 秒、${out.sampleRate / 1000} kHz。`;
      } catch (e) { err(e); }
      btn.disabled = false; btn.textContent = "匯出 WAV";
    });
  }

  // ---------- 開始 ----------
  $("#stZoom").value = S.pps;
  $("#stHeight").value = S.trackH;
  pruneSelection();
  render();
  showFile();
  raf = requestAnimationFrame(frame);
  if (!S.project.tracks.length) {
    P.getAutosave().then((r) => {
      if (!r || !r.tracks) return;
      const b = $("#stResume");
      b.hidden = false;
      b.textContent = `繼續上次的工作（${r.name}，${new Date(r.updated).toLocaleString("zh-TW", { dateStyle: "short", timeStyle: "short" })}）`;
    }).catch(() => {});
  }

  return {
    unmount() {
      cancelAnimationFrame(raf);
      if (autoTimer) { clearTimeout(autoTimer); autosave(); }
      if (dlg.open) dlg.close();
      if (recording) { recording.rec.stop().catch(() => {}); recording = null; }
      E.stop();
      E.setOpts({ eqSolo: null }, S.project);
      cleanups.forEach((f) => f());
    },
  };
}
