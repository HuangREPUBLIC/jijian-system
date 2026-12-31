"use strict";
// 编菲算法（纯函数）：裁床表 → 一串扎。
// 一行 = 一层，一格 = 一扎 = 一张菲票；同一个颜色可以占好几行，同一个尺码可以占好几列。

/**
 * 扎号按列往下编：第 1 列从上到下，再第 2 列……空格子也占号，跟表单上看到的编号一致。
 * @param {object} input
 * @param {{color:string, vatNo?:string}[]} input.rows  每行一层；vatNo 不填就用行号当层号
 * @param {string[]} input.cols                         每列一个尺码
 * @param {({qty:number, no?:number}|null)[][]} input.cells  cells[行][列]；no 是自定义扎号
 * @param {number} [input.startNo=1]                    从第几扎起
 * @returns {{bundles: Array, totalBundles: number, totalQty: number}}
 */
function planBundles({ rows = [], cols = [], cells = [], startNo }) {
  const start = Math.max(1, Math.floor(Number(startNo) || 1));
  const bundles = [];
  cols.forEach((size, c) => rows.forEach((row, r) => {
    const cell = (cells[r] || [])[c];
    const qty = Number(cell && cell.qty);
    if (!(qty > 0)) return;
    const custom = cell.no !== undefined && cell.no !== null && cell.no !== "";
    bundles.push({
      row: r + 1, col: c + 1, color: row.color, size, qty,
      bundleNo: custom ? Number(cell.no) : start + c * rows.length + r,
      vatNo: String(row.vatNo || "").trim() || String(r + 1)
    });
  }));
  return { bundles, totalBundles: bundles.length, totalQty: bundles.reduce((s, b) => s + b.qty, 0) };
}

// 扎号在单内必须唯一（自定义扎号时用户可能填重）。返回重复的扎号，空数组表示没问题。
function duplicateBundleNos(bundles) {
  const seen = new Set(), dup = new Set();
  for (const b of bundles) { if (seen.has(b.bundleNo)) dup.add(b.bundleNo); seen.add(b.bundleNo); }
  return [...dup];
}

/**
 * 把存下来的扎还原成裁床表。grid 是建单时存的行列；老单没存，按「同色同码的第几扎」排回去，
 * 行序正好还原成当时的编号顺序。老单的菲票是拿扎号当层号印的，legacy=true 让各处照旧。
 */
function gridOf(grid, bundles) {
  if (grid) {
    const cells = grid.rows.map(() => grid.cols.map(() => null));
    bundles.forEach((b) => { if (cells[b.row_no - 1]) cells[b.row_no - 1][b.col_no - 1] = b; });
    return { rows: grid.rows, cols: grid.cols, cells, startNo: grid.startNo || 1, legacy: !!grid.legacy };
  }
  const cols = [], colors = [], piles = {};
  let depth = 0;
  for (const b of bundles) {
    if (!cols.includes(b.size)) cols.push(b.size);
    if (!colors.includes(b.color)) colors.push(b.color);
    const pile = piles[b.color + "|" + b.size] || (piles[b.color + "|" + b.size] = []);
    depth = Math.max(depth, pile.push(b));
  }
  const rows = [], cells = [];
  for (let k = 0; k < depth; k++) for (const color of colors) {
    const line = cols.map((size) => (piles[color + "|" + size] || [])[k] || null);
    if (line.some(Boolean)) { rows.push({ color, vatNo: "" }); cells.push(line); }
  }
  return { rows, cols, cells, startNo: bundles.length ? Math.min(...bundles.map((b) => b.bundle_no)) : 1, legacy: true };
}

module.exports = { planBundles, duplicateBundleNos, gridOf };
