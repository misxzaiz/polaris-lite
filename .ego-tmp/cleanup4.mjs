const task = await taskSpace("study-buddy 清理4");
const page = task.page("p1");
await page.goto("http://127.0.0.1:5000");
await new Promise(r => setTimeout(r, 1000));
const r = await page.evaluate(async () => {
  const j = await (await fetch('/api/study/lessons?size=50', { credentials: 'include' })).json();
  const items = j.items || [];
  let removed = 0;
  for (const it of items) {
    if (/测试|UI验证|缝隙复现|吸顶/.test(it.title)) {
      const d = await fetch('/api/study/lessons/' + it.id, { method: 'DELETE', credentials: 'include' });
      if (d.ok) removed++;
    }
  }
  const after = await (await fetch('/api/study/lessons?size=50', { credentials: 'include' })).json();
  return { total: items.length, removed, left: after.total, leftTitles: (after.items||[]).map(x=>x.title) };
});
console.log(JSON.stringify(r));
await task.finish({ keep: [] });
