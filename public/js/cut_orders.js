"use strict";
// 生产管理：裁床单列表 / 按款式汇总、查看裁床单、修改 / 删除 / 复制。

/* ---- 进页面前拉数据 ---- */
LOADERS.cutview = async () => {
  const id = route.id, d = await api("GET", "/cut-orders/" + id);
  if (route.id === id) state.cv = d;
};
// 裁床单列表 / 裁床查看 / 款式查看 共用 state.co 里的那套筛选（关键词 + 裁床日期区间），
// 各页只拉自己要显示的那几份，别多打接口
async function loadCutData(need) {
  const co = state.co;
  const q = new URLSearchParams();
  if (co.kw) q.set("kw", co.kw);
  if (co.from) q.set("from", co.from);
  if (co.to) q.set("to", co.to);
  if (co.shipFrom) q.set("shipFrom", co.shipFrom);
  if (co.shipTo) q.set("shipTo", co.shipTo);
  // 顶上的总览条：三个快捷键，或者自己挑一段日期
  const ovQ = new URLSearchParams({ range: co.range });
  if (co.ovFrom && co.ovTo) { ovQ.set("from", co.ovFrom); ovQ.set("to", co.ovTo); }
  // 裁床查看按服务端分页；合计条要整个筛选结果的数，所以带 summary=1 让后端一起算
  const listQ = new URLSearchParams(q);
  listQ.set("limit", CUT_PAGE_SIZE);
  listQ.set("offset", (co.prodPage - 1) * CUT_PAGE_SIZE);
  listQ.set("summary", "1");
  const job = {
    overview: () => api("GET", "/production/overview?" + ovQ).catch(() => ({ completed: 0, inProduction: 0 })),
    list: () => api("GET", "/cut-orders?" + listQ).catch(() => ({ list: [], total: 0 })),
    byStyle: () => api("GET", "/production/by-style?" + q).catch(() => ({ list: [] }))
  };
  const got = await Promise.all(need.map((k) => job[k]()));
  need.forEach((k, i) => {
    if (k === "list") {
      co.list = got[i].list || []; co.prodTotal = got[i].total || 0;
      co.sumQty = got[i].sumQty || 0; co.sumDone = got[i].sumDone || 0;
    } else if (k === "byStyle") co.byStyle = got[i].list || [];
    else co.overview = got[i];
  });
}
// 裁床单列表：三个独立筛选框 + 翻页，跟生产管理那两页的筛选各记各的
LOADERS.cutorders = async () => {
  const co = state.co;
  const q = new URLSearchParams({ limit: CUT_PAGE_SIZE, offset: (co.page - 1) * CUT_PAGE_SIZE });
  if (co.styleKw) q.set("styleKw", co.styleKw);
  if (co.docKw) q.set("docKw", co.docKw);
  if (co.customerKw) q.set("customerKw", co.customerKw);
  const r = await api("GET", "/cut-orders?" + q).catch(() => ({ list: [], total: 0 }));
  co.list = r.list || []; co.total = r.total || 0;
};
const CUT_PAGE_SIZE = 20;
LOADERS.prodcut = () => loadCutData(["overview", "list"]);
LOADERS.prodstyle = () => loadCutData(["overview", "byStyle"]);

/* ---- 页面渲染 ---- */
/* ---------- 查看裁床单 ----------
 * 两张表：裁床汇总表（颜色×尺码件数矩阵）和裁床编菲表（每扎扎号+件数，按尺码分组，双列扎号/数量）。 */
