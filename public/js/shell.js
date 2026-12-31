"use strict";
// 页面外框：标题栏、面包屑、底部 tab、桌面侧边栏、通知铃铛，以及 render() 把当前页面画出来。

/* crumb：桌面端侧边栏能直接跳到任何工具页，不需要手机端"‹ 返回上一级"的手势按钮，
 * 所以额外给出面包屑用的 {label, fn}，桌面端 CSS 隐藏 left 返回按钮改显示它；手机端不变。 */
function pageMeta() {
  const back = (label, v) => `<button class="nav-btn nav-back" onclick="A.navBack('${v}')" aria-label="返回${esc(label)}">
    <svg viewBox="0 0 12 20" aria-hidden="true"><path d="M10 2L2 10l8 8" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>${esc(label)}</button>`;
  const T = {
    home: "工作台", scan: "扫菲", scanproxy: "协助扫菲", mine: "我的", admin: "员工列表",
    roles: "岗位列表", roleauth: "设置权限", depts: "部门列表",
    colors: "颜色管理", sizes: "尺码管理", flags: "配置信息", oplog: "记录列表", tickdesign: "菲票设计器",
    paybed: "按裁床单查看", paydetail: "计件薪资明细", payflow: "打点明细", cutstat: "裁床单统计", yield: "产量统计",
    processes: "工序模板", styles: "款式管理", styleprocs: can("style.process") ? "修改工序" : "查看工序",
    prodcut: "裁床查看", prodstyle: "款式查看",
    payroll: "薪资列表", settlements: "结算列表", notifs: "消息通知",
    cutorders: "裁床单列表", cutform: "裁床编菲", cutview: "查看裁床单", cutprint: "打印菲票",
    cutprogress: "生产进度", bundleprogress: "生产进度详情", procprogress: "工序进展"
  };
  const parent = SUB_VIEWS[route.v];
  return {
    title: T[route.v] || APP_NAME,
    left: parent ? back(T[parent], parent) : "",
    chain: crumbChain(T),
    crumb: parent ? { label: T[parent], fn: `go('${parent}')` } : null
  };
}
// 桌面端面包屑照参考系统的口径：首页 › 菜单分组 › 当前页。分组只是个标签，点不动。
// 当前页不在菜单里（查看裁床单、生产进度这些下钻页）时，先补上它所属的那个菜单页，再接自己。
function crumbChain(T) {
  if (route.v === "home") return [];
  const chain = [{ v: "home", label: T.home }];
  const menuV = sbActive();
  const self = (v, label) => { if (route.v !== v && v !== "home") chain.push({ v, label }); };
  for (const it of navTree()) {
    if (it[3]) {
      const kid = it[3].find(([k]) => k === menuV);
      if (kid) { chain.push({ v: "", label: it[1] }); self(menuV, kid[1]); return chain; }
    } else if (it[0] === menuV) { self(menuV, it[1]); return chain; }
  }
  return chain;
}

