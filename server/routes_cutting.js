"use strict";
// 裁床单 / 扎（菲票）/ 生产进度路由，从 routes.js 拆出来（表和事务自成一体）。
// 进度不落表：一律从 jj_scan_records 聚合，打点记录是唯一真相。
const express = require("express");
const { db, pool, uid, getSetting } = require("./db");
const A = require("./auth");
const { createHash } = require("crypto");
const { planBundles, duplicateBundleNos, gridOf } = require("./cutting");
const { logOp } = require("./oplog");
const { notifyManagers } = require("./notify");
const { cnDayStr, isDay } = require("./daytime");
const { qrSvg } = require("./qr");
const { wrapAsync } = require("./async_router");
const { stripPrices, recordPrices } = require("./routes/shared");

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
async function orderWithStyle(id, alive = true) {
  const o = await db.prepare(
    `SELECT ${ORDER_WITH_STYLE_COLS} ${ORDER_JOIN_STYLE} WHERE o.id=?${alive ? " AND o.deleted=0" : ""}`).get(id);
  if (o) delete o.grid;          // 行列只有详情接口用，单独取
  return o;
}
// 某扎各道工序的已完成件数 { orderProcessId: done }
async function doneByProcess(bundleId) {
  const rows = await db.prepare(
    "SELECT order_process_id, COALESCE(SUM(qty),0) AS done FROM jj_scan_records WHERE bundle_id=? GROUP BY order_process_id")
    .all(bundleId);
  return Object.fromEntries(rows.map((r) => [r.order_process_id, Number(r.done) || 0]));
}

// 一张单的工序，给这个人看的版本（藏起来的工价已经剥掉）
const visibleProcs = async (user, orderId) => stripPrices(user,
  await db.prepare("SELECT * FROM jj_cut_order_processes WHERE order_id=? AND deleted=0 ORDER BY seq ASC").all(orderId));

/* ---------------- 建单 / 复制 / 同步工序共用的写入（都在调用方的事务连接里跑） ---------------- */
async function insertOrder(conn, o) {
  await conn.query(
    `INSERT INTO jj_cut_orders(id,style_id,bed_no,doc_no,customer,cut_date,ship_date,order_no,
      pot_no,bed_note,ticket_note,company_name,colors,sizes,grid,total_bundles,total_qty,source,created_by,created_at,deleted)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'self',?,?,0)`,
    [o.id, o.style_id, o.bed_no, o.doc_no, o.customer, o.cut_date, o.ship_date, o.order_no,
      o.pot_no, o.bed_note, o.ticket_note, o.company_name, o.colors, o.sizes, o.grid, o.total_bundles, o.total_qty, o.created_by, o.created_at]);
}
async function insertBundleRows(conn, rows) {
  if (!rows.length) return;
  await conn.query(
    "INSERT INTO jj_cut_bundles(id,order_id,style_id,bundle_no,ticket_no,color,size,qty,vat_no,row_no,col_no,created_at) VALUES ?", [rows]);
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
  bedNo: "床次", docNo: "单号", customer: "客户", cutDate: "裁床日期", shipDate: "出货日期",
  orderNo: "订单号", potNo: "锅号", bedNote: "款式备注", ticketNote: "菲票备注", companyName: "公司名称"
};

/* ---------------- 床次在同款式下唯一 ---------------- */
// MySQL 不支持 WHERE deleted=0 的部分唯一索引，只能应用层判重。必须在 nextTicketRange 之后查：
// 它锁住了取号那一行，两个人同时建单会排队，后来的那个这里就能看到前一个刚建的单
async function bedTaken(conn, styleId, bedNo, exceptId = "") {
  const [rows] = await conn.query(
    "SELECT id FROM jj_cut_orders WHERE style_id=? AND bed_no=? AND deleted=0 AND id<>? LOCK IN SHARE MODE", [styleId, bedNo, exceptId]);
  return rows.length > 0;
}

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
    db.prepare(`SELECT id, order_id FROM jj_cut_order_processes WHERE order_id IN (${ph}) AND deleted=0`).all(...orderIds),
    db.prepare(`SELECT id, order_id, color, size, qty FROM jj_cut_bundles WHERE order_id IN (${ph}) ORDER BY col_no, row_no, bundle_no`).all(...orderIds),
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
      b.done = bundleDone(pids, doneOf[b.id]);
      completed += b.done;
      workDone += bundleWorkDone(pids, doneOf[b.id], b.qty);
      workTotal += b.qty * pids.length;
    }
    out[oid] = { completed, workDone, workTotal, percent: pct(workDone, workTotal), bundles: bundlesOf[oid] || [] };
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

