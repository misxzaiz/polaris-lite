/**
 * pet-buddy 服务端半边：形象资产库（2026-11-30 重构：manifest 动画模型）。
 *
 * 资产 = 数据目录下的一个形象目录：
 *   <dataDir>/media/pet/characters/<id>/
 *     manifest.json          <- 动画定义（每个动画的 fps / loop / next）
 *     idle/0.png 1.png ...   <- 帧图；帧序 = 文件名数字升序（10 不会排到 2 前面）
 *     walk/... hi/... click/...
 *
 * 为什么帧列表以磁盘扫描为准、而不是 manifest 里写死路径：
 *   旧实现按 readdir().sort() 字符串排序 + 前端假设帧号连续，一旦有跳号或到 10 帧
 *   就会错序/404。现在「第 i 帧」由服务端按数字排序的实际文件列表解析，
 *   客户端只传下标，跳号与两位数帧号都不会出问题。
 *
 * 旧数据迁移（幂等）：形象目录下若只有平铺 `<n>.png`，首次读取时搬进 idle/ 并生成 manifest。
 *
 * 端点（cookie / 本地 Bearer 门禁，与 media-inbox 同一纪律）：
 *   GET    /api/pet-buddy/characters                        形象列表（含动画元数据）
 *   GET    /api/pet-buddy/asset?char=&anim=&i=              帧 PNG 直出（i = 动画内下标）
 *   GET    /api/pet-buddy/world-art?scene=room|seaside      场景插画直出
 *   POST   /api/pet-buddy/characters                        注册形象 {id,name}
 *   POST   /api/pet-buddy/characters/:id/frame              追加帧 {anim, data(base64)}
 *   DELETE /api/pet-buddy/characters/:id                    删除形象（级联清文件）
 */
import {
  existsSync, statSync, readdirSync, createReadStream,
  mkdirSync, writeFileSync, readFileSync, rmSync, renameSync,
} from 'node:fs';
import { resolve, join } from 'node:path';

/**
 * 2026-12-02 性能整改：帧图缩略用 sharp（仓库 devDependencies 可用）。
 * 运行时没装（如纯生产 clone）时降级直出原图，不影响可用性。
 */
let sharpRender = null;
try {
  const mod = await import('sharp');
  sharpRender = mod.default;
} catch {
  sharpRender = null;
}

/** 形象 id 白名单（小写字母/数字/连字符，1-40 位） */
const CHAR_ID_RE = /^[a-z0-9-]{1,40}$/;
/** 动画名白名单 */
const ANIM_RE = /^[a-z][a-z0-9-]{0,19}$/;
/** 帧文件名（<n>.png，n 为 0-999 整数） */
const FRAME_FILE_RE = /^\d{1,3}\.png$/;
/** 单帧上限 2MB */
const MAX_FRAME_BYTES = 2 * 1024 * 1024;
/** PNG 魔数 */
const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function isPng(buf) {
  if (!buf || buf.length < 8) return false;
  return PNG_MAGIC.every((b, i) => buf[i] === b);
}

/** 动画默认播放参数（manifest 未显式声明时使用） */
const ANIM_PRESET = {
  idle: { fps: 12, loop: true },
  walk: { fps: 12, loop: true },
  hi: { fps: 12, loop: false, next: 'idle' },
  click: { fps: 12, loop: false, next: 'idle' },
};

/** 帧率下限：动画最低 12 帧/秒（低于 12 肉眼可见卡顿，统一强制抬升） */
const MIN_FPS = 12;

function animPreset(name) {
  const p = ANIM_PRESET[name] ?? { fps: 12, loop: false, next: 'idle' };
  return { ...p };
}