function vCutView() {
  const d = state.cv;
  if (!d) return skeletonHtml(4);
  const { order: o, bundles, processes, summary: sm } = d;

  // 编菲表：先按 (颜色,尺码) 把扎归堆，同一格里可能有好几扎，列数取最多的那一格
  const byCell = {};
  bundles.forEach(b => (byCell[b.color + "|" + b.size] || (byCell[b.color + "|" + b.size] = [])).push(b));
  const maxPer = Math.max(1, ...Object.values(byCell).map(a => a.length));

  return `<section class="group"><div class="card style-card">
      ${orderHeadHtml(o, kv("款名", esc(o.style_name || "—")) + kv("床次", o.bed_no)
        + kv("总扎数", num(o.total_bundles)) + kv("总件数", num(o.total_qty)) + datesCell(o))}
      ${processes.length ? `<div class="sc-procline">
        <span class="sc-k">工序（${processes.length} 道）</span>
        <span class="sc-v">${processes.map(p => esc(p.name) + (p.unit_price !== null ? ` ${priceText(p.unit_price)}元` : "")).join(" · ")}</span>
      </div>` : ""}
    </div></section>

    <section class="group">
      <div class="group-title">裁床汇总表</div>
      <div class="card"><div class="tbl-wrap matrix"><table class="tbl mx-tbl">
        <tr><th class="mx-head">颜色/尺码</th><th class="num">颜色合计</th>${sm.sizes.map(z => `<th class="num">${esc(z)}</th>`).join("")}</tr>
        ${sm.colors.map(c => `<tr><th class="mx-head">${esc(c)}</th>
          <td class="num">${num(sm.colorTotals[c] || 0)}</td>
          ${sm.sizes.map(z => `<td class="num">${num((sm.matrix[c] || {})[z] || 0)}</td>`).join("")}</tr>`).join("")}
        <tr><th class="mx-head">尺码合计</th><td class="num">${num(sm.total)}</td>
          ${sm.sizes.map(z => `<td class="num">${num(sm.sizeTotals[z] || 0)}</td>`).join("")}</tr>
      </table></div></div>
    </section>

    <section class="group">
      <div class="group-title">裁床编菲表</div>
      <div class="card"><div class="tbl-wrap matrix"><table class="tbl mx-tbl">
        <tr><th class="mx-head" rowspan="2">颜色/尺码</th>
          ${sm.sizes.map(z => `<th colspan="${maxPer * 2}">${esc(z)}</th>`).join("")}</tr>
        <tr>${sm.sizes.map(() => Array.from({ length: maxPer }, () => `<th class="num">扎号</th><th class="num">数量</th>`).join("")).join("")}</tr>
        ${sm.colors.map(c => `<tr><th class="mx-head">${esc(c)}</th>
          ${sm.sizes.map(z => {
            const arr = byCell[c + "|" + z] || [];
            return Array.from({ length: maxPer }, (_, i) => arr[i]
              ? `<td class="num">${arr[i].bundle_no}</td><td class="num">${num(arr[i].qty)}</td>`
              : `<td></td><td></td>`).join("");
          }).join("")}</tr>`).join("")}
      </table></div></div>
    </section>

    <section class="group"><div class="btn-row" style="padding-left:0;padding-right:0">
      <button class="btn block" onclick="go('cutprogress','${o.id}')">查看生产进度</button>
      ${can("cut.print") ? `<button class="btn ghost block" onclick="go('cutprint','${o.id}')">打印菲票</button>` : ""}
    </div>
    ${can("cut.edit") || can("cut.delete") ? `<div class="btn-row" style="padding-left:0;padding-right:0">
      <button class="btn ghost block" onclick="A.editCutOrderFrom('${o.id}')">修改裁床单</button>
      <button class="btn ghost danger block" onclick="A.delCutOrderFrom('${o.id}')">删除这张裁床单</button>
    </div>` : ""}</section>`;
}

/* ---------- 裁床单列表 / 裁床查看 / 款式查看 ----------
 * 三页共用同一套筛选条（关键词 + 裁床日期区间）和同一张裁床单卡片，只是卡片上摆的按钮不同。
 * 已完成件数＝这段时间打点了多少件（车间日产出口径），不同于单张裁床单"全工序做完"的完工口径。 */

