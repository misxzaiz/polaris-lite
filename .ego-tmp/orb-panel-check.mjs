const task = await taskSpace("悬浮球打开面板链路验证");
const page = task.page("p1");
await page.goto("http://127.0.0.1:5000");
await new Promise(r => setTimeout(r, 1500));
// 登录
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
// 手机视口
await page.cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
await new Promise(r => setTimeout(r, 800));
const r = await page.evaluate(() => {
  const root = document.querySelector('.forb-root');
  const ball = document.querySelector('.forb-ball');
  // 找到功能球：蓝色图标或第二个球
  const balls = [...document.querySelectorAll('.forb-ball')];
  const info = balls.map(b => ({ cls: b.className, text: b.textContent.slice(0, 10) }));
  // 打开功能菜单：点第二个球（功能菜单球）
  if (balls[1]) balls[1].click();
  return { hasRoot: !!root, hasBall: !!ball, balls: info, drawerState: window.__PLITE_DRAWER_STATE__ };
});
console.log('step1', JSON.stringify(r));
await new Promise(r => setTimeout(r, 800));
// 点击「打开面板」
const r2 = await page.evaluate(() => {
  const item = [...document.querySelectorAll('*')].find(e => e.children.length === 0 && e.textContent.trim() === '打开面板');
  if (!item) return { found: false };
  item.click();
  return { found: true };
});
console.log('step2 点击打开面板:', JSON.stringify(r2));
await new Promise(r => setTimeout(r, 1000));
const r3 = await page.evaluate(() => {
  const shell = document.querySelector('.polaris-lite-shell');
  const root = document.querySelector('.forb-root');
  const cs = root ? getComputedStyle(root) : null;
  const ball = document.querySelector('.forb-ball');
  const bcs = ball ? getComputedStyle(ball) : null;
  return {
    drawerState: window.__PLITE_DRAWER_STATE__,
    shellCls: shell ? shell.className : null,
    rootCls: root ? root.className : null,
    rootOpacity: cs ? cs.opacity : null,
    rootPE: cs ? cs.pointerEvents : null,
    ballVisible: bcs ? (bcs.opacity !== '0' && bcs.display !== 'none') : false,
    drawerMask: !!document.querySelector('.drawer-mask'),
    panelSlot: !!document.querySelector('.shell-panel, [data-drawer="panel"]'),
  };
});
console.log('step3 打开面板后:', JSON.stringify(r3));
// 再点一次球，看能不能切换
const r4 = await page.evaluate(() => {
  const balls = [...document.querySelectorAll('.forb-ball')];
  if (balls[1]) { balls[1].click(); return { clicked: true }; }
  return { clicked: false };
});
console.log('step4 再点功能球:', JSON.stringify(r4));
await new Promise(r => setTimeout(r, 800));
const r5 = await page.evaluate(() => {
  const root = document.querySelector('.forb-root');
  const menus = [...document.querySelectorAll('.forb-pop, .forb-sheet')].filter(e => getComputedStyle(e).display !== 'none');
  return { actMenuOpen: menus.length > 0, rootCls: root?.className };
});
console.log('step5:', JSON.stringify(r5));
await page.screenshot({ path: 'D:/space/base/polaris-lite/.ego-tmp/orb-panel-check.png' });
await task.finish({ keep: [] });
