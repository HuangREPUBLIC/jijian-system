"use strict";
// 账号：登录、当前用户、改密码、员工增删改、岗位列表、操作日志。
const express = require("express");
const { db, pool, uid, getSetting, setSetting } = require("../db");
const { AUTH_TREE, ALL_IDS, PARENT_OF } = require("../auth_tree");
const A = require("../auth");
const { logOp } = require("../oplog");
const { notifyUsers } = require("../notify");
const { isDay, cnDayStart } = require("../daytime");
const { wrapAsync } = require("../async_router");
const { roleLabelWith } = require("./shared");

const router = express.Router();
wrapAsync(router, ["get", "post", "put", "patch", "delete", "all"]);

// 给 user 附上岗位中文名和管理权限（前端据此显示入口，岗位名单只在后端维护一份）
async function userPublicFull(u) {
  const roles = await getSetting("roles", []);
  return Object.assign(A.userPublic(u), {
    roleLabel: roleLabelWith(roles, u.role), canManage: A.isManager(u), readOnly: A.isReadOnly(u),
    auths: A.authsOf(u), deptId: u.dept_id || null
  });
}

router.get("/me", A.authRequired, async (req, res) => res.json({ user: await userPublicFull(req.user) }));

// 改自己的密码：只要求已登录，改的是 req.user 自己那条
router.post("/password/change", A.authRequired, async (req, res) => {
  const { newPassword } = req.body || {};
  if (!newPassword || String(newPassword).length < 4) return res.status(400).json({ error: "新密码至少 4 位" });
  await db.prepare("UPDATE users SET password_hash=? WHERE id=?").run(A.hashPassword(newPassword), req.user.id);
  res.json({ ok: true });
});

/* ---------------- 手机号 + 密码登录 ---------------- */
// 账号由管理员直接建，或员工自己申请（/join）、管理员通过后才有
router.post("/login", async (req, res) => {
  const { phone, password } = req.body || {};
  const phoneT = String(phone || "").trim();
  const u = await db.prepare("SELECT * FROM users WHERE phone = ? AND deleted = 0").get(phoneT);
  if (!u) {
    const j = await db.prepare("SELECT password_hash FROM jj_join_applies WHERE phone = ?").get(phoneT);
    if (j && A.verifyPassword(password || "", j.password_hash))
      return res.status(400).json({ error: "申请还在等管理员通过，通过后就能登录" });
  }
  if (!u || !A.verifyPassword(password || "", u.password_hash))
    return res.status(400).json({ error: "手机号或密码不正确" });
  res.json({ token: A.signToken(u), user: await userPublicFull(u) });
});

/* ---------------- 入职申请：员工自己填，管理员审核 ---------------- */
// shortcut: 不登录就能调，只用待审核总数封顶防刷；真被人刷满了再加短信验证码或按 IP 限流
const MAX_PENDING_JOINS = 200;
router.post("/join", async (req, res) => {
  const b = req.body || {};
  const name = String(b.name || "").trim(), phone = String(b.phone || "").trim(), password = String(b.password || "");
  if (!name || name.length > 20) return res.status(400).json({ error: "请填写姓名（20 个字以内）" });
  if (!/^1\d{10}$/.test(phone)) return res.status(400).json({ error: "请填写 11 位手机号" });
  if (password.length < 4) return res.status(400).json({ error: "密码至少 4 位" });
  if (await db.prepare("SELECT id FROM users WHERE phone = ? AND deleted = 0").get(phone))
    return res.status(400).json({ error: "该手机号已有账号，直接登录就行" });
  const DUP = "这个手机号已经申请过了，等管理员通过";
  // 先查重再算密码哈希（哈希很吃 CPU），免得有人拿同一个号反复提交拖慢整个服务
  if (await db.prepare("SELECT id FROM jj_join_applies WHERE phone = ?").get(phone)) return res.status(400).json({ error: DUP });
  const { n } = await db.prepare("SELECT COUNT(*) AS n FROM jj_join_applies").get();
  if (Number(n) >= MAX_PENDING_JOINS) return res.status(429).json({ error: "待审核的申请太多了，请联系管理员" });
  // 重复申请不覆盖：否则别人拿同一个手机号再交一次，就能把密码换成他自己的
  const r = await db.prepare("INSERT IGNORE INTO jj_join_applies(id,name,phone,password_hash,created_at) VALUES(?,?,?,?,?)")
    .run(uid(), name, phone, A.hashPassword(password), Date.now());
  if (!r.affectedRows) return res.status(400).json({ error: DUP });
  // 只通知能审核的人
  const staff = await db.prepare("SELECT id, role FROM users WHERE deleted = 0").all();
  await notifyUsers(staff.filter((u) => A.can(u, "staff.edit")).map((u) => u.id),
    `${name}（${phone}）申请加入，请审核`, "/admin/join");
  res.json({ ok: true });
});

