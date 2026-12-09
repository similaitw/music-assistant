// 畫布小工具：依螢幕密度調整解析度，回傳 CSS 像素尺寸
export function fitCanvas(canvas) {
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth, h = canvas.clientHeight;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  const g = canvas.getContext("2d");
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { g, w, h };
}

/** 讀 CSS 變數（畫布配色跟著主題） */
export const cssVar = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

/** requestAnimationFrame 迴圈，回傳停止函式 */
export function loop(fn) {
  let id = requestAnimationFrame(function step(t) {
    fn(t);
    id = requestAnimationFrame(step);
  });
  return () => cancelAnimationFrame(id);
}

/** 錯誤訊息顯示在 el 上 */
export function showError(el, e) {
  el.textContent = e ? e.message || String(e) : "";
}
