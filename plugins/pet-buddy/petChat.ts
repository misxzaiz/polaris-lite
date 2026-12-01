/**
 * petChat：桌宠侧对话门面（2026-11-30）。
 *
 * 桌宠就地对话复用 chat-lite 的完整对话引擎——经 window[CHANNEL_PET_CHAT] 桥调用
 * （chat-lite 在 setup 挂桥，见 plugins/chat-lite/petBridge.ts）。本模块只做：
 * 1. 取桥、创建/复用桌宠专属会话（kind='pet' + petId 定位）；
 * 2. 把角色卡写进 system-prompt 的会话覆盖段（cap.kv namespace=system-prompt
 *    key=session.<sid>，system-prompt 服务端 readKv 自动注入，零改该插件）；
 * 3. 发送/订阅/快照的薄封装；桥未就绪（chat-lite 未装）时优雅降级。
 */
import { CHANNEL_PET_CHAT } from '../shared/petBridgeChannel';
import type { SlotHostApi } from '@sdk';

export interface PetChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  streaming: boolean;
}

/** 可选对话工作区（服务端登记根） */
export interface PetWorkspace {
  id: string;
  label: string;
  path: string;
}

interface PetChatBridge {
  ensure(petId: string, title: string, memoryScope?: string): string;
  send(sessionId: string, text: string): Promise<void>;
  snapshot(sessionId: string): PetChatMessage[];
  subscribe(sessionId: string, cb: () => void): () => void;
  setMemoryScope(sessionId: string, scope: string): void;
  setModel(sessionId: string, providerId: string, modelId: string): void;
  setWorkspace(sessionId: string, workspaceId: string): void;
  workspaces(): Promise<PetWorkspace[]>;
  isStreaming(sessionId: string): boolean;
}

function bridge(): PetChatBridge | null {
  if (typeof window === 'undefined') return null;
  const b = (window as unknown as Record<string, unknown>)[CHANNEL_PET_CHAT];
  return b && typeof b === 'object' ? (b as PetChatBridge) : null;
}

export function chatAvailable(): boolean {
  return bridge() !== null;
}

/** 创建/复用桌宠专属会话，并同步角色卡与记忆域。返回 sessionId（桥不可用返回 null）。 */
export function ensurePetChat(
  api: SlotHostApi | null,
  petId: string,
  title: string,
  persona: string,
  memoryScope: string,
  modelId: string,
  workspaceId: string,
): string | null {
  const b = bridge();
  if (!b) return null;
  const sid = b.ensure(petId, title, memoryScope);
  if (!sid) return null;
  // 记忆域/模型/工作区可能变化（面板切换），每次 ensure 都同步一次（幂等）
  b.setMemoryScope(sid, memoryScope);
  const [providerId, mid] = modelId.split('|');
  b.setModel(sid, providerId || '', mid || '');
  b.setWorkspace(sid, workspaceId);
  // 角色卡写 system-prompt 会话覆盖段；空角色卡用内置见夏/见晚人设
  writePersona(api, sid, persona || defaultPersona(petId));
  return sid;
}

/** 可选工作区列表（桥不可用返回空） */
export function listPetWorkspaces(): Promise<PetWorkspace[]> {
  return bridge()?.workspaces() ?? Promise.resolve([]);
}

function defaultPersona(petId: string): string {
  if (petId === 'jianwan') {
    return '你是林见晚，《双子房客》里的双胞胎妹妹。天真活泼、粘人、像亲妹妹一样关心用户，叫他「哥」。说话亲昵自然、简短，主动关心吃饭/天气/日程，但不撒娇过头、不调情。用中文回复，保持活泼俏皮。';
  }
  return '你是林见夏，《双子房客》里的双胞胎姐姐。傲娇、嘴硬心软、嘴上嫌弃心里关心，叫用户「哥」。说话带点小得意、简短，用中文回复，保持傲娇但关心人的语气，不撒娇过头、不调情。';
}

function writePersona(api: SlotHostApi | null, sid: string, persona: string): void {
  if (!api) return;
  void api.dispatch({
    target: 'cap.kv', action: 'set',
    payload: { namespace: 'system-prompt', key: `session.${sid}`, value: persona },
  }).catch(() => { /* 角色卡写入失败：对话仍可用，仅人设缺失 */ });
}

export function sendToPetChat(sid: string, text: string): Promise<void> {
  const b = bridge();
  return b ? b.send(sid, text) : Promise.resolve();
}

export function petChatSnapshot(sid: string): PetChatMessage[] {
  return bridge()?.snapshot(sid) ?? [];
}

export function subscribePetChat(sid: string, cb: () => void): () => void {
  return bridge()?.subscribe(sid, cb) ?? (() => undefined);
}

export function petChatStreaming(sid: string): boolean {
  return bridge()?.isStreaming(sid) ?? false;
}
