/**
 * pet-buddy 配置（多实例 / 世界场景 / 躲猫猫得分）：cap.kv 单一事实源 + 进程内订阅。
 *
 * v3（2026-11-30 重构）：尺寸口径统一为 scale 倍率。
 * 旧版四条写入路径（面板滑块 / 数字框 / 双指缩放 / 菜单加减）各自存绝对像素，
 * 与源图尺寸、窄屏系数互相打架。现在只存 scale，实际像素由渲染层一次算出：
 *   size = BASE_SIZE × scale × (窄屏 ? NARROW_SCALE : 1)
 * v2 的 size(px) 在 sanitize 里自动折算为 scale（size / BASE_SIZE），老用户设置不丢。
 *
 * 形象资产（形象名 / 动画 / 帧）不在这里：那是 assets.ts（服务端 manifest），
 * 本模块只持「某个形象实例怎么显示、怎么用记忆」。
 *
 * 注意 agent-bash 教训：api 必须在 setup 里注入（setPetApi），否则 dispatch 链
 * 被构建器判死代码消除，读写静默失效。
 */

import type { SlotHostApi } from '@sdk';

/** 记忆模式：shared=共用主对话全局记忆库 / private=该桌宠独享 / off=隔离不记 */
export type MemoryMode = 'shared' | 'private' | 'off';
/** 层次：front=浮在内容最上层 / behind=藏到内容后面（视觉半掩） */
export type PetLayer = 'front' | 'behind';
/** 世界场景：desk=桌面（散落在应用各处）/ room=她俩的房间 / seaside=海边 */
export type WorldId = 'desk' | 'room' | 'seaside';

/** 基准像素：scale=1 时桌宠高度（CSS px；窄屏再乘 NARROW_SCALE） */
export const BASE_SIZE = 96;
/** 窄屏悬浮形态尺寸系数（避免大图挡住手机输入区） */
export const NARROW_SCALE = 0.6;
/** scale 合法区间 */
export const SCALE_MIN = 0.4;
export const SCALE_MAX = 4;

/** 一个桌宠实例（一个形象 = 一条会话 + 一套设置 + 一个可拖动坐标） */
export interface PetInstance {
  /** 形象资产 id（也是会话 petId 与记忆分片名） */
  id: string;
  /** 是否同屏显示 */
  shown: boolean;
  /** 归一化坐标（0~1，相对视口；窄屏/桌面共用） */
  x: number;
  y: number;
  /** 尺寸倍率（BASE_SIZE × scale；窄屏再乘 NARROW_SCALE） */
  scale: number;
  /** 该实例是否随机游走 */
  walk: boolean;
  /** 层次 */
  layer: PetLayer;
  /** 角色卡/人设提示词（写进 system-prompt 会话段；空则用插件内置默认） */
  persona: string;
  /** 记忆模式（默认 private=独享） */
  memoryMode: MemoryMode;
  /** 会话级模型 id（''=跟随全局默认） */
  modelId: string;
  /** 对话工作区 root id（''=跟随全局默认） */
  workspaceId: string;
}

export interface PetConfig {
  /** 配置版本（用于迁移判定） */
  version: number;
  /** 桌宠实例列表（同屏多形象；默认见夏 + 见晚） */
  instances: PetInstance[];
  /** 对话结束后自动播动作（全局开关） */
  autoReact: boolean;
  /** 当前世界场景 */
  world: WorldId;
  /** 躲猫猫累计找到次数 */
  foundScore: number;
}

export const CONFIG_VERSION = 3;

/** 出厂双子的 fallback id（资产库拉取失败时仍能列出） */
export const PET_IDS = ['jianxia', 'jianxia-kid', 'jianwan'] as const;

/** 运行时形象名映射（由 characters 拉到后注入；未注入时兜底内置双子名） */
const charNameMap = new Map<string, string>();
export function setCharacterNames(chars: { id: string; name: string }[]): void {
  charNameMap.clear();
  for (const c of chars ?? []) if (c?.id && c?.name) charNameMap.set(c.id, c.name);
}

export function petNameOf(id: string): string {
  const n = charNameMap.get(id);
  if (n) return n;
  if (id === 'jianwan') return '见晚';
  if (id === 'jianxia') return '见夏';
  if (id === 'jianxia-kid') return '见夏·小孩';
  return id;
}

