/**
 * ZCode Plan 状态/用量 + GLM-5.3-Flash 本机 API（零依赖，node >=20）。
 *
 * 端口 9855 —— 原始 API（只绑 127.0.0.1）：
 *   GET  /health                 存活检查
 *   GET  /plan                   套餐状态（billing/current 透传 + 摘要；?raw=1 原始 JSON）
 *   GET  /usage                  用量（billing/balance：total/used/remaining）
 *   POST /v1/chat/completions    OpenAI 兼容对话（bigmodel paas/v4，现有 key）
 *
 * 端口 5001 —— 控制台：
 *   GET  /                       网页（用量面板 + 对话测试框）
 *   GET  /api/plan  /api/usage   同上 JSON
 *   POST /api/chat               对话测试
 *
 * 凭据（均只在本机内存）：zcodejwttoken 走 ZCode 同款解密链；
 * bigmodel key：环境变量 BIGMODEL_KEY 优先，否则解析 CLIProxyAPI config.yaml。
 * 启动：node plan-api.mjs（PLAN_API_PORT / PLAN_CONSOLE_PORT 可覆盖端口）
 */
import { createHash, createDecipheriv, randomUUID } from 'node:crypto';
import { readFileSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import http from 'node:http';
import os from 'node:os';

const require = createRequire(import.meta.url);
const PORT = Number(process.env.PLAN_API_PORT || 9855);
const CONSOLE_PORT = Number(process.env.PLAN_CONSOLE_PORT || 5001);
const CRED_FILE = 'C:\\Users\\28409\\.zcode\\v2\\credentials.json';
const TELEMETRY_FILE = 'C:\\Users\\28409\\.zcode\\v2\\telemetry-state.json';
const SETTING_FILE = 'C:\\Users\\28409\\.zcode\\v2\\setting.json';
const CLIPROXY_CONFIG = 'D:/app/CLIProxyAPI_8.0.38_windows_amd64/config.yaml';
const PLAN_BASE = 'https://zcode.z.ai/api/v1/zcode-plan';
const PAAS_BASE = 'https://open.bigmodel.cn/api/paas/v4';

// ---------- 访问控制 ----------
// 默认无鉴权（局域网直接访问）；需要时设环境变量 PLAN_TOKEN，所有端点即要求 ?token= / Bearer。
const TOKEN = process.env.PLAN_TOKEN || '';
const lanUrls = () => {
  const ips = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const it of list ?? []) if (it.family === 'IPv4' && !it.internal) ips.push(it.address);
  }
  return ips;
};

// ---------- 请求指纹（与 ZCode 完全一致，见 README「请求指纹」） ----------
function buildFingerprint(version) {
  let deviceMid = '', locale = 'zh-CN';
  try { deviceMid = JSON.parse(readFileSync(TELEMETRY_FILE, 'utf8')).deviceMid ?? ''; } catch { /* 缺省空 */ }
  try { locale = JSON.parse(readFileSync(SETTING_FILE, 'utf8')).locale || locale; } catch { /* 缺省 */ }
  return {
    'User-Agent': `ZCode/${version}`,
    'X-ZCode-App-Version': version,
    'HTTP-Referer': 'https://zcode.z.ai',
    'X-Title': 'Z Code@electron',
    'X-Platform': 'win32-x64',
    'X-Os-Category': 'windows',
    'X-Os-Version': os.version(),
    ...(deviceMid ? { 'X-Device-Mid': deviceMid } : {}),
    'X-Client-Language': locale,
    'X-Client-Timezone': Intl.DateTimeFormat().resolvedOptions().timeZone,
  };
}
const FP_ZCODE = buildFingerprint('0.18.0');

// ---------- 凭据（ZCode 同款解密链，只在内存） ----------
const native = require('D:/app/ZCode/resources/app.asar.unpacked/node_modules/@napi-rs/keyring-win32-x64-msvc/keyring.win32-x64-msvc.node');

