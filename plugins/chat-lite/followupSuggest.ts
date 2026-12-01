/**
 * 回复后继续对话建议（follow-up suggestions）：主回复流式结束后，异步轻量生成
 * 3~4 条下一步提示词建议，chips 形态展示在消息流底部。
 *
 * 设计决策（2026-12-01 定稿，原型 previewId 6222fbb7）：
 * - 生成时机：只在**发起端**的 onSettle 触发（liveTurn settle → index.ts sendToSession
 *   的 hooks.onSettle）。页面重开/切回执行中会话（restoredHooks）不触发——那不是
 *   新回复，出建议反而打扰。
 * - 中断/失败不出建议：message.done{interrupted} 时 liveTurn 不带 interrupted 信息
 *   到 onSettle，所以这里从 store 侧兜底判断——settle 后该消息 streaming=false 且
 *   最后一个 text 块为空（无正文）则跳过。MVP 语义：有正文才值得建议。
 * - 生成通道：cap.ai.chat 单发（同 starter-suggestions Panel 的 generateOne 模式），
 *   payload 带真实 sessionId（notification-center 完成通知按 sessionId==活跃会话判静默，
 *   假 id 会误弹「回复完成」）+ 独立 messageId + 事件按 messageId 防串台。不落主会话消息。
 *   失败静默降级：不显示 chips，不报错（建议是锦上添花，不是主流程）。
 * - 开关存储：kv（chat-lite/followup-suggestions，走 SRV.kv 同源 HTTP，与
 *   GuardrailRows 同款口径——kv 是插件数据存储纪律，见 AGENTS.md）。默认开启。
 * - 场景演绎类建议：生成 prompt 里要求第 3~4 条是「场景演绎」类（如「演绎：…」），
 *   前端以虚线胶囊区分展示。
 */

import type { StoreMessage } from './store';
import { getChatHost } from './index';
import { SRV } from './serverApi';

/** 建议条目：text=建议文本（点击填入/直发），disguise=场景演绎类（虚线展示） */
export interface FollowupItem {
  text: string;
  disguise: boolean;
}

/** 生成状态机：idle → generating → ready/error（静默） */
interface FollowupState {
  sessionId: string;
  messageId: string;
  items: FollowupItem[];
  status: 'generating' | 'ready';
}

/* ---------------- 状态与订阅（同插件内轻量事件桥，不走 store） ---------------- */

const listeners = new Set<() => void>();
let current: FollowupState | null = null;
let enabled: boolean | null = null; // null=未加载

export function subscribeFollowup(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function notify(): void {
  for (const fn of listeners) fn();
}

/** 当前应展示的建议（generating 时返回 null 由 UI 显示占位小字，或不显示） */
export function getFollowup(): FollowupState | null {
  return current;
}

export function clearFollowup(): void {
  current = null;
  notify();
}

/* ---------------- 开关（kv 持久化，默认开启） ---------------- */

export function isFollowupEnabled(): boolean {
  return enabled !== false; // null（未加载/不可达）视为开启：默认可用
}

async function loadEnabled(): Promise<boolean> {
  try {
    const r = await fetch(`${SRV.followupKv}/get?namespace=chat-lite&key=followup-suggestions`, { credentials: 'include' });
    if (!r.ok) return true;
    const j = (await r.json()) as { value?: unknown };
    return j?.value === false ? false : true;
  } catch {
    return true; // kv 不可达：默认开启（不因服务故障关闭功能）
  }
}

/** 切换开关（kv 落盘；返回切换后的值）。失败时返回原值（保持 UI 一致）。 */
export async function toggleFollowupEnabled(): Promise<boolean> {
  const next = !isFollowupEnabled();
  try {
    const r = await fetch(`${SRV.followupKv}/set`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ namespace: 'chat-lite', key: 'followup-suggestions', value: next }),
    });
    if (r.ok) enabled = next;
  } catch { /* 保持原值 */ }
  if (enabled === next) {
    if (!next) clearFollowup(); // 关闭即隐藏当前建议
    notify();
  }
  return isFollowupEnabled();
}

/** 启动时预载开关（index.ts setup 调用一次；失败静默按默认开启） */
export async function initFollowup(): Promise<void> {
  enabled = await loadEnabled();
  notify();
}

/* ---------------- 生成（onSettle 后异步触发） ---------------- */

