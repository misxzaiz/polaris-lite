/**
 * 面板通用操作桥（PanelOpsBridge）：让 AI 对**任意已挂载的右侧面板**做
 * 点击/选择/输入/滚动/快照——无需每个面板单独接入（L2 通用 DOM 桥）。
 *
 * 数据面（与 panel-session 插件约定，2026-12-06）：
 * - POST /api/panel-session/ops/fetch   { sessionId } → { ops }（原子出队）
 * - POST /api/panel-session/ops/done    { sessionId, opId?, ok, error?, detail?, snapshot? }
 *
 * 工作方式：本组件挂在 panel 槽根部，1.2s 轮询「最近打开的 PanelSession」
 * （PanelSession 由 panel_open/panel_update 写入 kv；前端经 /list 拿最近 id）。
 * 领到指令后在**当前激活面板的 DOM 容器**内执行：
 * - snapshot：扫描可交互元素生成 ref 清单（按钮/输入/下拉/链接/可点行）
 * - act：按 target(ref/role+name/text) 定位元素，合成原生事件
 *   （React 受控组件用原生 value setter + input/change 事件，与 Playwright 同技巧）
 *
 * 安全：只读查询 + 页面内合成事件，不 eval、不跨域；删除/保存类按钮若造成数据
 * 变更，走面板自身既有审批/确认链（confirm 对话框会自然拦住误操作）。
 */
import { useEffect, useRef, useState } from 'react';

/* ---------------- 轮询频率与上限 ---------------- */
const POLL_MS = 1200;

interface Op {
  opId: string;
  action: 'click' | 'fill' | 'select' | 'keypress' | 'scroll' | 'hover' | 'read';
  target?: { ref?: string; role?: string; name?: string; text?: string; kind?: string } | null;
  value?: string;
  options?: { timeoutMs?: number };
}

interface SnapEl {
  ref: string;
  tag: string;
  role?: string;
  name?: string;
  text?: string;
  value?: string;
  checked?: boolean;
  actions: string[];
}

/* ---------------- 元素扫描 ---------------- */

function accName(el: Element): string {
  return (
    el.getAttribute('aria-label')
    || (el.getAttribute('aria-labelledby') ? (document.getElementById(el.getAttribute('aria-labelledby') ?? '')?.textContent ?? '') : '')
    || (el.closest('label')?.textContent ?? '')
    || el.getAttribute('title')
    || (el.tagName === 'INPUT' ? el.getAttribute('placeholder') ?? '' : '')
    || ''
  ).trim();
}

function visible(el: Element): boolean {
  const r = (el as HTMLElement).getBoundingClientRect();
  if (r.width <= 0 && r.height <= 0) return false;
  const st = getComputedStyle(el as HTMLElement);
  return st.visibility !== 'hidden' && st.display !== 'none';
}

function scan(root: ParentNode): SnapEl[] {
  const els = Array.from(root.querySelectorAll<HTMLElement>(
    'button, input, select, textarea, [role="button"], [role="tab"], [role="option"], a[href], [contenteditable="true"], [tabindex="0"]',
  )).filter(visible);
  return els.slice(0, 80).map((el, i) => {
    const tag = el.tagName.toLowerCase();
    const role = el.getAttribute('role') ?? undefined;
    const name = accName(el);
    const text = (el.textContent ?? '').replace(/\s+/g, ' ').trim();
    const actions: string[] = [];
    if (tag === 'button' || role === 'button' || role === 'tab' || tag === 'a' || el.getAttribute('tabindex') === '0') actions.push('click');
    if (tag === 'input' && (el as HTMLInputElement).type !== 'checkbox' && (el as HTMLInputElement).type !== 'radio') actions.push('fill');
    if (tag === 'textarea' || el.getAttribute('contenteditable') === 'true') actions.push('fill');
    if (tag === 'select') actions.push('select');
    if ((el as HTMLInputElement).type === 'checkbox') actions.push('click');
    return {
      ref: `e${i}`,
      tag,
      role,
      name: name || undefined,
      text: text && text !== name ? text.slice(0, 60) : undefined,
      value: ['input', 'textarea', 'select'].includes(tag) ? (el as HTMLInputElement).value.slice(0, 60) : undefined,
      checked: (el as HTMLInputElement).type === 'checkbox' ? (el as HTMLInputElement).checked : undefined,
      actions: actions.length ? actions : ['click'],
    };
  }).filter((e) => e.actions.length > 0 || e.text || e.name);
}

