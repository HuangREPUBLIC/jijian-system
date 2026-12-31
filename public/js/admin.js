"use strict";
// 管理：员工列表、入职审核、改岗位、重置密码、增删员工。

/* ---- 进页面前拉数据 ---- */
LOADERS.admin = async () => {
  // 从「申请加入」的通知点进来（/admin/join）：落到入职审核，用过就清掉，不然切不回别的 tab
  if (route.id === "join") {
    state.emp.tab = "join"; route.id = null;
    H.exec(() => history.replaceState(Object.assign({}, history.state, { id: null }), "", "/admin"));
  }
  const [u, r, d, j] = await Promise.all([
    api("GET", "/users" + (state.emp.tab === "left" ? "?status=left" : "")), api("GET", "/roles"),
    api("GET", "/depts").catch(() => ({ depts: [] })),  // 没有部门权限就不显示部门，不挡住员工列表
    api("GET", "/join-requests")
  ]);
  state.users = u.users || []; state.roles = r.roles || []; state.org.depts = d.depts || [];
  state.joins = j.list || [];
};
// 部门下拉的选项，第一项是「不分部门」
const deptOptions = () => [["", "不分部门"]].concat(deptTree().map(d => [d.id, "　".repeat(d.level) + d.name]));

/* ---- 页面渲染 ---- */
/* ---------- 管理（员工账号 + 新增员工，仅管理员/主管可见） ---------- */
// 岗位下拉 = 本系统岗位；历史账号挂的是已废弃的岗位键时，用服务端给的中文名补一项，免得选不中
// 管理员岗位只有管理员能给（后端也拦）
const roleChoices = () => (state.roles || []).filter((r) => r.k !== "admin" || me().role === "admin").map((r) => [r.k, r.label]);
function roleOptionsFor(u) {
  const opts = roleChoices();
  if (u.role && !opts.some(([k]) => k === u.role)) {
    opts.push([u.role, u.roleLabel && u.roleLabel !== u.role ? u.roleLabel : u.role + "（未知岗位）"]);
  }
  return opts;
}

