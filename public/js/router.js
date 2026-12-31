"use strict";
// 路由与返回键：每页记一条历史，浮层（弹窗/大图/表单）多垫一条，返回键先关浮层；go() 切页。

/* ---- 页面渲染 ---- */
// 菜单页（工作台格子能直接点到的那些，含同模块的二级页）一律返回首页；
// 只有下钻页（查看裁床单、设置权限这类）才返回它上面那一页
const SUB_VIEWS = { processes: "home", styles: "home", styleprocs: "styles", scanproxy: "home",
  payroll: "home", settlements: "home", paybed: "home", paydetail: "home", payflow: "paydetail", notifs: "mine",
  cutstat: "home", yield: "home", prodcut: "home", prodstyle: "home",
  admin: "home", roles: "home", depts: "home", roleauth: "roles",
  colors: "home", sizes: "home", flags: "home", oplog: "home", tickdesign: "home",
  cutorders: "home", cutform: "styles", cutview: "cutorders", cutprint: "cutorders",
  cutprogress: "prodcut", bundleprogress: "cutprogress", procprogress: "cutprogress" };
const VIEW_SET = { home: 1, scan: 1, scanproxy: 1, mine: 1, admin: 1, processes: 1, styles: 1, styleprocs: 1,
  prodcut: 1, prodstyle: 1, tickdesign: 1, payroll: 1, settlements: 1, paybed: 1, paydetail: 1, payflow: 1, notifs: 1, cutstat: 1, yield: 1, roles: 1, depts: 1, roleauth: 1, colors: 1, sizes: 1, flags: 1, oplog: 1, cutorders: 1, cutform: 1, cutview: 1, cutprint: 1,
  cutprogress: 1, bundleprogress: 1, procprogress: 1 };
// 这几个页面离了 id 没东西可看，URL 里缺 id 时退回上级
const NEEDS_ID = { roleauth: 1, styleprocs: 1, cutform: 1, cutview: 1, cutprint: 1, cutprogress: 1, bundleprogress: 1, procprogress: 1 };

// history.back() 是异步的，紧跟着的历史操作要排到它完成之后，H.exec 负责排队
const H = {
  pending: 0, queue: [],
  exec(fn) { if (H.pending) H.queue.push(fn); else fn(); },
  back() {
    H.pending++; history.back();
    clearTimeout(H._t);
    H._t = setTimeout(() => { if (H.pending) { H.pending = 0; const q = H.queue; H.queue = []; q.forEach(f => f()); } }, 1000);
  }
};
const routeUrl = (v, id) => v === "home" ? "/" : "/" + v + (id ? "/" + encodeURIComponent(id) : "");
function parseLocation() {
  const parts = location.pathname.replace(/^\/+|\/+$/g, "").split("/");
  let id = null;
  try { id = parts[1] ? decodeURIComponent(parts[1]) : null; } catch (e) { }
  const v = parts[0] || "home";
  if (!VIEW_SET[v]) return { v: "home", id: null };
  if (NEEDS_ID[v] && !id) return { v: SUB_VIEWS[v] || "home", id: null };
  return { v, id };
}
const overlayOpen = () => !!(lightbox || modalState || styleForm || state.tplEditing);
function syncOverlayHistory() {
  if (!history.pushState) return;
  H.exec(() => {
    const st = history.state || {};
    if (overlayOpen() && !st.overlay) history.pushState(Object.assign({}, st, { overlay: 1 }), "");
    else if (!overlayOpen() && st.overlay) H.back();
  });
}
// 表单"改没改过"：打开时拍一张快照，按返回时对比，改过才问要不要放弃
function formSnap() {
  const pe = state.pe || {};
  return JSON.stringify([styleForm && [styleForm.name, styleForm.code, styleForm.customer, styleForm.size, styleForm.color],
    state.tplEditing && state.tplEditing.name, pe.mode, pe.items, (photoDraft.style || []).map(p => p.key)]);
}
function formDirty() {
  syncPeForms();
  return !!formSnap.base && formSnap() !== formSnap.base;
}

function syncPeForms() { A.syncStyleForm(); A.syncTplName(); A.peSyncNames(); }

// 返回键落到这里：先关最上面那层浮层；表单改过的先问一句
function closeTopOverlay(fromBack) {
  if (lightbox) { lightbox = null; renderLightbox(); return true; }
  if (modalState) { modalState = null; renderModal(); return true; }
  if (styleForm || state.tplEditing) {
    const leave = () => { if (styleForm) A.cancelStyle(); else A.tplCancel(); };
    if (fromBack && formDirty()) {
      modal({ title: "放弃这次修改？", body: "填了的内容还没保存，离开就没了。", danger: true,
        okText: "放弃", cancelText: "继续编辑", onOk: () => { setTimeout(leave, 0); return true; } });
    } else leave();
    return true;
  }
  return false;
}
window.addEventListener("popstate", (e) => {
  if (H.pending) {
    H.pending--;
    if (!H.pending) { const q = H.queue; H.queue = []; q.forEach(f => f()); }
    return;
  }
  // 浮层那条记录已经被系统弹掉了。关掉最上面一层；还剩别的浮层的话 syncOverlayHistory 会再垫回一条
  if (overlayOpen()) { closeTopOverlay(true); syncOverlayHistory(); return; }
  if (!me()) return;
  const st = e.state && e.state.v ? e.state : parseLocation();
  go(st.v, st.id, { fromPop: true, y: st.y, noAnim: e.hasUAVisualTransition });
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    if (lightbox || modalState) { closeTopOverlay(false); e.preventDefault(); }
    else if (userMenuOpen) A.toggleUserMenu();
    else if (notifPanelOpen) A.toggleNotifPanel();
    return;
  }
  if (lightbox && (e.key === "ArrowLeft" || e.key === "ArrowRight")) { A.lbStep(e.key === "ArrowLeft" ? -1 : 1); e.preventDefault(); }
  // 菲票设计器：选中组件后按 Delete 删掉。焦点在输入框里时不接管，否则删不了字
  if ((e.key === "Delete" || e.key === "Backspace") && route.v === "tickdesign" && state.td.sel !== null
    && !modalState && !/^(INPUT|TEXTAREA|SELECT)$/.test((document.activeElement || {}).tagName || "")) {
    A.tdRm(); e.preventDefault();
  }
});

