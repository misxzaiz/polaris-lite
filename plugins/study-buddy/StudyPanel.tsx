/**
 * StudyPanel：陪读知识库面板（手机优先）。
 *
 * 两级视图：列表（搜索 + 分类 chips + 分页 + 统计条）↔ 详情（分段图文 + 语音 + 小测 + AI 带读）。
 * 数据走 /api/study/*（服务端 kv）；语音接 voice-tts /api/voice-tts/speak（按段合成音频播放）。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

const CAT_ICONS: Record<string, string> = { '股票': '📈', '编程': '💻', '数学': '📐', '英语': '🔤', '理财': '💰', '未分类': '📦' };

function catIcon(cat: string): string { return CAT_ICONS[cat] ?? '📚'; }
function fmtTime(ts: number | null | undefined): string {
  if (!ts) return '—';
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getMonth() + 1}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
/** 极简 SVG 转义（详情正文里 svg 来自 AI/导入，渲染前去掉危险标签兜底） */
function safeSvg(svg: unknown): string {
  return String(svg ?? '').replace(/<script[\s\S]*?<\/script>/gi, '').replace(/\son\w+="[^"]*"/gi, '');
}

interface LessonSummary {
  id: string; title: string; cat: string; tags: string[];
  sectionCount: number; quizCount: number;
  views: number; readCount: number; quizRight: number; quizTotal: number;
  lastAt: number | null; done: boolean; createdAt: number; updatedAt: number;
}
interface LessonSection { h: string; b: string; svg: string }
interface QuizItem { q: string; options: string[]; answerIndex: number; explain: string }
interface Lesson {
  id: string; title: string; cat: string; tags: string[];
  sections: LessonSection[]; quiz: QuizItem[]; createdAt: number; updatedAt: number;
}
interface LessonStat {
  id: string; views: number; readCount: number; quizRight: number; quizTotal: number;
  days: string[]; lastAt: number | null; done: boolean;
}
interface ListResp { items: LessonSummary[]; total: number; page: number; size: number; maxPage: number; streak: number; totalLessons: number; doneLessons: number }
interface StatsResp { totalLessons: number; doneLessons: number; views: number; readCount: number; quizRight: number; quizTotal: number; accuracy: number | null; streak: number; days: string[] }

