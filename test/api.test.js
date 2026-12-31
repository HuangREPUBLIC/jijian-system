"use strict";
const BASE = (process.env.BASE_URL || "http://localhost:3910") + "/api";
let pass = 0, fail = 0;
const ok = (c, n) => { if (c) { pass++; console.log("PASS " + n); } else { fail++; console.log("FAIL " + n); } };
async function call(method, path, token, body) {
  const h = { "Content-Type": "application/json" };
  if (token) h.Authorization = "Bearer " + token;
  const r = await fetch(BASE + path, { method, headers: h, body: body ? JSON.stringify(body) : undefined });
  let j = null; try { j = await r.json(); } catch (e) {}
  return { status: r.status, j };
}

(async () => {
  // 测试库是全新空库，先手动插一个管理员账号，再用手机号+密码登录
  const { db, uid } = require(require("path").join(__dirname, "..", "server", "db"));
  const A = require(require("path").join(__dirname, "..", "server", "auth"));
  const adminId = uid();
  await db.prepare("INSERT INTO users(id,name,phone,password_hash,role,deleted,created_at) VALUES(?,?,?,?,?,0,?)")
    .run(adminId, "老板", "13900000000", A.hashPassword("x"), "admin", Date.now());
  const admLogin = await call("POST", "/login", null, { phone: "13900000000", password: "x" });
  ok(admLogin.status === 200 && admLogin.j.token && admLogin.j.user.role === "admin", "管理员用手机号密码登录");
  const aT = admLogin.j.token;
  ok((await call("POST", "/login", null, { phone: "13900000000", password: "wrong" })).status === 400, "密码错误登录不了");

  // 管理员直接建员工账号：建好后用默认密码 123456 登录
  const huanAdd = await call("POST", "/users", aT, { name: "李焕", phone: "13711112222", role: "worker" });
  ok(huanAdd.status === 200 && huanAdd.j.user.name === "李焕", "管理员手动添加员工");
  const huanLogin = await call("POST", "/login", null, { phone: "13711112222", password: "123456" });
  ok(huanLogin.status === 200 && huanLogin.j.token && huanLogin.j.user.name === "李焕", "新员工用默认密码登录");
  ok((await call("POST", "/users", aT, { name: "李焕2", phone: "13711112222" })).status === 400, "同一手机号不能重复建号");
  const manualAdd = await call("POST", "/users", aT, { name: "纪秀芝", phone: "13722223333", role: "worker" });
  ok(manualAdd.status === 200 && manualAdd.j.user.name === "纪秀芝", "管理员再添加一个员工");

  // 非管理员不能添加员工/管理工序款式
  const wT = huanLogin.j.token; // 李焕，普通员工
  ok((await call("POST", "/users", wT, { name: "x", phone: "13733334444" })).status === 403, "普通员工不能手动添加员工");

  // 工序模板增删改
  const p1 = await call("POST", "/processes", aT, { name: "订立扣", unit: "个", stdQty: 1800, hourQuota: 225 });
  ok(p1.status === 200 && p1.j.process.name === "订立扣", "管理员新增工序模板");
  ok((await call("POST", "/processes", wT, { name: "x", stdQty: 1, hourQuota: 1 })).status === 403, "计件工默认没有「增删改工序模板」权限");
  const pList = await call("GET", "/processes", wT);
  ok(pList.status === 200 && pList.j.processes.some(p => p.name === "订立扣"), "普通员工能查看工序模板");
  const pEdit = await call("PATCH", `/processes/${p1.j.process.id}`, aT, { hourQuota: 230 });
  ok(pEdit.status === 200 && pEdit.j.process.hour_quota === 230, "管理员修改工序模板");
  const pDel = await call("DELETE", `/processes/${p1.j.process.id}`, aT);
  ok(pDel.status === 200, "管理员删除工序模板");
  const pListAfterDel = await call("GET", "/processes", wT);
  ok(!pListAfterDel.j.processes.some(p => p.id === p1.j.process.id), "删除后的工序模板不再出现");

  // 款式管理增删改
  const s1 = await call("POST", "/styles", aT, { name: "MACU", code: "FA9926" });
  ok(s1.status === 200 && s1.j.style.name === "MACU", "管理员新增款式");
  ok((await call("POST", "/styles", wT, { name: "x", code: "WX1" })).status === 403, "计件工默认没有「新建款式」权限");
  const sEdit = await call("PATCH", `/styles/${s1.j.style.id}`, aT, { code: "FA9999" });
  ok(sEdit.status === 200 && sEdit.j.style.code === "FA9999", "管理员修改款式");
  // —— 复制款式：连工序一起复制一份 ——
  await call("PUT", `/styles/${s1.j.style.id}/processes`, aT, {
    items: [{ name: "拷贝工序甲", unitPrice: 1.5, showPrice: true }, { name: "拷贝工序乙", unitPrice: 2.5, showPrice: false }]
  });
  const cp = await call("POST", `/styles/${s1.j.style.id}/copy`, aT, { code: "FA9999-COPY", name: "复制出来的款" });
  ok(cp.status === 200 && cp.j.style.code === "FA9999-COPY", "复制款式");
  const cpProcs = (await call("GET", `/styles/${cp.j.style.id}/processes`, aT)).j.list;
  const srcProcs = (await call("GET", `/styles/${s1.j.style.id}/processes`, aT)).j.list;
  ok(cpProcs.length === 2 && cpProcs.map(x => x.name).join() === srcProcs.map(x => x.name).join(),
    "复制出来的款带着原款的工序，顺序一致");
  ok(cpProcs.every((x) => !srcProcs.some((y) => y.id === x.id)),
    "复制出来的工序是新行，不是跟原款共用（改一个不该动另一个）");
  // 接口把 show_price 转成布尔回传（不是 0/1）
  ok(cpProcs[0].unit_price === 1.5 && cpProcs[1].show_price === false && cpProcs[0].show_price === true,
    "单价和「显示价格」也一起复制");
  ok(cp.j.style.customer === s1.j.style.customer && cp.j.style.size === s1.j.style.size,
    "客户/尺码这些也带过去");
  ok((await call("POST", `/styles/${s1.j.style.id}/copy`, aT, { code: "FA9999-COPY" })).status === 400, "款号重复不让复制");
  ok((await call("POST", `/styles/${s1.j.style.id}/copy`, aT, { code: "FA9999" })).status === 400, "跟原款号一样不让复制");
  ok((await call("POST", `/styles/${s1.j.style.id}/copy`, aT, { code: "" })).status === 400, "不填新款号不让复制");
  ok((await call("POST", `/styles/${s1.j.style.id}/copy`, wT, { code: "FA9999-X" })).status === 403, "计件工不能复制款式");
  ok((await call("POST", "/styles/不存在的款/copy", aT, { code: "FA9999-Y" })).status === 404, "复制不存在的款返回404");
  const cp2 = await call("POST", `/styles/${s1.j.style.id}/copy`, aT, { code: "FA9999-C2", name: "", size: "S,M", customer: "", images: ["data:image/png;base64,AA"] });
  ok(cp2.status === 200 && cp2.j.style.name === "" && cp2.j.style.size === "S,M" && cp2.j.style.customer === null && cp2.j.style.image_count === 1,
    "复制时改过的尺码、客户、图片按改过的存，款名可以空着");
  await call("DELETE", `/styles/${cp2.j.style.id}`, aT);
  const noName = await call("POST", "/styles", aT, { code: "NONAME-1" });
  ok(noName.status === 200 && noName.j.style.name === "", "款名不是必填");
  ok((await call("POST", "/styles", aT, { name: "只有款名" })).status === 400, "款号必填");
  ok((await call("PATCH", `/styles/${noName.j.style.id}`, aT, { code: " " })).status === 400, "款号不能改成空的");
  await call("DELETE", `/styles/${noName.j.style.id}`, aT);
  await call("DELETE", `/styles/${cp.j.style.id}`, aT);

  // —— 款式备注 ——
  const noteSet = await call("PATCH", `/styles/${s1.j.style.id}`, aT, { note: "前幅打字 · 后幅压线" });
  ok(noteSet.status === 200 && noteSet.j.style.note === "前幅打字 · 后幅压线", "款式备注能存");
  ok((await call("GET", "/styles", aT)).j.styles.find(x => x.id === s1.j.style.id).note === "前幅打字 · 后幅压线",
    "列表接口带出款式备注");

  const sDel = await call("DELETE", `/styles/${s1.j.style.id}`, aT);
  ok(sDel.status === 200, "管理员删除款式");

  // 打点 + 考勤 + 完成百分比（用真实台账里李焕 6/1 那组数字做回归：
  // 1085/225 + 850/225 = 8.6 时效小时，出勤 8 小时，8.6/8 = 1.075）
  const huanId = huanLogin.j.user.id; // 李焕
  const proc2 = await call("POST", "/processes", aT, { name: "订立扣2", unit: "个", stdQty: 1800, hourQuota: 225 });
  ok(proc2.status === 200, "新增回归测试用的工序");

  const scan1 = await call("POST", "/scan", aT, { userId: huanId, processId: proc2.j.process.id, date: "2026-06-01", qty: 1085 });
  ok(scan1.status === 200, "管理员替员工补第一条自由打点");
  const scan2 = await call("POST", "/scan", aT, { userId: huanId, processId: proc2.j.process.id, date: "2026-06-01", qty: 850 });
  ok(scan2.status === 200, "管理员替员工补第二条自由打点");

  ok((await call("POST", "/attendance", wT, { userId: huanId, date: "2026-06-01", hours: 8 })).status === 403, "计件工默认没有「录入考勤」权限");
  const attSet = await call("POST", "/attendance", aT, { userId: huanId, date: "2026-06-01", hours: 8 });
  ok(attSet.status === 200 && attSet.j.attendance.hours === 8, "管理员录入考勤");

  const daily = await call("GET", `/efficiency/daily?date=2026-06-01&userId=${huanId}`, wT);
  ok(daily.status === 200 && Math.abs(daily.j.percent - 1.075) < 0.001, "日完成百分比公式正确(1.075)");

  const scanList = await call("GET", "/scan?date=2026-06-01", wT);
  ok(scanList.status === 200 && scanList.j.records.length === 2, "能查到自己当天两条打点记录");

  ok((await call("GET", `/efficiency/daily?date=2026-06-01&userId=${huanId}`, aT)).status === 200, "管理员能查看他人日效率");
  const otherToken = manualAdd.j.user.id; // 纪秀芝还没登录过，没有 token，改用她的 id 测越权查询会被拒绝
  ok((await call("GET", `/efficiency/daily?date=2026-06-01&userId=${otherToken}`, wT)).status === 403, "计件工看不了别人的效率");

  const monthly = await call("GET", `/efficiency/monthly?month=2026-06&userId=${huanId}`, wT);
  ok(monthly.status === 200 && Math.abs(monthly.j.percent - 1.075) < 0.001, "月完成百分比（当月只有这一天）也是 1.075");

  const summary = await call("GET", "/efficiency/summary?month=2026-06", aT);
  ok(summary.status === 200 && summary.j.list.some(x => x.userId === huanId && Math.abs(x.percent - 1.075) < 0.001), "管理员全员月度看板包含李焕且百分比正确");
  ok((await call("GET", "/efficiency/summary?month=2026-06", wT)).status === 200, "效率看板所有人都能看");
  // 管理员不是计件工、不参与考勤，效率看板不列他（跟薪资汇总/员工列表口径一致）
  ok(!summary.j.list.some(x => x.userId === adminId), "效率看板不包含管理员");

  const delScan = await call("DELETE", `/scan/${scan1.j.record.id}`, wT);
  ok(delScan.status === 200, "员工能删除自己的打点记录");
  const scanListAfterDel = await call("GET", "/scan?date=2026-06-01", wT);
  ok(scanListAfterDel.j.records.length === 1, "删除后只剩一条打点记录");

  // 款式（style2 后面「款式关联工序」用例还要用）
  const style2 = await call("POST", "/styles", aT, { name: "TESTSTYLE", code: "T001" });

  // 薪资：计件单价工序 + 打点 -> 计件工资
  const proc3 = await call("POST", "/processes", aT, { name: "锁边", unit: "件", stdQty: 100, hourQuota: 12.5, unitPrice: 2 });
  ok(proc3.status === 200 && proc3.j.process.unit_price === 2, "新增带计件单价的工序");
  await call("POST", "/scan", aT, { userId: huanId, processId: proc3.j.process.id, date: "2026-06-02", qty: 30 });

  const payrollMineBefore = await call("GET", "/payroll/mine?month=2026-06", wT);
  ok(payrollMineBefore.status === 200 && payrollMineBefore.j.pieceWage === 60, "计件工资 = 30件 × 2元 = 60元（无单价的工序不计入）");

  const payrollMine = await call("GET", "/payroll/mine?month=2026-06", wT);
  ok(payrollMine.status === 200 && payrollMine.j.pieceWage === 60, "员工查看自己的计件工资");
  ok(payrollMine.j.settled === 0 && payrollMine.j.unsettled === 60, "没结算前全是待结算");

  const payrollSummary = await call("GET", "/payroll/summary?month=2026-06", aT);
  ok(payrollSummary.status === 200 && payrollSummary.j.list.some(x => x.userId === huanId && x.pieceWage === 60),
    "管理员全员薪资汇总包含李焕且金额正确");
  ok((await call("GET", "/payroll/summary?month=2026-06", wT)).status === 403, "普通员工看不了全员薪资汇总");

  // 日产月结账单：一人一天一行，加起来要跟这个人的月合计一样
  const byDay = await call("GET", "/payroll/by-day?month=2026-06", aT);
  const huanDays = (byDay.j.rows || []).filter(x => x.userId === huanId);
  ok(byDay.status === 200 && huanDays.length >= 1, "日产月结账单按人按天出行");
  ok(huanDays.some(x => x.date === "2026-06-02" && x.pieceWage === 60), "6月2日这天的计件工资是 60 元");
  ok(huanDays.reduce((n, x) => n + x.pieceWage, 0) === 60, "按天加起来 = 这个人的月计件工资");
  ok((await call("GET", "/payroll/by-day?month=2026-06", wT)).status === 403, "普通员工看不了全员日产账单");

  // 全员扫菲记录
  const scanAll = await call("GET", "/scan-all?date=2026-06-02", aT);
  ok(scanAll.status === 200 && scanAll.j.records.some(x => x.user_name === "李焕" && x.process_name === "锁边"), "管理员能看到全员扫菲记录（含姓名和工序名）");
  ok((await call("GET", "/scan-all?date=2026-06-02", wT)).status === 200, "打点记录页所有人都进得去(范围由后端按岗位收窄)");
  // 首页「今日全员完成」只要总数：明细最多回 500 条，总数不能受这个上限影响
  {
    const now = Date.now();
    for (let i = 0; i < 6; i++) {
      await db.prepare("INSERT INTO jj_scan_records(id,user_id,process_id,date,qty,created_at) VALUES " + Array(100).fill("(?,?,'x','2031-01-01',2,?)").join(","))
        .run(...Array.from({ length: 100 }, () => [uid(), huanId, now]).flat());
    }
    ok((await call("GET", "/scan-all?date=2031-01-01", aT)).j.records.length === 500, "打点明细最多回 500 条");
    ok((await call("GET", "/scan-all?date=2031-01-01&sum=1", aT)).j.qty === 1200, "一天 600 条打点，总件数一件不少");
    await db.prepare("INSERT INTO jj_scan_records(id,user_id,process_id,date,qty,created_at) VALUES (?,?,'x','2031-01-01',7,?)").run(uid(), adminId, now);
    ok((await call("GET", "/scan-all?date=2031-01-01&sum=1", wT)).j.qty === 1200, "普通员工的总数只算自己的，看不到别人的件数");
    ok((await call("GET", "/scan-all?date=2031-01-01&sum=1", aT)).j.qty === 1207, "管理员的总数是全员的");
    await db.prepare("DELETE FROM jj_scan_records WHERE date='2031-01-01'").run();
  }
  // 前端先用本地缓存，全靠 sw.js 的版本号触发更新
  const sw = await (await fetch(BASE.replace(/\/api$/, "") + "/sw.js")).text();
  ok(/"jijian-[0-9a-f]{12}"/.test(sw) && !sw.includes("__VER__"), "sw.js 带上了按文件算的版本号");
  for (const m of require("fs").readFileSync(require("path").join(__dirname, "..", "public", "index.html"), "utf8").matchAll(/src="(\/js\/[^"]+)"/g)) {
    if (!sw.includes(`"${m[1]}"`)) ok(false, `${m[1]} 没写进 sw.js 的 SHELL，手机上会缓存不到`);
  }

  // 图片上传
  const fd = new FormData();
  fd.append("image", new Blob([new Uint8Array([137, 80, 78, 71])], { type: "image/png" }), "test.png");
  const uploadRes = await fetch(BASE + "/upload", { method: "POST", headers: { Authorization: "Bearer " + aT }, body: fd });
  const uploadJ = await uploadRes.json();
  ok(uploadRes.status === 200 && uploadJ.url && uploadJ.url.startsWith("/uploads/"), "管理员上传图片成功");
  const fd2 = new FormData();
  fd2.append("image", new Blob([new Uint8Array([137, 80, 78, 71])], { type: "image/png" }), "test2.png");
  const uploadNoAdmin = await fetch(BASE + "/upload", { method: "POST", headers: { Authorization: "Bearer " + wT }, body: fd2 });
  ok(uploadNoAdmin.status === 403, "计件工默认不能上传款式图");

  // 尺码/颜色/客户 选项池
  const optsEmpty = await call("GET", "/style-options", wT);
  ok(optsEmpty.status === 200 && Array.isArray(optsEmpty.j.sizes), "能查看选项池（普通员工也能看）");
  ok((await call("POST", "/style-options", wT, { type: "size", value: "S" })).status === 403, "计件工默认不能增删尺码/颜色/客户");
  const addSize = await call("POST", "/style-options", aT, { type: "size", value: "S" });
  ok(addSize.status === 200 && addSize.j.list.includes("S"), "管理员新增尺码选项");
  const addSizeDup = await call("POST", "/style-options", aT, { type: "size", value: "S" });
  ok(addSizeDup.j.list.filter(x => x === "S").length === 1, "重复添加不会出现两条");
  await call("POST", "/style-options", aT, { type: "color", value: "藏青" });
  await call("POST", "/style-options", aT, { type: "customer", value: "ABC贸易" });
  const optsAfter = await call("GET", "/style-options", aT);
  ok(optsAfter.j.sizes.includes("S") && optsAfter.j.colors.includes("藏青") && optsAfter.j.customers.includes("ABC贸易"), "三种选项都保存成功");
  const delSize = await call("DELETE", "/style-options", aT, { type: "size", value: "S" });
  ok(delSize.status === 200 && !delSize.j.list.includes("S"), "管理员删除选项");

  // 款式 - 生产工序关联（带图片/尺码/颜色/客户）
  const style3 = await call("POST", "/styles", aT, {
    name: "STYLE3", code: "S3001", image: uploadJ.url, size: "M", color: "藏青", customer: "ABC贸易"
  });
  ok(style3.status === 200 && style3.j.style.image === uploadJ.url && style3.j.style.size === "M", "新建款式带上图片/尺码/颜色/客户");
  ok((await call("POST", "/styles", aT, { name: "无款号", })).status === 400, "不填款号建不了款式");

  // 测试阶段权限：主管(分厂主管 branch_lead)对 3 块受限区(员工管理/操作记录/薪资)有完全权限，普通员工没有
  await call("POST", "/users", aT, { name: "主管测试", phone: "13655556666", role: "branch_lead" });
  const superLogin = await call("POST", "/login", null, { phone: "13655556666", password: "123456" });
  ok(superLogin.status === 200 && superLogin.j.token, "主管账号登录");
  const supT = superLogin.j.token;
  ok((await call("GET", "/users", supT)).status === 200, "主管能进员工管理(受限区)");
  ok((await call("GET", "/operations", supT)).status === 200, "主管能看操作记录(受限区)");
  ok((await call("GET", "/payroll/summary?month=2026-06", supT)).status === 200, "主管能看全员薪资汇总(受限区)");
  ok((await call("GET", "/users", wT)).status === 403, "普通员工进不了员工管理(受限区)");

  // 只读管理员：看得到管理员能看的一切，但任何非 GET 都被 authRequired 一刀拦掉；
  // 例外是管自己的那几样（改自己密码、通知、推送订阅）
  await call("POST", "/users", aT, { name: "只读测试", phone: "13688889999", role: "admin_ro" });
  const roLogin = await call("POST", "/login", null, { phone: "13688889999", password: "123456" });
  ok(roLogin.status === 200 && roLogin.j.user.readOnly === true && roLogin.j.user.canManage === true,
    "只读管理员登录，/me 带 readOnly=true 且 canManage=true");
  const roT = roLogin.j.token;
  ok((await call("GET", "/users", roT)).status === 200, "只读管理员能看员工列表");
  ok((await call("GET", "/payroll/summary?month=2026-06", roT)).status === 200, "只读管理员能看全员薪资");
  ok((await call("GET", "/operations", roT)).status === 200, "只读管理员能看操作记录");
  ok((await call("POST", "/users", roT, { name: "x", phone: "13600001111" })).status === 403, "只读管理员不能加员工");
  ok((await call("POST", "/styles", roT, { name: "x", code: "RO-1" })).status === 403, "只读管理员不能建款式");
  ok((await call("DELETE", `/styles/${style3.j.style.id}`, roT)).status === 403, "只读管理员不能删款式");
  ok((await call("POST", "/processes", roT, { name: "x", stdQty: 1, hourQuota: 1 })).status === 403, "只读管理员不能加工序");
  ok((await call("POST", "/scan", roT, { processId: p1.j.process.id, qty: 1 })).status === 403, "只读管理员不能打点");
  ok((await call("POST", "/password/change", roT, { newPassword: "123456" })).status === 200, "只读管理员能改自己的密码");
  ok((await call("POST", "/notifications/read-all", roT)).status === 200, "只读管理员能把自己的通知标为已读");

  // ---- 岗位与权限：管理员给计件工岗位加一项权限，这个岗位的人立刻就能做了 ----
  const roleList = await call("GET", "/roles", aT);
  ok(roleList.status === 200 && roleList.j.roles.some(r => r.k === "worker" && r.builtin),
    "岗位列表带出内置标记");
  ok(roleList.j.roles.find(r => r.k === "worker").userCount >= 1, "岗位列表带出在岗人数");
  const tree = await call("GET", "/auth-tree?role=worker", aT);
  ok(tree.status === 200 && tree.j.tree.length > 0 && tree.j.tree[0].kids.length > 0, "权限树是两级的");
  ok(tree.j.checked.includes("scan.do") && !tree.j.checked.includes("style.create"),
    "计件工默认勾了「给自己打点」，没勾「新建款式」");

  const WORKER_AUTH = ["styles", "cut", "prod", "scan", "scan.do", "scan.delete", "att"];
  const grant = await call("POST", "/roles/worker/auth", aT, { authIds: WORKER_AUTH.concat(["style.create"]) });
  ok(grant.status === 200 && grant.j.authIds.includes("style.create"), "给计件工岗位加上「新建款式」");

  // ---- 应用内通知 ----
  ok((await call("GET", "/notifications")).status === 401, "未登录看不了通知");
  const beforeCount = (await call("GET", "/notifications/unread-count", aT)).j.total;
  const newStyle = await call("POST", "/styles", wT, { name: "通知测试款", code: "NOTIFY-1" });
  ok(newStyle.status === 200, "授权之后计件工就能新建款式了(顺便触发通知)");
  const afterCount = (await call("GET", "/notifications/unread-count", aT)).j.total;
  ok(afterCount === beforeCount + 1, "管理员收到一条新增款式的通知，未读数+1");
  const supCount = (await call("GET", "/notifications/unread-count", supT)).j.total;
  ok(supCount >= 1, "主管也收到了这条通知(通知所有管理员/主管)");
  const wList = (await call("GET", "/notifications", wT)).j.list;
  ok(!wList.some(n => n.text.includes("通知测试款")), "操作者自己不会收到这条通知");
  const admList = (await call("GET", "/notifications", aT)).j.list;
  const notif = admList.find(n => n.text.includes("通知测试款"));
  ok(!!notif && !notif.read, "管理员的通知列表里能看到这条，且是未读状态");
  ok((await call("POST", `/notifications/${notif.id}/read`, wT)).status === 403, "别人不能标记不属于自己的通知为已读");
  ok((await call("POST", `/notifications/${notif.id}/read`, aT)).status === 200, "管理员标记自己的通知已读");
  const admListAfter = (await call("GET", "/notifications", aT)).j.list;
  ok(admListAfter.find(n => n.id === notif.id).read === true, "标记已读后状态确实变了");
  await call("POST", "/notifications/read-all", aT);
  ok((await call("GET", "/notifications/unread-count", aT)).j.total === 0, "全部已读后未读数归零");
  // 岗位调整通知本人
  const roleChangeTarget = await call("POST", "/users", aT, { name: "岗位通知测试", phone: "13644445555", role: "worker" });
  await call("PATCH", `/users/${roleChangeTarget.j.user.id}`, aT, { role: "branch_lead" });
  const targetT = (await call("POST", "/login", null, { phone: "13644445555", password: "123456" })).j.token;
  const targetList = (await call("GET", "/notifications", targetT)).j.list;
  ok(targetList.some(n => n.text.includes("岗位")), "被调整岗位的员工本人收到了通知");

  // ---- 通知删除 / 清空已读 ----
  const seeded = [];
  for (let i = 0; i < 4; i++) {
    const nid = uid(); seeded.push(nid);
    await db.prepare("INSERT INTO jj_notifications(id,user_id,text,link,created_at,read_at) VALUES(?,?,?,?,?,?)")
      .run(nid, adminId, "删除测试" + i, null, Date.now(), i < 2 ? Date.now() : null);
  }
  const unreadBeforeDel = (await call("GET", "/notifications/unread-count", aT)).j.total;
  ok((await call("DELETE", `/notifications/${seeded[3]}`, wT)).status === 403, "别人删不了不属于自己的通知");
  ok((await call("DELETE", `/notifications/${seeded[3]}`, aT)).status === 200, "删除自己的一条通知");
  ok((await call("DELETE", `/notifications/${seeded[3]}`, aT)).status === 404, "已删的通知再删返回 404");
  ok(!(await call("GET", "/notifications", aT)).j.list.some(n => n.id === seeded[3]), "删掉的通知不再出现在列表里");
  ok((await call("GET", "/notifications/unread-count", aT)).j.total === unreadBeforeDel - 1, "删掉一条未读的，未读数跟着减一");
  ok((await call("DELETE", "/notifications", aT)).status === 400, "清空通知必须带 read=1");
  const clearRead = await call("DELETE", "/notifications?read=1", aT);
  const afterClear = (await call("GET", "/notifications", aT)).j.list;
  ok(clearRead.status === 200 && afterClear.every(n => !n.read) && afterClear.some(n => n.id === seeded[2]), "清空已读只删已读的，未读的留着");

  // ---- 款式列表只带缩略图，原图按需取 ----
  const bigImg = "data:image/jpeg;base64," + "A".repeat(60000);
  const thumbImg = "data:image/jpeg;base64," + "B".repeat(3000);
  const withImg = await call("POST", "/styles", aT, { name: "缩略图款", code: "THUMB-1", images: [bigImg, bigImg], thumb: thumbImg });
  const sid = withImg.j.style.id;
  let listed = (await call("GET", "/styles", aT)).j.styles.find(s => s.id === sid);
  ok(listed.image === thumbImg && listed.has_thumb === true && listed.image_count === 2 && listed.images === undefined,
    "款式列表只带缩略图和图片张数，不带原图");
  const full = await call("GET", `/styles/${sid}`, aT);
  ok(full.status === 200 && JSON.parse(full.j.style.images).length === 2 && full.j.style.image === bigImg, "单个款式接口带全部原图");
  ok((await call("GET", "/styles/nope", aT)).status === 404, "不存在的款式 404");
  await call("PATCH", `/styles/${sid}`, aT, { images: [bigImg] });
  listed = (await call("GET", "/styles", aT)).j.styles.find(s => s.id === sid);
  ok(listed.has_thumb === false && listed.image === bigImg && listed.image_count === 1, "换了图没带缩略图：旧缩略图作废，退回原图");
  ok((await call("PUT", `/styles/${sid}/thumb`, aT, { thumb: "not-an-image", srcLen: bigImg.length })).status === 400, "补缩略图只收图片 data URI");
  ok((await call("PUT", `/styles/${sid}/thumb`, aT, { thumb: thumbImg })).status === 400, "补缩略图必须带封面长度");
  ok((await call("PUT", `/styles/${sid}/thumb`, aT, { thumb: thumbImg, srcLen: bigImg.length + 1 })).status === 409,
    "封面跟补图时不一致（被换过）就不写缩略图");
  ok((await call("PUT", `/styles/${sid}/thumb`, aT, { thumb: "data:image/jpeg;base64," + "C".repeat(300 * 1024), srcLen: bigImg.length })).status === 400,
    "缩略图太大不收（防止把原图塞进缩略图列）");
  const notifBeforeThumb = (await call("GET", "/notifications/unread-count", supT)).j.total;
  ok((await call("PUT", `/styles/${sid}/thumb`, aT, { thumb: thumbImg, srcLen: bigImg.length })).status === 200, "后台补缩略图");
  ok((await call("PUT", `/styles/${sid}/thumb`, aT, { thumb: thumbImg, srcLen: bigImg.length })).status === 409, "已有缩略图的不会被覆盖");
  listed = (await call("GET", "/styles", aT)).j.styles.find(s => s.id === sid);
  ok(listed.has_thumb === true && listed.image === thumbImg, "补完缩略图列表就用缩略图");
  ok((await call("GET", "/notifications/unread-count", supT)).j.total === notifBeforeThumb, "补缩略图是静默的，不发通知");
  const noImg = await call("POST", "/styles", aT, { name: "无图款", code: "NOIMG-1" });
  ok((await call("PUT", `/styles/${noImg.j.style.id}/thumb`, aT, { thumb: thumbImg, srcLen: 10 })).status === 409, "没有图片的款式不能补缩略图");
  ok((await call("GET", "/styles", aT)).j.styles.find(s => s.id === noImg.j.style.id).image_count === 0, "没图的款式图片张数为 0");

  // ---- 岗位增删 / 部门 ----
  const newRole = await call("POST", "/roles", aT, { label: "后道组长" });
  ok(newRole.status === 200 && newRole.j.role.k, "新增岗位");
  ok((await call("POST", "/roles", aT, { label: "后道组长" })).status === 400, "同名岗位不能重复加");
  ok((await call("DELETE", "/roles/worker", aT)).status === 400, "内置岗位不能删");
  ok((await call("POST", `/roles/${newRole.j.role.k}/auth`, aT, { authIds: ["style.edit"] })).j.authIds
    .join(",") === "styles,style.edit", "勾了子权限会自动带上父权限");
  ok((await call("DELETE", `/roles/${newRole.j.role.k}`, aT)).status === 200, "删掉没人用的岗位");

  const dept = await call("POST", "/depts", aT, { name: "惠锦一厂" });
  ok(dept.status === 200 && dept.j.dept.id, "新增部门");
  ok((await call("POST", "/depts", aT, { name: "惠锦一厂" })).status === 400, "同名部门不能重复加");
  await call("PATCH", `/users/${huanId}`, aT, { deptId: dept.j.dept.id });
  const uWithDept = (await call("GET", "/users", aT)).j.users.find(u => u.id === huanId);
  ok(uWithDept.deptName === "惠锦一厂", "员工列表带出部门名");
  ok((await call("GET", "/depts", aT)).j.depts[0].userCount === 1, "部门列表带出人数");
  ok((await call("PATCH", `/depts/${dept.j.dept.id}`, aT, { name: "惠锦二厂" })).status === 200, "部门改名");
  const top = dept.j.dept.id, sub = (await call("POST", "/depts", aT, { name: "车间一组", parentId: top, sort: 5 })).j.dept.id;
  const subRow = (await call("GET", "/depts", aT)).j.depts.find((d) => d.id === sub);
  ok(subRow.parent_id === top && subRow.sort === 5, "部门带上级和排序");
  ok((await call("PATCH", "/depts/" + top, aT, { name: "惠锦二厂", parentId: sub })).status === 400, "上级不能选自己的下级");
  ok((await call("PATCH", "/depts/" + sub, aT, { name: "车间二组" })).status === 200
    && (await call("GET", "/depts", aT)).j.depts.find((d) => d.id === sub).parent_id === top, "只改名字时上级不会丢");
  ok((await call("DELETE", "/depts/" + top, aT)).status === 400, "还有下级的部门不能删");
  await call("DELETE", "/depts/" + sub, aT);
  ok((await call("DELETE", `/depts/${top}`, aT)).status === 200, "删部门");
  ok((await call("GET", "/users", aT)).j.users.find(u => u.id === huanId).deptId === null,
    "删部门不删人，人身上的部门置空");

  // ---- 离职名单与复职 ----
  const quit = (await call("POST", "/users", aT, { name: "离职测试", phone: "13699990000", role: "worker" })).j.user;
  await call("DELETE", `/users/${quit.id}`, aT);
  ok(!(await call("GET", "/users", aT)).j.users.some(u => u.id === quit.id), "离职的人不在在职名单里");
  ok((await call("GET", "/users?status=left", aT)).j.users.some(u => u.id === quit.id), "离职的人在离职名单里");
  // 他的手机号被新账号占了就不能复职，否则两条记录同号登不进去
  const taken = (await call("POST", "/users", aT, { name: "占号的", phone: "13699990000", role: "worker" })).j.user;
  ok((await call("POST", `/users/${quit.id}/restore`, aT)).status === 400, "手机号被占用时不让复职");
  await call("DELETE", `/users/${taken.id}`, aT);
  ok((await call("POST", `/users/${quit.id}/restore`, aT)).status === 200, "复职");
  ok((await call("GET", "/users", aT)).j.users.some(u => u.id === quit.id), "复职后回到在职名单");
  ok((await call("POST", `/users/${quit.id}/restore`, aT)).status === 400, "在职的人不用再复职");
  ok((await call("POST", `/users/${quit.id}/restore`, wT)).status === 403, "普通员工不能让人复职");

  // ---- 入职申请：员工自己申请，管理员通过后才能登录 ----
  const applicant = { name: "申请人", phone: "13500001111", password: "abcd" };
  const joinList = async () => (await call("GET", "/join-requests", aT)).j.list;
  ok((await call("POST", "/join", null, { ...applicant, phone: "123" })).status === 400, "手机号不对不能申请");
  ok((await call("POST", "/join", null, { ...applicant, name: " " })).status === 400, "不填姓名不能申请");
  ok((await call("POST", "/join", null, { ...applicant, password: "abc" })).status === 400, "密码太短不能申请");
  ok((await call("POST", "/join", null, { ...applicant, phone: "13900000000" })).status === 400, "已有账号的手机号不能再申请");
  ok((await call("POST", "/join", null, { ...applicant, role: "admin" })).status === 200, "不登录就能提交申请");
  ok((await call("POST", "/join", null, { ...applicant, password: "hacker" })).status === 400, "同一手机号重复申请被拒，不会覆盖密码");
  const waiting = await call("POST", "/login", null, applicant);
  ok(waiting.status === 400 && waiting.j.error.includes("等管理员通过"), "没通过之前登录不了，并说明在等审核");
  ok(!(await call("GET", "/users", aT)).j.users.some(u => u.phone === applicant.phone), "没通过之前不在员工名单里");
  ok((await call("GET", "/notifications", aT)).j.list.some(n => n.link === "/admin/join" && n.text.includes("申请人")), "管理员收到申请通知");
  ok(!(await call("GET", "/notifications", roT)).j.list.some(n => n.link === "/admin/join"), "不能审核的人不收申请通知");
  const jr = (await joinList()).find(x => x.phone === applicant.phone);
  ok(!!jr && !("password_hash" in jr), "审核列表能看到申请，不带密码");
  ok((await call("GET", "/join-requests")).status === 401, "未登录看不了申请列表");
  ok((await call("GET", "/join-requests", wT)).status === 403, "普通员工看不了申请列表");
  for (const p of ["/join-requests/", "/JOIN-requests", "/users/", "/operations/"])
    ok((await call("GET", p, wT)).status === 403, `换个写法也绕不过权限：${p}`);
  // fetch 会把 # 和完整地址自动改掉，这几种要用 http 原样发
  const rawGet = (p) => new Promise((done, bad) => {
    const u = new URL(BASE);
    require("http").get({ host: u.hostname, port: u.port, path: p, headers: { Authorization: "Bearer " + wT } }, (r) => { r.resume(); done(r.statusCode); }).on("error", bad);
  });
  for (const p of ["/api//users", "/api/users#", "http://x/api/users", "/api//payroll/summary?month=2026-06", "/api/payroll//summary?month=2026-06",
    "/api//payroll/details?month=2026-06", "/api/operations#", "/api//cut-stats?ids=x"])
    ok([403, 404].includes(await rawGet(p)), `网址多打斜杠、带 # 也绕不过权限：${p}`);
  ok((await call("POST", `/join-requests/${jr.id}/approve`, wT)).status === 403, "普通员工不能审核");
  ok((await call("POST", `/join-requests/${jr.id}/approve`, roT)).status === 403, "只读管理员不能审核");
  ok((await call("DELETE", `/join-requests/${jr.id}`, roT)).status === 403, "只读管理员不能拒绝申请");
  const both = await Promise.all([1, 2].map(() => call("POST", `/join-requests/${jr.id}/approve`, aT, {})));
  ok(both.map(x => x.status).sort().join() === "200,404", "两个人同时点通过，只有一个生效");
  const approved = both.find(x => x.status === 200);
  ok(approved.status === 200 && approved.j.user.role === "worker", "通过申请，默认计件工（申请时自带的岗位不算数）");
  ok((await call("POST", "/login", null, applicant)).status === 200, "通过后用自己设的密码登录");
  ok((await call("POST", `/join-requests/${jr.id}/approve`, aT, {})).status === 404, "同一条申请不能通过两次");
  await call("POST", "/join", null, { ...applicant, phone: "13500002222" });
  const jr2 = (await joinList())[0];
  await call("POST", "/users", aT, { name: "先建的", phone: "13500002222" });
  ok((await call("POST", `/join-requests/${jr2.id}/approve`, aT, {})).status === 400, "申请期间手机号已建过账号就不能再通过");
  ok((await call("DELETE", `/join-requests/${jr2.id}`, aT)).status === 200 && !(await joinList()).length, "拒绝后申请消失");

  // ---- 菲票模板（菲票设计器存的排版） ----
  const tplBody = { name: "测试菲票", widthMm: 40, heightMm: 60, paper: "none",
    items: [{ type: "field", field: "bundleNo", x: 3, y: 3, w: 20, h: 5, fontSize: 10 }] };
  const tkNew = await call("POST", "/ticket-templates", aT, tplBody);
  ok(tkNew.status === 200 && tkNew.j.template.id, "新增菲票模板");
  const tkId = tkNew.j.template.id;
  const tkList = await call("GET", "/ticket-templates", aT);
  ok(tkList.j.list.some(t => t.id === tkId), "模板列表里有它");
  ok(tkList.j.defaultId === tkId, "第一份模板自动成为默认");
  ok((await call("POST", "/ticket-templates", aT, { name: "", items: [] })).status === 400, "模板名称不能为空");
  // 坏数据会印废一卷纸，所以越界的坐标必须在后端夹回画布内
  const bad = await call("POST", "/ticket-templates", aT,
    Object.assign({}, tplBody, { name: "越界", items: [{ type: "field", field: "qty", x: 999, y: 999, w: 999, h: 999 }] }));
  const it = bad.j.template.items[0];
  ok(it.x <= 40 && it.y <= 60 && it.x + it.w <= 40 && it.y + it.h <= 60, "越界的组件被夹回画布内");
  ok(bad.j.template.items.length === 1 && bad.j.template.items[0].field === "qty", "认识的字段保留下来");
  const junk = await call("POST", "/ticket-templates", aT,
    Object.assign({}, tplBody, { name: "脏字段", items: [{ type: "怪类型", field: "不存在的字段", x: 1, y: 1 }] }));
  ok(junk.j.template.items[0].type === "text" && junk.j.template.items[0].field === null, "不认识的类型和字段被丢掉");
  // 字体名会被前端拼进 style 属性，后端必须把分号花括号这类字符洗掉
  const font = await call("POST", "/ticket-templates", aT, Object.assign({}, tplBody, { name: "字体",
    items: [{ type: "text", x: 1, y: 1, w: 10, h: 4, font: "SimHei; position:fixed; top:0}" }] }));
  ok(!/[;{}]/.test(font.j.template.items[0].font), "字体名里的分号花括号被洗掉");
  ok(font.j.template.items[0].font.startsWith("SimHei"), "字体名本身留下来了");
  const fontOk = await call("POST", "/ticket-templates", aT, Object.assign({}, tplBody, { name: "字体2",
    items: [{ type: "text", x: 1, y: 1, w: 10, h: 4, font: "Times New Roman" }] }));
  ok(fontOk.j.template.items[0].font === "Times New Roman", "正常字体名原样保留");
  const upd = await call("POST", "/ticket-templates", aT, Object.assign({}, tplBody, { id: tkId, name: "改过名" }));
  ok(upd.status === 200 && upd.j.template.name === "改过名", "按 id 改模板");
  ok((await call("GET", "/ticket-templates", aT)).j.list.filter(t => t.id === tkId).length === 1, "改模板不会多出一份");
  ok((await call("POST", "/ticket-templates", aT, { id: "不存在", name: "x", items: [] })).status === 404, "改不存在的模板报 404");
  ok((await call("POST", "/ticket-templates", wT, tplBody)).status === 403, "普通员工不能改菲票模板");
  // 删掉默认模板时默认值要顺延，不能指向空气
  const tk2 = (await call("POST", "/ticket-templates", aT, Object.assign({}, tplBody, { name: "第二份" }))).j.template;
  await call("POST", `/ticket-templates/${tk2.id}/default`, aT);
  ok((await call("GET", "/ticket-templates", aT)).j.defaultId === tk2.id, "设为默认");
  ok((await call("DELETE", `/ticket-templates/${tk2.id}`, aT)).status === 200, "删除模板");
  const afterDel = await call("GET", "/ticket-templates", aT);
  ok(afterDel.j.defaultId && afterDel.j.list.some(t => t.id === afterDel.j.defaultId), "删掉默认模板后默认值顺延到还在的那份");

  // ---- 操作记录：场景 / 关键词 / 时间筛选 ----
  const opLog = await call("GET", "/operations", aT);
  ok(opLog.status === 200 && opLog.j.logs.length > 0, "操作记录拿得到");
  ok(opLog.j.logs[0].user_name && opLog.j.logs[0].sceneName, "每条带操作人和场景名");
  ok(opLog.j.scenes.some(x => x.k === "staff" && x.label === "员工管理"), "场景列表取自权限树");
  ok(opLog.j.logs.some(l => l.scene === "staff"), "员工相关的操作记在「员工管理」场景下");
  ok(opLog.j.logs.some(l => l.scene === "styles"), "款式相关的操作记在「款式管理」场景下");
  ok((await call("GET", "/operations?scene=staff", aT)).j.logs.every(l => l.scene === "staff"), "按场景筛");
  ok((await call("GET", "/operations?scene=staff", aT)).j.total < opLog.j.total, "筛完比全部少");
  ok((await call("GET", `/operations?kw=${encodeURIComponent("新增岗位")}`, aT)).j.logs
    .every(l => l.action.includes("新增岗位")), "按关键词筛内容");
  ok((await call("GET", `/operations?type=${encodeURIComponent("修改款式")}`, aT)).j.logs.every(l => l.typeName === "修改款式"), "按操作类型筛");
  ok((await call("GET", "/operations?from=2020-01-01&to=2020-01-02", aT)).j.total === 0, "按时间筛，区间外一条都没有");
  ok((await call("GET", "/operations?page=99", aT)).j.logs.length === 0, "翻到没有的页是空列表，不报错");
  ok((await call("GET", "/operations", wT)).status === 403, "计件工看不了操作记录");

  // ---- 配置信息（模板设置） ----
  const flags0 = await call("GET", "/settings/flags", aT);
  ok(flags0.status === 200 && flags0.j.flags.hidePrice === true && flags0.j.flags.printAutoClose === false,
    "配置信息有默认值：工价显示配置默认开、打印后自动关预览默认关");
  const flags1 = await call("POST", "/settings/flags", aT, { printAutoClose: true });
  ok(flags1.status === 200 && flags1.j.flags.printAutoClose === true && flags1.j.flags.hidePrice === true,
    "只传一个开关，另一个保持原样");
  ok((await call("GET", "/settings/flags", wT)).j.flags.printAutoClose === true, "员工也读得到配置（前端要按它决定行为）");
  ok((await call("POST", "/settings/flags", wT, { hidePrice: false })).status === 403, "计件工不能改配置");
  await call("POST", "/settings/flags", aT, { printAutoClose: false });

  ok((await call("POST", "/roles", wT, { label: "偷偷加个岗位" })).status === 403, "计件工不能加岗位");
  ok((await call("POST", "/depts", wT, { name: "偷偷加个部门" })).status === 403, "计件工不能加部门");
  ok((await call("GET", "/depts", wT)).status === 403, "计件工看不了部门列表");

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error("ERROR", e); process.exit(1); });
