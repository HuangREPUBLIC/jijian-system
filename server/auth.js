"use strict";
// 账号完全是本系统自己的（users 表在本系统的库里，自己建自己管），
// JWT 密钥也单独存一份（.jwt_secret_jijian）。
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { db, DATA_DIR, getSetting } = require("./db");
const { ALL_IDS, WRITE_IDS, SELF_WRITE, authFor } = require("./auth_tree");

function loadSecret() {
  if (process.env.JWT_SECRET) return process.env.JWT_SECRET;
  const p = path.join(DATA_DIR, ".jwt_secret_jijian");
  try { return fs.readFileSync(p, "utf8"); }
  catch (e) {
    const s = crypto.randomBytes(32).toString("hex");
    fs.writeFileSync(p, s, { mode: 0o600 });
    return s;
  }
}
const SECRET = loadSecret();

const hashPassword = (pw) => bcrypt.hashSync(String(pw), 10);
const verifyPassword = (pw, hash) => bcrypt.compareSync(String(pw), hash);
const signToken = (user) => jwt.sign({ id: user.id }, SECRET);

function userPublic(u) {
  if (!u) return null;
  return { id: u.id, name: u.name, phone: u.phone, role: u.role, deleted: !!u.deleted };
}
// 现在走 MySQL（异步），返回 Promise，调用处需 await。
const userById = (id) => db.prepare("SELECT * FROM users WHERE id = ?").get(id);

async function authRequired(req, res, next) {
  const h = req.headers.authorization || "";
  const token = h.startsWith("Bearer ") ? h.slice(7) : null;
  if (!token) return res.status(401).json({ error: "未登录" });
  try {
    const payload = jwt.verify(token, SECRET);
    const u = await userById(payload.id);
    if (!u || u.deleted) return res.status(401).json({ error: "账号不存在或已被删除" });
    req.user = u;
    // 权限只在这一处拦：按 method + 路径查权限点，所以以后新增接口也自动受管
    // Express 匹配路由不分大小写、也忽略末尾斜杠，这里要先归一，否则 /api/users/ 查不到权限点就被放行了
    const p = req.originalUrl.split("?")[0].toLowerCase().replace(/\/+$/, "");
    if (!isAdmin(u) && !SELF_WRITE.some((re) => re.test(p))) {
      const need = authFor(req.method, p);
      if (need === "__unlisted__") return res.status(403).json({ error: "没有权限做这个操作" });
      if (need && !can(u, need)) {
        return res.status(403).json({ error: req.method === "GET" ? "没有权限查看" : "没有权限做这个操作" });
      }
    }
    next();
  } catch (e) {
    return res.status(401).json({ error: "登录已失效，请重新登录" });
  }
}

const isAdmin = (u) => !!u && u.role === "admin";

/* ---------------- 岗位权限 ----------------
 * 每个岗位勾了哪些权限点存在 settings.role_auth（{ 岗位键: [权限点] }）。
 * 写的人只有我们自己的授权接口，所以在内存里留一份，判断就不用 await 了；
 * 改完调一次 reloadRoleAuth()。管理员不查表，天然全通。 */
let roleAuth = {};
async function reloadRoleAuth() {
  roleAuth = (await getSetting("role_auth", {})) || {};
  return roleAuth;
}
const authsOf = (u) => isAdmin(u) ? ALL_IDS : (!u ? [] : (roleAuth[u.role] || []));
const can = (u, id) => isAdmin(u) || (!!u && (roleAuth[u.role] || []).includes(id));
// 只读 = 一个「改」的权限点都没勾（父节点勾满、子节点全不勾就是只读管理员）
const isReadOnly = (u) => !isAdmin(u) && !WRITE_IDS.some((id) => can(u, id));
// 看得到管理/薪资这些入口的人。原来按岗位名单写死，现在跟着权限走
const isManager = (u) => isAdmin(u) || can(u, "staff") || can(u, "pay");

// 还留着给裁床打印这类「只给管理层看」的接口用
function managerRequired(req, res, next) {
  if (!req.user || !isManager(req.user)) return res.status(403).json({ error: "仅管理员或主管可操作" });
  next();
}

// 代别人打点
const canActAsAdmin = (u) => can(u, "scan.proxy");

module.exports = {
  hashPassword, verifyPassword, signToken, userPublic, userById,
  authRequired, isAdmin, isReadOnly,
  isManager, managerRequired, canActAsAdmin,
  can, authsOf, reloadRoleAuth
};
