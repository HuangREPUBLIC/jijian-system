"use strict";
// 考勤、效率、工资：三者共用同一套工时口径（EFF_HOURS_EXPR、effectiveHours 等），所以放在一个文件里。
const express = require("express");
const { db, pool, uid, getSetting } = require("../db");
const A = require("../auth");
const { logOp } = require("../oplog");
const { notifyUsers } = require("../notify");
const { isDay, cnDayStart } = require("../daytime");
const { wrapAsync } = require("../async_router");
const { roleLabelWith } = require("./shared");

const router = express.Router();
wrapAsync(router, ["get", "post", "put", "patch", "delete", "all"]);


/* ---------------- 考勤（管理员手动录入，给打卡机对接留口子） ---------------- */
router.post("/attendance", A.authRequired, async (req, res) => {
  const { userId, date, hours } = req.body || {};
  if (!userId || !date || hours === undefined) return res.status(400).json({ error: "缺少员工/日期/工时" });
  if (!isDay(date) || !(Number(hours) >= 0 && Number(hours) <= 24)) return res.status(400).json({ error: "日期或工时不对" });
  const id = uid();
  await db.prepare(`INSERT INTO jj_attendance(id,user_id,date,hours,source,created_at) VALUES(?,?,?,?,'manual',?)
    ON DUPLICATE KEY UPDATE hours=VALUES(hours)`)
    .run(id, userId, date, Number(hours), Date.now());
  res.json({ attendance: await db.prepare("SELECT * FROM jj_attendance WHERE user_id=? AND date=?").get(userId, date) });
});

router.get("/attendance", A.authRequired, async (req, res) => {
  const { date, month } = req.query;
  let userId = req.query.userId;
  if (!userId) userId = req.user.id;
  if (userId !== req.user.id && !A.isManager(req.user)) return res.status(403).json({ error: "没有权限查看他人考勤" });
  let rows;
  if (date) rows = [await db.prepare("SELECT * FROM jj_attendance WHERE user_id=? AND date=?").get(userId, date)].filter(Boolean);
  else if (month) rows = await db.prepare("SELECT * FROM jj_attendance WHERE user_id=? AND date LIKE ? ORDER BY date").all(userId, month + "%");
  else rows = await db.prepare("SELECT * FROM jj_attendance WHERE user_id=? ORDER BY date DESC LIMIT 60").all(userId);
  res.json({ attendance: rows });
});

/* ---------------- 完成百分比：日效率% = 当天 sum(完成件数/工序小时定额) / 当天出勤小时 ---------------- */
// 扫扎打点用 jj_cut_order_processes.daily_quota（日定额/标准工时=小时定额），自由打点直接用 hour_quota；
// 必须 LEFT JOIN jj_processes：扫扎记录 process_id 指向款式工序，在工序模板表里没有对应行
const STD_WORK_HOURS = 8;   // 标准工作日 8 小时，日定额↔小时定额换算基准
const EFF_HOURS_EXPR = `CASE
    WHEN cop.daily_quota > 0 THEN s.qty * ${STD_WORK_HOURS} / cop.daily_quota
    WHEN p.hour_quota > 0 THEN s.qty * 1.0 / p.hour_quota
    ELSE 0 END`;
const EFF_FROM = `FROM jj_scan_records s
    LEFT JOIN jj_cut_order_processes cop ON cop.id = s.order_process_id
    LEFT JOIN jj_processes p ON p.id = s.process_id`;
async function effectiveHours(userId, datePattern, exact) {
  const row = await db.prepare(`
    SELECT COALESCE(SUM(${EFF_HOURS_EXPR}),0) AS eh ${EFF_FROM}
    WHERE s.user_id = ? AND s.date ${exact ? "=" : "LIKE"} ?`).get(userId, datePattern);
  return row ? row.eh : 0;
}
async function attendanceSum(userId, datePattern) {
  const row = await db.prepare("SELECT COALESCE(SUM(hours),0) AS h FROM jj_attendance WHERE user_id=? AND date LIKE ?").get(userId, datePattern);
  return row ? row.h : 0;
}

