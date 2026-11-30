/**
 * PetSettingsPanel：桌宠管理面板（形象大小 / 随机游走 / 显隐 / 对话后回应 / 动作列表 /
 * 归位 / 形象切换 / 记忆模式 / 角色卡 / 模型）。
 *
 * 与桌宠 overlay 共用 store.ts 的 apiRef（setup 里 setPetApi 注入），
 * 配置落 cap.kv 跨设备同步、进程内订阅即时通知桌宠重渲染。
 * 移动端适配（用户手机端为主）：滑块满宽、开关 44px 触达、单列卡片。
 * 图标用 SVG 细线（项目纪律：不用 emoji/符号字符）。
 */
import { useEffect, useState } from 'react';
import { fetchActions, type PetAction } from './actions';
import {
  DEFAULT_CONFIG, getPetApi, loadConfig, saveConfig, resetPosition, type PetConfig, type MemoryMode,
} from './store';
import './panel.css';

/** 细线 SVG 图标（24 viewBox，stroke 风） */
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

export function PetSettingsPanel() {
  const [cfg, setCfg] = useState<PetConfig>({ ...DEFAULT_CONFIG });
  const [loaded, setLoaded] = useState(false);
  const [actions, setActions] = useState<PetAction[]>([]);
  const [models, setModels] = useState<{ value: string; label: string }[]>([]);

  useEffect(() => {
    void loadConfig().then((c) => { setCfg(c); setLoaded(true); });
    void fetchActions(getPetApi()).then(setActions);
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
  }, []);

  const patch = (next: Partial<PetConfig>): void => {
    setCfg((prev) => {
      const merged = { ...prev, ...next };
      void saveConfig(merged);
      return merged;
    });
  };

  const [providerId, modelId] = cfg.modelId.split('|');
  const modelValue = cfg.modelId ? `${providerId}|${modelId}` : '';

  return (
    <div className="pet-panel">
      <h3 className="pet-panel-title"><PetIcon /> 桌宠设置</h3>

      {!loaded && <div className="pet-panel-hint">加载中…</div>}

      <div className="pet-field">
        <div className="pet-field-head">
          <label htmlFor="pet-size">形象大小</label>
          <span className="pet-field-val">{cfg.size} px</span>
        </div>
        <input
          id="pet-size"
          className="pet-range"
          type="range"
          min={48}
          max={200}
          step={4}
          value={cfg.size}
          onChange={(e) => patch({ size: Number(e.target.value) })}
        />
        <div className="pet-range-scale"><span>小</span><span>大</span></div>
      </div>

      <div className="pet-field">
        <div className="pet-field-head"><label htmlFor="pet-avatar">形象</label></div>
        <select
          id="pet-avatar"
          className="pet-select"
          value={cfg.petId}
          onChange={(e) => patch({ petId: e.target.value })}
        >
          <option value="jianxia">见夏（姐姐 · 傲娇）</option>
          <option value="jianwan">见晚（妹妹 · 活泼）</option>
        </select>
        <div className="pet-panel-hint">切换形象=换对应会话与角色卡（多桌宠地基）</div>
      </div>

      <div className="pet-field">
        <div className="pet-field-head"><label htmlFor="pet-memory">记忆模式</label></div>
        <select
          id="pet-memory"
          className="pet-select"
          value={cfg.memoryMode}
          onChange={(e) => patch({ memoryMode: e.target.value as MemoryMode })}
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
          onChange={(e) => patch({ modelId: e.target.value })}
        >
          <option value="">跟随全局默认</option>
          {models.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
        </select>
        <div className="pet-panel-hint">选后立即对该桌宠会话生效</div>
      </div>

      <div className="pet-field">
        <div className="pet-field-head">
          <label htmlFor="pet-persona">角色卡 / 提示词</label>
          <span className="pet-field-val">{cfg.persona.length}/4000</span>
        </div>
        <textarea
          id="pet-persona"
          className="pet-textarea"
          value={cfg.persona}
          placeholder="留空=用内置人设（见夏傲娇 / 见晚活泼）"
          onChange={(e) => patch({ persona: e.target.value })}
        />
      </div>

      <label className="pet-toggle-row">
        <span className="pet-toggle-label">随机游走</span>
        <input type="checkbox" checked={cfg.walk} onChange={(e) => patch({ walk: e.target.checked })} />
        <span className="pet-switch" aria-hidden="true" />
      </label>

      <label className="pet-toggle-row">
        <span className="pet-toggle-label">显示桌宠</span>
        <input type="checkbox" checked={cfg.shown} onChange={(e) => patch({ shown: e.target.checked })} />
        <span className="pet-switch" aria-hidden="true" />
      </label>

      <label className="pet-toggle-row">
        <span className="pet-toggle-label">对话后自动回应</span>
        <input type="checkbox" checked={cfg.autoReact} onChange={(e) => patch({ autoReact: e.target.checked })} />
        <span className="pet-switch" aria-hidden="true" />
      </label>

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
        归位
      </button>

      <p className="pet-panel-foot">拖动小人换位置 · 点头顶 ··· 就地对话 · AI 回复结束自动回应 · 设置自动保存</p>
    </div>
  );
}
