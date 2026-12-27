"use strict";
// 裁床单 / 扎（菲票）/ 生产进度路由，从 routes.js 拆出来（表和事务自成一体）。
// 进度不落表：一律从 jj_scan_records 聚合，打点记录是唯一真相。
const express = require("express");
const { db, pool, uid } = require("./db");
const A = require("./auth");
const { planBundles, duplicateBundleNos } = require("./cutting");
const { visibleTo } = require("./pricing");
const { logOp } = require("./oplog");
const { notifyManagers } = require("./notify");
const { cnDayStr } = require("./daytime");
const { qrSvg } = require("./qr");
const { wrapAsync } = require("./async_router");
const { getFlags } = require("./routes/shared");

const router = express.Router();
wrapAsync(router, ["get", "post", "put", "patch", "delete"]);

const esc0 = (v) => (v === null || v === undefined ? "" : String(v));
const num0 = (n) => Math.round(Number(n || 0) * 100) / 100;
const jsonParse = (s, fallback) => { try { return s ? JSON.parse(s) : fallback; } catch (e) { return fallback; } };
// 裁床单 + 关联款式的常用列组合，多处 SELECT 复用
const ORDER_WITH_STYLE_COLS = "o.*, s.name AS style_name, s.code AS style_code, COALESCE(s.thumb, s.image) AS style_image";
// 列表用：只读缩略图，没缩略图的老款式再单独补封面（见 fillMissingCovers）
const ORDER_LIST_COLS = "o.*, s.name AS style_name, s.code AS style_code, s.thumb AS style_image, s.image_count AS style_image_count";
// 还没生成缩略图的老款式，列表里退回用封面原图（只查缺的那几个）
async function fillMissingCovers(rows, styleIdKey, imgKey, countKey) {
  const ids = [...new Set(rows.filter((r) => !r[imgKey] && r[countKey] > 0).map((r) => r[styleIdKey]))];
  if (!ids.length) return rows;
  const covers = await db.prepare(`SELECT id, image FROM jj_styles WHERE id IN (${ids.map(() => "?").join(",")})`).all(...ids);
  const byId = Object.fromEntries(covers.map((c) => [c.id, c.image]));
  rows.forEach((r) => { if (!r[imgKey] && byId[r[styleIdKey]]) r[imgKey] = byId[r[styleIdKey]]; });
  return rows;
}
const ORDER_JOIN_STYLE = "FROM jj_cut_orders o JOIN jj_styles s ON s.id = o.style_id";
// 单头 + 款式信息（alive=false 时连已删的单也取）
const orderWithStyle = (id, alive = true) => db.prepare(
  `SELECT ${ORDER_WITH_STYLE_COLS} ${ORDER_JOIN_STYLE} WHERE o.id=?${alive ? " AND o.deleted=0" : ""}`).get(id);
// 某扎各道工序的已完成件数 { orderProcessId: done }
async function doneByProcess(bundleId) {
  const rows = await db.prepare(
    "SELECT order_process_id, COALESCE(SUM(qty),0) AS done FROM jj_scan_records WHERE bundle_id=? GROUP BY order_process_id")
    .all(bundleId);
  return Object.fromEntries(rows.map((r) => [r.order_process_id, Number(r.done) || 0]));
}

/* ---------------- 建单 / 复制 / 同步工序共用的写入（都在调用方的事务连接里跑） ---------------- */
async function insertOrder(conn, o) {
  await conn.query(
    `INSERT INTO jj_cut_orders(id,style_id,bed_no,doc_no,customer,cut_date,ship_date,order_no,
      bed_note,ticket_note,company_name,colors,sizes,total_bundles,total_qty,source,created_by,created_at,deleted)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'self',?,?,0)`,
    [o.id, o.style_id, o.bed_no, o.doc_no, o.customer, o.cut_date, o.ship_date, o.order_no,
      o.bed_note, o.ticket_note, o.company_name, o.colors, o.sizes, o.total_bundles, o.total_qty, o.created_by, o.created_at]);
}
async function insertBundleRows(conn, rows) {
  if (!rows.length) return;
  await conn.query(
    "INSERT INTO jj_cut_bundles(id,order_id,style_id,bundle_no,ticket_no,color,size,qty,vat_no,note,created_at) VALUES ?", [rows]);
}
async function insertProcessRows(conn, rows) {
  if (!rows.length) return;
  await conn.query(
    `INSERT INTO jj_cut_order_processes(id,order_id,seq,name,price_mode,unit_price,prices,show_price,visible_roles,daily_quota,style_process_id,created_at)
     VALUES ?`, [rows]);
}
// 款式工序 → 裁床单工序快照（改款式工序不影响已建的单，要生效得走「同步工序」）
const styleProcSnapshot = (orderId, sps, now) => sps.map((sp, i) => [uid(), orderId, sp.seq || i + 1, sp.name || "工序" + (i + 1),
  sp.price_mode || "default", Number(sp.unit_price) || 0, sp.prices || null,
  sp.show_price === 0 ? 0 : 1, sp.visible_roles || null, sp.daily_quota, sp.id, now]);

// 操作日志文案用："款号 床次N" 这种口径，跟旧版裁床单日志风格对齐
async function styleLabelOf(styleId) {
  const s = await db.prepare("SELECT code,name FROM jj_styles WHERE id=?").get(styleId);
  return s ? (s.code || s.name || styleId) : styleId;
}
const PATCH_FIELD_LABELS = {
  docNo: "单号", customer: "客户", cutDate: "裁床日期", shipDate: "出货日期",
  orderNo: "订单号", bedNote: "床次备注", ticketNote: "菲票备注", companyName: "公司名称"
};

/* ---------------- 菲票号：全局自增，存在 settings 里 ---------------- */
// 用连接内的 FOR UPDATE 取号，避免两张单同时生成时撞号。起始 36000 贴近现场纸质票的量级。
const TICKET_SEQ_KEY = "jj_ticket_seq";
async function nextTicketRange(conn, count) {
  const [rows] = await conn.query("SELECT value FROM settings WHERE `key` = ? FOR UPDATE", [TICKET_SEQ_KEY]);
  const cur = rows[0] ? Number(JSON.parse(rows[0].value)) || 36000 : 36000;
  await conn.query(
    "INSERT INTO settings(`key`,value) VALUES(?,?) ON DUPLICATE KEY UPDATE value=VALUES(value)",
    [TICKET_SEQ_KEY, JSON.stringify(cur + count)]);
  return cur; // 调用方用 [cur, cur+count)
}

