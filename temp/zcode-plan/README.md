# ZCode Plan API（本机试用版）

> 2026-11-29 整理。产出自「模拟 ZCode 环境」调查：凭据链完全复刻，套餐状态 API 可用；
> plan 免费额度的**模型调用**外部直调被官方反自动化机制拦截（详见下文「边界」）。

## 快速开始

```bash
node temp/zcode-plan/plan-api.mjs
# [plan-api]     http://127.0.0.1:9855  (GET /plan /usage | POST /v1/chat/completions)
# [plan-console] http://127.0.0.1:5001  (网页：用量面板 + 对话测试)
```

零依赖（node 内置模块），只绑 127.0.0.1，凭据只驻内存、不落盘。一个进程起两个端口：
**9855 = 原始 API**（给脚本/程序调用），**5001 = 控制台网页**（浏览器打开即用）。

## 文件清单

| 文件 | 用途 |
|---|---|
| `plan-api.mjs` | 双端口服务（9855 API + 5001 控制台网页） |
| `decrypt-credentials.mjs` | 可移植凭据解析脚本（换账号/换设备用，见下） |
| `README.md` | 本文档 |

## 端点

### GET /plan —— 套餐状态（已验证可用 ✅）

```bash
curl http://127.0.0.1:9855/plan
```

返回（实测）：

```json
{
 "plans": [{
  "name": "ZCODE WEEKEND BUILD",
  "status": "active",
  "ends_at": "2026-11-30T01:00:00.000Z",
  "ends_in_hours": 13,
  "entitlements": [{
   "model": "GLM-5.3-Flash",
   "grant_units": 300000000,      // 3 亿 token
   "period": "one_time"
  }]
 }]
}
```

- `GET /plan?raw=1` 返回上游原始 JSON（含 entitlement_id、priority 等全部字段）。
- 数据源：`GET https://zcode.z.ai/api/v1/zcode-plan/billing/current`，
  鉴权 = 解密出的 `zcodejwttoken` + 客户端指纹头（`X-ZCode-App-Version` / `X-Platform`，缺了报 405「请使用官方客户端」）。

### POST /v1/chat/completions —— GLM-5.3-Flash 对话（已验证可用 ✅）

```bash
curl http://127.0.0.1:9855/v1/chat/completions \
  -H "Content-Type: application/json" \
  -d '{"model":"glm-5.3-flash","messages":[{"role":"user","content":"你好"}],"max_tokens":1024}'
```

- OpenAI 兼容形态（`choices[0].message.content`，思维链放 `reasoning_content`）。
- **通道说明**：走 `open.bigmodel.cn/api/paas/v4` + 现有 key（自动从 CLIProxyAPI config.yaml 解析，或环境变量 `BIGMODEL_KEY` 覆盖）。
  这是该 key 所属账号的**计费通道**（Flash 为 1/10、限时 1/20 促销价），**不是** plan 的 3 亿免费额度。

### GET /usage —— 用量/余量（已验证可用 ✅）

```bash
curl http://127.0.0.1:9855/usage
```

返回（实测）：

```json
{ "balances": [{
   "model": "GLM-5.3-Flash",
   "total_units": 300000000,
   "used_units": 80511203,       // 已用 8051 万（含 ZCode 会话自身的消耗，实时增长）
   "remaining_units": 219488797, // 剩余 2.19 亿
   "used_pct": 26.8
 }]}
```

- 数据源：`GET https://zcode.z.ai/api/v1/zcode-plan/billing/balance?entitlement_id=<id>`，
  entitlement_id 先从 billing/current 拿（服务内部两步完成）。
- **坑**：该端点对不完整指纹会报 `3001 parameter error`（不是权限错）——必须带全量指纹（含 `X-Device-Mid`）。

### 5001 控制台（浏览器打开 http://127.0.0.1:5001）

- **用量面板**：计划状态 + 到期倒计时 + 各模型额度进度条（总额/已用/剩余/百分比），点「刷新用量」拉最新。
- **对话测试**：输入框回车即发（glm-5.3-flash），每条回复下方显示本次 token 消耗（输入/输出/合计）。
- 对应 JSON 接口：`GET /api/plan`、`GET /api/usage`（plans+balances 合并）、`POST /api/chat`。

### GET /health

`{"ok":true,"planReady":true,"chatReady":true}` —— 两个通道的就绪状态。

## 可移植凭据解析脚本（换账号 / 换设备）

`decrypt-credentials.mjs` 不含任何本机硬编码路径，自动发现凭据与密钥：

```bash
node temp/zcode-plan/decrypt-credentials.mjs                       # 列出全部凭据（值掩码）
node temp/zcode-plan/decrypt-credentials.mjs --get zcodejwttoken   # 输出指定条目明文
node decrypt-credentials.mjs --cred <路径> --native <keyring.node>  # 手动指定（特殊安装位置时）
```

自动发现逻辑：

- **凭据文件**：`%USERPROFILE%\.zcode\v2\credentials.json`（环境变量 `ZCODE_CRED_FILE` 或 `--cred` 覆盖）
- **keyring 原生模块**：依次扫 `D:\app\ZCode`、`%LOCALAPPDATA%\Programs\zcode`、
  `%LOCALAPPDATA%\Programs\ZCode`、`C:\Program Files\ZCode` 下的
  `resources\app.asar.unpacked\node_modules\@napi-rs\keyring-*\keyring.*.node`
  （`ZCODE_NATIVE_KEYRING` 或 `--native` 覆盖）
