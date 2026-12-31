"use strict";
// 操作记录：谁在什么时候改了什么。按场景 / 关键词 / 时间筛，分页看。

/* ---- 进页面前拉数据 ---- */
const OP_RANGES = [["7", "近 7 天"], ["30", "近 1 个月"], ["90", "近 3 个月"], ["", "自定义"]];

LOADERS.oplog = async () => {
  const o = state.op;
  // 快捷区间每次进来都按今天重算，页面开着过了夜也不会停在昨天
  if (o.range) { o.from = daysAgoStr(Number(o.range)); o.to = todayStr(); }
  const q = new URLSearchParams();
  if (o.type) q.set("type", o.type);
  if (o.scene) q.set("scene", o.scene);
  if (o.kw.trim()) q.set("kw", o.kw.trim());
  if (o.from) q.set("from", o.from);
  if (o.to) q.set("to", o.to);
  q.set("page", o.page);
  const r = await api("GET", "/operations?" + q.toString());
  o.list = r.logs || []; o.total = r.total || 0; o.pageSize = r.pageSize || 50; o.scenes = r.scenes || []; o.types = r.types || [];
};

/* ---- 页面渲染 ---- */
function vOplog() {
  const o = state.op;
  const chip = (k, t) => `<button class="${o.range === k ? "on" : ""}" onclick="A.setOpRange('${k}')">${t}</button>`;
  const head = `<section class="group"><div class="card"><div class="filters">
      <label class="field wide"><span>标题</span>
        <input class="in" id="op-kw" value="${esc(o.kw)}" placeholder="请输入款号 / 床号 / 操作人"
          onchange="A.applyOpKw(this.value)"></label>
      <label class="field"><span>类型</span>${selectHtml("op-scene",
    [["", "全部"]].concat(o.types.map(t => ["t:" + t, t]), o.scenes.map(s => ["s:" + s.k, s.label + "（全部）"])),
    o.type ? "t:" + o.type : o.scene ? "s:" + o.scene : "", "A.setOpScene(this.value)")}</label>
      <label class="field wide"><span>时间</span><div class="dr-pair">
        ${dateFieldHtml("op-from", o.from, "A.setOpDate('from',this.value)")}
        <span class="dr-sep">~</span>
        ${dateFieldHtml("op-to", o.to, "A.setOpDate('to',this.value)")}</div></label>
      <label class="field wide"><span>快捷</span>
        <div class="seg">${OP_RANGES.map(([k, t]) => chip(k, t)).join("")}</div></label>
      <label class="field"><span class="lab-gap">&nbsp;</span><div class="filter-acts">
        <button class="btn ghost mini" onclick="A.applyOpKw()">搜索</button>
        <button class="btn ghost mini" onclick="A.resetOpFilter()">重置</button></div></label>
    </div></div></section>`;

  if (o.list === null) return head + skeletonHtml(5);
  const pages = Math.max(1, Math.ceil(o.total / (o.pageSize || 50)));
  const size = o.pageSize || 50;
  return head + `
  <section class="group">
    ${o.list.length ? `<div class="card"><div class="tbl-wrap"><table class="tbl">
      <thead><tr><th>序号</th><th>场景</th><th>内容</th><th>操作人</th><th>操作时间</th></tr></thead>
      <tbody>${o.list.map((l, i) => `<tr>
        <td class="num">${(o.page - 1) * size + i + 1}</td>
        <td><span class="tag">${esc(l.typeName || l.sceneName)}</span></td>
        <td class="op-what">${esc(l.typeName && l.action.startsWith(l.typeName + "：") ? l.action.slice(l.typeName.length + 1) : l.action)}</td>
        <td>${esc(l.user_name || "已删除的账号")}</td>
        <td class="num">${esc(fmtDayTime(l.created_at))}</td>
      </tr>`).join("")}</tbody>
    </table></div></div>`
    : `<div class="card">${emptyHtml(o.kw || o.scene || o.type ? "没有匹配的操作记录" : "这段时间还没有操作记录", "operations")}</div>`}
    ${pagerHtml(o.total, o.page, pages, "A.setOpPage")}
  </section>`;
}

/* ---- 按钮动作（onclick 里的 A.xxx） ---- */
// 换任何一个筛选条件都回到第 1 页，否则会停在一个新结果里不存在的页码上
async function reloadOplog() {
  state.op.list = null; render();
  await loadView("oplog"); render();
}
Object.assign(A, {
  setOpRange(k) {
    const o = state.op;
    o.range = k; o.page = 1;
    reloadOplog();
  },
  // 自己挑了日期就不再是哪个快捷区间了，把快捷键的高亮取消掉
  setOpDate(which, v) { if (!v) return; state.op[which] = v; state.op.range = ""; state.op.page = 1; reloadOplog(); },
  setOpScene(v) {
    Object.assign(state.op, { type: v.startsWith("t:") ? v.slice(2) : "", scene: v.startsWith("s:") ? v.slice(2) : "", page: 1 });
    reloadOplog();
  },
  applyOpKw(v) {
    state.op.kw = String(v === undefined ? val("op-kw") : v).trim();
    state.op.page = 1; reloadOplog();
  },
  resetOpFilter() {
    Object.assign(state.op, { kw: "", scene: "", type: "", range: "30", page: 1 });
    reloadOplog();
  },
  setOpPage(n) { state.op.page = Math.max(1, n); reloadOplog(); window.scrollTo(0, 0); }
});
