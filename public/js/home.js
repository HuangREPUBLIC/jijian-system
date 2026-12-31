"use strict";
// 首页：管理员看全局概况，员工看本月预估工资。

/* ---- 进页面前拉数据 ---- */
LOADERS.home = async () => {
  const month = monthStr(), day = todayStr(), mgr = isManager();
  // 一次全发出去：串行的话弱网下每多一轮就多等一个来回
  const [scan, users, all, pay, notif, mine] = await Promise.all([
    api("GET", "/scan?date=" + day).catch(() => ({ records: [] })),
    mgr ? api("GET", "/users").catch(() => ({ users: [] })) : null,
    mgr ? api("GET", "/scan-all?sum=1&date=" + day).catch(() => ({ qty: 0 })) : null,
    mgr ? api("GET", "/payroll/summary?month=" + month).catch(() => ({ list: [] })) : null,
    mgr ? api("GET", "/notifications").catch(() => ({ list: [] })) : null,
    mgr ? null : api("GET", `/payroll/mine?month=${month}`).catch(() => null)
  ]);
  state.home.today = (scan.records || []).reduce((s, r) => s + Number(r.qty || 0), 0);
  if (mgr) {
    // 管理员看的是全局概况：在职人数/今日全员完成/本月工资总额，不是自己的计件数据(管理员不计件)
    state.home.mgr = {
      staffCount: (users.users || []).length,
      todayQty: all.qty || 0,
      monthWage: (pay.list || []).reduce((s, r) => s + Number(r.pieceWage || 0), 0)
    };
    state.notif.recent = (notif.list || []).slice(0, 5);
  } else state.home.emp = { pay: mine };   // 普通员工看自己的：本月预估工资
};

/* ---- 页面渲染 ---- */
/* ---------- 工作台 ---------- */
// 桌面端(≥1024px)工作台首屏多一排统计卡片(工具格子已挪进侧边栏)：管理员看全局数据，员工看自己的。
function homeStatsHtml() {
  const stat = (label, value, sub, ic) => `<div class="hstat">
    <span class="hstat-ic">${icon(ic)}</span>
    <div class="hstat-main"><div class="hstat-label">${esc(label)}</div>
      <div class="hstat-num num">${esc(String(value))}</div>${sub ? `<div class="hstat-sub">${esc(sub)}</div>` : ""}</div></div>`;
  if (isManager()) {
    const d = state.home.mgr;
    if (!d) return "";
    const recent = state.notif.recent || [];
    return `<section class="group home-desk-only">
      <div class="hstat-row">
        ${stat("在职员工", d.staffCount, "人", "employees")}
        ${stat("今日全员完成", num(d.todayQty), "件", "efficiency")}
        ${stat("本月计件工资", money(d.monthWage), "全厂合计", "payroll")}
      </div>
    </section>
    <section class="group home-desk-only">
      <div class="group-title">最近动态<button class="link-btn right" onclick="go('notifs')">全部</button></div>
      <div class="card">${recent.length ? recent.map(x => notifItemHtml(x)).join("") : emptyHtml("暂无动态", "inbox")}</div>
    </section>`;
  }
  const d = state.home.emp;
  if (!d) return "";
  return `<section class="group home-desk-only">
    <div class="hstat-row">
      ${stat("本月计件工资", d.pay ? money(d.pay.pieceWage) : "—", "打点件数 × 工序单价", "payroll")}
    </div>
  </section>`;
}
// 早上好 / 下午好：打开 App 第一眼先叫名字，比一个光秃秃的数字亲切
function greeting() {
  const h = cnTime().getUTCHours();
  return h < 5 ? "夜深了" : h < 11 ? "早上好" : h < 13 ? "中午好" : h < 18 ? "下午好" : "晚上好";
}

/* ---------- 工作台 ----------
 * 手机端照参考小程序的样子：顶上一条品牌色，上面一句招呼，下面压一张白卡写今天的数，
 * 再下面是「常用工具」格子。电脑端这条色带会退成普通卡片（工具都在侧边栏里）。 */
function vHome() {
  const m = me();
  // 文案照参考小程序：一句话就够，谁都看自己今天打了多少
  const n = num(state.home.today);
  return `<div class="wb-hero">
      <div class="wb-co">${esc(COMPANY_NAME)}</div>
      <div class="wb-hi">你好，${esc(m.name || "")}</div>
      <div class="wb-card">
        <div class="wb-line">今天完成 <span class="wb-n num">${n}</span> 件，开始崭新的一天吧</div>
      </div>
    </div>

    ${homeStatsHtml()}
    ${homeToolsHtml()}`;
}

// 手机端没有侧边栏，工作台这组格子就是那份菜单：直接照 navTree() 画，
// 分组和名字永远跟侧边栏一致，加页面只要改 navTree 一处。
// 工作台/扫菲/我的在底部 tab 上，不用再占格子。
// 菲票设计器是拖拽画布，手机上没法用，只在电脑端的侧边栏里给入口
const HOME_SKIP = { home: 1, scan: 1, mine: 1, tickdesign: 1 };
// 一个模块一个格子（不把二级页全摊平）：有二级的点进它的第一页，
// 那一页顶上会出现同级切换条（subnavHtml），从那儿进别的二级页。
function homeToolsHtml() {
  const tool = (v, label, ic, onclick) => `<button class="tool" onclick="${onclick || `go('${v}')`}">
    <span class="tool-t">${esc(label)}</span><span class="tool-ic">${icon(ic)}</span></button>`;
  const tiles = [];
  for (const it of navTree()) {
    if (HOME_SKIP[it[0]]) continue;
    tiles.push(it[3] ? tool(it[3][0][0], it[1], it[2]) : tool(it[0], it[1], it[2]));
  }
  // 协助扫菲：管理员/主管替计件工扫码打点，跟底部「扫菲」tab（给自己打点）是两件事
  if (can("scan.proxy")) tiles.push(tool("scanproxy", "协助扫菲", "scanlog", "A.proxyScan()"));
  return `<section class="group home-tools">
      <div class="group-title">常用工具</div>
      <div class="tools-grid">${tiles.join("")}</div>
    </section>`;
}
