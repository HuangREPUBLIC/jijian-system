"use strict";
// 两张统计表：裁床单统计（勾几张单合出颜色 × 尺码的件数表）、产量统计（一段时间每个款扫了多少）。

/* ---- 进页面前拉数据 ---- */
// 裁床单走服务端分页：厂里裁床单上千张，一次拉全又慢又只能拿回前 50 条。
// 款式只有几十到一百来个，一次拉全在本地分页就够。
LOADERS.cutstat = async () => {
  const cs = state.cs;
  if (cs.mode === "style") {
    if (cs.styles === null) cs.styles = (await api("GET", "/styles")).styles || [];
    return;
  }
  const q = new URLSearchParams({ limit: LIST_PAGE_SIZE, offset: (cs.page - 1) * LIST_PAGE_SIZE });
  const kw = normText(cs.kw);
  if (kw) q.set("kw", kw);
  const o = await api("GET", "/cut-orders?" + q);
  cs.orders = o.list || [];
  cs.orderTotal = o.total || 0;
};
LOADERS.yield = async () => {
  const y = state.yld;
  state.yld.data = await api("GET", `/production/yield?from=${y.from}&to=${y.to}`);
};

/* ---- 页面渲染 ---- */
/* ---------- 裁床管理 › 裁床单统计 ----------
 * 左边勾要统计的裁床单（或款式），右边出报表；电脑端并排，手机端上下排。
 * 报表不合并：一张单（或一个款）一张颜色 × 尺码表。
 * 勾的东西按模式分开记：从「按裁床单」切到「按款式」时，原来勾的单不该跟着算进去。 */
function vCutStat() {
  const cs = state.cs;
  const byStyle = cs.mode === "style";
  const picked = byStyle ? cs.pickedStyles : cs.pickedOrders;
  const bar = `<section class="group"><div class="card">
    <div class="filters">
      <label class="field"><span>${byStyle ? "款号 / 款名" : "款号 / 制单号 / 床次"}</span>
        <input class="in" id="cs-kw" value="${esc(cs.kw)}"
          placeholder="${byStyle ? "请输入款号或款名" : "请输入款号 / 制单号 / 床次"}"
          onchange="A.applyCsKw(this.value)"></label>
      <label class="field"><span>统计方式</span>
        <div class="seg">
          <button class="${byStyle ? "" : "on"}" onclick="A.setCsMode('order')">按裁床单</button>
          <button class="${byStyle ? "on" : ""}" onclick="A.setCsMode('style')">按款式</button>
        </div></label>
      <label class="field"><span class="lab-gap">&nbsp;</span><div class="filter-acts">
        <button class="btn mini" onclick="A.applyCsKw()">搜索</button>
        <button class="btn ghost mini" onclick="A.csClear()">清空</button></div></label>
    </div>
    <div class="btn-row">
      <button class="btn" ${picked.length ? "" : "disabled"} onclick="A.csReport()">生成报表</button>
      <span class="row-sub">已选 ${picked.length}</span>
    </div>
  </div></section>`;

  return bar + `<div class="cs-split">
    <section class="group">
      <div class="group-title">勾选要统计的${byStyle ? "款式" : "裁床单"}</div>
      ${byStyle ? csStylePickHtml(cs) : csOrderPickHtml(cs)}
    </section>
    <section class="group">
      <div class="group-title">统计报表</div>
      ${cs.report ? csReportHtml(cs.report)
      : `<div class="card">${emptyHtml("勾上左边的单，点「生成报表」", "cutting")}</div>`}
    </section>
  </div>`;
}

function csOrderPickHtml(cs) {
  if (cs.orders === null) return skeletonHtml(5);
  if (!cs.orders.length) return `<div class="card">${
    emptyHtml(normText(cs.kw) ? "没有匹配的裁床单" : "还没有裁床单", "cutting")}</div>`;
  const picked = cs.pickedOrders;
  const pages = Math.max(1, Math.ceil(cs.orderTotal / LIST_PAGE_SIZE));
  const COLS = ["", "款式名称", "款号", "床ID", "床次", "扎数", "总数量"];
  return `<div class="card"><div class="tbl-wrap"><table class="tbl">
    <thead><tr>${COLS.map((c) => `<th>${esc(c)}</th>`).join("")}</tr></thead>
    <tbody>${cs.orders.map((o) => `<tr>
      <td><input type="checkbox" class="cs-ck" ${picked.includes(o.id) ? "checked" : ""}
        onchange="A.csPick('${o.id}')" aria-label="勾选这张裁床单"></td>
      <td>${esc(o.style_name || "—")}</td>
      <td>${esc(o.style_code || "—")}</td>
      <td class="num">${esc(String(o.seq || "—"))}</td>
      <td class="num">${esc(String(o.bed_no))}</td>
      <td class="num">${num(o.total_bundles)}</td>
      <td class="num">${num(o.total_qty)}</td>
    </tr>`).join("")}</tbody>
  </table></div></div>
  ${pagerHtml(cs.orderTotal, cs.page, pages, "A.setCsPage")}`;
}

