"use strict";
// 权限树：父节点 = 能不能进这个模块（看），子节点 = 能不能做这件写操作（改）。
// 「只读管理员」就是父节点全勾、子节点全不勾。
//
// 这份定义是全系统唯一的一份：岗位授权弹窗照它画树，服务端照它放行接口，
// 前端照它决定画不画按钮。加功能时在这里加一个节点，再在下面 WRITE_AUTH 里挂上接口。

const AUTH_TREE = [
  { id: "styles", name: "款式管理", kids: [
    { id: "style.create", name: "新建款式" },
    { id: "style.edit", name: "编辑款式" },
    { id: "style.delete", name: "删除款式" },
    { id: "style.process", name: "修改工序与工价" },
    { id: "style.sync", name: "同步工序到裁床单" },
    { id: "style.option", name: "增删尺码/颜色/客户" }
  ] },
  { id: "cut", name: "裁床管理", kids: [
    { id: "cut.create", name: "裁床编菲（新建裁床单）" },
    { id: "cut.edit", name: "修改裁床单" },
    { id: "cut.delete", name: "删除裁床单" },
    { id: "cut.print", name: "打印菲票" }
  ] },
  { id: "prod", name: "生产管理", kids: [
    { id: "prod.scan", name: "改菲（改扫菲件数）" },
    { id: "prod.qty", name: "修改裁床件数" },
    { id: "prod.bundle", name: "删除扎" }
  ] },
  { id: "scan", name: "扫菲打点", kids: [
    { id: "scan.do", name: "给自己打点" },
    { id: "scan.proxy", name: "代别人打点" },
    { id: "scan.delete", name: "删除打点记录" }
  ] },
  { id: "att", name: "考勤", kids: [
    { id: "att.edit", name: "录入考勤" }
  ] },
  { id: "pay", name: "薪资管理", kids: [
    { id: "pay.settle", name: "结算工资" },
    { id: "pay.cancel", name: "取消结算" }
  ] },
  { id: "staff", name: "员工管理", kids: [
    { id: "staff.edit", name: "增删员工、改岗位" },
    { id: "staff.role", name: "岗位与权限" },
    { id: "staff.dept", name: "部门" }
  ] },
  { id: "tpl", name: "模板设置", kids: [
    { id: "tpl.edit", name: "增删改工序模板" },
    { id: "tpl.flag", name: "改配置信息" },
    { id: "tpl.ticket", name: "改菲票模板" }
  ] },
  { id: "oplog", name: "操作记录" }
];

