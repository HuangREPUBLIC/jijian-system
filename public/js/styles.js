"use strict";
// 款式管理：款式列表、新建 / 修改款式（含图片和工序）、修改工序页、同步工序到裁床单。

/* ---- 进页面前拉数据 ---- */
LOADERS.styles = async () => {
  const [s, o, p, w] = await Promise.all([
    api("GET", "/styles"), api("GET", "/style-options").catch(() => ({})), api("GET", "/processes"),
    getDailyWage()
  ]);
  state.dailyWage = w.value || 100;
  state.styles = s.styles || []; state.processes = p.processes || [];
  setStyleOptions(o);
  backfillThumbs();
};
LOADERS.styleprocs = async () => {
  const id = route.id, seq = navSeq;
  const [r, roleRes, w] = await Promise.all([
    api("GET", `/styles/${id}/processes`),
    api("GET", "/roles").catch(() => ({ roles: [] })),  // 普通员工没有管理权限，取不到岗位列表就留空，不阻塞页面
    getDailyWage()
  ]);
  state.dailyWage = w.value || 100;
  if (!state.styles) state.styles = (await api("GET", "/styles")).styles || [];
  // 等的时候已经切走了就别写：编辑款式也用 state.pe，晚到的 A 款工序会被存进 B 款
  if (seq !== navSeq) return;
  const style = state.styles.find((s) => s.id === id) || {};
  state.pe = {
    styleId: id,
    mode: (r.list[0] && r.list[0].price_mode) || "default",
    sizes: String(style.size || "").split(",").filter(Boolean),
    roles: roleRes.roles || [],
    items: r.list.map(procToPe)
  };
};

/* ---- 页面渲染 ---- */
function vStyles() {
  if (styleForm) return vStyleForm();
  const list = state.styles;
  const kw = state.styleKw || "";
  // 搜索放在前端做：款式总量是几十到几百条，一次拉全再本地过滤，比每敲一个字打一次接口跟手。
  // 按相关度排序：款号完全相同的排第一，其次款号开头、款号包含、款名/客户包含
  const shown = list === null ? null : rankFilter(list, kw, s => [s.code, s.name, s.customer]);
  // 搜索框边打边筛（本地过滤，不打接口），「搜索 / 重置」给习惯点按钮的人用
  // 搜索条照参考系统：一行搞定——搜索框 + 「搜索」，清空用框里自带的 ×，不再单占一个「重置」按钮
  const head = `<section class="group"><div class="list-bar">
      <div class="list-bar-search">${searchbarHtml("st-kw", kw,
    "搜款号 / 款名 / 客户，空格隔开可组合", "A.setStyleKw")}</div>
      <button class="btn ghost mini" onclick="A.applyStyleKw()">搜索</button>
      ${can("style.create") ? `<button class="btn mini" onclick="A.newStyle()">＋ 新增款式</button>` : ""}
    </div></section>`;
  if (shown === null) return head + skeletonHtml(5);
  if (!shown.length) return head + `<section class="group"><div class="card">${normText(kw)
    ? emptyHtml(`没有找到「${kw.trim()}」相关的款式，换个关键词试试`, "search")
    : emptyHtml(can("style.create") ? "还没有款式，点右上角「＋ 新建款式」加第一个" : "还没有款式", "styles")}</div></section>`;

  const pg = pageSlice(shown, state.stPage);
  const row = (s, i) => `<tr>
    <td class="num">${(pg.page - 1) * LIST_PAGE_SIZE + i + 1}</td>
    <td class="co-thumb"><span class="sc-thumb-wrap">${styleThumbHtml(s.id, s.image, s.image_count)}
      ${s.image_count > 1 ? `<span class="sc-imgn num">${s.image_count}</span>` : ""}</span></td>
    <td class="co-name">${hl(s.code || "—", kw)}</td>
    <td class="co-name">${hl(s.name || "—", kw)}</td>
    <td class="num">${num(s.process_count || 0)}</td>
    <td class="num">${s.total_price === null ? "—" : Number(s.total_price || 0).toFixed(4)}</td>
    <td>${s.has_cutting === 0 ? "否" : "是"}</td>
    <td class="co-note">${esc(s.note || "—")}</td>
    <td class="num">${esc(fmtDayTime(s.created_at))}</td>
    <td class="pay-ops">
      ${can("cut.create") ? `<button class="act-btn" onclick="go('cutform','${s.id}')">裁床编菲</button>` : ""}
      ${can("style.edit") ? `<button class="act-btn ghost" onclick="A.editStyle('${s.id}')">编辑款式</button>` : ""}
      ${can("style.create") ? `<button class="act-btn ghost" onclick="A.copyStyle('${s.id}')">复制款式</button>` : ""}
      <button class="act-btn ghost" onclick="go('styleprocs','${s.id}')">${can("style.process") ? "修改工序" : "查看工序"}</button>
      ${can("style.sync") ? `<button class="act-btn ghost" onclick="A.openSyncProcs('${s.id}')">同步工序</button>` : ""}
      ${can("style.delete") ? `<button class="act-btn danger" onclick="A.delStyle('${s.id}')">删除</button>` : ""}
    </td></tr>`;

  // 客户名动辄十几个字，占一列会被挤成一列竖字，列表不显示（搜索框里还是能按客户搜）
  const COLS = ["序号", "款图", "款号", "款名", "工序", "工价", "是否裁床", "款式备注", "创建时间", "操作"];
  return head + `<section class="group">
    <div class="card"><div class="tbl-wrap"><table class="tbl cut-tbl style-tbl" data-card-cols="款名,工序,工价,是否裁床">
      <thead><tr>${COLS.map((c) => `<th>${esc(c)}</th>`).join("")}</tr></thead>
      <tbody>${pg.rows.map(row).join("")}</tbody>
    </table></div></div>
    ${pagerHtml(pg.total, pg.page, pg.pages, "A.setStylePage")}
  </section>`;
}

