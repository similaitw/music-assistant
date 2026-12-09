export const title = "";

const AREAS = [
  {
    href: "#/practice",
    name: "練習工具",
    desc: "節拍器、調音器、和弦辨識、頻譜、分貝計。",
    status: "節拍器與調音器可試用",
  },
  {
    href: "#/score",
    name: "樂譜",
    desc: "MusicXML 轉五線譜與簡譜、移調、播放、MIDI、唱歌或鍵盤輸入。",
    status: "準備中",
  },
  {
    href: "#/studio",
    name: "音訊工作台",
    desc: "多軌剪輯、降噪、EQ、混音、母帶處理與響度（LUFS）。",
    status: "準備中",
  },
];

export function mount(root) {
  root.innerHTML = `
    <section class="hero">
      <p class="eyebrow">練習・記譜・錄音</p>
      <h1>一個網頁，<br />把練習到成品串起來。</h1>
      <p class="lede">所有聲音都在你的瀏覽器裡處理，不會上傳到任何地方。</p>
    </section>
    <div class="grid three">
      ${AREAS.map(
        (a, i) => `
        <a class="card area" href="${a.href}">
          <span class="num">0${i + 1}</span>
          <h2>${a.name}</h2>
          <p>${a.desc}</p>
          <span class="tag ${a.status === "準備中" ? "muted" : ""}">${a.status}</span>
        </a>`,
      ).join("")}
    </div>
  `;
}
