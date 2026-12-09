// 尚未完成區域的共用佔位頁
export function placeholder(root, { eyebrow, heading, lede, items }) {
  root.innerHTML = `
    <section class="page-head">
      <p class="eyebrow">${eyebrow}</p>
      <h1>${heading}</h1>
      <p class="lede">${lede}</p>
    </section>
    <article class="card">
      <header class="card-head"><h2>預計功能</h2><span class="tag muted">準備中</span></header>
      <ul class="checklist">${items.map((t) => `<li>${t}</li>`).join("")}</ul>
    </article>
  `;
}
