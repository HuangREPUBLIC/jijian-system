"use strict";
// 生产进度：一张裁床单做到哪了。四个标签——按扎（谁扫的、改菲、改件数、删扎）、按工序、颜色尺码、工价。

/* ---- 进页面前拉数据 ---- */
LOADERS.cutprogress = async () => {
  const id = route.id, d = await api("GET", `/cut-orders/${id}/progress`);
  if (route.id !== id) return;
  state.pg = d;
};

/* ---- 小块 ---- */
// 做了多少：细条 + 数字 + 文字状态（不只靠颜色）
const progCellHtml = (done, total) => {
  const p = total > 0 ? Math.min(100, Math.round(done / total * 100)) : 0;
  return `<div class="pg-cell"><div class="pbar"><i style="width:${p}%"></i></div><span class="num">${num(done)}/${num(total)}</span></div>`;
};
const progTag = (done, total) => (done >= total ? `<span class="tag ok">已完成</span>`
  : done > 0 ? `<span class="tag warn">进行中</span>` : `<span class="tag idle">未开始</span>`);
const scanText = (s) => `${esc(s.name || "已扫")} 完成 ${num(s.qty)} 件${s.price === null || s.price === undefined ? "" : `（${priceText(s.price)}）`}`;
// 颜色 × 尺码：裁货数 / 已完成 / 余数。cells = [{ color, size, qty, done }]，同色同码的合在一起
function progMatrixHtml(cells) {
  const uniq = (k) => [...new Set(cells.map((c) => c[k] || "—"))], colors = uniq("color"), sizes = uniq("size");
  const sum = (key, color, size) => cells.reduce((t, c) => t
    + ((color === null || (c.color || "—") === color) && (size === null || (c.size || "—") === size) ? (key === "left" ? c.qty - c.done : c[key]) : 0), 0);
  const block = (color, label) => [["裁货数", "qty"], ["已完成", "done"], ["余数", "left"]].map(([t, k], i) => `<tr class="${i ? "" : "pm-first"}">
      ${i ? "" : `<th rowspan="3" scope="rowgroup">${esc(label)}</th>`}<td class="pm-k">${t}</td>
      ${sizes.map((z) => `<td class="num">${num(sum(k, color, z))}</td>`).join("")}<td class="num"><b>${num(sum(k, color, null))}</b></td></tr>`).join("");
  return `<table class="tbl cv-tbl pm-tbl"><thead><tr><th>颜色</th><th></th>${sizes.map((z) => `<th class="num">${esc(z)}</th>`).join("")}<th class="num">合计</th></tr></thead>
    <tbody>${colors.map((c) => block(c, c)).join("")}${colors.length > 1 ? block(null, "合计") : ""}</tbody></table>`;
}
const PG_PAGE_SIZE = 20;

/* ---- 页面渲染 ---- */
// 已完成数 = 所有工序都过了的件数（能出货的）；工序进度 = 做掉的工序件数 / 总工作量
function vCutProgress() {
  const d = state.pg;
  if (!d) return skeletonHtml(4);
  const o = d.order, ui = state.pgUi;
  const shipPct = o.total_qty > 0 ? Math.round((d.completed_qty / o.total_qty) * 100) : 0;
  const tab = (k, label) => `<button class="${ui.tab === k ? "on" : ""}" onclick="A.pgTab('${k}')">${label}</button>`;
  const stat = (v, k) => `<div class="sum-item"><div class="sum-num num">${v}</div><div class="sum-label">${k}</div></div>`;
  const body = { bundle: pgBundlesHtml, proc: pgProcsHtml, price: pgPricesHtml,
    matrix: () => `<div class="card"><div class="tbl-wrap">${progMatrixHtml(d.bundles)}</div></div>` }[ui.tab]();
  return `<section class="group"><div class="card">
      <div class="cv-head">${styleThumbHtml(o.style_id, o.style_image)}
        <div class="cv-title"><b>${esc(o.style_code || "—")} · 床次 ${o.bed_no}</b>
          <span>${esc([o.style_name, o.customer, o.ship_date && "发货 " + o.ship_date].filter(Boolean).join(" · "))}</span></div>
        <div class="cv-acts"><button class="btn ghost mini" onclick="go('cutview','${o.id}')">查看裁床单</button></div></div>
      <div class="sum-bar four pg-sum">${stat(num(o.total_qty), "裁床件数")}${stat(num(d.completed_qty), `已完成（${shipPct}%）`)}
        ${stat(num(o.total_qty - d.completed_qty), "余数")}${stat(d.work_percent + "%", "工序进度")}</div>
    </div></section>
    <section class="group"><div class="seg">${tab("bundle", "按扎")}${tab("proc", "按工序")}${tab("matrix", "颜色尺码")}${tab("price", "工价")}</div>${body}</section>`;
}

