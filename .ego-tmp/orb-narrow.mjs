const task = await taskSpace("验证窄屏窗口下悬浮球");
const page = task.page("p1");
// 先以窄屏打开页面（而不是打开后再缩放）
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
await page.evaluate(() => {
  window.__PLITE_DRAWER_STATE__ = 'panel';
  window.dispatchEvent(new CustomEvent('plite-drawer-changed', { detail: 'panel' }));
});
await new Promise(r => setTimeout(r, 800));
const diag = await page.evaluate(() => {
  const ball = document.querySelector('.forb-act');
  const r = ball.getBoundingClientRect();
  const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
  const hit = document.elementFromPoint(cx, cy);
  const chain = [];
  let n = hit;
  while (n && chain.length < 6) { chain.push(n.className ? String(n.className).slice(0, 40) : n.tagName); n = n.parentElement; }
  return {
    inlineStyle: ball.getAttribute('style'),
    ballRect: { x: Math.round(r.x), y: Math.round(r.y) },
    hitChain: chain,
    rootCls: document.querySelector('.forb-root')?.className,
  };
});
console.log(JSON.stringify(diag, null, 1));

// 点击功能球看能否切菜单
const c = await page.evaluate(() => {
  const ball = document.querySelector('.forb-act');
  const r = ball.getBoundingClientRect();
  const o = { bubbles: true, cancelable: true, clientX: r.left + 21, clientY: r.top + 21, pointerId: 3, pointerType: 'touch', button: 0, isPrimary: true };
  ball.dispatchEvent(new PointerEvent('pointerdown', o));
  ball.dispatchEvent(new PointerEvent('pointerup', o));
  return true;
});
await new Promise(r => setTimeout(r, 700));
const after = await page.evaluate(() => ({
  actMenuCells: document.querySelectorAll('.forb-act-cell').length,
  dirMenuCells: document.querySelectorAll('.forb-dir-item, .forb-list .forb-row').length,
  popVisible: [...document.querySelectorAll('.forb-pop')].filter(e => getComputedStyle(e).display !== 'none').length,
}));
console.log('click:', JSON.stringify({ ...after, clicked: c }));
await page.screenshot({ path: 'D:/space/base/polaris-lite/.ego-tmp/orb-narrow.png' });
await task.finish({ keep: [] });
