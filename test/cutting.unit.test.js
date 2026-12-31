"use strict";
// 纯函数单测：不起服务、不连库，直接 require 模块跑。
const path = require("path");
const { planBundles, duplicateBundleNos, gridOf } = require(path.join(__dirname, "..", "server", "cutting"));
const { resolvePrice, visibleTo, priceHidden } = require(path.join(__dirname, "..", "server", "pricing"));
const { cnDayStr, isDay, cnDayStart } = require(path.join(__dirname, "..", "server", "daytime"));
let pass = 0, fail = 0;
const ok = (c, n) => { if (c) { pass++; console.log("PASS " + n); } else { fail++; console.log("FAIL " + n); } };

const line = (...qs) => qs.map((qty) => (qty ? { qty } : null));
const nos = (r) => r.bundles.map((b) => `${b.row}.${b.col}=${b.bundleNo}`).join(",");

// —— 一行一层、一格一扎，扎号按列往下编（跟参考系统真实单的编号对过） ——
{
  // 同色两层、XS 和 XL 各占两列
  const r = planBundles({
    rows: [{ color: "香芋" }, { color: "香芋" }], cols: ["XS", "XS", "S", "M", "L", "XL", "XL"],
    cells: [line(16, 16, 16, 16, 16, 16, 16), line(37, 37, 37, 37, 37, 37, 37)]
  });
  const row = (n) => r.bundles.filter((b) => b.row === n);
  ok(row(1).map((b) => b.bundleNo).join(",") === "1,3,5,7,9,11,13", "第 1 层扎号 1,3,5…：先往下再往右");
  ok(row(2).map((b) => b.bundleNo).join(",") === "2,4,6,8,10,12,14", "第 2 层扎号 2,4,6…");
  ok(row(1).every((b) => b.vatNo === "1") && row(2).every((b) => b.vatNo === "2"), "层号 = 第几行，同一行共用一个");
  ok(r.totalBundles === 14 && r.totalQty === 7 * 16 + 7 * 37, "14 扎，件数合计对得上");
}
{
  const base = { rows: [{ color: "A" }, { color: "B", vatNo: "G7" }], cols: ["S", "M"], cells: [line(10, 30), line(0, 40)] };
  ok(nos(planBundles(base)) === "1.1=1,1.2=3,2.2=4", "空格子不出票，但占着号");
  ok(nos(planBundles(Object.assign({ startNo: 10 }, base))) === "1.1=10,1.2=12,2.2=13", "从 10 扎起");
  ok(planBundles(base).bundles.map((b) => b.vatNo).join(",") === "1,1,G7", "自定义缸号盖过行号");
}

// —— 自定义扎号跟自动编号撞了要能查出来 ——
{
  const plan = (no) => planBundles({ rows: [{ color: "A" }, { color: "B" }], cols: ["S"], cells: [[{ qty: 10, no }], [{ qty: 20 }]] });
  ok(plan(101).bundles[0].bundleNo === 101 && !duplicateBundleNos(plan(101).bundles).length, "自定义扎号生效，不误报重号");
  ok(duplicateBundleNos(plan(2).bundles).join(",") === "2", "撞号能查出来");
}

// —— 老单没存行列：按同色同码第几扎排回去 ——
{
  const b = (bundle_no, color, size) => ({ bundle_no, color, size });
  const g = gridOf(null, [b(1, "A", "S"), b(2, "B", "S"), b(3, "A", "S"), b(4, "A", "M")]);
  ok(g.rows.map((r) => r.color).join(",") === "A,B,A" && g.cols.join(",") === "S,M" && g.legacy, "老单还原出 3 行 2 列");
  ok(g.cells.map((r) => r.map((x) => (x ? x.bundle_no : "-")).join("")).join("/") === "14/2-/3-", "每扎都落在自己那一格，一扎不丢");
}