router.get("/join-requests", A.authRequired, async (req, res) => {
  const rows = await db.prepare("SELECT id, name, phone, created_at FROM jj_join_applies ORDER BY created_at DESC").all();
  res.json({ list: rows.map((r) => ({ id: r.id, name: r.name, phone: r.phone, createdAt: r.created_at })) });
});

// 管理员岗位只有管理员能给，管理员的账号也只有管理员能动：不然有「增删员工」权限的人能把自己升成管理员
const ADMIN_ONLY = "只有管理员能设置管理员岗位、修改管理员的账号";
const adminOnly = (user, ...roles) => !A.isAdmin(user) && roles.includes("admin");

router.post("/join-requests/:id/approve", A.authRequired, async (req, res) => {
  const { role, deptId } = req.body || {};
  if (adminOnly(req.user, role)) return res.status(403).json({ error: ADMIN_ONLY });
  // 锁住这条申请再处理：两个管理员同时点通过 / 拒绝，只有先到的那个生效
  const conn = await pool.getConnection();
  let j;
  try {
    await conn.beginTransaction();
    [[j]] = await conn.query("SELECT * FROM jj_join_applies WHERE id = ? FOR UPDATE", [req.params.id]);
    if (!j) { await conn.rollback(); return res.status(404).json({ error: "这条申请已经处理过了" }); }
    const [dup] = await conn.query("SELECT id FROM users WHERE phone = ? AND deleted = 0", [j.phone]);
    if (dup.length) { await conn.rollback(); return res.status(400).json({ error: "该手机号已存在账号，这条申请可以直接拒绝" }); }
    await conn.query("INSERT INTO users(id,name,phone,password_hash,role,dept_id,deleted,created_at) VALUES(?,?,?,?,?,?,0,?)",
      [j.id, j.name, j.phone, j.password_hash, role || "worker", deptId || null, Date.now()]);
    await conn.query("DELETE FROM jj_join_applies WHERE id = ?", [j.id]);
    await conn.commit();
  } catch (e) { await conn.rollback(); throw e; }
  finally { conn.release(); }
  await logOp(req.user.id, `通过入职申请：${j.name}（${j.phone}）`, "staff");
  res.json({ user: A.userPublic(await A.userById(j.id)) });
});

router.delete("/join-requests/:id", A.authRequired, async (req, res) => {
  const j = await db.prepare("SELECT * FROM jj_join_applies WHERE id = ?").get(req.params.id);
  const r = j && await db.prepare("DELETE FROM jj_join_applies WHERE id = ?").run(j.id);
  if (!r || !r.affectedRows) return res.status(404).json({ error: "这条申请已经处理过了" });
  await logOp(req.user.id, `拒绝入职申请：${j.name}（${j.phone}）`, "staff");
  res.json({ ok: true });
});

/* ---------------- 员工管理 ---------------- */
const genderOf = (v) => (["男", "女"].includes(v) ? v : null);
// status=left 是离职名单（软删的那批），默认只给在职的
router.get("/users", A.authRequired, async (req, res) => {
  const deleted = req.query.status === "left" ? 1 : 0;
  const [roles, list, depts] = await Promise.all([
    getSetting("roles", []),
    db.prepare("SELECT * FROM users WHERE deleted = ? ORDER BY created_at DESC").all(deleted),
    db.prepare("SELECT id, name FROM jj_depts").all()
  ]);
  const deptName = Object.fromEntries(depts.map((d) => [d.id, d.name]));
  res.json({
    users: list.map((u) => Object.assign(A.userPublic(u), {
      roleLabel: roleLabelWith(roles, u.role), createdAt: u.created_at,
      deptId: u.dept_id || null, deptName: u.dept_id ? (deptName[u.dept_id] || "") : "", gender: u.gender || ""
    }))
  });
});

