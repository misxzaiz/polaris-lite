/**
 * autoBus：对话结束 → 桌宠动作的进程内总线（2026-11-30）。
 *
 * 插件 setup 只能订阅宿主事件、拿不到 React state，所以用模块级 Set 做中转：
 * - setup 收到 cap.ai.chat:event 的 message.done → emitAutoReact()
 * - 每个 PetOne 挂载时 subscribeAutoReact(handler)，卸载即摘除（防重复触发）
 */

type Handler = () => void;
const handlers = new Set<Handler>();

export function subscribeAutoReact(fn: Handler): () => void {
  handlers.add(fn);
  return () => { handlers.delete(fn); };
}

export function emitAutoReact(): void {
  handlers.forEach((fn) => {
    try { fn(); } catch { /* 单个实例异常不影响其它实例 */ }
  });
}