// —— 工价解析：命中模式取专价，缺键回退默认价 ——
ok(resolvePrice({ price_mode: "role", unit_price: 1, prices: { tech_lead: 3 } }, { role: "tech_lead", size: "S" }) === 3, "分岗模式取岗位价");
ok(resolvePrice({ price_mode: "role", unit_price: 1, prices: { tech_lead: 3 } }, { role: "worker", size: "S" }) === 1, "分岗缺该岗位回退默认价");
ok(resolvePrice({ price_mode: "size", unit_price: 1, prices: '{"S":2.5}' }, { role: "worker", size: "S" }) === 2.5, "分码模式取尺码价（prices 是 JSON 字符串）");
ok(resolvePrice({ price_mode: "size", unit_price: 1, prices: '{"S":2.5}' }, { role: "worker", size: "M" }) === 1, "分码缺该尺码回退默认价");
ok(resolvePrice({ price_mode: "default", unit_price: 1.2, prices: null }, { role: "worker", size: "S" }) === 1.2, "默认模式取默认价");
ok(resolvePrice({ price_mode: "default", unit_price: null, prices: null }, {}) === 0, "没价就是 0，不是 NaN");

// —— 可见岗位 ——
ok(visibleTo({ visible_roles: null }, "worker") === true, "未限制岗位 = 所有岗位可见");
ok(visibleTo({ visible_roles: "[]" }, "worker") === true, "空数组 = 所有岗位可见");
ok(visibleTo({ visible_roles: '["tech_lead"]' }, "worker") === false, "限制岗位后其他岗位不可见");
ok(visibleTo({ visible_roles: '["tech_lead"]' }, "tech_lead") === true, "限制岗位内的岗位可见");

// —— 中国时区日期（cnDayStr）：不能直接截 UTC 的 toISOString() ——
// UTC 16:30 = 中国时间次日 00:30，已经跨到"第二天"
ok(cnDayStr(new Date("2026-09-09T16:30:00Z")) === "2026-09-10", "UTC 16:30 落在中国的第二天");
// UTC 02:00 = 中国时间 10:00，还是同一天，不跨天
ok(cnDayStr(new Date("2026-09-09T02:00:00Z")) === "2026-09-09", "UTC 02:00 不跨天，仍是当天");

// —— 日期校验：真实存在的 YYYY-MM-DD 才收 ——
ok(isDay("2026-02-28") && !isDay("2026-02-30") && !isDay("9月1号") && !isDay("") && !isDay({ a: 1 }), "乱写的日期不收");
ok(cnDayStart("2026-09-10") === Date.parse("2026-09-09T16:00:00Z"), "中国零点 = 前一天 UTC 16:00");

// —— 哪道工序的价要藏 ——
ok(priceHidden({ show_price: 0 }, "worker"), "勾了隐藏工价的工序，计件工看不到价");
ok(!priceHidden({ show_price: 1, visible_roles: null }, "worker"), "没勾隐藏的照常看得到");

// —— 前端公用函数（浏览器脚本，放进 vm 里跑）——
{
  const fs = require("fs"), vm = require("vm");
  const src = (f) => fs.readFileSync(path.join(__dirname, "..", "public", "js", f), "utf8");
  let csv = "";
  const el = { click() {}, remove() {}, style: {} };
  const ctx = vm.createContext({
    Blob: class { constructor(p) { csv = p.join(""); } }, URL: { createObjectURL: () => "", revokeObjectURL() {} }, setTimeout: () => 0,
    clearTimeout() {}, window: { addEventListener() {} }, navigator: {}, localStorage: { getItem: () => null }, matchMedia: () => ({ matches: false, addEventListener() {} }),
    document: { createElement: () => el, body: { appendChild() {} }, addEventListener() {}, getElementById: () => null, querySelector: () => null },
    LOADERS: {}, A: {}, COMPANY_NAME: "", state: { td: {} }
  });
  vm.runInContext(src("util.js"), ctx);
  vm.runInContext(src("tick_design.js"), ctx);
  const run = (code) => vm.runInContext(code, ctx);

  run(`downloadCsv("a.csv", [["=1+1", "+86", "@x", "-5.20", "a,b", null]])`);
  ok(csv.replace(/^\uFEFF/, "") === `'=1+1,'+86,'@x,-5.20,"a,b",`, "导出：公式开头的内容加单引号，负数金额不动，逗号有引号");

  // 手机设成美国时区，日期照样按中国时间
  const tz = process.env.TZ;
  process.env.TZ = "America/New_York";
  ok(run(`cnDay(Date.parse("2026-09-09T16:30:00Z"))`) === "2026-09-10", "前端日期按中国时间，不跟着手机时区走");
  ok(run("todayStr()") === cnDayStr(new Date()), "前后端的「今天」是同一天");
  if (tz === undefined) delete process.env.TZ; else process.env.TZ = tz;

  ok(run(`readTpl({ items: [{ type: "script" }] })`) === null && run("readTpl(null)") === null, "导入菲票：没有能用的组件就不收");
  const t = run(`readTpl({ id: "旧的", name: "导入", widthMm: 9999, items: [{ type: "text", text: "甲", fontSize: "x" }, { type: "field", field: "不存在" }] })`);
  ok(t.items.length === 1 && t.widthMm === 300 && !t.id && t.items[0].fontSize === 9, "导入菲票：认不出的丢掉，尺寸收进范围，不带原来的 id");
}