/* ---------------- 岗位与权限 ---------------- */
// 岗位列表：带上每个岗位在用的人数和勾了几个权限点，内置岗位不给删
const BUILTIN_ROLES = new Set(["admin", "worker"]);
router.get("/roles", A.authRequired, async (req, res) => {
  const saved = (await getSetting("roles", [])).map((r) => ({ k: r.k, label: r.label }));
  const roles = saved.some((r) => r.k === "worker")
    ? saved : [{ k: "worker", label: "计件工" }].concat(saved);
  const counts = await db.prepare("SELECT role, COUNT(*) AS n FROM users WHERE deleted=0 GROUP BY role").all();
  const nOf = Object.fromEntries(counts.map((c) => [c.role, Number(c.n) || 0]));
  const auth = (await getSetting("role_auth", {})) || {};
  res.json({
    roles: roles.map((r) => Object.assign({}, r, {
      userCount: nOf[r.k] || 0,
      authCount: r.k === "admin" ? ALL_IDS.length : (auth[r.k] || []).length,
      builtin: BUILTIN_ROLES.has(r.k)
    }))
  });
});

// 权限树 + 某个岗位已勾的权限点（弹窗一次拿齐）
router.get("/auth-tree", A.authRequired, async (req, res) => {
  const roleKey = String(req.query.role || "");
  const auth = (await getSetting("role_auth", {})) || {};
  res.json({ tree: AUTH_TREE, checked: roleKey === "admin" ? ALL_IDS : (auth[roleKey] || []) });
});

router.post("/roles", A.authRequired, async (req, res) => {
  const { label } = req.body || {};
  const name = String(label || "").trim();
  if (!name) return res.status(400).json({ error: "请填写岗位名称" });
  const roles = await getSetting("roles", []);
  if (roles.some((r) => r.label === name)) return res.status(400).json({ error: "已经有同名岗位了" });
  const k = "r" + Date.now().toString(36);
  await setSetting("roles", roles.concat([{ k, label: name }]));
  await logOp(req.user.id, `新增岗位：${name}`, "staff");
  res.json({ role: { k, label: name } });
});

router.delete("/roles/:k", A.authRequired, async (req, res) => {
  const k = req.params.k;
  if (BUILTIN_ROLES.has(k)) return res.status(400).json({ error: "内置岗位不能删除" });
  const used = await db.prepare("SELECT COUNT(*) AS n FROM users WHERE role=? AND deleted=0").get(k);
  if (used && Number(used.n) > 0) return res.status(400).json({ error: `还有 ${used.n} 个人在这个岗位上，先把他们调走` });
  const roles = await getSetting("roles", []);
  const gone = roles.find((r) => r.k === k);
  if (!gone) return res.status(404).json({ error: "岗位不存在" });
  await setSetting("roles", roles.filter((r) => r.k !== k));
  const auth = (await getSetting("role_auth", {})) || {};
  delete auth[k];
  await setSetting("role_auth", auth);
  await A.reloadRoleAuth();
  await logOp(req.user.id, `删除岗位：${gone.label}`, "staff");
  res.json({ ok: true });
});

// 授权：整份覆盖这个岗位勾中的权限点。勾了子节点就自动带上父节点，
// 否则这人看不到那个模块，却"有权限改"，是个讲不通的状态。
router.post("/roles/:k/auth", A.authRequired, async (req, res) => {
  const k = req.params.k;
  if (k === "admin") return res.status(400).json({ error: "管理员本来就有全部权限，不用授权" });
  const roles = await getSetting("roles", []);
  if (!roles.some((r) => r.k === k)) return res.status(404).json({ error: "岗位不存在" });
  const want = new Set((Array.isArray(req.body && req.body.authIds) ? req.body.authIds : []).filter((id) => ALL_IDS.includes(id)));
  want.forEach((id) => { if (PARENT_OF[id]) want.add(PARENT_OF[id]); });
  const auth = (await getSetting("role_auth", {})) || {};
  auth[k] = ALL_IDS.filter((id) => want.has(id));   // 按树的顺序存，读出来稳定
  await setSetting("role_auth", auth);
  await A.reloadRoleAuth();
  await logOp(req.user.id, `设置岗位权限：${(roles.find((r) => r.k === k) || {}).label}（${auth[k].length} 项）`, "staff");
  res.json({ authIds: auth[k] });
});

