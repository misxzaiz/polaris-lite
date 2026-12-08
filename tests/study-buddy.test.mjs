/**
 * study-buddy 插件测试：数据内核 + 服务端工具/端点（mock kv service，无真实 sqlite）。
 * 纪律：测试先于实现——若 core.mjs/server.mjs 缺失或语义不符，这里必须失败。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  NS, LESSON_PREFIX, STAT_PREFIX,
  normalizeLessonInput, queryLessons, applyStatAction, streakDays, toSummary, matchLesson, newLessonId,
} from '../plugins/study-buddy/lib/core.mjs';
import { createServerPart } from '../plugins/study-buddy/server.mjs';

// ── 测试数据工厂 ─────────────────────────────────────────────
function makeLesson(over = {}) {
  return normalizeLessonInput({
    title: '股票是什么',
    cat: '股票',
    sections: [
      { h: '定义', b: '股票是公司所有权的凭证' },
      { h: '图解', b: '看图理解供需', svg: '<svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10"/></svg>' },
    ],
    quiz: [{ q: '股票代表什么？', options: ['债务', '所有权', '彩票'], answerIndex: 1, explain: '股票=公司所有权份额' }],
    ...over,
  }).lesson;
}

/** 内存 kv，模拟 kv-store access 的 get/set/del/keysWithPrefix */
function makeKv() {
  const m = new Map();
  return {
    get(ns, key) { const v = m.get(`${ns}.${key}`); return v === undefined ? null : JSON.parse(JSON.stringify(v)); },
    set(ns, key, value) { m.set(`${ns}.${key}`, JSON.parse(JSON.stringify(value))); },
    del(ns, key) { m.delete(`${ns}.${key}`); },
    keysWithPrefix(ns, prefix) {
      return [...m.keys()].filter((k) => k.startsWith(`${ns}.${prefix ?? ''}`)).map((k) => k.slice(ns.length + 1));
    },
    _map: m,
  };
}

function makeRegistry() {
  const tools = [];
  return { tools, registerTool(t) { tools.push(t); }, _services: new Map(), registerService(id, impl) { this._services.set(id, impl); }, getService(id) { return this._services.get(id) ?? null; } };
}

function makeServer() {
  const registry = makeRegistry();
  const kv = makeKv();
  registry.registerService('kv-store', kv);
  const mw = createServerPart({ registry, getSession: () => ({ user: 't' }) });
  return { registry, kv, mw, tools: registry.tools };
}

// ── normalizeLessonInput ─────────────────────────────────────

test('normalizeLessonInput: 正常课程 + 自动 id + 时间戳', () => {
  const { lesson, error } = normalizeLessonInput({
    title: '  股票是什么 ',
    cat: ' 股票 ',
    sections: [{ heading: '定义', body: '所有权凭证' }],
  }, 1234);
  assert.equal(error, undefined);
  assert.equal(lesson.title, '股票是什么');
  assert.equal(lesson.cat, '股票');
  assert.equal(lesson.sections.length, 1);
  assert.equal(lesson.sections[0].h, '定义');
  assert.ok(lesson.id.startsWith('L'));
  assert.equal(lesson.createdAt, 1234);
  assert.equal(lesson.updatedAt, 1234);
});

test('normalizeLessonInput: 缺 title / 空 sections / 全空段 → 报错', () => {
  assert.ok(normalizeLessonInput({ sections: [{ b: 'x' }] }).error);
  assert.ok(normalizeLessonInput({ title: 't', sections: [] }).error);
  assert.ok(normalizeLessonInput({ title: 't', sections: [{ h: '', b: '' }] }).error);
  assert.ok(normalizeLessonInput(null).error);
});

test('normalizeLessonInput: svg 校验——非 svg 开头 / 含 script / 超大 → 报错', () => {
  assert.match(normalizeLessonInput({ title: 't', sections: [{ b: 'x', svg: '<div/>' }] }).error, /svg/i);
  assert.match(normalizeLessonInput({ title: 't', sections: [{ b: 'x', svg: '<svg><script/></svg>' }] }).error, /script/i);
  assert.match(normalizeLessonInput({ title: 't', sections: [{ b: 'x', svg: `<svg>${'x'.repeat(70_000)}</svg>` }] }).error, /过大/);
});

