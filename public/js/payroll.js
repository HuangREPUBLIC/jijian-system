"use strict";
// 薪资管理：按月看每个人的计件工资，手动调整。

/* ---- 进页面前拉数据 ---- */
// 几个下拉的选项（员工/岗位/部门/床次/款式）只拉一次，换筛选条件不重复请求
async function loadPayOpts() {
  const [u, r, d, o, st] = await Promise.all([
    api("GET", "/users").catch(() => ({ users: [] })),
    api("GET", "/roles").catch(() => ({ roles: [] })),
    api("GET", "/depts").catch(() => ({ depts: [] })),
    api("GET", "/cut-orders?limit=300").catch(() => ({ list: [] })),
    api("GET", "/styles").catch(() => ({ styles: [] }))
  ]);
  return { users: u.users || [], roles: r.roles || [], depts: d.depts || [], orders: o.list || [], styles: st.styles || [] };
}
const payQuery = () => {
  const p = state.pay;
  const q = new URLSearchParams({ from: p.from, to: p.to });
  ["userId", "role", "deptId", "orderId", "styleId"].forEach((k) => { if (p[k]) q.set(k, p[k]); });
  return q;
};
LOADERS.payroll = async () => {
  const p = state.pay;
  const [sum, opts] = await Promise.all([
    api("GET", "/payroll/summary?" + payQuery()),
    p.opts ? Promise.resolve(p.opts) : loadPayOpts()
  ]);
  p.list = sum.list || []; p.totals = sum.totals; p.opts = opts;
  p.wholeMonth = sum.month;          // 区间正好是整月时的月份，导出文件名用它；跨月时为 null
  p.month = p.from.slice(0, 7);      // 结算记录 / 按裁床单看 / 计件明细 几页共用
};
LOADERS.settlements = async () => {
  const p = state.pay;
  // 默认看近 1 个月结的；state.js 里算不了日期（daysAgoStr 不在那），进页面时补上
  if (p.setRange && !p.setFrom) { p.setFrom = daysAgoStr(Number(p.setRange)); p.setTo = todayStr(); }
  const q = new URLSearchParams();
  if (p.setFrom) q.set("from", p.setFrom);
  if (p.setTo) q.set("to", p.setTo);
  p.settlements = (await api("GET", "/payroll/settlements?" + q)).settlements || [];
};

/* ---- 页面渲染 ---- */
/* ---------- 薪资列表（仅管理员/主管可见） ----------
 * 一张表：一人一行。计件/已结/待结三个数都从打点记录现算，所以「已结 + 待结 = 计件」永远成立。 */
function payFilterHtml() {
  const p = state.pay, o = p.opts || { users: [], roles: [], depts: [], orders: [], styles: [] };
  const opt = (list, map) => [["", "全部"]].concat(list.map(map));
  const sel = (id, options, val, key) => `<label class="field"><span>${esc(id[1])}</span>
    ${selectHtml("pf-" + id[0], options, val, `A.setPayFilter('${key}',this.value)`)}</label>`;
  const dirty = !!(p.userId || p.role || p.deptId || p.orderId || p.styleId)
    || p.from !== monthStr() + "-01" || p.to !== monthEndStr();
  return `<section class="group"><div class="card"><div class="filters">
    ${sel(["user", "员工"], opt(o.users, (u) => [u.id, u.name]), p.userId, "userId")}
    <label class="field"><span>开始日期</span>${dateFieldHtml("pf-from", p.from, "A.setPayFilter('from',this.value)")}</label>
    <label class="field"><span>结束日期</span>${dateFieldHtml("pf-to", p.to, "A.setPayFilter('to',this.value)")}</label>
    ${sel(["role", "岗位"], opt(o.roles, (r) => [r.k, r.label]), p.role, "role")}
    ${sel(["dept", "部门"], opt(o.depts, (d) => [d.id, d.name]), p.deptId, "deptId")}
    ${sel(["order", "床次"], opt(o.orders, (x) => [x.id,
      `${x.style_code || x.style_name || "—"} · 床次${x.bed_no}`]), p.orderId, "orderId")}
    ${sel(["style", "款式"], opt(o.styles, (x) => [x.id, `${x.code || "—"} ${x.name || ""}`]), p.styleId, "styleId")}
    ${dirty ? `<label class="field"><span class="lab-gap">&nbsp;</span>
      <button class="btn ghost mini block" onclick="A.resetPayFilter()">重置筛选</button></label>` : ""}
  </div></div></section>`;
}

