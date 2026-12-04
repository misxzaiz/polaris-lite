/**
 * moss-live 插件的服务端半边：MOSS-Live 实时语音会话代理（/api/moss-live/*）。
 *
 * 为什么需要代理（官方文档明确）：浏览器原生 WebSocket 无法设置 Authorization
 * 请求头，而 MOSS-Live 的 API Key 只能放在该头里 → Key 必须留在服务端，
 * 浏览器只连自家网关。
 *
 * 通道设计（与 MOSS /v1/realtime 协议一一对应）：
 *  - POST /api/moss-live/session        建会话（服务端持 key 连上游 WSS，
 *    persona/instructions 注入前端指定的人设；返回 sessionId）
 *  - POST /api/moss-live/session/close  结束会话（发 session.close 停表省积分）
 *  - GET  /api/moss-live/health         { active, upstreamOk }
 *  - 独立升级路径 /api/moss-live/ws?sid=xxx（HTTP Upgrade → WebSocket）：
 *    二进制音频帧 + JSON 事件双向透传（tagged 前缀由前端按协议打）
 *
 * 透传边界：代理不理解音频内容，只按「JSON 文本帧转发 + 二进制帧原样转发」
 * 处理；上游事件（output.transcript.* / response.audio.* 等）原样推给浏览器，
 * 由前端解释渲染。这样协议升级时代理零改动。
 *
 * 安全模型（对齐 voice-radio / pet-buddy 惯例）：
 *  - 会话 cookie 硬门禁（未登录 401 / 升级拒绝）
 *  - Key 只在服务端：环境变量 PLITE_MOSS_LIVE_KEY 优先，否则
 *    <dataDir>/moss-live/config.json 的 apiKey；任何端点不回显 Key
 *  - 并发上限：同进程最多 MAX_SESSIONS 条上游连接（官方同模型 3 条限制，
 *    代理侧再留余量防重复挂起）
 *  - 会话 60 分钟硬超时（官方上限；到点主动 close，防忘了挂断烧积分）
 *
 * 积分提醒（官方计费）：语音 9 积分/分钟、视频更贵，预占 3 分钟；挂断即停表。
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { WebSocket, WebSocketServer } from 'ws';

const DEFAULT_UPSTREAM = 'wss://api.mosi.cn/v1/realtime';
const MODEL_ID = 'moss-live-1.0';
const MAX_SESSIONS = 3;
const SESSION_HARD_TIMEOUT_MS = 60 * 60 * 1000; // 官方单连接上限 60 分钟
const WS_PATH_PREFIX = '/api/moss-live/ws';

/** 活跃上游会话表：sid → { ws, client, startedAt, hardTimer } */
const sessions = new Map();

/** 会话收尾（模块级：REST 与 WS 升级两侧共用） */
function closeSession(sid, reason) {
  const s = sessions.get(sid);
  if (!s) return false;
  sessions.delete(sid);
  clearTimeout(s.hardTimer);
  if (s.adoptTimer) clearTimeout(s.adoptTimer);
  try { if (s.ws.readyState === WebSocket.OPEN) s.ws.send(JSON.stringify({ action: 'session.close' })); } catch { /* noop */ }
  setTimeout(() => { try { s.ws.terminate(); } catch { /* noop */ } }, 2_000);
  try { if (s.client && s.client.readyState === 1) s.client.close(1000, reason ?? 'ended'); } catch { /* noop */ }
  return true;
}

let wsLibWarned = false;

function loadApiKey(dataDir) {
  const envKey = process.env.PLITE_MOSS_LIVE_KEY ?? '';
  if (envKey) return envKey;
  try {
    const file = join(resolve(dataDir), 'moss-live', 'config.json');
    if (!existsSync(file)) return '';
    const j = JSON.parse(readFileSync(file, 'utf8'));
    return String(j.apiKey ?? '');
  } catch {
    return '';
  }
}

function saveApiKey(dataDir, apiKey) {
  const dir = join(resolve(dataDir), 'moss-live');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'config.json');
  const prev = existsSync(file) ? (() => { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return {}; } })() : {};
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify({ ...prev, apiKey: String(apiKey).trim() }, null, 2), { mode: 0o600 });
  renameSync(tmp, file);
}

/**
 * 建上游连接（持 Key 的 WSS）并发 attach_session。
 * person 是前端传的人设（name + prompt，见夏/见晚/自定义导演）。
 */
