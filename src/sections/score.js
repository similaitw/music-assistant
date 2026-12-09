import { placeholder } from "./placeholder.js";

export const title = "樂譜";

export function mount(root) {
  placeholder(root, {
    eyebrow: "樂譜",
    heading: "五線譜與簡譜",
    lede: "會把原本簡譜網站的功能搬進來，音高偵測和節拍器已經抽成共用核心。",
    items: [
      "匯入 MusicXML／.mxl，同時顯示五線譜與簡譜",
      "移調、版面設定、歌詞對齊",
      "播放、MIDI 匯入與匯出",
      "簡譜文字編寫、MIDI 鍵盤輸入",
      "唱歌轉譜（使用共用的音高偵測＋節拍器）",
    ],
  });
}