function csStylePickHtml(cs) {
  if (cs.styles === null) return skeletonHtml(5);
  const kw = normText(cs.kw);
  const list = kw ? rankFilter(cs.styles, kw, (s) => [s.code, s.name]) : cs.styles;
  const pg = pageSlice(list, cs.page);
  if (!pg.rows.length) return `<div class="card">${
    emptyHtml(kw ? "没有匹配的款式" : "还没有款式", "styles")}</div>`;
  const picked = cs.pickedStyles;
  return `<div class="card"><div class="tbl-wrap"><table class="tbl">
    <thead><tr><th></th><th>款式名称</th><th>款号</th></tr></thead>
    <tbody>${pg.rows.map((s) => `<tr>
      <td><input type="checkbox" class="cs-ck" ${picked.includes(s.id) ? "checked" : ""}
        onchange="A.csPick('${s.id}')" aria-label="勾选这个款式"></td>
      <td>${esc(s.name || "—")}</td>
      <td>${esc(s.code || "—")}</td>
    </tr>`).join("")}</tbody>
  </table></div></div>
  ${pagerHtml(pg.total, pg.page, pg.pages, "A.setCsPage")}`;
}

// 一张单（或一个款）一张颜色 × 尺码表，不合并
function csReportHtml(r) {
  const groups = (r && r.groups) || [];
  if (!groups.length) return `<div class="card">${emptyHtml("选中的范围里没有裁床单", "cutting")}</div>`;
  return groups.map((g) => `<div class="card cs-rep">
    <div class="cs-rep-head">款号 ${esc(g.styleCode || "—")}${g.styleName ? ` · ${esc(g.styleName)}` : ""}${
    g.bedId ? ` · 床ID ${esc(String(g.bedId))} · 床次 ${esc(String(g.bedNo))}` : ""}</div>
    <div class="tbl-wrap matrix"><table class="tbl mx-tbl">
      <tr><th class="mx-head">颜色 \\ 尺码</th>${g.sizes.map((z) => `<th>${esc(z)}</th>`).join("")}<th>合计</th></tr>
      ${g.colors.map((c) => `<tr><th class="mx-head">${esc(c)}</th>
        ${g.sizes.map((z) => `<td class="num">${num((g.matrix[c] || {})[z] || 0)}</td>`).join("")}
        <td class="num"><b>${num(g.colorTotals[c] || 0)}</b></td></tr>`).join("")}
      <tr><th class="mx-head">尺码合计</th>
        ${g.sizes.map((z) => `<td class="num"><b>${num(g.sizeTotals[z] || 0)}</b></td>`).join("")}
        <td class="num"><b>${num(g.total)}</b></td></tr>
    </table></div>
  </div>`).join("");
}

/* ---------- 生产管理 › 产量统计 ----------
 * 一个款一行，点行首的箭头展开看这个款下面每道工序扫了多少。 */
