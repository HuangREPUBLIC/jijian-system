"use strict";
// 岗位与部门（员工管理下面的两个子页）：岗位列表 / 设置权限 / 部门列表。
// 权限树的定义在服务端 server/auth_tree.js，这里只负责画和提交。

/* ---- 进页面前拉数据 ---- */
LOADERS.roles = async () => { state.org.roles = (await api("GET", "/roles")).roles || []; };
LOADERS.depts = async () => { state.org.depts = (await api("GET", "/depts")).depts || []; };
LOADERS.roleauth = async () => {
  const k = route.id;
  const [r, t] = await Promise.all([
    state.org.roles ? Promise.resolve({ roles: state.org.roles }) : api("GET", "/roles"),
    api("GET", "/auth-tree?role=" + encodeURIComponent(k))
  ]);
  if (route.id !== k) return;
  state.org.roles = r.roles || [];
  state.org.auth = { k, tree: t.tree || [], checked: new Set(t.checked || []) };
};

/* ---- 页面渲染 ---- */
function vRoles() {
  const all = state.org.roles;
  if (all === null) return skeletonHtml(4);
  const ed = can("staff.role");
  const kw = normText(state.org.roleKw);
  const list = kw ? all.filter(r => normText(r.label).toLowerCase().includes(kw.toLowerCase())) : all;
  const pg = pageSlice(list, state.org.rolePage);
  return `${listBarHtml({
    search: { id: "role-kw", value: state.org.roleKw, ph: "搜岗位名称", handler: "A.setRoleKw" },
    addLabel: ed ? "新增岗位" : "", addFn: "A.addRole()"
  })}
  <section class="group">
    <div class="card">${pg.rows.length ? pg.rows.map(r => `<div class="row-item">
      <div class="row-main">
        <div class="row-label">${esc(r.label)}${r.builtin ? ` <span class="tag">内置</span>` : ""}</div>
        <div class="row-sub">${num(r.userCount)} 人在岗 · ${r.k === "admin" ? "全部权限" : `${num(r.authCount)} 项权限`}</div>
      </div>
      <div class="row-acts">
        ${r.k === "admin" ? `<span class="row-sub">不用设置</span>`
        : `<button class="act-btn" onclick="go('roleauth','${r.k}')">${ed ? "设置权限" : "查看权限"}</button>
           ${ed && !r.builtin ? `<button class="act-btn danger ghost" onclick="A.delRole('${r.k}')">删除</button>` : ""}`}
      </div>
    </div>`).join("") : emptyHtml("没有匹配的岗位", "employees")}</div>
    ${pagerHtml(pg.total, pg.page, pg.pages, "A.setRolePage")}
  </section>`;
}

// 设置权限：父项 = 能不能进这个模块，子项 = 能不能做这件事。勾子项会自动带上父项。
function vRoleAuth() {
  const a = state.org.auth;
  if (!a || a.k !== route.id) return skeletonHtml(5);
  const role = (state.org.roles || []).find(r => r.k === a.k);
  const ed = can("staff.role");
  const n = a.checked.size;
  return `<section class="group"><div class="card">
      <div class="field row"><span>岗位</span><span>${esc(role ? role.label : a.k)}</span></div>
      <div class="row-sub" style="padding:0 12px 10px">勾上的是「能做」，父项是能不能进这个模块。
        只勾父项不勾子项＝只看不改。</div>
    </div></section>

  <section class="group">
    <div class="group-title">权限 · 已勾 ${n} 项</div>
    <div class="card">${a.tree.map(node => {
      const kids = node.kids || [];
      const on = a.checked.has(node.id);
      const kidsOn = kids.filter(k => a.checked.has(k.id)).length;
      return `<div class="auth-node">
        <label class="auth-row">
          <input type="checkbox" ${on ? "checked" : ""} ${ed ? "" : "disabled"} onchange="A.authToggle('${node.id}')">
          <span class="auth-name">${esc(node.name)}</span>
          ${kids.length ? `<span class="row-sub">${kidsOn}/${kids.length}</span>` : ""}
        </label>
        ${kids.length ? `<div class="auth-kids">${kids.map(k => `
          <label class="auth-row kid">
            <input type="checkbox" ${a.checked.has(k.id) ? "checked" : ""} ${ed ? "" : "disabled"}
              onchange="A.authToggle('${k.id}','${node.id}')">
            <span class="auth-name">${esc(k.name)}</span>
          </label>`).join("")}</div>` : ""}
      </div>`;
    }).join("")}</div>
  </section>

  ${ed ? `<section class="group"><div class="btn-row" style="padding-left:0;padding-right:0">
    <button class="btn block" onclick="A.saveAuth()">保存权限</button>
    <button class="btn ghost block" onclick="go('roles')">取消</button>
  </div></section>` : ""}`;
}

