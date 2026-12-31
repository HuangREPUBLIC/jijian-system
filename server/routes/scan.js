"use strict";
// 打点：扫菲票记录的新增 / 查询 / 删除，以及全员打点流水。
const express = require("express");
const { db, pool, uid } = require("../db");
const A = require("../auth");
const { logOp } = require("../oplog");
const { notifyManagers } = require("../notify");
const cutting = require("../routes_cutting");
const { resolvePrice } = require("../pricing");
const { cnToday, isDay } = require("../daytime");
const { wrapAsync } = require("../async_router");
const { recordPrices } = require("./shared");

const router = express.Router();
wrapAsync(router, ["get", "post", "put", "patch", "delete", "all"]);

// 件数/金额进通知文案前先收一下小数：裁床件数是 DOUBLE，30 有可能读成 30.000000000000004
const round2 = (n) => Math.round(Number(n || 0) * 100) / 100;

/* ---------------- 打点 ---------------- */
// 两种形态：扫扎（ticketNo 或 orderId+bundleNo+orderProcessId，不给 qty=完成剩余，单价按
// 尺码/岗位解析后存快照）；或自由打点（processId+qty，单价留空回落全局单价）
router.post("/scan", A.authRequired, async (req, res) => {
  const { ticketNo, orderId, bundleNo, orderProcessId, processId, styleId, userId } = req.body || {};
  // 日期按中国时区算，不能截 UTC 日期——凌晨 0-8 点会被算成"昨天"，跨月时错记工资月份
  const date = (req.body && req.body.date) || cnToday();
  if (!isDay(date) || date > cnToday()) return res.status(400).json({ error: "打点日期不对" });

  let targetUserId = req.user.id;
  if (userId && userId !== req.user.id) {
    if (!A.canActAsAdmin(req.user)) return res.status(403).json({ error: "没有权限代别人打点" });
    targetUserId = userId;
  }
  const actor = targetUserId === req.user.id ? req.user : await A.userById(targetUserId);
  if (!actor || actor.deleted) return res.status(400).json({ error: "员工不存在" });

  // 只传 orderId 或只传 bundleNo：不能掉进自由打点分支，报错会跟真正缺的东西对不上
  if (orderId !== undefined && bundleNo === undefined) {
    return res.status(400).json({ error: "按扎打点需要同时给 orderId 和 bundleNo，缺少 bundleNo" });
  }
  if (bundleNo !== undefined && orderId === undefined) {
    return res.status(400).json({ error: "按扎打点需要同时给 orderId 和 bundleNo，缺少 orderId" });
  }

  const isBundleScan = ticketNo !== undefined || (orderId !== undefined && bundleNo !== undefined);
  if (!isBundleScan) {
    // —— 老的自由打点 —— 没有裁床件数兜底，填多少算多少钱，所以只给能代别人打点的人用
    if (!A.canActAsAdmin(req.user)) return res.status(403).json({ error: "没有权限自由打点，请扫菲票" });
    if (!processId || req.body.qty === undefined) return res.status(400).json({ error: "缺少工序/数量" });
    const proc = await db.prepare("SELECT * FROM jj_processes WHERE id = ? AND deleted = 0").get(processId);
    if (!proc) return res.status(400).json({ error: "工序不存在" });
    const freeQty = Number(req.body.qty);
    if (!(freeQty > 0 && Number.isFinite(freeQty))) return res.status(400).json({ error: "件数要大于 0" });
    const id = uid();
    await db.prepare(
      "INSERT INTO jj_scan_records(id,user_id,style_id,process_id,date,qty,created_at) VALUES(?,?,?,?,?,?,?)")
      .run(id, targetUserId, styleId || null, processId, date, freeQty, Date.now());
    return res.json({ record: await db.prepare("SELECT * FROM jj_scan_records WHERE id=?").get(id) });
  }

  // —— 扫扎打点 ——
  const bundle = ticketNo !== undefined
    ? await db.prepare("SELECT * FROM jj_cut_bundles WHERE ticket_no = ?").get(Number(ticketNo))
    : await db.prepare("SELECT * FROM jj_cut_bundles WHERE order_id = ? AND bundle_no = ?").get(orderId, Number(bundleNo));
  if (!bundle) return res.status(400).json({ error: "找不到这张菲票，请确认扎号/菲票号" });

  const order = await db.prepare("SELECT * FROM jj_cut_orders WHERE id=? AND deleted=0").get(bundle.order_id);
  if (!order) return res.status(400).json({ error: "这张菲票所属的裁床单已删除" });

  const proc = await db.prepare("SELECT * FROM jj_cut_order_processes WHERE id=? AND order_id=? AND deleted=0")
    .get(orderProcessId, bundle.order_id);
  if (!proc) return res.status(400).json({ error: "工序不存在或不属于这张裁床单" });

  // 查已完成数→校验超额→插入 必须在事务里用 FOR UPDATE 锁住这一扎串行化，否则并发打点会超额；
  // 事务内只能用 conn.query，db.prepare 跑在事务外锁不住
  const conn = await pool.getConnection();
  let id, qty, unitPrice, remaining;
  try {
    await conn.beginTransaction();
    // 件数、尺码（分码单价要用）和工序都以锁住之后读到的为准：刚才那一下可能有人正在改裁床件数、同步工序
    const [[locked]] = await conn.query("SELECT qty, size FROM jj_cut_bundles WHERE id = ? FOR UPDATE", [bundle.id]);
    const [[procNow]] = await conn.query("SELECT id FROM jj_cut_order_processes WHERE id = ? AND deleted = 0 LOCK IN SHARE MODE", [proc.id]);
    if (!locked || !procNow) {
      await conn.rollback();
      return res.status(400).json({ error: "这张菲票或工序刚被改过，请重新扫一次" });
    }

    const [doneRows] = await conn.query(
      "SELECT COALESCE(SUM(qty),0) AS done FROM jj_scan_records WHERE bundle_id=? AND order_process_id=?",
      [bundle.id, proc.id]);
    const done = Number(doneRows[0].done) || 0;
    const left = locked.qty - done;
    if (left <= 0) {
      await conn.rollback();
      return res.status(400).json({ error: `扎号 ${bundle.bundle_no} 的「${proc.name}」已经做完了` });
    }

    qty = req.body.qty === undefined || req.body.qty === "" ? left : Number(req.body.qty);
    if (!(qty > 0)) {
      await conn.rollback();
      return res.status(400).json({ error: "件数要大于 0" });
    }
    if (qty > left) {
      await conn.rollback();
      return res.status(400).json({ error: `超了，扎号 ${bundle.bundle_no} 的「${proc.name}」只剩 ${left} 件` });
    }

    // 单价在打点这一刻定死：之后改工价不会追溯改动已经算过的工资
    unitPrice = resolvePrice(proc, { size: locked.size, role: actor.role });
    remaining = left - qty;

    id = uid();
    await conn.query(
      `INSERT INTO jj_scan_records(id,user_id,style_id,process_id,date,qty,created_at,order_id,bundle_id,order_process_id,unit_price)
       VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
      [id, targetUserId, bundle.style_id, proc.style_process_id || null, date, qty, Date.now(),
        order.id, bundle.id, proc.id, unitPrice]);

    await conn.commit();
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }

  // 协助扫菲：替别人记的活，留一笔是谁记的
  if (targetUserId !== req.user.id) {
    await logOp(req.user.id, `协助扫菲：${await scanLabel({ id })} ${actor.name} ${round2(qty)}件`, "scan");
  }
  const row = await db.prepare("SELECT * FROM jj_scan_records WHERE id=?").get(id);
  const [record] = await recordPrices(req.user,
    [Object.assign(row, { show_price: proc.show_price, visible_roles: proc.visible_roles })]);
  res.json({ record, bundle, remaining });

  // 响应后异步处理通知（不拖慢扫码响应）：整扎某工序做完才发通知（不逐笔发，避免刷屏），
  // 整单到 100% 再发完工通知
  (async () => {
    try {
      const st = await db.prepare("SELECT code, name FROM jj_styles WHERE id=?").get(order.style_id);
      const styleLabel = (st && (st.code || st.name)) || "";

      if (remaining === 0) {
        const target = `${styleLabel} · 扎号${bundle.bundle_no}`;
        const what = `完成「${proc.name}」${round2(bundle.qty)}件`;
        await notifyManagers(`${actor.name} ${target} ${what}`, "/cutprogress/" + order.id, req.user.id,
          { actorName: actor.name, targetLabel: target, what,
            tag: "scan-" + bundle.id + "-" + proc.id });
      }

      const done = await cutting.completedByOrder(order.id);
      if (order.total_qty > 0 && done >= order.total_qty) {
        const label = `${styleLabel} · 床次${order.bed_no}`;
        await notifyManagers(`${label} 已全部完工`, "/cutprogress/" + order.id, null,
          { actorName: "系统", targetLabel: label,
            what: `已全部完工（${Math.round(order.total_qty)}件）`, tag: "cut-" + order.id });
      }
    } catch (e) { console.error("[notify] 打点后续通知失败", e); }
  })();
});

router.get("/scan", A.authRequired, async (req, res) => {
  const { date } = req.query;
  let userId = req.query.userId;
  if (!userId) userId = req.user.id;
  if (userId !== req.user.id && !A.isManager(req.user)) return res.status(403).json({ error: "没有权限查看他人记录" });
  // 带出可读的工序名：扫扎产生的记录 process_id 指向 jj_style_processes，
  // 在 jj_processes 里没有对应行，只查工序模板的话前端只能显示一串 id。
  const SEL = `SELECT r.*, cop.name AS cop_name, cop.show_price, cop.visible_roles, sp.name AS sp_name, p.name AS proc_name,
      b.bundle_no, b.ticket_no, b.color, b.size
    FROM jj_scan_records r
    LEFT JOIN jj_cut_order_processes cop ON cop.id = r.order_process_id
    LEFT JOIN jj_style_processes sp ON sp.id = r.process_id
    LEFT JOIN jj_processes p ON p.id = r.process_id
    LEFT JOIN jj_cut_bundles b ON b.id = r.bundle_id
    WHERE r.user_id = ?`;
  const rows = date
    ? await db.prepare(SEL + " AND r.date = ? ORDER BY r.created_at DESC").all(userId, date)
    : await db.prepare(SEL + " ORDER BY r.created_at DESC LIMIT 200").all(userId);
  res.json({ records: (await recordPrices(req.user, rows)).map((r) => Object.assign(r, {
    process_name: r.cop_name || r.sp_name || r.proc_name || null
  })) });
});

// 这条打点是哪一扎哪道工序，操作记录和通知里用
const scanLabel = async (r) => {
  const x = await db.prepare(`SELECT st.code, st.name, o.bed_no, b.bundle_no, p.name AS proc FROM jj_scan_records s
    LEFT JOIN jj_styles st ON st.id = s.style_id LEFT JOIN jj_cut_orders o ON o.id = s.order_id
    LEFT JOIN jj_cut_bundles b ON b.id = s.bundle_id LEFT JOIN jj_cut_order_processes p ON p.id = s.order_process_id WHERE s.id=?`).get(r.id);
  return x && x.bundle_no ? `${x.code || x.name} 床次${x.bed_no} 扎号${x.bundle_no}「${x.proc || "工序"}」` : "自由打点";
};

/* ---------------- 改菲：把某人扫过的一条件数改对 ---------------- */
router.patch("/scan/:id", A.authRequired, async (req, res) => {
  const qty = Number(req.body && req.body.qty), note = String((req.body && req.body.note) || "").trim().slice(0, 200);
  if (!(Number.isInteger(qty) && qty > 0)) return res.status(400).json({ error: "调整后数量要填大于 0 的整数；这条不算数就用「删除」" });
  const r = await db.prepare("SELECT * FROM jj_scan_records WHERE id=?").get(req.params.id);
  if (!r) return res.status(404).json({ error: "记录不存在" });
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const fail = async (error) => { await conn.rollback(); return res.status(400).json({ error }); };
    // 跟扫菲一样先锁这一扎，别人同时扫这一扎时才不会加起来超过裁床件数
    if (r.bundle_id) {
      const [[b]] = await conn.query("SELECT qty, bundle_no FROM jj_cut_bundles WHERE id=? FOR UPDATE", [r.bundle_id]);
      const [[o]] = await conn.query("SELECT COALESCE(SUM(qty),0) AS q FROM jj_scan_records WHERE bundle_id=? AND order_process_id=? AND id<>?",
        [r.bundle_id, r.order_process_id, r.id]);
      const max = b ? b.qty - Number(o.q) : 0;
      if (qty > max) return await fail(`最多只能改到 ${round2(max)} 件，扎号 ${b ? b.bundle_no : ""} 这道工序就这么多`);
    }
    // 已结算的不能改：钱已经发了。条件写在 UPDATE 里，跟正在结算的人不会撞上
    const [up] = await conn.query("UPDATE jj_scan_records SET qty=?, note=? WHERE id=? AND settle_id IS NULL", [qty, note || null, r.id]);
    if (!up.affectedRows) return await fail("这条扫菲已经结算了，要先取消那笔结算才能改");
    await conn.commit();
  } catch (e) { await conn.rollback(); throw e; } finally { conn.release(); }

  if (qty !== r.qty) {
    const who = (await A.userById(r.user_id) || {}).name || "已删除的员工", label = await scanLabel(r);
    const what = `${who} ${round2(r.qty)} → ${qty} 件${note ? `（${note}）` : ""}`;
    await logOp(req.user.id, `改菲：${label} ${what}`, "scan");
    await notifyManagers(`${req.user.name} 改菲：${label} ${what}`, r.order_id ? "/cutprogress/" + r.order_id : "/", req.user.id,
      { actorName: req.user.name, targetLabel: label, what, tag: "scan-" + r.id });
  }
  const [record] = await recordPrices(req.user, [await db.prepare(`SELECT s.*, p.show_price, p.visible_roles FROM jj_scan_records s
    LEFT JOIN jj_cut_order_processes p ON p.id = s.order_process_id WHERE s.id=?`).get(r.id)]);
  res.json({ record });
});

router.delete("/scan/:id", A.authRequired, async (req, res) => {
  const r = await db.prepare("SELECT * FROM jj_scan_records WHERE id=?").get(req.params.id);
  if (!r) return res.status(404).json({ error: "记录不存在" });
  if (r.user_id !== req.user.id && !A.isManager(req.user)) return res.status(403).json({ error: "没有权限删除" });
  const label = await scanLabel(r);
  // 已经结算的不能删：删掉再扫一次，同一扎的钱就发两遍。条件写在 DELETE 里，跟正在结算的人不会撞上
  const gone = await db.prepare("DELETE FROM jj_scan_records WHERE id=? AND settle_id IS NULL").run(r.id);
  if (!gone.affectedRows) return res.status(400).json({ error: "这条打点已经结算了，要先取消那笔结算才能删" });
  const who = await A.userById(r.user_id);
  await logOp(req.user.id, `删除扫菲记录：${label} ${who ? who.name : "已删除的员工"} ${r.date} ${round2(r.qty)}件`, "scan");
  res.json({ ok: true });
});

// 打点记录：计件工/临时工只看自己的，主管/管理员看全员（可带 userId 查一人）；
// 工序名靠 LEFT JOIN 取：扫扎记录 process_id 指向 jj_style_processes，在 jj_processes 里没有对应行
router.get("/scan-all", A.authRequired, async (req, res) => {
  const { date, month } = req.query;
  if (!date && !month) return res.status(400).json({ error: "缺少日期或月份" });
  const seeAll = A.isManager(req.user);
  const onlyUserId = seeAll ? (req.query.userId || null) : req.user.id;

  const SEL = `SELECT s.*, u.name AS user_name, u.role AS user_role,
      cop.name AS cop_name, cop.show_price, cop.visible_roles, sp.name AS sp_name, p.name AS proc_name,
      b.bundle_no, b.ticket_no, b.color, b.size,
      st.code AS style_code, st.name AS style_name, o.bed_no
    FROM jj_scan_records s
    JOIN users u ON u.id = s.user_id
    LEFT JOIN jj_cut_order_processes cop ON cop.id = s.order_process_id
    LEFT JOIN jj_style_processes sp ON sp.id = s.process_id
    LEFT JOIN jj_processes p ON p.id = s.process_id
    LEFT JOIN jj_cut_bundles b ON b.id = s.bundle_id
    LEFT JOIN jj_cut_orders o ON o.id = s.order_id
    LEFT JOIN jj_styles st ON st.id = s.style_id
    WHERE `;
  const where = [], args = [];
  if (date) { where.push("s.date = ?"); args.push(date); }
  else { where.push("s.date LIKE ?"); args.push(month + "%"); }
  if (onlyUserId) { where.push("s.user_id = ?"); args.push(onlyUserId); }
  // 首页只要一个总数：明细有条数上限，拿明细加总会少算
  if (req.query.sum) {
    const t = await db.prepare("SELECT COALESCE(SUM(s.qty),0) AS q FROM jj_scan_records s JOIN users u ON u.id = s.user_id WHERE " + where.join(" AND ")).get(...args);
    return res.json({ qty: Number(t.q) || 0 });
  }
  const rows = await db.prepare(
    SEL + where.join(" AND ") + " ORDER BY s.created_at DESC LIMIT " + (date ? 500 : 300)).all(...args);

  res.json({
    scope: seeAll ? "all" : "mine",
    records: (await recordPrices(req.user, rows)).map((r) => Object.assign(r, {
      process_name: r.cop_name || r.sp_name || r.proc_name || "自由打点",
      // 单价藏起来的，金额也不报：拿金额除以件数就倒推出来了
      amount: r.unit_price === null && !A.can(req.user, "pay") ? null
        : Math.round((Number(r.qty) || 0) * (Number(r.unit_price) || 0) * 100) / 100
    }))
  });
});

module.exports = router;
