/**
 * pet-buddy 插件：全局桌宠 MVP（2026-11-30 需求定稿的第一步）。
 *
 * 一个全局小人形象在应用任意位置活动：
 * - 挂宿主 #plite-overlay-root（插件 CSS 禁 fixed 的合规路径，notification-center 同款范式）
 * - 形象=见夏「披外套JK酷飒版」设定卡 sprite（3 帧打招呼，pet-sprite skill 管线产物）
 * - MVP 行为：待机呼吸（CSS 缩放）+ 点击打招呼（3 帧往返动画）+ 拖拽移动 + 收纳到边缘
 * - 窄屏（手机）降级：右下角悬浮球，点开为大图打招呼，不遮挡内容
 * - 位置/开关持久化走 cap.kv（namespace pet-buddy）
 *
 * MVP 边界（后续迭代）：不做小窗对话/躲猫猫/多形象/房间——骨架按此预留。
 */
import { useEffect, useRef, useState } from 'react';
import type { LitePlugin, SlotHostApi } from '@sdk';
import { getIsNarrow, subscribeNarrow } from '../shell-chrome/narrowBridge';
/* narrowBridge 是 shell-chrome 的插件内共享模块（无宿主依赖），随本插件 bundle 打包，
 * 与 shell-chrome 引用同一份文件保证断点字面量单源。 */
import './pet.css';

/* ---------------- sprite 帧（构建期内联，见 build 阶段 embed） ---------------- */
import frame0 from './frames/hi-0.png';
import frame1 from './frames/hi-1.png';
import frame2 from './frames/hi-2.png';
const FRAMES = [frame0, frame1, frame2];

const KV_NS = 'pet-buddy';
const KV_KEY = 'state';

interface PetState { on: boolean; x: number; y: number }

/** 宿主 api 引用（setup 注入；agent-bash 教训：漏注入=死代码消除） */
const hostApiRef: { current: SlotHostApi | null } = { current: null };

async function loadState(): Promise<PetState | null> {
  const api = hostApiRef.current;
  if (!api) return null;
  try {
    const res = await api.dispatch<{ value?: PetState | null }>({
      target: 'cap.kv', action: 'get', payload: { namespace: KV_NS, key: KV_KEY },
    });
    const v = res?.data?.value;
    if (v && typeof v === 'object' && typeof v.x === 'number') return v as PetState;
  } catch { /* kv 不可用：降级默认态 */ }
  return null;
}

async function saveState(s: PetState): Promise<void> {
  const api = hostApiRef.current;
  if (!api) return;
  try {
    await api.dispatch({
      target: 'cap.kv', action: 'set', payload: { namespace: KV_NS, key: KV_KEY, value: s },
    });
  } catch { /* 后台保存失败静默 */ }
}

/* ---------------- 桌宠组件（portal 到 overlay root） ---------------- */

function PetSprite({ hi, size }: { hi: boolean; size: number }): JSX.Element {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // 挂 className 由父级渲染管；这里只管动画开关
  }, [hi]);
  return (
    <div
      ref={ref}
      className={`pet-sprite${hi ? ' hi' : ''}`}
      style={{ width: size, height: size }}
    >
      {/* 三层背景帧：.hi 时切到帧动画（三帧往返 steps(1)） */}
      <div className="pet-frame f0" style={{ backgroundImage: `url(${FRAMES[0]})` }} />
      <div className="pet-frame f1" style={{ backgroundImage: `url(${FRAMES[1]})` }} />
      <div className="pet-frame f2" style={{ backgroundImage: `url(${FRAMES[2]})` }} />
    </div>
  );
}

