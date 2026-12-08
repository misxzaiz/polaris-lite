const task = await taskSpace("探针：球点击是否触发 toggle");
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
// 打开面板抽屉
await page.evaluate(() => { window.__PLITE_DRAWER_STATE__='panel'; window.dispatchEvent(new CustomEvent('plite-drawer-changed',{detail:'panel'})); });
await new Promise(r => setTimeout(r, 600));
// 在球上挂原生监听，看事件到达情况
const probe = await page.evaluate(() => {
  const log = [];
  const ball = document.querySelector('.forb-act');
  ball.addEventListener('pointerdown', () => log.push('pd'), { capture: false });
  ball.addEventListener('pointerup', () => log.push('pu'), { capture: false });
  window.__orbLog = log;
  const r = ball.getBoundingClientRect();
  const o = { bubbles: true, cancelable: true, clientX: r.left + 21, clientY: r.top + 21, pointerId: 7, pointerType: 'touch', button: 0, isPrimary: true };
  ball.dispatchEvent(new PointerEvent('pointerdown', o));
  ball.dispatchEvent(new PointerEvent('pointerup', o));
  return { log: window.__orbLog, r: { x: r.x, y: r.y } };
});
await new Promise(r => setTimeout(r, 700));
const after = await page.evaluate(() => ({
  log: window.__orbLog,
  popOpen: [...document.querySelectorAll('.forb-pop')].some(e => e.offsetWidth > 0),
  cells: document.querySelectorAll('.forb-act-cell').length,
}));
console.log(JSON.stringify({ probe, after }, null, 1));
await task.finish({ keep: [] });
