/**
 * PetChatBubble：桌宠就地对话气泡（2026-11-30）。
 *
 * 点桌宠头顶 ··· 菜单的「对话」弹出。消息渲染/发送/流式全部经 petChat 门面
 * 复用 chat-lite 对话引擎（零重造），本组件只是挂在桌宠旁的输入/展示 UI。
 * portal 到宿主 overlay.root（视口锚点，不随面板滚动漂移）；按桌宠 pos 定位。
 * 手机端：气泡收在屏幕下半、留足顶部显示消息，不挡输入区。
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

  // 建/复用会话 + 订阅消息变化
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

  // 定位：气泡锚在桌宠右上方；靠右时翻到左侧，避免溢出视口。
  // 手机端限制在安全区，底部留输入区空间。
  const style: React.CSSProperties = narrow
    ? { left: '50%', bottom: '38%', transform: 'translateX(-50%)', width: 'min(92vw, 360px)' }
    : {
        left: pos.x > 0.55 ? undefined : `${Math.min(pos.x * 100 + 8, 70)}%`,
        right: pos.x > 0.55 ? `${Math.max(100 - pos.x * 100 - 8, 24)}%` : undefined,
        top: `${Math.max(pos.y * 100 - 42, 6)}%`,
        width: 320,
      };

  return createPortal(
    <div className="pet-chat" style={style} onPointerDown={(e) => e.stopPropagation()}>
      <div className="pet-chat-head">
        <span className="pet-chat-title">{title} · 对话</span>
        <button className="pet-chat-close" onClick={onClose} aria-label="关闭对话" title="关闭">
          <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
            <path d="M6 6l12 12M18 6L6 18" />
          </svg>
        </button>
      </div>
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
          placeholder="说点什么…"
          aria-label="发给桌宠的消息"
        />
        <button onClick={submit} disabled={!draft.trim() || !sid} aria-label="发送">发送</button>
      </div>
    </div>,
    overlayRoot,
  );
}
