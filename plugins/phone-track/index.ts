/**
 * phone-track 插件：足迹手账（记录时间地点 + Leaflet 地图查看）。
 *
 * 职责：
 * - cap.tool.track：AI 足迹工具（record 记一笔 / list 查足迹 / delete 删 / geocode 逆编码）；
 *   AI 说「记一下我在前海石」→ 调 phone location 拿坐标 → geocode 出地名 → record 入 kv。
 * - panel 槽：时间线 + 地图两 Tab 面板（Panel.tsx）。
 * - 存储：store.ts（cap.kv，namespace='phone-track'，按天分组）。
 */
import type { CapabilityHandler, LitePlugin, SlotHostApi } from '@sdk';
import { TrackPanel } from './Panel';
import { setTrackApi, addTrack, loadDays, loadDay, newId, removeTrack, reverseGeocode } from './store';
import type { Track } from './store';

const DESCRIPTOR = {
  cap: 'cap.tool.track',
  name: 'track',
  description:
    '足迹手账：记录「时间+地点」足迹并查看。用户说「记一下我在XX」「打卡XX」「补记：昨天19:00在拱北口岸」时用 record：' +
    '①先调 phone 工具 location 拿当前坐标，再 record（coords 从定位结果取 lat/lng，place 填用户说的地名）；' +
    '②补记历史足迹直接 record（传 date+time+place，无坐标可不传 lat/lng）。' +
    '用户问「我今天去过哪/最近足迹/昨天在哪」用 list。geocode 可把坐标转地名（BigDataCloud 免 key）。' +
    '用户想删足迹用 list 拿 id 再 delete。',
  parameters: {
    type: 'object',
    properties: {
      action: { type: 'string', description: 'record（记一笔）| list（查足迹）| delete（删除）| geocode（坐标转地名）', enum: ['record', 'list', 'delete', 'geocode'] },
      place: { type: 'string', description: '地名（如：前海石公园）' },
      note: { type: 'string', description: '备注（如：看日落）' },
      date: { type: 'string', description: 'today | yesterday | YYYY-MM-DD（补记用，默认 today）' },
      time: { type: 'string', description: 'HH:MM（补记时刻，默认当前）' },
      lat: { type: 'number', description: '纬度（来自 phone location 结果；补记无坐标可不传）' },
      lng: { type: 'number', description: '经度（同上）' },
      accuracy: { type: 'number', description: '定位精度米（来自 phone location）' },
      days: { type: 'number', description: 'list：查最近 N 天（默认 7，最大 30）' },
      day: { type: 'string', description: 'list：只看某天 YYYY-MM-DD（可选）' },
      id: { type: 'string', description: 'delete 的足迹 id（从 list 取）' },
    },
    required: ['action'],
  },
  danger: 'write' as const,
};

function resolveAt(date?: string, time?: string): string {
  const d = date === 'yesterday' || date === '昨天'
    ? new Date(Date.now() - 86_400_000)
    : date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? new Date(date + 'T00:00:00') : new Date();
  if (time && /^\d{1,2}:\d{2}$/.test(time)) {
    const [h, m] = time.split(':').map(Number);
    d.setHours(h, m, 0, 0);
  }
  return d.toISOString();
}

function createTrackHandler(): CapabilityHandler {
  return async (req) => {
    if (req.action === 'describe') {
      return { descriptor: DESCRIPTOR };
    }
    const p = (req.payload ?? {}) as Record<string, unknown>;
    const action = String(p.action ?? '');
    try {
      if (action === 'record') {
        const place = String(p.place ?? '').trim();
        if (!place) return { ok: false, error: 'place 需要（如：前海石公园）' };
        const t: Track = {
          id: newId(),
          at: resolveAt(p.date ? String(p.date) : undefined, p.time ? String(p.time) : undefined),
          lat: typeof p.lat === 'number' ? p.lat : NaN,
          lng: typeof p.lng === 'number' ? p.lng : NaN,
          accuracy: typeof p.accuracy === 'number' ? p.accuracy : undefined,
          place,
          note: p.note ? String(p.note) : undefined,
          src: 'ai',
        };
        const hasCoords = Number.isFinite(t.lat) && Number.isFinite(t.lng);
        if (!hasCoords) { delete (t as Partial<Track>).lat; delete (t as Partial<Track>).lng; }
        await addTrack(t);
        return { ok: true, data: `已记录足迹 ✅ ${place}（${t.at.slice(5, 16).replace('T', ' ')}${hasCoords ? '' : '，无坐标纯补记'}）` };
      }
      if (action === 'list') {
        if (p.day) {
          const tracks = await loadDay(String(p.day));
          return { ok: true, data: { day: String(p.day), tracks } };
        }
        const n = Math.min(Math.max(Number(p.days) || 7, 1), 30);
        const days = await loadDays(n);
        return { ok: true, data: days };
      }
      if (action === 'delete') {
        const id = String(p.id ?? '');
        if (!id) return { ok: false, error: 'id 需要（从 list 取）' };
        const ok = await removeTrack(id);
        return ok ? { ok: true, data: '已删除' } : { ok: false, error: '未找到该足迹' };
      }
      if (action === 'geocode') {
        const lat = Number(p.lat); const lng = Number(p.lng);
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) return { ok: false, error: 'lat/lng 需要' };
        const r = await reverseGeocode(lat, lng);
        return r ? { ok: true, data: r.place } : { ok: false, error: '逆编码失败' };
      }
      return { ok: false, error: `未知动作：${action || '(空)'}` };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  };
}export const phoneTrackPlugin: LitePlugin = {
  manifest: {
    id: 'phone-track',
    name: '足迹手账',
    version: '0.1.0',
    capabilities: ['cap.kv'],
    provides: ['cap.tool.track'],
    events: ['tool-registered', 'track-changed'],
    contributes: {
      slots: [{ slot: 'panel', component: 'TrackPanel', order: 31, title: '足迹' }],
    },
  },
  setup(api: SlotHostApi) {
    setTrackApi(api);
    api.registerCapability.register('cap.tool.track', createTrackHandler());
    api.emit('tool-registered', { cap: 'cap.tool.track', name: 'track' });
  },
};

export { TrackPanel };
export default phoneTrackPlugin;
