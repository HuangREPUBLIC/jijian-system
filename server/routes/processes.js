"use strict";
// 工序：工序增删改、工序模板、每日工资、配置信息（模板设置那几个开关）。
const express = require("express");
const { db, uid, getSetting, setSetting } = require("../db");
const A = require("../auth");
const { logOp } = require("../oplog");
const { notifyManagers } = require("../notify");
const { wrapAsync } = require("../async_router");
const { priceHidden } = require("../pricing");
const { jsonParseSafe, changeWhat, getFlags, seesAllPrices } = require("./shared");

const router = express.Router();
wrapAsync(router, ["get", "post", "put", "patch", "delete", "all"]);

// 通知文案："改了1个字段"带新值，改了多个就列字段名（超3个截断+总数）；
// skipValueKeys 给图片这类字段用，只报字段名不带值
const PROCESS_FIELD_LABELS = { name: "工序名", unit: "计量单位", stdQty: "标准定额", hourQuota: "小时定额", unitPrice: "单价" };

/* ---------------- 工序模板 ---------------- */
router.get("/processes", A.authRequired, async (req, res) => {
  const list = await db.prepare("SELECT * FROM jj_processes WHERE deleted = 0 ORDER BY created_at DESC").all();
  const all = await seesAllPrices(req.user);
  res.json({ processes: all ? list : list.map((p) => Object.assign(p, { unit_price: null })) });
});
router.post("/processes", A.authRequired, async (req, res) => {
  const { name, unit, stdQty, hourQuota, unitPrice } = req.body || {};
  if (!name || !stdQty || !hourQuota) return res.status(400).json({ error: "请填写工序名/标准定额/小时定额" });
  const id = uid();
  await db.prepare("INSERT INTO jj_processes(id,name,unit,std_qty,hour_quota,unit_price,deleted,created_at) VALUES(?,?,?,?,?,?,0,?)")
    .run(id, String(name).trim(), unit || null, Number(stdQty), Number(hourQuota), unitPrice !== undefined ? Number(unitPrice) : null, Date.now());
  await logOp(req.user.id, `新增工序模板：${String(name).trim()}`, "tpl");
  await notifyManagers(`${req.user.name} 新增了工序模板「${String(name).trim()}」`, "/processes", req.user.id);
  res.json({ process: await db.prepare("SELECT * FROM jj_processes WHERE id=?").get(id) });
});
router.patch("/processes/:id", A.authRequired, async (req, res) => {
  const p = await db.prepare("SELECT * FROM jj_processes WHERE id=?").get(req.params.id);
  if (!p || p.deleted) return res.status(404).json({ error: "工序不存在" });
  const body = req.body || {};
  const { name, unit, stdQty, hourQuota, unitPrice } = body;
  if (name !== undefined) await db.prepare("UPDATE jj_processes SET name=? WHERE id=?").run(String(name).trim(), p.id);
  if (unit !== undefined) await db.prepare("UPDATE jj_processes SET unit=? WHERE id=?").run(unit, p.id);
  if (stdQty !== undefined) await db.prepare("UPDATE jj_processes SET std_qty=? WHERE id=?").run(Number(stdQty), p.id);
  if (hourQuota !== undefined) await db.prepare("UPDATE jj_processes SET hour_quota=? WHERE id=?").run(Number(hourQuota), p.id);
  if (unitPrice !== undefined) await db.prepare("UPDATE jj_processes SET unit_price=? WHERE id=?").run(Number(unitPrice), p.id);
  await logOp(req.user.id, `修改工序模板：${p.name}`, "tpl");
  const what = changeWhat(PROCESS_FIELD_LABELS, body) || `修改了工序模板「${p.name}」`;
  await notifyManagers(`${req.user.name} 在「${p.name}」${what}`, "/processes", req.user.id,
    { actorName: req.user.name, targetLabel: p.name, what });
  res.json({ process: await db.prepare("SELECT * FROM jj_processes WHERE id=?").get(p.id) });
});
router.delete("/processes/:id", A.authRequired, async (req, res) => {
  const p = await db.prepare("SELECT * FROM jj_processes WHERE id=?").get(req.params.id);
  if (!p || p.deleted) return res.status(404).json({ error: "工序不存在" });
  await db.prepare("UPDATE jj_processes SET deleted=1 WHERE id=?").run(p.id);
  await logOp(req.user.id, `删除工序模板：${p.name}`, "tpl");
  res.json({ ok: true });
});

/* ---------------- 日工资基数 ---------------- */
// 工价 = 日工资基数 ÷ 日定额，行情变了随时改，不写死在代码里
const DAILY_WAGE_KEY = "jj_daily_wage";
router.get("/settings/daily-wage", A.authRequired, async (req, res) => {
  res.json({ value: Number(await getSetting(DAILY_WAGE_KEY, 100)) || 100 });
});
router.post("/settings/daily-wage", A.authRequired, async (req, res) => {
  const v = Number(req.body && req.body.value);
  if (!(v > 0)) return res.status(400).json({ error: "日工资基数要大于 0" });
  const old = Number(await getSetting(DAILY_WAGE_KEY, 100)) || 100;
  await setSetting(DAILY_WAGE_KEY, v);
  await logOp(req.user.id, `日工资基数：${old} → ${v}`, "tpl");
  await notifyManagers(`${req.user.name} 把日工资基数改成了 ${v} 元`, "/processes", req.user.id,
    { actorName: req.user.name, targetLabel: "日工资基数", what: `从 ${old} 元改成 ${v} 元` });
  res.json({ value: v });
});

