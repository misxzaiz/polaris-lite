/**
 * pet-buddy 服务端半边：动作系统 + 形象资产库（2026-11-30 需求补充）。
 *
 * 动作 = 声明式脚本：{ id, name, frames, interval, repeat, trigger }
 * - frames: 帧索引序列（对 sprite 帧序号的编排，如 [1,2,1] 挥手往返）
 * - interval: 帧间隔 ms；repeat: 循环次数（0=无限，直到动画事件清掉）
 * - trigger: 'manual'（点击/AI 调用触发）| 'auto'（事件广播自动触发）
 *
 * 动作表存 kv（namespace pet-buddy，key=actions），跨设备同步。
 * AI 注册走 MCP 工具 pet_action：生成新 sprite 帧后注册成可用动作，
 * 或定义场景触发（如行情提醒时自动播放庆祝/安慰动作）。
 * 客户端经 /api/kv/get 拉取动作表（namespace pet-buddy，key=actions），MVP 用短轮询感知变更。
 *
 * 形象资产库（2026-11-30 实施）：形象帧 PNG 作为「应用数据」不提交 git——
 * 落 <dataDir>/media/pet/characters/<charId>/<n>.png（gitignore 已覆盖），
 * 元数据存 kv pet-buddy/characters。自有 HTTP 端点直出帧图（参考 media-inbox 门禁模式）。
 *
 * 端点（cookie/本地 Bearer 门禁，与 media-inbox 同一纪律）：
 *   GET    /api/pet-buddy/characters                    形象列表（含帧 URL 元数据）
 *   GET    /api/pet-buddy/asset?char=<id>&frame=<n>     帧 PNG 直出（白名单+防穿越+魔数校验）
 *   POST   /api/pet-buddy/characters                    注册形象（{id,name}）
 *   POST   /api/pet-buddy/characters/:id/frame          上传帧（{index, data(base64)}）
 *   DELETE /api/pet-buddy/characters/:id                删除形象（级联清文件）
 *   POST   /api/pet-buddy/seed                          导入出厂种子（内置 6 帧 → 数据目录）
 */
