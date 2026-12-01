/**
 * cap-panel 插件：填充 panel 槽的示例业务面板。
 * 展示总线能力清单与审计尾部——证明「面板即插件、经总线看核心」。
 *
 * 验收修复（C-5 P2）：轮询降频至 5s 且仅在页面可见时轮询（describe 已不入审计链）；
 * 审计展示补 pluginId 与错误信息。
 *
 * 全屏（2026-12-01）：右上角全屏按钮，portal 到宿主 #plite-overlay-root。
 * fixed/inset/z-index 复用宿主 .tc-embedded-panel-fs（插件 CSS 禁 position:fixed，
 * 构建门禁由宿主持有），cap-fs 只补背景/布局。Esc 或关闭按钮退出全屏。
 */
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import type { LitePlugin, SlotHostApi } from '@sdk';
import './cap-panel.css';

let api: SlotHostApi | null = null;

interface AuditItem {
  time: number;
  target: string;
  action: string;
  ok: boolean;
  pluginId: string;
  error?: string;
}

/** 有效权限行（来自 cap.meta/policies）：展示「申请 ⊂ 授权」后的结果与收紧项 */
interface PolicyRow {
  pluginId: string;
  listed: boolean;
  capabilities: string[];
  provides: string[];
  events: string[];
  denied: { field: string; item: string }[];
}

export function CapPanel() {
  const [caps, setCaps] = useState<string[]>([]);
  const [audit, setAudit] = useState<AuditItem[]>([]);
  const [policies, setPolicies] = useState<PolicyRow[]>([]);
  const [fs, setFs] = useState(false);

  useEffect(() => {
    const hostApi = api;
    if (!hostApi) return;
    let alive = true;
    const refresh = async () => {
      const res = await hostApi.dispatch<{ capabilities: string[]; audit: AuditItem[]; policies?: PolicyRow[] }>({
        target: 'cap.meta',
        action: 'describe',
      });
      if (alive && res.ok && res.data) {
        setCaps(res.data.capabilities);
        setAudit(res.data.audit);
        setPolicies(res.data.policies ?? []);
      }
    };
    void refresh();
    // 仅在页面可见时轮询，且降频至 5s（避免审计/性能被面板自身拖累）
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void refresh();
    }, 5000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, []);

  // 全屏态：Esc 关闭（与 chat-lite EmbeddedPanel 同范式）
  useEffect(() => {
    if (!fs) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setFs(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [fs]);

  const overlayRoot = typeof document !== 'undefined' ? document.getElementById('plite-overlay-root') : null;

  const content = (
    <>
      <h3>总线能力</h3>
      <div className="cap-list">
        {caps.map((c) => (
          <div key={c} className="cap-item">
            <code>{c}</code>
          </div>
        ))}
      </div>
      <h3 style={{ marginTop: 16 }}>插件权限（manifest ∩ grants）</h3>
      <ul className="cap-audit">
        {policies.map((p) => (
          <li key={p.pluginId}>
            <span className={`cap-status ${p.listed ? '' : 'fail'}`}>{p.listed ? 'granted' : 'unlisted'}</span>{' '}
            <code>{p.pluginId}</code>
            {p.capabilities.length > 0 && <> · 调 {p.capabilities.join(',')}</>}
            {p.provides.length > 0 && <> · 供 {p.provides.join(',')}</>}
            {p.events.length > 0 && <> · 事件 {p.events.join(',')}</>}
            {p.denied.length > 0 && <span className="cap-status fail"> · 收紧 {p.denied.map((d) => d.item).join(',')}</span>}
          </li>
        ))}
      </ul>
      <h3 style={{ marginTop: 16 }}>审计尾部</h3>
      <ul className="cap-audit">
        {audit.slice(-8).reverse().map((a, i) => (
          <li key={`${a.time}-${i}`}>
            <span className={`cap-status ${a.ok ? '' : 'fail'}`}>{a.ok ? 'ok' : 'deny'}</span>{' '}
            {a.target} · {a.action}
            {a.pluginId ? ` · ${a.pluginId}` : ''}
            {a.error ? ` · ${a.error}` : ''}
          </li>
        ))}
      </ul>
    </>
  );

  return (
    <div className="cap-panel" data-testid="cap-panel">
      <div className="cap-toolbar">
        <button className="cap-fs-btn" onClick={() => setFs(true)} title="全屏" aria-label="全屏">
          <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden>
            <path d="M2 6V2h4M2 2l4.5 4.5M14 10v4h-4M14 14l-4.5-4.5M14 6V2h-4M14 2L9.5 6.5M2 10v4h4M2 14l4.5-4.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
          </svg>
        </button>
      </div>
      {content}
      {fs && overlayRoot &&
        createPortal(
          <div className="tc-embedded-panel-fs cap-fs">
            <div className="cap-fs-title">
              <span>能力面板</span>
              <button className="cap-fs-btn" onClick={() => setFs(false)} title="关闭全屏" aria-label="关闭全屏">
                <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden>
                  <path d="M4 4l8 8M12 4l-8 8" fill="none" stroke="currentColor" strokeWidth="1.5" />
                </svg>
              </button>
            </div>
            <div className="cap-fs-body">{content}</div>
          </div>,
          overlayRoot,
        )}
    </div>
  );
}

export const capPanelPlugin: LitePlugin = {
  manifest: {
    id: 'cap-panel',
    // name 为插件身份名（开发者视角）；用户可见的 tab 名由 slots[].title 给出
    name: '能力面板',
    version: '0.1.0',
    capabilities: ['cap.meta'],
    contributes: { slots: [{ slot: 'panel', component: 'CapPanel', order: 1, title: '能力' }] },
  },
  setup(hostApi) {
    api = hostApi;
  },
};

export default capPanelPlugin;