export function StudyPanel() {
  const [view, setView] = useState<{ page: string; lesson?: Lesson; stat?: LessonStat }>({ page: 'list' });
  const [list, setList] = useState<ListResp | null>(null);
  const [stats, setStats] = useState<StatsResp | null>(null);
  const [keyword, setKeyword] = useState('');
  const [cat, setCat] = useState('');
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(10);
  const [loading, setLoading] = useState(false);
  const [msg, setMsg] = useState('');
  const [cats, setCats] = useState<string[]>([]);

  const loadList = useCallback(async (opts: { page?: number; size?: number; keyword?: string; cat?: string; skipCats?: boolean } = {}) => {
    const p = opts.page ?? page;
    const s = opts.size ?? size;
    const kw = opts.keyword ?? keyword;
    const c = opts.cat ?? cat;
    setLoading(true);
    try {
      const q = new URLSearchParams({ page: String(p), size: String(s) });
      if (kw.trim()) q.set('keyword', kw.trim());
      if (c) q.set('cat', c);
      const res = await fetch(`/api/study/lessons?${q}`);
      const j = await res.json() as ListResp & { error?: string };
      if (!res.ok) throw new Error(j.error ?? `HTTP ${res.status}`);
      setList(j);
      // 分类 chips 从全量摘要推（数量少时不单独请求）
      if (!opts.skipCats) {
        const all = await fetch('/api/study/lessons?size=100').then((r) => r.json()).catch(() => null) as ListResp | null;
        if (all) setCats([...new Set(all.items.map((it) => it.cat))]);
      }
    } catch (e) {
      setMsg(`加载失败：${(e as Error).message}`);
    } finally {
      setLoading(false);
    }
  }, [page, size, keyword, cat]);

  useEffect(() => { void loadList({ skipCats: cats.length > 0 }); /* eslint-disable-next-line */ }, [page, size, cat]);
  useEffect(() => { fetch('/api/study/stats').then((r) => r.json()).then((j: StatsResp) => setStats(j)).catch(() => {}); }, []);

  const search = () => { setPage(1); void loadList({ page: 1, keyword }); };
  const openLesson = async (row: LessonSummary) => {
    setLoading(true);
    try {
      const res = await fetch(`/api/study/lessons/${encodeURIComponent(row.id)}`);
      const j = await res.json() as { lesson: Lesson; stat: LessonStat; error?: string };
      if (!res.ok) throw new Error(j.error ?? `HTTP ${res.status}`);
      setView({ page: 'detail', lesson: j.lesson, stat: j.stat } as unknown as { page: string });
      void fetch(`/api/study/lessons/${encodeURIComponent(row.id)}/mark`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'view' }),
      });
    } catch (e) { setMsg(`打开失败：${(e as Error).message}`); } finally { setLoading(false); }
  };

  if (view.page === 'detail' && view.lesson) {
    return <LessonDetail data={{ lesson: view.lesson, stat: view.stat! }} onBack={() => { setView({ page: 'list' }); void loadList({ skipCats: true }); }} />;
  }

  return (
    <div className="sb-panel">
      <div className="sb-statsbar">
        <span>📚 {stats?.totalLessons ?? list?.totalLessons ?? 0} 课</span>
        <span>✅ 已学 {stats?.doneLessons ?? list?.doneLessons ?? 0}</span>
        <span>🎯 {stats?.accuracy != null ? `${stats.accuracy}%` : '—'}</span>
        <span>🔥 连续 {stats?.streak ?? 0} 天</span>
      </div>

      <div className="sb-searchrow">
        <input
          className="sb-search"
          value={keyword}
          placeholder="搜索标题 / 分类 / 正文…"
          onChange={(e) => setKeyword(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') search(); }}
        />
        <button type="button" className="sb-btn sb-btn--primary" onClick={search}>搜索</button>
      </div>

      <div className="sb-chips">
        <button type="button" className={`sb-chip${cat === '' ? ' sb-chip--on' : ''}`} onClick={() => { setCat(''); setPage(1); }}>全部</button>
        {cats.map((c) => (
          <button key={c} type="button" className={`sb-chip${cat === c ? ' sb-chip--on' : ''}`} onClick={() => { setCat(c); setPage(1); }}>
            {catIcon(c)} {c}
          </button>
        ))}
      </div>

      {msg ? <div className="sb-msg">{msg}</div> : null}

      <div className="sb-list">
        {loading && !list ? <div className="sb-empty">加载中…</div> : null}
        {list && list.items.length === 0 ? <div className="sb-empty">还没有课程。让 AI 用 lesson_save 存一课进来～</div> : null}
        {list?.items.map((row) => (
          <button key={row.id} type="button" className="sb-card" onClick={() => void openLesson(row)}>
            <div className="sb-card__top">
              <span className="sb-card__cat">{catIcon(row.cat)} {row.cat}</span>
              {row.done ? <span className="sb-tag sb-tag--done">✅ 已学完</span>
                : row.readCount > 0 ? <span className="sb-tag sb-tag--doing">学习中</span>
                  : <span className="sb-tag">未读</span>}
            </div>
            <div className="sb-card__title">{row.title}</div>
            <div className="sb-card__meta">
              <span>📄 {row.sectionCount} 段</span>
              {row.quizCount > 0 ? <span>🎯 {row.quizCount} 题</span> : null}
              <span>👀 {row.views}</span>
              {row.quizTotal > 0 ? <span>✅ {row.quizRight}/{row.quizTotal}</span> : null}
              <span className="sb-card__time">{fmtTime(row.lastAt ?? row.updatedAt)}</span>
            </div>
          </button>
        ))}
      </div>

      <div className="sb-pager">
        <select className="sb-sizesel" value={size} onChange={(e) => { setSize(Number(e.target.value)); setPage(1); }}>
          {[10, 20, 50].map((n) => <option key={n} value={n}>{n} 条/页</option>)}
        </select>
        <button type="button" className="sb-btn" disabled={!list || list.page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}>‹ 上一页</button>
        <span className="sb-pageinfo">{list ? `${list.page} / ${list.maxPage}` : '—'}</span>
        <button type="button" className="sb-btn" disabled={!list || list.page >= list.maxPage} onClick={() => setPage((p) => p + 1)}>下一页 ›</button>
      </div>
    </div>
  );
}

// ── 详情视图 ─────────────────────────────────────────────────

function LessonDetail({ data, onBack }: { data: { lesson: Lesson; stat: LessonStat }; onBack: () => void }) {
  const { lesson, stat } = data;
  const [cur, setCur] = useState(0); // 当前段
  const [audio, setAudio] = useState<{ el: HTMLAudioElement; seg: number } | null>(null);
  const [ttsBusy, setTtsBusy] = useState(false);
  const [ttsErr, setTtsErr] = useState('');
  const [answers, setAnswers] = useState<Record<number, number>>({}); // {qi: choiceIndex}
  const [quizDone, setQuizDone] = useState(false);
  const [statLive, setStatLive] = useState<LessonStat | null>(stat);
  const [copied, setCopied] = useState(false);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  const mark = useCallback(async (action: string, extra: Record<string, unknown> = {}) => {
    try {
      const res = await fetch(`/api/study/lessons/${encodeURIComponent(lesson.id)}/mark`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, ...extra }),
      });
      const j = await res.json() as { stat?: LessonStat };
      if (res.ok && j.stat) setStatLive(j.stat);
    } catch { /* 记录失败不打断学习 */ }
  }, [lesson.id]);

  // 语音：voice-tts 合成 → media-push 落盘 → 拿 /api/media/<id>.wav 直链播放
  const speakSeg = useCallback(async (idx: number) => {
    const seg = lesson.sections[idx];
    if (!seg) return;
    setCur(idx);
    setTtsErr('');
    stopAudio();
    setTtsBusy(true);
    try {
      const sp = await fetch('/api/voice-tts/speak', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: (seg.h ? seg.h + '。' : '') + seg.b }),
      });
      const sj = await sp.json() as { outFile?: string; error?: string };
      if (!sp.ok || !sj.outFile) throw new Error(sj.error ?? `HTTP ${sp.status}`);
      const pm = await fetch('/api/media/push', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: sj.outFile, sessionId: 'study-buddy' }),
      });
      const pj = await pm.json() as { url?: string; error?: string };
      if (!pm.ok || !pj.url) throw new Error(pj.error ?? `HTTP ${pm.status}`);
      const el = new Audio(pj.url);
      audioRef.current = el;
      setAudio({ el, seg: idx });
      el.onended = () => { setAudio(null); audioRef.current = null; };
      await el.play();
    } catch (e) {
      setTtsErr(`语音播放失败：${(e as Error).message}`);
    } finally {
      setTtsBusy(false);
    }
  }, [lesson.sections]);

  const stopAudio = () => {
    if (audioRef.current) { try { audioRef.current.pause(); } catch { /* */ } audioRef.current = null; }
    setAudio(null);
  };
  useEffect(() => () => stopAudio(), []);

  const aiPrompt = useMemo(() => {
    const seg = lesson.sections[cur];
    return `请带我学习《${lesson.title}》的「${seg?.h || `第${cur + 1}段`}」这一段：先检查我的理解，再逐个提问帮我击破知识点，讲不清就用图/比喻。本段内容：${(seg?.b ?? '').slice(0, 200)}…学完帮我调用 lesson_mark 记录进度（id=${lesson.id}）。`;
  }, [lesson, cur]);

  const copyPrompt = async () => {
    try {
      await navigator.clipboard.writeText(aiPrompt);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch { /* 剪贴板不可用静默 */ }
  };

  const submitQuiz = () => {
    let right = 0;
    for (const [qiStr, choice] of Object.entries(answers)) {
      const qi = Number(qiStr);
      const q = lesson.quiz[qi];
      const ok = q && q.answerIndex === choice;
      if (ok) right += 1;
      void mark('quiz', { qi, choice });
    }
    setQuizDone(true);
    return right;
  };
  return (
    <div className="sb-detail">
      <div className="sb-detail__bar">
        <button type="button" className="sb-btn" onClick={() => { stopAudio(); onBack(); }}>← 返回</button>
        <span className="sb-detail__cat">{catIcon(lesson.cat)} {lesson.cat}</span>
        {statLive?.done ? <span className="sb-tag sb-tag--done">✅ 已学完</span> : null}
      </div>
      <h2 className="sb-detail__title">{lesson.title}</h2>
      <div className="sb-detail__meta">
        <span>👀 {statLive?.views ?? 0}</span>
        <span>📖 读完 {statLive?.readCount ?? 0} 次</span>
        {statLive?.quizTotal ? <span>🎯 {statLive.quizRight}/{statLive.quizTotal}</span> : null}
        <span>🕒 {fmtTime(statLive?.lastAt)}</span>
      </div>

      <div className="sb-sections">
        {lesson.sections.map((seg, i) => (
          <div key={i} className={`sb-section${i === cur ? ' sb-section--on' : ''}${audio?.seg === i ? ' sb-section--speaking' : ''}`}>
            <div className="sb-section__head">
              <span className="sb-section__idx">{i + 1}</span>
              {seg.h ? <span className="sb-section__h">{seg.h}</span> : <span className="sb-section__h sb-section__h--dim">第 {i + 1} 段</span>}
              <button
                type="button"
                className="sb-btn sb-btn--small"
                title="朗读本段"
                disabled={ttsBusy}
                onClick={() => (audio?.seg === i ? stopAudio() : void speakSeg(i))}
              >
                {audio?.seg === i ? '⏸ 停止' : '🔊 朗读'}
              </button>
            </div>
            {seg.svg ? <div className="sb-section__svg" dangerouslySetInnerHTML={{ __html: safeSvg(seg.svg) }} /> : null}
            {seg.b ? <p className="sb-section__b">{seg.b}</p> : null}
          </div>
        ))}
      </div>

      <div className="sb-audiobar">
        <button type="button" className="sb-btn" disabled={ttsBusy || !lesson.sections.length} onClick={() => void speakSeg(0)}>▶ 从头播放</button>
        <button type="button" className="sb-btn" disabled={!audio || audio.seg <= 0} onClick={() => { if (audio) void speakSeg(audio.seg - 1); }}>⏮ 上一段</button>
        <button type="button" className="sb-btn" disabled={!audio || audio.seg >= lesson.sections.length - 1} onClick={() => { if (audio) void speakSeg(audio.seg + 1); }}>下一段 ⏭</button>
        <button type="button" className="sb-btn" onClick={stopAudio}>⏹ 停止</button>
      </div>
      {ttsErr ? <div className="sb-msg">{ttsErr}</div> : null}

      {lesson.quiz.length > 0 ? (
        <div className="sb-quiz">
          <h3 className="sb-quiz__title">🎯 过关小测</h3>
          {lesson.quiz.map((q, qi) => (
            <div key={qi} className="sb-quiz__item">
              <div className="sb-quiz__q">{qi + 1}. {q.q}</div>
              <div className="sb-quiz__opts">
                {q.options.map((opt, oi) => {
                  const picked = answers[qi] === oi;
                  const revealed = quizDone;
                  const isRight = revealed && oi === q.answerIndex;
                  const isWrongPick = revealed && picked && oi !== q.answerIndex;
                  return (
                    <button
                      key={oi}
                      type="button"
                      className={`sb-quiz__opt${picked ? ' sb-quiz__opt--picked' : ''}${isRight ? ' sb-quiz__opt--right' : ''}${isWrongPick ? ' sb-quiz__opt--wrong' : ''}`}
                      onClick={() => { if (!quizDone) setAnswers((a) => ({ ...a, [qi]: oi })); }}
                    >
                      {String.fromCharCode(65 + oi)}. {opt}
                    </button>
                  );
                })}
              </div>
              {quizDone && answers[qi] != null ? <div className="sb-quiz__explain">{q.explain || (q.answerIndex === answers[qi] ? '回答正确！' : '再想想～')}</div> : null}
            </div>
          ))}
          {!quizDone ? (
            <button type="button" className="sb-btn sb-btn--primary" disabled={Object.keys(answers).length < lesson.quiz.length} onClick={submitQuiz}>
              交卷
            </button>
          ) : <div className="sb-quiz__done">已交卷，正确率已记入统计 ✅</div>}
        </div>
      ) : null}

      <div className="sb-aid">
        <div className="sb-aid__title">🤖 让 AI 带我学当前段</div>
        <textarea className="sb-aid__ta" readOnly value={aiPrompt} rows={3} onFocus={(e) => e.target.select()} />
        <div className="sb-aid__row">
          <button type="button" className="sb-btn sb-btn--primary" onClick={() => void copyPrompt()}>{copied ? '✅ 已复制' : '复制提示词'}</button>
          <button type="button" className="sb-btn" onClick={() => { void mark('read'); void mark('done', { done: true }); }}>标记本课已学完</button>
          <button type="button" className="sb-btn" onClick={() => void mark('read')}>记录读完一次</button>
        </div>
      </div>
    </div>
  );
}

export default StudyPanel;
