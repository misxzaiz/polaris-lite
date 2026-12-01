/**
 * occlusion：真·遮挡（2026-11-30）。
 *
 * 之前「藏到文字后」是磨砂横条障眼法。这里改成真遮挡：实时采样她压住的
 * 文字行 / 有实底的组件，用 SVG 蒙版把重叠区域从她身上挖掉——文字和卡片
 * 会真的盖在她前面，而不是糊一条灰条。
 *
 * 纯 DOM 计算，不依赖宿主给挂载点：桌宠仍挂在 overlay 层，只是按「她身下
 * 实际有什么」动态裁掉被盖住的部分。
 *
 * 采样原则：
 * - 覆盖视口 70% 以上的元素（页面背景/布局容器）不算遮挡，否则她整只消失；
 * - 文本按 Range.getClientRects() 取每一行的矩形（块级元素的 rect 是整段，
 *   会把整段宽都挖掉）；
 * - 有实底（背景 alpha ≥ 0.6）的小组件按矩形整块挖。
 */

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

const MAX_RECTS = 48;
// 2026-12-02 性能整改：400→150。TreeWalker + Range.getClientRects 每节点都强制
// 布局计算，400 个是滚动卡顿放大器；150 已足够覆盖桌宠身下典型密度。
const MAX_TEXT_NODES = 150;

function collectTextRects(el: Element, box: DOMRect, out: Rect[]): void {
  const doc = el.ownerDocument;
  const walker = doc.createTreeWalker(el, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => (n.nodeValue && n.nodeValue.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT),
  });
  const range = doc.createRange();
  let node = walker.nextNode();
  let guard = 0;
  while (node && guard < MAX_TEXT_NODES && out.length < MAX_RECTS) {
    guard += 1;
    range.selectNodeContents(node);
    const rects = range.getClientRects();
    for (let i = 0; i < rects.length && out.length < MAX_RECTS; i += 1) {
      const r = rects[i];
      if (r.width < 2 || r.height < 2) continue;
      if (r.bottom < box.top || r.top > box.bottom || r.right < box.left || r.left > box.right) continue;
      out.push({ x: r.left - box.left, y: r.top - box.top, w: r.width, h: r.height });
    }
    node = walker.nextNode();
  }
}

function hasOpaqueBg(cs: CSSStyleDeclaration): boolean {
  const bg = cs.backgroundColor || '';
  const m = /rgba?\(([^)]+)\)/.exec(bg);
  if (!m) return false;
  const parts = m[1].split(',').map((v) => Number(v.trim()));
  if (parts.length < 3) return false;
  const alpha = parts.length >= 4 ? parts[3] : 1;
  return alpha >= 0.6;
}

function maskUrl(w: number, h: number, rects: Rect[]): string {
  const holes = rects
    .map((r) => `<rect x="${r.x.toFixed(1)}" y="${r.y.toFixed(1)}" width="${r.w.toFixed(1)}" height="${r.h.toFixed(1)}" fill="#000"/>`)
    .join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${Math.ceil(w)}" height="${Math.ceil(h)}">`
    + `<rect width="${Math.ceil(w)}" height="${Math.ceil(h)}" fill="#fff"/>${holes}</svg>`;
  return `url("data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}")`;
}

export function clearOcclusion(el: HTMLElement): void {
  lastBox = '';
  lastHits = '';
  lastMask = '';
  el.style.removeProperty('-webkit-mask-image');
  el.style.removeProperty('mask-image');
  el.style.removeProperty('-webkit-mask-size');
  el.style.removeProperty('mask-size');
  el.style.removeProperty('-webkit-mask-repeat');
  el.style.removeProperty('mask-repeat');
}

/** 按她当前压住的内容算蒙版。返回是否真的被遮挡（false = 用回退样式）。 */
export function applyOcclusion(el: HTMLElement): boolean {
  try {
    return runOcclusion(el);
  } catch {
    // 采样/蒙版出任何异常都退回视觉兜底，绝不因为遮挡把桌宠搞崩
    try { clearOcclusion(el); } catch { /* 忽略 */ }
    return false;
  }
}

