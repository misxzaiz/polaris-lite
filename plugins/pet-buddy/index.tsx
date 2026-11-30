/**
 * pet-buddy 插件：全局桌宠 MVP（2026-11-30 需求定稿的第一步 + 动作系统）。
 *
 * 一个全局小人形象在应用任意位置活动：
 * - 挂宿主 overlay-global 容器（插件 CSS 禁 fixed 的合规路径）
 * - 形象=见夏「披外套JK酷飒版」设定卡 sprite（3 帧打招呼，pet-sprite skill 管线产物）
 * - 动作系统（actions.ts）：动作=声明式脚本（帧序列+间隔+循环+触发方式），
 *   AI 经 pet_action 工具注册新动作（kv 动作表 30s 轮询同步），客户端引擎按脚本播放
 * - MVP 行为：待机呼吸 + 点击播放 manual 动作（默认 hi）+ 拖拽移动 + 收纳到边缘
 * - 窄屏（手机）降级：右下角悬浮球，点开为大图互动，不遮挡内容
 * - 位置/开关持久化走 cap.kv（namespace pet-buddy）
 */
import { useEffect, useRef, useState } from 'react';
import type { LitePlugin, SlotHostApi } from '@sdk';
import { getIsNarrow, subscribeNarrow } from '../shell-chrome/narrowBridge';
import { fetchActions, playAction, type PetAction } from './actions';
import './pet.css';

/* ---------------- sprite 帧（构建期内联 base64，产物自足） ---------------- */
import frame0 from './frames/hi-0.png';
import frame1 from './frames/hi-1.png';
import frame2 from './frames/hi-2.png';
const FRAMES = [frame0, frame1, frame2];

const KV_NS = 'pet-buddy';
const KV_KEY_STATE = 'state';

interface PetState { on: boolean; x: number; y: number }

/** 宿主 api 引用（setup 注入；agent-bash 教训：漏注入=死代码消除） */
const hostApiRef: { current: SlotHostApi | null } = { current: null };

/** dispatch 的窄类型视图（只用到的面） */
type Dispatcher = <T = unknown>(req: Record<string, unknown>) => Promise<{ data?: T }>;

function dispatcher(): Dispatcher | null {
  const d = (hostApiRef.current as unknown as { dispatch?: unknown } | null)?.dispatch;
  return typeof d === 'function' ? (d as Dispatcher) : null;
}

async function loadState(): Promise<PetState | null> {
  const dispatch = dispatcher();
  if (!dispatch) return null;
  try {
    const res = await dispatch<{ value?: PetState | null }>({
      target: 'cap.kv', action: 'get', payload: { namespace: KV_NS, key: KV_KEY_STATE },
    });
    const v = res?.data?.value;
    if (v && typeof v === 'object' && typeof (v as PetState).x === 'number') return v as PetState;
  } catch { /* kv 不可用：降级默认态 */ }
  return null;
}

async function saveState(s: PetState): Promise<void> {
  const dispatch = dispatcher();
  if (!dispatch) return;
  try {
    await dispatch({
      target: 'cap.kv', action: 'set', payload: { namespace: KV_NS, key: KV_KEY_STATE, value: s },
    });
  } catch { /* 后台保存失败静默 */ }
}

/* ---------------- 桌宠组件 ---------------- */

function PetSprite({ frameIdx, size }: { frameIdx: number; size: number }): JSX.Element {
  return (
    <div className="pet-sprite" style={{ width: size, height: size }}>
      {FRAMES.map((f, i) => (
        <div
          key={i}
          className="pet-frame"
          style={{ backgroundImage: `url(${f})`, opacity: i === frameIdx ? 1 : 0 }}
        />
      ))}
      {/* 呼吸叠层：帧上面盖一层 scale 动画（待机感） */}
      <div className="pet-breathe" />
    </div>
  );
}