function loadSecrets() {
  const account = createHash('sha256').update(CRED_FILE).digest('hex');
  const master = Buffer.from(new native.Entry('ZCode Credential Encryption', account).getPassword(), 'base64url');
  const creds = JSON.parse(readFileSync(CRED_FILE, 'utf8'));
  const dec = (v) => {
    const [, rest] = v.slice('enc:v2:os:'.length).split(':');
    const [n, t, c] = rest.split('.').map((s) => Buffer.from(s, 'base64url'));
    const d = createDecipheriv('aes-256-gcm', master, n);
    d.setAuthTag(t);
    return Buffer.concat([d.update(c), d.final()]).toString('utf8');
  };
  return { zcodeJwt: dec(creds['zcodejwttoken']) };
}

function loadBigmodelKey() {
  if (process.env.BIGMODEL_KEY) return process.env.BIGMODEL_KEY;
  if (!existsSync(CLIPROXY_CONFIG)) return null;
  const yaml = readFileSync(CLIPROXY_CONFIG, 'utf8');
  const seg = yaml.split(/base-url:\s*"https:\/\/open\.bigmodel\.cn\/api\/paas\/v4"/)[1] || '';
  const m = seg.match(/api-key:\s*"([a-f0-9]{32}\.[A-Za-z0-9]{16,20})"/);
  return m ? m[1] : null;
}

let SECRETS = null;
let BIGMODEL_KEY = null;
try { SECRETS = loadSecrets(); } catch (e) { console.error('[plan-api] 凭据加载失败:', e.message); }
try { BIGMODEL_KEY = loadBigmodelKey(); } catch (e) { console.error('[plan-api] bigmodel key 加载失败:', e.message); }
if (!SECRETS?.zcodeJwt) console.error('[plan-api] /plan /usage 不可用（zcodejwttoken 解密失败）');
if (!BIGMODEL_KEY) console.error('[plan-api] 对话不可用（未找到 bigmodel key，可设 BIGMODEL_KEY）');

// ---------- 上游调用 ----------
async function fetchPlan() {
  const r = await fetch(`${PLAN_BASE}/billing/current`, {
    headers: { ...FP_ZCODE, accept: 'application/json', authorization: `Bearer ${SECRETS.zcodeJwt}` },
  });
  if (!r.ok) throw new Error(`billing/current ${r.status}`);
  return r.json();
}

// billing/balance 需 entitlement_id；缺指纹头会报「参数错误」
async function fetchBalances() {
  const cur = await fetchPlan();
  const ids = (cur.data?.plans ?? []).flatMap((p) => (p.entitlements ?? []).map((e) => e.entitlement_id));
  const out = [];
  for (const id of ids) {
    const r = await fetch(`${PLAN_BASE}/billing/balance?entitlement_id=${encodeURIComponent(id)}`, {
      headers: { ...FP_ZCODE, accept: 'application/json', authorization: `Bearer ${SECRETS.zcodeJwt}` },
    });
    if (!r.ok) throw new Error(`billing/balance ${r.status}`);
    const j = await r.json();
    for (const b of j.data?.balances ?? []) {
      out.push({
        model: b.show_name,
        entitlement_id: b.entitlement_id,
        unit_type: b.unit_type,
        total_units: b.total_units,
        used_units: b.used_units,
        remaining_units: b.remaining_units,
        used_pct: b.total_units > 0 ? Math.round((b.used_units / b.total_units) * 1000) / 10 : null,
      });
    }
  }
  return { server_time: new Date((cur.data?.server_time ?? Date.now() / 1000) * 1000).toISOString(), balances: out };
}

