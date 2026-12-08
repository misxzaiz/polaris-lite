const task = await taskSpace("探针2：菜单开着时再点球是否收起");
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
// 开菜单
await page.evaluate(() => {
  const ball = document.querySelector('.forb-act');
  const r = ball.getBoundingClientRect();
  const o = { bubbles: true, cancelable: true, clientX: r.left+21, clientY: r.top+21, pointerId: 1, pointerType: 'touch', button: 0, isPrimary: true };
  ball.dispatchEvent(new PointerEvent('pointerdown', o)); ball.dispatchEvent(new PointerEvent('pointerup', o));
});
await new Promise(r => setTimeout(r, 700));
const open1 = await page.evaluate(() => document.querySelectorAll('.forb-act-cell').length);
// 再点一次（应收起）
await page.evaluate(() => {
  const ball = document.querySelector('.forb-act');
  const r = ball.getBoundingClientRect();
  const o = { bubbles: true, cancelable: true, clientX: r.left+21, clientY: r.top+21, pointerId: 2, pointerType: 'touch', button: 0, isPrimary: true };
  ball.dispatchEvent(new PointerEvent('pointerdown', o)); ball.dispatchEvent(new PointerEvent('pointerup', o));
});
await new Promise(r => setTimeout(r, 700));
const open2 = await page.evaluate(() => document.querySelectorAll('.forb-act-cell').length);
console.log(JSON.stringify({ open1, open2 }));
await task.finish({ keep: [] });
