/**
 * ZCode 凭据解析脚本（可移植版）——换账号 / 换设备均可用。
 *
 * 原理（与 ZCode 自身一致）：
 *   1. 主密钥 = Windows/macOS/Linux 系统凭据库中「ZCode Credential Encryption」服务下、
 *      账户名为 sha256(凭据文件绝对路径) hex 的条目（@napi-rs/keyring 原生模块读取）。
 *   2. credentials.json 每条值 = enc:v2:os:<sha256(key)前24hex>:<nonce>.<tag>.<ct>
 *      → AES-256-GCM 解出明文。
 *   3. keyring 条目缺失时，回退尝试 ZCode 的派生密钥：
 *      sha256("zcode-credential-fallback:<platform>:<homedir>:<username>")。
 *
 * 用法：
 *   node decrypt-credentials.mjs                    # 列出全部凭据（值掩码）
 *   node decrypt-credentials.mjs --get zcodejwttoken        # 输出指定条目明文
 *   node decrypt-credentials.mjs --raw              # 列表不掩码（慎用，会打印全部密钥）
 *   node decrypt-credentials.mjs --cred <路径> --native <keyring.node 路径>
 *
 * 路径自动发现（无需参数）：
 *   凭据文件：%USERPROFILE%\.zcode\v2\credentials.json（可用 ZCODE_CRED_FILE / --cred 覆盖）
 *   keyring 模块：依次扫 D:\app\ZCode、%LOCALAPPDATA%\Programs\zcode、
 *                %LOCALAPPDATA%\Programs\ZCode、C:\Program Files\ZCode 下的
 *                resources\app.asar.unpacked\node_modules\@napi-rs\keyring-*\keyring.*.node
 *                （可用 ZCODE_NATIVE_KEYRING / --native 覆盖）
 */
import { createHash, createDecipheriv } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir, platform, userInfo } from 'node:os';
import { join, resolve, sep } from 'node:path';

const argv = process.argv.slice(2);
const argOf = (flag) => { const i = argv.indexOf(flag); return i >= 0 ? argv[i + 1] : undefined; };

// ---- 定位凭据文件 ----
const credFile = resolve(argOf('--cred') ?? process.env.ZCODE_CRED_FILE ?? join(homedir(), '.zcode', 'v2', 'credentials.json'));
if (!existsSync(credFile)) { console.error(`凭据文件不存在: ${credFile}`); process.exit(1); }

// ---- 定位 keyring 原生模块 ----
function findNativeModule() {
  const manual = argOf('--native') ?? process.env.ZCODE_NATIVE_KEYRING;
  if (manual && existsSync(manual)) return manual;
  const roots = [
    'D:/app/ZCode',
    join(process.env.LOCALAPPDATA ?? '', 'Programs', 'zcode'),
    join(process.env.LOCALAPPDATA ?? '', 'Programs', 'ZCode'),
    'C:/Program Files/ZCode',
    join(homedir(), '.zcode'),
  ].filter(Boolean);
  for (const root of roots) {
    const nm = join(root, 'resources', 'app.asar.unpacked', 'node_modules', '@napi-rs');
    if (!existsSync(nm)) continue;
    for (const dir of readdirSync(nm)) {
      if (!dir.startsWith('keyring-')) continue;
      const sub = join(nm, dir);
      for (const f of readdirSync(sub)) if (f.endsWith('.node')) return join(sub, f);
    }
  }
  return null;
}

const nativePath = findNativeModule();
if (!nativePath) { console.error('未找到 @napi-rs/keyring 原生模块；用 --native 指定 keyring.*.node 路径'); process.exit(1); }
const native = createRequire(import.meta.url)(nativePath);

// ---- 解密 ----
const raw = readFileSync(credFile, 'utf8');
const creds = JSON.parse(raw);

function candidateKeys() {
  const keys = [];
  try {
    // 与 ZCode 相同：账户名 = sha256(凭据文件绝对路径) hex；服务名固定
    const account = createHash('sha256').update(credFile).digest('hex');
    const secret = new native.Entry('ZCode Credential Encryption', account).getPassword();
    if (secret) keys.push(Buffer.from(secret, 'base64url'));
  } catch (e) { console.error(`# keyring 读取失败: ${e.message}（尝试回退派生密钥）`); }
  // ZCode 的回退派生密钥（VAa）：zcode-credential-fallback:<platform>:<homedir>:<username>
  let username = '';
  try { username = userInfo().username; } catch { /* 忽略 */ }
  const base = `zcode-credential-fallback:${platform()}:${homedir()}:${username}`;
  for (const k of new Set([base, process.env.ZCODE_CREDENTIAL_SECRET ?? ''])) {
    if (k) keys.push(createHash('sha256').update(k).digest());
  }
  return keys;
}

function tryDecrypt(v, keys) {
  const body = v.slice('enc:v2:os:'.length);
  const [fp, rest] = body.split(':');
  if (!fp || fp.length !== 24 || !rest) return null;
  const parts = rest.split('.');
  if (parts.length !== 3) return null;
  const [nonce, tag, ct] = parts.map((s) => Buffer.from(s, 'base64url'));
  for (const key of keys) {
    try {
      const d = createDecipheriv('aes-256-gcm', key, nonce);
      d.setAuthTag(tag);
      return Buffer.concat([d.update(ct), d.final()]).toString('utf8');
    } catch { /* 下一把钥匙 */ }
  }
  return null;
}

const keys = candidateKeys();
if (!keys.length) { console.error('没有任何可用密钥（keyring 缺失且回退不可用）'); process.exit(1); }

const entries = Object.entries(creds).filter(([, v]) => typeof v === 'string' && v.startsWith('enc:v2:os:'));
const mask = (s) => (s.length > 24 ? s.slice(0, 12) + `…<len${s.length}>` : s);
const showKey = argOf('--get');

let ok = 0, fail = 0;
for (const [k, v] of entries) {
  const pt = tryDecrypt(v, keys);
  if (pt === null) { fail++; console.log(`FAIL  ${k}`); continue; }
  ok++;
  if (showKey) { if (k === showKey) { console.log(pt); break; } continue; }
  const rawMode = argv.includes('--raw');
  let display = pt;
  try { display = JSON.stringify(JSON.parse(pt), (kk, vv) => (typeof vv === 'string' && !rawMode && /token|key|secret|jwt/i.test(kk) && vv.length > 24 ? mask(vv) : vv)); } catch { display = rawMode ? pt : mask(pt); }
  console.log(`OK    ${k}\n      ${display}`);
}
if (!showKey) console.log(`\n=== 共 ${entries.length} 条：成功 ${ok}，失败 ${fail}（密钥文件: ${credFile}）`);