// 打印 / 导出这几个按钮：电脑端直接排开；手机上一字摆开要占大半屏，收进一个底部弹层（A.payMore）
const payExportBtns = (n, cls) => [
  ["打印汇总", "payPrintSummary", !n], ["导出汇总", "payExportSummary", !n],
  ["按床次导出", "payExportByBed"], ["明细导出", "payExportDetail"], ["日产月结导出", "payExportByDay"]
].map(([t, fn, off]) => `<button class="btn ghost block ${cls}" ${off ? "disabled" : ""} onclick="${
  cls ? "" : "A.modalCancel();"}A.${fn}()">${t}</button>`).join("");
function vPayroll() {
  if (!isManager()) return `<div class="card"><div class="empty">仅管理员或主管可访问</div></div>`;
  const p = state.pay;
  const head = payFilterHtml();
  if (p.list === null) return head + skeletonHtml(5);

  // 这段时间一分钱没有、也一件没做的人不占行
  const list = p.list.slice().sort((a, b) => b.pieceWage - a.pieceWage);
  const t = p.totals || { pieceWage: 0, settled: 0, unsettled: 0 };
  const pending = list.filter((it) => it.unsettled > 0);
  const sum = (k) => list.reduce((n, it) => n + (Number(it[k]) || 0), 0);

  // 勾选只对「还有待结算」的人开放：没钱可结的人勾上也没用
  const canSettle = can("pay.settle");
  const picked = p.picked.filter((id) => pending.some((it) => it.userId === id));
  const allPicked = pending.length > 0 && picked.length === pending.length;
  const row = (it, i) => `<tr>
    ${canSettle ? `<td>${it.unsettled ? `<input type="checkbox" class="cs-ck" ${
      picked.includes(it.userId) ? "checked" : ""} onchange="A.payPick('${it.userId}')"
      aria-label="勾选 ${esc(it.name)}">` : ""}</td>` : ""}
    <td class="num">${i + 1}</td>
    <td>${esc(it.name)}</td>
    <td class="num">${esc(it.phone || "—")}</td>
    <td>${esc(it.roleLabel || "—")}</td>
    <td>${esc(it.deptName || "—")}</td>
    <td><span class="tag ${it.active ? "ok" : "off"}">${it.active ? "在职" : "离职"}</span></td>
    <td class="num">${money(it.pieceWage)}</td>
    <td class="num">${num(it.doneQty)}</td>
    <td class="num ${it.noPriceQty ? "warn-n" : ""}">${num(it.noPriceQty)}</td>
    <td class="num">${money(it.settled)}</td>
    <td class="num">${money(it.unsettled)}</td>
    <td class="pay-ops">
      ${can("pay.settle") && it.unsettled ? `<button class="act-btn" onclick="A.settlePay('${it.userId}')">结算</button>` : ""}
      <button class="act-btn ghost" onclick="A.payFlowOf('${it.userId}')">薪资明细</button>
      <button class="act-btn ghost" onclick="A.payPrintOne('${it.userId}')">打印</button>
    </td></tr>`;

  const COLS = (canSettle ? [`<input type="checkbox" class="cs-ck" ${allPicked ? "checked" : ""} ${
    pending.length ? "" : "disabled"} onchange="A.payPickAll()" aria-label="全选待结算的人">`] : [])
    .concat(["序号", "姓名", "手机", "岗位", "部门", "员工状态", "计件薪资(元)", "完成件数", "无单价件数",
      "已结算(元)", "待结算(元)", "操作"].map(esc));

  return head + `
  <section class="group"><div class="sum-bar">
    <div class="sum-item"><div class="sum-num num">${money(t.pieceWage)}</div><div class="sum-label">计件薪资</div></div>
    <div class="sum-item"><div class="sum-num num">${money(t.settled)}</div><div class="sum-label">已结算</div></div>
    <div class="sum-item"><div class="sum-num num">${money(t.unsettled)}</div><div class="sum-label">待结算</div></div>
  </div></section>

  <section class="group"><div class="btn-row" style="padding-left:0;padding-right:0">
    ${canSettle && pending.length ? `<button class="btn block" onclick="A.settleAll()">${
      picked.length ? `结算选中的 ${picked.length} 人` : `结算（${pending.length} 人待结）`}</button>` : ""}
    <button class="btn ghost block" onclick="go('settlements')">结算记录</button>
    ${payExportBtns(list.length, "desk-only")}
    <button class="btn ghost block phone-only" onclick="A.payMore(${list.length})">打印 / 导出</button>
  </div></section>

  <section class="group">
    <div class="group-title">${esc(p.from)} ~ ${esc(p.to)}${list.length ? ` · ${list.length} 人` : ""}</div>
    ${list.length ? `<div class="card"><div class="tbl-wrap"><table class="tbl pay-tbl" data-card-cols="岗位,完成件数,计件薪资(元),待结算(元)">
      <thead><tr>${COLS.map((c) => `<th>${c}</th>`).join("")}</tr></thead>
      <tbody>${list.map(row).join("")}</tbody>
      <tfoot><tr>
        <th colspan="${canSettle ? 7 : 6}">合计 ${list.length} 人</th>
        <th class="num">${money(sum("pieceWage"))}</th>
        <th class="num">${num(sum("doneQty"))}</th>
        <th class="num">${num(sum("noPriceQty"))}</th>
        <th class="num">${money(sum("settled"))}</th>
        <th class="num">${money(sum("unsettled"))}</th>
        <th></th></tr></tfoot>
    </table></div></div>`
    : `<div class="card">${emptyHtml("这段时间还没有工资数据", "payroll")}</div>`}
  </section>`;
}

