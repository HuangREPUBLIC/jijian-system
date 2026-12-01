"use strict";
// 工序模板：整套工序清单的新建 / 编辑 / 删除，以及每日工资设置。

/* ---- 进页面前拉数据 ---- */
LOADERS.processes = async () => {
  const [t, roleRes, w] = await Promise.all([
    api("GET", "/process-templates"),
    api("GET", "/roles").catch(() => ({ roles: [] })),  // 普通员工取不到岗位列表就留空，不阻塞页面
    getDailyWage()
  ]);
  state.tplList = t.list || [];
  state.dailyWage = w.value || 100;
  state.tplRoles = roleRes.roles || [];
};

/* ---- 页面渲染 ---- */
/* ---------- 工序模板：整套工序清单，跟款式表单/修改工序页共用编辑器 ---------- */
function vProcesses() {
  const list = state.tplList;
  const editing = state.tplEditing;   // 正在编辑/新建的模板：{ id, name } 或 null

  if (editing) {
    if (!can("tpl.edit")) return `<section class="group"><div class="card">
        <div class="field row"><span>模板名称</span><span>${esc(editing.name || "")}</span></div>
      </div></section>
      ${procEditorHtml()}
      <section class="group"><div class="btn-row" style="padding-left:0;padding-right:0">
        <button class="btn ghost block" onclick="A.tplCancel()">返回</button></div></section>`;
    return `<section class="group"><div class="card">
        <label class="field"><span>模板名称<span class="req">*</span></span>
          <input class="in" id="tpl-name" value="${esc(editing.name || "")}"
            placeholder="例如：长袖衬衫标准工序"></label>
      </div></section>
      ${procEditorHtml()}
      <section class="group"><div class="btn-row" style="padding-left:0;padding-right:0">
        <button class="btn block" onclick="A.tplSave()">${editing.id ? "保存修改" : "创建模板"}</button>
        <button class="btn ghost block" onclick="A.tplCancel()">取消</button></div></section>`;
  }

  const PRICE_MODES = { default: "默认单价", size: "分码单价", role: "分岗位单价" };
  const ed = can("tpl.edit");
  const totalProcs = (list || []).reduce((n, t) => n + t.items.length, 0);
  const head = `<section class="group"><div class="sum-bar">
      <div class="sum-item"><div class="sum-num num">${(list || []).length}</div><div class="sum-label">模板数量</div></div>
      <div class="sum-item"><div class="sum-num num">${totalProcs}</div><div class="sum-label">工序总数</div></div>
    </div></section>
    ${ed ? `<section class="group"><div class="btn-row" style="padding-left:0;padding-right:0">
      <button class="btn" onclick="A.tplNew()">创建模板</button></div></section>` : ""}`;
  if (list === null) return head + skeletonHtml(3);
  if (!list.length) return head + `<section class="group"><div class="card">${
    emptyHtml("还没有工序模板。把常用的一整套工序存成模板，建款式时「选择模板」一键套用。", "processes")}</div></section>`;

  const COLS = ["序号", "模板名称", "模板模式", "工序数", "工价合计(元)", "操作"];
  const row = (t, i) => {
    const total = t.items.reduce((n, it) => n + (Number(it.unitPrice) || 0), 0);
    const mode = PRICE_MODES[(t.items[0] && t.items[0].priceMode) || "default"] || "默认单价";
    return `<tr>
      <td class="num">${i + 1}</td>
      <td>${esc(t.name)}${t.isDefault ? ` <span class="tag ok">默认</span>` : ""}</td>
      <td>${esc(mode)}</td>
      <td class="num">${num(t.items.length)}</td>
      <td class="num">${num(total)}</td>
      <td class="pay-ops">
        <button class="act-btn ghost" onclick="A.tplEdit('${t.id}')">${ed ? "编辑" : "查看"}</button>
        ${ed && !t.isDefault ? `<button class="act-btn ghost" onclick="A.tplSetDefault('${t.id}')">默认</button>` : ""}
        ${ed ? `<button class="act-btn danger ghost" onclick="A.tplDelete('${t.id}')">删除</button>` : ""}
      </td></tr>`;
  };
  return head + `<section class="group">
    <div class="card"><div class="tbl-wrap"><table class="tbl pay-tbl">
      <thead><tr>${COLS.map((c) => `<th>${esc(c)}</th>`).join("")}</tr></thead>
      <tbody>${list.map(row).join("")}</tbody>
    </table></div></div>
    <div class="row-sub" style="padding:10px 14px 0">设为「默认」的模板，建款式点「选择模板」时排在最前面。</div>
  </section>`;
}

/* ---- 按钮动作（onclick 里的 A.xxx） ---- */
Object.assign(A, {
  // 编辑器组件读的是 state.pe，所以进出编辑态时要把模板内容搬进/搬出 state.pe
  tplNew() {
    state.tplEditing = { id: null, name: "" };
    state.pe = { styleId: null, mode: "default", sizes: [], roles: state.tplRoles || [], items: [] };
    formSnap.base = formSnap();
    render();
  },
  tplEdit(id) {
    const t = (state.tplList || []).find((x) => x.id === id);
    if (!t) return;
    state.tplEditing = { id: t.id, name: t.name };
    state.pe = {
      styleId: null,
      mode: (t.items[0] && t.items[0].priceMode) || "default",
      // 分码单价要有尺码才能编辑；模板不绑定款式，就把已存过价的尺码列出来
      sizes: [...new Set(t.items.flatMap((it) => Object.keys(it.prices || {})))],
      roles: state.tplRoles || [],
      items: tplItemsToPe(t.items)
    };
    formSnap.base = formSnap();
    render();
  },
  tplCancel() { state.tplEditing = null; state.pe = null; formSnap.base = null; render(); },
  async tplSave() {
    A.syncTplName();
    const name = String((state.tplEditing && state.tplEditing.name) || "").trim();
    if (!name) return toast("请填写模板名称");
    const items = A.peCollect();
    if (!items.length) return toast("至少要有一道工序");
    const cur = state.tplEditing;
    try {
      if (cur.id) await api("PUT", "/process-templates/" + cur.id, { name, items });
      else await api("POST", "/process-templates", { name, items });
      state.tplEditing = null; state.pe = null; formSnap.base = null;
      await loadView("processes"); render();
      toast(cur.id ? "模板已保存" : "模板已创建");
    } catch (e) { toast((e && e.error) || "保存失败"); }
  },
  tplSetDefault(id) {
    run(() => api("POST", `/process-templates/${id}/default`), "已设为默认模板");
  },
  tplDelete(id) {
    const t = (state.tplList || []).find((x) => x.id === id);
    modal({
      title: "删除工序模板", danger: true, okText: "删除",
      body: t ? `确定删除「${t.name}」吗？已经套用过这个模板的款式不受影响。` : "确定删除吗？",
      onOk: () => { run(() => api("DELETE", "/process-templates/" + id), "已删除"); return true; }
    });
  },

  // 模板名称框没有 onchange，重绘会把它清回旧值；所有触发 render() 的编辑动作先调这个
  syncTplName() {
    const el = $("tpl-name");
    if (el && state.tplEditing) state.tplEditing.name = el.value;
  },
  async saveDailyWage(v) {
    const val = Number(v);
    if (!(val > 0)) { toast("日工资基数要大于 0"); render(); return; }
    syncPeForms();
    try {
      await api("POST", "/settings/daily-wage", { value: val });
      state.dailyWage = val; render(); toast("已保存，之后按日定额算工价用这个数");
    } catch (e) { toast((e && e.error) || "保存失败"); render(); }
  },
});