// 接口 → 权限点。authRequired 按 method + 路径查这张表：
// 查得到就要求对应权限点，查不到的写操作一律只有管理员能做（新接口忘了登记也不会裸奔）。
// 顺序敏感：先写具体的，再写宽的。
const WRITE_AUTH = [
  ["POST", /^\/api\/styles$/, "style.create"],
  ["POST", /^\/api\/styles\/[^/]+\/processes\/sync$/, "style.sync"],
  ["POST", /^\/api\/styles\/[^/]+\/copy$/, "style.create"],
  ["PUT", /^\/api\/styles\/[^/]+\/processes$/, "style.process"],
  ["PUT", /^\/api\/styles\/[^/]+\/thumb$/, "style.edit"],
  ["PATCH", /^\/api\/styles\/[^/]+$/, "style.edit"],
  ["DELETE", /^\/api\/styles\/[^/]+$/, "style.delete"],
  ["POST", /^\/api\/style-options$/, "style.option"],
  ["DELETE", /^\/api\/style-options$/, "style.option"],
  ["POST", /^\/api\/upload$/, "style.edit"],

  ["POST", /^\/api\/cut-orders$/, "cut.create"],
  ["PATCH", /^\/api\/cut-orders\/[^/]+$/, "cut.edit"],
  ["DELETE", /^\/api\/cut-orders\/[^/]+$/, "cut.delete"],
  ["PATCH", /^\/api\/bundles\/[^/]+$/, "prod.qty"],
  ["DELETE", /^\/api\/bundles\/[^/]+$/, "prod.bundle"],

  ["POST", /^\/api\/scan$/, "scan.do"],          // 代打点另外在接口里查 scan.proxy
  ["PATCH", /^\/api\/scan\/[^/]+$/, "prod.scan"],
  ["DELETE", /^\/api\/scan\/[^/]+$/, "scan.delete"],
  ["POST", /^\/api\/attendance$/, "att.edit"],

  ["POST", /^\/api\/payroll\/settle$/, "pay.settle"],
  ["DELETE", /^\/api\/payroll\/settlements\/[^/]+$/, "pay.cancel"],

  ["POST", /^\/api\/users\/[^/]+\/reset-password$/, "staff.edit"],
  ["POST", /^\/api\/users\/[^/]+\/restore$/, "staff.edit"],
  ["POST", /^\/api\/users$/, "staff.edit"],
  ["PATCH", /^\/api\/users\/[^/]+$/, "staff.edit"],
  ["DELETE", /^\/api\/users\/[^/]+$/, "staff.edit"],
  ["POST", /^\/api\/join-requests\/[^/]+\/approve$/, "staff.edit"],
  ["DELETE", /^\/api\/join-requests\/[^/]+$/, "staff.edit"],
  ["POST", /^\/api\/roles/, "staff.role"],
  ["DELETE", /^\/api\/roles/, "staff.role"],
  ["POST", /^\/api\/depts/, "staff.dept"],
  ["PATCH", /^\/api\/depts/, "staff.dept"],
  ["DELETE", /^\/api\/depts/, "staff.dept"],

  ["POST", /^\/api\/processes$/, "tpl.edit"],
  ["PATCH", /^\/api\/processes\/[^/]+$/, "tpl.edit"],
  ["DELETE", /^\/api\/processes\/[^/]+$/, "tpl.edit"],
  ["POST", /^\/api\/ticket-templates\/[^/]+\/default$/, "tpl.ticket"],
  ["POST", /^\/api\/ticket-templates$/, "tpl.ticket"],
  ["DELETE", /^\/api\/ticket-templates\/[^/]+$/, "tpl.ticket"],
  ["POST", /^\/api\/process-templates$/, "tpl.edit"],
  ["POST", /^\/api\/process-templates\/[^/]+\/default$/, "tpl.edit"],
  ["PUT", /^\/api\/process-templates\/[^/]+$/, "tpl.edit"],
  ["DELETE", /^\/api\/process-templates\/[^/]+$/, "tpl.edit"],
  ["POST", /^\/api\/settings\/daily-wage$/, "tpl.edit"],
  ["POST", /^\/api\/settings\/flags$/, "tpl.flag"]
];

// 只读接口 → 权限点（写成数组就是有其中一个就行）。没登记的 GET 一律放行（打点、看进度这些人人都要看）。
// 两张统计表是给管事的人看的：计件工默认也有「裁床管理」「生产管理」的查看权限，所以不能只认父节点
const READ_AUTH = [
  ["GET", /^\/api\/users$/, "staff"],
  ["GET", /^\/api\/join-requests$/, "staff"],
  ["GET", /^\/api\/roles/, "staff"],
  ["GET", /^\/api\/depts/, "staff"],
  ["GET", /^\/api\/operations$/, "oplog"],
  ["GET", /^\/api\/payroll\/(?!mine$)/, "pay"],      // 除了「我的薪资」，薪资接口一律要薪资权限
  ["GET", /^\/api\/styles\/[^/]+\/syncable-orders$/, "style.sync"],
  ["GET", /^\/api\/cut-orders\/[^/]+\/print-data$/, "cut.print"],
  ["GET", /^\/api\/cut-stats$/, ["cut.create", "cut.edit", "cut.print", "pay", "staff"]],
  ["GET", /^\/api\/production\/yield$/, ["prod.qty", "prod.bundle", "pay", "staff"]]
];

const ALL_IDS = [];
const PARENT_OF = {};
for (const n of AUTH_TREE) {
  ALL_IDS.push(n.id);
  for (const k of (n.kids || [])) { ALL_IDS.push(k.id); PARENT_OF[k.id] = n.id; }
}
const WRITE_IDS = Object.keys(PARENT_OF);          // 带「改」字的那些节点

// 自己管自己的几个接口跟岗位权限无关，谁都能用
const SELF_WRITE = [/^\/api\/password\/change$/, /^\/api\/notifications(\/|$)/, /^\/api\/push\//];

function authFor(method, path) {
  const table = method === "GET" ? READ_AUTH : WRITE_AUTH;
  for (const [m, re, id] of table) if (m === method && re.test(path)) return id;
  return method === "GET" ? null : "__unlisted__";   // 没登记的写接口：只有管理员能过
}

module.exports = { AUTH_TREE, ALL_IDS, WRITE_IDS, PARENT_OF, SELF_WRITE, authFor };
