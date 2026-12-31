"use strict";
// 中国时区（UTC+8）日期：只用 UTC 方法手动加 8 小时，不依赖进程时区（容器默认 UTC）。
// 直接截 UTC 日期会把凌晨 0-8 点算成"昨天"。
const CN_OFFSET_MS = 8 * 3600 * 1000;

// 任意时刻 → 该时刻对应的中国日期 "YYYY-MM-DD"
function cnDayStr(d) {
  return new Date(d.getTime() + CN_OFFSET_MS).toISOString().slice(0, 10);
}

// 当前时刻对应的中国日期
function cnToday() {
  return cnDayStr(new Date());
}

// 真实存在的 "YYYY-MM-DD"。前端传来的日期一律先过这一关：2026-02-30、「9月1号」都不收
function isDay(v) {
  const d = typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? new Date(v + "T00:00:00Z") : null;
  return !!d && !isNaN(d) && d.toISOString().slice(0, 10) === v;
}

// 某个中国日期零点的时间戳，按 created_at 筛日期时用
const cnDayStart = (day) => Date.parse(day + "T00:00:00Z") - CN_OFFSET_MS;

module.exports = { cnDayStr, cnToday, isDay, cnDayStart };
