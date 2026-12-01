/**
 * PetOne：单个桌宠实例（2026-11-30 重构：manifest 动画 + 单 rAF + 小步游走）。
 *
 * 每个实例独立持有：sprite 动画状态、拖动坐标、菜单/气泡开合、游走定时器、
 * 层次（front/behind）、躲猫猫状态。实例之间零共享——多形象可同时在场、
 * 各自聊天、各自游走、互不干扰（会话按 charId 各自持久化）。
 *
 * 动画不再走全局动作表：由该形象 manifest 的 animations 驱动，
 * 每个动画自带 loop / next，非循环动画播完必回 next（默认 idle），
 * 从模型上杜绝「run 无限抽搐」。
 *
 * 交互映射（用户定稿）：
 * - 点本体 = 随机播一个动作（click/hi）+ 浮起三点菜单（对话只在菜单里）
 * - 拖动 = 换位置（位移 <6px 视为点击，拖拽后抑制一次 click）
 * - 头顶 ··· = 对话 / 打招呼 / 躲猫猫 / 房间 / 尺寸 / 收起
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { SlotHostApi } from '@sdk';
import { Animator } from './animator';
import { subscribeAutoReact } from './autoBus';
import { nextWalkDelay, walkStep, WALK_DURATION_MS } from './behavior';
import { animFrames, type PetCharacter } from './characters';
import { applyOcclusion, clearOcclusion } from './occlusion';
import { addTask } from './scheduler';
import {
  BASE_SIZE, NARROW_SCALE, SCALE_MAX, SCALE_MIN,
  memoryScopeOf, petNameOf, type PetInstance, type WorldId,
} from './store';
import { PetChatBubble } from './PetChatBubble';
import { PetSprite } from './sprite';

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

export interface PetOneProps {
  inst: PetInstance;
  narrow: boolean;
  autoReact: boolean;
  /** 该实例的形象资产（manifest 元数据）；未拉到为 undefined（占位） */
  char: PetCharacter | undefined;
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
  /** 双指缩放/菜单加减后落盘倍率 */
  onResize: (id: string, scale: number) => void;
  /** 世界场景内渲染（坐标范围收窄在地面上） */
  inWorld?: boolean;
}