/* ---------------- 工序模板（整套工序清单，跟 jj_processes 的单条定额模板是两回事） ---------------- */
router.get("/process-templates", A.authRequired, async (req, res) => {
  // 默认模板排最前：「选择模板」弹窗直接预选它
  const rows = await db.prepare(
    "SELECT * FROM jj_process_templates WHERE deleted=0 ORDER BY is_default DESC, created_at DESC").all();
  const all = await seesAllPrices(req.user);
  const itemsOf = (r) => jsonParseSafe(r.items, []).map((it) =>
    all || !priceHidden({ show_price: it.showPrice, visible_roles: it.visibleRoles }, req.user.role) ? it : Object.assign({}, it, { unitPrice: null, prices: {} }));
  res.json({ list: rows.map((r) => ({ id: r.id, name: r.name, items: itemsOf(r),
    isDefault: !!r.is_default, created_at: r.created_at })) });
});
router.post("/process-templates", A.authRequired, async (req, res) => {
  const name = String((req.body && req.body.name) || "").trim();
  const items = Array.isArray(req.body && req.body.items) ? req.body.items : [];
  if (!name) return res.status(400).json({ error: "请填写模板名称" });
  if (!items.length) return res.status(400).json({ error: "模板里至少要有一道工序" });
  const id = uid();
  await db.prepare("INSERT INTO jj_process_templates(id,name,items,created_by,created_at,deleted) VALUES(?,?,?,?,?,0)")
    .run(id, name, JSON.stringify(items), req.user.id, Date.now());
  await notifyManagers(`${req.user.name} 新增了工序模板「${name}」`, "/styles", req.user.id,
    { actorName: req.user.name, targetLabel: name, what: `保存了 ${items.length} 道工序的模板` });
  res.json({ template: { id, name, items } });
});
// 改模板就地改：原来前端是「删掉再建一个」，那样默认标记、创建时间都会丢，还每次都发一条「新增模板」通知
router.put("/process-templates/:id", A.authRequired, async (req, res) => {
  const t = await db.prepare("SELECT * FROM jj_process_templates WHERE id=? AND deleted=0").get(req.params.id);
  if (!t) return res.status(404).json({ error: "模板不存在" });
  const name = String((req.body && req.body.name) || "").trim();
  const items = Array.isArray(req.body && req.body.items) ? req.body.items : [];
  if (!name) return res.status(400).json({ error: "请填写模板名称" });
  if (!items.length) return res.status(400).json({ error: "模板里至少要有一道工序" });
  await db.prepare("UPDATE jj_process_templates SET name=?, items=? WHERE id=?")
    .run(name, JSON.stringify(items), t.id);
  res.json({ template: { id: t.id, name, items } });
});

// 设为默认：全厂只有一个默认模板，设新的就把旧的让出来
router.post("/process-templates/:id/default", A.authRequired, async (req, res) => {
  const t = await db.prepare("SELECT * FROM jj_process_templates WHERE id=? AND deleted=0").get(req.params.id);
  if (!t) return res.status(404).json({ error: "模板不存在" });
  await db.prepare("UPDATE jj_process_templates SET is_default=0 WHERE is_default=1").run();
  await db.prepare("UPDATE jj_process_templates SET is_default=1 WHERE id=?").run(t.id);
  res.json({ ok: true });
});

router.delete("/process-templates/:id", A.authRequired, async (req, res) => {
  const t = await db.prepare("SELECT * FROM jj_process_templates WHERE id=? AND deleted=0").get(req.params.id);
  if (!t) return res.status(404).json({ error: "模板不存在" });
  await db.prepare("UPDATE jj_process_templates SET deleted=1 WHERE id=?").run(t.id);
  res.json({ ok: true });
});

/* ---------------- 菲票模板（菲票设计器画出来的排版） ----------------
 * 模板只是一份"画布尺寸 + 一堆组件框"的 JSON，打印时前端按它摆位，所以后端只管存和校验边界。
 * 存在 settings 里，不另开表：全厂也就几份模板，没有查询需求。 */
const TICKET_FIELDS = ["styleCode", "styleName", "bundleNo", "qty", "size", "color", "bedNo", "vatNo", "potNo", "totalBundles", "totalQty", "cutDate", "shipDate", "ticketNote", "ticketNo",
  "orderNo", "docNo", "companyName", "note"];
const TICKET_TYPES = ["field", "text", "line", "qr"];
const MAX_TICKET_TPL = 20;

