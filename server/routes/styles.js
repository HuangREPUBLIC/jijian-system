"use strict";
// 款式：款式增删改、缩略图、款式图片上传、尺码 / 颜色 / 客户选项、款式工序（含同步到裁床单）。
const express = require("express");
const multer = require("multer");
const path = require("path");
const { db, pool, uid, getSetting, setSetting, UPLOAD_DIR } = require("../db");
const A = require("../auth");
const { logOp } = require("../oplog");
const { notifyManagers } = require("../notify");
const cutting = require("../routes_cutting");
const { wrapAsync } = require("../async_router");
const { jsonParseSafe, changeWhat, seesAllPrices, stripPrices } = require("./shared");

const router = express.Router();
wrapAsync(router, ["get", "post", "put", "patch", "delete", "all"]);

const STYLE_FIELD_LABELS = { name: "款式名称", code: "款号", image: "封面图", images: "款式图片", size: "尺码", color: "颜色", customer: "客户", hasCutting: "是否裁床", note: "款式备注" };

/* ---------------- 款式管理 ---------------- */
// 列表只带缩略图不带原图（原图 base64 一张两三百KB，否则列表接口几十MB）：
// image=缩略图或回退原图，has_thumb 标记是否为缩略图，image_count 供点开大图时按需取原图
// 列表只读缩略图和张数，不碰原图列（原图一张几百 KB，读全表会拖慢整个库）
const STYLE_LIST_COLS = `s.id, s.name, s.code, s.size, s.color, s.customer, s.has_cutting, s.note, s.created_at,
      s.thumb AS image, s.image_count`;
router.get("/styles", A.authRequired, async (req, res) => {
  // 子查询一次带出工序数/总工价，避免按款逐个查（N+1）
  const list = await db.prepare(`
    SELECT ${STYLE_LIST_COLS},
      (SELECT COUNT(*) FROM jj_style_processes sp WHERE sp.style_id = s.id) AS process_count,
      (SELECT COALESCE(SUM(sp.unit_price), 0) FROM jj_style_processes sp WHERE sp.style_id = s.id) AS total_price
    FROM jj_styles s WHERE s.deleted = 0 ORDER BY s.created_at DESC`).all();
  // 总工价里含着藏起来的工序，看不了全部工价的人干脆不给，免得减一减就倒推出来
  const all = await seesAllPrices(req.user);
  list.forEach((s) => { s.has_thumb = !!s.image; if (!all) s.total_price = null; });
  await cutting.fillMissingCovers(list, "id", "image", "image_count");
  res.json({ styles: list });
});
// 单个款式的完整数据（含全部原图）：编辑款式、点开大图时才取
router.get("/styles/:id", A.authRequired, async (req, res) => {
  const s = await db.prepare("SELECT * FROM jj_styles WHERE id=? AND deleted=0").get(req.params.id);
  if (!s) return res.status(404).json({ error: "款式不存在" });
  res.json({ style: s });
});
// 缩略图只收 data:image/ 开头、不超过 200KB 的串，免得有人把原图塞进缩略图列、把列表接口又撑大
const validThumb = (t) => typeof t === "string" && /^data:image\//.test(t) && t.length <= 200 * 1024;
// 给老款式补缩略图（静默，不发通知/不进操作日志）：只补空的，而且 srcLen 要跟当前封面长度一致，
// 免得后台补图期间封面被人换了，把旧封面的缩略图写进去
router.put("/styles/:id/thumb", A.authRequired, async (req, res) => {
  const thumb = req.body && req.body.thumb, srcLen = Number(req.body && req.body.srcLen);
  if (!validThumb(thumb) || !(srcLen > 0)) return res.status(400).json({ error: "缩略图格式不对" });
  const r = await db.prepare(
    "UPDATE jj_styles SET thumb=? WHERE id=? AND deleted=0 AND thumb IS NULL AND CHAR_LENGTH(image) = ?")
    .run(thumb, req.params.id, srcLen);
  if (!r.affectedRows) return res.status(409).json({ error: "封面已变或已有缩略图" });
  res.json({ ok: true });
});
// 款号不能重复，新建 / 复制 / 改款号共用
const codeTaken = (code) => db.prepare("SELECT id FROM jj_styles WHERE code=? AND deleted=0").get(code);
router.post("/styles", A.authRequired, async (req, res) => {
  const { name, code, image, images, size, color, customer, hasCutting, note, thumb } = req.body || {};
  if (!String(code || "").trim()) return res.status(400).json({ error: "请填写款号" });
  if (await codeTaken(String(code).trim())) return res.status(400).json({ error: "已经有这个款号了" });
  const id = uid(), nm = String(name || "").trim();   // 款名可以不填，认款靠款号
  const imgs = Array.isArray(images) ? images : [];   // 多图：fileID 数组
  const cover = image || imgs[0] || null;             // 封面 = 传入的 image，或第一张
  // 是否裁床默认为"是"：车间绝大多数款都要裁床，不裁床的是少数（外发/来料）
  await db.prepare("INSERT INTO jj_styles(id,name,code,image,images,image_count,thumb,size,color,customer,has_cutting,note,deleted,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,0,?)")
    .run(id, nm, String(code).trim(), cover, JSON.stringify(imgs), imgs.length || (cover ? 1 : 0),
      cover && validThumb(thumb) ? thumb : null,
      size || null, color || null, customer || null, hasCutting === false ? 0 : 1, note || null, Date.now());
  await logOp(req.user.id, `新增款式：${nm || String(code).trim()}`, "styles");
  await notifyManagers(`${req.user.name} 新增了款式「${nm || String(code).trim()}」`, "/styles", req.user.id);
  res.json({ style: await db.prepare("SELECT * FROM jj_styles WHERE id=?").get(id) });
});
/* 复制款式：连同工序一起复制一份，必须换款号；复制表单里顺手改了别的（款名、尺码颜色、客户、备注、图）就按改过的存。
 * 图片只复制引用（fileID 数组），不重复存一份文件——删款式是软删，原文件不会被收走。 */