/* ---------------- 进度聚合（派生式，唯一真相是打点记录） ---------------- */
// { [bundleId]: { [orderProcessId]: 已完成件数 } }
async function progressMap(orderId) {
  const rows = await db.prepare(
    `SELECT bundle_id, order_process_id, SUM(qty) AS done FROM jj_scan_records
     WHERE order_id = ? AND bundle_id IS NOT NULL GROUP BY bundle_id, order_process_id`).all(orderId);
  const m = {};
  for (const r of rows) (m[r.bundle_id] || (m[r.bundle_id] = {}))[r.order_process_id] = Number(r.done) || 0;
  return m;
}
// 某扎的"已完成件数" = 各道工序完成件数的最小值（所有工序都过了的件数）
function bundleDone(procIds, doneOfBundle) {
  if (!procIds.length) return 0;
  return Math.min(...procIds.map((pid) => (doneOfBundle && doneOfBundle[pid]) || 0));
}
// 某扎"做掉的工序件数"= Σ各工序完成件数（单道封顶在裁床件数）；进度条按它算，
// 分母是 裁床件数×工序道数（这一扎的总工作量）
function bundleWorkDone(procIds, doneOfBundle, qty) {
  return procIds.reduce((sum, pid) =>
    sum + Math.min((doneOfBundle && doneOfBundle[pid]) || 0, qty), 0);
}
function pct(done, total) { return total > 0 ? Math.round((done / total) * 100) : 0; }
async function completedByOrder(orderId) {
  return (await completedByOrders([orderId]))[orderId] || 0;
}
// 批量版，避免列表页逐单查 N+1。completed=全工序都过了的件数（能出货），
// workDone/workTotal=工序件数，列表进度条走后者
async function progressByOrders(orderIds) {
  if (!orderIds.length) return {};
  const ph = orderIds.map(() => "?").join(",");
  // 分组带上 order_id 才跟 idx_jjscan_order 的顺序一致，直接按索引走；少了它要建临时表，慢十几倍
  const [procRows, bundleRows, scanRows] = await Promise.all([
    db.prepare(`SELECT id, order_id FROM jj_cut_order_processes WHERE order_id IN (${ph})`).all(...orderIds),
    db.prepare(`SELECT id, order_id, qty FROM jj_cut_bundles WHERE order_id IN (${ph})`).all(...orderIds),
    db.prepare(
      `SELECT bundle_id, order_process_id, SUM(qty) AS done FROM jj_scan_records
       WHERE order_id IN (${ph}) AND bundle_id IS NOT NULL
       GROUP BY order_id, bundle_id, order_process_id`).all(...orderIds)
  ]);
  const procsOf = {}, bundlesOf = {}, doneOf = {};
  procRows.forEach((r) => (procsOf[r.order_id] || (procsOf[r.order_id] = [])).push(r.id));
  bundleRows.forEach((r) => (bundlesOf[r.order_id] || (bundlesOf[r.order_id] = [])).push(r));
  scanRows.forEach((r) => ((doneOf[r.bundle_id] || (doneOf[r.bundle_id] = {}))[r.order_process_id] = Number(r.done) || 0));
  const out = {};
  for (const oid of orderIds) {
    const pids = procsOf[oid] || [];
    let completed = 0, workDone = 0, workTotal = 0;
    for (const b of bundlesOf[oid] || []) {
      completed += bundleDone(pids, doneOf[b.id]);
      workDone += bundleWorkDone(pids, doneOf[b.id], b.qty);
      workTotal += b.qty * pids.length;
    }
    out[oid] = { completed, workDone, workTotal, percent: pct(workDone, workTotal) };
  }
  return out;
}
// 只要"已完工件数"的调用方（生产概览、按款汇总）继续用这个薄壳
async function completedByOrders(orderIds) {
  const m = await progressByOrders(orderIds);
  const out = {};
  for (const k of Object.keys(m)) out[k] = m[k].completed;
  return out;
}

/* ---------------- 裁床汇总表：颜色×尺码矩阵 ---------------- */
function buildSummary(order, bundles) {
  const colors = jsonParse(order.colors, []), sizes = jsonParse(order.sizes, []);
  const matrix = {}, colorTotals = {}, sizeTotals = {};
  colors.forEach((c) => { matrix[c] = {}; colorTotals[c] = 0; sizes.forEach((s) => (matrix[c][s] = 0)); });
  sizes.forEach((s) => (sizeTotals[s] = 0));
  let total = 0;
  for (const b of bundles) {
    if (matrix[b.color] && matrix[b.color][b.size] !== undefined) matrix[b.color][b.size] += b.qty;
    colorTotals[b.color] = (colorTotals[b.color] || 0) + b.qty;
    sizeTotals[b.size] = (sizeTotals[b.size] || 0) + b.qty;
    total += b.qty;
  }
  return { colors, sizes, matrix, colorTotals, sizeTotals, total };
}