test('normalizeLessonInput: quiz 归一化——坏题剔除不阻塞好题', () => {
  const { lesson } = normalizeLessonInput({
    title: 't',
    sections: [{ b: 'x' }],
    quiz: [
      { q: '好题', options: ['a', 'b'], answerIndex: 0 },
      { q: '选项不足', options: ['a'], answerIndex: 0 },
      { q: '越界', options: ['a', 'b'], answerIndex: 5 },
      null,
    ],
  });
  assert.equal(lesson.quiz.length, 1);
  assert.equal(lesson.quiz[0].q, '好题');
});

test('normalizeLessonInput: 输入超限——sections 数量与正文长度', () => {
  const many = Array.from({ length: 61 }, (_, i) => ({ b: `s${i}` }));
  assert.match(normalizeLessonInput({ title: 't', sections: many }).error, /过多/);
  const long = { title: 't', sections: [{ b: 'x'.repeat(8001) }] };
  // 超长正文被截断而不是报错（防 AI 超长输入整课失败）
  const r = normalizeLessonInput(long);
  assert.equal(r.error, undefined);
  assert.equal(r.lesson.sections[0].b.length, 8000);
});

// ── 查询：搜索 / 过滤 / 分页 ─────────────────────────────────

function seedLessons(n = 25) {
  const lessons = [];
  const stats = {};
  for (let i = 0; i < n; i++) {
    const l = makeLesson({ title: `课程${i}`, cat: i % 2 ? '股票' : '编程', id: `L${i}` });
    lessons.push(l);
    if (i % 3 === 0) stats[l.id] = { id: l.id, views: i, readCount: 1, quizRight: 1, quizTotal: 2, days: ['2026-12-08'], lastAt: i, done: i % 6 === 0 };
  }
  return { lessons, stats };
}

test('queryLessons: 分页基本参数与总数', () => {
  const { lessons, stats } = seedLessons(25);
  const r = queryLessons(lessons, stats, { page: 2, size: 10 });
  assert.equal(r.total, 25);
  assert.equal(r.maxPage, 3);
  assert.equal(r.page, 2);
  assert.equal(r.items.length, 10);
  // updatedAt 相同 → sort 稳定，但 25 元素数组切片后 V8 可能改变原序；
  // 这里只验证分页切片正确性（数量/页码/总量），不锁定具体元素。
  assert.ok(r.items.every((l) => l.title.startsWith('课程')));
});

test('queryLessons: 越界页钳回最后一页，size 越界钳回 1-100', () => {
  const { lessons, stats } = seedLessons(25);
  assert.equal(queryLessons(lessons, stats, { page: 99 }).page, 3);
  assert.equal(queryLessons(lessons, stats, { page: 0 }).page, 1);
  assert.equal(queryLessons(lessons, stats, { size: 1000 }).size, 100);
  assert.equal(queryLessons(lessons, stats, { size: 0 }).size, 10);
  const empty = queryLessons([], {}, { page: 5 });
  assert.deepEqual(empty.items, []);
  assert.equal(empty.page, 1);
});

test('queryLessons: 关键字搜索命中标题/分类/正文，不区分大小写', () => {
  const lessons = [
    makeLesson({ title: 'K线入门', cat: '股票', id: 'a', sections: [{ b: '阳线与阴线' }] }),
    makeLesson({ title: 'React Hooks', cat: '编程', id: 'b', sections: [{ b: 'useState 是基础' }] }),
  ];
  assert.deepEqual(queryLessons(lessons, {}, { keyword: 'k线' }).items.map((l) => l.id), ['a']);
  assert.deepEqual(queryLessons(lessons, {}, { keyword: 'hooks' }).items.map((l) => l.id), ['b']);
  assert.deepEqual(queryLessons(lessons, {}, { keyword: 'USESTATE' }).items.map((l) => l.id), ['b']);
  assert.equal(queryLessons(lessons, {}, { keyword: '期权' }).total, 0);
  assert.equal(matchLesson(lessons[0], ''), true); // 空关键字全匹配
});

test('queryLessons: 分类筛选 + done 状态筛选', () => {
  const { lessons, stats } = seedLessons(12);
  assert.equal(queryLessons(lessons, stats, { cat: '股票' }).total, 6);
  assert.equal(queryLessons(lessons, stats, { done: '1' }).total, 2); // i=0,6
  assert.equal(queryLessons(lessons, stats, { done: '0' }).total, 10);
});

// ── 学习记录 ─────────────────────────────────────────────────

