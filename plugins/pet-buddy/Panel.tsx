/**
 * PetSettingsPanel：桌宠管理面板（形象大小 / 随机游走 / 显隐 / 归位）。
 *
 * 与桌宠 overlay 共用 store.ts 的 apiRef（setup 里 setPetApi 注入），
 * 配置落 cap.kv 跨设备同步、进程内订阅即时通知桌宠重渲染。
 * 移动端适配（用户手机端为主）：滑块满宽、开关 44px 触达、单列卡片。
 * 图标用 SVG 细线（项目纪律：不用 emoji/符号字符）。
 */
import { useEffect, useState } from 'react';
import {
  DEFAULT_CONFIG, loadConfig, saveConfig, resetPosition, type PetConfig,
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

export function PetSettingsPanel() {
  const [cfg, setCfg] = useState<PetConfig>({ ...DEFAULT_CONFIG });
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    void loadConfig().then((c) => { setCfg(c); setLoaded(true); });
  }, []);

  const patch = (next: Partial<PetConfig>): void => {
    setCfg((prev) => {
      const merged = { ...prev, ...next };
      void saveConfig(merged);
      return merged;
    });
  };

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

      <label className="pet-toggle-row">
        <span className="pet-toggle-label">随机游走</span>
        <input
          type="checkbox"
          checked={cfg.walk}
          onChange={(e) => patch({ walk: e.target.checked })}
        />
        <span className="pet-switch" aria-hidden="true" />
      </label>

      <label className="pet-toggle-row">
        <span className="pet-toggle-label">显示桌宠</span>
        <input
          type="checkbox"
          checked={cfg.shown}
          onChange={(e) => patch({ shown: e.target.checked })}
        />
        <span className="pet-switch" aria-hidden="true" />
      </label>

      <button className="pet-reset-btn" type="button" onClick={resetPosition}>
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <path d="M3 12a9 9 0 1 0 2.6-6.4L3 8" />
          <path d="M3 3v5h5" />
        </svg>
        归位
      </button>

      <p className="pet-panel-foot">拖动小人换位置 · 点她打招呼 · 设置自动保存</p>
    </div>
  );
}