/* ---------------- 创建裁床单 + 生成菲票（一个事务） ---------------- */
router.post("/cut-orders", A.authRequired, A.managerRequired, async (req, res) => {
  const b = req.body || {};
  const style = await db.prepare("SELECT * FROM jj_styles WHERE id=? AND deleted=0").get(b.styleId);
  if (!style) return res.status(400).json({ error: "款式不存在" });
  const bedNo = Math.floor(Number(b.bedNo));
  if (!bedNo || bedNo < 1) return res.status(400).json({ error: "请填写床次" });
  if (!b.cutDate) return res.status(400).json({ error: "请选择裁床日期" });
  const colors = Array.isArray(b.colors) ? b.colors : [];
  const sizes = Array.isArray(b.sizes) ? b.sizes : [];
  if (!colors.length || !sizes.length) return res.status(400).json({ error: "请选择颜色和尺码" });

  // 床次在同款式下唯一：MySQL 不支持 WHERE deleted=0 的部分唯一索引，跟 users.phone 一样应用层判重
  const dupBed = await db.prepare(
    "SELECT id FROM jj_cut_orders WHERE style_id=? AND bed_no=? AND deleted=0").get(style.id, bedNo);
  if (dupBed) return res.status(400).json({ error: `床次 ${bedNo} 已存在，请换一个` });

  const plan = planBundles({
    colors, sizes, cells: b.cells || {},
    startNo: b.startNo, multiple: b.multiple !== false,
    customNos: b.customNos, vatNos: b.vatNos
  });
  if (!plan.totalBundles) return res.status(400).json({ error: "裁床表还没填件数" });
  const dups = duplicateBundleNos(plan.bundles);
  if (dups.length) return res.status(400).json({ error: `扎号重复：${dups.join("、")}` });

  const orderId = uid(), now = Date.now();
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const startTicket = await nextTicketRange(conn, plan.totalBundles);

    await insertOrder(conn, {
      id: orderId, style_id: style.id, bed_no: bedNo, doc_no: b.docNo || null, customer: b.customer || null,
      cut_date: b.cutDate, ship_date: b.shipDate || null, order_no: b.orderNo || null, bed_note: b.bedNote || null,
      ticket_note: b.ticketNote || null, company_name: b.companyName || null,
      colors: JSON.stringify(colors), sizes: JSON.stringify(sizes),
      total_bundles: plan.totalBundles, total_qty: plan.totalQty, created_by: req.user.id, created_at: now
    });
    await insertBundleRows(conn, plan.bundles.map((x, i) =>
      [uid(), orderId, style.id, x.bundleNo, startTicket + i, x.color, x.size, x.qty, x.vatNo, null, now]));
    const [spRows] = await conn.query("SELECT * FROM jj_style_processes WHERE style_id = ? ORDER BY seq ASC", [style.id]);
    await insertProcessRows(conn, styleProcSnapshot(orderId, spRows, now));
    await conn.commit();
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }

  await logOp(req.user.id, `新建裁床单：${style.code || style.name} 床次${bedNo}（${plan.totalBundles}扎 ${plan.totalQty}件）`, "cut");
  const newLabel = `${style.code || style.name} · 床次${bedNo}`;
  await notifyManagers(`${req.user.name} 新建了裁床单 ${newLabel}`, "/cutorders", req.user.id,
    { actorName: req.user.name, targetLabel: newLabel,
      what: `新建裁床单（${plan.totalBundles}扎 ${plan.totalQty}件）`, tag: "cut-" + orderId });
  res.json({
    order: await db.prepare("SELECT * FROM jj_cut_orders WHERE id=?").get(orderId),
    bundles: await db.prepare("SELECT * FROM jj_cut_bundles WHERE order_id=? ORDER BY bundle_no ASC").all(orderId)
  });
});

/* ---------------- 列表 ---------------- */
router.get("/cut-orders", A.authRequired, async (req, res) => {
  // kw 是旧的合并搜索（手机端还在用）；styleKw / docKw / customerKw 是列表页的三个独立筛选框
  const { kw, from, to, shipFrom, shipTo, styleId, styleKw, docKw, customerKw } = req.query;
  // 拼进 SQL 字符串前必须先取整：非数字会回落默认值，但 "2.5" 这种能转成数字的非整数
  // 不会，Math.min/max 夹逼完还是 2.5，拼出 "LIMIT 2.5" 直接 500
  const limit = Math.floor(Math.min(200, Math.max(1, Number(req.query.limit) || 50)));
  const offset = Math.floor(Math.max(0, Number(req.query.offset) || 0));
  const where = ["o.deleted = 0"], args = [];
  if (styleId) { where.push("o.style_id = ?"); args.push(styleId); }
  if (from) { where.push("o.cut_date >= ?"); args.push(from); }
  if (to) { where.push("o.cut_date <= ?"); args.push(to); }
  if (shipFrom) { where.push("o.ship_date >= ?"); args.push(shipFrom); }
  if (shipTo) { where.push("o.ship_date <= ?"); args.push(shipTo); }
  if (kw) {
    where.push("(s.code LIKE ? OR s.name LIKE ? OR o.bed_no = ? OR o.doc_no LIKE ?)");
    args.push(`%${kw}%`, `%${kw}%`, Number(kw) || -1, `%${kw}%`);
  }
  // 款名框同时搜款号：车间两个都叫"款"，分两个框反而要猜填哪个
  if (styleKw) { where.push("(s.name LIKE ? OR s.code LIKE ?)"); args.push(`%${styleKw}%`, `%${styleKw}%`); }
  // 裁床单框搜床ID / 制单号 / 床次，报哪个号都能查到。
  // 纯数字必须走精确匹配：制单号 2897 里含「2」，用 LIKE '%2%' 搜床ID 2 会把整页都捞回来
  if (docKw) {
    if (/^\d+$/.test(docKw)) {
      where.push("(o.seq = ? OR o.bed_no = ? OR o.doc_no = ?)");
      args.push(Number(docKw), Number(docKw), docKw);
    } else {
      where.push("o.doc_no LIKE ?");
      args.push(`%${docKw}%`);
    }
  }
  if (customerKw) { where.push("o.customer LIKE ?"); args.push(`%${customerKw}%`); }
  const tail = `${ORDER_JOIN_STYLE} WHERE ${where.join(" AND ")}`;
  const [found, cnt] = await Promise.all([
    db.prepare(`SELECT ${ORDER_LIST_COLS}
     ${tail} ORDER BY o.cut_date DESC, o.created_at DESC LIMIT ${limit} OFFSET ${offset}`).all(...args),
    db.prepare(`SELECT COUNT(*) c ${tail}`).get(...args)
  ]);
  const rows = await fillMissingCovers(found, "style_id", "style_image", "style_image_count");
  const total = cnt.c;
  const prog = await progressByOrders(rows.map((r) => r.id));
  const out = { list: rows.map((r) => {
    const g = prog[r.id] || { completed: 0, percent: 0 };
    return Object.assign(r, { completed_qty: g.completed, percent: g.percent });
  }), total };
  // 裁床查看的合计条要的是「整个筛选结果」的件数，不是当前这一页的，所以单独算一次。
  // 列表页不显示合计，就别让它白花这笔查询
  if (req.query.summary) {
    const ids = (await db.prepare(`SELECT o.id ${tail}`).all(...args)).map((r) => r.id);
    const doneAll = await completedByOrders(ids);
    out.sumQty = Number((await db.prepare(`SELECT COALESCE(SUM(o.total_qty),0) q ${tail}`).get(...args)).q) || 0;
    out.sumDone = ids.reduce((n, id) => n + (doneAll[id] || 0), 0);
  }
  res.json(out);
});

