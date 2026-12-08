const task = await taskSpace("三步流：开菜单→开面板→点球");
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
async function tap(sel, text) {
  await page.evaluate((sel, text) => {
    let el;
    if (text) el = [...document.querySelectorAll(sel)].find(e => e.textContent.trim() === text);
    else el = document.querySelector(sel);
    if (!el) throw new Error('no el ' + sel + text);
    const r = el.getBoundingClientRect();
    const o = { bubbles: true, cancelable: true, clientX: r.left + Math.min(21, r.width / 2), clientY: r.top + Math.min(21, r.height / 2), pointerId: Math.floor(Math.random() * 100), pointerType: 'touch', button: 0, isPrimary: true };
    el.dispatchEvent(new PointerEvent('pointerdown', o));
    el.dispatchEvent(new PointerEvent('pointerup', o));
  }, sel, text);
}
await tap('.forb-act');
await new Promise(r => setTimeout(r, 700));
const a = await page.evaluate(() => document.querySelectorAll('.forb-act-cell').length);
await tap('.forb-act-cell', '打开面板');
await new Promise(r => setTimeout(r, 2600));
const b = await page.evaluate(() => ({ drawer: window.__PLITE_DRAWER_STATE__, tucked: document.querySelector('.forb-act').className.includes('tucked') }));
await tap('.forb-act');
await new Promise(r => setTimeout(r, 700));
const c = await page.evaluate(() => ({ cells: document.querySelectorAll('.forb-act-cell').length, drawer: window.__PLITE_DRAWER_STATE__ }));
console.log(JSON.stringify({ menuCells: a, afterOpenPanel: b, afterTapBall: c }));
await page.screenshot({ path: 'D:/space/base/polaris-lite/.ego-tmp/orb-flow3.png' });
await task.finish({ keep: [] });
