/**
 * phone-track 面板：足迹时间线 + Leaflet 地图。
 * 手机优先（两列网格/底部 Tab），桌面兼容。
 * 地图：Leaflet + OSM 免 key 默认；设置里填高德 key 可切中文底图（自动 GCJ-02 纠偏）。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import type { Track } from './store';
import {
  addTrack, loadDays, loadSettings, newId, removeTrack, reverseGeocode, saveSettings, setTrackApi, wgs84ToGcj02,
} from './store';
import type { SlotHostApi } from '@sdk';
import './panel.css';

type DayGroup = { day: string; tracks: Track[] };

export function TrackPanel(): JSX.Element {
  const [tab, setTab] = useState<'timeline' | 'map'>('timeline');
  const [days, setDays] = useState<DayGroup[]>([]);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [amapKey, setAmapKey] = useState('');
  const [keyDraft, setKeyDraft] = useState('');
  const [noteDraft, setNoteDraft] = useState('');
  const mapDivRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const layerRef = useRef<L.LayerGroup | null>(null);
  const tilesRef = useRef<L.TileLayer | null>(null);

  const refresh = useCallback(async () => {
    setDays(await loadDays(14));
  }, []);

  useEffect(() => {
    void (async () => {
      const s = await loadSettings();
      setAmapKey(s.amapKey ?? '');
      setKeyDraft(s.amapKey ?? '');
    })();
    void refresh();
  }, [refresh]);

  const toast = (m: string) => { setMsg(m); window.setTimeout(() => setMsg(''), 2600); };

  /** 浏览器定位记一笔（与手机 phone location 同源：都是浏览器 Geolocation） */
  const locate = async () => {
    if (!navigator.geolocation) { toast('此设备不支持定位'); return; }
    setBusy(true);
    try {
      const pos = await new Promise<GeolocationPosition>((res, rej) => {
        navigator.geolocation.getCurrentPosition(res, rej, { enableHighAccuracy: true, timeout: 12_000 });
      });
      const lat = pos.coords.latitude; const lng = pos.coords.longitude;
      const geo = await reverseGeocode(lat, lng);
      await addTrack({
        id: newId(), at: new Date().toISOString(), lat, lng, accuracy: pos.coords.accuracy,
        place: geo?.place ?? `${lat.toFixed(4)}, ${lng.toFixed(4)}`, src: 'manual',
        note: noteDraft.trim() || undefined,
      });
      noteDraft.trim() && setNoteDraft('');
      await refresh();
      toast(`已记录 ✅ ${geo?.place ?? '坐标已存'}`);
    } catch (e) {
      toast(e instanceof Error ? `定位失败：${e.message}` : '定位失败');
    } finally { setBusy(false); }
  };

  const del = async (id: string) => {
    await removeTrack(id);
    await refresh();
  };

  const today = new Date().toISOString().slice(0, 10);
  const todayTracks = useMemo(() => days.find((d) => d.day === today)?.tracks ?? [], [days, today]);

  /** 切底图：有高德 key = 高德瓦片（GCJ-02，标点纠偏），无 = OSM（WGS-84 原生） */
  const applyBasemap = useCallback((key: string) => {
    const map = mapRef.current;
    if (!map) return;
    if (tilesRef.current) { map.removeLayer(tilesRef.current); tilesRef.current = null; }
    if (key) {
      tilesRef.current = L.tileLayer(`https://webrd0${1 + (Math.floor(Math.random() * 4))}.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=8&x={x}&y={y}&z={z}`, { maxZoom: 19, attribution: '高德底图' });
    } else {
      tilesRef.current = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap' });
    }
    tilesRef.current.addTo(map).bringToBack();
    layerRef.current?.remove();
    layerRef.current = L.layerGroup().addTo(map);
    const useGcj = !!key;
    const pts = todayTracks.map((t) => (useGcj ? wgs84ToGcj02(t.lat, t.lng) : { lat: t.lat, lng: t.lng }));
    pts.forEach((p, i) => {
      L.circleMarker([p.lat, p.lng], { radius: 7, color: '#4f6ef7', fillOpacity: 0.9 })
        .bindPopup(`${todayTracks[i].place ?? ''}<br/><small>${todayTracks[i].at.slice(11, 16)}</small>`)
        .addTo(layerRef.current!);
    });
    if (pts.length > 1) L.polyline(pts.map((p) => [p.lat, p.lng] as [number, number]), { color: '#4f6ef7', dashArray: '6 4' }).addTo(layerRef.current!);
    if (pts.length) map.fitBounds(L.latLngBounds(pts.map((p) => [p.lat, p.lng] as [number, number])).pad(0.25));
  }, [todayTracks]);

  useEffect(() => {
    if (tab !== 'map' || !mapDivRef.current || mapRef.current) { if (tab === 'map' && mapRef.current) applyBasemap(amapKey); return; }
    mapRef.current = L.map(mapDivRef.current, { zoomControl: false });
    L.control.zoom({ position: 'bottomright' }).addTo(mapRef.current);
    mapRef.current.setView([22.57, 113.88], 12);
    applyBasemap(amapKey);
  }, [tab, amapKey, applyBasemap]);

  const saveKey = async () => {
    await saveSettings({ amapKey: keyDraft.trim() || undefined });
    setAmapKey(keyDraft.trim());
    toast(keyDraft.trim() ? '已切高德底图 ✅' : '已切回 OSM 底图');
  };

  return (
    <div className="ptk-root">
      <div className="ptk-head">
        <div className="ptk-title">🧭 足迹手账<span className="ptk-sub">{days.reduce((n, d) => n + d.tracks.length, 0)} 条 · 近两周</span></div>
        <div className="ptk-tabs">
          <button className={tab === 'timeline' ? 'on' : ''} onClick={() => setTab('timeline')}>时间线</button>
          <button className={tab === 'map' ? 'on' : ''} onClick={() => setTab('map')}>地图</button>
        </div>
      </div>

      {msg && <div className="ptk-toast">{msg}</div>}

      {tab === 'timeline' && (
        <div className="ptk-body">
          <div className="ptk-reccard">
            <input className="ptk-note" placeholder="备注（可选），如：打卡前海石" value={noteDraft} onChange={(e) => setNoteDraft(e.target.value)} />
            <button className="ptk-locbtn" disabled={busy} onClick={locate}>{busy ? '定位中…' : '📍 现在在哪 · 记一笔'}</button>
            <div className="ptk-hint">对 AI 说「记一下我在XX」也可以帮你记（来源标 🤖AI）。手动补记：让 AI「补记：昨天 19:00 拱北口岸」。</div>
          </div>
          {days.length === 0 && <div className="ptk-empty"><div className="em">🧭</div>还没有足迹<br/>点上面按钮记第一笔</div>}
          {days.map(({ day, tracks }) => (
            <div key={day}>
              <div className="ptk-dayhead">{day === today ? '今天' : day}<span /></div>
              {tracks.map((t) => (
                <div key={t.id} className="ptk-card">
                  <div className="ptk-info">
                    <div className="ptk-place">{t.place ?? `${t.lat.toFixed(4)}, ${t.lng.toFixed(4)}`}</div>
                    {t.address && <div className="ptk-addr">{t.address}</div>}
                    <div className="ptk-meta">
                      <span className="ptk-time">{t.at.slice(11, 16)}</span>
                      <span className={'ptk-src' + (t.src === 'ai' ? ' ai' : '')}>{t.src === 'ai' ? '🤖AI 记' : '📍定位'}</span>
                    </div>
                    {t.note && <div className="ptk-note-tag">{t.note}</div>}
                  </div>
                  <button className="ptk-del" onClick={() => del(t.id)}>删</button>
                </div>
              ))}
            </div>
          ))}
        </div>
      )}

      {tab === 'map' && (
        <div className="ptk-body">
          <div className="ptk-mapwrap">
            <div ref={mapDivRef} className="ptk-map" />
            <div className="ptk-mapbar">
              <span>今日轨迹 {todayTracks.length} 点{amapKey ? ' · 高德底图' : ' · OSM 底图'}</span>
            </div>
          </div>
          <div className="ptk-keyrow">
            <input className="ptk-keyin" placeholder="高德 Web端(JS API) Key（可选，切中文底图）" value={keyDraft} onChange={(e) => setKeyDraft(e.target.value)} />
            <button className="ptk-keybtn" onClick={saveKey}>应用</button>
          </div>
        </div>
      )}
    </div>
  );
}

export function setApiOnce(api: SlotHostApi | null): void { setTrackApi(api); }
