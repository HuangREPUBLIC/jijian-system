"use strict";
// 三张薪资报表：按裁床单看（每张单发了多少钱）、计件薪资明细（一个员工一行）、
// 薪资明细（一个人按裁床 / 按工序看，从前两页点进来）。
// 日期区间跟「薪资列表」共用 state.pay.from/to，几个页面来回跳不会各记各的区间。

/* ---- 进页面前拉数据 ---- */
LOADERS.paybed = async () => {
  const r = state.rep, last = newest("paybed");
  const q = new URLSearchParams({ from: state.pay.from, to: state.pay.to });
  if (r.bedKw.trim()) q.set("bedKw", r.bedKw.trim());
  if (r.styleKw.trim()) q.set("styleKw", r.styleKw.trim());
  const d = await api("GET", "/payroll/by-order?" + q);
  if (last()) r.orders = d.orders || [];
};
// 计件薪资明细跟薪资列表是同一笔账（/payroll/summary），只是列不同、不带结算操作
LOADERS.paydetail = async () => {
  const last = newest("paydetail");
  const sum = await api("GET", `/payroll/summary?from=${state.pay.from}&to=${state.pay.to}`);
  if (!last()) return;
  state.rep.emp = sum.list || [];
  state.rep.empTotals = sum.totals || null;
};
const flowQuery = () => {
  const r = state.rep, q = new URLSearchParams({ from: state.pay.from, to: state.pay.to });
  // 状态和工序框只在「按工序」里有，在「按裁床」里打印导出时不能带着看不见的条件
  const more = flowByBed() ? {} : { status: r.status, kw: r.kw.trim() };
  const one = { ...more, orderId: route.id, userId: r.userId, styleId: r.styleId, bedKw: r.flowBed.trim(), styleKw: r.flowStyle.trim() };
  Object.keys(one).forEach((k) => { if (one[k]) q.set(k, one[k]); });
  return q;
};
const flowScopeText = () => {
  const r = state.rep;
  return [route.id && "这张裁床单", r.flowStyle && "款式 " + r.flowStyle, r.flowBed && "床次 " + r.flowBed, r.styleId && "款式 " + payStyleName(r.styleId),
    ...(flowByBed() ? [] : [r.status && PAY_STATUS.find((x) => x[0] === r.status)[1], r.kw])].filter(Boolean).join("、");
};
// 看某个人时才有「按裁床」；没指定人，就是一条条的打点
const flowByBed = () => !!state.rep.userId && !route.id && state.rep.tab === "bed";
LOADERS.payflow = async () => {
  const r = state.rep, last = newest("payflow"), q = flowQuery();
  if (flowByBed()) {
    const d = await api("GET", "/payroll/by-order?" + q);
    if (last()) r.beds = d.orders || [];
    return;
  }
  q.set("page", r.page);
  if (r.merge) q.set("merge", "1");
  const d = await api("GET", "/payroll/details?" + q);
  if (last()) r.detail = d;   // 晚到的不要，不然会把上一个人的工资挂到这个人名下
};

/* ---- 页面渲染 ---- */
// 三页共用的日期区间筛选条，改的是 state.pay.from/to
function payRangeFieldsHtml(prefix) {
  return `<label class="field wide"><span>时间</span><div class="dr-pair">
      ${dateFieldHtml(prefix + "-from", state.pay.from, "A.setPayFilter('from',this.value)")}
      <span class="dr-sep">~</span>
      ${dateFieldHtml(prefix + "-to", state.pay.to, "A.setPayFilter('to',this.value)")}</div></label>`;
}

/* ---------- 薪资管理 › 按裁床单查看 ----------
 * 一张裁床单一行：这段时间这张单发出去多少计件工资，已结多少、还欠多少。 */
