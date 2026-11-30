/**
 * pet-buddy 客户端：动作引擎（2026-11-30 动作系统）。
 *
 * 动作 = { id, name, frames, interval, repeat, trigger }（服务端 kv 动作表，
 * AI 经 pet_action 工具注册/更新）。客户端职责：
 * - 拉取动作表（cap.kv pet-buddy/actions，30s 轮询感知 AI 注册的新动作）
 * - 按脚本驱动 sprite：frames 帧序列 × interval 帧间隔 × repeat 循环
 * - manual 触发源：点击小人；auto 触发源：后续事件广播（行情提醒/对话结束）
 *
 * MVP sprite 帧固定 3 帧（0 垂手 1 举手 2 挥动），frames 引用这些序号；
 * AI 注册引用不存在帧位时引擎夹到最大帧（不崩，静默降级）。
 */

export interface PetAction {
  id: string;
  name: string;
  frames: number[];
  interval: number;
  repeat: number;
  trigger: 'manual' | 'auto';
}

export const DEFAULT_ACTIONS: PetAction[] = [
  { id: 'hi', name: '打招呼', frames: [0, 1, 2, 1], interval: 350, repeat: 3, trigger: 'manual' },
  { id: 'idle-breathe', name: '待机呼吸', frames: [0], interval: 0, repeat: 0, trigger: 'auto' },
];

/** 拉取动作表（失败回退默认） */
/** dispatch 的窄类型视图（与 index.tsx 一致，避免裸 Function 断言） */
type Dispatcher = <T = unknown>(req: Record<string, unknown>) => Promise<{ data?: T }>;

export async function fetchActions(api: unknown): Promise<PetAction[]> {
  const d = (api as { dispatch?: unknown } | null)?.dispatch;
  const dispatch: Dispatcher | null = typeof d === 'function' ? (d as Dispatcher) : null;
  if (!dispatch) return DEFAULT_ACTIONS;
  try {
    const res = await dispatch<{ value?: unknown }>({
      target: 'cap.kv', action: 'get', payload: { namespace: 'pet-buddy', key: 'actions' },
    });
    const v = res?.data?.value;
    if (Array.isArray(v) && v.length) {
      // 只信合法形状的条目（AI 写入面不可全信）
      return v.filter((a) => a && typeof a.id === 'string' && Array.isArray(a.frames) && a.frames.length);
    }
  } catch { /* kv 不可用：默认动作兜底 */ }
  return DEFAULT_ACTIONS;
}

/**
 * 播放一个动作：返回 { frame, done } 状态序列的取消函数。
 * 引擎用 rAF/setTimeout 步进；repeat=0 表示无限（由调用方在合适时机取消）。
 */
export function playAction(
  action: PetAction,
  maxFrame: number,
  onFrame: (frameIdx: number) => void,
): () => void {
  const frames = action.frames.map((f) => Math.min(Math.max(0, f), maxFrame));
  const interval = Math.max(60, action.interval || 350);
  const total = action.repeat > 0 ? action.repeat * frames.length : Infinity;
  let step = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const tick = (): void => {
    if (step >= total) { onFrame(frames[0]); return; } // 播完归位第一帧
    const frameIdx = frames[step % frames.length];
    onFrame(frameIdx);
    step += 1;
    timer = setTimeout(tick, interval);
  };
  tick();
  return () => { if (timer) clearTimeout(timer); };
}