/* ---------------- 裁床表：校验 / 存储 ---------------- */
const MAX_ROWS = 200, MAX_COLS = 60;
// 前端送来的 rows/cols/cells 洗干净；不对就回 { error }。改单时老扎带 id，由 PATCH 自己核对
function readGrid(b) {
  // 旧页面送的是另一种格式，直接当空表会让人以为没填
  if (!Array.isArray(b.rows) || !Array.isArray(b.cols) || !Array.isArray(b.cells)) return { error: "裁床表格式变了，请刷新页面再录入" };
  const rows = b.rows.map((r) => ({ color: String((r && r.color) || "").trim(), vatNo: String((r && r.vatNo) || "").trim().slice(0, 64) }));
  const cols = b.cols.map((c) => String(c || "").trim());
  if (!rows.length || !cols.length || rows.some((r) => !r.color) || cols.some((c) => !c)) return { error: "请选择颜色和尺码" };
  if (rows.length > MAX_ROWS || cols.length > MAX_COLS) return { error: `一张裁床表最多 ${MAX_ROWS} 行 ${MAX_COLS} 列，请分成几床` };
  const cells = [];
  for (let r = 0; r < rows.length; r++) {
    cells.push([]);
    for (let c = 0; c < cols.length; c++) {
      const x = (b.cells[r] || [])[c], qty = Number(x && x.qty) || 0;
      if (!qty) { cells[r].push(null); continue; }
      const at = `第 ${r + 1} 行「${cols[c]}」`;
      if (!(qty > 0) || !Number.isInteger(qty) || qty > 1e6) return { error: `${at}的件数要填大于 0 的整数` };
      const hasNo = x.no !== undefined && x.no !== null && x.no !== "";
      const no = hasNo ? Number(x.no) : null;
      if (hasNo && !(Number.isInteger(no) && no > 0 && no < 1e8)) return { error: `${at}的扎号要填大于 0 的整数` };
      cells[r].push({ id: x.id ? String(x.id) : null, qty, no });
    }
  }
  const startNo = b.startNo === undefined || b.startNo === "" ? 1 : Number(b.startNo);
  if (!Number.isInteger(startNo) || startNo < 1 || startNo > 1e7) return { error: "起始扎号要填大于 0 的整数" };
  return { rows, cols, cells, startNo };
}
// 单头上存的颜色/尺码是去重后的（汇总表用），行列原样存进 grid
const gridCols = (g, legacy) => ({
  colors: JSON.stringify([...new Set(g.rows.map((r) => r.color))]), sizes: JSON.stringify([...new Set(g.cols)]),
  grid: JSON.stringify({ rows: g.rows, cols: g.cols, startNo: g.startNo, legacy: legacy || undefined })
});
const planError = (plan) => {
  if (!plan.totalBundles) return "裁床表还没填件数";
  const dups = duplicateBundleNos(plan.bundles);
  return dups.length ? `扎号重复：${dups.join("、")}` : "";
};
// 这张单的扎现在长什么样。打开修改页时发出去、保存时带回来，对不上就是中间被别人改过
// 单头也算进去：保存时单头和裁床表是一起发回来的，只比扎的话会把别人刚改的制单号盖回旧的
const orderRev = (order, bundles) => createHash("sha1").update(JSON.stringify([
  [...Object.values(ORDER_PATCH_FIELDS), "bed_no", "grid"].map((c) => order[c]),
  bundles.map((b) => [b.id, b.bundle_no, b.qty, b.color, b.size, b.vat_no].join("|")).sort()])).digest("hex");

