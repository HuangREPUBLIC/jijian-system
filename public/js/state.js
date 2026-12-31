"use strict";
// 全局状态：state 存页面数据，route 是当前页面；A 是所有 onclick 处理函数的汇总（各功能文件用 Object.assign(A, {…}) 往里加）。
// 计件跟踪前端（无构建的原生 JS PWA）：state 存数据，go(view,id) 切页，A.* 是 onclick 处理，v* 函数返回 HTML。
// 权限由服务端校验，这里只管隐藏入口；token 存 localStorage，只有 401 或主动退出才清掉。
// 代码按功能拆在 public/js/ 下，加载顺序见 index.html；想改某个页面，看 docs/前端结构.md。

// 所有 onclick="A.xxx()" 调用的处理函数都挂在这个对象上，各功能文件各加各的
const A = {};

const TOKEN_KEY = "jj_token";

// 退出登录时整个换成新的一份，上一个账号的任何数据都不会留给下一个人
const freshState = () => ({
  token: localStorage.getItem(TOKEN_KEY) || null,
  me: null,
  users: null, roles: null,
  processes: null, styles: null,
  dailyWage: 100,
  tplList: null, tplEditing: null,   // 工序模板（整套工序清单）
  styleOptions: null, styleKw: "", stPage: 1,   // 尺码/颜色/客户选项池（模板设置的颜色/尺码页也读它）
  flags: null,                       // 配置信息里的两个开关
  pool: { kw: "", page: 1 },         // 颜色/尺码页的搜索与页码
  // 裁床单列表 / 裁床查看 / 款式查看 三页共用：range 是概览卡的今日/昨日/本月，from/to 是裁床日期区间
  // 裁床单列表用 styleKw/docKw/customerKw + page；生产管理那两页用 kw + from/to，各记各的
  filterOpen: false,   // 手机端筛选条是不是展开着
  co: { range: "today", ovFrom: "", ovTo: "", kw: "", from: "", to: "", shipFrom: "", shipTo: "",
    overview: null, list: null, byStyle: null, sumQty: 0, sumDone: 0,
    styleKw: "", docKw: "", customerKw: "", page: 1, total: 0, prodPage: 1, prodTotal: 0 },
  // 裁床编菲表单（见 cut_form.js）；cfSeed 是「复制裁床单」带过去的那张单的详情
  cf: null, cfSeed: null,
  cv: null, cvTab: "grid",   // 查看裁床单：{ order, bundles, processes, summary, grid }
  pg: null,            // 生产进度（一张裁床单）
  pgUi: { tab: "bundle", kw: "", page: 1, open: {} },
  cp: null,            // 打印菲票设置
  home: { today: 0, mgr: null, emp: null },
  // 扫菲打点：ticketInput 是手输/扫出来的扎号或菲票号，bundle/bundleOrder/bundleProcs 是查到的那一扎
  // proxy: null = 给自己打点（底部「扫菲」tab）；非 null = 协助扫菲，替 proxy 这个人打点
  scan: { records: null, eff: null, proxy: null, staff: null, logOpen: false,
    ticketInput: "", bundle: null, bundleOrder: null, bundleProcs: null, camOn: false, camMsg: "" },
  // 薪资列表：筛选是日期区间 + 员工/岗位/部门/床次/款式；month 跟着区间起点走，
  // 给结算记录、按裁床单看、计件明细几页共用。opts 是几个下拉的选项，只拉一次。
  pay: { month: monthStr(), ...payRange7(), show: false, asc: false,   // show = 显示完整姓名手机；asc = 薪资从低到高
    userId: "", role: "", deptId: "", orderId: "", styleId: "",
    list: null, totals: null, opts: null,
    picked: [],                                  // 薪资列表里勾了哪几个人，结算时只结这些
    setFrom: "", setTo: "", setRange: "30",      // 结算列表的「结算日期」区间，空区间 = 近 N 天
    mine: null, settlements: null },
  // 裁床单统计：勾选的单/款分开记，切换统计方式时不会把上一种勾的也算进去
  cs: { mode: "order", kw: "", page: 1, orders: null, orderTotal: 0, styles: null,
    pickedOrders: [], pickedStyles: [], report: null },
  // 产量统计：默认看今天；open 是展开了哪个款的工序明细
  yld: { from: todayStr(), to: todayStr(), data: null, open: "", page: 1 },
  // 两张薪资报表：按裁床单看 / 计件明细（月份跟 pay.month 共用）
  rep: { orders: null, detail: null, status: "", kw: "", page: 1, userId: "", userName: "", styleId: "",
    tab: "bed", merge: false, beds: null, flowStyle: "", flowBed: "",        // 个人薪资明细：按裁床 / 按工序，合并同一工序
    bedKw: "", styleKw: "",                      // 按裁床单查看的两个筛选框
    emp: null, empTotals: null, empKw: "" },     // 计件薪资明细：一个员工一行
  joins: null,                       // 待审核的入职申请
  // 员工列表：tab 是 on 在职 / left 离职 / join 入职审核，加搜索词 + 岗位/部门筛选 + 页码
  emp: { tab: "on", kw: "", role: "", dept: "", page: 1 },
  // 操作记录：range 是近 7 天/1 个月/3 个月的快捷选择，空串表示自定义区间
  op: { scene: "", type: "", kw: "", range: "30", from: "", to: "", page: 1, list: null, total: 0, pageSize: 50, scenes: [], types: [] },
  // 员工管理下面的岗位/部门两页；auth 是正在设置权限的那个岗位
  org: { roles: null, depts: null, auth: null, roleKw: "", rolePage: 1, deptKw: "", deptPage: 1 },
  pushOn: false,
  notif: { unread: 0, list: null, recent: null },   // list：通知页/铃铛面板；recent：首页"最近动态"
  // 尺码/颜色/客户三个选项控件各自的展开状态与搜索词。桌面端展开是下拉面板，手机端是底部弹层。
  optUI: { size: { open: false, kw: "" }, color: { open: false, kw: "" }, customer: { open: false, kw: "" },
    ticketNote: { open: false, kw: "" } },
  // 菲票设计器：list/defaultId 是存下来的模板，draft 是正在画的那份，sel 是选中的组件下标
  td: { tab: "design", list: null, defaultId: "", draft: null, sel: null },
  // 工序编辑器：款式表单里的「生产工序」段落和款式列表的「修改工序」页共用这份状态
  pe: null
});
let state = freshState();
let route = { v: "home", id: null };
let showWelcome = false;        // 打开 App 时短暂展示的欢迎界面（logo/公司名称/计件跟踪）
let modalState = null;
let deferredInstall = null;     // 安卓/桌面 Chrome 的原生安装事件
let notifPanelOpen = false;     // 桌面端顶部铃铛下拉面板是否展开
let userMenuOpen = false;       // 桌面端右上角头像下拉菜单（个人中心 / 退出登录）
let styleForm = null;           // 款式表单

const isMobileDevice = () => /iPhone|iPad|iPod|Android|Mobile|HarmonyOS/i.test(navigator.userAgent || "")
  || (navigator.maxTouchPoints > 1 && window.matchMedia && window.matchMedia("(pointer:coarse)").matches);
const isStandalone = () => (window.matchMedia && window.matchMedia("(display-mode: standalone)").matches)
  || window.navigator.standalone === true;

let bootTarget = null;   // 没登录时从深链接 / 推送进来的目标页，登录后直接去
let bootError = "";      // 启动时连不上服务器（不是登录失效），显示重试页而不是把人踢回登录
