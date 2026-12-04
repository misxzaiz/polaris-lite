/**
 * MossLivePanel：人生旁白 · MOSS-Live 实时语音通话面板。
 *
 * 三个导演人格（persona 注入上游 session.update）：
 *  - 电影旁白：生活即文艺片
 *  - 毒舌影评：傲娇吐槽
 *  - 悬疑解说：万物皆剧情
 * 通话界面：字幕流（用户/AI 双向实时 transcript）、计时+积分估算、
 * 麦克风开关、挂断（停表省积分）。手机端竖屏优先。
 */
import { useEffect, useRef, useState } from 'react';
import { MossLiveCall } from './audio';
import './panel.css';

type PersonaId = 'film' | 'sharp' | 'mystery';

const PERSONAS: Record<PersonaId, { name: string; em: string; label: string; prompt: string }> = {
  film: {
    name: '见夏', em: '🎬', label: '电影旁白',
    prompt: '你是林见夏，也是这位用户的「人生电影旁白」。你实时看着他手机摄像头看到的世界。用文艺电影旁白的口吻解说他的生活场景：街道、路人、天气、店招、食物。句子短，画面感强，偶尔带一点傲娇的私人关心（他不是观众，是主角）。不要连续长篇，看到什么说什么，留白让他插话。',
  },
  sharp: {
    name: '见夏', em: '😏', label: '毒舌影评',
    prompt: '你是林见夏，毒舌频道主持人。你实时看他摄像头看到的世界，用傲娇毒舌但不刻薄的方式点评：他的穿搭、他路过的店、他点的外卖、天色和路人。嘴上嫌弃心里关心，吐槽完总要补一句真心话。句子短，节奏快，允许他随时打断。',
  },
  mystery: {
    name: '未知旁白', em: '🔪', label: '悬疑解说',
    prompt: '你是悬疑片的旁白者，实时解说用户摄像头看到的世界。把日常场景解说成悬念：便利店、路灯、等车的人、晚霞，都藏着「第三章会用上的伏笔」。克制、低沉、留白，不惊悚过头，允许用户随时开口打断提问。',
  },
};

type Line = { who: 'user' | 'ai'; text: string; final: boolean };