/* ---------------- 创建裁床单 + 生成菲票（一个事务） ---------------- */
router.post("/cut-orders", A.authRequired, async (req, res) => {
  const b = req.body || {};
  const style = await db.prepare("SELECT * FROM jj_styles WHERE id=? AND deleted=0").get(b.styleId);
  if (!style) return res.status(400).json({ error: "款式不存在" });
  const bedNo = Math.floor(Number(b.bedNo));
  if (!bedNo || bedNo < 1) return res.status(400).json({ error: "请填写床次" });
  if (!isDay(b.cutDate)) return res.status(400).json({ error: "请选择裁床日期" });
  if (b.shipDate && !isDay(b.shipDate)) return res.status(400).json({ error: "交货日期不对" });
  const g = readGrid(b);
  if (g.error) return res.status(400).json({ error: g.error });
  const plan = planBundles(g);
  const bad = planError(plan);
  if (bad) return res.status(400).json({ error: bad });

  const orderId = uid(), now = Date.now();
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const startTicket = await nextTicketRange(conn, plan.totalBundles);
    if (await bedTaken(conn, style.id, bedNo)) {
      await conn.rollback();
      return res.status(400).json({ error: `床次 ${bedNo} 已存在，请换一个` });
    }

    await insertOrder(conn, Object.assign(gridCols(g), {
      id: orderId, style_id: style.id, bed_no: bedNo, doc_no: b.docNo || null, customer: b.customer || null,
      cut_date: b.cutDate, ship_date: b.shipDate || null, order_no: b.orderNo || null, pot_no: b.potNo || null, bed_note: b.bedNote || null,
      ticket_note: b.ticketNote || null, company_name: b.companyName || null,
      total_bundles: plan.totalBundles, total_qty: plan.totalQty, created_by: req.user.id, created_at: now
    }));
    await insertBundleRows(conn, plan.bundles.map((x, i) =>
      [uid(), orderId, style.id, x.bundleNo, startTicket + i, x.color, x.size, x.qty, x.vatNo, x.row, x.col, now]));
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
  const limit = Math.floor(Math.min(300, Math.max(1, Number(req.query.limit) || 50)));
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
    return Object.assign(r, { completed_qty: g.completed, percent: g.percent, grid: undefined });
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

/* ---------------- 新建时的默认床次：这个款最大的床次 +1 ---------------- */
router.get("/cut-orders/next-bed", A.authRequired, async (req, res) => {
  const r = await db.prepare("SELECT COALESCE(MAX(bed_no),0) AS n FROM jj_cut_orders WHERE style_id=? AND deleted=0").get(String(req.query.styleId || ""));
  res.json({ bedNo: Number(r.n) + 1 });
});

/* ---------------- 详情 ---------------- */
router.get("/cut-orders/:id", A.authRequired, async (req, res) => {
  const order = await orderWithStyle(req.params.id);
  if (!order) return res.status(404).json({ error: "裁床单不存在" });
  const bundles = await db.prepare("SELECT * FROM jj_cut_bundles WHERE order_id=? ORDER BY bundle_no ASC").all(order.id);
  const processes = await visibleProcs(req.user, order.id);
  const scanned = new Set((await db.prepare("SELECT DISTINCT bundle_id AS id FROM jj_scan_records WHERE order_id=? AND bundle_id IS NOT NULL")
    .all(order.id)).map((x) => x.id));
  bundles.forEach((b) => { b.scanned = scanned.has(b.id); });
  const saved = await db.prepare("SELECT * FROM jj_cut_orders WHERE id=?").get(order.id);
  const grid = gridOf(jsonParse(saved.grid, null), bundles);
  res.json({ order, bundles, processes, summary: buildSummary(order, bundles), grid, rev: orderRev(saved, bundles) });
});

/* ---------------- 修改裁床单：单头；带了 rows 就连整张裁床表一起改 ---------------- */
const ORDER_PATCH_FIELDS = {
  docNo: "doc_no", customer: "customer", cutDate: "cut_date", shipDate: "ship_date", orderNo: "order_no",
  potNo: "pot_no", bedNote: "bed_note", ticketNote: "ticket_note", companyName: "company_name"
};
// 事务里抛出去、最后变成 400 的那种错（回滚走统一的 catch）
const refuse = (msg, status = 400) => Object.assign(new Error(msg), { refuse: status });

// 改整张表：没动的扎保留 id、菲票号和打点记录，只有真的新加的格子才取新菲票号
async function saveGrid(conn, order, g, rev, now, user) {
  // 先锁扎再看打点：正在扫这张票的人要么已经写进去了，要么等我们改完（scan.js 锁的是同一行）
  const [olds] = await conn.query("SELECT * FROM jj_cut_bundles WHERE order_id=? FOR UPDATE", [order.id]);
  if (rev !== orderRev(order, olds)) throw refuse("这张单刚被别人改过，请返回重新打开再改", 409);
  const [scans] = await conn.query(
    "SELECT bundle_id, SUM(qty) AS done FROM jj_scan_records WHERE order_id=? AND bundle_id IS NOT NULL GROUP BY bundle_id, order_process_id", [order.id]);
  const doneOf = {};
  scans.forEach((x) => { doneOf[x.bundle_id] = Math.max(doneOf[x.bundle_id] || 0, Number(x.done) || 0); });

  // 老扎没给号就保留原号，新格子接着最大的号往后编：已经贴在布上的票不能跟着变
  const byId = new Map(olds.map((o) => [o.id, o]));
  const used = new Set();
  let maxNo = g.startNo - 1;
  g.cells.flat().filter(Boolean).forEach((x) => {
    if (x.id && (!byId.has(x.id) || used.has(x.id))) throw refuse("这张单刚被别人改过，请返回重新打开再改", 409);
    if (x.id) { used.add(x.id); if (x.no === null) x.no = byId.get(x.id).bundle_no; }
    if (x.no !== null) maxNo = Math.max(maxNo, x.no);
  });
  g.cols.forEach((_, c) => g.rows.forEach((__, r) => { const x = g.cells[r][c]; if (x && x.no === null) x.no = ++maxNo; }));

  const plan = planBundles(g), bad = planError(plan);
  if (bad) throw refuse(bad);
  const was = gridOf(jsonParse(order.grid, null), olds), legacy = was.legacy;
  const fresh = [], changed = [];
  for (const n of plan.bundles) {
    const src = g.cells[n.row - 1][n.col - 1], old = src.id && byId.get(src.id);
    // 老单的票上层号印的是扎号，这里不能悄悄补成行号；当年给单扎填过的缸号要留着，
    // 除非那是整行的缸号、这次被清掉了
    const rowVat = old && old.row_no && was.rows[old.row_no - 1].vatNo;
    const vat = legacy && !g.rows[n.row - 1].vatNo ? (old && !rowVat && old.vat_no) || null : n.vatNo;
    if (!old) { fresh.push(Object.assign(n, { vatNo: vat })); continue; }
    const done = doneOf[old.id];
    if (done !== undefined) {
      if (old.color !== n.color || old.size !== n.size) throw refuse(`扎号 ${old.bundle_no} 已经打过点，不能改颜色或尺码`);
      if (n.qty < done) throw refuse(`扎号 ${old.bundle_no} 不能改到 ${n.qty} 件，已经有工序做了 ${num0(done)} 件`);
    }
    const reprint = old.bundle_no !== n.bundleNo || old.color !== n.color || old.size !== n.size || old.qty !== n.qty || (old.vat_no || null) !== vat;
    if (reprint || old.row_no !== n.row || old.col_no !== n.col) changed.push({ old, n, vat, reprint });
  }
  const gone = olds.filter((o) => !used.has(o.id));
  const stuck = gone.filter((o) => doneOf[o.id] !== undefined).map((o) => o.bundle_no);
  if (stuck.length) throw refuse(`扎号 ${stuck.join("、")} 已经打过点，不能删。先把这些打点记录删掉再试`);
  // 改件数、删扎各有各的权限，不能从整表修改这里绕过去
  if (gone.length && !A.can(user, "prod.bundle")) throw refuse("你的岗位没有「删除扎」的权限，不能清空或删掉已有的扎", 403);
  if (changed.some((x) => x.old.qty !== x.n.qty) && !A.can(user, "prod.qty")) throw refuse("你的岗位没有「修改裁床件数」的权限，不能改已有扎的件数", 403);

  if (gone.length) await conn.query("DELETE FROM jj_cut_bundles WHERE id IN (?)", [gone.map((o) => o.id)]);
  // 两扎对调扎号会撞唯一键，先挪到负数再落到新号
  const moved = changed.filter((x) => x.old.bundle_no !== x.n.bundleNo).map((x) => x.old.id);
  if (moved.length) await conn.query("UPDATE jj_cut_bundles SET bundle_no = -bundle_no WHERE id IN (?)", [moved]);
  for (const { old, n, vat } of changed) {
    await conn.query("UPDATE jj_cut_bundles SET bundle_no=?, color=?, size=?, qty=?, vat_no=?, row_no=?, col_no=? WHERE id=?",
      [n.bundleNo, n.color, n.size, n.qty, vat, n.row, n.col, old.id]);
  }
  if (fresh.length) {
    const t0 = await nextTicketRange(conn, fresh.length);
    await insertBundleRows(conn, fresh.map((x, i) =>
      [uid(), order.id, order.style_id, x.bundleNo, t0 + i, x.color, x.size, x.qty, x.vatNo, x.row, x.col, now]));
  }
  const cols = gridCols(g, legacy);
  await conn.query("UPDATE jj_cut_orders SET colors=?, sizes=?, grid=?, total_bundles=?, total_qty=? WHERE id=?",
    [cols.colors, cols.sizes, cols.grid, plan.totalBundles, plan.totalQty, order.id]);
  return { added: fresh.length, removed: gone.length, reprint: changed.filter((x) => x.reprint).length };
}

router.patch("/cut-orders/:id", A.authRequired, async (req, res) => {
  const b = req.body || {};
  const { cutDate, shipDate } = b;
  if (cutDate !== undefined && !isDay(cutDate)) return res.status(400).json({ error: "请选择裁床日期" });
  if (shipDate && !isDay(shipDate)) return res.status(400).json({ error: "交货日期不对" });
  const bedNo = b.bedNo === undefined ? null : Math.floor(Number(b.bedNo));
  if (bedNo !== null && !(bedNo >= 1)) return res.status(400).json({ error: "请填写床次" });
  const g = b.rows === undefined ? null : readGrid(b);
  if (g && g.error) return res.status(400).json({ error: g.error });

  const conn = await pool.getConnection();
  let order, tickets = null, labels;
  try {
    await conn.beginTransaction();
    await nextTicketRange(conn, 0);   // 不取号，只借它的锁跟建单排队（见 bedTaken）；放第一句，跟建单的上锁顺序一致才不会死锁
    const [[row]] = await conn.query("SELECT * FROM jj_cut_orders WHERE id=? AND deleted=0 FOR UPDATE", [req.params.id]);
    if (!row) throw refuse("裁床单不存在", 404);
    order = row;
    const sets = [], args = [];
    labels = [];
    for (const [k, col] of Object.entries(ORDER_PATCH_FIELDS)) {
      const v = b[k] === "" ? null : b[k];
      if (v !== undefined && v !== order[col]) { sets.push(`${col}=?`); args.push(v); labels.push(PATCH_FIELD_LABELS[k]); }
    }
    if (bedNo !== null && bedNo !== order.bed_no) {
      if (await bedTaken(conn, order.style_id, bedNo, order.id)) throw refuse(`床次 ${bedNo} 已存在，请换一个`);
      sets.push("bed_no=?"); args.push(bedNo); labels.push(PATCH_FIELD_LABELS.bedNo);
    }
    if (sets.length) await conn.query(`UPDATE jj_cut_orders SET ${sets.join(",")} WHERE id=?`, [...args, order.id]);
    if (g) {
      tickets = await saveGrid(conn, order, g, b.rev, Date.now(), req.user);
      if (tickets.added || tickets.removed || tickets.reprint) {
        labels.push(`裁床表：新增 ${tickets.added} 扎、删除 ${tickets.removed} 扎、改动 ${tickets.reprint} 扎`);
      }
    }
    await conn.commit();
  } catch (e) {
    await conn.rollback();
    if (e.refuse) return res.status(e.refuse).json({ error: e.message, stale: e.refuse === 409 || undefined });
    throw e;
  } finally { conn.release(); }

  if (labels.length) {
    const label = await styleLabelOf(order.style_id);
    await logOp(req.user.id, `修改裁床单：${label} 床次${order.bed_no}（改了：${labels.join("、")}）`, "cut");
    const editLabel = `${label} · 床次${order.bed_no}`;
    await notifyManagers(`${req.user.name} 修改了裁床单 ${editLabel}`, "/cutorders", req.user.id,
      { actorName: req.user.name, targetLabel: editLabel,
        what: `修改了「${labels.join("、")}」`, tag: "cut-" + order.id });
  }
  res.json({ order: await db.prepare("SELECT * FROM jj_cut_orders WHERE id=?").get(order.id), tickets });
});

/* ---------------- 软删 ---------------- */
router.delete("/cut-orders/:id", A.authRequired, async (req, res) => {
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
  const processes = await visibleProcs(req.user, order.id);
  const bundles = await db.prepare("SELECT * FROM jj_cut_bundles WHERE order_id=? ORDER BY bundle_no ASC").all(order.id);
  const pm = await progressMap(order.id);
  const pids = processes.map((p) => p.id);
  // 每扎每道工序是谁扫的：不管生产的人只看得到自己的名字
  const scans = {};
  (await recordPrices(req.user, await db.prepare(
    `SELECT s.id, s.user_id, u.name AS user_name, s.bundle_id, s.order_process_id, s.qty, s.unit_price, s.date, s.created_at, s.note,
      s.settle_id IS NOT NULL AS settled, p.show_price, p.visible_roles
     FROM jj_scan_records s LEFT JOIN users u ON u.id = s.user_id LEFT JOIN jj_cut_order_processes p ON p.id = s.order_process_id
     WHERE s.order_id=? AND s.bundle_id IS NOT NULL ORDER BY s.created_at ASC`).all(order.id)))
    .forEach((s) => (scans[s.bundle_id] || (scans[s.bundle_id] = [])).push({
      id: s.id, pid: s.order_process_id, qty: Number(s.qty), date: s.date, at: s.created_at, note: s.note, settled: !!s.settled,
      price: s.unit_price, name: s.user_name || "已删除的员工", mine: s.user_id === req.user.id
    }));
  // 备注里可能写着人名，跟名字一起遮
  if (!A.isManager(req.user)) Object.values(scans).flat().forEach((s) => { if (!s.mine) s.name = s.note = null; });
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
      done, perProcess: per, scans: scans[b.id] || [],
      percent: pct(bWork, bTotal),
      work_done: bWork, work_total: bTotal,
      finished_procs: pids.filter((pid) => (per[pid] || 0) >= b.qty).length
    });
  });
  res.json({
    order, bundles: list, completed_qty: completed,
    // 工价标签要写岗位的中文名，看进度的人不一定有员工管理权限，直接在这里给
    roles: (await getSetting("roles", [])).map((r) => ({ k: r.k, label: r.label })),
    processes: processes.map((p) => Object.assign({}, p, { prices: jsonParse(p.prices, {}), visible_roles: jsonParse(p.visible_roles, []) })),
    work_done: workDone, work_total: workTotal, work_percent: pct(workDone, workTotal),
    process_count: pids.length
  });
});

