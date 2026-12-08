const task = await taskSpace("复测：点打开面板后球完整可见可点");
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
await page.evaluate(() => {
  const ball = document.querySelector('.forb-act');
  const r = ball.getBoundingClientRect();
  const o = { bubbles: true, cancelable: true, clientX: r.left + 21, clientY: r.top + 21, pointerId: 1, pointerType: 'touch', button: 0, isPrimary: true };
  ball.dispatchEvent(new PointerEvent('pointerdown', o));
  ball.dispatchEvent(new PointerEvent('pointerup', o));
});
await new Promise(r => setTimeout(r, 800));
// 2. 点「打开面板」
await page.evaluate(() => {
  [...document.querySelectorAll('.forb-act-cell')].find(e => e.textContent.trim() === '打开面板').click();
});
await new Promise(r => setTimeout(r, 2600));
// 3. 球应完整可见（无 tucked transform）
const s3 = await page.evaluate(() => {
  const ball = document.querySelector('.forb-act');
  const r = ball.getBoundingClientRect();
  return {
    drawer: window.__PLITE_DRAWER_STATE__,
    style: ball.getAttribute('style'),
    tucked: ball.className.includes('tucked'),
    rect: { x: Math.round(r.x), y: Math.round(r.y) },
    hitIsBall: !!document.elementFromPoint(r.left + 21, r.top + 21)?.closest('.forb-ball'),
  };
});
// 4. 点球 → 功能菜单应重新展开
await page.evaluate(() => {
  const ball = document.querySelector('.forb-act');
  const r = ball.getBoundingClientRect();
  const o = { bubbles: true, cancelable: true, clientX: r.left + 21, clientY: r.top + 21, pointerId: 2, pointerType: 'touch', button: 0, isPrimary: true };
  ball.dispatchEvent(new PointerEvent('pointerdown', o));
  ball.dispatchEvent(new PointerEvent('pointerup', o));
});
await new Promise(r => setTimeout(r, 800));
const s4 = await page.evaluate(() => ({
  cells: document.querySelectorAll('.forb-act-cell').length,
  drawer: window.__PLITE_DRAWER_STATE__,
  popVisible: [...document.querySelectorAll('.forb-pop')].some(e => e.offsetWidth > 0),
}));
console.log(JSON.stringify({ s3, s4 }, null, 1));
await page.screenshot({ path: 'D:/space/base/polaris-lite/.ego-tmp/orb-final3.png' });
await task.finish({ keep: [] });