// 底部三个 tab：工作台 / 扫菲 / 我的。管理类入口都在工作台的「常用工具」格子里，不再单占一个 tab
function tabbarHtml() {
  const tabs = [["home", "工作台", "home"], ["scan", "扫菲", "scan"], ["mine", "我的", "mine"]];
  const active = SUB_VIEWS[route.v] || route.v;
  return `<nav class="tabbar">${tabs.map(([v, label, ic]) => `
    <button class="tab ${active === v ? "on" : ""}" onclick="go('${v}')" ${active === v ? `aria-current="page"` : ""}>
      <span class="ti">${icon(ic)}${v === "mine" ? badgeHtml() : ""}</span>
      <span>${esc(label)}</span></button>`).join("")}</nav>`;
}
// 桌面端左侧固定侧边栏(≥1024px 才显示，CSS 控制；手机端渲染进 DOM 但 display:none)。
// 工作台的工具格子在桌面端拆开分组摆进侧边栏，跟移动端"格子入口"两套导航并存、互不影响。
// 侧边栏菜单：每项是 [key, 标题, 图标, 二级项?]。有二级项的那一级只管展开/收起不跳页，
// key 是展开状态的键；没有二级项的 key 就是要跳的页面名。
// 分组按参考系统的口径来（款式 / 裁床 / 生产 / 薪资 / 员工 / 模板），只有一个孩子的先不摆二级。
// 每一项按它背后那个接口的权限点显示，跟 server/auth_tree.js 的 READ_AUTH 一一对应：
// 「主管」不是一种权限，isManager() 只要有 staff 或 pay 就成立，所以不能拿它当菜单开关——
// 只有 pay 的主管会看到「员工管理」，点进去被后端 403，白跑一趟。
function navTree() {
  const mgr = isManager(), any = (...ids) => ids.some((id) => can(id));
  return [
    ["home", "首页", "home"],
    ["styles", "款式管理", "styles"],
    ...(can("cut") ? [["m-cut", "裁床管理", "cutting", [
      ["cutorders", "裁床单列表"], ...(any("cut.create", "cut.edit", "cut.print", "pay", "staff") ? [["cutstat", "裁床单统计"]] : [])
    ]]] : [["cutorders", "裁床管理", "cutting"]]),
    ["m-prod", "生产管理", "efficiency", [
      ["prodcut", "裁床查看"], ["prodstyle", "款式查看"],
      ...(any("prod.qty", "prod.bundle", "pay", "staff") ? [["yield", "产量统计"]] : [])
    ]],
    ...(can("pay") ? [["m-pay", "薪资管理", "payroll", [
      ["payroll", "薪资列表"], ["settlements", "结算列表"],
      ["paybed", "按裁床单查看"], ["paydetail", "计件薪资明细"]
    ]]] : []),
    ...(can("staff") ? [["m-staff", "员工管理", "employees", [
      ["admin", "员工列表"], ["roles", "岗位列表"], ["depts", "部门列表"]
    ]]] : []),
    ["m-tpl", "模板设置", "processes", [
      ["colors", "颜色管理"], ["sizes", "尺码管理"], ["flags", "配置信息"], ["processes", "工序模板"]
    ]],
    ...(can("oplog") ? [["m-log", "操作记录", "operations", [["oplog", "记录列表"]]]] : []),
    ...(mgr ? [["tickdesign", "菲票设计器", "ticket"]] : [])
  ];
}
/* 手机端没有侧边栏：工作台一个模块只给一个格子，点进去落在它的第一个二级页，
 * 这条横向切换条就是从那儿进同模块其它二级页的路。列表直接取自 navTree()，
 * 加页面只要改 navTree 一处；只在二级页本身显示，下钻页（查看裁床单这些）不显示。 */
function subnavHtml() {
  for (const it of navTree()) {
    if (!it[3] || it[3].length < 2) continue;
    if (!it[3].some(([v]) => v === route.v)) continue;
    return `<nav class="subnav">${it[3].map(([v, label]) =>
      `<button class="subnav-i${v === route.v ? " on" : ""}" onclick="go('${v}')">${esc(label)}</button>`).join("")}</nav>`;
  }
  return "";
}

// 侧边栏高亮哪一项：当前页自己是菜单项就是它，不是就顺着 SUB_VIEWS 往上找
// （「查看裁床单」高亮到「裁床单」）。不能直接用 SUB_VIEWS[route.v]——薪资管理的上级是
// 首页，那样待在薪资页时会把「首页」点亮。
function sbActive() {
  const keys = new Set();
  for (const it of navTree()) {
    if (it[3]) it[3].forEach(([v]) => keys.add(v)); else keys.add(it[0]);
  }
  let v = route.v, guard = 0;
  while (v && !keys.has(v) && guard++ < 6) v = SUB_VIEWS[v];
  return v || route.v;
}
// 展开状态：手动点过的以 sbOpen 为准，没点过的默认展开"当前页所在的那一组"
let sbOpen = {};
function sbKids(key) {
  for (const it of navTree()) if (it[0] === key) return it[3] || [];
  return [];
}
const sbHasActive = (kids, active) => kids.some(([v]) => v === active);
const sbIsOpen = (key, kids, active) => sbOpen[key] !== undefined ? sbOpen[key] : sbHasActive(kids, active);

