/**
 * 全局面板分类（2026-11-30 重构：36 个 tab 无层级 → 四组）。
 *
 * 为什么用一张默认映射表而不是逐插件改 manifest：
 *   36 个面板写在 35 个插件的 manifest 里，逐处改容易漏且难以复审；
 *   分类是「面向用户的导航归类」，不是插件自身能力，放宿主统一维护更合适。
 *   插件仍可在 contributes.slots 里显式声明 category 覆盖默认值。
 *
 * 兜底原则：未登记的插件一律归 'ops'（其他），保证一个面板都不会消失。
 */
import type { PanelCategory } from './types';

export interface CategoryDef {
  id: PanelCategory;
  label: string;
}

/** 分组顺序即 tab 条里分组切换条的显示顺序 */
export const PANEL_CATEGORIES: CategoryDef[] = [
  { id: 'core', label: '常用' },
  { id: 'tools', label: '工具' },
  { id: 'dev', label: '开发' },
  { id: 'ops', label: '其他' },
];

/** 插件 id → 分类（首次归类，2026-11-30） */
const BY_PLUGIN: Record<string, PanelCategory> = {
  // 常用：每天都在动的
  'chat-lite': 'core',
  'file-browser': 'core',
  'long-memory': 'core',
  'pocket-ledger': 'core',
  'personal-hub': 'core',
  'html-preview': 'core',
  'notification-center': 'core',
  // 工具：日常增强
  'plugin-manager': 'tools',
  'plugin-market': 'tools',
  'git-panel': 'tools',
  'translate': 'tools',
  'browser-lite': 'tools',
  'media-inbox': 'tools',
  'cron-agent': 'tools',
  'pet-buddy': 'tools',
  'voice-radio': 'tools',
  'agent-files': 'tools',
  // 开发 / 调试
  'cap-panel': 'dev',
  'model-admin': 'dev',
  'agent-bash': 'dev',
  'mcp-bridge': 'dev',
  'hook-bridge': 'dev',
  'skill-loader': 'dev',
  'chat-commands': 'dev',
  'system-prompt': 'dev',
  'token-ledger': 'dev',
  'ai-console': 'dev',
  'ai-events': 'dev',
  'phone-agent': 'dev',
  'transcript-share': 'dev',
  // 运维 / 其他
  'app-updater': 'ops',
  'standalone-mode': 'ops',
  'mock-auth': 'ops',
  'mobile-companion': 'ops',
  'starter-suggestions': 'ops',
};

export function defaultCategoryOf(pluginId: string): PanelCategory {
  return BY_PLUGIN[pluginId] ?? 'ops';
}
