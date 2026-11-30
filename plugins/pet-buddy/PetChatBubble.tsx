/**
 * PetChatBubble：桌宠就地对话气泡（极简版，2026-11-30 收敛）。
 *
 * 形态按用户定稿：一条用户消息=一个气泡，一条 AI 回复=一个气泡，贴桌宠头顶/旁边
 * 「最空」的一侧，绝不压住她本体；半透明玻璃 + 金细边、无背景块，尽量少遮挡。
 * 内容只保留「回复区 + 输入框」两框，输入框 textarea 自动增高（Enter 发送、Shift+Enter 换行）。
 *
 * 消息渲染/发送/流式全部经 petChat 门面复用 chat-lite 对话引擎（零重造），本组件只是
 * 挂在桌宠旁的输入/展示 UI。portal 到宿主 overlay.root（视口锚点，不随面板滚动漂移）。
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ensurePetChat, sendToPetChat, petChatSnapshot, subscribePetChat, petChatStreaming,
  type PetChatMessage,
} from './petChat';
import type { SlotHostApi } from '@sdk';

export interface BubbleProps {
  hostApi: SlotHostApi | null;
  overlayRoot: HTMLElement | null;
  petId: string;
  title: string;
  persona: string;
  memoryScope: string;
  modelId: string;
  workspaceId: string;
  pos: { x: number; y: number };
  /** 桌宠当前边长（px），用于算避让距离，保证气泡不压本体 */
  size: number;
  narrow: boolean;
  onClose: () => void;
}

type Placement = { left: number; top: number };
const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