router.post("/styles/:id/copy", A.authRequired, async (req, res) => {
  const src = await db.prepare("SELECT * FROM jj_styles WHERE id=? AND deleted=0").get(req.params.id);
  if (!src) return res.status(404).json({ error: "款式不存在" });
  const code = String((req.body || {}).code || "").trim();
  if (!code) return res.status(400).json({ error: "请填写新款号" });
  if (code === src.code) return res.status(400).json({ error: "新款号不能跟原款号一样" });
  if (await codeTaken(code)) return res.status(400).json({ error: "已经有这个款号了" });
  const b = req.body || {};
  const pick = (k) => (b[k] === undefined ? src[k] : b[k] || null);
  const name = b.name === undefined ? src.name : String(b.name || "").trim();
  const imgs = Array.isArray(b.images) ? b.images : null;     // 没带图片字段 = 图没动过，沿用原款的

  const id = uid(), now = Date.now();
  await db.prepare(`INSERT INTO jj_styles(id,name,code,image,images,image_count,thumb,size,color,customer,has_cutting,note,deleted,created_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,0,?)`)
    .run(id, name, code, imgs ? imgs[0] || null : src.image, imgs ? JSON.stringify(imgs) : src.images, imgs ? imgs.length : src.image_count,
      imgs ? (imgs[0] && validThumb(b.thumb) ? b.thumb : null) : src.thumb,
      pick("size"), pick("color"), pick("customer"), src.has_cutting, pick("note"), now);
  // 工序整套搬过去，seq 保持原顺序
  const procs = await db.prepare("SELECT * FROM jj_style_processes WHERE style_id=? ORDER BY seq ASC").all(src.id);
  if (procs.length) {
    await pool.query(
      `INSERT INTO jj_style_processes(id,style_id,process_id,seq,name,price_mode,unit_price,prices,show_price,visible_roles,daily_quota,created_at)
       VALUES ?`,
      [procs.map((x) => [uid(), id, x.process_id, x.seq, x.name, x.price_mode, x.unit_price,
        x.prices, x.show_price, x.visible_roles, x.daily_quota, now])]);
  }
  await logOp(req.user.id, `复制款式：${src.code} → ${code}`, "styles");
  await notifyManagers(`${req.user.name} 复制了款式「${src.code || src.name}」为「${code}」`, "/styles", req.user.id,
    { actorName: req.user.name, targetLabel: code, what: `从「${src.code}」复制，含 ${procs.length} 道工序` });
  res.json({ style: await db.prepare("SELECT * FROM jj_styles WHERE id=?").get(id) });
});