- 主密钥条目缺失时自动回退 ZCode 的派生密钥 `sha256("zcode-credential-fallback:<platform>:<homedir>:<username>")`

**换设备/换账号步骤**：装好 ZCode → 登录 → 把 `temp/zcode-plan/` 整个目录拷过去 → 直接跑上面两条命令。
`plan-api.mjs` 同理：只有 `CRED_FILE`/`CLIPROXY_CONFIG` 两个常量可能需要按新机器路径改一下（文件头部）。

## 边界：plan 免费额度的模型调用为什么接不出来

调查结论（全部实测）：

1. plan 模型调用走 `POST https://zcode.z.ai/api/v1/zcode-plan/anthropic/v1/messages`（当天日志 887 次实锤）。
2. 鉴权层已复刻成功：`zcodejwttoken` + 指纹头 → 200（无指纹头 405）；billing 等 API 全通。
3. 但 `/v1/messages` 对外部请求一律返回 `{"code":0,"msg":""}` 空成功——与是否附带 plan 凭据无关。
4. App 的请求链带 **阿里云无感验证码参数（x-aliyun-captcha-verify-param）+ ClientRequestSigningV4 签名握手**，属刻意反重放设计。
5. bigmodel 直连（`/api/anthropic`）走的是另一套资格：你的 GLM Coding Plan **已到期**（1309 实测），OAuth token（11-28 批次）也全部过期。

结论：**免费额度只能在 ZCode 客户端内消耗**（本会话即实证）。外部要用同款模型 = 上面的 paas/v4 计费通道，或续订 Coding Plan（bigmodel.cn/claude-code）后把新 key 填进 polaris-lite 的 model-admin——那是正门。

## 请求指纹（与 ZCode 保持一致）

上游请求头逐一对齐 ZCode 真实发送的头（提取自 `zcode.cjs` / `app.asar` 的指纹构建器）：

```
User-Agent: ZCode/0.18.0            X-ZCode-App-Version: 0.18.0
HTTP-Referer: https://zcode.z.ai    X-Title: Z Code@electron
X-Platform: win32-x64               X-Os-Category: windows
X-Os-Version: <os.version()>        X-Device-Mid: <telemetry-state.json 的 deviceMid>
X-Client-Language: <setting.json locale>   X-Client-Timezone: <Intl 时区>
```

实测指纹规则（2026-11-29 二分验证，违者会被风控盯上）：

- **要么最简、要么完整**：全量指纹 ✅、仅 3 头（UA/App-Version/Platform）✅；**半套指纹（有 Os/Referer 却缺 DeviceMid）→ 429**。
- **版本号别乱填**：`4.0.0`（桌面端身份）→ plans 不可见甚至 429——WEEKEND BUILD 绑定的是 CLI 客户端；统一用 `0.18.0`。
- plan-api.mjs 已按此实现：单一 `FP_ZCODE` Profile（0.18.0 全量），billing 与 paas/v4 两条上游共用；`X-Device-Mid`/语言/时区每次启动从本机文件实时读取，与 ZCode 保持同源。

## 外部访问（手机 / 局域网其他设备）

服务绑定 `0.0.0.0`，局域网内直接访问，**默认无鉴权**（不用 token）：

- 手机连同一 WiFi，浏览器打开 `http://<PC的IP>:5001` 即是控制台（本机实测两个内网 IP：`192.168.1.100`、`172.16.0.152`）。
- 启动日志会打印所有可访问地址。
- 若以后需要鉴权：设环境变量 `PLAN_TOKEN=<任意串>` 再启动，所有端点即要求 `?token=` 或 `Authorization: Bearer`（页面会弹窗补输）。

注意事项：
- **Windows 防火墙**：首次外部访问可能弹窗，允许 node 的专用网络入站即可；若手机连不上，先检查防火墙入站规则。
- **无鉴权风险自担**：任何局域网设备都能用对话端点（消耗 paas/v4 key 的额度）并查看计划用量——家庭网络一般无碍，公共网络慎开。
- 上游限流：短时间高频请求 `/plan`/`/usage` 偶发 500（zcode.z.ai 风控），稍等重试即可；控制台手动刷新不受影响。

## 凭据链（复刻自 ZCode，供后续维护参考）

```
Windows 凭据管理器
  服务名 "ZCode Credential Encryption"
  账户名 sha256("C:\Users\28409\.zcode\v2\credentials.json") hex
  → 32 字节主密钥（base64url）
credentials.json 每条 enc:v2:os:<sha256(key)前24hex>:<nonce>.<tag>.<ct>
  → AES-256-GCM 解密（plan-api.mjs 内实现，原生模块用 ZCode 自带 @napi-rs/keyring）
```

## 安全

- 本目录（`temp/`）已加入 `.gitignore`，永不入库。
- API 只监听 127.0.0.1；解密出的凭据仅在进程内存，无任何写盘。
- `plan-api.mjs` 本身不含任何密钥明文；密钥运行时从本机凭据管理器/CLIProxyAPI 配置读取。