export function createServerPart(options = {}) {
  const registry = options.registry;
  const logger = options.logger;
  const log = (...a) => logger?.info?.('[pet-buddy]', ...a);
  const kv = () => registry?.getService?.('kv-store') ?? null;
  const getSession = options.getSession;
  const verifyTempToken = options.verifyTempToken ?? (() => false);
  const dataDir = resolve(options.dataDir ?? '.polaris-lite');
  const root = resolve(dataDir, 'media', 'pet', 'characters');

  function kvChars() {
    try {
      const v = kv()?.get('pet-buddy', 'characters');
      return Array.isArray(v) ? v.filter((x) => x && CHAR_ID_RE.test(String(x.id ?? ''))) : [];
    } catch {
      return [];
    }
  }
  function kvMetaOf(id) {
    return kvChars().find((x) => x.id === id) ?? null;
  }
  function saveKvChars(list) {
    try {
      kv()?.set('pet-buddy', 'characters', list);
    } catch (e) {
      log('save kv characters failed', e?.message);
    }
  }

  /* ---------------- 帧扫描 / 排序 ---------------- */

  /** 某动画的帧文件名（数字升序）；目录不存在返回 [] */
  function frameFiles(id, anim) {
    if (!CHAR_ID_RE.test(id) || !ANIM_RE.test(anim)) return [];
    const dir = join(root, id, anim);
    if (!existsSync(dir) || !statSync(dir).isDirectory()) return [];
    return readdirSync(dir)
      .filter((f) => FRAME_FILE_RE.test(f))
      .sort((a, b) => parseInt(a, 10) - parseInt(b, 10));
  }

  /* ---------------- manifest 读写 / 迁移 ---------------- */

  /** manifest.instance 默认实例参数（坐标/倍率/显示）——外置形象的出厂位 */
  function sanitizeInstanceMeta(v) {
    if (!v || typeof v !== 'object') return {};
    const num = (x, d, lo, hi) => (Number.isFinite(x) ? Math.min(hi, Math.max(lo, x)) : d);
    const out = {};
    if (typeof v.x === 'number') out.x = num(v.x, 0.75, 0.05, 0.95);
    if (typeof v.y === 'number') out.y = num(v.y, 0.5, 0.08, 0.92);
    if (typeof v.scale === 'number') out.scale = Math.round(num(v.scale, 1, 0.4, 4) * 100) / 100;
    if (typeof v.shown === 'boolean') out.shown = v.shown;
    if (typeof v.walk === 'boolean') out.walk = v.walk;
    return out;
  }

  function validManifest(m, id) {
    const base = {
      id,
      name: typeof m?.name === 'string' && m.name ? m.name.slice(0, 40) : id,
      builtin: !!m?.builtin,
      version: 3,
      canvas: {
        w: Number.isFinite(m?.canvas?.w) ? m.canvas.w : 480,
        h: Number.isFinite(m?.canvas?.h) ? m.canvas.h : 480,
      },
      anchor: {
        x: Number.isFinite(m?.anchor?.x) ? m.anchor.x : 0.5,
        y: Number.isFinite(m?.anchor?.y) ? m.anchor.y : 1,
      },
      default: typeof m?.default === 'string' && ANIM_RE.test(m.default) ? m.default : 'idle',
      /** 角色卡（人设提示词）外置：manifest 即单一事实源，代码零硬编码 */
      persona: typeof m?.persona === 'string' ? m.persona.slice(0, 4000) : '',
      /** 默认实例参数（新建配置时取用；shown 默认 true） */
      instance: sanitizeInstanceMeta(m?.instance),
      /** 自动随机动作候选（空 = 该形象所有非 idle/walk 动画） */
      autoActions: Array.isArray(m?.autoActions)
        ? m.autoActions.filter((a) => typeof a === 'string' && ANIM_RE.test(a)).slice(0, 12)
        : [],
      animations: {},
    };
    const src = m?.animations && typeof m.animations === 'object' ? m.animations : {};
    for (const [name, cfg] of Object.entries(src)) {
      if (!ANIM_RE.test(name)) continue;
      const preset = animPreset(name);
      base.animations[name] = {
        fps: Number.isFinite(cfg?.fps) ? Math.min(60, Math.max(MIN_FPS, cfg.fps)) : Math.max(MIN_FPS, preset.fps),
        loop: typeof cfg?.loop === 'boolean' ? cfg.loop : !!preset.loop,
        ...(typeof cfg?.next === 'string' && ANIM_RE.test(cfg.next) ? { next: cfg.next } : (preset.next ? { next: preset.next } : {})),
      };
    }
    return base;
  }

  function writeManifest(id, m) {
    mkdirSync(join(root, id), { recursive: true });
    writeFileSync(join(root, id, 'manifest.json'), JSON.stringify(m, null, 2), 'utf8');
  }

  /**
   * 确保形象目录有 manifest；没有就迁移生成（幂等）。
   * - 平铺 `<n>.png` → 搬进 idle/（旧数据）
   * - 已有 <anim>/ 子目录 → 只补 manifest，不动文件
   */
  function ensureManifest(id) {
    if (!CHAR_ID_RE.test(id)) return null;
    const dir = join(root, id);
    const mf = join(dir, 'manifest.json');
    if (existsSync(mf)) {
      try {
        return validManifest(JSON.parse(readFileSync(mf, 'utf8')), id);
      } catch {
        /* manifest 损坏：按迁移逻辑重建 */
      }
    }
    let diskDirs = [];
    let flat = [];
    if (existsSync(dir) && statSync(dir).isDirectory()) {
      const entries = readdirSync(dir);
      diskDirs = entries.filter((f) => ANIM_RE.test(f) && f !== 'views' && statSync(join(dir, f)).isDirectory());
      flat = entries.filter((f) => FRAME_FILE_RE.test(f)).sort((a, b) => parseInt(a, 10) - parseInt(b, 10));
    }
    const meta = kvMetaOf(id);
    const m = validManifest({
      name: meta?.name ?? id,
      builtin: !!meta?.builtin,
      animations: {},
    }, id);
    if (flat.length) {
      // 旧素材是「垂手 / 举手 / 挥动」三帧打招呼序列：
      // idle 只取首帧（静止，配合 CSS 呼吸），全部帧给 hi（挥手）。
      // 若把三帧都塞进 idle，会变成「一直循环挥手」——比不动更怪。
      mkdirSync(join(dir, 'idle'), { recursive: true });
      mkdirSync(join(dir, 'hi'), { recursive: true });
      flat.forEach((f, i) => {
        try {
          const buf = readFileSync(join(dir, f));
          if (i === 0) writeFileSync(join(dir, 'idle', '0.png'), buf);
          writeFileSync(join(dir, 'hi', `${i}.png`), buf);
          rmSync(join(dir, f), { force: true });
        } catch (e) {
          log('migrate flat frame failed', id, f, e?.message);
        }
      });
      diskDirs = [...new Set([...diskDirs, 'idle', 'hi'])];
    }
    for (const a of diskDirs) m.animations[a] = animPreset(a);
    if (diskDirs.length) m.default = 'idle';
    try {
      writeManifest(id, m);
    } catch (e) {
      log('write manifest failed', id, e?.message);
    }
    return m;
  }

  /** manifest 投影成客户端元数据（帧数由磁盘实际文件决定） */
  function project(id) {
    const m = ensureManifest(id) ?? validManifest({}, id);
    const animations = {};
    // manifest 声明的动画 + 磁盘上存在但 manifest 未声明的动画目录，都算
    const names = new Set(Object.keys(m.animations));
    const dir = join(root, id);
    if (existsSync(dir)) {
      for (const f of readdirSync(dir)) {
        if (ANIM_RE.test(f) && f !== 'views' && statSync(join(dir, f)).isDirectory()) names.add(f);
      }
    }
    for (const name of names) {
      const cfg = m.animations[name] ?? animPreset(name);
      const count = frameFiles(id, name).length;
      const entry = { count, fps: cfg.fps, loop: !!cfg.loop };
      if (cfg.next) entry.next = cfg.next;
      animations[name] = entry;
    }
    return {
      id,
      name: m.name,
      builtin: !!m.builtin,
      default: m.default,
      canvas: m.canvas,
      persona: m.persona ?? '',
      instance: m.instance ?? {},
      autoActions: m.autoActions ?? [],
      animations,
      views: { count: viewFiles(id).length },
    };
  }

  /** 所有形象：kv 登记 ∪ 磁盘目录 */
  function listCharacters() {
    const ids = new Set();
    for (const c of kvChars()) ids.add(c.id);
    if (existsSync(root)) {
      for (const f of readdirSync(root)) {
        try {
          if (CHAR_ID_RE.test(f) && statSync(join(root, f)).isDirectory()) ids.add(f);
        } catch { /* 单个目录异常跳过 */ }
      }
    }
    return [...ids].map((id) => project(id));
  }

  /* ---------------- 多视图参考图（views/）----------------
   * 存 characters/<id>/views/<n>.png：角色设定图（三视图/六视图/表情集等），
   * 仅供面板查看与图生图参考，不参与动画扫描。
   * 注意：目录名 views 会命中 ANIM_RE，动画扫描处已排除。 */

  function viewFiles(id) {
    const dir = join(root, id, 'views');
    if (!existsSync(dir)) return [];
    return readdirSync(dir)
      .filter((f) => /^\d{1,3}\.png$/.test(f))
      .sort((a, b) => parseInt(a, 10) - parseInt(b, 10));
  }

  function listViewFiles(id) {
    if (!CHAR_ID_RE.test(id)) return [];
    return viewFiles(id).map((f, i) => ({ index: i, file: f }));
  }

  /** 追加一张参考图到 views/（不覆盖已有：写到最大序号 + 1） */
  function appendView(id, buf) {
    if (!CHAR_ID_RE.test(id)) throw new Error('形象 id 非法');
    if (!isPng(buf)) throw new Error('文件不是合法 PNG');
    if (buf.length > MAX_FRAME_BYTES) throw new Error('单图 > 2MB 上限');
    const dir = join(root, id, 'views');
    mkdirSync(dir, { recursive: true });
    const files = viewFiles(id);
    const next = files.length ? parseInt(files[files.length - 1], 10) + 1 : 0;
    writeFileSync(join(dir, `${next}.png`), buf);
    return { index: next };
  }

  /** 删除一张参考图（views/ 内其余帧重排为连续序号） */
  function removeView(id, i) {
    if (!CHAR_ID_RE.test(id) || !Number.isInteger(i) || i < 0) throw new Error('参数非法');
    const files = viewFiles(id);
    if (i >= files.length) return false;
    rmSync(join(root, id, 'views', files[i]));
    const rest = viewFiles(id);
    for (let k = 0; k < rest.length; k++) {
      const cur = parseInt(rest[k], 10);
      if (cur !== k) {
        renameSync(join(root, id, 'views', rest[k]), join(root, id, 'views', `${k}.png`));
      }
    }
    return true;
  }

  /* ---------------- 写操作 ---------------- */

  function createCharacter(id, name) {
    if (!CHAR_ID_RE.test(id)) throw new Error('id 必须为 1-40 位小写字母/数字/连字符');
    const dir = join(root, id);
    if (existsSync(dir)) throw new Error(`形象已存在: ${id}`);
    const m = validManifest({ name: name || id, builtin: false, animations: {} }, id);
    writeManifest(id, m);
    const list = kvChars().filter((x) => x.id !== id);
    list.push({ id, name: m.name, builtin: false });
    saveKvChars(list);
    return { id, name: m.name, builtin: false };
  }

  /** 追加一帧到指定动画（不覆盖已有帧：写到最大序号 + 1） */
  function appendFrame(id, anim, buf) {
    if (!CHAR_ID_RE.test(id)) throw new Error('形象 id 非法');
    if (!ANIM_RE.test(anim)) throw new Error('动画名非法');
    if (!isPng(buf)) throw new Error('文件不是合法 PNG');
    if (buf.length > MAX_FRAME_BYTES) throw new Error('单帧 > 2MB 上限');
    const dir = join(root, id, anim);
    mkdirSync(dir, { recursive: true });
    const files = frameFiles(id, anim);
    const next = files.length ? parseInt(files[files.length - 1], 10) + 1 : 0;
    writeFileSync(join(dir, `${next}.png`), buf);
    const m = ensureManifest(id) ?? validManifest({}, id);
    if (!m.animations[anim]) {
      m.animations[anim] = animPreset(anim);
      writeManifest(id, m);
    }
    return { anim, index: next };
  }

  function removeCharacter(id) {
    if (!CHAR_ID_RE.test(id)) return false;
    const dir = join(root, id);
    const had = existsSync(dir);
    if (had) rmSync(dir, { recursive: true, force: true });
    const before = kvChars();
    const after = before.filter((x) => x.id !== id);
    if (after.length !== before.length) saveKvChars(after);
    return had || after.length !== before.length;
  }

  /* ---------------- HTTP ---------------- */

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

    // ---- GET /api/pet-buddy/characters ----
    if (pathname === '/api/pet-buddy/characters' && req.method === 'GET') {
      try {
        return sendJson(200, { ok: true, characters: listCharacters() });
      } catch (e) {
        return sendJson(500, { error: e?.message ?? '读取形象失败', code: 'LIST_FAILED' });
      }
    }

    // ---- GET /api/pet-buddy/asset?char=&anim=&i= ----
    if (pathname === '/api/pet-buddy/asset' && req.method === 'GET') {
      const charId = String(q.get('char') ?? '');
      const anim = String(q.get('anim') ?? '');
      const i = Number(q.get('i') ?? q.get('frame') ?? '');
      if (!CHAR_ID_RE.test(charId) || !ANIM_RE.test(anim) || !Number.isInteger(i) || i < 0 || i > 999) {
        return sendJson(400, { error: '参数非法', code: 'BAD_PARAM' });
      }
      const files = frameFiles(charId, anim);
      const file = files[i];
      if (!file) return sendJson(404, { error: '帧不存在', code: 'NOT_FOUND' });
      const p = join(root, charId, anim, file);
      if (!existsSync(p) || !statSync(p).isFile()) {
        return sendJson(404, { error: '帧不存在', code: 'NOT_FOUND' });
      }
      // 2026-12-02 性能整改：1024 源帧直出导致移动端解码/合成压力大（桌宠屏上
      // 显示尺寸远小于 1024）。默认出 512 缩略（sharp 按需缩 + 磁盘缓存同目录
      // .thumb512/），源文件保持原样（img2img 参考基准仍用原图）。
      // 传 w=full 显式要原图（如生成参考）。
      let servePath = p;
      let cacheControl = 'private, max-age=86400';
      const wantFull = q.get('w') === 'full';
      let srcW = 0;
      try { srcW = statSync(p).size > 0 ? 1 : 0; } catch { /* ignore */ }
      if (!wantFull && typeof sharpRender === 'function') {
        try {
          const meta = await sharpRender(p).metadata();
          if (meta.width && meta.width > 512) {
            const thumbDir = join(root, charId, anim, '.thumb512');
            const thumbPath = join(thumbDir, file.replace(/\.png$/i, '') + '.webp');
            if (!existsSync(thumbPath)) {
              mkdirSync(thumbDir, { recursive: true });
              await sharpRender(p).resize(512, 512, { fit: 'inside' }).webp({ quality: 90 }).toFile(thumbPath);
            }
            servePath = thumbPath;
            cacheControl = 'private, max-age=604800';
            res.writeHead(200, {
              'Content-Type': 'image/webp',
              'Cache-Control': cacheControl,
              'Content-Disposition': 'inline',
            });
            createReadStream(servePath).pipe(res);
            return;
          }
        } catch {
          // 缩略失败回退原图直出，不影响可用性
        }
      }
      res.writeHead(200, {
        'Content-Type': 'image/png',
        'Cache-Control': cacheControl,
        'Content-Disposition': 'inline',
      });
      createReadStream(servePath).pipe(res);
      return;
    }

    // ---- GET /api/pet-buddy/view?char=&i= （多视图参考图直出）----
    if (pathname === '/api/pet-buddy/view' && req.method === 'GET') {
      const charId = String(q.get('char') ?? '');
      const i = Number(q.get('i') ?? '');
      if (!CHAR_ID_RE.test(charId) || !Number.isInteger(i) || i < 0 || i > 999) {
        return sendJson(400, { error: '参数非法', code: 'BAD_PARAM' });
      }
      const files = viewFiles(charId);
      const file = files[i];
      if (!file) return sendJson(404, { error: '参考图不存在', code: 'NOT_FOUND' });
      const p = join(root, charId, 'views', file);
      if (!existsSync(p) || !statSync(p).isFile()) {
        return sendJson(404, { error: '参考图不存在', code: 'NOT_FOUND' });
      }
      res.writeHead(200, {
        'Content-Type': 'image/png',
        'Cache-Control': 'private, max-age=86400',
        'Content-Disposition': 'inline',
      });
      createReadStream(p).pipe(res);
      return;
    }

    // ---- GET /api/pet-buddy/world-art?scene=room|seaside ----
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

    // ---- POST /api/pet-buddy/characters ----
    if (pathname === '/api/pet-buddy/characters' && req.method === 'POST') {
      let body;
      try { body = JSON.parse((await readBody()) || '{}'); } catch { return sendJson(400, { error: 'bad json', code: 'BAD_REQUEST' }); }
      try {
        const c = createCharacter(String(body.id ?? ''), String(body.name ?? ''));
        return sendJson(200, { ok: true, character: c });
      } catch (e) {
        const msg = e?.message ?? '创建失败';
        return sendJson(msg.startsWith('id ') ? 400 : 409, { error: msg, code: 'CREATE_FAILED' });
      }
    }

    // ---- POST /api/pet-buddy/characters/:id/frame ----
    const mUpload = /^\/api\/pet-buddy\/characters\/([a-z0-9-]{1,40})\/frame$/.exec(pathname);
    if (mUpload && req.method === 'POST') {
      const charId = mUpload[1];
      let body;
      try { body = JSON.parse((await readBody()) || '{}'); } catch { return sendJson(400, { error: 'bad json', code: 'BAD_REQUEST' }); }
      let buf;
      try { buf = Buffer.from(String(body.data ?? ''), 'base64'); } catch { return sendJson(400, { error: 'data 不是合法 base64', code: 'BAD_DATA' }); }
      try {
        const r = appendFrame(charId, String(body.anim ?? 'idle'), buf);
        return sendJson(200, { ok: true, frame: r });
      } catch (e) {
        return sendJson(400, { error: e?.message ?? '上传失败', code: 'BAD_FRAME' });
      }
    }

    // ---- POST /api/pet-buddy/characters/:id/view ----
    const mViewUpload = /^\/api\/pet-buddy\/characters\/([a-z0-9-]{1,40})\/view$/.exec(pathname);
    if (mViewUpload && req.method === 'POST') {
      const charId = mViewUpload[1];
      let body;
      try { body = JSON.parse((await readBody()) || '{}'); } catch { return sendJson(400, { error: 'bad json', code: 'BAD_REQUEST' }); }
      let buf;
      try { buf = Buffer.from(String(body.data ?? ''), 'base64'); } catch { return sendJson(400, { error: 'data 不是合法 base64', code: 'BAD_DATA' }); }
      try {
        const r = appendView(charId, buf);
        return sendJson(200, { ok: true, view: r });
      } catch (e) {
        return sendJson(400, { error: e?.message ?? '上传失败', code: 'BAD_VIEW' });
      }
    }

    // ---- DELETE /api/pet-buddy/characters/:id/view/:i ----
    const mViewDel = /^\/api\/pet-buddy\/characters\/([a-z0-9-]{1,40})\/view\/(\d{1,3})$/.exec(pathname);
    if (mViewDel && req.method === 'DELETE') {
      try {
        const ok = removeView(mViewDel[1], parseInt(mViewDel[2], 10));
        if (!ok) return sendJson(404, { error: '参考图不存在', code: 'NOT_FOUND' });
        return sendJson(200, { ok: true });
      } catch (e) {
        return sendJson(400, { error: e?.message ?? '删除失败', code: 'BAD_REQUEST' });
      }
    }

    // ---- DELETE /api/pet-buddy/characters/:id ----
    const mDel = /^\/api\/pet-buddy\/characters\/([a-z0-9-]{1,40})$/.exec(pathname);
    if (mDel && req.method === 'DELETE') {
      const ok = removeCharacter(mDel[1]);
      if (!ok) return sendJson(404, { error: `形象不存在: ${mDel[1]}`, code: 'NOT_FOUND' });
      return sendJson(200, { ok: true, removed: mDel[1] });
    }

    return next?.();
  };
}
