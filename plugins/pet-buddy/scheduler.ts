/**
 * scheduler.ts：全局单 rAF 驱动器（2026-11-30 重构）。
 *
 * 之前每个实例各自 setTimeout 步进帧 + 各自 9~15s 游走定时器 + 320ms 全页遮挡扫描，
 * 多实例同屏时定时器数量线性增长，手机上一直重算。
 *
 * 现在所有逐帧任务注册到同一个 rAF 循环：
 *  - 页面隐藏时停止（document.hidden），回到前台重置时间基准，避免 dt 暴涨跳帧
 *  - 任务异常互相隔离（一个实例出错不影响其他）
 */

type Task = (dt: number) => void;

const tasks = new Set<Task>();
let raf = 0;
let last = 0;

function loop(t: number): void {
  const dt = last ? Math.min(100, t - last) : 16;
  last = t;
  for (const fn of tasks) {
    try {
      fn(dt);
    } catch { /* 隔离单个任务异常 */ }
  }
  raf = requestAnimationFrame(loop);
}

function start(): void {
  if (raf || typeof requestAnimationFrame === 'undefined') return;
  last = 0;
  raf = requestAnimationFrame(loop);
}

function stop(): void {
  if (raf) {
    cancelAnimationFrame(raf);
    raf = 0;
  }
  last = 0;
}

if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stop();
    else if (tasks.size) start();
  });
}

/** 注册逐帧任务，返回注销函数 */
export function addTask(fn: Task): () => void {
  tasks.add(fn);
  start();
  return () => {
    tasks.delete(fn);
    if (!tasks.size) stop();
  };
}
