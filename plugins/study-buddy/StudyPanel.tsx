/**
 * StudyPanel：陪读知识库面板（手机优先）。
 *
 * 两级视图：列表（搜索 + 分类 chips + 分页 + 统计条 + 模板欢迎区）与 详情（blocks 自由混排 + 语音 + 小测 + AI 带读 + 模板鼓励位）。
 * 主题仅两套：dark（黑夜）/ light（浅色）。模板为用户自定义（无预设），支持 {{lessonTitle}} 等变量。
 */
import { useCallback, useEffect, useRef, useState } from 'react';

const SB_THEME_KEY = 'study-buddy.theme';


/** 五套主题定义（key 对应 CSS data-sb-theme） */
const SB_THEMES = [
  { key: 'cream', label: '奶油书店', d1: '#f7f2e9', d2: '#b4691e' },
  { key: 'sakura', label: '樱花', d1: '#faf3f4', d2: '#c2506e' },
  { key: 'mint', label: '薄荷夜', d1: '#0d1412', d2: '#5fd4a5' },
  { key: 'dark', label: '黑夜', d1: '#0e1116', d2: '#4da3ff' },
  { key: 'light', label: '浅色', d1: '#f5f6f8', d2: '#2f7fe0' },
] as const;

function loadTheme(): string {
  try {
    const v = localStorage.getItem(SB_THEME_KEY);
    return SB_THEMES.some((t) => t.key === v) ? (v as string) : 'cream';
  } catch { return 'cream'; }
}

/** SVG 细线图标（过架构门禁：不用 emoji/符号字符） */
function Icon({ name }: { name: 'book' | 'sun' | 'moon' | 'left' | 'right' }) {
  const c = { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, 'aria-hidden': true } as const;
  if (name === 'book') return <svg {...c} width={15} height={15}><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v15.5H6.5A2.5 2.5 0 0 0 4 21z" /><path d="M4 18.5A2.5 2.5 0 0 1 6.5 16H20" /></svg>;
  if (name === 'sun') return <svg {...c} width={15} height={15}><circle cx={12} cy={12} r={4} /><path d="M12 2.5v2.5M12 19v2.5M2.5 12H5M19 12h2.5M5.3 5.3l1.8 1.8M16.9 16.9l1.8 1.8M18.7 5.3l-1.8 1.8M7.1 16.9l-1.8 1.8" /></svg>;
  if (name === 'moon') return <svg {...c} width={15} height={15}><path d="M20 14.5A8 8 0 1 1 9.5 4a7 7 0 0 0 10.5 10.5z" /></svg>;
  if (name === 'left') return <svg {...c} width={15} height={15}><path d="M15 4.5 7.5 12l7.5 7.5" /></svg>;
  return <svg {...c} width={15} height={15}><path d="M9 4.5 16.5 12 9 19.5" /></svg>;
}

/** 主题选择条 */
function ThemeBar({ theme, onPick }: { theme: string; onPick: (k: string) => void }) {
  return (
    <div className={"sb-themes"} role="group" aria-label="主题">
      {SB_THEMES.map((t) => (
        <button key={t.key} type="button" className={`sb-theme-dot${theme === t.key ? ' sb-theme-dot--on' : ''}`} onClick={() => onPick(t.key)} title={t.label}>
          <i style={{ ['--d1' as string]: t.d1, ['--d2' as string]: t.d2 }} />
          {t.label}
        </button>
      ))}
    </div>
  );
}

function catIcon(cat: string): string {
  const map: Record<string, string> = { '股票': '股', '编程': '码', '数学': '数', '英语': 'EN', '理财': '财' };
  return map[cat] ?? '课';
}
function fmtTime(ts: number | null | undefined): string {
  if (!ts) return '—';
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getMonth() + 1}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
/** SVG 兜底清洗（去 script 与内联事件） */
function safeSvg(svg: unknown): string {
  return String(svg ?? '').replace(/<script[\s\S]*?<\/script>/gi, '').replace(/\son\w+="[^"]*"/gi, '');
}
/** 渲染模板变量 */
function renderText(text: string | undefined, vars: Record<string, string>): string {
  return String(text ?? '').replace(/\{\{\s*(\w+)\s*\}\}/g, (_, k) => vars[k] ?? '');
}
/** 语音朗读取词：文本 block 全拼 + 标题 */
function sectionSpeech(sec: { h: string; blocks: SbBlock[] }): string {
  const body = (sec.blocks ?? []).map((b) => (b.type === 'text' || b.type === 'quote') ? b.text : ('caption' in b ? (b.caption ?? '') : '')).filter(Boolean).join('。');
  return sec.h ? `${sec.h}。${body}` : body;
}

type SbBlock =
  | { type: 'text'; text: string }
  | { type: 'quote'; text: string }
  | { type: 'image'; url: string; caption?: string }
  | { type: 'video'; url: string; caption?: string }
  | { type: 'svg'; svg: string };
