"use strict";
// 裁床编菲表单：新建（cutform，id 是款式）、修改（cutedit，id 是裁床单）、复制（带着 state.cfSeed 进 cutform）共用一张。
// 一行 = 一层，一格 = 一扎 = 一张菲票。编号规则跟 server/cutting.js 的 planBundles 必须一致：按列往下编，空格子也占号。

/* ---- 进页面前拉数据 ---- */
const splitOpts = (s) => String(s || "").split(",").map((x) => x.trim()).filter(Boolean);
const optMap = (list) => Object.fromEntries(list.map((x) => [x, true]));
const cfBlank = (st) => ({
  orderId: "", styleId: st.id, bedNo: "", docNo: "", customer: st.customer || "", cutDate: todayStr(), shipDate: daysAgoStr(0),
  orderNo: "", potNo: "", bedNote: "", ticketNote: "", companyName: COMPANY_NAME,
  // 能往表里加的颜色 / 尺码，默认是这个款式的；点一下加一行 / 一列，同一个能加好几次
  color: optMap(splitOpts(st.color)), size: optMap(splitOpts(st.size)),
  rows: [], cols: [], cells: [], startNo: 1, rev: "", legacy: false,
  // 四种填法一次只能开一种；自定义扎号 / 缸号各管各的
  fill: "row", customNo: false, customVat: false
});
// 接口给的裁床表 → 表单。keep=true 是修改原单（扎的 id、扎号、层号都留着），false 是复制（只要件数和自定义的缸号）
function cfFromGrid(g, keep) {
  const custom = g.rows.map((r, i) => (r.vatNo && r.vatNo !== String(i + 1) ? r.vatNo : ""));
  return {
    rows: g.rows.map((r, i) => ({ color: r.color, vatNo: keep ? r.vatNo || (g.legacy ? "" : String(i + 1)) : custom[i], base: "" })),
    cols: g.cols.map((size) => ({ size, mul: "" })),
    cells: g.cells.map((line) => line.map((x) => (x
      ? (keep ? { id: x.id, qty: String(x.qty), no: x.bundle_no, scanned: x.scanned } : { qty: String(x.qty) }) : { qty: "" }))),
    startNo: keep ? g.startNo : 1, customVat: custom.some(Boolean)
  };
}
const cfHead = (o) => ({
  docNo: o.doc_no || "", customer: o.customer || "", orderNo: o.order_no || "", potNo: o.pot_no || "",
  bedNote: o.bed_note || "", ticketNote: o.ticket_note || "", companyName: o.company_name || COMPANY_NAME
});
async function cfLoadBase() {
  const [s, o] = await Promise.all([api("GET", "/styles"), api("GET", "/style-options").catch(() => ({}))]);
  return { styles: s.styles || [], opts: o };
}
LOADERS.cutform = async () => {
  const id = route.id, seq = navSeq, seed = state.cfSeed;
  const [base, bed] = await Promise.all([cfLoadBase(), api("GET", "/cut-orders/next-bed?styleId=" + encodeURIComponent(id))]);
  if (seq !== navSeq) return;
  state.styles = base.styles; setStyleOptions(base.opts);
  const cf = state.cf;
  // 同一个款式来回进出，保留填了一半的内容；换款、换成改单、或者带着复制的单进来就重开一张
  if (!seed && cf && !cf.orderId && cf.styleId === id) return;
  const st = state.styles.find((x) => x.id === id);
  if (!st) { state.cf = null; toast("这个款式不存在或已删除"); return go("styles"); }
  state.cf = Object.assign(cfBlank(st), { bedNo: String(bed.bedNo) });
  if (seed) {
    Object.assign(state.cf, cfHead(seed.order), cfFromGrid(seed.grid, false), { fill: "" });   // 每格件数不一样，默认「行复制」会改一格带歪一行
    state.cfSeed = null;
    cfAddOpts();
  }
};
LOADERS.cutedit = async () => {
  const id = route.id, seq = navSeq;
  const [base, d] = await Promise.all([cfLoadBase(), api("GET", "/cut-orders/" + id)]);
  if (seq !== navSeq) return;
  state.styles = base.styles; setStyleOptions(base.opts);
  const o = d.order, st = state.styles.find((x) => x.id === o.style_id) || { id: o.style_id, code: o.style_code, name: o.style_name };
  // 改了一半没保存的留着（下拉刷新、点通知再回来都会走到这里）；没改过、或者已经被别人改过，就按库里最新的重开
  const cf = state.cf;
  if (cf && cf.orderId === id && !cf.stale && cfDirty()) return;
  state.cf = Object.assign(cfBlank(st), cfHead(o), cfFromGrid(d.grid, true), {
    orderId: id, bedNo: String(o.bed_no), cutDate: o.cut_date || "", shipDate: o.ship_date || "",
    rev: d.rev, legacy: d.grid.legacy, fill: ""
  });
  cfAddOpts();
  state.cf.saved = cfSnap();
};
// 改单时有没有没保存的内容：跟打开那一刻比
const cfSnap = () => { const c = state.cf; return JSON.stringify([c.rows, c.cols, c.cells, c.startNo, c.cutDate, c.shipDate, c.customer, c.ticketNote, CF_TEXTS.map((k) => c[k])]); };
const cfDirty = () => { cfSync(); return !!state.cf.orderId && cfSnap() !== state.cf.saved; };
// 输入框用的是 onchange，用户没失焦时 state 还是旧值，从 DOM 兜一次
const CF_TEXTS = ["bedNo", "docNo", "orderNo", "potNo", "bedNote", "companyName"];
const cfSync = () => CF_TEXTS.forEach((k) => { const el = $("cf-" + k); if (el) state.cf[k] = el.value.trim(); });
// 单子上用到、但款式里没有的颜色 / 尺码，也放进可选里，不然没法再加一行
function cfAddOpts() {
  const cf = state.cf;
  cf.rows.forEach((r) => { cf.color[r.color] = true; });
  cf.cols.forEach((c) => { cf.size[c.size] = true; });
}

