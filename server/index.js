"use strict";
const express = require("express");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const api = require("./routes");
const { UPLOAD_DIR, init } = require("./db");
const { reloadRoleAuth } = require("./auth");

const app = express();
app.use(express.json({ limit: "8mb" })); // 款式图片以 base64 存库，放宽请求体上限
app.use("/api", api);
app.use("/uploads", express.static(UPLOAD_DIR, { maxAge: "7d", setHeaders: (res) => res.setHeader("X-Content-Type-Options", "nosniff") }));

// 前端静态资源（PWA）
const PUBLIC = path.join(__dirname, "..", "public");
// Service Worker 和 manifest 不能被缓存，否则前端更新推不下去
const NO_STORE = "no-cache, no-store, must-revalidate";
app.get("/manifest.webmanifest", (req, res, next) => { res.setHeader("Cache-Control", NO_STORE); next(); });
// 前端是「先用本地缓存」的，全靠 sw.js 的内容变化触发更新，所以版本号按文件改动自动算，不能靠人记得改
const publicVersion = () => {
  const h = crypto.createHash("sha1");
  fs.readdirSync(PUBLIC, { recursive: true }).sort().forEach((f) => {
    const p = path.join(PUBLIC, f);
    if (fs.statSync(p).isFile()) h.update(f).update(fs.readFileSync(p));
  });
  return h.digest("hex").slice(0, 12);
};
app.get("/sw.js", (req, res) => {
  res.setHeader("Cache-Control", NO_STORE);
  res.type("application/javascript").send(fs.readFileSync(path.join(PUBLIC, "sw.js"), "utf8").replace("__VER__", publicVersion()));
});
app.use(express.static(PUBLIC));
// 单页应用兜底：非 /api、非 /uploads 的路径都回 index.html
app.get(/^\/(?!api|uploads).*/, (req, res) => res.sendFile(path.join(PUBLIC, "index.html")));

app.use((err, req, res, next) => {
  // 请求本身的问题（内容太大、JSON 不对）说清楚；其余是程序或数据库出错，原文只进日志，不给前端看
  if (err.status === 413 || err.code === "LIMIT_FILE_SIZE") return res.status(413).json({ error: "内容太大，请压缩图片后再试" });
  if (err.status >= 400 && err.status < 500) return res.status(err.status).json({ error: "请求内容不对" });
  console.error(err);
  res.status(500).json({ error: "服务器出错，请稍后再试" });
});

const PORT = process.env.PORT || 3001;

// 先初始化 MySQL（建库/建表/种子管理员/岗位列表），就绪后再开始监听。
init()
  .then(reloadRoleAuth)   // 岗位权限读进内存，之后判断权限不用查库
  .then(() => app.listen(PORT, () => console.log(`计件跟踪系统已启动： http://localhost:${PORT}`)))
  .catch((e) => { console.error("[启动失败] 数据库初始化出错：", e); process.exit(1); });
