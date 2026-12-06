/**
 * panel-session 服务端半边回归测试（定向子集）。
 *
 * 覆盖「AI 可实时操作面板」通用层的核心契约：
 * 1. create → get → update 的状态闭环 + version 递增；
 * 2. 跨会话继承：同一 sessionId 读回同一状态（中断会话后继续操作的前提）；
 * 3. 索引 list（按 kind 过滤、倒序）；
 * 4. 乐观锁 409 / 非法参数 400 / 未登录 401。
 *
 * 测试反向验证纪律：本文件登记进 npm test；在旧代码上它应当失败（无 /api/panel-session/*）。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, request as httpRequest } from 'node:http';
import { createKvAccess } from '../plugins/kv-store/server.mjs';
import { createServerPart } from '../plugins/panel-session/server.mjs';

/** Windows 下 sqlite WAL 句柄延迟释放：清理失败不判失败（目录在系统临时区） */
function cleanupDir(dir) {
  try { rmSync(dir, { recursive: true, force: true }); } catch { /* EPERM 容忍 */ }
}

function makeHarness({ loggedOut = false } = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), 'panel-session-test-'));
  const kv = createKvAccess({ dataDir });
  const registry = { getService: (id) => (id === 'kv-store' ? kv : null), registerTool: () => {} };
  const handler = createServerPart({
    dataDir,
    registry,
    getSession: () => (loggedOut ? null : { user: 'tester' }),
    verifyTempToken: (t) => t === 'good-system-token',
  });
  const server = createServer((req, res) => {
    handler(req, res).catch(() => {
      if (!res.headersSent) res.statusCode = 500;
      res.end(JSON.stringify({ ok: false, error: 'handler threw' }));
    });
  });
  return { server, dataDir };
}

function req(server, method, path, body, headers = {}) {
  return new Promise((resolveReq, rejectReq) => {
    const addr = server.address();
    const data = body === undefined ? null : JSON.stringify(body);
    const r = httpRequest(
      { host: '127.0.0.1', port: addr.port, method, path, headers: { ...headers, ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}) } },
      (res) => {
        let buf = '';
        res.on('data', (c) => { buf += c; });
        res.on('end', () => {
          let json = null;
          try { json = JSON.parse(buf); } catch { /* ignore */ }
          resolveReq({ status: res.statusCode, json });
        });
      },
    );
    r.on('error', rejectReq);
    if (data) r.write(data);
    r.end();
  });
}

test('panel-session: create→get→update 闭环，version 递增', async () => {
  const h = makeHarness();
  await new Promise((r) => h.server.listen(0, '127.0.0.1', r));
  try {
    const created = await req(h.server, 'POST', '/api/panel-session/create', { kind: 'paint-board', title: '画板', state: { strokes: [] } });
    assert.equal(created.status, 200);
    assert.ok(created.json.session.sessionId);
    assert.equal(created.json.session.version, 1);

    const sid = created.json.session.sessionId;
    const got = await req(h.server, 'GET', `/api/panel-session/get?sessionId=${sid}`);
    assert.equal(got.status, 200);
    assert.equal(got.json.session.kind, 'paint-board');

    const upd = await req(h.server, 'POST', '/api/panel-session/update', {
      sessionId: sid,
      state: { strokes: [{ type: 'path', points: [{ x: 0.1, y: 0.1 }], color: '#fff', width: 3, by: 'ai' }] },
    });
    assert.equal(upd.status, 200);
    assert.equal(upd.json.session.version, 2);
    assert.equal(upd.json.session.state.strokes.length, 1);

    const got2 = await req(h.server, 'GET', `/api/panel-session/get?sessionId=${sid}`);
    assert.equal(got2.json.session.state.strokes.length, 1);
  } finally {
    h.server.close();
    cleanupDir(h.dataDir);
  }
});

