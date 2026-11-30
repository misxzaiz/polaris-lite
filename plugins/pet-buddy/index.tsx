/**
 * pet-buddy 插件：全局桌宠 MVP（2026-11-30 需求定稿的第一步 + 动作系统）。
 *
 * 一个全局小人形象在应用任意位置活动：
 * - 挂宿主 overlay-global 容器（插件 CSS 禁 fixed 的合规路径）
 * - 形象=见夏「披外套JK酷飒版」设定卡 sprite（3 帧打招呼，pet-sprite skill 管线产物）
 * - 动作系统（actions.ts）：动作=声明式脚本（帧序列+间隔+循环+触发方式），
 *   AI 经 pet_action 工具注册新动作（kv 动作表 30s 轮询同步），客户端引擎按脚本播放
 * - MVP 行为：待机呼吸 + 点击播放 manual 动作（默认 hi）+ 拖拽移动 + 随机游走 + 收纳到边缘
 * - 无白圈：帧为透明底 PNG，直接透在内容上（CSS drop-shadow 保辨识，不烘进图片）
 * - 手机：悬浮球形态同样支持拖拽/随机游走，点开为大图互动，不遮挡输入区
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

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

/* ---------------- 桌宠组件 ---------------- */

function PetSprite({ frameIdx, size }: { frameIdx: number; size: number }): JSX.Element {
  return (
    <div className="pet-sprite" style={{ width: size, height: size }}>
      {/* 无白圈：透明帧直接透在内容上；CSS drop-shadow 保辨识 */}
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
  const [pos, setPos] = useState({ x: 0.85, y: 0.5 }); // 归一化，右中默认位（桌面/手机共用）
  const [frameIdx, setFrameIdx] = useState(0);
  const [open, setOpen] = useState(false); // 窄屏悬浮球展开
  const [actions, setActions] = useState<PetAction[]>([]);
  const [dragging, setDragging] = useState(false);
  const drag = useRef<{ startX: number; startY: number; baseX: number; baseY: number; moved: boolean } | null>(null);
  const posRef = useRef(pos);
  const justDragged = useRef(false);
  const cancelRef = useRef<(() => void) | null>(null);

  // 挂载：窄屏订阅 + 恢复存档 + 拉动作表（+30s 轮询感知 AI 注册）
  useEffect(() => {
    const off = subscribeNarrow(setNarrow);
    void loadState().then((s) => {
      if (s) { setOn(s.on); const p = { x: s.x, y: s.y }; posRef.current = p; setPos(p); }
    });
    const api: unknown = hostApiRef.current;
    let stop = false;
    const pull = (): void => { void fetchActions(api).then((a) => { if (!stop) setActions(a); }); };
    pull();
    const timer = setInterval(pull, 30_000);
    return () => { stop = true; clearInterval(timer); off(); };
  }, []);

  // 随机游走：每 9~15s 小幅挪一步，限制在屏幕中上部（避开底部输入区）；
  // 页面隐藏或正在拖拽时跳过，不写 kv（避免频繁写盘），用 transition 平滑滑行
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    let stopped = false;
    const schedule = (): void => {
      timer = setTimeout(() => {
        if (stopped) return;
        if (document.visibilityState === 'visible' && !drag.current) {
          const p = posRef.current;
          const next = {
            x: clamp(p.x + (Math.random() - 0.5) * 0.24, 0.12, 0.88),
            y: clamp(p.y + (Math.random() - 0.5) * 0.2, 0.18, 0.68),
          };
          posRef.current = next;
          setPos(next);
        }
        schedule();
      }, 9000 + Math.random() * 6000);
    };
    schedule();
    return () => { stopped = true; if (timer) clearTimeout(timer); };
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

  // 拖拽（桌面小人 + 手机悬浮球共用）：基于位移增量，避免起始跳变；
  // 位移 <6px 视为点击（交给 onClick 处理），拖拽后抑制一次 click 防误触
  const startDrag = (e: React.PointerEvent): void => {
    justDragged.current = false;
    drag.current = {
      startX: e.clientX, startY: e.clientY,
      baseX: posRef.current.x, baseY: posRef.current.y, moved: false,
    };
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
  };
  const onDrag = (e: React.PointerEvent): void => {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.startX;
    const dy = e.clientY - d.startY;
    if (!d.moved && Math.hypot(dx, dy) < 6) return;
    d.moved = true;
    setDragging(true);
    const next = {
      x: clamp(d.baseX + dx / window.innerWidth, 0.08, 0.92),
      y: clamp(d.baseY + dy / window.innerHeight, 0.1, 0.9),
    };
    posRef.current = next;
    setPos(next);
  };
  const endDrag = (): void => {
    const d = drag.current;
    if (!d) return;
    drag.current = null;
    justDragged.current = d.moved;
    setDragging(false);
    if (d.moved) void saveState({ on: true, x: posRef.current.x, y: posRef.current.y });
  };

  // 窄屏：悬浮球（可拖拽 + 随机游走，点开大图互动）
  if (narrow) {
    const onFabClick = (): void => {
      if (justDragged.current) { justDragged.current = false; return; }
      setOpen((v) => !v);
    };
    const onPanelClick = (): void => {
      if (justDragged.current) { justDragged.current = false; return; }
      toggleHi();
    };
    return (
      <div
        className={`pet-fab-wrap${dragging ? ' dragging' : ''}`}
        style={{ left: `${pos.x * 100}%`, top: `${pos.y * 100}%` }}
      >
        {open && (
          <div className="pet-fab-panel" onClick={onPanelClick}>
            <PetSprite frameIdx={frameIdx} size={180} />
            <div className="pet-fab-tip">点她打招呼</div>
          </div>
        )}
        <button
          className="pet-fab"
          onPointerDown={startDrag}
          onPointerMove={onDrag}
          onPointerUp={endDrag}
          onClick={onFabClick}
          aria-label="桌宠"
        >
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

  // 桌面：可拖拽小人 + 随机游走
  return (
    <div
      className={`pet-buddy${dragging ? ' dragging' : ''}`}
      style={{ left: `${pos.x * 100}%`, top: `${pos.y * 100}%` }}
    >
      <div
        className="pet-grab"
        onPointerDown={startDrag}
        onPointerMove={onDrag}
        onPointerUp={endDrag}
        onClick={() => { if (justDragged.current) { justDragged.current = false; return; } toggleHi(); }}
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
    version: '0.3.0',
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
