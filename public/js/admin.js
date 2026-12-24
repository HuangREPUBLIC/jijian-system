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
const deptOptions = () => [["", "不分部门"]].concat((state.org.depts || []).map(d => [d.id, d.name]));

/* ---- 页面渲染 ---- */
/* ---------- 管理（员工账号 + 新增员工，仅管理员/主管可见） ---------- */
// 岗位下拉 = 本系统岗位；历史账号挂的是已废弃的岗位键时，用服务端给的中文名补一项，免得选不中
function roleOptionsFor(u) {
  const opts = (state.roles || []).map((r) => [r.k, r.label]);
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
  return `${tabs}
  ${listBarHtml({
    search: { id: "emp-kw", value: f.kw, ph: "搜姓名 / 手机号", handler: "A.setEmpKw" },
    addLabel: ed && !left ? "添加员工" : "", addFn: "A.addUser()",
    resetFn: filtering ? "A.resetEmpFilter()" : ""
  })}
  ${roles.length || depts.length ? `<section class="group"><div class="card"><div class="filters">
    ${roles.length ? `<label class="field"><span>岗位</span>${selectHtml("emp-role",
      [["", "全部岗位"]].concat(roles.map(r => [r.k, r.label])), f.role, "A.setEmpFilter('role',this.value)")}</label>` : ""}
    ${depts.length ? `<label class="field"><span>部门</span>${selectHtml("emp-dept",
      [["", "全部部门"]].concat(depts.map(d => [d.id, d.name])), f.dept, "A.setEmpFilter('dept',this.value)")}</label>` : ""}
  </div></div></section>` : ""}

  <section class="group">
    <div class="card">${pg.rows.length ? pg.rows.map(u => `<div class="emp-item">
      <span class="avatar mini">${esc(shortName(u.name))}</span>
      <div class="emp-main">
        <div class="emp-name">${hl(u.name, kw)}${u.id === me().id ? ` <span class="tag">我</span>` : ""}</div>
        <div class="emp-phone num">${hl(u.phone, kw)}${u.deptName ? ` <span class="tag">${esc(u.deptName)}</span>` : ""}</div>
      </div>
      <div class="emp-role">${ed && !left
      ? selectHtml("role-" + u.id, roleOptionsFor(u), u.role, `A.changeRole('${u.id}',this.value)`)
      : `<span class="tag role">${esc(u.roleLabel || u.role)}</span>`}</div>
      ${ed ? `<div class="emp-acts">${left
        ? `<button class="act-btn" onclick="A.restoreUser('${u.id}')">复职</button>`
        : `<button class="act-btn" onclick="A.editUser('${u.id}')">编辑</button>
        <button class="act-btn ghost" onclick="A.resetPw('${u.id}')">重置密码</button>
        <button class="act-btn danger" onclick="A.delUser('${u.id}')">离职</button>`}</div>` : ""}
    </div>`).join("")
    : filtering ? emptyHtml("没有匹配的员工", "search")
      : left ? emptyHtml("还没有离职员工", "employees")
        : emptyHtml(ed ? "还没有员工，点上面「＋ 添加员工」" : "还没有员工", "employees")}</div>
    ${pagerHtml(pg.total, pg.page, pg.pages, "A.setEmpPage")}
  </section>`;
}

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
      html: `<label class="m-field"><span>岗位</span>${selectHtml("jr-role", (state.roles || []).map(r => [r.k, r.label]), "worker")}</label>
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
  changeRole(id, role) { run(() => api("PATCH", "/users/" + id, { role }), "已设置岗位"); },
  editUser(id) {
    const u = (state.users || []).find(x => x.id === id); if (!u) return;
    modal({
      title: "编辑员工", okText: "保存",
      html: `<label class="m-field"><span>姓名</span><input class="in" id="eu-name" value="${esc(u.name)}"></label>
        <label class="m-field"><span>手机号</span><input class="in" id="eu-phone" inputmode="tel" value="${esc(u.phone)}"></label>
        <label class="m-field"><span>部门</span>${selectHtml("eu-dept", deptOptions(), u.deptId || "")}</label>`,
      onOk: () => {
        const name = val("eu-name"), phone = val("eu-phone");
        if (!name || !phone) { toast("姓名和手机号都要填"); return false; }
        run(() => api("PATCH", "/users/" + id, { name, phone, deptId: val("eu-dept") || null }), "已保存");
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
    const roles = state.roles || [];
    modal({
      title: "添加员工", okText: "创建账号",
      html: `<label class="m-field"><span>姓名<span class="req">*</span></span>
          <input class="in" id="nu-name" autocomplete="off" placeholder="员工姓名"></label>
        <label class="m-field"><span>手机号<span class="req">*</span></span>
          <input class="in" id="nu-phone" inputmode="tel" maxlength="11" autocomplete="off" placeholder="11 位，用来登录"></label>
        <label class="m-field"><span>岗位</span>${selectHtml("nu-role", roles.map(r => [r.k, r.label]), "worker")}</label>
        <label class="m-field"><span>部门</span>${selectHtml("nu-dept", deptOptions(), "")}</label>
        <label class="m-field"><span>初始密码</span><input class="in" id="nu-pass" value="123456"></label>`,
      onOk: () => {
        const name = val("nu-name"), phone = val("nu-phone");
        if (!name || !phone) { toast("请填写姓名和手机号"); return false; }
        const password = val("nu-pass") || "123456";
        run(() => api("POST", "/users", {
          name, phone, role: val("nu-role") || "worker", deptId: val("nu-dept") || null, password
        }), `已添加，初始密码 ${password}`);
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
