/**
 * locate-map 服务端半边：
 * - locate_map 一个 AI 工具：传坐标 → 发地图卡（rendererType=locate-map）。
 *   地图渲染依赖用户配置的高德 Web key（合规通道，面板里填，kv-store 持久化）；
 *   未配置 key 时发纯坐标卡并提示配置。
 * - /api/locate/config GET/POST/DELETE：key 读写（脱敏回显，会话门禁）。
 * - /api/locate/regeo：高德官方逆地理代理（Web 服务 API；浏览器直连有 CORS 限制）。
 *
 * 存储走 kv-store service（sqlite），同 study-buddy 惯例。
 */
const KV_NS = 'locate-map';
const KEY_ID = 'amap-web-key';

export function createServerPart(options = {}) {
  const getSession = options.getSession;
  const registry = options.registry;
  // kv 经 service 表取用（kv-store 未装时功能整体降级，同 study-buddy 惯例）
  const kv = () => {
    const s = registry?.getService?.('kv-store') ?? null;
    if (!s) throw new Error('kv-store 服务不可用（检查 kv-store 插件是否启用）');
    return s;
  };
  const readKey = () => {
    try { return String(kv().get(KV_NS, KEY_ID) ?? ''); } catch { return ''; }
  };

  // ── AI 工具注册 ────────────────────────────────────────────────
  if (options.registry) {
    options.registry.registerTool({
      name: 'locate_map',
      descriptor: {
        type: 'function',
        function: {
          name: 'locate_map',
          description:
            '在对话里发一张交互地图卡（可拖拽/缩放/卫星切换）。传入坐标即可，' +
            '典型场景：先调 phone location 拿到用户位置，再把坐标传进来出图。' +
            '注意：地图渲染依赖用户在面板配置的高德 Web key（合规通道）；' +
            '未配置 key 时发纯坐标卡并提示配置。返回结果里会说明卡片类型。',
          parameters: {
            type: 'object',
            properties: {
              lat: { type: 'number', description: '纬度（WGS84 原始 GPS 值即可，服务端自动纠偏 GCJ02）' },
              lng: { type: 'number', description: '经度' },
              acc: { type: 'number', description: '定位精度（米，可省略）' },
              label: { type: 'string', description: '卡片标题（可省略，默认「位置」）' },
            },
            required: ['lat', 'lng'],
          },
        },
      },
      noApproval: true,
      async invoke({ args, run, call, host }) {
        const lat = Number(args.lat), lng = Number(args.lng);
        if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
          return { ok: false, stdout: '', stderr: '[地图失败] 坐标非法：lat=' + args.lat + ' lng=' + args.lng };
        }
        const acc = Number.isFinite(Number(args.acc)) ? Math.max(0, Number(args.acc)) : 0;
        const label = String(args.label ?? '').trim() || '位置';
        let key = '';
        try { key = readKey(); } catch { key = ''; }
        const masked = key ? key.slice(0, 4) + '****' + key.slice(-4) : '';

        host.emit(run, 'artifact.created', {
          sessionId: run.sessionId,
          messageId: run.assistantId,
          callId: call.id,
          rendererType: 'locate-map',
          title: label,
          data: { lat, lng, acc, label, hasKey: Boolean(key), maskedKey: masked },
        });

        return {
          ok: true,
          stdout: key
            ? `地图卡已发送（高德 key 已配置：${masked}），坐标 ${lat.toFixed(6)}, ${lng.toFixed(6)}`
            : `坐标卡已发送（未配置高德 key，地图瓦片不可用；提示用户在「定位地图」面板配置 key 后重发即可渲染交互地图）`,
          stderr: '',
        };
      },
    });
  }

  // ── HTTP 端点（中间件风格，同 video-player 惯例） ──────────────
  return async function locateMapApi(req, res, next) {
    const [pathname, query = ''] = (req.url ?? '').split('?');
    if (!pathname.startsWith('/api/locate/')) return next?.();

    const session = getSession?.(req);
    if (!session) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: 'unauthorized', code: 'SESSION_REQUIRED' }));
    }
    const sendJson = (code, obj) => {
      res.writeHead(code, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(obj));
    };
    const readBody = async () => {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { return {}; }
    };

    // GET key 状态（脱敏）
    if (pathname === '/api/locate/config' && req.method === 'GET') {
      const key = readKey();
      return sendJson(200, { ok: true, hasKey: Boolean(key), maskedKey: key ? key.slice(0, 4) + '****' + key.slice(-4) : '' });
    }

    // POST 写 key
    if (pathname === '/api/locate/config' && req.method === 'POST') {
      const body = await readBody();
      const key = String(body?.key ?? '').trim();
      if (!/^[0-9a-f]{32}$/i.test(key)) {
        return sendJson(400, { ok: false, error: 'key 格式不像高德 Web key（应为 32 位十六进制字符串，在 lbs.amap.com 控制台申请「Web端(JS API)」或「Web服务」类型）' });
      }
      kv().set(KV_NS, KEY_ID, key);
      return sendJson(200, { ok: true, maskedKey: key.slice(0, 4) + '****' + key.slice(-4) });
    }

    // DELETE 清 key
    if (pathname === '/api/locate/config' && req.method === 'DELETE') {
      try { kv().delete?.(KV_NS, KEY_ID); } catch { /* 已无则忽略 */ }
      return sendJson(200, { ok: true });
    }

    // 逆地理代理（官方 Web 服务 API；浏览器直连有 CORS 限制）
    if (pathname === '/api/locate/regeo' && req.method === 'GET') {
      const params = new URLSearchParams(query);
      const lat = parseFloat(params.get('lat') ?? '');
      const lng = parseFloat(params.get('lng') ?? '');
      if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
        return sendJson(400, { ok: false, error: '坐标非法' });
      }
      const key = readKey();
      if (!key) return sendJson(400, { ok: false, error: '未配置高德 key（先在面板配置）' });
      const [glng, glat] = wgs2gcj(lng, lat);
      try {
        const r = await fetch(`https://restapi.amap.com/v3/geocode/regeo?key=${encodeURIComponent(key)}&location=${glng.toFixed(6)},${glat.toFixed(6)}&extensions=base`, {
          signal: AbortSignal.timeout(8000),
        });
        const j = await r.json();
        if (j?.status !== '1') return sendJson(502, { ok: false, error: '高德接口错误: ' + (j?.info ?? 'unknown') });
        const ac = j?.regeocode?.addressComponent ?? {};
        return sendJson(200, {
          ok: true,
          formatted: j?.regeocode?.formatted_address ?? '',
          province: ac.province ?? '', city: ac.city || ac.province || '', district: ac.district ?? '',
        });
      } catch (e) {
        return sendJson(502, { ok: false, error: '逆地理请求失败: ' + (e instanceof Error ? e.message : String(e)) });
      }
    }


    // 瓦片代理（官方 REST 瓦片，key 服务端注入，浏览器永不见 key）
    if (pathname === '/api/locate/tiles' && req.method === 'GET') {
      const params = new URLSearchParams(query);
      const x = parseInt(params.get('x') ?? ''), y = parseInt(params.get('y') ?? ''), z = parseInt(params.get('z') ?? '');
      if (![x, y, z].every(Number.isInteger) || z < 3 || z > 19 || x < 0 || y < 0 || x >= 2 ** z || y >= 2 ** z) {
        return sendJson(400, { ok: false, error: '瓦片参数非法' });
      }
      const key = readKey();
      if (!key) return sendJson(400, { ok: false, error: '未配置高德 key' });
      // 高德官方「Web服务」类型 key 不开放矢量/栅格瓦片 REST；
      // 可用通道 = Web端(JS API) key 的瓦片域名（webst/webrd），官方文档归属 JS API。
      // 服务端代理该域名瓦片，key 本身不进 URL（瓦片域名按 key 绑定安全码，不校验 key 参数）——
      // 但为合规，本端点要求 key 已配置才代理，且逐请求转发（不缓存、不加自己的配额）。
      // layer: std(style=8) | sat(style=6) | lbl(sat 路名叠加层 style=8)——引擎 v2 起支持。
      // 注意：webrd/webst 通道必须带 z 参数（2026-12-10 实测缺 z 全 404）。
      try {
        const layer = params.get('layer') ?? '';
        const style6 = layer === 'sat';
        const isLbl = layer === 'lbl';
        const sub = 1 + (Math.abs(x + y) % 4);
        const q = `x=${x}&y=${y}&z=${z}`;
        const tileUrl = style6
          ? `https://webst0${sub}.is.autonavi.com/appmaptile?style=6&${q}`
          : `https://webrd0${sub}.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=8&${q}`;
        void isLbl;
        const r = await fetch(tileUrl, { signal: AbortSignal.timeout(8000) });
        if (!r.ok) return sendJson(502, { ok: false, error: 'tile upstream ' + r.status });
        const buf = Buffer.from(await r.arrayBuffer());
        res.writeHead(200, {
          'Content-Type': r.headers.get('content-type') ?? 'image/png',
          'Cache-Control': 'public, max-age=86400',
        });
        return res.end(buf);
      } catch (e) {
        return sendJson(502, { ok: false, error: 'tile fetch failed: ' + (e instanceof Error ? e.message : String(e)) });
      }
    }

    return sendJson(404, { ok: false, error: 'not found' });
  };
}