/* ---------------- 详情 ---------------- */
router.get("/cut-orders/:id", A.authRequired, async (req, res) => {
  const order = await orderWithStyle(req.params.id);
  if (!order) return res.status(404).json({ error: "裁床单不存在" });
  const bundles = await db.prepare("SELECT * FROM jj_cut_bundles WHERE order_id=? ORDER BY bundle_no ASC").all(order.id);
  let processes = await db.prepare("SELECT * FROM jj_cut_order_processes WHERE order_id=? ORDER BY seq ASC").all(order.id);
  // 工价隐藏必须在后端剥掉：前端隐藏只是不显示，抓包还能看到原文。
  // 「配置信息」里关掉工价显示配置之后，工序上勾的隐藏就不生效了
  if (!A.isManager(req.user) && (await getFlags()).hidePrice) {
    processes = processes.map((p) => {
      if (p.show_price === 0 || !visibleTo(p, req.user.role)) {
        return Object.assign({}, p, { unit_price: null, prices: null });
      }
      return p;
    });
  }
  res.json({ order, bundles, processes, summary: buildSummary(order, bundles) });
});

/* ---------------- 改单头 ---------------- */
const ORDER_PATCH_FIELDS = {
  docNo: "doc_no", customer: "customer", cutDate: "cut_date", shipDate: "ship_date",
  orderNo: "order_no", bedNote: "bed_note", ticketNote: "ticket_note", companyName: "company_name"
};
router.patch("/cut-orders/:id", A.authRequired, A.managerRequired, async (req, res) => {
  const order = await db.prepare("SELECT * FROM jj_cut_orders WHERE id=? AND deleted=0").get(req.params.id);
  if (!order) return res.status(404).json({ error: "裁床单不存在" });
  const sets = [], args = [];
  for (const [k, col] of Object.entries(ORDER_PATCH_FIELDS)) {
    if (req.body[k] !== undefined) { sets.push(`${col}=?`); args.push(req.body[k] === "" ? null : req.body[k]); }
  }
  if (!sets.length) return res.json({ order });
  args.push(order.id);
  await db.prepare(`UPDATE jj_cut_orders SET ${sets.join(",")} WHERE id=?`).run(...args);
  const changedLabels = Object.keys(PATCH_FIELD_LABELS).filter((k) => req.body[k] !== undefined).map((k) => PATCH_FIELD_LABELS[k]);
  await logOp(req.user.id, `修改裁床单：${await styleLabelOf(order.style_id)} 床次${order.bed_no}（改了：${changedLabels.join("、")}）`, "cut");
  const editLabel = `${await styleLabelOf(order.style_id)} · 床次${order.bed_no}`;
  await notifyManagers(`${req.user.name} 修改了裁床单 ${editLabel}`, "/cutorders", req.user.id,
    { actorName: req.user.name, targetLabel: editLabel,
      what: `修改了「${changedLabels.join("、")}」`, tag: "cut-" + order.id });
  res.json({ order: await db.prepare("SELECT * FROM jj_cut_orders WHERE id=?").get(order.id) });
});

/* ---------------- 复制成新床次 ---------------- */
router.post("/cut-orders/:id/copy", A.authRequired, A.managerRequired, async (req, res) => {
  const src = await db.prepare("SELECT * FROM jj_cut_orders WHERE id=? AND deleted=0").get(req.params.id);
  if (!src) return res.status(404).json({ error: "裁床单不存在" });
  const bedNo = Math.floor(Number(req.body && req.body.bedNo));
  if (!bedNo || bedNo < 1) return res.status(400).json({ error: "请填写新的床次" });
  const dupBed = await db.prepare(
    "SELECT id FROM jj_cut_orders WHERE style_id=? AND bed_no=? AND deleted=0").get(src.style_id, bedNo);
  if (dupBed) return res.status(400).json({ error: `床次 ${bedNo} 已存在，请换一个` });

  const srcBundles = await db.prepare("SELECT * FROM jj_cut_bundles WHERE order_id=? ORDER BY bundle_no ASC").all(src.id);
  const srcProcs = await db.prepare("SELECT * FROM jj_cut_order_processes WHERE order_id=? ORDER BY seq ASC").all(src.id);
  const newId = uid(), now = Date.now();
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    // 菲票号必须重取：复制出来的是另一批实体票，跟原单的票不能同号
    const startTicket = await nextTicketRange(conn, srcBundles.length);
    await insertOrder(conn, Object.assign({}, src, {
      id: newId, bed_no: bedNo, cut_date: (req.body && req.body.cutDate) || src.cut_date, created_by: req.user.id, created_at: now
    }));
    await insertBundleRows(conn, srcBundles.map((b, i) => [uid(), newId, b.style_id, b.bundle_no, startTicket + i,
      b.color, b.size, b.qty, b.vat_no, b.note, now]));
    await insertProcessRows(conn, srcProcs.map((p) => [uid(), newId, p.seq, p.name, p.price_mode, p.unit_price,
      p.prices, p.show_price, p.visible_roles, p.daily_quota, p.style_process_id, now]));
    await conn.commit();
  } catch (e) { await conn.rollback(); throw e; } finally { conn.release(); }

  await logOp(req.user.id, `复制裁床单：${await styleLabelOf(src.style_id)} 床次${src.bed_no} → 床次${bedNo}（${srcBundles.length}扎）`, "cut");
  const copyLabel = `${await styleLabelOf(src.style_id)} · 床次${bedNo}`;
  await notifyManagers(`${req.user.name} 复制出了裁床单 ${copyLabel}`, "/cutorders", req.user.id,
    { actorName: req.user.name, targetLabel: copyLabel,
      what: `从床次${src.bed_no}复制（${srcBundles.length}扎）`, tag: "cut-" + newId });
  res.json({ order: await db.prepare("SELECT * FROM jj_cut_orders WHERE id=?").get(newId) });
});