function openUpstream({ apiKey, persona, instructions, memoryScope }) {
  return new Promise((openResolve, openReject) => {
    const url = `${DEFAULT_UPSTREAM}?model=${MODEL_ID}`;
    let ws;
    try {
      ws = new WebSocket(url, { headers: { Authorization: `Bearer ${apiKey}` } });
    } catch (err) {
      openReject(err);
      return;
    }
    let settled = false;
    const attach = {
      action: 'attach_session',
      ...(memoryScope === 'user' ? { memory_scope: 'user', user: 'polaris-lite-owner' } : {}),
    };
    const finish = (err, val) => {
      if (settled) return;
      settled = true;
      clearTimeout(guard);
      if (err) { try { ws.close(); } catch { /* noop */ } openReject(err); }
      else openResolve(val);
    };
    // 上游握手/鉴权失败快速失败（15s 内没 session_attached 就放弃）
    const guard = setTimeout(() => finish(new Error('UPSTREAM_TIMEOUT')), 15_000);
    ws.on('error', (err) => finish(err));
    ws.on('open', () => { ws.send(JSON.stringify(attach)); });
    ws.on('message', (data, isBinary) => {
      if (isBinary) return; // attach 阶段不应有二进制
      let evt;
      try { evt = JSON.parse(data.toString('utf8')); } catch { return; }
      if (evt.action === 'session_attached') {
        finish(null, { ws, session: evt.data, attachSent: attach });
      } else if (evt.action === 'error') {
        finish(new Error(`UPSTREAM_ERROR: ${evt.data?.error ?? 'unknown'}`));
      }
    });
    ws.on('close', () => finish(new Error('UPSTREAM_CLOSED_BEFORE_ATTACH')));
  }).then(({ ws, attachSent }) => {
    // attach 成功后立刻补 session.update（人设）；失败不致命（默认人设兜底）
    const upd = {
      action: 'session.update',
      session: {},
    };
    if (persona && (persona.name || persona.prompt)) {
      upd.session.persona = {
        name: persona.name || '见夏',
        ...(Array.isArray(persona.aliases) && persona.aliases.length ? { aliases: persona.aliases } : {}),
        ...(persona.prompt ? { prompt: persona.prompt } : {}),
      };
    }
    if (instructions) upd.session.instructions = instructions;
    if (Object.keys(upd.session).length) ws.send(JSON.stringify(upd));
    return { ws, attachSent };
  });
}