// 离了 id 就换内容的页：换到另一张单 / 另一扎时先清掉上一份，不然会先看到别人的数据再跳成自己的
const DETAIL_CLEAR = {
  cutview() { state.cv = null; }, cutprogress() { state.pg = null; }, bundleprogress() { state.bp = null; },
  procprogress() { state.pr = null; }, cutprint() { state.cp = null; }, payflow() { state.rep.detail = null; }
};
const detailId = {};     // 每个详情页上次看的是哪个 id
let navSeq = 0;          // 每次换页 +1，晚回来的旧请求靠它认出自己已经过期
let loadErr = "";        // 当前页数据没拉到的原因，render() 用它把骨架屏换成「重试」
// 目标页在当前页下面 = 往里走，在上面 = 返回，其它（同级、底部 tab 之间）只淡入
function navDir(from, to) {
  const under = (v, top) => { for (let i = 0; v && i < 6; i++) { v = SUB_VIEWS[v]; if (v === top) return true; } return false; };
  return under(to, from) ? "fwd" : under(from, to) ? "back" : "fade";
}

function go(v, id, opt) {
  const o = opt || {};
  if (!VIEW_SET[v]) { v = "home"; id = null; }
  // 只读账号就算拿到深链接也进不了编菲表单（后端也会拒，这里只是不让人白填一遍）
  if (v === "cutform" && me() && !can("cut.create")) { v = "styles"; id = null; }
  id = id || null;
  // 筛选框里打了字还没提交就换页：先让它在原来那页提交完。等换页拆节点时才触发，会画到一半又画一遍然后报错
  if (document.activeElement) document.activeElement.blur();
  const same = route.v === v && route.id === id, y = window.scrollY;
  if (state.scan.camOn && v !== "scan" && v !== "scanproxy") A.stopCamera();
  if (v !== "processes") { state.tplEditing = null; }
  if (v !== "styles") { styleForm = null; clearPhotoDraft(); }
  if (!same) Object.keys(state.optUI).forEach(k => { state.optUI[k] = { open: false, kw: "" }; });
  if (DETAIL_CLEAR[v]) { if (detailId[v] !== id) DETAIL_CLEAR[v](); detailId[v] = id; }
  notifPanelOpen = false; userMenuOpen = false;
  pageAnim = same || o.noAnim ? null : { dir: navDir(route.v, v), t: 0 };
  route = { v, id };
  const seq = ++navSeq;
  loadErr = "";
  lightbox = null; renderLightbox();
  modalState = null; renderModal();
  if (!o.fromPop && history.pushState) {
    const url = routeUrl(v, id);
    H.exec(() => {
      const cur = history.state || {}, depth = cur.depth || 0;
      if (same || o.replace) history.replaceState({ v, id, depth }, "", url);
      else {
        history.replaceState(Object.assign({}, cur, { y }), "");      // 记下离开时滚到哪了，回来时恢复
        history.pushState({ v, id, depth: depth + 1 }, "", url);
      }
    });
  }
  render();
  // 返回时手上有上次的数据就直接回到原来的位置，不用先跳到顶再跳回来
  window.scrollTo(0, o.y || 0);
  const at = window.scrollY;
  loadView(v).then(() => {
    if (seq !== navSeq) return;                                    // 人已经去别的页了
    render({ keep: true });
    if (o.y && window.scrollY === at && at !== o.y) window.scrollTo(0, o.y);   // 刚才内容不够高没滚到位，且人没自己滚过
  }).catch(e => {
    if (seq !== navSeq) return;
    // 出错也要重绘一次：loadView 里出错时已经把对应数据清空了，别让页面继续显示上一次的旧内容
    loadErr = (e && e.error) || "加载失败";
    render(); toast(loadErr);
  });
}

/* ---- 按钮动作（onclick 里的 A.xxx） ---- */
Object.assign(A, {
  // 左上角"‹ 返回"：历史里有上一页就真的后退（跟手机返回键同一条路，滚动位置也能恢复），
  // 是直接打开的深链接（没有上一页）就去逻辑上的上级页
  navBack(parent) {
    // 菜单页的「‹ 工作台」就是回工作台，不能走 history.back()——
    // 从「薪资列表」点进「按裁床单查看」再按它，back 会退回薪资列表，不是工作台
    if (parent === "home") return go("home");
    const st = history.state || {};
    if ((st.depth || 0) > 0 && !H.pending) history.back();
    else go(parent, null, { replace: true });
  },
});