test('panel-session: 跨会话继承——同 id 可反复读回最新状态', async () => {
  const h = makeHarness();
  await new Promise((r) => h.server.listen(0, '127.0.0.1', r));
  try {
    const created = await req(h.server, 'POST', '/api/panel-session/create', { kind: 'paint-board', state: { strokes: [{ type: 'text', text: 'a', color: '#000', width: 1 }] } });
    const sid = created.json.session.sessionId;
    // 模拟「中断后另一个会话」继续写
    await req(h.server, 'POST', '/api/panel-session/update', { sessionId: sid, state: { strokes: [
      { type: 'text', text: 'a', color: '#000', width: 1 },
      { type: 'text', text: 'b', color: '#000', width: 1 },
    ] } });
    const got = await req(h.server, 'GET', `/api/panel-session/get?sessionId=${sid}`);
    assert.equal(got.json.session.state.strokes.length, 2, '继承会话必须看到前一会话的全部笔迹');
    assert.equal(got.json.session.version, 2);
  } finally {
    h.server.close();
    cleanupDir(h.dataDir);
  }
});

test('panel-session: list 索引按 kind 过滤且倒序', async () => {
  const h = makeHarness();
  await new Promise((r) => h.server.listen(0, '127.0.0.1', r));
  try {
    const a = await req(h.server, 'POST', '/api/panel-session/create', { kind: 'paint-board', title: 'A' });
    await new Promise((r) => setTimeout(r, 5));
    const b = await req(h.server, 'POST', '/api/panel-session/create', { kind: 'paint-board', title: 'B' });
    await req(h.server, 'POST', '/api/panel-session/create', { kind: 'map', title: 'M' });
    const list = await req(h.server, 'GET', '/api/panel-session/list?kind=paint-board');
    const ids = list.json.sessions.map((s) => s.sessionId);
    assert.deepEqual(ids, [b.json.session.sessionId, a.json.session.sessionId]);
  } finally {
    h.server.close();
    cleanupDir(h.dataDir);
  }
});

test('panel-session: 非法 kind 400 / 未知会话 404 / 乐观锁 409 / 未登录 401', async () => {
  const h = makeHarness();
  await new Promise((r) => h.server.listen(0, '127.0.0.1', r));
  try {
    const bad = await req(h.server, 'POST', '/api/panel-session/create', { kind: 'Bad Kind!' });
    assert.equal(bad.status, 400);

    const nf = await req(h.server, 'POST', '/api/panel-session/update', { sessionId: '00000000-0000-4000-8000-000000000000', state: {} });
    assert.equal(nf.status, 404);

    const created = await req(h.server, 'POST', '/api/panel-session/create', { kind: 'paint-board' });
    const sid = created.json.session.sessionId;
    const conflict = await req(h.server, 'POST', '/api/panel-session/update', { sessionId: sid, state: {}, expectedVersion: 99 });
    assert.equal(conflict.status, 409);
  } finally {
    h.server.close();
    cleanupDir(h.dataDir);
  }

  const h2 = makeHarness({ loggedOut: true });
  await new Promise((r) => h2.server.listen(0, '127.0.0.1', r));
  try {
    const un = await req(h2.server, 'GET', '/api/panel-session/list');
    assert.equal(un.status, 401);

    // 服务端编排 loopback（系统 Bearer）也能通过门禁（agent-runner 调用通道）
    const sys = await req(h2.server, 'POST', '/api/panel-session/create', { kind: 'paint-board' }, { Authorization: 'Bearer good-system-token' });
    assert.equal(sys.status, 200);
    assert.ok(sys.json.session.sessionId);
    const sysGet = await req(h2.server, 'GET', `/api/panel-session/get?sessionId=${sys.json.session.sessionId}`, undefined, { Authorization: 'Bearer good-system-token' });
    assert.equal(sysGet.status, 200);

    // 错误 Bearer 仍拒
    const badTok = await req(h2.server, 'GET', '/api/panel-session/list', undefined, { Authorization: 'Bearer nope' });
    assert.equal(badTok.status, 401);
  } finally {
    h2.server.close();
    cleanupDir(h2.dataDir);
  }
});
