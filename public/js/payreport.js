"use strict";
// 三张薪资报表：按裁床单看（每张单发了多少钱）、计件薪资明细（一个员工一行）、
// 打点明细（一条打点一行，从前两页点进来）。
// 日期区间跟「薪资列表」共用 state.pay.from/to，几个页面来回跳不会各记各的区间。

/* ---- 进页面前拉数据 ---- */
LOADERS.paybed = async () => {
  const r = state.rep;
  const q = new URLSearchParams({ from: state.pay.from, to: state.pay.to });
  if (r.bedKw.trim()) q.set("bedKw", r.bedKw.trim());
  if (r.styleKw.trim()) q.set("styleKw", r.styleKw.trim());
  state.rep.orders = (await api("GET", "/payroll/by-order?" + q)).orders || [];
};
// 计件薪资明细跟薪资列表是同一笔账（/payroll/summary），只是列不同、不带结算操作
LOADERS.paydetail = async () => {
  const sum = await api("GET", `/payroll/summary?from=${state.pay.from}&to=${state.pay.to}`);
  state.rep.emp = sum.list || [];
  state.rep.empTotals = sum.totals || null;
};
LOADERS.payflow = async () => {
  const r = state.rep;
  const q = new URLSearchParams({ from: state.pay.from, to: state.pay.to, page: r.page });
  if (route.id) q.set("orderId", route.id);
  if (r.userId) q.set("userId", r.userId);
  if (r.status) q.set("status", r.status);
  if (r.kw.trim()) q.set("kw", r.kw.trim());
  state.rep.detail = await api("GET", "/payroll/details?" + q.toString());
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
    <label class="field"><span>&nbsp;</span><div class="filter-acts">
      <button class="btn mini" onclick="A.applyPbFilter()">搜索</button>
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
          <button class="act-btn ghost" onclick="go('payflow','${o.orderId || "none"}')">查看明细</button>
        </td></tr>`).join("")}</tbody>
      <tfoot><tr>
        <th colspan="6">合计 ${list.length} 张</th>
        <th class="num">${money(sum("pieceWage"))}</th>
        <th class="num">${money(sum("settled"))}</th>
        <th class="num">${money(sum("unsettled"))}</th>
        <th class="num">${num(sum("qty"))}</th>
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
    <label class="field"><span>&nbsp;</span><div class="filter-acts">
      <button class="btn mini" onclick="A.applyPeKw()">搜索</button>
      <button class="btn ghost mini" onclick="A.resetPeFilter()">重置</button></div></label>
  </div></div></section>`;
  if (r.emp === null) return head + skeletonHtml(5);
  const kw = normText(r.empKw);
  const list = (kw ? rankFilter(r.emp, kw, (x) => [x.name, x.phone]) : r.emp.slice())
    .sort((a, b) => b.pieceWage - a.pieceWage);
  const t = r.empTotals || { pieceWage: 0, settled: 0, unsettled: 0 };
  const sum = (k) => list.reduce((n, x) => n + (Number(x[k]) || 0), 0);
  const COLS = ["序号", "员工", "状态", "入职时间", "手机号", "累计完成件数", "无单价件数", "薪资(元)", "操作"];
  return head + `
  <section class="group"><div class="ov-card">
    <div class="ov-label">总薪资</div>
    <div class="ov-value num">${money(t.pieceWage)}</div>
    <div class="ov-sub">累计完成件数 ${num(sum("doneQty"))} · 无单价件数 ${num(sum("noPriceQty"))}
      · 已结算 ${money(t.settled)} · 待结算 ${money(t.unsettled)}</div>
  </div></section>

  <section class="group">
    ${list.length ? `<div class="card"><div class="tbl-wrap"><table class="tbl pay-tbl">
      <thead><tr>${COLS.map((c) => `<th>${esc(c)}</th>`).join("")}</tr></thead>
      <tbody>${list.map((x, i) => `<tr>
        <td class="num">${i + 1}</td>
        <td>${esc(x.name)}</td>
        <td><span class="tag ${x.active ? "ok" : "off"}">${x.active ? "在职" : "离职"}</span></td>
        <td class="num">${esc(x.joinedAt ? fmtDayTime(x.joinedAt) : "—")}</td>
        <td class="num">${esc(x.phone || "—")}</td>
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

/* ---------- 打点明细：一条打点一行 ----------
 * 从「计件薪资明细」或「按裁床单查看」点进来。route.id 是裁床单 id（none = 自由打点），不带就是全部。 */
const PAY_STATUS = [["", "全部"], ["unsettled", "待结算"], ["settled", "已结算"]];
function vPayFlow() {
  if (!isManager()) return `<div class="card"><div class="empty">仅管理员或主管可访问</div></div>`;
  const r = state.rep;
  const head = listBarHtml({ search: { id: "pd-kw", value: r.kw, ph: "搜姓名 / 款号 / 工序 / 制单号 / 菲票号", handler: "A.setPdKw" } })
    + `<section class="group"><div class="card"><div class="filters">
      ${payRangeFieldsHtml("pd")}
      <label class="field"><span>状态</span>${selectHtml("pd-status", PAY_STATUS, r.status, "A.setPdStatus(this.value)")}</label>
      ${route.id ? `<label class="field"><span>范围</span>
        <button class="btn ghost mini block" onclick="go('payflow')">这张裁床单 · 点此看全部</button></label>` : ""}
      ${r.userId ? `<label class="field"><span>员工</span>
        <button class="btn ghost mini block" onclick="A.clearPdUser()">${esc(payUserName(r.userId))} · 点此看全部</button></label>` : ""}
    </div></div></section>`;

  const d = r.detail;
  if (d === null) return head + skeletonHtml(5);
  const pages = Math.max(1, Math.ceil(d.total / (d.pageSize || 50)));
  return head + `
  <section class="group"><div class="sum-bar">
    <div class="sum-item"><div class="sum-num num">${money(d.sum.pieceWage)}</div><div class="sum-label">计件合计</div></div>
    <div class="sum-item"><div class="sum-num num">${money(d.sum.settled)}</div><div class="sum-label">已结算</div></div>
    <div class="sum-item"><div class="sum-num num">${money(d.sum.unsettled)}</div><div class="sum-label">待结算</div></div>
  </div></section>

  <section class="group">
    ${d.rows.length ? `<div class="card"><div class="tbl-wrap"><table class="tbl pay-tbl">
      <thead><tr>${["序号", "时间", "员工", "工序", "款号", "床次", "扎号", "菲票号", "颜色/尺码",
    "件数", "单价", "金额(元)", "状态"].map((c) => `<th>${esc(c)}</th>`).join("")}</tr></thead>
      <tbody>${d.rows.map((x, i) => `<tr>
        <td class="num">${(d.page - 1) * (d.pageSize || 50) + i + 1}</td>
        <td class="num">${esc(fmtDayTime(x.created_at))}</td>
        <td>${esc(x.user_name || "—")}</td>
        <td>${esc(x.process_name || "自由打点")}</td>
        <td>${esc(x.style_code || "—")}</td>
        <td class="num">${esc(String(x.bed_no || "—"))}</td>
        <td class="num">${esc(String(x.bundle_no || "—"))}</td>
        <td class="num">${esc(String(x.ticket_no || "—"))}</td>
        <td>${esc([x.color, x.size].filter(Boolean).join(" / ") || "—")}</td>
        <td class="num">${num(x.qty)}</td>
        <td class="num">${num(x.price)}</td>
        <td class="num">${money(x.amount)}</td>
        <td><span class="tag ${x.settled ? "ok" : "warn"}">${x.settled ? "已结算" : "待结算"}</span></td>
      </tr>`).join("")}</tbody>
    </table></div></div>`
    : `<div class="card">${emptyHtml(r.kw || r.status ? "没有匹配的明细" : "这段时间还没有打点明细", "payroll")}</div>`}
    ${pagerHtml(d.total, d.page, pages, "A.setPdPage")}
  </section>`;
}

/* ---- 按钮动作（onclick 里的 A.xxx） ---- */
async function reloadDetail() { state.rep.detail = null; render(); await loadView("payflow"); render(); }
const payUserName = (id) => {
  const u = ((state.pay.opts || {}).users || []).find((x) => x.id === id);
  return u ? u.name : "指定员工";
};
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
    Object.assign(state.rep, { empKw: "", emp: null });
    Object.assign(state.pay, { from: monthStr() + "-01", to: monthEndStr() });
    render();
    loadView("paydetail").then(render).catch((e) => { render(); toast((e && e.error) || "加载失败"); });
  },
  // 「薪资明细」：带着这个人跳到打点明细
  payFlowOf(userId) {
    Object.assign(state.rep, { userId, page: 1, detail: null, kw: "", status: "" });
    go("payflow");
  },
  clearPdUser() { state.rep.userId = ""; state.rep.page = 1; reloadDetail(); },
  setPdStatus(v) { state.rep.status = v; state.rep.page = 1; reloadDetail(); },
  setPdKw: debouncedSearch("_pdT", "pd-kw", 300, (v) => { state.rep.kw = v; state.rep.page = 1; }, () => loadView("payflow")),
  setPdPage(n) { state.rep.page = Math.max(1, n); reloadDetail(); window.scrollTo(0, 0); }
});

/* ---------- 薪资管理 › 日产月结账单 ----------
 * 一人一组，组里每天一行：这天做了多少件、多少钱，再加一列到这天为止本月累计多少钱，
 * 每人末尾一行小计。跟薪资列表是同一笔账（都从打点记录现算），只是汇总维度换成「人 × 天」。 */
LOADERS.payday = async () => {
  const q = new URLSearchParams({ from: state.pay.from, to: state.pay.to });
  state.rep.day = (await api("GET", "/payroll/by-day?" + q)).rows || [];
};

// 后端给的是一人一天一行，这里按人分组、组内按日期排，顺手把「累计薪资」累出来
function payDayGroups() {
  const kw = normText(state.rep.dayKw);
  const byUser = new Map();
  for (const r of (state.rep.day || [])) {
    const g = byUser.get(r.userId)
      || { userId: r.userId, name: r.name, phone: r.phone, active: r.active, days: [], qty: 0, pieceWage: 0 };
    g.days.push(r); g.qty += r.qty; g.pieceWage += r.pieceWage;
    byUser.set(r.userId, g);
  }
  let list = [...byUser.values()];
  if (kw) list = rankFilter(list, kw, (x) => [x.name, x.phone]);
  list.sort((a, b) => String(a.name).localeCompare(String(b.name), "zh-CN"));
  for (const g of list) {
    g.days.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    let acc = 0;
    for (const d of g.days) { acc += d.pieceWage; d.acc = acc; }
  }
  return list;
}

// 账单的行，页面 / 导出 / 打印三处共用。cells 里是裸数字，各自按需要格式化
const PDAY_HEAD = ["姓名", "日期", "日产件数", "当日薪资", "累计薪资"];
const PDAY_MONEY = [3, 4];
function payDayRows() {
  const list = payDayGroups();
  const rows = [];
  for (const g of list) {
    // 姓名每行都写：手机端一行一卡、卡片标题取的就是姓名那一格，空着就看不出是谁的；
    // 导出的表格也是每行自带姓名，拿去 Excel 筛选/透视才顺手
    g.days.forEach((d) => rows.push({ kind: "day",
      cells: [g.name, d.date, num(d.qty), d.pieceWage, d.acc] }));
    rows.push({ kind: "sum",
      cells: [g.name + " 小计", g.days.length + " 天", num(g.qty), g.pieceWage, ""] });
  }
  const tot = (k) => list.reduce((n, g) => n + (Number(g[k]) || 0), 0);
  const total = { kind: "total",
    cells: [`合计 ${list.length} 人`, "", num(tot("qty")), tot("pieceWage"), ""] };
  return { rows, total, count: list.length, days: rows.filter((r) => r.kind === "day").length };
}
// 导出 / 打印用：金额写成两位小数的裸数字（Excel 才认成数值）
const payDayText = (cells) => cells.map((c, i) =>
  (PDAY_MONEY.includes(i) && typeof c === "number" ? csvMoney(c) : c));

function vPayDay() {
  if (!isManager()) return `<div class="card"><div class="empty">仅管理员或主管可访问</div></div>`;
  const r = state.rep;
  const head = `<section class="group"><div class="card"><div class="filters">
    <label class="field wide"><span>信息</span>
      <input class="in" id="pday-kw" value="${esc(r.dayKw)}" placeholder="请输入姓名、手机号"
        onchange="A.applyPdayKw(this.value)"></label>
    ${payRangeFieldsHtml("pday")}
    <label class="field"><span>&nbsp;</span><div class="filter-acts">
      <button class="btn mini" onclick="A.applyPdayKw()">搜索</button>
      <button class="btn ghost mini" onclick="A.resetPdayFilter()">重置</button></div></label>
  </div></div></section>`;
  if (r.day === null) return head + skeletonHtml(5);
  const t = payDayRows();
  // 小计行的格子按本列的表头读不通（「当日薪资」其实是这个人的小计），手机端一行一卡
  // 要靠 data-l 当列名，所以这行自己写列名
  const SUM_L = ["", "天数", "日产件数", "小计薪资", ""];
  const cell = (c, i, tag, sum) => `<${tag} class="${i ? "num" : ""}"${sum && SUM_L[i] ? ` data-l="${SUM_L[i]}"` : ""}>${
    PDAY_MONEY.includes(i) && typeof c === "number" ? money(c) : esc(String(c))}</${tag}>`;
  return head + `
  <section class="group"><div class="sum-bar">
    <div class="sum-item"><div class="sum-num num">${money(t.total.cells[3])}</div><div class="sum-label">计件薪资</div></div>
    <div class="sum-item"><div class="sum-num num">${num(t.total.cells[2])}</div><div class="sum-label">日产件数</div></div>
    <div class="sum-item"><div class="sum-num num">${t.count}</div><div class="sum-label">人数</div></div>
  </div></section>

  <section class="group"><div class="btn-row" style="padding-left:0;padding-right:0">
    <button class="btn ghost block" ${t.count ? "" : "disabled"} onclick="A.payDayPrint()">打印账单</button>
    <button class="btn ghost block" ${t.count ? "" : "disabled"} onclick="A.payDayExport()">导出账单</button>
  </div></section>

  <section class="group">
    <div class="group-title">${esc(state.pay.from)} ~ ${esc(state.pay.to)}${
    t.count ? ` · ${t.count} 人 · ${t.days} 个工作日` : ""}</div>
    ${t.count ? `<div class="card"><div class="tbl-wrap"><table class="tbl pay-tbl">
      <thead><tr>${PDAY_HEAD.map((c) => `<th>${esc(c)}</th>`).join("")}</tr></thead>
      <tbody>${t.rows.map((row) => `<tr class="${row.kind === "sum" ? "pay-sum" : ""}">${
    row.cells.map((c, i) => cell(c, i, "td", row.kind === "sum")).join("")}</tr>`).join("")}</tbody>
      <tfoot><tr>${t.total.cells.map((c, i) => cell(c, i, "th")).join("")}</tr></tfoot>
    </table></div></div>`
    : `<div class="card">${emptyHtml(r.dayKw ? "没有匹配的员工" : "这段时间还没有日产记录", "payroll")}</div>`}
  </section>`;
}

Object.assign(A, {
  // 姓名/手机号在本地筛（一个月就几十上百人，不值得再打一次接口）
  applyPdayKw(v) {
    state.rep.dayKw = String(v === undefined ? val("pday-kw") : v).trim();
    render();
  },
  resetPdayFilter() {
    Object.assign(state.rep, { dayKw: "", day: null });
    Object.assign(state.pay, { from: monthStr() + "-01", to: monthEndStr() });
    render();
    loadView("payday").then(render).catch((e) => { render(); toast((e && e.error) || "加载失败"); });
  },

  payDayExport() {
    const t = payDayRows();
    if (!t.count) return toast("这段时间没有日产记录");
    downloadCsv(payCsvName("日产月结账单"),
      [PDAY_HEAD, ...t.rows.map((r) => payDayText(r.cells)), payDayText(t.total.cells)]);
    toast(`已导出 ${t.count} 人 · ${t.days} 行`);
  },

  // 数据已经在 state 里，中间不能 await：跨过 await 就不算用户手势，Safari 会拦掉 print()
  payDayPrint() {
    const t = payDayRows();
    if (!t.count) return toast("这段时间没有日产记录");
    const row = (cells, tag) => `<tr>${payDayText(cells).map((c, i) =>
      `<${tag} class="${i ? "num" : ""}">${esc(String(c))}</${tag}>`).join("")}</tr>`;
    setPageSize("A4 portrait", "0");    // 上一次打菲票可能把纸张设成了 40×60 标签纸
    $("print-root").className = "tpl-report";
    $("print-root").innerHTML = `<div class="rp">
      <h1 class="rp-title">${esc(COMPANY_NAME)} · 日产月结账单</h1>
      <div class="rp-sub">${esc(state.pay.from)} ~ ${esc(state.pay.to)} · 共 ${t.count} 人 · 打印于 ${esc(fmtDayTime(Date.now()))}</div>
      <table class="rp-tbl">
        <thead>${row(PDAY_HEAD, "th")}</thead>
        <tbody>${t.rows.map((r) => row(r.cells, r.kind === "sum" ? "th" : "td")).join("")}</tbody>
        <tfoot>${row(t.total.cells, "th")}</tfoot>
      </table></div>`;
    window.print();
  }
});