router.get("/efficiency/daily", A.authRequired, async (req, res) => {
  const { date } = req.query;
  let userId = req.query.userId;
  if (!date) return res.status(400).json({ error: "缺少日期" });
  if (!userId) userId = req.user.id;
  if (userId !== req.user.id && !A.isManager(req.user)) return res.status(403).json({ error: "没有权限查看他人效率" });
  const eh = await effectiveHours(userId, date, true);
  const att = await db.prepare("SELECT hours FROM jj_attendance WHERE user_id=? AND date=?").get(userId, date);
  const attHours = att ? att.hours : 0;
  res.json({ date, userId, effectiveHours: eh, attendanceHours: attHours, percent: attHours > 0 ? eh / attHours : null });
});

router.get("/efficiency/monthly", A.authRequired, async (req, res) => {
  const { month } = req.query;
  let userId = req.query.userId;
  if (!month) return res.status(400).json({ error: "缺少月份" });
  if (!userId) userId = req.user.id;
  if (userId !== req.user.id && !A.isManager(req.user)) return res.status(403).json({ error: "没有权限查看他人效率" });
  const eh = await effectiveHours(userId, month + "%", false);
  const attHours = await attendanceSum(userId, month + "%");
  res.json({ month, userId, effectiveHours: eh, attendanceHours: attHours, percent: attHours > 0 ? eh / attHours : null });
});

// 全员一次性按人 GROUP BY 聚合（固定 3 条 SQL，不随人数增长）
async function monthlyAggByUser(month) {
  const pattern = month + "%";
  const [effRows, qtyRows, attRows] = await Promise.all([
    db.prepare(`
      SELECT s.user_id, COALESCE(SUM(${EFF_HOURS_EXPR}),0) AS eh ${EFF_FROM}
      WHERE s.date LIKE ? GROUP BY s.user_id`).all(pattern),
    db.prepare("SELECT user_id, COALESCE(SUM(qty),0) AS q FROM jj_scan_records WHERE date LIKE ? GROUP BY user_id").all(pattern),
    db.prepare("SELECT user_id, COALESCE(SUM(hours),0) AS h FROM jj_attendance WHERE date LIKE ? GROUP BY user_id").all(pattern)
  ]);
  const toMap = (rows, k) => Object.fromEntries(rows.map((r) => [r.user_id, Number(r[k]) || 0]));
  return { eh: toMap(effRows, "eh"), qty: toMap(qtyRows, "q"), att: toMap(attRows, "h") };
}

// 管理员看板：全员某月完成百分比
// 管理员自己不是计件工、不参与考勤，所以不列在效率榜里（跟薪资汇总/员工列表口径一致）
router.get("/efficiency/summary", A.authRequired, async (req, res) => {
  const { month } = req.query;
  if (!month) return res.status(400).json({ error: "缺少月份" });
  const [users, roles, agg] = await Promise.all([
    db.prepare("SELECT id, name, role FROM users WHERE deleted = 0 AND role <> 'admin'").all(),
    getSetting("roles", []),
    monthlyAggByUser(month)
  ]);
  // 看板不带工资：工资是「薪资管理」的内容，只给管理员/主管看，效率榜所有人都能开
  const list = users.map((u) => {
    const eh = agg.eh[u.id] || 0, attHours = agg.att[u.id] || 0;
    return {
      userId: u.id, name: u.name, role: u.role, roleLabel: roleLabelWith(roles, u.role),
      qty: agg.qty[u.id] || 0,
      effectiveHours: eh, attendanceHours: attHours,
      percent: attHours > 0 ? eh / attHours : null
    };
  });
  res.json({ month, list });
});

