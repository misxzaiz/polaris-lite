/**
 * house 插件前端：小屋面板——多角色 AI 聊天室（纯 HTTP 消费者，同 cron-agent 惯例）。
 *
 * 数据全在服务端 kv（/api/house/*），面板零 cap。交互：
 * - 消息流（公共流）+ 触发来源标签；轮询 3s 增量拉新消息；
 * - 快捷栏：对所有人 / @角色 / 别聊了安静；
 * - 设置抽屉：主题切换、住户管理（人设/模型/启停/邀请/退房）、规则（档位/预算/静音时段）；
 * - 手机端适配优先（用户主力手机端）。
 */
import { useEffect as useReactEffect, useRef, useState } from 'react';
import type { LitePlugin, SlotHostApi } from '@sdk';
import './panel.css';

// v3 聊天室模式：会话设置面板的「聊天室」tab（chat-settings-tab 容器渲染，
// 经宿主组件解析桥按 pluginId.component 查表；导出名须与 manifest containers 声明一致）
export { HouseChatRoomTab } from './ChatRoomTab';

/* ---------------- HTTP 薄封装 ---------------- */

async function getJson<T>(url: string): Promise<T | null> {
  try {
    const r = await fetch(url, { credentials: 'include' });
    if (!r.ok) return null;
    return (await r.json()) as T;
  } catch { return null; }
}
async function postJson<T>(url: string, body: unknown): Promise<T | null> {
  try {
    const r = await fetch(url, {
      method: 'POST', credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body ?? {}),
    });
    return (await r.json()) as T;
  } catch { return null; }
}

/* ---------------- 类型 ---------------- */

interface HouseMsg {
  id: string; author: string; characterId: string; text: string;
  at: number; trigger: string;
}
interface Character {
  id: string; name: string; role: string; persona: string;
  modelRef: Record<string, string>; active: boolean;
  guest?: boolean; checkoutAt?: number | null;
}
interface Rules {
  level: string; dailyLimit: number; quietFrom: number; quietTo: number; maxPerTrigger: number;
}
interface HouseState {
  stream: HouseMsg[]; characters: Character[]; rules: Rules;
  quietUntil: number; daily: { day: string; count: number };
}

/* ---------------- 主题 ---------------- */

const THEMES = [
  { id: 'night', label: '暗夜' },
  { id: 'cream', label: '奶油' },
  { id: 'sakura', label: '樱花' },
  { id: 'mono', label: '黑白' },
] as const;

/* ---------------- 组件 ---------------- */

function fmtTime(at: number) {
  const d = new Date(at);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}
function avatarCh(name: string) {
  return name.replace('林见', '').slice(0, 1) || name.slice(0, 1);
}

