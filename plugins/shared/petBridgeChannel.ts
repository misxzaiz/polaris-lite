/**
 * 桌宠对话桥通道常量（插件间共享点）。
 *
 * 为什么在 plugins/shared 而不在 @sdk：这不是宿主契约，只是 pet-buddy 与
 * chat-lite 两个插件之间的私有约定（挂桥方与取桥方）。@sdk 只放宿主定义的
 * 通用契约；插件间的通道常量放共享目录，避免宿主 SDK 认识具体插件业务。
 *
 * 实现形态：chat-lite 在 setup 挂桥到 window[CHANNEL_PET_CHAT]，
 * pet-buddy 经同一常量取用。详见 plugins/chat-lite/petBridge.ts。
 */

/** 桌宠对话桥 window 键（chat-lite 在 setup 挂、pet-buddy 消费）：桌宠就地对话复用
 *  chat-lite 的完整对话引擎（会话/发送/流式/工具卡/记忆/工作区/同步），pet-buddy 只做 UI 门面。
 *  @sdk 侧另有同值兼容重导出（plugins/sdk/index.ts）。实现见 plugins/chat-lite/petBridge.ts 的 PetChatBridge 契约。 */
export const CHANNEL_PET_CHAT = '__PLITE_PET_CHAT__';
