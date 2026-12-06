/**
 * panel-session 的 UI 半边：通用兜底渲染器登记。
 *
 * 服务端（server.mjs + tool.mjs）提供 PanelSession 会话层与 AI 工具；
 * 本入口只做一件事——把 PanelSessionCard 登记为 `panel-session.*` 的**通配兜底**
 * artifact 渲染器：任何 kind 的 PanelSession 产物，若该 kind 插件没有自己的
 * 专用渲染器（如 paint-board），就由本卡按 kind 解析插件 panel 组件嵌入。
 *
 * 优先级说明：chat-lite ArtifactSlot 先查精确 rendererType 注册表（paint-board
 * 的 panel-session.paint-board 命中专用卡），未命中才走本兜底——专用渲染器不受影响。
 *
 * 技术细节：registry.json 的 module 指向 plugin.js（esm bundle）+ plugin.json
 * （清单）。渲染器是全局单例注册表（window.__PLITE_ARTIFACT_RENDERERS__），
 * 通配键固定为 '__wildcard__'，chat-lite 侧按前缀 panel-session. 匹配消费。
 */
import type { LitePlugin, SlotHostApi } from '@sdk';
import { CHANNEL_ARTIFACT_RENDERERS, CHANNEL_ARTIFACT_TOOL_NAMES } from '@sdk';
import { PanelSessionCard } from './PanelSessionCard';

export const panelSessionPlugin: LitePlugin = {
  manifest: {
    id: 'panel-session',
    name: '面板会话',
    version: '0.2.0',
    capabilities: [],
    provides: [],
    events: [],
  },
  setup(_api: SlotHostApi) {
    const w = window as unknown as Record<string, unknown>;
    // 通配兜底渲染器：chat-lite 对 rendererType 以 'panel-session.' 开头且精确表
    // 未命中的产物，调用本组件渲染（props 同专用渲染器：{ callId, title, data }）
    const registry = (w[CHANNEL_ARTIFACT_RENDERERS] ?? {}) as Record<string, unknown>;
    registry['__wildcard__panel-session.'] = (props: { callId: string; title?: string; data: Record<string, unknown> }) =>
      PanelSessionCard(props);
    w[CHANNEL_ARTIFACT_RENDERERS] = registry;
    // 产物型工具名：panel_* 产生的 artifact 让过程块组保持平铺（paint-board 已登
    // panel_open/panel_update，这里补齐 panel_get/panel_snapshot/panel_act）
    const names = (w[CHANNEL_ARTIFACT_TOOL_NAMES] instanceof Set ? w[CHANNEL_ARTIFACT_TOOL_NAMES] : new Set()) as Set<string>;
    for (const n of ['panel_open', 'panel_update', 'panel_get', 'panel_snapshot', 'panel_act']) names.add(n);
    w[CHANNEL_ARTIFACT_TOOL_NAMES] = names;
  },
};

export default panelSessionPlugin;