function sidebarHtml() {
  const active = sbActive();
  const leaf = (v, label, ic) => `<button class="dsb-item${active === v ? " on" : ""}" onclick="go('${v}')">
    <span class="dsb-ic">${icon(ic)}</span><span>${esc(label)}</span></button>`;
  const branch = (key, label, ic, kids) => {
    const open = sbIsOpen(key, kids, active);
    return `<button class="dsb-item dsb-par${open ? " open" : ""}${sbHasActive(kids, active) ? " has-on" : ""}"
      onclick="A.sbToggle('${key}')" aria-expanded="${open}">
      <span class="dsb-ic">${icon(ic)}</span><span>${esc(label)}</span><span class="dsb-chev">›</span></button>
      ${open ? `<div class="dsb-sub">${kids.map(([v, t]) =>
        `<button class="dsb-item dsb-kid${active === v ? " on" : ""}" onclick="go('${v}')">${esc(t)}</button>`).join("")}</div>` : ""}`;
  };
  return `<nav class="dsidebar">
    <div class="dsb-brand"><div class="dsb-logo">${APP_LOGO}</div><div class="dsb-name">${esc(APP_NAME)}</div></div>
    <div class="dsb-nav">${navTree().map((it) =>
      it[3] ? branch(it[0], it[1], it[2], it[3]) : leaf(it[0], it[1], it[2])).join("")}</div>
  </nav>`;
}
Object.assign(A, {
  toggleUserMenu() { userMenuOpen = !userMenuOpen; notifPanelOpen = false; render(); },
  sbToggle(key) {
    const active = sbActive(), kids = sbKids(key);
    sbOpen[key] = !sbIsOpen(key, kids, active);
    render();
  }
});
// 桌面端顶部右上角铃铛按钮(放在居中的 .navbar-in 里，跟标题同一行)
function deskBellBtnHtml() {
  const m = me();
  return `<button class="dbell" onclick="A.toggleNotifPanel()" aria-label="通知" aria-expanded="${notifPanelOpen}">${icon("bell")}${badgeHtml("dbell-dot")}</button>
    <button class="dh-user" onclick="A.toggleUserMenu()" aria-haspopup="menu" aria-expanded="${userMenuOpen}">
      <span class="avatar sm">${esc(shortName(m.name))}</span>
      <span class="dh-uname">${esc(m.name)}</span>
      <span class="dh-chev${userMenuOpen ? " up" : ""}">${icon("chevron")}</span>
    </button>
    ${userMenuOpen ? `<div class="dh-back" onclick="A.toggleUserMenu()"></div>
      <div class="dh-menu" role="menu">
        <button role="menuitem" onclick="A.toggleUserMenu();go('mine')">个人中心</button>
        ${isStandalone() ? "" : `<button role="menuitem" onclick="A.toggleUserMenu();A.install()">安装到电脑</button>`}
        <button role="menuitem" class="danger" onclick="A.toggleUserMenu();A.logout()">退出登录</button>
      </div>` : ""}`;
}
// 通知面板必须挂在 <header class="navbar">（position:sticky 且不限宽）下面，不能挂在居中/限宽的
// .navbar-in 或铃铛按钮下面，否则宽屏下面板位置会跟着居中容器宽度走，对不齐或被裁切。
function deskNotifOverlayHtml() {
  if (!notifPanelOpen) return "";
  const list = state.notif.list;
  return `<div class="dbell-back" onclick="A.toggleNotifPanel()"></div>
    <div class="dbell-panel" role="dialog" aria-label="通知">
      <div class="dbell-panel-head"><span>通知</span><span class="dbell-acts">
        ${(list || []).some(x => !x.read) ? `<button type="button" class="link-btn" onclick="event.stopPropagation();A.markAllNotifRead()">全部已读</button>` : ""}
        ${(list || []).some(x => x.read) ? `<button type="button" class="link-btn" onclick="event.stopPropagation();A.clearReadNotifs()">清空已读</button>` : ""}
      </span></div>
      <div class="dbell-panel-list">${list === null ? skeletonHtml(3, false) : list.length ? list.map(x => notifItemHtml(x, { desk: true, del: true })).join("")
        : emptyHtml("没有新通知", "inbox")}</div>
      <button type="button" class="dbell-foot" onclick="go('notifs')">查看全部通知</button>
    </div>`;
}
/* 页面分成几块（侧边栏 / 标题栏 / 底栏 / 正文），每块记住上次的 HTML：没变就留着原来的节点。
 * 以前每次换页整页拆掉重建两遍，图片重新解码、侧边栏滚动位置归零，看着就是「闪一下」。 */
