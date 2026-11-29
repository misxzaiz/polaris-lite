// 重放 agent-runner 提示词快照补丁（被并行会话 checkout 清掉后重放）
// 原子替换：seedShadow 整函数 + prompt-preview 端点插入。失败即退出不动文件。
const fs = require('fs');
const f = 'plugins/agent-runner/server.mjs';
let s = fs.readFileSync(f, 'utf8');

const START = '  async function seedShadow(run, body, prompt) {';
const start = s.indexOf(START);
const toolModeIdx = s.indexOf('  // 工具模式（读 agent-bash');
const end = toolModeIdx > start ? s.lastIndexOf('\n  // ---', toolModeIdx) : -1; // seedShadow 与下一个函数之间的分隔线
if (start < 0 || end < 0 || end <= start) { console.error('ANCHOR-FAIL', start, end); process.exit(1); }

const NEW_FN = `  /**
   * shadow 播种（对齐前端 agent-loop）：system（含 cwd/工具语义/日期）+ history
   * + skill 附录 + 时间提示 + prompt。skill 附录经 /api/skills/appendix（索引 +
   * AGENTS.md/CLAUDE.md 项目指令），不可用时静默跳过。
   *
   * 提示词分层快照（AI 中枢面板）：每段 push 同时记录 {layer, chars, text}，
   * run 发起时落 kv \`prompt-snapshot.<sessionId>\`，GET /api/agent/prompt-preview
   * 可看到「这轮实际发了什么、每层是谁贡献的」。快照是纯旁路记录，失败不影响编排。
   */
  async function seedShadow(run, body, prompt) {
    const sysParts = [];
    const promptLayers = []; // { layer, chars, text } — 分层快照（纯记录，不进 shadow）
    const seg = (layer, text) => {
      sysParts.push(text);
      promptLayers.push({ layer, chars: text.length, text });
    };
    seg('身份', '你是 polaris-lite 工作台里的 AI 助手，可以使用 bash 工具与 files 工具（浏览/读取文件，只读）。');
    // 日期只到「日」：精确时间由每轮伪 user 消息刷新（见下方 timeNote），system 段
    // 一天内保持稳定，避免每次 run 都打断上游 prompt 缓存前缀（时间字符串每秒都不同）。
    seg('日期', \`当前日期：\${new Date().toLocaleDateString('zh-CN')}（宿主本地时区；精确时间见每轮提示）。\`);
    // 实例身份：同一台机器上跑着 5000/9825/9826 三个实例，数据目录各不相同。
    // 不写明的话 AI 只能靠端口猜测自己在哪里，容易把写入/查询指向别的实例。
    const instPort = String(process.env.PORT ?? '').trim();
    if (instPort) {
      const instRole = instPort === '5000' ? '开发' : instPort === '9825' ? '生产' : instPort === '9826' ? '钉住分析实例' : '未登记';
      seg('实例', \`当前实例：http://127.0.0.1:\${instPort}（\${instRole}），数据目录 \${dataDir}。\`);
    }
    if (run.device && run.device !== '编排服务端') seg('设备', \`用户当前从「\${run.device}」设备发起对话（手机端回复可更简短）。\`);
    if (run.wsHint) seg('工作区', \`bash 的 cwd 固定为：\${run.wsHint}。\`);
    if (run.wsFallbackNote) seg('工作区', run.wsFallbackNote);
    // 工具纪律按「宿主独占性」拆段：agent 型引擎（如 CodeBuddy CLI）自带
    // bash/文件读写，其 systemHint 会禁用宿主 bash/files/files_write——同屏保留
    // 宿主 bash/files 纪律会自相矛盾，所以这两段按引擎是否 agent 型条件拼装。
    seg('纪律-通用', '需要读写文件、跑脚本、查状态时优先用工具，不要凭空编造输出；命令要一次做完一件事；输出很长时先自己截取关键部分再回答。');
    const isAgentEngine = run.engine?.kind === 'agent';
    if (!isAgentEngine) {
      seg('纪律-bash/files',
        'bash 的读写只能发生在 cwd 内；需要浏览或读取 cwd 之外的文件时，用 files 工具的 roots/list/read（只读）。' +
        'files_write 工具可写/编辑工作区文件（write/edit/patch 三个动作）。');
    }
    seg('纪律-交互', 'interactive 工具可向用户发起结构化提问/表单/确认（question/form/confirm）；' +
      '当任务缺少用户的必要信息或需要用户拍板时，优先用 interactive 直接问，不要自行猜测用户偏好。');
    seg('纪律-面板/网页', 'render 工具可生成自包含 HTML 交互面板（小游戏/原型/图表/教具），在对话卡片与「预览」面板中运行；' +
      'HTML 必须自包含：内联 CSS/JS、不引 CDN、不 fetch、模型与贴图用 base64；改动旧面板传 basePreviewId。');
    seg('纪律-浏览器', 'browser 工具可驱动系统 Chrome 搜索/阅读/操作网页（search 搜索、read 读正文、click/fill 交互、screenshot 截图）；' +
      '本会话的操作自动路由到本会话绑定的标签，不会影响其他会话打开的网页；优先用结构化动作而非 evaluate。' +
      (run.readonlyHint ?? ''));
    if (!isAgentEngine) {
      seg('纪律-files路径', ' 用 files 工具读文件时：path 传相对工作区根的相对路径；要读其它项目目录（如仓库根）的文件，先调 roots 拿到对应根的 id，再用该 rootId+相对路径，不要把绝对路径当 path 传。');
    }
    // agent 型引擎（自带工具循环）的提示追加段由引擎适配器声明，runner 零引擎知识
    if (run.engine?.systemHint) seg('引擎提示', \` \${run.engine.systemHint}\`);
    // 用户自定义系统提示词（system-prompt 插件提供，经 service 表按 sessionId 取）：
    // 追加而非替换——内置段（实例身份/工具语义/环境纪律）必须保留在前，否则
    // 换工作区/多实例时 AI 失去环境感知。service 不存在（插件未装）时静默跳过。
    try {
      const spService = registry?.getService?.('system-prompt');
      const sp = spService?.get?.(run.sessionId);
      if (typeof sp === 'string' && sp.trim()) {
        seg('自定义指令', \`\\n\\n以下是用户为本会话设定的自定义指令（优先级最高：与内置纪律冲突时以环境纪律为准，与其余默认行为冲突时以本段为准）：\\n\${sp.trim()}\`);
      }
    } catch { /* 提示词服务不可用：无注入继续 */ }
    // 长期记忆（long-memory 插件提供，经 service 表取全局注入段）：
    // 排在自定义指令之后（顺序：内置纪律 → 用户指令 → 记忆段）。开关关闭/无记忆
    // 时 service 返回 null，静默跳过——插件未装/禁用均无感知，与 system-prompt 同款。
    // prompt 作 hint 传入（v2.1 auto-recall）：插件按本轮消息关键词扫描相关条目附注入。
    try {
      const lmService = registry?.getService?.('long-memory');
      const lm = lmService?.get?.(prompt);
      if (typeof lm === 'string' && lm.trim()) {
        seg('长期记忆', \`\\n\\n\${lm.trim()}\`);
      }
    } catch { /* 记忆服务不可用：无注入继续 */ }
    const shadow = [{ role: 'system', content: sysParts.join('') }];
    // 多轮会话 shadow 延续：同会话上一 run 的 shadow 仍在（服务端常驻），优先续用——
    // 它包含完整工具调用过程（前端 history 只有可见文本，工具结果会丢）。
    // system prompt 每轮重建（日期/工作区可能变化），history 段从旧 shadow 尾部续。
    const prev = sessionShadows.get(run.sessionId);
    if (prev && Array.isArray(body.history) && body.history.length > 0) {
      // 以最后一条 user 消息为界：旧 shadow 中该消息之前的部分与前端可见历史对齐，
      // 直接整段续用（含 tool_calls/tool 结果），之后追加本条 prompt。
      shadow.push(...prev.slice(1));
    } else if (Array.isArray(body.history)) {
      for (const m of body.history) {
        shadow.push({ role: m.role, content: m.content });
      }
    }
    // skill 附录（技能索引 + 项目指令 AGENTS.md/CLAUDE.md）
    try {
      const r = await fsGet('/api/skills/appendix', run.controller.signal);
      const text = String(r.json?.text ?? '');
      if (text) {
        shadow[0].content += '\\n\\n' + text;
        seg('技能附录', \`\\n\\n\${text}\`);
      }
    } catch { /* 附录不可用：无附录继续 */ }
    if (prompt) {
      const timeNote = \`（系统提示：当前日期时间 \${new Date().toLocaleString('zh-CN', { hour12: false })}，宿主本地时区。）\`;
      shadow.push({ role: 'user', content: timeNote });
      shadow.push({ role: 'user', content: prompt });
      run.timeNote = timeNote; // 快照用（system 段只留日期，精确时间在这条伪 user 里）
    }
    run.shadow = shadow;
    run.userPrompt = String(prompt ?? ''); // 留给会话结束反思（long-memory service.reflect）
    // 提示词分层快照（纯旁路，失败不影响编排）：system 全文 + 每层来源 + 工具表 + 参数
    try {
      const snap = {
        sessionId: run.sessionId,
        runId: run.id,
        capturedAt: Date.now(),
        engineId: run.engineId ?? '',
        engineKind: run.engine?.kind ?? 'real',
        model: run.model ?? '',
        ctxWindow: resolveCtxWindow(run),
        device: run.device ?? '',
        workspace: run.wsHint ?? '',
        guardrail: { ...run.guardrail },
        systemChars: shadow[0].content.length,
        layers: promptLayers,
        tools: (run.toolDefs ?? []).map((t) => ({
          name: t?.function?.name ?? '',
          chars: String(t?.function?.description ?? '').length,
          description: String(t?.function?.description ?? '').slice(0, 600),
        })),
        toolCount: (run.toolDefs ?? []).length,
        hasAttachments: Array.isArray(body?.attachments) && body.attachments.length > 0,
        timeNote: run.timeNote ?? '',
      };
      run.promptSnapshot = snap;
      writeKvSync('agent-runner', \`prompt-snapshot.\${run.sessionId}\`, snap);
    } catch { /* 快照失败不影响编排 */ }
    // 留档供下一 run 延续（同会话 shadow 跨 run 不断档）；LRU 上限防常驻泄漏
    sessionShadows.delete(run.sessionId);
    sessionShadows.set(run.sessionId, shadow);
    while (sessionShadows.size > MAX_SESSION_SHADOWS) {
      const oldest = sessionShadows.keys().next().value;
      if (oldest === undefined) break;
      sessionShadows.delete(oldest);
    }
  }
`;

