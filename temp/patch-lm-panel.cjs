// 重放 long-memory 面板升级（总览 viewer/配置/体检/流水卡片 + 层徽标）
const fs = require('fs');
const f = 'plugins/long-memory/index.tsx';
let s = fs.readFileSync(f, 'utf8');
const CRLF = s.includes('\r\n');
const A = (t) => (CRLF ? t.replace(/\n/g, '\r\n') : t);
let n = 0;
const rep = (oldStr, newStr, tag) => {
  oldStr = A(oldStr); newStr = A(newStr);
  if (!s.includes(oldStr)) { console.error(`MISS[${tag}]`); process.exit(1); }
  if (s.split(oldStr).length > 2) { console.error(`AMBIG[${tag}]`); process.exit(1); }
  s = s.replace(oldStr, newStr);
  n++;
};

// 1. 类型扩充
rep(`interface MemorySettings {
  enabled: boolean;
  injectLimit: number;
  summaryOn: boolean;
  reflectOn: boolean;
  summarizeModel: string;
  count: number;
  pinned?: number;
  secrets?: number;
  events?: number;
  summary?: { updatedAt?: number; chars?: number } | null;
  compile?: { running?: boolean; lastError?: string };
}`,
`interface CompileHistoryEntry {
  at: number;
  trigger?: string;
  ok?: boolean;
  chars?: number;
  pending?: number;
  error?: string;
}

interface MemorySettings {
  enabled: boolean;
  injectLimit: number;
  summaryOn: boolean;
  reflectOn: boolean;
  summarizeModel: string;
  count: number;
  pinned?: number;
  secrets?: number;
  events?: number;
  summary?: { updatedAt?: number; chars?: number; basedOn?: number; text?: string } | null;
  compile?: { running?: boolean; lastError?: string; lastAt?: number; history?: CompileHistoryEntry[] };
  reflect?: { running?: boolean; lastAt?: number; lastApplied?: number; lastError?: string; lastSkip?: string };
}

/** 注入体检：每条记忆所处层（buildInjectDetailed 的 allocation 标注） */
type AllocationMap = Record<string, string>;`, 'types');

// 2. 状态扩充
rep(`  const [openId, setOpenId] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);`,
`  const [openId, setOpenId] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  // —— AI 中枢可见性补齐（P0）：压缩产物 / 配置 / 体检 / 活动流水 ——
  const [showSummary, setShowSummary] = useState(false);
  const [summaryDraft, setSummaryDraft] = useState<string | null>(null); // null=查看态，字符串=编辑态
  const [showConfig, setShowConfig] = useState(false);
  const [cfgLimit, setCfgLimit] = useState('');
  const [cfgSummaryOn, setCfgSummaryOn] = useState(true);
  const [cfgReflectOn, setCfgReflectOn] = useState(true);
  const [cfgModel, setCfgModel] = useState('');
  const [showPreview, setShowPreview] = useState(false);
  const [previewQ, setPreviewQ] = useState('');
  const [previewText, setPreviewText] = useState<string | null>(null);
  const [allocMap, setAllocMap] = useState<AllocationMap>({});
  const [showActivity, setShowActivity] = useState(false);`, 'states');

// 3. reload 扩充 + 三个动作函数
rep(`  const reload = async (): Promise<void> => {
    const [s, list] = await Promise.all([
      getJson<MemorySettings>(\`\${SRV}/settings\`),
      getJson<{ items: MemoryItem[] }>(\`\${SRV}/items\`),
    ]);
    if (s) setSettings(s);
    setItems(Array.isArray(list?.items) ? list.items : []);
    force();
  };

  useReactEffect(() => { void reload(); }, []);`,
`  const reload = async (): Promise<void> => {
    const [s, list, pv] = await Promise.all([
      getJson<MemorySettings>(\`\${SRV}/settings\`),
      getJson<{ items: MemoryItem[] }>(\`\${SRV}/items\`),
      getJson<{ allocation?: { id: string; layer: string }[] }>(\`\${SRV}/preview\`),
    ]);
    if (s) {
      setSettings(s);
      setCfgLimit(String(s.injectLimit ?? ''));
      setCfgSummaryOn(s.summaryOn !== false);
      setCfgReflectOn(s.reflectOn !== false);
      setCfgModel(String(s.summarizeModel ?? ''));
    }
    setItems(Array.isArray(list?.items) ? list.items : []);
    const map: AllocationMap = {};
    for (const a of pv?.allocation ?? []) map[a.id] = a.layer;
    setAllocMap(map);
    force();
  };

  useReactEffect(() => { void reload(); }, []);

  /** 手工编辑记忆总览（压缩产物正文；保持 basedOn 不变） */
  const saveSummary = async (): Promise<void> => {
    if (summaryDraft === null) return;
    const text = summaryDraft.trim();
    if (!text) { setNote('失败：总览正文不能为空'); return; }
    const r = await postJson<{ ok?: boolean; error?: string }>(\`\${SRV}/summary\`, { text });
    if (r?.ok) { setSummaryDraft(null); setNote('总览已保存'); await reload(); }
    else setNote(\`失败：\${r?.error ?? '保存失败'}\`);
  };

  /** 保存四个配置项（注入上限/自动编译/反思开关/汇编模型） */
  const saveConfig = async (): Promise<void> => {
    const r = await postJson<MemorySettings>(\`\${SRV}/settings\`, {
      injectLimit: Number(cfgLimit) > 0 ? Number(cfgLimit) : undefined,
      summaryOn: cfgSummaryOn,
      reflectOn: cfgReflectOn,
      summarizeModel: cfgModel.trim(),
    });
    if (r) { setNote('配置已保存（下一次注入生效）'); await reload(); }
    else setNote('失败：配置保存失败');
  };

  /** 注入体检：按样例消息看真实注入段（含 auto-recall 命中） */
  const runPreview = async (): Promise<void> => {
    const r = await getJson<{ injected?: string | null }>(\`\${SRV}/preview?q=\${encodeURIComponent(previewQ)}\`);
    setPreviewText(r?.injected ?? (r ? '（记忆关闭或无记忆，当前没有注入任何内容）' : null));
    force();
  };`, 'fns');

