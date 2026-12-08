const task = await taskSpace("悬浮球点击诊断");
const page = task.page("p1");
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
await page.cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
await new Promise(r => setTimeout(r, 600));

// 打开面板抽屉
await page.evaluate(() => {
  const w = window;
  w.__PLITE_DRAWER_STATE__ = 'panel';
  window.dispatchEvent(new CustomEvent('plite-drawer-changed', { detail: 'panel' }));
});
await new Promise(r => setTimeout(r, 800));

const diag = await page.evaluate(() => {
  const ball = document.querySelector('.forb-act');
  const root = document.querySelector('.forb-root');
  const r = ball.getBoundingClientRect();
  const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
  // elementFromPoint 看这个点真实命中的元素
  const hit = document.elementFromPoint(cx, cy);
  const chain = [];
  let n = hit;
  while (n && chain.length < 6) { chain.push(n.className ? String(n.className).slice(0, 40) : n.tagName); n = n.parentElement; }
  // style.left/top（内联）与 getBoundingClientRect
  return {
    ballRect: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) },
    inlineStyle: ball.getAttribute('style'),
    hitClass: hit ? String(hit.className).slice(0, 60) : null,
    hitChain: chain,
    rootPE: getComputedStyle(root).pointerEvents,
    ballPE: getComputedStyle(ball).pointerEvents,
    innerW: window.innerWidth,
  };
});
console.log(JSON.stringify(diag, null, 1));
await page.screenshot({ path: 'D:/space/base/polaris-lite/.ego-tmp/orb-diag.png' });
await task.finish({ keep: [] });
