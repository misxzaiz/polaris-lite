/**
 * locate-map 地图卡 v2：公共引擎版（2026-12-10 改造）。
 * 数据：locate_map 工具 artifact.data { lat, lng, acc, label, hasKey, maskedKey }。
 *
 * 渲染策略：key 不落对话档。挂载时 GET /api/locate/config 拿脱敏态——
 * hasKey 真则挂引擎（瓦片走服务端代理 /api/locate/tiles，浏览器永不见 key）。
 * 引擎：plugins/locate-map/lib/map-engine.mjs（v3 原型验证通过：拖动无漂移/
 * 双指缩放锚定中点/测距正常/瓦片 wprd 通道必须带 z）。
 */
import { useEffect, useRef, useState } from 'react';
import { createMapEngine } from './lib/map-engine.mjs';

type ArtifactData = {
  lat: number; lng: number; acc?: number;
  label?: string; hasKey?: boolean; maskedKey?: string;
};

function proxyTileUrl(x: number, y: number, z: number, layer: string) {
  // 服务端代理（key 在服务端，合规通道）；layer: std | sat | lbl
  return `/api/locate/tiles?x=${x}&y=${y}&z=${z}&layer=${layer}`;
}

export function LocateMapCard({ data, title }: { data?: ArtifactData; title?: string }) {
  const d = data;
  const wrapRef = useRef<HTMLDivElement>(null);
  const engineRef = useRef<ReturnType<typeof createMapEngine> | null>(null);
  const [mode, setMode] = useState<'loading' | 'map' | 'plain' | 'error'>('loading');
  const [hint, setHint] = useState('');
  const [sat, setSat] = useState(false);
  const [measuring, setMeasuring] = useState(false);
  const [scaleTxt, setScaleTxt] = useState('');

  const lat = d?.lat ?? 0, lng = d?.lng ?? 0, acc = d?.acc ?? 0;
  const label = d?.label || title || '位置';

  // 数值合法性：不合法才 error（wrapRef 存在与否不再影响判定——死锁 bug 已在引擎架构中根治）
  useEffect(() => {
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || (!lat && !lng)) {
      setMode('error');
      return;
    }
    let dead = false;
    setMode('loading');
    fetch('/api/locate/config', { credentials: 'include' })
      .then(r => r.json())
      .then(j => {
        if (dead) return;
        if (j?.hasKey) { setMode('map'); setHint(''); }
        else { setMode('plain'); setHint('未配置高德 Web key——在「定位地图」面板配置后即可渲染交互地图'); }
      })
      .catch(() => { if (!dead) { setMode('plain'); setHint('地图服务暂不可用'); } });
    return () => { dead = true; };
  }, [lat, lng]);

  // mode 变为 map 时挂引擎（wrapRef 此时必然存在：map 分支渲染容器）
  useEffect(() => {
    if (mode !== 'map') return;
    const wrap = wrapRef.current;
    if (!wrap || engineRef.current) return;
    const eng = createMapEngine({
      tileUrl: proxyTileUrl,
      marker: { lngWgs: lng, latWgs: lat, acc },
      zoom: 16,
    });
    eng.attach(wrap);
    engineRef.current = eng;
    return () => { eng.detach(); engineRef.current = null; };
  }, [mode, lat, lng, acc]);

  // 比例尺文本（独立低频刷新，避免每帧 setState）
  useEffect(() => {
    if (mode !== 'map' || !engineRef.current) return;
    let dead = false;
    const tick = () => {
      if (dead) return;
      const eng = engineRef.current;
      if (eng) {
        // 近似：层级→比例尺文本
        const z = eng.getCenter().z;
        const meters = [100, 200, 500, 1000, 2000][Math.max(0, Math.min(4, z - 14))] || 100;
        setScaleTxt(meters >= 1000 ? meters / 1000 + 'km' : meters + 'm');
      }
      setTimeout(tick, 800);
    };
    tick();
    return () => { dead = true; };
  }, [mode]);

  const toggleLayer = () => {
    const eng = engineRef.current;
    if (!eng) return;
    const next = sat ? 'std' : 'sat';
    eng.setLayer(next);
    setSat(!sat);
  };

  const goHome = () => engineRef.current?.home();

  const toggleMeasure = () => {
    const eng = engineRef.current;
    if (!eng) return;
    const next = !measuring;
    eng.setMeasure(next);
    setMeasuring(next);
  };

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
          <div className="lm-zoomcol">
            <button className="lm-iconbtn" title="放大" onClick={() => zoomBy(engineRef.current, 1)}>＋</button>
            <button className="lm-iconbtn" title="缩小" onClick={() => zoomBy(engineRef.current, -1)}>－</button>
            <button className="lm-iconbtn" title="回到定位点" onClick={goHome}>◎</button>
          </div>
          <div className="lm-foot">
            <button className="lm-btn" onClick={toggleLayer}>{sat ? '标准图' : '卫星图'}</button>
            <button className={`lm-btn${measuring ? ' lm-btn-warn' : ''}`} onClick={toggleMeasure}>
              {measuring ? '退出测距' : '测距'}
            </button>
            <span className="lm-note">双击放大 · 双指缩放{measuring ? ' · 点图加点' : ''}</span>
            {scaleTxt && <span className="lm-scale">{scaleTxt}</span>}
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

function zoomBy(eng: ReturnType<typeof createMapEngine> | null, dz: number) {
  if (!eng) return;
  const c = eng.getCenter();
  eng.setCenter(c.lngWgs, c.latWgs, Math.min(18, Math.max(3, c.z + dz)));
}
