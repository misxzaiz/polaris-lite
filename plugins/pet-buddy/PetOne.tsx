/**
 * PetOne：单个桌宠实例（2026-11-30 多桌宠同屏）。
 *
 * 每个实例独立持有：sprite 帧状态、拖动坐标、菜单/气泡开合、随机游走定时器、
 * 层次（front/behind）、躲猫猫状态。实例之间零共享状态——见夏见晚可以同时在场、
 * 各自聊天、各自游走、互不干扰（会话按 petId 各自持久化）。
 *
 * 交互映射（用户定稿）：
 * - 点本体 = 开关就地对话气泡（对话引擎未就绪时回退打招呼）
 * - 拖动 = 换位置（位移 <6px 视为点击，拖拽后抑制一次 click）
 * - 头顶 ··· = 对话 / 打招呼 / 躲猫猫 / 房间 / 收起
 */
import { useEffect, useRef, useState } from 'react';
import type { SlotHostApi } from '@sdk';
import { playAction, type PetAction } from './actions';
import { subscribeAutoReact } from './autoBus';
import { PetChatBubble } from './PetChatBubble';
import { applyOcclusion, clearOcclusion } from './occlusion';
import { NARROW_SCALE, memoryScopeOf, petNameOf, type PetInstance, type WorldId } from './store';
import { useFrames, PetSprite } from './sprite';

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

export interface PetOneProps {
  inst: PetInstance;
  narrow: boolean;
  autoReact: boolean;
  actions: PetAction[];
  overlayRoot: HTMLElement | null;
  hostApi: SlotHostApi | null;
  /** 初始坐标（存档优先；缺省用实例配置坐标） */
  initialPos: { x: number; y: number } | null;
  /** 归位信号：变化即重置到默认坐标 */
  resetSignal: number;
  /** 躲猫猫模式（全局）：缩小 + 伪装，点中即算找到 */
  hiding: boolean;
  onFound: (id: string) => void;
  onToggleHide: () => void;
  onWorld: (w: WorldId) => void;
  /** 收起这一只 */
  onHide: (id: string) => void;
  /** 拖动结束落盘 */
  onDrop: (id: string, pos: { x: number; y: number }) => void;
  /** 双指缩放/菜单加减后落盘尺寸 */
  onResize: (id: string, size: number) => void;
  /** 世界场景内渲染（提升 z-index，坐标范围收窄在地面上） */
  inWorld?: boolean;
  /** 形象帧数（来自 characters 元数据；动作引用超出时 playAction 夹到最大帧） */
  frameCount: number;
}