/* ---- 计算（跟后端同一套规则） ---- */
const cfQty = (r, c) => Number(state.cf.cells[r][c].qty) || 0;
const cfRowSum = (r) => state.cf.cols.reduce((t, _, c) => t + cfQty(r, c), 0);
const cfColSum = (c) => state.cf.rows.reduce((t, _, r) => t + cfQty(r, c), 0);
const cfTotals = () => {
  const list = state.cf.cells.flat().map((x) => Number(x.qty) || 0).filter(Boolean);
  return { bundles: list.length, qty: list.reduce((a, b) => a + b, 0) };
};
const cfLayer = (r) => state.cf.rows[r].vatNo || (state.cf.legacy ? "" : String(r + 1));
// 每格现在的扎号。新单按位置算；改单时老扎的号不动，新加的格子接在最大号后面
function cfNumbers() {
  const cf = state.cf, n = cf.rows.length;
  const out = cf.cells.map((line, r) => line.map((x, c) => (x.no !== undefined && x.no !== "" ? Number(x.no) : cf.orderId ? null : cf.startNo + c * n + r)));
  if (cf.orderId) {
    let max = Math.max(cf.startNo - 1, ...cf.cells.flat().filter((x) => x.no).map((x) => Number(x.no)));
    cf.cols.forEach((_, c) => cf.rows.forEach((__, r) => { if (out[r][c] === null && cfQty(r, c)) out[r][c] = ++max; }));
  }
  return out;
}

/* ---- 页面渲染 ---- */
const CF_FILLS = [["", "逐格填"], ["row", "行复制"], ["col", "列复制"], ["all", "每扎件数相同"], ["mul", "倍数模式"]];
const CF_FILL_TIP = {
  "": "每一格单独填。", row: "填一格，这一行跟着变成一样的件数。", col: "填一格，这一列跟着变成一样的件数。",
  all: "填一格，整张表都变成一样的件数。", mul: "件数 = 这一行的基数 × 这一列的倍数，自动算好。"
};
const cfNumIn = (attrs, v, label) => `<input class="in num" inputmode="numeric" autocomplete="off" maxlength="8" value="${esc(v)}" aria-label="${esc(label)}" ${attrs}>`;

function cfAddRow(kind) {
  const list = Object.keys(kind === "color" ? state.cf.color : state.cf.size);
  const what = kind === "color" ? "颜色" : "尺码";
  return `<div class="cg-add"><span class="cg-add-l">加${what}</span>${list.length
    ? list.map((v) => `<button type="button" class="chip" onclick="A.cfAdd('${kind}','${jsArg(v)}')">＋ ${esc(v)}</button>`).join("")
    : `<span class="row-sub">先在上面的「款式${what}」里选</span>`}</div>`;
}