function vPayBed() {
  if (!isManager()) return `<div class="card"><div class="empty">仅管理员或主管可访问</div></div>`;
  const r = state.rep;
  const head = `<section class="group"><div class="card"><div class="filters">
    <label class="field"><span>裁床</span>
      <input class="in" id="pb-bed" value="${esc(r.bedKw)}" placeholder="请输入床次、制单号"
        onchange="A.applyPbFilter()"></label>
    <label class="field"><span>款式</span>
      <input class="in" id="pb-style" value="${esc(r.styleKw)}" placeholder="请输入款名、款号"
        onchange="A.applyPbFilter()"></label>
    ${payRangeFieldsHtml("pb")}
    <label class="field"><span class="lab-gap">&nbsp;</span><div class="filter-acts">
      <button class="btn ghost mini" onclick="A.applyPbFilter()">搜索</button>
      <button class="btn ghost mini" onclick="A.resetPbFilter()">重置</button></div></label>
  </div></div></section>`;
  const list = r.orders;
  if (list === null) return head + skeletonHtml(5);
  const sum = (k) => list.reduce((n, o) => n + (Number(o[k]) || 0), 0);
  const COLS = ["序号", "款名", "款号", "床次", "制单号", "裁床日期",
    "计件薪资(元)", "已结算(元)", "待结算(元)", "裁货总数(件)", "操作"];
  return head + `
  <section class="group"><div class="sum-bar">
    <div class="sum-item"><div class="sum-num num">${money(sum("pieceWage"))}</div><div class="sum-label">计件薪资</div></div>
    <div class="sum-item"><div class="sum-num num">${money(sum("settled"))}</div><div class="sum-label">已结算</div></div>
    <div class="sum-item"><div class="sum-num num">${money(sum("unsettled"))}</div><div class="sum-label">待结算</div></div>
  </div></section>

  <section class="group">
    ${list.length ? `<div class="card"><div class="tbl-wrap"><table class="tbl pay-tbl">
      <thead><tr>${COLS.map((c) => `<th>${esc(c)}</th>`).join("")}</tr></thead>
      <tbody>${list.map((o, i) => `<tr>
        <td class="num">${i + 1}</td>
        <td>${o.orderId ? esc(o.styleName || "—") : "自由打点"}</td>
        <td>${o.orderId ? esc(o.styleCode || "—") : "—"}</td>
        <td class="num">${o.orderId ? esc(String(o.bedNo || "—")) : "—"}</td>
        <td class="num">${o.orderId ? esc(o.docNo || "—") : "—"}</td>
        <td class="num">${o.orderId ? esc(o.cutDate || "—") : "—"}</td>
        <td class="num">${money(o.pieceWage)}</td>
        <td class="num">${money(o.settled)}</td>
        <td class="num">${money(o.unsettled)}</td>
        <td class="num">${num(o.totalQty || o.qty)}</td>
        <td class="pay-ops">
          <button class="act-btn ghost" onclick="A.payFlowBed('${o.orderId || "none"}')">查看明细</button>
        </td></tr>`).join("")}</tbody>
      <tfoot><tr>
        <th colspan="6">合计 ${list.length} 张</th>
        <th class="num">${money(sum("pieceWage"))}</th>
        <th class="num">${money(sum("settled"))}</th>
        <th class="num">${money(sum("unsettled"))}</th>
        <th class="num">${num(list.reduce((n, o) => n + (Number(o.totalQty || o.qty) || 0), 0))}</th>
        <th></th></tr></tfoot>
    </table></div></div>`
    : `<div class="card">${emptyHtml("这段时间还没有计件工资", "payroll")}</div>`}
  </section>`;
}

/* ---------- 薪资管理 › 计件薪资明细 ----------
 * 一个员工一行，点「薪资明细」进去看他的打点流水。跟薪资列表同一笔账，这里不管结算。 */
