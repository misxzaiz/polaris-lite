const task = await taskSpace("study-buddy 缝隙复现");
const page = task.page("p1");
await page.goto("http://127.0.0.1:5000");
await new Promise(r => setTimeout(r, 1500));
await page.evaluate(() => {
  const u = document.querySelector('input[type="text"], input[name="user"], input[placeholder*="账号"], input[placeholder*="用户"]');
  const p = document.querySelector('input[type="password"]');
  if (u && p) {
    const set = (el, v) => { const s = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set; s.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); };
    set(u, 'root'); set(p, '1234');
    const btn = [...document.querySelectorAll('button')].find(b => /登录|登 录/.test(b.textContent));
    if (btn) btn.click();
  }
});
await new Promise(r => setTimeout(r, 1500));
await page.evaluate(() => {
  const el = [...document.querySelectorAll('*')].find(e => e.children.length === 0 && /陪读/.test(e.textContent || ''));
  if (el) el.click();
});
await new Promise(r => setTimeout(r, 1500));
const cnt = await page.evaluate(async () => {
  const res = await fetch('/api/study/lessons?size=1', { credentials: 'include' });
  const j = await res.json();
  return j.total ?? j.list?.length ?? 0;
});
if (!cnt) {
  await page.evaluate(async () => {
    await fetch('/api/study/lessons', {
      method: 'POST', credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: '缝隙复现·吸顶验证', cat: '测试',
        sections: Array.from({ length: 8 }, (_, i) => ({ h: `第${i + 1}节 标题`, blocks: [{ type: 'text', text: `第${i + 1}节内容，验证吸顶缝隙。这是比较长的正文内容用来撑起滚动。` }] }))
      })
    });
  });
  await new Promise(r => setTimeout(r, 600));
  await page.reload();
  await new Promise(r => setTimeout(r, 1500));
  await page.evaluate(() => {
    const el = [...document.querySelectorAll('*')].find(e => e.children.length === 0 && /陪读/.test(e.textContent || ''));
    if (el) el.click();
  });
  await new Promise(r => setTimeout(r, 1200));
}
// 点进详情
await page.evaluate(() => {
  const card = document.querySelector('.sb-card, .sb-lesson, [class*="sb-card"]');
  if (card) card.click();
});
await new Promise(r => setTimeout(r, 1000));
// 滚到中部，量缝隙
const gapInfo = await page.evaluate(() => {
  const root = document.querySelector('.sb-root');
  if (!root) return { found: false };
  root.scrollTop = 500;
  return { found: true };
});
await new Promise(r => setTimeout(r, 500));
const m = await page.evaluate(() => {
  const bar = document.querySelector('.sb-topbar--sticky');
  const root = document.querySelector('.sb-root');
  if (!bar || !root) return { found: false };
  const br = bar.getBoundingClientRect();
  const rr = root.getBoundingClientRect();
  // 找吸顶栏与面板顶部之间的可见缝：检查 bar 上缘到 root 上缘
  const computedBar = getComputedStyle(bar);
  const computedRoot = getComputedStyle(root);
  return {
    found: true,
    barTopInViewport: br.top, barH: br.height,
    rootTop: rr.top, rootPaddingTop: computedRoot.paddingTop,
    barTop: computedBar.top, barPos: computedBar.position, barMargin: computedBar.margin,
    barBg: computedBar.backgroundColor,
    rootOverflow: computedRoot.overflowY,
    // 吸顶栏父容器（面板滚动容器）顶部到 bar 的距离
    gapToRootTop: br.top - rr.top,
    scrollY: root.scrollTop
  };
});
console.log(JSON.stringify(m, null, 2));
await page.screenshot({ path: 'D:/space/base/polaris-lite/.ego-tmp/gap-check.png' });
await task.finish({ keep: [] });