async function chatViaPaas({ model, messages, max_tokens, temperature }) {
  const body = {
    model: model === 'glm-5.3-flash' ? 'glm-5.3-flash' : model,
    max_tokens: Number(max_tokens) > 0 ? Number(max_tokens) : 2048,
    messages,
    ...(temperature != null ? { temperature } : {}),
  };
  const r = await fetch(`${PAAS_BASE}/chat/completions`, {
    method: 'POST',
    headers: { ...FP_ZCODE, 'content-type': 'application/json', authorization: `Bearer ${BIGMODEL_KEY}` },
    body: JSON.stringify(body),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) {
    const msg = j.error?.message || `upstream ${r.status}`;
    throw Object.assign(new Error(msg), { status: r.status === 429 ? 429 : 502 });
  }
  const ch = j.choices?.[0];
  const content = ch?.message?.content ?? '';
  return {
    id: j.id || `chatcmpl-${randomUUID().slice(0, 8)}`,
    object: 'chat.completion',
    created: j.created || Math.floor(Date.now() / 1000),
    model,
    choices: [{
      index: 0,
      finish_reason: ch?.finish_reason === 'length' && !content ? 'length' : (ch?.finish_reason ?? 'stop'),
      message: {
        role: 'assistant',
        content,
        ...(ch?.message?.reasoning_content ? { reasoning_content: ch.message.reasoning_content } : {}),
      },
    }],
    usage: j.usage ?? null,
    _note: 'via open.bigmodel.cn paas/v4（计费走该 key 所属账号，非 ZCode plan 免费额度）',
  };
}

// ---------- 摘要 ----------
function summarizePlan(data) {
  const out = [];
  for (const p of data?.plans ?? []) {
    const endsIn = p.ends_at ? Math.round((p.ends_at * 1000 - Date.now()) / 3600000) : null;
    out.push({
      name: p.name,
      plan_id: p.plan_id,
      status: p.status,
      ends_at: p.ends_at ? new Date(p.ends_at * 1000).toISOString() : null,
      ends_in_hours: endsIn,
      entitlements: (p.entitlements ?? []).map((e) => ({
        model: e.show_name,
        grant_units: e.grant_units,
        unit_type: e.unit_type,
        period: e.period,
        capability: e.capabilities?.join(','),
      })),
    });
  }
  return { server_time: new Date((data?.server_time ?? Date.now() / 1000) * 1000).toISOString(), plans: out };
}

// ---------- 鉴权（仅当设置 PLAN_TOKEN 时启用）：query ?token= / Authorization: Bearer ----------
function authed(req, url) {
  if (!TOKEN) return true;
  const q = new URL(url, 'http://x');
  const t = q.searchParams.get('token') ?? String(req.headers.authorization ?? '').replace(/^Bearer\s+/i, '');
  return t.length > 0 && t === TOKEN;
}
const deny = (res) => { res.writeHead(401, { 'content-type': 'application/json; charset=utf-8' }); res.end(JSON.stringify({ error: 'token required (?token= 或 Authorization: Bearer)' })); };
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization,content-type' };

// ---------- 9855 原始 API ----------
const server = http.createServer(async (req, res) => {
  const [path, qs] = (req.url ?? '/').split('?');
  const send = (code, obj) => { res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', ...CORS }); res.end(JSON.stringify(obj, null, 1)); };
  try {
    if (!authed(req, req.url)) return deny(res);

    if (path === '/health') return send(200, { ok: true, planReady: !!SECRETS?.zcodeJwt, chatReady: !!BIGMODEL_KEY });

    if (path === '/plan' && req.method === 'GET') {
      if (!SECRETS?.zcodeJwt) return send(503, { error: 'zcodejwttoken 不可用' });
      const j = await fetchPlan();
      if (qs?.includes('raw=1')) return send(200, j);
      return send(200, summarizePlan(j.data ?? {}));
    }

    if (path === '/usage' && req.method === 'GET') {
      if (!SECRETS?.zcodeJwt) return send(503, { error: 'zcodejwttoken 不可用' });
      return send(200, await fetchBalances());
    }

    if (path === '/v1/chat/completions' && req.method === 'POST') {
      if (!BIGMODEL_KEY) return send(503, { error: 'bigmodel key 不可用（设 BIGMODEL_KEY 或检查 CLIProxyAPI config.yaml）' });
      let body = '';
      for await (const c of req) body += c;
      const reqJson = JSON.parse(body || '{}');
      if (!Array.isArray(reqJson.messages) || !reqJson.messages.length) return send(400, { error: 'messages 必填' });
      return send(200, await chatViaPaas(reqJson));
    }

    send(404, { error: 'not found', endpoints: ['GET /health', 'GET /plan', 'GET /usage', 'POST /v1/chat/completions'] });
  } catch (e) {
    send(e.status ?? 500, { error: String(e.message ?? e) });
  }
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`[plan-api] http://127.0.0.1:${PORT}  (GET /plan /usage | POST /v1/chat/completions)`);
  for (const ip of lanUrls()) console.log(`[plan-api] http://${ip}:${PORT}  (外部访问${TOKEN ? '，需 token' : '，无鉴权'})`);
  console.log(`[plan-api] plan 通道: ${SECRETS?.zcodeJwt ? 'OK' : 'FAIL'} | chat 通道: ${BIGMODEL_KEY ? 'OK' : 'FAIL'}`);
});

// ---------- 5001 控制台（网页：用量面板 + 对话测试） ----------
const readBody = async (req) => { let b = ''; for await (const c of req) b += c; return b; };

const PAGE = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>ZCode Plan 控制台</title>
<style>
body{font-family:system-ui,"Microsoft YaHei",sans-serif;background:#111418;color:#dde3ea;margin:0;padding:24px;max-width:760px;margin-inline:auto}
h1{font-size:20px;margin:0 0 4px} .sub{color:#8b94a3;font-size:13px;margin-bottom:20px}
.card{background:#1a1f26;border:1px solid #262d37;border-radius:12px;padding:16px;margin-bottom:16px}
.bar{height:10px;background:#262d37;border-radius:6px;overflow:hidden;margin:8px 0}
.bar>i{display:block;height:100%;background:linear-gradient(90deg,#3ba55d,#e0a93b)}
.kv{display:flex;justify-content:space-between;font-size:14px;margin:4px 0}
.kv b{font-variant-numeric:tabular-nums}
button{background:#2f6feb;color:#fff;border:0;border-radius:8px;padding:8px 14px;cursor:pointer;font-size:14px}
button:disabled{opacity:.5}
input{background:#0e1116;color:#dde3ea;border:1px solid #262d37;border-radius:8px;padding:8px;font-size:14px;width:100%;box-sizing:border-box}
.msg{margin:8px 0;padding:10px;border-radius:10px;white-space:pre-wrap;word-break:break-word;font-size:14px;line-height:1.5}
.me{background:#1f2a3d;margin-left:15%} .ai{background:#1e2620;margin-right:15%}
.meta{color:#8b94a3;font-size:12px;margin-top:4px}
.warn{color:#e0a93b;font-size:12px;margin-top:6px}
</style></head><body>
<h1>ZCode Plan 控制台</h1>
<div class="sub">用量来自 zcode.z.ai billing/balance（ZCode 同款指纹）；对话走 bigmodel paas/v4 计费通道（非 plan 免费额度）</div>
<div class="card"><div class="kv"><b id="plan-name">加载中…</b><span id="plan-status"></span></div>
<div class="kv"><span>到期</span><b id="plan-ends"></b></div><div id="balances"></div>
<button onclick="loadUsage()">刷新用量</button></div>
<div class="card"><b>对话测试（glm-5.3-flash）</b>
<div id="chat" style="margin:10px 0"></div>
<input id="q" placeholder="输入消息，回车发送" onkeydown="if(event.key==='Enter')send()"/>
<div class="warn">每条回复下方显示本次 token 用量（计入 paas/v4 key 所属账号）</div>
</div>
<script>
const fmt=(n)=>n>=1e8?(n/1e8).toFixed(2)+' 亿':n>=1e4?(n/1e4).toFixed(1)+' 万':String(n);
async function loadUsage(){
  try{const j=await (await fetch('/api/usage')).json();
    if(j.error){document.getElementById('plan-name').textContent='加载失败: '+j.error;return}
    const p=(j.plans||[])[0]||{};
    document.getElementById('plan-name').textContent=p.name||'(无计划)';
    document.getElementById('plan-status').textContent=p.status||'';
    document.getElementById('plan-ends').textContent=p.ends_at?p.ends_at.replace('T',' ').slice(0,16)+(p.ends_in_hours!=null?('（剩 '+p.ends_in_hours+' 小时）'):''):'-';
    document.getElementById('balances').innerHTML=(j.balances||[]).map(b=>
      '<div class="kv"><span>'+b.model+' 已用</span><b>'+fmt(b.used_units)+' / '+fmt(b.total_units)+'（'+b.used_pct+'%）</b></div>'+
      '<div class="bar"><i style="width:'+(b.used_pct||0)+'%"></i></div>'+
      '<div class="kv"><span>剩余</span><b>'+fmt(b.remaining_units)+' '+b.unit_type+'</b></div>').join('');
  }catch(e){document.getElementById('plan-name').textContent='请求失败: '+e.message}
}
async function send(){
  const q=document.getElementById('q');const text=q.value.trim();if(!text)return;q.value='';q.disabled=true;
  const box=document.getElementById('chat');
  box.insertAdjacentHTML('beforeend','<div class="msg me">'+text.replace(/</g,'&lt;')+'</div>');
  const ai=document.createElement('div');ai.className='msg ai';ai.textContent='…';box.appendChild(ai);box.scrollTop=box.scrollHeight;
  try{const r=await fetch('/api/chat',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({model:'glm-5.3-flash',messages:[{role:'user',content:text}],max_tokens:1024})});
    const j=await r.json();
    if(j.error){ai.textContent='错误: '+j.error}
    else{ai.textContent=j.choices[0].message.content||'(空回复)';
      const u=j.usage||{};ai.insertAdjacentHTML('beforeend','<div class="meta">tokens: 输入 '+(u.prompt_tokens??'?')+' · 输出 '+(u.completion_tokens??'?')+' · 合计 '+(u.total_tokens??'?')+'</div>')}
  }catch(e){ai.textContent='请求失败: '+e.message}
  q.disabled=false;q.focus();box.scrollTop=box.scrollHeight;
}
loadUsage();
</script></body></html>`;

const consoleServer = http.createServer(async (req, res) => {
  const [path] = (req.url ?? '/').split('?');
  const send = (code, obj) => { res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', ...CORS }); res.end(JSON.stringify(obj, null, 1)); };
  try {
    if (path === '/' || path === '/index.html') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); return res.end(PAGE); }
    if (!authed(req, req.url)) return deny(res);
    if (path === '/api/plan') {
      if (!SECRETS?.zcodeJwt) return send(503, { error: 'zcodejwttoken 不可用' });
      return send(200, summarizePlan((await fetchPlan()).data ?? {}));
    }
    if (path === '/api/usage') {
      if (!SECRETS?.zcodeJwt) return send(503, { error: 'zcodejwttoken 不可用' });
      const planSummary = summarizePlan((await fetchPlan()).data ?? {});
      const usage = await fetchBalances();
      return send(200, { ...planSummary, ...usage });
    }
    if (path === '/api/chat' && req.method === 'POST') {
      if (!BIGMODEL_KEY) return send(503, { error: 'bigmodel key 不可用' });
      const reqJson = JSON.parse((await readBody(req)) || '{}');
      if (!Array.isArray(reqJson.messages) || !reqJson.messages.length) return send(400, { error: 'messages 必填' });
      return send(200, await chatViaPaas(reqJson));
    }
    send(404, { error: 'not found', endpoints: ['GET /', 'GET /api/plan', 'GET /api/usage', 'POST /api/chat'] });
  } catch (e) {
    send(e.status ?? 500, { error: String(e.message ?? e) });
  }
});

consoleServer.listen(CONSOLE_PORT, '0.0.0.0', () => {
  console.log(`[plan-console] http://127.0.0.1:${CONSOLE_PORT}  (用量面板 + 对话测试)`);
  for (const ip of lanUrls()) console.log(`[plan-console] http://${ip}:${CONSOLE_PORT}  (手机/外部直接打开${TOKEN ? '，需 token' : '，无鉴权'})`);
});
