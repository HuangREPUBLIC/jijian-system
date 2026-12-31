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

// 部门按上下级排好：下级紧跟在上级后面，level 是第几层
function deptTree() {
  const all = state.org.depts || [], out = [];
  const walk = (pid, level) => all.filter((d) => (d.parent_id || null) === pid).forEach((d) => { out.push(Object.assign({}, d, { level })); walk(d.id, level + 1); });
  walk(null, 0);
  return out;
}
const deptFields = (d) => {
  // 自己和自己的下级不能当上级
  const tree = deptTree(), at = tree.findIndex((x) => x.id === d.id), below = new Set();
  if (at >= 0) for (let i = at; i < tree.length && (i === at || tree[i].level > tree[at].level); i++) below.add(tree[i].id);
  return `<label class="m-field"><span>上级部门</span>${selectHtml("dp-parent", [["", "没有上级"]].concat(tree.filter((x) => !below.has(x.id)).map((x) => [x.id, "　".repeat(x.level) + x.name])), d.parent_id || "")}</label>
    <label class="m-field"><span>部门名称<span class="req">*</span></span><input class="in" id="dp-name" autocomplete="off" value="${esc(d.name || "")}"></label>
    <label class="m-field"><span>部门排序<span class="req">*</span></span><input class="in num" id="dp-sort" inputmode="numeric" value="${d.sort || 0}"><span class="row-sub">小的排前面</span></label>`;
};
const readDept = () => {
  const v = { name: val("dp-name"), parentId: val("dp-parent") || null, sort: Number(val("dp-sort")) };
  const bad = !v.name ? "请填写部门名称" : val("dp-sort") === "" || !Number.isInteger(v.sort) ? "部门排序要填整数" : "";
  if (bad) toast(bad);
  return bad ? null : v;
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
    <div class="card">${pg.rows.length ? `<div class="tbl-wrap"><table class="tbl cv-tbl">
      <thead><tr><th class="num">序号</th><th>岗位名称</th><th class="num">在岗人数</th><th>权限</th><th>操作</th></tr></thead>
      <tbody>${pg.rows.map((r, i) => `<tr><td class="num">${(pg.page - 1) * LIST_PAGE_SIZE + i + 1}</td>
        <td><b>${esc(r.label)}</b>${r.builtin ? ` <span class="tag idle">内置</span>` : ""}</td><td class="num">${num(r.userCount)}</td>
        <td>${r.k === "admin" ? "全部权限" : r.authCount ? `${num(r.authCount)} 项` : "只能扫菲和看自己的"}</td>
        <td class="pay-ops">${r.k === "admin" ? `<span class="row-sub">不用设置</span>`
      : `<button class="act-btn" onclick="go('roleauth','${r.k}')">${ed ? "设置权限" : "查看权限"}</button>
          ${ed && !r.builtin ? `<button class="act-btn danger" onclick="A.delRole('${r.k}')">删除</button>` : ""}`}</td></tr>`).join("")}</tbody></table></div>` : emptyHtml("没有匹配的岗位", "employees")}</div>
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
  return `<section class="group">
    <div class="group-title">${esc(role ? role.label : a.k)} · 已勾 ${n} 项
      <span class="row-sub">左边是能不能进这个模块，右边是能做什么；只勾左边就是只看不改</span></div>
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

  ${ed ? `<div class="cf-bar"><button class="btn ghost" onclick="go('roles')">取消</button>
    <button class="btn" onclick="A.saveAuth()">保存权限</button></div>` : ""}`;
}

function vDepts() {
  if (state.org.depts === null) return skeletonHtml(3);
  const all = deptTree();
  const ed = can("staff.dept");
  const kw = normText(state.org.deptKw);
  const list = kw ? all.filter(d => normText(d.name).toLowerCase().includes(kw.toLowerCase())) : all;
  const pg = pageSlice(list, state.org.deptPage);
  return `${listBarHtml({
    search: { id: "dept-kw", value: state.org.deptKw, ph: "搜部门名称", handler: "A.setDeptKw" },
    addLabel: ed ? "添加部门" : "", addFn: "A.addDept()"
  })}
  <section class="group">
    <div class="card">${pg.rows.length ? `<div class="tbl-wrap"><table class="tbl cv-tbl">
      <thead><tr><th class="num">序号</th><th>部门名称</th><th class="num">排序</th><th class="num">人数</th>${ed ? "<th>操作</th>" : ""}</tr></thead>
      <tbody>${pg.rows.map((d, i) => `<tr><td class="num">${(pg.page - 1) * LIST_PAGE_SIZE + i + 1}</td>
        <td><span style="padding-left:${kw ? 0 : d.level * 20}px"><b>${esc(d.name)}</b></span></td><td class="num">${d.sort || 0}</td><td class="num">${num(d.userCount)}</td>
        ${ed ? `<td class="pay-ops"><button class="act-btn" onclick="A.editDept('${d.id}')">修改</button>
          <button class="act-btn danger" onclick="A.delDept('${d.id}')">删除</button></td>` : ""}</tr>`).join("")}</tbody></table></div>`
    : emptyHtml(kw ? "没有匹配的部门" : (ed ? "还没有部门，点上面「添加部门」" : "还没有部门"), "employees")}</div>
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
      title: "添加部门", okText: "保存", html: deptFields({}),
      onOk: () => { const v = readDept(); if (!v) return false; run(() => api("POST", "/depts", v), "已添加部门"); }
    });
  },
  editDept(id) {
    const d = (state.org.depts || []).find(x => x.id === id); if (!d) return;
    modal({
      title: "修改部门", okText: "保存", html: deptFields(d),
      onOk: () => { const v = readDept(); if (!v) return false; run(() => api("PATCH", "/depts/" + id, v), "已保存"); }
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
