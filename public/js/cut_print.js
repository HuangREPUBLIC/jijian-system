"use strict";
// 打印菲票：选范围 / 份数 / 模板，生成打印页。

/* ---- 进页面前拉数据 ---- */
LOADERS.cutprint = async () => {
  const id = route.id, seq = navSeq;
  const [d, tt, opts] = await Promise.all([
    api("GET", "/cut-orders/" + id),
    api("GET", "/ticket-templates").catch(() => ({ list: [], defaultId: "" })),
    api("GET", "/style-options").catch(() => ({}))
  ]);
  if (seq !== navSeq) return;   // 已经切到别的单了，别拿这张单的扎号范围去打那张
  setStyleOptions(opts);
  state.td.list = tt.list || []; state.td.defaultId = tt.defaultId || "";
  const maxNo = d.bundles.length ? Math.max(...d.bundles.map(b => b.bundle_no)) : 1;
  const minNo = d.bundles.length ? Math.min(...d.bundles.map(b => b.bundle_no)) : 1;
  state.cp = {
    orderId: id, order: d.order, bundles: d.bundles, minNo, maxNo,
    // picked：勾了哪些扎；notes：这次打印给某一扎单独写的备注，没写就用扎上存的
    from: minNo, to: maxNo, picked: {}, usePicks: false, notes: {},
    // 有设计器模板就默认用默认那份，没有才退回内置版式
    copies: 1, template: tt.defaultId || TICKET_40X80.id, rotate: false, perNote: false, showPrice: false,
    ticketNote: d.order.ticket_note || "", companyName: d.order.company_name || COMPANY_NAME
  };
};

/* ---- 页面渲染 ---- */
/* ---------- 打印菲票：只有扎号范围传给后端，其余是前端排版参数；打印机由系统对话框选 ---------- */
// 车间在用的竖版带孔菲票：顶上 20mm 是挂孔不印字，往下一行一项。按样票量的毫米数，用菲票设计器那套排版
const TICKET_40X80 = {
  id: "label40x80", widthMm: 40, heightMm: 80,
  items: [["companyName", ""], ["styleCode", "款号:"], ["bedNo", "床次:"], ["bundleNo", "扎号:"],
    ["vatNo", "层号:"], ["color", "颜色:"], ["qty", "数量:"]]
    .map(([field, text], i) => ({ type: "field", field, text, x: 3, y: 20 + i * 4.6, w: 36.5, h: 4.4, fontSize: i ? 11 : 10, align: "left" }))
    .concat([
      { type: "qr", x: 3, y: 53, w: 17, h: 17 },
      { type: "field", field: "size", x: 22, y: 58, w: 17, h: 4.4, fontSize: 11, align: "left" },
      { type: "field", field: "ticketNo", x: 3, y: 71.5, w: 36.5, h: 4, fontSize: 11, align: "left" },
      { type: "field", field: "ticketNote", x: 3, y: 75.5, w: 36.5, h: 3.8, fontSize: 9, align: "left" }
    ])
};
const BUILTIN_TEMPLATES = [[TICKET_40X80.id, "竖版标签 40×80mm（孔在顶部）"], ["label60x40", "标签 60×40mm"], ["label80x60", "标签 80×60mm"], ["a4grid", "A4 一页多张"]];
// 菲票设计器画的模板排在前面，内置版式垫底
const printTemplates = () => (state.td.list || []).map((t) =>
  [t.id, `${t.name}（${t.widthMm}×${t.heightMm}mm）${t.id === state.td.defaultId ? " · 默认" : ""}`]).concat(BUILTIN_TEMPLATES);
