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
- 樂譜區 `src/sections/score.js` 外框＋`src/sections/score/`：`app.js` 是從 jianpu-private 搬來的 `initScoreApp()`（原本的大函式，DOM id 沿用），`template.html`、`score.css`（全部限定在 `.score-app` 底下，最後一段覆蓋成網站配色；樂譜紙面維持白色）。全域事件一律用傳進去的 `listen()`，需要清理的用 `onDispose()`。VexFlow 用 npm 的 `vexflow@4.2.5`（bravura）。唱歌輸入用共用 pitch／metronome／麥克風；樂譜庫改成讀使用者選的本機資料夾；圖檔辨識（OMR）沒有搬
- 音訊工作台 `src/sections/studio.js`（介面與互動，狀態 `S` 放模組層級，離開再回來還在）＋`src/sections/studio/`：`model.js`（專案資料與剪輯操作，純函式、不可變，`History` 復原／重做）、`engine.js`（`buildGraph` 即時與離線共用；EQ 單獨聽、A/B 旁通用並聯路徑切增益）、`peaks.js` 波形、`demo.js` 合成示範專案、`recorder.js`。核心另有 `denoise.js`（頻譜減法）、`loudness.js`（BS.1770 LUFS／LRA／真峰值）、`wav.js`、`tempo.js`（第一拍、速度）
- 存檔：`src/core/storage.js` 是 IndexedDB（資料庫 `music-assistant`，表 `studio`、`studioBuffers`、`scores`）。工作台 `studio/persist.js` 存專案（音訊另存、沒人用的自動清掉，`autosave` 是自動存檔）、`studio/projectfile.js` 是 `.maproj` 專案檔（標頭＋JSON＋16-bit PCM）；樂譜 `score.js` 用 `app.getState()／setState()` 存到 `scores`；節拍器設定存 localStorage `ma.metronome`。存檔只在該瀏覽器，換電腦靠匯出檔
- 測試：`npm test`（node:test，測 core 純函式與 studio/model.js）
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
