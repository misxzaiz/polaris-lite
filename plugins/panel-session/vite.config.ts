import { createPluginConfig } from '../shared.plugin-config';

// panel-session：服务端会话层（server.mjs + AI 工具）+ 前端通用兜底渲染器
// （PanelSessionCard：panel_open 的产物按 kind 解析插件 panel 组件嵌入对话）。
export default createPluginConfig('panel-session', './index.tsx', 'dist');