let shellParts = {};
// 重画正文时，正在打字的那个框不能换掉：换了焦点和光标就没了，拼到一半的拼音也会断。
// 做法是留着从正文到输入框这条线上的节点，只把两边的兄弟节点换成新的。对不上就返回 false，照旧整块换
const typeKey = (el) => el.id || el.getAttribute("onchange") || el.getAttribute("oninput");
let mainKey = "";
function graftMain(oldMain, newMain) {
  const inp = document.activeElement;
  if (typing.committing || !oldMain.contains(inp) || !inp.matches("textarea,input:not([type=checkbox],[type=radio],[type=file],[type=date])")) return false;
  const key = typeKey(inp);
  const same = key ? [...newMain.querySelectorAll(inp.tagName)].filter((x) => typeKey(x) === key) : [];
  if (same.length !== 1) return false;
  const line = (el, top) => { const r = []; for (; el !== top; el = el.parentNode) r.unshift(el); return [top].concat(r); };
  const a = line(inp, oldMain), b = line(same[0], newMain);
  if (a.length !== b.length || a.some((x, i) => x.tagName !== b[i].tagName)) return false;
  if (typing.dirty !== inp && inp.value !== same[0].value) inp.value = same[0].value;
  for (let i = 0; i < a.length - 1; i++) {
    [...a[i].attributes].forEach((x) => { if (!b[i].hasAttribute(x.name)) a[i].removeAttribute(x.name); });
    [...b[i].attributes].forEach((x) => a[i].setAttribute(x.name, x.value));
    const kids = [...b[i].childNodes], at = kids.indexOf(b[i + 1]);
    [...a[i].childNodes].forEach((x) => { if (x !== a[i + 1]) x.remove(); });
    a[i + 1].before(...kids.slice(0, at)); a[i + 1].after(...kids.slice(at + 1));
  }
  return true;
}
function patchApp(app, parts) {
  const next = {};
  const samePage = mainKey === route.v + "/" + route.id;
  mainKey = route.v + "/" + route.id;
  let grafted = false;
  parts.filter(([, html]) => html).forEach(([key, html, force]) => {
    const old = shellParts[key];
    if (old && !force && old.html === html && old.el.parentNode === app) { next[key] = old; return; }
    const t = document.createElement("template");
    t.innerHTML = html.trim();
    grafted = key === "main" && samePage && !!old && old.el.parentNode === app && graftMain(old.el, t.content.firstElementChild);
    next[key] = { html, el: grafted ? old.el : t.content.firstElementChild };
  });
  const els = Object.values(next).map((p) => p.el);
  [...app.childNodes].forEach((n) => { if (els.indexOf(n) < 0) n.remove(); });
  els.forEach((el, i) => { if (app.childNodes[i] !== el) app.insertBefore(el, app.childNodes[i] || null); });
  const fresh = grafted || !shellParts.main || shellParts.main.el !== next.main.el;
  shellParts = next;
  return fresh ? next.main.el : null;
}
/* 换页动画：go() 设好方向（fwd 往下钻 / back 返回 / fade 平级），第一次渲染就开始播。
 * 数据回来后正文会再换一次，新节点从已经播到的地方接着播，不会断在半截或重播一遍。 */
let pageAnim = null;
function playPageAnim(main) {
  if (pageAnim && pageAnim.t && performance.now() - pageAnim.t > 180) pageAnim = null;   // 180 = CSS 里 pageIn 的时长
  if (!pageAnim) return;
  if (!pageAnim.t) pageAnim.t = performance.now();
  const past = performance.now() - pageAnim.t;
  main.classList.add("enter", "enter-" + pageAnim.dir);
  main.style.animationDelay = -past + "ms";
}

