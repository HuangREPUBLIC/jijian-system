"use strict";
// 裁床单全流程 HTTP 测试。跟 api.test.js 一样直连测试库建账号，再走接口。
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

(async () => {
  const { db, uid } = require(path.join(__dirname, "..", "server", "db"));
  const A = require(path.join(__dirname, "..", "server", "auth"));

  // 管理员 + 一个普通计件工（用来验权限）
  const admId = uid(), wkId = uid();
  await db.prepare("INSERT INTO users(id,name,phone,password_hash,role,deleted,created_at) VALUES(?,?,?,?,?,0,?)")
    .run(admId, "裁床管理员", "13900001111", A.hashPassword("x"), "admin", Date.now());
  await db.prepare("INSERT INTO users(id,name,phone,password_hash,role,deleted,created_at) VALUES(?,?,?,?,?,0,?)")
    .run(wkId, "计件工小王", "13900002222", A.hashPassword("x"), "worker", Date.now());
  const aT = (await call("POST", "/login", null, { phone: "13900001111", password: "x" })).j.token;
  const wT = (await call("POST", "/login", null, { phone: "13900002222", password: "x" })).j.token;
  ok(!!aT && !!wT, "管理员与计件工都能登录");

  // 建款式 + 两道工序（剪线 / 烫工），对齐截图
  const st = await call("POST", "/styles", aT, { name: "RIGHY LL", code: "FC3390 裤" });
  const styleId = st.j.style.id;
  await call("PUT", `/styles/${styleId}/processes`, aT, {
    items: [
      { name: "剪线", priceMode: "default", unitPrice: 1, showPrice: true },
      { name: "烫工", priceMode: "default", unitPrice: 2, showPrice: true }
    ]
  });

  // —— 创建裁床单：截图 FC3390 床次2 的 S 码那一组 ——
  const body = {
    styleId, bedNo: 2, docNo: "2897", cutDate: "2026-09-09", shipDate: "2026-09-10",
    companyName: "惠民县惠锦服装制衣有限公司",
    // 同一个颜色铺两层：两行 223暗蓝、两行 331浅蓝条，一行一层
    rows: [{ color: "223暗蓝" }, { color: "331浅蓝条" }, { color: "223暗蓝" }, { color: "331浅蓝条" }], cols: ["S"],
    cells: [[{ qty: 52 }], [{ qty: 26 }], [{ qty: 52 }], [{ qty: 26 }]]
  };
  const created = await call("POST", "/cut-orders", aT, body);
  ok(created.status === 200, "管理员能创建裁床单");
  const orderId = created.j.order.id;
  ok(created.j.order.total_bundles === 4, "总扎数 4");
  ok(created.j.order.total_qty === 156, "总件数 156");

  // —— T2 扎号顺序 ——
  const detail = await call("GET", `/cut-orders/${orderId}`, aT);
  const bs = detail.j.bundles;
  ok(bs[0].bundle_no === 1 && bs[0].color === "223暗蓝" && bs[0].qty === 52, "扎号1 = 223暗蓝 52 件");
  ok(bs[1].bundle_no === 2 && bs[1].color === "331浅蓝条" && bs[1].qty === 26, "扎号2 = 331浅蓝条 26 件");
  ok(bs.every(b => b.ticket_no > 0), "每扎都有菲票号");
  ok(new Set(bs.map(b => b.ticket_no)).size === 4, "菲票号互不相同");
  ok(detail.j.processes.length === 2 && detail.j.processes[0].name === "剪线", "工序已快照进裁床单");
  ok(detail.j.summary.colorTotals["223暗蓝"] === 104, "汇总表颜色合计正确");
  ok(detail.j.summary.sizeTotals["S"] === 156, "汇总表尺码合计正确");

  // —— T4 床次重复被拒 ——
  ok((await call("POST", "/cut-orders", aT, body)).status === 400, "同款式同床次不能重复建单");

  // —— T11 权限 ——
  ok((await call("POST", "/cut-orders", wT, Object.assign({}, body, { bedNo: 99 }))).status === 403, "计件工不能建裁床单");
  ok((await call("DELETE", `/cut-orders/${orderId}`, wT)).status === 403, "计件工不能删裁床单");
  ok((await call("GET", "/cut-orders", wT)).status === 200, "计件工可以查看裁床单列表");

  // —— 层号、默认床次 ——
  ok(bs.map((b) => b.vat_no).join(",") === "1,2,3,4", "层号就是第几行");
  ok((await call("GET", "/cut-orders/next-bed?styleId=" + styleId, aT)).j.bedNo === 3, "默认床次 = 最大床次 + 1");
  ok((await call("POST", "/cut-orders", aT, { styleId, bedNo: 50, cutDate: "2026-09-09", colors: ["A"], sizes: ["S"], cells: {} })).status === 400, "旧页面的格式直接拒，不当成空表");
  ok((await call("POST", "/cut-orders", aT, Object.assign({}, body, { bedNo: 50, cells: [[{ qty: 1.5 }]] }))).status === 400, "件数不是整数不收");
  const copied = await call("POST", "/cut-orders", aT, Object.assign({}, body, { bedNo: 3 }));
  ok(copied.status === 200, "换个床次能再建一张");

  // —— 改整张裁床表：没动的扎保留票号和打点 ——
  {
    const mk = await call("POST", "/cut-orders", aT, { styleId, bedNo: 70, cutDate: "2026-09-09", potNo: "G9",
      rows: [{ color: "红" }, { color: "蓝" }], cols: ["S", "S"], cells: [[{ qty: 10 }, { qty: 10 }], [{ qty: 20 }, null]] });
    const id = mk.j.order.id, get = async () => (await call("GET", "/cut-orders/" + id, aT)).j;
    // 前端打开修改页时就是这么把 grid 变成表单的
    const form = (d) => ({ rev: d.rev, rows: d.grid.rows.map((r, i) => ({ color: r.color, vatNo: r.vatNo || (d.grid.legacy ? "" : String(i + 1)) })),
      cols: d.grid.cols, startNo: d.grid.startNo, cells: d.grid.cells.map((r) => r.map((x) => x && { id: x.id, qty: x.qty })) });
    let d = await get();
    ok(d.order.pot_no === "G9" && d.order.grid === undefined, "锅号存得住，行列只从 grid 字段给");
    ok(d.bundles.map((b) => b.bundle_no).join(",") === "1,2,3", "扎号 1,2,3");
    const scan = await call("POST", "/scan", aT, { ticketNo: d.bundles[0].ticket_no, orderProcessId: d.processes[0].id, qty: 6 });
    ok(scan.status === 200, "第 1 扎打了 6 件");
    const patch = (f) => call("PATCH", "/cut-orders/" + id, aT, f), tick = (x) => Object.fromEntries(x.bundles.map((b) => [b.bundle_no, b.ticket_no]));
    const before = tick(d);

    d = await get();
    ok(d.bundles[0].scanned === true && d.bundles[1].scanned === false, "详情带出哪几扎打过点");
    let f = form(d);
    ok((await patch(f)).j.tickets.reprint === 0, "原样保存什么都不变");
    // 中间插一行：老扎的号、层号都不许动，新扎接着往后编
    f = form(await get());
    f.rows.splice(1, 0, { color: "绿", vatNo: "3" }); f.cells.splice(1, 0, [{ qty: 5 }, null]);
    const r1 = await patch(f); d = await get();
    ok(r1.status === 200 && r1.j.tickets.added === 1 && r1.j.tickets.reprint === 0, "插一行只新增 1 扎，老票不用重打");
    ok([1, 2, 3].every((n) => tick(d)[n] === before[n]) && d.bundles[3].bundle_no === 4 && d.bundles[3].vat_no === "3", "老扎号和菲票号没变，新扎是 4 号");
    ok(d.order.total_bundles === 4 && d.order.total_qty === 45, "总扎数、总件数跟着更新");
    ok(d.grid.cells[1][0].color === "绿" && d.grid.cells[2][0].color === "蓝", "再打开时行的位置还原得回来");

    // 打过点的扎：不能删、不能改色、不能低于已完成；都拒了以后数据原样
    const at = (d2) => { const g2 = form(d2); return [g2, g2.cells[0][0]]; };
    let [g1, x1] = at(d); x1.qty = 5;
    ok((await patch(g1)).status === 400, "件数低于已完成被拒");
    [g1] = at(d); g1.cells[0][0] = null;
    ok(String((await patch(g1)).j.error).includes("已经打过点"), "打过点的扎不能删");
    [g1] = at(d); g1.rows[0].color = "黑";
    ok((await patch(Object.assign(g1, { docNo: "不该存上" }))).status === 400, "打过点的扎不能改颜色");
    ok((await get()).rev === d.rev && (await get()).order.doc_no === null, "被拒之后单头和裁床表都没动");

    // 两扎对调扎号、删一扎
    f = form(d); f.cells[0][1].no = 2; f.cells[2][0].no = 3; f.cells[1][0] = null;
    ok((await patch(f)).status === 200, "对调扎号、删没打过点的扎");
    d = await get();
    ok(tick(d)[2] === before[3] && tick(d)[3] === before[2] && d.bundles.length === 3, "对调后菲票号跟着各自的扎走");
    ok((await patch(f)).status === 409, "拿旧页面再保存会被拦，不会把别人改的盖掉");
    ok((await patch({ bedNo: 2 })).status === 400, "床次改成已有的会被拒");
    ok((await patch({ bedNo: 71 })).j.order.bed_no === 71, "床次能改");

    // 老单：没有行列、没有层号，改完也不能凭空补出层号（票上印的一直是扎号）
    await db.prepare("UPDATE jj_cut_orders SET grid=NULL WHERE id=?").run(id);
    await db.prepare("UPDATE jj_cut_bundles SET row_no=NULL, col_no=NULL, vat_no=NULL WHERE order_id=?").run(id);
    d = await get();
    ok(d.grid.legacy === true && d.grid.cells.flat().filter(Boolean).length === 3, "老单也能还原成裁床表");
    f = form(d); f.docNo = "老单";
    ok((await patch(f)).j.tickets.reprint === 0, "老单原样保存不用重打票");
    d = await get();
    ok(d.grid.legacy === true && d.bundles.every((b) => b.vat_no === null), "老单存过之后层号还是空的");
    await db.prepare("UPDATE jj_cut_bundles SET vat_no='A1' WHERE order_id=? AND bundle_no=1").run(id);
    f = form(await get()); f.docNo = "带缸号的老单";
    ok((await patch(f)).j.tickets.reprint === 0 && (await get()).bundles[0].vat_no === "A1", "老单给单扎填过的缸号，改单头不会冲掉");

    // 两个人同时开着同一张单：后保存的不能把先保存的单头盖回旧的
    const old = form(await get());
    ok((await patch({ docNo: "甲改的" })).status === 200, "甲先改了制单号");
    const late = await patch(Object.assign(old, { docNo: "带缸号的老单", bedNote: "乙的备注" }));
    ok(late.status === 409 && late.j.stale === true && (await get()).order.doc_no === "甲改的", "乙拿旧页面保存被拦，甲改的还在");
  }

  // —— 列表 + 搜索 ——
  const list = await call("GET", "/cut-orders?kw=FC3390", aT);
  ok(list.status === 200 && list.j.list.length >= 2, "按款号搜索裁床单");
  ok(list.j.list[0].style_code === "FC3390 裤", "列表带出款号");
  ok(typeof list.j.total === "number" && list.j.total >= 2, "列表回传总条数，供前端翻页");

  // 列表页要显示的那几列，接口得给齐
  const one = list.j.list[0];
  ok(one.seq > 0, "每张裁床单有床ID（车间口头报号用，随机 id 报不出来）");
  ok(one.total_bundles >= 0 && one.total_qty >= 0 && "customer" in one && "bed_note" in one,
    "列表带出扎数 / 数量 / 客户名称 / 裁床备注");

  // 三个独立筛选框
  const f = async (q) => (await call("GET", "/cut-orders?" + q, aT)).j.list;
  ok((await f("styleKw=FC3390")).length >= 2, "按款名/款号筛");
  ok((await f("styleKw=绝不存在的款")).length === 0, "款名筛不到就返回空");
  ok((await f(`docKw=${one.seq}`)).some((o) => o.id === one.id), "按床ID能搜到那张单");
  // 纯数字必须精确匹配：制单号里含同样的数字时，LIKE 会把整页都捞回来
  const digit = String(one.seq);
  const byDigit = await f("docKw=" + digit);
  ok(byDigit.every((o) => String(o.seq) === digit || String(o.bed_no) === digit || o.doc_no === digit),
    "纯数字搜裁床单走精确匹配，不会被制单号里的同一个数字带出无关的单");
  ok((await f("docKw=99999999")).length === 0, "搜一个不存在的号返回空");

  // 分页不重叠
  const pg1 = await f("limit=1&offset=0"), pg2 = await f("limit=1&offset=1");
  ok(pg1.length === 1 && pg2.length === 1 && pg1[0].id !== pg2[0].id, "分页的两页内容不重复");

  // —— 软删 ——
  ok((await call("DELETE", `/cut-orders/${copied.j.order.id}`, aT)).status === 200, "管理员能删裁床单");
  const afterDel = await call("GET", "/cut-orders?kw=FC3390", aT);
  ok(!afterDel.j.list.some(o => o.id === copied.j.order.id), "删掉的单不再出现在列表里");
  ok(!(await call("GET", `/cut-orders?docKw=${copied.j.order.seq || 0}`, aT)).j.list
    .some(o => o.id === copied.j.order.id), "按床ID也搜不到已删的单");

  // —— 工序编辑器：整套覆盖保存，工序名自由输入（不依赖工序模板） ——
  const st2 = await call("POST", "/styles", aT, { name: "PRINCIPE LITE", code: "FC3456" });
  const sid2 = st2.j.style.id;
  const put1 = await call("PUT", `/styles/${sid2}/processes`, aT, {
    items: [
      { name: "剪线", priceMode: "default", unitPrice: 1.2, showPrice: true },
      { name: "烫工", priceMode: "size", unitPrice: 2, prices: { S: 2.5, M: 3 }, showPrice: false, visibleRoles: ["tech_lead"] }
    ]
  });
  ok(put1.status === 200 && put1.j.list.length === 2, "整套覆盖保存工序");
  ok(put1.j.list[0].name === "剪线" && put1.j.list[0].seq === 1, "工序名自由输入且带序号");
  ok(put1.j.list[1].price_mode === "size" && put1.j.list[1].prices.M === 3, "分码单价存取正确");
  ok(put1.j.list[1].show_price === false, "显示价格开关存取正确");
  ok(put1.j.list[1].visible_roles.join(",") === "tech_lead", "可见岗位存取正确");

  const got = await call("GET", `/styles/${sid2}/processes`, aT);
  ok(got.j.list.length === 2 && got.j.list[0].effectivePrice === 1.2, "读回工序带 effectivePrice");

  // 覆盖保存：传 1 条就只剩 1 条，多余的行被清掉
  const put2 = await call("PUT", `/styles/${sid2}/processes`, aT, {
    items: [{ name: "只剩这道", priceMode: "default", unitPrice: 5, showPrice: true }]
  });
  ok(put2.j.list.length === 1 && put2.j.list[0].name === "只剩这道", "覆盖保存会清掉多余工序");

  // —— 工序模板 ——
  const tpl = await call("POST", "/process-templates", aT, {
    name: "标准两道", items: [{ name: "剪线", priceMode: "default", unitPrice: 1, showPrice: true }]
  });
  ok(tpl.status === 200 && tpl.j.template.id, "保存工序模板");
  const tpls = await call("GET", "/process-templates", aT);
  ok(tpls.j.list.some(t => t.name === "标准两道" && Array.isArray(t.items)), "模板列表带出 items 数组");

  // 改模板是就地改，不再是删旧建新，所以 id 不变
  const tplId = tpl.j.template.id;
  const put = await call("PUT", `/process-templates/${tplId}`, aT, {
    name: "标准两道（改）", items: [{ name: "锁边", priceMode: "default", unitPrice: 2, showPrice: true }]
  });
  ok(put.status === 200, "就地改工序模板");
  const afterPut = (await call("GET", "/process-templates", aT)).j.list.find(t => t.id === tplId);
  ok(afterPut && afterPut.name === "标准两道（改）" && afterPut.items[0].name === "锁边", "改完名字和工序都变了，id 没变");
  ok((await call("PUT", "/process-templates/不存在", aT, { name: "x", items: [{ name: "a" }] })).status === 404,
    "改不存在的模板返回 404");
  ok((await call("PUT", `/process-templates/${tplId}`, aT, { name: "", items: [{ name: "a" }] })).status === 400,
    "模板名字空着不给改");

  // 默认模板：全厂只有一个
  const tpl2 = await call("POST", "/process-templates", aT, {
    name: "另一套", items: [{ name: "钉扣", priceMode: "default", unitPrice: 1, showPrice: true }]
  });
  ok((await call("POST", `/process-templates/${tplId}/default`, aT)).status === 200, "设为默认模板");
  let after = (await call("GET", "/process-templates", aT)).j.list;
  ok(after[0].id === tplId && after[0].isDefault === true, "默认模板排在最前面并带标记");
  ok((await call("POST", `/process-templates/${tpl2.j.template.id}/default`, aT)).status === 200, "改设另一个为默认");
  after = (await call("GET", "/process-templates", aT)).j.list;
  ok(after.filter(t => t.isDefault).length === 1 && after[0].id === tpl2.j.template.id, "默认只能有一个，旧的让出来");
  ok((await call("POST", "/process-templates/不存在/default", aT)).status === 404, "把不存在的模板设默认返回 404");
  await call("DELETE", `/process-templates/${tpl2.j.template.id}`, aT);

  ok((await call("DELETE", `/process-templates/${tplId}`, aT)).status === 200, "删除工序模板");

  // —— 重号阻断：自定义扎号与自动编号撞号，路由层必须拦截 ——
  const dupNoBody = {
    styleId, bedNo: 10, docNo: "dup-1", cutDate: "2026-09-09",
    rows: [{ color: "A" }, { color: "B" }], cols: ["S"],
    cells: [[{ qty: 10, no: 2 }], [{ qty: 20 }]]
  };
  const dupNoRes = await call("POST", "/cut-orders", aT, dupNoBody);
  ok(dupNoRes.status === 400, "自定义/自动扎号撞号时返回400");
  ok(!!(dupNoRes.j && String(dupNoRes.j.error || "").includes("扎号重复")), "错误信息里说明是扎号重复");

  // —— 改单头：PATCH /cut-orders/:id ——
  const patched = await call("PATCH", `/cut-orders/${orderId}`, aT, { shipDate: "2026-09-20", docNo: "9999" });
  ok(patched.status === 200, "管理员能改裁床单单头");
  const afterPatch = await call("GET", `/cut-orders/${orderId}`, aT);
  ok(afterPatch.j.order.ship_date === "2026-09-20" && afterPatch.j.order.doc_no === "9999", "改完再查，出货日期和单号都变了");
  ok((await call("PATCH", `/cut-orders/${orderId}`, wT, { docNo: "0000" })).status === 403, "计件工不能改裁床单单头");

  // —— 同步工序：只影响被选中的裁床单 ——
  // 用 sid2 建两张单，改款式工序后只同步其中一张
  const mk = async (bedNo) => (await call("POST", "/cut-orders", aT, {
    styleId: sid2, bedNo, cutDate: "2026-09-09", rows: [{ color: "A" }], cols: ["S"], cells: [[{ qty: 10 }]]
  })).j.order.id;
  const o1 = await mk(11), o2 = await mk(12);

  const syncable = await call("GET", `/styles/${sid2}/syncable-orders`, aT);
  ok(syncable.status === 200 && syncable.j.list.length >= 2, "同步工序弹窗能列出该款的裁床单");
  ok(syncable.j.list[0].process_count === 1, "列表带出工序数");
  ok(syncable.j.list[0].completed_qty === 0 && syncable.j.list[0].percent === 0, "列表带出已完成件数与百分比");

  // 改款式工序：从 1 道变 2 道
  await call("PUT", `/styles/${sid2}/processes`, aT, {
    items: [
      { name: "只剩这道", priceMode: "default", unitPrice: 5, showPrice: true },
      { name: "新加的一道", priceMode: "default", unitPrice: 6, showPrice: true }
    ]
  });
  const sync = await call("POST", `/styles/${sid2}/processes/sync`, aT, { orderIds: [o1] });
  ok(sync.status === 200 && sync.j.synced === 1, "同步了 1 张裁床单");
  ok((await call("GET", `/cut-orders/${o1}`, aT)).j.processes.length === 2, "被选中的单工序更新为 2 道");
  ok((await call("GET", `/cut-orders/${o2}`, aT)).j.processes.length === 1, "未选中的单工序快照保持不变");
  ok((await call("POST", `/styles/${sid2}/processes/sync`, wT, { orderIds: [o2] })).status === 403, "计件工不能同步工序");

  // —— GET syncable-orders 款式存在性校验 ——
  const notExistRes = await call("GET", "/styles/xxx-not-exist/syncable-orders", aT);
  ok(notExistRes.status === 404, "不存在的款式返回404");

  // —— 扫扎打点 ——
  // 建一张 2 道工序的单：1 扎 10 件
  await call("PUT", `/styles/${sid2}/processes`, aT, {
    items: [
      { name: "剪线", priceMode: "default", unitPrice: 1, showPrice: true },
      { name: "烫工", priceMode: "size", unitPrice: 2, prices: { S: 3 }, showPrice: true }
    ]
  });
  const so = (await call("POST", "/cut-orders", aT, {
    styleId: sid2, bedNo: 21, cutDate: "2026-09-09", rows: [{ color: "A" }], cols: ["S"], cells: [[{ qty: 10 }]]
  })).j.order.id;
  const sd = await call("GET", `/cut-orders/${so}`, aT);
  const bundle1 = sd.j.bundles[0], procCut = sd.j.processes[0], procIron = sd.j.processes[1];

  // 按菲票号扫，不传 qty = 完成整扎
  const scan1 = await call("POST", "/scan", wT, { ticketNo: bundle1.ticket_no, orderProcessId: procCut.id, date: "2026-09-09" });
  ok(scan1.status === 200 && scan1.j.record.qty === 10, "不传件数=完成整扎");
  ok(scan1.j.record.unit_price === 1, "写入了默认单价快照");
  ok(scan1.j.remaining === 0, "该工序剩余 0 件");

  // —— T6 超额被拒 ——
  ok((await call("POST", "/scan", wT, { ticketNo: bundle1.ticket_no, orderProcessId: procCut.id, qty: 1, date: "2026-09-09" })).status === 400,
    "同一扎同一工序超额打点被拒");

  // —— T7 分码单价 ——
  const scan2 = await call("POST", "/scan", wT, { orderId: so, bundleNo: 1, orderProcessId: procIron.id, qty: 4, date: "2026-09-09" });
  ok(scan2.status === 200 && scan2.j.record.unit_price === 3, "分码单价按该扎尺码取到 S 的 3 元");
  ok(scan2.j.remaining === 6, "剩余件数正确");

  // —— T8 改工价不追溯历史工资 ——
  const payBefore = (await call("GET", "/payroll/mine?month=2026-09", wT)).j.pieceWage;
  ok(payBefore === 10 * 1 + 4 * 3, "工资 = 10×1 + 4×3 = 22");
  await call("PUT", `/styles/${sid2}/processes`, aT, {
    items: [
      { name: "剪线", priceMode: "default", unitPrice: 99, showPrice: true },
      { name: "烫工", priceMode: "default", unitPrice: 99, showPrice: true }
    ]
  });
  ok((await call("GET", "/payroll/mine?month=2026-09", wT)).j.pieceWage === payBefore, "改工价后历史工资不变（用的是记录里的价格快照）");

  // 扎号/菲票号不存在
  ok((await call("POST", "/scan", wT, { ticketNo: 999999999, orderProcessId: procCut.id })).status === 400, "菲票号不存在时报错");

  // —— 生产进度：每扎 / 每工序 ——
  const prog = await call("GET", `/cut-orders/${so}/progress`, aT);
  ok(prog.status === 200 && prog.j.bundles.length === 1, "生产进度列出每一扎");
  // 剪线 10/10、烫工 4/10 → 该扎"已完成数" = min(10,4) = 4
  ok(prog.j.bundles[0].done === 4, "每扎已完成数 = 各工序完成数的最小值");
  ok(prog.j.completed_qty === 4, "T12 裁床单已完成件数 = 各扎已完成数之和");
  // 进度 = 做掉的工序件数 / 总工作量：(10 + 4) / (10 件 × 2 道) = 70%
  ok(prog.j.bundles[0].percent === 70, "进度条 = 工序件数进度：(10+4)/(10×2) = 70%");
  ok(prog.j.bundles[0].finished_procs === 1, "两道工序只整扎做完一道");
  ok(prog.j.work_percent === 70, "整单工序件数进度同口径");

  // —— 打点记录：范围按岗位分，扫扎记录必须查得出来（工序名要 LEFT JOIN 取） ——
  const slogA = await call("GET", "/scan-all?date=2026-09-09", aT);
  ok(slogA.status === 200 && slogA.j.scope === "all", "管理员看打点记录 = 全员范围");
  const mineRows = slogA.j.records.filter(r => r.user_id === wkId);
  ok(mineRows.length > 0, "扫扎产生的打点记录能被打点记录页查出来");
  ok(mineRows.every(r => r.process_name && r.process_name !== "自由打点"), "打点记录带得出扫扎的工序名");
  ok(mineRows.some(r => r.bundle_no && r.ticket_no), "打点记录带得出扎号/菲票号");
  ok(slogA.j.records.every(r => r.user_name), "打点记录带得出打点人姓名");

  const slogW = await call("GET", "/scan-all?date=2026-09-09", wT);
  ok(slogW.status === 200 && slogW.j.scope === "mine", "计件工看打点记录 = 只看自己");
  ok(slogW.j.records.length > 0 && slogW.j.records.every(r => r.user_id === wkId), "计件工只拿得到自己的打点记录");
  // 计件工传 userId 想看别人的，也只会拿到自己的
  const slogSpy = await call("GET", `/scan-all?date=2026-09-09&userId=${admId}`, wT);
  ok(slogSpy.j.records.every(r => r.user_id === wkId), "计件工传 userId 也越不过自己的范围");

  // —— 打点通知：整扎某道工序做完时给管理层发一条 ——
  // 剪线在 T12 里已经被计件工整扎做完（10/10），管理员应该收到一条这个扎的通知
  const notifs = (await call("GET", "/notifications", aT)).j.list || [];
  ok(notifs.some(n => n.what && n.what.indexOf("完成「剪线」") === 0),
    "整扎工序做完给管理层发了打点通知");
  ok(!notifs.some(n => n.what && n.what.indexOf("完成「烫工」") === 0),
    "工序没整扎做完(烫工 4/10)不发通知，不刷屏");

  // —— T9 改裁床件数：不能改到低于已完成数 ——
  ok((await call("PATCH", `/bundles/${bundle1.id}`, aT, { qty: 3 })).status === 400, "裁床件数不能改到低于已完成数");
  const okPatch = await call("PATCH", `/bundles/${bundle1.id}`, aT, { qty: 12, vatNo: "G9" });
  ok(okPatch.status === 200 && okPatch.j.bundle.qty === 12 && okPatch.j.bundle.vat_no === "G9", "改裁床件数与缸号");
  ok((await call("PATCH", `/bundles/${bundle1.id}`, wT, { qty: 11 })).status === 403, "计件工不能改裁床件数");

  // —— 改菲：烫工 4/12，改成 6；不能超过这一扎，已结算的不能改 ——
  const progNow = async (t) => (await call("GET", `/cut-orders/${so}/progress`, t)).j.bundles[0];
  const ironing = (await progNow(aT)).scans.find((s) => s.qty === 4);
  ok(ironing && ironing.name && ironing.price !== undefined && ironing.settled === false, "进度里带出每道工序是谁扫的、扫了多少");
  const fix = (t, qty, note) => call("PATCH", "/scan/" + ironing.id, t, { qty, note });
  ok((await fix(wT, 5)).status === 403, "计件工不能改菲");
  ok((await fix(aT, 13)).status === 400 && (await fix(aT, 0)).status === 400 && (await fix(aT, 1.5)).status === 400, "改菲不能超过裁床件数，也不能是 0 或小数");
  ok((await fix(aT, 6, "数错了")).status === 200 && (await progNow(aT)).done === 6 && (await progNow(aT)).scans.find((s) => s.id === ironing.id).note === "数错了",
    "改菲后进度跟着变，备注存下来");
  ok((await call("GET", "/operations?scene=scan&kw=" + encodeURIComponent("改菲"), aT)).j.logs.some((l) => l.action.includes("4 → 6 件（数错了）")), "改菲记进操作记录");
  await db.prepare("UPDATE jj_scan_records SET settle_id='测试' WHERE id=?").run(ironing.id);
  ok((await fix(aT, 7)).status === 400 && (await progNow(aT)).done === 6, "已结算的扫菲不能改");
  await db.prepare("UPDATE jj_scan_records SET settle_id=NULL WHERE id=?").run(ironing.id);
  const soStyle = (await call("GET", "/cut-orders/" + so, aT)).j.order.style_id;
  const sprog = (await call("GET", "/production/style-progress/" + soStyle, aT)).j;
  ok(sprog.cells.reduce((n, c) => n + c.done, 0) >= 6 && sprog.cells.every((c) => c.done <= c.qty), "款式进度按颜色尺码合计裁货数和已完成数");

  // —— 生产管理概览 ——
  const ov = await call("GET", "/production/overview?range=month", aT);
  ok(ov.status === 200 && typeof ov.j.completed === "number" && typeof ov.j.inProduction === "number", "生产概览返回已完成/生产中件数");
  const all = (await call("GET", "/cut-orders?summary=1&limit=1", aT)).j;
  ok(ov.j.inProduction === all.sumQty - all.sumDone, "生产中件数 = 裁床总件数 − 已完成件数，做完一部分的单只算剩下的");
  const ovRange = await call("GET", "/production/overview?range=today&from=2026-09-01&to=2026-09-30", aT);
  ok(ovRange.status === 200 && ovRange.j.from === "2026-09-01" && ovRange.j.to === "2026-09-30",
    "生产概览给了起止日期就按自定义区间算，不再看 range");
  const byStyle = await call("GET", "/production/by-style?kw=FC3456", aT);
  ok(byStyle.status === 200 && byStyle.j.list.length >= 1, "按款看有数据");
  ok(byStyle.j.list[0].sheet_count >= 1 && byStyle.j.list[0].total_qty > 0, "按款看带出裁床单数与总件数");
  ok(/^\d{4}-\d{2}-\d{2}$/.test(byStyle.j.list[0].last_cut_date || ""), "按款看带出最近裁床日期");

  // —— 交货日期筛选 + 合计（裁床查看那张表要的） ——
  // orderId 这张单 PATCH 过，交货日期已经是 2026-09-20
  const shipHit = await call("GET", "/cut-orders?shipFrom=2026-09-20&shipTo=2026-09-20&summary=1", aT);
  ok(shipHit.status === 200 && shipHit.j.list.every(o => o.ship_date === "2026-09-20"), "按交货日期筛裁床单");
  ok(shipHit.j.list.some(o => o.id === orderId), "交货日期命中的单在结果里");
  ok(shipHit.j.sumQty === shipHit.j.list.reduce((n, o) => n + Number(o.total_qty), 0),
    "summary=1 给出整个筛选结果的总件数");
  ok(typeof shipHit.j.sumDone === "number" && shipHit.j.sumDone >= 0, "summary=1 给出已完成件数");
  ok((await call("GET", "/cut-orders?shipFrom=2099-01-01", aT)).j.list.length === 0, "交货日期筛过头是空列表");
  ok((await call("GET", "/cut-orders?limit=1", aT)).j.sumQty === undefined, "不带 summary 就不白算合计");
  ok((await call("GET", "/production/by-style?shipFrom=2099-01-01", aT)).j.list.length === 0,
    "按款看也认交货日期筛选");

  // —— T13 代打点分岗单价：取价用被代打点人的岗位，不是操作者的 ——
  const st3 = await call("POST", "/styles", aT, { name: "代打点测试款", code: "FC9999" });
  const sid3 = st3.j.style.id;
  await call("PUT", `/styles/${sid3}/processes`, aT, {
    items: [{ name: "分岗工序", priceMode: "role", unitPrice: 1, prices: { worker: 8 }, showPrice: true }]
  });
  const so3 = (await call("POST", "/cut-orders", aT, {
    styleId: sid3, bedNo: 31, cutDate: "2026-09-09", rows: [{ color: "A" }], cols: ["S"], cells: [[{ qty: 5 }]]
  })).j.order.id;
  const sd3 = await call("GET", `/cut-orders/${so3}`, aT);
  const bundle3 = sd3.j.bundles[0], procRole = sd3.j.processes[0];
  ok(procRole.price_mode === "role", "分岗工序快照进裁床单");

  // 管理员代计件工打点：单价应是计件工专价 8 元，不是默认价 1 元
  const scan3 = await call("POST", "/scan", aT, {
    orderId: so3, bundleNo: bundle3.bundle_no, orderProcessId: procRole.id, qty: 5, date: "2026-09-09", userId: wkId
  });
  ok(scan3.status === 200, "管理员能代计件工打点");
  ok(scan3.j.record.user_id === wkId, "记录写在被代打点的计件工名下");
  ok(scan3.j.record.unit_price === 8, "代打点取的是被代打点人(计件工)岗位的分岗单价，不是操作者(管理员)岗位/默认价");

  // —— T10 打印数据：扎号范围与任选扎号 ——
  const pdAll = await call("GET", `/cut-orders/${orderId}/print-data`, aT);
  ok(pdAll.status === 200 && pdAll.j.bundles.length === 4, "不给范围就是全部扎");
  ok(pdAll.j.bundles[0].qrSvg && pdAll.j.bundles[0].qrSvg.startsWith("<svg"), "每扎带内联二维码 SVG");
  const pdRange = await call("GET", `/cut-orders/${orderId}/print-data?from=2&to=3`, aT);
  ok(pdRange.j.bundles.map(b => b.bundle_no).join(",") === "2,3", "按扎号范围过滤");
  const pdPicks = await call("GET", `/cut-orders/${orderId}/print-data?picks=1,4`, aT);
  ok(pdPicks.j.bundles.map(b => b.bundle_no).join(",") === "1,4", "任选扎号打印，picks 覆盖 from/to");
  const pdBadPicks = await call("GET", `/cut-orders/${orderId}/print-data?picks=abc`, aT);
  ok(pdBadPicks.status === 400, "picks 全部解析不出有效扎号时返回400，不能悄悄退化成打印全部扎");
  ok((await call("GET", `/cut-orders/${orderId}/print-data`, wT)).status === 403, "计件工不能取打印数据");

  // —— T11 工资结算：已结/待结、重复结算、结算后再打点、取消结算 ——
  const sumOf = async () => (await call("GET", "/payroll/summary?month=2026-09", aT)).j.list.find(r => r.userId === wkId);
  const near = (a, b) => Math.abs(a - b) < 1e-9;

  const pay0 = await sumOf();
  ok(pay0 && pay0.pieceWage > 0, "薪资汇总里计件工有计件工资");
  ok(pay0.settled === 0 && near(pay0.unsettled, pay0.pieceWage), "结算前：已结算 0，待结算 = 计件合计");

  const st1 = await call("POST", "/payroll/settle", aT, { userId: wkId, month: "2026-09" });
  ok(st1.status === 200 && st1.j.settlements.length === 1, "结算生成一条结算记录");
  ok(near(st1.j.total, pay0.pieceWage), "结算金额 = 结算前的待结算金额");

  const pay1 = await sumOf();
  ok(near(pay1.settled, pay0.pieceWage) && pay1.unsettled === 0, "结算后：全进已结算，待结算归零");
  ok(near(pay1.pieceWage, pay0.pieceWage), "结算不改变计件合计");

  ok((await call("POST", "/payroll/settle", aT, { userId: wkId, month: "2026-09" })).status === 400,
    "没有待结算的记录时不能重复结算（不会重复发钱）");

  // 结算之后再打的点要进待结算，不能被上一次结算吃掉
  await call("POST", "/scan", wT, { orderId: so, bundleNo: 1, orderProcessId: procIron.id, qty: 1, date: "2026-09-09" });
  const pay2 = await sumOf();
  ok(near(pay2.settled, pay1.settled) && pay2.unsettled > 0, "结算后新打的点算作待结算");

  const stList = await call("GET", "/payroll/settlements?month=2026-09", aT);
  ok(stList.status === 200 && stList.j.settlements.length === 1, "结算记录列表拿得到这一条");
  ok(stList.j.settlements[0].user_name === "计件工小王" && stList.j.settlements[0].operator_name === "裁床管理员",
    "结算记录带上了员工姓名和操作人");
  ok(stList.j.settlements[0].record_count > 0, "结算记录里有结算条数");
  ok(stList.j.settlements[0].user_phone, "结算记录带上手机号");
  ok(stList.j.settlements[0].period_from === "2026-09-01" && stList.j.settlements[0].period_to === "2026-09-30",
    "结算记录记下了结的是哪一段工期");
  const todayStr = require("../server/daytime").cnToday();
  ok((await call("GET", `/payroll/settlements?from=${todayStr}&to=${todayStr}`, aT)).j.settlements.length === 1,
    "按结算日期（今天结的）筛得到");
  ok((await call("GET", "/payroll/settlements?from=2000-01-01&to=2000-01-02", aT)).j.settlements.length === 0,
    "结算日期筛过头是空列表");

  ok((await call("DELETE", `/payroll/settlements/${st1.j.settlements[0].id}`, wT)).status === 403, "计件工不能取消结算");
  ok((await call("POST", "/payroll/settle", wT, { userId: wkId, month: "2026-09" })).status === 403, "计件工不能结算");

  ok((await call("DELETE", `/payroll/settlements/${st1.j.settlements[0].id}`, aT)).status === 200, "取消结算");
  const pay3 = await sumOf();
  ok(pay3.settled === 0 && near(pay3.unsettled, pay3.pieceWage), "取消后钱全回到待结算");
  ok((await call("GET", "/payroll/settlements?month=2026-09", aT)).j.settlements.length === 0, "结算记录已删掉");
  ok((await call("DELETE", `/payroll/settlements/${st1.j.settlements[0].id}`, aT)).status === 404, "取消不存在的结算返回404");

  // —— T11b 薪资列表：日期区间筛选 + 区间结算 ——
  // 结算按区间收走打点记录，区间外的一分都不能动，否则就是真的发错钱
  const rangeSum = async (q) => (await call("GET", "/payroll/summary?" + q, aT)).j;
  const wkOf = (j) => j.list.find((r) => r.userId === wkId);

  const whole = await rangeSum("from=2026-09-01&to=2026-09-30");
  ok(near(wkOf(whole).pieceWage, pay3.pieceWage), "日期区间查出来的计件 = 按月查的计件");
  ok(whole.month === "2026-09", "区间正好是整月时回传 month（导出文件名用它）");
  ok((await rangeSum("from=2026-09-01&to=2026-09-15")).month === null, "区间不是整月时 month 为 null");
  ok(whole.totals && near(whole.totals.pieceWage, whole.list.reduce((n, r) => n + r.pieceWage, 0)),
    "汇总条的计件合计 = 各行之和");

  const wkRow = wkOf(whole);
  ok(wkRow.phone && wkRow.roleLabel !== undefined && wkRow.active === true, "薪资行带上手机/岗位/在职状态");
  ok(wkRow.doneQty > 0, "薪资行带上完成件数");
  ok(wkRow.noPriceQty >= 0 && wkRow.noPriceQty <= wkRow.doneQty, "无单价件数不会超过完成件数");

  // 这段时间没干活、也没有调整项的人不列出来，否则全厂几十号人满屏都是 0
  ok(!wkOf(await rangeSum("from=2020-01-01&to=2020-01-02")), "区间内没打点的人不出现在薪资列表里");
  ok((await rangeSum("from=2020-01-01&to=2020-01-02")).totals.pieceWage === 0, "空区间的合计为 0");

  // 按款式/裁床单筛
  ok(wkOf(await rangeSum(`from=2026-09-01&to=2026-09-30&orderId=${so}`)).pieceWage > 0, "按裁床单筛能查到工资");
  ok((await rangeSum("from=2026-09-01&to=2026-09-30&orderId=nope")).list.length === 0, "筛一个不存在的裁床单，结果为空");

  // 区间结算：只收走区间内的记录。测试数据的打点都在 2026-09-09，
  // 所以用「边界刚好把 09-09 排除在外」来卡 off-by-one——这种错会让人少拿一天的工钱
  const sep = () => rangeSum("from=2026-09-01&to=2026-09-30").then(wkOf);
  const before9 = await sep();
  ok(before9.unsettled > 0, "九月有待结算的工资可供测试");

  ok(!wkOf(await rangeSum("from=2026-09-01&to=2026-09-08")), "区间止于 09-08 时查不到 09-09 的打点");
  ok((await call("POST", "/payroll/settle", aT, { userId: wkId, from: "2026-09-01", to: "2026-09-08" })).status === 400,
    "区间里没有待结算记录时不结算，不会凭空生成一张空结算单");
  const untouched = await sep();
  ok(near(untouched.unsettled, before9.unsettled), "上面那次失败的结算没动到九月的钱");

  ok(wkOf(await rangeSum("from=2026-09-09&to=2026-09-09")).unsettled > 0, "区间收到 09-09 当天（含首尾两端）就能查到");

  const stR = await call("POST", "/payroll/settle", aT, { userId: wkId, from: "2026-09-01", to: "2026-09-30" });
  ok(stR.status === 200, "按日期区间结算");
  const after9 = await sep();
  ok(after9.unsettled === 0 && near(after9.settled, before9.pieceWage), "区间内的工资全部结清");
  ok((await call("POST", "/payroll/settle", aT, { userId: wkId })).status === 400, "不给月份也不给区间时报错");
  await call("DELETE", `/payroll/settlements/${stR.j.settlements[0].id}`, aT);
  ok(near((await sep()).unsettled, before9.unsettled), "取消后钱原样回到待结算");

  // —— T12 两张薪资报表 ——
  const byOrder = await call("GET", "/payroll/by-order?month=2026-09", aT);
  ok(byOrder.status === 200 && byOrder.j.orders.length > 0, "按裁床单看拿得到");
  const ord = byOrder.j.orders.find(o => o.orderId === so);
  ok(ord && ord.bedNo === 21 && ord.styleCode === "FC3456", "带出床次和款号");
  ok(ord.pieceWage > 0 && near(ord.settled + ord.unsettled, ord.pieceWage), "已结+待结=这张单的计件合计");
  ok(ord.workers >= 1 && ord.records > 0 && ord.qty > 0, "带出人数、条数、件数");
  // 按裁床单查看的两个筛选框
  ok((await call("GET", "/payroll/by-order?month=2026-09&styleKw=FC3456", aT)).j.orders
    .every(o => o.styleCode === "FC3456"), "按款式筛按裁床单看");
  ok((await call("GET", "/payroll/by-order?month=2026-09&bedKw=21", aT)).j.orders
    .every(o => o.bedNo === 21 || o.docNo === "21"), "按床次筛按裁床单看");
  ok((await call("GET", "/payroll/by-order?month=2026-09&styleKw=不存在的款", aT)).j.orders.length === 0,
    "筛不到就是空列表");

  const det = await call("GET", "/payroll/details?month=2026-09", aT);
  ok(det.status === 200 && det.j.rows.length > 0, "计件明细拿得到");
  ok(near(det.j.sum.pieceWage, byOrder.j.orders.reduce((n, o) => n + o.pieceWage, 0)),
    "明细合计 = 按裁床单看的合计（同一笔账）");
  const row = det.j.rows.find(x => x.bundle_no);
  ok(row && row.process_name && row.user_name, "每行带工序名和打点人");
  ok(near(row.amount, row.qty * row.price), "金额 = 件数 × 单价");
  ok(row.ticket_no && row.color !== undefined, "扫扎的明细带菲票号和颜色尺码");

  const byOrderFilter = await call("GET", `/payroll/details?month=2026-09&orderId=${so}`, aT);
  ok(byOrderFilter.j.rows.length > 0 && byOrderFilter.j.rows.every(x => x.bed_no === 21), "按裁床单筛明细");
  const merged = (await call("GET", `/payroll/details?month=2026-09&merge=1&userId=${wkId}`, aT)).j, flat = (await call("GET", `/payroll/details?month=2026-09&userId=${wkId}`, aT)).j;
  const total = (d, k) => d.rows.reduce((n, r) => n + Number(r[k]), 0);
  ok(merged.rows.length === merged.total && merged.total < flat.total && Math.abs(total(merged, "amount") - total(flat, "amount")) < 0.001
    && total(merged, "qty") === total(flat, "qty") && total(merged, "records") === flat.total, "合并同一工序后，件数和金额跟逐条的一样");
  const unsettled = await call("GET", "/payroll/details?month=2026-09&status=unsettled", aT);
  ok(unsettled.j.rows.every(x => x.settled === false), "只看待结算");
  ok((await call("GET", `/payroll/details?month=2026-09&userId=${wkId}`, aT)).j.rows
    .every(x => x.user_name === "计件工小王"), "按员工筛明细");
  ok((await call("GET", `/payroll/details?month=2026-09&kw=${encodeURIComponent("剪线")}`, aT)).j.rows
    .every(x => x.process_name === "剪线"), "按关键词筛工序");
  ok((await call("GET", "/payroll/details?month=2026-09&page=99", aT)).j.rows.length === 0, "翻过头是空列表");
  ok((await call("GET", "/payroll/by-order?month=2026-09", wT)).status === 403, "计件工看不了按裁床单报表");
  ok((await call("GET", "/payroll/details?month=2026-09", wT)).status === 403, "计件工看不了计件明细");

  // —— T13 两张统计表 ——
  const cs = await call("GET", `/cut-stats?ids=${orderId}`, aT);
  ok(cs.status === 200 && cs.j.groups.length === 1, "裁床单统计按 id 取到单");
  const g0 = cs.j.groups[0];
  ok(g0.bedId && g0.bedNo, "一张单一张表，表头带床ID和床次");
  ok(g0.colors.length === 2 && g0.sizes.length === 1, "矩阵的颜色尺码取自扎上的实际值");
  ok(g0.colors.every(c => g0.sizes.reduce((n, z) => n + (g0.matrix[c][z] || 0), 0) === g0.colorTotals[c]),
    "每行各格加起来 = 这个颜色的合计");
  ok(g0.sizes.reduce((n, z) => n + g0.sizeTotals[z], 0) === g0.total, "每列合计加起来 = 总件数");

  const csMulti = await call("GET", `/cut-stats?ids=${orderId},${so}`, aT);
  ok(csMulti.j.groups.length === 2, "勾两张单就出两张表，不合并");
  ok(csMulti.j.groups.find(g => g.id === orderId).total === g0.total, "分表里每张单只算自己的件数");

  const csStyle = await call("GET", `/cut-stats?styleIds=${styleId}`, aT);
  ok(csStyle.j.groups.length === 1 && csStyle.j.groups[0].bedId === null,
    "按款式统计：一个款一张表，这个款下面的单合在一起，表头不带床号");
  ok(csStyle.j.groups[0].total >= g0.total, "按款式的件数把这个款的所有单都算上了");
  ok((await call("GET", "/cut-stats", aT)).status === 400, "一个都没勾时报错，不返回空报表");
  ok((await call("GET", `/cut-stats?ids=${orderId}`, wT)).status === 403, "计件工看不了裁床单统计");

  const yd = await call("GET", "/production/yield?from=2026-09-01&to=2026-09-30", aT);
  ok(yd.status === 200 && yd.j.styles.length > 0, "产量统计拿得到");
  const ys = yd.j.styles[0];
  ok(ys.processes.length > 0 && ys.processes[0].name, "每个款下面带工序明细");
  ok(ys.qty === ys.processes.reduce((n, p) => n + p.qty, 0), "款的件数 = 各工序件数之和");
  ok(near(ys.amount, ys.processes.reduce((n, p) => n + p.amount, 0)), "款的金额 = 各工序金额之和");
  ok(yd.j.total.qty === yd.j.styles.reduce((n, x) => n + x.qty, 0), "总件数 = 各款之和");
  ok((await call("GET", "/production/yield?from=2020-01-01&to=2020-01-02", aT)).j.styles.length === 0,
    "区间外没有数据");
  ok((await call("GET", "/production/yield", aT)).status === 400, "不给区间报错");
  ok((await call("GET", "/production/yield?from=2026-09-01&to=2026-09-30", wT)).status === 403, "计件工看不了产量统计");

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
