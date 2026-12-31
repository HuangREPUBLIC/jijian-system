"use strict";
// 钱、权限、日期这几条规矩的 HTTP 测试：每条对应一个真出过的错，规矩被改坏了这里会先红。
const BASE = (process.env.BASE_URL || "http://localhost:3910") + "/api";
const path = require("path");
let pass = 0, fail = 0;
const ok = (c, n) => { if (c) { pass++; console.log("PASS " + n); } else { fail++; console.log("FAIL " + n); } };
async function call(method, p, token, body) {
  const h = { "Content-Type": "application/json" };
  if (token) h.Authorization = "Bearer " + token;
  const r = await fetch(BASE + p, { method, headers: h, body: body ? JSON.stringify(body) : undefined });
  let j = null; try { j = await r.json(); } catch (e) {}
  return { status: r.status, j };
}
const DAY = "2026-03-10", RANGE = "from=2026-03-01&to=2026-03-31";

(async () => {
  const { db, uid } = require(path.join(__dirname, "..", "server", "db"));
  const A = require(path.join(__dirname, "..", "server", "auth"));
  const { cnToday } = require(path.join(__dirname, "..", "server", "daytime"));
  const mk = async (name, phone, role) => {
    const id = uid();
    await db.prepare("INSERT INTO users(id,name,phone,password_hash,role,deleted,created_at) VALUES(?,?,?,?,?,0,?)")
      .run(id, name, phone, A.hashPassword("x"), role, Date.now());
    return { id, t: (await call("POST", "/login", null, { phone, password: "x" })).j.token };
  };
  const adm = await mk("规矩管理员", "13500000001", "admin"), w = await mk("规矩工人", "13500000002", "worker"), w2 = await mk("规矩工人二", "13500000003", "worker");
  // 自建岗位：只勾给定的权限点
  const mkRole = async (label, authIds, phone) => {
    const k = (await call("POST", "/roles", adm.t, { label })).j.role.k;
    await call("POST", `/roles/${k}/auth`, adm.t, { authIds });
    return mk(label, phone, k);
  };
  const cutter = await mkRole("裁床组长", ["cut", "cut.create", "cut.edit", "cut.print", "prod", "prod.qty"], "13500000004");
  const hr = await mkRole("只管人", ["staff"], "13500000005");
  const tpl = await mkRole("只管模板", ["tpl", "tpl.edit"], "13500000006");

  const style = (await call("POST", "/styles", adm.t, { name: "规矩款", code: "RULE-1", size: "S,M", color: "黑" })).j.style;
  const saveProcs = (items) => call("PUT", `/styles/${style.id}/processes`, adm.t, { items });
  const sp = (await saveProcs([{ name: "上领", unitPrice: 0.1176, showPrice: true }, { name: "暗价", unitPrice: 9.9, showPrice: false }])).j.list;
  const order = (bedNo, extra) => call("POST", "/cut-orders", adm.t, Object.assign({
    styleId: style.id, bedNo, cutDate: DAY, rows: [{ color: "黑" }], cols: ["S", "M"],
    cells: [[{ qty: 100 }, { qty: 50 }]]
  }, extra));
  const o1 = (await order(1)).j.order, o2 = (await order(2)).j.order;
  const detail = async (id) => (await call("GET", "/cut-orders/" + id, adm.t)).j;
  const d1 = await detail(o1.id), d2 = await detail(o2.id);
  const scan = (d, b, p, who = w) => call("POST", "/scan", who.t, { ticketNo: d.bundles[b].ticket_no, orderProcessId: d.processes[p].id, date: DAY });

  // —— 整表修改不能绕过「改件数」「删扎」的权限；管理员岗位只有管理员能给 ——
  const onlyEdit = await mkRole("只改单头", ["cut", "cut.edit"], "13500000007");
  const boss = await mkRole("能管员工", ["staff", "staff.edit"], "13500000008");
  const sheet = async (t, change) => {
    const d = await detail(o2.id), cells = d.grid.cells.map((r) => r.map((x) => x && { id: x.id, qty: x.qty }));
    change(cells);
    return (await call("PATCH", "/cut-orders/" + o2.id, t, { rev: d.rev, rows: d.grid.rows, cols: d.grid.cols, startNo: d.grid.startNo, cells, bedNote: "规矩" })).status;
  };
  ok(await sheet(onlyEdit.t, () => {}) === 200, "只有「修改裁床单」权限也能改单头");
  ok(await sheet(onlyEdit.t, (c) => { c[0][0].qty = 90; }) === 403 && await sheet(onlyEdit.t, (c) => { c[0][1] = null; }) === 403, "没有对应权限，整表修改里也不能改件数、删扎");
  ok(await sheet(cutter.t, (c) => { c[0][0].qty = 90; }) === 200 && await sheet(cutter.t, (c) => { c[0][0].qty = 100; }) === 200, "有「修改裁床件数」权限的能改件数");
  ok((await call("PATCH", "/users/" + boss.id, boss.t, { role: "admin" })).status === 403, "管员工的人不能把自己改成管理员");
  ok((await call("POST", "/users", boss.t, { name: "假管理员", phone: "13500000009", role: "admin" })).status === 403
    && (await call("POST", `/users/${adm.id}/reset-password`, boss.t, {})).status === 403
    && (await call("DELETE", "/users/" + adm.id, boss.t)).status === 403, "也不能新建管理员、重置或删除管理员账号");
  ok((await call("PATCH", "/users/" + w2.id, boss.t, { role: "worker" })).status === 200, "普通员工照常能改");

  // —— 隐藏的工价：每个带工价的接口都要剥 ——
  const hidden = (list) => list.length === 2 && list[0].unit_price === 0.1176 && list[1].unit_price === null;
  ok(hidden((await call("GET", "/cut-orders/" + o1.id, w.t)).j.processes), "裁床单详情剥掉隐藏工价");
  ok(hidden((await call("GET", `/cut-orders/${o1.id}/progress`, w.t)).j.processes), "进度接口剥掉隐藏工价");
  ok(hidden((await call("GET", `/styles/${style.id}/processes`, w.t)).j.list), "款式工序剥掉隐藏工价");
  const total = async (t) => (await call("GET", "/styles", t)).j.styles.find((s) => s.id === style.id).total_price;
  ok(await total(w.t) === null && await total(adm.t) > 10, "款式总工价会倒推出隐藏的那道，计件工看不到");

  const byTicket = (await call("GET", "/bundles/by-ticket/" + d1.bundles[0].ticket_no, w.t)).j;
  ok(hidden(byTicket.processes), "按菲票号查扎剥掉隐藏工价");
  const items = [{ name: "看得见", unitPrice: 1 }, { name: "藏价", unitPrice: 9.9, showPrice: false }, { name: "只给别的岗位", unitPrice: 7.7, visibleRoles: ["temp"] }];
  await call("POST", "/process-templates", adm.t, { name: "藏价模板", items });
  const seen = (await call("GET", "/process-templates", w.t)).j.list.find((t) => t.name === "藏价模板").items.map((x) => x.unitPrice);
  ok(seen[0] === 1 && seen[1] === null && seen[2] === null, "工序模板剥掉隐藏工价和只给别的岗位看的工价");

  // —— 打点 ——
  const s1 = await scan(d1, 0, 0);
  const s2 = await scan(d1, 0, 1); await scan(d2, 0, 0);
  ok(s2.j.record.unit_price === null && s1.j.record.unit_price === 0.1176, "打完点返回的记录也不带隐藏工价");
  ok(s1.status === 200, "计件工扫扎打点");
  ok((await scan(d1, 0, 0, w2)).status === 400, "同一扎同一道工序别人不能再打");
  const scansOf = async (t) => (await call("GET", `/cut-orders/${o1.id}/progress`, t)).j.bundles[0].scans;
  await call("PATCH", "/scan/" + s1.j.record.id, adm.t, { qty: 99, note: "规矩工人数错了" });
  const sOther = await scansOf(w2.t), sMine = await scansOf(w.t);
  ok(sOther.length === 2 && sOther.every((s) => s.name === null && s.price === null && s.note === null), "计件工在进度里看不到别人的名字、单价和备注");
  ok(sMine.every((s) => s.name === "规矩工人") && sMine.find((s) => s.id === s1.j.record.id).price === 0.1176, "自己的那几条看得到");
  await call("PATCH", "/scan/" + s1.j.record.id, adm.t, { qty: 100 });
  const mine = (await call("GET", `/scan-all?month=2026-03`, w.t)).j.records;
  const dark = mine.find((r) => r.process_name === "暗价");
  ok(dark.amount === null && dark.unit_price === null, "打点记录里隐藏工价的那条不带金额");
  const free = (await call("POST", "/processes", adm.t, { name: "规矩自由工序", stdQty: 100, hourQuota: 10, unitPrice: 5 })).j.process;
  const freeScan = (t, extra) => call("POST", "/scan", t, Object.assign({ userId: w.id, processId: free.id, qty: 10, date: DAY }, extra));
  ok((await freeScan(w.t)).status === 403, "计件工不能自己填件数打点");
  ok((await freeScan(adm.t, { qty: -5 })).status === 400 && (await freeScan(adm.t, { qty: 0 })).status === 400, "件数要大于 0");
  ok((await freeScan(adm.t, { date: "随便写" })).status === 400, "乱写的日期不收");
  const later = new Date(Date.parse(cnToday()) + 2 * 864e5).toISOString().slice(0, 10);
  ok((await freeScan(adm.t, { date: later })).status === 400, "不能打到以后的日期");

  const gone = await mk("离职工人", "13500000009", "worker");
  await call("DELETE", "/users/" + gone.id, adm.t);
  ok((await freeScan(adm.t, { userId: gone.id })).status === 400, "离职的人不能再代打点");

  // —— 筛选条件：列表看到多少，明细/按床次/结算就是多少 ——
  const get = async (p) => (await call("GET", p, adm.t)).j;
  const one = `${RANGE}&orderId=${o2.id}`;
  const shown = (await get(`/payroll/summary?${one}`)).list.find((x) => x.userId === w.id).unsettled;
  ok(shown === 11.76, "筛床次 2：待结算只算床次 2");
  for (const q of ["userId=none", "role=none", "deptId=none", "styleId=none"]) {
    ok((await get(`/payroll/details?all=1&${RANGE}&${q}`)).total === 0, `薪资明细认筛选条件 ${q}`);
    ok((await get(`/payroll/by-order?${RANGE}&${q}`)).orders.length === 0, `按裁床单汇总认筛选条件 ${q}`);
  }
  const det = await get(`/payroll/details?all=1&${RANGE}&userId=${w.id}`);
  ok(Math.abs(det.rows.reduce((n, r) => n + r.amount, 0) - det.sum.pieceWage) < 0.005, "明细一行行加起来 = 总额");

  const settle = (extra) => call("POST", "/payroll/settle", adm.t, Object.assign({ userId: w.id, from: "2026-03-01", to: "2026-03-31" }, extra));
  const st = await settle({ orderId: o2.id });
  ok(st.status === 200 && st.j.total === shown, "筛了床次再结算，只结筛选出来的那部分");
  ok((await get(`/payroll/summary?${RANGE}&userId=${w.id}`)).list[0].unsettled > 900, "别的床次还是待结算");

  // —— 结算过的打点删不掉（删了能重扫，等于发两次钱）——
  await settle();
  ok((await call("DELETE", "/scan/" + s1.j.record.id, w.t)).status === 400, "已结算的打点不能删");
  const twice = await Promise.all([1, 2, 3].map(() => settle()));
  ok(twice.every((r) => r.status === 400), "结完再点，没有东西可结");
  const list = await get("/payroll/settlements?month=2026-03");
  const paid = list.settlements.filter((x) => x.user_id === w.id).reduce((n, x) => n + x.amount, 0);
  ok(Math.abs(paid - det.sum.pieceWage) < 0.005, "两次结算加起来 = 应发，没有多发");
  ok(list.count >= 2 && list.total >= paid - 0.005, "结算记录带总笔数和总金额");

  // —— 改工序、同步到裁床单：同一道工序还是同一个 id ——
  ok((await get(`/styles/${style.id}/processes`)).list.find((x) => x.name === "暗价").scanned === true, "扫过菲的工序有标记");
  const refuse = await saveProcs([{ id: sp[0].id, name: "上领", unitPrice: 0.2 }]);
  ok(refuse.status === 400 && /暗价/.test(refuse.j.error), "有人扫过菲的工序不能从款式里删掉");
  ok((await get(`/styles/${style.id}/processes`)).list.length === sp.length, "拦下来之后原来的工序一道没少");
  // 这条规矩是后加的，以前删掉的还在库里，同步时照旧要停用
  const oldDrop = (name) => db.prepare("DELETE FROM jj_style_processes WHERE style_id=? AND name=?").run(style.id, name);
  await oldDrop("暗价");
  const again = (await saveProcs([{ id: sp[0].id, name: "上领子", unitPrice: 0.2 }, { name: "新工序", unitPrice: 1 }])).j.list;
  ok(again[0].id === sp[0].id, "改名改价之后还是同一道工序");
  const sync = await call("POST", `/styles/${style.id}/processes/sync`, adm.t, { orderIds: [o1.id] });
  const after = (await detail(o1.id)).processes;
  ok(sync.status === 200 && after.find((p) => p.name === "上领子").id === d1.processes[0].id, "同步后裁床单上的工序沿用原 id");
  ok(sync.j.kept === 1 && !after.some((p) => p.name === "暗价"), "款式里去掉、有人打过点的工序停用，并告诉前端停了几道");
  ok((await scan(d1, 1, 1)).status === 400, "停用的工序不能再打点");
  const log = (await call("GET", "/scan-all?month=2026-03", w.t)).j.records.find((r) => r.process_name === "暗价");
  ok(!!log && log.unit_price === null, "停用工序的打点记录还在，工序名和隐藏工价照旧");
  // 剩下两道都做满，就该算完工：停用的那道只打了一半，不能拖着整张单完不了
  const left = { bundles: d1.bundles, processes: after };
  for (const [b, p] of [[1, 0], [0, 1], [1, 1]]) await scan(left, b, p);
  ok((await call("GET", `/cut-orders/${o1.id}/progress`, adm.t)).j.completed_qty === 150, "停用的工序不拖着整张单完不了工");
  const cost = async (t) => (await call("GET", `/styles/${style.id}/syncable-orders`, t)).j.list.find((x) => x.id === o1.id).total_price;
  const syncer = await mkRole("只管同步", ["styles", "style.sync"], "13500000007");
  ok(await cost(syncer.t) === null && await cost(adm.t) > 0, "只有同步权限的岗位看不到总工价");

  // 老裁床单：以前保存一次工序就换一次 id，单上记的早就对不上。改名再同步，还得认得是同一道
  await db.prepare("UPDATE jj_cut_order_processes SET style_process_id='早就没了' WHERE order_id=? AND name='上领'").run(o2.id);
  await oldDrop("新工序");
  await saveProcs([{ id: sp[0].id, name: "上领子", unitPrice: 0.2 }, { name: "暗价", unitPrice: 9.9 }]);
  await db.prepare("UPDATE jj_cut_order_processes SET name='上领子' WHERE order_id=? AND name='上领'").run(o2.id);
  await saveProcs([{ id: sp[0].id, name: "又改名", unitPrice: 0.2 }, { name: "暗价", unitPrice: 9.9 }]);
  await call("POST", `/styles/${style.id}/processes/sync`, adm.t, { orderIds: [o2.id] });
  ok((await detail(o2.id)).processes.find((p) => p.name === "又改名").id === d2.processes[0].id, "老单子上的工序改名后同步，还是同一道");

  // —— 车间一边打点一边批量结算，两个人还同时结：谁都不能报错，钱不多不少 ——
  const many = [];
  for (let i = 0; i < 6; i++) many.push(await mk("并发" + i, "1350001000" + i, "worker"));
  const add = (u) => call("POST", "/scan", adm.t, { userId: u.id, processId: free.id, qty: 1, date: "2026-04-01" });
  await Promise.all(many.map(add));
  const ids = many.map((u) => u.id), batch = (userIds) => call("POST", "/payroll/settle", adm.t, { userIds, from: "2026-04-01", to: "2026-04-30" });
  for (let i = 0; i < 4; i++) {
    const got = await Promise.all([batch(ids), batch(ids.slice().reverse()), ...many.map(add), ...many.map(add)]);
    if (got.some((r) => r.status >= 500)) ok(false, "结算和打点同时进行时报错：" + got.map((r) => r.status).join());
  }
  await batch(ids);
  const sum = (await get("/payroll/summary?month=2026-04")).list.filter((x) => ids.includes(x.userId));
  const slips = (await get("/payroll/settlements?month=2026-04")).settlements;
  ok(sum.every((x) => x.unsettled === 0 && x.pieceWage === 45) && slips.reduce((n, x) => n + x.amount, 0) === 270, "边打点边结算：每人 9 件都结到，结算单加起来正好是应发");
  ok((await scan({ bundles: d1.bundles, processes: [after.find((p) => p.name === "上领子")] }, 0, 0)).status === 400, "同步之后同一扎不能再打一次");

  // —— 同一床次、同一款号 ——
  ok((await Promise.all([order(77), order(77)])).map((r) => r.status).sort().join() === "200,400", "连点两次生成，只成一张单");
  ok((await call("POST", "/styles", adm.t, { name: "又一个", code: "RULE-1" })).status === 400, "款号重复不让建");
  ok((await order(78, { cutDate: "9月1号" })).status === 400, "裁床日期乱写不收");
  for (const cutDate of ["", "2026-02-30"]) {
    ok((await call("PATCH", "/cut-orders/" + o2.id, adm.t, { cutDate })).status === 400, `裁床日期改成「${cutDate}」报错，不是 500`);
  }

  // —— 权限：勾了就能用，没勾的数据拿不到 ——
  ok((await call("GET", `/cut-orders/${o1.id}/print-data?from=1&to=1`, cutter.t)).status === 200, "勾了打印菲票的岗位能打印");
  ok((await call("PATCH", "/cut-orders/" + o1.id, cutter.t, { bedNote: "x" })).status === 200, "勾了修改裁床单的岗位能改");
  ok((await call("GET", "/cut-stats?ids=" + o1.id, cutter.t)).status === 200, "勾了裁床权限的岗位能看统计");
  const yd = await call("GET", `/production/yield?${RANGE}`, cutter.t);
  ok(yd.status === 200 && yd.j.styles.length > 0 && yd.j.styles.every((s) => s.amount === null), "看得了产量，但没有薪资权限就没有金额");
  ok((await call("GET", "/payroll/by-day?month=2026-03", hr.t)).status === 403, "只管人的岗位看不了每天的工资");
  const t1 = (await call("POST", "/process-templates", tpl.t, { name: "规矩模板", items: [{ name: "a", unitPrice: 1 }] })).j.template;
  ok((await call("PUT", "/process-templates/" + t1.id, tpl.t, { name: "规矩模板二", items: [{ name: "a", unitPrice: 2 }] })).status === 200, "勾了增删改模板的岗位能改模板");

  // —— 上传：后缀按图片类型定，不信文件名 ——
  const fd = new FormData();
  fd.append("image", new Blob(["<script>1</script>"], { type: "image/png" }), "x.html");
  const up = await (await fetch(BASE + "/upload", { method: "POST", headers: { Authorization: "Bearer " + adm.t }, body: fd })).json();
  ok(/\.png$/.test(up.url), "上传 x.html 冒充图片，存下来是 .png，打开不会当网页跑");

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error("ERROR", e); process.exit(1); });
