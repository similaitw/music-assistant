// 樂譜區外框：載入 VexFlow、模板與樣式，啟動從簡譜網站搬來的 initScoreApp()
import "./score/score.css";
import template from "./score/template.html?raw";
import sampleXml from "./score/sample.musicxml?raw";
import { Flow } from "vexflow/bravura";
import { initScoreApp } from "./score/app.js";

export const title = "樂譜";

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
  initScoreApp({ Flow, sampleXml, listen, onDispose: (fn) => cleanups.push(fn) });

  return {
    unmount() {
      cleanups.splice(0).forEach((fn) => { try { fn(); } catch (e) { console.error(e); } });
    },
  };
}
