/**
 * panel-session 的 AI 工具声明（panel_open / panel_update / panel_get）。
 *
 * 「AI 可实时操作面板」的通用工具面：开面板 / 写状态 / 读状态。
 * 面板 UI 由能力插件（如 paint-board）按 rendererType=`panel-session.<kind>` 提供渲染；
 * 本插件提供与具体面板类型无关的会话层操作。AI 每次写状态 → version 递增 →
 * 前端按 panelSessionId 订阅刷新 → 用户实时看到面板变化。
 *
 * artifact 通道约定：callId = `ps-<panelSessionId>`（跨轮幂等、可继承）；
 * rendererType = `panel-session.<kind>`；data 携带 panelSessionId/kind/version，
 * 渲染器据此自行拉取 /api/panel-session/get 并订阅刷新。
 */
export function registerPanelSessionTools(registry) {
  /** artifact 事件统一构造：s = panel session 对象 */
  /** kind → rendererType（panels.json 面板 id）。
   *  已是 `<plugin>.<Component>` 形态（含 '.'）则原样用；纯 kind（如 'pocket-ledger'、
   *  'paint-board'）按'<kind>.<Kind>Panel' 约定补组件名，与各插件 panel 槽
   *  contribution 命名一致（LedgerPanel/PaintBoardPanel/...）。 */
  function panelRendererType(kind) {
    const k = String(kind ?? '').trim();
    if (!k) return k;
    if (k.includes('.')) return k;
    const comp = k.charAt(0).toUpperCase() + k.slice(1) + 'Panel';
    return `${k}.${comp}`;
  }

  function emitArtifact(host, run, s) {
    host.emit(run, 'artifact.created', {
      sessionId: run.sessionId,
      messageId: run.assistantId,
      callId: `ps-${s.sessionId}`,
      // rendererType = `<kind>.<Panel>`（panels.json 面板 id）：chat-lite 的
      // 通用面板兜底（EmbeddedPanel）按它经宿主解析桥渲染真面板——记账/文件/
      // 画板等任意 panel 槽插件零注册即可被 panel_open 内嵌。
      // 兼容旧 kind 直发（如 'paint-board' → 'paint-board.PaintBoardPanel'）。
      rendererType: panelRendererType(s.kind),
      title: s.title ?? s.kind,
      data: { panelSessionId: s.sessionId, kind: s.kind, version: s.version },
    });
  }

  /** 解析目标会话：显式 id → 校验存在；否则取「最近打开的面板会话」（list 按 updatedAt 倒序第一条）。
   *  2026-12-06 实测教训：open_panel 官方通道渲染面板但不创建 PanelSession，而 panel_get/panel_snapshot/
   *  panel_act 都要求 sessionId——AI 很容易拿不到 id。这里兜底：不传 sessionId 时自动定位最近会话。 */
  // GET 语义端点：panel-session 服务端的 get/list 只认 GET，而 callEndpoint 只发
  // POST——必须拼 query 走 GET（2026-12-07 实测修复「刚建的会话 snapshot 查不到」）
  function qs(base, params) {
    const u = new URLSearchParams();
    for (const [k, v] of Object.entries(params || {})) if (v !== undefined && v !== null) u.set(k, String(v));
    const q = u.toString();
    return q ? base + "?" + q : base;
  }
  async function resolveTarget(host, psid, signal, toolName) {
    const id = String(psid ?? '').trim();
    if (id) {
      if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
        const r = await host.callEndpoint(qs('/api/panel-session/get', { sessionId: id }), {}, signal).catch(() => null);
        const s = r?.json?.session ?? null;
        if (!s) return { ok: false, stderr: `[${toolName}] 面板会话不存在：${id}` };
        return { ok: true, session: s };
      }
      // 非 uuid：容忍传面板 id（<kind>.<Component>，如 pocket-ledger.LedgerPanel）或纯 kind，
      // 自动定位该类型最近的面板会话——AI 常把「面板 id」误当「会话 id」传，这里兜住。
      const kind = id.includes('.') ? id.slice(0, id.indexOf('.')) : id;
      const list = await host.callEndpoint(qs('/api/panel-session/list', { limit: 50 }), {}, signal).catch(() => null);
      const items = list?.json?.sessions ?? [];
      const hit = items.find((s) => s.kind === kind);
      if (!hit) {
        return { ok: false, stderr: `[${toolName}] 面板「${kind}」还没有已打开的会话：先用 panel_open 打开，或不传 sessionId 自动取最近会话` };
      }
      return { ok: true, session: hit };
    }
    // 兜底：取最近会话（可按 kind 过滤）
    const list = await host.callEndpoint(qs('/api/panel-session/list', { limit: 20 }), {}, signal).catch(() => null);
    const items = list?.json?.sessions ?? [];
    if (!items.length) return { ok: false, stderr: `[${toolName}] 当前没有已打开的面板会话（先用 panel_open 打开）` };
    return { ok: true, session: items[0] };
  }

  /** ops 结果轮询：前端桥执行完指令后从 /ops/result 取回（callEndpoint 只支持 POST，
   *  GET 查询包成 body 传sessionId/opId，服务端 ops/result 同时接受两种形式） */
  async function pollResult(host, signal, psid, opId, timeoutMs) {
    const deadline = Date.now() + Math.max(1000, Math.min(15000, timeoutMs));
    let last = null;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 500));
      const r = await host.callEndpoint(qs('/api/panel-session/ops/result', { sessionId: psid, opId }), {}, signal).catch(() => null);
      const res = r?.json?.result ?? null;
      if (res) return res;
      last = r?.json ?? null;
    }
    return { ok: false, error: `前端执行超时（${Math.round(timeoutMs / 1000)}s 未回写结果）`, last };
  }

  registry.registerTool({
    name: 'panel_open',
    descriptor: {
      type: 'function',
      function: {
        name: 'panel_open',
        description:
          '打开（或恢复）一个可操作面板会话，并内嵌到 AI 对话中。传 panelSessionId=恢复既有会话（跨会话继承继续操作）；不传=新建。kind 决定面板类型（如 paint-board 画板）。',
        parameters: {
          type: 'object',
          properties: {
            kind: { type: 'string', description: '面板类型，如 paint-board' },
            title: { type: 'string', description: '面板标题（新建时可填）' },
            panelSessionId: { type: 'string', description: '既有面板会话 id（恢复/继承时传）' },
            state: { type: 'object', description: '初始状态（新建时可选）' },
          },
        },
      },
    },
    noApproval: true,
    async invoke({ args, run, host, signal }) {
      const psid = String(args?.panelSessionId ?? '').trim();
      if (psid) {
        // 恢复：读出来直接 artifact 内嵌（不动状态）。
        // 工具运行在服务端（无浏览器 fetch/cookie），一律走 callEndpoint（系统 Bearer）。
        const r = await host.callEndpoint(qs('/api/panel-session/get', { sessionId: psid }), {}, signal).catch(() => null);
        const s = r?.json?.session ?? null;
        if (!s) return { ok: false, stdout: '', stderr: `[panel_open] 面板会话不存在：${psid}` };
        emitArtifact(host, run, s);
        const bytes = JSON.stringify(s.state ?? {}).length;
        return { ok: true, stdout: `[面板会话已恢复] id=${s.sessionId} kind=${s.kind} v${s.version}（${bytes} 字节状态）`, stderr: '', session: s };
      }
      // 新建
      const r = await host.callEndpoint('/api/panel-session/create', {
        kind: args?.kind ?? 'paint-board',
        title: args?.title,
        state: args?.state,
      }, signal);
      const j = r.json ?? {};
      if (!r.ok || j.ok === false) {
        return { ok: false, stdout: '', stderr: `[panel_open] ${j.error ?? `HTTP ${r.status}`}` };
      }
      const s = j.session;
      emitArtifact(host, run, s);
      return { ok: true, stdout: `[面板会话] id=${s.sessionId} kind=${s.kind} v${s.version} title=${s.title}`, stderr: '', session: s };
    },
  });

  registry.registerTool({
    name: 'panel_update',
    descriptor: {
      type: 'function',
      function: {
        name: 'panel_update',
        description:
          '实时操作已打开的面板：写入新的面板状态（全量替换 state）。每次调用面板立即更新（version 递增），用户实时可见。state 结构由面板类型决定（画板=strokes 笔迹数组等）。',
        parameters: {
          type: 'object',
          properties: {
            sessionId: { type: 'string', description: '面板会话 id（panel_open 返回的）' },
            state: { type: 'object', description: '新的面板状态（全量）' },
            title: { type: 'string', description: '可选：改标题' },
            expectedVersion: { type: 'integer', description: '可选：乐观锁，当前版本不匹配时报 409' },
          },
          required: ['state'],
        },
      },
    },
    noApproval: true,
    async invoke({ args, run, host, signal }) {
      const tgt = await resolveTarget(host, args?.sessionId, signal, 'panel_update');
      if (!tgt.ok) return { ok: false, stdout: '', stderr: tgt.stderr };
      const psid = tgt.session.sessionId;
      const body = { sessionId: psid, state: args?.state ?? {} };
      if (args?.title !== undefined) body.title = args.title;
      if (Number.isInteger(args?.expectedVersion)) body.expectedVersion = args.expectedVersion;
      const r = await host.callEndpoint('/api/panel-session/update', body, signal);
      const j = r.json ?? {};
      if (!r.ok || j.ok === false) {
        const conflict = r.status === 409 ? '（版本冲突：面板刚被别处更新，建议先 panel_get 再重试）' : '';
        return { ok: false, stdout: '', stderr: `[panel_update] ${j.error ?? `HTTP ${r.status}`}${conflict}` };
      }
      const s = j.session;
      emitArtifact(host, run, s);
      return { ok: true, stdout: `[面板已更新] id=${s.sessionId} v${s.version}`, stderr: '', session: s };
    },
  });

  registry.registerTool({
    name: 'panel_get',
    descriptor: {
      type: 'function',
      function: {
        name: 'panel_get',
        description: '读取面板会话当前状态（AI 查看面板现状后再决定如何操作）。',
        parameters: {
          type: 'object',
          properties: { sessionId: { type: 'string' } },
          required: [],
        },
      },
    },
    noApproval: true,
    async invoke({ args, host, signal }) {
      const tgt = await resolveTarget(host, args?.sessionId, signal, 'panel_get');
      if (!tgt.ok) return { ok: false, stdout: '', stderr: tgt.stderr };
      const s = tgt.session;
      return { ok: true, stdout: `[面板状态] id=${s.sessionId} kind=${s.kind} v${s.version} state=${JSON.stringify(s.state).slice(0, 2000)}`, stderr: '', session: s };
    },
  });

  /* ---------------------------------------------------- 通用面板操作（snapshot / act） */

  registry.registerTool({
    name: 'panel_snapshot',
    descriptor: {
      type: 'function',
      function: {
        name: 'panel_snapshot',
        description:
          '读取当前已打开面板的可交互元素清单（按钮/输入框/下拉/文本等，含角色、名称、当前值与可执行动作）。操作面板前先 snapshot 摸清元素，再用 panel_act 执行。无浏览器环境的纯状态面板返回 state 摘要。',
        parameters: {
          type: 'object',
          properties: {
            sessionId: { type: 'string', description: '面板会话 id（panel_open 返回的）；不传=最近打开的面板会话' },
          },
          required: [],
        },
      },
    },
    noApproval: true,
    async invoke({ args, host, signal }) {
      const tgt = await resolveTarget(host, args?.sessionId, signal, 'panel_snapshot');
      if (!tgt.ok) return { ok: false, stdout: '', stderr: tgt.stderr };
      const s = tgt.session;
      const psid = s.sessionId;
      // 请求前端桥做 DOM 快照：push 一条 read 指令并等结果（前端 1.2s 轮询领取）
      const pr = await host.callEndpoint('/api/panel-session/ops/push', {
        sessionId: psid, action: 'read', target: { kind: 'snapshot' },
      }, signal).catch(() => null);
      if (!pr?.ok || pr.json?.ok === false) {
        // 桥不可达（会话未在浏览器打开）→ 退回 state 摘要
        return { ok: true, stdout: `[面板 state 摘要] id=${psid} kind=${s.kind} v${s.version}（前端桥未领取快照，可能面板未在页面上渲染）\nstate=${JSON.stringify(s.state).slice(0, 2000)}`, stderr: '', state: s.state };
      }
      const opId = pr.json.op.opId;
      const res = await pollResult(host, signal, psid, opId, 6000);
      if (!res.ok) {
        return { ok: true, stdout: `[面板 state 摘要] id=${psid} kind=${s.kind} v${s.version}（前端桥未及时回快照）\nstate=${JSON.stringify(s.state).slice(0, 2000)}`, stderr: '', state: s.state };
      }
      const snap = res.snapshot ?? null;
      if (!snap) {
        return { ok: true, stdout: `[面板 state 摘要] id=${psid}（快照为空，面板可能已卸载）\nstate=${JSON.stringify(s.state).slice(0, 2000)}`, stderr: '', state: s.state };
      }
      // 快照 → AI 可读文本
      const lines = [];
      lines.push(`[面板快照] id=${psid} kind=${s.kind} title=${s.title} v${s.version}`);
      if (Array.isArray(snap.elements)) {
        for (const el of snap.elements.slice(0, 60)) {
          const bits = [`#${el.ref}`, el.tag ?? ''];
          if (el.role) bits.push(`role=${el.role}`);
          if (el.name) bits.push(`name="${String(el.name).slice(0, 40)}"`);
          if (el.text) bits.push(`text="${String(el.text).slice(0, 40)}"`);
          if (el.value !== undefined && el.value !== '') bits.push(`value="${String(el.value).slice(0, 40)}"`);
          if (el.checked) bits.push('[checked]');
          bits.push(`acts=${(el.actions ?? []).join('|')}`);
          lines.push('  ' + bits.join(' '));
        }
        if (snap.elements.length > 60) lines.push(`  …共 ${snap.elements.length} 个元素（截断）`);
      }
      if (snap.note) lines.push(`  note: ${snap.note}`);
      return { ok: true, stdout: lines.join('\n'), stderr: '', snapshot: snap };
    },
  });

  registry.registerTool({
    name: 'panel_act',
    descriptor: {
      type: 'function',
      function: {
        name: 'panel_act',
        description:
          '对当前已打开面板执行一个通用 UI 操作：click=点击元素；fill=向输入框填入文本；select=选中下拉项；keypress=按键；scroll=滚动。操作前建议先 panel_snapshot 拿到元素 ref。操作后前端桥会回执执行结果（成功/失败/元素未找到）。',
        parameters: {
          type: 'object',
          properties: {
            sessionId: { type: 'string', description: '面板会话 id（panel_open 返回的 uuid）；不传=最近打开的面板会话。注意：这里不是面板 id（pocket-ledger.LedgerPanel），传面板 id 也会自动按类型定位会话' },
            action: { type: 'string', description: 'click | fill | select | keypress | scroll', enum: ['click', 'fill', 'select', 'keypress', 'scroll'] },
            target: {
              type: 'object',
              description: '目标元素定位：{ ref } 优先（panel_snapshot 给的元素 ref）；或 { role, name } 按角色+可访问名匹配；或 { text } 按文本匹配',
              properties: {
                ref: { type: 'string', description: 'panel_snapshot 返回的元素 ref' },
                role: { type: 'string' },
                name: { type: 'string', description: '可访问名（aria-label 或关联 label 文本）' },
                text: { type: 'string', description: '按钮/元素内文本（模糊包含匹配）' },
              },
            },
            label: { type: 'string', description: '目标的人类描述（进审批摘要，如「筛选类型下拉」「11月」）' },
            value: { type: 'string', description: 'fill 的文本 / select 的选项值或文本 / keypress 的键名' },
            timeoutMs: { type: 'integer', description: '等待前端执行回执的超时（默认 6000，上限 15000）' },
          },
          required: ['action'],
        },
      },
    },
    // click/fill/select 是无破坏 UI 操作（页面内合成事件），但可能触发面板内部的数据
    // 变更（如记账面板「记一笔」按钮）。与 browser 工具同档：免强制审批，靠摘要可见 +
    // 会话白名单。删除类按钮的破坏面在面板自身（本就要求登录态才能操作）。
    noApproval: true,
    async invoke({ args, host, signal }) {
      const action = String(args?.action ?? '').trim();
      const tgt = await resolveTarget(host, args?.sessionId, signal, 'panel_act');
      if (!tgt.ok) return { ok: false, stdout: '', stderr: tgt.stderr };
      const psid = tgt.session.sessionId;
      if (!['click', 'fill', 'select', 'keypress', 'scroll'].includes(action)) {
        return { ok: false, stdout: '', stderr: `[panel_act] 不支持的 action：${action}` };
      }
      const target = args?.target && typeof args.target === 'object' ? args.target : {};
      if (!target.ref && !target.role && !target.name && !target.text && action !== 'scroll') {
        return { ok: false, stdout: '', stderr: '[panel_act] 缺少 target（ref/role+name/text 至少给一个）' };
      }
      const pr = await host.callEndpoint('/api/panel-session/ops/push', {
        sessionId: psid,
        action,
        target,
        value: args?.value,
        options: { timeoutMs: Number(args?.timeoutMs ?? 6000) },
      }, signal).catch(() => null);
      if (!pr?.ok || pr.json?.ok === false) {
        const msg = pr?.json?.error ?? `HTTP ${pr?.status ?? '?'}`;
        return { ok: false, stdout: '', stderr: `[panel_act] 指令下发失败：${msg}` };
      }
      const opId = pr.json.op.opId;
      const res = await pollResult(host, signal, psid, opId, Number(args?.timeoutMs ?? 6000));
      if (!res.ok) {
        return { ok: false, stdout: '', stderr: `[panel_act] ${res.error ?? '前端执行失败'}` };
      }
      if (!res.ok && res.error) {
        return { ok: false, stdout: '', stderr: `[panel_act] ${action} 失败：${res.error}` };
      }
      const detail = res.detail ? ` ${String(res.detail).slice(0, 200)}` : '';
      return { ok: true, stdout: `[panel_act] ${action} 成功${detail}`, stderr: '', result: res };
    },
  });
}
