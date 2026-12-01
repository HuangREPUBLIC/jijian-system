"use strict";
// 多个页面共用的小块 HTML：列表页的顶部工具条和分页条、键值格、日期行、进度条、扎信息、
// 裁床单单头、款式缩略图。

/* ---------- 列表页的两件套：顶部工具条 + 分页条 ----------
 * 管理类列表（颜色/尺码/岗位/部门/员工）都长一个样：上面搜索 + 右边「＋ 新增」，
 * 下面列表，底下分页。新增走弹窗，不在页尾摆一长条表单。 */
const LIST_PAGE_SIZE = 20;

// 顶部工具条：左边搜索框（不传 search 就只剩按钮），右边主按钮
function listBarHtml(o) {
  return `<div class="list-bar">
    ${o.search ? `<div class="list-bar-search">${searchbarHtml(o.search.id, o.search.value, o.search.ph, o.search.handler)}</div>` : ""}
    ${o.addLabel ? `<button class="btn mini list-add" onclick="${o.addFn}">＋ ${esc(o.addLabel)}</button>` : ""}
    ${o.resetFn ? `<button class="btn ghost mini" onclick="${o.resetFn}">重置</button>` : ""}
  </div>`;
}

// 当前页那一段；页码越界（比如筛完变短了）就收回有效范围
function pageSlice(list, page, size) {
  const n = size || LIST_PAGE_SIZE;
  const pages = Math.max(1, Math.ceil(list.length / n));
  const p = Math.min(Math.max(1, page || 1), pages);
  return { rows: list.slice((p - 1) * n, p * n), page: p, pages, total: list.length };
}

// 分页条：共 N 条 ‹ 1 2 3 › 前往 __ 页。页数多了只画当前页附近的一截，两头用 … 省略
function pagerHtml(total, page, pages, fn) {
  const btn = (p, label, on, dis) =>
    `<button class="pg-btn${on ? " on" : ""}"${dis ? " disabled" : ""} onclick="${fn}(${p})">${label}</button>`;
  const totalText = `<span class="pager-total">共 <span class="num">${num(total)}</span> 条</span>`;
  if (pages <= 1) return total ? `<div class="pager">${totalText}</div>` : "";
  const start = Math.max(1, Math.min(page - 2, pages - 4));
  const end = Math.min(pages, start + 4);
  const nums = [];
  if (start > 1) {
    nums.push(btn(1, 1, page === 1));
    if (start > 2) nums.push(`<span class="pg-gap">…</span>`);
  }
  for (let p = start; p <= end; p++) nums.push(btn(p, p, p === page));
  if (end < pages) {
    if (end < pages - 1) nums.push(`<span class="pg-gap">…</span>`);
    nums.push(btn(pages, pages, page === pages));
  }
  return `<div class="pager">${totalText}
    ${btn(page - 1, "\u2039", false, page <= 1)}${nums.join("")}${btn(page + 1, "\u203a", false, page >= pages)}
    <span class="pg-go">前往<input class="in pg-input num" type="number" inputmode="numeric" min="1" max="${pages}"
      value="${page}" onchange="${fn}(Number(this.value))" aria-label="跳到第几页">页</span>
  </div>`;
}


// 卡片里的键值格（value 须已转义）与"裁床 → 交货"日期行
const kv = (k, v) => `<span class="sc-cell"><span class="sc-k">${k}：</span><span class="sc-v">${v}</span></span>`;
const datesCell = o => `<span class="sc-cell sc-dates"><span class="sc-k">裁床</span><span class="sc-v">${esc(o.cut_date || "—")}</span>
  <span class="sc-arrow">→</span><span class="sc-k">交货</span><span class="sc-v">${esc(o.ship_date || "—")}</span></span>`;
// 工序进度条那一行
const progRowHtml = (pct, style) => `<div class="cc-prog"${style ? ` style="${style}"` : ""}>
  <span class="cc-prog-t">工序进度</span>
  <div class="pbar"><i style="width:${pct}%"></i></div><span class="cc-pct num">${pct}%</span></div>`;
// 扎的颜色 / 件数 / 尺码
const bundleCells = b => kv("颜色", esc(b.color || "—")) + kv("件数", num(b.qty)) + kv("尺码", esc(b.size || "—"));
// 带款式缩略图的裁床单单头
function orderHeadHtml(o, cells) {
  return `<div class="sc-head">${styleThumbHtml(o.style_id, o.style_image)}
    <div class="sc-info"><div class="sc-title">款号 ${esc(o.style_code || o.style_name || "—")}</div>
      <div class="sc-grid">${cells}</div></div></div>`;
}
// 卡片上的款式缩略图：点开看大图（先用缩略图垫着，原图到了再换上）
function styleThumbHtml(styleId, src, count, cls) {
  return showable(src)
    ? `<img class="${cls || "sc-thumb"}" src="${esc(src)}" alt="款式图" loading="lazy" decoding="async"
        data-count="${Number(count) || 1}" onclick="event.stopPropagation();A.viewStyle('${styleId}',this)">`
    : `<div class="${cls || "sc-thumb"} sc-noimg" aria-hidden="true">${icon("image")}</div>`;
}