/* ---------------- 软删 ---------------- */
router.delete("/cut-orders/:id", A.authRequired, A.managerRequired, async (req, res) => {
  const order = await db.prepare("SELECT * FROM jj_cut_orders WHERE id=? AND deleted=0").get(req.params.id);
  if (!order) return res.status(404).json({ error: "裁床单不存在" });
  await db.prepare("UPDATE jj_cut_orders SET deleted=1 WHERE id=?").run(order.id);
  await logOp(req.user.id, `删除裁床单：${await styleLabelOf(order.style_id)} 床次${order.bed_no}`, "cut");
  const delLabel = `${await styleLabelOf(order.style_id)} · 床次${order.bed_no}`;
  await notifyManagers(`${req.user.name} 删除了裁床单 ${delLabel}`, "/cutorders", req.user.id,
    { actorName: req.user.name, targetLabel: delLabel,
      what: `删除了这张裁床单（${num0(order.total_bundles)}扎 ${num0(order.total_qty)}件）`, tag: "cut-" + order.id });
  res.json({ ok: true });
});

/* ---------------- 生产进度：按扎 ---------------- */
router.get("/cut-orders/:id/progress", A.authRequired, async (req, res) => {
  const order = await orderWithStyle(req.params.id);
  if (!order) return res.status(404).json({ error: "裁床单不存在" });
  const processes = await db.prepare("SELECT * FROM jj_cut_order_processes WHERE order_id=? ORDER BY seq ASC").all(order.id);
  const bundles = await db.prepare("SELECT * FROM jj_cut_bundles WHERE order_id=? ORDER BY bundle_no ASC").all(order.id);
  const pm = await progressMap(order.id);
  const pids = processes.map((p) => p.id);
  // 三个口径含义不同：completed_qty=全工序都过的件数(能出货)；percent=工序件数进度(进度条用它)；
  // finished_procs=整扎做完的工序道数("x/y 道"标签)
  let completed = 0, workDone = 0, workTotal = 0;
  const list = bundles.map((b) => {
    const per = pm[b.id] || {};
    const done = bundleDone(pids, per);
    const bWork = bundleWorkDone(pids, per, b.qty);
    const bTotal = b.qty * pids.length;
    completed += done; workDone += bWork; workTotal += bTotal;
    return Object.assign({}, b, {
      done, perProcess: per,
      percent: pct(bWork, bTotal),
      work_done: bWork, work_total: bTotal,
      finished_procs: pids.filter((pid) => (per[pid] || 0) >= b.qty).length
    });
  });
  res.json({
    order, processes, bundles: list, completed_qty: completed,
    work_done: workDone, work_total: workTotal, work_percent: pct(workDone, workTotal),
    process_count: pids.length
  });
});

/* ---------------- 工序进展：按工序 + 颜色/尺码分解 ---------------- */
router.get("/cut-orders/:id/process-progress", A.authRequired, async (req, res) => {
  const order = await db.prepare("SELECT * FROM jj_cut_orders WHERE id=? AND deleted=0").get(req.params.id);
  if (!order) return res.status(404).json({ error: "裁床单不存在" });
  const processes = await db.prepare("SELECT * FROM jj_cut_order_processes WHERE order_id=? ORDER BY seq ASC").all(order.id);
  const bundles = await db.prepare("SELECT * FROM jj_cut_bundles WHERE order_id=?").all(order.id);
  const pm = await progressMap(order.id);

  // 颜色+尺码 是分解维度；总数按扎的件数汇总，完成数按打点聚合
  const totalOf = {};
  for (const b of bundles) {
    const k = `${b.color}|${b.size}`;
    totalOf[k] = (totalOf[k] || 0) + b.qty;
  }
  res.json({ processes: processes.map((p) => {
    const doneOf = {};
    let done = 0, total = 0;
    for (const b of bundles) {
      const k = `${b.color}|${b.size}`;
      const d = (pm[b.id] || {})[p.id] || 0;
      doneOf[k] = (doneOf[k] || 0) + d;
      done += d; total += b.qty;
    }
    return {
      id: p.id, name: p.name, seq: p.seq, unit_price: p.unit_price, show_price: p.show_price !== 0,
      total, done, remaining: total - done,
      percent: total > 0 ? Math.round((done / total) * 100) : 0,
      breakdown: Object.keys(totalOf).map((k) => {
        const [color, size] = k.split("|");
        return { color, size, total: totalOf[k], done: doneOf[k] || 0, remaining: totalOf[k] - (doneOf[k] || 0) };
      })
    };
  }) });
});

/* ---------------- 生产进度详情：一扎的每道工序 ---------------- */
router.get("/bundles/:id", A.authRequired, async (req, res) => {
  const bundle = await db.prepare("SELECT * FROM jj_cut_bundles WHERE id=?").get(req.params.id);
  if (!bundle) return res.status(404).json({ error: "菲票不存在" });
  const order = await orderWithStyle(bundle.order_id, false);
  const processes = await db.prepare("SELECT * FROM jj_cut_order_processes WHERE order_id=? ORDER BY seq ASC").all(bundle.order_id);
  const doneOf = await doneByProcess(bundle.id);
  const pids = processes.map((p) => p.id);
  const workDone = bundleWorkDone(pids, doneOf, bundle.qty);
  const workTotal = bundle.qty * pids.length;
  res.json({
    bundle, order,
    done: bundleDone(pids, doneOf),
    work_done: workDone, work_total: workTotal, work_percent: pct(workDone, workTotal),
    finished_procs: pids.filter((pid) => (doneOf[pid] || 0) >= bundle.qty).length,
    processes: processes.map((p) => ({
      id: p.id, name: p.name, seq: p.seq, unit_price: p.unit_price, show_price: p.show_price !== 0,
      done: doneOf[p.id] || 0, remaining: bundle.qty - (doneOf[p.id] || 0)
    }))
  });
});