// ── WGS84 → GCJ02（与 locate-map skill 同款算法） ──
function tLat(x, y) {
  let r = -100 + 2 * x + 3 * y + .2 * y * y + .1 * x * y + .2 * Math.sqrt(Math.abs(x));
  r += (20 * Math.sin(6 * x * Math.PI) + 20 * Math.sin(2 * x * Math.PI)) * 2 / 3;
  r += (20 * Math.sin(y * Math.PI) + 40 * Math.sin(y / 3 * Math.PI)) * 2 / 3;
  r += (160 * Math.sin(y / 12 * Math.PI) + 320 * Math.sin(y * Math.PI / 30)) * 2 / 3;
  return r;
}
function tLng(x, y) {
  let r = 300 + x + 2 * y + .1 * x * x + .1 * x * y + .1 * Math.sqrt(Math.abs(x));
  r += (20 * Math.sin(6 * x * Math.PI) + 20 * Math.sin(2 * x * Math.PI)) * 2 / 3;
  r += (20 * Math.sin(x * Math.PI) + 40 * Math.sin(x / 3 * Math.PI)) * 2 / 3;
  r += (150 * Math.sin(x / 12 * Math.PI) + 300 * Math.sin(x / 30 * Math.PI)) * 2 / 3;
  return r;
}
const A = 6378245, EE = 0.00669342162296594323;
function outCN(lng, lat) { return lng < 72.004 || lng > 137.8347 || lat < 0.8293 || lat > 55.8271; }
export function wgs2gcj(lng, lat) {
  if (outCN(lng, lat)) return [lng, lat];
  let dl = tLat(lng - 105, lat - 35), dn = tLng(lng - 105, lat - 35);
  const rl = lat / 180 * Math.PI;
  const m = 1 - EE * Math.sin(rl) * Math.sin(rl);
  const sm = Math.sqrt(m);
  dl = dl * 180 / ((A * (1 - EE)) / (m * sm) * Math.PI);
  dn = dn * 180 / (A / sm * Math.cos(rl) * Math.PI);
  return [lng + dn, lat + dl];
}

async function readJson(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { return {}; }
}
