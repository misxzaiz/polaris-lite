const task = await taskSpace("验证面板打开后悬浮球交互");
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

// 工具：模拟 pointer 点击
const clickEl = (sel, text) => {
  let el;
  if (text) el = [...document.querySelectorAll(sel)].find(e => e.textContent.trim() === text);
  else el = document.querySelector(sel);
  if (!el) return { miss: sel + ' ' + (text || '') };
  const r = el.getBoundingClientRect();
  const o = { bubbles: true, cancelable: true, clientX: r.left + Math.min(10, r.width / 2), clientY: r.top + Math.min(10, r.height / 2), pointerId: 9, pointerType: 'touch', button: 0, isPrimary: true };
  el.dispatchEvent(new PointerEvent('pointerdown', o));
  el.dispatchEvent(new PointerEvent('pointerup', o));
  return { ok: true };
};

// 1. 打开功能球菜单
console.log('s1', JSON.stringify(await page.evaluate(() => {
  const ball = document.querySelector('.forb-act');
  const r = ball.getBoundingClientRect();
  const o = { bubbles: true, cancelable: true, clientX: r.left + 21, clientY: r.top + 21, pointerId: 1, pointerType: 'touch', button: 0, isPrimary: true };
  ball.dispatchEvent(new PointerEvent('pointerdown', o));
  ball.dispatchEvent(new PointerEvent('pointerup', o));
  return { opened: !!document.querySelector('.forb-act-cell') };
})));
await new Promise(r => setTimeout(r, 600));

// 2. 点「打开面板」
console.log('s2', JSON.stringify(await page.evaluate(() => {
  const item = [...document.querySelectorAll('.forb-act-cell')].find(e => e.textContent.trim() === '打开面板');
  item.click();
  return { clicked: true };
})));
await new Promise(r => setTimeout(r, 1000));

// 3. 面板抽屉开着时：球可见 + 可点（点击切换功能菜单）
console.log('s3', JSON.stringify(await page.evaluate(() => {
  const shell = document.querySelector('.polaris-lite-shell');
  const root = document.querySelector('.forb-root');
  const cs = getComputedStyle(root);
  return { drawer: window.__PLITE_DRAWER_STATE__, rootCls: root.className, op: cs.opacity, pe: cs.pointerEvents };
})));

// 4. 点击功能球 → 功能菜单应重新展开（在面板抽屉之上）
const r4 = await page.evaluate(() => {
  const ball = document.querySelector('.forb-act');
  const r = ball.getBoundingClientRect();
  const o = { bubbles: true, cancelable: true, clientX: r.left + 21, clientY: r.top + 21, pointerId: 2, pointerType: 'touch', button: 0, isPrimary: true };
  ball.dispatchEvent(new PointerEvent('pointerdown', o));
  ball.dispatchEvent(new PointerEvent('pointerup', o));
  return { clicked: true };
});
await new Promise(r => setTimeout(r, 700));
console.log('s4', JSON.stringify({ ...r4, ...(await page.evaluate(() => ({
  actMenuCells: document.querySelectorAll('.forb-act-cell').length,
  drawer: window.__PLITE_DRAWER_STATE__,
}))) }));

// 5. 再点「关闭」面板条目？先看功能菜单里能不能关面板——用 Escape 或顶栏按钮关闭面板
await page.evaluate(() => {
  const btn = document.querySelector('.topbar-btn[aria-label*="面板"], .topbar-btn[title*="面板"]');
  if (btn) btn.click();
});
await new Promise(r => setTimeout(r, 700));
console.log('s5', JSON.stringify(await page.evaluate(() => ({ drawer: window.__PLITE_DRAWER_STATE__, rootCls: document.querySelector('.forb-root')?.className }))));

await page.screenshot({ path: 'D:/space/base/polaris-lite/.ego-tmp/orb-panel-final.png' });
await task.finish({ keep: [] });
