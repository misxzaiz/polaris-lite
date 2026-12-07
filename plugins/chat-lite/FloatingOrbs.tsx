/**
 * FloatingOrbs：侧边悬浮球（PRD v7，2026-12-07 小陈定稿）。
 *
 * 双迷你球（42px）常驻 overlay-global 容器：
 * - 绿球 = 对话目录：搜索 + 置顶区 + 分页列表（默认 10 条/页，顶部下拉≥40px 自动翻页，
 *   「加载更多」按钮兜底；置顶条目常驻不计入分页；搜索态不分页）。
 * - 蓝球 = 功能菜单：一行三格，打开即展示全部入口（无「更多」二级按钮），
 *   入口多时面板内垂直滚动；入口配置驱动。
 *
 * 拖拽规则（两球同引擎、独立实例）：
 * - 可拖到任意位置停留；仅距左右边缘 ≤56px 时松手吸附贴边（8px 间距，回弹动画）；
 * - 贴边静止 2s 半隐藏（缩进 60%），拖出/点击恢复，非贴边永不隐藏；
 * - 两球同侧垂直间距 <50px 自动上下错开 25px；位置 localStorage 按 key 记忆；
 * - 每球独立展开自己的面板（点谁开谁的）；全局互斥：同一时刻至多一个面板展开。
 *
 * 合规：插件 CSS 禁 position:fixed —— 球体/面板均 position:absolute，
 * 相对 overlay root（宿主 fixed 覆盖层，即视口锚定）定位。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSessionStore } from './store';
import { PinIcon, PencilIcon, TrashIcon, FolderIcon, PlusIcon } from './icons';

/** 悬浮球目录芯：细线对话气泡（统一 SVG，不使用 emoji 字符） */
function DialogIcon() {
  return (
    <svg width={18} height={18} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M21 12a8 8 0 0 1-8 8H5l-2 2V12a8 8 0 0 1 8-8h2a8 8 0 0 1 8 8Z"
        stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
import { WorkspacePicker } from './WorkspacePicker';
import { CHANNEL_PANEL_INTENT, CHANNEL_DRAWER_STATE, CHANNEL_DRAWER_EVENT } from '@sdk';
import { getChatHost } from './index';

/* ── 常量 ─────────────────────────────────────────────────────── */

const BALL = 42;                    // 球直径
const EDGE_PAD = 8;                 // 贴边留白
const SNAP_DIST = 56;               // 球心距边 ≤ 该值才吸附
const TUCK_MS = 2000;               // 贴边静止半隐藏延时
const TUCK_RATIO = 0.6;             // 缩进比例
const CLICK_SLOP = 6;               // 位移阈值（>6px 判拖拽）
const SAME_SIDE_GAP = 50;           // 同侧最小垂直间距
const SPREAD = 25;                  // 同侧冲突上下错开量
const TOP_SAFE = 66;                // 顶部让位（导航栏）
const PAGE_DEFAULT = 10;            // 默认每页条数
const PULL_TRIGGER = 40;            // 下拉翻页触发距离
const PRESS_MS = 500;               // 长按判定
const POS_KEY = 'chat-lite.fab.pos.v1';   // { dir:{x,y}, act:{x,y} }
// 面板宽度唯一事实源（JS 几何与 CSS 必须同值，否则面板会压到球）
const DIR_W = (vw: number) => Math.min(vw * 0.78, 340);  // 目录面板：手机端约 3/4 屏宽
const ACT_W = 240;                                        // 功能面板
const PAGE_KEY = 'chat-lite.fab.pagesize.v1';

/* ── 纯函数（供单测） ─────────────────────────────────────────── */

export interface Pt { x: number; y: number }

/** 视口内夹取（顶让导航、底让工具栏、左右最小 8px） */
export function clampPos(p: Pt, w: number, vw: number, vh: number, bottomSafe = 90): Pt {
  const half = w / 2;
  return {
    x: Math.min(Math.max(p.x, EDGE_PAD + half), Math.max(EDGE_PAD + half, vw - EDGE_PAD - half)),
    y: Math.min(Math.max(p.y, TOP_SAFE + half), Math.max(TOP_SAFE + half, vh - bottomSafe - half)),
  };
}

/** 是否贴边（球心距左/右边缘 ≤56px） */
export function nearEdge(p: Pt, vw: number): boolean {
  return p.x <= SNAP_DIST || vw - p.x <= SNAP_DIST;
}

/** 吸附：贴边时 x 钉到边缘留白处；不贴边原样返回 */
export function snapPos(p: Pt, w: number, vw: number): Pt {
  if (!nearEdge(p, vw)) return p;
  return { x: p.x <= vw / 2 ? EDGE_PAD + w / 2 : vw - EDGE_PAD - w / 2, y: p.y };
}

/** 同侧冲突错开：两球同侧且垂直间距 <50px → 各让 25px */
export function spread(a: Pt, b: Pt, vw: number): [Pt, Pt] {
  const sameSide = (a.x <= vw / 2 && b.x <= vw / 2) || (a.x > vw / 2 && b.x > vw / 2);
  if (!sameSide || Math.abs(a.y - b.y) >= SAME_SIDE_GAP) return [a, b];
  const mid = (a.y + b.y) / 2;
  const upFirst = a.y <= b.y;
  return [
    { x: a.x, y: upFirst ? mid - SPREAD : mid + SPREAD },
    { x: b.x, y: upFirst ? mid + SPREAD : mid - SPREAD },
  ];
}

/** 分页切片 */
export function pageSlice<T>(list: T[], page: number, size: number): T[] {
  return list.slice(0, Math.max(1, page) * size);
}

/** 面板锚定球的几何（2026-12-07 小陈定稿：球在哪，面板就在哪弹出，球保持原位不挪动）。
 *  - 球在右半屏 → 面板向左展开，面板右缘贴球左缘留 GAP；球在左半屏 → 向右展开；
 *  - 垂直方向：面板中心尽量对齐球心，越界则钳回屏内（顶让 TOP_SAFE、底让 bottomSafe）；
 *  - 展开瞬间计算一次，之后拖球面板不跟随（锚定不实时）。
 *  返回面板 left/top（overlay absolute 坐标，即视口坐标）。 */
export const PANEL_GAP = 6;
export function panelGeom(
  ball: Pt,
  panelW: number,
  panelH: number,
  vw: number,
  vh: number,
  bottomSafe = 90,
  gap = PANEL_GAP,
): Pt {
  const ballLeft = ball.x - BALL / 2;
  const ballRight = ball.x + BALL / 2;
  // 球在右半屏 → 面板在其左侧：面板右缘 = 球左缘 - gap
  const leftWhenRight = ballLeft - gap - panelW;
  // 球在左半屏 → 面板在其右侧：面板左缘 = 球右缘 + gap
  const leftWhenLeft = ballRight + gap;
  const left = ball.x > vw / 2 ? leftWhenRight : leftWhenLeft;
  // 垂直：面板顶部往下 1/4 的位置对准球心（2026-12-07 小陈定稿：
  // 点面板时手指多按上半部分内容，锚点取 1/4 处让面板整体偏上、上半区更好按）
  const top = ball.y - panelH / 4;
  const minTop = TOP_SAFE;
  const maxTop = vh - bottomSafe - panelH;
  const clampedY = Math.min(Math.max(top, minTop), Math.max(minTop, maxTop));
  // 防重叠（2026-12-07 功能面板在右缘被球压入面板 → 面板必须整体落在球外侧）：
  // 球在右半屏 → 面板右缘 ≤ 球左缘-gap，放不下则整体左推（面板可更靠内，不压球）；
  // 球在左半屏 → 面板左缘 ≥ 球右缘+gap，放不下则整体右推。
  const maxX = vw - EDGE_PAD - panelW;
  const x = ball.x > vw / 2
    ? Math.min(left, ballLeft - gap - panelW)
    : Math.max(left, ballRight + gap);
  return { x: Math.min(Math.max(x, EDGE_PAD), Math.max(EDGE_PAD, maxX)), y: clampedY };
}

/** 会话过滤（排除桌宠/小屋会话）+ 搜索 */
export function visibleSessions(
  sessions: { id: string; kind?: string; title: string; pinned?: boolean; messages?: { content?: string }[] }[],
  q: string,
): typeof sessions {
  const vis = sessions.filter((s) => s.kind !== 'pet' && !String(s.id ?? '').startsWith('house-'));
  const k = q.trim().toLowerCase();
  if (!k) return vis;
  return vis.filter((s) =>
    `${s.title} ${s.messages?.[0]?.content ?? ''}`.toLowerCase().includes(k));
}

/* ── 拖拽引擎 hook ────────────────────────────────────────────── */

interface DragState { id: number; sx: number; sy: number; ox: number; oy: number; moved: boolean }

function useFabDrag(key: string, ballRef: React.RefObject<HTMLDivElement | null>, onMoved: () => void, defaultRow = 0) {
  const [pos, setPos] = useState<Pt>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(POS_KEY) ?? '{}') as Record<string, Pt>;
      if (saved[key] && Number.isFinite(saved[key].x) && Number.isFinite(saved[key].y)) return saved[key];
    } catch { /* 忽略坏数据 */ }
    // 默认落位：右缘纵向错开（dir 在上、act 在下 58px），避免两球同点重叠
    return { x: window.innerWidth - 60, y: window.innerHeight * 0.55 + defaultRow * 58 };
  });
  const [dragging, setDragging] = useState(false);
  const [tucked, setTucked] = useState(false);
  const drag = useRef<DragState | null>(null);
  const tuckTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const posRef = useRef(pos);
  posRef.current = pos;

  const save = useCallback((p: Pt) => {
    try {
      const all = JSON.parse(localStorage.getItem(POS_KEY) ?? '{}') as Record<string, Pt>;
      all[key] = p;
      localStorage.setItem(POS_KEY, JSON.stringify(all));
    } catch { /* 忽略 */ }
  }, [key]);

  const armTuck = useCallback(() => {
    if (tuckTimer.current) clearTimeout(tuckTimer.current);
    tuckTimer.current = setTimeout(() => {
      const el = ballRef.current;
      const p = posRef.current;
      // 仅贴边（且不在拖拽中）才半隐藏
      if (el && !drag.current && nearEdge(p, window.innerWidth)) setTucked(true);
    }, TUCK_MS);
  }, [ballRef]);

  const disarmTuck = useCallback(() => {
    if (tuckTimer.current) { clearTimeout(tuckTimer.current); tuckTimer.current = null; }
    setTucked(false);
  }, []);

  const onPointerDown = useCallback((e: React.PointerEvent) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    drag.current = { id: e.pointerId, sx: e.clientX, sy: e.clientY, ox: posRef.current.x, oy: posRef.current.y, moved: false };
    try { (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); } catch { /* 忽略 */ }
    setDragging(true);
    setTucked(false);
    disarmTuck();
    if (navigator.vibrate) try { navigator.vibrate(8); } catch { /* 忽略 */ }
  }, [disarmTuck]);

  const onPointerMove = useCallback((e: React.PointerEvent) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    const dx = e.clientX - d.sx, dy = e.clientY - d.sy;
    if (!d.moved && Math.hypot(dx, dy) <= CLICK_SLOP) return;
    d.moved = true;
    setPos(clampPos({ x: d.ox + dx, y: d.oy + dy }, BALL, window.innerWidth, window.innerHeight));
  }, []);

  const endDrag = useCallback((e: React.PointerEvent) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    drag.current = null;
    setDragging(false);
    if (d.moved) {
      const snapped = snapPos(clampPos({ x: posRef.current.x, y: posRef.current.y }, BALL, window.innerWidth, window.innerHeight), BALL, window.innerWidth);
      setPos(snapped);
      save(snapped);
      onMoved();
      armTuck();
    }
    return d.moved; // false = 视为点击
  }, [armTuck, onMoved, save]);

  useEffect(() => { armTuck(); return () => { if (tuckTimer.current) clearTimeout(tuckTimer.current); }; }, [armTuck]);

  return { pos, setPos, save, dragging, tucked, disarmTuck, armTuck, handlers: { onPointerDown, onPointerMove, onPointerUp: endDrag, onPointerCancel: endDrag } };
}

