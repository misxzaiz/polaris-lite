// 诊断3：窄屏(420px)打开右侧面板后，逐层探测点击命中（elementFromPoint），
// 判断面板内按钮被谁挡住：drawer-mask? overlay-global? 面板自身?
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

// 用状态机方式打开面板：React setDrawer 无法外部触发，用事件派发到顶栏按钮/或直接操作 DOM。
// 手机端顶栏按钮可能来自 workspace-layout 插件的 Topbar 组件，先枚举所有按钮。
const btnInfo = await page.evaluate(() => [...document.querySelectorAll('button')].slice(0,40).map(b=>({
  cls: b.className.slice(0,40), aria: (b.getAttribute('aria-label')||'').slice(0,25), text:(b.textContent||'').trim().slice(0,12)
})));
console.log('buttons:', JSON.stringify(btnInfo));
await browser.close(); process.exit(0);
