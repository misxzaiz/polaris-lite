// 诊断2：确认登录态 + 用页面真实按钮开右侧面板 + 面板内点击是否生效
import { createRequire } from 'node:module';
async function loadPuppeteer() {
  try { return (await import('puppeteer-core')).default; } catch {}
  const { execSync } = await import('node:child_process');
  const root = execSync('npm root -g', { encoding: 'utf8' }).trim();
  return (await import(`file:///${root.replace(/\\/g, '/')}/puppeteer-core/lib/esm/puppeteer/puppeteer.core.js`)).default;
}
const puppeteer = await loadPuppeteer();
const fs = await import('node:fs');
const chromePath = ['C:/Program Files/Google/Chrome/Application/chrome.exe','C:/Program Files (x86)/Google/Chrome/Application/chrome.exe'].find(p=>fs.existsSync(p));
const SID = process.env.PLITE_SID;
const BASE = 'http://127.0.0.1:5000/';
const browser = await puppeteer.launch({ executablePath: chromePath, headless: 'new', args: ['--no-sandbox'] });
const page = await browser.newPage();
await page.setViewport({ width: 420, height: 800, isMobile: true, hasTouch: true });
await page.goto(BASE, { waitUntil: 'networkidle2', timeout: 30000 });
await page.setCookie({ name:'plite.sid', value:SID, domain:'127.0.0.1', path:'/' });
await page.goto(BASE, { waitUntil: 'networkidle2', timeout: 30000 });
await new Promise(r=>setTimeout(r,3000));

const auth = await page.evaluate(async () => {
  const r = await fetch('/api/auth/me', { credentials:'include' }).catch(e=>null);
  return { status: r ? r.status : 'ERR', body: r ? (await r.text()).slice(0,120) : '' };
});
console.log('auth/me:', JSON.stringify(auth));

const pageState = await page.evaluate(() => ({
  hasAuthGate: !!document.querySelector('.slot-auth, .shell-gate'),
  topbarBtns: [...document.querySelectorAll('.topbar-btn')].map(b=>(b.getAttribute('aria-label')||b.textContent||'').trim().slice(0,20)),
  shellCls: document.querySelector('.polaris-lite-shell')?.className,
}));
console.log('page-state:', JSON.stringify(pageState));

// 找「能力面板」按钮（aria-label 含 面板/panel）并点击
const clicked = await page.evaluate(() => {
  const btns = [...document.querySelectorAll('.topbar-btn')];
  const b = btns.find(x => /panel|面板/i.test(x.getAttribute('aria-label')||'')) || btns[btns.length-1];
  if (!b) return 'no-btn';
  b.dispatchEvent(new MouseEvent('click', { bubbles:true, cancelable:true }));
  return (b.getAttribute('aria-label')||'').slice(0,30);
});
console.log('clicked topbar btn:', clicked);
await new Promise(r=>setTimeout(r,1200));

const st1 = await page.evaluate(() => ({
  drawer: document.querySelector('.polaris-lite-shell')?.getAttribute('data-drawer'),
  mask: (()=>{const m=document.querySelector('.drawer-mask'); if(!m) return null; const c=getComputedStyle(m); return {bg:c.backgroundColor, pe:c.pointerEvents, z:c.zIndex};})(),
  panelCls: document.querySelector('.shell-panel')?.className,
}));
console.log('after-open:', JSON.stringify(st1));

// 面板内真实点击：点工具条上第一个动作按钮
const inPanel = await page.evaluate(() => {
  const p = document.querySelector('.shell-panel');
  if (!p) return 'no-panel';
  const btns = [...p.querySelectorAll('button')];
  const b = btns[0];
  if (!b) return 'no-btn-in-panel';
  const info = { label:(b.getAttribute('aria-label')||b.textContent||'').trim().slice(0,30), cls:b.className };
  b.dispatchEvent(new MouseEvent('click', { bubbles:true, cancelable:true }));
  return info;
});
await new Promise(r=>setTimeout(r,800));
const st2 = await page.evaluate(() => ({
  drawer: document.querySelector('.polaris-lite-shell')?.getAttribute('data-drawer'),
  activeInPanel: [...document.querySelectorAll('.shell-panel button')].filter(b=>/active/.test(b.className)).map(b=>(b.textContent||'').trim().slice(0,15)),
}));
console.log('panel-click:', JSON.stringify(inPanel));
console.log('after-panel-click:', JSON.stringify(st2));

// 遮罩上点击（左侧空白）应收起
const maskPt = await page.evaluate(() => { const m=document.querySelector('.drawer-mask'); if(!m) return null; const r=m.getBoundingClientRect(); return {x:r.left+15,y:r.top+15}; });
if (maskPt) { await page.mouse.click(maskPt.x, maskPt.y); await new Promise(r=>setTimeout(r,700)); }
const st3 = await page.evaluate(() => document.querySelector('.polaris-lite-shell')?.getAttribute('data-drawer'));
console.log('after-mask-click drawer:', st3);
await browser.close();
console.log('DONE');
process.exit(0);
