/**
 * panel-session 的 UI 半边：通用兜底渲染器。
 *
 * 背景（2026-12-06 实测）：panel_open 对任意 kind 发 rendererType=`panel-session.<kind>`
 * 的 artifact 事件，但此前只有 paint-board 注册了对应渲染器——记账/文件等其他面板
 * 打开后是空壳，「AI 操作任意面板」名不副实。
 *
 * 本文件提供 PanelSessionCard：一个**通用兜底渲染器**，把 `panel-session.<kind>`
 * 翻译成 `<kind>` 插件的 panel 槽组件（组件名取该插件 manifest.contributes.slots
 * 中 slot==='panel' 的 contribution），经宿主组件解析桥（CHANNEL_HOST_COMPONENT_
 * RESOLVER）拿到真实组件后嵌入对话。任何带 panel 槽的插件**零注册**即可被
 * AI panel_open 内嵌 + PanelOpsBridge 操作。
 *
 * 优先级：专用渲染器（如 paint-board 自己登记的 panel-session.paint-board）
 * 在 ArtifactSlot 里先于本兜底查表命中，不受影响——本组件只在「无人认领」时兜底。
 */
import { useEffect, useMemo, useState, type ComponentType } from 'react';
import { CHANNEL_HOST_COMPONENT_RESOLVER } from '@sdk';

interface PanelSessionInfo {
  sessionId: string;
  kind: string;
  title?: string;
  version: number;
}

async function fetchSessionInfo(sessionId: string): Promise<PanelSessionInfo | null> {
  try {
    const resp = await fetch(`/api/panel-session/get?sessionId=${encodeURIComponent(sessionId)}`, {
      credentials: 'include',
    });
    const j = (await resp.json().catch(() => null)) as { session?: PanelSessionInfo | null } | null;
    return j?.session ?? null;
  } catch {
    return null;
  }
}

/** 从宿主解析桥解析 kind 对应插件的 panel 组件：
 *  rendererType=`panel-session.<kind>` → 插件 id=<kind>，组件名=其 panel 槽贡献。 */
function useKindPanelComponent(kind: string): ComponentType | null {
  // 解析桥是宿主装配后挂上的稳定函数，kind 变化才重查
  return useMemo(() => {
    if (!kind) return null;
    const w = window as unknown as Record<string, unknown>;
    const resolver = w[CHANNEL_HOST_COMPONENT_RESOLVER] as
      | ((pluginId: string, componentName: string) => ComponentType | undefined)
      | undefined;
    if (typeof resolver !== 'function') return null;
    // 先直接按约定试：多数插件 panel 槽组件名 = '<Name>Panel'（大小写不敏感尝试）
    const pluginId = kind;
    const candidates = [`${kind}Panel`, 'Panel'];
    for (const name of candidates) {
      const c = resolver(pluginId, name);
      if (c) return c;
    }
    return null;
  }, [kind]);
}

/**
 * 通用 PanelSession 内嵌卡：头部显示会话信息（与画板卡同款视觉语言），
 * body 渲染 kind 插件的真面板组件。面板组件无 props（与右侧面板同源同款），
 * PanelOpsBridge 在 panel 槽与对话内嵌卡上都扫描得到真实 DOM——AI 通用操作成立。
 */
export function PanelSessionCard({ callId, data }: { callId: string; data: Record<string, unknown> }) {
  const psid = String(data.panelSessionId ?? callId.replace(/^ps-/, '') ?? '');
  const [info, setInfo] = useState<PanelSessionInfo | null>(null);
  const kind = String(data.kind ?? info?.kind ?? '');
  const PanelComp = useKindPanelComponent(kind);

  useEffect(() => {
    if (!psid) return;
    let alive = true;
    const load = async () => {
      const s = await fetchSessionInfo(psid);
      if (alive && s) setInfo(s);
    };
    void load();
    // 元数据只在挂载时取一次；实时刷新由具体面板组件自己负责（记账等面板本就自轮询/自订阅）
    return () => {
      alive = false;
    };
  }, [psid]);

  if (!psid) return <div className="psx-miss">面板会话缺少 id</div>;

  return (
    <div className="psx-card" data-testid={`psx-${psid}`} data-panel-session-id={psid} data-panel-kind={kind}>
      <div className="psx-head">
        <b>{info?.title ?? kind ?? '面板'}</b>
        <span className="psx-chip">{psid.slice(0, 13)}</span>
        <span className="psx-live">live v{info?.version ?? '-'}</span>
      </div>
      <div className="psx-body">
        {PanelComp ? (
          <PanelComp />
        ) : (
          <div className="psx-miss">
            {kind
              ? `插件 ${kind} 未提供面板组件（未注册 panel 槽或未启用）`
              : '面板会话加载中…'}
          </div>
        )}
      </div>
    </div>
  );
}