/* ---------------- 按菲票号查扎（扫码打点用） ---------------- */
// 工人只有票号，不知道属于哪张单；authRequired（非 managerRequired）——工人自己要用
router.get("/bundles/by-ticket/:ticketNo", A.authRequired, async (req, res) => {
  const bundle = await db.prepare("SELECT * FROM jj_cut_bundles WHERE ticket_no = ?").get(Number(req.params.ticketNo));
  if (!bundle) return res.status(404).json({ error: "找不到这张菲票" });
  const order = await orderWithStyle(bundle.order_id);
  if (!order) return res.status(400).json({ error: "这张菲票所属的裁床单已删除" });
  const processes = await db.prepare(
    "SELECT * FROM jj_cut_order_processes WHERE order_id=? ORDER BY seq ASC").all(bundle.order_id);
  const doneOf = await doneByProcess(bundle.id);
  // 工价对普通工人按 show_price / visible_roles 剥掉，跟裁床单详情一个口径
  const mgr = A.isManager(req.user);
  res.json({ bundle, order, processes: processes.map((p) => ({
    id: p.id, name: p.name, seq: p.seq,
    unit_price: (mgr || (p.show_price !== 0 && visibleTo(p, req.user.role))) ? p.unit_price : null,
    show_price: p.show_price !== 0,
    done: doneOf[p.id] || 0, remaining: bundle.qty - (doneOf[p.id] || 0)
  })) });
});

// 单头 total_bundles/total_qty 是冗余列，改/删扎后要重算，否则列表页的数跟明细对不上
async function recalcOrderTotals(orderId) {
  const agg = await db.prepare(
    "SELECT COUNT(*) AS n, COALESCE(SUM(qty),0) AS q FROM jj_cut_bundles WHERE order_id=?").get(orderId);
  await db.prepare("UPDATE jj_cut_orders SET total_bundles=?, total_qty=? WHERE id=?")
    .run(agg.n, agg.q, orderId);
  return agg;
}

/* ---------------- 修改裁床件数 / 缸号 / 备注 ---------------- */
// 改的是分母（裁了多少件），改到比已完成数还小会拒绝（避免"做了12件但只裁3件"）
router.patch("/bundles/:id", A.authRequired, A.managerRequired, async (req, res) => {
  const bundle = await db.prepare("SELECT * FROM jj_cut_bundles WHERE id=?").get(req.params.id);
  if (!bundle) return res.status(404).json({ error: "菲票不存在" });
  const sets = [], args = [];
  if (req.body.qty !== undefined) {
    const qty = Number(req.body.qty);
    if (!(qty > 0)) return res.status(400).json({ error: "裁床件数要大于 0" });
    const maxDone = await db.prepare(
      "SELECT COALESCE(MAX(t.done),0) AS m FROM (SELECT SUM(qty) AS done FROM jj_scan_records WHERE bundle_id=? GROUP BY order_process_id) t")
      .get(bundle.id);
    if (qty < Number(maxDone.m)) {
      return res.status(400).json({ error: `不能改到 ${qty} 件，这一扎已经有工序做了 ${maxDone.m} 件` });
    }
    sets.push("qty=?"); args.push(qty);
  }
  if (req.body.vatNo !== undefined) { sets.push("vat_no=?"); args.push(req.body.vatNo || null); }
  if (req.body.note !== undefined) { sets.push("note=?"); args.push(req.body.note || null); }
  if (!sets.length) return res.json({ bundle });
  args.push(bundle.id);
  await db.prepare(`UPDATE jj_cut_bundles SET ${sets.join(",")} WHERE id=?`).run(...args);
  await recalcOrderTotals(bundle.order_id);

  const fresh = await db.prepare("SELECT * FROM jj_cut_bundles WHERE id=?").get(bundle.id);
  if (req.body.qty !== undefined && Number(req.body.qty) !== bundle.qty) {
    const ord = await db.prepare("SELECT bed_no, style_id FROM jj_cut_orders WHERE id=?").get(bundle.order_id);
    const qLabel = `${await styleLabelOf(ord.style_id)} · 床次${ord.bed_no}`;
    await logOp(req.user.id, `修改裁床件数：${qLabel} 扎号${bundle.bundle_no} ${num0(bundle.qty)} → ${num0(fresh.qty)}`, "prod");
    await notifyManagers(`${req.user.name} 改了 ${qLabel} 的裁床件数`, "/cutorders", req.user.id,
      { actorName: req.user.name, targetLabel: qLabel,
        what: `把扎号${bundle.bundle_no}的件数从 ${num0(bundle.qty)} 改成了 ${num0(fresh.qty)}`,
        tag: "cut-" + bundle.order_id });
  }
  res.json({ bundle: fresh });
});

/* ---------------- 删除单独一扎（菲票） ---------------- */
// 已经打过点的扎不让删：那等于把工人做过的活和工资一起抹掉
router.delete("/bundles/:id", A.authRequired, A.managerRequired, async (req, res) => {
  const bundle = await db.prepare("SELECT * FROM jj_cut_bundles WHERE id=?").get(req.params.id);
  if (!bundle) return res.status(404).json({ error: "菲票不存在" });

  const done = await db.prepare(
    "SELECT COALESCE(SUM(qty),0) AS q FROM jj_scan_records WHERE bundle_id=?").get(bundle.id);
  if (Number(done.q) > 0) {
    return res.status(400).json({
      error: `扎号 ${bundle.bundle_no} 已经有 ${num0(done.q)} 件打过点了，不能删。先把这些打点记录删掉再试。`
    });
  }

  const order = await db.prepare("SELECT * FROM jj_cut_orders WHERE id=?").get(bundle.order_id);
  await db.prepare("DELETE FROM jj_cut_bundles WHERE id=?").run(bundle.id);
  const agg = await recalcOrderTotals(bundle.order_id);

  if (order) {
    const label = `${await styleLabelOf(order.style_id)} · 床次${order.bed_no}`;
    await logOp(req.user.id, `删除菲票：${label} 扎号${bundle.bundle_no}（${num0(bundle.qty)}件）`, "prod");
    await notifyManagers(`${req.user.name} 删了 ${label} 的一张菲票`, "/cutorders", req.user.id,
      { actorName: req.user.name, targetLabel: label,
        what: `删除扎号${bundle.bundle_no}（${esc0(bundle.color)} ${esc0(bundle.size)} ${num0(bundle.qty)}件）`,
        tag: "cut-" + bundle.order_id });
  }
  res.json({ ok: true, total_bundles: agg.n, total_qty: agg.q });
});

