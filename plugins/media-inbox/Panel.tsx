/**
 * MediaInboxPanel：临时文件（附件收件箱）管理面板。
 *
 * 数据面直连本插件 server 半边（/api/media-inbox/*，cookie 同源门禁），不经模型。
 * 移动端适配（用户手机端为主）：卡片单列、按钮 44px 触达、预览走 popover top layer
 * （CSS 不用 position:fixed——插件 CSS 禁全局 fixed，见 tests/arch.test.mjs）。
 * 图标统一 SVG 细线（项目纪律：不用 emoji/符号字符）。
 */
import { useCallback, useEffect, useRef, useState } from 'react';

interface InboxFile {
  rel: string;
  name: string;
  size: number;
  mtime: number;
}

const fmtBytes = (n: number) => (n > 1048576 ? `${(n / 1048576).toFixed(1)}MB` : n > 1024 ? `${Math.round(n / 1024)}KB` : `${n}B`);
const fmtTime = (ms: number) => {
  const d = new Date(ms);
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

function isImage(name: string): boolean {
  return /\.(png|jpe?g|webp|gif|bmp|avif)$/i.test(name);
}
function isTextish(name: string): boolean {
  return /\.(txt|log|md|json|csv|tsv)$/i.test(name);
}

/** 文件类型细线图标（24 viewBox，stroke 风） */
function TypeIcon({ name }: { name: string }) {
  const kind = isImage(name) ? 'image' : isTextish(name) ? 'text' : 'other';
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      {kind === 'image' && (
        <>
          <rect x="3" y="4" width="18" height="16" rx="2" />
          <circle cx="8.5" cy="9.5" r="1.5" />
          <path d="M3 17l5-5 4 4 3-3 6 6" />
        </>
      )}
      {kind === 'text' && (
        <>
          <path d="M6 2h8l4 4v16H6z" />
          <path d="M14 2v4h4" />
          <path d="M9 12h6M9 16h6" />
        </>
      )}
      {kind === 'other' && (
        <>
          <path d="M6 2h8l4 4v16H6z" />
          <path d="M14 2v4h4" />
        </>
      )}
    </svg>
  );
}