import { existsSync, statSync, readdirSync, createReadStream, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { SEED_FRAMES as SEED_B64 } from './seed-frames.mjs';

/** 形象资产根（<dataDir>/media/pet/characters） */
function charsRoot(dataDir) {
  return resolve(dataDir, 'media', 'pet', 'characters');
}

/** 帧文件名白名单（<n>.png，n 为 0-63 整数） */
const FRAME_RE = /^(\d{1,2})\.png$/;

/** 形象 id 白名单（小写字母/数字/连字符，1-40 位） */
const CHAR_ID_RE = /^[a-z0-9-]{1,40}$/;

/** 文件魔数校验：PNG 头 */
const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function isPng(buf) {
  if (!buf || buf.length < 8) return false;
  return PNG_MAGIC.every((b, i) => buf[i] === b);
}

/** 内置出厂种子（内嵌 base64，构建产物自足）：见夏/见晚 各 3 帧 */
const SEED_NAMES = { jianxia: '见夏', jianwan: '见晚' };

export function createServerPart(options = {}) {
  const registry = options.registry;
  const logger = options.logger;
  const log = (...a) => logger?.info?.('[pet-buddy]', ...a);
  const kv = () => registry?.getService?.('kv-store') ?? null;
  const getSession = options.getSession;
  const verifyTempToken = options.verifyTempToken ?? (() => false);
  const dataDir = resolve(options.dataDir ?? '.polaris-lite');
  const root = charsRoot(dataDir);

  const DEFAULT_ACTIONS = [
    { id: 'hi', name: '打招呼', frames: [0, 1, 2, 1], interval: 350, repeat: 3, trigger: 'manual' },
  ];

  function listActions() {
    const s = kv();
    if (!s) return Promise.resolve(DEFAULT_ACTIONS);
    const r = s.get('pet-buddy', 'actions');
    return Promise.resolve(Array.isArray(r) ? r : DEFAULT_ACTIONS);
  }

  function saveActions(list) {
    const s = kv();
    if (!s) return Promise.reject(new Error('kv-store 未装配'));
    try {
      s.set('pet-buddy', 'actions', list);
      return Promise.resolve();
    } catch (e) {
      return Promise.reject(e);
    }
  }

  /* ---------------- 形象资产库（kv 元数据 + 文件系统帧图） ---------------- */

  function listCharacters() {
    const s = kv();
    const v = s?.get('pet-buddy', 'characters');
    return Array.isArray(v) ? v : [];
  }

  function saveCharacters(list) {
    const s = kv();
    if (!s) throw new Error('kv-store 未装配');
    s.set('pet-buddy', 'characters', list);
  }

  /** 读单个形象（含扫描到的帧文件，帧顺序按文件名升序） */
  function readCharacter(id) {
    const list = listCharacters();
    const c = list.find((x) => x && x.id === id);
    if (!c) return null;
    const dir = join(root, id);
    const frames = [];
    if (existsSync(dir)) {
      for (const f of readdirSync(dir).sort()) {
        const m = FRAME_RE.exec(f);
        if (!m) continue;
        frames.push({ file: f, index: parseInt(m[1], 10) });
      }
    }
    return { id: c.id, name: c.name, builtin: !!c.builtin, frames };
  }

  function sanitizeChar(v) {
    if (!v || typeof v !== 'object') return null;
    const id = String(v.id ?? '').trim();
    if (!CHAR_ID_RE.test(id)) return null;
    return {
      id,
      name: String(v.name ?? id).slice(0, 40),
      builtin: !!v.builtin,
    };
  }

  /** 写一个帧文件（base64 或 Buffer）；返回 {file,index} 或抛错 */
  function writeFrame(charId, index, buf) {
    if (!CHAR_ID_RE.test(charId)) throw new Error('形象 id 非法');
    const idx = Number(index);
    if (!Number.isInteger(idx) || idx < 0 || idx > 63) throw new Error('帧索引须为 0-63 整数');
    if (!isPng(buf)) throw new Error('文件不是合法 PNG');
    if (buf.length > 2 * 1024 * 1024) throw new Error('单帧 > 2MB 上限');
    const dir = join(root, charId);
    mkdirSync(dir, { recursive: true });
    const file = `${idx}.png`;
    writeFileSync(join(dir, file), buf);
    return { file, index: idx };
  }

  function removeCharacter(id) {
    const list = listCharacters();
    const next = list.filter((x) => x && x.id !== id);
    if (next.length === list.length) return false;
    saveCharacters(next);
    const dir = join(root, id);
    if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
    return true;
  }

  /** 导入出厂种子：把内置 6 帧写入数据目录并注册元数据（幂等：已存在同名形象跳过） */
  function seedCharacters() {
    const list = listCharacters();
    let added = 0;
    for (const [id, frameMap] of Object.entries(SEED_B64)) {
      if (list.some((x) => x && x.id === id)) continue;
      const c = { id, name: SEED_NAMES[id] ?? id, builtin: true };
      list.push(c);
      for (const [idx, b64] of Object.entries(frameMap)) {
        try {
          const buf = Buffer.from(b64, 'base64');
          if (isPng(buf)) writeFrame(id, Number(idx), buf);
        } catch (e) {
          log('seed frame failed', id, idx, e?.message);
        }
      }
      added += 1;
    }
    saveCharacters(list);
    return { ok: true, added, total: list.length };
  }

  function execToolAction(args) {
    const action = String(args?.action ?? '');
    if (action === 'list') {
      return listActions().then((actions) => ({ ok: true, actions }));
    }
    if (action === 'register') {
      const { id, name, frames, interval, repeat, trigger } = args ?? {};
      if (!id || !/^[a-z0-9-]{1,32}$/.test(String(id))) {
        return Promise.resolve({ ok: false, error: 'id 必须为 1-32 位小写字母/数字/连字符' });
      }
      if (!Array.isArray(frames) || !frames.length || frames.some((f) => !Number.isInteger(f) || f < 0 || f > 31)) {
        return Promise.resolve({ ok: false, error: 'frames 必须是非空帧索引数组（0-31）' });
      }
      return listActions().then((list) => {
        const act = {
          id: String(id),
          name: String(name ?? id),
          frames,
          interval: Math.max(60, Math.min(2000, Number(interval) || 350)),
          repeat: Math.max(0, Math.min(99, Number(repeat) || 0)),
          trigger: trigger === 'auto' ? 'auto' : 'manual',
        };
        const idx = list.findIndex((a) => a.id === act.id);
        if (idx >= 0) list[idx] = act; else list.push(act);
        return saveActions(list).then(() => {
          log('action registered', act.id);
          return { ok: true, action: act, total: list.length };
        });
      });
    }
    if (action === 'remove') {
      const id = String(args?.id ?? '');
      return listActions().then((list) => {
        const next = list.filter((a) => a.id !== id);
        if (next.length === list.length) return { ok: false, error: `动作不存在: ${id}` };
        return saveActions(next).then(() => ({ ok: true, removed: id }));
      });
    }
    return Promise.resolve({ ok: false, error: `未知 action: ${action}` });
  }

  // AI 工具：pet_action（list / register / remove）
  if (registry?.registerTool && !registry.getService?.('__pet_buddy_tool__')) {
    registry.registerService('__pet_buddy_tool__', Object.freeze({ registered: true })); // 幂等标记（registerService 要求实现为对象）
    registry.registerTool({
      name: 'pet_action',
      noApproval: true,
      descriptor: {
        type: 'function',
        function: {
          name: 'pet_action',
          description: '管理全局桌宠的动作脚本（见夏/见晚等形象的动作编排）。action：list=列出全部动作；register=注册/更新动作（同 id 覆盖，便于调参）；remove=删除动作。register 参数：id（唯一标识，小写字母数字连字符）、name（中文名）、frames（帧索引序列，如 [0,1,2,1]）、interval（帧间隔 ms，默认 350）、repeat（循环次数，0=无限）、trigger（manual=点击/AI触发 / auto=场景自动触发）。典型场景：AI 生成新 sprite 帧后注册成动作；行情提醒/对话结束时让桌宠做庆祝/打招呼等自动动作。',
          parameters: {
            type: 'object',
            properties: {
              action: { type: 'string', enum: ['list', 'register', 'remove'] },
              id: { type: 'string', description: '动作 id（register/remove 用）' },
              name: { type: 'string', description: '动作中文名（register 用）' },
              frames: { type: 'array', items: { type: 'number' }, description: '帧索引序列（register 用）' },
              interval: { type: 'number', description: '帧间隔 ms（register 用，默认 350）' },
              repeat: { type: 'number', description: '循环次数，0=无限（register 用，默认 1）' },
              trigger: { type: 'string', enum: ['manual', 'auto'], description: '触发方式（register 用，默认 manual）' },
            },
            required: ['action'],
          },
        },
      },
      invoke: async ({ args }) => {
        const r = await execToolAction(args ?? {});
        return { ok: !!r.ok, stdout: JSON.stringify(r).slice(0, 4 * 1024), stderr: r.ok ? '' : (r.error ?? '执行失败') };
      },
    });
  }

  return async function petBuddyServer(req, res, next) {
    const [pathname] = (req.url ?? '').split('?');
    if (!pathname.startsWith('/api/pet-buddy/')) return next?.();

    const authHeader = String(req.headers?.authorization ?? '');
    const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : '';
    const bearerValid = !!(bearerToken && verifyTempToken(bearerToken));
    const session = getSession?.(req);
    if (!session && !bearerValid) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: 'unauthorized', code: 'SESSION_REQUIRED' }));
    }

    const sendJson = (code, obj) => {
      res.writeHead(code, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(obj));
    };
    const readBody = (maxBytes = 8 * 1024 * 1024) => new Promise((r) => {
      const chunks = []; let size = 0;
      req.on('data', (c) => { size += c.length; if (size <= maxBytes) chunks.push(c); else req.destroy(); });
      req.on('end', () => r(Buffer.concat(chunks).toString('utf8')));
      req.on('error', () => r(''));
    });
    const q = new URL(req.url ?? '/', 'http://localhost').searchParams;

    // ---- GET /api/pet-buddy/characters：形象列表（含帧元数据） ----
    if (pathname === '/api/pet-buddy/characters' && req.method === 'GET') {
      const chars = listCharacters().map((c) => sanitizeChar(c)).filter(Boolean);
      const out = chars.map((c) => ({ ...c, frames: readCharacter(c.id)?.frames ?? [] }));
      return sendJson(200, { ok: true, characters: out });
    }

    // ---- GET /api/pet-buddy/asset?char=<id>&frame=<n>：帧 PNG 直出 ----
    if (pathname === '/api/pet-buddy/asset' && req.method === 'GET') {
      const charId = String(q.get('char') ?? '');
      const frame = String(q.get('frame') ?? '');
      if (!CHAR_ID_RE.test(charId) || !FRAME_RE.test(frame)) {
        return sendJson(400, { error: '参数非法', code: 'BAD_PARAM' });
      }
      const p = join(root, charId, frame);
      if (!p.startsWith(root) || !existsSync(p) || !statSync(p).isFile()) {
        return sendJson(404, { error: '帧不存在', code: 'NOT_FOUND' });
      }
      const mime = 'image/png';
      res.writeHead(200, {
        'Content-Type': mime,
        'Cache-Control': 'private, max-age=86400',
        'Content-Disposition': 'inline',
      });
      createReadStream(p).pipe(res);
      return;
    }

    // ---- GET /api/pet-buddy/world-art?scene=room|seaside：场景插画直出 ----
    // 场景图是运行时资产（<dataDir>/media/pet/world/<scene>.jpg，gitignore 覆盖），
    // 用 image-gen（agnes 免费档）生成后落盘，不进 git、不随发版覆盖。
    if (pathname === '/api/pet-buddy/world-art' && req.method === 'GET') {
      const scene = String(q.get('scene') ?? '');
      if (scene !== 'room' && scene !== 'seaside') {
        return sendJson(400, { error: 'scene 只支持 room / seaside', code: 'BAD_SCENE' });
      }
      const p = join(dataDir, 'media', 'pet', 'world', `${scene}.jpg`);
      if (!existsSync(p) || !statSync(p).isFile()) {
        return sendJson(404, { error: '场景图未生成', code: 'NOT_FOUND' });
      }
      res.writeHead(200, {
        'Content-Type': 'image/jpeg',
        'Cache-Control': 'private, max-age=86400',
        'Content-Disposition': 'inline',
      });
      createReadStream(p).pipe(res);
      return;
    }

    // ---- POST /api/pet-buddy/characters：注册形象 ----
    if (pathname === '/api/pet-buddy/characters' && req.method === 'POST') {
      let body;
      try { body = JSON.parse((await readBody()) || '{}'); } catch { return sendJson(400, { error: 'bad json', code: 'BAD_REQUEST' }); }
      const c = sanitizeChar({ id: body.id, name: body.name, builtin: false });
      if (!c) return sendJson(400, { error: 'id 必须为 1-40 位小写字母/数字/连字符', code: 'BAD_ID' });
      const list = listCharacters();
      if (list.some((x) => x && x.id === c.id)) return sendJson(409, { error: `形象已存在: ${c.id}`, code: 'EXISTS' });
      list.push(c);
      saveCharacters(list);
      return sendJson(200, { ok: true, character: c });
    }

    // ---- POST /api/pet-buddy/characters/:id/frame：上传帧（base64） ----
    const mUpload = /^\/api\/pet-buddy\/characters\/([a-z0-9-]{1,40})\/frame$/.exec(pathname);
    if (mUpload && req.method === 'POST') {
      const charId = mUpload[1];
      let body;
      try { body = JSON.parse((await readBody()) || '{}'); } catch { return sendJson(400, { error: 'bad json', code: 'BAD_REQUEST' }); }
      const c = sanitizeChar(listCharacters().find((x) => x && x.id === charId));
      if (!c) return sendJson(404, { error: `形象不存在: ${charId}`, code: 'NOT_FOUND' });
      const index = Number(body.index);
      const data = String(body.data ?? '');
      let buf;
      try { buf = Buffer.from(data, 'base64'); } catch { return sendJson(400, { error: 'data 不是合法 base64', code: 'BAD_DATA' }); }
      try {
        const r = writeFrame(charId, index, buf);
        return sendJson(200, { ok: true, frame: r });
      } catch (e) {
        return sendJson(400, { error: e.message, code: 'BAD_FRAME' });
      }
    }

    // ---- DELETE /api/pet-buddy/characters/:id：删除形象（级联清文件） ----
    const mDel = /^\/api\/pet-buddy\/characters\/([a-z0-9-]{1,40})$/.exec(pathname);
    if (mDel && req.method === 'DELETE') {
      const ok = removeCharacter(mDel[1]);
      if (!ok) return sendJson(404, { error: `形象不存在: ${mDel[1]}`, code: 'NOT_FOUND' });
      return sendJson(200, { ok: true, removed: mDel[1] });
    }

    // ---- POST /api/pet-buddy/seed：导入出厂种子（幂等） ----
    if (pathname === '/api/pet-buddy/seed' && req.method === 'POST') {
      try {
        const r = seedCharacters();
        return sendJson(200, r);
      } catch (e) {
        return sendJson(500, { error: e.message, code: 'SEED_FAILED' });
      }
    }

    return next?.();
  };
}