// 2026-12-02 性能整改：采样结果短路。两次采样之间 DOM/位置没变（box 相同、
// 采样点命中的元素链相同、mask-image 已写入）时跳过整轮 TreeWalker +
// getClientRects + SVG 拼串 + style 写入，轮询兜底从「每 2.4s 全量重算」
// 变成「每 2.4s 一次廉价的 elementsFromPoint 指纹比对」。
let lastBox = '';
let lastHits = '';
let lastMask = '';

function runOcclusion(el: HTMLElement): boolean {
  if (!el.isConnected) return false;
  const box = el.getBoundingClientRect();
  if (box.width < 8 || box.height < 8) {
    clearOcclusion(el);
    return false;
  }
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const viewportArea = vw * vh;
  const rects: Rect[] = [];
  const seen = new Set<Element>();

  // 三个采样点（她身上/左下/右下），命中哪些元素就按哪些元素算
  const points: Array<[number, number]> = [
    [box.left + box.width * 0.5, box.top + box.height * 0.45],
    [box.left + box.width * 0.28, box.top + box.height * 0.74],
    [box.left + box.width * 0.72, box.top + box.height * 0.74],
  ];

  // 指纹：位置尺寸 + 每个采样点的命中元素链。都相同 → 上次结果仍有效，跳过重算
  const boxKey = `${box.left.toFixed(1)},${box.top.toFixed(1)},${box.width.toFixed(1)},${box.height.toFixed(1)}`;
  const hitChains: string[] = [];
  for (const [x, y] of points) {
    if (x < 0 || y < 0 || x > vw || y > vh) continue;
    hitChains.push(document.elementsFromPoint(x, y).map((h) => (h instanceof Element ? h.tagName : '?')).join('>'));
  }
  const hitsKey = hitChains.join('|');
  if (boxKey === lastBox && hitsKey === lastHits && el.style.getPropertyValue('mask-image')) {
    return true; // 蒙版已写入且环境未变，本轮无需重算
  }
  lastBox = boxKey;
  lastHits = hitsKey;

  for (const [x, y] of points) {
    if (x < 0 || y < 0 || x > vw || y > vh) continue;
    const hits = document.elementsFromPoint(x, y);
    for (const hit of hits) {
      if (seen.has(hit)) continue;
      if (hit.closest('.pet-buddy, .pet-chat')) continue;
      if (hit === el || el.contains(hit)) continue;
      if (hit === document.body || hit === document.documentElement) continue;
      if ((hit as HTMLElement).id === 'plite-overlay-root') continue;
      seen.add(hit);
      const r = hit.getBoundingClientRect();
      // 背景/布局容器整块遮会把整只人吃掉，跳过
      if (r.width * r.height > viewportArea * 0.7) continue;
      const cs = getComputedStyle(hit);
      if (cs.visibility === 'hidden' || cs.display === 'none' || Number(cs.opacity) < 0.15) continue;
      collectTextRects(hit, box, rects);
      if (rects.length >= MAX_RECTS) break;
      if (hasOpaqueBg(cs)) {
        const x1 = Math.max(r.left, box.left);
        const y1 = Math.max(r.top, box.top);
        const x2 = Math.min(r.right, box.right);
        const y2 = Math.min(r.bottom, box.bottom);
        if (x2 - x1 > 6 && y2 - y1 > 6) {
          rects.push({ x: x1 - box.left, y: y1 - box.top, w: x2 - x1, h: y2 - y1 });
        }
      }
    }
  }

  if (!rects.length) {
    clearOcclusion(el);
    lastMask = '';
    return false;
  }

  // 2026-12-02：mask 相同（位置/命中都没变时 rects 必然同构）就不重写 style，
  // 避免 style 变更触发无谓的合成层更新
  const uri = maskUrl(box.width, box.height, rects);
  if (uri === lastMask) return true;
  lastMask = uri;
  el.style.setProperty('-webkit-mask-image', uri);
  el.style.setProperty('mask-image', uri);
  el.style.setProperty('-webkit-mask-size', '100% 100%');
  el.style.setProperty('mask-size', '100% 100%');
  el.style.setProperty('-webkit-mask-repeat', 'no-repeat');
  el.style.setProperty('mask-repeat', 'no-repeat');
  return true;
}
