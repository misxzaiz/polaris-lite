/**
 * panel-session 插件的服务端半边（/api/panel-session/*）：
 * 「AI 可实时操作面板」的通用状态层（PanelSession）。
 *
 * 目标（2026-12-06 小陈拍板的可行性验证 → 实施）：
 * 1. AI 对话里内嵌面板后，AI 能通过工具在当前面板上**实时持续操作**（用户实时可见）；
 * 2. 面板有自己的 id（panelSessionId）；
 * 3. 跨会话可继承——中断会话后，后续会话凭同一 id 恢复面板状态继续操作
 *    （例：画图面板中断后，后面对话继续画）。
 *
 * 设计：
 * - 面板会话 = { sessionId, kind, title, state, version, createdAt, updatedAt }；
 *   state 由各能力插件自定义（画板=笔迹数组，地图=视图+marker），本层只存取与广播；
 * - 持久化走 kv-store service（sqlite，跨设备/跨会话共享；namespace='panel-session'）；
 * - 实时性：本层只负责「状态变更 + 版本递增」，前端经既有 SSE/轮询刷新
 *   （与 html-preview 的 hp-previews-changed 同思路，不新增长连接通道）；
 * - 安全：会话 cookie 硬门禁（与 kv-store/html-preview 同档）；sessionId 服务端生成
 *   uuid，请求侧只认 uuid 正则；state ≤ 512KB（画板/地图足够，防滥用）；
 *   PLITE_PANEL_SESSION=0 一键禁用。
 *
 * 端点：
 *   POST /api/panel-session/create { kind, title?, state? } → { session }
 *   GET  /api/panel-session/get?sessionId=              → { session } | { session: null }
 *   POST /api/panel-session/update { sessionId, state?, title? } → { session }（乐观锁可选 expectedVersion）
 *   GET  /api/panel-session/list?kind=&limit=           → { sessions: [...] }（按 updatedAt 倒序）
 */
import { randomUUID } from 'node:crypto';

const MAX_STATE_BYTES = 512 * 1024;
const MAX_TITLE_LEN = 80;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NS = 'panel-session';
const INDEX_KEY = '__index__'; // 会话元信息索引（不含大 state，列表用）

function nowMs() {
  return Date.now();
}

/** 索引条目：列表/继承选择用，不含大 state */
function metaOf(s) {
  return { sessionId: s.sessionId, kind: s.kind, title: s.title, version: s.version, createdAt: s.createdAt, updatedAt: s.updatedAt };
}

import { registerPanelSessionTools } from './tool.mjs';