function pgBundlesHtml() {
  const d = state.pg, ui = state.pgUi, n = d.processes.length;
  const list = rankFilter(d.bundles, ui.kw.trim(), (b) => [b.bundle_no, b.ticket_no, b.color, b.size]);
  const pg = pageSlice(list, ui.page, PG_PAGE_SIZE);
  const edit = can("prod.qty"), del = can("prod.bundle"), acts = edit || del;
  const all = pg.rows.length > 0 && pg.rows.every((b) => ui.open[b.id]);
  const detail = (b) => `<tr class="pg-detail"><td colspan="${acts ? 9 : 8}"><table class="tbl cv-tbl">
      <thead><tr><th>工序名称</th><th>扫菲情况 / 工价</th><th>扫菲时间</th><th>进度</th><th>状态</th><th>操作</th></tr></thead>
      <tbody>${d.processes.map((p) => {
    const scans = b.scans.filter((s) => s.pid === p.id), done = b.perProcess[p.id] || 0, span = scans.length > 1 ? ` rowspan="${scans.length}"` : "";
    const row = (s, i) => `<tr>${i ? "" : `<td${span}>${esc(p.name)}</td>`}
        <td>${s ? scanText(s) + (s.note ? ` <span class="row-sub">${esc(s.note)}</span>` : "") : `<span class="row-sub">还没人扫</span>`}</td>
        <td class="num-l">${s ? esc(fmtDayTime(s.at)) : "—"}</td>
        ${i ? "" : `<td${span}>${progCellHtml(done, b.qty)}</td><td${span}>${progTag(done, b.qty)}</td>`}
        <td>${!s ? "" : s.settled ? `<span class="row-sub">已结算</span>`
      : `${can("prod.scan") ? `<button class="act-btn" onclick="A.fixScan('${b.id}','${s.id}')">改菲</button>` : ""}
           ${can("scan.delete") && isManager() ? ` <button class="act-btn danger" onclick="A.pgDelScan('${b.id}','${s.id}')">删除</button>` : ""}`}</td></tr>`;
    return scans.length ? scans.map(row).join("") : row(null, 0);
  }).join("")}</tbody></table></td></tr>`;
  return `<div class="pg-tools">${searchbarHtml("pg-kw", ui.kw, "扎号 / 菲票编号 / 颜色 / 尺码", "A.setPgKw")}
      <button class="btn ghost mini" onclick="A.pgOpenAll(${!all})" ${pg.rows.length ? "" : "disabled"}>${all ? "全部收起" : "全部展开"}</button></div>
    <div class="card">${pg.rows.length ? `<div class="tbl-wrap"><table class="tbl cv-tbl pg-tbl">
      <thead><tr><th class="pg-tw"></th><th class="num">扎号</th><th class="num">菲票编号</th><th>颜色</th><th>尺码</th><th class="num">件数</th><th>已完成工序</th><th>状态</th>${acts ? "<th>操作</th>" : ""}</tr></thead>
      <tbody>${pg.rows.map((b) => `<tr class="pg-row${ui.open[b.id] ? " on" : ""}" onclick="A.pgToggle('${b.id}')">
        <td class="pg-tw"><button class="pg-arrow" aria-expanded="${!!ui.open[b.id]}" aria-label="展开扎号 ${b.bundle_no}" onclick="event.stopPropagation();A.pgToggle('${b.id}')">›</button></td>
        <td class="num"><b>${b.bundle_no}</b></td><td class="num">${b.ticket_no}</td><td>${esc(b.color || "—")}</td><td>${esc(b.size || "—")}</td><td class="num">${num(b.qty)}</td>
        <td><div class="pg-cell"><div class="pbar"><i style="width:${b.percent}%"></i></div><span class="num">${b.finished_procs}/${n} 道 · ${b.percent}%</span></div></td>
        <td>${progTag(b.work_done, b.work_total || 1)}</td>
        ${acts ? `<td class="pay-ops" onclick="event.stopPropagation()">${edit ? `<button class="act-btn" onclick="A.editBundleQty('${b.id}',${b.qty})">修改裁床件数</button>` : ""}
          ${del ? ` <button class="act-btn danger" onclick="A.delBundle('${b.id}',${b.bundle_no},${b.qty})">删除</button>` : ""}</td>` : ""}</tr>
        ${ui.open[b.id] ? detail(b) : ""}`).join("")}</tbody></table></div>`
    : ui.kw.trim() ? emptyHtml("没有匹配的扎号", "search") : emptyHtml("这张单还没有菲票", "cutting")}</div>
    ${pagerHtml(pg.total, pg.page, pg.pages, "A.pgPage")}`;
}