/* ---------------- 薪资管理：计件工资 = Σ(打点数量 × 工序单价) ---------------- */
// 单价优先用打点快照，没快照的老记录才回落全局单价（改工价不追溯历史工资）；
// LEFT JOIN：扫扎记录 process_id 指向款式工序，在 jj_processes 里没有对应行
const PRICE_EXPR = "COALESCE(s.unit_price, p.unit_price, 0)";
const WAGE_EXPR = `s.qty * ${PRICE_EXPR}`;
const WAGE_FROM = "FROM jj_scan_records s LEFT JOIN jj_processes p ON p.id = s.process_id";
// 已结算 = 这条打点记录被哪次结算收走了（settle_id 非空）；待结算 = 总额 - 已结算。
// 两个数都从打点记录现算，不读结算单上的金额，保证「已结+待结=计件合计」永远对得上。
const WAGE_COLS = `COALESCE(SUM(${WAGE_EXPR}),0) AS w,
  COALESCE(SUM(CASE WHEN s.settle_id IS NOT NULL THEN ${WAGE_EXPR} ELSE 0 END),0) AS settled`;
const splitOf = (row) => {
  const w = Number(row && row.w) || 0, settled = Number(row && row.settled) || 0;
  return { pieceWage: w, settled, unsettled: w - settled };
};
async function wageSplit(userId, datePattern) {
  return splitOf(await db.prepare(
    `SELECT ${WAGE_COLS} ${WAGE_FROM} WHERE s.user_id = ? AND s.date LIKE ?`).get(userId, datePattern));
}
async function payrollFor(userId, month) {
  return await wageSplit(userId, month + "%");
}

router.get("/payroll/mine", A.authRequired, async (req, res) => {
  const { month } = req.query;
  if (!month) return res.status(400).json({ error: "缺少月份" });
  res.json(Object.assign({ month, userId: req.user.id }, await payrollFor(req.user.id, month)));
});

// 月份 → 日期区间。薪资页的筛选是「开始~结束」，但调整项和通知仍按月记，
// 所以区间正好覆盖一个整月时把 month 还原出来，覆盖不了就没有调整项可言。
function monthRange(month) {
  const m = String(month || "").match(/^(\d{4})-(\d{2})$/);
  if (!m) return null;
  const last = new Date(Number(m[1]), Number(m[2]), 0).getDate();
  return { from: `${month}-01`, to: `${month}-${String(last).padStart(2, "0")}` };
}
function rangeMonth(from, to) {
  const m = String(from || "").slice(0, 7);
  const r = monthRange(m);
  return r && r.from === from && r.to === to ? m : null;
}
// 把请求里的 month 或 from/to 统一成 {from,to}；两个都没有就报错，不默默查全库
function readRange(q) {
  if (q.from || q.to) {
    const from = String(q.from || "0000-01-01"), to = String(q.to || "9999-12-31");
    if ((q.from && !isDay(from)) || (q.to && !isDay(to))) return null;
    return from <= to ? { from, to } : { from: to, to: from };
  }
  return monthRange(q.month);
}

/* 薪资几个接口（汇总 / 按裁床单 / 按天 / 明细 / 结算）共用这一份筛选，这样屏幕上看到的、导出来的、
 * 真正结掉的永远是同一批打点。管理员不算计件工资，一律不列。
 * 款式认打点记录上的 style_id，orderId=none 是只看自由打点 */
const PAY_FROM = `${WAGE_FROM} JOIN users u ON u.id = s.user_id`;
const PAY_FILTERS = { userId: "s.user_id", role: "u.role", deptId: "u.dept_id", orderId: "s.order_id", styleId: "s.style_id" };
function payWhere(q, range) {
  const where = ["s.date >= ?", "s.date <= ?", "u.role <> 'admin'"], args = [range.from, range.to];
  for (const [k, col] of Object.entries(PAY_FILTERS)) {
    if (k === "orderId" && q[k] === "none") where.push("s.order_id IS NULL");
    else if (q[k]) { where.push(`${col} = ?`); args.push(String(q[k])); }
  }
  return { where, args };
}