interface LessonSection { h: string; blocks: SbBlock[] }
interface QuizItem { q: string; options: string[]; answerIndex: number; explain: string }
interface Lesson {
  id: string; title: string; cat: string; tags: string[];
  sections: LessonSection[]; quiz: QuizItem[]; createdAt: number; updatedAt: number;
}
interface LessonStat {
  id: string; views: number; readCount: number; quizRight: number; quizTotal: number;
  days: string[]; lastAt: number | null; done: boolean;
}
interface SbMedia { type: 'image' | 'video'; url: string }
interface SbTemplate {
  enabled: boolean;
  header: { title: string; subtitle: string; media: SbMedia | null };
  cheer: { text: string; media: SbMedia | null };
}
const EMPTY_TEMPLATE: SbTemplate = { enabled: false, header: { title: '', subtitle: '', media: null }, cheer: { text: '', media: null } };

interface LessonSummary {
  id: string; title: string; cat: string; tags: string[];
  sectionCount: number; quizCount: number;
  views: number; readCount: number; quizRight: number; quizTotal: number;
  lastAt: number | null; done: boolean; createdAt: number; updatedAt: number;
}
interface ListResp { items: LessonSummary[]; total: number; page: number; size: number; maxPage: number; streak: number; totalLessons: number; doneLessons: number }
interface StatsResp { totalLessons: number; doneLessons: number; views: number; readCount: number; quizRight: number; quizTotal: number; accuracy: number | null; streak: number; days: string[] }