export function PetOne(props: PetOneProps): JSX.Element {
  const { inst, narrow, autoReact, actions, overlayRoot, hostApi, initialPos, resetSignal, hiding, inWorld, frameCount } = props;
  const [pos, setPos] = useState(() => initialPos ?? { x: inst.x, y: inst.y });
  const [frameIdx, setFrameIdx] = useState(0);
  const [menuOpen, setMenuOpen] = useState(false);
  const [chatOpen, setChatOpen] = useState(false);
  const [dragging, setDragging] = useState(false);
  /** 本地尺寸：双指缩放时实时变化，松手/点加减才落盘 */
  const [sizePx, setSizePx] = useState(inst.size);
  /** 三点菜单是否浮起：默认藏，点击桌宠本体才出现（再点收起） */
  const [kebabOpen, setKebabOpen] = useState(false);
  /** 真遮挡生效中（蒙版已挖掉文字/组件重叠区）；false 时用回退磨砂条 */
  const [masked, setMasked] = useState(false);
  const maskRef = useRef<HTMLDivElement | null>(null);

  const posRef = useRef(pos);
  posRef.current = pos;
  const drag = useRef<{ startX: number; startY: number; baseX: number; baseY: number; moved: boolean } | null>(null);
  const justDragged = useRef(false);
  const cancelRef = useRef<(() => void) | null>(null);
  /** 按下的指针（双指缩放需要同时跟踪两个） */
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  /** 缩放基准：起始双指距离 + 起始尺寸 */
  const pinch = useRef<{ dist: number; size: number } | null>(null);

  const sizePxRef = useRef(sizePx);
  sizePxRef.current = sizePx;

  // 面板改尺寸 / 存档更新时同步本地（缩放中不覆盖）
  useEffect(() => {
    if (!pinch.current) setSizePx(inst.size);
  }, [inst.size]);

  const size = Math.round(sizePx * (narrow ? NARROW_SCALE : 1));
  const name = petNameOf(inst.id);
  const frames = useFrames(inst.id, frameCount);

  // 归位：面板点「归位」→ 回到实例配置坐标（不写盘，用户拖过才落盘）
  useEffect(() => {
    const p = initialPos ?? { x: inst.x, y: inst.y };
    setPos(p);
    posRef.current = p;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resetSignal]);

  // 躲猫猫开始时收起菜单/气泡，避免气泡把"藏"暴露出来
  useEffect(() => {
    if (hiding) { setMenuOpen(false); setChatOpen(false); }
  }, [hiding]);

  // 随机游走：每 9~15s 小幅挪一步；气泡打开/躲猫猫/拖拽/后台时暂停；不写盘
  useEffect(() => {
    if (!inst.walk || chatOpen || hiding) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let stopped = false;
    const schedule = (): void => {
      timer = setTimeout(() => {
        if (stopped) return;
        if (document.visibilityState === 'visible' && !drag.current) {
          const p = posRef.current;
          const next = inWorld
            ? {
                x: clamp(p.x + (Math.random() - 0.5) * 0.3, 0.16, 0.84),
                y: clamp(p.y + (Math.random() - 0.5) * 0.16, 0.44, 0.78),
              }
            : {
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
  }, [inst.walk, chatOpen, hiding, inWorld]);

  // 播放动作：manual=点击；auto=对话结束（动作表 kv 驱动，30s 轮询感知 AI 注册）
  const maxFrame = Math.max(0, frames.length ? frames.length - 1 : frameCount - 1);
  const play = (id: string): void => {
    const act = actions.find((a) => a.id === id) ?? actions.find((a) => a.trigger === 'manual');
    if (!act) return;
    cancelRef.current?.();
    cancelRef.current = playAction(act, maxFrame, setFrameIdx);
  };
  /** 随机播一个动作（点击本体用；从动作表随机挑，无动作则回退打招呼） */
  const playRandom = (): void => {
    if (!actions.length) return;
    const pool = actions.filter((a) => a.id !== 'run'); // 跑步留给场景自动触发，点击随机不含（避免本体乱跑观感）
    const pick = (pool.length ? pool : actions)[Math.floor(Math.random() * (pool.length ? pool.length : actions.length))];
    if (!pick) return;
    cancelRef.current?.();
    cancelRef.current = playAction(pick, maxFrame, setFrameIdx);
  };
  useEffect(() => () => { cancelRef.current?.(); }, []);

  // auto 触发：对话结束 → 播 trigger:'auto'（无则回退 hi）。聊天气泡开着/躲猫猫时跳过。
  useEffect(() => {
    const handler = (): void => {
      if (chatOpen || hiding || !autoReact || drag.current) return;
      if (document.visibilityState !== 'visible') return;
      const act = actions.find((a) => a.trigger === 'auto') ?? actions.find((a) => a.id === 'hi');
      if (!act) return;
      cancelRef.current?.();
      cancelRef.current = playAction(act, maxFrame, setFrameIdx);
    };
    return subscribeAutoReact(handler);
  }, [autoReact, actions, chatOpen, hiding, maxFrame]);

  // 切换形象（实例 id 变化）时帧归位，避免停在上一个形象的动作帧
  useEffect(() => { cancelRef.current?.(); setFrameIdx(0); }, [inst.id]);

  // 真遮挡（层次=藏到内容后）：按她身下实际的文字行/实底组件算 SVG 蒙版。
  // 320ms 轮询 + 滚动/缩放即时重算；面对面聊天/躲猫猫/世界场景里不做（那里没有文字）。
  useEffect(() => {
    const el = maskRef.current;
    if (!el) return;
    const active = inst.layer === 'behind' && !inWorld && !hiding;
    if (!active) {
      clearOcclusion(el);
      setMasked(false);
      return;
    }
    let alive = true;
    const run = (): void => {
      if (!alive) return;
      const ok = applyOcclusion(el);
      setMasked((prev) => (prev === ok ? prev : ok));
    };
    run();
    const timer = setInterval(run, 320);
    window.addEventListener('scroll', run, true);
    window.addEventListener('resize', run);
    return () => {
      alive = false;
      clearInterval(timer);
      window.removeEventListener('scroll', run, true);
      window.removeEventListener('resize', run);
      clearOcclusion(el);
    };
  }, [inst.layer, inWorld, hiding, pos.x, pos.y, size]);

  const toggleHi = (): void => play('hi');

  const startDrag = (e: React.PointerEvent): void => {
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    try { (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); } catch { /* 忽略 */ }
    // 第二根手指落下 = 进入双指缩放，取消拖动
    if (pointers.current.size >= 2) {
      const [a, b] = [...pointers.current.values()];
      drag.current = null;
      setDragging(false);
      pinch.current = { dist: Math.hypot(a.x - b.x, a.y - b.y) || 1, size: sizePxRef.current };
      justDragged.current = true;
      return;
    }
    pinch.current = null;
    justDragged.current = false;
    drag.current = { startX: e.clientX, startY: e.clientY, baseX: posRef.current.x, baseY: posRef.current.y, moved: false };
  };
  const onDrag = (e: React.PointerEvent): void => {
    if (!pointers.current.has(e.pointerId)) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const p = pinch.current;
    if (p) {
      const pts = [...pointers.current.values()];
      if (pts.length < 2) return;
      const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) || 1;
      const next = Math.round(clamp(p.size * (dist / p.dist), 48, 3000));
      sizePxRef.current = next;
      setSizePx(next);
      return;
    }
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.startX;
    const dy = e.clientY - d.startY;
    if (!d.moved && Math.hypot(dx, dy) < 6) return;
    d.moved = true;
    setDragging(true);
    const next = {
      x: clamp(d.baseX + dx / window.innerWidth, 0.06, 0.94),
      y: clamp(d.baseY + dy / window.innerHeight, 0.08, 0.92),
    };
    posRef.current = next;
    setPos(next);
  };
  const endDrag = (e: React.PointerEvent): void => {
    pointers.current.delete(e.pointerId);
    if (pinch.current) {
      if (pointers.current.size < 2) {
        pinch.current = null;
        justDragged.current = true;
        props.onResize(inst.id, sizePxRef.current);
      }
      return;
    }
    const d = drag.current;
    if (!d) return;
    drag.current = null;
    justDragged.current = d.moved;
    setDragging(false);
    if (d.moved) props.onDrop(inst.id, posRef.current);
  };

  /** 菜单里的加减按钮：按当前档位步进并立即落盘 */
  const stepSize = (dir: 1 | -1): void => {
    const step = sizePxRef.current < 200 ? 10 : sizePxRef.current < 500 ? 20 : 50;
    const next = Math.round(clamp(sizePxRef.current + dir * step, 48, 3000));
    sizePxRef.current = next;
    setSizePx(next);
    props.onResize(inst.id, next);
  };

  const onClickBody = (): void => {
    if (justDragged.current) { justDragged.current = false; return; }
    // 躲猫猫中被找到：结束躲藏 + 打招呼
    if (hiding) { props.onFound(inst.id); toggleHi(); return; }
    // 点本体 = 随机播一个动作 + 浮起三点菜单（对话只在三点菜单里，本体点击不再开对话）
    setKebabOpen((v) => !v);
    if (!kebabOpen) playRandom();
  };

  const classes = [
    'pet-buddy',
    narrow ? 'pet-narrow' : '',
    dragging ? 'dragging' : '',
    inst.layer === 'behind' ? 'behind' : '',
    hiding ? 'pet-hiding' : '',
    inWorld ? 'pet-in-world' : '',
  ].filter(Boolean).join(' ');

  return (
    <>
      <div
        className={classes}
        style={{ left: `${pos.x * 100}%`, top: `${pos.y * 100}%` }}
        data-pet-id={inst.id}
      >
        <div className="pet-menu-anchor">
          <button
            className={`pet-kebab${kebabOpen ? ' pet-kebab-open' : ''}`}
            onClick={(e) => { e.stopPropagation(); setMenuOpen((v) => !v); setKebabOpen(true); }}
            aria-label={`${name}菜单`}
            title={`${name}菜单`}
          >
            <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor">
              <circle cx="5" cy="12" r="1.7" /><circle cx="12" cy="12" r="1.7" /><circle cx="19" cy="12" r="1.7" />
            </svg>
          </button>
          {menuOpen && (
            <div className="pet-menu" onPointerDown={(e) => e.stopPropagation()}>
              <button
                onClick={() => { setMenuOpen(false); setKebabOpen(false); setChatOpen((v) => !v); }}
                title={`和${name}对话`}
              >
                <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M21 11.5a8.4 8.4 0 0 1-9 8.4 9 9 0 0 1-4-.9L3 20l1.1-4.6A8.4 8.4 0 0 1 12 3a8.4 8.4 0 0 1 9 8.5z" />
                </svg>
                对话
              </button>
              <button onClick={() => { setMenuOpen(false); setKebabOpen(false); toggleHi(); }}>
                <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M12 3v9M8 7l4-4 4 4M5 13v6M19 13v6" />
                </svg>
                打招呼
              </button>
              <button onClick={() => { setMenuOpen(false); setKebabOpen(false); props.onToggleHide(); }}>
                <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6z" />
                  <circle cx="12" cy="12" r="2.6" />
                </svg>
                {hiding ? '结束躲猫猫' : '躲猫猫'}
              </button>
              {!inWorld && (
                <button onClick={() => { setMenuOpen(false); setKebabOpen(false); props.onWorld('room'); }}>
                  <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M3 10.5 12 3l9 7.5" /><path d="M5.5 9.5V21h13V9.5" /><path d="M10 21v-6h4v6" />
                  </svg>
                  房间
                </button>
              )}
              <div className="pet-menu-size" onPointerDown={(e) => e.stopPropagation()}>
                <button type="button" onClick={() => stepSize(-1)} aria-label="缩小" title="缩小">−</button>
                <span>{sizePx}</span>
                <button type="button" onClick={() => stepSize(1)} aria-label="放大" title="放大">+</button>
              </div>
              <button onClick={() => { setMenuOpen(false); setKebabOpen(false); props.onHide(inst.id); }}>
                <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M6 9l6 6 6-6" />
                </svg>
                收起
              </button>
            </div>
          )}
        </div>
        <div
          className="pet-grab"
          onPointerDown={startDrag}
          onPointerMove={onDrag}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          onClick={onClickBody}
        >
          <div className="pet-sprite-mask" ref={maskRef}>
            <PetSprite frameIdx={frameIdx} size={size} frames={frames} />
          </div>
          {/* 藏到内容后：蒙版没算出遮挡区时用磨砂条兜底（算出后走真遮挡，不再糊条） */}
          {inst.layer === 'behind' && !masked && <div className="pet-occluder" aria-hidden="true" />}
        </div>
      </div>
      {chatOpen && (
        <PetChatBubble
          hostApi={hostApi}
          overlayRoot={overlayRoot}
          petId={inst.id}
          title={name}
          persona={inst.persona}
          memoryScope={memoryScopeOf(inst.memoryMode, inst.id)}
          modelId={inst.modelId}
          workspaceId={inst.workspaceId}
          pos={pos}
          size={size}
          narrow={narrow}
          onClose={() => setChatOpen(false)}
        />
      )}
    </>
  );
}
