import "./styles.css";
import { onAudioState, releaseMic } from "./core/audio.js";

// 單頁路由：#/practice、#/score、#/studio。
// 不重新整理頁面，所以共用的 AudioContext 和麥克風在切換時會保留。
const routes = {
  "": () => import("./sections/home.js"),
  practice: () => import("./sections/practice.js"),
  score: () => import("./sections/score.js"),
  studio: () => import("./sections/studio.js"),
};

const view = document.getElementById("view");
let current = null; // 目前區域的 { unmount }

async function render() {
  const key = location.hash.replace(/^#\/?/, "").split("/")[0];
  const load = routes[key] ?? routes[""];
  document.querySelectorAll(".tabs a").forEach((a) => {
    a.toggleAttribute("aria-current", a.dataset.route === key);
  });
  current?.unmount?.();
  const mod = await load();
  view.replaceChildren();
  current = mod.mount(view) || null;
  document.title = (mod.title ? mod.title + "｜" : "") + "音樂助手";
  view.focus({ preventScroll: true });
}

window.addEventListener("hashchange", render);
render();

const badge = document.getElementById("micBadge");
onAudioState(({ mic }) => {
  badge.hidden = !mic;
});
badge.addEventListener("click", releaseMic);