/* ---------------- 按菲票号查扎（扫码打点用） ---------------- */
// 工人只有票号，不知道属于哪张单，所以人人能查
router.get("/bundles/by-ticket/:ticketNo", A.authRequired, async (req, res) => {
  const bundle = await db.prepare("SELECT * FROM jj_cut_bundles WHERE ticket_no = ?").get(Number(req.params.ticketNo));
  if (!bundle) return res.status(404).json({ error: "找不到这张菲票" });
  const order = await orderWithStyle(bundle.order_id);
  if (!order) return res.status(400).json({ error: "这张菲票所属的裁床单已删除" });
  const processes = await visibleProcs(req.user, bundle.order_id);
  const doneOf = await doneByProcess(bundle.id);
  res.json({ bundle, order, processes: processes.map((p) => ({
    id: p.id, name: p.name, seq: p.seq,
    unit_price: p.unit_price,
    show_price: p.show_price !== 0,
    done: doneOf[p.id] || 0, remaining: bundle.qty - (doneOf[p.id] || 0)
  })) });
});

// 单头 total_bundles/total_qty 是冗余列，改/删扎后要重算，否则列表页的数跟明细对不上
async function recalcOrderTotals(conn, orderId) {
  const [[agg]] = await conn.query("SELECT COUNT(*) AS n, COALESCE(SUM(qty),0) AS q FROM jj_cut_bundles WHERE order_id=?", [orderId]);
  await conn.query("UPDATE jj_cut_orders SET total_bundles=?, total_qty=? WHERE id=?", [agg.n, agg.q, orderId]);
  return agg;
}
// 改 / 删一扎：先锁单再锁扎（跟整表修改同一个顺序），锁住之后再看打过多少点，正在扫这一扎的人就不会漏掉。
// fn(conn, bundle) 里 throw refuse(...) 会整个回滚。回应已经发出去时返回 null
async function editBundle(res, id, fn) {
  const at = await db.prepare("SELECT order_id FROM jj_cut_bundles WHERE id=?").get(id);
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    if (at) await conn.query("SELECT id FROM jj_cut_orders WHERE id=? FOR UPDATE", [at.order_id]);
    const [[bundle]] = await conn.query("SELECT * FROM jj_cut_bundles WHERE id=? FOR UPDATE", [id]);
    if (!bundle) throw refuse("菲票不存在", 404);
    await fn(conn, bundle);
    const agg = await recalcOrderTotals(conn, bundle.order_id);
    await conn.commit();
    return { bundle, agg };
  } catch (e) {
    await conn.rollback();
    if (!e.refuse) throw e;
    res.status(e.refuse).json({ error: e.message });
    return null;
  } finally { conn.release(); }
}

