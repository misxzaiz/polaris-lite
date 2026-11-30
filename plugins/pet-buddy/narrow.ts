/**
 * 窄屏断点（pet-buddy 自持副本）。
 *
 * 插件之间不得互相引用（arch 门禁），断点值是视觉契约——就地定义同一字面量，
 * 与 shell-chrome/narrowBridge.ts、src/core/shellState.ts 严格对齐。
 * 若宿主调整断点，三处同步。
 */
const NARROW_QUERY = '(max-width: 768px), (hover: none) and (pointer: coarse)';

function readNarrow(): boolean {
  if (typeof window === 'undefined' || !window.matchMedia) return false;
  return window.matchMedia(NARROW_QUERY).matches;
}

const subs = new Set<(n: boolean) => void>();
let initialized = false;
let current = false;

function ensureInit(): void {
  if (initialized || typeof window === 'undefined' || !window.matchMedia) return;
  initialized = true;
  current = readNarrow();
  const mql = window.matchMedia(NARROW_QUERY);
  mql.addEventListener?.('change', () => {
    current = mql.matches;
    subs.forEach((fn) => fn(current));
  });
}

export function getIsNarrow(): boolean {
  ensureInit();
  return current || readNarrow();
}

export function subscribeNarrow(fn: (n: boolean) => void): () => void {
  ensureInit();
  subs.add(fn);
  return () => {
    subs.delete(fn);
  };
}
