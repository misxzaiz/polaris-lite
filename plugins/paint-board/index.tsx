/**
 * paint-board：PanelSession 的第一个能力插件（画板）。
 *
 * 职责：
 * 1. rendererType=`panel-session.paint-board` 的 artifact 渲染器（PaintBoardCard）：
 *    AI 经 panel_open/panel_update 操作画板后，对话里出现/更新这块画板——
 *    用户实时看到 AI 落笔；用户也可直接手绘（与 AI 共用同一 PanelSession）；
 * 2. panel 槽面板（PaintBoardPanel）：右侧面板区的画板（同一状态源），可选会话打开；
 * 3. 状态协议（PanelSession.state，与 AI 工具约定）：
 *      { strokes: [{ type:'path'|'text', points?:[{x,y}], text?, x?, y?,
 *                    color, width, by?:'ai'|'user' }] }
 *    坐标一律 0~1 归一化（跨设备尺寸无关）；by 标注谁画的。
 *
 * 实时性：卡片挂载后轻轮询 /api/panel-session/get（1.2s，画板场景足够；
 * 后续可升级 SSE）。轮询只在 version 变化时重绘，开销可忽略。
 */
import { useEffect, useRef, useState } from 'react';
import type { LitePlugin, SlotHostApi } from '@sdk';
import { CHANNEL_ARTIFACT_RENDERERS, CHANNEL_ARTIFACT_TOOL_NAMES } from '@sdk';
import './panel.css';

/* ------------------------------------------------------------------ 状态与取数 */

interface Stroke {
  type: 'path' | 'text';
  points?: { x: number; y: number }[];
  text?: string;
  x?: number;
  y?: number;
  size?: number;
  color: string;
  width: number;
  by?: 'ai' | 'user';
}
interface PanelSessionData {
  sessionId: string;
  kind: string;
  title: string;
  version: number;
  state: { strokes?: Stroke[] };
}

