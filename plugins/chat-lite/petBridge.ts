/**
 * petBridge：chat-lite 暴露给桌宠（pet-buddy）的对话引擎桥（2026-11-30）。
 *
 * 设计目标（用户拍板「桌宠对话实际还是 AI 对话、加一个对话类型、避免重复实现」）：
 * 桌宠就地对话**复用 chat-lite 的完整对话链路**——会话持久化/云同步、会话级 modelRef/
 * workspaceId、发送+流式+工具卡、记忆注入、runner 编排，全部共用；pet-buddy 只做 UI 门面
 * （头顶 ··· 菜单 + 气泡），不重造对话引擎。
 *
 * 实现形态：chat-lite setup 把本桥挂到 window[CHANNEL_PET_CHAT]，pet-buddy 读同一常量取用。
 * 与 CHANNEL_SESSION_ACTIVE/CHANNEL_FILE_BROWSER_COMPOSE 同一「window 桥」模式——跨插件
 * 零 import 依赖，字面量只在共享目录定义一次（构建门禁禁裸 __XXX__）。
 */
import { CHANNEL_PET_CHAT } from '../shared/petBridgeChannel';
import { useSessionStore, isToolCard } from './store';
import type { StoreMessage } from './store';
import { SRV } from './serverApi';

/** 可选工作区（服务端 /api/fs/roots 的登记根，只取可用项） */
export interface PetWorkspace {
  id: string;
  label: string;
  path: string;
}

/** 气泡渲染用的单条消息（纯文本口径，工具卡/思考流不进正文） */
export interface PetChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  streaming: boolean;
}

/** 桌宠对话桥契约（pet-buddy 消费） */
export interface PetChatBridge {
  /** 取（或建）该桌宠的专属会话：kind='pet' + petId 定位，重复调用幂等。
   *  memoryScope 在新建时写入；已存在时不覆盖（改记忆域走 setMemoryScope）。 */
  ensure(petId: string, title: string, memoryScope?: string): string;
  /** 向指定桌宠会话发送文本（复用 sendToSession，不切 activeId） */
  send(sessionId: string, text: string): Promise<void>;
  /** 读该会话的可渲染消息快照 */
  snapshot(sessionId: string): PetChatMessage[];
  /** 订阅该会话的消息变化（zustand 全量订阅 + 会话内消息指纹去重）；返回取消函数 */
  subscribe(sessionId: string, cb: () => void): () => void;
  /** 切换该会话记忆域（独享 pet.<id> / 共用 ''），随 meta 上云 */
  setMemoryScope(sessionId: string, scope: string): void;
  /** 设置该会话模型（providerId|modelId；空=跟随全局默认） */
  setModel(sessionId: string, providerId: string, modelId: string): void;
  /** 设置该会话工作区 root id（空=跟随全局默认；随 meta 上云） */
  setWorkspace(sessionId: string, workspaceId: string): void;
  /** 可选工作区列表（复用 file-browser 的登记根，不在桌宠侧重造） */
  workspaces(): Promise<PetWorkspace[]>;
  /** 该会话是否仍在流式输出 */
  isStreaming(sessionId: string): boolean;
}

export function installPetBridge(deps: {
  send: (sessionId: string, text: string) => Promise<void>;
  visibleText: (m: StoreMessage) => string;
}): void {
  const snapshotOf = (sessionId: string): PetChatMessage[] => {
    const session = useSessionStore.getState().sessions.find((s) => s.id === sessionId);
    if (!session) return [];
    return session.messages
      .filter((m) => {
        if (isToolCard(m) || (m.role !== 'user' && m.role !== 'assistant')) return false;
        // 纯工具/思考/媒体块的 assistant 消息可见文本为空——不进气泡，避免一片空白。
        // 流式中的空消息保留（气泡显示 …），流结束仍为空则自然不显示。
        const streaming = !!(m as { streaming?: boolean }).streaming;
        return m.role === 'user' || streaming || deps.visibleText(m).trim() !== '';
      })
      .map((m) => ({
        id: m.id,
        role: m.role as 'user' | 'assistant',
        text: deps.visibleText(m),
        streaming: !!(m as { streaming?: boolean }).streaming,
      }));
  };

  const bridge: PetChatBridge = {
    ensure(petId, title, memoryScope) {
      const st = useSessionStore.getState();
      const found = st.sessions.find((s) => s.kind === 'pet' && s.petId === petId);
      if (found) return found.id;
      return st.createSession(title, { kind: 'pet', petId, memoryScope: memoryScope || undefined });
    },
    send(sessionId, text) {
      return deps.send(sessionId, text);
    },
    snapshot(sessionId) {
      return snapshotOf(sessionId);
    },
    subscribe(sessionId, cb) {
      let lastFingerprint = '';
      return useSessionStore.subscribe((st) => {
        const session = st.sessions.find((s) => s.id === sessionId);
        if (!session) return;
        // 指纹 = 消息条数 + 末条正文长度 + streaming 态：流式 delta 期间也能刷新气泡
        const last = session.messages[session.messages.length - 1];
        const fp = `${session.messages.length}:${last ? deps.visibleText(last).length : 0}:${last && (last as { streaming?: boolean }).streaming ? 1 : 0}`;
        if (fp === lastFingerprint) return;
        lastFingerprint = fp;
        cb();
      });
    },
    setMemoryScope(sessionId, scope) {
      useSessionStore.getState().setSessionMeta(sessionId, { memoryScope: scope || undefined });
    },
    setModel(sessionId, providerId, modelId) {
      const patch = providerId || modelId
        ? { providerId: providerId || undefined, modelId: modelId || undefined }
        : {};
      useSessionStore.getState().setSessionModelRef(sessionId, patch);
    },
    isStreaming(sessionId) {
      const session = useSessionStore.getState().sessions.find((s) => s.id === sessionId);
      return !!session?.messages.some((m) => !isToolCard(m) && (m as { streaming?: boolean }).streaming);
    },
    setWorkspace(sessionId, workspaceId) {
      useSessionStore.getState().setSessionWorkspace(sessionId, workspaceId || undefined);
    },
    async workspaces() {
      // 端点经 SRV 登记（本文件是 chat-lite 的唯一跨插件 HTTP 出处）
      try {
        const r = await fetch(`${SRV.fs}/roots`, { credentials: 'include' });
        const j = (await r.json().catch(() => null)) as {
          roots?: Array<{ id?: string; label?: string; path?: string; missing?: boolean }>;
        } | null;
        return (j?.roots ?? [])
          .filter((x): x is { id: string; label: string; path: string } =>
            !!x && typeof x.id === 'string' && typeof x.path === 'string' && !x.missing)
          .map((x) => ({ id: x.id, label: x.label || x.path, path: x.path }));
      } catch {
        return [];
      }
    },
  };
  (window as unknown as Record<string, unknown>)[CHANNEL_PET_CHAT] = bridge;
}
