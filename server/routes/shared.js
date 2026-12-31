"use strict";
const { getSetting } = require("../db");
const A = require("../auth");
const { priceHidden } = require("../pricing");
// 多个路由文件共用的辅助函数（字段名对照、改动描述、取整、用户展示信息等）。

const jsonParseSafe = (s, fallback) => { try { return s ? JSON.parse(s) : fallback; } catch (e) { return fallback; } };

function changeWhat(labels, body, skipValueKeys) {
  const changedKeys = Object.keys(labels).filter((k) => body[k] !== undefined);
  if (!changedKeys.length) return null;
  if (changedKeys.length === 1) {
    const k = changedKeys[0], v = body[k];
    if ((skipValueKeys || []).includes(k)) return `修改了「${labels[k]}」`;
    if (v === null || String(v).trim() === "") return `把「${labels[k]}」改成了（清空）`;
    return `把「${labels[k]}」改成了${v}`;
  }
  const names = changedKeys.map((k) => labels[k]);
  return names.length > 3 ? `修改了「${names.slice(0, 3).join("、")}」等${names.length}项` : `修改了「${names.join("、")}」`;
}

// 职位显示名：车间岗位存的是 settings.roles，遍历用户列表前先加载好再用这个同步版查表。
// 查不到的键（历史遗留账号）统一显示「待指派岗位」，提醒管理员去管理页重新指派
function roleLabelWith(roles, roleKey) {
  if (roleKey === "admin") return "工厂管理员";
  if (roleKey === "worker") return "计件工";
  if (roleKey === "admin_ro") return "只读管理员";
  const r = roles.find((x) => x.k === roleKey);
  return r ? r.label : "待指派岗位";
}

// 配置信息（模板设置里的两个开关）。hidePrice 关掉之后，工序上勾的「隐藏工价」就不生效，
// 所有人都看得到工价；printAutoClose 只影响前端打印预览。
const DEFAULT_FLAGS = { hidePrice: true, printAutoClose: false };
const getFlags = async () => Object.assign({}, DEFAULT_FLAGS, (await getSetting("flags", {})) || {});

// 工价隐藏必须在后端剥掉：前端隐藏只是不显示，抓包还能看到原文。所有带工价的接口都走这一个函数。
// 要定价、要算工资的人看全部；「配置信息」里关掉工价显示配置之后，工序上勾的隐藏就不生效
const seesAllPrices = async (user) => A.can(user, "pay") || A.can(user, "style.process") || A.can(user, "tpl.edit")
  || !(await getFlags()).hidePrice;
async function stripPrices(user, procs) {
  if (await seesAllPrices(user)) return procs;
  return procs.map((p) => priceHidden(p, user.role) ? Object.assign({}, p, { unit_price: null, prices: null }) : p);
}

// 打点记录上的单价就是工资：别人的只有管薪资的人能看，自己的按工序「显示价格」来
async function recordPrices(user, rows) {
  if (A.can(user, "pay")) return rows;
  const own = await stripPrices(user, rows);
  return own.map((r) => (r.user_id === user.id ? r : Object.assign({}, r, { unit_price: null })));
}

module.exports = { jsonParseSafe, changeWhat, roleLabelWith, DEFAULT_FLAGS, getFlags, seesAllPrices, stripPrices, recordPrices };