function PetBuddy(): JSX.Element {
  const [narrow, setNarrow] = useState(getIsNarrow());
  const [on, setOn] = useState(true);
  const [pos, setPos] = useState({ x: 0.86, y: 0.3 }); // 归一化，右缘默认位
  const [frameIdx, setFrameIdx] = useState(0);
  const [open, setOpen] = useState(false); // 窄屏悬浮球展开
  const [actions, setActions] = useState<PetAction[]>([]);
  const drag = useRef<{ dx: number; dy: number } | null>(null);
  const cancelRef = useRef<(() => void) | null>(null);

  // 挂载：窄屏订阅 + 恢复存档 + 拉动作表（+30s 轮询感知 AI 注册）
  useEffect(() => {
    const off = subscribeNarrow(setNarrow);
    void loadState().then((s) => { if (s) { setOn(s.on); setPos({ x: s.x, y: s.y }); } });
    const api: unknown = hostApiRef.current;
    let stop = false;
    const pull = (): void => { void fetchActions(api).then((a) => { if (!stop) setActions(a); }); };
    pull();
    const timer = setInterval(pull, 30_000);
    return () => { stop = true; clearInterval(timer); off(); };
  }, []);

  // 播放动作（manual 入口：点击；auto 入口：后续事件广播接这里）
  const play = (id: string): void => {
    const act = actions.find((a) => a.id === id) ?? actions.find((a) => a.trigger === 'manual');
    if (!act) return;
    cancelRef.current?.();
    cancelRef.current = playAction(act, FRAMES.length - 1, setFrameIdx);
  };
  // 组件卸载取消动画
  useEffect(() => () => { cancelRef.current?.(); }, []);

  const toggleHi = (): void => play('hi');

  // 窄屏：悬浮球形态
  if (narrow) {
    return (
      <div className="pet-fab-wrap">
        {open && (
          <div className="pet-fab-panel" onClick={toggleHi}>
            <PetSprite frameIdx={frameIdx} size={180} />
            <div className="pet-fab-tip">点她打招呼</div>
          </div>
        )}
        <button className="pet-fab" onClick={() => setOpen((v) => !v)} aria-label="桌宠">
          <div className="pet-fab-mini" style={{ backgroundImage: `url(${FRAMES[1]})` }} />
        </button>
      </div>
    );
  }

  // 桌面：收纳态 → 边缘圆点
  if (!on) {
    return (
      <button
        className="pet-dock"
        onClick={() => { setOn(true); void saveState({ on: true, x: pos.x, y: pos.y }); }}
        aria-label="展开桌宠"
      >🐾</button>
    );
  }

  // 桌面：可拖拽小人
  const startDrag = (e: React.PointerEvent): void => {
    drag.current = { dx: e.clientX - pos.x * window.innerWidth, dy: e.clientY - pos.y * window.innerHeight };
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
  };
  const onDrag = (e: React.PointerEvent): void => {
    if (!drag.current) return;
    setPos({
      x: Math.min(0.96, Math.max(0.04, e.clientX / window.innerWidth)),
      y: Math.min(0.92, Math.max(0.08, e.clientY / window.innerHeight)),
    });
  };
  const endDrag = (): void => {
    if (!drag.current) return;
    drag.current = null;
    void saveState({ on: true, x: pos.x, y: pos.y });
  };

  return (
    <div className="pet-buddy" style={{ left: `${pos.x * 100}%`, top: `${pos.y * 100}%` }}>
      <div
        className="pet-grab"
        onPointerDown={startDrag}
        onPointerMove={onDrag}
        onPointerUp={endDrag}
        onClick={toggleHi}
      >
        <PetSprite frameIdx={frameIdx} size={96} />
      </div>
      <button
        className="pet-fold"
        onClick={() => { setOn(false); void saveState({ on: false, x: pos.x, y: pos.y }); }}
        aria-label="收起"
      >－</button>
    </div>
  );
}

/* ---------------- 插件声明 ---------------- */

export const petBuddyPlugin: LitePlugin = {
  manifest: {
    id: 'pet-buddy',
    name: '桌宠',
    version: '0.2.0',
    capabilities: ['cap.kv'],
    provides: [],
    events: [],
    // 不占 panel 槽位：纯 overlay 挂件（后续小窗对话再评估要不要面板）
    contributes: {
      // 桌宠以 overlay 挂件身份常驻：经 containers 契约贡献 overlay 容器组件，
      // 宿主 SlotLayout 若无此容器则静默不渲染（不破可用性）。
      containers: [{ container: 'overlay-global', component: 'PetBuddy', order: 1 }],
    },
  },
  setup(api: SlotHostApi) {
    hostApiRef.current = api;
  },
};

export { PetBuddy };

export default petBuddyPlugin;