export function createServerPart(options = {}) {
  const getSession = options.getSession;
  const dataDir = resolve(options.dataDir ?? '.polaris-lite');
  const hardOff = process.env.PLITE_MOSS_LIVE === '0';

  const json = (res, code, obj) => {
    if (res.headersSent || res.writableEnded) return;
    const body = JSON.stringify(obj);
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': Buffer.byteLength(body) });
    res.end(body);
  };

  const readBody = (req) => new Promise((ok, fail) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > 64 * 1024) { req.destroy(); fail(new Error('BODY_TOO_LARGE')); return; }
      chunks.push(c);
    });
    req.on('end', () => ok(Buffer.concat(chunks).toString('utf8')));
    req.on('error', fail);
  });

  return async function mossLiveApi(req, res, next) {
    if (hardOff) return next?.();
    const [pathname] = (req.url ?? '').split('?');
    if (!pathname.startsWith('/api/moss-live/')) return next?.();
    // 注：WS 升级路径不在 HTTP 中间件里处理（见 attachUpgrade），这里只挡 REST
    if (pathname.startsWith(WS_PATH_PREFIX)) { json(res, 426, { error: 'upgrade_required' }); return; }

    const session = getSession?.(req);
    if (!session) { json(res, 401, { error: 'unauthorized', code: 'SESSION_REQUIRED' }); return; }

    try {
      // GET /api/moss-live/health
      if (pathname === '/api/moss-live/health' && req.method === 'GET') {
        const apiKey = loadApiKey(dataDir);
        return json(res, 200, { configured: !!apiKey, active: sessions.size, model: MODEL_ID });
      }

      // GET /api/moss-live/config
      if (pathname === '/api/moss-live/config' && req.method === 'GET') {
        return json(res, 200, { configured: !!loadApiKey(dataDir), upstream: DEFAULT_UPSTREAM });
      }

      // POST /api/moss-live/config { apiKey }
      if (pathname === '/api/moss-live/config' && req.method === 'POST') {
        const body = JSON.parse(await readBody(req) || '{}');
        const apiKey = String(body.apiKey ?? '').trim();
        if (!/^sk-[A-Za-z0-9]{16,}$/.test(apiKey)) return json(res, 400, { error: 'invalid_api_key' });
        saveApiKey(dataDir, apiKey);
        return json(res, 200, { configured: true });
      }

      // POST /api/moss-live/session { persona?, instructions?, memoryScope? }
      if (pathname === '/api/moss-live/session' && req.method === 'POST') {
        const apiKey = loadApiKey(dataDir);
        if (!apiKey) return json(res, 400, { error: 'api_key_missing', code: 'NOT_CONFIGURED' });
        if (sessions.size >= MAX_SESSIONS) return json(res, 429, { error: 'too_many_sessions', active: sessions.size });

        const body = JSON.parse(await readBody(req) || '{}');
        const persona = typeof body.persona === 'object' && body.persona ? {
          name: String(body.persona.name ?? '').slice(0, 40),
          prompt: String(body.persona.prompt ?? '').slice(0, 8000),
        } : null;
        const instructions = body.instructions ? String(body.instructions).slice(0, 8000) : '';
        const memoryScope = body.memoryScope === 'user' ? 'user' : 'session';

        const { ws, attachSent } = await openUpstream({ apiKey, persona, instructions, memoryScope });
        const sid = `ml-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
        const entry = { ws, client: null, startedAt: Date.now(), hardTimer: null, attachSent };
        entry.hardTimer = setTimeout(() => closeSession(sid, 'hard_timeout'), SESSION_HARD_TIMEOUT_MS);
        // 30s 内没有浏览器 WS 接入：自动回收（REST 建会话后放弃连接的防泄漏）
        entry.adoptTimer = setTimeout(() => {
          if (!entry.client) closeSession(sid, 'adopt_timeout');
        }, 30_000);
        sessions.set(sid, entry);
        // 上游主动断开（60min 上限/异常）：清表 + 通知浏览器
        ws.on('close', () => {
          const s = sessions.get(sid);
          if (!s) return;
          sessions.delete(sid);
          clearTimeout(s.hardTimer);
          try { if (s.client && s.client.readyState === 1) s.client.close(1011, 'upstream_closed'); } catch { /* noop */ }
        });
        return json(res, 200, { sessionId: sid, upstream: attachSent, model: MODEL_ID });
      }

      // POST /api/moss-live/session/close { sessionId }
      if (pathname === '/api/moss-live/session/close' && req.method === 'POST') {
        const body = JSON.parse(await readBody(req) || '{}');
        const ok = closeSession(String(body.sessionId ?? ''), 'client_closed');
        return json(res, 200, { closed: !!ok });
      }

      return json(res, 404, { error: 'not_found' });
    } catch (err) {
      return json(res, 500, { error: 'moss_live_error', message: String(err?.message ?? err) });
    }
  };
}

/**
 * WS 升级挂载（宿主 http server 在 'upgrade' 事件里调用；connect 中间件模型
 * 覆盖不到 upgrade，所以导出这个入口。若 ws 模块不可用，升级请求直接 403）。
 */
export function attachMossLiveUpgrade(httpServer, { getSession } = {}) {
  httpServer.on('upgrade', (req, socket, head) => {
    const [pathname, qs] = (req.url ?? '').split('?');
    if (!pathname.startsWith(WS_PATH_PREFIX)) return; // 不是我们的路径：让别的升级处理器接手
    const params = new URLSearchParams(qs ?? '');
    const sid = params.get('sid') ?? '';
    const s = sessions.get(sid);
    const session = getSession?.(req);
    if (!s || !session) {
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      socket.destroy();
      return;
    }
    const wss = new WebSocketServer({ noServer: true });
    wss.handleUpgrade(req, socket, head, (client) => {
      // 上游已断（60min 上限/网络异常）：明确告知前端而不是挂着死管道
      if (s.ws.readyState !== WebSocket.OPEN) {
        client.close(1011, 'upstream_gone');
        closeSession(sid, 'upstream_gone');
        return;
      }
      s.client = client;
      s.wss = wss;
      clearTimeout(s.adoptTimer); // 已接入：解除 30s 回收
      // 浏览器 → 上游（JSON 文本 + 二进制原样）
      client.on('message', (data, isBinary) => {
        try {
          if (s.ws.readyState === WebSocket.OPEN) s.ws.send(data, { binary: isBinary });
        } catch { /* noop */ }
      });
      // 上游 → 浏览器（去重：上游 'close' 处理器之外，这里只管 pipe）
      const pipe = (data, isBinary) => {
        try {
          if (client.readyState === 1) client.send(data, { binary: isBinary });
        } catch { /* noop */ }
      };
      s.ws.on('message', pipe);
      s.ws.on('close', () => {
        try { if (client.readyState === 1) client.close(1011, 'upstream_closed'); } catch { /* noop */ }
        pipeCleanup();
      });
      const pipeCleanup = () => { try { s.ws.off('message', pipe); } catch { /* noop */ } };
      // 任一侧断开：收尾
      client.on('close', () => { s.client = null; closeSession(sid, 'client_left'); });
      client.on('error', () => { s.client = null; closeSession(sid, 'client_error'); });
      wss.on('close', () => { /* noop */ });
    });
  });
}
