"use strict";
// 通用小工具：转义、日期、金额、提示条、防重复提交、搜索匹配、骨架屏/空状态。

const $ = id => document.getElementById(id);
const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const val = id => { const el = $(id); return el ? String(el.value).trim() : ""; };
// 今天是几号、几点打的点，一律按中国时间算，跟后端 server/daytime.js 一个口径：手机时区调错了，工资也不能记到别的日子
const cnTime = (ms) => new Date((ms === undefined ? Date.now() : Number(ms) || 0) + 8 * 3600000);   // 只能用 getUTCxxx / toISOString 读
const cnDay = (ms) => cnTime(ms).toISOString().slice(0, 10);
const todayStr = () => cnDay();
const monthStr = () => todayStr().slice(0, 7);
// 往前推 n 天的日期字符串（含今天，所以 7 天是今天往前数第 7 天）
const daysAgoStr = (n) => cnDay(Date.now() - (n - 1) * 86400000);
// 薪资几页默认看近 7 天：7 天前到今天
const payRange7 = () => ({ from: daysAgoStr(8), to: todayStr() });
// 日期字符串 2026-08-15 -> 2026年8月15日
function fmtDate(v) {
  const m = String(v || "").match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  return m ? `${m[1]}年${+m[2]}月${+m[3]}日` : (v || "");
}
function fmtMonth(v) {
  const m = String(v || "").match(/^(\d{4})-(\d{1,2})$/);
  return m ? `${m[1]}年${+m[2]}月` : (v || "");
}
// 时间戳 -> 11月30日 19:21（用在已经按月筛过的列表里，不用再重复年份；同一天可能有好几条，要带时分）
const fmtDayTime = (ms) => {
  const d = cnTime(ms);
  return `${d.getUTCMonth() + 1}月${d.getUTCDate()}日 ${HHMM(ms)}`;
};

const num = n => Math.round(Number(n || 0) * 100) / 100;
// 塞进 onclick="A.x('…')" 的参数：encodeURIComponent 不转 ' ( ) 等字符，值里带单引号就能跳出字符串执行代码，
// 所以补转一遍；处理函数里 decodeURIComponent 还原
const jsArg = v => encodeURIComponent(String(v == null ? "" : v)).replace(/[!'()*]/g, c => "%" + c.charCodeAt(0).toString(16).toUpperCase());
const pctText = p => (p === null || p === undefined) ? "" : Math.round(p * 1000) / 10 + "%";
// 金额：千分位，到厘（¥12,345.60、¥36.855）。工价常有三位小数，只留两位的话几条加起来对不上合计
function money(n) {
  const v = Math.round(Number(n || 0) * 1000) / 1000;
  try { return "¥" + v.toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 3 }); }
  catch (e) { return "¥" + v.toFixed(3); }
}
// 单价最多 4 位小数（0.1176 不能显示成 0.12）；后端把藏起来的工价发成 null，显示「—」
const price4 = (v) => Math.round((Number(v) || 0) * 10000) / 10000;
const priceText = (v) => (v === null || v === undefined ? "—" : String(price4(v)));
// 提示条。带 action 时右边多一个按钮（撤销），停留时间拉长到 5 秒——跟 Gmail/微信删除后的"撤销"一个做法
function toast(s, sticky, action) {
  const m = $("msg");
  m.textContent = "";
  const t = document.createElement("span"); t.textContent = s; m.appendChild(t);
  if (action) {
    const b = document.createElement("button");
    b.type = "button"; b.className = "msg-act"; b.textContent = action.label;
    b.onclick = () => { m.classList.remove("show"); clearTimeout(toast._t); action.fn(); };
    m.appendChild(b);
  }
  m.classList.toggle("has-act", !!action);
  m.classList.add("show");
  clearTimeout(toast._t);
  if (!sticky) toast._t = setTimeout(() => m.classList.remove("show"), action ? 5000 : 2400);
}
// 触感反馈：扫到码、打点成功时轻震一下（只有安卓支持 Vibration API，iOS 上静默跳过）
function buzz(p) { try { if (navigator.vibrate) navigator.vibrate(p); } catch (e) { } }
// 防重复提交：动作还在跑时再点直接忽略，按钮同时禁用转圈（车间手机卡顿时容易连点两次）
const busyKeys = {};
async function guard(key, fn) {
  if (busyKeys[key]) return undefined;
  busyKeys[key] = true;
  const ev = window.event;
  const btn = ev && ev.target && ev.target.closest ? ev.target.closest("button") : null;
  if (btn) { btn.disabled = true; btn.classList.add("is-busy"); }
  try { return await fn(); }
  finally {
    busyKeys[key] = false;
    if (btn && btn.isConnected) { btn.disabled = false; btn.classList.remove("is-busy"); }
  }
}

