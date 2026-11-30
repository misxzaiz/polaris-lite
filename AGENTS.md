# polaris-lite 协作须知（AI / agent 必读）

## 环境纪律（最高优先级）

- **开发/调试/冒烟一律用开发环境：`http://127.0.0.1:5000`**（启动：`npm run dev:standalone`，数据目录 `.polaris-lite-dev/`，账号 `root / 1234`）。
- **9825 已于 2026-11-30 正式下线，永不发布、永不重启**（用户决定）：pm2 进程已删、dump 已存、启动文件夹 resurrect 读同一份 dump（重启不复活）。若发现 `polaris-lite-9825` 进程存在=异常拉起，`pm2 delete polaris-lite-9825 && pm2 save`。
- **9826 是唯一发布环境**：代码在独立 clone `D:\space\base\polaris-lite-9826`，**不随本仓库 build 自动更新**；升级一律走 `npm run deploy:9826`（详见 docs/pm2-9826-isolation.md）。对它写入/重启是允许的。
- 判断环境只看端口：5000 = 开发；9826 = 唯一发布实例；9825 = 已停用（出现进程即异常）。
- **发版一律 `npm run release`**（仓库本体执行，9826-only）：自动 commit→push→deploy:9826→三处 commit 一致性终检（git HEAD / 9826 clone / 9826 版本戳）+ 9825 防呆报警。禁止手工拼 deploy/build/restart 组合。先 `npm run release -- --dry` 看状态。详见 docs/release-runbook.md。
- 上游策略（2026-11-22 用户决定）：**默认不限制**——dev/生产均允许任意 http/https 主机（含 localhost、局域网、私网），无需白名单。要恢复旧防线（https-only + 白名单 + 私网拦截）设 `PLITE_UPSTREAM_STRICT=1` 重启对应进程。
- 忘记密码/需要重置：改对应数据目录的 auth-owner.json（scrypt salt+passwordHash，64 字节），或直接删掉它——下次登录即重新注册。当前发布环境（9826）数据目录 `.polaris-lite-pm2/`；开发（5000）：root / 1234。
- 需要造数据/跑迁移/试脚本时，把目标 URL 指到 5000。

## 快速参考

- 测试验证**先定向**（详见技能 dev-testing）：单文件 `npm run test:file -- tests/<f>.mjs`，快子集 `npm run test:fast`（≈20 秒）；全量 `npm test`≈3 分钟只在收尾/发版前跑一次。bash 单条超时上限 300s，勿把多条慢命令拼进一条，超时后换方式不要原样重试
- 前端/插件改完：`npm run typecheck && npm test && npm run build:plugins`
- 启动开发环境：`npm run dev:standalone`（改前端源码后需 `--build` 重建 dist）
- 服务端插件（server 半边）：放 `plugins/<id>/server.mjs` 并在 `plugins/server-registry.mjs` 登记
- 插件数据存储：用 `cap.kv`（kv-store 插件，服务端 sqlite），不要用 localStorage

## 写文件纪律（2026-11-30 定，工具链实证）

- **AI 写/改代码文件一律走 `files_write`**（write 整文件 / edit 精确替换）：bash 手搓转义（heredoc 不带引号、echo 嵌套引号、`${}` 展开）实测必翻车，产生语法损坏文件。
- bash 里确需生成临时文件时：heredoc 必须 `<<'EOF'` 带引号；更稳妥走 base64 落盘或写 `.cjs` 脚本执行后删除。
- `files_write edit` 已做 CRLF/LF 归一化匹配（LF old_string 可匹配 CRLF 文件），但 old_string 仍需与文件内容一致（缩进/措辞），多行匹配优先精确复制。