const designedTpl = (id) => (id === TICKET_40X80.id ? TICKET_40X80 : (state.td.list || []).find((t) => t.id === id) || null);
const cpBundles = (cp) => cp.bundles.filter((b) => (cp.usePicks ? cp.picked[b.bundle_no] : b.bundle_no >= cp.from && b.bundle_no <= cp.to));
function vCutPrint() {
  const cp = state.cp;
  if (!cp) return skeletonHtml(5);
  const o = cp.order, n = cpBundles(cp).length;
  const check = (k, label, sub) => `<label class="chkline"><input type="checkbox" ${cp[k] ? "checked" : ""} onchange="A.cpToggle('${k}')">
    <span>${label}${sub ? `<span class="row-sub">${sub}</span>` : ""}</span></label>`;
  return `<section class="group"><div class="card">
      <div class="cv-head">${styleThumbHtml(o.style_id, o.style_image)}
        <div class="cv-title"><b>${esc(o.style_code || o.style_name || "—")} · 床次 ${o.bed_no}</b>
          <span>共 ${num(cp.bundles.length)} 张菲票，扎号 ${cp.minNo} ~ ${cp.maxNo}</span></div></div>
    </div></section>

    <section class="group"><div class="card cf-grid">
      <div class="field"><span>打印扎号<span class="req">*</span></span><div class="dr-pair">
        <input class="in num" inputmode="numeric" value="${esc(cp.from)}" aria-label="从扎号" ${cp.usePicks ? "disabled" : ""} onchange="A.cpSet('from',this.value)">
        <span class="dr-sep">~</span>
        <input class="in num" inputmode="numeric" value="${esc(cp.to)}" aria-label="到扎号" ${cp.usePicks ? "disabled" : ""} onchange="A.cpSet('to',this.value)"></div></div>
      <div class="field"><span>打印份数<span class="req">*</span></span>
        <div class="stepper">
          <button onclick="A.cpStep(-1)" aria-label="减少">−</button>
          <input class="in num" inputmode="numeric" value="${esc(cp.copies)}" aria-label="打印份数" onchange="A.cpSet('copies',this.value)">
          <button onclick="A.cpStep(1)" aria-label="增加">＋</button></div></div>
      <label class="field"><span>模板样式<span class="req">*</span></span>
        ${selectHtml("cp-tpl", printTemplates(), cp.template, "A.cpSet('template',this.value)")}</label>
      <label class="field"><span>公司名称</span>
        <input class="in" value="${esc(cp.companyName)}" onchange="A.cpSet('companyName',this.value)"></label>
      ${optPickerHtml("ticketNote")}
      <div class="field cp-checks"><span>其他</span>
        ${check("usePicks", "任选扎号打印")}
        ${check("perNote", "逐个备注打印")}
        ${check("rotate", "打印方向旋转 180°")}
        ${designedTpl(cp.template) ? "" : check("showPrice", "打印工价", "只印工序里勾了「显示价格」的")}</div>
    </div></section>

    ${cp.usePicks || cp.perNote ? `<section class="group">
      <div class="group-title">${cp.usePicks ? "勾选要打印的扎" : "给每一扎写备注"}<span class="right row-sub">已选 ${num(n)} 扎</span></div>
      <div class="card"><div class="tbl-wrap cp-scroll"><table class="tbl cv-tbl">
        <thead><tr>${cp.usePicks ? `<th class="cp-ck"><input type="checkbox" aria-label="全选" ${n === cp.bundles.length ? "checked" : ""} onchange="A.cpPickAll(this.checked)"></th>` : ""}
          <th class="num">扎号</th><th class="num">层号</th><th>颜色</th><th>尺码</th><th class="num">件数</th>${cp.perNote ? `<th class="cp-note">备注</th>` : ""}</tr></thead>
        <tbody>${(cp.usePicks ? cp.bundles : cpBundles(cp)).map((b) => `<tr>
          ${cp.usePicks ? `<td class="cp-ck"><input type="checkbox" aria-label="扎号 ${b.bundle_no}" ${cp.picked[b.bundle_no] ? "checked" : ""} onchange="A.cpPick(${b.bundle_no},this.checked)"></td>` : ""}
          <td class="num">${b.bundle_no}</td><td class="num">${esc(b.vat_no || String(b.bundle_no))}</td><td>${esc(b.color || "—")}</td><td>${esc(b.size || "—")}</td><td class="num">${num(b.qty)}</td>
          ${cp.perNote ? `<td class="cp-note"><input class="in" maxlength="60" aria-label="扎号 ${b.bundle_no} 备注" value="${esc(cpNoteOf(cp, b))}" onchange="A.cpNote('${b.id}',this.value)"></td>` : ""}</tr>`).join("")}</tbody>
      </table></div></div></section>` : ""}

    <div class="cf-bar">${cp.ready && cp.ready.note === cp.ticketNote ? `<div class="cf-bar-sum">已排好 <b class="num">${num(cp.ready.count)}</b> 张 × ${cp.ready.copies} 份，点「开始打印」选打印机和纸张</div>
        <button class="btn ghost" onclick="A.cpReset()">重新设置</button>
        <button class="btn" id="do-print-btn" onclick="A.firePrint()">开始打印</button>`
    : `<div class="cf-bar-sum">这次打 <b class="num">${num(n * cp.copies)}</b> 张菲票</div>
        <button class="btn ghost" onclick="go('cutorders')">取消</button>
        <button class="btn" onclick="A.doPrint()" ${n ? "" : "disabled"}>排版并打印</button>`}</div>`;
}
const cpNoteOf = (cp, b) => (cp.notes[b.id] !== undefined ? cp.notes[b.id] : b.note || "");