function cfGridHtml() {
  const cf = state.cf, mul = cf.fill === "mul", nos = cfNumbers();
  if (!cf.rows.length || !cf.cols.length) {
    const miss = [!cf.rows.length && "颜色", !cf.cols.length && "尺码"].filter(Boolean).join("和");
    const have = [cf.rows.length && `已加 ${cf.rows.length} 行：${cf.rows.map((r) => r.color).join("、")}`,
      cf.cols.length && `已加 ${cf.cols.length} 列：${cf.cols.map((c) => c.size).join("、")}`].filter(Boolean).join("");
    return `<div class="cg-empty">${have ? `<div>${esc(have)}</div>` : ""}<div>点上面的${miss}，${have ? "表格就出来了" : "一个颜色加一行，一个尺码加一列"}</div></div>`;
  }
  const cell = (r, c) => {
    const x = cf.cells[r][c], at = `第 ${r + 1} 行 ${cf.cols[c].size}`;
    const no = cf.customNo
      ? cfNumIn(`data-no="${r},${c}" oninput="A.cfNo(${r},${c},this)" onkeydown="A.cfKey(event)"`, nos[r][c] === null ? "" : nos[r][c], at + " 扎号")
      : `<span class="cg-no" id="cg-no-${r}-${c}">${x.qty && nos[r][c] !== null ? nos[r][c] : ""}</span>`;
    return `<td class="cg-cell${x.scanned ? " scanned" : ""}"${x.scanned ? ` title="已经打过点：不能删，件数不能低于已完成"` : ""}><div class="cg-in${cf.customNo ? " two" : ""}">${no}
      ${cfNumIn(`data-q="${r},${c}" ${mul ? "readonly tabindex=-1" : ""} oninput="A.cfInput(${r},${c},this)" onkeydown="A.cfKey(event)"`, x.qty, at + " 件数")}</div></td>`;
  };
  const lockedRow = (r) => cf.cells[r].some((x) => x.scanned), lockedCol = (c) => cf.cells.some((l) => l[c].scanned);
  const del = (kind, i, label, locked) => `<button type="button" class="cg-x" onclick="A.cfDel('${kind}',${i})" aria-label="删除${esc(label)}"
    title="${locked ? "里面有打过点的扎，不能删" : "删除"}" ${locked ? "disabled" : ""}>×</button>`;
  return `<div class="cg-wrap"><table class="cg">
    <thead><tr><th class="cg-lay">层号</th><th class="cg-color">颜色</th>${mul ? `<th class="cg-base">基数</th>` : ""}
      ${cf.cols.map((x, c) => `<th class="cg-size"><span>${esc(x.size)}</span>${del("size", c, `第 ${c + 1} 列 ${x.size}`, lockedCol(c))}</th>`).join("")}
      <th class="cg-sum">合计</th><th class="cg-del"></th></tr>
      ${mul ? `<tr class="cg-mul"><th class="cg-lay"></th><th class="cg-color">倍数</th><th class="cg-base"></th>
        ${cf.cols.map((x, c) => `<td>${cfNumIn(`data-m="${c}" oninput="A.cfMul('mul',${c},this)" onkeydown="A.cfKey(event)"`, x.mul, x.size + " 倍数")}</td>`).join("")}<td></td><td></td></tr>` : ""}
    </thead>
    <tbody>${cf.rows.map((row, r) => `<tr>
      <td class="cg-lay">${cf.customVat
    ? `<input class="in" value="${esc(cfLayer(r))}" maxlength="64" aria-label="第 ${r + 1} 行缸号" ${cf.legacy ? `placeholder="同扎号"` : ""} onchange="A.cfVat(${r},this.value)">`
    : `<span class="num">${esc(cfLayer(r) || "同扎号")}</span>`}</td>
      <td class="cg-color" title="${esc(row.color)}">${esc(row.color)}</td>
      ${mul ? `<td class="cg-base">${cfNumIn(`data-b="${r}" oninput="A.cfMul('base',${r},this)" onkeydown="A.cfKey(event)"`, row.base, `第 ${r + 1} 行基数`)}</td>` : ""}
      ${cf.cols.map((_, c) => cell(r, c)).join("")}
      <td class="cg-sum num" id="cg-r-${r}">${num(cfRowSum(r))}</td>
      <td class="cg-del">${del("color", r, `第 ${r + 1} 行 ${row.color}`, lockedRow(r))}</td></tr>`).join("")}</tbody>
    <tfoot><tr><th class="cg-lay"></th><th class="cg-color">合计</th>${mul ? "<th></th>" : ""}
      ${cf.cols.map((_, c) => `<td class="num" id="cg-c-${c}">${num(cfColSum(c))}</td>`).join("")}
      <td class="cg-sum num" id="cg-all">${num(cfTotals().qty)}</td><td></td></tr></tfoot>
  </table></div>`;
}