// 「裁床」框搜床次 / 制单号，「款式」框搜款名 / 款号，跟车间报号的习惯一致
function bedStyleWhere(q, where, args) {
  const bedKw = String(q.bedKw || "").trim(), styleKw = String(q.styleKw || "").trim();
  if (/^\d+$/.test(bedKw)) { where.push("(o.bed_no = ? OR o.doc_no = ?)"); args.push(Number(bedKw), bedKw); }
  else if (bedKw) { where.push("o.doc_no LIKE ?"); args.push(`%${bedKw}%`); }
  if (styleKw) { where.push("(st.code LIKE ? OR st.name LIKE ?)"); args.push(`%${styleKw}%`, `%${styleKw}%`); }
}

// 薪资汇总。筛选：日期区间 + 员工 / 岗位 / 部门 / 裁床单 / 款式。
// 计件、已结、待结三个数一律从打点记录现算，保证「已结 + 待结 = 计件」永远成立。
router.get("/payroll/summary", A.authRequired, async (req, res) => {
  const range = readRange(req.query);
  if (!range) return res.status(400).json({ error: "缺少月份或日期区间" });
  const { where, args } = payWhere(req.query, range);

  const [users, roles, depts, wageRows] = await Promise.all([
    // 离职的人也要列出来：他可能还有没结清的工钱，漏掉就是真的少发钱
    db.prepare("SELECT id, name, phone, role, dept_id, deleted, created_at FROM users WHERE role <> 'admin'").all(),
    getSetting("roles", []),
    db.prepare("SELECT id, name FROM jj_depts").all(),
    db.prepare(`SELECT s.user_id, ${WAGE_COLS},
      COALESCE(SUM(s.qty),0) AS done_qty,
      COALESCE(SUM(CASE WHEN ${PRICE_EXPR} = 0 THEN s.qty ELSE 0 END),0) AS no_price_qty
      ${PAY_FROM} WHERE ${where.join(" AND ")} GROUP BY s.user_id`).all(...args),
  ]);

  const wageOf = Object.fromEntries(wageRows.map((r) => [r.user_id, r]));
  const deptName = Object.fromEntries(depts.map((d) => [d.id, d.name]));
  let list = users.map((u) => {
    const row = wageOf[u.id];
    const sp = splitOf(row);
    return Object.assign({
      userId: u.id, name: u.name, phone: u.phone, role: u.role,
      roleLabel: roleLabelWith(roles, u.role),
      deptId: u.dept_id || null, deptName: u.dept_id ? (deptName[u.dept_id] || "") : "",
      active: !u.deleted, joinedAt: u.created_at,
      doneQty: Number(row && row.done_qty) || 0,
      noPriceQty: Number(row && row.no_price_qty) || 0
    }, sp);
  });
  // 这段时间没干活的人不占一行（全厂几十上百人，不然满屏都是 0）
  list = list.filter((x) => x.doneQty !== 0 || x.pieceWage !== 0);

  const sum = (k) => list.reduce((n, x) => n + (Number(x[k]) || 0), 0);
  res.json({
    from: range.from, to: range.to, month: rangeMonth(range.from, range.to),
    list,
    totals: { pieceWage: sum("pieceWage"), settled: sum("settled"), unsettled: sum("unsettled") }
  });
});

// 2026-06 -> "6月"，通知里的胶囊标签用，跟 fmtMonth(年月都带) 是两个格式，这里更短
function monthChip(m) {
  const mm = String(m).match(/^(\d{4})-(\d{1,2})$/);
  return mm ? `${+mm[2]}月薪资` : `${m}薪资`;
}
/* ---------------- 两张薪资报表：按裁床单看 / 计件明细 ----------------
 * 两张表跟薪资列表是同一笔账，只是把 WAGE_EXPR 换个维度汇总。 */

