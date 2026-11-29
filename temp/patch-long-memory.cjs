// 重放 long-memory 服务端补丁（分层标注/summary 全文/reflectState/compileHistory/手工编辑端点）
const fs = require('fs');
const f = 'plugins/long-memory/server.mjs';
let s = fs.readFileSync(f, 'utf8');
let n = 0;
const CRLF = s.includes('\r\n');
const A = (t) => (CRLF ? t.replace(/\n/g, '\r\n') : t); // 锚点/新内容随文件行尾自适应
const rep = (oldStr, newStr, tag) => {
  oldStr = A(oldStr); newStr = A(newStr);
  if (!s.includes(oldStr)) { console.error(`MISS[${tag}]`); process.exit(1); }
  if (s.split(oldStr).length > 2) { console.error(`AMBIG[${tag}]`); process.exit(1); }
  s = s.replace(oldStr, newStr);
  n++;
};

// 1. buildInjectText → buildInjectDetailed（含 allocation 分层标注）+ 纯文本薄壳
const biStart = s.indexOf('function buildInjectText(kv, promptHint) {');
const biEndMark = '/* ---------------- 编译层：全库重编译记忆总览文档 ---------------- */';
const biEnd = s.indexOf(biEndMark);
if (biStart < 0 || biEnd < 0 || biEnd <= biStart) { console.error('MISS[bi-anchor]'); process.exit(1); }
const NEW_BI = `/**
 * 构造注入段（带分层标注）。层序：head → pinned（永不截断）→ 编译文档 → 保鲜层（倒序）→ auto-recall → tail。
 * summaryOn 关闭或尚无文档时，保鲜层自动变为「全量倒序」（v1 行为的倒序版，仍强于旧升序截断）。
 *
 * 返回 { text, allocation, basedOn }：allocation 为每条记忆所处层的标注
 * （置顶/已汇编进总览/汇编后新增/记忆条目/相关召回/未注入），供注入体检 UI 展示
 * 「每条记忆现在到底注没注入、以什么身份注入」。buildInjectText 是它的纯文本薄壳。
 */
function buildInjectDetailed(kv, promptHint) {
  const st = settingsOf(kv);
  if (!st.enabled) return null;
  const now = Date.now();
  const live = liveItemsOf(kv, now);
  if (live.length === 0) return null;

  const pinned = live.filter((it) => it.pinned === true);
  const rest = live.filter((it) => it.pinned !== true).sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
  const summary = kv.get(NS, 'summary');
  const docText = st.summaryOn && summary && typeof summary.text === 'string' ? summary.text.trim() : '';
  const basedOn = docText ? Number(summary.basedOn) || 0 : 0;
  const fresh = docText ? rest.filter((it) => (it.createdAt ?? 0) > basedOn) : rest;

  const allocation = new Map(); // id → 层标签
  for (const it of pinned) allocation.set(it.id, '置顶');
  if (docText) {
    for (const it of rest) {
      if ((it.createdAt ?? 0) <= basedOn && !allocation.has(it.id)) allocation.set(it.id, '已汇编进总览');
    }
  }

  const head = '【长期记忆】以下是关于用户的既有记忆（过往对话记录与用户要求）：\\n';
  const tail =
    '\\n以上请遵照执行；标注「置顶」的是用户强调过的要求。记忆与上方「用户自定义指令」冲突时以自定义指令为准，与环境纪律冲突时以纪律为准。' +
    '值得长期记住的新信息（用户偏好/决定/规则）主动用 memory 工具保存；' +
    '用户强调或重复要求过的置顶 pinned:true；状态快照类存 kind:event；凭据类存 kind:secret（不注入）。' +
    '更多细节或过时清理可用 memory recall/forget（先 recall 拿 id）。';

  const parts = [head];
  let used = head.length + tail.length;

  // 1) pinned：用户强调条目，永不截断（预算不足也全量保留——这是本插件的立身之本）
  if (pinned.length > 0) {
    const lines = pinned.map((it) => \`- [置顶] \${it.text.trim()}\`);
    const seg = lines.join('\\n') + '\\n';
    parts.push(seg);
    used += seg.length;
  }

  // 2) 编译记忆文档
  if (docText) {
    const seg = \`■ 记忆总览（AI 汇编，覆盖截至 \${new Date(basedOn).toLocaleDateString('zh-CN')}）：\\n\${docText}\\n\`;
    parts.push(seg);
    used += seg.length;
  }

  // 3) 保鲜层：文档未覆盖的新条目（无文档时 = 全量倒序），倒序注入、预算用尽即停
  let freshTruncated = false;
  if (fresh.length > 0) {
    const label = docText ? '■ 汇编后新增：\\n' : '■ 记忆条目（新→旧）：\\n';
    const layerName = docText ? '汇编后新增' : '记忆条目';
    const lines = [];
    for (const it of fresh) {
      const line = \`- \${it.text.trim()}\`;
      if (used + line.length + 1 > st.injectLimit) { freshTruncated = true; break; }
      lines.push(line);
      used += line.length + 1;
      allocation.set(it.id, layerName);
    }
    if (lines.length > 0) {
      const seg = label + lines.join('\\n') + '\\n';
      parts.push(seg);
      used += seg.length;
    }
  }

  // 4) auto-recall：与本轮消息相关、且未随上两层注入的条目
  const included = new Set([...pinned, ...fresh].map((it) => it.id));
  const hits = autoRecallHits(rest, promptHint, included);
  if (hits.length > 0 && used < st.injectLimit - 100) {
    const lines = hits.map((it) => \`- \${it.text.trim()}\`);
    const seg = '■ 与当前消息可能相关：\\n' + lines.join('\\n') + '\\n';
    if (used + seg.length <= st.injectLimit + 200) { // recall 段允许小幅溢出（相关性优先）
      parts.push(seg);
      used += seg.length;
      for (const it of hits) allocation.set(it.id, '相关召回');
    }
  }

  if (freshTruncated) {
    parts.push(docText
      ? '（更早条目已汇编进记忆总览；找不到的信息用 memory recall 检索）\\n'
      : '（条目较多已截断，更多记忆用 memory recall 检索）\\n');
  }
  parts.push(tail);
  // 预算截断后没进保鲜层的、以及 recall 没命中的，统一标「未注入」
  for (const it of rest) {
    if (!allocation.has(it.id)) allocation.set(it.id, freshTruncated ? '未注入（预算截断）' : '未注入');
  }
  return {
    text: parts.join(''),
    allocation: [...allocation].map(([id, layer]) => ({ id, layer })),
    basedOn,
  };
}

/** 纯文本注入段（seedShadow 消费；分层版见 buildInjectDetailed） */
function buildInjectText(kv, promptHint) {
  const d = buildInjectDetailed(kv, promptHint);
  return d ? d.text : null;
}

`;
s = s.slice(0, biStart) + A(NEW_BI) + s.slice(biEnd);
n++;