/** 生成用轻量上下文：最近 N 轮可见文本（user 原文 + assistant 正文截断） */
function recentContext(messages: StoreMessage[], maxTurns = 4): string {
  const visible = messages
    .filter((m) => m.role === 'user' || m.role === 'assistant')
    .filter((m) => !m.streaming)
    .slice(-maxTurns * 2)
    .map((m) => {
      const t = m.role === 'user'
        ? m.content
        : ((m as { blocks?: { type: string; text: string }[] }).blocks?.filter((b) => b.type === 'text').map((b) => b.text).join('\n\n') || m.content);
      return `${m.role === 'user' ? '用户' : 'AI'}：${t.slice(0, 600)}`;
    });
  return visible.join('\n\n');
}

const GEN_TIMEOUT_MS = 30_000;

/**
 * 主回复结束后触发：为该会话生成继续对话建议。
 * 全程静默失败——任何异常都不该打断主流程（调用方 fire-and-forget）。
 */
export function requestFollowup(sessionId: string, messageId: string, messages: StoreMessage[]): void {
  if (!isFollowupEnabled()) return;
  const host = getChatHost();
  if (!host) return;

  // 中断兜底：settle 后消息无正文（stream.error / 空回复）→ 不出建议
  const last = messages[messages.length - 1];
  if (!last || last.id !== messageId) return;
  const blocks = (last as { blocks?: { type: string; text: string }[] }).blocks;
  const body = blocks
    ? blocks.filter((b) => b.type === 'text').map((b) => b.text).join('\n\n').trim()
    : (last.content ?? '').trim();
  if (!body) return;

  current = { sessionId, messageId, items: [], status: 'generating' };
  notify();

  const genMsgId = `fup-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const ctx = recentContext(messages);
  const prompt = [
    '基于以下最近对话，生成 4 条用户可能想继续对话的提示词建议（下一步提问）。',
    '要求：',
    '1. 前 3 条是常规建议（深入追问 / 扩展话题 / 实际应用）',
    '2. 第 4 条是「场景演绎」类建议，以「演绎：」开头（如假设某种场景让 AI 推演）',
    '3. 每条不超过 20 字，口语化，直接可发送',
    '4. 只输出 JSON 数组，格式：[{"text":"建议1","disguise":false},{"text":"演绎：xxx","disguise":true}]，不要输出任何其他内容',
    '',
    '最近对话：',
    ctx,
  ].join('\n');

  let text = '';
  let off: (() => void) | undefined;
  const finish = (ok: boolean): void => {
    off?.();
    if (!current || current.messageId !== messageId) return; // 已被新一轮覆盖：丢弃
    if (!ok) {
      current = null; // 静默降级：不显示 chips
      notify();
      return;
    }
    const items = parseItems(text);
    if (items.length === 0) {
      current = null;
      notify();
      return;
    }
    current = { sessionId, messageId, items, status: 'ready' };
    notify();
  };

  const timer = setTimeout(() => finish(false), GEN_TIMEOUT_MS);

  off = host.listen('cap.ai.chat:event', (raw) => {
    const ev = (raw ?? {}) as { kind?: string; payload?: { messageId?: string; delta?: string; interrupted?: boolean } };
    const inner = ev.payload ?? {};
    if (inner.messageId && inner.messageId !== genMsgId) return;
    if (ev.kind === 'message.delta' && inner.delta) text += inner.delta;
    else if (ev.kind === 'message.done') {
      clearTimeout(timer);
      finish(!inner.interrupted);
    } else if (ev.kind === 'stream.error') {
      clearTimeout(timer);
      finish(false);
    }
  });

  void host
    // sessionId 传真实会话 id（非 fup- 假 id）：notification-center 按「sessionId 是否
    // 等于活跃会话」决定弹不弹完成通知——假 id 会被误判为后台会话而弹「回复完成」
    // （2026-12-01 用户反馈）。仍不落主会话消息：事件消费方按 messageId 防串台。
    .dispatch({ target: 'cap.ai.chat', action: 'start', payload: { sessionId, messageId: genMsgId, prompt, history: [] } })
    .catch(() => { clearTimeout(timer); finish(false); });
}

/** 解析模型输出：容忍 ```json 包裹 / 前后杂文，抓取第一个合法 JSON 数组 */
function parseItems(raw: string): FollowupItem[] {
  const start = raw.indexOf('[');
  const end = raw.lastIndexOf(']');
  if (start < 0 || end <= start) return [];
  try {
    const arr = JSON.parse(raw.slice(start, end + 1)) as unknown;
    if (!Array.isArray(arr)) return [];
    const items: FollowupItem[] = [];
    for (const it of arr) {
      const o = it as { text?: unknown; disguise?: unknown };
      if (typeof o?.text !== 'string' || !o.text.trim()) continue;
      items.push({ text: o.text.trim().slice(0, 40), disguise: o.disguise === true });
    }
    return items.slice(0, 4);
  } catch {
    return [];
  }
}