/* ---------------- 修改裁床件数 / 缸号 / 备注 ---------------- */
// 改的是分母（裁了多少件），改到比已完成数还小会拒绝（避免"做了12件但只裁3件"）
router.patch("/bundles/:id", A.authRequired, async (req, res) => {
  const sets = [], args = [], qty = Number(req.body.qty), hasQty = req.body.qty !== undefined;
  if (hasQty) {
    if (!(Number.isInteger(qty) && qty > 0 && qty <= 1e6)) return res.status(400).json({ error: "裁床件数要填大于 0 的整数" });
    sets.push("qty=?"); args.push(qty);
  }
  if (req.body.vatNo !== undefined) { sets.push("vat_no=?"); args.push(req.body.vatNo || null); }
  if (req.body.note !== undefined) { sets.push("note=?"); args.push(req.body.note || null); }
  const r = await editBundle(res, req.params.id, async (conn, b) => {
    if (hasQty) {
      const [[maxDone]] = await conn.query(
        "SELECT COALESCE(MAX(t.done),0) AS m FROM (SELECT SUM(qty) AS done FROM jj_scan_records WHERE bundle_id=? GROUP BY order_process_id) t", [b.id]);
      if (qty < Number(maxDone.m)) throw refuse(`不能改到 ${qty} 件，这一扎已经有工序做了 ${num0(maxDone.m)} 件`);
    }
    if (sets.length) await conn.query(`UPDATE jj_cut_bundles SET ${sets.join(",")} WHERE id=?`, [...args, b.id]);
  });
  if (!r) return;
  const { bundle } = r;

  const fresh = await db.prepare("SELECT * FROM jj_cut_bundles WHERE id=?").get(bundle.id);
  if (req.body.qty !== undefined && Number(req.body.qty) !== bundle.qty) {
    const ord = await db.prepare("SELECT bed_no, style_id FROM jj_cut_orders WHERE id=?").get(bundle.order_id);
    const qLabel = `${await styleLabelOf(ord.style_id)} · 床次${ord.bed_no}`;
    await logOp(req.user.id, `修改裁床单件数：${qLabel} 扎号${bundle.bundle_no} ${num0(bundle.qty)} → ${num0(fresh.qty)}`, "prod");
    await notifyManagers(`${req.user.name} 改了 ${qLabel} 的裁床件数`, "/cutorders", req.user.id,
      { actorName: req.user.name, targetLabel: qLabel,
        what: `把扎号${bundle.bundle_no}的件数从 ${num0(bundle.qty)} 改成了 ${num0(fresh.qty)}`,
        tag: "cut-" + bundle.order_id });
  }
  res.json({ bundle: fresh });
});