function pgProcsHtml() {
  const d = state.pg, total = d.order.total_qty;
  if (!d.processes.length) return `<div class="card">${emptyHtml("这张单还没有工序", "processes")}</div>`;
  return `<div class="card"><div class="tbl-wrap"><table class="tbl cv-tbl">
    <thead><tr><th class="num">序号</th><th>工序名称</th><th class="num">裁床件数</th><th class="num">已完成</th><th class="num">余数</th><th>进度</th><th>状态</th><th>操作</th></tr></thead>
    <tbody>${d.processes.map((p, i) => {
    const done = d.bundles.reduce((t, b) => t + (b.perProcess[p.id] || 0), 0);
    return `<tr><td class="num">${i + 1}</td><td>${esc(p.name)}</td><td class="num">${num(total)}</td><td class="num">${num(done)}</td><td class="num">${num(total - done)}</td>
      <td>${progCellHtml(done, total)}</td><td>${progTag(done, total)}</td>
      <td class="pay-ops"><button class="act-btn" onclick="A.pgProcModal('${p.id}')">查看进度</button></td></tr>`;
  }).join("")}</tbody></table></div></div>`;
}

function pgPricesHtml() {
  const d = state.pg;
  const roles = (p) => { const r = p.visible_roles; return r.length ? r.map((k) => ((d.roles || []).find((x) => x.k === k) || {}).label || k).join("、") : "所有岗位可见"; };
  const price = (p) => {
    const m = p.prices || {}, ks = Object.keys(m).filter((k) => m[k] !== "" && m[k] !== null);
    if (p.unit_price === null || p.price_mode === "default" || !ks.length) return priceText(p.unit_price);
    const name = (k) => (p.price_mode === "role" ? ((d.roles || []).find((x) => x.k === k) || {}).label || k : k);
    return ks.map((k) => `${esc(name(k))} ${priceText(m[k])}`).join(" · ") + ` · 其余 ${priceText(p.unit_price)}`;
  };
  if (!d.processes.length) return `<div class="card">${emptyHtml("这张单还没有工序", "processes")}</div>`;
  return `<div class="card"><div class="tbl-wrap"><table class="tbl cv-tbl">
    <thead><tr><th class="num">序号</th><th>工序名称</th><th>工价（元）</th><th>显示价格</th><th>可见岗位</th></tr></thead>
    <tbody>${d.processes.map((p, i) => `<tr><td class="num">${i + 1}</td><td>${esc(p.name)}</td><td>${price(p)}</td>
      <td>${p.show_price === 0 ? "隐藏" : "显示"}</td><td>${esc(roles(p))}</td></tr>`).join("")}</tbody></table></div></div>`;
}