router.patch("/styles/:id", A.authRequired, async (req, res) => {
  const s = await db.prepare("SELECT * FROM jj_styles WHERE id=?").get(req.params.id);
  if (!s || s.deleted) return res.status(404).json({ error: "款式不存在" });
  const body = req.body || {};
  const { name, code, image, images, size, color, customer, hasCutting, note, thumb } = body;
  if (code !== undefined && !String(code || "").trim()) return res.status(400).json({ error: "请填写款号" });
  if (code !== undefined && String(code).trim() !== s.code && await codeTaken(String(code).trim())) {
    return res.status(400).json({ error: "已经有这个款号了" });
  }
  if (name !== undefined) await db.prepare("UPDATE jj_styles SET name=? WHERE id=?").run(String(name || "").trim(), s.id);
  if (code !== undefined) await db.prepare("UPDATE jj_styles SET code=? WHERE id=?").run(String(code).trim(), s.id);
  if (image !== undefined && images === undefined) {
    await db.prepare(`UPDATE jj_styles SET image=?, image_count=${image ? "GREATEST(image_count, 1)" : "0"} WHERE id=?`).run(image, s.id);
  }
  if (images !== undefined) {
    const imgs = Array.isArray(images) ? images : [];
    await db.prepare("UPDATE jj_styles SET images=?, image=?, image_count=? WHERE id=?")
      .run(JSON.stringify(imgs), imgs[0] || null, imgs.length, s.id);
  }
  // 封面一动旧缩略图就失效：带新缩略图就换上，没带就清掉，不留旧封面的缩略图
  if (image !== undefined || images !== undefined) {
    await db.prepare("UPDATE jj_styles SET thumb = CASE WHEN image IS NULL OR image = '' THEN NULL ELSE ? END WHERE id=?")
      .run(validThumb(thumb) ? thumb : null, s.id);
  }
  if (size !== undefined) await db.prepare("UPDATE jj_styles SET size=? WHERE id=?").run(size, s.id);
  if (color !== undefined) await db.prepare("UPDATE jj_styles SET color=? WHERE id=?").run(color, s.id);
  if (customer !== undefined) await db.prepare("UPDATE jj_styles SET customer=? WHERE id=?").run(customer, s.id);
  if (hasCutting !== undefined) await db.prepare("UPDATE jj_styles SET has_cutting=? WHERE id=?").run(hasCutting ? 1 : 0, s.id);
  if (note !== undefined) await db.prepare("UPDATE jj_styles SET note=? WHERE id=?").run(note || null, s.id);
  const label = s.name || s.code;
  await logOp(req.user.id, `修改款式：${label}`, "styles");
  const what = changeWhat(STYLE_FIELD_LABELS, body, ["image", "images"]) || `修改了款式「${label}」`;
  await notifyManagers(`${req.user.name} 在「${label}」${what}`, "/styles", req.user.id,
    { actorName: req.user.name, targetLabel: label, what });
  res.json({ style: await db.prepare("SELECT * FROM jj_styles WHERE id=?").get(s.id) });
});
router.delete("/styles/:id", A.authRequired, async (req, res) => {
  const s = await db.prepare("SELECT * FROM jj_styles WHERE id=?").get(req.params.id);
  if (!s || s.deleted) return res.status(404).json({ error: "款式不存在" });
  await db.prepare("UPDATE jj_styles SET deleted=1 WHERE id=?").run(s.id);
  await logOp(req.user.id, `删除款式：${s.name || s.code}`, "styles");
  res.json({ ok: true });
});