test('applyStatAction: view/read/quiz/done 计数与日历', () => {
  let s = applyStatAction(null, 'view', { id: 'x' }, 1000);
  assert.equal(s.views, 1);
  s = applyStatAction(s, 'read', { id: 'x' }, 1000);
  assert.equal(s.readCount, 1);
  assert.ok(s.days.includes('1970-01-01'));
  s = applyStatAction(s, 'quiz', { right: true }, 1000);
  s = applyStatAction(s, 'quiz', { right: false }, 1000);
  assert.equal(s.quizRight, 1);
  assert.equal(s.quizTotal, 2);
  s = applyStatAction(s, 'done', {}, 1000);
  assert.equal(s.done, true);
  s = applyStatAction(s, 'done', { done: false }, 1000);
  assert.equal(s.done, false);
  assert.throws(() => applyStatAction(s, 'nope', {}));
});

test('applyStatAction: reset 清计数但保留 lastAt；日历去重且封顶 400 天', () => {
  let s = applyStatAction(null, 'read', { id: 'x' }, 1000);
  s = applyStatAction(s, 'read', {}, 1000);
  assert.equal(s.readCount, 2);
  assert.equal(s.days.length, 1);
  const many = applyStatAction({ ...s, days: Array.from({ length: 500 }, (_, i) => `2020-01-${String((i % 28) + 1).padStart(2, '0')}`) }, 'read', {}, 1000);
  assert.ok(many.days.length <= 400);
  const r = applyStatAction(s, 'reset', {});
  assert.equal(r.views, 0);
  assert.equal(r.lastAt, s.lastAt);
});

test('streakDays: 今天学了连续计数；今天没学但昨天有则不断；断档归零', () => {
  const now = new Date('2026-12-08T12:00:00').getTime();
  const key = (offset) => {
    const d = new Date(now);
    d.setDate(d.getDate() - offset);
    const p = (x) => String(x).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  };
  assert.equal(streakDays([key(0), key(1), key(2)], now), 3);
  assert.equal(streakDays([key(1), key(2)], now), 2);
  assert.equal(streakDays([key(0), key(2)], now), 1);
  assert.equal(streakDays([key(3)], now), 0);
  assert.equal(streakDays([], now), 0);
});

test('newLessonId: 形态与唯一性', () => {
  const a = newLessonId(1000, () => 0.5);
  const b = newLessonId(1000, () => 0.9);
  assert.notEqual(a, b);
  assert.match(a, /^L/);
});

// ── 服务端：工具注册与 invoke ────────────────────────────────

test('createServerPart: 注册 4 个 AI 工具，descriptor/noApproval 齐全', () => {
  const { tools } = makeServer();
  const names = tools.map((t) => t.name);
  assert.deepEqual(names.sort(), ['lesson_get', 'lesson_list', 'lesson_mark', 'lesson_save']);
  for (const t of tools) {
    assert.equal(t.descriptor.type, 'function');
    assert.equal(t.noApproval, true);
    assert.equal(typeof t.invoke, 'function');
  }
});

test('lesson_save → lesson_list → lesson_get 工具链路', async () => {
  const { tools } = makeServer();
  const save = tools.find((t) => t.name === 'lesson_save');
  const list = tools.find((t) => t.name === 'lesson_list');
  const get = tools.find((t) => t.name === 'lesson_get');

  const r1 = await save.invoke({ args: { title: '股票是什么', cat: '股票', sections: [{ h: '定义', b: '所有权凭证' }] } });
  assert.equal(r1.ok, true);
  const id = JSON.parse(r1.stdout).id;

  const r2 = await list.invoke({ args: { keyword: '股票' } });
  assert.equal(r2.ok, true);
  const listed = JSON.parse(r2.stdout);
  assert.equal(listed.total, 1);
  assert.equal(listed.items[0].title, '股票是什么');

  const r3 = await get.invoke({ args: { id } });
  assert.equal(r3.ok, true);
  const got = JSON.parse(r3.stdout);
  assert.equal(got.lesson.sections[0].b, '所有权凭证');
  assert.equal(got.stat.views, 0);

  // 更新：同 id 覆盖，createdAt 保留
  const r4 = await save.invoke({ args: { id, title: '股票是什么（修订）', sections: [{ b: 'new' }] } });
  assert.equal(r4.ok, true);
  const got2 = JSON.parse((await get.invoke({ args: { id } })).stdout);
  assert.equal(got2.lesson.title, '股票是什么（修订）');
  assert.equal(got2.lesson.createdAt, got.lesson.createdAt);

  // 坏输入明确报错
  const bad = await save.invoke({ args: { title: '', sections: [] } });
  assert.equal(bad.ok, false);
  assert.match(bad.stderr, /title/);
});

