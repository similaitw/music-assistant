// 節拍器排程：用 AudioContext 時鐘預先排好每一拍（look-ahead），
// 計時器只負責「補排程」，所以就算畫面卡頓，拍子也不會飄。
// 同一套排程之後給唱歌轉譜、錄音的預備拍共用。

import { getAudioContext, resumeAudio } from "./audio.js";

/** 一聲點擊。level: 2 = 小節第一拍、1 = 一般拍、0 = 細分拍 */
export function playClick(ctx, time, level = 1, dest = ctx.destination) {
  const o = ctx.createOscillator();
  const g = ctx.createGain();
  o.frequency.value = level === 2 ? 1568 : level === 1 ? 1046 : 784;
  const peak = level === 2 ? 0.5 : level === 1 ? 0.32 : 0.16;
  g.gain.setValueAtTime(0.0001, time);
  g.gain.exponentialRampToValueAtTime(peak, time + 0.003);
  g.gain.exponentialRampToValueAtTime(0.0001, time + 0.06);
  o.connect(g).connect(dest);
  o.start(time);
  o.stop(time + 0.08);
}

/** 拍號 n/8 時，以附點四分音符為一拍的「複拍子」（6/8、9/8、12/8） */
const isCompound = (beats, unit) => unit === 8 && beats % 3 === 0 && beats > 3;

export class Metronome {
  /**
   * @param {object} o
   * @param {number} [o.bpm=100] 每分鐘拍數（以 unit 音符為一拍）
   * @param {number} [o.beats=4] 拍號分子
   * @param {number} [o.unit=4] 拍號分母（4 或 8）
   * @param {number} [o.subdivision=1] 每拍細分（1、2、3、4）
   * @param {boolean} [o.sound=true] 是否出聲（只要拍點不要聲音時設 false）
   * @param {(e: {time:number, beat:number, sub:number, bar:number, level:number}) => void} [o.onTick]
   *        每個點在「排程時」呼叫，time 是 AudioContext 時間；要同步畫面可用 delayUntil()
   */
  constructor(o = {}) {
    this.bpm = o.bpm ?? 100;
    this.beats = o.beats ?? 4;
    this.unit = o.unit ?? 4;
    this.subdivision = o.subdivision ?? 1;
    this.sound = o.sound ?? true;
    this.accent = o.accent ?? true; // false = 每拍一樣，沒有小節重音
    this.volume = o.volume ?? 0.8; // 0 ~ 1
    this.onTick = o.onTick;
    this.output = null;
    this.lookahead = 0.12; // 預先排多少秒
    this.tickMs = 25; // 多久補排一次
    this.timer = null;
  }

  /** 一個「點」（含細分）的秒數 */
  get tickSec() {
    return 60 / this.bpm / this.subdivision;
  }

  /** 每小節幾個點 */
  get ticksPerBar() {
    return this.beats * this.subdivision;
  }

  /** 該點是重音、一般拍還是細分拍。複拍子（6/8 等）每三個八分音符一個次重音。 */
  levelOf(index) {
    const inBar = index % this.ticksPerBar;
    if (inBar % this.subdivision !== 0) return 0;
    if (!this.accent) return 1;
    if (inBar === 0) return 2;
    const beat = inBar / this.subdivision;
    if (isCompound(this.beats, this.unit)) return beat % 3 === 0 ? 1 : 0;
    return 1;
  }

  /**
   * 開始。startAt 可指定 AudioContext 時間（預設約 0.1 秒後）。
   * 回傳第一拍的時間，方便錄音對齊。
   */
  async start(startAt) {
    if (this.timer) this.stop();
    const ctx = await resumeAudio();
    if (!this.output) {
      this.output = ctx.createGain();
      this.output.connect(ctx.destination);
    }
    this.setVolume(this.volume);
    this.index = 0;
    this.startTime = startAt ?? ctx.currentTime + 0.1;
    this.nextTime = this.startTime;
    const pump = () => {
      while (this.nextTime < ctx.currentTime + this.lookahead) {
        const level = this.levelOf(this.index);
        if (this.sound) playClick(ctx, this.nextTime, level, this.output);
        const inBar = this.index % this.ticksPerBar;
        this.onTick?.({
          time: this.nextTime,
          index: this.index,
          bar: Math.floor(this.index / this.ticksPerBar),
          beat: Math.floor(inBar / this.subdivision),
          sub: inBar % this.subdivision,
          level,
        });
        this.index++;
        // 用目前 bpm 推下一拍，所以播放中改速度會立刻生效
        this.nextTime += this.tickSec;
      }
    };
    pump();
    this.timer = setInterval(pump, this.tickMs);
    return this.startTime;
  }

  stop() {
    clearInterval(this.timer);
    this.timer = null;
  }

  /** 音量 0~1（用平方曲線，聽感比較線性） */
  setVolume(v) {
    this.volume = Math.max(0, Math.min(1, v));
    if (this.output) this.output.gain.setTargetAtTime(this.volume ** 2 * 1.5, this.output.context.currentTime, 0.01);
  }

  get running() {
    return !!this.timer;
  }
}

/** 等到 AudioContext 的某個時間點再執行（用來讓畫面跟聲音同步） */
export function delayUntil(time, fn) {
  const ctx = getAudioContext();
  const ms = Math.max(0, (time - ctx.currentTime - (ctx.outputLatency || 0)) * 1000);
  return setTimeout(fn, ms);
}

/**
 * Tap tempo：連續點擊，回傳 { bpm, interval, deviation, stability, count }（點不到兩下回傳 null）。
 * interval 是平均間隔（毫秒），deviation 是間隔的標準差（毫秒），stability 0~100（越高越穩）。
 * 超過 reset 毫秒沒點就重新計算。
 */
export function createTapTempo({ reset = 2000, keep = 8 } = {}) {
  let taps = [];
  return function tap(now = performance.now()) {
    if (taps.length && now - taps[taps.length - 1] > reset) taps = [];
    taps.push(now);
    if (taps.length > keep) taps.shift();
    if (taps.length < 2) return null;
    const gaps = taps.slice(1).map((t, i) => t - taps[i]);
    const interval = gaps.reduce((a, b) => a + b, 0) / gaps.length;
    const deviation = Math.sqrt(gaps.reduce((a, g) => a + (g - interval) ** 2, 0) / gaps.length);
    const cv = deviation / interval;
    return {
      bpm: Math.round(60000 / interval),
      interval: Math.round(interval),
      deviation: Math.round(deviation),
      stability: gaps.length < 2 ? null : Math.round(Math.max(0, 1 - cv * 5) * 100),
      count: taps.length,
    };
  };
}