/* ---------------- 款式图上传 ---------------- */
// 扩展名按图片类型自己定，不用上传者给的文件名：留着 .html 的话，浏览器打开就当网页跑了。SVG 里能藏脚本，也不收
const IMG_EXT = { "image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp", "image/gif": ".gif" };
const uploadStorage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, UPLOAD_DIR),
  filename: (req, file, cb) => cb(null, uid() + IMG_EXT[file.mimetype])
});
const upload = multer({
  storage: uploadStorage,
  limits: { fileSize: 8 * 1024 * 1024 },
  fileFilter: (req, file, cb) => cb(null, !!IMG_EXT[file.mimetype])
});
router.post("/upload", A.authRequired, upload.single("image"), (req, res) => {
  if (!req.file) return res.status(400).json({ error: "请选择图片文件（JPG / PNG / WebP / GIF）" });
  res.json({ url: "/uploads/" + req.file.filename });
});

/* ---------------- 款式尺码/颜色/客户 选项池（管理员自己维护） ---------------- */
const STYLE_OPTION_KEYS = { size: "jjStyleSizes", color: "jjStyleColors", customer: "jjStyleCustomers", ticketNote: "jjTicketNotes" };
router.get("/style-options", A.authRequired, async (req, res) => {
  res.json({
    sizes: await getSetting(STYLE_OPTION_KEYS.size, []),
    colors: await getSetting(STYLE_OPTION_KEYS.color, []),
    customers: await getSetting(STYLE_OPTION_KEYS.customer, []),
    ticketNotes: await getSetting(STYLE_OPTION_KEYS.ticketNote, [])
  });
});
// 取出 { type, value } 对应的设置键，参数不对就直接回 400
function optionKey(req, res) {
  const { type, value } = req.body || {};
  const key = STYLE_OPTION_KEYS[type];
  if (!key || !value) { res.status(400).json({ error: "参数不对" }); return null; }
  return { key, value };
}
router.post("/style-options", A.authRequired, async (req, res) => {
  const o = optionKey(req, res); if (!o) return;
  const { key, value } = o;
  const list = await getSetting(key, []);
  const v = String(value).trim();
  if (v && !list.includes(v)) { list.push(v); await setSetting(key, list); }
  res.json({ list });
});
router.delete("/style-options", A.authRequired, async (req, res) => {
  const o = optionKey(req, res); if (!o) return;
  const { key, value } = o;
  const list = (await getSetting(key, [])).filter((x) => x !== value);
  await setSetting(key, list);
  res.json({ list });
});

