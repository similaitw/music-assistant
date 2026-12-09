// 音名、簡譜、頻率換算（純函式，不碰瀏覽器 API）

export const NOTE_NAMES = ["C", "C♯", "D", "D♯", "E", "F", "F♯", "G", "G♯", "A", "A♯", "B"];
export const JIANPU = ["1", "♯1", "2", "♯2", "3", "4", "♯4", "5", "♯5", "6", "♯6", "7"];

/** 頻率 → MIDI 音高（含小數）。a4 是標準音，預設 440 Hz。 */
export const freqToMidi = (f, a4 = 440) => 69 + 12 * Math.log2(f / a4);

/** MIDI 音高 → 頻率 */
export const midiToFreq = (m, a4 = 440) => a4 * 2 ** ((m - 69) / 12);

/** MIDI 音高 → 音名加八度，例如 69 → "A4" */
export function midiToName(m) {
  const r = Math.round(m);
  return NOTE_NAMES[((r % 12) + 12) % 12] + (Math.floor(r / 12) - 1);
}

/** MIDI 音高 → 簡譜數字；tonic 是主音的音級（0 = C 調）。 */
export function midiToJianpu(m, tonic = 0) {
  const r = Math.round(m);
  return JIANPU[(((r - tonic) % 12) + 12) % 12];
}

/** 偏離最近半音多少音分（-50 ~ +50） */
export function centsOff(m) {
  return Math.round((m - Math.round(m)) * 100);
}
