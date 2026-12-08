// 诊断4：用正确的顶栏按钮(hud-topbar-btn aria=能力面板)打开面板 → elementFromPoint 探测面板按钮命中层级
import { createRequire } from 'node:module';
async function loadPuppeteer() {
  return (await import('puppeteer-core')).default;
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

// 点顶栏「能力面板」按钮
await page.evaluate(() => {
  const b = [...document.querySelectorAll('button')].find(x=>(x.getAttribute('aria-label')||'')==='能力面板');
  b && b.dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true}));
});
await new Promise(r=>setTimeout(r,1200));

const st = await page.evaluate(() => {
  const shell = document.querySelector('.polaris-lite-shell');
  const mask = document.querySelector('.drawer-mask');
  const panel = document.querySelector('.shell-panel');
  // 面板内取一个真实按钮（工具条的第一个动作钮），在其中心做 elementFromPoint 探测
  const btn = panel && panel.querySelector('button');
  let hit = null, btnRect = null, hitChain = [];
  if (btn) {
    const r = btn.getBoundingClientRect();
    btnRect = { x: Math.round(r.x+r.width/2), y: Math.round(r.y+r.height/2), w: Math.round(r.width), label:(btn.getAttribute('aria-label')||btn.textContent||'').trim().slice(0,20) };
    const els = document.elementsFromPoint(btnRect.x, btnRect.y);
    hitChain = els.slice(0,6).map(e => e.tagName + (e.className? '.'+String(e.className).split(' ').slice(0,2).join('.') : ''));
    hit = els[0] === btn || (btn.contains(els[0]) || els[0].contains(btn)) ? 'HIT-BUTTON' : 'BLOCKED';
  }
  return {
    drawer: shell?.getAttribute('data-drawer'),
    mask: mask ? { bg:getComputedStyle(mask).backgroundColor, pe:getComputedStyle(mask).pointerEvents, z:getComputedStyle(mask).zIndex } : null,
    panelZ: panel ? getComputedStyle(panel).zIndex : null,
    btnRect, hit, hitChain,
  };
});
console.log('state:', JSON.stringify(st, null, 1));
await browser.close(); process.exit(0);