function vPayDetail() {
  if (!isManager()) return `<div class="card"><div class="empty">仅管理员或主管可访问</div></div>`;
  const r = state.rep;
  const head = `<section class="group"><div class="card"><div class="filters">
    <label class="field wide"><span>信息</span>
      <input class="in" id="pe-kw" value="${esc(r.empKw)}" placeholder="请输入姓名、手机号"
        onchange="A.applyPeKw(this.value)"></label>
    ${payRangeFieldsHtml("pe")}
    <label class="field"><span class="lab-gap">&nbsp;</span><div class="filter-acts">
      <button class="btn ghost mini" onclick="A.applyPeKw()">搜索</button>
      <button class="btn ghost mini" onclick="A.resetPeFilter()">重置</button></div></label>
  </div></div></section>`;
  if (r.emp === null) return head + skeletonHtml(5);
  const kw = normText(r.empKw);
  const list = (kw ? rankFilter(r.emp, kw, (x) => [x.name, x.phone]) : r.emp.slice())
    .sort((a, b) => b.pieceWage - a.pieceWage);
  const t = r.empTotals || { pieceWage: 0, settled: 0, unsettled: 0 };
  const sum = (k) => list.reduce((n, x) => n + (Number(x[k]) || 0), 0);
  const COLS = ["序号", "员工", "状态", "入职时间", "手机号", "累计完成工序数", "无单价工序数", "薪资(元)", "操作"];
  return head + `
  <section class="group"><div class="ov-card">
    <div class="ov-label">总薪资</div>
    <div class="ov-value num">${money(t.pieceWage)}</div>
    <div class="ov-sub">累计完成工序数 ${num(sum("doneQty"))} · 无单价工序数 ${num(sum("noPriceQty"))}
      · 已结算 ${money(t.settled)} · 待结算 ${money(t.unsettled)}</div>
  </div></section>

  <section class="group">
    ${list.length ? `<div class="card"><div class="tbl-wrap"><table class="tbl pay-tbl" data-card-cols="手机号,累计完成工序数,无单价工序数,薪资(元)">
      <thead><tr>${COLS.map((c) => `<th>${c === "员工" ? payEyeHtml().replace("姓名", "员工") : esc(c)}</th>`).join("")}</tr></thead>
      <tbody>${list.map((x, i) => `<tr>
        <td class="num">${i + 1}</td>
        <td>${esc(payName(x.name))}</td>
        <td><span class="tag ${x.active ? "ok" : "off"}">${x.active ? "在职" : "离职"}</span></td>
        <td class="num">${esc(x.joinedAt ? fmtDayTime(x.joinedAt) : "—")}</td>
        <td class="num">${esc(payTel(x.phone))}</td>
        <td class="num">${num(x.doneQty)}</td>
        <td class="num ${x.noPriceQty ? "warn-n" : ""}">${num(x.noPriceQty)}</td>
        <td class="num">${money(x.pieceWage)}</td>
        <td class="pay-ops">
          <button class="act-btn ghost" onclick="A.payFlowOf('${x.userId}')">薪资明细</button>
        </td></tr>`).join("")}</tbody>
      <tfoot><tr>
        <th colspan="5">合计 ${list.length} 人</th>
        <th class="num">${num(sum("doneQty"))}</th>
        <th class="num">${num(sum("noPriceQty"))}</th>
        <th class="num">${money(sum("pieceWage"))}</th>
        <th></th></tr></tfoot>
    </table></div></div>`
    : `<div class="card">${emptyHtml(kw ? "没有匹配的员工" : "这段时间还没有计件工资", "payroll")}</div>`}
  </section>`;
}

/* ---------- 薪资明细 ----------
 * 看某个人：按裁床（每张单给他多少钱）/ 按工序（一条打点一行，可以合并）。
 * 从「按裁床单查看」点进来没有指定人，只看这张单的打点。route.id 是裁床单 id（none = 自由打点）。 */
const PAY_STATUS = [["", "全部"], ["unsettled", "待结算"], ["settled", "已结算"]];
function vPayFlow() {
  if (!isManager()) return `<div class="card"><div class="empty">仅管理员或主管可访问</div></div>`;
  const r = state.rep, byBed = flowByBed(), d = byBed ? r.beds : r.detail;
  const box = (id, label, k, ph) => `<label class="field"><span>${label}</span>
    <input class="in" id="${id}" value="${esc(r[k])}" placeholder="${ph}" onchange="A.setFlow('${k}',this.value)"></label>`;
  const head = `<section class="group"><div class="card">
    <div class="flow-head"><b>${r.userId ? esc(r.userName || "这名员工") : route.id ? "这张裁床单的打点" : "全部打点"}</b>
      ${r.userId ? `<div class="seg"><button class="${byBed ? "on" : ""}" onclick="A.flowTab('bed')">按裁床查看</button>
        <button class="${byBed ? "" : "on"}" onclick="A.flowTab('proc')">按工序查看</button></div>` : ""}
      <div class="flow-acts">
        ${route.id ? `<button class="btn ghost mini" onclick="A.flowAll()">看全部裁床单</button>` : ""}
        ${r.styleId ? `<button class="btn ghost mini" onclick="A.setFlow('styleId','')">只含 ${esc(payStyleName(r.styleId))} ×</button>` : ""}
        ${r.userId ? `<button class="btn ghost mini" onclick="A.payPrintOne('${r.userId}')">打印</button>` : ""}
        <button class="btn ghost mini" onclick="A.payExportDetail()">导出</button></div></div>
    <div class="filters">
      ${route.id ? "" : box("pd-style", "款式", "flowStyle", "款号、款名") + box("pd-bed", "床次", "flowBed", "床次、制单号")}
      ${payRangeFieldsHtml("pd")}
      ${byBed ? "" : box("pd-kw", "工序 / 菲票", "kw", "工序、菲票编号")
        + `<label class="field"><span>状态</span>${selectHtml("pd-status", PAY_STATUS, r.status, "A.setFlow('status',this.value)")}</label>
        <label class="field"><span>是否合并</span><span class="chkline"><input type="checkbox" ${r.merge ? "checked" : ""} onchange="A.setFlow('merge',this.checked)"><span>同一工序合成一行</span></span></label>`}
    </div></div></section>`;
  if (d === null) return head + skeletonHtml(5);
  const sum = byBed ? ["pieceWage", "settled", "unsettled", "noPriceQty"].reduce((o, k) => Object.assign(o, { [k]: d.reduce((n, x) => n + x[k], 0) }), {}) : d.sum;
  const item = (v, k) => `<div class="sum-item"><div class="sum-num num">${v}</div><div class="sum-label">${k}</div></div>`;
  return head + `<section class="group"><div class="sum-bar four">${item(money(sum.pieceWage), "累计金额")}${item(money(sum.settled), "已结算")}
      ${item(money(sum.unsettled), "待结算")}${item(num(sum.noPriceQty), "无单价工序数")}</div></section>
    <section class="group">${byBed ? flowBedsHtml(d) : flowRowsHtml(d)}</section>`;
}