/** 默认实例（新建用户：姐妹同屏，左右分开，互不遮挡） */
function defaultInstances(): PetInstance[] {
  return [
    {
      id: 'jianxia', shown: true, x: 0.82, y: 0.42, scale: 1, walk: true, layer: 'front',
      persona: '', memoryMode: 'private', modelId: '', workspaceId: '',
    },
    {
      id: 'jianxia-kid', shown: true, x: 0.5, y: 0.5, scale: 0.8, walk: true, layer: 'front',
      persona: '', memoryMode: 'private', modelId: '', workspaceId: '',
    },
    {
      id: 'jianwan', shown: true, x: 0.64, y: 0.66, scale: 0.96, walk: true, layer: 'front',
      persona: '', memoryMode: 'private', modelId: '', workspaceId: '',
    },
  ];
}

export function createDefaultConfig(): PetConfig {
  return { version: CONFIG_VERSION, instances: defaultInstances(), autoReact: true, world: 'desk', foundScore: 0 };
}

/** 兼容旧引用（只读快照；写入请用 createDefaultConfig 生成新对象） */
export const DEFAULT_CONFIG: PetConfig = createDefaultConfig();

/** 记忆模式 → runner memoryScope（''=全局库 / pet.<id>=独享 / __off__=隔离） */
export function memoryScopeOf(mode: MemoryMode, petId: string): string {
  if (mode === 'shared') return '';
  if (mode === 'off') return '__off__';
  return `pet.${petId}`;
}

/** 宿主 api 引用（setup 注入） */
const apiRef: { current: SlotHostApi | null } = { current: null };
export function setPetApi(api: SlotHostApi | null): void {
  apiRef.current = api;
}
export function getPetApi(): SlotHostApi | null {
  return apiRef.current;
}

const KV_NS = 'pet-buddy';
const KV_KEY_CONFIG = 'config';
const KV_KEY_POSITIONS = 'positions';

/** dispatch 的窄类型视图（与 index/assets 一致，避免裸 Function 断言） */
type Dispatcher = <T = unknown>(req: Record<string, unknown>) => Promise<{ data?: T }>;
function dispatcher(): Dispatcher | null {
  const d = (apiRef.current as unknown as { dispatch?: unknown } | null)?.dispatch;
  return typeof d === 'function' ? (d as Dispatcher) : null;
}

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

function num(v: unknown, dflt: number, lo: number, hi: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? clamp(v, lo, hi) : dflt;
}
function str(v: unknown, max: number, dflt = ''): string {
  return typeof v === 'string' ? v.slice(0, max) : dflt;
}

function sanitizeInstance(raw: unknown, fallbackId: string): PetInstance | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Partial<PetInstance> & Record<string, unknown>;
  const id = typeof o.id === 'string' && o.id.trim() ? o.id.trim().slice(0, 40) : fallbackId;
  // v2 存的是绝对像素 size：折算成倍率（BASE_SIZE 为基准），v3 起只认 scale
  const rawScale = o.scale !== undefined
    ? num(o.scale, 1, SCALE_MIN, SCALE_MAX)
    : num(o.size, BASE_SIZE, 48, 3000) / BASE_SIZE;
  return {
    id,
    shown: typeof o.shown === 'boolean' ? o.shown : true,
    x: num(o.x, 0.75, 0.05, 0.95),
    y: num(o.y, 0.5, 0.08, 0.92),
    scale: Math.round(clamp(rawScale, SCALE_MIN, SCALE_MAX) * 100) / 100,
    walk: typeof o.walk === 'boolean' ? o.walk : true,
    layer: o.layer === 'behind' ? 'behind' : 'front',
    persona: str(o.persona, 4000),
    memoryMode: o.memoryMode === 'shared' || o.memoryMode === 'off' ? o.memoryMode : 'private',
    modelId: str(o.modelId, 120),
    workspaceId: str(o.workspaceId, 120),
  };
}

/** 迁移 v1（单实例 petId/...）→ instances：老用户设置不丢，另一个形象默认不显示 */
function migrateLegacy(o: Partial<PetConfig> & Record<string, unknown>): PetInstance[] {
  const legacy = sanitizeInstance({
    id: o.petId, shown: o.shown, size: o.size, scale: o.scale, walk: o.walk,
    persona: o.persona, memoryMode: o.memoryMode, modelId: o.modelId, workspaceId: o.workspaceId,
  }, 'jianxia');
  const out = defaultInstances().map((d) => ({ ...d, shown: false }));
  if (legacy) {
    const idx = out.findIndex((d) => d.id === legacy.id);
    if (idx >= 0) out[idx] = legacy;
    else out.push(legacy);
  }
  return out;
}