/* ---------- 结算记录：一次结算一行，可以整条撤销 ---------- */
const SET_RANGES = [["7", "近 7 天"], ["30", "近 1 个月"], ["90", "近 3 个月"], ["", "自定义"]];
function vSettlements() {
  if (!isManager()) return `<div class="card"><div class="empty">仅管理员或主管可访问</div></div>`;
  const p = state.pay, rows = p.settlements;
  const chip = (k, t) => `<button class="${p.setRange === k ? "on" : ""}" onclick="A.setSetRange('${k}')">${t}</button>`;
  const head = `<section class="group"><div class="card"><div class="filters">
    <label class="field wide"><span>结算日期</span><div class="dr-pair">
      ${dateFieldHtml("set-from", p.setFrom, "A.setSetDate('setFrom',this.value)")}<span class="dr-sep">~</span>
      ${dateFieldHtml("set-to", p.setTo, "A.setSetDate('setTo',this.value)")}</div></label>
    <label class="field wide"><span>快捷</span>
      <div class="seg">${SET_RANGES.map(([k, t]) => chip(k, t)).join("")}</div></label>
    <label class="field"><span class="lab-gap">&nbsp;</span><div class="filter-acts">
      <button class="btn mini" onclick="A.reloadSettlements()">搜索</button>
      <button class="btn ghost mini" onclick="A.resetSetFilter()">重置</button></div></label>
  </div></div></section>`;
  if (rows === null) return head + skeletonHtml(3);
  const total = rows.reduce((n, r) => n + (Number(r.amount) || 0), 0);
  // 老结算单没记工期，退回按它的月份显示整月（月末那天按实际天数算，别写死 30）
  const monthEndOf = (m) => {
    const mm = String(m).match(/^(\d{4})-(\d{2})$/);
    return mm ? `${m}-${String(new Date(+mm[1], +mm[2], 0).getDate()).padStart(2, "0")}` : m;
  };
  const period = (r, which) => r[which === "from" ? "period_from" : "period_to"]
    || (r.month ? (which === "from" ? r.month + "-01" : monthEndOf(r.month)) : "—");
  const COLS = ["序号", "结算日期", "姓名", "手机", "开始时间", "结束时间", "结算金额", "结算条数", "操作人", "操作"];
  return head + `
  <section class="group"><div class="sum-bar">
    <div class="sum-item"><div class="sum-num num">${money(total)}</div><div class="sum-label">已结算合计</div></div>
    <div class="sum-item"><div class="sum-num num">${rows.length}</div><div class="sum-label">结算笔数</div></div>
  </div></section>

  <section class="group">
    ${rows.length ? `<div class="card"><div class="tbl-wrap"><table class="tbl pay-tbl">
      <thead><tr>${COLS.map((c) => `<th>${esc(c)}</th>`).join("")}</tr></thead>
      <tbody>${rows.map((r, i) => `<tr>
        <td class="num">${i + 1}</td>
        <td class="num">${esc(fmtDayTime(r.created_at))}</td>
        <td>${esc(r.user_name || "已删除的员工")}</td>
        <td class="num">${esc(r.user_phone || "—")}</td>
        <td class="num">${esc(period(r, "from"))}</td>
        <td class="num">${esc(period(r, "to"))}</td>
        <td class="num">${money(r.amount)}</td>
        <td class="num">${num(r.record_count)}</td>
        <td>${esc(r.operator_name || "—")}</td>
        <td class="pay-ops">${can("pay.cancel")
    ? `<button class="act-btn danger ghost" onclick="A.cancelSettle('${r.id}')">取消结算</button>` : ""}</td>
      </tr>`).join("")}</tbody>
    </table></div></div>`
    : `<div class="card">${emptyHtml("这段时间还没有结算记录", "payroll")}</div>`}
  </section>`;
}

