// 共用音訊核心：整個網站只有一個 AudioContext 和一條麥克風串流。
// 網站是單頁應用，切換「練習工具／樂譜／音訊工作台」時不會重新整理，
// 所以麥克風授權一次之後，各區都直接拿同一個來源用。

let ctx = null;
let micStream = null;
let micSource = null;
let micPromise = null;
const listeners = new Set();

/** 取得共用的 AudioContext（第一次呼叫時建立）。 */
export function getAudioContext() {
  if (!ctx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) throw new Error("這個瀏覽器不支援 Web Audio");
    ctx = new AC({ latencyHint: "interactive" });
    ctx.addEventListener("statechange", emit);
  }
  return ctx;
}

/** 瀏覽器規定要在使用者點擊後才能出聲，按鈕事件裡呼叫這個。 */
export async function resumeAudio() {
  const c = getAudioContext();
  if (c.state === "suspended") await c.resume();
  return c;
}

/**
 * 取得麥克風來源節點（MediaStreamAudioSourceNode）。
 * 已經開過就直接回傳同一個，不會再跳出授權視窗。
 * @param {{raw?: boolean}} opts raw=true（預設）關掉回音消除、降噪、自動增益，音高偵測和量測需要原始訊號
 */
export async function getMicSource(opts = {}) {
  if (micSource) return micSource;
  if (micPromise) return micPromise;
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error("這個瀏覽器不支援麥克風（需要 https 網址）");
  }
  const raw = opts.raw !== false;
  micPromise = (async () => {
    try {
      const c = await resumeAudio();
      micStream = await navigator.mediaDevices.getUserMedia({
        audio: raw ? { echoCancellation: false, noiseSuppression: false, autoGainControl: false } : true,
      });
      micSource = c.createMediaStreamSource(micStream);
      micStream.getTracks().forEach((t) => t.addEventListener("ended", releaseMic));
      emit();
      return micSource;
    } catch (e) {
      const denied = e && (e.name === "NotAllowedError" || e.name === "SecurityError");
      throw new Error(denied ? "無法使用麥克風：請在瀏覽器網址列允許麥克風權限" : `無法開啟麥克風：${e.message || e}`);
    } finally {
      micPromise = null;
    }
  })();
  return micPromise;
}

/** 建立接在麥克風後面的分析器（每個使用者各自一個，互不干擾）。 */
export async function createMicAnalyser(fftSize = 2048) {
  const src = await getMicSource();
  const an = getAudioContext().createAnalyser();
  an.fftSize = fftSize;
  an.smoothingTimeConstant = 0;
  src.connect(an);
  return an;
}

/** 關掉麥克風（網址列的錄音圖示會消失）。 */
export function releaseMic() {
  if (micStream) micStream.getTracks().forEach((t) => t.stop());
  if (micSource) micSource.disconnect();
  micStream = null;
  micSource = null;
  emit();
}

export function isMicOn() {
  return !!micSource;
}

/** 訂閱狀態變化（麥克風開關、AudioContext 狀態），回傳取消訂閱函式。 */
export function onAudioState(fn) {
  listeners.add(fn);
  fn(state());
  return () => listeners.delete(fn);
}

function state() {
  return { mic: isMicOn(), context: ctx ? ctx.state : "none" };
}

function emit() {
  const s = state();
  listeners.forEach((fn) => fn(s));
}