export function PetOne(props: PetOneProps): JSX.Element {
  const { inst, narrow, autoReact, char, overlayRoot, hostApi, initialPos, resetSignal, hiding, inWorld } = props;
  const [pos, setPos] = useState(() => initialPos ?? { x: inst.x, y: inst.y });
  const [frame, setFrame] = useState({ anim: 'idle', index: 0 });
  const [menuOpen, setMenuOpen] = useState(false);
  const [chatOpen, setChatOpen] = useState(false);
  const [dragging, setDragging] = useState(false);
  /** 本地倍率：双指缩放时实时变化，松手/点加减才落盘 */
  const [scalePx, setScalePx] = useState(inst.scale);
  /** 三点菜单是否浮起：默认藏，点击桌宠本体才出现（再点收起） */
  const [kebabOpen, setKebabOpen] = useState(false);
  /** 真遮挡生效中（蒙版已挖掉文字/组件重叠区）；false 时用回退磨砂条 */
  const [masked, setMasked] = useState(false);
  /** 无 walk 动画时的「走路兜底」：轻弹跳模拟迈步 */
  const [walking, setWalking] = useState(false);
  const maskRef = useRef<HTMLDivElement | null>(null);

  const posRef = useRef(pos);
  posRef.current = pos;
  const drag = useRef<{ startX: number; startY: number; baseX: number; baseY: number; moved: boolean } | null>(null);
  const justDragged = useRef(false);
  /** 按下的指针（双指缩放需要同时跟踪两个） */
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  /** 缩放基准：起始双指距离 + 起始倍率 */
  const pinch = useRef<{ dist: number; scale: number } | null>(null);

  const scaleRef = useRef(scalePx);
  scaleRef.current = scalePx;

  // 面板改倍率 / 存档更新时同步本地（缩放中不覆盖）
  useEffect(() => {
    if (!pinch.current) setScalePx(inst.scale);
  }, [inst.scale]);

  const size = Math.round(BASE_SIZE * scalePx * (narrow ? NARROW_SCALE : 1));
  const name = petNameOf(inst.id);

  // 形象或动画集合变化才重建动画机（30s 轮询返回值同构时 sig 不变，不打断当前动画）
  const animSig = char
    ? `${char.id}|${Object.entries(char.animations).map(([k, v]) => `${k}:${v.count}`).join(',')}`
    : 'empty';
  const animator = useMemo(
    // eslint-disable-next-line react-hooks/exhaustive-deps
    () => new Animator(char?.animations ?? {}, char?.default || 'idle'),
    [animSig],
  );
  const defaultAnim = animator.current;

  const frames = useMemo(
    () => (char ? animFrames(char, frame.anim) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [animSig, frame.anim],
  );

  // 归位：面板点「归位」→ 回到实例配置坐标（不写盘，用户拖过才落盘）
  useEffect(() => {
    const p = initialPos ?? { x: inst.x, y: inst.y };
    setPos(p);
    posRef.current = p;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resetSignal]);

  // 逐帧推进（全局单 rAF；页面隐藏时自动暂停）
  useEffect(() => {
    return addTask((dt) => {
      const s = animator.tick(dt);
      setFrame((prev) => (prev.anim === s.anim && prev.index === s.index ? prev : s));
    });
  }, [animator]);

  // 躲猫猫开始时收起菜单/气泡，避免气泡把"藏"暴露出来
  useEffect(() => {
    if (hiding) { setMenuOpen(false); setChatOpen(false); }
  }, [hiding]);

  // 随机游走：每 2.5~5s 走一小步，期间播 walk，1.2s 后回 idle；气泡/躲猫猫/拖拽/后台时暂停
  useEffect(() => {
    if (!inst.walk || chatOpen || hiding) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let walkTimer: ReturnType<typeof setTimeout> | null = null;
    let stopped = false;
    const schedule = (): void => {
      timer = setTimeout(() => {
        if (stopped) return;
        if (document.visibilityState === 'visible' && !drag.current) {
          const p = posRef.current;
          const step = walkStep(!!inWorld);
          const next = inWorld
            ? { x: clamp(p.x + step.dx, 0.16, 0.84), y: clamp(p.y + step.dy, 0.44, 0.78) }
            : { x: clamp(p.x + step.dx, 0.12, 0.88), y: clamp(p.y + step.dy, 0.18, 0.72) };
          posRef.current = next;
          setPos(next);
          const hasWalk = animator.has('walk');
          if (hasWalk) animator.play('walk');
          else setWalking(true);
          if (walkTimer) clearTimeout(walkTimer);
          walkTimer = setTimeout(() => {
            if (stopped) return;
            if (hasWalk) {
              if (animator.current === 'walk') animator.play(defaultAnim);
            } else {
              setWalking(false);
            }
          }, WALK_DURATION_MS);
        }
        schedule();
      }, nextWalkDelay());
    };
    schedule();
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      if (walkTimer) clearTimeout(walkTimer);
      setWalking(false);
    };
  }, [inst.walk, chatOpen, hiding, inWorld, animator, defaultAnim]);

  // auto 触发：对话结束 → 播 hi（无则 click / idle）。气泡开着/躲猫猫时跳过。
  useEffect(() => {
    const handler = (): void => {
      if (chatOpen || hiding || !autoReact || drag.current) return;
      if (document.visibilityState !== 'visible') return;
      animator.play(animator.has('hi') ? 'hi' : 'click');
    };
    return subscribeAutoReact(handler);
  }, [autoReact, animator, chatOpen, hiding]);

  // 自动随机动作：空闲一段时间后自动播一个非 idle 动作（不用点）。走路/聊天/躲猫猫/拖拽/后台时暂停。
  useEffect(() => {
    if (!autoReact || chatOpen || hiding) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let resetTimer: ReturnType<typeof setTimeout> | null = null;
    let stopped = false;
    const AUTO_MIN = 18000; // 18s
    const AUTO_MAX = 35000; // 35s
    const randDelay = (): number => AUTO_MIN + Math.random() * (AUTO_MAX - AUTO_MIN);
    const pickAction = (): string => {
      // 候选优先用形象 manifest 的 autoActions；缺省回退所有非 idle/walk 动画
      const named = char?.autoActions ?? [];
      const candidates: string[] = [];
      if (named.length) {
        for (const a of named) if (animator.has(a)) candidates.push(a);
      } else {
        for (const a of animator.names()) candidates.push(a);
      }
      // 排除 walk（游走已单独处理）和当前动画
      const pool = candidates.filter((a) => a !== 'walk' && a !== animator.current);
      if (!pool.length) return animator.has('hi') ? 'hi' : (pool[0] ?? 'idle');
      return pool[Math.floor(Math.random() * pool.length)];
    };
    const schedule = (): void => {
      timer = setTimeout(() => {
        if (stopped) return;
        if (document.visibilityState === 'visible' && !drag.current && !walking) {
          const action = pickAction();
          animator.play(action);
          // 非 loop 动画（hi/click）播完自动回 idle；loop 动画（pout）需手动切回
          const meta = char?.animations?.[action];
          const loops = !!meta?.loop;
          if (loops) {
            if (resetTimer) clearTimeout(resetTimer);
            resetTimer = setTimeout(() => {
              if (!stopped && animator.current === action) animator.play(defaultAnim);
            }, 2600);
          }
        }
        schedule();
      }, randDelay());
    };
    schedule();
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      if (resetTimer) clearTimeout(resetTimer);
    };
  }, [autoReact, chatOpen, hiding, animator, char, defaultAnim, walking, drag]);

  // 切换形象（实例 id 变化）时清掉旧动画，回到默认
  useEffect(() => { animator.play(defaultAnim); }, [inst.id, animator, defaultAnim]);

  // 真遮挡（层次=藏到内容后）：按她身下实际的文字行/实底组件算 SVG 蒙版。
  // 2026-12-02 性能整改：原实现 800ms setInterval 无条件全页采样 + scroll/resize
  // 直接触发同步重算，每轮 TreeWalker 最多 400 文本节点 + Range.getClientRects
  // 强制布局，多形象同屏线性叠加，是交互卡顿的主因。现改为：
  //  - 轮询兜底降到 2400ms（蒙版变化大多由滚动/拖动触发，事件已覆盖）
  //  - scroll/resize 改 rAF 节流（每帧最多算一次，滚动高帧率下不再连环重算）
  //  - 空闲时跳过：元素不在视口内直接 clear + return
  // 面对面聊天/躲猫猫/世界场景里不做。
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
    let raf = 0;
    const run = (): void => {
      if (!alive) return;
      raf = 0;
      const ok = applyOcclusion(el);
      setMasked((prev) => (prev === ok ? prev : ok));
    };
    const schedule = (): void => {
      if (!alive || raf) return;
      raf = requestAnimationFrame(run);
    };
    run();
    const timer = setInterval(run, 2400);
    window.addEventListener('scroll', schedule, { capture: true, passive: true });
    window.addEventListener('resize', schedule, { passive: true });
    return () => {
      alive = false;
      clearInterval(timer);
      if (raf) cancelAnimationFrame(raf);
      window.removeEventListener('scroll', schedule, true);
      window.removeEventListener('resize', schedule);
      clearOcclusion(el);
    };
  }, [inst.layer, inWorld, hiding, pos.x, pos.y, size]);

  const toggleHi = (): void => animator.play(animator.has('hi') ? 'hi' : 'click');

  const startDrag = (e: React.PointerEvent): void => {
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    try { (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); } catch { /* 忽略 */ }
    // 第二根手指落下 = 进入双指缩放，取消拖动
    if (pointers.current.size >= 2) {
      const [a, b] = [...pointers.current.values()];
      drag.current = null;
      setDragging(false);
      pinch.current = { dist: Math.hypot(a.x - b.x, a.y - b.y) || 1, scale: scaleRef.current };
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
      const next = Math.round(clamp(p.scale * (dist / p.dist), SCALE_MIN, SCALE_MAX) * 100) / 100;
      scaleRef.current = next;
      setScalePx(next);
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
        props.onResize(inst.id, scaleRef.current);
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

  /** 菜单里的加减按钮：按 0.1 步进并立即落盘 */
  const stepSize = (dir: 1 | -1): void => {
    const next = Math.round(clamp(scaleRef.current + dir * 0.1, SCALE_MIN, SCALE_MAX) * 100) / 100;
    scaleRef.current = next;
    setScalePx(next);
    props.onResize(inst.id, next);
  };

  const onClickBody = (): void => {
    if (justDragged.current) { justDragged.current = false; return; }
    // 躲猫猫中被找到：结束躲藏 + 打招呼
    if (hiding) { props.onFound(inst.id); toggleHi(); return; }
    // 点本体 = 随机播一个动作 + 浮起三点菜单（对话只在三点菜单里）
    setKebabOpen((v) => !v);
    if (!kebabOpen) animator.play(animator.has('click') ? 'click' : 'hi');
  };

  const classes = [
    'pet-buddy',
    narrow ? 'pet-narrow' : '',
    dragging ? 'dragging' : '',
    inst.layer === 'behind' ? 'behind' : '',
    hiding ? 'pet-hiding' : '',
    inWorld ? 'pet-in-world' : '',
    walking && !animator.has('walk') ? 'pet-walking' : '',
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
                <span>{Math.round(scalePx * 100)}%</span>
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
            <PetSprite frames={frames} index={frame.index} size={size} />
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
          persona={inst.persona || char?.persona || ''}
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