// 按裁床单汇总：这个月每张裁床单发出去多少计件工资，已结多少、还欠多少
router.get("/payroll/by-order", A.authRequired, async (req, res) => {
  const range = readRange(req.query);
  if (!range) return res.status(400).json({ error: "缺少月份或日期区间" });
  const { where, args } = payWhere(req.query, range);
  bedStyleWhere(req.query, where, args);
  const rows = await db.prepare(`
    SELECT s.order_id, o.doc_no, o.bed_no, o.cut_date, o.total_qty,
      st.code AS style_code, st.name AS style_name,
      ${WAGE_COLS},
      COUNT(*) AS records, COUNT(DISTINCT s.user_id) AS workers, COALESCE(SUM(s.qty),0) AS qty,
      COALESCE(SUM(CASE WHEN ${PRICE_EXPR} = 0 THEN s.qty ELSE 0 END),0) AS no_price_qty
    ${PAY_FROM}
      LEFT JOIN jj_cut_orders o ON o.id = s.order_id
      LEFT JOIN jj_styles st ON st.id = o.style_id
    WHERE ${where.join(" AND ")}
    GROUP BY s.order_id, o.doc_no, o.bed_no, o.cut_date, o.total_qty, st.code, st.name
    ORDER BY o.cut_date IS NULL, o.cut_date DESC, o.bed_no DESC
  `).all(...args);
  res.json({
    month: req.query.month || rangeMonth(range.from, range.to), from: range.from, to: range.to,
    orders: rows.map((r) => Object.assign(splitOf(r), {
      orderId: r.order_id, docNo: r.doc_no, bedNo: r.bed_no, cutDate: r.cut_date,
      styleCode: r.style_code, styleName: r.style_name, totalQty: r.total_qty,
      records: Number(r.records) || 0, workers: Number(r.workers) || 0, qty: Number(r.qty) || 0,
      noPriceQty: Number(r.no_price_qty) || 0
    }))
  });
});

// 日产月结账单：一人一天一行（这个人这天做了多少件、多少钱）。
// 「累计」是前端按人从区间第一天往下累加出来的显示列，不入库。
router.get("/payroll/by-day", A.authRequired, async (req, res) => {
  const range = readRange(req.query);
  if (!range) return res.status(400).json({ error: "缺少月份或日期区间" });
  const { where, args } = payWhere(req.query, range);
  const rows = await db.prepare(`
    SELECT s.user_id, s.date, u.name AS user_name, u.phone AS user_phone, u.deleted,
      COALESCE(SUM(s.qty),0) AS qty, COUNT(*) AS records, ${WAGE_COLS}
    ${PAY_FROM}
    WHERE ${where.join(" AND ")}
    GROUP BY s.user_id, u.name, u.phone, u.deleted, s.date
    ORDER BY u.name, s.date`).all(...args);
  res.json({
    from: range.from, to: range.to, month: rangeMonth(range.from, range.to),
    rows: rows.map((r) => Object.assign(splitOf(r), {
      userId: r.user_id, name: r.user_name, phone: r.user_phone, active: !r.deleted,
      date: r.date, qty: Number(r.qty) || 0, records: Number(r.records) || 0
    }))
  });
});

