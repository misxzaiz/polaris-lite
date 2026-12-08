const task = await taskSpace("诊断功能菜单不出现");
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
// 点功能球
await page.evaluate(() => {
  const ball = document.querySelector('.forb-act');
  const r = ball.getBoundingClientRect();
  const o = { bubbles: true, cancelable: true, clientX: r.left + 21, clientY: r.top + 21, pointerId: 1, pointerType: 'touch', button: 0, isPrimary: true };
  ball.dispatchEvent(new PointerEvent('pointerdown', o));
  ball.dispatchEvent(new PointerEvent('pointerup', o));
});
await new Promise(r => setTimeout(r, 800));
const d = await page.evaluate(() => {
  const pop = document.querySelector('.forb-pop.forb-act');
  const grid = document.querySelector('.forb-act-grid');
  const cells = document.querySelectorAll('.forb-act-cell');
  return {
    popExists: !!pop, popDisplay: pop ? getComputedStyle(pop).display : null,
    popVisible: pop ? (pop.offsetWidth > 0 && pop.offsetHeight > 0) : false,
    gridExists: !!grid, cellCount: cells.length,
    popHTML: pop ? pop.outerHTML.slice(0, 200) : null,
    scrim: !!document.querySelector('.forb-scrim'),
  };
});
console.log(JSON.stringify(d, null, 1));
await page.screenshot({ path: 'D:/space/base/polaris-lite/.ego-tmp/orb-diag2.png' });
await task.finish({ keep: [] });
