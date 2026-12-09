import { placeholder } from "./placeholder.js";

export const title = "音訊工作台";

export function mount(root) {
  placeholder(root, {
    eyebrow: "音訊工作台",
    heading: "多軌剪輯與後製",
    lede: "錄音直接使用共用的麥克風，不用再授權一次。",
    items: [
      "多軌錄音、匯入與剪輯",
      "降噪",
      "等化器（EQ）",
      "混音（音量、聲像）",
      "母帶處理與響度量測（LUFS）",
      "匯出 WAV",
    ],
  });
}