// 计件明细：一条打点一行。按月 + 员工 / 裁床单 / 已结未结 / 关键词筛，分页
const DETAIL_PAGE_SIZE = 50;
// 导出时不分页，一次把筛出来的全给前端。封顶是防内存炸：正常一个月几千条，
// 真到两万条说明月份选错了或者该按员工分批导
const DETAIL_EXPORT_MAX = 20000;
router.get("/payroll/details", A.authRequired, async (req, res) => {
  const { status, kw } = req.query;
  const range = readRange(req.query);
  if (!range) return res.status(400).json({ error: "缺少月份或日期区间" });
  const exporting = req.query.all === "1";
  const page = Math.max(1, Number(req.query.page) || 1);
  const { where, args } = payWhere(req.query, range);
  bedStyleWhere(req.query, where, args);
  if (status === "settled") where.push("s.settle_id IS NOT NULL");
  else if (status === "unsettled") where.push("s.settle_id IS NULL");
  if (kw && String(kw).trim()) {
    const like = "%" + String(kw).trim() + "%";
    where.push(`(u.name LIKE ? OR st.code LIKE ? OR st.name LIKE ?
      OR COALESCE(cop.name, sp.name, p.name) LIKE ? OR o.doc_no LIKE ? OR b.ticket_no LIKE ?)`);
    args.push(like, like, like, like, like, like);
  }
  const FROM = `${PAY_FROM}
    LEFT JOIN jj_cut_order_processes cop ON cop.id = s.order_process_id
    LEFT JOIN jj_style_processes sp ON sp.id = s.process_id
    LEFT JOIN jj_cut_bundles b ON b.id = s.bundle_id
    LEFT JOIN jj_cut_orders o ON o.id = s.order_id
    LEFT JOIN jj_styles st ON st.id = o.style_id
    WHERE ` + where.join(" AND ");

  // 合并：同一个款、同一道工序、同一个单价、同样结没结的归成一行
  const merge = req.query.merge === "1";
  const MERGED = `SELECT t.user_name, t.style_code, t.style_name, t.process_name, t.price, t.settle_id, SUM(t.qty) AS qty, COUNT(*) AS records
    FROM (SELECT s.user_id, u.name AS user_name, o.style_id, st.code AS style_code, st.name AS style_name, COALESCE(cop.name, sp.name, p.name) AS process_name,
      ${PRICE_EXPR} AS price, IF(s.settle_id IS NULL, NULL, 1) AS settle_id, s.qty ${FROM}) t
    GROUP BY t.user_id, t.user_name, t.style_id, t.style_code, t.style_name, t.process_name, t.price, t.settle_id`;
  const [cnt, sum, rows] = await Promise.all([
    db.prepare(merge ? `SELECT COUNT(*) AS n FROM (${MERGED}) m` : "SELECT COUNT(*) AS n " + FROM).get(...args),
    db.prepare(`SELECT ${WAGE_COLS}, COALESCE(SUM(CASE WHEN ${PRICE_EXPR} = 0 THEN s.qty ELSE 0 END),0) AS no_price ` + FROM).get(...args),
    db.prepare(merge ? MERGED + " ORDER BY t.style_code, t.process_name, t.price, t.user_id, t.settle_id LIMIT ? OFFSET ?" : `SELECT s.id, s.qty, s.date, s.created_at, s.settle_id, ${PRICE_EXPR} AS price,
      u.name AS user_name, COALESCE(cop.name, sp.name, p.name) AS process_name,
      b.bundle_no, b.ticket_no, b.color, b.size, b.qty AS bundle_qty,
      o.doc_no, o.bed_no, st.code AS style_code, st.name AS style_name
      ` + FROM + " ORDER BY s.created_at DESC LIMIT ? OFFSET ?")
      .all(...args, exporting ? DETAIL_EXPORT_MAX : DETAIL_PAGE_SIZE, exporting ? 0 : (page - 1) * DETAIL_PAGE_SIZE)
  ]);
  res.json({
    month: req.query.month || rangeMonth(range.from, range.to), from: range.from, to: range.to,
    page: exporting ? 1 : page, pageSize: exporting ? DETAIL_EXPORT_MAX : DETAIL_PAGE_SIZE,
    truncated: exporting && Number(cnt && cnt.n) > DETAIL_EXPORT_MAX,
    total: Number(cnt && cnt.n) || 0,
    sum: Object.assign(splitOf(sum), { noPriceQty: Number(sum && sum.no_price) || 0 }),
    rows: rows.map((r) => Object.assign(r, {
      settled: !!r.settle_id,
      // 留 4 位小数：工价有 0.1176 这种，逐条四舍五入到分，几千条加起来跟合计能差出好几块
      amount: Math.round((Number(r.qty) || 0) * (Number(r.price) || 0) * 10000) / 10000
    }))
  });
});