// —— 网慢时连点两个款式：先点的 A 最后才回来，不许覆盖 B（否则一保存就把 A 的工序写进 B）——
(async () => {
  const fs = require("fs"), vm = require("vm"), wait = {};
  const src = (f) => fs.readFileSync(path.join(__dirname, "..", "public", "js", f), "utf8");
  const ctx = vm.createContext({
    LOADERS: {}, A: {}, esc: String, debouncedSearch: () => () => {}, COMPANY_NAME: "", route: {}, navSeq: 0, state: { styles: [{ id: "A" }, { id: "B" }], td: {}, rep: {}, pay: {}, scan: {} },
    getDailyWage: async () => ({ value: 100 }),
    api: (m, u) => /^\/(roles|ticket-templates)/.test(u) ? Promise.resolve({}) : new Promise((r) => { wait[u] = r; })
  });
  for (const f of ["proc_editor.js", "styles.js", "tick_design.js", "cut_print.js"]) vm.runInContext(src(f), ctx);
  // 先开 A 再开 B，B 先回、A 后回
  const race = async (view, url, reply) => {
    const open = (id) => { ctx.route = { v: view, id }; ctx.navSeq++; return ctx.LOADERS[view](); };
    const a = open("A"), b = open("B");
    wait[url("B")](reply("B")); await b;
    wait[url("A")](reply("A")); await a;
  };
  await race("styleprocs", (id) => `/styles/${id}/processes`, (id) => ({ list: [{ name: id + "工序", unit_price: 1, daily_quota: 909 }] }));
  ok(ctx.state.pe.styleId === "B" && ctx.state.pe.items[0].name === "B工序", "修改工序：晚到的 A 款不会盖掉 B 款");
  ok(ctx.state.pe.items[0].dailyQuota === 909, "修改工序：日定额带进编辑器，保存时不会被清空");
  await race("cutprint", (id) => "/cut-orders/" + id, (id) => ({ order: { id }, bundles: [] }));
  ok(ctx.state.cp.orderId === "B" && ctx.state.cp.order.id === "B", "打印菲票：抬头和扎号始终是同一张单");

  // —— 默认菲票：竖版 40×80，字段顺序跟车间样票一致 ——
  ok(ctx.state.cp.template === "label40x80", "没设默认模板时用竖版菲票");
  const tk = vm.runInContext(`ticketHtml(designedTpl("label40x80"), { order: { style_code: "FC3420", bed_no: 7 },
    bundle: { bundle_no: 1, color: "311伊顿蓝", qty: 1404, size: "2XL", ticket_no: 183186, qrSvg: "<svg/>" }, extra: { companyName: "公司" } }, { print: true })`, ctx);
  ok(/width:40mm;height:80mm/.test(tk), "菲票是竖的 40×80mm");
  ok(tk.replace(/<svg\/>/, "[码]").replace(/<[^>]+>/g, " ").trim().split(/\s+/).join("|")
    === "公司|款号:FC3420|床次:7|扎号:1|层号:1|颜色:311伊顿蓝|数量:1404|[码]|2XL|183186", "字段和顺序跟样票一致");

  // —— 筛床次后马上重置，床次那次请求晚到：不许盖掉整月的列表；结算只认列表当时的条件 ——
  const later = () => { let go; const p = new Promise((r) => { go = r; }); return { p, go }; };
  const reqs = [], sent = [], pay = vm.createContext({
    A: {}, LOADERS: {}, URLSearchParams, toast() {}, money: String, render() {}, guard: (k, f) => f(),
    state: { pay: { from: "2026-03-01", to: "2026-03-31", orderId: "床次一", opts: { depts: [{ id: "d", name: "裁剪部" }] }, picked: [] }, rep: {} }
  });
  vm.runInContext(src("api.js"), pay); vm.runInContext(src("payroll.js"), pay);
  pay.run = async (f) => f();
  pay.api = (m, u, b) => { if (m === "POST") { sent.push(b); return Promise.resolve({ total: 1 }); } const l = later(); reqs.push([u, l.go]); return l.p; };
  const load = () => vm.runInContext("LOADERS.payroll()", pay);
  const p1 = load(); pay.state.pay.orderId = ""; const p2 = load();
  reqs[1][1]({ list: ["整月"] }); await p2; reqs[0][1]({ list: ["床次一"] }); await p1;
  ok(/orderId/.test(reqs[0][0]) && pay.state.pay.list[0] === "整月", "薪资列表：晚到的旧筛选结果不会盖掉新的");
  pay.state.pay.from = "2026-01-01";
  await vm.runInContext(`paySettle({ userId: "甲" })`, pay);
  ok(sent[0].from === "2026-03-01" && sent[0].orderId === undefined && sent[0].userId === "甲", "结算按列表查询时的条件，不按后来改动的筛选框");
  pay.state.pay.from = "2026-03-01"; pay.state.pay.deptId = "d";
  ok(vm.runInContext(`payCsvName("工资汇总")`, pay) === "工资汇总_2026-03-01至2026-03-31_裁剪部.csv", "只导一个部门时文件名写明是哪个部门");

  // —— 保存 A 款的途中去改 B 款的工序：A 存的必须还是 A 的工序 ——
  const calls = [], up = later(), st = vm.createContext({
    A: {}, LOADERS: {}, state: { styles: [] }, esc: String, debouncedSearch: () => () => {}, toast() {}, render() {}, guard: (k, f) => f(), can: () => true,
    $: () => null, val: () => "", photoDraft: { style: [] }, clearPhotoDraft() {}, formSnap: {}, cacheFullImgs() {}, showable: () => true, route: { v: "styleprocs" }, loadView: async () => {},
    styleForm: { id: "A", name: "A款", code: "A", size: {}, color: {}, err: {}, origImages: [] },
    api: (m, u, b) => { calls.push([m, u, b]); return m === "PATCH" ? up.p : Promise.resolve({}); }
  });
  for (const f of ["proc_editor.js", "styles.js"]) vm.runInContext(src(f), st);
  st.A.peSyncNames = () => {};
  st.state.pe = { styleId: "A", loaded: true, mode: "default", items: [{ name: "A工序", unitPrice: 1 }] };
  const saving = st.A.saveStyle();
  st.styleForm = null; st.state.pe = { styleId: "B", loaded: true, mode: "default", items: [{ name: "B工序", unitPrice: 2 }] };
  up.go({ style: { id: "A" } }); await saving;
  const put = calls.find((c) => c[0] === "PUT");
  ok(put[1] === "/styles/A/processes" && put[2].items[0].name === "A工序", "保存 A 款途中打开 B 款，A 存的还是 A 的工序");
  ok(st.state.pe.styleId === "B", "A 存完不会把正在编辑的 B 清掉");
})().catch((e) => ok(false, "切换款式竞态测试报错：" + e.message)).then(() => {
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
});