function vYield() {
  const y = state.yld;
  const head = `<section class="group"><div class="card"><div class="filters">
    <label class="field wide"><span>扫菲时间</span><div class="dr-pair">
      ${dateFieldHtml("y-from", y.from, "A.setYldDate('from',this.value)")}
      <span class="dr-sep">~</span>
      ${dateFieldHtml("y-to", y.to, "A.setYldDate('to',this.value)")}</div></label>
    <label class="field"><span class="lab-gap">&nbsp;</span><div class="filter-acts">
      <button class="btn mini" onclick="A.reloadYld()">搜索</button>
      <button class="btn ghost mini" onclick="A.resetYld()">重置</button></div></label>
  </div></div></section>`;
  const d = y.data;
  if (d === null) return head + skeletonHtml(4);
  if (!d.styles.length) return head + `<section class="group"><div class="card">${
    emptyHtml("这段时间还没有打点记录", "efficiency")}</div></section>`;
  const pg = pageSlice(d.styles, y.page);
  const row = (st, i) => {
    const key = st.styleId || "none";
    const open = y.open === key;
    const main = `<tr>
      <td><button class="yd-ex${open ? " open" : ""}" onclick="A.toggleYld('${key}')"
        aria-expanded="${open}" aria-label="展开工序明细">›</button></td>
      <td class="num">${(pg.page - 1) * LIST_PAGE_SIZE + i + 1}</td>
      <td>${esc(st.styleCode || "—")}</td>
      <td>${esc(st.styleName || (st.styleId ? "—" : "自由打点（未挂款式）"))}</td>
      <td class="num">${num(st.qty)}</td>
      <td class="num">${money(st.amount)}</td>
    </tr>`;
    if (!open) return main;
    return main + st.processes.map((p) => `<tr class="yd-sub">
      <td></td><td></td>
      <td colspan="2">${esc(p.name)}<span class="row-sub"> · ${num(p.records)} 条打点</span></td>
      <td class="num">${num(p.qty)}</td>
      <td class="num">${money(p.amount)}</td>
    </tr>`).join("");
  };
  return head + `<section class="group"><div class="sum-bar">
    <div class="sum-item"><div class="sum-num num">${num(d.total.qty)}</div><div class="sum-label">扫件总数</div></div>
    <div class="sum-item"><div class="sum-num num">${money(d.total.amount)}</div><div class="sum-label">金额合计</div></div>
    <div class="sum-item"><div class="sum-num num">${num(d.styles.length)}</div><div class="sum-label">款式数</div></div>
  </div></section>
  <section class="group">
    <div class="card"><div class="tbl-wrap"><table class="tbl">
      <thead><tr><th></th><th>序号</th><th>款号</th><th>款名</th><th>扫件数量</th><th>扫件金额</th></tr></thead>
      <tbody>${pg.rows.map(row).join("")}</tbody>
    </table></div></div>
    ${pagerHtml(pg.total, pg.page, pg.pages, "A.setYldPage")}
  </section>`;
}

/* ---- 按钮动作（onclick 里的 A.xxx） ---- */
Object.assign(A, {
  // 按裁床单模式的列表是服务端分页的，换页/改关键词都要重拉；按款式是本地分页，重绘就行
  csReload() {
    render();
    if (state.cs.mode === "order" || state.cs.styles === null) {
      loadView("cutstat").then(render).catch((e) => { render(); toast((e && e.error) || "加载失败"); });
    }
  },
  applyCsKw(v) {
    const cs = state.cs;
    cs.kw = String(v === undefined ? val("cs-kw") : v).trim();
    cs.page = 1; cs.orders = null;
    A.csReload();
  },
  setCsPage(n) {
    state.cs.page = Math.max(1, n); state.cs.orders = null;
    A.csReload(); window.scrollTo(0, 0);
  },
  setCsMode(m) {
    Object.assign(state.cs, { mode: m, page: 1, kw: "", report: null, orders: null });
    A.csReload();
  },
  csPick(id) {
    const cs = state.cs, key = cs.mode === "style" ? "pickedStyles" : "pickedOrders";
    const i = cs[key].indexOf(id);
    if (i >= 0) cs[key].splice(i, 1); else cs[key].push(id);
    render();
  },
  csClear() {
    Object.assign(state.cs, { pickedOrders: [], pickedStyles: [], report: null, kw: "", page: 1, orders: null });
    A.csReload();
  },
  async csReport() {
    const cs = state.cs;
    const q = cs.mode === "style" ? "styleIds=" + cs.pickedStyles.join(",") : "ids=" + cs.pickedOrders.join(",");
    const r = await api("GET", "/cut-stats?" + q).catch(e => { toast((e && e.error) || "生成失败"); return null; });
    if (r) { state.cs.report = r; render(); }
  },
  setYldDate(which, v) {
    if (!v) return;
    state.yld[which] = v;
    A.reloadYld();
  },
  reloadYld() {
    state.yld.data = null; state.yld.page = 1; render();
    loadView("yield").then(render).catch(e => toast((e && e.error) || "加载失败"));
  },
  resetYld() {
    Object.assign(state.yld, { from: monthStr() + "-01", to: todayStr(), open: "" });
    A.reloadYld();
  },
  setYldPage(n) { state.yld.page = Math.max(1, n); render(); window.scrollTo(0, 0); },
  toggleYld(id) { state.yld.open = state.yld.open === id ? "" : id; render(); }
});