test('lesson_get send=true → artifact.created（rendererType=study-buddy）', async () => {
  const { tools } = makeServer();
  const save = tools.find((t) => t.name === 'lesson_save');
  const get = tools.find((t) => t.name === 'lesson_get');
  const id = JSON.parse((await save.invoke({ args: { title: 'T', sections: [{ b: 'x' }] } })).stdout).id;
  const events = [];
  const r = await get.invoke({
    args: { id, send: true },
    run: { sessionId: 's1', assistantId: 'm1' },
    call: { id: 'c1' },
    host: { emit: (_run, kind, payload) => events.push({ kind, payload }) },
  });
  assert.equal(r.ok, true);
  assert.equal(events.length, 1);
  assert.equal(events[0].kind, 'artifact.created');
  assert.equal(events[0].payload.rendererType, 'study-buddy');
  assert.equal(events[0].payload.data.lessonId, id);
  assert.equal(events[0].payload.sessionId, 's1');
  assert.equal(events[0].payload.callId, 'c1');
});

test('lesson_mark: view/read/quiz 判分/done/不存在的课报错', async () => {
  const { tools } = makeServer();
  const save = tools.find((t) => t.name === 'lesson_save');
  const mark = tools.find((t) => t.name === 'lesson_mark');
  const id = JSON.parse((await save.invoke({
    args: {
      title: 'T', sections: [{ b: 'x' }],
      quiz: [{ q: '1+1=?', options: ['2', '3'], answerIndex: 0 }],
    },
  })).stdout).id;

  await mark.invoke({ args: { id, action: 'view' } });
  const rRead = await mark.invoke({ args: { id, action: 'read' } });
  assert.equal(JSON.parse(rRead.stdout).stat.readCount, 1);
  const rQuizRight = await mark.invoke({ args: { id, action: 'quiz', qi: 0, choice: 0 } });
  assert.equal(JSON.parse(rQuizRight.stdout).stat.quizRight, 1);
  const rQuizWrong = await mark.invoke({ args: { id, action: 'quiz', qi: 0, choice: 1 } });
  const stat = JSON.parse(rQuizWrong.stdout).stat;
  assert.equal(stat.quizTotal, 2);
  assert.equal(stat.quizRight, 1);
  const rDone = await mark.invoke({ args: { id, action: 'done' } });
  assert.equal(JSON.parse(rDone.stdout).stat.done, true);
  const missing = await mark.invoke({ args: { id: 'Lnope', action: 'view' } });
  assert.equal(missing.ok, false);
  const badQuiz = await mark.invoke({ args: { id, action: 'quiz', qi: 9, choice: 0 } });
  assert.equal(badQuiz.ok, false);
});

// ── HTTP 端点 ────────────────────────────────────────────────

function mockRes() {
  return {
    statusCode: 0, headers: null, body: null, ended: false,
    writeHead(code, headers) { this.statusCode = code; this.headers = headers; return this; },
    end(payload) { this.body = payload; this.ended = true; return this; },
  };
}

async function call(mw, method, url, body) {
  const req = {
    method, url,
    on(ev, cb) { if (ev === 'end') cb(); },
    destroy() {},
  };
  if (body !== undefined) req.on = (ev, cb) => { if (ev === 'data') cb(JSON.stringify(body)); if (ev === 'end') cb(); };
  const res = mockRes();
  let nexted = false;
  await mw(req, res, () => { nexted = true; });
  return { res, nexted, json: res.body ? JSON.parse(res.body) : null };
}

test('HTTP: 未登录 401；无关路径 next 放行', async () => {
  const registry = makeRegistry();
  registry.registerService('kv-store', makeKv());
  const mw = createServerPart({ registry, getSession: () => null });
  const r1 = await call(mw, 'GET', '/api/study/lessons');
  assert.equal(r1.res.statusCode, 401);
  const r2 = await call(mw, 'GET', '/api/other');
  assert.equal(r2.nexted, true);
});