export function HousePanel() {
  const [state, setState] = useState<HouseState | null>(null);
  const [input, setInput] = useState('');
  const [mention, setMention] = useState(''); // ''=对所有人；否则角色 id
  const [sheet, setSheet] = useState<'' | 'settings'>('');
  const [theme, setTheme] = useState<string>(() => localStorage.getItem('house-theme') ?? 'night');
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState('');
  const flowRef = useRef<HTMLDivElement>(null);
  const lastAtRef = useRef(0);

  const showToast = (m: string) => { setToast(m); setTimeout(() => setToast(''), 1800); };

  const applyTheme = (t: string) => {
    setTheme(t);
    localStorage.setItem('house-theme', t);
  };

  // 拉全量状态
  const refresh = async () => {
    const s = await getJson<HouseState>('/api/house/state');
    if (s) {
      setState(s);
      const last = s.stream[s.stream.length - 1];
      if (last) lastAtRef.current = Math.max(lastAtRef.current, last.at);
    }
    return s;
  };

  useReactEffect(() => {
    void refresh();
    const t = setInterval(() => { void refresh(); }, 3000);
    return () => clearInterval(t);
  }, []);

  // 新消息自动滚底 + 推进未读游标（面板开着即视为已读）
  useReactEffect(() => {
    if (flowRef.current) flowRef.current.scrollTop = flowRef.current.scrollHeight;
    const last = state?.stream[state.stream.length - 1];
    if (last && last.at > 0) void postJson('/api/house/read', { at: last.at });
  }, [state?.stream.length]);

  const send = async () => {
    const v = input.trim();
    if (!v || busy) return;
    setBusy(true);
    const r = await postJson<{ ok: boolean; triggered?: { name: string } | null; blocked?: string }>('/api/house/say', { text: v, mention: mention || undefined });
    setInput('');
    if (r) {
      if (r.blocked) showToast(r.blocked === 'daily-limit' ? '已达每日发言上限，明日恢复' : r.blocked === 'quiet-hours' ? '静音时段，角色不回复' : '小屋已安静');
      else if (r.triggered) showToast(`${r.triggered.name} 正在回复…`);
    } else showToast('发送失败');
    await refresh();
    setBusy(false);
  };

  const activeChars = state?.characters.filter((c) => c.active !== false) ?? [];

  return (
    <div className={`hs-root hs-theme-${theme}`}>
      {/* 顶栏 */}
      <div className="hs-top">
        <div className="hs-home"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M3 10.5 12 3l9 7.5"/><path d="M5 9.5V21h14V9.5"/><path d="M9 21v-6h6v6"/></svg></div>
        <div className="hs-top-mid">
          <div className="hs-title">小屋 {state && state.quietUntil > Date.now() && <span className="hs-badge-mute">安静中</span>}</div>
          <div className="hs-sub">
            {activeChars.length} 位住户 · 今日已说 {state?.daily.count ?? 0}/{state?.rules.dailyLimit ?? '—'} 句
          </div>
        </div>
        <button className="hs-ic" onClick={() => setSheet(sheet ? '' : 'settings')} aria-label="设置"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.08a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h.08a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.08a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg></button>
      </div>

      {/* 消息流 */}
      <div className="hs-flow" ref={flowRef}>
        {!state && <div className="hs-loading">小屋加载中…</div>}
        {state?.stream.length === 0 && (
          <div className="hs-empty">
            <div className="hs-empty-icon"><svg viewBox="0 0 24 24" width="34" height="34" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round"><path d="M3 10.5 12 3l9 7.5"/><path d="M5 9.5V21h14V9.5"/><path d="M9 21v-6h6v6"/></svg></div>
            <div>小屋还很安静</div>
            <div className="hs-empty-sub">说句话，见夏或见晚会来接（也可以 @ 她）</div>
          </div>
        )}
        {state?.stream.map((m) => (
          <div key={m.id} className={`hs-msg ${m.characterId === 'owner' ? 'hs-me' : ''}`}>
            {m.characterId !== 'owner' && <div className={`hs-avatar hs-av-${m.characterId}`}>{avatarCh(m.author)}</div>}
            <div className="hs-bwrap">
              <div className="hs-who">
                {m.characterId === 'owner' ? '我' : m.author}
                {m.characterId !== 'owner' && <span className="hs-role">{m.trigger === 'speak' ? '发言' : '回复'}</span>}
              </div>
              <div className="hs-bubble">{m.text}</div>
              <div className="hs-time">{fmtTime(m.at)}</div>
            </div>
          </div>
        ))}
      </div>

      {/* 输入区 */}
      <div className="hs-inputbar">
        <div className="hs-quick">
          <div className={`hs-chip ${mention === '' ? 'on' : ''}`} onClick={() => setMention('')}>对所有人</div>
          {activeChars.map((c) => (
            <div key={c.id} className={`hs-chip ${mention === c.id ? 'on' : ''}`} onClick={() => setMention(c.id)}>@{avatarCh(c.name) || c.name}</div>
          ))}
          <div className="hs-chip" onClick={async () => {
            const r = await postJson('/api/house/rules/update', { quiet: true });
            if (r) showToast('小屋已安静（最长 6 小时）');
            void refresh();
          }}>别聊了，安静</div>
        </div>
        <div className="hs-inrow">
          <input
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') void send(); }}
            placeholder={mention ? `对 ${activeChars.find((c) => c.id === mention)?.name ?? ''} 说…` : '对小屋说点什么…'}
          />
          <button className="hs-send" onClick={() => void send()} disabled={busy} aria-label="发送"><svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M22 2 11 13"/><path d="M22 2 15 22l-4-9-9-4 20-7z"/></svg></button>
        </div>
      </div>

      {/* 设置抽屉 */}
      {sheet === 'settings' && <SettingsSheet state={state} onClose={() => setSheet('')} onToast={showToast} onRefresh={() => void refresh()} theme={theme} onTheme={applyTheme} />}

      {toast && <div className="hs-toast">{toast}</div>}
    </div>
  );
}

