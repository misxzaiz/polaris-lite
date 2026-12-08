// 临时验证：移动端右侧面板打开后，面板内按钮是否可点击（透明遮罩是否会吞点击）
import { createRequire } from 'node:module';
async function loadPuppeteer() {
  try { return (await import('puppeteer-core')).default; } catch { /* 根依赖未装 */ }
  const { execSync } = await import('node:child_process');
  const root = execSync('npm root -g', { encoding: 'utf8' }).trim();
  return (await import(`file:///${root.replace(/\\/g, '/')}/puppeteer-core/lib/esm/puppeteer/puppeteer.core.js`)).default;
}
const puppeteer = await loadPuppeteer();
const fs = await import('node:fs');
const chromePath = ['C:/Program Files/Google/Chrome/Application/chrome.exe','C:/Program Files (x86)/Google/Chrome/Application/chrome.exe'].find(p=>fs.existsSync(p));
if (!chromePath) { console.log('NO_CHROME'); process.exit(1); }

const SID = process.env.PLITE_SID;
const BASE = 'http://127.0.0.1:5000/';
const browser = await puppeteer.launch({ executablePath: chromePath, headless: 'new', args: ['--no-sandbox'] });
const page = await browser.newPage();
page.on('pageerror', e => console.log('[pageerror]', String(e).slice(0,200)));
page.on('console', m => { if (m.type()==='error') console.log('[console.error]', m.text().slice(0,200)); });
await page.setViewport({ width: 420, height: 800, isMobile: true, hasTouch: true });
await page.goto(BASE, { waitUntil: 'networkidle2', timeout: 30000 });
await page.setCookie({ name:'plite.sid', value:SID, domain:'127.0.0.1', path:'/' });
await page.goto(BASE, { waitUntil: 'networkidle2', timeout: 30000 });
await new Promise(r=>setTimeout(r,2500));

// 打开右侧面板
const opened = await page.evaluate(() => {
  const btns = [...document.querySelectorAll('.topbar-btn')];
  const b = btns[btns.length-1];
  if (!b) return false;
  b.click();
  return true;
});
await new Promise(r=>setTimeout(r,800));
const state1 = await page.evaluate(() => ({
  drawer: document.querySelector('.polaris-lite-shell')?.getAttribute('data-drawer'),
  mask: !!document.querySelector('.drawer-mask'),
  maskBg: getComputedStyle(document.querySelector('.drawer-mask')||document.body).backgroundColor,
  maskPointer: getComputedStyle(document.querySelector('.drawer-mask')||document.body).pointerEvents,
  panelOpen: document.querySelector('.shell-panel')?.className,
}));
console.log('after-open:', JSON.stringify(state1));

// 点击面板内第一个按钮，看是否生效
const clickRes = await page.evaluate(() => {
  const panel = document.querySelector('.shell-panel');
  if (!panel) return { ok:false, why:'no panel' };
  const btn = panel.querySelector('button');
  if (!btn) return { ok:false, why:'no button in panel' };
  const label = (btn.textContent||'').trim().slice(0,30) || btn.getAttribute('aria-label') || '';
  const clsBefore = btn.className;
  btn.click();
  return { ok:true, label, clsBefore, clsAfter: btn.className };
});
await new Promise(r=>setTimeout(r,800));
const state2 = await page.evaluate(() => ({
  drawer: document.querySelector('.polaris-lite-shell')?.getAttribute('data-drawer'),
  activeBtns: [...document.querySelectorAll('.shell-panel button')].filter(b=>b.className.includes('active')||b.getAttribute('aria-pressed')==='true').length,
}));
console.log('click-result:', JSON.stringify(clickRes));
console.log('after-click:', JSON.stringify(state2));

// 点面板外的空白区（左侧），遮罩应能收起面板
const maskClick = await page.evaluate(() => {
  const m = document.querySelector('.drawer-mask');
  if (!m) return 'no-mask';
  const r = m.getBoundingClientRect();
  return { x: r.left+10, y: r.top+10 };
});
if (maskClick && typeof maskClick === 'object') {
  await page.mouse.click(maskClick.x, maskClick.y);
  await new Promise(r=>setTimeout(r,600));
  const state3 = await page.evaluate(() => document.querySelector('.polaris-lite-shell')?.getAttribute('data-drawer'));
  console.log('after-mask-click drawer:', state3);
}
await browser.close();
console.log('DONE');
process.exit(0);