/* ---------------- 结算：把「已经发过钱」的打点记录标出来 ----------------
 * 一次结算写一行 jj_wage_settlements，被它收走的打点记录 settle_id 指回这一行。
 * 所以「待结算」永远 = 这个月所有打点 - 已被某次结算收走的打点，不会重复发钱。 */

// 先建结算单再认领记录：UPDATE ... WHERE settle_id IS NULL 是原子的，
// 结算的同时有人在打点也不会把新记录算进来或漏掉（它们留给下一次结算）。
// q 是薪资页当时的筛选（见 payWhere）：屏幕上只筛了一张床次，就只结这张床次的钱。
// 都在调用方的事务连接里跑，一批人要么全结上、要么都没结。
// range = {from,to}；结算单上记的 month 取区间开始那个月（结算记录页按月查）
async function settleOne(conn, userId, q, range, operatorId) {
  const id = uid();
  const month = range.from.slice(0, 7);
  await conn.query(`INSERT INTO jj_wage_settlements
    (id,user_id,month,period_from,period_to,amount,record_count,created_by,created_at)
    VALUES(?,?,?,?,?,0,0,?,?)`, [id, userId, month, range.from, range.to, operatorId, Date.now()]);
  const { where, args } = payWhere(Object.assign({}, q, { userId }), range);
  const [claimed] = await conn.query(
    `UPDATE jj_scan_records s JOIN users u ON u.id = s.user_id SET s.settle_id = ?
     WHERE s.settle_id IS NULL AND ${where.join(" AND ")}`, [id, ...args]);
  if (!claimed.affectedRows) {
    await conn.query("DELETE FROM jj_wage_settlements WHERE id=?", [id]);
    return null;   // 没有待结算的记录，不留空结算单
  }
  const [[sum]] = await conn.query(
    `SELECT COALESCE(SUM(${WAGE_EXPR}),0) AS amount, COUNT(*) AS n ${WAGE_FROM} WHERE s.settle_id = ?`, [id]);
  await conn.query("UPDATE jj_wage_settlements SET amount=?, record_count=? WHERE id=?",
    [Number(sum.amount) || 0, Number(sum.n) || 0, id]);
  const [[row]] = await conn.query("SELECT * FROM jj_wage_settlements WHERE id=?", [id]);
  return row;
}

// 一批人要么全结上，要么都不动。结的同时车间还在打点、别人也可能在结同一批，数据库会让其中一个让路，
// 让路的重来一次就行，不用报错给人看
async function settleMany(ids, q, range, operatorId) {
  const users = [...new Set(ids.map(String))].sort();       // 都按同一个顺序结，两个人同时结才不容易互相卡住
  for (let left = 4; ; left--) {
    const done = [], conn = await pool.getConnection();
    try {
      await conn.query("SET TRANSACTION ISOLATION LEVEL READ COMMITTED");   // 只锁要结的那几条，不挡正在打点的人
      await conn.beginTransaction();
      for (const userId of users) {
        const row = await settleOne(conn, userId, q, range, operatorId);
        if (row) done.push(row);
      }
      await conn.commit();
      return done;
    } catch (e) {
      await conn.rollback();
      if (!left || !["ER_LOCK_DEADLOCK", "ER_CHECKREAD"].includes(e.code)) throw e;
    } finally { conn.release(); }
  }
}