/* ---------------- 生产管理概览 ---------------- */
// 日期按中国时区算，见 server/daytime.js
const dayStr = cnDayStr;
router.get("/production/overview", A.authRequired, async (req, res) => {
  const range = req.query.range || "today";
  const now = new Date();
  let from, to;
  // 自定义区间优先：今日/昨日/本月三个快捷键之外，还能自己挑一段日期
  if (req.query.from && req.query.to) {
    from = String(req.query.from); to = String(req.query.to);
  } else if (range === "yesterday") {
    const y = new Date(now.getTime() - 86400000);
    from = to = dayStr(y);
  } else if (range === "month") {
    from = dayStr(now).slice(0, 8) + "01"; to = dayStr(now);
  } else {
    from = to = dayStr(now);
  }
  // 已完成件数按"这段时间打点了多少件"算：这是车间关心的日产出，跟单张单的完工口径不是一回事
  const doneRow = await db.prepare(
    "SELECT COALESCE(SUM(qty),0) AS q FROM jj_scan_records WHERE date >= ? AND date <= ? AND bundle_id IS NOT NULL")
    .get(from, to);
  // 生产中件数 = 还没全部完工的裁床单的总件数
  const orders = await db.prepare("SELECT id, total_qty FROM jj_cut_orders WHERE deleted=0").all();
  const done = await completedByOrders(orders.map((o) => o.id));
  const inProduction = orders.reduce((s, o) => s + ((done[o.id] || 0) < o.total_qty ? o.total_qty : 0), 0);
  res.json({ range, from, to, completed: Number(doneRow.q) || 0, inProduction });
});

/* ---------------- 生产明细：按款看 ---------------- */
router.get("/production/by-style", A.authRequired, async (req, res) => {
  const { kw, from, to, shipFrom, shipTo } = req.query;
  const where = ["o.deleted = 0"], args = [];
  if (from) { where.push("o.cut_date >= ?"); args.push(from); }
  if (to) { where.push("o.cut_date <= ?"); args.push(to); }
  if (shipFrom) { where.push("o.ship_date >= ?"); args.push(shipFrom); }
  if (shipTo) { where.push("o.ship_date <= ?"); args.push(shipTo); }
  if (kw) { where.push("(s.code LIKE ? OR s.name LIKE ?)"); args.push(`%${kw}%`, `%${kw}%`); }
  const rows = await fillMissingCovers(await db.prepare(`
    SELECT o.style_id, s.name AS style_name, s.code AS style_code,
           s.thumb AS style_image, s.image_count AS style_image_count,
           COUNT(*) AS sheet_count, COALESCE(SUM(o.total_qty),0) AS total_qty,
           MAX(o.cut_date) AS last_cut_date
    FROM jj_cut_orders o JOIN jj_styles s ON s.id = o.style_id
    WHERE ${where.join(" AND ")} GROUP BY o.style_id ORDER BY total_qty DESC`).all(...args),
  "style_id", "style_image", "style_image_count");
  const orderRows = await db.prepare(
    `SELECT o.id, o.style_id FROM jj_cut_orders o JOIN jj_styles s ON s.id=o.style_id WHERE ${where.join(" AND ")}`).all(...args);
  const done = await completedByOrders(orderRows.map((o) => o.id));
  const doneByStyle = {};
  orderRows.forEach((o) => (doneByStyle[o.style_id] = (doneByStyle[o.style_id] || 0) + (done[o.id] || 0)));
  res.json({ list: rows.map((r) => Object.assign(r, { completed_qty: doneByStyle[r.style_id] || 0 })) });
});

/* ---------------- 打印数据 ---------------- */
// 不服务端直出打印页：鉴权是 Bearer token，window.open 新窗口带不上，会 401。
// 这里只给数据+二维码，前端渲染到 #print-root 再 window.print()
router.get("/cut-orders/:id/print-data", A.authRequired, A.managerRequired, async (req, res) => {
  const order = await orderWithStyle(req.params.id);
  if (!order) return res.status(404).json({ error: "裁床单不存在" });

  let bundles = await db.prepare("SELECT * FROM jj_cut_bundles WHERE order_id=? ORDER BY bundle_no ASC").all(order.id);
  // picks 给了但一个有效扎号都解不出来时必须 400，不能悄悄回退到 from/to（会打印整单、贴错票）
  const picksRaw = req.query.picks;
  const picks = String(picksRaw || "").split(",").map((s) => Number(s.trim())).filter((n) => n > 0);
  if (picksRaw !== undefined && picksRaw !== "" && !picks.length) {
    return res.status(400).json({ error: "扎号格式不对，picks 应为逗号分隔的正整数" });
  }
  if (picks.length) {
    const set = new Set(picks);
    bundles = bundles.filter((b) => set.has(b.bundle_no));
  } else {
    const from = req.query.from !== undefined && req.query.from !== "" ? Number(req.query.from) : null;
    const to = req.query.to !== undefined && req.query.to !== "" ? Number(req.query.to) : null;
    if (from !== null) bundles = bundles.filter((b) => b.bundle_no >= from);
    if (to !== null) bundles = bundles.filter((b) => b.bundle_no <= to);
  }
  if (!bundles.length) return res.status(400).json({ error: "这个扎号范围里没有菲票" });

  const processes = await db.prepare("SELECT * FROM jj_cut_order_processes WHERE order_id=? ORDER BY seq ASC").all(order.id);
  // JJ: 前缀用于扫码时区分本系统的码（现场可能同时贴着客户的条码）
  const withQr = await Promise.all(bundles.map(async (b) =>
    Object.assign({}, b, { qrSvg: await qrSvg(`JJ:${b.ticket_no}`) })));

  res.json({ order, processes, bundles: withQr });
});

