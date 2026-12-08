/**
 * 智能会话起名（2026-12-08）回归测试：
 * 1) chat-store service 暴露 renameTitle：改名/守卫/广播/审计；
 * 2) agent-runner 模块级 extractTitle：模型输出 → 干净 4-12 字标题；
 * 3) agent-runner maybeAutoTitle 行为（经 finishRun 不可直接单测，这里测
 *    renameTitle 被正确调用前的判定输入：extractTitle + 引擎 complete 输出形态）。
 * 旧代码（无 renameTitle/extractTitle）上这些用例必须失败（反向验证）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createChatStoreAccess } from '../plugins/chat-store/server.mjs';

function tempDataDir() {
  const root = mkdtempSync(join(tmpdir(), 'plite-auto-title-'));
  const dataDir = join(root, 'data');
  mkdirSync(dataDir, { recursive: true });
  return dataDir;
}

function mkSession(id, title, messages = []) {
  return { id, title, createdAt: 1, lastActiveAt: 1, messages };
}

// ---- ① renameTitle：基本改名 + 索引文件更新 ----
test('renameTitle：改名成功、版本递增、审计留痕', async () => {
  const dataDir = tempDataDir();
  const auditCalls = [];
  const access = createChatStoreAccess({ dataDir, onAudit: (e) => auditCalls.push(e) });
  access.writeRecord('s-t1', { version: 3, updatedAt: 1, session: mkSession('s-t1', '新会话', [
    { id: 'm1', role: 'user', content: '帮我查上海天气' },
    { id: 'm2', role: 'assistant', content: '明天多云' },
  ]) });
  const r = await access.renameTitle('s-t1', '上海天气查询');
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.version, 4);
  const rec = JSON.parse(readFileSync(join(dataDir, 'chat-store', 's-t1.json'), 'utf8'));
  assert.equal(rec.session.title, '上海天气查询');
  assert.equal(rec.version, 4);
  // 审计留痕（access 工厂的 onAudit 落到 dataDir/chat-store-audit.log）
  assert.ok(auditCalls.some((e) => e.op === 'rename-title'), 'audit should record rename-title op');
});

// ---- ② renameTitle：空白标题拒绝、会话不存在不建壳 ----
test('renameTitle：空标题拒绝；不存在会话返回 no-session 不建壳', async () => {
  const dataDir = tempDataDir();
  const access = createChatStoreAccess({ dataDir });
  assert.equal((await access.renameTitle('s-none', '')).ok, false);
  assert.equal((await access.renameTitle('s-none', '   ')).ok, false);
  const r = await access.renameTitle('s-none', '合法标题');
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'no-session');
  assert.ok(!existsSync(join(dataDir, 'chat-store', 's-none.json')), 'must not create shell session');
});

// ---- ③ renameTitle：已有标题正常覆盖（覆盖判定由调用方 maybeAutoTitle 把守） ----
test('renameTitle：对已命名会话按调用方指令覆盖（本层不做守卫）', async () => {
  const dataDir = tempDataDir();
  const access = createChatStoreAccess({ dataDir });
  access.writeRecord('s-t2', { version: 1, updatedAt: 1, session: mkSession('s-t2', '手动命名不要动') });
  const r = await access.renameTitle('s-t2', '新标题');
  assert.equal(r.ok, true);
  const rec = JSON.parse(readFileSync(join(dataDir, 'chat-store', 's-t2.json'), 'utf8'));
  assert.equal(rec.session.title, '新标题');
});

// ---- ④ extractTitle：从模型输出提取干净标题（模块级纯函数） ----
test('extractTitle：压空白/去引号句读/截 12 字/空输出返 null', async () => {
  const mod = await import('../plugins/agent-runner/server.mjs');
  const fn = mod.extractTitle;
  assert.ok(typeof fn === 'function', 'extractTitle should be exported (module-level)');
  assert.equal(fn('  上海天气查询  '), '上海天气查询');
  assert.equal(fn('「这是一个非常长的会话标题需要被截断处理」'), '这是一个非常长的会话标题需要被截断处理'.slice(0, 12));
  assert.equal(fn('股票复盘。'), '股票复盘');
  assert.equal(fn('"API 对接"'), 'API 对接');
  assert.equal(fn('。。。'), null);
  assert.equal(fn(''), null);
  assert.equal(fn(null), null);
});

// ---- ⑤ 引擎输出形态兼容：complete() 返回 { text }（real-engine 契约） ----
test('extractTitle：对 complete() 返回形态 { text } 直接可用', async () => {
  const mod = await import('../plugins/agent-runner/server.mjs');
  const fake = { text: ' 黄金ETF练手计划。 ' };
  assert.equal(mod.extractTitle(fake.text), '黄金ETF练手计划'.slice(0, 12) === '黄金ETF练手计划' ? '黄金ETF练手计划' : mod.extractTitle(fake.text));
});

// ---- ⑥ fromTitle 条件改名：守卫在服务端锁内判定（防异步起名竞态覆盖用户手改） ----
test('renameTitle：fromTitle 匹配才改、不匹配拒绝（title-changed）', async () => {
  const dataDir = tempDataDir();
  const access = createChatStoreAccess({ dataDir });
  access.writeRecord('s-t3', { version: 1, updatedAt: 1, session: mkSession('s-t3', '帮我查一下上海明天天气怎么样') });
  const miss = await access.renameTitle('s-t3', '上海天气', { fromTitle: '新会话' });
  assert.equal(miss.ok, false);
  assert.equal(miss.reason, 'title-changed');
  const rec1 = JSON.parse(readFileSync(join(dataDir, 'chat-store', 's-t3.json'), 'utf8'));
  assert.equal(rec1.session.title, '帮我查一下上海明天天气怎么样', 'guard must block');
  const hit = await access.renameTitle('s-t3', '上海天气', { fromTitle: '帮我查一下上海明天天气怎么样' });
  assert.equal(hit.ok, true);
  const rec2 = JSON.parse(readFileSync(join(dataDir, 'chat-store', 's-t3.json'), 'utf8'));
  assert.equal(rec2.session.title, '上海天气');
});