/* ---- 按钮动作（onclick 里的 A.xxx） ---- */
Object.assign(A, {
  cpSet(k, v) {
    state.cp[k] = (k === "from" || k === "to" || k === "copies") ? Math.max(1, Number(v) || 1) : v;
    if (k === "copies") state.cp.copies = Math.min(10, state.cp.copies);
    // 改了任何设置，上一次排好的内容就作废，必须重新排——否则会印出跟界面对不上的东西
    state.cp.ready = null;
    render();
  },
  cpPick(no, on) { state.cp.picked[no] = on; state.cp.ready = null; render(); },
  cpPickAll(on) { state.cp.picked = on ? Object.fromEntries(state.cp.bundles.map((b) => [b.bundle_no, true])) : {}; state.cp.ready = null; render(); },
  cpNote(id, v) { state.cp.notes[id] = v.trim(); if (state.cp.ready) { state.cp.ready = null; render(); } },
  cpToggle(k) { state.cp[k] = !state.cp[k]; state.cp.ready = null; render(); },
  // 必须是同步函数、直接在 onclick 里调 print()，中间不能有 await——
  // 一旦跨过 await，浏览器就不再认为这是用户手势触发的，又会被当成自动打印拦掉
  firePrint() { window.print(); },
  cpStep(d) { A.cpSet("copies", (Number(state.cp.copies) || 1) + d); },
  cpReset() { state.cp.ready = null; $("print-root").innerHTML = ""; render(); },

  async doPrint() {
    const cp = state.cp;
    const list = cpBundles(cp);
    if (!list.length) return toast(cp.usePicks ? "请勾选要打印的扎" : "这个扎号范围里没有菲票");
    const q = new URLSearchParams(cp.usePicks ? { picks: list.map((b) => b.bundle_no).join(",") } : { from: cp.from, to: cp.to });

    let data;
    try { data = await api("GET", `/cut-orders/${cp.orderId}/print-data?${q}`); }
    catch (e) { return toast((e && e.error) || "取打印数据失败"); }

    const { order: o, processes, bundles } = data;
    const company = cp.companyName || o.company_name || "";
    const copies = Math.max(1, Math.min(10, Number(cp.copies) || 1));

    // 逐个备注打印：这一扎写了就印自己的，没写还是印整张单的
    const noteOf = (b) => (cp.perNote && cpNoteOf(cp, b)) || cp.ticketNote;

    const ticket = (b) => `<div class="ticket${cp.rotate ? " rot" : ""}">
      <div class="tk-top"><span>${esc(company)}</span><span>${esc(o.style_code || o.style_name || "")}</span></div>
      <div class="tk-mid">
        <div class="tk-bundle"><div class="tk-bundle-n">${b.bundle_no}</div><div class="tk-bundle-l">扎号</div></div>
        <div class="tk-qr">${b.qrSvg}</div>
      </div>
      <div class="tk-rows">
        <span>菲票 ${b.ticket_no}</span><span>床次 ${o.bed_no}</span>
        <span>${esc(b.color || "")}</span><span>${esc(b.size || "")}</span>
        <span><b>${num(b.qty)} 件</b></span>
        ${`<span>层号 ${esc(b.vat_no || String(b.bundle_no))}</span>`}
        ${o.doc_no ? `<span>制单 ${esc(o.doc_no)}</span>` : ""}
        ${o.customer ? `<span>${esc(o.customer)}</span>` : ""}
      </div>
      <div class="tk-procs">${processes.map(p =>
        `<span>${esc(p.name)}${cp.showPrice && p.show_price && p.unit_price !== null ? ` ${priceText(p.unit_price)}` : ""}</span>`).join("")}</div>
      ${noteOf(b) ? `<div class="tk-note">${esc(noteOf(b))}</div>` : ""}
    </div>`;

    const design = designedTpl(cp.template);
    const html = [];
    for (const b of bundles) {
      const one = design
        ? ticketHtml(design, { order: o, bundle: b, extra: { note: noteOf(b), companyName: company } },
          { print: true, rotate: cp.rotate })
        : ticket(b);
      for (let i = 0; i < copies; i++) html.push(one);
    }

    const PAGE_SIZES = { label60x40: "60mm 40mm", label80x60: "80mm 60mm", a4grid: "A4" };
    setPageSize(design ? `${design.widthMm}mm ${design.heightMm}mm` : (PAGE_SIZES[cp.template] || "A4"), "0");

    const root = $("print-root");
    root.className = design ? "tpl-designed" : "tpl-" + cp.template;
    root.innerHTML = html.join("");
    toast(`已排版 ${bundles.length} 张菲票 × ${copies} 份`);
    // 不自动 print()：Safari 会拦下非用户手势触发的打印，改成露出按钮让用户点
    state.cp.ready = { count: bundles.length, copies, note: cp.ticketNote };
    render();
    // 滚到按钮那儿，免得用户不知道还要再点一下
    setTimeout(() => { const el = $("do-print-btn"); if (el) el.scrollIntoView({ block: "center", behavior: "smooth" }); }, 80);
  },
});
