const task = await taskSpace("悬浮球打开面板链路验证v2");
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
await page.cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
await new Promise(r => setTimeout(r, 800));
// step1: 打开功能球菜单（pointerdown/up 模拟点击）
const r1 = await page.evaluate(() => {
  const ball = document.querySelector('.forb-ball.forb-act');
  if (!ball) return { err: 'no act ball' };
  const r = ball.getBoundingClientRect();
  const opts = { bubbles: true, cancelable: true, clientX: r.left + 21, clientY: r.top + 21, pointerId: 1, pointerType: 'touch', button: 0, isPrimary: true };
  ball.dispatchEvent(new PointerEvent('pointerdown', opts));
  ball.dispatchEvent(new PointerEvent('pointerup', opts));
  return { ok: true, cls: ball.className, rect: { x: r.x, y: r.y } };
});
console.log('step1', JSON.stringify(r1));
await new Promise(r => setTimeout(r, 800));
// step2: 点击「打开面板」单元格
const r2 = await page.evaluate(() => {
  const cells = [...document.querySelectorAll('.forb-act-cell')];
  const labels = cells.map(c => c.textContent.trim());
  const item = cells.find(c => c.textContent.trim() === '打开面板');
  if (!item) return { found: false, labels };
  const r = item.getBoundingClientRect();
  const opts = { bubbles: true, cancelable: true, clientX: r.left + 5, clientY: r.top + 5, pointerId: 2, pointerType: 'touch', button: 0, isPrimary: true };
  item.dispatchEvent(new PointerEvent('pointerdown', opts));
  item.dispatchEvent(new PointerEvent('pointerup', opts));
  item.click();
  return { found: true, labels };
});
console.log('step2', JSON.stringify(r2));
await new Promise(r => setTimeout(r, 1000));
// step3: 面板抽屉状态 + 悬浮球可见性
const r3 = await page.evaluate(() => {
  const shell = document.querySelector('.polaris-lite-shell');
  const root = document.querySelector('.forb-root');
  const ball = document.querySelector('.forb-act');
  const bcs = ball ? getComputedStyle(ball) : null;
  const rcs = root ? getComputedStyle(root) : null;
  return {
    drawerState: window.__PLITE_DRAWER_STATE__,
    shellCls: shell?.className,
    rootCls: root?.className,
    rootOpacity: rcs?.opacity, rootPE: rcs?.pointerEvents,
    ballOpacity: bcs?.opacity, ballDisplay: bcs?.display,
  };
});
console.log('step3', JSON.stringify(r3));
await page.screenshot({ path: 'D:/space/base/polaris-lite/.ego-tmp/orb-panel-check2.png' });
await task.finish({ keep: [] });