s = s.slice(0, start) + NEW_FN + s.slice(end);

// 2. prompt-preview 端点（插在 guardrail POST 之前）
const EP_ANCHOR = '    // ---- POST /api/agent/guardrail：保存循环护栏配置（kv 持久化；新 run 生效） ----';
if (!s.includes(EP_ANCHOR)) { console.error('EP-ANCHOR-FAIL'); process.exit(1); }
if (s.includes("pathname === '/api/agent/prompt-preview'")) { console.error('EP-ALREADY-PRESENT'); process.exit(1); }
const EP = `    // ---- GET /api/agent/prompt-preview?sessionId=：最近一次 run 的提示词分层快照 ----
    //    AI 中枢面板消费：看「这轮实际发了什么」——system 分层全文 + 工具表 + 参数。
    //    快照由 seedShadow 落 kv（每会话一份，最新 run 覆盖写）。
    if (pathname === '/api/agent/prompt-preview' && req.method === 'GET') {
      const qSessionId = new URL(req.url, 'http://localhost').searchParams.get('sessionId') ?? '';
      if (!qSessionId || !/^[A-Za-z0-9_-]{1,64}$/.test(qSessionId)) {
        return send(res, 400, { error: 'sessionId required (^[A-Za-z0-9_-]{1,64}$)', code: 'BAD_REQUEST' });
      }
      if (!kvService()) return send(res, 503, { error: 'kv-store 未注册，快照不可用', code: 'KV_UNAVAILABLE' });
      const snap = readKvSync('agent-runner', \`prompt-snapshot.\${qSessionId}\`);
      if (!snap) return send(res, 404, { error: 'no snapshot yet — send a message in that session first', code: 'NO_SNAPSHOT' });
      return send(res, 200, { ok: true, snapshot: snap });
    }

`;
s = s.replace(EP_ANCHOR, EP + EP_ANCHOR);
fs.writeFileSync(f, s);
console.log('PATCHED. markers:', ['promptLayers', "seg('身份'", 'prompt-preview', '当前日期时间'].map((m) => `${m}=${(s.match(new RegExp(m.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g')) || []).length}`).join(' '));
