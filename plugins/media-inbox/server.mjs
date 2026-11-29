/**
 * media-inbox 插件的服务端半边：临时文件（附件收件箱）管理面板。
 *
 * 背景：agent-runner persistAttachments 把对话附件落盘 dataDir/media/inbox/年-月/日/，
 * 永不自动清理（设计如此，用户在面板自行处理）——本插件就是那个「面板」。
 *
 * 端点（cookie/本地 Bearer 门禁，与 image-push 同一纪律）：
 *   GET    /api/media-inbox/list            全量清单（递归扫 inbox 目录，含 size/mtime/rel）
 *   GET    /api/media-inbox/file?path=...   文件直出（图片缩略图/文本预览用；path 校验防穿越）
 *   GET    /api/media-inbox/preview?path=... 文本前 4KB（面板内联预览）
 *   DELETE /api/media-inbox/file?path=...   删除单个文件（校验在 inbox 根内 + 白名单字符）
 *   POST   /api/media-inbox/purge          { days } 删除 N 天前的全部文件
 *
 * 设计要点：
 * - path 一律服务端拼（inbox 根 + 白名单字符集），拒绝绝对路径与 ..——天然防穿越。
 * - 删除只删常规文件，不递归删目录；目录本身留空壳（无害）。
 * - 直出支持图片/文本 mime；其他类型走下载（application/octet-stream）。
 */
import { existsSync, readdirSync, statSync, createReadStream, unlinkSync } from 'node:fs';
import { resolve, join } from 'node:path';

/** inbox 根（<dataDir>/media/inbox） */
function inboxRoot(dataDir) {
  return resolve(dataDir, 'media', 'inbox');
}

/** 相对路径白名单字符集（agent-runner persistAttachments 的落盘命名决定）：
 *  年-月/日/stem_sid.ext —— stem 是用户文件名净化后（中文/字母/数字/下划线/连字符/点） */
const REL_RE = /^\d{4}-\d{2}\/\d{2}\/[A-Za-z0-9_\u4e00-\u9fa5.\- ]+$/;

function safeJoin(root, rel) {
  if (!REL_RE.test(rel)) return null;
  const p = join(root, rel);
  if (!p.startsWith(root)) return null;
  return p;
}

/** 递归扫 inbox：返回平铺文件清单（rel 相对 inbox 根，/ 分隔） */
function scanInbox(root) {
  const out = [];
  if (!existsSync(root)) return out;
  for (const ym of readdirSync(root, { withFileTypes: true })) {
    if (!ym.isDirectory()) continue;
    const ymDir = join(root, ym.name);
    for (const day of readdirSync(ymDir, { withFileTypes: true })) {
      if (!day.isDirectory()) continue;
      const dayDir = join(ymDir, day.name);
      for (const f of readdirSync(dayDir, { withFileTypes: true })) {
        if (!f.isFile()) continue;
        try {
          const st = statSync(join(dayDir, f.name));
          out.push({
            rel: `${ym.name}/${day.name}/${f.name}`,
            name: f.name,
            size: st.size,
            mtime: st.mtimeMs,
          });
        } catch { /* 文件消失（并发删除）跳过 */ }
      }
    }
  }
  // 新→旧（面板默认最新在前）
  out.sort((a, b) => b.mtime - a.mtime);
  return out;
}

const MIME_BY_EXT = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp',
  gif: 'image/gif', bmp: 'image/bmp', avif: 'image/avif',
  txt: 'text/plain', log: 'text/plain', md: 'text/markdown', json: 'application/json',
  csv: 'text/csv', tsv: 'text/tab-separated-values',
  pdf: 'application/pdf', mp4: 'video/mp4', mp3: 'audio/mpeg', wav: 'audio/wav',
  m4a: 'audio/mp4', ogg: 'audio/ogg', webm: 'video/webm', mov: 'video/quicktime',
};

function mimeOf(name) {
  const m = /\.([a-z0-9]+)$/i.exec(name);
  return (m && MIME_BY_EXT[m[1].toLowerCase()]) || 'application/octet-stream';
}

function isImage(name) {
  return String(mimeOf(name)).startsWith('image/');
}

function isTextish(name) {
  const t = String(mimeOf(name));
  return t.startsWith('text/') || t === 'application/json';
}