/* ---------------- 部门 ---------------- */
router.get("/depts", A.authRequired, async (req, res) => {
  const [list, counts] = await Promise.all([
    db.prepare("SELECT * FROM jj_depts ORDER BY sort, created_at").all(),
    db.prepare("SELECT dept_id, COUNT(*) AS n FROM users WHERE deleted=0 AND dept_id IS NOT NULL GROUP BY dept_id").all()
  ]);
  const nOf = Object.fromEntries(counts.map((c) => [c.dept_id, Number(c.n) || 0]));
  res.json({ depts: list.map((d) => Object.assign({}, d, { userCount: nOf[d.id] || 0 })) });
});

// 上级部门和排序：上级不能是自己或自己的下级，不然绕成一圈
async function deptPlace(body, selfId) {
  const parentId = body.parentId || null, sort = Number(body.sort || 0);
  if (!Number.isInteger(sort) || Math.abs(sort) > 99999) return { error: "部门排序要填整数" };
  const parentOf = Object.fromEntries((await db.prepare("SELECT id, parent_id FROM jj_depts").all()).map((d) => [d.id, d.parent_id]));
  if (parentId && !(parentId in parentOf)) return { error: "上级部门不存在" };
  for (let p = parentId, n = 0; p && n < 100; p = parentOf[p], n++) if (p === selfId) return { error: "上级部门不能选自己或自己的下级" };
  return { parentId, sort };
}

router.post("/depts", A.authRequired, async (req, res) => {
  const name = String((req.body || {}).name || "").trim();
  if (!name) return res.status(400).json({ error: "请填写部门名称" });
  const dup = await db.prepare("SELECT id FROM jj_depts WHERE name=?").get(name);
  if (dup) return res.status(400).json({ error: "已经有同名部门了" });
  const at = await deptPlace(req.body);
  if (at.error) return res.status(400).json({ error: at.error });
  const id = uid();
  await db.prepare("INSERT INTO jj_depts(id,name,parent_id,sort,created_at) VALUES(?,?,?,?,?)").run(id, name, at.parentId, at.sort, Date.now());
  await logOp(req.user.id, `新增部门：${name}`, "staff");
  res.json({ dept: { id, name } });
});

router.patch("/depts/:id", A.authRequired, async (req, res) => {
  const d = await db.prepare("SELECT * FROM jj_depts WHERE id=?").get(req.params.id);
  if (!d) return res.status(404).json({ error: "部门不存在" });
  const name = String((req.body || {}).name || "").trim();
  if (!name) return res.status(400).json({ error: "请填写部门名称" });
  const dup = await db.prepare("SELECT id FROM jj_depts WHERE name=? AND id<>?").get(name, d.id);
  if (dup) return res.status(400).json({ error: "已经有同名部门了" });
  const at = await deptPlace(Object.assign({ parentId: d.parent_id, sort: d.sort }, req.body), d.id);
  if (at.error) return res.status(400).json({ error: at.error });
  await db.prepare("UPDATE jj_depts SET name=?, parent_id=?, sort=? WHERE id=?").run(name, at.parentId, at.sort, d.id);
  await logOp(req.user.id, `修改部门：${d.name}${name === d.name ? "" : " → " + name}`, "staff");
  res.json({ dept: { id: d.id, name } });
});

// 删部门不删人：把这个部门的人置空，让管理员重新分配
router.delete("/depts/:id", A.authRequired, async (req, res) => {
  const d = await db.prepare("SELECT * FROM jj_depts WHERE id=?").get(req.params.id);
  if (!d) return res.status(404).json({ error: "部门不存在" });
  if (await db.prepare("SELECT id FROM jj_depts WHERE parent_id=? LIMIT 1").get(d.id))
    return res.status(400).json({ error: "这个部门还有下级部门，先把下级删掉或挪走" });
  await db.prepare("UPDATE users SET dept_id=NULL WHERE dept_id=?").run(d.id);
  await db.prepare("DELETE FROM jj_depts WHERE id=?").run(d.id);
  await logOp(req.user.id, `删除部门：${d.name}`, "staff");
  res.json({ ok: true });
});

