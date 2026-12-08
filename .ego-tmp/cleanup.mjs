const task = await taskSpace("study-buddy 清理");
const page = task.page("p1");
await page.goto("http://127.0.0.1:5000");
await new Promise(r => setTimeout(r, 1200));
const r = await page.evaluate(async () => {
  const res = await fetch('/api/study/lessons?size=50', { credentials: 'include' });
  const j = await res.json();
  const items = j.list || [];
  for (const it of items) {
    if (/测试|UI验证|缝隙复现|吸顶/.test(it.title)) {
      await fetch('/api/study/lessons/' + it.id, { method: 'DELETE', credentials: 'include' });
    }
  }
  const after = await (await fetch('/api/study/lessons?size=1', { credentials: 'include' })).json();
  return { removed: items.length, left: after.total };
});
console.log(JSON.stringify(r));
await task.finish({ keep: [] });
