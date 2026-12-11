// 樂譜區：從 jianpu-private 的簡譜標註器搬過來（MusicXML 對照譜、移調、播放、MIDI、線上編寫、唱歌輸入）。
// 原本是單檔網頁的一個大函式，這裡包成 initScoreApp()，全域事件改用 listen() 以便離開時清掉。
import { getAudioContext, resumeAudio, createMicAnalyser } from "../../core/audio.js";
import { detectPitch } from "../../core/pitch.js";
import { Metronome, playClick } from "../../core/metronome.js";

export function initScoreApp({ Flow, sampleXml, listen, onDispose }) {
  const VF = Flow;
  const $ = (id) => document.getElementById(id);
  const STEPS = ["C", "D", "E", "F", "G", "A", "B"];
  const STEP_IDX = { C: 0, D: 1, E: 2, F: 3, G: 4, A: 5, B: 6 };
  const STEP_SEMI = [0, 2, 4, 5, 7, 9, 11];
  const MAJOR_BY_FIFTHS = { "-7": "Cb", "-6": "Gb", "-5": "Db", "-4": "Ab", "-3": "Eb", "-2": "Bb", "-1": "F", 0: "C", 1: "G", 2: "D", 3: "A", 4: "E", 5: "B", 6: "F#", 7: "C#" };
  const MINOR_BY_FIFTHS = { "-7": "Ab", "-6": "Eb", "-5": "Bb", "-4": "F", "-3": "C", "-2": "G", "-1": "D", 0: "A", 1: "E", 2: "B", 3: "F#", 4: "C#", 5: "G#", 6: "D#", 7: "A#" };
  const TONIC_MAJOR_STEP = { "-7": ["C", -1], "-6": ["G", -1], "-5": ["D", -1], "-4": ["A", -1], "-3": ["E", -1], "-2": ["B", -1], "-1": ["F", 0], 0: ["C", 0], 1: ["G", 0], 2: ["D", 0], 3: ["A", 0], 4: ["E", 0], 5: ["B", 0], 6: ["F", 1], 7: ["C", 1] };
  const DURS = [[6, "wd"], [4, "w"], [3, "hd"], [2, "h"], [1.5, "qd"], [1, "q"], [0.75, "8d"], [0.5, "8"], [0.375, "16d"], [0.25, "16"], [0.125, "32"]];

  function keyName(f, minor) {
    const t = (minor ? MINOR_BY_FIFTHS : MAJOR_BY_FIFTHS)[f];
    const zh = t.replace("#", "♯").replace(/b$/, "♭");
    return zh + (minor ? " 小調" : " 大調");
  }

  // ---------- MusicXML parsing ----------
  async function readFileText(file) {
    const buf = await file.arrayBuffer();
    const u8 = new Uint8Array(buf);
    if (u8[0] === 0x50 && u8[1] === 0x4b) return unzipMxl(u8);
    return new TextDecoder("utf-8").decode(u8);
  }

  async function inflateRaw(data) {
    const ds = new DecompressionStream("deflate-raw");
    const w = ds.writable.getWriter();
    w.write(data);
    w.close();
    return new Uint8Array(await new Response(ds.readable).arrayBuffer());
  }

  async function unzipMxl(u8) {
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    const files = [];
    let eocd = -1;
    for (let i = u8.length - 22; i >= 0; i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    if (eocd < 0) throw new Error("無法解析 .mxl 壓縮檔");
    const n = dv.getUint16(eocd + 10, true);
    let p = dv.getUint32(eocd + 16, true);
    const dec = new TextDecoder();
    for (let k = 0; k < n; k++) {
      const method = dv.getUint16(p + 10, true);
      const csize = dv.getUint32(p + 20, true);
      const nlen = dv.getUint16(p + 28, true), elen = dv.getUint16(p + 30, true), clen = dv.getUint16(p + 32, true);
      const off = dv.getUint32(p + 42, true);
      const name = dec.decode(u8.subarray(p + 46, p + 46 + nlen));
      files.push({ name, method, csize, off });
      p += 46 + nlen + elen + clen;
    }
    async function get(f) {
      const nlen = dv.getUint16(f.off + 26, true), elen = dv.getUint16(f.off + 28, true);
      const raw = u8.subarray(f.off + 30 + nlen + elen, f.off + 30 + nlen + elen + f.csize);
      return f.method === 0 ? raw : await inflateRaw(raw);
    }
    let target = null;
    const cont = files.find((f) => f.name === "META-INF/container.xml");
    if (cont) {
      const x = dec.decode(await get(cont));
      const m = x.match(/full-path="([^"]+)"/);
      if (m) target = files.find((f) => f.name === m[1]);
    }
    if (!target) target = files.find((f) => /\.(xml|musicxml)$/i.test(f.name) && !f.name.startsWith("META-INF"));
    if (!target) throw new Error(".mxl 內找不到樂譜檔");
    return dec.decode(await get(target));
  }

  function parseScore(xmlText) {
    const doc = new DOMParser().parseFromString(xmlText, "application/xml");
    if (doc.querySelector("parsererror")) throw new Error("這不是有效的 MusicXML 檔案");
    if (doc.querySelector("score-timewise")) throw new Error("暫不支援 timewise 格式，請匯出為 partwise");
    const txt = (sel) => { const e = doc.querySelector(sel); return e ? e.textContent.trim() : ""; };
    const part = doc.querySelector("part");
    if (!part) throw new Error("找不到聲部資料");
    const info = {
      title: txt("work-title") || txt("movement-title") || "",
      composer: (doc.querySelector('creator[type="composer"]') || {}).textContent || "",
      lyricist: (doc.querySelector('creator[type="lyricist"]') || {}).textContent || "",
      fifths: 0, minor: false, beats: 4, beatType: 4, tempo: null, clef: "treble",
    };
    const tempoEl = doc.querySelector("sound[tempo]");
    if (tempoEl) info.tempo = Math.round(parseFloat(tempoEl.getAttribute("tempo")));
    else {
      const pm = doc.querySelector("metronome per-minute");
      if (pm) info.tempo = Math.round(parseFloat(pm.textContent));
    }
    let divisions = 1, first = true;
    const measures = [];
    const keyNow = { fifths: 0 };
    const mEls = [...part.children].filter((c) => c.tagName === "measure");
    for (const m of mEls) {
      const at = m.querySelector("attributes");
      for (const a of m.querySelectorAll("attributes")) {
        const d = a.querySelector("divisions");
        if (d) divisions = parseFloat(d.textContent);
        const k = a.querySelector("key fifths");
        if (k) { keyNow.fifths = parseInt(k.textContent); if (first) { info.fifths = keyNow.fifths; const md = a.querySelector("key mode"); info.minor = !!(md && md.textContent.trim() === "minor"); } }
        const t = a.querySelector("time");
        if (t) {
          const b = parseInt(t.querySelector("beats").textContent), bt = parseInt(t.querySelector("beat-type").textContent);
          info.beats = b; info.beatType = bt;
        }
        const c = a.querySelector("clef sign");
        if (c && first) info.clef = c.textContent.trim() === "F" ? "bass" : "treble";
      }
      const notes = [];
      let t = 0, lastStart = 0;
      for (const el of m.children) {
        if (el.tagName === "backup") { t -= parseFloat(el.querySelector("duration").textContent) / divisions; continue; }
        if (el.tagName === "forward") { t += parseFloat(el.querySelector("duration").textContent) / divisions; continue; }
        if (el.tagName !== "note") continue;
        if (el.querySelector("grace")) continue;
        const voice = (el.querySelector("voice") || {}).textContent || "1";
        const dur = parseFloat((el.querySelector("duration") || { textContent: "0" }).textContent) / divisions;
        const isChord = !!el.querySelector("chord");
        const start = isChord ? lastStart : t;
        if (!isChord) { lastStart = t; t += dur; }
        if (voice !== "1") continue; // 只取第一聲部
        const rest = !!el.querySelector("rest");
        let pitch = null;
        if (!rest) {
          const p = el.querySelector("pitch");
          if (!p) continue;
          pitch = { step: p.querySelector("step").textContent, alter: p.querySelector("alter") ? Math.round(parseFloat(p.querySelector("alter").textContent)) : 0, octave: parseInt(p.querySelector("octave").textContent) };
        }
        if (isChord) {
          const prev = notes[notes.length - 1];
          if (prev && pitch && prev.pitch) { // 和弦：保留最高音
            const v = (q) => q.octave * 7 + STEP_IDX[q.step];
            if (v(pitch) > v(prev.pitch)) prev.pitch = pitch;
          }
          continue;
        }
        const tie = el.querySelector('tie[type="stop"]') ? "stop" : "";
        const fileLy = [];
        el.querySelectorAll("lyric").forEach((ly, li) => {
          if (ly.getAttribute("number") === "jp") return; // 本工具「標註版」匯出的簡譜註記，不當歌詞
          const num = parseInt(ly.getAttribute("number")) || li + 1;
          let text = "";
          ly.querySelectorAll("text").forEach((t) => (text += t.textContent));
          const syl = (ly.querySelector("syllabic") || { textContent: "single" }).textContent.trim();
          if (text.trim() === "" && !ly.querySelector("extend")) return;
          fileLy[num - 1] = { text: text.trim(), hy: syl === "begin" || syl === "middle", ext: !!ly.querySelector("extend") };
        });
        const tieStart = !!(el.querySelector('tie[type="start"]') || el.querySelector('notations tied[type="start"]'));
        const tieStopB = !!(el.querySelector('tie[type="stop"]') || el.querySelector('notations tied[type="stop"]'));
        const slurs = [];
        el.querySelectorAll("notations slur").forEach((sl) => slurs.push({ type: sl.getAttribute("type"), num: sl.getAttribute("number") || "1" }));
        notes.push({ rest, pitch, dur, start, tieStart, tieStop: tieStopB || !!tie, slurs, fileLy, el });
      }
      const keyEl = m.querySelector("attributes key fifths");
      measures.push({ notes, fifths: keyNow.fifths, hasAttr: !!at });
      first = false; // 調號、譜號取曲子開頭的（之後的轉調由各小節的 fifths 處理）
    }
    return { info, measures, doc };
  }

  // ---------- label conversion (簡譜／唱名／音名) ----------
  const SOLFEGE = ["Do", "Re", "Mi", "Fa", "Sol", "La", "Si"];
  function tonicFor(fifths, minor, minorMode) {
    if (minor && minorMode === "do") {
      const nm = MINOR_BY_FIFTHS[fifths];
      return [nm[0], nm.length > 1 ? (nm[1] === "#" ? 1 : -1) : 0];
    }
    return TONIC_MAJOR_STEP[String(fifths)];
  }
  function tonicName(fifths, minor, minorMode) {
    const [st, al] = tonicFor(fifths, minor, minorMode);
    return st + (al > 0 ? "♯" : al < 0 ? "♭" : "");
  }
  // 回傳 { text, acc, oct }；text 是數字／唱名／音名本體，acc 為 ♯♭ 前綴，oct 為八度點數（正＝高、負＝低）
  function labelOf(p, kind, mode, fifths, minor, minorMode) {
    const accOf = (a) => (a > 0 ? "♯" : a < 0 ? "♭" : "");
    if (kind === "name") return { text: p.step, acc: accOf(p.alter), oct: p.octave - 4 };
    const pick = (i) => (kind === "solfege" ? SOLFEGE[i] : String(i + 1));
    if (mode === "fixed") return { text: pick(STEP_IDX[p.step]), acc: accOf(p.alter), oct: p.octave - 4 };
    const [tstep, talter] = tonicFor(fifths, minor, minorMode);
    const tAbs = STEP_IDX[tstep] + 28;
    const nAbs = STEP_IDX[p.step] + 7 * p.octave;
    const diff = nAbs - tAbs;
    const deg = ((diff % 7) + 7) % 7;
    const oct = Math.floor(diff / 7);
    const tMidi = 12 * 5 + STEP_SEMI[STEP_IDX[tstep]] + talter;
    const nMidi = 12 * (p.octave + 1) + STEP_SEMI[STEP_IDX[p.step]] + p.alter;
    const a = nMidi - tMidi - oct * 12 - STEP_SEMI[deg];
    return { text: pick(deg), acc: accOf(a), oct };
  }

  // ---------- lyrics ----------
  const CJK = /[\u3400-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]/;
  function tokenizeLyricLine(line) {
    const clean = line.replace(/[，。、；：！？「」『』（）〈〉《》“”‘’…,.;:!?"()]/g, " ");
    const out = [];
    for (const word of clean.split(/\s+/)) {
      if (!word) continue;
      let buf = "";
      const flush = (hy) => { if (buf) { out.push({ text: buf, hy: !!hy, ext: false }); buf = ""; } };
      for (const ch of word) {
        if (CJK.test(ch)) { flush(false); out.push({ text: ch, hy: false, ext: false }); }
        else if (ch === "-" || ch === "‐") flush(true);
        else if (ch === "_" || ch === "—" || ch === "－") { flush(false); out.push({ skip: true }); }
        else buf += ch;
      }
      flush(false);
    }
    return out;
  }
  function assignLyrics(measures) {
    const all = [];
    measures.forEach((m) => m.notes.forEach((n) => { n.ly = []; all.push(n); }));
    const raw = $("lyricText").value.trim();
    if (raw) {
      const sung = all.filter((n) => !n.rest);
      raw.split(/\n+/).forEach((line, vi) => {
        const toks = tokenizeLyricLine(line);
        let ni = 0;
        toks.forEach((tk) => {
          if (ni >= sung.length) return;
          if (!tk.skip) sung[ni].ly[vi] = tk;
          ni++;
        });
      });
    } else {
      all.forEach((n) => { n.ly = n.fileLy || []; });
    }
  }

  // ---------- 連結線（tie）與圓滑線（slur） ----------
  function buildArcs(measures) {
    const all = [];
    measures.forEach((m) => m.notes.forEach((n) => { n.gi = all.length; all.push(n); }));
    const arcs = [];
    const open = {};
    all.forEach((n) => {
      (n.slurs || []).forEach((sl) => {
        if (sl.type === "stop" && open[sl.num] != null) {
          const a = all[open[sl.num]];
          arcs.push({ kind: "slur", a, b: n, span: all.slice(a.gi, n.gi + 1).filter((x) => !x.rest) });
          delete open[sl.num];
        }
      });
      (n.slurs || []).forEach((sl) => { if (sl.type === "start") open[sl.num] = n.gi; });
    });
    all.forEach((n) => {
      if (!n.tieStart || n.rest) return;
      for (let j = n.gi + 1; j < all.length; j++) {
        if (all[j].rest) break;
        if (all[j].tieStop) { arcs.push({ kind: "tie", a: n, b: all[j], span: [n, all[j]] }); break; }
        break;
      }
    });
    return arcs;
  }

  function toVfDur(d) {
    let best = DURS[0], bd = 1e9;
    for (const x of DURS) { const e = Math.abs(x[0] - d); if (e < bd) { bd = e; best = x; } }
    return best[1];
  }

  // ---------- rendering ----------
  const SVGNS = "http://www.w3.org/2000/svg";
  function svgEl(parent, name, attrs, text) {
    const e = document.createElementNS(SVGNS, name);
    for (const k in attrs) e.setAttribute(k, attrs[k]);
    if (text != null) e.textContent = text;
    parent.appendChild(e);
    return e;
  }

  let parsed = null;

  const num = (id, d, lo, hi) => { const v = parseFloat($(id).value); return Math.max(lo, Math.min(hi, Number.isFinite(v) ? v : d)); };

  function render() {
    stopPlay();
    const out = $("sheet");
    out.innerHTML = "";
    if (!parsed) return;
    const { info, measures } = parsed;
    const mode = $("mode").value;
    const perRow = Math.max(1, Math.min(8, parseInt($("perRow").value) || 4));
    const showStaff = $("showStaff").checked;
    const fifthsForJp = info.fifths;

    const showLyrics = $("showLyrics").checked;
    const LFS = Math.max(8, Math.min(30, parseFloat($("lyricSize").value) || 13));
    assignLyrics(measures);
    const arcs = buildArcs(measures);
    const showTies = $("showTies").checked, showSlurs = $("showSlurs").checked;
    const kind = $("kind").value, minorMode = $("minorMode").value;
    const keyStr = keyName(info.fifths, info.minor);
    const tempoStr = info.tempo ? `　速度每分鐘 ${info.tempo} 拍` : "";
    const kindZh = { jianpu: "簡譜", solfege: "唱名", name: "音名" }[kind];
    let modeStr;
    if (kind === "name") modeStr = `音名（${keyStr}）`;
    else if (mode === "fixed") modeStr = kind === "jianpu" ? `絕對音 C=1（原調 ${keyStr}）` : `${kindZh} 固定唱名（原調 ${keyStr}）`;
    else modeStr = `首調 1=${tonicName(info.fifths, info.minor, minorMode)}（${keyStr}）`;
    const subtitle = $("subtitle").value.trim();

    const h = document.createElement("div");
    h.className = "head";
    h.innerHTML = `<h1></h1><p class="sub"></p><p class="by"></p>`;
    h.querySelector("h1").textContent = $("title").value.trim() || info.title || "（未命名）";
    h.querySelector(".sub").textContent = subtitle;
    if (!subtitle) h.querySelector(".sub").style.display = "none";
    const by = [];
    const comp = $("composer").value.trim(), orig = $("singer").value.trim();
    if (comp) by.push("作曲：" + comp);
    if (orig) by.push("演唱：" + orig);
    h.querySelector(".by").innerHTML = by.map((s) => `<span></span>`).join("");
    [...h.querySelectorAll(".by span")].forEach((s, i) => (s.textContent = by[i]));
    out.appendChild(h);

    const W = 760;
    const beatLen = (info.beatType === 8 && info.beats % 3 === 0 && info.beats > 3) ? 1.5 : 4 / info.beatType;
    const measLen = info.beats * 4 / info.beatType;
    const vfKey = (MAJOR_BY_FIFTHS[info.fifths]);
    const minorKey = info.minor ? MINOR_BY_FIFTHS[info.fifths] + "m" : vfKey;

    // 依簡譜字級與歌詞寬度預先算出每小節所需寬度，太擠時自動少放幾個小節（「每行小節數」為上限）
    const left = num("sideMargin", 14, 0, 60), usable = W - 2 * left;
    const firstExtra = showStaff ? 60 : 0; // 只留簡譜時不需要為譜號留空間
    const FS = Math.max(10, Math.min(36, parseFloat($("fontSize").value) || 17));
    measures.forEach((m) => m.notes.forEach((n) => {
      n.lab = n.rest ? { text: "0", acc: "", oct: 0 } : labelOf(n.pitch, kind, mode, m.fifths, info.minor, minorMode);
      n.hw = n.lab.text.length * 0.28 * FS;
      n.wd = 2 * n.hw + (n.lab.acc ? 0.4 * FS : 0);
      n.lw = 0;
      if (showLyrics) (n.ly || []).forEach((l) => { if (l && l.text) { let w = 0; for (const ch of l.text) w += CJK.test(ch) ? LFS : 0.55 * LFS; n.lw = Math.max(n.lw, w + (l.hy ? 0.5 * LFS : 0)); } });
    }));
    const gapFor = (a, b2) => Math.max((a.dur < 1 - 1e-9 ? 0.95 : 0.9) * FS, Math.max(a.wd, a.lw) / 2 + Math.max(b2.wd, b2.lw) / 2 + 0.3 * FS);
    const needOf = (m) => { let t = FS * 1.6; m.notes.forEach((n, i) => { if (i > 0) t += gapFor(m.notes[i - 1], n); }); return t; };
    const rowsList = [];
    let curRow = [], curSum = 0;
    measures.forEach((m, gi) => {
      const nd = needOf(m) + (curRow.length === 0 ? firstExtra : 0);
      if (curRow.length && (curRow.length >= perRow || curSum + nd > usable)) { rowsList.push(curRow); curRow = []; curSum = 0; }
      curRow.push(gi);
      curSum += curRow.length === 1 ? needOf(m) + firstExtra : nd;
    });
    if (curRow.length) rowsList.push(curRow);

    for (let r = 0; r < rowsList.length; r++) {
      const row = rowsList[r].map((i) => measures[i]);
      const r0 = rowsList[r][0];
      const div = document.createElement("div");
      div.className = "row";
      div.style.marginBottom = num("rowGap", 4, 0, 60) + "px";
      out.appendChild(div);
      const H = showStaff ? 175 : 95;
      const renderer = new VF.Renderer(div, VF.Renderer.Backends.SVG);
      renderer.resize(W, H);
      const ctx = renderer.getContext();
      const svg = div.querySelector("svg");
      svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
      svg.removeAttribute("width"); svg.removeAttribute("height");
      svg.style.width = "100%"; svg.style.height = "auto";

      const unit = (usable - firstExtra) / row.length;
      const staveY = 38;
      const k = FS / 17;
      const need = row.map((m, mi) => {
        let t = FS * 1.6 + (mi === 0 ? firstExtra : 0);
        m.notes.forEach((n, i) => { if (i > 0) t += gapFor(m.notes[i - 1], n); });
        return t;
      });
      let wArr = row.map((m, mi) => Math.max(unit + (mi === 0 ? firstExtra : 0), need[mi]));
      const tot = wArr.reduce((a, b2) => a + b2, 0);
      wArr = wArr.map((v) => (v * (usable)) / tot);
      if (!showStaff) {
        // 只留簡譜：所有小節等寬、各行小節線上下對齊（最後一行不足時沿用整行的格寬）
        const cell = usable / perRow;
        if (need.every((nd) => nd <= cell)) wArr = row.map(() => cell);
        else { const mx = Math.max(...need); wArr = row.map(() => Math.max(cell * 0.999, Math.min(mx, usable / row.length))); const t2 = wArr.reduce((a, b2) => a + b2, 0); wArr = wArr.map((v) => (v * usable) / t2); }
      }
      let x = left;
      let lowY = staveY + 40;
      const bars = [];
      const FONT = "'Noto Sans TC','Noto Sans CJK TC','Microsoft JhengHei','PingFang TC',sans-serif";

      row.forEach((m, mi) => {
        const gi = r0 + mi;
        const w = wArr[mi];
        const stave = new VF.Stave(x, staveY, w);
        const barPad = num("barPad", 0, 0, 40);
        if (barPad) stave.setNoteStartX(stave.getNoteStartX() + barPad);
        if (mi === 0 && showStaff) {
          stave.addClef(info.clef);
          stave.addKeySignature(minorKey);
          if (r === 0) { stave.addTimeSignature(`${info.beats}/${info.beatType}`); }
          if (r === 0 && info.tempo) stave.setTempo({ duration: "q", bpm: info.tempo }, -22);
        } else if (showStaff && gi > 0 && m.fifths !== measures[gi - 1].fifths) {
          stave.addKeySignature(MAJOR_BY_FIFTHS[m.fifths]);
        }
        if (gi === measures.length - 1) stave.setEndBarType(VF.Barline.type.END);
        if (showStaff) stave.setContext(ctx).draw();

        // notes
        const clefName = info.clef;
        const vfNotes = m.notes.map((n) => {
          const dur = toVfDur(n.dur);
          let sn;
          if (n.rest) {
            sn = new VF.StaveNote({ clef: clefName, keys: [clefName === "bass" ? "d/3" : "b/4"], duration: dur + "r" });
          } else {
            const key = `${n.pitch.step.toLowerCase()}/${n.pitch.octave}`;
            sn = new VF.StaveNote({ clef: clefName, keys: [key], duration: dur, auto_stem: true });
          }
          const dots = dur.endsWith("d") ? 1 : 0;
          if (dots) VF.Dot.buildAndAttach([sn], { all: true });
          return sn;
        });
        // accidentals from pitch spelling (measure-local state)
        const seen = {};
        const keySig = new Set();
        const sharpsOrder = ["F", "C", "G", "D", "A", "E", "B"], flatsOrder = ["B", "E", "A", "D", "G", "C", "F"];
        const keyAlter = {};
        if (m.fifths > 0) sharpsOrder.slice(0, m.fifths).forEach((s) => (keyAlter[s] = 1));
        if (m.fifths < 0) flatsOrder.slice(0, -m.fifths).forEach((s) => (keyAlter[s] = -1));
        m.notes.forEach((n, i) => {
          if (n.rest) return;
          const id = n.pitch.step + n.pitch.octave;
          const cur = id in seen ? seen[id] : keyAlter[n.pitch.step] || 0;
          if (n.pitch.alter !== cur) {
            const sym = n.pitch.alter === 1 ? "#" : n.pitch.alter === -1 ? "b" : n.pitch.alter === 2 ? "##" : n.pitch.alter === -2 ? "bb" : "n";
            vfNotes[i].addModifier(new VF.Accidental(sym), 0);
          }
          seen[id] = n.pitch.alter;
        });
        const beams = VF.Beam.generateBeams(vfNotes, { beam_rests: false });
        const voice = new VF.Voice({ num_beats: info.beats, beat_value: info.beatType }).setMode(VF.Voice.Mode.SOFT);
        voice.addTickables(vfNotes);
        m.notes.forEach((n, i) => { n.vf = vfNotes[i]; n.row = r; });
        const fmt = new VF.Formatter();
        fmt.joinVoices([voice]);
        const startX = stave.getNoteStartX();
        const avail = x + w - startX - 12;
        let availW = Math.max(40, avail);
        fmt.format([voice], availW);
        // 讓小節前後留白相等：第一個音距離小節線＝最後一個音距離下一條小節線（長音結尾除外）
        vfNotes.forEach((sn) => sn.setStave(stave));
        const ctrX = (sn) => (sn.getNoteHeadBeginX() + sn.getNoteHeadEndX()) / 2;
        for (let it = 0; it < 3; it++) {
          const lead = ctrX(vfNotes[0]) - (startX - 5 - barPad), trail = x + w - ctrX(vfNotes[vfNotes.length - 1]);
          const d = lead - trail;
          if (trail > 40 || Math.abs(d) < 0.8) break;
          availW = Math.max(40, availW - d);
          fmt.format([voice], availW);
        }
        if (showStaff) {
          voice.draw(ctx, stave);
          beams.forEach((b) => b.setContext(ctx).draw());
          lowY = Math.max(lowY, stave.getYForLine(4));
          vfNotes.forEach((sn) => {
            sn.getYs().forEach((y) => (lowY = Math.max(lowY, y + 6)));
            if (sn.hasStem && sn.hasStem()) {
              const ex = sn.getStemExtents();
              lowY = Math.max(lowY, ex.topY, ex.baseY);
            }
          });
        } else {
          vfNotes.forEach((sn) => sn.setStave(stave));
        }
        // note centers
        const xs = vfNotes.map((sn) => {
          if (showStaff) return (sn.getNoteHeadBeginX() + sn.getNoteHeadEndX()) / 2;
          return sn.getAbsoluteX() + 5;
        });
        bars.push({ x0: x, x1: x + w, startX, notes: m.notes, xs });
        x += w;
      });

      // jianpu line ----------------------------------------------------
      const jpTop = showStaff ? Math.max(staveY + 78, lowY + 18) + num("jpGap", 0, -20, 80) : 8; // 簡譜行頂端：避開五線譜最低處
            const baseY = jpTop + 10 + FS * 1.0 + 4 * k; // 數字基線
      const barTop = baseY - FS * 1.3, barBot = baseY + 10 * k;
      const nVerse = showLyrics ? Math.max(0, ...row.flatMap((m) => m.notes.map((n) => (n.ly || []).length))) : 0;
      const lyTop = baseY + 24 * k + LFS * 0.2;
      const H2 = baseY + 24 * k + (nVerse ? nVerse * LFS * num("lyLine", 1.35, 1, 2.5) + 8 : 0);
      svg.setAttribute("viewBox", `0 0 ${W} ${H2}`);
      // 五線譜上的連結線／圓滑線
      if (showStaff) {
        arcs.forEach((arc) => {
          const inA = arc.a.row === r, inB = arc.b.row === r;
          if (!inA && !inB) return;
          if (arc.kind === "tie" && showTies) {
            new VF.StaveTie({ first_note: inA ? arc.a.vf : null, last_note: inB ? arc.b.vf : null, first_indices: [0], last_indices: [0] }).setContext(ctx).draw();
          } else if (arc.kind === "slur" && showSlurs && inA && inB) {
            new VF.Curve(arc.a.vf, arc.b.vf, { cps: [{ x: 0, y: 10 }, { x: 0, y: 10 }] }).setContext(ctx).draw();
          }
        });
      }
      const g = svgEl(svg, "g", {});
      const line = (x1, y1, x2, y2, wd) => svgEl(g, "line", { x1, y1, x2, y2, stroke: "#000", "stroke-width": wd || 1.2, "stroke-linecap": "butt" });
      const dot = (cx, cy) => svgEl(g, "circle", { cx, cy, r: 1.6 * k, fill: "#000" });
      // 起始小節線與各小節線（只畫在簡譜行，與五線譜分開）
      // 起始線內縮到譜號、調號之後（與五線譜音符起點相同基準），讓每個小節前後留白一致
      const jpStart = bars[0].startX - 5 - num("barPad", 0, 0, 40);
      line(jpStart + 0.6, barTop, jpStart + 0.6, barBot, 1.2);
      bars.forEach((b, bi) => {
        const last = r0 + bi === measures.length - 1;
        if (last) { line(b.x1 - 4.5, barTop, b.x1 - 4.5, barBot, 1.2); line(b.x1 - 0.8, barTop, b.x1 - 0.8, barBot, 3); }
        else line(b.x1, barTop, b.x1, barBot, 1.2);
      });

      bars.forEach((b, bi) => {
        const notes = b.notes, xs = b.xs.slice();
        notes.forEach((n, i) => {
          n.cx = xs[i];
          const rc = document.createElementNS(SVGNS, "rect");
          const y0 = showStaff ? staveY - 14 : barTop - 6;
          rc.setAttribute("x", xs[i] - Math.max(n.hw, 6 * k) - 4);
          rc.setAttribute("y", y0);
          rc.setAttribute("width", 2 * Math.max(n.hw, 6 * k) + 8);
          rc.setAttribute("height", Math.max(10, H2 - y0 - 2));
          rc.setAttribute("rx", 4);
          rc.setAttribute("stroke", "none");
          rc.setAttribute("fill", "none");
          svg.insertBefore(rc, g);
          n.hl = rc;
        });
        const gm = measures[r0 + bi];
        const fif = gm.fifths;
        const levelsOf = (n) => (n.dur >= 1 - 1e-9 ? 0 : n.dur <= 0.25 + 1e-9 ? 2 : 1);
        // digits
        notes.forEach((n, i) => {
          const cx = xs[i];
          const numTxt = n.lab.text, acc = n.lab.acc, oct = n.lab.oct;
          svgEl(g, "text", { x: cx, y: baseY, "text-anchor": "middle", "font-size": FS, "font-family": FONT, "font-weight": 500 }, numTxt);
          if (acc) svgEl(g, "text", { x: cx - n.hw - 1.5 * k, y: baseY - 6 * k, "text-anchor": "end", "font-size": FS * 0.62, "font-family": FONT }, acc);
          const lv = levelsOf(n);
          if (oct > 0) for (let kk = 0; kk < oct; kk++) dot(cx, baseY - FS * 0.78 - 4 * k - kk * 4.2 * k);
          if (oct < 0) for (let kk = 0; kk < -oct; kk++) dot(cx, baseY + (6 + lv * 3.4 + 2.4 + kk * 4.2) * k);
          // 附點與延長線
          const nextX = i + 1 < notes.length ? xs[i + 1] : b.x1 - 8;
          let dashes = 0, dotted = false;
          if (n.dur >= 2 - 1e-9) {
            dashes = Math.floor(n.dur + 1e-9) - 1;
            dotted = n.dur - Math.floor(n.dur + 1e-9) > 0.2;
          } else if (n.dur > 1 + 1e-9 || Math.abs(n.dur - 0.75) < 1e-9 || Math.abs(n.dur - 0.375) < 1e-9) dotted = true;
          if (dotted && dashes === 0) svgEl(g, "circle", { cx: cx + n.hw + 3 * k, cy: baseY - 5 * k, r: 1.5 * k, fill: "#000" });
          if (dashes > 0) {
            const span = Math.max(24 * k, nextX - cx);
            for (let d = 1; d <= dashes; d++) {
              const dx = cx + (span * d) / (dashes + 1);
              if (n.rest) svgEl(g, "text", { x: dx, y: baseY, "text-anchor": "middle", "font-size": FS, "font-family": FONT, "font-weight": 500 }, "0");
              else line(dx - 4.5 * k, baseY - 5.5 * k, dx + 4.5 * k, baseY - 5.5 * k, 1.3);
            }
            if (dotted) svgEl(g, "circle", { cx: cx + (span * (dashes + 0.55)) / (dashes + 1), cy: baseY - 5 * k, r: 1.5 * k, fill: "#000" });
          }
        });
        // underlines per beat
        const U1 = baseY + 5 * k, U2 = baseY + 8.4 * k, HALF0 = 6 * k;
        const hwOf = (q) => Math.max(HALF0, notes[q].hw + 1.2 * k);
        let i = 0;
        while (i < notes.length) {
          if (notes[i].dur >= 1 - 1e-9) { i++; continue; }
          const beat = Math.floor(notes[i].start / beatLen + 1e-9);
          const grp = [];
          while (i < notes.length && notes[i].dur < 1 - 1e-9 && Math.floor(notes[i].start / beatLen + 1e-9) === beat) { grp.push(i); i++; }
          line(xs[grp[0]] - hwOf(grp[0]), U1, xs[grp[grp.length - 1]] + hwOf(grp[grp.length - 1]), U1, 1.2);
          let k = 0;
          while (k < grp.length) {
            if (notes[grp[k]].dur <= 0.25 + 1e-9) {
              let e = k;
              while (e + 1 < grp.length && notes[grp[e + 1]].dur <= 0.25 + 1e-9) e++;
              line(xs[grp[k]] - hwOf(grp[k]), U2, xs[grp[e]] + hwOf(grp[e]), U2, 1.2);
              k = e + 1;
            } else k++;
          }
        }
        // lyrics
        if (nVerse) {
          notes.forEach((n, i) => {
            (n.ly || []).forEach((l, vi) => {
              if (!l || !l.text) return;
              const y = lyTop + LFS + vi * LFS * num("lyLine", 1.35, 1, 2.5);
              const label = nVerse > 1 ? "" : "";
              svgEl(g, "text", { x: xs[i], y, "text-anchor": "middle", "font-size": LFS, "font-family": FONT }, l.text + label);
              if (l.hy) {
                const nx = i + 1 < notes.length ? xs[i + 1] : b.x1 - 6;
                const hx = (xs[i] + n.lw / 2 + nx - ((notes[i + 1] && notes[i + 1].lw) || 0) / 2) / 2;
                if (nx - xs[i] > 0) svgEl(g, "text", { x: hx, y, "text-anchor": "middle", "font-size": LFS, "font-family": FONT }, "-");
              }
            });
          });
        }
      });
      // 簡譜行的連結線／圓滑線（弧線畫在數字上方）
      arcs.forEach((arc) => {
        if (!(arc.kind === "tie" ? showTies : showSlurs)) return;
        const a = arc.a, b2 = arc.b;
        const inA = a.row === r, inB = b2.row === r;
        if (!inA && !inB) return;
        const x1 = inA ? a.cx + a.hw * 0.55 : left + 2;
        const x2 = inB ? b2.cx - b2.hw * 0.55 : W - left - 2;
        if (x2 <= x1) return;
        let top = Infinity;
        arc.span.forEach((n) => {
          if (n.row !== r) return;
          const o = n.lab.oct > 0 ? n.lab.oct : 0;
          top = Math.min(top, o ? baseY - FS * 0.78 - 4 * k - (o - 1) * 4.2 * k - 4 * k : baseY - FS * 0.8 - 3 * k);
        });
        if (!isFinite(top)) return;
        const h = Math.min(FS * 0.5, 4 * k + (x2 - x1) * 0.06);
        svgEl(g, "path", { d: `M${x1} ${top} Q${(x1 + x2) / 2} ${top - 2 * h} ${x2} ${top}`, fill: "none", stroke: "#000", "stroke-width": 1.1, "stroke-linecap": "round" });
      });
    }
  }

  // ---------- 播放與匯出 ----------
  const midiOf = (p) => (p.octave + 1) * 12 + STEP_SEMI[STEP_IDX[p.step]] + p.alter;
  function timeline() {
    // 回傳 { notes:[{n,t,dur}], audio:[{midi,t,dur}], total }（單位：四分音符）
    const { info, measures } = parsed;
    const full = (info.beats * 4) / info.beatType;
    let off = 0;
    const ns = [], audio = [];
    measures.forEach((m) => {
      let end = 0;
      m.notes.forEach((n) => (end = Math.max(end, n.start + n.dur)));
      const len = end > 0 ? Math.max(end, 0) : full;
      m.notes.forEach((n) => {
        if (n.rest) return;
        const t = off + n.start;
        ns.push({ n, t, dur: n.dur });
        const prev = audio[audio.length - 1];
        if (n.tieStop && prev && prev.midi === midiOf(n.pitch) && Math.abs(prev.t + prev.dur - t) < 1e-6) prev.dur += n.dur;
        else audio.push({ midi: midiOf(n.pitch), t, dur: n.dur });
      });
      off += len;
    });
    return { notes: ns, audio, total: off };
  }

  let actx = null, playing = false, raf = 0, curHl = null, t0 = 0, spq = 0.6, tl = null;
  let master = null;
  function stopPlay() {
    playing = false;
    cancelAnimationFrame(raf);
    if (master) { try { master.disconnect(); } catch (e) {} master = null; }
    actx = null;
    if (curHl) { curHl.setAttribute("fill", "none"); curHl = null; }
    $("play").textContent = "▶ 播放";
  }
  function startPlay() {
    if (!parsed) return;
    stopPlay();
    tl = timeline();
    const bpm = (parsed.info.tempo || 90) * ((parseFloat($("speed").value) || 100) / 100);
    spq = 60 / bpm;
    actx = getAudioContext();
    if (actx.state === "suspended") actx.resume();
    const ctx = actx;
    t0 = ctx.currentTime + 0.15;
    master = ctx.createGain();
    master.gain.value = 0.28;
    master.connect(ctx.destination);
    tl.audio.forEach((e) => {
      const f = 440 * Math.pow(2, (e.midi - 69) / 12);
      const st = t0 + e.t * spq, du = Math.max(0.08, e.dur * spq * 0.97);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0, st);
      g.gain.linearRampToValueAtTime(1, st + 0.012);
      g.gain.exponentialRampToValueAtTime(0.35, st + Math.min(0.25, du * 0.5));
      g.gain.setValueAtTime(0.35, st + du);
      g.gain.exponentialRampToValueAtTime(0.0008, st + du + 0.18);
      g.connect(master);
      [["triangle", f, 1], ["sine", f * 2, 0.25]].forEach(([type, fr, vol]) => {
        const o = ctx.createOscillator();
        const gg = ctx.createGain();
        gg.gain.value = vol;
        o.type = type; o.frequency.value = fr;
        o.connect(gg); gg.connect(g);
        o.start(st); o.stop(st + du + 0.25);
      });
    });
    playing = true;
    $("play").textContent = "⏸ 停止";
    const tick = () => {
      if (!playing) return;
      const q = (ctx.currentTime - t0) / spq;
      if (q > tl.total + 0.3) { stopPlay(); return; }
      let hit = null;
      for (const e of tl.notes) if (q >= e.t - 1e-6 && q < e.t + e.dur - 1e-6) { hit = e.n; break; }
      const rc = hit && hit.hl;
      if (rc !== curHl) {
        if (curHl) curHl.setAttribute("fill", "none");
        curHl = rc || null;
        if (curHl) {
          curHl.setAttribute("fill", "rgba(255,193,7,0.38)");
          const r = curHl.getBoundingClientRect();
          if (r.top < 90 || r.bottom > window.innerHeight - 20) curHl.scrollIntoView({ block: "center", behavior: "smooth" });
        }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
  }

  function downloadBlob(name, data, mime) {
    const a = document.createElement("a");
    const url = URL.createObjectURL(new Blob([data], { type: mime }));
    a.href = url; a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }
  function fileBase() { return ($("title").value.trim() || (parsed && parsed.info.title) || "score").replace(/[\\/:*?"<>|]/g, "_"); }

  function buildMidi() {
    const t = timeline();
    const PPQ = 480;
    const vlq = (v) => { const b = [v & 0x7f]; while ((v >>= 7)) b.unshift((v & 0x7f) | 0x80); return b; };
    const ev = [];
    t.audio.forEach((e) => {
      const on = Math.round(e.t * PPQ), off = Math.round((e.t + e.dur) * PPQ);
      ev.push([on, 1, [0x90, e.midi, 90]], [Math.max(on + 1, off - 4), 0, [0x80, e.midi, 0]]);
    });
    ev.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const bpm = parsed.info.tempo || 90;
    const mpq = Math.round(60000000 / bpm);
    const bytes = [0, 0xff, 0x51, 3, (mpq >> 16) & 255, (mpq >> 8) & 255, mpq & 255,
      0, 0xff, 0x58, 4, parsed.info.beats, Math.round(Math.log2(parsed.info.beatType)), 24, 8,
      0, 0xc0, 0];
    let last = 0;
    ev.forEach(([tk, , msg]) => { bytes.push(...vlq(tk - last), ...msg); last = tk; });
    bytes.push(0, 0xff, 0x2f, 0);
    const hdr = [0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 0, 0, 1, PPQ >> 8, PPQ & 255];
    const len = bytes.length;
    const trk = [0x4d, 0x54, 0x72, 0x6b, (len >>> 24) & 255, (len >>> 16) & 255, (len >>> 8) & 255, len & 255];
    return new Uint8Array([...hdr, ...trk, ...bytes]);
  }

  function annotatedXml() {
    const ms = parsed.measures;
    const kindZh = { jianpu: "簡譜", solfege: "唱名", name: "音名" }[$("kind").value];
    ms.forEach((m) => m.notes.forEach((n) => {
      if (!n.el || n.rest || !n.lab) return;
      const dot = (n.lab.oct > 0 ? "\u0307".repeat(Math.min(3, n.lab.oct)) : "") + (n.lab.oct < 0 ? "\u0323".repeat(Math.min(3, -n.lab.oct)) : "");
      const doc = n.el.ownerDocument;
      const ly = doc.createElement("lyric");
      ly.setAttribute("name", kindZh);
      ly.setAttribute("number", "jp");
      const sy = doc.createElement("syllabic"); sy.textContent = "single"; ly.appendChild(sy);
      const tx = doc.createElement("text"); tx.textContent = n.lab.acc + n.lab.text + dot; ly.appendChild(tx);
      n.el.appendChild(ly);
    }));
    const out = new XMLSerializer().serializeToString(parsed.doc);
    // 還原，避免重複匯出時累積
    ms.forEach((m) => m.notes.forEach((n) => { if (n.el) n.el.querySelectorAll('lyric[number="jp"]').forEach((x) => x.remove()); }));
    return out;
  }

  const store = { get(k) { try { return localStorage.getItem(k) || ""; } catch (e) { return ""; } }, set(k, v) { try { localStorage.setItem(k, v); } catch (e) {} } };
  // =====================================================================
  //  匯入 MIDI → MusicXML、線上編寫（簡譜文字輸入）→ MusicXML
  //  共用流程：事件序列 → layoutEvents（切小節、拆音值、加連結線）→ buildMusicXml → loadText
  // =====================================================================
  const UNIT_PER_QUARTER = 4; // 內部以十六分音符為單位
  const PIECES = [16, 12, 8, 6, 4, 3, 2, 1]; // 可記譜的音值（單位：十六分）：全、附點二分、二分、附點四分、四分、附點八分、八分、十六分
  const TYPE_OF = { 16: ["whole", 0], 12: ["half", 1], 8: ["half", 0], 6: ["quarter", 1], 4: ["quarter", 0], 3: ["eighth", 1], 2: ["eighth", 0], 1: ["16th", 0] };
  const xmlEsc = (s) => String(s).replace(/[<>&"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;" }[c]));

  // events: [{ rest:true, units } | { pitch:{step,alter,octave}, units, tieNext }]
  function layoutEvents(events, measUnits) {
    const measures = [[]];
    let pos = 0, prevTie = false;
    const cur = () => measures[measures.length - 1];
    events.forEach((ev) => {
      let left = ev.units, first = true;
      while (left > 0) {
        if (pos >= measUnits) { measures.push([]); pos = 0; }
        const take = Math.min(left, measUnits - pos);
        let rem = take;
        const pieces = [];
        while (rem > 0) { const p = PIECES.find((x) => x <= rem); pieces.push(p); rem -= p; }
        pieces.forEach((p, i) => {
          const lastPiece = left - take === 0 && i === pieces.length - 1;
          const n = { rest: !!ev.rest, pitch: ev.pitch || null, units: p };
          if (!ev.rest) {
            n.tieStop = !(first && i === 0) || (first && i === 0 && prevTie);
            n.tieStart = !lastPiece || (lastPiece && !!ev.tieNext);
          }
          cur().push(n);
        });
        pos += take; left -= take; first = false;
      }
      prevTie = !!ev.tieNext && !ev.rest;
    });
    if (pos < measUnits && cur().length) {
      let rem = measUnits - pos;
      while (rem > 0) { const p = PIECES.find((x) => x <= rem); cur().push({ rest: true, pitch: null, units: p }); rem -= p; }
    }
    return measures.filter((m) => m.length);
  }

  function buildMusicXml(spec) {
    const measUnits = Math.round((spec.beats * 4 * UNIT_PER_QUARTER) / spec.beatType);
    const measures = layoutEvents(spec.events, measUnits);
    if (!measures.length) throw new Error("沒有任何音符");
    const clef = spec.clef === "bass" ? "<sign>F</sign><line>4</line>" : "<sign>G</sign><line>2</line>";
    let x = `<?xml version="1.0" encoding="UTF-8"?>\n<score-partwise version="3.1">\n<work><work-title>${xmlEsc(spec.title || "")}</work-title></work>\n`;
    if (spec.composer) x += `<identification><creator type="composer">${xmlEsc(spec.composer)}</creator></identification>\n`;
    x += `<part-list><score-part id="P1"><part-name>Music</part-name></score-part></part-list>\n<part id="P1">\n`;
    measures.forEach((m, mi) => {
      x += `<measure number="${mi + 1}">\n`;
      if (mi === 0) {
        x += `<attributes><divisions>${UNIT_PER_QUARTER}</divisions><key><fifths>${spec.fifths}</fifths><mode>${spec.minor ? "minor" : "major"}</mode></key><time><beats>${spec.beats}</beats><beat-type>${spec.beatType}</beat-type></time><clef>${clef}</clef></attributes>\n`;
        if (spec.tempo) x += `<direction placement="above"><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>${spec.tempo}</per-minute></metronome></direction-type><sound tempo="${spec.tempo}"/></direction>\n`;
      }
      m.forEach((n) => {
        const [type, dots] = TYPE_OF[n.units];
        x += "<note>";
        if (n.rest) x += "<rest/>";
        else x += `<pitch><step>${n.pitch.step}</step>${n.pitch.alter ? `<alter>${n.pitch.alter}</alter>` : ""}<octave>${n.pitch.octave}</octave></pitch>`;
        x += `<duration>${n.units}</duration>`;
        if (n.tieStop) x += '<tie type="stop"/>';
        if (n.tieStart) x += '<tie type="start"/>';
        x += `<voice>1</voice><type>${type}</type>${dots ? "<dot/>" : ""}`;
        if (n.tieStop || n.tieStart) x += `<notations>${n.tieStop ? '<tied type="stop"/>' : ""}${n.tieStart ? '<tied type="start"/>' : ""}</notations>`;
        x += "</note>\n";
      });
      x += "</measure>\n";
    });
    return x + "</part>\n</score-partwise>\n";
  }

  async function loadGenerated(xml, title) {
    await loadText(xml, false);
    if (title) { $("title").value = title; $("title").dataset.touched = "1"; render(); }
  }

  // ---------- MIDI 解析 ----------
  function parseMidi(u8) {
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    const str = (o, n) => String.fromCharCode(...u8.subarray(o, o + n));
    if (str(0, 4) !== "MThd") throw new Error("不是 MIDI 檔");
    const ntrks = dv.getUint16(10), div = dv.getUint16(12);
    if (div & 0x8000) throw new Error("不支援 SMPTE 時間格式的 MIDI");
    let pos = 14;
    const out = { div, tracks: [], tempo: null, ts: null, key: null };
    const vlq = () => { let v = 0, b; do { b = u8[pos++]; v = (v << 7) | (b & 0x7f); } while (b & 0x80); return v; };
    for (let t = 0; t < ntrks && pos + 8 <= u8.length; t++) {
      if (str(pos, 4) !== "MTrk") break;
      const len = dv.getUint32(pos + 4);
      pos += 8;
      const end = Math.min(u8.length, pos + len);
      let tick = 0, running = 0, name = "";
      const open = {}, notes = [], chans = new Set();
      while (pos < end) {
        tick += vlq();
        let st = u8[pos];
        if (st < 0x80) st = running; else { pos++; if (st < 0xf0) running = st; }
        if (st === 0xff) {
          const type = u8[pos++], ml = vlq(), d = u8.subarray(pos, pos + ml);
          pos += ml;
          if (type === 0x03 && !name) name = new TextDecoder("utf-8").decode(d);
          else if (type === 0x51 && out.tempo == null && ml === 3) out.tempo = Math.round(60000000 / ((d[0] << 16) | (d[1] << 8) | d[2]));
          else if (type === 0x58 && !out.ts && ml >= 2) out.ts = [d[0], 1 << d[1]];
          else if (type === 0x59 && !out.key && ml >= 2) out.key = { sf: (d[0] << 24) >> 24, minor: d[1] === 1 };
          else if (type === 0x2f) { pos = end; }
        } else if (st === 0xf0 || st === 0xf7) {
          pos += vlq();
        } else {
          const kind = st & 0xf0, ch = st & 0x0f;
          const d1 = u8[pos++];
          const d2 = kind === 0xc0 || kind === 0xd0 ? 0 : u8[pos++];
          if (kind === 0x90 && d2 > 0) { (open[ch * 128 + d1] = open[ch * 128 + d1] || []).push(tick); chans.add(ch); }
          else if (kind === 0x80 || (kind === 0x90 && d2 === 0)) {
            const q = open[ch * 128 + d1];
            if (q && q.length) notes.push({ start: q.shift(), end: tick, pitch: d1, ch });
          }
        }
      }
      pos = end;
      out.tracks.push({ name, notes, chans: [...chans] });
    }
    return out;
  }

  // 調性估計（Krumhansl–Schmuckler）
  function estimateKey(pcs) {
    const MAJ = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
    const MIN = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
    const corr = (a, b) => {
      const ma = a.reduce((s, v) => s + v, 0) / 12, mb = b.reduce((s, v) => s + v, 0) / 12;
      let n = 0, da = 0, db = 0;
      for (let i = 0; i < 12; i++) { n += (a[i] - ma) * (b[i] - mb); da += (a[i] - ma) ** 2; db += (b[i] - mb) ** 2; }
      return da && db ? n / Math.sqrt(da * db) : -1;
    };
    const FIFTHS_OF_MAJOR_PC = [0, -5, 2, -3, 4, -1, 6, 1, -4, 3, -2, 5];
    let best = { r: -2, sf: 0, minor: false };
    for (let tonic = 0; tonic < 12; tonic++) {
      const rot = (prof) => Array.from({ length: 12 }, (_, i) => prof[(i - tonic + 12) % 12]);
      const rM = corr(pcs, rot(MAJ)), rm = corr(pcs, rot(MIN));
      if (rM > best.r) best = { r: rM, sf: FIFTHS_OF_MAJOR_PC[tonic], minor: false };
      if (rm > best.r) best = { r: rm, sf: FIFTHS_OF_MAJOR_PC[(tonic + 3) % 12], minor: true };
    }
    return best;
  }
  const SPELL_SHARP = [["C", 0], ["C", 1], ["D", 0], ["D", 1], ["E", 0], ["F", 0], ["F", 1], ["G", 0], ["G", 1], ["A", 0], ["A", 1], ["B", 0]];
  const SPELL_FLAT = [["C", 0], ["D", -1], ["D", 0], ["E", -1], ["E", 0], ["F", 0], ["G", -1], ["G", 0], ["A", -1], ["A", 0], ["B", -1], ["B", 0]];
  function spellMidi(midi, fifths) {
    const [step, alter] = (fifths >= 0 ? SPELL_SHARP : SPELL_FLAT)[midi % 12];
    return { step, alter, octave: Math.floor(midi / 12) - 1 };
  }

  let midiData = null, midiName = "";
  function openMidi(u8, name) {
    midiData = parseMidi(u8);
    midiName = name.replace(/\.[^.]+$/, "");
    const cand = midiData.tracks.map((t, i) => ({ t, i })).filter((x) => x.t.notes.length && !x.t.chans.every((c) => c === 9));
    if (!cand.length) throw new Error("這個 MIDI 檔裡沒有可轉換的音符");
    const avg = (t) => t.notes.reduce((s, n) => s + n.pitch, 0) / t.notes.length;
    cand.sort((a, b) => b.t.notes.length - a.t.notes.length || avg(b.t) - avg(a.t));
    const box = $("midiTracks");
    box.innerHTML = "";
    midiData.tracks.forEach((t, i) => {
      if (!t.notes.length) return;
      const drums = t.chans.every((c) => c === 9);
      const lo = Math.min(...t.notes.map((n) => n.pitch)), hi = Math.max(...t.notes.map((n) => n.pitch));
      const lab = document.createElement("label");
      lab.className = "trk";
      const rd = document.createElement("input");
      rd.type = "radio"; rd.name = "midiTrack"; rd.value = i; rd.disabled = drums;
      if (i === cand[0].i) rd.checked = true;
      lab.appendChild(rd);
      lab.appendChild(document.createTextNode(` 音軌 ${i + 1}${t.name ? "「" + t.name + "」" : ""}：${t.notes.length} 個音，音域 ${midiNoteName(lo)}–${midiNoteName(hi)}${drums ? "（打擊樂，無法轉換）" : ""}`));
      box.appendChild(lab);
    });
    $("midiBeats").value = midiData.ts ? midiData.ts[0] : 4;
    $("midiBeatType").value = midiData.ts ? midiData.ts[1] : 4;
    $("midiTempo").value = midiData.tempo || 90;
    $("midiKey").value = midiData.key ? String(midiData.key.sf) + (midiData.key.minor ? "m" : "M") : "auto";
    $("midiTitle").value = midiName;
    $("midiPanel").hidden = false;
    $("midiPanel").scrollIntoView({ block: "nearest", behavior: "smooth" });
  }
  const midiNoteName = (m) => ["C", "C♯", "D", "D♯", "E", "F", "F♯", "G", "G♯", "A", "A♯", "B"][m % 12] + (Math.floor(m / 12) - 1);

  function convertMidi() {
    try {
      $("midiErr").textContent = "";
      const sel = document.querySelector('input[name="midiTrack"]:checked');
      if (!sel) throw new Error("請選一個音軌");
      const trk = midiData.tracks[parseInt(sel.value)];
      const grid = parseInt($("midiGrid").value); // 每四分音符幾格（4＝十六分、2＝八分）
      const mul = UNIT_PER_QUARTER / grid;
      const top = $("midiVoice").value === "top";
      const beats = parseInt($("midiBeats").value) || 4, beatType = parseInt($("midiBeatType").value) || 4;
      // 量化並保留單聲部
      const q = trk.notes.map((n) => ({ s: Math.round((n.start * grid) / midiData.div), e: Math.round((n.end * grid) / midiData.div), p: n.pitch }));
      q.sort((a, b) => a.s - b.s || (top ? b.p - a.p : a.p - b.p));
      const mono = [];
      q.forEach((n) => { if (!mono.length || mono[mono.length - 1].s !== n.s) mono.push({ ...n }); });
      for (let i = 0; i < mono.length; i++) { if (i + 1 < mono.length) mono[i].e = Math.min(mono[i].e, mono[i + 1].s); }
      const notes = mono.filter((n) => n.e > n.s);
      if (!notes.length) throw new Error("量化後沒有音符，試試較細的量化格");
      // 調號
      let fifths, minor = false;
      const kv = $("midiKey").value;
      if (kv === "auto") {
        const pcs = new Array(12).fill(0);
        notes.forEach((n) => (pcs[n.p % 12] += n.e - n.s));
        const k = estimateKey(pcs);
        fifths = k.sf; minor = k.minor;
      } else { fifths = parseInt(kv); minor = kv.endsWith("m"); }
      const events = [];
      let cur = 0;
      notes.forEach((n) => {
        if (n.s > cur) events.push({ rest: true, units: (n.s - cur) * mul });
        events.push({ pitch: spellMidi(n.p, fifths), units: (n.e - n.s) * mul });
        cur = n.e;
      });
      const clef = notes.reduce((s, n) => s + n.p, 0) / notes.length < 55 ? "bass" : "treble";
      const xml = buildMusicXml({ title: $("midiTitle").value.trim(), fifths, minor, beats, beatType, tempo: parseInt($("midiTempo").value) || null, clef, events });
      loadGenerated(xml, $("midiTitle").value.trim());
      $("midiPanel").hidden = true;
    } catch (e) {
      $("midiErr").textContent = "轉換失敗：" + e.message;
    }
  }

  // ---------- 線上編寫：簡譜文字輸入 ----------
  const JP_TOKEN = /^([#♯]|[b♭])?([0-7])([',’]*)(_*)(\.?)(-*)$/;
  function pitchFromJianpu(d, acc, oct, fifths, mode) {
    const [tstep, talter] = mode === "fixed" ? ["C", 0] : TONIC_MAJOR_STEP[String(fifths)];
    const MAJ = [0, 2, 4, 5, 7, 9, 11];
    const tAbs = STEP_IDX[tstep] + 28;
    const nAbs = tAbs + (d - 1) + 7 * oct;
    const letter = STEPS[((nAbs % 7) + 7) % 7];
    const octave = Math.floor(nAbs / 7);
    const target = 12 * 5 + STEP_SEMI[STEP_IDX[tstep]] + talter + MAJ[d - 1] + acc + 12 * oct;
    return { step: letter, alter: target - (12 * (octave + 1) + STEP_SEMI[STEP_IDX[letter]]), octave };
  }
  function parseJianpuText(text, fifths, mode) {
    const events = [], errors = [];
    const toks = text.replace(/[|｜]/g, " ").replace(/~/g, " ~ ").split(/\s+/).filter(Boolean);
    toks.forEach((tok, idx) => {
      if (tok === "~") { if (events.length) events[events.length - 1].tieNext = true; return; }
      if (/^-+$/.test(tok)) { if (events.length) events[events.length - 1].units += 4 * tok.length; else errors.push(`第 ${idx + 1} 個符號「${tok}」前面沒有音符`); return; }
      const m = tok.match(JP_TOKEN);
      if (!m) { errors.push(`看不懂「${tok}」（第 ${idx + 1} 個符號）`); return; }
      const [, accS, dS, octS, us, dot, dashes] = m;
      const d = parseInt(dS), under = us.length;
      if (under > 2) { errors.push(`「${tok}」底線最多兩條`); return; }
      if (under && dashes) { errors.push(`「${tok}」不能同時有底線和延長線`); return; }
      let units = (4 * (1 + dashes.length)) / Math.pow(2, under);
      if (dot) units *= 1.5;
      if (units !== Math.floor(units)) { errors.push(`「${tok}」音值太短，無法記譜`); return; }
      const oct = [...octS].reduce((s, c) => s + (c === "," ? -1 : 1), 0);
      if (d === 0) { events.push({ rest: true, units }); return; }
      const acc = accS ? (accS === "#" || accS === "♯" ? 1 : -1) : 0;
      events.push({ pitch: pitchFromJianpu(d, acc, oct, fifths, mode), units });
    });
    return { events, errors };
  }
  function applyEditor() {
    const txt = $("edText").value;
    const err = $("edErr");
    err.textContent = "";
    if (!txt.trim()) return;
    try {
      const kv = $("edKey").value;
      const fifths = parseInt(kv), minor = $("edMinor").checked;
      const { events, errors } = parseJianpuText(txt, fifths, $("edMode").value);
      if (errors.length) err.textContent = errors.slice(0, 4).join("；") + (errors.length > 4 ? `…（共 ${errors.length} 處）` : "");
      if (!events.length) return;
      const xml = buildMusicXml({
        title: $("edTitle").value.trim(), fifths, minor,
        beats: parseInt($("edBeats").value) || 4, beatType: parseInt($("edBeatType").value) || 4,
        tempo: parseInt($("edTempo").value) || null, clef: $("edClef").value, events,
      });
      loadGenerated(xml, $("edTitle").value.trim());
    } catch (e) { err.textContent = "轉換失敗：" + e.message; }
  }
  let edTimer = 0;
  const edSchedule = () => { clearTimeout(edTimer); edTimer = setTimeout(applyEditor, 350); };
  ["edText", "edTitle", "edKey", "edMinor", "edBeats", "edBeatType", "edTempo", "edClef", "edMode"].forEach((id) => {
    $(id).addEventListener("input", edSchedule);
    $(id).addEventListener("change", edSchedule);
  });
  $("edClear").addEventListener("click", () => { $("edText").value = ""; $("edErr").textContent = ""; });
  $("edExample").addEventListener("click", () => { $("edText").value = "1 1 5 5 | 6 6 5 - | 4 4 3 3 | 2 2 1 - |\n5 5 4 4 | 3 3 2 - | 5 5 4 4 | 3 3 2 - |\n1 1 5 5 | 6 6 5 - | 4 4 3 3 | 2 2 1 - |"; $("edKey").value = "0"; $("edMode").value = "fixed"; $("edTitle").value = "小星星"; applyEditor(); });
  $("midiGo").addEventListener("click", convertMidi);
  $("midiCancel").addEventListener("click", () => { $("midiPanel").hidden = true; });
  (function fillKeys() {
    const names = { "-7": "C♭", "-6": "G♭", "-5": "D♭", "-4": "A♭", "-3": "E♭", "-2": "B♭", "-1": "F", 0: "C", 1: "G", 2: "D", 3: "A", 4: "E", 5: "B", 6: "F♯", 7: "C♯" };
    const sel = [$("edKey")];
    sel.forEach((s) => { for (let f = -7; f <= 7; f++) { const o = document.createElement("option"); o.value = f; o.textContent = `${names[f]} 大調（${f === 0 ? "無升降" : f > 0 ? "♯" + f : "♭" + -f}）`; s.appendChild(o); } s.value = "0"; });
    const mk = $("midiKey");
    for (let f = -7; f <= 7; f++) {
      const o = document.createElement("option"); o.value = f + "M"; o.textContent = `${names[f]} 大調`; mk.appendChild(o);
    }
    const mn = { "-7": "A♭", "-6": "E♭", "-5": "B♭", "-4": "F", "-3": "C", "-2": "G", "-1": "D", 0: "A", 1: "E", 2: "B", 3: "F♯", 4: "C♯", 5: "G♯", 6: "D♯", 7: "A♯" };
    for (let f = -7; f <= 7; f++) { const o = document.createElement("option"); o.value = f + "m"; o.textContent = `${mn[f]} 小調`; mk.appendChild(o); }
  })();

  // 開啟任何檔案：MIDI／MusicXML／mxl
  async function openAnyFile(f) {
    const u8 = new Uint8Array(await f.arrayBuffer());
    if (u8[0] === 0x4d && u8[1] === 0x54 && u8[2] === 0x68 && u8[3] === 0x64) { openMidi(u8, f.name); return; }
    $("midiPanel").hidden = true;
    const text = u8[0] === 0x50 && u8[1] === 0x4b ? await unzipMxl(u8) : new TextDecoder("utf-8").decode(u8);
    await loadText(text, false);
  }

  // ---------- 版面設定面板：數字設定、預設組、記憶、匯入／匯出 ----------
  const LAYOUT_IDS = ["perRow", "fontSize", "lyricSize", "sideMargin", "barPad", "rowGap", "jpGap", "lyLine", "showTies", "showSlurs", "showLyrics", "showStaff"];
  const LAYOUT_DEFAULT = { perRow: 4, fontSize: 17, lyricSize: 13, sideMargin: 14, barPad: 0, rowGap: 4, jpGap: 0, lyLine: 1.35, showTies: true, showSlurs: true, showLyrics: true, showStaff: true };
  const LAYOUT_PRESETS = {
    "預設": {},
    "A4 緊湊（每行 5 小節）": { perRow: 5, fontSize: 15, lyricSize: 12, sideMargin: 10, rowGap: 2 },
    "大字教學（每行 3 小節）": { perRow: 3, fontSize: 24, lyricSize: 17, sideMargin: 16, rowGap: 8, jpGap: 4 },
    "只看簡譜": { perRow: 4, showStaff: false, jpGap: 0 },
  };
  function readLayout() {
    const o = {};
    LAYOUT_IDS.forEach((id) => { const el = $(id); o[id] = el.type === "checkbox" ? el.checked : parseFloat(el.value); });
    return o;
  }
  function writeLayout(o) {
    LAYOUT_IDS.forEach((id) => {
      if (!(id in o)) return;
      const el = $(id);
      if (el.type === "checkbox") el.checked = !!o[id]; else if (Number.isFinite(+o[id])) el.value = o[id];
    });
  }
  function saveLayout() { store.set("jpLayout", JSON.stringify(readLayout())); }
  function applyLayout(o, doRender) {
    writeLayout({ ...LAYOUT_DEFAULT, ...o });
    saveLayout();
    if (doRender !== false) render();
  }
  (function initLayout() {
    try { const s = store.get("jpLayout"); if (s) writeLayout(JSON.parse(s)); } catch (e) {}
    const sel = $("layPreset");
    Object.keys(LAYOUT_PRESETS).forEach((n) => { const o = document.createElement("option"); o.textContent = n; sel.appendChild(o); });
    sel.addEventListener("change", () => { applyLayout(LAYOUT_PRESETS[sel.value] || {}); });
    $("layReset").addEventListener("click", () => { sel.value = "預設"; applyLayout({}); });
    $("layExport").addEventListener("click", () => downloadBlob("版面設定.json", JSON.stringify(readLayout(), null, 2), "application/json"));
    $("layImport").addEventListener("change", async (e) => {
      const f = e.target.files[0]; e.target.value = "";
      if (!f) return;
      try { applyLayout(JSON.parse(await f.text())); $("layErr").textContent = ""; } catch (er) { $("layErr").textContent = "匯入失敗：不是有效的版面設定檔"; }
    });
    LAYOUT_IDS.forEach((id) => { $(id).addEventListener("input", saveLayout); $(id).addEventListener("change", saveLayout); });
  })();
  (function initChrome() {
    if (window.matchMedia("(min-width:900px)").matches) { $("pShow").open = true; $("pInfo").open = true; }
    const menu = document.querySelector(".menu");
    listen(document, "click", (e) => { if (menu.open && (!menu.contains(e.target) || e.target.closest(".menu-box button"))) menu.open = false; });
  })();
  (function initDrawer() {
    const ids = ["singPanel", "edPanel", "layPanel", "libPanel", "savePanel"];
    document.querySelectorAll("[data-open]").forEach((b) => b.addEventListener("click", () => {
      const id = b.dataset.open, wasOpen = !$(id).hidden;
      ids.forEach((p) => ($(p).hidden = true));
      $(id).hidden = wasOpen;
      document.querySelectorAll("[data-open]").forEach((x) => x.classList.toggle("on", !$(x.dataset.open).hidden));
      if (!wasOpen) $(id).scrollIntoView({ block: "nearest", behavior: "smooth" });
    }));
    document.querySelectorAll("[data-close]").forEach((b) => b.addEventListener("click", () => {
      $(b.dataset.close).hidden = true;
      document.querySelectorAll("[data-open]").forEach((x) => x.classList.toggle("on", !$(x.dataset.open).hidden));
    }));
  })();

  // =====================================================================
  //  唱歌輸入（第一階段）：節拍器 → 錄音＋即時音高 → 切音 → 拍子量化 → 音高校正 → MusicXML
  //  全部在瀏覽器內執行；音高偵測採 McLeod Pitch Method（與 pitchy 同一演算法，內建免套件）
  // =====================================================================
  const SG_JP = ["1", "1♯", "2", "2♯", "3", "4", "4♯", "5", "5♯", "6", "6♯", "7"];
  const SG_HOP = 0.02; // 取樣間隔（秒）
  let sgRec = null; // 目前錄音狀態
  let sgLast = null; // 最近一次錄音資料，可用不同設定重新轉換

  // ---- 音高偵測（McLeod NSDF） ----
  function sgPitchOld(x, sr) {
    let n = x.length, y = x, rate = sr;
    if (sr >= 32000) {
      const m = n >> 1;
      y = new Float32Array(m);
      for (let i = 0; i < m; i++) y[i] = (x[2 * i] + x[2 * i + 1]) * 0.5;
      n = m; rate = sr / 2;
    }
    const maxLag = Math.min(n - 2, Math.floor(rate / 70)), minLag = Math.max(2, Math.floor(rate / 1100));
    const pre = new Float64Array(n + 1);
    for (let j = 0; j < n; j++) pre[j + 1] = pre[j] + y[j] * y[j];
    const nsdf = new Float32Array(maxLag + 1);
    for (let t = 0; t <= maxLag; t++) {
      const mp = pre[n - t] + (pre[n] - pre[t]);
      let r = 0;
      for (let j = 0, e = n - t; j < e; j++) r += y[j] * y[j + t];
      nsdf[t] = mp > 1e-9 ? (2 * r) / mp : 0;
    }
    let t = 1;
    while (t < maxLag && nsdf[t] > 0) t++;
    const peaks = [];
    while (t < maxLag) {
      while (t < maxLag && nsdf[t] <= 0) t++;
      let best = -1, bv = -2;
      while (t < maxLag && nsdf[t] > 0) { if (nsdf[t] > bv) { bv = nsdf[t]; best = t; } t++; }
      if (best >= minLag) peaks.push(best);
    }
    if (!peaks.length) return null;
    let mx = 0;
    peaks.forEach((p) => (mx = Math.max(mx, nsdf[p])));
    const p = peaks.find((q) => nsdf[q] >= 0.9 * mx);
    const a = nsdf[p - 1], b = nsdf[p], c = nsdf[p + 1], d = a - 2 * b + c;
    const sh = d !== 0 ? (0.5 * (a - c)) / d : 0;
    return { f: rate / (p + sh), clarity: nsdf[p] };
  }
  // 音高偵測改用共用核心（同一套 McLeod 演算法）
  function sgPitch(x, sr) {
    const p = detectPitch(x, sr, { minFreq: 70, maxFreq: 1100 });
    return p && { f: p.freq, clarity: p.clarity };
  }
  const sgMidi = (f) => 69 + 12 * Math.log2(f / 440);
  const sgMedian = (arr) => { const s = arr.slice().sort((a, b) => a - b); const k = s.length >> 1; return s.length % 2 ? s[k] : (s[k - 1] + s[k]) / 2; };

  // ---- 轉換：取樣序列 → 音符事件 ----
  // frames: [{t, midi|null}]（t：相對於第 1 小節開頭的秒數，固定間隔 SG_HOP）
  // 切音：以「滯後 + 音量起伏」取代逐格四捨五入，長音顫動不會被切碎，同音重複靠音量下凹分開
  function sgSegment(frames, stab) {
    stab = Math.max(1, Math.min(5, stab || 3));
    const n = frames.length;
    const sm = frames.map((f, i) => {
      if (f.midi == null) return null;
      const w = [];
      for (let k = i - 3; k <= i + 3; k++) if (k >= 0 && k < n && frames[k].midi != null) w.push(frames[k].midi);
      return sgMedian(w);
    });
    const sr = frames.map((f, i) => { let a = 0, c = 0; for (let k = i - 2; k <= i + 2; k++) if (k >= 0 && k < n) { a += frames[k].rms || 0; c++; } return a / c; });
    const th = 0.55 + 0.1 * stab;                 // 偏離目前音多少半音才算換音
    const minF = Math.round(2 + 1.5 * stab);      // 新音至少維持幾格（每格 20 ms）
    const gapMax = 6 + 2 * stab;                  // 音高偵測不到多久才算休止
    const dip = Math.max(0.3, Math.min(0.75, 0.55 - 0.07 * (stab - 3))); // 音量掉到最大值的幾成算「斷開」
    const out = [];
    const close = (c, e) => { if (e > c.s) out.push({ s: c.s, e, midi: sgMedian(c.vals) }); };
    let cur = null, pend = [], gap = 0;
    const mk = (s, vals, r) => ({ s, vals, rmsMax: r, low: 0 });
    for (let i = 0; i < n; i++) {
      const m = sm[i];
      if (m == null) {
        if (cur && ++gap > gapMax) { close(cur, i - gap + 1 - cur.low); cur = null; pend = []; gap = 0; }
        continue;
      }
      gap = 0;
      if (!cur) { cur = mk(i, [m], sr[i]); continue; }
      const c = sgMedian(cur.vals.slice(-20));
      if (Math.abs(m - c) > th) {
        pend.push(i);
        if (pend.length >= minF) {
          const pv = pend.map((k) => sm[k]), pm = sgMedian(pv);
          if (pv.every((v) => Math.abs(v - pm) <= th)) {
            close(cur, pend[0]);
            cur = mk(pend[0], pv, Math.max(...pend.map((k) => sr[k])));
            pend = [];
          } else pend.shift();
        }
        continue;
      }
      pend = [];
      if (sr[i] > cur.rmsMax) cur.rmsMax = sr[i];
      if (sr[i] < cur.rmsMax * dip) cur.low++;
      else if (cur.low >= 3) {
        if (sr[i] > cur.rmsMax * Math.min(0.9, dip + 0.25)) { close(cur, i - cur.low); cur = mk(i, [m], sr[i]); continue; }
      } else cur.low = 0;
      cur.vals.push(m);
    }
    if (cur) close(cur, n - gap - cur.low);
    // 過短的碎音：併入前一個音（間隔很小時），否則丟掉
    const res = [];
    out.forEach((o) => {
      if (o.e - o.s < Math.max(3, minF - 2)) { const p = res[res.length - 1]; if (p && o.s - p.e <= 3) p.e = o.e; return; }
      res.push(o);
    });
    // 起音往前補：音高尚未穩定的子音／起音段（音量已上來、音高偵測不到）算進這個音，才不會吃掉開頭
    res.forEach((r, ix) => {
      let pk = 0;
      for (let k = r.s; k < Math.min(r.e, r.s + 10); k++) pk = Math.max(pk, sr[k]);
      const floor = ix ? res[ix - 1].e : 0;
      let k = r.s;
      while (k - 1 >= floor && k > r.s - 10 && sm[k - 1] == null && frames[k - 1].rms > Math.max(0.012, 0.25 * pk)) k--;
      r.s = k;
    });
    return res.map((r) => ({ start: frames[r.s].t, end: frames[Math.min(n, r.e) - 1].t + SG_HOP, midi: r.midi }));
  }

  const sgScalePcs = (fifths) => { const tonic = (((fifths * 7) % 12) + 12) % 12; return new Set([0, 2, 4, 5, 7, 9, 11].map((d) => (d + tonic) % 12)); };

  function sgBuild(frames, cfg) {
    const notes = sgSegment(frames, cfg.stab);
    if (!notes.length) throw new Error("沒有偵測到歌聲：請靠近麥克風、環境安靜，音量大一點再試一次");
    // 整體音準偏移校正（中位數）
    const off = cfg.tune != null ? cfg.tune : sgMedian(notes.map((n) => n.midi - Math.round(n.midi)));
    notes.forEach((n) => (n.midi += cfg.octave - (Math.abs(off) <= 0.45 ? off : 0)));
    // 調性
    let fifths, minor = false;
    if (cfg.key === "auto") {
      const pcs = new Array(12).fill(0);
      notes.forEach((n) => (pcs[((Math.round(n.midi) % 12) + 12) % 12] += n.end - n.start));
      const k = estimateKey(pcs);
      fifths = k.sf; minor = k.minor;
    } else { fifths = parseInt(cfg.key); minor = cfg.key.endsWith("m"); }
    // 吸附到調內音
    const scale = sgScalePcs(fifths);
    notes.forEach((n) => {
      let r = Math.round(n.midi);
      if (cfg.snap && !scale.has(((r % 12) + 12) % 12)) {
        let best = r, bd = 99;
        for (let c = r - 2; c <= r + 2; c++) if (scale.has(((c % 12) + 12) % 12) && Math.abs(c - n.midi) < bd) { bd = Math.abs(c - n.midi); best = c; }
        r = best;
      }
      n.p = r;
    });
    // 拍子量化（單位：十六分音符）
    const u16 = 60 / cfg.bpm / 4, minU = cfg.minUnit;
    const events = [];
    let cur = 0;
    notes.forEach((n) => {
      let s = Math.round(n.start / u16 / minU) * minU, e = Math.round(n.end / u16 / minU) * minU;
      if (e <= 0) return;
      s = Math.max(s, cur, 0);
      if (e <= s) { if ((n.end - n.start) >= 0.6 * minU * u16) e = s + minU; else return; }
      if (s > cur) events.push({ rest: true, units: s - cur });
      const last = events[events.length - 1];
      events.push({ pitch: spellMidi(n.p, fifths), units: e - s });
      cur = e;
    });
    if (!events.length) throw new Error("量化後沒有音符，試試較短的最短音符或較慢的速度");
    const mean = notes.reduce((a, n) => a + n.p, 0) / notes.length;
    return { events, fifths, minor, clef: mean < 55 ? "bass" : "treble", notes };
  }

  function sgConvert() {
    const err = $("sgErr");
    err.textContent = "";
    if (!sgLast) { err.textContent = "還沒有錄音"; return; }
    try {
      const cfg = sgCfg();
      // 以固定間隔重取樣
      const raw = sgLast.samples, t0 = sgLast.t0 + cfg.lat / 1000;
      const frames = [];
      let k = 0;
      const tEnd = raw.length ? raw[raw.length - 1].t : 0;
      for (let t = t0 - 0.25; t <= tEnd; t += SG_HOP) { // 往前多取 0.25 秒，搶拍的第一個音才不會被切掉
        while (k + 1 < raw.length && Math.abs(raw[k + 1].t - t) <= Math.abs(raw[k].t - t)) k++;
        const s = raw[k];
        const ok = s && Math.abs(s.t - t) < 0.05;
        frames.push({ t: t - t0, midi: ok ? s.midi : null, rms: ok ? s.rms : 0 });
      }
      const r = sgBuild(frames, cfg);
      const xml = buildMusicXml({ title: $("sgTitle").value.trim(), fifths: r.fifths, minor: r.minor, beats: cfg.beats, beatType: cfg.beatType, tempo: cfg.bpm, clef: r.clef, events: r.events });
      loadGenerated(xml, $("sgTitle").value.trim());
      sgDrawResult(frames, r.notes, cfg);
      $("sgInfo").textContent = `已轉成 ${r.events.filter((e) => !e.rest).length} 個音符（${keyName(r.fifths, r.minor)}），結果已載入下方樂譜；不準的話可改設定後按「重新轉換」。`;
    } catch (e) { err.textContent = e.message; }
  }

  function sgCfg() {
    const g = (id, d, lo, hi) => Math.max(lo, Math.min(hi, parseFloat($(id).value) || d));
    return {
      beats: g("sgBeats", 4, 1, 16), beatType: parseInt($("sgBeatType").value) || 4, bpm: g("sgBpm", 80, 30, 240),
      countIn: g("sgCount", 1, 0, 4), minUnit: parseInt($("sgMin").value) || 2, key: $("sgKey").value, snap: $("sgSnap").checked,
      octave: parseInt($("sgOct").value) || 0, stab: g("sgStab", 3, 1, 5), tune: sgCal ? sgCal.tune : null, lat: parseFloat($("sgLat").value) || 0,
    };
  }

  // ---- 畫音高曲線 ----
  function sgCanvasPrep() {
    const cv = $("sgCanvas");
    const w = cv.clientWidth || 600;
    if (cv.width !== w * 2) { cv.width = w * 2; cv.height = 180; }
    const c = cv.getContext("2d");
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.clearRect(0, 0, cv.width, cv.height);
    c.fillStyle = "#1e2d28"; c.fillRect(0, 0, cv.width, cv.height);
    return { c, W: cv.width, H: cv.height };
  }
  function sgDrawResult(frames, notes, cfg) {
    const { c, W, H } = sgCanvasPrep();
    const pts = frames.filter((f) => f.midi != null);
    if (!pts.length) return;
    const lo = Math.min(...pts.map((f) => f.midi)) - 2, hi = Math.max(...pts.map((f) => f.midi)) + 2;
    const T = Math.max(frames[frames.length - 1].t, 1);
    const X = (t) => (t / T) * W, Y = (m) => H - ((m - lo) / (hi - lo)) * H;
    const beat = (60 / cfg.bpm) * (4 / cfg.beatType);
    c.strokeStyle = "#2b3d37"; c.lineWidth = 1;
    for (let b = 0; b * beat < T; b++) { c.beginPath(); c.moveTo(X(b * beat), 0); c.lineTo(X(b * beat), H); c.strokeStyle = b % cfg.beats ? "#24342f" : "#4a5f58"; c.stroke(); }
    c.fillStyle = "rgba(242,166,90,.3)";
    notes.forEach((n) => c.fillRect(X(n.start), Y(n.p) - 5, Math.max(2, X(n.end) - X(n.start)), 10));
    c.strokeStyle = "#eef3ef"; c.lineWidth = 2; c.beginPath();
    let pen = false;
    frames.forEach((f) => { if (f.midi == null) { pen = false; return; } if (!pen) { c.moveTo(X(f.t), Y(f.midi)); pen = true; } else c.lineTo(X(f.t), Y(f.midi)); });
    c.stroke();
  }
  function sgDrawLive(samples, now) {
    const { c, W, H } = sgCanvasPrep();
    const span = 6, t1 = now, t0 = now - span;
    const v = samples.filter((s) => s.t >= t0 && s.midi != null);
    if (!v.length) return;
    const lo = Math.min(...v.map((s) => s.midi)) - 3, hi = Math.max(...v.map((s) => s.midi)) + 3;
    const r = Math.max(hi - lo, 12);
    c.strokeStyle = "#f2a65a"; c.lineWidth = 2; c.beginPath();
    let pen = false, last = -9;
    samples.forEach((s) => {
      if (s.t < t0) return;
      if (s.midi == null || s.t - last > 0.1) pen = false;
      if (s.midi == null) return;
      const x = ((s.t - t0) / span) * W, y = H - ((s.midi - lo) / r) * H;
      if (!pen) { c.moveTo(x, y); pen = true; } else c.lineTo(x, y);
      last = s.t;
    });
    c.stroke();
  }

  // ---- 節拍器與錄音 ----
  const sgClick = (ctx, t, accent) => playClick(ctx, t, accent ? 2 : 1);

  // ---- 校準：預備 4 拍後，一拍一個音唱 C D E F G A B（哆來咪發嗦啦西）----
  // 量三件事：延遲（每個音起音 vs 節拍）、音準偏移（整體偏高或偏低多少）、你唱的「哆」落在哪個音（決定調性）
  const SG_CAL_STEPS = [0, 2, 4, 5, 7, 9, 11], SG_CAL_NAMES = ["C", "D", "E", "F", "G", "A", "B"], SG_CAL_COUNT = 4;
  function sgAnalyzeCal(frames, start, bs) {
    const notes = sgSegment(frames, 3);
    if (notes.length < 7) return { err: `只偵測到 ${notes.length} 個音（需要 7 個）：每個音唱滿一拍，音與音之間稍微斷一下，戴耳機、靠近麥克風再試一次` };
    let best = null;
    for (let a = 0; a + 7 <= notes.length; a++) {
      const w = notes.slice(a, a + 7);
      const base = Math.round(w[0].midi);
      const sc = w.reduce((t, n, k) => t + Math.abs(n.midi - base - SG_CAL_STEPS[k]), 0);
      if (!best || sc < best.sc) best = { sc, w, base };
    }
    if (best.sc > 7 * 0.9) return { err: "唱的音階和 C D E F G A B（哆來咪發嗦啦西）對不上：請照畫面提示，每拍唱一個音，由低往高" };
    const lats = best.w.map((n, k) => (n.start - (start + (SG_CAL_COUNT + k) * bs)) * 1000);
    const lat = Math.round(Math.max(-400, Math.min(400, sgMedian(lats))));
    const tune = sgMedian(best.w.map((n, k) => n.midi - (best.base + SG_CAL_STEPS[k])));
    const tonic = ((best.base % 12) + 12) % 12;
    return { lat, tune: Math.max(-0.45, Math.min(0.45, tune)), tonic, base: best.base };
  }
  const sgFifthsOfTonic = (t) => ((t * 7 + 6) % 12 + 12) % 12 - 6;

  async function sgCalibrate() {
    const err = $("sgErr"), btn = $("sgCal");
    err.textContent = ""; $("sgInfo").textContent = "";
    if (sgRec) return;
    let an;
    try { an = await createMicAnalyser(2048); }
    catch (e) { err.textContent = e.message; return; }
    const ctx = getAudioContext();
    const buf = new Float32Array(an.fftSize);
    const lag = an.fftSize / 2 / ctx.sampleRate + (ctx.baseLatency || 0);
    const bs = 1.0, start = ctx.currentTime + 0.6, total = SG_CAL_COUNT + 7;
    for (let i = 0; i < total; i++) sgClick(ctx, start + i * bs, i === 0 || i === SG_CAL_COUNT);
    btn.disabled = true; $("sgGo").disabled = true;
    $("sgState").textContent = "校準中：戴耳機，預備拍後一拍唱一個音「啦」";
    const raw = [];
    const timer = setInterval(() => {
      if (!btn.isConnected) return; // 已經離開樂譜區
      an.getFloatTimeDomainData(buf);
      let sum = 0; for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
      const rms = Math.sqrt(sum / buf.length);
      let midi = null;
      if (rms > 0.012) { const p = sgPitch(buf, ctx.sampleRate); if (p && p.clarity >= 0.9 && p.f > 70 && p.f < 1100) midi = sgMidi(p.f); }
      const now = ctx.currentTime;
      raw.push({ t: now - lag, midi, rms });
      const k = Math.floor((now - start) / bs);
      if (now < start) { $("sgNote").textContent = "預備"; $("sgSub").textContent = "跟著節拍，預備拍後開始唱"; }
      else if (k < SG_CAL_COUNT) { $("sgNote").textContent = String(SG_CAL_COUNT - k); $("sgSub").textContent = "預備拍"; }
      else if (k < total) { $("sgNote").textContent = SG_CAL_NAMES[k - SG_CAL_COUNT]; $("sgSub").textContent = "唱「啦」，這一拍唱這個音（哆來咪發嗦啦西）"; }
      else { $("sgNote").textContent = "–"; $("sgSub").textContent = ""; }
    }, 16);
    await new Promise((r) => setTimeout(r, (0.6 + total * bs + 0.5) * 1000));
    clearInterval(timer);
    an.disconnect();
    if (!btn.isConnected) return;
    btn.disabled = false; $("sgGo").disabled = false; $("sgState").textContent = "準備好了";
    const frames = [];
    let k = 0;
    for (let t = start - 0.25; t <= raw[raw.length - 1].t; t += SG_HOP) {
      while (k + 1 < raw.length && Math.abs(raw[k + 1].t - t) <= Math.abs(raw[k].t - t)) k++;
      const s = raw[k], ok = s && Math.abs(s.t - t) < 0.05;
      frames.push({ t, midi: ok ? s.midi : null, rms: ok ? s.rms : 0 });
    }
    const r = sgAnalyzeCal(frames, start, bs);
    if (r.err) { err.textContent = r.err; return; }
    const fifths = sgFifthsOfTonic(r.tonic);
    sgCal = { lat: r.lat, tune: r.tune, key: fifths + "M" };
    store.set("sgCal", JSON.stringify(sgCal));
    sgApplyCal();
    const nm = ["C", "C♯", "D", "E♭", "E", "F", "F♯", "G", "A♭", "A", "B♭", "B"][r.tonic];
    $("sgInfo").textContent = `校準完成：延遲 ${r.lat} 毫秒、音準偏${r.tune >= 0 ? "高" : "低"} ${Math.round(Math.abs(r.tune) * 100)} 音分、你唱的「哆」是 ${nm}（調性已設為 ${nm} 大調）。之後錄音自動套用；已有錄音可按「重新轉換」。` +
      (r.tonic !== 0 ? " 注意：你不是唱在 C，簡譜若要數字跟著你唱的音，請把「顯示」的簡譜模式改成首調。" : "");
  }
  let sgCal = null;
  function sgApplyCal() {
    if (!sgCal) return;
    $("sgLat").value = sgCal.lat;
    $("sgKey").value = sgCal.key;
  }

  async function sgStart() {
    const err = $("sgErr");
    err.textContent = ""; $("sgInfo").textContent = "";
    if (sgRec) return;
    const cfg = sgCfg();
    let an;
    try { an = await createMicAnalyser(2048); }
    catch (e) { err.textContent = e.message; return; }
    const ctx = await resumeAudio();
    const beatSec = (60 / cfg.bpm) * (4 / cfg.beatType);
    const start = ctx.currentTime + 0.25;
    const t0 = start + cfg.countIn * cfg.beats * beatSec; // 第 1 小節開頭
    const rec = { ctx, an, cfg, t0, start, beatSec, samples: [], nextBeat: 0, beatTimes: [], timers: [] };
    sgRec = rec;
    const buf = new Float32Array(an.fftSize);
    const lag = an.fftSize / 2 / ctx.sampleRate + (ctx.baseLatency || 0);
    // 節拍器：共用的 look-ahead 排程
    rec.metro = new Metronome({ bpm: 60 / beatSec, beats: cfg.beats, unit: 4, onTick: (e) => { rec.beatTimes.push(e.time); rec.nextBeat++; } });
    rec.metro.start(start);
    // 音高取樣
    rec.timers.push(setInterval(() => {
      const now = ctx.currentTime;
      an.getFloatTimeDomainData(buf);
      let sum = 0;
      for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
      const rms = Math.sqrt(sum / buf.length);
      let midi = null, f = 0, cl = 0;
      if (rms > 0.012) {
        const p = sgPitch(buf, ctx.sampleRate);
        if (p && p.clarity >= 0.9 && p.f > 70 && p.f < 1100) { midi = sgMidi(p.f); f = p.f; cl = p.clarity; }
      }
      rec.samples.push({ t: now - lag, midi, rms });
      sgLive(rec, now, midi, rms, cl);
    }, 16));
    $("sgGo").hidden = true; $("sgStop").hidden = false;
    $("sgState").textContent = cfg.countIn ? "預備…" : "開始唱！";
  }

  function sgLive(rec, now, midi, rms, cl) {
    const el = (id) => $(id);
    const rel = now - rec.t0;
    const bi = Math.floor((now - rec.start) / rec.beatSec);
    if (bi >= 0) {
      const inBar = bi % rec.cfg.beats;
      const dots = el("sgDots").children;
      if (dots.length !== rec.cfg.beats) { el("sgDots").innerHTML = ""; for (let i = 0; i < rec.cfg.beats; i++) el("sgDots").appendChild(document.createElement("i")); }
      [...el("sgDots").children].forEach((d, i) => d.classList.toggle("on", i === inBar));
    }
    el("sgState").textContent = rel < 0 ? `預備… ${Math.ceil(-rel / rec.beatSec)}` : `錄音中 ${rel.toFixed(1)} 秒`;
    if (midi != null) {
      const r = Math.round(midi);
      el("sgNote").textContent = midiNoteName(r);
      const cents = Math.round((midi - r) * 100);
      el("sgSub").textContent = `簡譜 ${SG_JP[((r % 12) + 12) % 12]}　${cents > 0 ? "+" : ""}${cents} 音分`;
    } else { el("sgNote").textContent = "–"; el("sgSub").textContent = rms > 0.012 ? "音高不清楚" : "沒有聲音"; }
    el("sgLevel").style.width = Math.min(100, rms * 600) + "%";
    sgDrawLive(rec.samples, now - rec.cfg.lat / 1000);
  }

  function sgStop() {
    const rec = sgRec;
    if (!rec) return;
    sgRec = null;
    rec.timers.forEach(clearInterval);
    rec.metro.stop();
    rec.an.disconnect(); // 麥克風本身留著，網站其他地方可以繼續用
    $("sgGo").hidden = false; $("sgStop").hidden = true;
    [...$("sgDots").children].forEach((d) => d.classList.remove("on"));
    $("sgState").textContent = "轉換中…";
    sgLast = { samples: rec.samples, t0: rec.t0 };
    setTimeout(() => { sgConvert(); $("sgState").textContent = "完成"; $("sgAgain").disabled = false; }, 30);
  }

  (function sgInit() {
    // 調號選單：自動 + 大調 + 小調
    const names = { "-7": "C♭", "-6": "G♭", "-5": "D♭", "-4": "A♭", "-3": "E♭", "-2": "B♭", "-1": "F", 0: "C", 1: "G", 2: "D", 3: "A", 4: "E", 5: "B", 6: "F♯", 7: "C♯" };
    const mn = { "-7": "A♭", "-6": "E♭", "-5": "B♭", "-4": "F", "-3": "C", "-2": "G", "-1": "D", 0: "A", 1: "E", 2: "B", 3: "F♯", 4: "C♯", 5: "G♯", 6: "D♯", 7: "A♯" };
    const sel = $("sgKey");
    const add = (v, t) => { const o = document.createElement("option"); o.value = v; o.textContent = t; sel.appendChild(o); };
    add("auto", "自動偵測");
    for (let f = -7; f <= 7; f++) add(f + "M", `${names[f]} 大調`);
    for (let f = -7; f <= 7; f++) add(f + "m", `${mn[f]} 小調`);
    $("sgGo").addEventListener("click", sgStart);
    $("sgStop").addEventListener("click", sgStop);
    $("sgAgain").addEventListener("click", sgConvert);
    $("sgCal").addEventListener("click", sgCalibrate);
    $("sgClick").addEventListener("click", async () => {
      const ctx = await resumeAudio();
      const cfg = sgCfg(), bs = (60 / cfg.bpm) * (4 / cfg.beatType), t = ctx.currentTime + 0.1;
      for (let i = 0; i < cfg.beats * 2; i++) sgClick(ctx, t + i * bs, i % cfg.beats === 0);
    });
    try { sgCal = JSON.parse(store.get("sgCal") || "null"); sgApplyCal(); } catch (e) {}
  })();

  onDispose(() => {
    if (!sgRec) return;
    sgRec.timers.forEach(clearInterval);
    sgRec.metro.stop();
    sgRec.an.disconnect();
    sgRec = null;
  });

  // ---------- 我的樂譜庫（讀你電腦裡的資料夾；網站本身不放任何樂譜，也不上傳） ----------
  (function initLibrary() {
    const list = $("libList"), q = $("libSearch");
    const EXT = /\.(musicxml|xml|mxl|mid|midi)$/i;
    let items = [];
    function draw() {
      const k = q.value.trim().toLowerCase();
      const show = items.filter((it) => !k || (it.title + " " + it.folder).toLowerCase().includes(k));
      list.innerHTML = "";
      if (!items.length) { list.innerHTML = '<div class="hint">還沒有選資料夾。</div>'; return; }
      if (!show.length) { list.innerHTML = '<div class="hint">找不到符合的樂譜。</div>'; return; }
      let lastFolder = null;
      show.forEach((it) => {
        if (it.folder !== lastFolder) {
          lastFolder = it.folder;
          if (lastFolder) { const h = document.createElement("div"); h.className = "lib-folder"; h.textContent = "📁 " + lastFolder; list.appendChild(h); }
        }
        const b = document.createElement("button");
        b.type = "button"; b.className = "alt lib-item";
        b.textContent = it.title;
        b.title = it.path;
        b.addEventListener("click", async () => {
          $("libErr").textContent = "";
          try {
            await openAnyFile(it.file);
            if (window.innerWidth < 800) { $("libPanel").hidden = true; document.querySelector('[data-open="libPanel"]')?.classList.remove("on"); }
          } catch (e) { $("libErr").textContent = "開啟失敗：" + e.message; }
        });
        list.appendChild(b);
      });
    }
    $("libDir").addEventListener("change", (ev) => {
      const files = [...ev.target.files].filter((f) => EXT.test(f.name));
      items = files.map((f) => {
        const path = f.webkitRelativePath || f.name;
        const parts = path.split("/");
        parts.shift(); // 第一層是選的資料夾本身
        const folder = parts.slice(0, -1).join(" / ");
        return { file: f, path, folder, title: f.name.replace(EXT, "") };
      }).sort((a, b) => (a.folder + "/" + a.title).localeCompare(b.folder + "/" + b.title, "zh-Hant"));
      $("libCount").textContent = items.length ? "共 " + items.length + " 首" : "";
      $("libErr").textContent = files.length ? "" : "這個資料夾裡沒有 MusicXML 或 MIDI 檔。";
      ev.target.value = "";
      draw();
    });
    q.addEventListener("input", draw);
    draw();
  })();

  // =====================================================================
  //  MIDI 鍵盤輸入（Web MIDI）：逐音輸入／跟節拍器即時錄音 → 寫進「線上編寫」的簡譜文字
  // =====================================================================
  (function initMidiIn() {
    const NAMES = ["C", "C♯", "D", "E♭", "E", "F", "F♯", "G", "A♭", "A", "B♭", "B"];
    const SCALE = { 0: 1, 2: 2, 4: 3, 5: 4, 7: 5, 9: 6, 11: 7 };
    const VALID = new Set([1, 2, 3, 4, 6, 8, 12, 16]);
    const mi = { access: null, ctx: null, dur: 4, last: null, held: new Map(), voices: new Map(), rec: null };
    const ed = $("edText");

    // ---- 音高 → 簡譜記號（依「調號」「音高對應」設定，和 parseJianpuText 互為反函數）----
    function jpPitch(midi) {
      const fifths = parseInt($("edKey").value) || 0, mode = $("edMode").value;
      const [ts, ta] = mode === "fixed" ? ["C", 0] : TONIC_MAJOR_STEP[String(fifths)];
      const T = 60 + STEP_SEMI[STEP_IDX[ts]] + ta;
      const rel = midi - T, oct = Math.floor(rel / 12), r = ((rel % 12) + 12) % 12;
      let s;
      if (SCALE[r]) s = String(SCALE[r]);
      else if (fifths < 0 || (fifths === 0 && (r === 3 || r === 10))) s = "b" + SCALE[r + 1]; // C 調慣例：♭3、♭7，其餘用升記號
      else s = "#" + SCALE[r - 1];
      return s + (oct > 0 ? "'".repeat(oct) : ",".repeat(-oct));
    }
    // 音值（十六分為單位）→ 簡譜記號；不能單獨記譜的長度用連結線拆開（休止符不加連結線）
    function jpDur(base, units, rest) {
      const one = (u) => ({ 16: " - - -", 12: " - -", 8: " -", 6: ".", 4: "", 3: "_.", 2: "_", 1: "__" }[u]);
      const parts = [];
      let left = units;
      if (left >= 4) { const big = left - (left % 4); parts.push(base + (big === 4 ? "" : " -".repeat(big / 4 - 1))); left -= big; }
      if (left) parts.push(base + one(left));
      return parts.join(rest ? " " : " ~ ");
    }
    const measUnits = () => Math.round(((parseInt($("edBeats").value) || 4) * 16) / (parseInt($("edBeatType").value) || 4));
    function usedUnits(text) {
      try { return parseJianpuText(text, parseInt($("edKey").value) || 0, $("edMode").value).events.reduce((s, e) => s + e.units, 0); }
      catch (e) { return 0; }
    }
    function changed() { ed.dispatchEvent(new Event("input")); }
    function append(tok) {
      let t = ed.value.replace(/\s+$/, "");
      t = (t ? t + " " : "") + tok;
      const u = usedUnits(t);
      if (u && u % measUnits() === 0) t += " |";
      ed.value = t;
      ed.scrollTop = ed.scrollHeight;
      changed();
    }
    function curUnits() {
      let u = mi.dur;
      if ($("miDot").checked) u = u * 1.5;
      return VALID.has(u) ? u : mi.dur;
    }

    // ---- 按鍵發聲 ----
    function audio() {
      if (!mi.ctx) mi.ctx = getAudioContext();
      if (mi.ctx.state === "suspended") mi.ctx.resume();
      return mi.ctx;
    }
    function soundOn(midi, vel) {
      if (!$("miEcho").checked) return;
      const ctx = audio(), t = ctx.currentTime, f = 440 * Math.pow(2, (midi - 69) / 12);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(0.25 * (0.4 + vel / 127), t + 0.01);
      g.gain.exponentialRampToValueAtTime(0.08, t + 0.4);
      g.connect(ctx.destination);
      const os = [["triangle", f, 1], ["sine", f * 2, 0.2]].map(([type, fr, v]) => {
        const o = ctx.createOscillator(), gg = ctx.createGain();
        o.type = type; o.frequency.value = fr; gg.gain.value = v;
        o.connect(gg); gg.connect(g); o.start(t); return o;
      });
      soundOff(midi);
      mi.voices.set(midi, { g, os });
    }
    function soundOff(midi) {
      const v = mi.voices.get(midi);
      if (!v) return;
      const t = mi.ctx.currentTime;
      v.g.gain.cancelScheduledValues(t);
      v.g.gain.setValueAtTime(v.g.gain.value, t);
      v.g.gain.exponentialRampToValueAtTime(0.0005, t + 0.15);
      v.os.forEach((o) => o.stop(t + 0.2));
      mi.voices.delete(midi);
    }

    // ---- MIDI 訊息 ----
    function onMsg(e) {
      const [s, d1, d2] = e.data, cmd = s & 0xf0;
      const now = performance.now();
      if (cmd === 0x90 && d2 > 0) noteOn(d1, d2, now);
      else if (cmd === 0x80 || (cmd === 0x90 && d2 === 0)) noteOff(d1, now);
    }
    function noteOn(midi, vel, now) {
      soundOn(midi, vel);
      mi.held.set(midi, now);
      $("miNow").textContent = `${NAMES[midi % 12]}${Math.floor(midi / 12) - 1}　簡譜 ${jpPitch(midi)}`;
      if (mi.rec) { if (mi.rec.running) mi.rec.notes.push({ midi, on: now, off: null }); return; }
      // 逐音輸入：同時按下（和弦）只留最高音
      const l = mi.last;
      if (l && now - l.time < 60) {
        if (midi <= l.midi) return;
        ed.value = ed.value.slice(0, l.pos);
      }
      const pos = ed.value.replace(/\s+$/, "").length;
      append(jpDur(jpPitch(midi), curUnits(), false));
      mi.last = { time: now, midi, pos };
    }
    function noteOff(midi, now) {
      soundOff(midi);
      mi.held.delete(midi);
      if (mi.rec && mi.rec.running) {
        for (let i = mi.rec.notes.length - 1; i >= 0; i--) {
          const n = mi.rec.notes[i];
          if (n.midi === midi && n.off === null) { n.off = now; break; }
        }
      }
    }

    async function connect() {
      const stEl = $("miStatus");
      if (!navigator.requestMIDIAccess) {
        stEl.textContent = "這個瀏覽器不支援 MIDI（iPhone／iPad 的 Safari 都不行），請改用電腦或 Android 的 Chrome／Edge。";
        stEl.className = "err"; return;
      }
      try {
        mi.access = mi.access || (await navigator.requestMIDIAccess());
      } catch (e) {
        stEl.textContent = "瀏覽器沒有允許使用 MIDI：" + e.message; stEl.className = "err"; return;
      }
      const hook = () => {
        const ins = [...mi.access.inputs.values()];
        ins.forEach((i) => { i.onmidimessage = onMsg; });
        stEl.className = "hint";
        stEl.textContent = ins.length ? "已連接：" + ins.map((i) => i.name).join("、") : "沒有偵測到 MIDI 鍵盤，請插上 USB 線（或開啟藍牙 MIDI）再按一次。";
        $("miConnect").textContent = ins.length ? "🎹 重新偵測" : "🎹 連接 MIDI 鍵盤";
      };
      mi.access.onstatechange = hook;
      hook();
      audio();
    }

    // ---- 即時錄音：預備一小節 → 跟節拍器彈 → 停止後量化成簡譜 ----
    function recStart() {
      if (!mi.access) { connect(); }
      const ctx = audio();
      const bpm = parseInt($("edTempo").value) || 90;
      const beats = parseInt($("edBeats").value) || 4, bt = parseInt($("edBeatType").value) || 4;
      const beatSec = (60 / bpm) * (4 / bt);
      const t0a = ctx.currentTime + 0.15, t0p = performance.now() + 150;
      const startP = t0p + beats * beatSec * 1000; // 預備拍結束＝第 1 小節開始
      const rec = { notes: [], running: false, beatSec, beats, startP, timer: 0, next: 0, t0a };
      mi.rec = rec;
      const sched = () => {
        while (t0a + rec.next * beatSec < ctx.currentTime + 0.2) {
          sgClick(ctx, t0a + rec.next * beatSec, rec.next % beats === 0);
          rec.next++;
        }
        const el = (performance.now() - t0p) / 1000 / beatSec;
        if (el < beats) $("miRecState").textContent = `預備… ${beats - Math.floor(el)}`;
        else {
          rec.running = true;
          const b = Math.floor(el - beats);
          $("miRecState").textContent = `● 錄音中　第 ${Math.floor(b / beats) + 1} 小節 第 ${(b % beats) + 1} 拍`;
        }
      };
      rec.timer = setInterval(sched, 25); sched();
      $("miRec").hidden = true; $("miStop").hidden = false;
    }
    function recStop() {
      const rec = mi.rec;
      if (!rec) return;
      clearInterval(rec.timer);
      mi.rec = null;
      $("miRec").hidden = false; $("miStop").hidden = true;
      const endP = performance.now();
      const grid = parseInt($("miGrid").value) || 2; // 十六分為單位
      const unitMs = rec.beatSec * 1000 / (16 / (parseInt($("edBeatType").value) || 4)); // 一個十六分的毫秒
      const q = (ms) => Math.round((ms - rec.startP) / unitMs / grid) * grid;
      // 和弦（同時按下）只留最高音；之後當作單旋律
      const ns = rec.notes.filter((n) => n.on > rec.startP - unitMs * grid).sort((a, b) => a.on - b.on);
      const mono = [];
      ns.forEach((n) => {
        const p = mono[mono.length - 1];
        if (p && n.on - p.on < 60) { if (n.midi > p.midi) { p.midi = n.midi; p.off = n.off; } return; }
        mono.push({ ...n });
      });
      if (!mono.length) { $("miRecState").textContent = "沒有錄到任何音"; return; }
      const notes = mono.map((n) => ({ midi: n.midi, s: Math.max(0, q(n.on)), e: q(n.off === null ? endP : n.off) }));
      for (let i = 0; i < notes.length; i++) {
        const n = notes[i], nx = notes[i + 1];
        if (n.e <= n.s) n.e = n.s + grid;
        if (nx && nx.s <= n.s) nx.s = n.s + grid;
        if (nx && n.e > nx.s) n.e = nx.s;
        if (n.e <= n.s) n.e = n.s + grid;
      }
      const M = measUnits();
      const shift = Math.floor(notes[0].s / M) * M; // 前面整小節的空白不要
      const toks = [];
      let pos = shift;
      const bar = () => { if ((pos - shift) % M === 0 && toks.length && toks[toks.length - 1] !== "|") toks.push("|"); };
      notes.forEach((n) => {
        if (n.s > pos) { toks.push(jpDur("0", n.s - pos, true)); pos = n.s; bar(); }
        toks.push(jpDur(jpPitch(n.midi), n.e - n.s, false));
        pos = n.e; bar();
      });
      // 把錄到的內容補滿最後一小節
      const tail = (M - ((pos - shift) % M)) % M;
      if (tail) { toks.push(jpDur("0", tail, true)); toks.push("|"); }
      let t = ed.value.replace(/\s+$/, "");
      const before = usedUnits(t);
      if (t && before % M) { t += " " + jpDur("0", M - (before % M), true); } // 先把原本沒寫滿的小節補休止
      ed.value = (t ? t + " |\n" : "") + toks.join(" ");
      changed();
      $("miRecState").textContent = `轉好了：${notes.length} 個音。可以直接在文字框修改。`;
    }

    // ---- 介面 ----
    document.querySelectorAll("#miDurs button").forEach((b) => b.addEventListener("click", () => {
      mi.dur = parseInt(b.dataset.u);
      document.querySelectorAll("#miDurs button").forEach((x) => x.classList.toggle("on", x === b));
    }));
    $("miConnect").addEventListener("click", connect);
    $("miRest").addEventListener("click", () => { mi.last = null; append(jpDur("0", curUnits(), true)); });
    $("miTie").addEventListener("click", () => { mi.last = null; append("~"); });
    $("miBack").addEventListener("click", () => {
      mi.last = null;
      const toks = ed.value.trim().split(/\s+/).filter(Boolean);
      while (toks.length && toks[toks.length - 1] === "|") toks.pop();
      // 一個音可能帶著延長線 -，一起刪
      while (toks.length && toks[toks.length - 1] === "-") toks.pop();
      toks.pop();
      while (toks.length && (toks[toks.length - 1] === "~" || toks[toks.length - 1] === "|")) toks.pop();
      ed.value = toks.join(" ");
      changed();
    });
    $("miRec").addEventListener("click", recStart);
    onDispose(() => {
      if (mi.rec) clearInterval(mi.rec.timer);
      mi.rec = null;
      [...mi.voices.keys()].forEach(soundOff);
      if (mi.access) { mi.access.onstatechange = null; [...mi.access.inputs.values()].forEach((i) => (i.onmidimessage = null)); }
    });
    $("miStop").addEventListener("click", recStop);
  })();

  // =====================================================================
  //  移調：以半音為單位移動整首曲子（調號一起換，音名依新調號拼寫）
  //  做法：在 MusicXML 文件層面改 <key><fifths> 與每個 <pitch>，再交給 parseScore
  // =====================================================================
  const tpFifths = (f, s) => { let v = (((f + 7 * s) % 12) + 12) % 12; if (v > 6) v -= 12; return v; }; // 結果 -5..+6
  function tpPitch(p, s, fOld, fNew) {
    const oldT = TONIC_MAJOR_STEP[String(fOld)], newT = TONIC_MAJOR_STEP[String(fNew)];
    const dia = (((STEP_IDX[newT[0]] - STEP_IDX[oldT[0]]) % 7) + 7) % 7;
    // 找出和半音數最接近、且與調號主音字母差一致的音級移動量
    let d = dia, best = Infinity;
    for (let k = -3; k <= 3; k++) {
      const c = dia + 7 * k, err = Math.abs((c * 12) / 7 - s);
      if (err < best) { best = err; d = c; }
    }
    const midi = 12 * (p.octave + 1) + STEP_SEMI[STEP_IDX[p.step]] + p.alter + s;
    const abs = p.octave * 7 + STEP_IDX[p.step] + d;
    const step = STEPS[((abs % 7) + 7) % 7], octave = Math.floor(abs / 7);
    let alter = midi - (12 * (octave + 1) + STEP_SEMI[STEP_IDX[step]]);
    if (Math.abs(alter) > 2) { // 保險：改用最簡單的拼法
      const pc = ((midi % 12) + 12) % 12, names = ["C", 0, "C", 1, "D", 0, "E", -1, "E", 0, "F", 0, "F", 1, "G", 0, "A", -1, "A", 0, "B", -1, "B", 0];
      return { step: names[pc * 2], alter: names[pc * 2 + 1], octave: Math.floor((midi - names[pc * 2 + 1]) / 12) - 1 };
    }
    return { step, alter, octave };
  }
  function transposeXml(text, s) {
    if (!s) return text;
    const doc = new DOMParser().parseFromString(text, "application/xml");
    if (doc.querySelector("parsererror")) return text;
    doc.querySelectorAll("part").forEach((part) => {
      let fOld = 0, fNew = tpFifths(0, s);
      part.querySelectorAll("measure").forEach((m) => {
        for (const el of m.querySelectorAll("attributes key fifths, note")) {
          if (el.tagName === "fifths") {
            fOld = parseInt(el.textContent) || 0; fNew = tpFifths(fOld, s);
            el.textContent = String(fNew);
            continue;
          }
          const pe = el.querySelector("pitch");
          if (!pe) continue;
          const g = (q) => pe.querySelector(q);
          const p = { step: g("step").textContent.trim(), alter: g("alter") ? Math.round(parseFloat(g("alter").textContent)) : 0, octave: parseInt(g("octave").textContent) };
          const n = tpPitch(p, s, fOld, fNew);
          g("step").textContent = n.step; g("octave").textContent = String(n.octave);
          let a = g("alter");
          if (n.alter) { if (!a) { a = doc.createElement("alter"); pe.insertBefore(a, g("octave")); } a.textContent = String(n.alter); }
          else if (a) a.remove();
          const acc = el.querySelector("accidental"); // 原本的臨時記號已不適用，交給顯示端重算
          if (acc) acc.remove();
        }
      });
    });
    return new XMLSerializer().serializeToString(doc);
  }


  // ---------- UI ----------
  function applyInfoToFields() {
    const { info } = parsed;
    if (!$("title").dataset.touched) $("title").value = info.title;
    if (!$("composer").dataset.touched) $("composer").value = info.composer.trim();
  }

  let origText = null, origInfo = null;
  const tpVal = () => Math.max(-24, Math.min(24, parseInt($("tpSemi").value) || 0));
  function showMeta() {
    const tp = tpVal();
    const k = keyName(parsed.info.fifths, parsed.info.minor);
    const kk = tp && origInfo ? `${keyName(origInfo.fifths, origInfo.minor)} → ${k}（${tp > 0 ? "+" : ""}${tp}）` : k;
    $("meta").textContent = `共 ${parsed.measures.length} 小節　${parsed.info.beats}/${parsed.info.beatType}　${kk}` + (parsed.info.tempo ? `　♩=${parsed.info.tempo}` : "");
    $("tpShow").textContent = tp ? `${tp > 0 ? "升" : "降"} ${Math.abs(tp)} 個半音` : "原調";
  }
  async function loadText(text, fromSample) {
    try {
      origInfo = parseScore(text).info;
      origText = text;
      parsed = parseScore(transposeXml(text, tpVal()));
      $("err").textContent = "";
      $("title").dataset.touched = ""; $("composer").dataset.touched = "";
      applyInfoToFields();
      showMeta();
      render();
    } catch (e) {
      $("err").textContent = "讀取失敗：" + e.message;
    }
  }
  function retranspose() {
    if (!origText) return;
    stopPlay();
    try { parsed = parseScore(transposeXml(origText, tpVal())); showMeta(); render(); }
    catch (e) { $("err").textContent = "移調失敗：" + e.message; }
  }
  const tpSet = (v) => { $("tpSemi").value = Math.max(-24, Math.min(24, v)); $("tpPreset").value = ""; retranspose(); };
  document.querySelectorAll("[data-tp]").forEach((b) => b.addEventListener("click", () => tpSet(tpVal() + parseInt(b.dataset.tp))));
  $("tpReset").addEventListener("click", () => tpSet(0));
  $("tpSemi").addEventListener("change", () => tpSet(tpVal()));
  $("tpPreset").addEventListener("change", () => { const v = $("tpPreset").value; if (v !== "") { $("tpSemi").value = v; retranspose(); } });

  $("file").addEventListener("change", async (ev) => {
    const f = ev.target.files[0];
    if (!f) return;
    try { await openAnyFile(f); } catch (e) { $("err").textContent = "讀取失敗：" + e.message; }
  });
  $("sample").addEventListener("click", () => loadText(sampleXml, true));
  ["kind", "mode", "minorMode", "perRow", "fontSize", "showLyrics", "showTies", "showSlurs", "lyricSize", "lyricText", "showStaff", "sideMargin", "barPad", "rowGap", "jpGap", "lyLine", "title", "composer", "singer", "subtitle"].forEach((id) => {
    $(id).addEventListener("input", (e) => { if (id === "title" || id === "composer") e.target.dataset.touched = "1"; render(); });
    $(id).addEventListener("change", render);
  });
  $("print").addEventListener("click", () => window.print());
  $("play").addEventListener("click", () => (playing ? stopPlay() : startPlay()));
  $("speed").addEventListener("input", () => { $("speedv").textContent = $("speed").value + "%"; });
  $("dlMidi").addEventListener("click", () => { if (parsed) downloadBlob(fileBase() + ".mid", buildMidi(), "audio/midi"); });
  $("dlXmlPlain").addEventListener("click", () => {
    if (!parsed) return;
    downloadBlob(fileBase() + ".musicxml", '<?xml version="1.0" encoding="UTF-8"?>\n' + new XMLSerializer().serializeToString(parsed.doc.documentElement), "application/vnd.recordare.musicxml+xml");
  });
  $("dlXml").addEventListener("click", () => { if (parsed) downloadBlob(fileBase() + "_標註.musicxml", annotatedXml(), "application/vnd.recordare.musicxml+xml"); });

  // drag & drop
  listen(document, "dragover", (e) => e.preventDefault());
  listen(document, "drop", async (e) => {
    e.preventDefault();
    const f = e.dataTransfer.files[0];
    if (f && (/^image\//.test(f.type) || /\.pdf$/i.test(f.name))) {
      $("err").textContent = "目前不支援圖檔辨識，請拖入 MusicXML（.musicxml／.xml／.mxl）或 MIDI 檔。";
      return;
    }
    if (f) { try { await openAnyFile(f); } catch (er) { $("err").textContent = "讀取失敗：" + er.message; } }
  });

  if (sampleXml) loadText(sampleXml, true); else $("sample").style.display = "none";
  onDispose(stopPlay);
  // ---------- 存檔用：取出／還原目前的狀態 ----------
  const STATE_FIELDS = ["title", "composer", "singer", "subtitle", "lyricText", "kind", "mode", "minorMode", "edText", "edTitle", "edKey", "edMinor", "edBeats", "edBeatType", "edTempo", "edClef", "edMode", "speed"];
  function getState() {
    const fields = {};
    STATE_FIELDS.forEach((id) => { const el = $(id); if (el) fields[id] = el.type === "checkbox" ? el.checked : el.value; });
    return { xml: origText, tp: tpVal(), fields, title: $("title").value.trim() || (parsed && parsed.info.title) || "" };
  }
  async function setState(st) {
    stopPlay();
    STATE_FIELDS.forEach((id) => {
      const el = $(id);
      if (!el || !(id in st.fields)) return;
      if (el.type === "checkbox") el.checked = st.fields[id]; else el.value = st.fields[id];
    });
    $("speedv").textContent = $("speed").value + "%";
    $("tpSemi").value = st.tp || 0;
    $("tpPreset").value = "";
    if (st.xml) await loadText(st.xml, false);
    // loadText 會用檔案裡的標題蓋掉，這裡改回存檔時的內容
    ["title", "composer"].forEach((id) => { if (id in st.fields) { $(id).value = st.fields[id]; $(id).dataset.touched = "1"; } });
    if (parsed) render();
  }
  return { openAnyFile, loadText, getState, setState };
}
