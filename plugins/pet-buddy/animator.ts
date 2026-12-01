/**
 * animator.ts：桌宠动画状态机（2026-11-30 重构）。
 *
 * 取代旧的 actions.ts 脚本引擎。旧引擎的问题：
 *   - 动作是全局表，与形象解耦 → 任何形象共用同一套帧
 *   - repeat:0 表示无限 → 永远到不了「归位」分支，AI 每句话后原地抽搐
 *   - 播完只回 frames[0]，没有「进入态 → 回 idle」概念
 *
 * 新模型：动画由形象 manifest 提供，每个动画自带 loop / next：
 *   - loop:true  循环播放（idle / walk）
 *   - loop:false 播完进入 next（hi / click → idle），没有 next 就停在最后一帧
 *   - 引擎按 dt 推进，不自己起定时器（由 scheduler 单 rAF 驱动，后台自动暂停）
 */

import type { AnimMeta } from './characters';

export interface AnimState {
  anim: string;
  index: number;
}

export class Animator {
  private anims: Record<string, AnimMeta>;
  private fallback: string;
  private cur: string;
  private idx = 0;
  private acc = 0;

  constructor(anims: Record<string, AnimMeta>, defaultName: string) {
    this.anims = anims ?? {};
    this.fallback = this.pick(defaultName || 'idle');
    this.cur = this.fallback;
  }

  /** 选一个存在且有帧的动画名；都为空则原样返回（调用方渲染占位） */
  private pick(name: string): string {
    if ((this.anims[name]?.count ?? 0) > 0) return name;
    if ((this.anims[this.fallback]?.count ?? 0) > 0) return this.fallback;
    const hit = Object.keys(this.anims).find((k) => (this.anims[k]?.count ?? 0) > 0);
    return hit ?? name;
  }

  get current(): string {
    return this.cur;
  }

  /** 该动画是否存在且有帧 */
  has(name: string): boolean {
    return (this.anims[name]?.count ?? 0) > 0;
  }

  /** 所有有帧的动画名（自动随机动作候选用） */
  names(): string[] {
    return Object.keys(this.anims).filter((k) => (this.anims[k]?.count ?? 0) > 0);
  }

  /** 切动画（同动画不重置进度，避免重复触发抖动） */
  play(name: string): void {
    const n = this.pick(name);
    if (n !== this.cur) {
      this.cur = n;
      this.idx = 0;
      this.acc = 0;
    }
  }

  /** 推进 dt(ms)，返回当前帧状态（无变化时返回同一对象可让调用方跳过 setState） */
  tick(dt: number): AnimState {
    const a = this.anims[this.cur];
    if (!a || a.count <= 0) return { anim: this.cur, index: 0 };

    const fps = Math.max(0.5, a.fps || 2);
    const frameMs = 1000 / fps;
    this.acc += dt;
    if (this.acc < frameMs) return { anim: this.cur, index: this.idx };

    const steps = Math.floor(this.acc / frameMs);
    this.acc -= steps * frameMs;
    let next = this.idx + steps;

    if (next >= a.count) {
      if (a.loop) {
        next %= a.count;
      } else {
        const nxt = a.next;
        if (nxt && (this.anims[nxt]?.count ?? 0) > 0) {
          this.cur = nxt;
          this.idx = 0;
          this.acc = 0;
          return { anim: this.cur, index: 0 };
        }
        next = a.count - 1; // 无 next：停在最后一帧
      }
    }
    this.idx = next;
    return { anim: this.cur, index: this.idx };
  }
}
