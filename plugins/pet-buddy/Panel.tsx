/**
 * PetSettingsPanel：桌宠管理面板（2026-11-30 重构：三段式 + 形象卡片网格）。
 *
 * 旧版把 29 个字段一列到底，形象资产库和实例设置混在一起，手机上要滚很久才找到东西。
 * 现在按「用户此刻要做什么」分成三段：
 *   形象  —— 资产库卡片（动画预览 / 同屏开关 / 管理抽屉 / 删除）
 *   设置  —— 每个在场形象的显示与对话设置（折叠卡片）
 *   场景  —— 世界场景 / 躲猫猫 / 归位
 *
 * 形象资产与实例设置解耦：资产来自 assets（服务端 manifest），实例设置来自 store（cap.kv）。
 * 移动端优先：单列卡片、44px 触达、滑块满宽。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  animFrames, bumpAssetsVersion, createCharacter, deleteCharacter, fetchCharacters, fileToBase64,
  previewAnimOf, removeView, uploadFrame, uploadView, viewUrl, type PetCharacter,
} from './characters';
import { listPetWorkspaces } from './petChat';
import {
  BASE_SIZE, SCALE_MAX, SCALE_MIN,
  createDefaultConfig, getPetApi, instanceOf, loadConfig, resetPosition, saveConfig,
  petNameOf, setCharacterNames, type MemoryMode, type PetConfig, type PetInstance, type PetLayer, type WorldId,
} from './store';
import './panel.css';

function PetIcon() {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="6.5" cy="11" r="1.6" />
      <circle cx="10.5" cy="7.5" r="1.6" />
      <circle cx="15" cy="7.5" r="1.6" />
      <circle cx="19" cy="11" r="1.6" />
      <path d="M12.5 12c2.4 0 4.6 2.2 4.6 4.2 0 1.6-1.3 2.5-2.8 2.5-1 0-1.8-.5-2.5-.5s-1.5.5-2.5.5c-1.5 0-2.8-.9-2.8-2.5C6.5 14.2 10 12 12.5 12z" />
    </svg>
  );
}

interface ProviderInfo {
  id: string;
  name: string;
  activeModel: string;
  models: { id: string }[];
}

const MEMORY_LABEL: Record<MemoryMode, string> = {
  private: '独享（她自己的记忆）',
  shared: '共用（和主对话共享）',
  off: '隔离（不记录）',
};

const LAYER_LABEL: Record<PetLayer, string> = {
  front: '最上层（浮在内容上）',
  behind: '藏到文字后（半掩）',
};

const WORLD_LABEL: Record<WorldId, string> = {
  desk: '桌面（散落在应用各处）',
  room: '房间',
  seaside: '海边',
};

type Tab = 'chars' | 'settings' | 'world';

/** 形象动画预览（CSS 层叠切 opacity，不引 GIF/canvas） */
function AnimPreview({ char, anim, size = 76 }: { char: PetCharacter; anim?: string; size?: number }) {
  const name = anim ?? previewAnimOf(char);
  const frames = useMemo(() => animFrames(char, name), [char, name]);
  const delay = Math.min(600, Math.max(120, Math.round(1000 / (char.animations?.[name]?.fps || 4))));
  const [i, setI] = useState(0);
  useEffect(() => {
    if (frames.length < 2) { setI(0); return; }
    const t = setInterval(() => setI((n) => (n + 1) % frames.length), delay);
    return () => clearInterval(t);
  }, [frames.length, delay]);
  if (!frames.length) {
    return <div className="pet-preview pet-preview-empty" style={{ width: size, height: size }}>无帧</div>;
  }
  return (
    <div className="pet-preview" style={{ width: size, height: size }}>
      {frames.map((f, idx) => (
        <div
          key={`${f}#${idx}`}
          className="pet-preview-frame"
          style={{ backgroundImage: `url("${f}")`, opacity: idx === i ? 1 : 0 }}
        />
      ))}
    </div>
  );
}

