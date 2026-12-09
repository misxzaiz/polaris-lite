/**
 * locate-map 地图卡：交互式地图（拖拽/缩放/卫星切换/精度圈）。
 * 数据：locate_map 工具 artifact.data { lat, lng, acc, label, hasKey, maskedKey }。
 *
 * 渲染策略：artifact 里只带 hasKey（key 不落对话档）。
 * 挂载时 GET /api/locate/config 拿脱敏态——hasKey 真则 GET /api/locate/tiles
 * 拿签名瓦片代理（本插件服务端转发高德官方 REST 瓦片，浏览器永不见 key）。
 */
import { useEffect, useRef, useState } from 'react';

type ArtifactData = {
  lat: number; lng: number; acc?: number;
  label?: string; hasKey?: boolean; maskedKey?: string;
};

const TILE = 256;

// WGS84 → GCJ02（与 skill 同款算法）
function tLat(x: number, y: number) {
  let r = -100 + 2 * x + 3 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x));
  r += ((20 * Math.sin(6 * x * Math.PI) + 20 * Math.sin(2 * x * Math.PI)) * 2) / 3;
  r += ((20 * Math.sin(y * Math.PI) + 40 * Math.sin(y / 3) * Math.PI) * 2) / 3;
  r += ((160 * Math.sin(y / 12) * Math.PI + 320 * Math.sin((y * Math.PI) / 30)) * 2) / 3;
  return r;
}
function tLng(x: number, y: number) {
  let r = 300 + x + 2 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x));
  r += ((20 * Math.sin(6 * x * Math.PI) + 20 * Math.sin(2 * x * Math.PI)) * 2) / 3;
  r += ((20 * Math.sin(x * Math.PI) + 40 * Math.sin(x / 3) * Math.PI) * 2) / 3;
  r += ((150 * Math.sin(x / 12) * Math.PI + 300 * Math.sin(x / 30) * Math.PI) * 2) / 3;
  return r;
}
const A = 6378245, EE = 0.00669342162296594323;
function outCN(lng: number, lat: number) { return lng < 72.004 || lng > 137.8347 || lat < 0.8293 || lat > 55.8271; }
function w2g(lng: number, lat: number): [number, number] {
  if (outCN(lng, lat)) return [lng, lat];
  let dl = tLat(lng - 105, lat - 35), dn = tLng(lng - 105, lat - 35);
  const rl = (lat / 180) * Math.PI;
  const m = 1 - EE * Math.sin(rl) * Math.sin(rl);
  const sm = Math.sqrt(m);
  dl = (dl * 180) / (((A * (1 - EE)) / (m * sm)) * Math.PI);
  dn = (dn * 180) / ((A / sm) * Math.cos(rl) * Math.PI);
  return [lng + dn, lat + dl];
}
function lng2px(lng: number, z: number) { return ((lng + 180) / 360) * TILE * Math.pow(2, z); }
function lat2px(lat: number, z: number) {
  const s = Math.sin((lat * Math.PI) / 180);
  return TILE * (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * Math.pow(2, z);
}

export function LocateMapCard({ data, title }: { data?: ArtifactData; title?: string }) {
  const d = data;
  const wrapRef = useRef<HTMLDivElement>(null);
  const [mode, setMode] = useState<'loading' | 'map' | 'plain' | 'error'>('loading');
  const [hint, setHint] = useState('');
  const [sat, setSat] = useState(false);
  const stateRef = useRef({ sat: false });

  const lat = d?.lat ?? 0, lng = d?.lng ?? 0, acc = d?.acc ?? 0;
  const label = d?.label || title || '位置';

  useEffect(() => { stateRef.current.sat = sat; }, [sat]);

  useEffect(() => {
    let dead = false;
    const wrap = wrapRef.current;
    if (!wrap || !Number.isFinite(lat) || !Number.isFinite(lng)) { if (!dead) setMode('error'); return; }
    const canvas = document.createElement('canvas');
    wrap.appendChild(canvas);
    const ctx = canvas.getContext('2d')!;

    const [gcjLng, gcjLat] = w2g(lng, lat);
    let zoom = 16;
    let cx = lng2px(gcjLng, zoom), cy = lat2px(gcjLat, zoom);
    const tiles = new Map<string, { img: HTMLImageElement; loaded: boolean; failed: boolean }>();

    const draw = () => {
      const w = wrap.clientWidth, h = wrap.clientHeight;
      if (!w || !h) return;
      const dpr = window.devicePixelRatio || 1;
      canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
      canvas.style.width = w + 'px'; canvas.style.height = h + 'px';
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = '#1a2430'; ctx.fillRect(0, 0, w, h);
      const tlx = cx - w / 2, tly = cy - h / 2;
      const x0 = Math.floor(tlx / TILE), x1 = Math.floor((cx + w / 2) / TILE);
      const y0 = Math.floor(tly / TILE), y1 = Math.floor((cy + h / 2) / TILE);
      const isSat = stateRef.current.sat;
      for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) {
        if (y < 0 || y >= Math.pow(2, zoom)) continue;
        const tx = ((x % Math.pow(2, zoom)) + Math.pow(2, zoom)) % Math.pow(2, zoom);
        const k = `${isSat ? 's' : 'm'}/${zoom}/${tx}/${y}`;
        let t = tiles.get(k);
        if (!t) {
          const img = new Image();
          t = { img, loaded: false, failed: false };
          img.onload = () => { t!.loaded = true; draw(); };
          img.onerror = () => { t!.failed = true; };
          img.src = `/api/locate/tiles?style=${isSat ? '6' : '8'}&x=${tx}&y=${y}&z=${zoom}`;
          tiles.set(k, t);
          if (tiles.size > 300) tiles.delete(tiles.keys().next().value as string);
        }
        const sx = x * TILE - tlx, sy = y * TILE - tly;
        if (t.loaded) { try { ctx.drawImage(t.img, sx, sy, TILE + 1, TILE + 1); } catch { /* noop */ } }
        else if (!t.failed) { ctx.fillStyle = '#223042'; ctx.fillRect(sx, sy, TILE + 1, TILE + 1); }
      }
      // 精度圈
      const mpp = (156543.03392 * Math.cos((gcjLat * Math.PI) / 180)) / Math.pow(2, zoom);
      const rPx = acc / mpp;
      if (rPx > 4 && rPx < Math.max(w, h)) {
        ctx.beginPath(); ctx.arc(w / 2, h / 2, rPx, 0, 2 * Math.PI);
        ctx.fillStyle = 'rgba(47,142,90,.18)'; ctx.fill();
        ctx.strokeStyle = 'rgba(80,210,140,.75)'; ctx.lineWidth = 1.5; ctx.stroke();
      }
      // 水滴标记
      const px = w / 2, py = h / 2;
      ctx.beginPath();
      ctx.arc(px, py - 9, 9, Math.PI * 0.85, Math.PI * 0.15, false);
      ctx.lineTo(px, py + 10); ctx.closePath();
      ctx.fillStyle = '#e5484d'; ctx.fill();
      ctx.strokeStyle = '#fff'; ctx.lineWidth = 2; ctx.stroke();
      ctx.beginPath(); ctx.arc(px, py - 9, 3.5, 0, 2 * Math.PI); ctx.fillStyle = '#fff'; ctx.fill();
    };

    // 交互
    let dragging = false, lx = 0, ly = 0;
    const pts = new Map<number, { x: number; y: number }>();
    let pinch: { d: number; cx: number; cy: number; zoom: number } | null = null;
    const onDown = (e: PointerEvent) => {
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pts.size === 1) { dragging = true; lx = e.clientX; ly = e.clientY; }
      else if (pts.size === 2) {
        const a = [...pts.values()];
        pinch = { d: Math.hypot(a[0].x - a[1].x, a[0].y - a[1].y), cx, cy, zoom };
        dragging = false;
      }
      wrap.setPointerCapture?.(e.pointerId);
    };
    const onMove = (e: PointerEvent) => {
      if (pts.has(e.pointerId)) pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pinch && pts.size === 2) {
        const a = [...pts.values()];
        const dd = Math.hypot(a[0].x - a[1].x, a[0].y - a[1].y);
        if (dd > 10) {
          const nz = Math.min(19, Math.max(3, Math.round(pinch.zoom + Math.log2(dd / pinch.d))));
          if (nz !== zoom) { const k = Math.pow(2, nz - pinch.zoom); cx = pinch.cx * k; cy = pinch.cy * k; zoom = nz; draw(); }
        }
        return;
      }
      if (!dragging) return;
      cx -= e.clientX - lx; cy -= e.clientY - ly; lx = e.clientX; ly = e.clientY;
      const n = TILE * Math.pow(2, zoom);
      cx = Math.max(0, Math.min(n, cx)); cy = Math.max(0, Math.min(n, cy));
      draw();
    };
    const onUp = (e: PointerEvent) => {
      pts.delete(e.pointerId);
      if (pts.size < 2) pinch = null;
      if (pts.size === 0) dragging = false;
    };
    const onDbl = () => { zoom = Math.min(19, zoom + 1); cx *= 2; cy *= 2; draw(); };

    wrap.addEventListener('pointerdown', onDown);
    wrap.addEventListener('pointermove', onMove);
    wrap.addEventListener('pointerup', onUp);
    wrap.addEventListener('pointercancel', onUp);
    wrap.addEventListener('dblclick', onDbl);
    const ro = new ResizeObserver(() => draw());
    ro.observe(wrap);

    // 先探测 key：有则画地图，无则纯坐标模式
    fetch('/api/locate/config', { credentials: 'include' })
      .then(r => r.json())
      .then(j => {
        if (dead) return;
        if (j?.hasKey) { setMode('map'); setHint(''); requestAnimationFrame(() => draw()); }
        else { setMode('plain'); setHint('未配置高德 Web key——在「定位地图」面板配置后即可渲染交互地图'); }
      })
      .catch(() => { if (!dead) { setMode('plain'); setHint('地图服务暂不可用'); } });

    return () => {
      dead = true;
      wrap.removeEventListener('pointerdown', onDown);
      wrap.removeEventListener('pointermove', onMove);
      wrap.removeEventListener('pointerup', onUp);
      wrap.removeEventListener('pointercancel', onUp);
      wrap.removeEventListener('dblclick', onDbl);
      ro.disconnect();
      canvas.remove();
    };
  }, [lat, lng, acc]);

  // 注意：lm-mapwrap 容器必须在所有非 error 分支都渲染（含 loading）——
  // 挂载 effect 第一行就要 wrapRef.current；loading 分支提前 return 会拿 null → 误判 error（死锁）。
  if (mode === 'error') {
    return <div className="lm-card">坐标数据异常，无法渲染</div>;
  }

  return (
    <div className="lm-card">
      <div className="lm-head">
        <span className="lm-title">{label}</span>
        <span className="lm-coord" title="点击复制坐标"
          onClick={() => {
            const txt = `${lat.toFixed(6)},${lng.toFixed(6)}`;
            navigator.clipboard?.writeText(txt).catch(() => undefined);
          }}>{lat.toFixed(6)}, {lng.toFixed(6)}{acc ? ` · ±${Math.round(acc)}m` : ''}</span>
      </div>
      <div className="lm-mapwrap" ref={wrapRef} style={mode !== 'map' ? { display: 'none' } : undefined} />
      {mode === 'loading' && <div className="lm-loading">地图加载中…</div>}
      {mode === 'map' ? (
        <>
          <div className="lm-foot">
            <button className="lm-btn" onClick={() => setSat(v => !v)}>{sat ? '标准图' : '卫星图'}</button>
            <span className="lm-note">双击放大 · 双指缩放 · 拖拽平移</span>
          </div>
        </>
      ) : null}
      {mode === 'plain' && (
        <div className="lm-plain">
          <div className="lm-plain-coord">{lat.toFixed(6)}, {lng.toFixed(6)}{acc ? `（精度 ±${Math.round(acc)} 米）` : ''}</div>
          <div className="lm-hint">{hint || '正在加载地图…'}</div>
        </div>
      )}
    </div>
  );
}