function sanitize(v: unknown): PetConfig | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Partial<PetConfig> & Record<string, unknown>;

  let instances: PetInstance[];
  if (Array.isArray(o.instances) && o.instances.length) {
    const parsed = o.instances
      .map((it) => sanitizeInstance(it, 'jianxia'))
      .filter((it): it is PetInstance => it !== null);
    // 去重（同 id 只留第一条）+ 上限 8 个（防御异常配置撑爆渲染）
    const seen = new Set<string>();
    instances = parsed.filter((it) => (seen.has(it.id) ? false : (seen.add(it.id), true))).slice(0, 8);
  } else {
    instances = migrateLegacy(o);
  }
  // 已知形象缺项补齐（面板可开启），保证面板永远能列出双子。
  // jianxia-kid（小孩版）默认显示：用户要「大人/小孩」同时可见做区分。
  for (const id of PET_IDS) {
    if (!instances.some((it) => it.id === id)) {
      const d = defaultInstances().find((x) => x.id === id)!;
      instances.push({ ...d, shown: id === 'jianxia-kid' });
    }
  }
  if (!instances.length) instances = defaultInstances();

  return {
    version: CONFIG_VERSION,
    instances,
    autoReact: typeof o.autoReact === 'boolean' ? o.autoReact : true,
    world: o.world === 'room' || o.world === 'seaside' ? o.world : 'desk',
    foundScore: Math.round(num(o.foundScore, 0, 0, 999999)),
  };
}

/** 深拷贝一份配置（避免实例数组被多处共享引用） */
export function cloneConfig(cfg: PetConfig): PetConfig {
  return { ...cfg, instances: cfg.instances.map((i) => ({ ...i })) };
}

export function instanceOf(cfg: PetConfig, id: string): PetInstance | undefined {
  return cfg.instances.find((i) => i.id === id);
}

/** 读配置（失败回退默认） */
export async function loadConfig(): Promise<PetConfig> {
  const dispatch = dispatcher();
  if (!dispatch) return createDefaultConfig();
  try {
    const res = await dispatch<{ value?: unknown }>({
      target: 'cap.kv', action: 'get', payload: { namespace: KV_NS, key: KV_KEY_CONFIG },
    });
    const v = sanitize(res?.data?.value);
    if (v) return v;
  } catch { /* kv 不可用：默认兜底 */ }
  return createDefaultConfig();
}

/** 写配置（cap.kv 落盘 + 进程内广播，面板改完桌宠即时生效） */
export async function saveConfig(cfg: PetConfig): Promise<void> {
  const next = sanitize(cfg) ?? createDefaultConfig();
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

/* ---------------- 坐标存档（拖动结束才写，避免游走频繁写盘） ---------------- */

export type PosMap = Record<string, { x: number; y: number }>;

function sanitizePositions(v: unknown): PosMap {
  const out: PosMap = {};
  if (!v || typeof v !== 'object') return out;
  for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
    if (!val || typeof val !== 'object') continue;
    const o = val as { x?: unknown; y?: unknown };
    if (typeof o.x === 'number' && typeof o.y === 'number' && Number.isFinite(o.x) && Number.isFinite(o.y)) {
      out[k] = { x: clamp(o.x, 0.05, 0.95), y: clamp(o.y, 0.08, 0.92) };
    }
  }
  return out;
}

export async function loadPositions(): Promise<PosMap> {
  const dispatch = dispatcher();
  if (!dispatch) return {};
  try {
    const res = await dispatch<{ value?: unknown }>({
      target: 'cap.kv', action: 'get', payload: { namespace: KV_NS, key: KV_KEY_POSITIONS },
    });
    return sanitizePositions(res?.data?.value);
  } catch { /* 降级：用默认坐标 */ }
  return {};
}

/** 保存某实例坐标（拖动结束时调用；整表覆盖写） */
export async function savePosition(id: string, pos: { x: number; y: number }, current: PosMap): Promise<void> {
  const dispatch = dispatcher();
  if (!dispatch) return;
  const next: PosMap = { ...current, [id]: pos };
  try {
    await dispatch({
      target: 'cap.kv', action: 'set',
      payload: { namespace: KV_NS, key: KV_KEY_POSITIONS, value: next },
    });
  } catch { /* 后台保存失败静默 */ }
}

/* ---------------- 进程内订阅（同页面板与桌宠即时同步） ---------------- */
type Listener = (cfg: PetConfig) => void;
const listeners = new Set<Listener>();

export function subscribeConfig(fn: Listener): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

function emit(cfg: PetConfig): void {
  listeners.forEach((fn) => fn(cfg));
}

/* ---------------- 归位（面板 → 所有实例一次性命令，不持久化） ---------------- */
type PosListener = () => void;
const posListeners = new Set<PosListener>();
export function subscribeReset(fn: PosListener): () => void {
  posListeners.add(fn);
  return () => { posListeners.delete(fn); };
}
export function resetPosition(): void {
  posListeners.forEach((fn) => fn());
}