function PetBuddy(): JSX.Element {
  const [root, setRoot] = useState<HTMLElement | null>(null);
  const [narrow, setNarrow] = useState(getIsNarrow());
  const [on, setOn] = useState(true);
  const [pos, setPos] = useState({ x: 0, y: 0 }); // 归一化 0..1，随窗口缩放
  const [hi, setHi] = useState(false);
  const [open, setOpen] = useState(false); // 窄屏悬浮球展开态
  const drag = useRef<{ dx: number; dy: number } | null>(null);

  // 挂载点 + 窄屏订阅 + 恢复存档
  useEffect(() => {
    const find = () => setRoot(document.getElementById('plite-overlay-root'));
    find();
    const t = setInterval(() => { if (!document.getElementById('plite-overlay-root')) find(); else clearInterval(t); }, 500);
    const off = subscribeNarrow(setNarrow);
    void loadState().then((s) => { if (s) { setOn(s.on); setPos({ x: s.x, y: s.y }); } });
    return () => { clearInterval(t); off(); };
  }, []);

  const toggleHi = () => { setHi(true); setTimeout(() => setHi(false), 2200); };
  void toggleHi; // 移动端点击走这里

  // 窄屏：悬浮球形态
  if (narrow) {
    return root ? (
      <div className="pet-fab-wrap">
        {open && (
          <div className="pet-fab-panel" onClick={() => { setHi(true); setTimeout(() => setHi(false), 2200); }}>
            <PetSprite hi={hi} size={180} />
            <div className="pet-fab-tip">点她打招呼</div>
          </div>
        )}
        <button
          className="pet-fab"
          onClick={() => setOpen((v) => !v)}
          aria-label="桌宠"
        >
          <div className="pet-fab-mini" style={{ backgroundImage: `url(${FRAMES[1]})` }} />
        </button>
      </div>
    ) : <></>;
  }

  // 桌面：可拖拽小人 + 边缘收纳
  if (!on) return root ? <button className="pet-dock" onClick={() => { setOn(true); saveState({ on: true, x: pos.x, y: pos.y }); }} aria-label="展开桌宠">🐾</button> : <></>;

  const startDrag = (e: React.PointerEvent) => {
    drag.current = { dx: e.clientX - pos.x * window.innerWidth, dy: e.clientY - pos.y * window.innerHeight };
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
  };
  const onDrag = (e: React.PointerEvent) => {
    if (!drag.current) return;
    const x = Math.min(0.96, Math.max(0.04, e.clientX / window.innerWidth));
    const y = Math.min(0.92, Math.max(0.08, e.clientY / window.innerHeight));
    setPos({ x, y });
  };
  const endDrag = (e: React.PointerEvent) => {
    if (!drag.current) return;
    drag.current = null;
    saveState({ on: true, x: pos.x, y: pos.y });
    void e;
  };

  return root ? (
    <div
      className="pet-buddy"
      style={{ left: `${pos.x * 100}%`, top: `${pos.y * 100}%` }}
    >
      <div
        className="pet-grab"
        onPointerDown={startDrag}
        onPointerMove={onDrag}
        onPointerUp={endDrag}
        onClick={toggleHi}
      >
        <PetSprite hi={hi} size={96} />
      </div>
      <button className="pet-fold" onClick={() => { setOn(false); saveState({ on: false, x: pos.x, y: pos.y }); }} aria-label="收起">－</button>
    </div>
  ) : <></>;
}

/* ---------------- 插件声明 ---------------- */

export const petBuddyPlugin: LitePlugin = {
  manifest: {
    id: 'pet-buddy',
    name: '桌宠',
    version: '0.1.0',
    capabilities: ['cap.kv'],
    provides: [],
    events: [],
    // 不占 panel 槽位：纯 overlay 挂件（后续小窗对话再评估要不要面板）
    contributes: {
      // 桌宠以 overlay 挂件身份常驻：经 containers 契约贡献 overlay 容器组件，
      // 宿主 SlotOutlet 若无此容器则静默不渲染（不破可用性）。
      containers: [{ container: 'overlay-global', component: 'PetBuddy', order: 1 }],
    },
  },
  setup(api: SlotHostApi) {
    hostApiRef.current = api;
  },
};

export { PetBuddy };
