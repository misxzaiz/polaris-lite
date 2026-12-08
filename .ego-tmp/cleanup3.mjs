const task = await taskSpace("study-buddy 清理3");
const page = task.page("p1");
await page.goto("http://127.0.0.1:5000");
await new Promise(r => setTimeout(r, 1000));
const r = await page.evaluate(async () => {
  const res = await fetch('/api/study/lessons?size=50&page=1', { credentials: 'include' });
  const j = await res.json();
  const items = j.list || j.lessons || [];
  return { keys: Object.keys(j), total: j.total, titles: items.map(x => x.title), ids: items.map(x => x.id) };
});
console.log(JSON.stringify(r));
await task.finish({ keep: [] });