/* ---- 搜索：归一化（全角转半角/小写/压空格）+ 按空格分词都要命中 + 按相关度打分排序 ---- */
function normText(s) {
  return String(s == null ? "" : s)
    .replace(/[！-～]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xFEE0))
    .replace(/　/g, " ").toLowerCase().replace(/\s+/g, " ").trim();
}
// fields[0] 是主字段（款号/扎号/姓名），命中它分更高。返回 -1 表示不匹配
function matchScore(fields, q) {
  const words = normText(q).split(" ").filter(Boolean);
  if (!words.length) return 0;
  const fs = fields.map(normText), all = fs.join(" ");
  let score = 0;
  for (const w of words) {
    if (all.indexOf(w) < 0) return -1;
    const main = fs[0] || "";
    score += main === w ? 100 : main.indexOf(w) === 0 ? 60 : main.indexOf(w) >= 0 ? 35 : 10;
  }
  return score;
}
function rankFilter(list, q, fieldsOf) {
  if (!normText(q)) return list;
  return list.map((x, i) => ({ x, i, s: matchScore(fieldsOf(x), q) }))
    .filter(r => r.s >= 0)
    .sort((a, b) => b.s - a.s || a.i - b.i)      // 同分保持原顺序（稳定排序）
    .map(r => r.x);
}
// 搜索结果里把命中的词标出来
function hl(text, q) {
  const raw = String(text == null ? "" : text);
  const words = normText(q).split(" ").filter(Boolean);
  if (!words.length) return esc(raw);
  const norm = normText(raw);
  // 归一化后长度不变（全角→半角一对一、只压了空格）时才能按下标回填；压过空格的就不标了，宁缺毋错
  if (norm.length !== raw.length) return esc(raw);
  const mark = new Array(raw.length).fill(false);
  words.forEach(w => { let k = norm.indexOf(w); while (k >= 0) { for (let j = k; j < k + w.length; j++) mark[j] = true; k = norm.indexOf(w, k + w.length); } });
  let out = "", open = false;
  for (let i = 0; i < raw.length; i++) {
    if (mark[i] && !open) { out += "<mark>"; open = true; }
    if (!mark[i] && open) { out += "</mark>"; open = false; }
    out += esc(raw[i]);
  }
  return out + (open ? "</mark>" : "");
}
/* ---- 打字 ----
 * typing.ime   正在用输入法拼字的框（拼音还没上屏）。浏览器没有 oncompositionstart 这种 HTML 属性，只能这样监听
 * typing.dirty 打了字、还没触发 change 的框：重画时以框里的字为准，不能拿 state 里的旧值盖掉
 * typing.committing 正在触发 change：值已经交出去了，这一次重画以 state 为准 */
const typing = { ime: null, dirty: null, committing: false };
document.addEventListener("compositionstart", (e) => { typing.ime = e.target; }, true);
document.addEventListener("compositionend", (e) => {
  typing.ime = null;
  e.target.dispatchEvent(new Event("input", { bubbles: true }));   // 字上屏了，让搜索按最终的字再跑一次
}, true);
document.addEventListener("input", (e) => { typing.dirty = e.target; }, true);
document.addEventListener("change", () => {
  typing.dirty = null; typing.committing = true;
  setTimeout(() => { typing.committing = false; }, 0);
}, true);
// 真的按了回车。选字时按的回车不算：Safari 那时 isComposing 已经是 false，只能靠 229 认
const isEnter = (e) => e.key === "Enter" && !e.isComposing && e.keyCode !== 229;

