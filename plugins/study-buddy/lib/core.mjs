/**
 * study-buddy 陪读知识库 —— 纯逻辑内核（无 Node 依赖，server 半边与测试共用）。
 *
 * 数据模型（存 kv-store，namespace='study-buddy'）：
 *   lesson.<id>  = Lesson            课程卡（图文分段 + 小测）
 *   stat.<id>    = LessonStat        学习记录（浏览/已读/答题/日历）
 *
 * 设计要点：
 * - id 稳定：save 时带 id 则覆盖更新（updatedAt 刷新），不带则生成；
 * - 搜索：title/cat/正文（sections.h + sections.b）不区分大小写子串匹配；
 * - 分页：page 从 1 起，size ∈ [1,100]，越界页返回空列表（不报错）；
 * - mark 幂等：同一课重复 mark 只累加计数，不产生重复记录。
 */

export const NS = 'study-buddy';
export const LESSON_PREFIX = 'lesson.';
export const STAT_PREFIX = 'stat.';

export const MAX_TITLE = 120;
export const MAX_CAT = 40;
export const MAX_SECTIONS = 60;
export const MAX_SECTION_TEXT = 8000;
export const MAX_SVG = 64 * 1024; // 单段配图上限 64KB
export const MAX_QUIZ = 20;

/** 生成课程 id：可读前缀 + 时间戳 + 随机尾巴（无 crypto 依赖，测试可注入 rand） */
export function newLessonId(now = Date.now(), rand = Math.random) {
  const r = Math.floor(rand() * 1e6).toString(36).padStart(4, '0');
  return `L${now.toString(36)}${r}`;
}

const asTrimmed = (v) => String(v ?? '').trim();

/** 归一化分段：允许 {h,b,svg} 或 {heading,body,svg} 两种字段名 */
export function normalizeSection(raw, i) {
  if (!raw || typeof raw !== 'object') return null;
  const h = asTrimmed(raw.h ?? raw.heading).slice(0, MAX_TITLE);
  const b = asTrimmed(raw.b ?? raw.body).slice(0, MAX_SECTION_TEXT);
  const svg = typeof raw.svg === 'string' ? raw.svg : '';
  if (!h && !b && !svg) return null;
  let svgOut = '';
  if (svg) {
    const s = svg.trim();
    if (s.length > MAX_SVG) throw new Error(`第 ${i + 1} 段配图过大（>${MAX_SVG} bytes）`);
    if (!/^<svg[\s>]/i.test(s)) throw new Error(`第 ${i + 1} 段配图必须是 <svg> 开头`);
    if (/<script/i.test(s)) throw new Error('配图内不允许 <script>');
    svgOut = s;
  }
  return { h, b, svg: svgOut };
}

/** 归一化小测题 */
export function normalizeQuizItem(raw, i) {
  if (!raw || typeof raw !== 'object') return null;
  const q = asTrimmed(raw.q ?? raw.question).slice(0, 500);
  const options = Array.isArray(raw.options) ? raw.options.map((o) => asTrimmed(o).slice(0, 200)).filter(Boolean) : [];
  const ai = Number(raw.answerIndex);
  const exp = asTrimmed(raw.explain).slice(0, 500);
  if (!q || options.length < 2) return null;
  if (!Number.isInteger(ai) || ai < 0 || ai >= options.length) return null;
  return { q, options, answerIndex: ai, explain: exp };
}

/** 归一化完整课程输入 → { lesson, error }；error 为字符串时表示输入不合法 */
export function normalizeLessonInput(input, now = Date.now()) {
  if (!input || typeof input !== 'object') return { error: '课程数据必须是对象' };
  const title = asTrimmed(input.title).slice(0, MAX_TITLE);
  if (!title) return { error: 'title 必填' };
  const cat = asTrimmed(input.cat ?? input.category ?? '未分类').slice(0, MAX_CAT) || '未分类';

  const rawSections = Array.isArray(input.sections) ? input.sections : [];
  if (!rawSections.length) return { error: 'sections 至少需要 1 段' };
  if (rawSections.length > MAX_SECTIONS) return { error: `sections 过多（>${MAX_SECTIONS} 段）` };
  const sections = [];
  for (let i = 0; i < rawSections.length; i++) {
    let sec;
    try { sec = normalizeSection(rawSections[i], i); } catch (e) { return { error: e.message }; }
    if (sec) sections.push(sec);
  }
  if (!sections.length) return { error: 'sections 内容全为空' };

  const rawQuiz = Array.isArray(input.quiz) ? input.quiz : [];
  if (rawQuiz.length > MAX_QUIZ) return { error: `quiz 过多（>${MAX_QUIZ} 题）` };
  const quiz = [];
  for (let i = 0; i < rawQuiz.length; i++) {
    const q = normalizeQuizItem(rawQuiz[i], i);
    if (q) quiz.push(q);
  }

  const tags = Array.isArray(input.tags)
    ? [...new Set(input.tags.map((t) => asTrimmed(t).slice(0, 24)).filter(Boolean))].slice(0, 10)
    : [];

  const lesson = {
    id: asTrimmed(input.id) || newLessonId(now),
    title,
    cat,
    tags,
    sections,
    quiz,
    createdAt: Number(input.createdAt) > 0 ? Number(input.createdAt) : now,
    updatedAt: now,
  };
  return { lesson };
}

