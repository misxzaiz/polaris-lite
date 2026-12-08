const task = await taskSpace("study-buddy UI 验证");
const page = task.page("p1");
await page.goto("http://127.0.0.1:5000");
await new Promise(r => setTimeout(r, 1500));
// 登录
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
// 打开陪读面板
await page.evaluate(() => {
  const el = [...document.querySelectorAll('*')].find(e => e.children.length === 0 && /陪读/.test(e.textContent || ''));
  if (el) el.click();
  else window.__openPanelHint = 'notfound';
});
await new Promise(r => setTimeout(r, 2000));
// 手机视口
await page.cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
await new Promise(r => setTimeout(r, 800));
// 检查有没有课程，没有就存一节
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
        title: 'UI验证·吸顶导航与长教程', cat: '测试',
        sections: Array.from({ length: 8 }, (_, i) => ({ h: `第${i + 1}节 标题${i + 1}`, blocks: [{ type: 'text', text: `这是第${i + 1}节的内容，用于验证吸顶栏和跳段导航。` }] }))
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
  await new Promise(r => setTimeout(r, 1500));
}
// 点进第一课详情
await page.evaluate(() => {
  const card = document.querySelector('.sb-card, .sb-lesson, [class*="sb-card"]');
  if (card) card.click();
});
await new Promise(r => setTimeout(r, 1000));
// 滚到中部
await page.evaluate(() => {
  const sc = document.querySelector('.sb-root');
  if (sc) sc.scrollTop = 600;
});
await new Promise(r => setTimeout(r, 800));
await page.screenshot({ path: 'D:/space/base/polaris-lite/.ego-tmp/study-buddy-ui-check-1.png' });
// 检查吸顶栏状态
const barInfo = await page.evaluate(() => {
  const bar = document.querySelector('.sb-topbar--sticky');
  if (!bar) return { found: false };
  const r = bar.getBoundingClientRect();
  const segnav = bar.querySelector('.sb-segnav');
  const segR = segnav ? segnav.getBoundingClientRect() : null;
  const sel = bar.querySelector('.sb-segselect');
  return {
    found: true, top: r.top, height: r.height, width: r.width,
    hasSegnav: !!segnav, segnavH: segR?.height,
    selectW: sel ? sel.getBoundingClientRect().width : 0,
    selectText: sel ? sel.selectedOptions[0]?.textContent : '',
    bg: getComputedStyle(bar).backgroundColor,
    pos: getComputedStyle(bar).position
  };
});
console.log(JSON.stringify(barInfo, null, 2));
await page.screenshot({ path: 'D:/space/base/polaris-lite/.ego-tmp/study-buddy-ui-check-2.png' });
await task.finish({ keep: [] });
