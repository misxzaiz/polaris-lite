/**
 * PetChatBubble：桌宠就地对话气泡（2026-11-30）。
 *
 * 点桌宠头顶 ··· 菜单的「对话」弹出。消息渲染/发送/流式全部经 petChat 门面
 * 复用 chat-lite 对话引擎（零重造），本组件只是挂在桌宠旁的输入/展示 UI。
 * portal 到宿主 overlay.root（视口锚点，不随面板滚动漂移）；按桌宠 pos 定位。
 *
 * 形态（2026-11-30 生产级收敛）：只保留「回复框 + 输入框」两框，去掉占地方的
 * 标题栏；× 收成右上角小角标；限宽限高、消息区可上下滚；贴桌宠左上/右上侧。
 */
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ensurePetChat, sendToPetChat, petChatSnapshot, subscribePetChat, petChatStreaming,
  type PetChatMessage,
} from './petChat';
import type { SlotHostApi } from '@sdk';

export interface BubbleProps {
  hostApi: SlotHostApi | null;
  overlayRoot: HTMLElement | null;
  petId: string;
  title: string;
  persona: string;
  memoryScope: string;
  modelId: string;
  pos: { x: number; y: number };
  narrow: boolean;
  onClose: () => void;
}

export function PetChatBubble(props: BubbleProps): JSX.Element | null {
  const { hostApi, overlayRoot, petId, title, persona, memoryScope: scope, modelId, pos, narrow, onClose } = props;
  const [sid, setSid] = useState<string | null>(null);
  const [msgs, setMsgs] = useState<PetChatMessage[]>([]);
  const [draft, setDraft] = useState('');
  const [streaming, setStreaming] = useState(false);
  const bodyRef = useRef<HTMLDivElement | null>(null);

  // 建/复用会话 + 订阅消息变化。会话按 petId 定位（kind='pet'），
  // 切换形象只是换一条会话、各自持久化，关气泡再开会读回同一条，不丢记录。
  useEffect(() => {
    const id = ensurePetChat(hostApi, petId, title, persona, scope, modelId);
    setSid(id);
    if (!id) return;
    const refresh = (): void => {
      setMsgs(petChatSnapshot(id));
      setStreaming(petChatStreaming(id));
    };
    refresh();
    const off = subscribePetChat(id, refresh);
    return () => { off(); };
  }, [hostApi, petId, title, persona, scope, modelId]);

  // 新消息自动滚到底
  useEffect(() => {
    const el = bodyRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [msgs]);

  const submit = (): void => {
    const text = draft.trim();
    if (!sid || !text) return;
    setDraft('');
    void sendToPetChat(sid, text).catch(() => undefined);
  };

  if (!overlayRoot) return null;

  // 定位：贴桌宠上方偏侧。靠右则气泡翻到左侧，避免溢出视口。
  // 桌面限宽 280 / 高 300；窄屏收窄到 74vw、限高 42vh，底部留输入区空间。
  const style: React.CSSProperties = narrow
    ? { left: '50%', bottom: '44%', transform: 'translateX(-50%)', width: 'min(74vw, 300px)', maxHeight: '42vh' }
    : {
        left: pos.x > 0.55 ? undefined : `${Math.min(pos.x * 100 + 6, 68)}%`,
        right: pos.x > 0.55 ? `${Math.max(100 - pos.x * 100 - 6, 2)}%` : undefined,
        bottom: `${Math.min((1 - pos.y) * 100 + 6, 92)}%`,
        width: 280,
        maxHeight: 220,
      };

  return createPortal(
    <div className="pet-chat" style={style} onPointerDown={(e) => e.stopPropagation()}>
      <button className="pet-chat-close" onClick={onClose} aria-label="关闭对话" title="关闭">
        <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
          <path d="M6 6l12 12M18 6L6 18" />
        </svg>
      </button>
      <div className="pet-chat-body" ref={bodyRef}>
        {msgs.length === 0 && <div className="pet-chat-empty">跟我说点什么吧～</div>}
        {msgs.map((m) => (
          <div key={m.id} className={`pet-chat-msg ${m.role === 'user' ? 'mine' : 'theirs'}`}>
            <span className="pet-chat-bubble-text">{m.text || (m.streaming ? '…' : '')}</span>
          </div>
        ))}
        {streaming && <div className="pet-chat-typing">…</div>}
      </div>
      <div className="pet-chat-input">
        <input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submit(); } }}
          placeholder={`和${title}说…`}
          aria-label="发给桌宠的消息"
        />
        <button onClick={submit} disabled={!draft.trim() || !sid} aria-label="发送">发送</button>
      </div>
    </div>,
    overlayRoot,
  );
}
