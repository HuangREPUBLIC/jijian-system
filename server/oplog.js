"use strict";
// 操作日志：谁在什么时间做了什么，写 jj_operation_log。
// 单独一个文件：留在 routes.js 里会让 routes_cutting.js 反向 require 它，成环。
const { db, uid } = require("./db");

// scene 是「场景」，取 auth_tree 里的模块 id（styles/cut/prod/pay/staff/tpl），
// 操作记录页按它筛选；名字也直接用权限树里的，不另外维护一份对照表。
async function logOp(userId, action, scene) {
  await db.prepare("INSERT INTO jj_operation_log(id,user_id,action,scene,created_at) VALUES(?,?,?,?,?)")
    .run(uid(), userId || null, action, scene || null, Date.now());
}

module.exports = { logOp };