// 2. reflectState 字段
rep('const reflectState = { running: false, lastAt: 0 };',
  'const reflectState = { running: false, lastAt: 0, lastError: \'\', lastApplied: 0 };', 'state');

// 3. pushCompileHistory
rep('  // ---- 编译：全库重编译（攒批触发；冷却/互斥；失败静默回落）----\n  async function compileSummary({ force = false } = {}) {',
  `  // ---- 编译：全库重编译（攒批触发；冷却/互斥；失败静默回落）----
  /** 编译活动流水（ring buffer，kv 持久化，面板「活动流水」展示）。只记真实尝试
   *  （冷却/互斥/关闭等空转不记，避免每次注入都刷一条）；手动编译无论成败都记。 */
  function pushCompileHistory(k, entry) {
    try {
      const prev = k.get(NS, 'compile-history');
      const list = Array.isArray(prev) ? prev : [];
      list.unshift({ at: Date.now(), ...entry });
      k.set(NS, 'compile-history', list.slice(0, 20));
    } catch { /* 历史失败不影响主流程 */ }
  }

  async function compileSummary({ force = false } = {}) {`, 'history-fn');

// 4. compileSummary 三个终态记历史
rep("      if (!text) { compileState.lastError = 'empty'; return { ok: false, error: 'empty' }; }",
  `      if (!text) {
        compileState.lastError = 'empty';
        pushCompileHistory(k, { trigger: force ? '手动' : '自动', ok: false, error: '模型返回空' });
        return { ok: false, error: 'empty' };
      }`, 'c-empty');