function vAdmin() {
  if (!isManager()) return `<div class="card"><div class="empty">仅管理员或主管可访问</div></div>`;
  if (state.users === null) return skeletonHtml(5);
  const ed = can("staff.edit");
  const f = state.emp;                       // 搜索词 + 岗位/部门筛选 + 页码
  const kw = f.kw.trim();
  const roles = state.roles || [], depts = state.org.depts || [];
  // 姓名、手机号都能搜（手机号搜尾号最常用），姓名完全相同的排最前；岗位/部门是另外两道筛
  let list = rankFilter(state.users, kw, u => [u.name, u.phone, u.roleLabel]);
  if (f.role) list = list.filter(u => u.role === f.role);
  if (f.dept) list = list.filter(u => (u.deptId || "") === f.dept);
  const pg = pageSlice(list, f.page);
  const filtering = !!(kw || f.role || f.dept);

  const left = f.tab === "left", joins = state.joins || [];
  const tabs = `<section class="group"><div class="seg">${[["on", "在职员工"], ["left", "离职员工"],
    ["join", "入职审核" + (joins.length ? `（${joins.length}）` : "")]].map(([k, t]) =>
    `<button class="${f.tab === k ? "on" : ""}" onclick="A.setEmpTab('${k}')">${t}</button>`).join("")}</div></section>`;
  if (f.tab === "join") return tabs + `<section class="group"><div class="card">${joins.length ? joins.map(j => `<div class="emp-item">
      <span class="avatar mini">${esc(shortName(j.name))}</span>
      <div class="emp-main">
        <div class="emp-name">${esc(j.name)}</div>
        <div class="emp-phone num">${esc(j.phone)} · ${fmtNotifTime(j.createdAt)}申请</div>
      </div>
      ${ed ? `<div class="emp-acts">
        <button class="act-btn" onclick="A.approveJoin('${j.id}')">通过</button>
        <button class="act-btn danger" onclick="A.rejectJoin('${j.id}')">拒绝</button></div>` : ""}
    </div>`).join("") : emptyHtml("没有待审核的申请", "employees")}</div></section>`;
  const filt = `<section class="group"><div class="card"><div class="filters">
    <label class="field"><span>姓名</span><input class="in" id="emp-kw" type="search" value="${esc(f.kw)}" placeholder="姓名 / 手机号" autocomplete="off" oninput="A.setEmpKw(this.value)"></label>
    <label class="field"><span>岗位</span>${selectHtml("emp-role", [["", "全部岗位"]].concat(roles.map(r => [r.k, r.label])), f.role, "A.setEmpFilter('role',this.value)")}</label>
    <label class="field"><span>部门</span>${selectHtml("emp-dept", [["", "全部部门"]].concat(deptOptions().slice(1)), f.dept, "A.setEmpFilter('dept',this.value)")}</label>
    <div class="field"><span class="lab-gap">&nbsp;</span><div class="filter-acts">
      ${ed && !left ? `<button class="btn mini" onclick="A.addUser()">添加员工</button>` : ""}
      <button class="btn ghost mini" ${filtering ? "" : "disabled"} onclick="A.resetEmpFilter()">重置</button></div></div>
  </div></div></section>`;
  const size = LIST_PAGE_SIZE;
  return tabs + filt + `<section class="group"><div class="card">${pg.rows.length ? `<div class="tbl-wrap"><table class="tbl cv-tbl" data-card-cols="岗位,部门,手机号">
      <thead><tr><th class="num">序号</th><th>员工姓名</th><th>性别</th><th>岗位</th><th>部门</th><th>手机号</th><th>入职时间</th>${ed ? "<th>操作</th>" : ""}</tr></thead>
      <tbody>${pg.rows.map((u, i) => `<tr><td class="num">${(pg.page - 1) * size + i + 1}</td>
        <td><b>${hl(u.name, kw)}</b>${u.id === me().id ? ` <span class="tag idle">我</span>` : ""}</td><td>${esc(u.gender || "—")}</td><td>${esc(u.roleLabel || u.role)}</td>
        <td>${esc(u.deptName || "—")}</td><td class="num-l">${hl(u.phone, kw)}</td><td class="num-l">${esc(u.createdAt ? cnDay(u.createdAt) : "—")}</td>
        ${ed ? `<td class="pay-ops">${left ? `<button class="act-btn" onclick="A.restoreUser('${u.id}')">复职</button>`
    : `<button class="act-btn" onclick="A.editUser('${u.id}')">编辑</button> <button class="act-btn" onclick="A.resetPw('${u.id}')">重置密码</button>
           <button class="act-btn danger" onclick="A.delUser('${u.id}')">离职</button>`}</td>` : ""}</tr>`).join("")}</tbody></table></div>`
    : filtering ? emptyHtml("没有匹配的员工", "search")
      : left ? emptyHtml("还没有离职员工", "employees")
        : emptyHtml(ed ? "还没有员工，点上面「添加员工」" : "还没有员工", "employees")}</div>
    ${pagerHtml(pg.total, pg.page, pg.pages, "A.setEmpPage")}</section>`;
}

// 添加和编辑共用的几个格子
const userFields = (u) => {
  const req = `<span class="req">*</span>`;
  return `<label class="m-field"><span>姓名${req}</span><input class="in" id="us-name" autocomplete="off" value="${esc(u.name || "")}" placeholder="员工姓名"></label>
    <label class="m-field"><span>手机号${req}</span><input class="in" id="us-phone" inputmode="tel" maxlength="11" autocomplete="off" value="${esc(u.phone || "")}" placeholder="11 位，用来登录"></label>
    <label class="m-field"><span>部门${(state.org.depts || []).length ? req : ""}</span>${selectHtml("us-dept", [["", "请选择"]].concat(deptOptions().slice(1)), u.deptId || "")}</label>
    <label class="m-field"><span>岗位${req}</span>${selectHtml("us-role", roleOptionsFor(u), u.role)}</label>
    <label class="m-field"><span>性别</span>${selectHtml("us-gender", [["", "不填"], ["男", "男"], ["女", "女"]], u.gender || "")}</label>`;
};
const readUserFields = () => {
  const v = { name: val("us-name"), phone: val("us-phone"), deptId: val("us-dept") || null, role: val("us-role") || "worker", gender: val("us-gender") };
  const miss = !v.name ? "请填写姓名" : !v.phone ? "请填写手机号" : !v.deptId && (state.org.depts || []).length ? "请选择部门" : "";
  if (miss) toast(miss);
  return miss ? null : v;
};