// 管理员手动建号，初始密码默认 123456
router.post("/users", A.authRequired, async (req, res) => {
  const { name, phone, role, password, deptId, gender } = req.body || {};
  if (!name || !phone) return res.status(400).json({ error: "请填写姓名和手机号" });
  if (adminOnly(req.user, role)) return res.status(403).json({ error: ADMIN_ONLY });
  const phoneT = String(phone).trim();
  const exists = await db.prepare("SELECT id FROM users WHERE phone = ? AND deleted = 0").get(phoneT);
  if (exists) return res.status(400).json({ error: "该手机号已存在账号" });
  const id = uid();
  await db.prepare("INSERT INTO users(id,name,phone,password_hash,role,dept_id,gender,deleted,created_at) VALUES(?,?,?,?,?,?,?,0,?)")
    .run(id, String(name).trim(), phoneT, A.hashPassword(password || "123456"), role || "worker", deptId || null, genderOf(gender), Date.now());
  await logOp(req.user.id, `手动添加员工：${String(name).trim()}（${phoneT}）`, "staff");
  res.json({ user: A.userPublic(await A.userById(id)) });
});

// 重置密码：员工忘记密码时管理员在「管理」页面里重置，不传就是默认的 123456
router.post("/users/:id/reset-password", A.authRequired, async (req, res) => {
  const u = await A.userById(req.params.id);
  if (!u || u.deleted) return res.status(404).json({ error: "员工不存在" });
  if (adminOnly(req.user, u.role)) return res.status(403).json({ error: ADMIN_ONLY });
  const { password } = req.body || {};
  await db.prepare("UPDATE users SET password_hash=? WHERE id=?").run(A.hashPassword(password || "123456"), u.id);
  await logOp(req.user.id, `重置员工密码：${u.name}（${u.phone}）`, "staff");
  res.json({ ok: true });
});

router.patch("/users/:id", A.authRequired, async (req, res) => {
  const u = await A.userById(req.params.id);
  if (!u || u.deleted) return res.status(404).json({ error: "员工不存在" });
  const { name, phone, role, deptId, gender } = req.body || {};
  if (adminOnly(req.user, u.role, role)) return res.status(403).json({ error: ADMIN_ONLY });
  if (gender !== undefined) await db.prepare("UPDATE users SET gender=? WHERE id=?").run(genderOf(gender), u.id);
  if (deptId !== undefined) await db.prepare("UPDATE users SET dept_id=? WHERE id=?").run(deptId || null, u.id);
  if (name !== undefined) await db.prepare("UPDATE users SET name=? WHERE id=?").run(String(name).trim(), u.id);
  if (phone !== undefined && String(phone).trim()) {
    const dup = await db.prepare("SELECT id FROM users WHERE phone=? AND id<>? AND deleted=0").get(String(phone).trim(), u.id);
    if (dup) return res.status(400).json({ error: "该手机号已存在账号" });
    await db.prepare("UPDATE users SET phone=? WHERE id=?").run(String(phone).trim(), u.id);
  }
  if (role !== undefined && role !== u.role) {
    await db.prepare("UPDATE users SET role=? WHERE id=?").run(role, u.id);
    const roles = await getSetting("roles", []);
    await notifyUsers([u.id], `${req.user.name} 把你的岗位改成了「${roleLabelWith(roles, role)}」`, "/mine", req.user.id);
  }
  res.json({ user: A.userPublic(await A.userById(u.id)) });
});

// 复职：把软删标记去掉。手机号在他离职后被新账号占了就不能恢复，否则两条记录同号登不进去
router.post("/users/:id/restore", A.authRequired, async (req, res) => {
  const u = await A.userById(req.params.id);
  if (!u) return res.status(404).json({ error: "员工不存在" });
  if (adminOnly(req.user, u.role)) return res.status(403).json({ error: ADMIN_ONLY });
  if (!u.deleted) return res.status(400).json({ error: "该员工在职中" });
  const dup = await db.prepare("SELECT id FROM users WHERE phone=? AND id<>? AND deleted=0").get(u.phone, u.id);
  if (dup) return res.status(400).json({ error: "手机号已被别的账号占用，先改掉再复职" });
  await db.prepare("UPDATE users SET deleted=0 WHERE id=?").run(u.id);
  await logOp(req.user.id, `员工复职：${u.name}（${u.phone}）`, "staff");
  res.json({ ok: true });
});