/* ---------------- 删除单独一扎（菲票） ---------------- */
// 已经打过点的扎不让删：那等于把工人做过的活和工资一起抹掉
router.delete("/bundles/:id", A.authRequired, async (req, res) => {
  const r = await editBundle(res, req.params.id, async (conn, b) => {
    const [[done]] = await conn.query("SELECT COALESCE(SUM(qty),0) AS q FROM jj_scan_records WHERE bundle_id=?", [b.id]);
    if (Number(done.q) > 0) throw refuse(`扎号 ${b.bundle_no} 已经有 ${num0(done.q)} 件打过点了，不能删。先把这些打点记录删掉再试。`);
    await conn.query("DELETE FROM jj_cut_bundles WHERE id=?", [b.id]);
  });
  if (!r) return;
  const { bundle, agg } = r;
  const order = await db.prepare("SELECT * FROM jj_cut_orders WHERE id=?").get(bundle.order_id);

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
  // 生产中件数 = 所有裁床单里还没做完（没过完全部工序）的件数
  const orders = await db.prepare("SELECT id, total_qty FROM jj_cut_orders WHERE deleted=0").all();
  const done = await completedByOrders(orders.map((o) => o.id));
  const inProduction = orders.reduce((s, o) => s + Math.max(0, o.total_qty - (done[o.id] || 0)), 0);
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

// 款式查看 › 查看进度：这个款所有裁床单合起来，每个颜色 × 尺码裁了多少、做完多少
router.get("/production/style-progress/:styleId", A.authRequired, async (req, res) => {
  const style = await db.prepare("SELECT id, code, name FROM jj_styles WHERE id=?").get(req.params.styleId);
  if (!style) return res.status(404).json({ error: "款式不存在" });
  const orders = await db.prepare("SELECT id FROM jj_cut_orders WHERE style_id=? AND deleted=0 ORDER BY bed_no").all(style.id);
  const prog = await progressByOrders(orders.map((o) => o.id));
  const cells = {};
  for (const o of orders) for (const b of prog[o.id].bundles) {
    const c = cells[`${b.color}\n${b.size}`] || (cells[`${b.color}\n${b.size}`] = { color: b.color, size: b.size, qty: 0, done: 0 });
    c.qty += b.qty; c.done += b.done;
  }
  res.json({ style, orders: orders.length, cells: Object.values(cells) });
});

/* ---------------- 打印数据 ---------------- */
// 不服务端直出打印页：鉴权是 Bearer token，window.open 新窗口带不上，会 401。
// 这里只给数据+二维码，前端渲染到 #print-root 再 window.print()
router.get("/cut-orders/:id/print-data", A.authRequired, async (req, res) => {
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

  const processes = await visibleProcs(req.user, order.id);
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
router.get("/cut-stats", A.authRequired, async (req, res) => {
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
router.get("/production/yield", A.authRequired, async (req, res) => {
  const { from, to } = req.query;
  if (!from || !to) return res.status(400).json({ error: "缺少时间区间" });
  const PROC = "COALESCE(cop.name, sp.name, p.name)";
  const PRICE = "COALESCE(s.unit_price, p.unit_price, 0)";
  const rows = await db.prepare(`
    SELECT st.id AS style_id, st.code AS style_code, st.name AS style_name,
      ${PROC} AS process_name,
      COALESCE(SUM(s.qty),0) AS qty, COALESCE(SUM(s.qty * ${PRICE}),0) AS amount, COUNT(*) AS records
    FROM jj_scan_records s
      LEFT JOIN jj_cut_order_processes cop ON cop.id = s.order_process_id
      LEFT JOIN jj_style_processes sp ON sp.id = s.process_id
      LEFT JOIN jj_processes p ON p.id = s.process_id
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
    const qty = Number(r.qty) || 0, amount = Math.round((Number(r.amount) || 0) * 1000) / 1000;
    st.qty += qty; st.amount = Math.round((st.amount + amount) * 1000) / 1000;
    st.processes.push({ name: r.process_name || "自由打点", qty, amount, records: Number(r.records) || 0 });
  }
  const styles = [...byStyle.values()].sort((a, b) => b.qty - a.qty);
  const total = { qty: styles.reduce((n, x) => n + x.qty, 0),
    amount: Math.round(styles.reduce((n, x) => n + x.amount, 0) * 1000) / 1000 };
  // 金额就是全厂工资，没有薪资权限的只给看件数
  if (!A.can(req.user, "pay")) {
    total.amount = null;
    styles.forEach((x) => { x.amount = null; x.processes.forEach((p) => { p.amount = null; }); });
  }
  res.json({ from, to, styles, total });
});

module.exports = { router, completedByOrder, progressByOrders, nextTicketRange, insertProcessRows, styleProcSnapshot, fillMissingCovers };