rep(`      compileState.lastAt = now;
      compileState.lastError = '';
      return { ok: true, chars: text.length };`,
  `      compileState.lastAt = now;
      compileState.lastError = '';
      pushCompileHistory(k, { trigger: force ? '手动' : '自动', ok: true, chars: text.length, pending: pending.length });
      return { ok: true, chars: text.length };`, 'c-ok');
rep(`    } catch (e) {
      compileState.lastError = String(e?.message ?? e).slice(0, 160);
      return { ok: false, error: compileState.lastError };
    } finally {
      compileState.running = false;
    }
  }`,
  `    } catch (e) {
      compileState.lastError = String(e?.message ?? e).slice(0, 160);
      pushCompileHistory(k, { trigger: force ? '手动' : '自动', ok: false, error: compileState.lastError });
      return { ok: false, error: compileState.lastError };
    } finally {
      compileState.running = false;
    }
  }`, 'c-catch');

// 5. reflectOnce 头（skip 跟踪）
rep(`  async function reflectOnce({ userText, assistantText } = {}) {
    const k = kv();
    if (!k || hardOff) return { ok: false, skipped: 'off' };
    const st = settingsOf(k);
    if (!st.enabled || !st.reflectOn) return { ok: false, skipped: 'disabled' };
    if (reflectState.running || Date.now() - reflectState.lastAt < REFLECT_COOLDOWN_MS) return { ok: false, skipped: 'cooldown' };
    const u = String(userText ?? '').trim();
    const a = String(assistantText ?? '').trim();
    if (u.length < 6 || a.length < 4) return { ok: false, skipped: 'too-short' };

    const engine = registry?.getEngine?.('real');
    const complete = engine?.complete;
    if (typeof complete !== 'function') return { ok: false, skipped: 'no-engine' };
    const model = engine.resolveModel?.(st.summarizeModel ? { modelId: st.summarizeModel } : {});
    if (!model) return { ok: false, skipped: 'no-model' };`,
  `  // reflectState 记录 lastSkip/lastApplied/lastError：面板「活动流水」据此展示
  // 反思是否跑过、抽了几条、为什么没跑（此前全程静默，用户无从得知）。
  async function reflectOnce({ userText, assistantText } = {}) {
    const k = kv();
    if (!k || hardOff) return { ok: false, skipped: 'off' };
    const st = settingsOf(k);
    if (!st.enabled || !st.reflectOn) { reflectState.lastSkip = '已关闭'; return { ok: false, skipped: 'disabled' }; }
    if (reflectState.running || Date.now() - reflectState.lastAt < REFLECT_COOLDOWN_MS) return { ok: false, skipped: 'cooldown' };
    const u = String(userText ?? '').trim();
    const a = String(assistantText ?? '').trim();
    if (u.length < 6 || a.length < 4) { reflectState.lastSkip = '对话过短'; return { ok: false, skipped: 'too-short' }; }

    const engine = registry?.getEngine?.('real');
    const complete = engine?.complete;
    if (typeof complete !== 'function') { reflectState.lastSkip = '引擎不可用'; return { ok: false, skipped: 'no-engine' }; }
    const model = engine.resolveModel?.(st.summarizeModel ? { modelId: st.summarizeModel } : {});
    if (!model) { reflectState.lastSkip = '无可用模型'; return { ok: false, skipped: 'no-model' }; }`, 'r-head');