/* ---------------- 款式关联的生产工序（从工序模板选，可单独改价） ---------------- */
// GET/PUT 共用同一种形状。LEFT JOIN：process_id 可空（自由输入的工序没有模板行）
async function styleProcessList(styleId) {
  const rows = await db.prepare(`
    SELECT sp.*, p.name AS process_name, p.unit AS process_unit, p.unit_price AS template_price
    FROM jj_style_processes sp LEFT JOIN jj_processes p ON p.id = sp.process_id
    WHERE sp.style_id = ? ORDER BY sp.seq ASC`).all(styleId);
  return rows.map((r) => {
    // 生效价：自己设过用自己的，没设过回落工序模板价
    const effective = (r.unit_price !== null && r.unit_price !== undefined)
      ? Number(r.unit_price) : (Number(r.template_price) || 0);
    return {
      id: r.id, style_id: r.style_id, process_id: r.process_id, seq: r.seq,
      name: r.name || r.process_name || "",
      price_mode: r.price_mode || "default",
      // 必须给生效价，不能回 0：否则读-改-写会把"回落模板价"的行永久写死成 0
      unit_price: effective,
      prices: jsonParseSafe(r.prices, {}),
      show_price: r.show_price !== 0,
      visible_roles: jsonParseSafe(r.visible_roles, []),
      // 没设过回空串，避免读-改-写把"没设"变成 0
      daily_quota: (r.daily_quota === null || r.daily_quota === undefined) ? "" : Number(r.daily_quota),
      process_unit: r.process_unit || null,
      effectivePrice: effective   // 跟 unit_price 同值，字段保留给旧调用方
    };
  });
}
// 这个款式里哪几道工序有人扫过菲：扫过的不能从款式里删掉
const SCANNED_SQL = `SELECT DISTINCT p.style_process_id AS id FROM jj_cut_order_processes p JOIN jj_cut_orders o ON o.id = p.order_id
  WHERE o.style_id = ? AND o.deleted = 0 AND EXISTS (SELECT 1 FROM jj_scan_records r WHERE r.order_id = p.order_id AND r.order_process_id = p.id)`;