export function StudyPanel() {
  const [view, setView] = useState<{ page: 'list' | 'detail'; lesson?: Lesson; stat?: LessonStat }>({ page: 'list' });
  const [list, setList] = useState<ListResp | null>(null);
  const [stats, setStats] = useState<StatsResp | null>(null);
  const [template, setTemplate] = useState<SbTemplate>(EMPTY_TEMPLATE);
  const [showTpl, setShowTpl] = useState(false);
  const [showThemes, setShowThemes] = useState(false);
  const [keyword, setKeyword] = useState('');
  const [cat, setCat] = useState('');
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(10);
  const [, setLoading] = useState(false);
  const [msg, setMsg] = useState('');
  const [cats, setCats] = useState<string[]>([]);
  // 跨课程导航：拉一次全量索引（99 门内一次够），支持同分类/全局两种切换范围
  const [index, setIndex] = useState<LessonSummary[]>([]);
  const [navScope, setNavScope] = useState<'cat' | 'all'>('cat');
  const [theme, setTheme] = useState<string>(loadTheme);
  const [copied, setCopied] = useState(false);
  const [ttsBusy, setTtsBusy] = useState(false);
  const [ttsErr, setTtsErr] = useState('');
  const [audio, setAudio] = useState<{ seg: number } | null>(null);
  const [viewSeg, setViewSeg] = useState(0);
  const [maxSeen, setMaxSeen] = useState(0);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const scrollToSectionRef = useRef<((i: number) => void) | null>(null);
  const viewRef = useRef(view);
  viewRef.current = view;
  useEffect(() => { try { localStorage.setItem(SB_THEME_KEY, theme); } catch { /* ignore */ } }, [theme]);
  const themeAttr = theme;

  const loadTemplate = useCallback(async () => {
    try {
      const r = await fetch('/api/study/template');
      if (r.ok) { const j = await r.json(); setTemplate({ ...EMPTY_TEMPLATE, ...(j ?? {}) }); }
    } catch { /* 静默：模板缺失用默认 */ }
  }, []);

  const loadList = useCallback(async (opts: { page?: number; size?: number; keyword?: string; cat?: string } = {}) => {
    setLoading(true);
    try {
      const q = new URLSearchParams();
      q.set('page', String(opts.page ?? page));
      q.set('size', String(opts.size ?? size));
      const kw = opts.keyword ?? keyword;
      const c = opts.cat ?? cat;
      if (kw.trim()) q.set('keyword', kw.trim());
      if (c) q.set('cat', c);
      const r = await fetch(`/api/study/lessons?${q.toString()}`);
      if (r.status === 401) { setMsg('请先登录'); return; }
      const j = await r.json();
      setList(j);
      const catsSet = new Set<string>();
      for (const it of j.items ?? []) if (it.cat) catsSet.add(it.cat);
      setCats((prev) => {
        const merged = new Set([...prev, ...catsSet]);
        return [...merged].sort();
      });
      // 全量索引兜底合并（索引拉取失败时这里仍能补齐分类）
      setIndex((prev) => {
        const seen = new Set(prev.map((p) => p.id));
        const merged = [...prev, ...(j.items ?? []).filter((it: LessonSummary) => !seen.has(it.id))];
        return merged;
      });
      setMsg('');
    } catch {
      setMsg('加载失败，稍后再试');
    } finally {
      setLoading(false);
    }
  }, [page, size, keyword, cat]);

  const loadStats = useCallback(async () => {
    try {
      const r = await fetch('/api/study/stats');
      if (r.ok) setStats(await r.json());
    } catch { /* ignore */ }
  }, []);

  useEffect(() => { void loadTemplate(); void loadStats(); void loadList({ page: 1 }); /* eslint-disable-line */ }, []);

  // 全量索引：分类 chips 与上一篇/下一篇都用它（当前页 cats 会导致翻页后分类消失/按钮失效）
  useEffect(() => {
    (async () => {
      try {
        const r = await fetch('/api/study/lessons?page=1&size=100');
        if (!r.ok) return;
        const j = await r.json();
        const items: LessonSummary[] = j?.items ?? [];
        setIndex(items);
        setCats([...new Set(items.map((it) => it.cat).filter(Boolean))].sort());
      } catch { /* 索引失败时退回旧行为：cats 由当前页补充 */ }
    })();
  }, []);

  const openLesson = useCallback(async (id: string) => {
    setLoading(true);
    try {
      const r = await fetch(`/api/study/lessons/${encodeURIComponent(id)}`);
      if (!r.ok) { setMsg('课程不存在或已删除'); return; }
      const j = await r.json();
      setView({ page: 'detail', lesson: j.lesson, stat: j.stat });
      setViewSeg(0); setMaxSeen(0); setAudio(null); // 切课重置段位/进度/语音
      void fetch(`/api/study/lessons/${encodeURIComponent(id)}/mark`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'view' }),
      }).then(() => loadStats()).catch(() => { /* ignore */ });
    } catch {
      setMsg('打开失败');
    } finally {
      setLoading(false);
    }
  }, [loadStats]);

  const mark = useCallback(async (action: string, extra: Record<string, unknown> = {}) => {
    const cur = viewRef.current;
    if (!cur.lesson) return;
    try {
      await fetch(`/api/study/lessons/${encodeURIComponent(cur.lesson.id)}/mark`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, ...extra }),
      });
      void loadStats();
    } catch { /* ignore */ }
  }, [loadStats]);

  const saveTemplate = useCallback(async (t: SbTemplate) => {
    try {
      const r = await fetch('/api/study/template', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(t),
      });
      const j = await r.json();
      if (!r.ok) { setMsg(j?.error ?? '模板保存失败'); return; }
      setTemplate({ ...EMPTY_TEMPLATE, ...(j.template ?? {}) });
      setMsg('');
    } catch { setMsg('模板保存失败'); }
  }, []);

  // ── 语音：voice-tts → media-push 直链 ──
  const stopAudio = useCallback(() => {
    audioRef.current?.pause();
    audioRef.current = null;
    setAudio(null);
    setTtsBusy(false);
  }, []);

  const speakSeg = useCallback(async (i: number) => {
    const cur = viewRef.current;
    const sec = cur.lesson?.sections[i];
    if (!sec) return;
    stopAudio();
    setTtsBusy(true);
    setTtsErr('');
    try {
      const text = sectionSpeech(sec);
      if (!text.trim()) { setTtsErr('该段没有可朗读的文字'); return; }
      const r1 = await fetch('/api/voice-tts/speak', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: text.slice(0, 1800), voice: 'mimo_default' }),
      });
      const j1 = await r1.json().catch(() => null);
      if (r1.status === 401) { setTtsErr('语音需要登录后使用'); return; }
      if (r1.status === 500 && j1?.code === 'NO_API_KEY') { setTtsErr('语音未配置：请在「电台」面板填入语音服务 Key'); return; }
      const outFile = j1?.outFile ?? j1?.data?.outFile;
      if (!outFile) { setTtsErr(`语音合成失败${j1?.error ? `：${String(j1.error).slice(0, 80)}` : ''}`); return; }
      const r2 = await fetch('/api/media/push', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: outFile, title: `陪读-第${i + 1}段` }),
      });
      const j2 = await r2.json().catch(() => null);
      const url = j2?.url ?? j2?.data?.url;
      if (!url) { setTtsErr(`语音文件推送失败${j2?.error ? `：${String(j2.error).slice(0, 80)}` : ''}`); return; }
      const a = new Audio(url);
      audioRef.current = a;
      setAudio({ seg: i });
      a.onended = () => { setAudio(null); audioRef.current = null; };
      a.onerror = () => { setAudio(null); audioRef.current = null; setTtsErr('音频播放失败'); };
      await a.play();
    } catch (e) {
      const m = String((e as Error)?.message ?? e);
      setTtsErr(/Failed to fetch|NetworkError|Load failed/i.test(m) ? '语音服务不可用（voice-tts 插件未运行或网络异常）' : '语音服务暂不可用');
    } finally {
      setTtsBusy(false);
    }
  }, [stopAudio]);

  const copyPrompt = useCallback(async () => {
    const cur = viewRef.current;
    if (!cur.lesson) return;
    const idx = audio?.seg ?? 0;
    const sec = cur.lesson.sections[idx];
    const text = [
      `请带我学习《${cur.lesson.title}》第 ${idx + 1} 段${sec?.h ? `「${sec.h}」` : ''}。`,
      '要求：1) 先用 2-3 句话讲清楚这段核心；2) 结合段落里的图表/图片解释；3) 出 1 道小题考我；4) 我答对后再进入下一段。',
    ].join('\n');
    try { await navigator.clipboard.writeText(text); setCopied(true); setTimeout(() => setCopied(false), 1600); } catch { /* ignore */ }
  }, [audio]);

  // ── 跨课程导航：同分类/全局 两种范围，按 index 顺序取前后一篇 ──
  // 注意：此处只用 state（view），不读 viewRef（ref 在渲染期读取不触发更新，且在列表分支早退后
  // 详情分支才用得到；全部基于 state 计算保证钩子顺序稳定，避免切详情时组件崩溃）。
  const curLesson = view.lesson;
  const navPool = navScope === 'cat' && curLesson?.cat
    ? index.filter((it) => it.cat === curLesson.cat)
    : index;
  const navIdx = curLesson ? navPool.findIndex((it) => it.id === curLesson.id) : -1;
  const prevLesson = navIdx > 0 ? navPool[navIdx - 1] : null;
  const nextLesson = navIdx >= 0 && navIdx < navPool.length - 1 ? navPool[navIdx + 1] : null;
  const goLesson = useCallback(async (id: string) => {
    stopAudio();
    await openLesson(id);
    // 切课后回到顶部（吸顶栏不遮挡）
    requestAnimationFrame(() => {
      const root = document.querySelector('.sb-root');
      if (root) root.scrollTo({ top: 0, behavior: 'auto' });
    });
  }, [openLesson, stopAudio]);

  // 桌面键盘：←/→ 切段落，[ ] 切课程
  useEffect(() => {
    if (view.page !== 'detail') return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT')) return;
      const l = viewRef.current.lesson;
      if (!l) return;
      const seg = audio?.seg ?? 0;
      if (e.key === 'ArrowLeft' && seg > 0) { e.preventDefault(); scrollToSectionRef.current?.(seg - 1); }
      else if (e.key === 'ArrowRight' && seg < l.sections.length - 1) { e.preventDefault(); scrollToSectionRef.current?.(seg + 1); }
      else if (e.key === '[') { const p = navPool[navIdx - 1]; if (p) void goLesson(p.id); }
      else if (e.key === ']') { const n = navPool[navIdx + 1]; if (n) void goLesson(n.id); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [view.page, audio?.seg, navIdx, navPool, goLesson]);

  // ── 渲染：列表 ──
  if (view.page === 'list') {
    const tpl = template.enabled ? template : null;
    return (
      <div className="sb-root" data-sb-theme={themeAttr}>
        <div className="sb-topbar">
          <div className="sb-topbar__t"><Icon name="book" /> 陪读知识库</div>
          <div className="sb-topbar__acts">
            <button type="button" className="sb-iconbtn" title="自定义模板" onClick={() => setShowTpl((v) => !v)}>模板</button>
            <button
              type="button"
              className="sb-iconbtn"
              title="主题"
              onClick={() => setShowThemes((v) => !v)}
            >
              <Icon name={theme === 'dark' || theme === 'mint' ? 'sun' : 'moon'} />
            </button>
          </div>
        </div>

        {showThemes ? <ThemeBar theme={theme} onPick={(k) => { setTheme(k); }} /> : null}

        {showTpl ? (
          <TemplateEditor template={template} onSave={(t) => void saveTemplate(t)} onClose={() => setShowTpl(false)} />
        ) : null}

        {tpl && (tpl.header.title || tpl.header.subtitle || tpl.header.media) ? (
          <div className="sb-welcome">
            {tpl.header.media ? (
              tpl.header.media.type === 'video'
                ? <video className="sb-welcome__media" src={tpl.header.media.url} controls playsInline />
                : <img className="sb-welcome__media" src={tpl.header.media.url} alt="" />
            ) : null}
            {tpl.header.title ? <div className="sb-welcome__t">{renderText(tpl.header.title, { course: '陪读知识库' })}</div> : null}
            {tpl.header.subtitle ? <div className="sb-welcome__s">{renderText(tpl.header.subtitle, { course: '陪读知识库' })}</div> : null}
          </div>
        ) : null}

        <div className="sb-search">
          <input
            className="sb-search__input"
            placeholder="搜索课程：标题 / 分类 / 正文"
            value={keyword}
            onChange={(e) => { setKeyword(e.target.value); }}
            onKeyDown={(e) => { if (e.key === 'Enter') { setPage(1); void loadList({ page: 1 }); } }}
          />
          <button type="button" className="sb-btn sb-btn--primary" onClick={() => { setPage(1); void loadList({ page: 1 }); }}>搜索</button>
        </div>

        <div className="sb-chips">
          <button type="button" className={`sb-chip${cat === '' ? ' sb-chip--on' : ''}`} onClick={() => { setCat(''); setPage(1); void loadList({ cat: '', page: 1 }); }}>全部</button>
          {cats.map((c) => (
            <button key={c} type="button" className={`sb-chip${cat === c ? ' sb-chip--on' : ''}`} onClick={() => { setCat(c); setPage(1); void loadList({ cat: c, page: 1 }); }}>
              {catIcon(c)} {c}
            </button>
          ))}
        </div>

        <div className="sb-statbar">
          <div className="sb-statbar__cell"><div className="sb-statbar__v">{stats?.totalLessons ?? list?.totalLessons ?? 0}</div><div className="sb-statbar__k">课程</div></div>
          <div className="sb-statbar__cell"><div className="sb-statbar__v">{stats?.doneLessons ?? list?.doneLessons ?? 0}</div><div className="sb-statbar__k">已学完</div></div>
          <div className="sb-statbar__cell"><div className="sb-statbar__v">{stats?.streak ?? list?.streak ?? 0}</div><div className="sb-statbar__k">连续天数</div></div>
          <div className="sb-statbar__cell"><div className="sb-statbar__v">{stats?.accuracy != null ? `${stats.accuracy}%` : '—'}</div><div className="sb-statbar__k">正确率</div></div>
        </div>

        {msg ? <div className="sb-msg">{msg}</div> : null}

        <div className="sb-list">
          {(list?.items ?? []).map((it) => (
            <button key={it.id} type="button" className="sb-card" onClick={() => void openLesson(it.id)}>
              <div className="sb-card__icon">{catIcon(it.cat)}</div>
              <div className="sb-card__main">
                <div className="sb-card__t">{it.title}</div>
                <div className="sb-card__meta">
                  <span className="sb-card__cat">{it.cat}</span>
                  <span>{it.sectionCount} 段</span>
                  {it.quizCount > 0 ? <span>· {it.quizCount} 题</span> : null}
                  <span>· 浏览 {it.views}</span>
                  <span>· 读完 {it.readCount}</span>
                </div>
              </div>
              <div className={`sb-card__state${it.done ? ' sb-card__state--done' : ''}`}>{it.done ? '已学完' : '未读完'}</div>
            </button>
          ))}
          {list && list.items.length === 0 ? <div className="sb-empty">没有找到课程。让我给你存一节？说「帮我存一节xx课」就行～</div> : null}
        </div>

        {list && list.maxPage > 1 ? (
          <div className="sb-pager">
            <button type="button" className="sb-btn" disabled={page <= 1} onClick={() => { const p = page - 1; setPage(p); void loadList({ page: p }); }}><Icon name="left" /> 上一页</button>
            <span className="sb-pager__info">{page} / {list.maxPage}（共 {list.total} 课）</span>
            <button type="button" className="sb-btn" disabled={page >= list.maxPage} onClick={() => { const p = page + 1; setPage(p); void loadList({ page: p }); }}>下一页 <Icon name="right" /></button>
          </div>
        ) : null}

        <div className="sb-sizer">
          每页
          {[10, 20, 50].map((n) => (
            <button key={n} type="button" className={`sb-chip${size === n ? ' sb-chip--on' : ''}`} onClick={() => { setSize(n); setPage(1); void loadList({ size: n, page: 1 }); }}>{n}</button>
          ))}
          条
        </div>
      </div>
    );
  }

  // ── 渲染：详情 ──
  const lesson = view.lesson!;
  const cur = audio?.seg ?? viewSeg;
  /** 目录导航：滚动到对应段（找到最近的可滚动祖先容器） */
  const scrollToSection = (i: number) => {
    setViewSeg(i); // 目录/段导航点击即视为「当前段」（不依赖语音状态）
    scrollToSectionRef.current = _scrollToSection;
    _scrollToSection(i);
  };
  const _scrollToSection = (i: number) => {
    const el = document.getElementById(`sb-sec-${i}`);
    if (!el) return;
    const scroller = el.closest('.shell-panel') ?? el.closest('.sb-root') ?? el.parentElement;
    if (scroller) scroller.scrollTo({ top: scroller.scrollTop + el.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 96, behavior: 'smooth' });
    else el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };
  const sec = lesson.sections[cur];
  const tpl = template.enabled ? template : null;
  // 阅读进度：以“已出现过的最大段号”计，避免回看上一段时进度倒退（state 版，钩子顺序稳定）
  const seen = Math.max(maxSeen, cur);
  const progress = lesson.sections.length > 1 ? Math.round(((seen + 1) / lesson.sections.length) * 100) : 100;
  const cheerText = tpl?.cheer.text
    ? renderText(tpl.cheer.text, { lessonTitle: lesson.title, sectionTitle: sec?.h ?? '', course: '陪读知识库' })
    : '';
  return (
    <div className="sb-root" data-sb-theme={themeAttr}>
      {/* 吸顶区两行：行1 返回+标题+主题；行2 段导航（上一段/下一段/随机+下拉占满）。
          拆两行避免一行塞太挤导致「随机」竖排、下拉文字截断（2026-12-08 小陈反馈截图病灶） */}
      <div className="sb-topbar--sticky">
        <div className="sb-topbar">
          <button type="button" className="sb-iconbtn sb-backbtn" title="返回列表" onClick={() => { stopAudio(); setView({ page: 'list' }); void loadList({}); }}><Icon name="left" /></button>
          <div className="sb-topbar__t sb-topbar__t--ellipsis">{lesson.title}</div>
          <button
            type="button"
            className="sb-iconbtn"
            title="主题"
            onClick={() => setShowThemes((v) => !v)}
          >
            <Icon name={theme === 'dark' || theme === 'mint' ? 'sun' : 'moon'} />
          </button>
        </div>
        <div className="sb-segnav">
          <button type="button" className="sb-iconbtn sb-iconbtn--nav" title="上一段" disabled={cur === 0} onClick={() => scrollToSection(cur - 1)}>上一段</button>
          <button type="button" className="sb-iconbtn sb-iconbtn--nav" title="随机一段" onClick={() => scrollToSection(Math.floor(Math.random() * lesson.sections.length))}>随机</button>
          <button type="button" className="sb-iconbtn sb-iconbtn--nav" title="下一段" disabled={cur >= lesson.sections.length - 1} onClick={() => scrollToSection(cur + 1)}>下一段</button>
          <select
            className="sb-segselect"
            title="跳到指定段"
            value={String(cur)}
            onChange={(e) => scrollToSection(Number(e.target.value))}
          >
            {lesson.sections.map((s, i) => (
              <option key={i} value={i}>{i + 1} · {(s.h || `第 ${i + 1} 段`).slice(0, 14)}</option>
            ))}
          </select>
        </div>
      </div>

      <div className="sb-detailmeta">
        <span className="sb-card__cat">{lesson.cat}</span>
        <span>浏览 {view.stat?.views ?? 0}</span>
        <span>读完 {view.stat?.readCount ?? 0}</span>
        <span>上次 {fmtTime(view.stat?.lastAt)}</span>
        {view.stat?.done ? <span className="sb-detailmeta__done">已学完</span> : null}
      </div>

      {/* 阅读进度条：吸顶栏下方细线，随已读最大段推进 */}
      <div className="sb-progress" role="progressbar" aria-valuenow={progress} aria-valuemin={0} aria-valuemax={100}>
        <div className="sb-progress__bar" style={{ width: `${progress}%` }} />
        <span className="sb-progress__txt">{progress}% · 第 {cur + 1}/{lesson.sections.length} 段</span>
      </div>
      {/* 推进 maxSeen（渲染期 setState 需谨慎：仅当确实增大时触发一次） */}
      <MaxSeenSync seen={seen} onSeen={(v) => setMaxSeen(v)} />

      {tpl?.cheer && (cheerText || tpl.cheer.media) ? (
        <div className="sb-cheer">
          {tpl.cheer.media ? (
            tpl.cheer.media.type === 'video'
              ? <video className="sb-cheer__media" src={tpl.cheer.media.url} controls playsInline />
              : <img className="sb-cheer__media" src={tpl.cheer.media.url} alt="" />
          ) : null}
          {cheerText ? <div className="sb-cheer__t">{cheerText}</div> : null}
        </div>
      ) : null}

      {/* 目录导航：段落多时（>4）显示，点击滚动定位 */}
      {lesson.sections.length > 4 ? (
        <div className="sb-toc" data-testid="sb-toc">
          <div className="sb-toc__head">目录 · {lesson.sections.length} 段</div>
          <div className="sb-toc__list">
            {lesson.sections.map((s, i) => (
              <button key={i} type="button" className={`sb-toc__item${i === cur ? ' sb-toc__item--on' : ''}`} onClick={() => scrollToSection(i)}>
                <span className="sb-toc__num">{i + 1}</span>
                <span className="sb-toc__txt">{s.h || `第 ${i + 1} 段`}</span>
                {audio?.seg === i ? <span className="sb-toc__check">播放中</span> : null}
              </button>
            ))}
          </div>
        </div>
      ) : null}

      <div className="sb-sections">
        {lesson.sections.map((s, i) => (
          <div key={i} id={`sb-sec-${i}`} className={`sb-section${i === cur ? ' sb-section--on' : ''}${audio?.seg === i ? ' sb-section--speaking' : ''}`}>
            <div className="sb-section__head">
              <span className="sb-section__idx">{i + 1}</span>
              {s.h ? <span className="sb-section__h">{s.h}</span> : <span className="sb-section__h sb-section__h--dim">第 {i + 1} 段</span>}
              <button type="button" className={`sb-btn sb-btn--small sb-speak${audio?.seg === i ? ' sb-speak--on' : ''}`} disabled={ttsBusy} onClick={() => (audio?.seg === i ? stopAudio() : void speakSeg(i))}>
                {audio?.seg === i ? '停止朗读' : '朗读'}
              </button>
            </div>
            {(s.blocks ?? []).map((b, bi) => {
              if (b.type === 'text') return <p key={bi} className="sb-section__b">{b.text}</p>;
              if (b.type === 'quote') return <blockquote key={bi} className="sb-section__quote">{b.text}</blockquote>;
              if (b.type === 'svg') return <div key={bi} className="sb-section__svg" dangerouslySetInnerHTML={{ __html: safeSvg(b.svg) }} />;
              if (b.type === 'image') {
                return (
                  <figure key={bi} className="sb-section__media">
                    <img src={b.url} alt={b.caption ?? ''} loading="lazy" />
                    {b.caption ? <figcaption>{b.caption}</figcaption> : null}
                  </figure>
                );
              }
              return (
                <figure key={bi} className="sb-section__media">
                  <video src={b.url} controls playsInline preload="metadata" />
                  {b.caption ? <figcaption>{b.caption}</figcaption> : null}
                </figure>
              );
            })}
          </div>
        ))}
      </div>

      <div className="sb-audiobar">
        <button type="button" className="sb-btn" disabled={ttsBusy || !lesson.sections.length} onClick={() => void speakSeg(0)}>从头播放</button>
        <button type="button" className="sb-btn" disabled={!audio || audio.seg <= 0} onClick={() => { if (audio) void speakSeg(audio.seg - 1); }}>上一段</button>
        <button type="button" className="sb-btn" disabled={!audio || audio.seg >= lesson.sections.length - 1} onClick={() => { if (audio) void speakSeg(audio.seg + 1); }}>下一段</button>
        <button type="button" className="sb-btn" onClick={stopAudio}>停止</button>
      </div>
      {ttsErr ? <div className="sb-msg">{ttsErr}</div> : null}

      <QuizBox quiz={lesson.quiz ?? []} onSubmitted={() => void mark('quiz', {})} onMarkRead={() => void mark('read')} />

      <div className="sb-aid">
        <div className="sb-aid__title">让 AI 带我学当前段</div>
        <textarea className="sb-aid__ta" readOnly value={`请带我学习《${lesson.title}》第 ${cur + 1} 段${sec?.h ? `「${sec.h}」` : ''}。先讲核心，再结合图表解释，出 1 道小题考我，答对再继续。`} rows={3} onFocus={(e) => e.target.select()} />
        <div className="sb-aid__row">
          <button type="button" className="sb-btn sb-btn--primary" onClick={() => void copyPrompt()}>{copied ? '已复制，去对话框粘贴' : '复制提示词给 AI'}</button>
          <button
            type="button"
            className={`sb-btn${view.stat?.done ? ' sb-btn--done' : ''}`}
            disabled={!!view.stat?.done}
            title={view.stat?.done ? '本课已标记学完' : '记录为已学完'}
            onClick={() => { void mark('read'); void mark('done', { done: true }); }}
          >{view.stat?.done ? '已学完 ✓' : '标记本课已学完'}</button>
          <button type="button" className="sb-btn" onClick={() => void mark('read')}>记录读完一次</button>
        </div>
      </div>

      {/* 跨课程导航：上一篇/下一篇（默认同分类，可切全局） */}
      <div className="sb-nav2" data-testid="sb-nav2">
        <div className="sb-nav2__head">
          <span className="sb-nav2__title">继续阅读</span>
          <div className="sb-nav2__scope" role="group" aria-label="导航范围">
            <button type="button" className={`sb-chip${navScope === 'cat' ? ' sb-chip--on' : ''}`} onClick={() => setNavScope('cat')}>同分类</button>
            <button type="button" className={`sb-chip${navScope === 'all' ? ' sb-chip--on' : ''}`} onClick={() => setNavScope('all')}>全局</button>
          </div>
        </div>
        <div className="sb-nav2__row">
          <button
            type="button"
            className="sb-nav2__btn"
            disabled={!prevLesson}
            title={prevLesson ? prevLesson.title : '已是第一篇'}
            onClick={() => { if (prevLesson) void goLesson(prevLesson.id); }}
          >
            <Icon name="left" />
            <span className="sb-nav2__txt">
              <span className="sb-nav2__k">上一篇</span>
              <span className="sb-nav2__t">{prevLesson ? prevLesson.title : '已是第一篇'}</span>
            </span>
          </button>
          <button
            type="button"
            className="sb-nav2__btn sb-nav2__btn--next"
            disabled={!nextLesson}
            title={nextLesson ? nextLesson.title : '已是最后一篇'}
            onClick={() => { if (nextLesson) void goLesson(nextLesson.id); }}
          >
            <span className="sb-nav2__txt">
              <span className="sb-nav2__k">下一篇</span>
              <span className="sb-nav2__t">{nextLesson ? nextLesson.title : '已是最后一篇'}</span>
            </span>
            <Icon name="right" />
          </button>
        </div>
      </div>
    </div>
  );
}

/** maxSeen 同步小组件：把“已读最大段”收敛进 state（避免渲染期直接 setState） */
function MaxSeenSync({ seen, onSeen }: { seen: number; onSeen: (v: number) => void }) {
  useEffect(() => { onSeen(seen); }, [seen, onSeen]);
  return null;
}

/** 小测盒子：选择 → 交卷判分 → 记录 */function QuizBox({ quiz, onSubmitted, onMarkRead }: { quiz: QuizItem[]; onSubmitted: () => void; onMarkRead: () => void }) {
  const [answers, setAnswers] = useState<Record<number, number>>({});
  const [done, setDone] = useState(false);
  useEffect(() => { setAnswers({}); setDone(false); }, [quiz]);
  if (!quiz.length) return null;
  const submit = () => {
    setDone(true);
    onSubmitted();
    onMarkRead();
  };
  return (
    <div className="sb-quiz">
      <h3 className="sb-quiz__title">过关小测</h3>
      {quiz.map((q, qi) => (
        <div key={qi} className="sb-quiz__item">
          <div className="sb-quiz__q">{qi + 1}. {q.q}</div>
          <div className="sb-quiz__opts">
            {(q.options ?? []).map((opt, oi) => {
              const picked = answers[qi] === oi;
              const isRight = done && oi === q.answerIndex;
              const isWrongPick = done && picked && oi !== q.answerIndex;
              return (
                <button
                  key={oi}
                  type="button"
                  className={`sb-quiz__opt${picked ? ' sb-quiz__opt--picked' : ''}${isRight ? ' sb-quiz__opt--right' : ''}${isWrongPick ? ' sb-quiz__opt--wrong' : ''}`}
                  onClick={() => { if (!done) setAnswers((a) => ({ ...a, [qi]: oi })); }}
                >
                  {String.fromCharCode(65 + oi)}. {opt}
                </button>
              );
            })}
          </div>
          {done && answers[qi] != null ? <div className="sb-quiz__explain">{q.explain || (q.answerIndex === answers[qi] ? '回答正确！' : '再想想～')}</div> : null}
        </div>
      ))}
      {!done ? (
        <button type="button" className="sb-btn sb-btn--primary" disabled={Object.keys(answers).length < quiz.length} onClick={submit}>交卷</button>
      ) : <div className="sb-quiz__done">已交卷，正确率已记入统计</div>}
    </div>
  );
}

/** 用户自定义模板编辑器：欢迎区 + 鼓励位，支持图片/视频与变量；无预设 */
function TemplateEditor({ template, onSave, onClose }: { template: SbTemplate; onSave: (t: SbTemplate) => void; onClose: () => void }) {
  const [draft, setDraft] = useState<SbTemplate>(template);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const fileTarget = useRef<'header' | 'cheer'>('header');
  const [err, setErr] = useState('');

  const setHeader = (patch: Partial<SbTemplate['header']>) => setDraft((d) => ({ ...d, header: { ...d.header, ...patch } }));
  const setCheer = (patch: Partial<SbTemplate['cheer']>) => setDraft((d) => ({ ...d, cheer: { ...d.cheer, ...patch } }));

  const pickFile = (target: 'header' | 'cheer') => {
    fileTarget.current = target;
    fileRef.current?.click();
  };
  const onFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    if (!f) return;
    if (f.size > 150 * 1024) { setErr('图片请压缩到 150KB 内（模板整体上限 200KB）'); return; }
    const reader = new FileReader();
    reader.onload = () => {
      const url = String(reader.result ?? '');
      const media = { type: 'image' as const, url };
      if (fileTarget.current === 'header') setHeader({ media });
      else setCheer({ media });
      setErr('');
    };
    reader.readAsDataURL(f);
    e.target.value = '';
  };

  return (
    <div className="sb-tpl">
      <div className="sb-tpl__head">
        <span>自定义模板</span>
        <label className="sb-tpl__switch">
          <input type="checkbox" checked={draft.enabled} onChange={(e) => setDraft((d) => ({ ...d, enabled: e.target.checked }))} />
          启用
        </label>
      </div>
      <div className="sb-tpl__grid">
        <div className="sb-tpl__col">
          <div className="sb-tpl__label">欢迎区（列表顶部）</div>
          <input className="sb-tpl__input" placeholder="标题，可空" value={draft.header.title} onChange={(e) => setHeader({ title: e.target.value })} />
          <input className="sb-tpl__input" placeholder="副标题，可空" value={draft.header.subtitle} onChange={(e) => setHeader({ subtitle: e.target.value })} />
          <MediaPick label="欢迎图/视频" media={draft.header.media} onPick={() => pickFile('header')} onUrl={(u) => setHeader({ media: u ? { type: 'image', url: u } : null })} onClear={() => setHeader({ media: null })} />
        </div>
        <div className="sb-tpl__col">
          <div className="sb-tpl__label">鼓励位（详情页）</div>
          <textarea className="sb-tpl__input" rows={3} placeholder="鼓励文案，支持 {{lessonTitle}} {{sectionTitle}} {{course}}" value={draft.cheer.text} onChange={(e) => setCheer({ text: e.target.value })} />
          <MediaPick label="鼓励图/视频" media={draft.cheer.media} onPick={() => pickFile('cheer')} onUrl={(u) => setCheer({ media: u ? { type: 'image', url: u } : null })} onClear={() => setCheer({ media: null })} />
        </div>
      </div>
      {err ? <div className="sb-msg">{err}</div> : null}
      <div className="sb-tpl__acts">
        <button type="button" className="sb-btn sb-btn--primary" onClick={() => { onSave(draft); onClose(); }}>保存模板</button>
        <button type="button" className="sb-btn" onClick={onClose}>取消</button>
      </div>
      <input ref={fileRef} type="file" accept="image/*" style={{ display: 'none' }} onChange={onFile} />
    </div>
  );
}

function MediaPick({ label, media, onPick, onUrl, onClear }: { label: string; media: SbMedia | null; onPick: () => void; onUrl: (u: string) => void; onClear: () => void }) {
  const [urlDraft, setUrlDraft] = useState('');
  return (
    <div className="sb-tpl__media">
      <div className="sb-tpl__media-row">
        <span className="sb-tpl__label2">{label}</span>
        <button type="button" className="sb-btn sb-btn--small" onClick={onPick}>传图片</button>
        {media ? <button type="button" className="sb-btn sb-btn--small" onClick={onClear}>移除</button> : null}
      </div>
      {media ? (
        <div className="sb-tpl__preview">
          {media.type === 'video' ? <video src={media.url} /> : <img src={media.url} alt="" />}
        </div>
      ) : (
        <div className="sb-tpl__media-row">
          <input className="sb-tpl__input" placeholder="或填图片/视频 URL" value={urlDraft} onChange={(e) => setUrlDraft(e.target.value)} />
          <button type="button" className="sb-btn sb-btn--small" onClick={() => { if (urlDraft.trim()) { onUrl(urlDraft.trim()); setUrlDraft(''); } }}>设置</button>
        </div>
      )}
    </div>
  );
}

export default StudyPanel;