async function fetchSession(sessionId: string): Promise<PanelSessionData | null> {
  try {
    const resp = await fetch(`/api/panel-session/get?sessionId=${encodeURIComponent(sessionId)}`, { credentials: 'include' });
    const j = (await resp.json().catch(() => null)) as { session?: PanelSessionData | null } | null;
    return j?.session ?? null;
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ 画板核心（canvas 渲染 + 手绘） */

const USER_COLOR = '#2f6fed';
const BG = '#fffdf7';

function drawStroke(ctx: CanvasRenderingContext2D, s: Stroke, w: number, h: number): void {
  if (s.type === 'text') {
    ctx.fillStyle = s.color;
    ctx.font = `bold ${Math.max(12, Math.round((s.size ?? 20) * (h / 300)))}px "PingFang SC","Microsoft YaHei",sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(s.text ?? '', (s.x ?? 0.5) * w, (s.y ?? 0.9) * h);
    return;
  }
  const p = s.points ?? [];
  ctx.strokeStyle = s.color;
  ctx.lineWidth = Math.max(1.5, s.width * (h / 300));
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  if (p.length === 0) return;
  if (p.length === 1) {
    ctx.fillStyle = s.color;
    ctx.beginPath();
    ctx.arc(p[0].x * w, p[0].y * h, Math.max(2, s.width * (h / 300) / 1.6), 0, Math.PI * 2);
    ctx.fill();
    return;
  }
  ctx.beginPath();
  ctx.moveTo(p[0].x * w, p[0].y * h);
  for (let i = 1; i < p.length; i++) ctx.lineTo(p[i].x * w, p[i].y * h);
  ctx.stroke();
}

function useBoard(sessionRef: { current: PanelSessionData | null }, version: number, canvasRef: React.RefObject<HTMLCanvasElement | null>, editable: boolean) {
  // 画 version 依赖：session 数据到位或版本变化即重绘
  useEffect(() => {
    const cv = canvasRef.current;
    if (!cv) return;
    const render = () => {
      const dpr = window.devicePixelRatio || 1;
      const r = cv.getBoundingClientRect();
      const w = Math.max(1, Math.round(r.width * dpr));
      const h = Math.max(1, Math.round(r.height * dpr));
      if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
      const ctx = cv.getContext('2d');
      if (!ctx) return;
      ctx.fillStyle = BG;
      ctx.fillRect(0, 0, w, h);
      for (const s of sessionRef.current?.state?.strokes ?? []) drawStroke(ctx, s, w, h);
    };
    render();
    const ro = new ResizeObserver(render);
    ro.observe(cv);
    return () => ro.disconnect();
  }, [version, canvasRef, sessionRef]);

  // 手绘（可编辑实例才启用）：落笔即写回 PanelSession（与 AI 同一状态源）
  useEffect(() => {
    const cv = canvasRef.current;
    if (!cv || !editable) return;
    let cur: Stroke | null = null;
    const ptOf = (e: PointerEvent) => {
      const r = cv.getBoundingClientRect();
      return { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height };
    };
    const down = (e: PointerEvent) => {
      if (cur) return;
      try { cv.setPointerCapture(e.pointerId); } catch { /* 忽略 */ }
      cur = { type: 'path', points: [ptOf(e)], color: USER_COLOR, width: 3.5, by: 'user' };
    };
    const move = (e: PointerEvent) => {
      if (!cur) return;
      cur.points!.push(ptOf(e));
      // 增量预览：直接画在画布上（不等写回）
      const ctx = cv.getContext('2d');
      if (ctx) {
        const dpr = window.devicePixelRatio || 1;
        drawStroke(ctx, cur, cv.width / dpr * dpr, cv.height);
      }
    };
    const up = () => {
      if (!cur) return;
      if (cur.points!.length < 2) cur.points!.push({ x: cur.points![0].x + 0.002, y: cur.points![0].y });
      const s = cur;
      cur = null;
      void (async () => {
        const sid = sessionRef.current?.sessionId;
        if (!sid) return;
        const prev = await fetchSession(sid);
        const strokes = [...(prev?.state?.strokes ?? []), s];
        await fetch('/api/panel-session/update', {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sessionId: sid, state: { strokes } }),
        });
      })();
    };
    cv.addEventListener('pointerdown', down);
    cv.addEventListener('pointermove', move);
    cv.addEventListener('pointerup', up);
    cv.addEventListener('pointercancel', up);
    return () => {
      cv.removeEventListener('pointerdown', down);
      cv.removeEventListener('pointermove', move);
      cv.removeEventListener('pointerup', up);
      cv.removeEventListener('pointercancel', up);
    };
  }, [editable, canvasRef, sessionRef]);
}

/* ------------------------------------------------------------------ 对话内嵌卡片 */

export function PaintBoardCard({ callId, data }: { callId: string; data: Record<string, unknown> }) {
  const psid = String(data.panelSessionId ?? callId.replace(/^ps-/, '') ?? '');
  const [session, setSession] = useState<PanelSessionData | null>(null);
  const [version, setVersion] = useState(0);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const sessionRef = useRef<PanelSessionData | null>(null);
  sessionRef.current = session;
  useBoard(sessionRef, version, canvasRef, true);

  useEffect(() => {
    if (!psid) return;
    let alive = true;
    let lastVer = -1;
    const tick = async () => {
      const s = await fetchSession(psid);
      if (!alive || !s) return;
      sessionRef.current = s;
      if (s.version !== lastVer) {
        lastVer = s.version;
        setSession(s);
        setVersion(s.version);
      }
    };
    void tick();
    const timer = window.setInterval(tick, 1200);
    return () => { alive = false; window.clearInterval(timer); };
  }, [psid]);

  if (!psid) return <div className="pb-miss">画板会话缺少 id</div>;
  return (
    <div className="pb-card" data-testid={`pb-${psid}`}>
      <div className="pb-head">
        <b>画板 · {session?.title ?? '未命名'}</b>
        <span className="pb-chip">{psid.slice(0, 13)}</span>
        <span className="pb-live">live v{version || '-'}</span>
      </div>
      <canvas ref={canvasRef} className="pb-canvas" />
      <div className="pb-sub">AI 与你共用这块画板 · AI 落笔实时可见 · 你也可以直接画</div>
    </div>
  );
}

/* ------------------------------------------------------------------ 右侧面板 */

export function PaintBoardPanel() {
  const [sessions, setSessions] = useState<{ sessionId: string; title: string; version: number; updatedAt: number }[]>([]);
  const [active, setActive] = useState<string>('');
  const [session, setSession] = useState<PanelSessionData | null>(null);
  const [version, setVersion] = useState(0);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const sessionRef = useRef<PanelSessionData | null>(null);
  sessionRef.current = session;
  useBoard(sessionRef, version, canvasRef, true);

  const refreshList = async () => {
    try {
      const resp = await fetch('/api/panel-session/list?kind=paint-board&limit=30', { credentials: 'include' });
      const j = (await resp.json().catch(() => null)) as { sessions?: typeof sessions } | null;
      setSessions(j?.sessions ?? []);
    } catch { /* 忽略 */ }
  };

  useEffect(() => { void refreshList(); }, []);
  useEffect(() => {
    if (!active) { setSession(null); return; }
    let alive = true;
    let lastVer = -1;
    const tick = async () => {
      const s = await fetchSession(active);
      if (!alive || !s) return;
      sessionRef.current = s;
      if (s.version !== lastVer) { lastVer = s.version; setSession(s); setVersion(s.version); }
    };
    void tick();
    const timer = window.setInterval(tick, 1200);
    return () => { alive = false; window.clearInterval(timer); };
  }, [active]);

  const newBoard = async () => {
    try {
      const resp = await fetch('/api/panel-session/create', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind: 'paint-board', title: '画板', state: { strokes: [] } }),
      });
      const j = (await resp.json().catch(() => null)) as { session?: PanelSessionData } | null;
      if (j?.session) { setActive(j.session.sessionId); void refreshList(); }
    } catch { /* 忽略 */ }
  };

  return (
    <div className="pb-panel" data-testid="pb-panel">
      <div className="pb-panel-top">
        <select
          className="pb-select"
          value={active}
          onChange={(e) => setActive(e.target.value)}
          aria-label="选择画板会话"
        >
          <option value="">— 选择画板 —</option>
          {sessions.map((s) => (
            <option key={s.sessionId} value={s.sessionId}>{s.title} · v{s.version}</option>
          ))}
        </select>
        <button className="pb-btn" onClick={() => void newBoard()}>新建</button>
        <button className="pb-btn" onClick={() => void refreshList()}>刷新</button>
      </div>
      {active
        ? (
          <>
            <canvas ref={canvasRef} className="pb-canvas" />
            <div className="pb-sub">id {active} · v{version}{session ? ` · ${session.state?.strokes?.length ?? 0} 笔` : ''} · AI 操作实时同步</div>
          </>
        )
        : <div className="pb-empty">选择或新建一块画板。<br />AI 在对话里 panel_open(kind='paint-board') 打开的画板会出现在这里。</div>}
    </div>
  );
}

/* ------------------------------------------------------------------ 插件装配 */

export const paintBoardPlugin: LitePlugin = {
  manifest: {
    id: 'paint-board',
    name: '画板',
    version: '0.1.0',
    capabilities: [],
    provides: [],
    events: [],
    contributes: {
      slots: [{ slot: 'panel', component: 'PaintBoardPanel', order: 40, title: '画板' }],
    },
  },
  setup(_api: SlotHostApi) {
    // artifact 渲染器登记：AI 的 panel_open/panel_update 事件按 rendererType 查到这里
    const w = window as unknown as Record<string, unknown>;
    const registry = (w[CHANNEL_ARTIFACT_RENDERERS] ?? {}) as Record<string, unknown>;
    registry['panel-session.paint-board'] = (props: { callId: string; data: Record<string, unknown> }) => PaintBoardCard(props);
    w[CHANNEL_ARTIFACT_RENDERERS] = registry;
    // 产物型工具名：panel_* 产生的 artifact 让过程块组保持平铺
    const names = (w[CHANNEL_ARTIFACT_TOOL_NAMES] instanceof Set ? w[CHANNEL_ARTIFACT_TOOL_NAMES] : new Set()) as Set<string>;
    names.add('panel_open');
    names.add('panel_update');
    w[CHANNEL_ARTIFACT_TOOL_NAMES] = names;
  },
};

export default paintBoardPlugin;