function flowBedsHtml(list) {
  if (!list.length) return `<div class="card">${emptyHtml("这段时间还没有计件工资", "payroll")}</div>`;
  return `<div class="card"><div class="tbl-wrap"><table class="tbl cv-tbl">
    <thead><tr><th class="num">序号</th><th>款号</th><th class="num">床次</th><th>制单号</th><th>裁床日期</th><th class="num">计件薪资合计</th><th class="num">已结算</th><th class="num">待结算</th>
      <th class="num">裁床数</th><th class="num">累计工序数</th><th class="num">无单价工序数</th><th>操作</th></tr></thead>
    <tbody>${list.map((o, i) => `<tr><td class="num">${i + 1}</td><td>${o.orderId ? esc(o.styleCode || o.styleName || "—") : "自由打点"}</td><td class="num">${esc(String(o.bedNo || "—"))}</td>
      <td>${esc(o.docNo || "—")}</td><td>${esc(o.cutDate || "—")}</td><td class="num"><b>${money(o.pieceWage)}</b></td><td class="num">${money(o.settled)}</td><td class="num">${money(o.unsettled)}</td>
      <td class="num">${o.orderId ? num(o.totalQty) : "—"}</td><td class="num">${num(o.qty)}</td><td class="num ${o.noPriceQty ? "warn-n" : ""}">${num(o.noPriceQty)}</td>
      <td class="pay-ops"><button class="act-btn" onclick="A.flowOrder('${o.orderId || "none"}')">查看详情</button></td></tr>`).join("")}</tbody></table></div></div>`;
}

function flowRowsHtml(d) {
  const r = state.rep, size = d.pageSize || 50, one = !!r.userId, all = !r.merge;
  if (!d.rows.length) return `<div class="card">${emptyHtml(flowScopeText() ? "没有匹配的明细" : "这段时间还没有打点明细", "payroll")}</div>`;
  const cols = [["序号", 1], ...(one ? [] : [["员工"]]), ["工序"], ["状态"], ["款号"], ["款名"],
    ...(all ? [["制单号"], ["床次", 1], ["菲票编号", 1], ["颜色"], ["尺码"]] : [["扫菲次数", 1]]), ["单价", 1], ...(all ? [["本扎件数", 1]] : []), ["计菲件数", 1], ["金额", 1],
    ...(all ? [["扫菲时间"], ["扎号", 1]] : [])];
  const row = (x, i) => [(d.page - 1) * size + i + 1, ...(one ? [] : [esc(payName(x.user_name))]), esc(x.process_name || "自由打点"),
    `<span class="tag ${x.settled ? "ok" : "warn"}">${x.settled ? "已结算" : "待结算"}</span>`, esc(x.style_code || "—"), esc(x.style_name || "—"),
    ...(all ? [esc(x.doc_no || "—"), esc(String(x.bed_no || "—")), esc(String(x.ticket_no || "—")), esc(x.color || "—"), esc(x.size || "—")] : [num(x.records)]),
    `<span class="${x.price ? "" : "warn-n"}">${priceText(x.price)}</span>`, ...(all ? [x.bundle_qty ? num(x.bundle_qty) : "—"] : []), num(x.qty), money(x.amount),
    ...(all ? [esc(fmtDayTime(x.created_at)), esc(String(x.bundle_no || "—"))] : [])];
  return `<div class="card"><div class="tbl-wrap"><table class="tbl cv-tbl flow-tbl">
      <thead><tr>${cols.map(([t, n]) => `<th class="${n ? "num" : ""}">${t}</th>`).join("")}</tr></thead>
      <tbody>${d.rows.map((x, i) => `<tr>${row(x, i).map((v, c) => `<td class="${cols[c][1] ? "num" : ""}">${v}</td>`).join("")}</tr>`).join("")}</tbody></table></div></div>
    ${pagerHtml(d.total, d.page, Math.max(1, Math.ceil(d.total / size)), "A.setPdPage")}`;
}