// 一次结一个人或一批人（薪资页的「结算」和「批量结算」走同一个接口）
router.post("/payroll/settle", A.authRequired, async (req, res) => {
  const range = readRange(req.body || {});
  const ids = Array.isArray(req.body && req.body.userIds) ? req.body.userIds
    : (req.body && req.body.userId ? [req.body.userId] : []);
  if (!range || !ids.length) return res.status(400).json({ error: "缺少员工/日期区间" });
  const done = await settleMany(ids, req.body, range, req.user.id);
  if (!done.length) return res.status(400).json({ error: "这些人在这段时间都没有待结算的工资" });
  const total = done.reduce((n, r) => n + Number(r.amount || 0), 0);
  const label = rangeMonth(range.from, range.to) || `${range.from} ~ ${range.to}`;
  const partly = req.body.orderId || req.body.styleId ? "（只结筛选的床次/款式）" : "";
  await logOp(req.user.id, `结算 ${label} 工资${partly}：${done.length} 人，合计 ${total.toFixed(3)} 元`, "pay");
  const targetLabel = rangeMonth(range.from, range.to) ? monthChip(rangeMonth(range.from, range.to)) : "计件工资";
  await notifyUsers(done.map((r) => r.user_id),
    `${req.user.name} 结算了你的${targetLabel}`, "/payroll", req.user.id,
    { actorName: req.user.name, targetLabel, what: "结算了这个月的计件工资" });
  res.json({ settlements: done, total });
});

// 结算记录：按结算日期或月份筛，最多列最近 200 笔；合计按全部算，不受这个上限影响
const SETTLE_LIST_MAX = 200;
router.get("/payroll/settlements", A.authRequired, async (req, res) => {
  const { month, from, to } = req.query;
  // 结算日期筛的是「什么时候点的结算」(created_at)，跟结的是哪段工期(period_from/to)不是一回事
  const where = [], args = [];
  if (isDay(from)) { where.push("st.created_at >= ?"); args.push(cnDayStart(from)); }
  if (isDay(to)) { where.push("st.created_at < ?"); args.push(cnDayStart(to) + 86400000); }
  if (!from && !to && month) { where.push("st.month = ?"); args.push(month); }
  const cond = where.length ? "WHERE " + where.join(" AND ") : "";
  const sum = await db.prepare(
    `SELECT COUNT(*) AS n, COALESCE(SUM(st.amount),0) AS amount FROM jj_wage_settlements st ${cond}`).get(...args);
  const rows = await db.prepare(`
    SELECT st.*, u.name AS user_name, u.phone AS user_phone, op.name AS operator_name
    FROM jj_wage_settlements st
    LEFT JOIN users u ON u.id = st.user_id
    LEFT JOIN users op ON op.id = st.created_by
    ${cond}
    ORDER BY st.created_at DESC LIMIT ${SETTLE_LIST_MAX}`).all(...args);
  res.json({ month: month || null, from: from || null, to: to || null, settlements: rows,
    count: Number(sum.n) || 0, total: Number(sum.amount) || 0 });
});

// 取消结算：把这次收走的记录放回待结算，再删掉结算单
router.delete("/payroll/settlements/:id", A.authRequired, async (req, res) => {
  const st = await db.prepare("SELECT * FROM jj_wage_settlements WHERE id=?").get(req.params.id);
  if (!st) return res.status(404).json({ error: "结算记录不存在" });
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    await conn.query("UPDATE jj_scan_records SET settle_id=NULL WHERE settle_id=?", [st.id]);
    await conn.query("DELETE FROM jj_wage_settlements WHERE id=?", [st.id]);
    await conn.commit();
  } catch (e) { await conn.rollback(); throw e; } finally { conn.release(); }
  await logOp(req.user.id, `取消 ${st.month} 的一笔结算：${Number(st.amount).toFixed(3)} 元`, "pay");
  const targetLabel = monthChip(st.month);
  await notifyUsers([st.user_id], `${req.user.name} 取消了你的${targetLabel}结算`, "/payroll", req.user.id,
    { actorName: req.user.name, targetLabel, what: "取消了这个月的一笔结算" });
  res.json({ ok: true });
});

module.exports = router;