// 搜索框 + 裁床日期区间，三页共用
function cutFilterHtml(ph) {
  const co = state.co;
  const d = (id, v, k) => dateFieldHtml(id, v, `A.setCoDate('${k}',this.value)`);
  return `<section class="group"><div class="card"><div class="filters">
      <label class="field wide"><span>查询</span>
        <input class="in" id="co-kw" value="${esc(co.kw)}" placeholder="${esc(ph)}"
          onchange="A.applyCoFilter(this.value)"></label>
      <label class="field"><span>裁床日期</span><div class="dr-pair">
        ${d("co-from", co.from, "from")}<span class="dr-sep">~</span>${d("co-to", co.to, "to")}</div></label>
      <label class="field"><span>交货日期</span><div class="dr-pair">
        ${d("co-sfrom", co.shipFrom, "shipFrom")}<span class="dr-sep">~</span>${d("co-sto", co.shipTo, "shipTo")}</div></label>
      <label class="field"><span class="lab-gap">&nbsp;</span><div class="filter-acts">
        <button class="btn mini" onclick="A.applyCoFilter()">搜索</button>
        <button class="btn ghost mini" onclick="A.resetCoFilter()">重置</button></div></label>
    </div></div></section>`;
}

// 裁床查看 / 款式查看 顶上那条总览：今日 / 昨日 / 本月，或者自己挑一段日期
function cutOverviewHtml() {
  const co = state.co, ov = co.overview || { completed: 0, inProduction: 0 };
  const custom = !!(co.ovFrom && co.ovTo);
  const rangeBtn = (k, t) => `<button class="${!custom && co.range === k ? "on" : ""}" onclick="A.setCoRange('${k}')">${t}</button>`;
  return `<div class="ov-card">
      <div class="ov-tabs">${rangeBtn("today", "今日")}${rangeBtn("yesterday", "昨日")}${rangeBtn("month", "本月")}</div>
      <div class="ov-range">
        ${dateFieldHtml("ov-from", co.ovFrom, "A.setCoOvDate('ovFrom',this.value)")}
        <span class="dr-sep">~</span>
        ${dateFieldHtml("ov-to", co.ovTo, "A.setCoOvDate('ovTo',this.value)")}
        <button class="btn ghost mini" onclick="A.applyCoOv()">确定</button>
      </div>
      <div class="ov-label">已完成件数</div>
      <div class="ov-value num">${num(ov.completed)}</div>
      <div class="ov-sub">当前生产中件数 ${num(ov.inProduction)} 件</div>
    </div>`;
}

// 裁床查看的那张表：一张单一行，看它做到哪了
function prodCutTableHtml() {
  const co = state.co, list = co.list;
  if (list === null) return skeletonHtml(5);
  if (!list.length) return `<section class="group"><div class="card">${
    emptyHtml(co.kw || co.from || co.to || co.shipFrom || co.shipTo
      ? "没有匹配的裁床单" : "还没有裁床单，去「款式管理」里点「裁床编菲」新建", "cutting")}</div></section>`;
  const pages = Math.max(1, Math.ceil(co.prodTotal / CUT_PAGE_SIZE));
  const COLS = ["序号", "款图", "裁床ID", "款号", "款名", "床次", "件数", "完成件数", "完成度",
    "交货日期", "裁床日期", "操作"];
  const row = (o, i) => {
    const pct = Number(o.percent) || 0;
    return `<tr>
      <td class="num">${(co.prodPage - 1) * CUT_PAGE_SIZE + i + 1}</td>
      <td class="co-thumb">${styleThumbHtml(o.style_id, o.style_image)}</td>
      <td class="num">${esc(String(o.seq || "—"))}</td>
      <td class="co-name">${esc(o.style_code || "—")}</td>
      <td class="co-name">${esc(o.style_name || "—")}</td>
      <td class="num">${esc(String(o.bed_no))}</td>
      <td class="num">${num(o.total_qty)}</td>
      <td class="num">${num(o.completed_qty)}</td>
      <td class="pc-prog"><div class="pbar"><i style="width:${pct}%"></i></div><span class="num">${pct}%</span></td>
      <td class="num">${esc(o.ship_date || "—")}</td>
      <td class="num">${esc(o.cut_date || "—")}</td>
      <td class="pay-ops">
        <button class="act-btn" onclick="go('cutprogress','${o.id}')">查看进度 / 改菲</button>
        <button class="act-btn ghost" onclick="go('cutview','${o.id}')">查看裁床单</button>
      </td></tr>`;
  };
  return `<section class="group"><div class="sum-bar">
      <div class="sum-item"><div class="sum-num num">${num(co.prodTotal)}</div><div class="sum-label">合计裁床单</div></div>
      <div class="sum-item"><div class="sum-num num">${num(co.sumQty)}</div><div class="sum-label">裁床总件数</div></div>
      <div class="sum-item"><div class="sum-num num">${num(co.sumDone)}</div><div class="sum-label">已完成件数</div></div>
    </div></section>
    <section class="group">
      <div class="card"><div class="tbl-wrap"><table class="tbl cut-tbl">
        <thead><tr>${COLS.map((c) => `<th>${esc(c)}</th>`).join("")}</tr></thead>
        <tbody>${list.map(row).join("")}</tbody>
      </table></div></div>
      ${pagerHtml(co.prodTotal, co.prodPage, pages, "A.setProdPage")}
    </section>`;
}