/* ---------- 四个导出 / 打印 ----------
 * 汇总   = 一人一行（页面上看到的那张表）
 * 按床次 = 一张裁床单一行，这张单总共发出去多少计件工资
 * 明细   = 一条打点一行，核对"这笔钱是哪天、哪张单、哪一扎、哪道工序做出来的" */

// 页面上这张表的行（已按计件工资排好序），打印和导出共用
function paySummaryRows() {
  const list = (state.pay.list || []).slice().sort((a, b) => b.pieceWage - a.pieceWage);
  const head = ["序号", "姓名", "手机", "岗位", "部门", "员工状态", "计件薪资", "完成件数", "无单价件数",
    "已结算", "待结算"];
  const body = list.map((it, i) => [i + 1, it.name, it.phone || "", it.roleLabel || "", it.deptName || "",
    it.active ? "在职" : "离职", csvMoney(it.pieceWage), Number(it.doneQty) || 0, Number(it.noPriceQty) || 0,
    csvMoney(it.settled), csvMoney(it.unsettled)]);
  const sum = (k) => csvMoney(list.reduce((n, it) => n + (Number(it[k]) || 0), 0));
  const cnt = (k) => list.reduce((n, it) => n + (Number(it[k]) || 0), 0);
  const total = ["合计", "", "", "", "", "", sum("pieceWage"), cnt("doneQty"), cnt("noPriceQty"),
    sum("settled"), sum("unsettled")];
  return { head, body, total, count: list.length };
}

// 文件名带上实际筛的区间：整月就写月份，否则写起止
const payCsvName = (what) => `${what}_${state.pay.wholeMonth || state.pay.from + "至" + state.pay.to}.csv`;
async function payFetchScans() {
  const d = await api("GET", `/payroll/details?all=1&${payQuery()}`);
  if (!d.rows.length) { toast("这个月没有打点记录"); return null; }
  if (d.truncated) toast(`记录太多，只导出了前 ${d.rows.length} 条`);
  return d.rows;
}