// 工序名可自由输入（name 列）也可从模板挑（process_id）；styleProcessList 兜底老数据的空 name
router.get("/styles/:id/processes", A.authRequired, async (req, res) => {
  const list = await stripPrices(req.user, await styleProcessList(req.params.id));
  const scanned = new Set((await db.prepare(SCANNED_SQL).all(req.params.id)).map((x) => x.id));
  res.json({ list: list.map((p) => Object.assign(p, { effectivePrice: p.unit_price, scanned: scanned.has(p.id) })) });
});
// 把新工序对回旧的：tests 是几种认法，按顺序来（先认 id，再认同名）。认上的沿用旧 id，打过的点才还挂得住。
// 每条旧的只能被认领一次（同一款里可能有两道同名工序）；left 是没人认领的旧工序
function matchOld(olds, news, tests) {
  const left = olds.slice(), got = news.map(() => null);
  tests.forEach((same) => news.forEach((n, i) => {
    const at = got[i] ? -1 : left.findIndex((o) => same(o, n));
    if (at >= 0) got[i] = left.splice(at, 1)[0];
  }));
  return { got, left };
}
// 以前每次保存都给工序换 id，老裁床单记的款式工序 id 早就对不上了，只能靠名字认。
// 趁这次还没改名，把它们按名字接回来；不然改名后再同步，就成了另一道工序，同一扎能再打一次。重名的认不准，不动
async function relinkOldOrders(conn, styleId, olds) {
  const [lost] = await conn.query(
    `SELECT p.id, p.order_id, p.name FROM jj_cut_order_processes p JOIN jj_cut_orders o ON o.id = p.order_id
     LEFT JOIN jj_style_processes sp ON sp.id = p.style_process_id
     WHERE o.style_id = ? AND sp.id IS NULL`, [styleId]);
  for (const s of olds.filter((x) => olds.filter((y) => y.name === x.name).length === 1)) {
    const same = lost.filter((x) => x.name === s.name);
    const ids = same.filter((x) => same.filter((y) => y.order_id === x.order_id).length === 1).map((x) => x.id);
    if (ids.length) await conn.query("UPDATE jj_cut_order_processes SET style_process_id=? WHERE id IN (?)", [s.id, ids]);
  }
}
// 整套覆盖（先清空再重写）：逐条增删改序混在一起很难保证一致，覆盖天然幂等。
// 但 id 要沿用：「同步工序」靠它认出改了名的是同一道
router.put("/styles/:id/processes", A.authRequired, async (req, res) => {
  const style = await db.prepare("SELECT * FROM jj_styles WHERE id=? AND deleted=0").get(req.params.id);
  if (!style) return res.status(404).json({ error: "款式不存在" });
  // 没传 items（字段拼错/漏传）跟显式传 [] 必须区分：前者是客户端出错，不能悄悄把全部工序删空
  if (!req.body || req.body.items === undefined) return res.status(400).json({ error: "缺少工序列表" });
  const items = Array.isArray(req.body.items) ? req.body.items : [];
  for (const it of items) {
    if (!String(it.name || "").trim()) return res.status(400).json({ error: "工序名称不能为空" });
    if (it.priceMode && !["default", "size", "role"].includes(it.priceMode)) {
      return res.status(400).json({ error: "价格模式不对" });
    }
  }
  const now = Date.now();
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [olds] = await conn.query("SELECT id, name FROM jj_style_processes WHERE style_id = ? FOR UPDATE", [style.id]);
    const { got, left } = matchOld(olds, items, [(o, it) => o.id === it.id, (o, it) => o.name === String(it.name).trim()]);
    await relinkOldOrders(conn, style.id, olds);
    const [used] = left.length ? await conn.query(SCANNED_SQL, [style.id]) : [[]];
    const stuck = left.filter((x) => used.some((u) => u.id === x.id));
    if (stuck.length) {
      await conn.rollback();
      return res.status(400).json({ error: `「${stuck.map((x) => x.name).join("、")}」已经有人扫过菲了，不能删除` });
    }
    await conn.query("DELETE FROM jj_style_processes WHERE style_id = ?", [style.id]);
    if (items.length) {
      await conn.query(
        `INSERT INTO jj_style_processes(id,style_id,process_id,seq,name,price_mode,unit_price,prices,show_price,visible_roles,daily_quota,created_at)
         VALUES ?`,
        [items.map((it, i) => [got[i] ? got[i].id : uid(), style.id, it.processId || null, i + 1,
          String(it.name).trim(), it.priceMode || "default", Number(it.unitPrice) || 0,
          it.prices ? JSON.stringify(it.prices) : null,
          it.showPrice === false ? 0 : 1,
          Array.isArray(it.visibleRoles) && it.visibleRoles.length ? JSON.stringify(it.visibleRoles) : null,
          it.dailyQuota === "" || it.dailyQuota === undefined || it.dailyQuota === null ? null : Number(it.dailyQuota),
          now])]);
    }
    await conn.commit();
  } catch (e) { await conn.rollback(); throw e; } finally { conn.release(); }

  await logOp(req.user.id, `修改工序：${style.code || style.name}（${items.length} 道）`, "styles");
  res.json({ list: await styleProcessList(style.id) });
});

/* ---------------- 同步工序：把款式当前工序推到指定的几张裁床单 ---------------- */
// 裁床单工序是下单时的快照，改款式工序不影响已建的单；要生效需在此显式选单同步
router.get("/styles/:id/syncable-orders", A.authRequired, async (req, res) => {
  const style = await db.prepare("SELECT * FROM jj_styles WHERE id=? AND deleted=0").get(req.params.id);
  if (!style) return res.status(404).json({ error: "款式不存在" });
  const rows = await db.prepare(`
    SELECT o.id, o.bed_no, o.doc_no, o.cut_date, o.total_qty,
           (SELECT COUNT(*) FROM jj_cut_order_processes p WHERE p.order_id = o.id AND p.deleted = 0) AS process_count,
           (SELECT COALESCE(SUM(p.unit_price),0) FROM jj_cut_order_processes p WHERE p.order_id = o.id AND p.deleted = 0) AS total_price
    FROM jj_cut_orders o WHERE o.style_id = ? AND o.deleted = 0
    ORDER BY o.bed_no DESC`).all(req.params.id);
  const prog = await cutting.progressByOrders(rows.map((r) => r.id));
  const all = await seesAllPrices(req.user);
  res.json({ list: rows.map((r) => {
    const g = prog[r.id] || { completed: 0, percent: 0 };
    return Object.assign({}, r, { total_price: all ? r.total_price : null, completed_qty: g.completed, percent: g.percent });
  }) });
});