/* ── 会话菜单（复用侧栏能力：置顶/重命名/清空/删除/工作区） ───── */

function SessionActionSheet(props: {
  sessionId: string | null;
  /** 触发位置（⋮ 按钮或长按点的视口坐标）：菜单贴它弹出，不再从屏幕底部升 */
  anchor?: { x: number; y: number } | null;
  onClose: () => void;
  onRename: (id: string) => void;
  onWorkspace: (id: string) => void;
}) {
  const sessions = useSessionStore((s) => s.sessions);
  const togglePin = useSessionStore((s) => s.togglePinSession);
  const deleteSession = useSessionStore((s) => s.deleteSession);
  const s = sessions.find((x) => x.id === props.sessionId);
  if (!props.sessionId || !s) return null;
  const title = s.title !== '新会话' ? s.title : (s.messages?.[0]?.content?.slice(0, 18) ?? '新会话');
  const act = (fn: () => void) => () => { fn(); props.onClose(); };
  // 锚点定位：菜单中心贴触发点，触边内收（视口坐标 → overlay absolute）
  const AW = 208; const AH = 236; // 近似尺寸，用于夹取
  const ax = Math.min(Math.max(props.anchor?.x ?? window.innerWidth / 2, AW / 2 + 8), window.innerWidth - AW / 2 - 8);
  const ay = Math.min(Math.max(props.anchor?.y ?? window.innerHeight / 2, AH / 2 + 70), window.innerHeight - AH / 2 - 96);
  // 2026-12-07 修复：不再 portal 到 #plite-overlay-root——目录面板渲染在 overlay-global
  // 容器（与 overlay-root 同为 fixed z-60，但 DOM 靠后），portal 过去的菜单会被面板盖住。
  // 改为内联渲染在面板之后（同一 fixed 定位上下文，z-70/71 盖过面板 z-55）。
  return (
    <>
      <div className="forb-mask" onClick={props.onClose} />
      <div className="forb-sheet forb-sheet-float" role="menu" aria-label="会话操作"
        style={{ left: ax - AW / 2, top: ay - AH / 2, width: AW }}>
        <div className="forb-sheet-title">{title}</div>
        <div className="forb-sheet-grid">
          <button type="button" className="forb-cell" onClick={act(() => togglePin(s.id))}>
            <span className="forb-cell-ic"><PinIcon filled={s.pinned} /></span>
            <span className="forb-cell-lb">{s.pinned ? '取消置顶' : '置顶'}</span>
          </button>
          <button type="button" className="forb-cell" onClick={act(() => props.onRename(s.id))}>
            <span className="forb-cell-ic"><PencilIcon /></span><span className="forb-cell-lb">重命名</span>
          </button>
          <button type="button" className="forb-cell" onClick={act(() => props.onWorkspace(s.id))}>
            <span className="forb-cell-ic"><FolderIcon /></span><span className="forb-cell-lb">工作目录</span>
          </button>
          <button type="button" className="forb-cell danger" onClick={act(() => { if (window.confirm(`确定删除「${title}」？删除后不可恢复。`)) deleteSession(s.id); })}>
            <span className="forb-cell-ic"><TrashIcon /></span><span className="forb-cell-lb">删除</span>
          </button>
        </div>
        <button type="button" className="forb-sheet-cancel" onClick={props.onClose}>取消</button>
      </div>
    </>
  );
}