// 只收认识的字段，并把尺寸夹回画布内——坏数据会让打印页排版错乱，是真会印废一卷纸的
function cleanTicketTpl(body) {
  const name = String((body && body.name) || "").trim();
  if (!name) return { error: "请填写模板名称" };
  const w = Math.min(300, Math.max(10, Number(body.widthMm) || 40));
  const h = Math.min(300, Math.max(10, Number(body.heightMm) || 60));
  const items = (Array.isArray(body.items) ? body.items : []).slice(0, 60).map((it) => {
    const type = TICKET_TYPES.includes(it.type) ? it.type : "text";
    const num = (v, dflt, max) => Math.min(max, Math.max(0, Number(v) >= 0 ? Number(v) : dflt));
    const x = num(it.x, 0, w), y = num(it.y, 0, h);
    return {
      type,
      field: type === "field" && TICKET_FIELDS.includes(it.field) ? it.field : null,
      x, y,
      w: Math.min(w - x, Math.max(1, Number(it.w) || 20)),
      h: Math.min(h - y, Math.max(0.3, Number(it.h) || 4)),
      text: String(it.text || "").slice(0, 120),
      fontSize: Math.min(72, Math.max(4, Number(it.fontSize) || 9)),
      bold: !!it.bold,
      // 字体名前端会拼进 style 属性，这里也洗一遍：别人拿接口直接塞别的 CSS 声明进去
      font: String(it.font || "").replace(/[^\w一-龥 ,'"-]/g, "").slice(0, 60),
      align: ["left", "center", "right"].includes(it.align) ? it.align : "left"
    };
  });
  return { tpl: { name: name.slice(0, 40), widthMm: w, heightMm: h, paper: ["none", "holeTop", "holeBottom"].includes(body.paper) ? body.paper : "none", items } };
}

router.get("/ticket-templates", A.authRequired, async (req, res) => {
  res.json({ list: await getSetting("ticket_templates", []), defaultId: await getSetting("ticket_template_default", "") });
});

// 带 id 就是改，不带就是新建；第一份模板自动设成默认
router.post("/ticket-templates", A.authRequired, async (req, res) => {
  const { tpl, error } = cleanTicketTpl(req.body || {});
  if (error) return res.status(400).json({ error });
  const list = await getSetting("ticket_templates", []);
  const id = String((req.body || {}).id || "");
  const at = list.findIndex((t) => t.id === id);
  if (id && at < 0) return res.status(404).json({ error: "模板不存在" });
  if (at < 0 && list.length >= MAX_TICKET_TPL) return res.status(400).json({ error: `最多只能存 ${MAX_TICKET_TPL} 份模板` });
  const saved = Object.assign({ id: id || uid() }, tpl);
  if (at >= 0) list[at] = saved; else list.push(saved);
  await setSetting("ticket_templates", list);
  if (!(await getSetting("ticket_template_default", ""))) await setSetting("ticket_template_default", saved.id);
  await logOp(req.user.id, `${at >= 0 ? "修改" : "新增"}菲票模板：${saved.name}`, "tpl");
  res.json({ template: saved });
});

router.delete("/ticket-templates/:id", A.authRequired, async (req, res) => {
  const list = await getSetting("ticket_templates", []);
  const gone = list.find((t) => t.id === req.params.id);
  if (!gone) return res.status(404).json({ error: "模板不存在" });
  const left = list.filter((t) => t.id !== gone.id);
  await setSetting("ticket_templates", left);
  // 删掉的正好是默认模板时顺延到第一份，不能留一个指向空气的默认值
  if ((await getSetting("ticket_template_default", "")) === gone.id) {
    await setSetting("ticket_template_default", left.length ? left[0].id : "");
  }
  await logOp(req.user.id, `删除菲票模板：${gone.name}`, "tpl");
  res.json({ ok: true });
});

router.post("/ticket-templates/:id/default", A.authRequired, async (req, res) => {
  const list = await getSetting("ticket_templates", []);
  const t = list.find((x) => x.id === req.params.id);
  if (!t) return res.status(404).json({ error: "模板不存在" });
  await setSetting("ticket_template_default", t.id);
  await logOp(req.user.id, `把菲票模板「${t.name}」设为默认`, "tpl");
  res.json({ defaultId: t.id });
});

/* ---------------- 配置信息（模板设置） ---------------- */
const FLAG_LABELS = { hidePrice: "工价显示配置", printAutoClose: "菲票打印配置" };

router.get("/settings/flags", A.authRequired, async (req, res) => res.json({ flags: await getFlags() }));

router.post("/settings/flags", A.authRequired, async (req, res) => {
  const old = await getFlags();
  const next = Object.assign({}, old);
  for (const k of Object.keys(FLAG_LABELS)) {
    if (req.body && req.body[k] !== undefined) next[k] = !!req.body[k];
  }
  await setSetting("flags", next);
  const changed = Object.keys(FLAG_LABELS).filter((k) => next[k] !== old[k]);
  if (changed.length) {
    await logOp(req.user.id, "配置信息：" + changed.map((k) => `${FLAG_LABELS[k]} ${next[k] ? "开启" : "关闭"}`).join("、"), "tpl");
  }
  res.json({ flags: next });
});

module.exports = router;
