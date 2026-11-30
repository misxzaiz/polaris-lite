/**
 * pet-buddy 服务端半边：动作系统（2026-11-30 需求补充）。
 *
 * 动作 = 声明式脚本：{ id, name, frames, interval, repeat, trigger }
 * - frames: 帧索引序列（对 sprite 帧序号的编排，如 [1,2,1] 挥手往返）
 * - interval: 帧间隔 ms；repeat: 循环次数（0=无限，直到动画事件清掉）
 * - trigger: 'manual'（点击/AI 调用触发）| 'auto'（事件广播自动触发）
 *
 * 动作表存 kv（namespace pet-buddy，key=actions），跨设备同步。
 * AI 注册走 MCP 工具 pet_action：生成新 sprite 帧后注册成可用动作，
 * 或定义场景触发（如行情提醒时自动播放庆祝/安慰动作）。
 * 客户端经 /api/kv/get 拉取动作表（namespace pet-buddy，key=actions），MVP 用短轮询感知变更。
 */

export function createServerPart(options = {}) {
  const registry = options.registry;
  const logger = options.logger;
  const log = (...a) => logger?.info?.('[pet-buddy]', ...a);
  const kv = () => registry?.getService?.('kv-store') ?? null;

  const DEFAULT_ACTIONS = [
    { id: 'hi', name: '打招呼', frames: [0, 1, 2, 1], interval: 350, repeat: 3, trigger: 'manual' },
    { id: 'idle-breathe', name: '待机呼吸', frames: [0], interval: 0, repeat: 0, trigger: 'auto' },
  ];

  function listActions() {
    const s = kv();
    if (!s) return Promise.resolve(DEFAULT_ACTIONS);
    const r = s.get('pet-buddy', 'actions');
    return Promise.resolve(Array.isArray(r) ? r : DEFAULT_ACTIONS);
  }

  function saveActions(list) {
    const s = kv();
    if (!s) return Promise.reject(new Error('kv-store 未装配'));
    try {
      s.set('pet-buddy', 'actions', list);
      return Promise.resolve();
    } catch (e) {
      return Promise.reject(e);
    }
  }

  function execToolAction(args) {
    const action = String(args?.action ?? '');
    if (action === 'list') {
      return listActions().then((actions) => ({ ok: true, actions }));
    }
    if (action === 'register') {
      const { id, name, frames, interval, repeat, trigger } = args ?? {};
      if (!id || !/^[a-z0-9-]{1,32}$/.test(String(id))) {
        return Promise.resolve({ ok: false, error: 'id 必须为 1-32 位小写字母/数字/连字符' });
      }
      if (!Array.isArray(frames) || !frames.length || frames.some((f) => !Number.isInteger(f) || f < 0 || f > 31)) {
        return Promise.resolve({ ok: false, error: 'frames 必须是非空帧索引数组（0-31）' });
      }
      return listActions().then((list) => {
        const act = {
          id: String(id),
          name: String(name ?? id),
          frames,
          interval: Math.max(60, Math.min(2000, Number(interval) || 350)),
          repeat: Math.max(0, Math.min(99, Number(repeat) || 0)),
          trigger: trigger === 'auto' ? 'auto' : 'manual',
        };
        const idx = list.findIndex((a) => a.id === act.id);
        if (idx >= 0) list[idx] = act; else list.push(act);
        return saveActions(list).then(() => {
          log('action registered', act.id);
          return { ok: true, action: act, total: list.length };
        });
      });
    }
    if (action === 'remove') {
      const id = String(args?.id ?? '');
      return listActions().then((list) => {
        const next = list.filter((a) => a.id !== id);
        if (next.length === list.length) return { ok: false, error: `动作不存在: ${id}` };
        return saveActions(next).then(() => ({ ok: true, removed: id }));
      });
    }
    return Promise.resolve({ ok: false, error: `未知 action: ${action}` });
  }

  // AI 工具：pet_action（list / register / remove）
  if (registry?.registerTool && !registry.getService?.('__pet_buddy_tool__')) {
    registry.registerService('__pet_buddy_tool__', Object.freeze({ registered: true })); // 幂等标记（registerService 要求实现为对象）
    registry.registerTool({
      name: 'pet_action',
      noApproval: true,
      descriptor: {
        type: 'function',
        function: {
          name: 'pet_action',
          description: '管理全局桌宠的动作脚本（见夏/见晚等形象的动作编排）。action：list=列出全部动作；register=注册/更新动作（同 id 覆盖，便于调参）；remove=删除动作。register 参数：id（唯一标识，小写字母数字连字符）、name（中文名）、frames（帧索引序列，如 [0,1,2,1]）、interval（帧间隔 ms，默认 350）、repeat（循环次数，0=无限）、trigger（manual=点击/AI触发 / auto=场景自动触发）。典型场景：AI 生成新 sprite 帧后注册成动作；行情提醒/对话结束时让桌宠做庆祝/打招呼等自动动作。',
          parameters: {
            type: 'object',
            properties: {
              action: { type: 'string', enum: ['list', 'register', 'remove'] },
              id: { type: 'string', description: '动作 id（register/remove 用）' },
              name: { type: 'string', description: '动作中文名（register 用）' },
              frames: { type: 'array', items: { type: 'number' }, description: '帧索引序列（register 用）' },
              interval: { type: 'number', description: '帧间隔 ms（register 用，默认 350）' },
              repeat: { type: 'number', description: '循环次数，0=无限（register 用，默认 1）' },
              trigger: { type: 'string', enum: ['manual', 'auto'], description: '触发方式（register 用，默认 manual）' },
            },
            required: ['action'],
          },
        },
      },
      invoke: async ({ args }) => {
        const r = await execToolAction(args ?? {});
        return { ok: !!r.ok, stdout: JSON.stringify(r).slice(0, 4 * 1024), stderr: r.ok ? '' : (r.error ?? '执行失败') };
      },
    });
  }

  return function petBuddyServer(req, res, next) {
    // MVP 无自有 HTTP 路由：动作表走 kv 通用端点（/api/kv/*），客户端拉取 pet-buddy/actions。
    // 后续需要广播触发（低延迟）时再加 /api/pet-buddy/* SSE。
    return next?.();
  };
}
