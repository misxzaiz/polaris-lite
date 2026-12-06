/**
 * phone-track 存取层（面板与 AI 工具共用）。
 *
 * 存储经 cap.kv（namespace='phone-track'，服务端 sqlite）：
 *   key = 'track.day.<YYYY-MM-DD>' → Track[]（当天足迹数组）
 *   key = 'settings'               → { amapKey?: string }（高德底图 key，可选）
 *
 * Track 结构：
 *   { id, at(ISO 时间), lat, lng, accuracy, place(地名), address?, note?, src('manual'|'ai') }
 * 足迹按天分组存取；写入读日键 → 追加（id 幂等去重）→ 写回。
 */
import type { SlotHostApi } from '@sdk';

export interface Track {
  id: string;
  at: string;
  lat: number;
  lng: number;
  accuracy?: number;
  place?: string;
  address?: string;
  note?: string;
  src: 'manual' | 'ai';
}

export interface TrackSettings {
  amapKey?: string;
}

export const NS = 'phone-track';

let api: SlotHostApi | null = null;
export function setTrackApi(a: SlotHostApi | null): void { api = a; }

async function kvGet<T>(key: string): Promise<T | null> {
  if (!api) return null;
  const res = await api.dispatch<{ value?: T }>({ target: 'cap.kv', action: 'get', payload: { namespace: NS, key } });
  return res.ok ? (res.data?.value ?? null) : null;
}

async function kvSet(key: string, value: unknown): Promise<void> {
  await api?.dispatch({ target: 'cap.kv', action: 'set', payload: { namespace: NS, key, value } });
}

export function dayKey(d: Date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `track.day.${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export function dayLabelOf(key: string): string {
  return key.replace(/^track\.day\./, '');
}

async function listDayKeys(): Promise<string[]> {
  if (!api) return [];
  const res = await api.dispatch<{ keys?: string[] }>({ target: 'cap.kv', action: 'list', payload: { namespace: NS } });
  return (res.data?.keys ?? []).filter((k) => typeof k === 'string' && k.startsWith('track.day.')).sort();
}

export async function loadDay(day: string): Promise<Track[]> {
  const label = day.includes('-') && !day.startsWith('track.') ? day : dayLabelOf(day);
  const key = day.startsWith('track.') ? day : `track.day.${label}`;
  const list = await kvGet<Track[]>(key);
  if (!Array.isArray(list)) return [];
  return list.filter((t) => t && typeof t.lat === 'number' && typeof t.lng === 'number');
}

export async function loadDays(limitDays = 14): Promise<Array<{ day: string; tracks: Track[] }>> {
  const keys = await listDayKeys();
  const days: Array<{ day: string; tracks: Track[] }> = [];
  for (const k of keys.slice(-limitDays)) {
    const tracks = await loadDay(k);
    if (tracks.length) days.push({ day: dayLabelOf(k), tracks: tracks.sort((a, b) => a.at.localeCompare(b.at)) });
  }
  return days.reverse();
}

export async function saveDay(day: string, tracks: Track[]): Promise<void> {
  const key = day.startsWith('track.') ? day : `track.day.${day}`;
  await kvSet(key, tracks);
}

export function newId(): string {
  return `t${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
}

export async function addTrack(t: Track): Promise<Track> {
  const label = t.at.slice(0, 10);
  const list = await loadDay(label);
  if (!list.some((x) => x.id === t.id)) list.push(t);
  await saveDay(label, list.sort((a, b) => a.at.localeCompare(b.at)));
  return t;
}

export async function removeTrack(id: string): Promise<boolean> {
  const days = await loadDays(60);
  for (const { day, tracks } of days) {
    const next = tracks.filter((t) => t.id !== id);
    if (next.length !== tracks.length) {
      await saveDay(day, next);
      return true;
    }
  }
  return false;
}

export async function loadSettings(): Promise<TrackSettings> {
  const s = await kvGet<Partial<TrackSettings>>('settings');
  return { ...(s && typeof s === 'object' ? s : {}) };
}

export async function saveSettings(s: TrackSettings): Promise<void> {
  await kvSet('settings', s);
}

/**
 * WGS-84（GPS）→ GCJ-02（高德底图）纠偏：开源公式（约 20 行），仅在高德底图时用。
 * OSM/Leaflet 原生坐标无需转换。
 */
export function wgs84ToGcj02(lat: number, lng: number): { lat: number; lng: number } {
  const a = 6378245.0;
  const ee = 0.00669342162296594323;
  const dLat = (x: number, y: number) => {
    let ret = -100.0 + 2.0 * x + 3.0 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x));
    ret += (20.0 * Math.sin(6.0 * x * Math.PI) + 20.0 * Math.sin(2.0 * x * Math.PI)) * 2.0 / 3.0;
    ret += (20.0 * Math.sin(y * Math.PI) + 40.0 * Math.sin(y / 3.0 * Math.PI)) * 2.0 / 3.0;
    ret += (160.0 * Math.sin(y / 12.0 * Math.PI) + 320 * Math.sin(y * Math.PI / 30.0)) * 2.0 / 3.0;
    return ret;
  };
  const dLng = (x: number, y: number) => {
    let ret = 300.0 + x + 2.0 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x));
    ret += (20.0 * Math.sin(6.0 * x * Math.PI) + 20.0 * Math.sin(2.0 * x * Math.PI)) * 2.0 / 3.0;
    ret += (20.0 * Math.sin(x * Math.PI) + 40.0 * Math.sin(x / 3.0 * Math.PI)) * 2.0 / 3.0;
    ret += (150.0 * Math.sin(x / 12.0 * Math.PI) + 300.0 * Math.sin(x / 30.0 * Math.PI)) * 2.0 / 3.0;
    return ret;
  };
  let dLatV = dLat(lng - 105.0, lat - 35.0);
  let dLngV = dLng(lng - 105.0, lat - 35.0);
  const radLat = (lat / 180.0) * Math.PI;
  let magic = Math.sin(radLat);
  magic = 1 - ee * magic * magic;
  const sqrtMagic = Math.sqrt(magic);
  dLatV = (dLatV * 180.0) / ((a * (1 - ee)) / (magic * sqrtMagic) * Math.PI);
  dLngV = (dLngV * 180.0) / (a / sqrtMagic * Math.cos(radLat) * Math.PI);
  return { lat: lat + dLatV, lng: lng + dLngV };
}

/**
 * 逆地理编码（BigDataCloud 免 key，已验证可用）：坐标 → 地名。
 * 失败返回 null（调用方降级显示坐标）。
 */
export async function reverseGeocode(lat: number, lng: number): Promise<{ place: string; address?: string } | null> {
  try {
    const url = `https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${lat}&longitude=${lng}&localityLanguage=zh`;
    const r = await fetch(url, { signal: AbortSignal.timeout(8000) });
    if (!r.ok) return null;
    const j = (await r.json()) as { locality?: string; city?: string; principalSubdivision?: string };
    const place = [j.locality, j.city, j.principalSubdivision].filter(Boolean).join(' · ') || null;
    return place ? { place } : null;
  } catch {
    return null;
  }
}