// opt.keep：正文跟上次一模一样就不动它（换页后数据没变时用，正在点的按钮、正在填的框都不受影响）。
// 别的地方调 render() 一律重画正文：有些操作失败后要靠重画把勾选框之类的恢复原样
function render(opt) {
  const app = $("app");
  if (showWelcome) { app.innerHTML = vWelcome(); return; }
  if (!me() && state.token && bootError) {
    app.innerHTML = `<div class="login-page"><div class="login-inner"><div class="login-brand">
      <div class="login-logo">${APP_LOGO}</div><h1 class="login-title">${esc(APP_NAME)}</h1></div>
      ${emptyHtml(bootError + "，请检查网络", "refresh", `<button class="btn" onclick="location.reload()">重新连接</button>`)}</div></div>`;
    return;
  }
  if (!me()) { app.innerHTML = vLogin(); return; }
  const meta = pageMeta();
  const views = {
    home: vHome, scan: vScan, scanproxy: vScanProxy, processes: vProcesses, styles: vStyles, styleprocs: vStyleProcs,
    prodcut: vProdCut, prodstyle: vProdStyle,
    payroll: vPayroll, settlements: vSettlements, admin: vAdmin, mine: vMine,
    roles: vRoles, roleauth: vRoleAuth, depts: vDepts,
    colors: vColors, sizes: vSizes, flags: vFlags, oplog: vOplog,
    paybed: vPayBed, paydetail: vPayDetail, payflow: vPayFlow, cutstat: vCutStat, yield: vYield, tickdesign: vTickDesign,
    notifs: vNotifs, cutorders: vCutOrders, cutform: vCutForm, cutview: vCutView, cutprogress: vCutProgress, cutprint: vCutPrint,
    bundleprogress: vBundleProgress, procprogress: vProcProgress
  };
  let body = (views[route.v] || vHome)();
  // 没拉到数据的页面别一直停在骨架屏上，说清楚原因、给个重试
  if (loadErr && body.indexOf('class="sk-row"') >= 0) {
    body = emptyHtml(loadErr, "refresh", `<button class="btn" onclick="go(route.v,route.id)">重试</button>`);
  }
  const wasSk = !!shellParts.main && shellParts.main.html.indexOf('class="sk-row"') >= 0;
  const main = patchApp(app, [
    ["side", sidebarHtml()],
    ["brand", route.v === "home" ? `<div class="home-brand"><div class="co">${esc(COMPANY_NAME)}</div><div class="app">${esc(APP_NAME)}</div></div>` : ""],
    ["crumb", `<nav class="dbreadcrumb">${meta.chain.map((c) =>
      (c.v ? `<button class="dbc-link" onclick="go('${c.v}')">${esc(c.label)}</button>`
        : `<span class="dbc-group">${esc(c.label)}</span>`) + `<span class="dbc-sep">\u203a</span>`).join("")
      }<span class="dbc-current">${esc(meta.title)}</span></nav>`],   // 首页也要有这一行，不然进出首页标题栏会上下跳
    ["nav", `<header class="navbar"><div class="navbar-in">
      <div class="nav-slot mobile-only">${meta.left || ""}</div>
      <h1 class="nav-title">${esc(meta.title)}</h1>
      <div class="nav-slot right">${deskBellBtnHtml()}</div>
    </div>${deskNotifOverlayHtml()}</header>`],
    ["tabs", tabbarHtml()],
    ["main", `<main class="page" data-view="${route.v}">${subnavHtml()}${body}</main>`, !(opt && opt.keep)]
  ]);
  if (!main) { syncOverlayHistory(); return; }   // 正文原封没动，下面这些贴标签的活上次已经干过了
  if (wasSk && !(pageAnim && performance.now() - pageAnim.t < 180) && body.indexOf('class="sk-row"') < 0) pageAnim = { dir: "fade", t: 0 };   // 骨架屏换成真内容时淡入
  playPageAnim(main);
  // 二级页切换条横着滚：选中的那个滚进来，不然点了后面几个，条又弹回最左边
  const on = main.querySelector(".subnav-i.on");
  if (on) on.parentNode.scrollLeft = on.offsetLeft - (on.parentNode.clientWidth - on.offsetWidth) / 2;
  labelTableCells();
  foldFilters();
  syncOverlayHistory();
}

/* 手机端筛选条默认收起来：三四个下拉竖着排能占掉一屏，真正要筛的人才点开。
 * 跟 labelTableCells 一样放在这里统一做，各页模板不用改。 */
function foldFilters() {
  if (window.matchMedia("(min-width:1024px)").matches) return;
  document.querySelectorAll("main .filters").forEach((f) => {
    if (f.children.length < 3 || f.previousElementSibling) return;
    const open = !!state.filterOpen;
    f.classList.toggle("folded", !open);
    const btn = document.createElement("button");
    btn.className = "filter-toggle" + (open ? " on" : "");
    btn.type = "button";
    btn.textContent = open ? "收起筛选" : "筛选";
    btn.onclick = () => { state.filterOpen = !state.filterOpen; render(); };
    f.parentNode.insertBefore(btn, f);
  });
}

