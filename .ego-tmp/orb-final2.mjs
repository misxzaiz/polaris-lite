const task = await taskSpace("最终验证：面板打开时球可见可点");
const page = task.page("p1");
await page.cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
await page.goto("http://127.0.0.1:5000");
await new Promise(r => setTimeout(r, 1200));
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
// 1. 打开功能菜单
const s1 = await page.evaluate(() => {
  const ball = document.querySelector('.forb-act');
  const r = ball.getBoundingClientRect();
  const o = { bubbles: true, cancelable: true, clientX: r.left + 21, clientY: r.top + 21, pointerId: 1, pointerType: 'touch', button: 0, isPrimary: true };
  ball.dispatchEvent(new PointerEvent('pointerdown', o));
  ball.dispatchEvent(new PointerEvent('pointerup', o));
  return { cells: document.querySelectorAll('.forb-act-cell').length };
});
await new Promise(r => setTimeout(r, 700));
// 2. 点「打开面板」
await page.evaluate(() => {
  const item = [...document.querySelectorAll('.forb-act-cell')].find(e => e.textContent.trim() === '打开面板');
  item.click();
});
await new Promise(r => setTimeout(r, 2600)); // 等 tuck 定时器（2s）过去，验证不再半隐藏
// 3. 抽屉开着时：球位置/点击
const s3 = await page.evaluate(() => {
  const ball = document.querySelector('.forb-act');
  const r = ball.getBoundingClientRect();
  const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
  const hit = document.elementFromPoint(cx, cy);
  const o = { bubbles: true, cancelable: true, clientX: cx, clientY: cy, pointerId: 2, pointerType: 'touch', button: 0, isPrimary: true };
  ball.dispatchEvent(new PointerEvent('pointerdown', o));
  ball.dispatchEvent(new PointerEvent('pointerup', o));
  return {
    drawer: window.__PLITE_DRAWER_STATE__,
    inlineStyle: ball.getAttribute('style'),
    hitIsBall: !!hit?.closest?.('.forb-ball'),
    rootCls: document.querySelector('.forb-root')?.className,
  };
});
await new Promise(r => setTimeout(r, 700));
const s4 = await page.evaluate(() => ({
  actCells: document.querySelectorAll('.forb-act-cell').length,
  drawer: window.__PLITE_DRAWER_STATE__,
}));
console.log(JSON.stringify({ s1, s3, s4 }, null, 1));
await page.screenshot({ path: 'D:/space/base/polaris-lite/.ego-tmp/orb-final2.png' });
await task.finish({ keep: [] });