router.delete("/users/:id", A.authRequired, async (req, res) => {
  const u = await A.userById(req.params.id);
  if (!u || u.deleted) return res.status(404).json({ error: "员工不存在" });
  if (adminOnly(req.user, u.role)) return res.status(403).json({ error: ADMIN_ONLY });
  await db.prepare("UPDATE users SET deleted=1 WHERE id=?").run(u.id);
  await logOp(req.user.id, `删除员工：${u.name}（${u.phone}）`, "staff");
  res.json({ ok: true });
});

/* ---------------- 操作记录 / 全员扫菲记录 ---------------- */
// 操作记录：按场景/关键词/时间筛，分页。场景名直接取权限树，不另维护一份对照表。
const OP_PAGE_SIZE = 50;
const SCENE_NAME = Object.fromEntries(AUTH_TREE.map((n) => [n.id, n.name]));
const OP_SCENES = ["styles", "cut", "prod", "scan", "pay", "staff", "tpl"];
// 操作类型就是内容开头那几个字；第二项是改文字之前老记录的写法
const OP_TYPES = [["删除扫菲记录", "删除打点："], ["改菲"], ["协助扫菲"], ["修改款式"], ["删除款式"], ["修改裁床单"], ["删除裁床单"],
  ["修改工序", "款式「%」保存工序："], ["修改裁床单件数", "修改裁床件数："]].map(([k, old]) => ({ k, likes: [k + "：%"].concat(old ? [old + "%"] : []) }));
const opType = (action) => (OP_TYPES.find((t) => t.likes.some((x) => new RegExp("^" + x.replace(/%/g, ".*")).test(action))) || {}).k;

router.get("/operations", A.authRequired, async (req, res) => {
  const { scene, kw, from, to } = req.query;
  const page = Math.max(1, Number(req.query.page) || 1);
  const where = [], args = [];
  const type = OP_TYPES.find((t) => t.k === req.query.type);
  if (type) { where.push("(" + type.likes.map(() => "l.action LIKE ?").join(" OR ") + ")"); args.push(...type.likes); }
  if (scene && OP_SCENES.includes(scene)) { where.push("l.scene = ?"); args.push(scene); }
  if (kw && String(kw).trim()) {
    const like = "%" + String(kw).trim() + "%";
    where.push("(l.action LIKE ? OR u.name LIKE ?)"); args.push(like, like);
  }
  // from/to 是 YYYY-MM-DD，to 当天也要算进去，所以取到第二天零点
  if (isDay(from)) { where.push("l.created_at >= ?"); args.push(cnDayStart(from)); }
  if (isDay(to)) { where.push("l.created_at < ?"); args.push(cnDayStart(to) + 86400000); }
  const cond = where.length ? "WHERE " + where.join(" AND ") : "";
  const FROM = "FROM jj_operation_log l LEFT JOIN users u ON u.id = l.user_id " + cond;

  const [cnt, rows] = await Promise.all([
    db.prepare("SELECT COUNT(*) AS n " + FROM).get(...args),
    db.prepare("SELECT l.*, u.name AS user_name " + FROM +
      " ORDER BY l.created_at DESC LIMIT ? OFFSET ?").all(...args, OP_PAGE_SIZE, (page - 1) * OP_PAGE_SIZE)
  ]);
  res.json({
    logs: rows.map((r) => Object.assign(r, { sceneName: SCENE_NAME[r.scene] || "其他", typeName: opType(r.action) || null })),
    total: Number(cnt && cnt.n) || 0, page, pageSize: OP_PAGE_SIZE,
    types: OP_TYPES.map((t) => t.k),
    scenes: OP_SCENES.map((k) => ({ k, label: SCENE_NAME[k] }))
  });
});

module.exports = router;
