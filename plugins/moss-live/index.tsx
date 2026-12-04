/**
 * moss-live 插件：人生旁白（MOSS-Live-1.0 实时语音/视觉对话）。
 *
 * - panel 槽：通话面板（三导演人格 + 字幕流 + 计时积分 + 挂断停表）
 * - audio.ts：全双工音频引擎（上行 16k PCM16 采集 / 下行 48k PCM16 播放，
 *   AudioWorklet 内联重采样，无额外构建依赖）
 * - server 半边（server.mjs）：/api/moss-live/* REST + WS 代理（Key 只在服务端，
 *   浏览器无法带 Authorization 头连上游 → 代理是官方文档明示的硬需求）
 */
import type { LitePlugin, SlotHostApi } from '@sdk';
import { MossLivePanel } from './Panel';
import './panel.css';

let hostApi: SlotHostApi | null = null;

export const mossLivePlugin: LitePlugin = {
  manifest: {
    id: 'moss-live',
    name: '人生旁白',
    version: '0.1.0',
    capabilities: [],
    provides: [],
    events: [],
    contributes: {
      slots: [{ slot: 'panel', component: 'MossLivePanel', order: 41, title: '旁白' }],
    },
  },
  setup(api: SlotHostApi) {
    hostApi = api;
  },
};

export { MossLivePanel };
export default mossLivePlugin;
export { MossLiveCall } from './audio';
export const _internal = { getHost: () => hostApi };
