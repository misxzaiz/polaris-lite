/**
 * session-fab 插件：可拖动贴边的对话目录悬浮球（overlay-global 容器贡献，纯前端）。
 *
 * 背景（2026-12-07 小陈提出）：手机端对话目录藏在抽屉里，边聊边翻不顺手；
 * 需要一个常驻悬浮球——可拖到任意边缘、松手吸附、静置半隐藏，点击展开目录卡。
 *
 * 数据面（零 chat-lite 源码依赖）：
 * - 会话列表：GET /api/chat/sessions（同源 cookie，30s 轮询 + 展开时刷新）；
 * - 当前会话：window[__PLITE_SESSION_ACTIVE__] 只读桥（chat-lite 维护）；
 * - 切换会话：派发 CustomEvent(CHANNEL_SESSION_INTENT)（notification-center 同款）。
 *
 * 交互纪律：
 * - pointerdown→up 位移 < 8px 判定为「点击」（展开/收起目录），否则是拖动；
 * - 松手吸附最近边（left/right/bottom 三向），位置持久化 localStorage；
 * - 静置 2.5s 半隐藏（贴边瘦身为小胶囊），pointerenter / 触摸恢复；
 * - 展开方向跟随贴边：贴左→目录卡向右展开，贴右→向左，贴底→向上。
 */
import { useEffect as useReactEffect, useMemo as useReactMemo, useRef, useState } from 'react';
import type { LitePlugin, SlotHostApi } from '@sdk';
import { CHANNEL_SESSION_ACTIVE, CHANNEL_SESSION_INTENT } from '@sdk';
import './hud.css';

// ── 常量 ─────────────────────────────────────────────────────────

/** 悬浮球直径（px） */
const BALL = 46;
/** 贴边后球心距边缘的最小留白（px） */
const EDGE_PAD = 10;
/** 点击 vs 拖动的位移阈值（px） */
const CLICK_SLOP = 8;
/** 静置半隐藏延时（ms） */
const IDLE_HIDE_MS = 2500;
/** 目录卡宽度（px） */
const PANEL_W = 272;
/** 目录卡最大高度（px，视口内自适应） */
const PANEL_MAX_H = 420;
/** 位置持久化键 */
const POS_KEY = 'session-fab.pos.v1';
/** 列表轮询间隔（ms） */
const POLL_MS = 30_000;

type Edge = 'left' | 'right' | 'bottom';
interface FabPos { x: number; y: number }

interface SessionRow {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  msgCount: number;
  lastMsgPreview: string;
}

// ── 状态 ─────────────────────────────────────────────────────────

interface FabState {
  rows: SessionRow[];
  activeId: string | null;
  running: Record<string, unknown>;
}
let state: FabState = { rows: [], activeId: null, running: {} };
const subs = new Set<() => void>();
function notify(): void { subs.forEach((fn) => fn()); }
function subscribe(fn: () => void): () => void { subs.add(fn); return () => { subs.delete(fn); }; }
function getState(): FabState { return state; }
function patch(p: Partial<FabState>): void { state = { ...state, ...p }; notify(); }

/** 当前活跃会话桥读取（chat-lite 维护，结构 { sessionId, title }） */
function readActiveId(): string | null {
  const bridge = (window as unknown as Record<string, unknown>)[CHANNEL_SESSION_ACTIVE] as
    | { sessionId?: string | null }
    | undefined;
  return bridge?.sessionId ?? null;
}

/** 拉取会话索引（同源 cookie；失败静默——下次轮询/展开重试） */
async function fetchIndex(): Promise<void> {
  try {
    const resp = await fetch('/api/chat/sessions', { credentials: 'include' });
    if (!resp.ok) return;
    const body = (await resp.json()) as {
      data?: { sessions?: SessionRow[]; running?: Record<string, unknown> };
      sessions?: SessionRow[];
      running?: Record<string, unknown>;
    };
    const data = body.data ?? body;
    const rows = Array.isArray(data.sessions) ? data.sessions : [];
    // 列表按创建时间倒序（与侧栏口径一致）；过滤桌宠/小屋专属会话
    const visible = rows
      .filter((s) => s && s.id && !String(s.id).startsWith('house-'))
      .sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
    patch({ rows: visible, running: data.running ?? state.running });
  } catch {
    /* 网络不可达：静默，保持上次数据 */
  }
}