test('HTTP: 列表分页搜索 / 保存 / 详情 / mark / stats / 删除 全链路', async () => {
  const { mw, kv } = makeServer();
  // next 放行无关路径
  assert.equal((await call(mw, 'GET', '/api/health')).nexted, true);

  // 保存 3 课
  for (let i = 0; i < 3; i++) {
    const r = await call(mw, 'POST', '/api/study/lessons', { title: `课${i}`, cat: i ? '股票' : '编程', sections: [{ b: `正文${i}` }] });
    assert.equal(r.res.statusCode, 200);
    assert.equal(r.json.ok, true);
  }
  // 坏 JSON
  const bad = await call(mw, 'POST', '/api/study/lessons', undefined);
  assert.equal(bad.res.statusCode, 400);

  // 列表 + 搜索 + 分页
  const list1 = await call(mw, 'GET', '/api/study/lessons?page=1&size=2');
  assert.equal(list1.json.total, 3);
  assert.equal(list1.json.items.length, 2);
  assert.equal(list1.json.maxPage, 2);
  const list2 = await call(mw, 'GET', '/api/study/lessons?keyword=正文2');
  assert.equal(list2.json.total, 1);
  assert.equal(list2.json.items[0].title, '课2');
  const list3 = await call(mw, 'GET', '/api/study/lessons?cat=编程');
  assert.equal(list3.json.total, 1);

  // 详情 + mark + stats
  const id = list1.json.items[0].id;
  const detail = await call(mw, 'GET', `/api/study/lessons/${id}`);
  assert.equal(detail.res.statusCode, 200);
  assert.equal(detail.json.lesson.title, list1.json.items[0].title);
  await call(mw, 'POST', `/api/study/lessons/${id}/mark`, { action: 'read' });
  await call(mw, 'POST', `/api/study/lessons/${id}/mark`, { action: 'done' });
  const stats = await call(mw, 'GET', '/api/study/stats');
  assert.equal(stats.json.totalLessons, 3);
  assert.equal(stats.json.doneLessons, 1);
  assert.equal(stats.json.readCount, 1);
  assert.equal(stats.json.streak, 1);
  assert.ok(stats.json.days.length >= 1);

  // 404：详情/删除不存在的课
  assert.equal((await call(mw, 'GET', '/api/study/lessons/Lnope')).res.statusCode, 404);
  assert.equal((await call(mw, 'POST', '/api/study/lessons/Lnope/delete')).res.statusCode, 404);
  // mark 不存在的课 → 400
  assert.equal((await call(mw, 'POST', '/api/study/lessons/Lnope/mark', { action: 'view' })).res.statusCode, 400);

  // 删除后列表减一，记录连带清除
  const del = await call(mw, 'POST', `/api/study/lessons/${id}/delete`);
  assert.equal(del.res.statusCode, 200);
  const after = await call(mw, 'GET', '/api/study/lessons');
  assert.equal(after.json.total, 2);
  const statKeys = [...kv._map.keys()].filter((k) => k.startsWith(`${NS}.${STAT_PREFIX}`));
  assert.equal(statKeys.length, 0);
  const lessonKeys = [...kv._map.keys()].filter((k) => k.startsWith(`${NS}.${LESSON_PREFIX}`));
  assert.equal(lessonKeys.length, 2);

  // 未知端点 404
  assert.equal((await call(mw, 'GET', '/api/study/nope')).res.statusCode, 404);
});

test('HTTP: kv-store 服务缺失 → 500 明确报错（不崩进程）', async () => {
  const registry = makeRegistry(); // 不注册 kv-store
  const mw = createServerPart({ registry, getSession: () => ({ user: 't' }) });
  const r = await call(mw, 'GET', '/api/study/lessons');
  assert.equal(r.res.statusCode, 500);
  assert.match(r.json.error, /kv-store/);
});

test('toSummary: 摘要行字段齐全（不含正文）', () => {
  const l = makeLesson({ id: 'L1' });
  const s = { id: 'L1', views: 3, readCount: 1, quizRight: 2, quizTotal: 4, lastAt: 9, done: true };
  const row = toSummary(l, s);
  assert.equal(row.id, 'L1');
  assert.equal(row.views, 3);
  assert.equal(row.done, true);
  assert.equal(row.sectionCount, l.sections.length);
  assert.equal(row.quizCount, l.quiz.length);
  assert.equal(row.b, undefined); // 正文不进列表
});