function vStyleForm() {
  const f = styleForm;
  return `<section class="group">
    <div class="group-title">${f.srcCode ? `从「${esc(f.srcCode)}」复制` : "基础信息"}</div>
    <div class="card cf-grid sf-grid">
      <div class="field wide"><span>款式图片</span>${photoPicker("style")}</div>
      <label class="field"><span>款号<span class="req">*</span></span>
        <input class="in ${f.err.code ? "bad" : ""}" id="sf-code" value="${esc(f.code)}" placeholder="${f.srcCode ? "填新款号，不能跟原款号重复" : "请输入款号"}">
        ${f.err.code ? `<div class="field-err">${esc(f.err.code)}</div>` : ""}</label>
      <label class="field"><span>款式名称</span>
        <input class="in" id="sf-name" value="${esc(f.name)}" placeholder="选填"></label>
      <label class="field half"><span>款式备注</span>
        <input class="in" id="sf-note" value="${esc(f.note || "")}" placeholder="选填，只在款式列表里看"></label>
      ${optPickerHtml("size")}
      ${optPickerHtml("color")}
      ${optPickerHtml("customer")}
    </div>
  </section>

  <section class="group">
    <div class="group-title">生产工序</div>
    ${procEditorHtml()}
  </section>

  <div class="cf-bar"><span class="cf-bar-sum"></span>
    <button class="btn ghost" onclick="A.cancelStyle()">取消</button>
    <button class="btn" onclick="A.saveStyle()">提交</button></div>`;
}
function vStyleProcs() {
  // go() 切路由后会先同步 render() 一次，这时 loadView 还没跑完，state.pe 可能还是上一个页面
  // 留下的 null（或者上一个款式的数据）——不判空直接调用 procEditorHtml() 会当场报错。
  if (!state.pe || state.pe.styleId !== route.id) return skeletonHtml(4);
  if (!can("style.process")) return procEditorHtml();
  return procEditorHtml() + `<div class="cf-bar"><span class="cf-bar-sum"></span>
    <button class="btn ghost" onclick="go('styles')">取消</button>
    <button class="btn" onclick="A.peSubmit()">保存</button></div>`;
}