/* ---- 按钮动作（onclick 里的 A.xxx） ---- */
const pgFind = (bid, sid) => {
  const b = state.pg.bundles.find((x) => x.id === bid), s = b.scans.find((x) => x.id === sid);
  return { b, s, p: state.pg.processes.find((x) => x.id === s.pid) || {} };
};
Object.assign(A, {
  pgTab(k) { state.pgUi.tab = k; render(); },
  pgPage(n) { state.pgUi.page = n; render(); },
  pgToggle(id) { state.pgUi.open[id] = !state.pgUi.open[id]; render(); },
  pgOpenAll(on) {
    const ui = state.pgUi, list = rankFilter(state.pg.bundles, ui.kw.trim(), (b) => [b.bundle_no, b.ticket_no, b.color, b.size]);
    pageSlice(list, ui.page, PG_PAGE_SIZE).rows.forEach((b) => { ui.open[b.id] = on; });
    render();
  },
  setPgKw: debouncedSearch("_pgT", "pg-kw", 250, (v) => { state.pgUi.kw = v; state.pgUi.page = 1; }),
  // 改菲：扫多了扫少了，把这一条的件数改对；工资跟着变
  fixScan(bid, sid) {
    const { b, s, p } = pgFind(bid, sid);
    const max = b.qty - (b.perProcess[s.pid] || 0) + s.qty;
    modal({
      title: "改菲", okText: "保存",
      html: `<div class="m-note">扎号 ${b.bundle_no} · ${esc(p.name || "")} · ${esc(s.name || "")} 原来扫了 ${num(s.qty)} 件，最多能改到 ${num(max)} 件</div>
        <label class="m-field"><span>调整后数量<span class="req">*</span></span><input class="in num" id="fs-qty" inputmode="numeric" value="${s.qty}"></label>
        <label class="m-field"><span>备注</span><input class="in" id="fs-note" maxlength="200" value="${esc(s.note || "")}" placeholder="为什么改"></label>`,
      onOk: () => {
        const qty = Number(val("fs-qty"));
        if (!(Number.isInteger(qty) && qty > 0)) { toast("数量要填大于 0 的整数"); return false; }
        if (qty > max) { toast(`最多只能改到 ${max} 件`); return false; }
        run(() => api("PATCH", "/scan/" + sid, { qty, note: val("fs-note") }), "已改菲");
      }
    });
  },
  pgDelScan(bid, sid) {
    const { b, s, p } = pgFind(bid, sid);
    modal({
      title: "删除扫菲记录", danger: true, okText: "删除",
      body: `扎号 ${b.bundle_no}「${p.name || "工序"}」${s.name || ""} 扫的 ${num(s.qty)} 件会删掉，对应的计件工资也一起扣掉。`,
      onOk: () => { run(() => api("DELETE", "/scan/" + sid), "已删除"); }
    });
  },
  // 某道工序每一扎做到哪了
  pgProcModal(pid, onlyLeft) {
    const d = state.pg, p = d.processes.find((x) => x.id === pid);
    const list = d.bundles.filter((b) => !onlyLeft || (b.perProcess[pid] || 0) < b.qty);
    modal({
      title: `${p.name} · 工序进度`, wide: true, cancelOnly: true, cancelText: "关闭",
      html: `<label class="chkline pg-only"><input type="checkbox" ${onlyLeft ? "checked" : ""} onchange="A.pgProcModal('${pid}',this.checked)"><span>只看未完成</span></label>
        ${list.length ? `<div class="tbl-wrap pg-modal-tbl"><table class="tbl cv-tbl"><thead><tr><th class="num">扎号</th><th class="num">菲票编号</th><th>颜色</th><th>尺码</th><th class="num">件数</th><th class="num">已完成</th><th>扫菲情况</th><th>状态</th></tr></thead>
        <tbody>${list.map((b) => `<tr><td class="num">${b.bundle_no}</td><td class="num">${b.ticket_no}</td><td>${esc(b.color || "—")}</td><td>${esc(b.size || "—")}</td>
          <td class="num">${num(b.qty)}</td><td class="num">${num(b.perProcess[pid] || 0)}</td><td>${b.scans.filter((s) => s.pid === pid).map(scanText).join("<br>") || "—"}</td>
          <td>${progTag(b.perProcess[pid] || 0, b.qty)}</td></tr>`).join("")}</tbody></table></div>` : `<p class="empty">每一扎都做完了</p>`}`
    });
  },
  // 删掉裁床单里单独的一扎。已经打过点的扎后端会拒（那等于把工人做过的活连工资一起抹掉）
  delBundle(id, bundleNo, qty) {
    modal({
      title: "删除这一扎", danger: true, okText: "删除",
      body: `确定删掉扎号 ${bundleNo}（${num(qty)} 件）吗？这张菲票作废，裁床单的总扎数和总件数会跟着减少。`,
      onOk: () => { run(() => api("DELETE", "/bundles/" + id), "已删除"); }
    });
  },
  // 改的是"这一扎裁了多少件"（分母），不碰打点记录（分子）；改到比已完成还小，后端会拦
  editBundleQty(id, curQty) {
    modal({
      title: "修改裁床件数", okText: "保存",
      html: `<label class="m-field"><span>调整后数量<span class="req">*</span></span><input class="in num" id="bq-qty" inputmode="numeric" value="${curQty}"></label>`,
      onOk: () => {
        const qty = Number(val("bq-qty"));
        if (!(Number.isInteger(qty) && qty > 0)) { toast("数量要填大于 0 的整数"); return false; }
        run(() => api("PATCH", "/bundles/" + id, { qty }), "已修改");
      }
    });
  },
  // 款式查看 › 查看进度：这个款所有裁床单合起来
  async styleProgModal(styleId) {
    let d;
    try { d = await api("GET", "/production/style-progress/" + styleId); }
    catch (e) { return toast((e && e.error) || "取进度失败"); }
    const qty = d.cells.reduce((t, c) => t + c.qty, 0), done = d.cells.reduce((t, c) => t + c.done, 0);
    const code = d.style.code || d.style.name;
    modal({
      title: `${code} · 生产进度`, wide: true, okText: "看每张裁床单", cancelText: "关闭",
      html: `<div class="m-note">${esc(d.style.name || "")}　裁床 ${num(d.orders)} 次，共 ${num(qty)} 件，已完成 ${num(done)} 件（${qty ? Math.round(done / qty * 100) : 0}%）</div>
        <div class="tbl-wrap pg-modal-tbl">${progMatrixHtml(d.cells)}</div>`,
      onOk: () => { Object.assign(state.co, { kw: code, list: null, prodPage: 1 }); go("prodcut"); }
    });
  }
});