function vCutForm() {
  const cf = state.cf, edit = route.v === "cutedit";
  if (!cf || (edit ? cf.orderId !== route.id : cf.orderId || cf.styleId !== route.id)) return skeletonHtml(5);
  const st = (state.styles || []).find((x) => x.id === cf.styleId) || {};
  const f = (label, key, ph) => `<label class="field"><span>${label}</span>
    <input class="in" id="cf-${key}" value="${esc(cf[key])}" placeholder="${esc(ph || "")}" onchange="A.cfSet('${key}',this.value)"></label>`;
  const req = `<span class="req">*</span>`;
  const t = cfTotals();
  const check = (k, label) => `<label class="chkline"><input type="checkbox" ${cf[k] ? "checked" : ""} onchange="A.cfToggle('${k}')"><span>${label}</span></label>`;
  return `<section class="group"><div class="card cf-style">
      ${styleThumbHtml(st.id, st.image, st.image_count)}
      <div class="cf-style-main"><b>${esc(st.code || "—")}</b><span>${esc(st.name || "")}</span></div>
      ${kv("工序", `${num(st.process_count || 0)} 道`)}${st.total_price === null || st.total_price === undefined ? "" : kv("工价", `${Number(st.total_price).toFixed(4)} 元`)}
    </div></section>

    <section class="group">
      <div class="group-title">工菲信息</div>
      <div class="card cf-grid">
        <label class="field"><span>床次${req}</span>
          <input class="in num" id="cf-bedNo" inputmode="numeric" value="${esc(cf.bedNo)}" onchange="A.cfSet('bedNo',this.value)"></label>
        <label class="field"><span>裁床日期${req}</span>${dateFieldHtml("cf-cutDate", cf.cutDate, "A.cfSet('cutDate',this.value)")}</label>
        <label class="field"><span>发货时间${req}</span>${dateFieldHtml("cf-shipDate", cf.shipDate, "A.cfSet('shipDate',this.value)")}</label>
        ${f("制单号", "docNo")}
        ${f("订单号", "orderNo")}
        ${f("锅号", "potNo")}
        ${f("公司名称", "companyName", "会印在每张菲票上")}
        ${f("款式备注", "bedNote")}
        ${optPickerHtml("customer")}${optPickerHtml("ticketNote")}
        ${optPickerHtml("color")}${optPickerHtml("size")}
      </div>
    </section>

    <section class="group">
      <div class="group-title">裁床表</div>
      <div class="card cg-card">
        ${cfAddRow("color")}${cfAddRow("size")}
        <div class="cg-tools">
          <div class="seg">${CF_FILLS.map(([k, label]) => `<button type="button" class="${cf.fill === k ? "on" : ""}" aria-pressed="${cf.fill === k}"
            onclick="A.cfFill('${k}')">${label}</button>`).join("")}</div>
          ${check("customNo", "自定义扎号")}${check("customVat", "自定义缸号（层号）")}
          <label class="cg-start">从 <input class="in num" inputmode="numeric" value="${esc(cf.startNo)}" aria-label="起始扎号" onchange="A.cfStart(this.value)"> 扎起</label>
          ${edit ? `<button type="button" class="btn ghost mini" onclick="A.cfRenumber()">重新编号</button>` : ""}
          <button type="button" class="btn ghost mini" onclick="A.cfClear()" ${cf.rows.length || cf.cols.length ? "" : "disabled"}>清空裁床表</button>
        </div>
        <div class="mx-hint">${CF_FILL_TIP[cf.fill]}一行是一层，一格是一扎、打一张菲票；格子左边的小字是扎号。${edit ? "原来的扎号不会变，新加的接着往后编。" : ""}</div>
        ${cfGridHtml()}
      </div>
    </section>

    <div class="cf-bar"><div class="cf-bar-sum">总扎数 <b class="num" id="cf-tb">${num(t.bundles)}</b>　总数 <b class="num" id="cf-tq">${num(t.qty)}</b> 件</div>
      <button class="btn ghost" onclick="A.cfCancel()">取消</button>
      <button class="btn" onclick="A.cfSubmit()">${edit ? "保存修改" : "保存"}</button></div>`;
}