/** 切换会话：经 CHANNEL_SESSION_INTENT 意图事件（chat-lite 消费 → setActive） */
function switchSession(sessionId: string): void {
  window.dispatchEvent(new CustomEvent(CHANNEL_SESSION_INTENT, { detail: { sessionId } }));
}

/** 显示标题：'新会话' 回退首条消息预览前 18 字（对齐 SessionSidebar.displayTitle） */
function displayTitle(s: SessionRow): string {
  if (s.title && s.title !== '新会话') return s.title;
  const first = (s.lastMsgPreview ?? '').trim();
  return first ? first.slice(0, 18) : '新会话';
}

// ── 分组（与侧栏同口径：今天 / 7 天内 / 更早） ────────────────────

type Bucket = 'today' | 'week' | 'older';
function bucketOf(ts: number): Bucket {
  const startOfDay = new Date();
  startOfDay.setHours(0, 0, 0, 0);
  if (ts >= startOfDay.getTime()) return 'today';
  if (ts >= Date.now() - 7 * 86_400_000) return 'week';
  return 'older';
}
const BUCKET_LABEL: Record<Bucket, string> = { today: '今天', week: '7 天内', older: '更早' };

// ── 悬浮球组件 ───────────────────────────────────────────────────

function FabBall(): JSX.Element {
  const [, force] = useState(0);
  useReactEffect(() => subscribe(() => force((n) => n + 1)), []);
  const st = getState();

  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [hidden, setHidden] = useState(false); // 静置半隐藏

  /** 球位置（视口坐标，球心）与贴边 */
  const [pos, setPos] = useState<FabPos>(() => {
    // 初始：右下角（safe-area 由 CSS env() 兜底，这里先给保守值）
    const saved = (() => { try { return JSON.parse(localStorage.getItem(POS_KEY) ?? 'null') as FabPos | null; } catch { return null; } })();
    if (saved && Number.isFinite(saved.x) && Number.isFinite(saved.y)) return saved;
    return { x: window.innerWidth - BALL / 2 - EDGE_PAD - 8, y: window.innerHeight - BALL / 2 - EDGE_PAD - 16 };
  });
  const [edge, setEdge] = useState<Edge>('right');
  const [dragging, setDragging] = useState(false);

  const idleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const posRef = useRef(pos);
  posRef.current = pos;

  /** 依据位置计算贴边 */
  const edgeOf = (p: FabPos): Edge => {
    const dl = p.x, dr = window.innerWidth - p.x, db = window.innerHeight - p.y;
    const min = Math.min(dl, dr, db);
    if (min === dr) return 'right';
    if (min === db) return 'bottom';
    return 'left';
  };

  /** 位置夹取到视口内并吸附最近边 */
  const snap = (p: FabPos): { pos: FabPos; edge: Edge } => {
    const margin = BALL / 2 + EDGE_PAD;
    const x = Math.min(Math.max(p.x, margin), window.innerWidth - margin);
    const y = Math.min(Math.max(p.y, margin + 8), window.innerHeight - margin - 8);
    const e = edgeOf({ x, y });
    const cx = e === 'left' ? margin : e === 'right' ? window.innerWidth - margin : x;
    const cy = e === 'bottom' ? window.innerHeight - margin - 8 : y;
    return { pos: { x: cx, y: cy }, edge: e };
  };

  // 初始化：读活跃会话 + 首拉列表 + 轮询 + 标题桥监听
  useReactEffect(() => {
    patch({ activeId: readActiveId() });
    void fetchIndex();
    const poll = setInterval(() => { void fetchIndex(); }, POLL_MS);
    const onActive = (): void => patch({ activeId: readActiveId() });
    window.addEventListener('storage', onActive);
    // activeId 变化不经 storage 事件（同页写入），用轻量间隔兜底监听
    const tick = setInterval(onActive, 1500);
    return () => { clearInterval(poll); clearInterval(tick); window.removeEventListener('storage', onActive); };
  }, []);

  // 静置半隐藏：任何交互后重置计时
  const armIdle = (): void => {
    if (idleTimer.current) clearTimeout(idleTimer.current);
    idleTimer.current = setTimeout(() => { if (!open) setHidden(true); }, IDLE_HIDE_MS);
  };
  useReactEffect(() => {
    armIdle();
    return () => { if (idleTimer.current) clearTimeout(idleTimer.current); };
  }, [open]);

  // ── 拖动（pointer events，统一鼠标/触摸） ──
  const drag = useRef<{ startX: number; startY: number; moved: boolean } | null>(null);

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>): void => {
    if (open) return; // 展开态由面板自身处理点击，球不响应拖动
    (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
    drag.current = { startX: e.clientX, startY: e.clientY, moved: false };
    setHidden(false);
    setDragging(true);
    armIdle();
  };
  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>): void => {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.startX, dy = e.clientY - d.startY;
    if (!d.moved && Math.hypot(dx, dy) < CLICK_SLOP) return; // 未过阈值仍算点击候选
    d.moved = true;
    setPos(snap({ x: posRef.current.x + (e.movementX || dx * 0.35), y: posRef.current.y + (e.movementY || dy * 0.35) }).pos);
  };
  const onPointerUp = (): void => {
    const d = drag.current;
    drag.current = null;
    setDragging(false);
    if (!d) return;
    if (!d.moved) {
      // 点击：展开/收起
      if (open) { setOpen(false); }
      else { void fetchIndex(); setOpen(true); }
      armIdle();
      return;
    }
    // 拖动结束：吸附 + 持久化
    const s = snap(posRef.current);
    setPos(s.pos); setEdge(s.edge);
    try { localStorage.setItem(POS_KEY, JSON.stringify(s.pos)); } catch { /* 隐私模式忽略 */ }
    armIdle();
  };

  // edge 变化时同步（拖动中不刷 state，松手时已 set；初始也校正一次）
  useReactEffect(() => { setEdge(edgeOf(posRef.current)); }, []);

  const doRefresh = async (): Promise<void> => {
    setRefreshing(true);
    try { await fetchIndex(); } finally { setRefreshing(false); }
  };

  const onPick = (id: string): void => {
    switchSession(id);
    setOpen(false);
    armIdle();
  };

  // ── 目录卡定位：跟随贴边 ──
  const panelStyle = useReactMemo<React.CSSProperties>(() => {
    const vh = window.innerHeight;
    const maxH = Math.min(PANEL_MAX_H, vh - 120);
    if (edge === 'left') {
      return { left: pos.x + BALL / 2 + 8, bottom: Math.max(12, vh - pos.y - PANEL_MAX_H / 2), maxHeight: maxH };
    }
    if (edge === 'right') {
      return { right: window.innerWidth - pos.x + BALL / 2 + 8, bottom: Math.max(12, vh - pos.y - PANEL_MAX_H / 2), maxHeight: maxH };
    }
    return { left: Math.max(12, Math.min(pos.x - PANEL_W / 2, window.innerWidth - PANEL_W - 12)), bottom: vh - pos.y + BALL / 2 + 8, maxHeight: maxH };
  }, [edge, pos, open]);

  // 搜索过滤
  const q = query.trim().toLowerCase();
  const filtered = useReactMemo(() => {
    const visible = st.rows;
    if (!q) return visible;
    return visible.filter((s) => `${s.title} ${s.lastMsgPreview ?? ''}`.toLowerCase().includes(q));
  }, [st.rows, q]);

  const grouped = useReactMemo(() => {
    const map: Record<Bucket, SessionRow[]> = { today: [], week: [], older: [] };
    for (const s of filtered) map[bucketOf(s.createdAt ?? 0)].push(s);
    return map;
  }, [filtered]);

  const runningCount = Object.keys(st.running ?? {}).length;
  const activeRunning = st.activeId ? (st.running as Record<string, unknown>)[st.activeId] : undefined;

  return (
    <div className={`sfab-root sfab-e-${edge}${hidden ? ' sfab-hidden' : ''}${open ? ' sfab-open' : ''}${dragging ? ' sfab-dragging' : ''}`}>
      {/* 遮罩：展开时覆盖全屏，点击收起 */}
      {open && <div className="sfab-mask" onClick={() => { setOpen(false); armIdle(); }} />}

      {/* 目录卡 */}
      {open && (
        <div className="sfab-panel" style={panelStyle} role="dialog" aria-label="对话目录">
          <div className="sfab-panel-head">
            <span className="sfab-panel-title">对话目录</span>
            <button
              type="button"
              className={`sfab-refresh${refreshing ? ' spinning' : ''}`}
              aria-label="刷新会话列表"
              onClick={() => void doRefresh()}
            >
              <svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M20 12a8 8 0 1 1-2.34-5.66M20 4v4h-4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>
            </button>
          </div>
          <input
            className="sfab-search"
            type="search"
            placeholder="搜索会话…"
            aria-label="搜索会话"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <div className="sfab-list">
            {st.rows.length === 0 && (
              <div className="sfab-empty"><strong>尚无对话记录</strong><span>从一个想法开始。</span></div>
            )}
            {st.rows.length > 0 && filtered.length === 0 && (
              <div className="sfab-empty"><strong>无匹配会话</strong><span>换个关键词试试。</span></div>
            )}
            {(['today', 'week', 'older'] as Bucket[]).map((b) =>
              grouped[b].length > 0 ? (
                <div key={b} className="sfab-group">
                  <div className="sfab-group-label">{BUCKET_LABEL[b]}</div>
                  {grouped[b].map((s) => {
                    const run = (st.running as Record<string, unknown>)[s.id];
                    return (
                      <div
                        key={s.id}
                        className={`sfab-item${s.id === st.activeId ? ' active' : ''}`}
                        onClick={() => onPick(s.id)}
                        role="button"
                        tabIndex={0}
                        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') onPick(s.id); }}
                      >
                        <span className="sfab-item-title">{displayTitle(s)}</span>
                        {run ? <span className="sfab-run-badge"><i />执行中</span>
                          : s.id === st.activeId && activeRunning ? null : null}
                        <span className="sfab-item-count">{s.msgCount ?? 0}</span>
                      </div>
                    );
                  })}
                </div>
              ) : null,
            )}
          </div>
        </div>
      )}

      {/* 悬浮球本体 */}
      <div
        className="sfab-ball"
        style={{ left: pos.x - BALL / 2, top: pos.y - BALL / 2, width: BALL, height: BALL }}
        role="button"
        tabIndex={0}
        aria-label={open ? '收起对话目录' : '展开对话目录'}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setOpen((v) => !v); } }}
      >
        {open ? (
          <svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /></svg>
        ) : (
          <svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M4 6h16M4 12h11M4 18h16" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" /></svg>
        )}
        {runningCount > 0 && !open && <span className="sfab-dot" title={`${runningCount} 个会话执行中`} />}
      </div>
    </div>
  );
}

// ── 插件声明 ─────────────────────────────────────────────────────

export const sessionFabPlugin: LitePlugin = {
  manifest: {
    id: 'session-fab',
    name: '对话目录悬浮球',
    version: '0.1.0',
    capabilities: [],
    provides: [],
    events: [],
    contributes: {
      containers: [{ container: 'overlay-global', component: 'FabBall', order: 90 }],
    },
  },
  setup(_api: SlotHostApi) {
    /* 无需 setup：组件自管理轮询与事件桥 */
  },
};

export { FabBall };
export default sessionFabPlugin;
