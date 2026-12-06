/**
 * 多窗口布局（2026-12-07）：把 openIds 里的每个会话渲染成独立「窗口」，
 * 每窗 = 消息流（MessageStream sessionId 参数化）+ 输入区（ChatInput sessionId 参数化）。
 *
 * 设计要点：
 * - 宽屏（≥900px）：flex 并排；**每窗宽度可配置**——拖拽窗格间分隔条调整（140px~60%），
 *   比例持久化到 localStorage（chat-lite.winwidths.v1），刷新不丢。
 * - 窄屏：一屏一窗横向滑动切换（scroll-snap），顶部胶囊指示当前窗。
 * - 窗口标题栏：会话标题 + 状态点（生成中/就绪）+ 关闭按钮（closeWindow：退回历史，不删数据）。
 * - 数据一致性：消息与流式状态全在 store 按 sessionId 持有，窗口只是视图——
 *   切走/关闭再回来，记录与滚动位置不丢；同会话只有一个在途流（后端 run 约束）。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useSessionStore, isToolCard } from './store';
import { MessageStream } from './MessageStream';
import { ChatInput } from './ChatInput';
import { CloseIcon } from './icons';
import './multi-window.css';

/** 每窗宽度持久化（sessionId → flex 增长权重；拖拽只改相对权重，和为 1 归一化） */
const WIN_WIDTHS_KEY = 'chat-lite.winwidths.v1';
/** 窄屏窗口排列方式持久化：stack=同屏堆叠（同时可见多个），swipe=横滑切换（一屏一窗） */
const WIN_MODE_KEY = 'chat-lite.winmode.v1';
function loadWinMode(): 'stack' | 'swipe' {
  try {
    return localStorage.getItem(WIN_MODE_KEY) === 'swipe' ? 'swipe' : 'stack';
  } catch { return 'stack'; }
}
function saveWinMode(m: 'stack' | 'swipe'): void {
  try { localStorage.setItem(WIN_MODE_KEY, m); } catch { /* 隐私模式忽略 */ }
}
function loadWidths(): Record<string, number> {
  try {
    const raw = localStorage.getItem(WIN_WIDTHS_KEY);
    if (!raw) return {};
    const obj = JSON.parse(raw) as unknown;
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return {};
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
      if (typeof v === 'number' && v > 0 && Number.isFinite(v)) out[k] = v;
    }
    return out;
  } catch { return {}; }
}
function saveWidths(w: Record<string, number>): void {
  try { localStorage.setItem(WIN_WIDTHS_KEY, JSON.stringify(w)); } catch { /* 隐私模式忽略 */ }
}

/** 窗口状态徽标：生成中（呼吸点）/ 待确认 / 就绪 */
function WinStatus({ sid }: { sid: string }) {
  const state = useSessionStore((s) => {
    const sess = s.sessions.find((x) => x.id === sid);
    if (!sess) return 'ready' as const;
    const msgs = sess.messages;
    if (msgs.some((m) => !isToolCard(m) && m.streaming)) return 'streaming' as const;
    const awaiting = msgs.some((m) => {
      if (!Array.isArray((m as { blocks?: { type: string; card?: { status?: string } }[] }).blocks)) return false;
      return ((m as { blocks?: { type: string; card?: { status?: string } }[] }).blocks ?? [])
        .some((b) => b.type === 'tool' && b.card?.status === 'awaiting');
    });
    return awaiting ? ('awaiting' as const) : ('ready' as const);
  });
  const label = state === 'streaming' ? '生成中' : state === 'awaiting' ? '待确认' : '就绪';
  return (
    <span className={`mw-status mw-status-${state}`} role="status" aria-label={label}>
      <i aria-hidden="true" />
      <span>{label}</span>
    </span>
  );
}

function WindowChrome({ sid, onClose }: { sid: string; onClose: (id: string) => void }) {
  const title = useSessionStore((s) => {
    const cur = s.sessions.find((x) => x.id === sid);
    if (!cur) return sid;
    return cur.title !== '新会话' ? cur.title : (cur.messages[0]?.content?.slice(0, 18) ?? '新会话');
  });
  return (
    <div className="mw-win-head" data-testid="mw-win-head">
      <WinStatus sid={sid} />
      <span className="mw-win-title" title={title}>{title}</span>
      <button type="button" className="mw-win-close" aria-label="关闭窗口" title="关闭窗口（会话保留在目录）" onClick={() => onClose(sid)}>
        <CloseIcon />
      </button>
    </div>
  );
}