/* ---------------- 元素定位 ---------------- */

function findByTarget(root: ParentNode, t: NonNullable<Op['target']>): Element | null {
  const els = Array.from(root.querySelectorAll<HTMLElement>(
    'button, input, select, textarea, [role="button"], [role="tab"], [role="option"], a[href], [contenteditable="true"], [tabindex="0"]',
  )).filter(visible);
  if (t.ref && /^e\d+$/.test(t.ref)) {
    const idx = Number(t.ref.slice(1));
    // ref 与最近一次扫描对应；这里按同一规则重扫取同位（面板未大改时稳定）
    const snap = scan(root);
    if (snap[idx]) {
      // 重新按扫描顺序找第 idx 个可见元素
      const vis = els.slice(0, 80);
      const el = vis[idx];
      if (el) return el;
    }
  }
  if (t.role || t.name) {
    const hit = els.find((el) => {
      const roleOk = !t.role || (el.getAttribute('role') ?? ({ button: 'button', tab: 'tab' } as Record<string, string>)[el.tagName.toLowerCase()] ?? '') === t.role;
      const nameOk = !t.name || accName(el).includes(t.name);
      return roleOk && nameOk;
    });
    if (hit) return hit;
  }
  if (t.text) {
    const q = t.text.toLowerCase();
    const hit = els.find((el) => (el.textContent ?? '').toLowerCase().includes(q) || accName(el).toLowerCase().includes(q));
    if (hit) return hit;
  }
  return null;
}

/* ---------------- React 受控组件兼容的值写入（Playwright 同技巧） ---------------- */

const protoOf = (el: HTMLElement): any =>
  el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype
  : el.tagName === 'SELECT' ? HTMLSelectElement.prototype
  : HTMLInputElement.prototype;

function setNativeValue(el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string): boolean {
  const desc = Object.getOwnPropertyDescriptor(protoOf(el), 'value');
  const setter = desc?.set;
  if (!setter) return false;
  setter.call(el, value);
  return true;
}

function fire(el: HTMLElement, type: string, init: EventInit & { inputType?: string; data?: string | null } = {}): void {
  if (type === 'input' && init.inputType) {
    el.dispatchEvent(new InputEvent(type, { bubbles: true, cancelable: true, inputType: init.inputType, data: init.data ?? null }));
    return;
  }
  el.dispatchEvent(new Event(type, { bubbles: true, cancelable: true, ...init }));
}

/* ---------------- 执行动作 ---------------- */