// 4. 四张卡片 JSX（插在 .lm-add 前）
rep(`      <div className="lm-add">
        <input
          className="lm-add-input"
          value={newText}`,
`      {/* —— 压缩产物（记忆总览）：此前只露字数，正文无处看（可见性缺口） —— */}
      <div className="lm-card">
        <button type="button" className="lm-card-head" onClick={() => setShowSummary(!showSummary)} aria-expanded={showSummary}>
          <span>记忆总览（AI 压缩产物）</span>
          <span className="lm-card-meta">
            {settings?.summary ? \`\${settings.summary.chars ?? 0} 字 · 覆盖至 \${settings.summary.basedOn ? fmtTime(settings.summary.basedOn).slice(0, 10) : '—'}\` : '未生成'}
          </span>
          <svg className={\`lm-card-caret \${showSummary ? 'open' : ''}\`} viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M9 6l6 6-6 6" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>
        </button>
        {showSummary && (
          <div className="lm-card-body">
            {summaryDraft === null ? (
              <>
                <div className="lm-doc">{settings?.summary?.text || '（还没有总览。攒批自动汇编，或点右上「汇编」立即生成。）'}</div>
                <div className="lm-card-acts">
                  <button type="button" className="lm-btn" disabled={!settings?.summary?.text} onClick={() => setSummaryDraft(settings?.summary?.text ?? '')}>编辑</button>
                  <button type="button" className="lm-btn lm-btn-ghost" disabled={compiling} onClick={() => void recompile()}>{compiling ? '汇编中…' : '重新汇编'}</button>
                </div>
              </>
            ) : (
              <>
                <textarea
                  className="lm-doc-edit"
                  value={summaryDraft}
                  rows={8}
                  maxLength={3000}
                  onChange={(e) => setSummaryDraft(e.target.value)}
                />
                <div className="lm-card-acts">
                  <button type="button" className="lm-btn" onClick={() => void saveSummary()}>保存</button>
                  <button type="button" className="lm-btn lm-btn-ghost" onClick={() => setSummaryDraft(null)}>取消</button>
                  <span className="lm-card-meta">{summaryDraft.length}/3000 字</span>
                </div>
              </>
            )}
          </div>
        )}
      </div>

      {/* —— 配置区：四个此前只有 API 没有 UI 的配置项 —— */}
      <div className="lm-card">
        <button type="button" className="lm-card-head" onClick={() => setShowConfig(!showConfig)} aria-expanded={showConfig}>
          <span>注入配置</span>
          <span className="lm-card-meta">上限 {settings?.injectLimit ?? '—'} 字 · 总览{settings?.summaryOn !== false ? '开' : '关'} · 反思{settings?.reflectOn !== false ? '开' : '关'}</span>
          <svg className={\`lm-card-caret \${showConfig ? 'open' : ''}\`} viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M9 6l6 6-6 6" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>
        </button>
        {showConfig && (
          <div className="lm-card-body">
            <label className="lm-cfg-row">
              <span>注入上限（字符，≤30000）</span>
              <input className="lm-cfg-input" type="number" min={1} max={30000} value={cfgLimit} onChange={(e) => setCfgLimit(e.target.value)} />
            </label>
            <label className="lm-cfg-row">
              <span>自动汇编总览（压缩）</span>
              <button type="button" className={\`lm-switch \${cfgSummaryOn ? 'on' : ''}\`} onClick={() => setCfgSummaryOn(!cfgSummaryOn)} aria-pressed={cfgSummaryOn}><span className="lm-switch-knob" aria-hidden="true" /></button>
            </label>
            <label className="lm-cfg-row">
              <span>会话结束反思抽取</span>
              <button type="button" className={\`lm-switch \${cfgReflectOn ? 'on' : ''}\`} onClick={() => setCfgReflectOn(!cfgReflectOn)} aria-pressed={cfgReflectOn}><span className="lm-switch-knob" aria-hidden="true" /></button>
            </label>
            <label className="lm-cfg-row">
              <span>汇编/反思用模型（留空=会话默认）</span>
              <input className="lm-cfg-input" value={cfgModel} placeholder="如 glm-5.3-flash" onChange={(e) => setCfgModel(e.target.value)} />
            </label>
            <div className="lm-card-acts">
              <button type="button" className="lm-btn" onClick={() => void saveConfig()}>保存配置</button>
            </div>
          </div>
        )}
      </div>

      {/* —— 注入体检：看这段记忆实际会以什么样子进入 system prompt —— */}
      <div className="lm-card">
        <button type="button" className="lm-card-head" onClick={() => setShowPreview(!showPreview)} aria-expanded={showPreview}>
          <span>注入体检</span>
          <span className="lm-card-meta">每条记忆标注所处层</span>
          <svg className={\`lm-card-caret \${showPreview ? 'open' : ''}\`} viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M9 6l6 6-6 6" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>
        </button>
        {showPreview && (
          <div className="lm-card-body">
            <div className="lm-add">
              <input
                className="lm-add-input"
                value={previewQ}
                placeholder="模拟用户消息（测 auto-recall 命中，可留空）"
                onChange={(e) => setPreviewQ(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') void runPreview(); }}
              />
              <button type="button" className="lm-btn" onClick={() => void runPreview()}>{previewText === null ? '体检' : '重测'}</button>
            </div>
            {previewText !== null && <div className="lm-doc lm-doc-plain">{previewText}</div>}
            <div className="lm-card-meta">条目列表里每条记忆右侧的徽标 = 当前所处注入层。</div>
          </div>
        )}
      </div>

      {/* —— 活动流水：编译历史 + 反思状态（此前全程静默） —— */}
      <div className="lm-card">
        <button type="button" className="lm-card-head" onClick={() => setShowActivity(!showActivity)} aria-expanded={showActivity}>
          <span>活动流水</span>
          <span className="lm-card-meta">
            {settings?.reflect ? (settings.reflect.lastAt ? \`上次反思 \${fmtTime(settings.reflect.lastAt)} · 抽 \${settings.reflect.lastApplied ?? 0} 条\${settings.reflect.lastSkip ? \` · \${settings.reflect.lastSkip}\` : ''}\` : '反思从未运行') : ''}
          </span>
          <svg className={\`lm-card-caret \${showActivity ? 'open' : ''}\`} viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M9 6l6 6-6 6" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>
        </button>
        {showActivity && (
          <div className="lm-card-body">
            {(settings?.compile?.history?.length ?? 0) === 0 ? (
              <div className="lm-empty">还没有编译记录（攒批自动汇编后这里会出现流水）。</div>
            ) : (
              <div className="lm-history">
                {settings!.compile!.history!.map((h, i) => (
                  <div key={\`\${h.at}-\${i}\`} className="lm-history-row">
                    <span className="lm-history-time">{fmtTime(h.at)}</span>
                    <span className="lm-history-trigger">{h.trigger ?? ''}</span>
                    <span className={\`lm-history-result \${h.ok ? 'ok' : 'err'}\`}>
                      {h.ok ? \`✓ \${h.chars ?? 0} 字\` : \`✗ \${h.error ?? '失败'}\`}
                    </span>
                  </div>
                ))}
              </div>
            )}
            {settings?.compile?.lastError && <div className="lm-note lm-note-err">上次汇编异常：{settings.compile.lastError}（注入回落原文，数据不丢）</div>}
            {settings?.reflect?.lastError && <div className="lm-note lm-note-err">上次反思异常：{settings.reflect.lastError}</div>}
          </div>
        )}
      </div>

      <div className="lm-add">
        <input
          className="lm-add-input"
          value={newText}`, 'cards');

// 5. 层徽标
rep(`              {it.pinned === true && (
                <svg className="lm-item-pin" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                  <title>置顶：用户强调的要求，永远注入</title>
                  <path d="M12 3v10m0 0l4-4m-4 4L8 9M5 17h14M12 17v4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              )}`,
`              {it.pinned === true && (
                <svg className="lm-item-pin" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                  <title>置顶：用户强调的要求，永远注入</title>
                  <path d="M12 3v10m0 0l4-4m-4 4L8 9M5 17h14M12 17v4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              )}
              {allocMap[it.id] && (
                <span className={\`lm-layer-badge \${allocMap[it.id].startsWith('未注入') ? 'off' : ''}\`} title={\`当前注入层：\${allocMap[it.id]}\`}>
                  {allocMap[it.id].replace('（预算截断）', '*')}
                </span>
              )}`, 'badge');

fs.writeFileSync(f, s);
console.log(`PATCHED: ${n} replacements`);