/* ---- 按钮动作（onclick 里的 A.xxx） ---- */
Object.assign(A, {
  async newStyle() {
    clearPhotoDraft(); photoDraft.style = [];
    styleForm = { id: "", name: "", code: "", customer: "", note: "", size: {}, color: {}, err: {}, origImages: [] };
    const pe = state.pe = { styleId: null, mode: "default", sizes: [], roles: [], items: [], loaded: true };
    formSnap.base = formSnap();
    render(); window.scrollTo(0, 0);
    // 新建款式也可能要按岗位设可见性，异步把岗位列表补上（普通员工没有权限就留空，不阻塞表单）
    const [r, t] = await Promise.all([api("GET", "/roles").catch(() => ({})), api("GET", "/process-templates").catch(() => ({}))]);
    if (state.pe !== pe) return;
    pe.roles = r.roles || [];
    // 默认工序模板自动带进来；手快已经自己加了工序的就不覆盖
    const def = (t.list || []).find((x) => x.isDefault);
    if (def && !pe.items.length && can("style.process")) { pe.items = tplItemsToPe(def.items); syncPeForms(); formSnap.base = formSnap(); }
    syncPeForms(); render();
  },
  // 编辑款式：工序和原图分开取。工序没取到之前不许提交（否则会用空列表把库里的工序整套覆盖掉）；
  // 原图没取到时图片区锁住并给"重新加载"，保存时不带图片字段
  // copy=true 是「复制款式」：同一张表单带好数据、款号留空，提交时按新款存
  async editStyle(id, copy) {
    const s = (state.styles || []).find(x => x.id === id); if (!s) return;
    const size = {}, color = {};
    String(s.size || "").split(",").forEach(x => { if (x) size[x] = true; });
    String(s.color || "").split(",").forEach(x => { if (x) color[x] = true; });
    clearPhotoDraft();
    styleForm = { id: copy ? "" : s.id, srcId: s.id, srcCode: copy ? s.code || s.name : "", name: s.name, code: copy ? "" : s.code || "", customer: s.customer || "", note: s.note || "", size, color, err: {}, origImages: null, imageCount: s.image_count || 0 };
    state.pe = { styleId: s.id, mode: "default", sizes: String(s.size || "").split(",").filter(Boolean), roles: [], items: [], loaded: false };
    formSnap.base = null;
    A.loadStyleImages();
    render(); window.scrollTo(0, 0);
    try {
      const [r, roleRes] = await Promise.all([
        api("GET", `/styles/${id}/processes`),
        api("GET", "/roles").catch(() => ({ roles: [] }))
      ]);
      if (!styleForm || styleForm.srcId !== id) return;          // 等的时候已经退出了编辑
      state.pe = {
        styleId: s.id, loaded: true,
        mode: (r.list[0] && r.list[0].price_mode) || "default",
        sizes: String(s.size || "").split(",").filter(Boolean),
        roles: roleRes.roles || [],
        items: r.list.map((x) => Object.assign(procToPe(x), copy ? { id: undefined, scanned: false } : null))
      };
      formSnap.base = formSnap();
      render();
    } catch (e) { render(); toast(((e && e.error) || "加载失败") + "，工序没取到，请返回重新打开"); }
  },
  // 取编辑中款式的原图（失败可重试）；取回之前按张数摆占位
  async loadStyleImages() {
    const f = styleForm; if (!f || !f.srcId) return;
    f.imagesLocked = false;
    photoDraft.style = Array.from({ length: f.imageCount }, () => ({ key: "p" + (++photoSeq), src: "", data: "", status: "processing" }));
    refreshPicker("style");
    try {
      const full = await api("GET", "/styles/" + f.srcId);
      if (styleForm !== f) return;
      const imgs = styleImages(full.style || {});
      cacheFullImgs(f.srcId, imgs.filter(showable));
      f.origImages = imgs;
      photoDraft.style = imgs.map(photoItem);
      if (formSnap.base && state.pe && state.pe.loaded) formSnap.base = formSnap();
    } catch (e) {
      if (styleForm !== f) return;
      photoDraft.style = []; f.imagesLocked = true;
      toast((e && e.error) || "原图没加载出来");
    }
    refreshPicker("style");
  },
  cancelStyle() { styleForm = null; state.pe = null; clearPhotoDraft(); formSnap.base = null; render(); },
  // 表单里有多处操作会触发重绘（选尺码/颜色、加工序…），重绘前先把输入框里的内容存回 styleForm
  syncStyleForm() {
    if (!styleForm) return;
    if ($("sf-name")) styleForm.name = val("sf-name");
    if ($("sf-code")) styleForm.code = val("sf-code");
    if ($("sf-note")) styleForm.note = val("sf-note");
  },

  // 搜索词一变就回第一页，否则会停在新结果里不存在的页码上
  setStyleKw: debouncedSearch("_stT", "st-kw", 250, (v) => { state.styleKw = v; state.stPage = 1; }),
  // 中文输入法还没上屏时 oninput 不会触发，点「搜索」把框里当前的字再读一遍
  applyStyleKw() { state.styleKw = val("st-kw"); state.stPage = 1; render(); },
  setStylePage(n) { state.stPage = Math.max(1, n); render(); window.scrollTo(0, 0); },

  // 复制款式：打开带好数据的完整表单，款号留空。cutSeed 是「复制裁床单 › 复制成新款」带过来的单
  async copyStyle(id, cutSeed) {
    if (route.v !== "styles") go("styles");
    if (!(state.styles || []).some((x) => x.id === id)) await loadView("styles");
    if (!state.styles.some((x) => x.id === id)) return toast("原款式不存在或已删除");
    const loading = A.editStyle(id, true);
    styleForm.cutSeed = cutSeed || null;
    return loading;
  },

  // 同步工序：裁床单的工序是下单时的快照（改价不追溯历史工资），要生效得在这里选单同步
  async openSyncProcs(styleId) {
    let r;
    try { r = await api("GET", `/styles/${styleId}/syncable-orders`); }
    catch (e) { return toast((e && e.error) || "取裁床单失败"); }
    const list = r.list || [];
    if (!list.length) return toast("这个款式还没有裁床单，不需要同步");
    state.syncPick = new Set(list.map(o => o.id));   // 默认全选，跟参考系统一致
    state.syncList = list;
    state.syncStyleId = styleId;
    A.renderSyncModal();
  },
  renderSyncModal() {
    const html = `<div class="card" style="margin-top:0">${state.syncList.map(o => `
      <label class="row-item sync-row">
        <input type="checkbox" ${state.syncPick.has(o.id) ? "checked" : ""}
          onchange="A.toggleSyncPick('${o.id}',this.checked)">
        <div class="row-main">
          <div class="row-label">床次：${o.bed_no}</div>
          <div class="row-sub">制单号 ${esc(o.doc_no || "—")} · 工序数 ${o.process_count} · 工价 ${priceText(o.total_price)}</div>
          <div class="row-sub">裁单日期 ${esc(o.cut_date || "—")} · 已完成件数 ${num(o.completed_qty)}</div>
          <div class="pbar"><i style="width:${o.percent}%"></i></div>
        </div>
      </label>`).join("")}</div>`;
    modal({
      title: "选择需要同步的裁床单", html, okText: "同步", onOk: () => {
        const ids = [...state.syncPick];
        if (!ids.length) { toast("至少选一张裁床单"); return false; }
        run(() => api("POST", `/styles/${state.syncStyleId}/processes/sync`, { orderIds: ids })).then((r) => r && toast(
          `已同步 ${r.synced} 张裁床单${r.kept ? `；款式里去掉的工序有 ${r.kept} 道打过点，已停用，原来的打点记录还在` : ""}`));
        return true;
      }
    });
  },
  toggleSyncPick(id, on) { if (on) state.syncPick.add(id); else state.syncPick.delete(id); },

  saveStyle() {
    return guard("saveStyle", async () => {
      A.syncStyleForm();
      const f = styleForm;
      if (!f) return;
      f.err = {};
      if (!f.code) f.err.code = "请填写款号";
      if (f.err.code) {
        render();
        // 滚到第一个出错的输入框并聚焦，别让人在长表单里自己找
        const bad = document.querySelector(".in.bad"); if (bad) { bad.scrollIntoView({ block: "center" }); bad.focus(); }
        return;
      }
      if (!state.pe || !state.pe.loaded) return toast("工序还没加载出来，不能提交，请返回重新打开");
      const draft = photoDraft.style || [];
      if (draft.some(p => p.status === "processing")) return toast("图片还在处理，请稍等几秒再提交");
      if (draft.some(p => p.status === "error")) return toast("有图片处理失败了，点它重试或者删掉再提交");
      const images = draft.map(p => p.data);
      // 现在就把工序收好：下面要等上传，等的时候人可能已经去改别的款了，再读 state.pe 就是那一款的工序
      const pe = state.pe, items = A.peCollect();
      const body = {
        name: f.name, code: f.code, note: f.note || "",
        size: Object.keys(f.size).join(","), color: Object.keys(f.color).join(","), customer: f.customer
      };
      // 图片没动过就不带图片字段，避免改个款名也要把几 MB 的图原样再传一遍
      const same = f.origImages && f.origImages.length === images.length && f.origImages.every((u, k) => u === images[k]);
      if (!f.imagesLocked && !(f.srcId && same)) {
        body.images = images; body.image = images[0] || "";
        if (images[0]) { try { body.thumb = await makeThumb(images[0]); } catch (e) { } }
      }
      try {
        toast("保存中…", true);
        // 只有新建权限的人，款式存上、工序没存上再点一次时不能走修改（会被拒），直接补工序
        const r = f.id && !can("style.edit") ? null
          : f.id ? await api("PATCH", "/styles/" + f.id, body)
            : await api("POST", f.srcId ? `/styles/${f.srcId}/copy` : "/styles", body);
        // 款式已经存进去了，立刻记住编号：下面存工序万一失败，再点提交是接着改这一款，不会又建一款
        const styleId = f.id = f.id || r.style.id;
        if (body.images) { f.origImages = images; cacheFullImgs(styleId, images.filter(showable)); }
        pe.styleId = styleId;
        if (can("style.process")) await api("PUT", `/styles/${styleId}/processes`, { items });
        if (styleForm === f) { styleForm = null; state.pe = null; clearPhotoDraft(); formSnap.base = null; }
        // 从「复制裁床单 › 复制成新款」来的：款建好了，接着带裁床表去编菲
        if (f.cutSeed) { state.cfSeed = f.cutSeed; toast("款式已建好，接着编菲"); return go("cutform", styleId); }
        if (route.v === "styles") { await loadView("styles"); render(); }
        toast("已保存");
      } catch (e) {
        toast((e && e.error) || "保存失败");
        // 款式可能已经建好了，列表先更新，点「取消」回去就看得到，不会再建一个同款号的
        if (f.id) loadView("styles").catch(() => {});
      }
    });
  },
  delStyle(id) {
    modal({
      title: "删除款式", body: "确定删除这个款式吗？", danger: true, okText: "删除",
      onOk: () => run(() => api("DELETE", "/styles/" + id), "已删除")
    });
  },
});
