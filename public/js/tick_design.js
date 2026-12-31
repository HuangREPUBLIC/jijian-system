"use strict";
// 菲票设计器：在一块按毫米算的画布上摆字段框，存成模板；打印菲票时按模板排版（见 cut_print.js）。
// 画布坐标一律用毫米存，只在画的时候乘 PX_PER_MM 换成像素——换了缩放比例、换了纸张尺寸，模板都不用改。

const PX_PER_MM = 4;
// 系统字段：key 是存进模板的名字，打印时由 ticketFieldValue() 换成真数据；sample 是设计器里的占位示意
const TICKET_FIELDS = [
  ["styleCode", "款号", "ABC123"], ["styleName", "款名", "我是款名"],
  ["bundleNo", "扎号", "3"], ["qty", "数量", "123"],
  ["size", "尺码", "XXL"], ["color", "颜色", "红色"],
  ["bedNo", "床次", "2"], ["vatNo", "层号（缸号）", "2"], ["potNo", "锅号", "6"],
  ["totalBundles", "总扎数", "123"], ["totalQty", "总裁数", "132"],
  ["cutDate", "裁床日期", "2026-01-02"], ["shipDate", "交货日期", "2026-01-09"],
  ["ticketNote", "菲票备注", "我是菲票备注"], ["ticketNo", "菲票编号", "100023"],
  ["orderNo", "订单号", "D-77"], ["docNo", "制单号", "ZD-88"],
  ["companyName", "公司名称", "我是公司名称"], ["note", "备注", "手工打字"]
];
const FIELD_LABEL = Object.fromEntries(TICKET_FIELDS.map(([k, label]) => [k, label]));
const FIELD_SAMPLE = Object.fromEntries(TICKET_FIELDS.map(([k, , s]) => [k, s]));
const PAPERS = [["none", "无孔纸"], ["holeBottom", "孔先出（孔在底部）"], ["holeTop", "孔后出（孔在顶部）"]];

const blankTpl = () => ({ id: "", name: "", widthMm: 40, heightMm: 60, paper: "none", items: [] });