/* ---- 按钮动作（onclick 里的 A.xxx） ---- */
// 打字时不整页重画（会丢光标、打断连续录入），只改动到的格子和合计
function cfPaint(except) {
  const cf = state.cf, nos = cfNumbers();
  document.querySelectorAll(".cg input[data-q]").forEach((el) => {
    const [r, c] = el.dataset.q.split(",").map(Number);
    if (el !== except && el.value !== cf.cells[r][c].qty) el.value = cf.cells[r][c].qty;
    const tag = $(`cg-no-${r}-${c}`);
    if (tag) tag.textContent = cf.cells[r][c].qty && nos[r][c] !== null ? nos[r][c] : "";
  });
  document.querySelectorAll(".cg input[data-no]").forEach((el) => {
    const [r, c] = el.dataset.no.split(",").map(Number);
    if (el !== except) el.value = nos[r][c] === null ? "" : nos[r][c];
  });
  cf.rows.forEach((_, r) => { $("cg-r-" + r).textContent = num(cfRowSum(r)); });
  cf.cols.forEach((_, c) => { $("cg-c-" + c).textContent = num(cfColSum(c)); });
  const t = cfTotals();
  $("cg-all").textContent = $("cf-tq").textContent = num(t.qty);
  $("cf-tb").textContent = num(t.bundles);
}
// 只留数字，去掉前面的 0；中文输入法打出来的全角数字也认
const cfDigits = (el) => {
  const v = el.value.normalize("NFKC").replace(/\D/g, "").replace(/^0+/, "");
  if (el.value !== v) el.value = v;
  return v;
};
// 行列一动，自定义扎号就按新位置重编（改原单时例外：老扎的号已经印在票上了）
const cfResetNos = () => { if (!state.cf.orderId) state.cf.cells.flat().forEach((x) => { delete x.no; }); };
const cfSameLine = (kind, r, c, r2, c2) => kind === "all" || (kind === "row" ? r2 === r : c2 === c);