export function PetChatBubble(props: BubbleProps): JSX.Element | null {
  const {
    hostApi, overlayRoot, petId, title, persona, memoryScope: scope, modelId, workspaceId,
    pos, size, narrow, onClose,
  } = props;
  const [sid, setSid] = useState<string | null>(null);
  const [msgs, setMsgs] = useState<PetChatMessage[]>([]);
  const [draft, setDraft] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [placement, setPlacement] = useState<Placement | null>(null);
  const [tick, setTick] = useState(0);
  const boxRef = useRef<HTMLDivElement | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const taRef = useRef<HTMLTextAreaElement | null>(null);
  // 关闭按钮不占布局；点桌宠本体/ESC 关（见 index.tsx 与下方键盘监听），ref 保持最新回调。
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  // 建/复用会话 + 订阅消息变化。会话按 petId 定位（kind='pet'），
  // 切换形象只是换一条会话、各自持久化，关气泡再开会读回同一条，不丢记录。
  useEffect(() => {
    let id: string | null = null;
    try {
      id = ensurePetChat(hostApi, petId, title, persona, scope, modelId, workspaceId);
    } catch {
      id = null; // 桥版本不匹配等异常不能让整只气泡崩掉（崩了就变成「点对话没反应」）
    }
    setSid(id);
    if (!id) return;
    const refresh = (): void => {
      setMsgs(petChatSnapshot(id as string));
      setStreaming(petChatStreaming(id as string));
    };
    refresh();
    const off = subscribePetChat(id, refresh);
    return () => { off(); };
  }, [hostApi, petId, title, persona, scope, modelId, workspaceId]);

  // 打开即聚焦输入框（手机上会直接弹键盘），省掉「点了对话还要再点一次输入框」
  useEffect(() => {
    const ta = taRef.current;
    if (!ta) return;
    const t = setTimeout(() => { try { ta.focus({ preventScroll: true }); } catch { /* 忽略 */ } }, 60);
    return () => clearTimeout(t);
  }, []);

  // 新消息自动滚到底
  useEffect(() => {
    const el = bodyRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [msgs]);

  // textarea 自动增高（1~3 行）
  useEffect(() => {
    const ta = taRef.current;
    if (!ta) return;
    ta.style.height = 'auto';
    ta.style.height = `${Math.max(40, Math.min(ta.scrollHeight, 74))}px`;
  }, [draft]);

  // ESC 关闭（鼠标/触屏关靠点桌宠本体，见 index.tsx）
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => { if (e.key === 'Escape') onCloseRef.current(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // 视口变化时重算避让位置
  useEffect(() => {
    const onResize = (): void => setTick((t) => t + 1);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // 按桌宠实时位置挑最空一侧贴上去，绝不压本体：
  // 候选 = 头顶 / 右 / 左 / 下，优先选完整落在可视区（避开顶栏与底部输入区）且离人最近的一侧。
  useLayoutEffect(() => {
    const el = boxRef.current;
    if (!el || typeof window === 'undefined') return;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const bw = el.offsetWidth;
    const bh = el.offsetHeight;
    if (!bw || !bh) return;
    const pad = 8;
    const px = pos.x * vw;
    const py = pos.y * vh;
    // 形象可以被调到很大（最大 3000px）；避让距离按视口收一下，别把她推到屏幕外
    const half = Math.min(size / 2 + 10, Math.min(vw, vh) * 0.45);
    const topLimit = narrow ? 56 : 52;
    const bottomLimit = vh - (narrow ? 84 : 40);
    const cand: Array<{ l: number; t: number }> = [
      { l: px - bw / 2, t: py - half - bh - pad }, // 头顶
      { l: px + half + pad, t: py - bh / 2 },      // 右
      { l: px - half - bw - pad, t: py - bh / 2 }, // 左
      { l: px - bw / 2, t: py + half + pad },      // 下
    ];
    let best = cand[0];
    let bestScore = -Infinity;
    cand.forEach((c) => {
      const fits = c.l >= pad && c.l + bw <= vw - pad && c.t >= topLimit && c.t + bh <= bottomLimit;
      const score = fits
        ? 1000 - (Math.abs(c.l - px) + Math.abs(c.t - py)) / 10
        : -Math.abs(c.l - px) / 10 - Math.abs(c.t - py) / 10;
      if (score > bestScore) { bestScore = score; best = c; }
    });
    const left = clamp(best.l, pad, Math.max(pad, vw - bw - pad));
    const top = clamp(best.t, topLimit, Math.max(topLimit, bottomLimit - bh));
    setPlacement((p) => (p && p.left === left && p.top === top ? p : { left, top }));
  }, [msgs, pos.x, pos.y, size, narrow, tick, overlayRoot]);

  const submit = (): void => {
    const text = draft.trim();
    if (!sid || !text) return;
    setDraft('');
    void sendToPetChat(sid, text).catch(() => undefined);
  };

  if (!overlayRoot) return null;

  // 首帧先给一个「一定看得见」的兜底位置（右侧居中），测量完成后立即切到避让位。
  // 不再挪到 -9999：万一测量异常，输入框也必须在屏幕上。
  const style: React.CSSProperties = placement
    ? { left: placement.left, top: placement.top }
    : narrow
      ? { left: 12, top: '36%' }
      : { right: 24, top: '38%' };

  return createPortal(
    <div
      className="pet-chat"
      ref={boxRef}
      style={style}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <button
        className="pet-chat-close"
        onClick={(e) => { e.stopPropagation(); onClose(); }}
        aria-label={`关闭${title}对话`}
        title="关闭"
      >
        ✕
      </button>
      <div className="pet-chat-body" ref={bodyRef}>
        {msgs.length === 0 && <div className="pet-chat-empty">说点什么吧～</div>}
        {msgs.map((m) => (
          <div key={m.id} className={`pet-chat-msg ${m.role === 'user' ? 'mine' : 'theirs'}`}>
            <span className="pet-chat-bubble-text">{m.text || (m.streaming ? '…' : '')}</span>
          </div>
        ))}
        {streaming && <div className="pet-chat-typing">…</div>}
      </div>
      <div className="pet-chat-input">
        <textarea
          ref={taRef}
          rows={1}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submit(); }
          }}
          placeholder={sid ? `和${title}说…` : '对话引擎未就绪，刷新页面试试'}
          aria-label={`发给${title}的消息`}
        />
        <button onClick={submit} disabled={!draft.trim() || !sid} aria-label="发送">发送</button>
      </div>
    </div>,
    overlayRoot,
  );
}
