/**
 * panel-session 的 UI 半边占位：本插件是纯服务端能力（server.mjs + AI 工具
 * panel_open/panel_update/panel_get），无面板/无槽位。保留空插件对象让
 * 构建产物有合法入口，registry 登记后前端加载零开销。
 */
import type { LitePlugin } from '@sdk';

export const panelSessionPlugin: LitePlugin = {
  manifest: {
    id: 'panel-session',
    name: '面板会话',
    version: '0.1.0',
    capabilities: [],
    provides: [],
    events: [],
  },
};

export default panelSessionPlugin;