router.post("/styles/:id/processes/sync", A.authRequired, async (req, res) => {
  const style = await db.prepare("SELECT * FROM jj_styles WHERE id=? AND deleted=0").get(req.params.id);
  if (!style) return res.status(404).json({ error: "款式不存在" });
  const ids = Array.isArray(req.body && req.body.orderIds) ? req.body.orderIds.filter(Boolean) : [];
  if (!ids.length) return res.status(400).json({ error: "请选择要同步的裁床单" });
  const ph = ids.map(() => "?").join(",");
  const orders = await db.prepare(
    `SELECT id, bed_no FROM jj_cut_orders WHERE id IN (${ph}) AND style_id = ? AND deleted = 0`).all(...ids, style.id);
  if (!orders.length) return res.status(400).json({ error: "选中的裁床单不属于这个款式" });

  const sps = await db.prepare("SELECT * FROM jj_style_processes WHERE style_id=? ORDER BY seq ASC").all(style.id);
  const now = Date.now();
  let kept = 0;
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    // 同一道工序（改名、改价都算同一道）必须沿用原来的 id：换了 id，做过的件数就对不上，同一扎能再打一次点、钱发两遍。
    // 款式里已经去掉、但有人打过点的工序停用（deleted=1）：打点记录还认得它，但不能再打、也不计进度。
    // 停用的也参加匹配：以后款式里又加回来，就接着用原来那道
    // 先把这几张单的工序锁住再看打点：正在打点的人要么已经写进去了，要么等同步完
    const oids = orders.map((o) => o.id);
    const [olds] = await conn.query(
      "SELECT id, order_id, name, style_process_id, deleted FROM jj_cut_order_processes WHERE order_id IN (?) ORDER BY seq FOR UPDATE", [oids]);
    const [used] = await conn.query("SELECT DISTINCT order_process_id AS id FROM jj_scan_records WHERE order_id IN (?)", [oids]);
    const scanned = new Set(used.map((x) => x.id));
    for (const o of orders) {
      const rows = cutting.styleProcSnapshot(o.id, sps, now);          // 每行的第 0 / 3 / 10 列是 id / 工序名 / 款式工序 id
      const mine = olds.filter((x) => x.order_id === o.id);
      const { got, left } = matchOld(mine, rows, [(x, r) => x.style_process_id === r[10], (x, r) => x.name === r[3]]);
      rows.forEach((r, i) => { if (got[i]) r[0] = got[i].id; });
      const stay = left.filter((x) => scanned.has(x.id));
      kept += stay.filter((x) => !x.deleted).length;
      const drop = mine.filter((x) => !stay.includes(x)).map((x) => x.id);
      if (drop.length) await conn.query("DELETE FROM jj_cut_order_processes WHERE id IN (?)", [drop]);
      await cutting.insertProcessRows(conn, rows);
      if (stay.length) await conn.query("UPDATE jj_cut_order_processes SET deleted=1 WHERE id IN (?)", [stay.map((x) => x.id)]);
    }
    await conn.commit();
  } catch (e) { await conn.rollback(); throw e; } finally { conn.release(); }

  const label = `${style.code || style.name}`;
  await logOp(req.user.id, `款式「${style.name || style.code}」同步工序到 ${orders.length} 张裁床单`, "styles");
  await notifyManagers(`${req.user.name} 把 ${label} 的工序同步到了 ${orders.length} 张裁床单`, "/cutorders", req.user.id,
    { actorName: req.user.name, targetLabel: label, what: `同步工序到 ${orders.length} 张裁床单（床次 ${orders.map(o => o.bed_no).join("、")}）` });
  res.json({ synced: orders.length, kept });
});

module.exports = router;