export function MediaInboxPanel() {
  const [files, setFiles] = useState<InboxFile[]>([]);
  const [totalBytes, setTotalBytes] = useState(0);
  const [count, setCount] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [err, setErr] = useState('');
  const [preview, setPreview] = useState<{ rel: string; kind: 'image' | 'text'; text?: string; truncated?: boolean } | null>(null);
  const [confirmPurge, setConfirmPurge] = useState(false);
  const [busy, setBusy] = useState(false);

  // 预览 popover（top layer；Esc/Android 返回键收口）
  const previewPopRef = useRef<HTMLDivElement | null>(null);
  const poppedByBack = useRef(false);
  const closePreview = useCallback(() => {
    const el = previewPopRef.current;
    if (el) {
      try { el.hidePopover(); } catch { /* 幂等 */ }
      el.removeAttribute('popover');
    }
    if (!poppedByBack.current && history.state?.pliteInboxFs) history.back();
    poppedByBack.current = false;
    setPreview(null);
    setConfirmPurge(false);
  }, []);
  const openPreviewPop = useCallback(() => {
    const el = previewPopRef.current;
    if (!el) return;
    try {
      el.setAttribute('popover', 'manual');
      el.showPopover();
      history.pushState({ pliteInboxFs: true }, '');
    } catch { /* 老 UA 无 popover，退化为无弹出 */ }
  }, []);
  useEffect(() => {
    const onPop = () => { poppedByBack.current = true; closePreview(); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') closePreview(); };
    window.addEventListener('popstate', onPop);
    window.addEventListener('keydown', onKey);
    return () => { window.removeEventListener('popstate', onPop); window.removeEventListener('keydown', onKey); };
  }, [closePreview]);

  // 首页（最新 50 条）。分页清单由服务端 slice，移动端流量友好。
  const refresh = useCallback(async () => {
    setLoading(true);
    setErr('');
    try {
      const r = await fetch('/api/media-inbox/list?limit=50', { credentials: 'include' });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const j = await r.json();
      setFiles(Array.isArray(j.files) ? j.files : []);
      setTotalBytes(Number(j.totalBytes) || 0);
      setCount(Number(j.count) || 0);
      setHasMore(!!j.hasMore);
    } catch (e) {
      setErr(`加载失败：${(e as Error).message}`);
    } finally {
      setLoading(false);
    }
  }, []);

  // 加载下一页（「加载更多」按钮，比无限滚动省心且可预期）
  const loadMore = useCallback(async () => {
    if (loadingMore || !hasMore) return;
    setLoadingMore(true);
    try {
      const r = await fetch(`/api/media-inbox/list?offset=${files.length}&limit=50`, { credentials: 'include' });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const j = await r.json();
      const next = Array.isArray(j.files) ? j.files : [];
      setFiles((fs) => [...fs, ...next]);
      setHasMore(!!j.hasMore);
    } catch (e) {
      setErr(`加载失败：${(e as Error).message}`);
    } finally {
      setLoadingMore(false);
    }
  }, [files.length, hasMore, loadingMore]);

  // 删除后同步总数（本地移除，避免整页刷新）
  const del = useCallback(async (rel: string) => {
    if (busy) return;
    setBusy(true);
    try {
      const r = await fetch(`/api/media-inbox/file?path=${encodeURIComponent(rel)}`, {
        method: 'DELETE', credentials: 'include',
      });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      setFiles((fs) => fs.filter((f) => f.rel !== rel));
      setCount((c) => Math.max(0, c - 1));
      closePreview();
    } catch (e) {
      setErr(`删除失败：${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  }, [busy, closePreview]);

  useEffect(() => { void refresh(); }, [refresh]);

  const purge = useCallback(async (days: number) => {
    if (busy) return;
    setBusy(true);
    try {
      const r = await fetch('/api/media-inbox/purge', {
        method: 'POST', credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ days }),
      });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      closePreview();
      await refresh();
    } catch (e) {
      setErr(`清理失败：${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  }, [busy, closePreview, refresh]);

  const openPreview = useCallback(async (f: InboxFile) => {
    if (isImage(f.name)) {
      setPreview({ rel: f.rel, kind: 'image' });
      openPreviewPop();
      return;
    }
    if (isTextish(f.name)) {
      try {
        const r = await fetch(`/api/media-inbox/preview?path=${encodeURIComponent(f.rel)}`, { credentials: 'include' });
        const j = await r.json();
        if (!j.ok) throw new Error(j.error ?? 'preview failed');
        setPreview({ rel: f.rel, kind: 'text', text: String(j.text ?? ''), truncated: !!j.truncated });
        openPreviewPop();
      } catch (e) {
        setErr(`预览失败：${(e as Error).message}`);
      }
      return;
    }
    // 其他类型：直接下载
    window.open(`/api/media-inbox/file?path=${encodeURIComponent(f.rel)}`, '_blank');
  }, [openPreviewPop]);

  return (
    <div className="mi-panel" data-testid="media-inbox">
      <div className="mi-head">
        <div className="mi-stats">
          <span>{count} 个文件</span>
          <span className="mi-dot">·</span>
          <span>{fmtBytes(totalBytes)}</span>
          <span className="mi-dot">·</span>
          <span>已载 {files.length}</span>
        </div>
        <div className="mi-actions">
          <button className="mi-btn" onClick={() => void refresh()} disabled={loading || busy}>刷新</button>
          <button className="mi-btn danger" onClick={() => { setConfirmPurge(true); openPreviewPop(); }} disabled={loading || busy || files.length === 0}>清理</button>
        </div>
      </div>

      {err && <div className="mi-err">{err}</div>}

      {loading ? (
        <div className="mi-empty">加载中…</div>
      ) : files.length === 0 ? (
        <div className="mi-empty">收件箱空空的，还没有对话附件</div>
      ) : (
        <div className="mi-list">
          {files.map((f) => (
            <div key={f.rel} className="mi-card">
              <button className="mi-card-main" onClick={() => void openPreview(f)}>
                {isImage(f.name) ? (
                  <img className="mi-thumb" src={`/api/media-inbox/file?thumb=1&path=${encodeURIComponent(f.rel)}`} alt={f.name} loading="lazy" />
                ) : (
                  <span className="mi-icon"><TypeIcon name={f.name} /></span>
                )}
                <span className="mi-meta">
                  <span className="mi-name">{f.name}</span>
                  <span className="mi-sub">{fmtBytes(f.size)} · {fmtTime(f.mtime)}</span>
                </span>
              </button>
              <button className="mi-del" onClick={() => void del(f.rel)} disabled={busy} aria-label={`删除 ${f.name}`}>
                <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round"><path d="M4 7h16" /><path d="M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2" /><path d="M6 7l1 13a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1l1-13" /><path d="M10 11v6M14 11v6" /></svg>
              </button>
            </div>
          ))}
        </div>
      )}

      {/* 分页：加载更多（服务端 hasMore 决定） */}
      {!loading && hasMore && (
        <div className="mi-more">
          <button className="mi-btn" onClick={() => void loadMore()} disabled={loadingMore || busy}>
            {loadingMore ? '加载中…' : `加载更多（已载 ${files.length}/${count}）`}
          </button>
        </div>
      )}

      {/* 预览/清理 popover（top layer；点击背景收口） */}
      <div ref={previewPopRef} className="mi-pop" onClick={() => closePreview()}>
        <div className="mi-pop-body" onClick={(e) => e.stopPropagation()}>
          {confirmPurge ? (
            <>
              <div className="mi-pop-title">按时间清理收件箱</div>
              <div className="mi-purge-btns">
                <button className="mi-btn" onClick={() => void purge(7)} disabled={busy}>7 天前</button>
                <button className="mi-btn" onClick={() => void purge(30)} disabled={busy}>30 天前</button>
                <button className="mi-btn danger" onClick={() => void purge(0)} disabled={busy}>全部</button>
              </div>
              <div className="mi-purge-note">删除不可恢复，谨慎操作</div>
            </>
          ) : preview && (
            <>
              <div className="mi-pop-head">
                <span className="mi-pop-name">{preview.rel.split('/').pop()}</span>
                <button className="mi-btn danger" onClick={() => void del(preview.rel)} disabled={busy}>删除</button>
                <button className="mi-btn" onClick={() => closePreview()}>关闭</button>
              </div>
              {preview.kind === 'image' ? (
                <img className="mi-pop-img" src={`/api/media-inbox/file?path=${encodeURIComponent(preview.rel)}`} alt="" />
              ) : (
                <pre className="mi-pop-text">{preview.text}{preview.truncated ? '\n\n…（已截断，仅前 4KB）' : ''}</pre>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
