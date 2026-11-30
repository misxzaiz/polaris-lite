/**
 * behavior.ts：桌宠自主行为参数（2026-11-30 重构）。
 *
 * 旧实现每 9~15s 瞬移 0.24 个视口 + 0.7s CSS 过渡 → 观感像「漂」不像「走」。
 * 新节奏：每 2.5~5s 走一小步（0.03~0.08 视口），持续 1.2s，期间播 walk 动画，
 * 走完回 idle。位移小、频率稳，视觉上像在挪步子。
 */

/** 两次游走的间隔（ms） */
export const WALK_MIN_MS = 2500;
export const WALK_MAX_MS = 5000;
/** 单次游走持续时长（ms），与 CSS 位移过渡一致 */
export const WALK_DURATION_MS = 1200;

export function nextWalkDelay(): number {
  return WALK_MIN_MS + Math.random() * (WALK_MAX_MS - WALK_MIN_MS);
}

export interface WalkStep {
  dx: number;
  dy: number;
}

/** 生成一小步位移（归一化视口比例）。inWorld 时纵向活动范围更窄（贴地面） */
export function walkStep(inWorld: boolean): WalkStep {
  const len = 0.03 + Math.random() * 0.05;
  // 偏水平方向（走动感更强），纵向权重减小
  const dir = Math.random() * Math.PI * 2;
  return {
    dx: Math.cos(dir) * len,
    dy: Math.sin(dir) * len * (inWorld ? 0.35 : 0.6),
  };
}