async function execOp(root: ParentNode, op: Op): Promise<{ ok: boolean; error?: string; detail?: string; snapshot?: unknown }> {
  const container = (root instanceof Element ? root : document.body);
  if (op.action === 'read' || op.target?.kind === 'snapshot') {
    const snap = { at: Date.now(), url: location.href, elements: scan(container) };
    return { ok: true, snapshot: snap, detail: `${snap.elements.length} elements` };
  }
  if (op.action === 'scroll') {
    const sc = container.querySelector('.cap-panel, [role="tabpanel"]') as HTMLElement | null;
    (sc ?? container as HTMLElement).scrollBy({ top: Number(op.value ?? 300), behavior: 'smooth' });
    return { ok: true, detail: `scrolled ${op.value ?? 300}` };
  }
  const el = findByTarget(container, op.target ?? {});
  if (!el) return { ok: false, error: `未找到目标元素（${JSON.stringify(op.target)}）` };
  const he = el as HTMLElement;
  switch (op.action) {
    case 'click': {
      he.scrollIntoView({ block: 'center' });
      he.click();
      return { ok: true, detail: `clicked ${(he.textContent ?? accName(he) ?? '').trim().slice(0, 40)}` };
    }
    case 'fill': {
      if (!(he instanceof HTMLInputElement) && !(he instanceof HTMLTextAreaElement) && he.getAttribute('contenteditable') !== 'true') {
        return { ok: false, error: `目标不是可输入元素（${he.tagName}）` };
      }
      he.scrollIntoView({ block: 'center' });
      he.focus();
      if (he.getAttribute('contenteditable') === 'true') {
        he.textContent = op.value ?? '';
        fire(he, 'input', { inputType: 'insertText', data: op.value ?? '' });
      } else {
        setNativeValue(he as HTMLInputElement, op.value ?? '');
        fire(he as HTMLInputElement, 'input', { inputType: 'insertText', data: op.value ?? '' });
      }
      return { ok: true, detail: `filled "${String(op.value ?? '').slice(0, 40)}"` };
    }
    case 'select': {
      if (!(he instanceof HTMLSelectElement)) return { ok: false, error: `目标不是下拉框（${he.tagName}）` };
      const v = String(op.value ?? '');
      const opt = Array.from(he.options).find((o) => o.value === v || o.text.includes(v));
      if (!opt) return { ok: false, error: `下拉无选项「${v}」（现有：${Array.from(he.options).map((o) => o.text).join('/')}）` };
      he.scrollIntoView({ block: 'center' });
      setNativeValue(he, opt.value);
      fire(he, 'input');
      fire(he, 'change');
      return { ok: true, detail: `selected "${opt.text}"` };
    }
    case 'keypress': {
      he.focus();
      const key = op.value ?? 'Enter';
      he.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
      he.dispatchEvent(new KeyboardEvent('keyup', { key, bubbles: true }));
      return { ok: true, detail: `key ${key}` };
    }
    case 'hover': {
      he.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
      return { ok: true, detail: 'hovered' };
    }
    default:
      return { ok: false, error: `未知 action：${op.action}` };
  }
}

/* ---------------- 桥组件 ---------------- */

export function PanelOpsBridge(): null {
  const busy = useRef(false);
  const [lastPsid, setLastPsid] = useState<string>('');

  // 跟踪最近打开的 PanelSession（panel-session/list 按 updatedAt 倒序）
  useEffect(() => {
    let alive = true;
    const tick = async () => {
      try {
        const r = await fetch('/api/panel-session/list?limit=1', { credentials: 'include' });
        const j = (await r.json().catch(() => null)) as { sessions?: Array<{ sessionId: string }> } | null;
        if (alive && j?.sessions?.[0]?.sessionId) setLastPsid(j.sessions[0].sessionId);
      } catch { /* 未登录/插件未启用：静默 */ }
    };
    void tick();
    const t = window.setInterval(tick, POLL_MS);
    return () => { alive = false; window.clearInterval(t); };
  }, []);

  // 领取并执行指令；执行域 = 当前激活面板容器（.slot-tabpanel 可见者），
  // 兜底 = 整个面板区。结果回写 done。
  useEffect(() => {
    if (!lastPsid) return;
    let alive = true;
    const tick = async () => {
      if (busy.current || !alive) return;
      busy.current = true;
      try {
        const r = await fetch('/api/panel-session/ops/fetch', {
          method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sessionId: lastPsid }),
        });
        const j = (await r.json().catch(() => null)) as { ops?: Op[] } | null;
        const ops = j?.ops ?? [];
        if (ops.length) {
          // 执行域：可见的 tabpanel（激活面板），否则整块面板区
          const panels = Array.from(document.querySelectorAll<HTMLElement>('.slot-tabpanel'));
          const root = panels.find((p) => p.offsetParent !== null) ?? document.querySelector('[data-slot="panel"]') ?? document.body;
          for (const op of ops) {
            let result: { ok: boolean; error?: string; detail?: string; snapshot?: unknown };
            try { result = await execOp(root, op); }
            catch (e) { result = { ok: false, error: e instanceof Error ? e.message : String(e) }; }
            await fetch('/api/panel-session/ops/done', {
              method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ sessionId: lastPsid, opId: op.opId, ...result }),
            }).catch(() => undefined);
          }
        }
      } catch { /* 网络抖动：下轮再试 */ }
      finally { busy.current = false; }
    };
    void tick();
    const t = window.setInterval(tick, POLL_MS);
    return () => { alive = false; window.clearInterval(t); };
  }, [lastPsid]);

  return null;
}

export default PanelOpsBridge;