/* ── 对话目录面板 ─────────────────────────────────────────────── */

function DirectoryPanel(props: { onClose: () => void; onLeft: boolean; anchor: Pt }) {
  const sessions = useSessionStore((s) => s.sessions);
  const activeId = useSessionStore((s) => s.activeId);
  const runningLoops = useSessionStore((s) => s.runningLoops);
  const setActive = useSessionStore((s) => s.setActive);
  const createSession = useSessionStore((s) => s.createSession);
  const renameSession = useSessionStore((s) => s.renameSession);
  const [q, setQ] = useState('');
  const [size, setSize] = useState<number>(() => {
    const v = Number(localStorage.getItem(PAGE_KEY));
    return v === 20 || v === 50 ? v : PAGE_DEFAULT;
  });
  const [page, setPage] = useState(1);
  const [menuFor, setMenuFor] = useState<{ id: string; anchor: { x: number; y: number } } | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; value: string } | null>(null);
  const [wsFor, setWsFor] = useState<string | null>(null);
  const setSessionWorkspace = useSessionStore((s) => s.setSessionWorkspace);
  const setSessionLinkedWorkspaces = useSessionStore((s) => s.setSessionLinkedWorkspaces);
  const listRef = useRef<HTMLDivElement | null>(null);
  const pressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pressFired = useRef(false);
  const pressPt = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => { setPage(1); }, [q, size]);

  const all = useMemo(() => visibleSessions(sessions, q), [sessions, q]);
  const pinned = useMemo(() => all.filter((s) => s.pinned), [all]);
  const normal = useMemo(() => all.filter((s) => !s.pinned), [all]);
  const shown = useMemo(() => (q.trim() ? normal : pageSlice(normal, page, size)), [normal, q, page, size]);
  const hasMore = !q.trim() && normal.length > page * size;

  const titleOf = (id: string) => {
    const s = sessions.find((x) => x.id === id);
    return s ? (s.title !== '新会话' ? s.title : (s.messages?.[0]?.content?.slice(0, 18) ?? '新会话')) : id;
  };

  // 顶部下拉自动翻页（触摸）
  const onTouchStart = (e: React.TouchEvent) => {
    const el = listRef.current;
    if (!el || el.scrollTop > 0 || q.trim() || !hasMore) return;
    el.dataset.pullY = String(e.touches[0].clientY);
  };
  const onTouchMove = (e: React.TouchEvent) => {
    const el = listRef.current;
    if (!el || el.dataset.pullY === undefined) return;
    const dy = e.touches[0].clientY - Number(el.dataset.pullY);
    if (dy > 0 && el.scrollTop <= 0) el.dataset.pulling = dy > PULL_TRIGGER ? '1' : '';
  };
  const onTouchEnd = () => {
    const el = listRef.current;
    if (!el) return;
    if (el.dataset.pulling === '1') { setPage((p) => p + 1); }
    delete el.dataset.pullY; delete el.dataset.pulling;
  };

  const row = (s: (typeof all)[number]) => {
    const running = Boolean(runningLoops[s.id]);
    const title = s.title !== '新会话' ? s.title : (s.messages?.[0]?.content?.slice(0, 18) ?? '新会话');
    return (
      <div
        key={s.id}
        className={`forb-item${s.id === activeId ? ' active' : ''}`}
        role="button" tabIndex={0}
        onClick={() => {
          if (pressFired.current) { pressFired.current = false; return; } // 长按后的 click 不切会话
          setActive(s.id); props.onClose();
        }}
        onKeyDown={(e) => { if (e.key === 'Enter') { setActive(s.id); props.onClose(); } }}
        onPointerDown={(e) => {
          if ((e.target as HTMLElement).closest('.forb-kebab')) return;
          pressFired.current = false;
          pressPt.current = { x: e.clientX, y: e.clientY };
          pressTimer.current = setTimeout(() => { pressFired.current = true; setMenuFor({ id: s.id, anchor: { x: pressPt.current?.x ?? window.innerWidth / 2, y: pressPt.current?.y ?? window.innerHeight / 2 } }); if (navigator.vibrate) try { navigator.vibrate(12); } catch { /* 忽略 */ } }, PRESS_MS);
        }}
        onPointerUp={() => { if (pressTimer.current) { clearTimeout(pressTimer.current); pressTimer.current = null; } }}
        onPointerLeave={() => { if (pressTimer.current) { clearTimeout(pressTimer.current); pressTimer.current = null; } }}
      >
        <span className="forb-item-title">{title}</span>
        {running && <span className="forb-run"><i />执行中</span>}
        {s.pinned && <span className="forb-pin-tag">置顶</span>}
        <span className="forb-item-count">{s.messages?.length ?? 0}</span>
        <button type="button" className="forb-kebab" aria-label={`会话操作 ${title}`}
          onClick={(e) => { e.stopPropagation(); const r = (e.currentTarget as HTMLElement).getBoundingClientRect(); setMenuFor({ id: s.id, anchor: { x: r.left - 8, y: r.top + r.height / 2 } }); }}>⋮</button>
      </div>
    );
  };

  return (
    <>
      <div className={`forb-pop forb-dir${props.onLeft ? ' pop-left' : ' pop-right'}`} style={{ ...panelStyle(props.anchor, DIR_W(window.innerWidth), Math.min(540, window.innerHeight * 0.74)), width: DIR_W(window.innerWidth) }} role="dialog" aria-label="对话目录">
        <div className="forb-pop-head">
          <b>对话目录</b>
          <span className="forb-hd-info">{q.trim() ? `搜索 ${all.length} 条` : `已加载 ${Math.min(page * size, normal.length)} / ${normal.length}`}</span>
          <button type="button" className="forb-hd-btn" onClick={() => { createSession(); props.onClose(); }}>＋ 新建</button>
        </div>
        <div className="forb-search">
          <input type="search" placeholder="搜索会话标题 / 首条消息…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="搜索会话" />
          <select value={size} onChange={(e) => setSize(Number(e.target.value))} aria-label="每页条数" className="forb-pagesize">
            {[10, 20, 50].map((n) => <option key={n} value={n}>{n}条/页</option>)}
          </select>
        </div>
        <div className="forb-list" ref={listRef} onTouchStart={onTouchStart} onTouchMove={onTouchMove} onTouchEnd={onTouchEnd}>
          {pinned.length > 0 && <div className="forb-sec">置顶</div>}
          {pinned.map(row)}
          {pinned.length > 0 && <div className="forb-sec">全部会话</div>}
          {all.length === 0 && <div className="forb-empty">{q.trim() ? '无匹配会话' : '尚无对话记录'}</div>}
          {shown.map(row)}
          {hasMore && (
            <button type="button" className="forb-loadmore" onClick={() => setPage((p) => p + 1)}>
              加载下一页（{size} 条）▾
            </button>
          )}
        </div>
      </div>
      {menuFor && (
        <SessionActionSheet
          sessionId={menuFor.id}
          anchor={menuFor.anchor}
          onClose={() => setMenuFor(null)}
          onRename={(id) => { setRenaming({ id, value: titleOf(id) }); setMenuFor(null); }}
          onWorkspace={(id) => { setWsFor(id); setMenuFor(null); }}
        />
      )}
      {wsFor && (
        <WorkspacePicker
          session={{
            id: wsFor,
            title: titleOf(wsFor),
            workspaceId: sessions.find((x) => x.id === wsFor)?.workspaceId,
            linkedWorkspaceIds: sessions.find((x) => x.id === wsFor)?.linkedWorkspaceIds,
          }}
          onPick={(workspaceId) => { setSessionWorkspace(wsFor, workspaceId); setWsFor(null); setMenuFor(null); }}
          onToggleLinked={(wid) => {
            const s = sessions.find((x) => x.id === wsFor);
            if (!s) return;
            const cur = s.linkedWorkspaceIds ?? [];
            setSessionLinkedWorkspaces(wsFor, cur.includes(wid) ? cur.filter((x) => x !== wid) : [...cur, wid].slice(0, 3));
          }}
          onClose={() => setWsFor(null)}
        />
      )}
      {renaming && (
        <div className="forb-dlg" role="dialog" aria-label="重命名会话">
          <div className="forb-dlg-bg" onClick={() => setRenaming(null)} />
          <div className="forb-dlg-box">
            <h5>重命名会话</h5>
            <input
              value={renaming.value}
              autoFocus
              onChange={(e) => setRenaming({ id: renaming.id, value: e.target.value })}
              onKeyDown={(e) => {
                if (e.key === 'Enter') { renameSession(renaming.id, renaming.value.trim() || '新会话'); setRenaming(null); }
                else if (e.key === 'Escape') setRenaming(null);
              }}
            />
            <div className="forb-dlg-row">
              <button type="button" onClick={() => setRenaming(null)}>取消</button>
              <button type="button" className="pri" onClick={() => { const v = renaming.value.trim(); if (v) renameSession(renaming.id, v); setRenaming(null); }}>保存</button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

/* ── 功能菜单面板（2026-12-07 小陈修订：无图标、不分「常用/更多」，
 * 直列右侧面板全部入口，纯文字行，面板内上下滚动） ────────────── */

/** panels.json 条目（构建期生成，见 build-plugins.mjs writePanelIndex） */
interface PanelEntry { id: string; title: string; order: number }

/** 拉取右侧面板全量清单（失败返回空数组，由内置 BUILTIN_PANELS 兜底） */
export async function fetchPanelList(): Promise<PanelEntry[]> {
  try {
    const r = await fetch('/plugins/panels.json', { cache: 'no-store' });
    if (!r.ok) return [];
    const d = (await r.json()) as { panels?: PanelEntry[] };
    return (d.panels ?? []).slice().sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  } catch { return []; }
}

/** 构建期内置的面板清单（build-plugins.mjs 注入）：打开功能菜单零请求直接渲染。
 * 未注入时（理论不发生，构建脚本保证）回退空数组。 */
const BUILTIN_PANELS_UNSET = (globalThis as Record<string, unknown>).BUILTIN_PANELS as PanelEntry[] | undefined;
const BUILTIN_PANELS: { id: string; title: string; order: number }[] = [{"id":"cap-panel.CapPanel","title":"能力","order":1},{"id":"model-admin.ModelAdminPanel","title":"模型","order":2},{"id":"agent-bash.AgentBashPanel","title":"审批","order":3},{"id":"mock-auth.ChangeCredentialsPanel","title":"账号","order":4},{"id":"html-preview.HtmlPreviewPanel","title":"预览","order":5},{"id":"file-browser.FileBrowserPanel","title":"文件","order":6},{"id":"ai-events.TimelinePanel","title":"取证","order":7},{"id":"pocket-ledger.LedgerPanel","title":"记账","order":8},{"id":"mock-auth.TempCredentialPanel","title":"临时凭证","order":9},{"id":"browser-lite.BrowserPanel","title":"浏览器","order":10},{"id":"plugin-manager.PluginManagerPanel","title":"插件","order":11},{"id":"mobile-companion.MobileCompanionPanel","title":"手机","order":12},{"id":"phone-agent.PhoneAgentPanel","title":"端点","order":13},{"id":"standalone-mode.StandaloneModePanel","title":"模式","order":14},{"id":"app-updater.VersionPanel","title":"版本","order":15},{"id":"personal-hub.PersonalHubPanel","title":"空间","order":16},{"id":"starter-suggestions.StarterSuggestionsPanel","title":"开场白","order":17},{"id":"agent-files.AgentFilesPanel","title":"文件编辑","order":20},{"id":"mcp-bridge.McpPanel","title":"MCP","order":21},{"id":"skill-loader.SkillPanel","title":"技能","order":22},{"id":"hook-bridge.HookPanel","title":"钩子","order":23},{"id":"plugin-market.MarketPanel","title":"商城","order":24},{"id":"transcript-share.SharePanel","title":"分享","order":25},{"id":"git-panel.GitPanel","title":"Git","order":26},{"id":"translate.TranslatePanel","title":"翻译","order":27},{"id":"voice-radio.VoiceRadioPanel","title":"电台","order":33},{"id":"notification-center.NotificationPanel","title":"通知","order":34},{"id":"chat-lite.ChatSettingsPanel","title":"设置","order":35},{"id":"ai-console.AiConsolePanel","title":"中枢","order":36},{"id":"chat-commands.CommandsPanel","title":"命令","order":37},{"id":"token-ledger.LedgerPanel","title":"台账","order":43},{"id":"system-prompt.SystemPromptPanel","title":"提示词","order":44},{"id":"long-memory.LongMemoryPanel","title":"记忆","order":45},{"id":"cron-agent.CronAgentPanel","title":"定时","order":46},{"id":"media-inbox.MediaInboxPanel","title":"收件箱","order":51}];
const FALLBACK_PANELS: PanelEntry[] = BUILTIN_PANELS_UNSET ?? BUILTIN_PANELS;

/* ── 单球 ─────────────────────────────────────────────────────── */
function Orb(props: {
  kind: 'dir' | 'act';
  open: boolean;
  onToggle: () => void;
  children: (ballY: number, onLeft: boolean, anchor: Pt) => React.ReactNode;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const drag = useFabDrag(props.kind, ref, () => undefined, props.kind === 'act' ? 1 : 0);
  const { pos } = drag;
  const onLeft = pos.x <= window.innerWidth / 2;
  // 面板展开时球保持原位（不挪动、不贴面板）——面板锚定球旁弹出（panelGeom），球在哪面板在哪
  const bx = pos.x;
  const by = pos.y;
  const style: React.CSSProperties = {
    left: bx - BALL / 2,
    top: by - BALL / 2,
    width: BALL,
    height: BALL,
    ...(props.open ? {} : drag.tucked ? { transform: `translateX(${onLeft ? -TUCK_RATIO * BALL : TUCK_RATIO * BALL}px)` } : {}),
  };
  return (
    <>
      <div
        ref={ref}
        className={`forb-ball forb-${props.kind}${drag.dragging ? ' dragging' : ''}${drag.tucked ? ' tucked' : ''}${props.open ? ' open panel-open' : ''}${onLeft ? ' at-left' : ' at-right'}`}
        style={style}
        role="button" tabIndex={0}
        aria-label={props.kind === 'dir' ? '对话目录' : '功能菜单'}
        {...drag.handlers}
        onPointerUp={(e) => { const moved = drag.handlers.onPointerUp(e); if (!moved) props.onToggle(); }}
        onPointerCancel={(e) => { drag.handlers.onPointerCancel(e); }}
        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); props.onToggle(); } }}
      >
        <span className="forb-grip" />
        <span className="forb-ic">{props.kind === 'dir' ? <DialogIcon /> : <PlusIcon />}</span>
        {props.kind === 'dir' && <span className="forb-dot" />}
      </div>
      {props.open && props.children(by, onLeft, { x: bx, y: by })}
    </>
  );
}