/* ---- 按钮动作（onclick 里的 A.xxx） ---- */
async function reloadDetail() {
  state.rep.detail = state.rep.beds = null; render();
  await loadView("payflow").then(render).catch((e) => { render(); toast((e && e.error) || "加载失败"); });
}
const payStyleName = (id) => {
  const s = ((state.pay.opts || {}).styles || []).find((x) => x.id === id);
  return s ? s.code || s.name : "指定款式";
};
const FLOW_CLEAR = { userId: "", userName: "", styleId: "", flowStyle: "", flowBed: "", kw: "", status: "", merge: false, page: 1, detail: null, beds: null };
Object.assign(A, {
  // 按裁床单查看的两个筛选框
  applyPbFilter() {
    Object.assign(state.rep, { bedKw: val("pb-bed"), styleKw: val("pb-style"), orders: null });
    render();
    loadView("paybed").then(render).catch((e) => { render(); toast((e && e.error) || "加载失败"); });
  },
  resetPbFilter() {
    Object.assign(state.rep, { bedKw: "", styleKw: "", orders: null });
    render();
    loadView("paybed").then(render).catch((e) => { render(); toast((e && e.error) || "加载失败"); });
  },
  // 计件薪资明细：姓名/手机号在本地筛（一页就几十上百人，不值得再打一次接口）
  applyPeKw(v) {
    state.rep.empKw = String(v === undefined ? val("pe-kw") : v).trim();
    render();
  },
  resetPeFilter() {
    // 区间是几个薪资页共用的，改了就把各页的旧数据一起清掉（跟 setPayFilter 一样）
    Object.assign(state.rep, { empKw: "", emp: null, orders: null, detail: null, beds: null });
    Object.assign(state.pay, { ...payRange7(), month: payRange7().from.slice(0, 7), list: null, picked: [] });
    render();
    loadView("paydetail").then(render).catch((e) => { render(); toast((e && e.error) || "加载失败"); });
  },
  // 「薪资明细」：带着这个人跳到打点明细
  payFlowOf(userId) {
    // 薪资列表筛了床次/款式，明细也只看这些，不然跟点的那一行对不上
    const p = route.v === "payroll" ? state.pay : {};
    const who = (state.pay.list || []).concat(state.rep.emp || []).find((x) => x.userId === userId) || {};
    Object.assign(state.rep, FLOW_CLEAR, { userId, userName: who.name || "", styleId: p.styleId || "", tab: p.orderId ? "proc" : "bed" });
    go("payflow", p.orderId || null);
  },
  // 从「按裁床单查看」进来：看这张单所有人的打点，不能还带着上次看的那个人
  payFlowBed(orderId) { Object.assign(state.rep, FLOW_CLEAR); go("payflow", orderId); },
  flowTab(k) { Object.assign(state.rep, { tab: k, page: 1 }); if (route.id) go("payflow"); else reloadDetail(); },
  flowOrder(orderId) { Object.assign(state.rep, { tab: "proc", page: 1 }); go("payflow", orderId); },
  flowAll() { state.rep.page = 1; go("payflow"); },
  setFlow(k, v) { state.rep[k] = v; state.rep.page = 1; reloadDetail(); },
  setPdPage(n) { state.rep.page = Math.max(1, n); reloadDetail(); window.scrollTo(0, 0); }
});