/* ---------- 裁床管理 › 裁床单列表 ----------
 * 一张表，一张单一行。筛选分三个框（款名 / 裁床单 / 客户名称），跟车间报号的习惯一致：
 * 「裁床单」那个框床ID、制单号、床次都能搜，报哪个号都查得到。 */
function vCutOrders() {
  const co = state.co;
  const filtering = !!(co.styleKw || co.docKw || co.customerKw);
  const head = `<section class="group"><div class="card"><div class="filters">
      <label class="field"><span>款名 / 款号</span>
        <input class="in" id="cf-style" value="${esc(co.styleKw)}" placeholder="请输入款名或款号" onchange="A.setCutKw('styleKw',this.value)"></label>
      <label class="field"><span>裁床单</span>
        <input class="in" id="cf-doc" value="${esc(co.docKw)}" placeholder="床ID / 制单号 / 床次" onchange="A.setCutKw('docKw',this.value)"></label>
      <label class="field"><span>客户名称</span>
        <input class="in" id="cf-cust" value="${esc(co.customerKw)}" placeholder="请输入客户名称" onchange="A.setCutKw('customerKw',this.value)"></label>
      <label class="field"><span class="lab-gap">&nbsp;</span><div class="filter-acts">
        <button class="btn mini" onclick="A.applyCutKw()">搜索</button>
        <button class="btn ghost mini" onclick="A.resetCutKw()">重置</button></div></label>
    </div></div></section>
    ${can("cut.create") ? `<section class="group"><div class="btn-row" style="padding-left:0;padding-right:0">
      <button class="btn" onclick="go('styles')">＋ 录入裁床明细</button></div></section>` : ""}`;

  const list = co.list;
  if (list === null) return head + skeletonHtml(5);
  if (!list.length) return head + `<section class="group"><div class="card">${
    filtering ? emptyHtml("没有匹配的裁床单", "search")
      : emptyHtml("还没有裁床单，去「款式管理」里点「裁床编菲」新建", "cutting")}</div></section>`;

  const pages = Math.max(1, Math.ceil(co.total / CUT_PAGE_SIZE));
  const row = (o, i) => `<tr>
    <td class="num">${(co.page - 1) * CUT_PAGE_SIZE + i + 1}</td>
    <td class="co-thumb">${styleThumbHtml(o.style_id, o.style_image)}</td>
    <td>${o.source === "self" ? "自建" : esc(o.source)}</td>
    <td class="num">${esc(String(o.seq || "—"))}</td>
    <td class="num">${esc(String(o.bed_no))}</td>
    <td class="co-name">${esc(o.style_name || "—")}</td>
    <td class="co-name">${esc(o.style_code || "—")}</td>
    <td class="co-name">${esc(o.customer || "—")}</td>
    <td class="num">${num(o.total_bundles)}</td>
    <td class="num">${num(o.total_qty)}</td>
    <td class="num">${esc(o.ship_date || "—")}</td>
    <td class="num">${esc(o.cut_date || "—")}</td>
    <td class="co-note">${esc(o.bed_note || "—")}</td>
    <td class="pay-ops">
      <button class="act-btn" onclick="go('cutview','${o.id}')">查看</button>
      ${can("cut.print") ? `<button class="act-btn ghost" onclick="go('cutprint','${o.id}')">打印菲票</button>
        <button class="act-btn ghost" onclick="A.printCutSheet('${o.id}')">打印裁床单</button>` : ""}
      ${can("cut.create") ? `<button class="act-btn ghost" onclick="A.coCopy('${o.id}')">复制</button>` : ""}
      ${can("cut.edit") ? `<button class="act-btn ghost" onclick="A.editCutOrder('${o.id}')">修改</button>` : ""}
      ${can("cut.delete") ? `<button class="act-btn danger" onclick="A.delCutOrder('${o.id}')">删除</button>` : ""}
    </td></tr>`;

  const COLS = ["序号", "款图", "类型", "床ID", "床次", "款名", "款号", "客户名称",
    "扎数", "数量", "交货日期", "裁床日期", "裁床备注", "操作"];
  return head + `<section class="group">
    <div class="card"><div class="tbl-wrap"><table class="tbl cut-tbl">
      <thead><tr>${COLS.map((c) => `<th>${esc(c)}</th>`).join("")}</tr></thead>
      <tbody>${list.map(row).join("")}</tbody>
    </table></div></div>
    ${pagerHtml(co.total, co.page, pages, "A.setCutPage")}
  </section>`;
}