/** 帧大图弹层：挂宿主 overlay root（fixed 由 overlay 容器承担，插件 CSS 禁 fixed 门禁合规） */
function FrameModal({ focus, onClose }: { focus: { url: string; idx: number; name: string }; onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  const node = (
    <div className="pet-modal" onClick={onClose}>
      <div className="pet-modal-body" onClick={(e) => e.stopPropagation()}>
        <div className="pet-modal-head">
          <span>{focus.name} · 第 {focus.idx} 帧</span>
          <button type="button" className="pet-mini-btn" onClick={onClose}>关闭</button>
        </div>
        <div className="pet-modal-img">
          <div className="pet-anim-cell-img big" style={{ backgroundImage: `url("${focus.url}")` }} />
        </div>
      </div>
    </div>
  );
  const root = document.getElementById('plite-overlay-root');
  return root ? createPortal(node, root) : node;
}

const DEFAULT_NEW_INSTANCE = (id: string): PetInstance => ({
  id, shown: true, x: 0.6, y: 0.5, scale: 1, walk: true, layer: 'front',
  persona: '', memoryMode: 'private', modelId: '', workspaceId: '',
});

export function PetSettingsPanel() {
  const [cfg, setCfg] = useState<PetConfig>(createDefaultConfig);
  const [loaded, setLoaded] = useState(false);
  const [tab, setTab] = useState<Tab>('chars');
  const [characters, setCharacters] = useState<PetCharacter[]>([]);
  const [models, setModels] = useState<{ value: string; label: string }[]>([]);
  const [workspaces, setWorkspaces] = useState<{ id: string; label: string }[]>([]);
  const [msg, setMsg] = useState('');
  const [manageId, setManageId] = useState<string | null>(null);
  const [newCharId, setNewCharId] = useState('');
  const [newCharName, setNewCharName] = useState('');
  const [uploading, setUploading] = useState<string>('');
  const [expandAnim, setExpandAnim] = useState<string | null>(null);
  const [focusFrame, setFocusFrame] = useState<{ url: string; idx: number; name: string } | null>(null);
  const viewInputRef = useRef<HTMLInputElement | null>(null);
  const viewTargetRef = useRef<string | null>(null);
  const [uploadingViews, setUploadingViews] = useState('');
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const uploadTarget = useRef<{ charId: string; anim: string } | null>(null);

  const flash = useCallback((text: string): void => {
    setMsg(text);
    window.setTimeout(() => setMsg((cur) => (cur === text ? '' : cur)), 2400);
  }, []);

  const refreshChars = useCallback(async (): Promise<void> => {
    bumpAssetsVersion(); // 版本戳更新 → 所有资产 URL 变化 → 浏览器强制取新图（清缓存）
    const cs = await fetchCharacters();
    setCharacters(cs);
    setCharacterNames(cs);
  }, []);

  useEffect(() => {
    void loadConfig().then((c) => { setCfg(c); setLoaded(true); });
    void refreshChars();
    void listPetWorkspaces().then((ws) => setWorkspaces(ws.map((w) => ({ id: w.id, label: w.label }))));
    const api = getPetApi();
    if (api) {
      void api.dispatch<{ configs?: ProviderInfo[] }>({ target: 'cap.model.admin', action: 'list' })
        .then((res) => {
          const list: { value: string; label: string }[] = [];
          for (const p of res?.data?.configs ?? []) {
            for (const m of p.models.length ? p.models : [{ id: p.activeModel }]) {
              if (m?.id) list.push({ value: `${p.id}|${m.id}`, label: `${p.name} · ${m.id}` });
            }
          }
          setModels(list);
        })
        .catch(() => { /* 模型列表不可用：'' 即跟随全局 */ });
    }
  }, [refreshChars]);

  const persist = (next: PetConfig): void => {
    setCfg(next);
    void saveConfig(next);
  };

  const patchGlobal = (next: Partial<PetConfig>): void => persist({ ...cfg, ...next });

  const patchInst = (id: string, next: Partial<PetInstance>): void => {
    persist({ ...cfg, instances: cfg.instances.map((i) => (i.id === id ? { ...i, ...next } : i)) });
  };

  /** 资产库里的形象首次点「同屏」时创建实例；已有实例则切换显隐 */
  const toggleShown = (c: PetCharacter): void => {
    const ex = instanceOf(cfg, c.id);
    if (ex) {
      patchInst(c.id, { shown: !ex.shown });
      return;
    }
    persist({ ...cfg, instances: [...cfg.instances, { ...DEFAULT_NEW_INSTANCE(c.id), shown: true }] });
  };

  const doUpload = async (charId: string, anim: string, files: FileList | null): Promise<void> => {
    if (!files || !files.length) return;
    setUploading(`${charId}/${anim}`);
    try {
      let ok = 0;
      for (const f of Array.from(files)) {
        const b64 = await fileToBase64(f);
        const r = await uploadFrame(charId, anim, 0, b64);
        if (r.ok) ok += 1;
      }
      flash(ok ? `已添加 ${ok} 帧到「${anim}」` : '上传失败');
      await refreshChars();
    } catch {
      flash('上传失败');
    } finally {
      setUploading('');
      uploadTarget.current = null;
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const pickFiles = (charId: string, anim: string): void => {
    uploadTarget.current = { charId, anim };
    fileInputRef.current?.click();
  };

  const doUploadViews = async (charId: string, files: FileList | null): Promise<void> => {
    if (!files || !files.length) return;
    setUploadingViews(charId);
    try {
      let ok = 0;
      for (const f of Array.from(files)) {
        const b64 = await fileToBase64(f);
        const r = await uploadView(charId, b64);
        if (r.ok) ok += 1;
      }
      flash(ok ? `已添加 ${ok} 张参考图` : '上传失败');
      await refreshChars();
    } catch {
      flash('上传失败');
    } finally {
      setUploadingViews('');
      viewTargetRef.current = null;
      if (viewInputRef.current) viewInputRef.current.value = '';
    }
  };

  const addChar = async (): Promise<void> => {
    const id = newCharId.trim();
    if (!/^[a-z0-9-]{1,40}$/.test(id)) { flash('id 只能是小写字母/数字/连字符'); return; }
    const r = await createCharacter(id, newCharName.trim() || id);
    if (!r.ok) { flash(r.error ?? '创建失败'); return; }
    setNewCharId('');
    setNewCharName('');
    flash('形象已创建，可上传帧后开启同屏');
    await refreshChars();
  };

  const delChar = async (c: PetCharacter): Promise<void> => {
    const frames = Object.values(c.animations).reduce((n, a) => n + (a.count || 0), 0);
    const ok = window.confirm(
      `删除形象「${c.name}」？\n\n` +
      `· 会清除她的 ${frames} 帧素材，并从同屏/设置里移除\n` +
      `· 她的独立对话记忆（pet.${c.id}）不会自动删除\n\n` +
      `此操作不可撤销。`,
    );
    if (!ok) return;
    const r = await deleteCharacter(c.id);
    if (!r.ok) { flash(r.error ?? '删除失败'); return; }
    persist({ ...cfg, instances: cfg.instances.filter((i) => i.id !== c.id) });
    if (manageId === c.id) setManageId(null);
    flash(`已删除 ${c.name}`);
    await refreshChars();
  };

  const delView = async (charId: string, i: number): Promise<void> => {
    if (!window.confirm(`删除参考图 ${i}？删除后不可撤销（其余图自动重排序号）。`)) return;
    const r = await removeView(charId, i);
    if (!r.ok) { flash(r.error ?? '删除失败'); return; }
    flash(`已删除参考图 ${i}`);
    await refreshChars(); // 刷新时 bump 版本戳，剩余重排后的图也不会吃到旧缓存
  };

  const current = characters.find((c) => c.id === manageId) ?? null;

  return (
    <div className="pet-panel">
      <div className="pet-panel-head">
        <h3 className="pet-panel-title"><PetIcon /> 桌宠</h3>
        <div className="pet-seg" role="tablist" aria-label="桌宠分区">
          {([['chars', '形象'], ['settings', '设置'], ['world', '场景']] as const).map(([k, label]) => (
            <button
              key={k}
              type="button"
              role="tab"
              aria-selected={tab === k}
              className={`pet-seg-btn${tab === k ? ' on' : ''}`}
              onClick={() => setTab(k)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {msg && <div className="pet-panel-msg">{msg}</div>}
      {!loaded && <div className="pet-panel-hint">加载中…</div>}

      {/* ================= 形象 ================= */}
      {tab === 'chars' && (manageId && current ? (
        <div className="pet-manage">
          <div className="pet-manage-head">
            <button type="button" className="pet-mini-btn" onClick={() => setManageId(null)}>← 返回</button>
            <span>{current.name}</span>
            <button
              type="button"
              className="pet-mini-btn"
              onClick={() => { void refreshChars(); flash('已刷新形象（缓存已强制更新）'); }}
            >
              刷新
            </button>
          </div>
          <div className="pet-drawer-preview">
            <AnimPreview char={current} anim={current.default} size={120} />
            <div className="pet-drawer-meta">
              <div>{current.name} <em>{current.id}</em></div>
              <div>默认动画：{current.default}</div>
              <div>画布：{current.canvas.w}×{current.canvas.h}</div>
            </div>
          </div>
          <div className="pet-view-block">
            <div className="pet-anim-row">
              <div className="pet-anim-info">
                <span className="pet-anim-name">多视图参考图</span>
                <span className="pet-anim-tag">{current.views?.count ?? 0} 张 · 角色设定图（正/侧/背等），用于保持形象一致</span>
              </div>
              <button
                type="button"
                className="pet-mini-btn"
                disabled={uploadingViews === current.id}
                onClick={() => {
                  viewTargetRef.current = current.id;
                  viewInputRef.current?.click();
                }}
              >
                {uploadingViews === current.id ? '上传中…' : '加图'}
              </button>
            </div>
            {!!current.views?.count && (
              <div className="pet-anim-strip">
                {Array.from({ length: current.views.count }, (_, idx) => (
                  <div key={idx} className="pet-anim-cell" onClick={() => setFocusFrame({ url: viewUrl(current.id, idx), idx, name: 'views' })}>
                    <div
                      className="pet-anim-cell-img"
                      style={{ backgroundImage: `url("${viewUrl(current.id, idx)}")` }}
                    />
                    <button
                      type="button"
                      className="pet-view-del"
                      aria-label={`删除参考图 ${idx}`}
                      onClick={(e) => { e.stopPropagation(); void delView(current.id, idx); }}
                    >
                      ×
                    </button>
                    <span className="pet-anim-cell-idx">{idx}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
          {Object.entries(current.animations).map(([name, a]) => {
            const open = expandAnim === name;
            return (
              <div key={name} className={`pet-anim-block${open ? ' open' : ''}`}>
                <div className="pet-anim-row">
                  <div className="pet-anim-info">
                    <span className="pet-anim-name">{name}</span>
                    <span className="pet-anim-tag">
                      {a.count} 帧 · {a.fps}fps · {a.loop ? '循环' : `一次→${a.next ?? '停'}`}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="pet-mini-btn"
                    disabled={!a.count}
                    onClick={() => setExpandAnim(open ? null : name)}
                  >
                    {open ? '收起' : '看帧'}
                  </button>
                  <button
                    type="button"
                    className="pet-mini-btn"
                    disabled={uploading === `${current.id}/${name}`}
                    onClick={() => pickFiles(current.id, name)}
                  >
                    {uploading === `${current.id}/${name}` ? '上传中…' : '加帧'}
                  </button>
                </div>
                {open && !!a.count && (
                  <div className="pet-anim-frames">
                    <div className="pet-anim-live">
                      <AnimPreview char={current} anim={name} size={72} />
                      <span className="pet-anim-tag">动图预览（{a.fps}fps）</span>
                    </div>
                    <div className="pet-anim-strip">
                      {animFrames(current, name).map((url, idx) => (
                        <div key={idx} className="pet-anim-cell" onClick={() => setFocusFrame({ url, idx, name })}>
                          <div
                            className="pet-anim-cell-img"
                            style={{ backgroundImage: `url("${url}")` }}
                          />
                          <span className="pet-anim-cell-idx">{idx}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
          {!Object.keys(current.animations).length && (
            <div className="pet-panel-hint">还没有动画目录。上传帧到 idle 开始。</div>
          )}
          <div className="pet-anim-row pet-anim-add">
            <NewAnimUpload charId={current.id} onDone={() => { void refreshChars(); }} />
          </div>
          {focusFrame && (
            <FrameModal
              focus={focusFrame}
              onClose={() => setFocusFrame(null)}
            />
          )}
        </div>
      ) : (
        <>
          <div className="pet-char-grid">
            {characters.map((c) => {
              const inst = instanceOf(cfg, c.id);
              const animCount = Object.values(c.animations).filter((a) => a.count > 0).length;
              const frameCount = Object.values(c.animations).reduce((n, a) => n + (a.count || 0), 0);
              return (
                <div key={c.id} className={`pet-card${inst?.shown ? ' on' : ''}`}>
                  <div className="pet-card-media">
                    <AnimPreview char={c} />
                    {c.builtin && <span className="pet-badge">内置</span>}
                  </div>
                  <div className="pet-card-body">
                    <div className="pet-card-name">
                      {c.name}
                      <em>{c.id}</em>
                    </div>
                    <div className="pet-card-meta">
                      {animCount} 动画 · {frameCount} 帧
                    </div>
                    <div className="pet-card-actions">
                      <button
                        type="button"
                        className={`pet-mini-btn${inst?.shown ? ' primary' : ''}`}
                        onClick={() => toggleShown(c)}
                      >
                        {inst?.shown ? '同屏中' : '同屏'}
                      </button>
                      <button type="button" className="pet-mini-btn" onClick={() => setManageId(c.id)}>
                        管理
                      </button>
                      <button type="button" className="pet-mini-btn danger" onClick={() => void delChar(c)}>
                        删除
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          <div className="pet-add-char">
            <input
              className="pet-input"
              placeholder="新形象 id（小写字母/数字/-）"
              value={newCharId}
              onChange={(e) => setNewCharId(e.target.value)}
            />
            <input
              className="pet-input"
              placeholder="名字（可留空）"
              value={newCharName}
              onChange={(e) => setNewCharName(e.target.value)}
            />
            <button type="button" className="pet-mini-btn primary" onClick={() => void addChar()}>添加</button>
          </div>
          <div className="pet-panel-hint">
            形象与帧图全部在数据目录 media/pet/characters/&lt;id&gt;/（manifest.json 定义人设/动画，不提交 git）。
          </div>
        </>
      ))}

      {/* ================= 设置 ================= */}
      {tab === 'settings' && (
        <>
          {cfg.instances.map((inst) => {
            const char = characters.find((c) => c.id === inst.id);
            const modelValue = models.some((m) => m.value === inst.modelId) ? inst.modelId : '';
            return (
              <details key={inst.id} className="pet-details" open={inst.shown}>
                <summary className="pet-details-sum">
                  <span className="pet-details-dot" data-on={inst.shown || undefined} />
                  {petNameOf(inst.id)}
                  <em>{inst.shown ? '同屏中' : '已收起'}</em>
                </summary>

                <label className="pet-toggle-row">
                  <span className="pet-toggle-label">同屏显示</span>
                  <input type="checkbox" checked={inst.shown} onChange={(e) => patchInst(inst.id, { shown: e.target.checked })} />
                  <span className="pet-switch" aria-hidden="true" />
                </label>

                <label className="pet-toggle-row">
                  <span className="pet-toggle-label">随机游走</span>
                  <input type="checkbox" checked={inst.walk} onChange={(e) => patchInst(inst.id, { walk: e.target.checked })} />
                  <span className="pet-switch" aria-hidden="true" />
                </label>

                <div className="pet-field">
                  <div className="pet-field-head">
                    <label htmlFor={`pet-scale-${inst.id}`}>大小</label>
                    <span className="pet-field-val">
                      {Math.round(BASE_SIZE * inst.scale)} px（{Math.round(inst.scale * 100)}%）
                    </span>
                  </div>
                  <input
                    id={`pet-scale-${inst.id}`}
                    className="pet-range"
                    type="range"
                    min={SCALE_MIN}
                    max={SCALE_MAX}
                    step={0.05}
                    value={inst.scale}
                    onChange={(e) => patchInst(inst.id, { scale: Number(e.target.value) })}
                  />
                  <div className="pet-range-scale"><span>小</span><span>大</span></div>
                </div>

                <div className="pet-field">
                  <div className="pet-field-head"><label htmlFor={`pet-layer-${inst.id}`}>显示层次</label></div>
                  <select
                    id={`pet-layer-${inst.id}`}
                    className="pet-select"
                    value={inst.layer}
                    onChange={(e) => patchInst(inst.id, { layer: e.target.value as PetLayer })}
                  >
                    <option value="front">{LAYER_LABEL.front}</option>
                    <option value="behind">{LAYER_LABEL.behind}</option>
                  </select>
                </div>

                <div className="pet-field">
                  <div className="pet-field-head"><label htmlFor={`pet-memory-${inst.id}`}>记忆模式</label></div>
                  <select
                    id={`pet-memory-${inst.id}`}
                    className="pet-select"
                    value={inst.memoryMode}
                    onChange={(e) => patchInst(inst.id, { memoryMode: e.target.value as MemoryMode })}
                  >
                    <option value="private">{MEMORY_LABEL.private}</option>
                    <option value="shared">{MEMORY_LABEL.shared}</option>
                    <option value="off">{MEMORY_LABEL.off}</option>
                  </select>
                </div>

                <div className="pet-field">
                  <div className="pet-field-head"><label htmlFor={`pet-model-${inst.id}`}>对话模型</label></div>
                  <select
                    id={`pet-model-${inst.id}`}
                    className="pet-select"
                    value={modelValue}
                    onChange={(e) => patchInst(inst.id, { modelId: e.target.value })}
                  >
                    <option value="">跟随全局默认</option>
                    {models.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
                  </select>
                </div>

                <div className="pet-field">
                  <div className="pet-field-head"><label htmlFor={`pet-ws-${inst.id}`}>对话工作区</label></div>
                  <select
                    id={`pet-ws-${inst.id}`}
                    className="pet-select"
                    value={workspaces.some((w) => w.id === inst.workspaceId) ? inst.workspaceId : ''}
                    onChange={(e) => patchInst(inst.id, { workspaceId: e.target.value })}
                  >
                    <option value="">跟随全局默认</option>
                    {workspaces.map((w) => <option key={w.id} value={w.id}>{w.label}</option>)}
                  </select>
                </div>

                <div className="pet-field">
                  <div className="pet-field-head"><label htmlFor={`pet-persona-${inst.id}`}>角色卡</label></div>
                  <textarea
                    id={`pet-persona-${inst.id}`}
                    className="pet-textarea"
                    rows={3}
                    placeholder={char ? `留空使用「${char.name}」内置人设` : '留空使用内置人设'}
                    value={inst.persona}
                    onChange={(e) => patchInst(inst.id, { persona: e.target.value })}
                  />
                </div>
              </details>
            );
          })}
          <div className="pet-panel-hint">点形象卡片「同屏」可加入新形象；形象帧在「形象」页管理。</div>
        </>
      )}

      {/* ================= 场景 ================= */}
      {tab === 'world' && (
        <>
          <div className="pet-field">
            <div className="pet-field-head"><label htmlFor="pet-world">世界场景</label></div>
            <select
              id="pet-world"
              className="pet-select"
              value={cfg.world}
              onChange={(e) => patchGlobal({ world: e.target.value as WorldId })}
            >
              <option value="desk">{WORLD_LABEL.desk}</option>
              <option value="room">{WORLD_LABEL.room}</option>
              <option value="seaside">{WORLD_LABEL.seaside}</option>
            </select>
            <div className="pet-panel-hint">进入房间/海边后，点小人依旧可以就地聊天</div>
          </div>

          <label className="pet-toggle-row">
            <span className="pet-toggle-label">对话后自动回应</span>
            <input type="checkbox" checked={cfg.autoReact} onChange={(e) => patchGlobal({ autoReact: e.target.checked })} />
            <span className="pet-switch" aria-hidden="true" />
          </label>

          <div className="pet-field">
            <div className="pet-field-head">
              <span>躲猫猫</span>
              <span className="pet-field-val">已找到 {cfg.foundScore} 次</span>
            </div>
            <div className="pet-inline-actions">
              <button type="button" className="pet-mini-btn" onClick={() => patchGlobal({ foundScore: 0 })} disabled={cfg.foundScore === 0}>
                清零
              </button>
              <button type="button" className="pet-mini-btn" onClick={() => patchGlobal({ world: 'desk' })} disabled={cfg.world === 'desk'}>
                回桌面
              </button>
            </div>
            <div className="pet-panel-hint">躲猫猫入口在小人头顶 ··· 菜单；开启后她俩会缩小伪装，点中就得分。</div>
          </div>

          <button className="pet-reset-btn" type="button" onClick={resetPosition}>
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
              <path d="M3 12a9 9 0 1 0 2.6-6.4L3 8" />
              <path d="M3 3v5h5" />
            </svg>
            全部归位
          </button>
          <p className="pet-panel-foot">拖动小人换位置 · 点小人播动作 / 浮起菜单 · 设置自动保存</p>
        </>
      )}

      <input
        ref={fileInputRef}
        type="file"
        accept="image/png"
        multiple
        hidden
        onChange={(e) => {
          const t = uploadTarget.current;
          if (t) void doUpload(t.charId, t.anim, e.target.files);
        }}
      />
      <input
        ref={viewInputRef}
        type="file"
        accept="image/png"
        multiple
        hidden
        onChange={(e) => {
          const t = viewTargetRef.current;
          if (t) void doUploadViews(t, e.target.files);
        }}
      />
    </div>
  );
}

/** 新建动画目录：输入动画名 + 选帧上传 */
function NewAnimUpload({ charId, onDone }: { charId: string; onDone: () => void }) {
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const targetRef = useRef('');

  const start = (): void => {
    const anim = name.trim().toLowerCase();
    if (!/^[a-z][a-z0-9-]{0,19}$/.test(anim)) return;
    targetRef.current = anim;
    inputRef.current?.click();
  };

  return (
    <>
      <input
        className="pet-input"
        placeholder="新动画名（如 wave）"
        value={name}
        onChange={(e) => setName(e.target.value)}
      />
      <button type="button" className="pet-mini-btn primary" disabled={busy} onClick={start}>
        {busy ? '上传中…' : '新建并上传'}
      </button>
      <input
        ref={inputRef}
        type="file"
        accept="image/png"
        multiple
        hidden
        onChange={async (e) => {
          const files = e.target.files;
          const anim = targetRef.current;
          if (!files || !files.length || !anim) return;
          setBusy(true);
          try {
            for (const f of Array.from(files)) {
              const b64 = await fileToBase64(f);
              await uploadFrame(charId, anim, 0, b64);
            }
            setName('');
            onDone();
          } finally {
            setBusy(false);
            if (inputRef.current) inputRef.current.value = '';
          }
        }}
      />
    </>
  );
}