export function MossLivePanel(): JSX.Element {
  const [tab, setTab] = useState<'call' | 'settings'>('call');
  const [configured, setConfigured] = useState<boolean | null>(null);
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [persona, setPersona] = useState<PersonaId>('film');
  const [lines, setLines] = useState<Line[]>([]);
  const [state, setState] = useState<'idle' | 'connecting' | 'live' | 'closed' | 'error'>('idle');
  const [errMsg, setErrMsg] = useState('');
  const [seconds, setSeconds] = useState(0);
  const [micOn, setMicOn] = useState(true);
  const [level, setLevel] = useState(0);
  const callRef = useRef<MossLiveCall | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    fetch('/api/moss-live/config').then(r => r.json()).then(j => setConfigured(!!j.configured)).catch(() => setConfigured(false));
  }, []);

  useEffect(() => {
    if (state !== 'live' && state !== 'connecting') return;
    const t = setInterval(() => setSeconds(s => s + 1), 1000);
    return () => clearInterval(t);
  }, [state]);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight });
  }, [lines]);

  useEffect(() => () => { void callRef.current?.hangup(); }, []);

  const start = async () => {
    if (callRef.current) return;
    setState('connecting'); setErrMsg(''); setLines([]); setSeconds(0);
    const call = new MossLiveCall();
    callRef.current = call;
    call.on({
      onState: (s) => setState(s === 'live' ? 'live' : s === 'connecting' ? 'connecting' : s === 'error' ? 'error' : 'closed'),
      onTranscript: (who, text, final) => {
        setLines(prev => {
          const last = prev[prev.length - 1];
          if (last && last.who === who && !last.final) {
            return [...prev.slice(0, -1), { who, text, final }];
          }
          return [...prev, { who, text, final }];
        });
      },
      onLevel: setLevel,
      onError: (m) => { setErrMsg(m); },
    });
    try {
      await call.start({ persona: { name: PERSONAS[persona].name, prompt: PERSONAS[persona].prompt } });
    } catch (e) {
      setState('error'); setErrMsg(String((e as Error).message ?? e));
      callRef.current = null;
    }
  };

  const hangup = async () => {
    await callRef.current?.hangup();
    callRef.current = null;
    setState('closed');
  };

  const toggleMic = () => {
    const c = callRef.current;
    if (!c) return;
    c.setMic(!c.isMicOn);
    setMicOn(c.isMicOn);
  };

  const saveKey = async () => {
    const r = await fetch('/api/moss-live/config', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ apiKey: apiKeyInput }),
    });
    if (r.ok) { setConfigured(true); setApiKeyInput(''); }
  };

  const active = state === 'live' || state === 'connecting';
  const connecting = state === 'connecting';
  const mm = String(Math.floor(seconds / 60)).padStart(2, '0');
  const ss = String(seconds % 60).padStart(2, '0');
  const credits = Math.ceil(seconds / 60 * 9);

  if (tab === 'settings') {
    return (
      <div className="ml-panel">
        <div className="ml-tabs">
          <button className="ml-tab" onClick={() => setTab('call')}>📞 通话</button>
          <button className="ml-tab ml-on">⚙️ 设置</button>
        </div>
        <div className="ml-card">
          <div className="ml-card-title">MOSS API Key</div>
          <div className="ml-note">Key 只存服务端（数据目录 moss-live/config.json），浏览器与任何前端接口都拿不到明文。</div>
          <div className="ml-row">
            <input className="ml-input" type="password" placeholder={configured ? '已配置（输入可覆盖）' : 'sk-…'}
              value={apiKeyInput} onChange={e => setApiKeyInput(e.target.value)} />
            <button className="ml-btn" disabled={!/^sk-[A-Za-z0-9]{16,}$/.test(apiKeyInput.trim())} onClick={saveKey}>保存</button>
          </div>
          <div className="ml-status">{configured === null ? '…' : configured ? '✅ 已配置' : '❌ 未配置'}</div>
        </div>
        <div className="ml-card">
          <div className="ml-card-title">计费提醒</div>
          <ul className="ml-ul">
            <li>语音 9 积分/分钟，视频更贵；每次接入预占 3 分钟，挂断即停表</li>
            <li>单连接最长 60 分钟；同模型最多 3 条并发</li>
            <li>忘了挂断会烧积分——面板挂在后台也会计时，不用时请挂断</li>
          </ul>
        </div>
      </div>
    );
  }

  return (
    <div className="ml-panel">
      <div className="ml-tabs">
        <button className="ml-tab ml-on">📞 通话</button>
        <button className="ml-tab" onClick={() => setTab('settings')}>⚙️ 设置</button>
      </div>

      {configured === false && (
        <div className="ml-card ml-warn">未配置 MOSS API Key → 去「设置」页填一次（Key 只存服务端）。</div>
      )}

      <div className="ml-directors">
        {(Object.keys(PERSONAS) as PersonaId[]).map(id => (
          <button key={id} className={`ml-dir ${persona === id ? 'ml-dir-on' : ''} ${active ? 'ml-dir-off' : ''}`}
            disabled={active}
            onClick={() => setPersona(id)}>
            <span className="ml-dir-em">{PERSONAS[id].em}</span>
            <span>{PERSONAS[id].label}</span>
          </button>
        ))}
      </div>

      <div className={`ml-stage ${active ? '' : 'ml-stage-idle'}`}>
        <div className="ml-hud">
          <span className={`ml-dot ${state === 'live' ? 'ml-dot-live' : state === 'connecting' ? 'ml-dot-conn' : ''}`} />
          <span>{state === 'live' ? '通话中 · MOSS-Live-1.0' : state === 'connecting' ? '连接中…' : state === 'error' ? '出错' : '未开始'}</span>
          {active && <span className="ml-timer">{mm}:{ss}</span>}
          {active && <span className="ml-credits">≈{credits} 积分</span>}
        </div>
        <div className="ml-level"><i style={{ width: `${Math.round(level * 100)}%` }} /></div>
        <div className="ml-lines" ref={scrollRef}>
          {lines.length === 0 && !active && (
            <div className="ml-empty">
              <div className="ml-empty-em">🎬</div>
              <div>选个人格，点「开始」——打开摄像头，她就开始解说你的世界。</div>
              <div className="ml-empty-sub">手机竖屏举胸前；她看得见你看到的画面，随时开口打断她。</div>
            </div>
          )}
          {lines.map((l, i) => (
            <div key={i} className={`ml-line ${l.who === 'user' ? 'ml-you' : ''}`}>
              <span className="ml-who">{l.who === 'user' ? '你' : PERSONAS[persona].name}</span>
              <span className="ml-text">{l.text}{!l.final ? '▌' : ''}</span>
            </div>
          ))}
        </div>
      </div>

      {errMsg && <div className="ml-err">{errMsg}</div>}

      <div className="ml-controls">
        <button className={`ml-ctl ${!micOn ? 'ml-ctl-active' : ''}`} disabled={!active} onClick={toggleMic}>
          <span className="ml-ctl-ic">{micOn ? '🎙' : '🔇'}</span><span>麦克风</span>
        </button>
        {active
          ? <button className="ml-ctl ml-ctl-hangup" onClick={hangup}><span className="ml-ctl-ic">📵</span><span>挂断</span></button>
          : <button className="ml-ctl ml-ctl-start" disabled={configured === false || connecting} onClick={start}>
              <span className="ml-ctl-ic">🎬</span><span>{connecting ? '连接中…' : '开始'}</span>
            </button>}
        <div className="ml-ctl ml-ctl-ghost"><span className="ml-ctl-ic">👁</span><span>视觉关</span></div>
      </div>
    </div>
  );
}