export function createServerPart(options = {}) {
  if (process.env.PLITE_PANEL_SESSION === '0') {
    // 与其它插件同款一键禁用：返回 503 中间件
    return function panelSessionDisabled(_req, res) {
      res.statusCode = 503;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify({ ok: false, error: 'panel-session disabled (PLITE_PANEL_SESSION=0)' }));
    };
  }

  const getSession = options.getSession;
  // 本地回环 Bearer（auth-session 临时凭证）：agent-runner 服务端编排 loopback 调用
  // 走系统 token（与 html-preview 同一纪律）。会话 cookie 或有效 Bearer 二选一放行。
  const verifyTempToken = options.verifyTempToken;
  // kv-store service 是**同步**接口（kv.get/kv.set 直连 sqlite，见 kv-store/server.mjs createKvAccess）；
  // 与 long-memory 等消费方一致，直接取 service 同步调用，不走 HTTP。
  const kv = options.registry?.getService?.('kv-store') ?? null;
  if (!kv) throw new Error('panel-session 依赖 kv-store service（请启用 kv-store 插件）');

  async function kvGet(key) {
    return kv.get(NS, key) ?? null;
  }
  async function kvSet(key, value) {
    kv.set(NS, key, value);
  }

  async function readIndex() {
    const v = await kvGet(INDEX_KEY);
    return Array.isArray(v?.items) ? v.items : [];
  }
  async function writeIndex(items) {
    await kvSet(INDEX_KEY, { items: items.slice(0, 500) });
  }

  async function readSession(sessionId) {
    if (typeof sessionId !== 'string' || !UUID_RE.test(sessionId)) return null;
    return await kvGet(sessionId);
  }

  async function upsert(session, { touchIndex = true } = {}) {
    await kvSet(session.sessionId, session);
    if (!touchIndex) return;
    const items = await readIndex();
    const meta = metaOf(session);
    const i = items.findIndex((m) => m.sessionId === session.sessionId);
    if (i >= 0) items[i] = meta;
    else items.unshift(meta);
    await writeIndex(items);
  }

  async function handle(req, res, url) {
    // 会话 cookie 或本地回环 Bearer（agent-runner 系统凭证）二选一（对齐 html-preview）
    const authHeader = String(req.headers?.authorization ?? '');
    const bearerValid = !!(authHeader.startsWith('Bearer ') && verifyTempToken?.(authHeader.slice(7)));
    const session = getSession?.(req);
    if (!session && !bearerValid) {
      res.statusCode = 401;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify({ ok: false, error: 'unauthorized' }));
      return;
    }

    const send = (code, obj) => {
      res.statusCode = code;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify(obj));
    };
    const readBody = () => new Promise((resolveBody) => {
      let data = '';
      let overflow = false;
      req.on('data', (c) => {
        data += c;
        if (data.length > MAX_STATE_BYTES + 4096) { overflow = true; req.destroy(); }
      });
      req.on('end', () => resolveBody(overflow ? null : data));
      req.on('error', () => resolveBody(null));
    });

    try {
      const url = new URL(req.url ?? '/', 'http://localhost');
      const path = url.pathname;

      if (req.method === 'POST' && path === '/api/panel-session/create') {
        const body = JSON.parse((await readBody()) || '{}');
        const kind = String(body.kind ?? '').trim();
        if (!/^[a-z][a-z0-9-]{0,40}$/.test(kind)) return send(400, { ok: false, error: 'kind 不合法（小写字母/数字/短横线，≤41 字符）' });
        const title = String(body.title ?? kind).slice(0, MAX_TITLE_LEN);
        const state = body.state && typeof body.state === 'object' ? body.state : {};
        const s = {
          sessionId: randomUUID(),
          kind,
          title,
          state,
          version: 1,
          createdAt: nowMs(),
          updatedAt: nowMs(),
        };
        await upsert(s);
        return send(200, { ok: true, session: s });
      }

      if (req.method === 'GET' && path === '/api/panel-session/get') {
        const s = await readSession(url.searchParams.get('sessionId') ?? '');
        return send(200, { ok: true, session: s });
      }

      if (req.method === 'POST' && path === '/api/panel-session/update') {
        const body = JSON.parse((await readBody()) || '{}');
        const cur = await readSession(String(body.sessionId ?? ''));
        if (!cur) return send(404, { ok: false, error: 'panel session 不存在' });
        // 乐观锁（可选）：并发操作时防覆盖；不传 expectedVersion 则宽松写入
        if (Number.isInteger(body.expectedVersion) && body.expectedVersion !== cur.version) {
          return send(409, { ok: false, error: '版本冲突', session: cur });
        }
        const next = {
          ...cur,
          state: body.state !== undefined ? (body.state && typeof body.state === 'object' ? body.state : cur.state) : cur.state,
          title: body.title !== undefined ? String(body.title).slice(0, MAX_TITLE_LEN) : cur.title,
          version: cur.version + 1,
          updatedAt: nowMs(),
        };
        await upsert(next);
        return send(200, { ok: true, session: next });
      }

      if (req.method === 'GET' && path === '/api/panel-session/list') {
        const kind = url.searchParams.get('kind');
        const limit = Math.min(100, Math.max(1, Number(url.searchParams.get('limit') ?? 30)));
        let items = await readIndex();
        if (kind) items = items.filter((m) => m.kind === kind);
        return send(200, { ok: true, sessions: items.slice(0, limit) });
      }

      return send(404, { ok: false, error: 'not found' });
    } catch (err) {
      return send(500, { ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  }

  // 工具注册：启用本插件即注册 panel_open / panel_update / panel_get。
  // 事件 emit 不在此注入——工具 invoke 时经 host.emit(run, ...) 拿 runner 的事件通道
  // （与 html-preview / app-updater 的 artifact.created 同一模式）。
  if (options.registry) {
    registerPanelSessionTools(options.registry);
  }

  // connect 风格中间件：只处理 /api/panel-session/*，其余放行（与 kv-store 同模式）
  return async function panelSessionApi(req, res, next) {
    const pathname = (req.url ?? '').split('?')[0];
    if (!pathname.startsWith('/api/panel-session/')) return next?.();
    return handle(req, res);
  };
}
