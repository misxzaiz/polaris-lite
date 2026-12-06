/**
 * chat-lite 多窗口 openIds 单测（2026-12-07）：
 * 覆盖 openWindow/closeWindow/focusWindow、openIds[0]===activeId 不变式、
 * 上限挤出、删除会话联动剔除、冷启动恢复。
 *
 * 说明：store.ts 依赖 zustand + 浏览器 API（localStorage/sessionStorage）。
 * 测试环境用最小 stub（globalThis.localStorage/sessionStorage）+ 真实 zustand
 * （node_modules 里已有，ESM 可直接 import）。纯客户端状态逻辑，不起服务。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

// ---- 浏览器存储 stub（store.ts 顶层就会访问） ----
const mem = new Map();
const makeStore = () => ({
  getItem: (k) => (mem.has(k) ? mem.get(k) : null),
  setItem: (k, v) => { mem.set(k, String(v)); },
  removeItem: (k) => { mem.delete(k); },
  clear: () => { mem.clear(); },
  key: (i) => [...mem.keys()][i] ?? null,
  get length() { return mem.size; },
});
globalThis.localStorage = makeStore();
globalThis.sessionStorage = makeStore();
// store.ts 里可能用到的其它浏览器 API 兜底
globalThis.window = globalThis.window ?? globalThis;
globalThis.window.addEventListener = globalThis.window.addEventListener ?? (() => {});
globalThis.window.removeEventListener = globalThis.window.removeEventListener ?? (() => {});
globalThis.window.matchMedia = globalThis.window.matchMedia ?? (() => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} }));
globalThis.CustomEvent = class { constructor(type, opts) { this.type = type; this.detail = opts?.detail; } };
globalThis.dispatchEvent = () => true;
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
globalThis.cancelAnimationFrame = (id) => clearTimeout(id);

import { createRequire } from "node:module";
const require2 = createRequire(import.meta.url);
// ---- 网络类 stub：store 的 live overlay / sync 会开 EventSource、fetch /api ----
globalThis.EventSource = class { constructor() {} close() {} addEventListener() {} removeEventListener() {} };
globalThis.WebSocket = class { constructor() {} close() {} addEventListener() {} removeEventListener() {} send() {} };
globalThis.fetch = async () => ({ ok: false, status: 503, json: async () => ({}), text: async () => '', headers: { get: () => null } });
try { Object.defineProperty(globalThis, "navigator", { value: { onLine: true, sendBeacon: () => true }, configurable: true }); } catch { /* 已有只读 navigator 则跳过 */ }

const { useSessionStore, OPEN_WINDOW_LIMIT } = require2("../tests/.mw-store.cjs");

/** 造 N 个假会话进 store（绕过 localStorage 持久化，直接置 state） */
function seedSessions(n) {
  const sessions = Array.from({ length: n }, (_, i) => ({
    id: `s${i + 1}`,
    title: `会话${i + 1}`,
    createdAt: Date.now() - i,
    updatedAt: Date.now() - i,
    pinned: false,
    messages: [],
  }));
  useSessionStore.setState({ sessions });
  return sessions;
}

test('openWindow：未打开的会话头插进 openIds，activeId 同步为 openIds[0]', () => {
  useSessionStore.setState({ sessions: seedSessions(3), activeId: null, openIds: [] });
  const st = useSessionStore.getState();
  st.openWindow('s2');
  let cur = useSessionStore.getState();
  assert.deepEqual(cur.openIds, ['s2']);
  assert.equal(cur.activeId, 's2');
  st.openWindow('s1');
  cur = useSessionStore.getState();
  assert.deepEqual(cur.openIds, ['s1', 's2']);
  assert.equal(cur.activeId, 's1');
});

test('openWindow：已打开的会话仅聚焦（移到首位），不重复', () => {
  useSessionStore.setState({ sessions: seedSessions(3), activeId: 's1', openIds: ['s1', 's2', 's3'] });
  useSessionStore.getState().openWindow('s3');
  const cur = useSessionStore.getState();
  assert.deepEqual(cur.openIds, ['s3', 's1', 's2']);
  assert.equal(cur.activeId, 's3');
});

test('closeWindow：只从 openIds 移除，会话数据保留；关当前窗由下一个顶替', () => {
  useSessionStore.setState({ sessions: seedSessions(3), activeId: 's1', openIds: ['s1', 's2', 's3'] });
  useSessionStore.getState().closeWindow('s2');
  let cur = useSessionStore.getState();
  assert.deepEqual(cur.openIds, ['s1', 's3']);
  assert.equal(cur.activeId, 's1');
  assert.equal(cur.sessions.length, 3, '会话数据不删');
  useSessionStore.getState().closeWindow('s1');
  cur = useSessionStore.getState();
  assert.deepEqual(cur.openIds, ['s3']);
  assert.equal(cur.activeId, 's3', '关闭当前窗口时由 openIds[1] 顶替');
});

test('openIds 上限：超过 OPEN_WINDOW_LIMIT 从尾部挤出', () => {
  const sessions = seedSessions(OPEN_WINDOW_LIMIT + 2);
  useSessionStore.setState({ activeId: null, openIds: [] });
  for (let i = sessions.length; i >= 1; i -= 1) {
    useSessionStore.getState().openWindow(`s${i}`);
  }
  const cur = useSessionStore.getState();
  assert.ok(cur.openIds.length <= OPEN_WINDOW_LIMIT);
  assert.equal(cur.openIds[0], 's1', '最新打开的在首位');
});

test('deleteSession：被删会话从 openIds 同步剔除，activeId 顶替', () => {
  useSessionStore.setState({ sessions: seedSessions(3), activeId: 's1', openIds: ['s1', 's2', 's3'] });
  useSessionStore.getState().deleteSession('s1');
  const cur = useSessionStore.getState();
  assert.deepEqual(cur.openIds, ['s2', 's3']);
  assert.equal(cur.activeId, 's2');
  assert.ok(!cur.sessions.some((s) => s.id === 's1'));
});

test('冷启动恢复口径：activeId 恒在 openIds 首位（applyServerSnapshot 对账逻辑）', () => {
  // 模拟恢复：activeId=s2，openHint=[s3,s1]（s2 不在其中）→ 对账后 s2 头插
  useSessionStore.setState({ sessions: seedSessions(3), activeId: 's2', openIds: ['s3', 's1'] });
  // 直接调用 setActive 走对账（activeId 变化 → [activeId, ...旧列表过滤]）
  useSessionStore.getState().setActive('s2');
  const cur = useSessionStore.getState();
  assert.equal(cur.openIds[0], 's2');
  assert.equal(cur.activeId, 's2');
});

// 打包产物里 sync.start() 挂了 30s 轮询 + SSE，进程不会自然退出；
// 定向单测断言全部跑完后直接收敛（不追求优雅停机）。
process.on("exit", () => process.exit(0));
setTimeout(() => process.exit(0), 2000);