/** 全库课程摘要行（列表用，不含正文，控制载荷） */
export function toSummary(lesson, stat) {
  return {
    id: lesson.id,
    title: lesson.title,
    cat: lesson.cat,
    tags: lesson.tags ?? [],
    sectionCount: lesson.sections.length,
    quizCount: lesson.quiz.length,
    views: stat?.views ?? 0,
    readCount: stat?.readCount ?? 0,
    quizRight: stat?.quizRight ?? 0,
    quizTotal: stat?.quizTotal ?? 0,
    lastAt: stat?.lastAt ?? null,
    done: !!stat?.done,
    createdAt: lesson.createdAt,
    updatedAt: lesson.updatedAt,
  };
}

/** 搜索匹配：title / cat / tags / 正文关键字，不区分大小写 */
export function matchLesson(lesson, keyword) {
  const kw = asTrimmed(keyword).toLowerCase();
  if (!kw) return true;
  if (lesson.title.toLowerCase().includes(kw)) return true;
  if (lesson.cat.toLowerCase().includes(kw)) return true;
  if ((lesson.tags ?? []).some((t) => t.toLowerCase().includes(kw))) return true;
  return lesson.sections.some((s) => s.h.toLowerCase().includes(kw) || s.b.toLowerCase().includes(kw));
}

/**
 * 列表查询：过滤 → 排序（updatedAt 降序）→ 分页。
 * query: { keyword?, cat?, page?, size?, done? }，done='1'/true 只看已学完，'0'/false 只看未完。
 */
export function queryLessons(lessons, stats, query = {}) {
  const kw = asTrimmed(query.keyword);
  const cat = asTrimmed(query.cat);
  const doneFilter = query.done;
  let arr = lessons.filter((l) => {
    if (cat && l.cat !== cat) return false;
    if (doneFilter === true || doneFilter === '1' || doneFilter === 1) {
      if (!stats[l.id]?.done) return false;
    } else if (doneFilter === false || doneFilter === '0' || doneFilter === 0) {
      if (stats[l.id]?.done) return false;
    }
    return matchLesson(l, kw);
  });
  arr.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
  const total = arr.length;
  const size = Math.min(Math.max(Number(query.size) || 10, 1), 100);
  const maxPage = Math.max(1, Math.ceil(total / size));
  const page = Math.min(Math.max(Number(query.page) || 1, 1), maxPage);
  const start = (page - 1) * size;
  return { items: arr.slice(start, start + size), total, page, size, maxPage };
}

export function emptyStat(id) {
  return { id, views: 0, readCount: 0, quizRight: 0, quizTotal: 0, days: [], lastAt: null, done: false };
}

function todayKey(now = Date.now()) {
  const d = new Date(now);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/**
 * 学习记录更新（纯函数）：action ∈ view|read|quiz|done|reset。
 * - view：浏览详情 +1（同一次打开重复计数由调用方节流，这里只做幂等累加）
 * - read：完整读完 +1，并记入学习日历（days 去重，最多保留 400 天）
 * - quiz：答题 { right: boolean }，累计正确率
 * - done：标记已学完（可传 { done: false } 取消）
 */
export function applyStatAction(stat, action, args = {}, now = Date.now()) {
  const s = stat ?? emptyStat(args.id ?? '');
  const next = { ...s, days: [...(s.days ?? [])] };
  const day = todayKey(now);
  switch (action) {
    case 'view':
      next.views = (next.views ?? 0) + 1;
      next.lastAt = now;
      break;
    case 'read': {
      next.readCount = (next.readCount ?? 0) + 1;
      next.lastAt = now;
      if (!next.days.includes(day)) {
        next.days.push(day);
        next.days.sort();
        if (next.days.length > 400) next.days = next.days.slice(-400);
      }
      break;
    }
    case 'quiz': {
      const right = !!args.right;
      next.quizTotal = (next.quizTotal ?? 0) + 1;
      if (right) next.quizRight = (next.quizRight ?? 0) + 1;
      next.lastAt = now;
      if (!next.days.includes(day)) {
        next.days.push(day);
        next.days.sort();
      }
      break;
    }
    case 'done':
      next.done = args.done === undefined ? true : !!args.done;
      next.lastAt = now;
      break;
    case 'reset':
      return { ...emptyStat(s.id), lastAt: s.lastAt };
    default:
      throw new Error(`未知学习记录 action: ${action}`);
  }
  return next;
}

/** 连续学习天数（以 days 升序日键计算，含今天或昨天均算连续中） */
export function streakDays(days, now = Date.now()) {
  if (!Array.isArray(days) || !days.length) return 0;
  const set = new Set(days);
  const d = new Date(now);
  const key = (x) => {
    const p = (n) => String(n).padStart(2, '0');
    return `${x.getFullYear()}-${p(x.getMonth() + 1)}-${p(x.getDate())}`;
  };
  // 从今天开始往前找；今天没学则从昨天开始（连续不断档）
  if (!set.has(key(d))) d.setDate(d.getDate() - 1);
  let n = 0;
  while (set.has(key(d))) {
    n += 1;
    d.setDate(d.getDate() - 1);
  }
  return n;
}

/** 课程 JSON 安全体积检查（kv 单键 1MB 上限内再留余量） */
export function lessonTooLarge(lesson) {
  try { return Buffer ? Buffer.byteLength(JSON.stringify(lesson), 'utf8') > 900 * 1024 : false; }
  catch { return JSON.stringify(lesson).length > 900 * 1024; }
}