// 6. reflectOnce 尾
rep(`      if (applied > 0) scheduleCompile();
      reflectState.lastAt = Date.now();
      return { ok: true, applied };
    } catch {
      return { ok: false, error: 'reflect-failed' };
    } finally {
      reflectState.running = false;
    }
  }`,
  `      if (applied > 0) scheduleCompile();
      reflectState.lastAt = Date.now();
      reflectState.lastApplied = applied;
      reflectState.lastError = '';
      reflectState.lastSkip = applied > 0 ? '' : '本轮无可抽取项';
      return { ok: true, applied };
    } catch {
      reflectState.lastError = 'reflect-failed';
      return { ok: false, error: 'reflect-failed' };
    } finally {
      reflectState.running = false;
    }
  }`, 'r-tail');

// 7. settings() 扩充
rep(`            summary: summary ? { updatedAt: summary.updatedAt, chars: summary.chars ?? String(summary.text ?? '').length } : null,
            compile: { running: compileState.running, lastError: compileState.lastError },
          };`,
  `            // summary 全文（压缩产物正文）：面板「记忆总览」viewer/editor 消费——
            // 此前只露字数，用户看不到压缩成了什么（可见性缺口 P0-2）。
            summary: summary
              ? { updatedAt: summary.updatedAt, chars: summary.chars ?? String(summary.text ?? '').length, basedOn: Number(summary.basedOn) || 0, text: String(summary.text ?? '') }
              : null,
            compile: {
              running: compileState.running,
              lastAt: compileState.lastAt,
              lastError: compileState.lastError,
              history: Array.isArray(k.get(NS, 'compile-history')) ? k.get(NS, 'compile-history') : [],
            },
            reflect: {
              running: reflectState.running,
              lastAt: reflectState.lastAt,
              lastApplied: reflectState.lastApplied ?? 0,
              lastError: reflectState.lastError ?? '',
              lastSkip: reflectState.lastSkip ?? '',
            },
          };`, 'settings');

// 8. /preview 增强 + /summary 手工编辑端点
rep(`      // GET /api/long-memory/preview?q=（调试：返回当前注入段全文，面板体检用）
      if (pathname === '/api/long-memory/preview' && req.method === 'GET') {
        ensureSeeded();
        const text = buildInjectText(k, String(url.searchParams.get('q') ?? ''));
        return sendJson(200, { enabled: settingsOf(k).enabled, injected: text, chars: text ? text.length : 0 });
      }`,
  `      // POST /api/long-memory/summary { text }：手工编辑记忆总览（压缩产物）。
      // 保持 basedOn 不变（保鲜层口径不被手工编辑打乱）；AI 重编译走 /compile。
      if (pathname === '/api/long-memory/summary' && req.method === 'POST') {
        const body = JSON.parse((await readBody()) || '{}');
        const text = String(body.text ?? '').trim();
        if (!text) return sendJson(400, { error: 'text required' });
        const prev = k.get(NS, 'summary');
        const now = Date.now();
        k.set(NS, 'summary', {
          text: text.slice(0, SUMMARY_MAX_CHARS),
          basedOn: Number(prev?.basedOn) || 0,
          updatedAt: now,
          chars: Math.min(text.length, SUMMARY_MAX_CHARS),
        });
        return sendJson(200, { ok: true, chars: Math.min(text.length, SUMMARY_MAX_CHARS) });
      }

      // GET /api/long-memory/preview?q=（注入体检）：返回注入段全文 + 每条记忆所处层
      // 的标注（置顶/已汇编进总览/汇编后新增/记忆条目/相关召回/未注入）。
      // AI 中枢/记忆面板「注入体检」消费；injected/chars 字段保持兼容（测试锁定）。
      if (pathname === '/api/long-memory/preview' && req.method === 'GET') {
        ensureSeeded();
        const detail = buildInjectDetailed(k, String(url.searchParams.get('q') ?? ''));
        return sendJson(200, {
          enabled: settingsOf(k).enabled,
          injected: detail ? detail.text : null,
          chars: detail ? detail.text.length : 0,
          allocation: detail ? detail.allocation : [],
          basedOn: detail ? detail.basedOn : 0,
        });
      }`, 'preview');

fs.writeFileSync(f, s);
console.log(`PATCHED: ${n} replacements`);