export function createServerPart(options = {}) {
  const getSession = options.getSession;
  const verifyTempToken = options.verifyTempToken ?? (() => false);
  const dataDir = resolve(options.dataDir ?? '.polaris-lite');
  const root = inboxRoot(dataDir);
  const audit = options.logger?.audit ?? (() => {});

  return async function mediaInboxApi(req, res, next) {
    const [pathname] = (req.url ?? '').split('?');
    if (!pathname.startsWith('/api/media-inbox/')) return next?.();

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
    const readBody = (maxBytes = 64 * 1024) => new Promise((r) => {
      const chunks = []; let size = 0;
      req.on('data', (c) => { size += c.length; if (size <= maxBytes) chunks.push(c); else req.destroy(); });
      req.on('end', () => r(Buffer.concat(chunks).toString('utf8')));
      req.on('error', () => r(''));
    });

    const q = new URL(req.url ?? '/', 'http://localhost').searchParams;

    // ---- GET /api/media-inbox/list：全量清单 ----
    if (pathname === '/api/media-inbox/list' && req.method === 'GET') {
      const files = scanInbox(root);
      const totalBytes = files.reduce((s, f) => s + f.size, 0);
      return sendJson(200, { ok: true, files, totalBytes, count: files.length });
    }

    // ---- GET /api/media-inbox/file?path=...：文件直出（<img>/<video>/下载） ----
    if (pathname === '/api/media-inbox/file' && req.method === 'GET') {
      const rel = String(q.get('path') ?? '');
      const p = safeJoin(root, rel);
      if (!p) return sendJson(400, { error: '非法路径', code: 'BAD_PATH' });
      if (!existsSync(p)) return sendJson(404, { error: '文件不存在', code: 'NOT_FOUND' });
      const st = statSync(p);
      if (!st.isFile()) return sendJson(400, { error: '不是常规文件', code: 'NOT_FILE' });
      const mime = mimeOf(rel);
      const inline = isImage(rel) || isTextish(rel) || mime === 'application/pdf' || mime.startsWith('video/') || mime.startsWith('audio/');
      res.writeHead(200, {
        'Content-Type': mime,
        'Cache-Control': 'private, max-age=3600',
        'Content-Disposition': inline ? 'inline' : `attachment; filename*=UTF-8''${encodeURIComponent(rel.split('/').pop() ?? 'file')}`,
      });
      createReadStream(p).pipe(res);
      return;
    }

    // ---- GET /api/media-inbox/preview?path=...：文本前 4KB 内联预览 ----
    if (pathname === '/api/media-inbox/preview' && req.method === 'GET') {
      const rel = String(q.get('path') ?? '');
      const p = safeJoin(root, rel);
      if (!p) return sendJson(400, { error: '非法路径', code: 'BAD_PATH' });
      if (!existsSync(p)) return sendJson(404, { error: '文件不存在', code: 'NOT_FOUND' });
      if (!isTextish(rel)) return sendJson(400, { error: '非文本类型', code: 'NOT_TEXT' });
      const { readFileSync } = await import('node:fs');
      const buf = readFileSync(p);
      const text = buf.subarray(0, 4 * 1024).toString('utf8');
      return sendJson(200, { ok: true, text, truncated: buf.length > 4 * 1024, total: buf.length });
    }

    // ---- DELETE /api/media-inbox/file?path=...：删除单文件 ----
    if (pathname === '/api/media-inbox/file' && req.method === 'DELETE') {
      const rel = String(q.get('path') ?? '');
      const p = safeJoin(root, rel);
      if (!p) return sendJson(400, { error: '非法路径', code: 'BAD_PATH' });
      if (!existsSync(p)) return sendJson(404, { error: '文件不存在', code: 'NOT_FOUND' });
      try {
        unlinkSync(p);
      } catch (e) {
        return sendJson(500, { error: `删除失败：${e.message}`, code: 'DELETE_FAILED' });
      }
      audit({ op: 'media-inbox-delete', rel });
      return sendJson(200, { ok: true, rel });
    }

    // ---- POST /api/media-inbox/purge：按天数清理 ----
    if (pathname === '/api/media-inbox/purge' && req.method === 'POST') {
      let body;
      try { body = JSON.parse((await readBody()) || '{}'); } catch { return sendJson(400, { error: 'bad json', code: 'BAD_REQUEST' }); }
      const days = Number(body.days);
      if (!Number.isInteger(days) || days < 0 || days > 365) {
        return sendJson(400, { error: 'days 需为 0-365 整数', code: 'BAD_DAYS' });
      }
      const cutoff = Date.now() - days * 86400_000;
      const files = scanInbox(root).filter((f) => f.mtime < cutoff);
      let deleted = 0; let freed = 0;
      for (const f of files) {
        const p = safeJoin(root, f.rel);
        if (!p) continue;
        try { unlinkSync(p); deleted += 1; freed += f.size; } catch { /* 单文件失败继续 */ }
      }
      audit({ op: 'media-inbox-purge', days, deleted, freed });
      return sendJson(200, { ok: true, deleted, freed });
    }

    return sendJson(404, { error: 'unknown media-inbox endpoint', code: 'INBOX_NOT_FOUND' });
  };
}