function vDepts() {
  const all = state.org.depts;
  if (all === null) return skeletonHtml(3);
  const ed = can("staff.dept");
  const kw = normText(state.org.deptKw);
  const list = kw ? all.filter(d => normText(d.name).toLowerCase().includes(kw.toLowerCase())) : all;
  const pg = pageSlice(list, state.org.deptPage);
  return `${listBarHtml({
    search: { id: "dept-kw", value: state.org.deptKw, ph: "搜部门名称", handler: "A.setDeptKw" },
    addLabel: ed ? "新增部门" : "", addFn: "A.addDept()"
  })}
  <section class="group">
    <div class="card">${pg.rows.length ? pg.rows.map(d => `<div class="row-item">
      <div class="row-main"><div class="row-label">${esc(d.name)}</div>
        <div class="row-sub">${num(d.userCount)} 人</div></div>
      ${ed ? `<div class="row-acts">
        <button class="act-btn" onclick="A.editDept('${d.id}')">改名</button>
        <button class="act-btn danger ghost" onclick="A.delDept('${d.id}')">删除</button></div>` : ""}
    </div>`).join("")
    : emptyHtml(kw ? "没有匹配的部门" : (ed ? "还没有部门，点上面「＋ 新增部门」" : "还没有部门"), "employees")}</div>
    ${pagerHtml(pg.total, pg.page, pg.pages, "A.setDeptPage")}
  </section>`;
}

/* ---- 按钮动作（onclick 里的 A.xxx） ---- */
Object.assign(A, {
  setRoleKw: debouncedSearch("_roleT", "role-kw", 300, (v) => { state.org.roleKw = v; state.org.rolePage = 1; }),
  setRolePage(n) { state.org.rolePage = Math.max(1, n); render(); window.scrollTo(0, 0); },
  setDeptKw: debouncedSearch("_deptT", "dept-kw", 300, (v) => { state.org.deptKw = v; state.org.deptPage = 1; }),
  setDeptPage(n) { state.org.deptPage = Math.max(1, n); render(); window.scrollTo(0, 0); },
  addRole() {
    modal({
      title: "新增岗位", input: true, okText: "新增",
      body: "建好之后在这一行点「设置权限」，勾上这个岗位能做哪些事。",
      onOk: (v) => {
        const label = String(v || "").trim();
        if (!label) { toast("请填写岗位名称"); return false; }
        run(() => api("POST", "/roles", { label }), "已新增岗位");
      }
    });
  },
  delRole(k) {
    const r = (state.org.roles || []).find(x => x.k === k); if (!r) return;
    modal({
      title: "删除岗位", danger: true, okText: "删除",
      body: `确定删掉「${r.label}」吗？这个岗位上的权限设置也一起没了。`,
      onOk: () => run(() => api("DELETE", "/roles/" + encodeURIComponent(k)), "已删除")
    });
  },
  // 勾父项 = 连同它所有子项一起勾/取消；勾子项 = 自动把父项带上
  authToggle(id, parentId) {
    const a = state.org.auth; if (!a) return;
    const node = a.tree.find(n => n.id === id);
    const on = a.checked.has(id);
    if (node) {
      const kids = (node.kids || []).map(k => k.id);
      if (on) { a.checked.delete(id); kids.forEach(k => a.checked.delete(k)); }
      else { a.checked.add(id); }
    } else {
      if (on) a.checked.delete(id);
      else { a.checked.add(id); if (parentId) a.checked.add(parentId); }
    }
    render();
  },
  async saveAuth() {
    const a = state.org.auth; if (!a) return;
    await run(() => api("POST", `/roles/${encodeURIComponent(a.k)}/auth`, { authIds: [...a.checked] })
      .then(() => api("GET", "/me")).then(r => { state.me = r.user; }), "已保存权限");
  },
  addDept() {
    modal({
      title: "新增部门", input: true, okText: "新增",
      onOk: (v) => {
        const name = String(v || "").trim();
        if (!name) { toast("请填写部门名称"); return false; }
        run(() => api("POST", "/depts", { name }), "已新增部门");
      }
    });
  },
  editDept(id) {
    const d = (state.org.depts || []).find(x => x.id === id); if (!d) return;
    modal({
      title: "部门改名", input: true, value: d.name, okText: "保存",
      onOk: (v) => {
        const name = String(v || "").trim();
        if (!name) { toast("请填写部门名称"); return false; }
        run(() => api("PATCH", "/depts/" + id, { name }), "已保存");
      }
    });
  },
  delDept(id) {
    const d = (state.org.depts || []).find(x => x.id === id); if (!d) return;
    modal({
      title: "删除部门", danger: true, okText: "删除",
      body: `确定删掉「${d.name}」吗？${d.userCount ? `这个部门下的 ${d.userCount} 个人会变成「未分配部门」，账号不受影响。` : ""}`,
      onOk: () => run(() => api("DELETE", "/depts/" + id), "已删除")
    });
  }
});