/* ---------------- 裁床单统计：勾几张单，合出一张颜色 × 尺码的件数表 ----------------
 * 单张单的矩阵用 buildSummary（颜色/尺码取单头上存的顺序）；多张单合并时各单的颜色尺码不一样，
 * 所以这里按扎上实际出现的顺序取并集，不然缺的那一格会被当成 0 漏掉。 */
function buildMatrix(bundles) {
  const colors = [], sizes = [], matrix = {}, colorTotals = {}, sizeTotals = {};
  let total = 0;
  for (const b of bundles) {
    const c = b.color || "—", z = b.size || "—", q = Number(b.qty) || 0;
    if (!matrix[c]) { colors.push(c); matrix[c] = {}; colorTotals[c] = 0; }
    if (sizeTotals[z] === undefined) { sizes.push(z); sizeTotals[z] = 0; }
    matrix[c][z] = (matrix[c][z] || 0) + q;
    colorTotals[c] += q; sizeTotals[z] += q; total += q;
  }
  return { colors, sizes, matrix, colorTotals, sizeTotals, total };
}

// ids = 裁床单 id，styleIds = 款式 id（选了款就把这些款下面的单全算上）
router.get("/cut-stats", A.authRequired, A.managerRequired, async (req, res) => {
  const splitIds = (v) => String(v || "").split(",").map((x) => x.trim()).filter(Boolean).slice(0, 200);
  const ids = splitIds(req.query.ids), styleIds = splitIds(req.query.styleIds);
  if (!ids.length && !styleIds.length) return res.status(400).json({ error: "请先勾选要统计的裁床单或款式" });

  const where = [], args = [];
  if (ids.length) { where.push(`o.id IN (${ids.map(() => "?").join(",")})`); args.push(...ids); }
  if (styleIds.length) { where.push(`o.style_id IN (${styleIds.map(() => "?").join(",")})`); args.push(...styleIds); }
  const orders = await db.prepare(`
    SELECT o.*, st.code AS style_code, st.name AS style_name FROM jj_cut_orders o
    LEFT JOIN jj_styles st ON st.id = o.style_id
    WHERE o.deleted = 0 AND (${where.join(" OR ")})
    ORDER BY o.cut_date DESC, o.bed_no DESC`).all(...args);
  if (!orders.length) return res.json({ groups: [] });

  const oIds = orders.map((o) => o.id);
  const bundles = await db.prepare(
    `SELECT order_id, color, size, qty FROM jj_cut_bundles WHERE order_id IN (${oIds.map(() => "?").join(",")})`).all(...oIds);

  // 不合并：勾裁床单就一张单一张表，勾款式就一个款一张表（这个款下面的单合在一起算）
  const perOrderMode = ids.length > 0;
  const keyOf = (o) => (perOrderMode ? o.id : (o.style_id || "__none__"));
  const byOrder = Object.fromEntries(orders.map((o) => [o.id, o]));
  const groups = new Map();
  for (const o of orders) {
    const k = keyOf(o);
    if (!groups.has(k)) {
      groups.set(k, {
        id: k, styleCode: o.style_code, styleName: o.style_name,
        bedId: perOrderMode ? o.seq : null, bedNo: perOrderMode ? o.bed_no : null,
        docNo: perOrderMode ? o.doc_no : null, cutDate: perOrderMode ? o.cut_date : null,
        bundles: []
      });
    }
  }
  for (const b of bundles) {
    const o = byOrder[b.order_id];
    if (o) groups.get(keyOf(o)).bundles.push(b);
  }
  res.json({
    groups: [...groups.values()].map((g) => Object.assign({
      id: g.id, styleCode: g.styleCode, styleName: g.styleName,
      bedId: g.bedId, bedNo: g.bedNo, docNo: g.docNo, cutDate: g.cutDate,
      bundleCount: g.bundles.length
    }, buildMatrix(g.bundles)))
  });
});

/* ---------------- 产量统计：一段时间里每个款扫了多少件、多少钱，展开看每道工序 ---------------- */
router.get("/production/yield", A.authRequired, A.managerRequired, async (req, res) => {
  const { from, to } = req.query;
  if (!from || !to) return res.status(400).json({ error: "缺少时间区间" });
  const PROC = "COALESCE(cop.name, sp.name, pr.name)";
  const PRICE = "COALESCE(s.unit_price, pr.unit_price, 0)";
  const rows = await db.prepare(`
    SELECT st.id AS style_id, st.code AS style_code, st.name AS style_name,
      ${PROC} AS process_name,
      COALESCE(SUM(s.qty),0) AS qty, COALESCE(SUM(s.qty * ${PRICE}),0) AS amount, COUNT(*) AS records
    FROM jj_scan_records s
      LEFT JOIN jj_cut_order_processes cop ON cop.id = s.order_process_id
      LEFT JOIN jj_style_processes sp ON sp.id = s.process_id
      LEFT JOIN jj_processes pr ON pr.id = s.process_id
      LEFT JOIN jj_styles st ON st.id = s.style_id
    WHERE s.date >= ? AND s.date <= ?
    GROUP BY st.id, st.code, st.name, ${PROC}
    ORDER BY SUM(s.qty) DESC`).all(from, to);

  // 平表 → 按款聚合，工序挂在款下面
  const byStyle = new Map();
  for (const r of rows) {
    const key = r.style_id || "__none__";
    if (!byStyle.has(key)) {
      byStyle.set(key, {
        styleId: r.style_id, styleCode: r.style_code, styleName: r.style_name,
        qty: 0, amount: 0, processes: []
      });
    }
    const st = byStyle.get(key);
    const qty = Number(r.qty) || 0, amount = Math.round((Number(r.amount) || 0) * 100) / 100;
    st.qty += qty; st.amount = Math.round((st.amount + amount) * 100) / 100;
    st.processes.push({ name: r.process_name || "自由打点", qty, amount, records: Number(r.records) || 0 });
  }
  const styles = [...byStyle.values()].sort((a, b) => b.qty - a.qty);
  res.json({
    from, to, styles,
    total: { qty: styles.reduce((n, x) => n + x.qty, 0),
      amount: Math.round(styles.reduce((n, x) => n + x.amount, 0) * 100) / 100 }
  });
});

module.exports = { router, completedByOrder, progressByOrders, nextTicketRange, insertProcessRows, styleProcSnapshot, fillMissingCovers };
