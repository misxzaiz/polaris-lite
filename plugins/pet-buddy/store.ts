/**
 * pet-buddy 共享配置（形象大小 / 随机游走 / 显隐）：cap.kv 单一事实源 + 进程内订阅。
 *
 * 面板（PetSettingsPanel）与 overlay 桌宠（PetBuddy）是两个独立 React 树，
 * 但同处一个页面、共用同一份 SlotHostApi。配置读写统一走本模块：
 * - 落盘：cap.kv namespace=pet-buddy key=config（跨设备同步）
 * - 内存订阅：面板改完立即通知桌宠重渲染（不等 30s 轮询）
 *
 * 注意 agent-bash 教训：api 必须在 setup 里注入（setPetApi），否则 dispatch 链
 * 被构建器判死代码消除，读写静默失效。
 */

import type { SlotHostApi } from '@sdk';

/** 记忆模式：shared=共用主对话全局记忆库 / private=该桌宠独享 / off=隔离不记 */
export type MemoryMode = 'shared' | 'private' | 'off';

export interface PetConfig {
  /** 形象尺寸（px，48~200，默认 96；窄屏形态按 0.6 缩放） */
  size: number;
  /** 随机游走开关（默认开） */
  walk: boolean;
  /** 是否显示桌宠（默认开） */
  shown: boolean;
  /** 对话结束后自动播动作（默认开；无 auto 动作时回退 hi） */
  autoReact: boolean;
  /** 当前形象 id（见夏 jianxia / 见晚 jianwan；切换=换会话+角色卡，为多桌宠留地基） */
  petId: string;
  /** 记忆模式（默认 private=独享） */
  memoryMode: MemoryMode;
  /** 角色卡/人设提示词（写进 system-prompt 会话段；空则用插件内置默认） */
  persona: string;
  /** 会话级模型 id（空=跟随全局默认；对话桥 ensure 会话后由面板设置） */
  modelId: string;
}

export const DEFAULT_CONFIG: PetConfig = {
  size: 96,
  walk: true,
  shown: true,
  autoReact: true,
  petId: 'jianxia',
  memoryMode: 'private',
  persona: '',
  modelId: '',
};

/** 记忆模式 → runner memoryScope（''=全局库 / pet.<id>=独享 / __off__=隔离） */
export function memoryScopeOf(mode: MemoryMode, petId: string): string {
  if (mode === 'shared') return '';
  if (mode === 'off') return '__off__';
  return `pet.${petId}`;
}

const KV_NS = 'pet-buddy';
const KV_KEY_CONFIG = 'config';

/** 窄屏悬浮形态尺寸系数（避免大图挡住手机输入区） */
export const NARROW_SCALE = 0.6;

/** 宿主 api 引用（setup 注入） */
const apiRef: { current: SlotHostApi | null } = { current: null };
export function setPetApi(api: SlotHostApi | null): void {
  apiRef.current = api;
}
/** 面板只读动作表时取 api（setup 注入后可用） */
export function getPetApi(): SlotHostApi | null {
  return apiRef.current;
}

/** dispatch 的窄类型视图（与 index/actions 一致，避免裸 Function 断言） */
type Dispatcher = <T = unknown>(req: Record<string, unknown>) => Promise<{ data?: T }>;
function dispatcher(): Dispatcher | null {
  const d = (apiRef.current as unknown as { dispatch?: unknown } | null)?.dispatch;
  return typeof d === 'function' ? (d as Dispatcher) : null;
}

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

function sanitize(v: unknown): PetConfig | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Partial<PetConfig>;
  return {
    size: typeof o.size === 'number' && Number.isFinite(o.size)
      ? clamp(Math.round(o.size), 48, 200) : DEFAULT_CONFIG.size,
    walk: typeof o.walk === 'boolean' ? o.walk : DEFAULT_CONFIG.walk,
    shown: typeof o.shown === 'boolean' ? o.shown : DEFAULT_CONFIG.shown,
    autoReact: typeof o.autoReact === 'boolean' ? o.autoReact : DEFAULT_CONFIG.autoReact,
    petId: typeof o.petId === 'string' && o.petId.trim() ? o.petId.trim().slice(0, 40) : DEFAULT_CONFIG.petId,
    memoryMode: o.memoryMode === 'shared' || o.memoryMode === 'off' ? o.memoryMode : DEFAULT_CONFIG.memoryMode,
    persona: typeof o.persona === 'string' ? o.persona.slice(0, 4000) : DEFAULT_CONFIG.persona,
    modelId: typeof o.modelId === 'string' ? o.modelId.slice(0, 120) : DEFAULT_CONFIG.modelId,
  };
}

/** 读配置（失败回退默认） */
export async function loadConfig(): Promise<PetConfig> {
  const dispatch = dispatcher();
  if (!dispatch) return { ...DEFAULT_CONFIG };
  try {
    const res = await dispatch<{ value?: unknown }>({
      target: 'cap.kv', action: 'get', payload: { namespace: KV_NS, key: KV_KEY_CONFIG },
    });
    const v = sanitize(res?.data?.value);
    if (v) return v;
  } catch { /* kv 不可用：默认兜底 */ }
  return { ...DEFAULT_CONFIG };
}

/** 写配置（cap.kv 落盘 + 进程内广播，面板改完桌宠即时生效） */
export async function saveConfig(cfg: PetConfig): Promise<void> {
  const next = sanitize(cfg) ?? { ...DEFAULT_CONFIG };
  const dispatch = dispatcher();
  if (dispatch) {
    try {
      await dispatch({
        target: 'cap.kv', action: 'set',
        payload: { namespace: KV_NS, key: KV_KEY_CONFIG, value: next },
      });
    } catch { /* 后台保存失败静默 */ }
  }
  emit(next);
}

/* ---------------- 进程内订阅（同页面板 ↔ 桌宠即时同步） ---------------- */
type Listener = (cfg: PetConfig) => void;
const listeners = new Set<Listener>();

export function subscribeConfig(fn: Listener): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

function emit(cfg: PetConfig): void {
  listeners.forEach((fn) => fn(cfg));
}

/* ---------------- 归位（面板 → 桌宠一次性命令，不持久化） ---------------- */
type PosListener = () => void;
const posListeners = new Set<PosListener>();
export function subscribeReset(fn: PosListener): () => void {
  posListeners.add(fn);
  return () => { posListeners.delete(fn); };
}
export function resetPosition(): void {
  posListeners.forEach((fn) => fn());
}