Object.assign(A, {
  cfSet(k, v) { state.cf[k] = String(v).trim(); },
  cfAdd(kind, encV) {
    const v = decodeURIComponent(encV), cf = state.cf;
    if (kind === "color") {
      // 改单时新加的一层接着最大的层号，不跟老层撞
      const vat = cf.orderId && !cf.legacy ? String(Math.max(0, ...cf.rows.map((r) => Number(r.vatNo) || 0)) + 1) : "";
      cf.rows.push({ color: v, vatNo: vat, base: "" }); cf.cells.push(cf.cols.map(() => ({ qty: "" })));
    } else { cf.cols.push({ size: v, mul: "" }); cf.cells.forEach((l) => l.push({ qty: "" })); }
    cfResetNos(); render();
  },
  cfDel(kind, i) {
    const cf = state.cf;
    if (kind === "color") { cf.rows.splice(i, 1); cf.cells.splice(i, 1); }
    else { cf.cols.splice(i, 1); cf.cells.forEach((l) => l.splice(i, 1)); }
    cfResetNos(); render();
  },
  cfInput(r, c, el) {
    const cf = state.cf, v = cfDigits(el);
    cf.cells[r][c].qty = v;
    if (cf.fill && cf.fill !== "mul") cf.cells.forEach((l, r2) => l.forEach((x, c2) => { if (cfSameLine(cf.fill, r, c, r2, c2)) x.qty = v; }));
    cfPaint(el);
  },
  cfMul(which, i, el) {
    const cf = state.cf, v = cfDigits(el);
    (which === "mul" ? cf.cols : cf.rows)[i][which] = v;
    cf.cells.forEach((l, r) => l.forEach((x, c) => {
      if ((which === "mul" ? c : r) === i) x.qty = String((Number(cf.rows[r].base) || 0) * (Number(cf.cols[c].mul) || 0) || "");
    }));
    cfPaint(el);
  },
  cfNo(r, c, el) { state.cf.cells[r][c].no = cfDigits(el); },
  cfVat(r, v) { state.cf.rows[r].vatNo = String(v).trim(); render(); },
  // 回车 / 上下键在同一列里走，跟表格软件一样；走到底接下一列
  cfKey(e) {
    const step = e.key === "ArrowUp" ? -1 : e.key === "ArrowDown" || isEnter(e) ? 1 : 0;
    if (!step) return;
    e.preventDefault();
    const k = ["q", "no", "m", "b"].find((x) => e.target.dataset[x] !== undefined);
    const cf = state.cf, [a, b] = e.target.dataset[k].split(",").map(Number);
    let next;
    if (b === undefined) next = a + step;
    else {
      let r = a + step, c = b;
      if (r >= cf.rows.length) { r = 0; c++; } else if (r < 0) { r = cf.rows.length - 1; c--; }
      next = r + "," + c;
    }
    const el = document.querySelector(`.cg input[data-${k}="${next}"]`);
    if (el) { el.focus(); el.select(); }
  },
  cfFill(k) { state.cf.fill = k; render(); },
  cfToggle(k) {
    const cf = state.cf;
    cf[k] = !cf[k];
    if (!cf[k] && !cf.orderId) { if (k === "customNo") cfResetNos(); else cf.rows.forEach((r) => { r.vatNo = ""; }); }
    render();
  },
  cfStart(v) { state.cf.startNo = Math.min(1e7, Math.max(1, Math.floor(Number(v)) || 1)); cfResetNos(); render(); },
  cfRenumber() {
    modal({
      title: "重新编号", okText: "重新编号",
      body: `扎号从 ${state.cf.startNo} 起按列重新排，层号按行重新排。已经打印的菲票会跟系统对不上，保存后要重新打印。`,
      onOk: () => {
        const cf = state.cf;
        cf.cols.forEach((_, c) => cf.rows.forEach((__, r) => { cf.cells[r][c].no = cf.startNo + c * cf.rows.length + r; }));
        if (!cf.legacy) cf.rows.forEach((x, i) => { x.vatNo = String(i + 1); });
        render();
      }
    });
  },
  cfClear() {
    const cf = state.cf, stuck = cf.cells.flat().some((x) => x.scanned);
    if (stuck) return toast("里面有打过点的扎，不能整张清空");
    const clear = () => { Object.assign(cf, { rows: [], cols: [], cells: [] }); render(); };
    if (!cfTotals().bundles) return clear();
    modal({ title: "清空裁床表", danger: true, okText: "清空", body: "表里的颜色、尺码和件数都会清掉。", onOk: clear });
  },
  cfCancel() {
    const edit = !!state.cf.orderId, leave = () => { state.cf = null; go(edit ? "cutorders" : "styles"); };
    if (!cfDirty()) return leave();
    modal({ title: "放弃修改", danger: true, okText: "放弃", cancelText: "继续改", body: "这张单的修改还没保存，现在离开就没了。", onOk: leave });
  },
  cfSubmit() {
    return guard("cfSubmit", async () => {
      const cf = state.cf;
      cfSync();
      if (!(Number(cf.bedNo) >= 1)) return toast("请填写床次");
      if (!cf.cutDate) return toast("请选择裁床日期");
      if (!cf.shipDate) return toast("请选择发货时间");
      if (!cf.rows.length || !cf.cols.length) return toast("请先给裁床表加颜色和尺码");
      if (!cfTotals().bundles) return toast("裁床表还没填件数");
      const nos = cfNumbers(), fixed = cf.customNo || cf.orderId;
      if (cf.customNo && cf.cells.some((l, r) => l.some((x, c) => cfQty(r, c) && !nos[r][c]))) return toast("有的扎还没填扎号");
      const body = {
        bedNo: Number(cf.bedNo), docNo: cf.docNo, customer: cf.customer, cutDate: cf.cutDate, shipDate: cf.shipDate,
        orderNo: cf.orderNo, potNo: cf.potNo, bedNote: cf.bedNote, ticketNote: cf.ticketNote, companyName: cf.companyName,
        rows: cf.rows.map((r) => ({ color: r.color, vatNo: r.vatNo })), cols: cf.cols.map((c) => c.size), startNo: cf.startNo,
        cells: cf.cells.map((l, r) => l.map((x, c) => (cfQty(r, c) ? { id: x.id, qty: cfQty(r, c), no: fixed ? nos[r][c] : undefined } : null)))
      };
      try {
        const r = cf.orderId ? await api("PATCH", "/cut-orders/" + cf.orderId, Object.assign(body, { rev: cf.rev }))
          : await api("POST", "/cut-orders", Object.assign(body, { styleId: cf.styleId }));
        const n = r.tickets ? r.tickets.added + r.tickets.reprint : 0;
        toast(!cf.orderId ? `已生成 ${r.order.total_bundles} 张菲票，共 ${num(r.order.total_qty)} 件`
          : n ? `已保存，有 ${n} 张菲票是新的或改过，记得重新打印` : "已保存");
        state.cf = null;                 // 用完就丢，下次进来是干净的表单
        go("cutview", r.order.id);
      } catch (e) { cf.stale = !!(e && e.stale); toast((e && e.error) || "保存失败"); }
    });
  },
});