Object.assign(A, {
  payMore(n) { modal({ title: "打印 / 导出", html: `<div class="btn-stack">${payExportBtns(n, "")}</div>`, cancelOnly: true }); },
  // 打印汇总：数据已经在 state 里，不用 await —— 跨过 await 就不再算用户手势，
  // Safari 会把 print() 当成自动打印拦掉（跟 cut_print.js 里同一个坑）
  payPrintSummary() {
    const t = paySummaryRows();
    if (!t.count) return toast("这个月没有工资数据");
    const row = (cells, tag) => `<tr>${cells.map((c, i) =>
      `<${tag} class="${i >= 6 ? "num" : ""}">${esc(String(c))}</${tag}>`).join("")}</tr>`;
    setPageSize("A4 portrait", "0");    // 上一次打菲票可能把纸张设成了 40×60 标签纸
    $("print-root").className = "tpl-report";
    $("print-root").innerHTML = `<div class="rp">
      <h1 class="rp-title">${esc(COMPANY_NAME)} · 工资汇总</h1>
      <div class="rp-sub">${esc(state.pay.from)} ~ ${esc(state.pay.to)} · 共 ${t.count} 人 · 导出于 ${esc(fmtDayTime(Date.now()))}</div>
      <table class="rp-tbl">
        <thead>${row(t.head, "th")}</thead>
        <tbody>${t.body.map((r) => row(r, "td")).join("")}</tbody>
        <tfoot>${row(t.total, "th")}</tfoot>
      </table></div>`;
    window.print();
  },

  payExportSummary() {
    const t = paySummaryRows();
    if (!t.count) return toast("这个月没有工资数据");
    downloadCsv(payCsvName("工资汇总"), [t.head, ...t.body, t.total]);
    toast(`已导出 ${t.count} 人`);
  },

  // 一张裁床单一行：这张单发出去多少工钱、几个人做的、做了多少件
  async payExportByBed() {
    let d;
    try { d = await api("GET", "/payroll/by-order?" + payQuery()); }
    catch (e) { return toast((e && e.error) || "取数据失败"); }
    const rows = d.orders || [];
    if (!rows.length) return toast("这个月没有裁床单工资");
    const head = ["款号", "款名", "制单号", "床次", "裁床日期", "裁床件数",
      "做工件数", "打点次数", "参与人数", "计件薪资", "已结算", "待结算"];
    const body = rows.map((r) => [r.styleCode || "", r.styleName || "", r.docNo || "",
      r.bedNo === null || r.bedNo === undefined ? "" : r.bedNo, r.cutDate || "",
      Number(r.totalQty) || 0, r.qty, r.records, r.workers,
      csvMoney(r.pieceWage), csvMoney(r.settled), csvMoney(r.unsettled)]);
    const tot = (f) => csvMoney(rows.reduce((n, r) => n + f(r), 0));
    body.push(["合计", "", "", "", "", "", rows.reduce((n, r) => n + r.qty, 0),
      rows.reduce((n, r) => n + r.records, 0), "",
      tot((r) => r.pieceWage), tot((r) => r.settled), tot((r) => r.unsettled)]);
    downloadCsv(payCsvName("按床次汇总"), [head, ...body]);
    toast(`已导出 ${rows.length} 张裁床单`);
  },

  // 日产月结账单：一人一组、每天一行，带当日件数/薪资和到这天为止的本月累计，每人末尾一行小计。
  // 跟汇总导出是同一笔账，只是把「一人一行」摊成「一人每天一行」
  async payExportByDay() {
    let d;
    try { d = await api("GET", "/payroll/by-day?" + payQuery()); }
    catch (e) { return toast((e && e.error) || "取数据失败"); }
    const byUser = new Map();
    for (const r of (d.rows || [])) {
      const g = byUser.get(r.userId) || { name: r.name, days: [], qty: 0, pieceWage: 0 };
      g.days.push(r); g.qty += r.qty; g.pieceWage += r.pieceWage;
      byUser.set(r.userId, g);
    }
    const list = [...byUser.values()].sort((a, b) => String(a.name).localeCompare(String(b.name), "zh-CN"));
    if (!list.length) return toast("这段时间没有日产记录");
    const body = [];
    for (const g of list) {
      g.days.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
      // 累计 = 这个人从区间第一天累到当天；姓名每行都写，拿去 Excel 筛选/透视才顺手
      let acc = 0;
      for (const x of g.days) {
        acc += x.pieceWage;
        body.push([g.name, x.date, num(x.qty), csvMoney(x.pieceWage), csvMoney(acc)]);
      }
      body.push([g.name + " 小计", g.days.length + " 天", num(g.qty), csvMoney(g.pieceWage), ""]);
    }
    const days = body.length - list.length;
    const tot = (k) => list.reduce((n, g) => n + (Number(g[k]) || 0), 0);
    body.push([`合计 ${list.length} 人`, "", num(tot("qty")), csvMoney(tot("pieceWage")), ""]);
    downloadCsv(payCsvName("日产月结账单"),
      [["姓名", "日期", "日产件数", "当日薪资", "累计薪资"], ...body]);
    toast(`已导出 ${list.length} 人 · ${days} 个工作日`);
  },

  // 一条打点一行：核对"这笔钱是哪天、哪张单、哪一扎、哪道工序做出来的"
  async payExportDetailScans() {
    const rows = await payFetchScans().catch((e) => { toast((e && e.error) || "取数据失败"); return null; });
    if (!rows) return;
    const head = ["日期", "时间", "员工", "款号", "款名", "制单号", "床次", "扎号", "菲票号",
      "颜色", "尺码", "工序", "件数", "单价", "金额", "结算状态"];
    downloadCsv(payCsvName("计件明细"), [head, ...rows.map((r) => [
      r.date, HHMM(r.created_at), r.user_name, r.style_code || "", r.style_name || "", r.doc_no || "",
      r.bed_no === null || r.bed_no === undefined ? "" : r.bed_no,
      r.bundle_no === null || r.bundle_no === undefined ? "" : r.bundle_no, r.ticket_no || "",
      r.color || "", r.size || "", r.process_name || "",
      Number(r.qty) || 0, csvMoney(r.price), csvMoney(r.amount), r.settled ? "已结算" : "待结算"
    ])]);
    toast(`已导出 ${rows.length} 条打点`);
  },

  // 明细导出 = 一条打点一行（跟参考系统口径一致）
  payExportDetail() { return A.payExportDetailScans(); },

  // 备用：按「员工 × 工序」合并（暂时没有入口，留着给以后的"工序汇总"用）
  async payExportByProcess() {
    const rows = await payFetchScans().catch((e) => { toast((e && e.error) || "取数据失败"); return null; });
    if (!rows) return;
    const byKey = new Map();
    for (const r of rows) {
      const name = r.user_name || "—", proc = r.process_name || "—";
      const key = name + "\u0000" + proc;
      const g = byKey.get(key) || { name, proc, times: 0, qty: 0, amount: 0, settled: 0 };
      g.times += 1;
      g.qty += Number(r.qty) || 0;
      g.amount += Number(r.amount) || 0;
      if (r.settled) g.settled += Number(r.amount) || 0;
      byKey.set(key, g);
    }
    // 先按人、再按金额从多到少，一个人的几道工序排在一起
    const list = [...byKey.values()].sort((a, b) =>
      a.name === b.name ? b.amount - a.amount : a.name.localeCompare(b.name, "zh-CN"));
    const head = ["员工", "工序", "打点次数", "件数", "金额", "已结算", "待结算"];
    const body = list.map((g) => [g.name, g.proc, g.times, g.qty,
      csvMoney(g.amount), csvMoney(g.settled), csvMoney(g.amount - g.settled)]);
    const tot = (f) => csvMoney(list.reduce((n, g) => n + f(g), 0));
    body.push(["合计", "", list.reduce((n, g) => n + g.times, 0), list.reduce((n, g) => n + g.qty, 0),
      tot((g) => g.amount), tot((g) => g.settled), tot((g) => g.amount - g.settled)]);
    downloadCsv(payCsvName("工序汇总"), [head, ...body]);
    toast(`已导出 ${list.length} 行`);
  },

  // 改筛选就重拉；日期改了要连带把 month 对齐，别的薪资页共用它
  setPayFilter(k, v) {
    const p = state.pay;
    if ((k === "from" || k === "to") && !v) return;
    p[k] = v;
    if (p.from > p.to) { if (k === "from") p.to = p.from; else p.from = p.to; }
    p.month = p.from.slice(0, 7);
    // 薪资四页共用这个区间：改了就把各自的缓存清掉，当前停在哪页就重拉哪页
    p.editing = ""; p.list = null; p.picked = [];
    Object.assign(state.rep, { orders: null, detail: null, emp: null });
    render();
    loadView(route.v).then(render).catch((e) => { render(); toast((e && e.error) || "加载失败"); });
  },
  resetPayFilter() {
    Object.assign(state.pay, { userId: "", role: "", deptId: "", orderId: "", styleId: "",
      from: monthStr() + "-01", to: monthEndStr(), month: monthStr(), editing: "", list: null, picked: [] });
    Object.assign(state.rep, { orders: null, detail: null, emp: null });
    render();
    loadView(route.v).then(render).catch((e) => { render(); toast((e && e.error) || "加载失败"); });
  },
  // 单人工资条：拉他这段时间的打点，按工序合并后打一张条
  async payPrintOne(userId) {
    const it = (state.pay.list || []).find((x) => x.userId === userId);
    if (!it) return;
    let d;
    try {
      d = await api("GET", `/payroll/details?all=1&userId=${encodeURIComponent(userId)}&from=${state.pay.from}&to=${state.pay.to}`);
    } catch (e) { return toast((e && e.error) || "取数据失败"); }
    const by = new Map();
    for (const r of d.rows) {
      const k = r.process_name || "自由打点";
      const g = by.get(k) || { proc: k, qty: 0, amount: 0 };
      g.qty += Number(r.qty) || 0; g.amount += Number(r.amount) || 0;
      by.set(k, g);
    }
    const rows = [...by.values()].sort((a, b) => b.amount - a.amount);
    const line = (k, v) => `<tr><th>${esc(k)}</th><td class="num">${esc(v)}</td></tr>`;
    setPageSize("A4 portrait", "0");
    $("print-root").className = "tpl-report";
    $("print-root").innerHTML = `<div class="rp">
      <h1 class="rp-title">${esc(COMPANY_NAME)} · 工资条</h1>
      <div class="rp-sub">${esc(it.name)}${it.roleLabel ? " · " + esc(it.roleLabel) : ""}${
        it.deptName ? " · " + esc(it.deptName) : ""} · ${esc(state.pay.from)} ~ ${esc(state.pay.to)}</div>
      <table class="rp-tbl">
        <thead><tr><th>工序</th><th class="num">件数</th><th class="num">金额(元)</th></tr></thead>
        <tbody>${rows.map((g) => `<tr><td>${esc(g.proc)}</td>
          <td class="num">${num(g.qty)}</td><td class="num">${money(g.amount)}</td></tr>`).join("")}</tbody>
        <tfoot><tr><th>合计</th><th class="num">${num(it.doneQty)}</th><th class="num">${money(it.pieceWage)}</th></tr></tfoot>
      </table>
      <table class="rp-tbl rp-kv">
        ${line("计件薪资", money(it.pieceWage))}
        ${line("已结算", money(it.settled))}
        ${line("待结算", money(it.unsettled))}
      </table>
      <div class="rp-sign">员工签字：__________________　　日期：__________</div>
    </div>`;
    window.print();
  },

  // 结算一个人：说清楚结多少钱，确认后这个月他所有还没结的打点记录一次性标为已结
  settlePay(userId) {
    const it = (state.pay.list || []).find(x => x.userId === userId); if (!it) return;
    modal({
      title: "结算工资", okText: "结算",
      body: `把 ${it.name} 在 ${state.pay.from} ~ ${state.pay.to} 的待结算 ${money(it.unsettled)} 标记为已结算。结算后新打的点会算进下一次。`,
      onOk: () => run(() => api("POST", "/payroll/settle",
        { userId, from: state.pay.from, to: state.pay.to }), "已结算")
    });
  },
  // 结算记录的「结算日期」区间：快捷键填日期，自定义就自己挑
  reloadSettlements() {
    state.pay.settlements = null; render();
    loadView("settlements").then(render).catch((e) => { render(); toast((e && e.error) || "加载失败"); });
  },
  setSetRange(k) {
    const p = state.pay;
    p.setRange = k;
    if (k) { p.setFrom = daysAgoStr(Number(k)); p.setTo = todayStr(); }
    A.reloadSettlements();
  },
  setSetDate(which, v) {
    if (!v) return;
    state.pay[which] = v; state.pay.setRange = "";
    A.reloadSettlements();
  },
  resetSetFilter() {
    Object.assign(state.pay, { setRange: "30", setFrom: "", setTo: "" });
    A.reloadSettlements();
  },
  // 表头/行里的勾选框。勾了就只结勾的，一个没勾就还是结全部待结的
  payPick(userId) {
    const picked = state.pay.picked, i = picked.indexOf(userId);
    if (i >= 0) picked.splice(i, 1); else picked.push(userId);
    render();
  },
  payPickAll() {
    const p = state.pay, pending = (p.list || []).filter(it => it.unsettled > 0);
    p.picked = p.picked.length === pending.length ? [] : pending.map(it => it.userId);
    render();
  },
  settleAll() {
    const p = state.pay;
    const pending = (p.list || []).filter(it => it.unsettled > 0);
    const pick = pending.filter(it => p.picked.includes(it.userId));
    const targets = pick.length ? pick : pending;
    if (!targets.length) return toast("没有待结算的工资");
    const total = targets.reduce((n, it) => n + it.unsettled, 0);
    modal({
      title: pick.length ? "结算选中的人" : "批量结算", okText: `结算 ${targets.length} 人`,
      body: `把 ${p.from} ~ ${p.to} 这 ${targets.length} 个人的待结算合计 ${money(total)} 一次性标记为已结算。`,
      onOk: () => run(() => api("POST", "/payroll/settle",
        { userIds: targets.map(it => it.userId), from: p.from, to: p.to })
        .then(r => { p.picked = []; return r; }), "已结算")
    });
  },
  cancelSettle(id) {
    const r = (state.pay.settlements || []).find(x => x.id === id); if (!r) return;
    modal({
      title: "取消结算", danger: true, okText: "取消结算",
      body: `${r.user_name || "该员工"}这笔 ${money(r.amount)}（${r.record_count} 条）会退回待结算。`,
      onOk: () => run(() => api("DELETE", "/payroll/settlements/" + id), "已退回待结算")
    });
  },
});