/* 手机端表格改成「一行一卡」（排版是 CSS 干的）：列名从 thead 里取，按下标贴到每个 td 上当标签。
 * 放在这里统一做，各页的表格模板一行都不用改，以后新加的表也自动有。 */
function labelTableCells() {
  // 数字列靠右，表头也跟着靠右，两条右边线才对得齐（样式在 .pay-tbl .num / .cut-tbl .num）
  document.querySelectorAll("main .tbl").forEach((t) => {
    const ths = t.querySelectorAll("thead th"), row = t.querySelector("tbody tr");
    if (row && row.children.length === ths.length) ths.forEach((th, i) => th.classList.toggle("num", row.children[i].classList.contains("num")));
  });
  if (window.matchMedia("(min-width:1024px)").matches) return;
  document.querySelectorAll("main .tbl").forEach((t) => {
    const heads = [...t.querySelectorAll("thead th")].map((th) => th.textContent.trim());
    if (!heads.length) return;
    // 表可以自己点名手机卡片上要显示哪几列（data-card-cols="款名,工序,…"）。
    // 不点名就按老规矩取前 5 个有值的列
    const want = (t.getAttribute("data-card-cols") || "").split(",").map(x => x.trim()).filter(Boolean);
    // 客户名动辄十几个字，摆进两列卡片里只剩一串省略号，手机上一律不显示（电脑端表格照旧有）
    const SKIP = { "客户": 1, "客户名称": 1 };
    // 卡片标题优先挑这几列（车间里认的就是款号/姓名），挑不到再退回第一个有内容的格子
    const pref = ["款号", "款式编号", "款名", "款式名称", "姓名", "员工", "模板名称", "名称", "结算日期"];
    let titleIdx = -1;
    for (const k of pref) { const i = heads.indexOf(k); if (i >= 0) { titleIdx = i; break; } }
    t.querySelectorAll("tbody tr").forEach((tr) => {
      const cells = [...tr.children];
      // 有款图的表：卡片排版要给缩略图留出左边那一列（CSS 靠这个类区分，不用 :has()）
      if (tr.querySelector(".co-thumb")) tr.classList.add("has-thumb");
      let ti = titleIdx;
      if (ti < 0 || !(cells[ti] || {}).textContent || cells[ti].textContent.trim() === "—") {
        ti = cells.findIndex((td, i) => heads[i] && heads[i] !== "序号" && heads[i] !== "类型"
          && !td.classList.contains("co-thumb") && !td.classList.contains("pay-ops")
          && td.textContent.trim() && td.textContent.trim() !== "—");
      }
      let shown = 0, col = 0, hi = 0;
      cells.forEach((td, i) => {
        // 按列数对表头：前面有跨列的格子时，第几个格子 ≠ 第几列（产量统计展开的工序行就跨了两列）
        const l = (heads[hi] || "").replace("(元)", "");   // 值自带 ¥，窄屏省下这几个字给金额
        const full = heads[hi] || "";
        hi += td.colSpan || 1;
        td.setAttribute("data-l", l);
        if (td.classList.contains("pay-ops") || td.classList.contains("co-thumb")) return;
        if (i === ti) { td.classList.add("td-title"); return; }
        const txt = td.textContent.trim();
        // 没有文字不等于没内容：开关、勾选框这类纯控件的格子藏起来就点不到了（配置信息那一页的开关）
        const ctl = td.querySelector("button,input,select,a");
        // 没列名的控件（勾选框、展开箭头）摆到标题那行最右边，不占键值的位置
        if (!l && ctl) { td.classList.add("td-ctl"); return; }
        if ((!txt && !ctl) || txt === "—" || l === "序号") { td.classList.add("td-off"); return; }
        if (SKIP[l] || (want.length && want.indexOf(full) < 0)) { td.classList.add("td-off"); return; }
        // 手机上一张卡最多 5 项，再多就没人看了
        if (++shown > 5) { td.classList.add("td-off"); return; }
        // 整段话和"几月几日几点"这类长值半行放不下，让它们独占一整行
        if (td.classList.contains("op-what") || td.classList.contains("flag-desc") || /(时间|日期)$/.test(l)) {
          td.classList.add("td-wide"); col += col % 2; return;   // 独占一行后，下一格从左列重新排
        }
        // 其余的两列排，落在右边那列的靠右对齐，取值才会在卡片右边界上排成一条线
        if (++col % 2 === 0) td.classList.add("td-r");
      });
    });
  });
}
