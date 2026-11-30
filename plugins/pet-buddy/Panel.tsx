/**
 * PetSettingsPanel：桌宠管理面板（2026-11-30 多实例版）。
 *
 * 结构：形象切换 chips（见夏/见晚） → 选中形象的独立设置 → 全局设置 → 动作表 → 归位。
 * 每个形象独立持有：同屏显隐 / 尺寸 / 游走 / 层次 / 记忆 / 模型 / 工作区 / 角色卡；
 * 全局持有：对话后自动回应 / 世界场景 / 躲猫猫得分。
 *
 * 与桌宠 overlay 共用 store.ts 的 apiRef（setup 里 setPetApi 注入），
 * 配置落 cap.kv 跨设备同步、进程内订阅即时通知桌宠重渲染。
 * 移动端适配（用户手机端为主）：滑块满宽、开关 44px 触达、单列卡片。
 */
import { useEffect, useRef, useState } from 'react';
import { fetchActions, type PetAction } from './actions';
import { fetchCharacters, frameUrl, type PetCharacter } from './characters';
import { listPetWorkspaces } from './petChat';
import {
  createDefaultConfig, getPetApi, instanceOf, loadConfig, saveConfig, resetPosition,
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

export function PetSettingsPanel() {
  const [cfg, setCfg] = useState<PetConfig>(createDefaultConfig);
  const [loaded, setLoaded] = useState(false);
  const [selected, setSelected] = useState<string>('jianxia');
  const [actions, setActions] = useState<PetAction[]>([]);
  const [characters, setCharacters] = useState<PetCharacter[]>([]);
  const [models, setModels] = useState<{ value: string; label: string }[]>([]);
  const [workspaces, setWorkspaces] = useState<{ id: string; label: string }[]>([]);
  const [charMsg, setCharMsg] = useState('');
  const [newCharId, setNewCharId] = useState('');
  const [newCharName, setNewCharName] = useState('');
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [uploadCharId, setUploadCharId] = useState<string | null>(null);

  useEffect(() => {
    void loadConfig().then((c) => {
      setCfg(c);
      setLoaded(true);
      if (!instanceOf(c, selected) && c.instances[0]) setSelected(c.instances[0].id);
    });
    void fetchActions(getPetApi()).then(setActions);
    void listPetWorkspaces().then((ws) => setWorkspaces(ws.map((w) => ({ id: w.id, label: w.label }))));
    void fetchCharacters(getPetApi()).then((cs) => { setCharacters(cs); setCharacterNames(cs); });
    // 模型列表（cap.model.admin，masked；失败静默留空=跟随全局默认）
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
        .catch(() => undefined);
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const save = (next: PetConfig): void => { setCfg(next); void saveConfig(next); };

  const patchGlobal = (next: Partial<PetConfig>): void => save({ ...cfg, ...next });

  const patchInst = (id: string, next: Partial<PetInstance>): void => {
    save({ ...cfg, instances: cfg.instances.map((i) => (i.id === id ? { ...i, ...next } : i)) });
  };

  const current = instanceOf(cfg, selected) ?? cfg.instances[0];
  const [providerId, modelId] = (current?.modelId ?? '').split('|');
  const modelValue = current?.modelId ? `${providerId}|${modelId}` : '';

  /* ---------------- 形象资产库操作（自有 HTTP 端点，同源 fetch） ---------------- */

  const refreshChars = async (): Promise<void> => {
    const cs = await fetchCharacters(getPetApi());
    setCharacters(cs);
    setCharacterNames(cs);
  };

  const flash = (msg: string): void => { setCharMsg(msg); setTimeout(() => setCharMsg(''), 2000); };

  const seedChars = async (): Promise<void> => {
    try {
      const r = await fetch('/api/pet-buddy/seed', { method: 'POST', credentials: 'same-origin' });
      const j = (await r.json()) as { ok?: boolean; added?: number };
      flash(j.ok ? `导入 ${j.added} 个内置形象` : '导入失败');
      await refreshChars();
    } catch {
      flash('导入失败（服务未就绪）');
    }
  };

  const addChar = async (): Promise<void> => {
    const id = newCharId.trim().toLowerCase();
    if (!/^[a-z0-9-]{1,40}$/.test(id)) { flash('id 需为 1-40 位小写字母/数字/连字符'); return; }
    try {
      const r = await fetch('/api/pet-buddy/characters', {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, name: newCharName.trim() || id }),
      });
      if (!r.ok) { const j = await r.json().catch(() => ({})); flash(j?.error ?? '添加失败'); return; }
      flash('已添加，可上传帧');
      setNewCharId(''); setNewCharName('');
      // 同时补一个默认不显示的实例（面板可开启）
      if (!instanceOf(cfg, id)) {
        save({ ...cfg, instances: [...cfg.instances, { id, shown: false, x: 0.5, y: 0.5, size: 96, walk: true, layer: 'front', persona: '', memoryMode: 'private', modelId: '', workspaceId: '' }] });
      }
      await refreshChars();
    } catch {
      flash('添加失败');
    }
  };

  const delChar = async (id: string): Promise<void> => {
    try {
      const r = await fetch(`/api/pet-buddy/characters/${id}`, { method: 'DELETE', credentials: 'same-origin' });
      if (!r.ok) { flash('删除失败'); return; }
      // 从配置移除对应实例
      save({ ...cfg, instances: cfg.instances.filter((i) => i.id !== id) });
      flash(`已删除 ${petNameOf(id)}`);
      await refreshChars();
    } catch {
      flash('删除失败');
    }
  };

  const uploadFrames = async (charId: string, files: FileList | null): Promise<void> => {
    if (!files || !files.length) return;
    setUploadCharId(charId);
    const idx0 = parseInt(files[0].name.replace(/\D/g, ''), 10);
    const startIdx = Number.isFinite(idx0) ? idx0 : 0;
    try {
      for (let i = 0; i < files.length; i += 1) {
        const buf = await files[i].arrayBuffer();
        const base64 = btoa(String.fromCharCode(...new Uint8Array(buf)));
        const idx = startIdx + i;
        await fetch(`/api/pet-buddy/characters/${charId}/frame`, {
          method: 'POST', credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ index: idx, data: base64 }),
        });
      }
      flash(`已上传 ${files.length} 帧到 ${petNameOf(charId)}`);
      await refreshChars();
    } catch {
      flash('上传失败');
    } finally {
      setUploadCharId(null);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  return (
    <div className="pet-panel">
      <h3 className="pet-panel-title"><PetIcon /> 桌宠设置</h3>

      {!loaded && <div className="pet-panel-hint">加载中…</div>}

      {/* 形象切换 chips：点谁编辑谁；圆点表示是否同屏 */}
      <div className="pet-chips" role="tablist" aria-label="选择要设置的形象">
        {cfg.instances.map((i) => (
          <button
            key={i.id}
            type="button"
            role="tab"
            aria-selected={i.id === current?.id}
            className={`pet-chip${i.id === current?.id ? ' on' : ''}${i.shown ? '' : ' off'}`}
            onClick={() => setSelected(i.id)}
          >
            <span className="pet-chip-dot" aria-hidden="true" />
            {petNameOf(i.id)}
          </button>
        ))}
      </div>

      {/* ---- 形象资产库（应用数据：帧落数据目录、不提交 git；面板管理） ---- */}
      <div className="pet-field">
        <div className="pet-field-head">
          <span>形象资产库</span>
          <span className="pet-field-val">{characters.length} 个</span>
        </div>
        {charMsg && <div className="pet-panel-hint pet-char-msg">{charMsg}</div>}

        <div className="pet-char-list">
          {characters.map((c) => (
            <div key={c.id} className="pet-char-card">
              <div className="pet-char-thumb">
                {c.frames.length ? (
                  <img src={frameUrl(c.id, c.frames[0].index)} alt={c.name} loading="lazy" />
                ) : (
                  <span className="pet-char-noimg">无帧</span>
                )}
              </div>
              <div className="pet-char-meta">
                <div className="pet-char-name">
                  {c.name} <em>{c.id}</em>
                  {c.builtin && <span className="pet-action-tag">内置</span>}
                </div>
                <div className="pet-char-frames">{c.frames.length} 帧</div>
                <div className="pet-char-actions">
                  <label className="pet-mini-btn pet-file-label">
                    {uploadCharId === c.id ? '上传中…' : '加帧'}
                    <input
                      ref={uploadCharId === c.id ? fileInputRef : undefined}
                      type="file"
                      accept="image/png"
                      multiple
                      hidden
                      onChange={(e) => void uploadFrames(c.id, e.target.files)}
                    />
                  </label>
                  <button type="button" className="pet-mini-btn danger" onClick={() => void delChar(c.id)}>删除</button>
                </div>
              </div>
            </div>
          ))}
        </div>

        <div className="pet-inline-actions">
          <button type="button" className="pet-mini-btn" onClick={() => void seedChars()}>导入内置形象</button>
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
            placeholder="名字（可留空=id）"
            value={newCharName}
            onChange={(e) => setNewCharName(e.target.value)}
          />
          <button type="button" className="pet-mini-btn primary" onClick={() => void addChar()}>添加形象</button>
        </div>
        <div className="pet-panel-hint">
          帧 PNG 存数据目录 media/pet/characters（不提交 git）；帧序号按文件名数字，可传多张成序列。
        </div>
      </div>

      {current && (
        <>
          <label className="pet-toggle-row">
            <span className="pet-toggle-label">{petNameOf(current.id)}·同屏显示</span>
            <input
              type="checkbox"
              checked={current.shown}
              onChange={(e) => patchInst(current.id, { shown: e.target.checked })}
            />
            <span className="pet-switch" aria-hidden="true" />
          </label>

          <div className="pet-field">
            <div className="pet-field-head">
              <label htmlFor="pet-size">形象大小</label>
              <span className="pet-field-val">{current.size} px</span>
            </div>
            <input
              id="pet-size"
              className="pet-range"
              type="range"
              min={48}
              max={800}
              step={2}
              value={Math.min(current.size, 800)}
              onChange={(e) => patchInst(current.id, { size: Number(e.target.value) })}
            />
            <div className="pet-range-scale"><span>小</span><span>大（≤800）</span></div>
            <input
              className="pet-size-num"
              type="number"
              min={48}
              max={3000}
              step={2}
              value={current.size}
              aria-label="形象大小（像素）"
              onChange={(e) => {
                const v = Number(e.target.value);
                if (Number.isFinite(v) && v >= 48 && v <= 3000) patchInst(current.id, { size: Math.round(v) });
              }}
            />
            <div className="pet-field-hint">滑块最大 800，更大请直接输入（上限 3000）；也可在桌宠菜单或双指缩放调整</div>          </div>

          <div className="pet-field">
            <div className="pet-field-head"><label htmlFor="pet-layer">显示层次</label></div>
            <select
              id="pet-layer"
              className="pet-select"
              value={current.layer}
              onChange={(e) => patchInst(current.id, { layer: e.target.value as PetLayer })}
            >
              <option value="front">{LAYER_LABEL.front}</option>
              <option value="behind">{LAYER_LABEL.behind}</option>
            </select>
            <div className="pet-panel-hint">「藏到文字后」= 磨砂横条压在下半身，视觉上被内容挡住</div>
          </div>

          <div className="pet-field">
            <div className="pet-field-head"><label htmlFor="pet-memory">记忆模式</label></div>
            <select
              id="pet-memory"
              className="pet-select"
              value={current.memoryMode}
              onChange={(e) => patchInst(current.id, { memoryMode: e.target.value as MemoryMode })}
            >
              <option value="private">{MEMORY_LABEL.private}</option>
              <option value="shared">{MEMORY_LABEL.shared}</option>
              <option value="off">{MEMORY_LABEL.off}</option>
            </select>
          </div>

          <div className="pet-field">
            <div className="pet-field-head"><label htmlFor="pet-model">对话模型</label></div>
            <select
              id="pet-model"
              className="pet-select"
              value={modelValue}
              onChange={(e) => patchInst(current.id, { modelId: e.target.value })}
            >
              <option value="">跟随全局默认</option>
              {models.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
            </select>
            <div className="pet-panel-hint">选后立即对该桌宠会话生效</div>
          </div>

          <div className="pet-field">
            <div className="pet-field-head"><label htmlFor="pet-workspace">对话工作区</label></div>
            <select
              id="pet-workspace"
              className="pet-select"
              value={current.workspaceId}
              onChange={(e) => patchInst(current.id, { workspaceId: e.target.value })}
            >
              <option value="">跟随全局默认</option>
              {workspaces.map((w) => <option key={w.id} value={w.id}>{w.label}</option>)}
            </select>
            <div className="pet-panel-hint">
              {workspaces.length ? '她本次对话读写的目录（随会话上云）' : '暂无登记目录，可在文件面板添加'}
            </div>
          </div>

          <div className="pet-field">
            <div className="pet-field-head">
              <label htmlFor="pet-persona">角色卡 / 提示词</label>
              <span className="pet-field-val">{current.persona.length}/4000</span>
            </div>
            <textarea
              id="pet-persona"
              className="pet-textarea"
              value={current.persona}
              placeholder={`留空=用内置人设（${petNameOf(current.id)}）`}
              onChange={(e) => patchInst(current.id, { persona: e.target.value })}
            />
          </div>

          <label className="pet-toggle-row">
            <span className="pet-toggle-label">随机游走</span>
            <input
              type="checkbox"
              checked={current.walk}
              onChange={(e) => patchInst(current.id, { walk: e.target.checked })}
            />
            <span className="pet-switch" aria-hidden="true" />
          </label>
        </>
      )}

      {/* ---- 全局 ---- */}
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
          <button
            type="button"
            className="pet-mini-btn"
            onClick={() => patchGlobal({ foundScore: 0 })}
            disabled={cfg.foundScore === 0}
          >清零</button>
          <button
            type="button"
            className="pet-mini-btn"
            onClick={() => patchGlobal({ world: 'desk' })}
            disabled={cfg.world === 'desk'}
          >回桌面</button>
        </div>
        <div className="pet-panel-hint">
          躲猫猫入口在小人头顶 ··· 菜单；开启后她俩会缩小伪装，点中就得分。
        </div>
      </div>

      <div className="pet-field">
        <div className="pet-field-head">
          <span>已注册动作</span>
          <span className="pet-field-val">{actions.length} 个</span>
        </div>
        {actions.length ? (
          <ul className="pet-action-list">
            {actions.map((a) => (
              <li key={a.id}>
                <span className="pet-action-name">{a.name}</span>
                <span className="pet-action-tag">{a.trigger === 'auto' ? '自动' : '点击'}</span>
              </li>
            ))}
          </ul>
        ) : (
          <div className="pet-panel-hint">暂无动作（点小人打招呼）</div>
        )}
      </div>

      <button className="pet-reset-btn" type="button" onClick={resetPosition}>
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <path d="M3 12a9 9 0 1 0 2.6-6.4L3 8" />
          <path d="M3 3v5h5" />
        </svg>
        全部归位
      </button>

      <p className="pet-panel-foot">
        拖动小人换位置 · 点小人就地对话 · 头顶 ··· 可躲猫猫/进房间 · 设置自动保存
      </p>
    </div>
  );
}