/* ── 出口组件 ─────────────────────────────────────────────────── */

/** 面板锚定球旁的内联定位（球在哪，面板在哪展开；展开瞬间定住不实时跟随） */
function panelStyle(anchor: Pt, panelW: number, panelH: number): React.CSSProperties {
  const g = panelGeom(anchor, panelW, panelH, window.innerWidth, window.innerHeight);
  return { left: g.x, top: g.y, right: 'auto' };
}

export function FloatingOrbs() {
  const [openDir, setOpenDir] = useState(false);
  const [openAct, setOpenAct] = useState(false);
  const createSession = useSessionStore((s) => s.createSession);

  // 全局互斥：开一个收另一个
  const toggleDir = useCallback(() => { setOpenDir((v) => { if (!v) setOpenAct(false); return !v; }); }, []);
  const toggleAct = useCallback(() => { setOpenAct((v) => { if (!v) setOpenDir(false); return !v; }); }, []);

  // 点面板外收起
  useEffect(() => {
    if (!openDir && !openAct) return;
    const onDown = (e: PointerEvent) => {
      const t = e.target as HTMLElement;
      if (t.closest('.forb-ball') || t.closest('.forb-pop') || t.closest('.forb-sheet') || t.closest('.forb-dlg-box')) return;
      setOpenDir(false); setOpenAct(false);
    };
    document.addEventListener('pointerdown', onDown);
    return () => document.removeEventListener('pointerdown', onDown);
  }, [openDir, openAct]);

  /** 面板直达：写抽屉态 + 派发 drawer/panel 意图事件（notification-center requestPanel 同链路） */
  const openPanel = useCallback((title: string) => {
    const w = window as unknown as Record<string, unknown>;
    w[CHANNEL_DRAWER_STATE] = 'panel';
    window.dispatchEvent(new CustomEvent(CHANNEL_DRAWER_EVENT, { detail: 'panel' }));
    window.dispatchEvent(new CustomEvent(CHANNEL_PANEL_INTENT, { detail: { slot: 'panel', title } }));
  }, []);

  // 功能菜单数据：初值=构建期内置清单（零请求），打开后异步刷新为最新 panels.json；
  // 拉取失败/为空时保留内置清单，不再出现「加载中…」空转。
  const [panels, setPanels] = useState<PanelEntry[]>(FALLBACK_PANELS);
  useEffect(() => {
    if (!openAct) return;
    let alive = true;
    void fetchPanelList().then((list) => { if (alive && list.length) setPanels(list); });
    return () => { alive = false; };
  }, [openAct]);
  const actActions = useMemo(() => ([
    { key: 'act-new', label: '新建会话', run: () => { createSession(); setOpenAct(false); } },
    { key: 'act-notify', label: '发通知', run: () => {
      // 经宿主 cap 总线推通知（notification-center 的 cap.ui.notify；toast + inbox 同路）
      void getChatHost()?.dispatch({ target: 'cap.ui.notify', action: 'push', payload: { title: '悬浮球通知', body: '来自功能菜单的测试通知', level: 'info' } })
        .catch(() => { /* 通知插件禁用/未授权：静默 */ });
      setOpenAct(false);
    } },
  ]), [createSession]);

  return (
    <div className="forb-root">
      {(openDir || openAct) && (
        <div className="forb-scrim" onClick={() => { setOpenDir(false); setOpenAct(false); }} aria-hidden="true" />
      )}
      <Orb kind="dir" open={openDir} onToggle={toggleDir}>
        {(_ballY, onLeft, anchor) => <DirectoryPanel onClose={() => setOpenDir(false)} onLeft={onLeft} anchor={anchor} />}
      </Orb>
      <Orb kind="act" open={openAct} onToggle={toggleAct}>
        {(_ballY, onLeft, anchor) => (
          <div className={`forb-pop forb-act${onLeft ? ' pop-left' : ' pop-right'}`} style={{ ...panelStyle(anchor, ACT_W, Math.min(480, window.innerHeight * 0.66)), width: ACT_W }} role="dialog" aria-label="快捷功能">
            <div className="forb-pop-head"><b>快捷功能</b><span className="forb-hd-info">{panels.length + actActions.length} 项</span></div>
            <div className="forb-act-scroll">
              <div className="forb-act-grid">
                {actActions.map((it) => (
                  <button key={it.key} type="button" className="forb-act-cell" onClick={it.run}>{it.label}</button>
                ))}
                {panels.map((p) => (
                  <button key={p.id} type="button" className="forb-act-cell" onClick={() => { openPanel(p.title); setOpenAct(false); }}>
                    {p.title}
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}
      </Orb>
    </div>
  );
}

export { BALL, SNAP_DIST, TUCK_MS };
