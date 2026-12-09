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
let current = null; // 目前區域的 { unmount, update }
let currentKey = null;

async function render() {
  const [first, ...rest] = location.hash.replace(/^#\/?/, "").split("/");
  const key = first in routes ? first : "";
  const load = routes[key];
  document.querySelectorAll(".tabs a").forEach((a) => {
    a.toggleAttribute("aria-current", a.dataset.route === key);
    if (a.dataset.route === key) a.setAttribute("aria-current", "page");
  });
  // 同一區裡切換子頁（例如 #/practice/tuner）交給該區自己處理，不重新掛載
  if (key === currentKey && current?.update) {
    current.update(rest);
    return;
  }
  current?.unmount?.();
  document.body.dataset.route = key || "home";
  const mod = await load();
  view.replaceChildren();
  currentKey = key;
  current = mod.mount(view, rest) || null;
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