/* ---------------- 设置抽屉 ---------------- */

function SettingsSheet(props: {
  state: HouseState | null; onClose: () => void; onToast: (m: string) => void;
  onRefresh: () => void; theme: string; onTheme: (t: string) => void;
}) {
  const { state } = props;
  const [editId, setEditId] = useState('');
  const [invite, setInvite] = useState(false);
  const [invName, setInvName] = useState('');
  const [invPersona, setInvPersona] = useState('');
  const [rules, setRules] = useState<Rules | null>(null);

  useReactEffect(() => { if (state) setRules(state.rules); }, [state?.rules]);

  const saveChar = async (id: string, patch: Record<string, unknown>) => {
    const r = await postJson<{ ok: boolean; error?: string }>('/api/house/characters/update', { id, ...patch });
    if (r?.ok) { props.onToast('已保存'); props.onRefresh(); }
    else props.onToast(r?.error ?? '保存失败');
  };
  const saveRules = async (patch: Record<string, unknown>) => {
    const r = await postJson<{ ok: boolean; rules?: Rules }>('/api/house/rules/update', patch);
    if (r?.ok && r.rules) { setRules(r.rules); props.onRefresh(); }
  };

  return (
    <div className="hs-mask" onClick={props.onClose}>
      <div className="hs-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="hs-grip" />
        <h3>主题</h3>
        <div className="hs-chips">
          {THEMES.map((t) => (
            <div key={t.id} className={`hs-chip ${props.theme === t.id ? 'on' : ''}`} onClick={() => props.onTheme(t.id)}>{t.label}</div>
          ))}
        </div>

        <h3>住户</h3>
        {state?.characters.map((c) => (
          <div key={c.id} className="hs-row">
            <div className="hs-row-l">
              <b>{c.name}</b> <span className="hs-dim">{c.role}{c.guest ? ' · 客人' : ''}</span>
              {editId === c.id && (
                <div className="hs-edit">
                  <textarea
                    className="hs-ta"
                    defaultValue={c.persona}
                    onBlur={(e) => void saveChar(c.id, { persona: e.target.value })}
                    rows={4}
                  />
                  <div className="hs-edit-row">
                    <button className="hs-mini" onClick={() => void saveChar(c.id, { active: c.active === false })}>
                      {c.active === false ? '启用' : '停用'}
                    </button>
                    {c.guest && (
                      <button className="hs-mini hs-danger" onClick={async () => {
                        const r = await postJson<{ ok?: boolean }>('/api/house/characters/delete', { id: c.id });
                        if (r?.ok) { props.onToast('已退房'); props.onRefresh(); }
                      }}>退房</button>
                    )}
                    <button className="hs-mini" onClick={() => setEditId('')}>收起</button>
                  </div>
                </div>
              )}
            </div>
            <div className="hs-row-r">
              <button className="hs-mini" onClick={() => setEditId(editId === c.id ? '' : c.id)}>
                {editId === c.id ? '编辑中' : '设置'}
              </button>
            </div>
          </div>
        ))}

        {!invite ? (
          <button className="hs-add" onClick={() => setInvite(true)}>＋ 邀请 AI 入住</button>
        ) : (
          <div className="hs-invite">
            <input className="hs-in" placeholder="名字（如：阿云）" value={invName} onChange={(e) => setInvName(e.target.value)} />
            <textarea className="hs-ta" placeholder="人设（1-2000 字）" value={invPersona} onChange={(e) => setInvPersona(e.target.value)} rows={3} />
            <div className="hs-edit-row">
              <button className="hs-mini" onClick={async () => {
                if (!invName.trim() || !invPersona.trim()) { props.onToast('名字和人设都要填'); return; }
                const r = await postJson<{ ok: boolean; error?: string }>('/api/house/characters/create', { name: invName.trim(), persona: invPersona.trim(), role: '客人' });
                if (r?.ok) { props.onToast('已入住'); setInvite(false); setInvName(''); setInvPersona(''); props.onRefresh(); }
                else props.onToast(r?.error ?? '邀请失败');
              }}>入住</button>
              <button className="hs-mini" onClick={() => setInvite(false)}>取消</button>
            </div>
          </div>
        )}

        <h3>规则</h3>
        <div className="hs-row">
          <div className="hs-row-l">自由度档位<small>当前 {rules?.level ?? '—'}（L1 规则 / L2 半自由 / L3 最大自由）</small></div>
          <div className="hs-chips">
            {['L1', 'L2', 'L3'].map((l) => (
              <div key={l} className={`hs-chip ${rules?.level === l ? 'on' : ''}`} onClick={() => void saveRules({ level: l })}>{l}</div>
            ))}
          </div>
        </div>
        <div className="hs-row">
          <div className="hs-row-l">每日发言上限<small>所有角色合计，烧完明日恢复（当前 {rules?.dailyLimit ?? '—'}）</small></div>
          <div className="hs-edit-row">
            <button className="hs-mini" onClick={() => void saveRules({ dailyLimit: Math.max(0, (rules?.dailyLimit ?? 40) - 10) })}>−10</button>
            <button className="hs-mini" onClick={() => void saveRules({ dailyLimit: Math.min(500, (rules?.dailyLimit ?? 40) + 10) })}>＋10</button>
          </div>
        </div>
        <div className="hs-row">
          <div className="hs-row-l">静音时段<small>默认 0~7 点角色不回复（-1 关闭）</small></div>
          <div className="hs-dim">{rules ? `${rules.quietFrom < 0 ? '关闭' : rules.quietFrom + '~' + rules.quietTo + ' 点'}` : '—'}</div>
        </div>
        {state && state.quietUntil > Date.now() && (
          <div className="hs-row">
            <div className="hs-row-l">安静中<small>手动安静最长 6 小时</small></div>
            <button className="hs-mini" onClick={async () => {
              await postJson('/api/house/rules/update', { quiet: false });
              props.onToast('已解除安静'); props.onRefresh();
            }}>解除</button>
          </div>
        )}

        <h3>说明</h3>
        <div className="hs-note">
          P0 版：发言 → 随机活跃角色回复；@ 可指定角色。每个角色有独立上下文（@A 说的事 B 不知道）。
          临时事件、夜聊模式、角色互聊、桌宠联动属后续版本（docs/house-plugin-plan.md）。
        </div>
      </div>
    </div>
  );
}

/* ---------------- 插件声明 ---------------- */

export const housePlugin: LitePlugin = {
  manifest: {
    id: 'house',
    name: '小屋',
    version: '0.2.0',
    capabilities: [],
    provides: [],
    events: [],
    contributes: {
      slots: [{ slot: 'panel', component: 'HousePanel', order: 47, title: '小屋' }],
      // v3 聊天室模式：把「聊天室」tab 挂进 chat-lite 会话设置面板
      //（chat-settings-tab 容器契约；chat-lite 发送链零改动）
      containers: [{ container: 'chat-settings-tab', component: 'HouseChatRoomTab', tab: '聊天室', order: 50 }],
    },
  },
  setup(_a: SlotHostApi) {
    /* 纯 HTTP 消费者：数据全在服务端 kv，面板不申请 cap */
  },
};

export default housePlugin;
