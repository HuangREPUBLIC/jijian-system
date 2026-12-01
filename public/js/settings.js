"use strict";
// 模板设置下面的三个子页：颜色管理 / 尺码管理 / 配置信息。
// 颜色和尺码共用一份「选项池」接口（跟款式表单里挑的是同一份数据），所以两页共用一套渲染。

/* ---- 进页面前拉数据 ---- */
const OPT_PAGES = { colors: { type: "color", label: "颜色", ph: "例如：223暗蓝" },
  sizes: { type: "size", label: "尺码", ph: "例如：XL" } };

async function loadOptionPool() {
  const o = await api("GET", "/style-options");
  state.styleOptions = { size: o.sizes || [], color: o.colors || [], customer: o.customers || [] };
}
LOADERS.colors = loadOptionPool;
LOADERS.sizes = loadOptionPool;
LOADERS.flags = async () => { state.flags = (await api("GET", "/settings/flags")).flags || {}; };

/* ---- 页面渲染 ---- */
// 颜色管理 / 尺码管理：同一套，只是取的池子不一样。
// 顶部搜索 + 「＋ 新增」（走弹窗），一张表，底下分页——管理类列表都是这个样子
function vOptionPool(page) {
  const meta = OPT_PAGES[page];
  const all = state.styleOptions ? (state.styleOptions[meta.type] || []) : null;
  if (all === null) return skeletonHtml(4);
  const ed = can("style.option");
  const ui = state.pool;
  const kw = normText(ui.kw);
  const list = kw ? all.filter(v => String(v).toLowerCase().includes(kw.toLowerCase())) : all;
  const pg = pageSlice(list, ui.page);
  const head = listBarHtml({
    search: { id: "pool-kw", value: ui.kw, ph: `搜${meta.label}`, handler: "A.setPoolKw" },
    addLabel: ed ? `添加${meta.label}` : "", addFn: `A.poolNew('${page}')`
  });
  return `${head}
  <section class="group">
    ${pg.rows.length ? `<div class="card"><div class="tbl-wrap"><table class="tbl">
      <thead><tr><th>序号</th><th>名称</th>${ed ? "<th>操作</th>" : ""}</tr></thead>
      <tbody>${pg.rows.map((v, i) => `<tr>
        <td class="num">${(pg.page - 1) * LIST_PAGE_SIZE + i + 1}</td>
        <td>${esc(v)}</td>
        ${ed ? `<td class="pay-ops"><button class="act-btn danger ghost"
          onclick="A.poolDel('${page}','${jsArg(v)}')">删除</button></td>` : ""}
      </tr>`).join("")}</tbody>
    </table></div></div>`
    : `<div class="card">${emptyHtml(kw ? `没有匹配的${meta.label}`
      : (ed ? `还没有${meta.label}，点上面「＋ 添加${meta.label}」` : `还没有${meta.label}`), "styles")}</div>`}
    ${pagerHtml(pg.total, pg.page, pg.pages, "A.setPoolPage")}
  </section>
  <div class="row-sub" style="padding:10px 14px 0">这里加的${esc(meta.label)}，建款式和裁床编菲时都能直接挑。</div>`;
}
const vColors = () => vOptionPool("colors");
const vSizes = () => vOptionPool("sizes");

// 配置信息：一张表，名称 / 描述 / 状态开关，说明写在描述列里，别让人猜
const FLAG_ROWS = [
  ["hidePrice", "工价显示配置",
    "开启后，工序上勾了「隐藏价格」的，员工就看不到这道工序的工价和金额（按无单价工序处理）。关掉则所有人都看得到工价。"],
  ["printAutoClose", "菲票打印配置", "打印完自动关掉打印预览，连着打一批菲票时少点一下。"]
];
function vFlags() {
  const f = state.flags;
  if (f === null) return skeletonHtml(2);
  const ed = can("tpl.flag");
  return `<section class="group">
    <div class="card"><div class="tbl-wrap"><table class="tbl flag-tbl">
      <thead><tr><th>名称</th><th>描述</th><th>状态</th></tr></thead>
      <tbody>${FLAG_ROWS.map(([k, name, desc]) => `<tr>
        <td>${esc(name)}</td>
        <td class="flag-desc">${esc(desc)}</td>
        <td>${ed ? `<button class="sw ${f[k] ? "on" : ""}" role="switch" aria-checked="${!!f[k]}"
          aria-label="${esc(name)}" onclick="A.toggleFlag('${k}')"><i></i></button>`
    : `<span class="tag ${f[k] ? "ok" : "off"}">${f[k] ? "开启" : "关闭"}</span>`}</td>
      </tr>`).join("")}</tbody>
    </table></div></div>
  </section>`;
}

/* ---- 按钮动作（onclick 里的 A.xxx） ---- */
Object.assign(A, {
  setPoolKw: debouncedSearch("_poolT", "pool-kw", 300, (v) => { state.pool.kw = v; state.pool.page = 1; }),
  setPoolPage(n) { state.pool.page = Math.max(1, n); render(); window.scrollTo(0, 0); },
  poolNew(page) {
    const meta = OPT_PAGES[page];
    modal({
      title: `新增${meta.label}`, input: true, okText: "新增",
      body: `加进来之后，建款式和裁床编菲时就能直接挑。`,
      onOk: (v) => {
        const value = String(v || "").trim();
        if (!value) { toast(`请填写${meta.label}名称`); return false; }
        if ((state.styleOptions[meta.type] || []).includes(value)) { toast(`「${value}」已经有了`); return false; }
        run(() => api("POST", "/style-options", { type: meta.type, value }), "已新增");
      }
    });
  },
  // 名字里可能有引号之类的字符，渲染时 jsArg 编码过，这里解回来
  poolDel(page, encV) {
    const meta = OPT_PAGES[page], value = decodeURIComponent(encV);
    modal({
      title: `删除${meta.label}`, danger: true, okText: "删除",
      body: `确定把「${value}」从${meta.label}里删掉吗？已经用了这个${meta.label}的款式和裁床单不受影响。`,
      onOk: () => run(() => api("DELETE", "/style-options", { type: meta.type, value }), "已删除")
    });
  },
  toggleFlag(k) {
    const cur = !!(state.flags || {})[k];
    run(() => api("POST", "/settings/flags", { [k]: !cur }).then(r => { state.flags = r.flags; }),
      cur ? "已关闭" : "已开启");
  }
});
