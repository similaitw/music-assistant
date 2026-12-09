# 專案：音樂助手
給自己練習、記譜、錄音後製用的音樂網站：練習工具（節拍器、調音器＋和弦、頻譜、分貝計）、樂譜（簡譜網站功能）、音訊工作台（多軌剪輯、降噪、EQ、混音、母帶、LUFS）。

## 技術
- Vite + 原生 JS（無框架），單頁應用，hash 路由 `#/practice`、`#/score`、`#/studio`
- 各區在 `src/sections/*.js`，匯出 `mount(root)`，回傳 `{ unmount }`；路由在 `src/main.js` 動態載入
- 共用音訊核心在 `src/core/`：
  - `audio.js`：唯一的 AudioContext 與麥克風串流（授權一次，各區共用），`createMicAnalyser()` 給每個使用者自己的分析器
  - `pitch.js`：McLeod 音高偵測 `detectPitch()`（純函式）＋ `PitchTracker`
  - `metronome.js`：look-ahead 節拍器排程 `Metronome`、`playClick`、`createTapTempo`
  - `notes.js`：音名／簡譜／頻率換算
  - `fft.js`：離線 FFT（音檔分析用）；`chord.js`：chroma＋和弦樣板比對；`levels.js`：dBFS、A 加權、Leq；`synth.js`：示範音
- 練習工具 `src/sections/practice.js` 是外框（子路由 `#/practice/<tool>`），各工具在 `src/sections/practice/`；節拍器物件放在外框，切換工具時繼續響
- 測試：`npm test`（node:test，只測 core 純函式）
- 部署：GitHub main → Vercel 自動部署；分支有預覽網址

## 規則
- 介面文字繁體中文、台灣用語
- 外觀自己設計，不複製 sound-lab、audio-workbench 或其他網站的外觀
- 手機 400px 寬不能橫向捲動
- 私人樂譜庫（jianpu-private 的 scores/）不放進這個 repo
- 離開區域時 unmount 要停掉計時器和分析器，但不要關麥克風（讓其他區繼續用）
- API 金鑰只放 Vercel 環境變數，不進 repo

## 工作方式
- 大改動先列計畫，確認後再動手
- 每完成一件事就 commit，訊息用中文
- 改完截圖檢查電腦版和手機版
- 不 force push main