/* ---------- 生产管理 › 裁床查看 ---------- */
function vProdCut() {
  return cutOverviewHtml()
    + cutFilterHtml("款号 / 款名 / 床次 / 制单号")
    + prodCutTableHtml();
}

/* ---------- 生产管理 › 款式查看 ----------
 * 一个款一行。点「查看进度」＝带着这个款号回「裁床查看」，看它底下那几张单各做到哪了。 */
function vProdStyle() {
  const co = state.co, list = co.byStyle;
  const head = cutOverviewHtml() + cutFilterHtml("款号 / 款名");
  if (list === null) return head + skeletonHtml(5);
  if (!list.length) return head + `<section class="group"><div class="card">${
    emptyHtml("这段时间没有裁床单", "cutting")}</div></section>`;
  const pg = pageSlice(list, co.prodPage);
  const sum = (k) => list.reduce((n, x) => n + Number(x[k] || 0), 0);
  const COLS = ["序号", "款图", "款号", "款名", "裁床次数", "裁床件数", "已完成件数", "进度", "最近裁床日期", "操作"];
  const row = (x, i) => {
    const pct = x.total_qty > 0 ? Math.round(x.completed_qty / x.total_qty * 100) : 0;
    const code = esc(x.style_code || x.style_name || "");
    return `<tr>
      <td class="num">${(pg.page - 1) * LIST_PAGE_SIZE + i + 1}</td>
      <td class="co-thumb">${styleThumbHtml(x.style_id, x.style_image)}</td>
      <td>${esc(x.style_code || "—")}</td>
      <td>${esc(x.style_name || "—")}</td>
      <td class="num">${num(x.sheet_count)}</td>
      <td class="num">${num(x.total_qty)}</td>
      <td class="num">${num(x.completed_qty)}</td>
      <td class="pc-prog"><div class="pbar"><i style="width:${pct}%"></i></div><span class="num">${pct}%</span></td>
      <td class="num">${esc(x.last_cut_date || "—")}</td>
      <td class="pay-ops"><button class="act-btn" onclick="A.prodStyleDrill('${code}')">查看进度</button></td>
    </tr>`;
  };
  return head + `<section class="group"><div class="sum-bar four">
      <div class="sum-item"><div class="sum-num num">${num(list.length)}</div><div class="sum-label">合计款数</div></div>
      <div class="sum-item"><div class="sum-num num">${num(sum("sheet_count"))}</div><div class="sum-label">合计裁床单</div></div>
      <div class="sum-item"><div class="sum-num num">${num(sum("total_qty"))}</div><div class="sum-label">裁床总件数</div></div>
      <div class="sum-item"><div class="sum-num num">${num(sum("completed_qty"))}</div><div class="sum-label">已完成件数</div></div>
    </div></section>
    <section class="group">
      <div class="card"><div class="tbl-wrap"><table class="tbl cut-tbl">
        <thead><tr>${COLS.map((c) => `<th>${esc(c)}</th>`).join("")}</tr></thead>
        <tbody>${pg.rows.map(row).join("")}</tbody>
      </table></div></div>
      ${pagerHtml(pg.total, pg.page, pg.pages, "A.setProdPage")}
    </section>`;
}

