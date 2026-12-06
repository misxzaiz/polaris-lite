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
  function emitArtifact(host, run, s) {
    host.emit(run, 'artifact.created', {
      sessionId: run.sessionId,
      messageId: run.assistantId,
      callId: `ps-${s.sessionId}`,
      rendererType: `panel-session.${s.kind}`,
      title: s.title ?? s.kind,
      data: { panelSessionId: s.sessionId, kind: s.kind, version: s.version },
    });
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
        const r = await host.callEndpoint('/api/panel-session/get', { sessionId: psid }, signal).catch(() => null);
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
          required: ['sessionId', 'state'],
        },
      },
    },
    noApproval: true,
    async invoke({ args, run, host, signal }) {
      const psid = String(args?.sessionId ?? '').trim();
      if (!psid) return { ok: false, stdout: '', stderr: '[panel_update] 缺少 sessionId' };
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
          required: ['sessionId'],
        },
      },
    },
    noApproval: true,
    async invoke({ args, host, signal }) {
      const psid = String(args?.sessionId ?? '').trim();
      if (!psid) return { ok: false, stdout: '', stderr: '[panel_get] 缺少 sessionId' };
      const r = await host.callEndpoint('/api/panel-session/get', { sessionId: psid }, signal).catch(() => null);
      const s = r?.json?.session ?? null;
      if (!s) return { ok: false, stdout: '', stderr: `[panel_get] 面板会话不存在：${psid}` };
      return { ok: true, stdout: `[面板状态] id=${s.sessionId} kind=${s.kind} v${s.version} state=${JSON.stringify(s.state).slice(0, 2000)}`, stderr: '', session: s };
    },
  });
}
