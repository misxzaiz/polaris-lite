import { createPluginConfig } from '../shared.plugin-config';

// panel-session 是纯服务端插件（server.mjs + AI 工具），无 UI 界面。
// 清单校验要求每个插件有唯一 config/dist；这里产出一个空 bundle 占位，
// 使 registry.json 正常登记（前端加载空插件零开销）。
export default createPluginConfig('panel-session', './index.ts', 'dist');