// 删除裁床单的确认弹窗，delCutOrder / delCutOrderFrom 共用，只是拿到 order 的方式和删除后的落点不同
function confirmDelCutOrder(o, onDeleted) {
  modal({
    title: "删除裁床单", danger: true, okText: "删除",
    body: o ? `确定删除「${o.style_code || o.style_name} · 床次${o.bed_no}」吗？这张单的 ${num(o.total_bundles)} 张菲票和进度都会一起看不到。` : "确定删除吗？",
    onOk: () => { onDeleted(); return true; }
  });
}

/* ---- 按钮动作（onclick 里的 A.xxx） ---- */
Object.assign(A, {
  // 从「查看裁床单」进来时 state.co.list 可能是空的（没经过生产管理页），
  // 所以这两个包一层：先保证列表里有这张单的数据，再复用原来的弹窗
  async ensureCoOrder(id) {
    if ((state.co.list || []).some((o) => o.id === id)) return;
    if (state.cv && state.cv.order && state.cv.order.id === id) { state.co.list = [...(state.co.list || []), state.cv.order]; return; }
    try {
      const r = await api("GET", "/cut-orders?limit=200");
      state.co.list = r.list || [];
    } catch (e) { /* 拉不到就退回用详情页已有的数据 */ }
    if (!(state.co.list || []).some((o) => o.id === id) && state.cv) {
      state.co.list = [...(state.co.list || []), state.cv.order];
    }
  },
  async editCutOrderFrom(id) { await A.ensureCoOrder(id); A.editCutOrder(id); },
  async delCutOrderFrom(id) {
    await A.ensureCoOrder(id);
    const o = (state.co.list || []).find((x) => x.id === id);
    confirmDelCutOrder(o, async () => {
      // 删完这张单，详情页已经没有东西可看了，回生产管理列表
      try { await api("DELETE", "/cut-orders/" + id); toast("已删除"); go("cutorders"); }
      catch (e) { toast((e && e.error) || "删除失败"); }
    });
  },

  // 总览条：三个快捷键按一下就换；自定义区间要按「确定」才生效，不然挑「起」的时候就跑一次空查询
  setCoRange(k) {
    Object.assign(state.co, { range: k, ovFrom: "", ovTo: "" });
    run(() => Promise.resolve());
  },
  setCoOvDate(which, v) { state.co[which] = v; },
  applyCoOv() {
    const co = state.co;
    co.ovFrom = val("ov-from"); co.ovTo = val("ov-to");
    if (!co.ovFrom || !co.ovTo) return toast("请把起止日期都选上");
    if (co.ovFrom > co.ovTo) return toast("开始日期不能晚于结束日期");
    run(() => Promise.resolve());
  },

  // 裁床单列表的三个筛选框 + 翻页
  setCutKw(which, v) {
    state.co[which] = String(v || "").trim();
    state.co.page = 1; state.co.list = null; render();
    loadView("cutorders").then(render).catch((e) => { render(); toast((e && e.error) || "加载失败"); });
  },
  // 三个框的 onchange 已经能在失焦/回车时搜；「搜索」按钮是给习惯点按钮的人用的，一次把三个框都读一遍
  applyCutKw() {
    Object.assign(state.co, { styleKw: val("cf-style"), docKw: val("cf-doc"), customerKw: val("cf-cust"),
      page: 1, list: null });
    render();
    loadView("cutorders").then(render).catch((e) => { render(); toast((e && e.error) || "加载失败"); });
  },
  resetCutKw() {
    Object.assign(state.co, { styleKw: "", docKw: "", customerKw: "", page: 1, list: null });
    render();
    loadView("cutorders").then(render).catch((e) => { render(); toast((e && e.error) || "加载失败"); });
  },
  setCutPage(n) {
    state.co.page = Math.max(1, n); state.co.list = null; render(); window.scrollTo(0, 0);
    loadView("cutorders").then(render).catch((e) => { render(); toast((e && e.error) || "加载失败"); });
  },

  // 打印裁床单：裁床汇总表（颜色×尺码）+ 裁床编菲表（每扎扎号/数量），跟「查看裁床单」同一份数据
  async printCutSheet(id) {
    let d;
    try { d = await api("GET", "/cut-orders/" + id); }
    catch (e) { return toast((e && e.error) || "取数据失败"); }
    const { order: o, bundles, summary: sm } = d;
    const byCell = {};
    bundles.forEach((b) => (byCell[b.color + "|" + b.size] || (byCell[b.color + "|" + b.size] = [])).push(b));
    const maxPer = Math.max(1, ...Object.values(byCell).map((a) => a.length));
    const kv = (k, v) => `<span class="rp-kvi"><b>${esc(k)}</b> ${esc(v === null || v === undefined || v === "" ? "—" : String(v))}</span>`;
    setPageSize("A4 landscape", "0");     // 编菲表列多，横向才放得下
    $("print-root").className = "tpl-report";
    $("print-root").innerHTML = `<div class="rp">
      <h1 class="rp-title">${esc(o.company_name || COMPANY_NAME)} · 裁床单</h1>
      <div class="rp-meta">${kv("床ID", o.seq)}${kv("床次", o.bed_no)}${kv("款号", o.style_code)}
        ${kv("款名", o.style_name)}${kv("客户", o.customer)}${kv("制单号", o.doc_no)}
        ${kv("裁床日期", o.cut_date)}${kv("交货日期", o.ship_date)}
        ${kv("总扎数", num(o.total_bundles))}${kv("总件数", num(o.total_qty))}</div>
      ${o.bed_note ? `<div class="rp-sub">裁床备注：${esc(o.bed_note)}</div>` : ""}

      <h2 class="rp-h2">裁床汇总表</h2>
      <table class="rp-tbl">
        <thead><tr><th>颜色 \\ 尺码</th>${sm.sizes.map((z) => `<th class="num">${esc(z)}</th>`).join("")}<th class="num">合计</th></tr></thead>
        <tbody>${sm.colors.map((c) => `<tr><th>${esc(c)}</th>
          ${sm.sizes.map((z) => `<td class="num">${num((sm.matrix[c] || {})[z] || 0)}</td>`).join("")}
          <td class="num">${num(sm.colorTotals[c] || 0)}</td></tr>`).join("")}</tbody>
        <tfoot><tr><th>合计</th>${sm.sizes.map((z) => `<th class="num">${num(sm.sizeTotals[z] || 0)}</th>`).join("")}
          <th class="num">${num(sm.total)}</th></tr></tfoot>
      </table>

      <h2 class="rp-h2">裁床编菲表</h2>
      <table class="rp-tbl">
        <thead>
          <tr><th rowspan="2">颜色 \\ 尺码</th>${sm.sizes.map((z) => `<th colspan="${maxPer * 2}" class="num">${esc(z)}</th>`).join("")}</tr>
          <tr>${sm.sizes.map(() => Array.from({ length: maxPer }, () => `<th class="num">扎号</th><th class="num">数量</th>`).join("")).join("")}</tr>
        </thead>
        <tbody>${sm.colors.map((c) => `<tr><th>${esc(c)}</th>
          ${sm.sizes.map((z) => {
            const arr = byCell[c + "|" + z] || [];
            return Array.from({ length: maxPer }, (_, i) => arr[i]
              ? `<td class="num">${arr[i].bundle_no}</td><td class="num">${num(arr[i].qty)}</td>`
              : `<td></td><td></td>`).join("");
          }).join("")}</tr>`).join("")}</tbody>
      </table>
      <div class="rp-sign">裁剪：__________　核对：__________　日期：__________</div>
    </div>`;
    window.print();
  },
  // 搜索/日期改完重拉的是"当前这一页"，三页共用筛选，别写死 cutorders
  // 裁床查看 / 款式查看 共用的筛选条。日期挑完就直接搜（挑日期本身就是个明确的动作）；
  // 关键词框失焦/回车搜，「搜索」按钮再兜一次，给习惯点按钮的人用
  setCoDate(which, v) { state.co[which] = v; state.co.prodPage = 1; run(() => Promise.resolve()); },
  applyCoFilter(v) {
    const co = state.co;
    co.kw = String(v === undefined ? val("co-kw") : v).trim();
    co.prodPage = 1;
    run(() => Promise.resolve());
  },
  resetCoFilter() {
    Object.assign(state.co, { kw: "", from: "", to: "", shipFrom: "", shipTo: "", prodPage: 1 });
    run(() => Promise.resolve());
  },
  setProdPage(n) {
    state.co.prodPage = Math.max(1, n);
    run(() => Promise.resolve()); window.scrollTo(0, 0);
  },
  // 款式查看点「查看进度」：把款号填进筛选框，跳到裁床查看看它底下的单
  prodStyleDrill(code) {
    Object.assign(state.co, { kw: code, list: null, prodPage: 1 });
    go("prodcut");
  },

  // 手机上四个操作按钮排不下，把"修改/删除"收进这个二级弹层，跟参考系统一致
  coMore(id) {
    const o = (state.co.list || []).find(x => x.id === id);
    if (!o) return;
    modal({
      title: `床次 ${o.bed_no} · ${o.style_code || o.style_name}`,
      html: `<div class="card" style="margin-top:0">
        <button class="row-item tap w-row" onclick="A.modalCancel();A.editCutOrder('${id}')">
          <div class="row-main"><div class="row-label">修改裁床单</div>
            <div class="row-sub">改制单号 / 客户 / 日期 / 备注</div></div></button>
        <button class="row-item tap w-row" onclick="A.modalCancel();A.delCutOrder('${id}')">
          <div class="row-main"><div class="row-label" style="color:var(--bad-ink)">删除裁床单</div>
            <div class="row-sub">删除后这张单的进度也一并看不到了</div></div></button>
      </div>`,
      cancelOnly: true, cancelText: "取消"
    });
  },
  async editCutOrder(id) {
    const o = (state.co.list || []).find(x => x.id === id);
    if (!o) return;
    const F = [["docNo", "制单号", o.doc_no], ["customer", "客户", o.customer],
      ["orderNo", "订单号", o.order_no], ["cutDate", "裁床日期", o.cut_date],
      ["shipDate", "发货日期", o.ship_date], ["bedNote", "床次备注", o.bed_note],
      ["ticketNote", "菲票备注", o.ticket_note], ["companyName", "公司名称", o.company_name]];
    modal({
      title: "修改裁床单",
      html: `<div class="card" style="margin-top:0">${F.map(([k, label, v]) => `
        <label class="field"><span>${esc(label)}</span>
          <input class="in" id="ce-${k}" value="${esc(v || "")}"></label>`).join("")}</div>`,
      okText: "保存",
      onOk: () => {
        const body = {};
        F.forEach(([k]) => { const el = $("ce-" + k); if (el) body[k] = el.value.trim(); });
        run(() => api("PATCH", "/cut-orders/" + id, body), "已保存");
        return true;
      }
    });
  },
  delCutOrder(id) {
    const o = (state.co.list || []).find(x => x.id === id);
    confirmDelCutOrder(o, () => run(() => api("DELETE", "/cut-orders/" + id), "已删除"));
  },
  coCopy(id) {
    const o = (state.co.list || []).find(x => x.id === id);
    modal({
      title: "复制成新床次", input: true, value: o ? String((o.bed_no || 0) + 1) : "",
      okText: "复制",
      onOk: (v) => {
        const bedNo = Number(v);
        if (!(bedNo > 0)) { toast("请填写新的床次"); return false; }
        // 复制会重新取一批菲票号：复制出来的是另一批实体票，不能跟原单同号
        run(() => api("POST", `/cut-orders/${id}/copy`, { bedNo }), "已复制");
        return true;
      }
    });
  },
});