/* ---- 按钮动作（onclick 里的 A.xxx） ---- */
Object.assign(A, {
  // 换关键词 / 换筛选都回到第 1 页，否则会停在一个新结果里不存在的页码上
  setEmpKw: debouncedSearch("_empT", "emp-kw", 300, (v) => { state.emp.kw = v; state.emp.page = 1; }),
  setEmpFilter(which, v) { state.emp[which] = v; state.emp.page = 1; render(); },
  resetEmpFilter() { state.emp = Object.assign(state.emp, { kw: "", role: "", dept: "", page: 1 }); render(); },
  approveJoin(id) {
    const j = (state.joins || []).find(x => x.id === id); if (!j) return;
    modal({
      title: `通过 ${j.name} 的申请`, okText: "通过",
      html: `<label class="m-field"><span>岗位</span>${selectHtml("jr-role", roleChoices(), "worker")}</label>
        <label class="m-field"><span>部门</span>${selectHtml("jr-dept", deptOptions(), "")}</label>`,
      onOk: () => {
        const role = val("jr-role") || "worker", deptId = val("jr-dept") || null;
        run(() => api("POST", `/join-requests/${id}/approve`, { role, deptId }), "已通过，对方可以登录了");
      }
    });
  },
  rejectJoin(id) {
    const j = (state.joins || []).find(x => x.id === id); if (!j) return;
    modal({
      title: "拒绝申请", danger: true, okText: "拒绝",
      body: `确定拒绝 ${j.name}（${j.phone}）的申请吗？对方之后还可以重新申请。`,
      onOk: () => run(() => api("DELETE", "/join-requests/" + id), "已拒绝")
    });
  },
  // 几份名单切换时都重新拉
  setEmpTab(tab) {
    if (state.emp.tab === tab) return;
    Object.assign(state.emp, { tab, page: 1 });
    state.users = null; render();
    loadView("admin").then(render).catch((e) => { render(); toast((e && e.error) || "加载失败"); });
  },
  restoreUser(id) {
    const u = (state.users || []).find((x) => x.id === id);
    modal({
      title: "员工复职", okText: "复职",
      body: `把 ${u ? u.name : "该员工"} 恢复成在职吗？恢复后他能用原来的手机号和密码登录。`,
      onOk: () => run(() => api("POST", `/users/${id}/restore`), "已复职")
    });
  },
  setEmpPage(n) { state.emp.page = Math.max(1, n); render(); window.scrollTo(0, 0); },
  editUser(id) {
    const u = (state.users || []).find(x => x.id === id); if (!u) return;
    modal({
      title: "编辑员工", okText: "保存",
      html: userFields(u),
      onOk: () => {
        const v = readUserFields(); if (!v) return false;
        run(() => api("PATCH", "/users/" + id, v), "已保存");
      }
    });
  },
  delUser(id) {
    const u = (state.users || []).find(x => x.id === id);
    modal({
      title: "员工离职", body: `确定把 ${u ? u.name : "该员工"} 设为离职吗？`, danger: true, okText: "离职",
      onOk: () => run(() => api("DELETE", "/users/" + id), "已离职")
    });
  },
  addUser() {
    modal({
      title: "添加员工", okText: "创建账号",
      html: userFields({ role: "worker" }) + `<label class="m-field"><span>密码<span class="req">*</span></span><input class="in" id="us-pass" autocomplete="off" value="123456"></label>`,
      onOk: () => {
        const v = readUserFields(); if (!v) return false;
        const password = val("us-pass");
        if (password.length < 4) { toast("密码至少 4 位"); return false; }
        run(() => api("POST", "/users", Object.assign(v, { password })), `已添加，初始密码 ${password}`);
      }
    });
  },
  resetPw(id) {
    const u = (state.users || []).find(x => x.id === id);
    modal({
      title: "重置密码", body: `把 ${u ? u.name : "该员工"} 的密码重置成下面这个，告诉本人即可登录。`,
      input: true, value: "123456", okText: "重置",
      onOk: (v) => {
        const password = String(v || "").trim() || "123456";
        run(() => api("POST", `/users/${id}/reset-password`, { password }), `已重置为 ${password}`);
      }
    });
  },
});