// 字体名直接拼进 style 属性，必须先洗一遍：只留字母数字、中文、空格、逗号、连字符和引号，
// 否则导入一份坏 JSON 就能往内联样式里塞别的声明
const safeFont = (v) => String(v || "").replace(/[^\w一-龥 ,'"-]/g, "").slice(0, 60);

/* ---- 进页面前拉数据 ---- */
LOADERS.tickdesign = async () => {
  const r = await api("GET", "/ticket-templates");
  const td = state.td;
  td.list = r.list || []; td.defaultId = r.defaultId || "";
  // 从模板列表点「编辑」进来的那份要保住，别被这次刷新顶掉
  if (!td.draft) td.draft = blankTpl();
};

/* ---- 页面渲染 ---- */
function vTickDesign() {
  const td = state.td;
  if (td.list === null || !td.draft) return skeletonHtml(4);   // 打印菲票页也会填 list，那时还没有画布
  return `<section class="group"><div class="seg">
      <button class="${td.tab === "list" ? "" : "on"}" onclick="A.tdTab('design')">菲票模板设计</button>
      <button class="${td.tab === "list" ? "on" : ""}" onclick="A.tdTab('list')">模板列表</button>
    </div></section>
    ${td.tab === "list" ? tdListHtml() : tdDesignHtml()}`;
}

/* ---------- 模板列表：每份模板画一张缩略预览 ---------- */
function tdListHtml() {
  const td = state.td;
  if (!td.list.length) return `<section class="group"><div class="card">${
    emptyHtml("还没有菲票模板，去「菲票模板设计」画一张", "processes")}</div></section>`;
  return `<section class="group"><div class="td-gallery">${td.list.map((t) => `<div class="td-gcard">
      <div class="td-gprev">${ticketHtml(t, null, { scale: 3, sample: true })}</div>
      <div class="td-gname">${esc(t.name)}${t.id === td.defaultId ? ` <span class="tag">默认</span>` : ""}</div>
      <div class="td-gsub">${t.widthMm} × ${t.heightMm} mm · ${t.items.length} 个组件</div>
      <div class="td-gacts">
        <button class="act-btn" onclick="A.tdEdit('${t.id}')">编辑</button>
        ${t.id === td.defaultId ? "" : `<button class="act-btn ghost" onclick="A.tdSetDefault('${t.id}')">设为默认</button>`}
        <button class="act-btn danger" onclick="A.tdDel('${t.id}')">删除</button>
      </div>
    </div>`).join("")}</div></section>`;
}

/* ---------- 设计器：左边组件、中间画布、右边属性 ---------- */
function tdDesignHtml() {
  const d = state.td.draft;
  const sel = state.td.sel;
  const chip = (label, onclick, cls) => `<button class="td-chip${cls ? " " + cls : ""}" onclick="${onclick}">${esc(label)}</button>`;
  return `<div class="td-wrap">
    <aside class="td-side card">
      <div class="td-side-t">系统字段</div>
      <div class="td-chips">${TICKET_FIELDS.map(([k, label]) => chip(label, `A.tdAdd('field','${k}')`)).join("")}</div>
      <div class="td-side-t">基础组件</div>
      <div class="td-chips">
        ${chip("文本", "A.tdAdd('text')", "alt")}
        ${chip("线条", "A.tdAdd('line')", "alt")}
        ${chip("裁剪", "A.tdAdd('cut')", "alt")}
        ${chip("二维码", "A.tdAdd('qr')", "alt")}
      </div>
    </aside>

    <div class="td-mid">
      <div class="td-bar">
        <input class="in" id="td-name" value="${esc(d.name)}" placeholder="模板名称" onchange="A.tdSetName(this.value)">
        <button class="act-btn" ${sel === null ? "disabled" : ""} onclick="A.tdDup()">复制</button>
        <button class="act-btn danger" ${sel === null ? "disabled" : ""} onclick="A.tdRm()">删除</button>
        <button class="act-btn ghost" ${d.items.length ? "" : "disabled"} onclick="A.tdClear()">清空</button>
      </div>
      <div class="td-stage">
        <div class="td-canvas" id="td-canvas"
          style="width:${d.widthMm * PX_PER_MM}px;height:${d.heightMm * PX_PER_MM}px"
          onpointerdown="A.tdCanvasDown(event)">
          ${d.paper !== "none" ? `<div class="td-holes ${d.paper === "holeTop" ? "top" : "bottom"}"></div>` : ""}
          ${d.items.map((it, i) => tdItemHtml(it, i, i === sel)).join("")}
        </div>
      </div>
      <div class="td-hint">点组件后可拖动；右下角小方块拉伸；选中后按 Delete 键删除</div>
      <div class="td-foot">
        <button class="btn" onclick="A.tdSave()">${d.id ? "保存修改" : "保存为新模板"}</button>
        ${d.id ? `<button class="btn ghost" onclick="A.tdNew()">新建模板</button>` : ""}
        <button class="btn ghost" onclick="A.tdExport()">导出 JSON</button>
        <button class="btn ghost" onclick="A.tdImport()">导入 JSON</button>
      </div>
    </div>

    <aside class="td-side card">
      <div class="td-side-t">画布尺寸</div>
      <div class="td-grid2">
        ${tdNum("宽 (mm)", d.widthMm, "A.tdCanvas('widthMm',this.value)")}
        ${tdNum("高 (mm)", d.heightMm, "A.tdCanvas('heightMm',this.value)")}
      </div>
      <label class="field"><span>纸张类型</span>
        ${selectHtml("td-paper", PAPERS, d.paper, "A.tdCanvas('paper',this.value)")}</label>
      <div class="td-side-t">组件属性</div>
      ${sel === null ? `<div class="empty">点画布上的一个组件来编辑</div>` : tdPropsHtml(d.items[sel])}
    </aside>
  </div>`;
}

const tdNum = (label, v, on) => `<label class="field"><span>${esc(label)}</span>
  <input class="in" type="number" step="0.5" value="${esc(v)}" onchange="${on}"></label>`;

function tdItemHtml(it, i, on) {
  const st = `left:${it.x * PX_PER_MM}px;top:${it.y * PX_PER_MM}px;` +
    `width:${it.w * PX_PER_MM}px;height:${it.h * PX_PER_MM}px`;
  return `<div class="td-item${on ? " on" : ""}" style="${st}" data-i="${i}">
    <div class="td-item-in">${itemInnerHtml(it, null, { sample: true })}</div>
    ${on ? `<span class="td-handle" data-i="${i}" data-rs="1"></span>` : ""}
  </div>`;
}

function tdPropsHtml(it) {
  const set = (k) => `A.tdProp('${k}',this.value)`;
  return `<div class="td-grid2">
      ${tdNum("X (mm)", it.x, set("x"))}${tdNum("Y (mm)", it.y, set("y"))}
      ${tdNum("宽 (mm)", it.w, set("w"))}${tdNum("高 (mm)", it.h, set("h"))}
    </div>
    <label class="field"><span>类型</span>
      <input class="in" value="${esc(it.type === "field" ? "系统字段 · " + (FIELD_LABEL[it.field] || "") : { text: "文本", line: "线条", qr: "二维码" }[it.type])}" disabled></label>
    ${it.type === "line" ? "" : `
      <label class="field"><span>${it.type === "field" ? "前缀文字（印在值前面）" : it.type === "qr" ? "（二维码内容固定为菲票号）" : "内容"}</span>
        <input class="in" value="${esc(it.text)}" ${it.type === "qr" ? "disabled" : ""} onchange="${set("text")}"></label>`}
    ${it.type === "field" || it.type === "text" ? `
      <div class="td-grid2">
        ${tdNum("字号 (px)", it.fontSize, set("fontSize"))}
        <label class="field"><span>对齐</span>
          ${selectHtml("td-align", [["left", "左"], ["center", "中"], ["right", "右"]], it.align, set("align"))}</label>
      </div>
      <label class="field"><span>字体（留空用系统默认）</span>
        <input class="in" value="${esc(it.font || "")}" placeholder="例如：SimHei、Times New Roman"
          onchange="${set("font")}"></label>
      <div class="field"><label class="chkline">
        <input type="checkbox" ${it.bold ? "checked" : ""} onchange="A.tdProp('bold',this.checked)">
        <span>加粗</span></label></div>` : ""}`;
}

/* ---------- 一张菲票：设计器预览、模板列表缩略图、打印页共用这一套 ----------
 * data 为 null 时画示意值（设计器里看布局），有 data 时画真数据（打印）。 */
function itemInnerHtml(it, data, opt) {
  const o = opt || {};
  if (it.type === "line") return `<i class="tk-line"></i>`;
  if (it.type === "qr") return (data && data.bundle && data.bundle.qrSvg) || `<i class="tk-qr-ph"></i>`;
  const val = it.type === "field"
    // 以前没有层号这个字段，模板里是拿扎号写成「层号:」凑的，认出来按真的层号印
    ? (data ? ticketFieldValue(it.field === "bundleNo" && /层号/.test(it.text || "") ? "vatNo" : it.field, data) : (o.sample ? FIELD_SAMPLE[it.field] : ""))
    : "";
  const txt = (it.text || "") + (it.type === "field" ? String(val === null || val === undefined ? "" : val) : "");
  const font = safeFont(it.font);
  return `<span style="font-size:${it.fontSize}px;font-weight:${it.bold ? 700 : 400};
    ${font ? `font-family:${font};` : ""}text-align:${it.align};display:block;width:100%;line-height:1.15">${esc(txt)}</span>`;
}

function ticketHtml(tpl, data, opt) {
  const o = opt || {};
  const k = o.scale || PX_PER_MM;                 // 预览用小一点的比例；打印用 mm 直接出（scale=null）
  const mm = o.print
    ? (v) => v + "mm"
    : (v) => (v * k) + "px";
  return `<div class="tk-sheet${o.rotate ? " rot" : ""}" style="width:${mm(tpl.widthMm)};height:${mm(tpl.heightMm)}">
    ${tpl.items.map((it) => `<div class="tk-el" style="left:${mm(it.x)};top:${mm(it.y)};width:${mm(it.w)};height:${mm(it.h)}">
      ${itemInnerHtml(it, data, o)}</div>`).join("")}
  </div>`;
}

// 模板里的字段名 → 打印数据里的真值。print-data 接口给的是 { order, bundle, extra }
function ticketFieldValue(field, d) {
  const o = d.order || {}, b = d.bundle || {}, x = d.extra || {};
  switch (field) {
    case "styleCode": return o.style_code || "";
    case "styleName": return o.style_name || "";
    case "bundleNo": return b.bundle_no;
    case "potNo": return o.pot_no || "";
    case "qty": return b.qty;
    case "size": return b.size || "";
    case "color": return b.color || "";
    case "bedNo": return o.bed_no;
    case "vatNo": return b.vat_no || b.bundle_no;   // 以前建的单没有层号，那时票上印的就是扎号
    case "totalBundles": return o.total_bundles;
    case "totalQty": return o.total_qty;
    case "cutDate": return o.cut_date || "";
    case "shipDate": return o.ship_date || "";
    case "ticketNote": return x.note || "";
    case "ticketNo": return b.ticket_no;
    case "orderNo": return o.order_no || "";
    case "docNo": return o.doc_no || "";
    case "companyName": return x.companyName || o.company_name || "";
    case "note": return b.note || "";
    default: return "";
  }
}

/* ---- 按钮动作（onclick 里的 A.xxx） ---- */
// 新组件默认落在左上角往里 5mm 处，宽高按类型给个能看清的起始值
const NEW_ITEM = {
  field: { w: 24, h: 4.5, fontSize: 10 },
  text: { w: 24, h: 4.5, fontSize: 10 },
  line: { w: 30, h: 0.4, fontSize: 10 },
  // 裁剪就是一个预置「×」的大号文本，印在要剪开的位置
  cut: { w: 6, h: 8, fontSize: 22 },
  qr: { w: 14, h: 14, fontSize: 10 }
};

Object.assign(A, {
  tdTab(tab) { state.td.tab = tab; state.td.sel = null; render(); },
  tdSetName(v) { state.td.draft.name = v; },

  tdAdd(type, field) {
    const d = state.td.draft, base = NEW_ITEM[type];
    d.items.push(Object.assign({
      type: type === "cut" ? "text" : type, field: field || null, x: 5, y: 5,
      bold: false, align: type === "cut" ? "center" : "left", font: "",
      text: type === "field" ? FIELD_LABEL[field] + "：" : type === "cut" ? "×" : type === "text" ? "文本" : ""
    }, base));
    state.td.sel = d.items.length - 1;
    render();
  },
  tdRm() {
    const td = state.td;
    if (td.sel === null) return;
    td.draft.items.splice(td.sel, 1); td.sel = null; render();
  },
  tdDup() {
    const td = state.td;
    if (td.sel === null) return;
    const c = Object.assign({}, td.draft.items[td.sel]);
    c.x = Math.min(td.draft.widthMm - c.w, c.x + 2); c.y = Math.min(td.draft.heightMm - c.h, c.y + 2);
    td.draft.items.push(c); td.sel = td.draft.items.length - 1; render();
  },
  tdClear() {
    modal({ title: "清空画布", body: "画布上的组件会全部删掉。", danger: true, okText: "清空",
      onOk: () => { state.td.draft.items = []; state.td.sel = null; render(); return true; } });
  },

  tdProp(k, v) {
    const it = state.td.draft.items[state.td.sel];
    if (!it) return;
    if (k === "bold") it.bold = !!v;
    else if (k === "font") it.font = safeFont(v);
    else if (k === "text" || k === "align") it[k] = v;
    else it[k] = Math.max(k === "fontSize" ? 4 : 0, Number(v) || 0);
    clampItem(it, state.td.draft);
    render();
  },
  tdCanvas(k, v) {
    const d = state.td.draft;
    if (k === "paper") d.paper = v;
    else d[k] = Math.min(300, Math.max(10, Number(v) || 10));
    // 画布改小了要把越界的组件收回来，否则保存时后端夹一次、界面上又是另一个样子
    d.items.forEach((it) => clampItem(it, d));
    render();
  },

  /* 画布上的拖动与拉伸：pointer 事件一套管鼠标和手指 */
  tdCanvasDown(e) {
    const hit = e.target.closest("[data-i]");
    if (document.activeElement) document.activeElement.blur();   // 属性框里没提交的字先存进原来那个组件，再换选中
    const canvas = $("td-canvas");
    if (!hit) { if (state.td.sel !== null) { state.td.sel = null; render(); } return; }
    const i = Number(hit.dataset.i);
    const resizing = hit.dataset.rs === "1";
    if (state.td.sel !== i) { state.td.sel = i; render(); }
    const it = state.td.draft.items[i];
    const start = { x: e.clientX, y: e.clientY, ix: it.x, iy: it.y, iw: it.w, ih: it.h };
    const el = canvas.querySelector(`.td-item[data-i="${i}"]`);
    e.preventDefault();

    const move = (ev) => {
      const dx = (ev.clientX - start.x) / PX_PER_MM, dy = (ev.clientY - start.y) / PX_PER_MM;
      if (resizing) { it.w = Math.max(1, start.iw + dx); it.h = Math.max(0.3, start.ih + dy); }
      else { it.x = start.ix + dx; it.y = start.iy + dy; }
      clampItem(it, state.td.draft);
      // 拖动中只改这一个元素的 style，不整页重绘——重绘会把正在拖的节点换掉，手感会断
      if (el) {
        el.style.left = it.x * PX_PER_MM + "px"; el.style.top = it.y * PX_PER_MM + "px";
        el.style.width = it.w * PX_PER_MM + "px"; el.style.height = it.h * PX_PER_MM + "px";
      }
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      render();                                  // 松手才重绘，右侧属性面板的数字这时跟上
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  },

  /* 存取 */
  tdNew() { state.td.draft = blankTpl(); state.td.sel = null; state.td.tab = "design"; render(); },
  tdEdit(id) {
    const t = (state.td.list || []).find((x) => x.id === id);
    if (!t) return;
    state.td.draft = JSON.parse(JSON.stringify(t));
    state.td.sel = null; state.td.tab = "design"; render();
  },
  async tdSave() {
    const d = state.td.draft;
    if (!String(d.name || "").trim()) return toast("请先填模板名称");
    if (!d.items.length) return toast("画布上还没有组件");
    const r = await run(() => api("POST", "/ticket-templates", d), d.id ? "已保存" : "已新建模板");
    if (r && r.template) state.td.draft = JSON.parse(JSON.stringify(r.template));
    render();
  },
  tdSetDefault(id) { run(() => api("POST", `/ticket-templates/${id}/default`), "已设为默认"); },
  tdDel(id) {
    const t = (state.td.list || []).find((x) => x.id === id);
    modal({ title: "删除菲票模板", danger: true, okText: "删除",
      body: `确定删掉「${t ? t.name : "该模板"}」吗？正在用它打印的裁床单会退回默认模板。`,
      onOk: () => {
        run(async () => {
          await api("DELETE", "/ticket-templates/" + id);
          if (state.td.draft.id === id) state.td.draft = blankTpl();
        }, "已删除");
        return true;
      } });
  },

  // 导出/导入走剪贴板和文本框，不碰文件下载：手机浏览器下载 json 很难用
  tdExport() {
    const d = state.td.draft;
    const json = JSON.stringify({ name: d.name, widthMm: d.widthMm, heightMm: d.heightMm, paper: d.paper, items: d.items }, null, 2);
    modal({ title: "导出 JSON", okText: "复制", cancelText: "关闭",
      html: `<label class="m-field"><span>整段复制走，导入时粘回去</span>
        <textarea class="in" id="td-json" rows="10" readonly>${esc(json)}</textarea></label>`,
      onOk: () => {
        const el = $("td-json");
        el.select();
        (navigator.clipboard ? navigator.clipboard.writeText(json) : Promise.reject())
          .then(() => toast("已复制")).catch(() => toast("复制失败，手动选中复制"));
        return false;                            // 不关弹窗，复制失败时还能手动选
      } });
  },
  tdImport() {
    modal({ title: "导入 JSON", okText: "导入",
      html: `<label class="m-field"><span>把导出的 JSON 粘进来</span>
        <textarea class="in" id="td-json" rows="10" placeholder='{"name":"...","items":[...]}'></textarea></label>`,
      onOk: () => {
        let o;
        try { o = JSON.parse(val("td-json")); } catch (e) { toast("不是合法的 JSON"); return false; }
        const tpl = readTpl(o);
        if (!tpl) { toast("里面没有能用的菲票组件"); return false; }
        const lost = o.items.length - tpl.items.length;
        state.td.draft = tpl; state.td.sel = null; state.td.tab = "design"; render();
        toast(lost ? `已导入，有 ${lost} 个组件认不出来或超过 60 个，没带进来` : "已导入，确认后点保存");
        return true;
      } });
  }
});

// 粘进来的 JSON → 模板。只取认识的字段和类型，规则跟后端 cleanTicketTpl 一样，不然屏幕上看着对、存完变样。
// 不带 id：导入的是一份新模板，免得一导入就把正在画的那份覆盖了
function readTpl(o) {
  const n = (v, dflt, min, max) => Math.min(max, Math.max(min, v === null || v === "" || !isFinite(v) ? dflt : Number(v)));
  const raw = (o && Array.isArray(o.items) ? o.items : [])
    .filter((it) => it && ["field", "text", "line", "qr"].includes(it.type) && (it.type !== "field" || FIELD_LABEL[it.field]))
    .slice(0, 60);
  if (!raw.length) return null;
  const d = Object.assign(blankTpl(), {
    name: String(o.name || "").slice(0, 40), widthMm: n(o.widthMm, 40, 10, 300), heightMm: n(o.heightMm, 60, 10, 300),
    paper: PAPERS.some(([k]) => k === o.paper) ? o.paper : "none"
  });
  d.items = raw.map((it) => {
    const base = NEW_ITEM[it.type];
    const x = {
      type: it.type, field: it.type === "field" ? it.field : null,
      x: n(it.x, 0, 0, 300), y: n(it.y, 0, 0, 300), w: n(it.w, base.w, 1, 300), h: n(it.h, base.h, 0.3, 300),
      text: String(it.text || "").slice(0, 120), fontSize: n(it.fontSize, 9, 4, 72), bold: !!it.bold,
      font: safeFont(it.font), align: ["left", "center", "right"].includes(it.align) ? it.align : "left"
    };
    clampItem(x, d);
    return x;
  });
  return d;
}

// 组件不能跑到画布外面：拖到边上就贴边停住
function clampItem(it, d) {
  it.w = Math.min(d.widthMm, Math.max(1, it.w));
  it.h = Math.min(d.heightMm, Math.max(0.3, it.h));
  it.x = Math.min(d.widthMm - it.w, Math.max(0, it.x));
  it.y = Math.min(d.heightMm - it.h, Math.max(0, it.y));
  // 存成 0.1mm 精度，JSON 里不要一串浮点尾巴
  ["x", "y", "w", "h"].forEach((k) => { it[k] = Math.round(it[k] * 10) / 10; });
}