/* ---- 加载中用骨架屏，空状态带图标和下一步提示 ---- */
function skeletonHtml(rows, card) {
  const n = rows || 3;
  const inner = Array.from({ length: n }, () => `<div class="sk-row"><span class="sk sk-av"></span>
    <span class="sk-lines"><span class="sk sk-l1"></span><span class="sk sk-l2"></span></span></div>`).join("");
  return card === false ? inner : `<section class="group"><div class="card" aria-busy="true" aria-label="加载中">${inner}</div></section>`;
}
function emptyHtml(text, ic, actionHtml) {
  return `<div class="empty">${ic ? `<span class="empty-ic">${icon(ic)}</span>` : ""}<div>${esc(text)}</div>${actionHtml || ""}</div>`;
}
const me = () => state.me;
// 管理员/主管才看得到「管理」「薪资管理」等入口；名单只在服务端维护（/me 返回 canManage）
const isManager = () => !!me() && !!me().canManage;
// 这个人有没有某个权限点。权限树定义在 server/auth_tree.js，登录时随 /me 带下来；
// 管理员拿到的是全集。这里只管不渲染按钮，真正的闸门在服务端 authRequired 里。
const can = (id) => !!me() && (me().auths || []).includes(id);
const roleLabelOf = u => u ? (u.roleLabel || (u.role === "admin" ? "工厂管理员" : "员工")) : "";

// 防抖搜索框：停顿后重绘，正在打字的框由 render() 原样留着（见 shell.js 的 graftMain）。
// 拼字时多等一会儿：拼音还没上屏就去搜，只会闪一下「没有找到」。不能干脆不搜——安卓键盘打英文、数字也算在拼字
// apply 先改 state，reload（可选）在重绘前跑一次异步请求，比如按关键词重新拉列表。
function debouncedSearch(timerKey, elId, delay, apply, reload) {
  return (v) => {
    apply(v);
    clearTimeout(A[timerKey]);
    A[timerKey] = setTimeout(async () => {
      if (reload) await reload();
      const had = document.activeElement === $(elId);
      render();
      const el = $(elId); if (had && el && document.activeElement !== el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); }
    }, typing.ime ? Math.max(delay, 900) : delay);
  };
}

/* ---------- 打点记录 ----------
 * 范围由后端按岗位定：计件工/临时工只看自己的点；分厂主管/管理员看全员，多一列"谁打的"和人员筛选。 */
const HHMM = (ms) => cnTime(ms).toISOString().slice(11, 16);
// 本月最后一天，薪资页日期区间的默认结束日
const monthEndStr = (m) => {
  const mm = m || monthStr(), [y, n] = mm.split("-").map(Number);
  return `${mm}-${String(new Date(y, n, 0).getDate()).padStart(2, "0")}`;
};
const shortName = (s) => (s || "").length > 2 ? s.slice(-2) : (s || "");

/* ---------- 导出 CSV ----------
 * 不引 xlsx 库：几百 KB 的依赖换一个 Excel 能直接打开的表格不值。
 * 必须带 UTF-8 BOM，否则 Excel 会按 GBK 解码，中文全是乱码。
 * 金额/件数写成裸数字（不带 ¥ 和千分位），Excel 才认成数值、能直接求和。
 * 名字、备注这些是人填的，以 = + - @ 开头会被 Excel 当公式执行，前面垫一个单引号。 */
function downloadCsv(filename, rows) {
  const cell = (v) => {
    let s = v === null || v === undefined ? "" : String(v);
    if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = "'" + s;
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  const text = "﻿" + rows.map((r) => r.map(cell).join(",")).join("\r\n");
  const url = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url; a.download = filename.replace(/[\\/:*?"<>|]/g, "-");   // 款号里常有斜杠
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
// 导出用的金额：两位小数的裸数字
const csvMoney = (v) => (Math.round((Number(v) || 0) * 1000) / 1000).toFixed(3);

/* ---------- 打印纸张 ----------
 * @page 的尺寸不能用 CSS 变量、也没法靠 class 切换，只能在打印前把这段样式整个换掉。
 * 它是全局的：打完 40×60 的菲票再去打工资汇总，不重设就会按标签纸出纸。
 * 所以每个打印入口在 print() 之前都必须调一次这个函数。 */
function setPageSize(size, margin) {
  let el = document.getElementById("page-size");
  if (!el) { el = document.createElement("style"); el.id = "page-size"; document.head.appendChild(el); }
  el.textContent = `@page { size: ${size}; margin: ${margin || "0"} }`;
}
