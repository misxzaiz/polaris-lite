const task = await taskSpace("study-buddy UI 验证");
const page = task.page("p1");
// 已登录，直接打开陪读面板（走面板意图）
await page.evaluate(() => {
  if (window.__channelPost) window.__channelPost('panel-intent', { panel: 'study-buddy.StudyPanel' });
});
await new Promise(r => setTimeout(r, 1500));
await page.cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
await new Promise(r => setTimeout(r, 800));
// 若还不在面板，尝试点开抽屉里的陪读
const inPanel = await page.evaluate(() => !!document.querySelector('.sb-root'));
if (!inPanel) {
  await page.evaluate(() => {
    const el = [...document.querySelectorAll('*')].find(e => e.children.length === 0 && /陪读/.test(e.textContent || ''));
    if (el) { el.click(); return true; } return false;
  });
  await new Promise(r => setTimeout(r, 1500));
}
const ok = await page.evaluate(() => {
  const root = document.querySelector('.sb-root');
  if (!root) return 'no-root';
  const card = document.querySelector('[class*="sb-card"], .sb-lesson');
  if (card) { card.click(); return 'clicked-card'; }
  return 'no-card';
});
await new Promise(r => setTimeout(r, 1000));
await page.evaluate(() => {
  const sc = document.querySelector('.sb-root');
  if (sc) sc.scrollTop = 500;
});
await new Promise(r => setTimeout(r, 700));
await page.screenshot({ path: 'D:/space/base/polaris-lite/.ego-tmp/study-ui-v2.png' });
console.log('state:', ok, 'inDetail:', await page.evaluate(() => !!document.querySelector('.sb-topbar--sticky')));
