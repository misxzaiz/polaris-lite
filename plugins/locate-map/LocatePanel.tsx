/**
 * locate-map 配置面板：高德 Web key 的填写 / 清除 + 说明。
 * key 通过 POST /api/locate/config 存 kv-store（服务端持有，浏览器仅脱敏回显）。
 */
import { useEffect, useState } from 'react';

export function LocatePanel() {
  const [hasKey, setHasKey] = useState(false);
  const [masked, setMasked] = useState('');
  const [input, setInput] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);

  const load = () => {
    fetch('/api/locate/config', { credentials: 'include' })
      .then(r => r.json())
      .then(j => { setHasKey(Boolean(j?.hasKey)); setMasked(j?.maskedKey ?? ''); })
      .catch(() => setMsg('读取配置失败'));
  };
  useEffect(load, []);

  const save = () => {
    const key = input.trim();
    if (!/^[0-9a-f]{32}$/i.test(key)) { setMsg('key 格式不对：应为 32 位十六进制字符串'); return; }
    setBusy(true); setMsg('');
    fetch('/api/locate/config', {
      method: 'POST', credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key }),
    })
      .then(r => r.json())
      .then(j => {
        if (j?.ok) { setMsg('已保存'); setInput(''); load(); }
        else setMsg(j?.error ?? '保存失败');
      })
      .catch(() => setMsg('保存失败（网络）'))
      .finally(() => setBusy(false));
  };

  const clear = () => {
    setBusy(true); setMsg('');
    fetch('/api/locate/config', { method: 'DELETE', credentials: 'include' })
      .then(r => r.json())
      .then(j => { if (j?.ok) { setMsg('已清除'); load(); } else setMsg(j?.error ?? '清除失败'); })
      .catch(() => setMsg('清除失败（网络）'))
      .finally(() => setBusy(false));
  };

  return (
    <div className="lm-panel">
      <h3 className="lm-panel-title">定位地图</h3>

      <div className="lm-status">
        <span className="lm-dot" data-on={hasKey} />
        {hasKey ? `已配置（${masked}）` : '未配置 key（地图卡仅显示坐标）'}
      </div>

      <div className="lm-field">
        <input
          className="lm-input"
          value={input}
          onChange={e => setInput(e.target.value)}
          placeholder="粘贴 32 位高德 Web key"
          spellCheck={false}
        />
        <div className="lm-actions">
          <button className="lm-btn lm-primary" disabled={busy || !input.trim()} onClick={save}>保存</button>
          {hasKey && <button className="lm-btn" disabled={busy} onClick={clear}>清除</button>}
        </div>
      </div>

      {msg && <div className="lm-msg">{msg}</div>}

      <div className="lm-help">
        <p><b>怎么申请：</b>打开 <a href="https://lbs.amap.com" target="_blank" rel="noreferrer">lbs.amap.com</a> → 注册/登录 → 控制台 → 应用管理 → 创建新应用 → 添加 key，类型选「<b>Web服务</b>」。个人开发者免费额度：日配额足够个人使用。</p>
        <p><b>作用：</b>配置后，AI 说「定位」发地图卡时会渲染可交互地图（拖拽/缩放/卫星图）+ 逆地理（坐标→详细地址）。</p>
        <p><b>隐私：</b>key 只存在本机服务端（sqlite），不进对话记录、不下发浏览器明文；地图瓦片由服务端代理转发。</p>
      </div>
    </div>
  );
}