export function MultiWindow() {
  const openIds = useSessionStore((s) => s.openIds);
  const activeId = useSessionStore((s) => s.activeId);
  const closeWindow = useSessionStore((s) => s.closeWindow);
  const focusWindow = useSessionStore((s) => s.focusWindow);
  /** 每窗相对宽度（flex-grow 权重；拖拽分隔条修改，localStorage 持久化） */
  const [widths, setWidths] = useState<Record<string, number>>(() => loadWidths());
  const [narrow, setNarrow] = useState(() => (typeof window !== 'undefined' ? window.innerWidth < 900 : false));
  /** 窄屏排列方式：stack=同屏堆叠（默认，同时可见多个窗口）/ swipe=横滑切换 */
  const [mode, setMode] = useState<'stack' | 'swipe'>(() => loadWinMode());
  const dragRef = useRef<{ id: string; otherId: string; startX: number; startW: number; startW2: number; px: number } | null>(null);
  const trackRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onResize = () => setNarrow(window.innerWidth < 900);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  useEffect(() => { saveWidths(widths); }, [widths]);

  const switchMode = useCallback((m: 'stack' | 'swipe') => {
    setMode(m);
    saveWinMode(m);
  }, []);

  /** 拖拽调宽：取分隔条两侧窗口，按像素增量换算成权重变化（最小 0.08 防拖没） */
  const onDragStart = useCallback((id: string, otherId: string, e: React.PointerEvent) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const el = trackRef.current;
    if (!el) return;
    const total = el.getBoundingClientRect().width;
    const w1 = (widths[id] ?? 1);
    const w2 = (widths[otherId] ?? 1);
    const px = total * (w1 / (w1 + w2));
    dragRef.current = { id, otherId, startX: e.clientX, startW: w1, startW2: w2, px };
    (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
    e.preventDefault();
  }, [widths]);

  const onDragMove = useCallback((e: React.PointerEvent) => {
    const d = dragRef.current;
    const el = trackRef.current;
    if (!d || !el) return;
    const total = el.getBoundingClientRect().width;
    const minPx = 140;
    const delta = e.clientX - d.startX;
    let nextPx = d.px + delta;
    nextPx = Math.max(minPx, Math.min(total - minPx, nextPx));
    // 像素 → 权重（保持另一窗权重不变量纲）：w1/w2 = nextPx/(total-nextPx)
    const w1 = Math.max(0.08, d.startW2 * (nextPx / Math.max(1, total - nextPx)));
    setWidths((cur) => ({ ...cur, [d.id]: w1, [d.otherId]: d.startW2 }));
  }, []);

  const onDragEnd = useCallback(() => { dragRef.current = null; }, []);

  if (openIds.length === 0) return null;

  // 宽屏：等权归一（缺省 1）；窄屏：同屏堆叠或横滑（stack 模式宽度配置不参与）
  const ws = openIds.map((id) => ({ id, w: widths[id] ?? 1 }));
  const sum = ws.reduce((acc, x) => acc + x.w, 0) || 1;
  // 窄屏滑切模式才需要单列横滑轨道；stack 模式窄屏也纵向堆叠全部窗口
  const narrowSwipe = narrow && mode === 'swipe';

  return (
    <div className={`mw-root${narrow ? ' narrow' : ''}`} data-testid="multi-window">
      {narrow && (
        <div className="mw-tabs" role="tablist" aria-label="打开的会话窗口">
          <button
            type="button"
            className={`mw-mode-btn${mode === 'stack' ? ' on' : ''}`}
            aria-pressed={mode === 'stack'}
            title="同屏堆叠：全部窗口上下同时可见"
            onClick={() => switchMode('stack')}
          >
            同屏
          </button>
          <button
            type="button"
            className={`mw-mode-btn${mode === 'swipe' ? ' on' : ''}`}
            aria-pressed={mode === 'swipe'}
            title="横滑切换：一屏一窗，左右滑动"
            onClick={() => switchMode('swipe')}
          >
            滑切
          </button>
          {narrowSwipe && ws.map(({ id }) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={id === activeId}
              className={`mw-tab${id === activeId ? ' on' : ''}`}
              onClick={() => focusWindow(id)}
            >
              <WinStatus sid={id} />
            </button>
          ))}
        </div>
      )}
      <div className={`mw-track${narrowSwipe ? ' narrow' : ' stack'}`} ref={trackRef}>
        {ws.map(({ id, w }, i) => (
          <div
            key={id}
            className={`mw-win${id === activeId ? ' active' : ''}`}
            style={!narrowSwipe ? { flexGrow: w / sum, flexBasis: 0 } : undefined}
            data-sid={id}
          >
            <WindowChrome sid={id} onClose={closeWindow} />
            <div className="mw-win-body">
              <MessageStream sessionId={id} />
              <ChatInput sessionId={id} />
            </div>
            {!narrowSwipe && i < ws.length - 1 && (
              <div
                className="mw-splitter"
                role="separator"
                aria-orientation="vertical"
                aria-label="调整窗口宽度"
                tabIndex={0}
                onPointerDown={(e) => onDragStart(id, ws[i + 1].id, e)}
                onPointerMove={onDragMove}
                onPointerUp={onDragEnd}
                onPointerCancel={onDragEnd}
              />
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
