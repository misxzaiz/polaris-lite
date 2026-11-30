/**
 * sprite.tsx：sprite 帧集与渲染器（2026-11-30 多形象分片）。
 *
 * 帧素材构建期内联 base64（产物自足、不依赖外部图）：
 * - 见夏：披外套 JK 酷飒版（黑波波头 + 金月牙发卡 + 西装披肩不穿袖 + 格纹裙）
 * - 见晚：披毛绒外套白金格纹妹妹版（天蓝星发卡 + 白毛绒披肩 + 白金格纹）
 * 两套均 3 帧（0 垂手 1 举手 2 挥动），160×160 对齐、透明底、约 4KB/帧。
 *
 * 引擎只切 opacity（不切 src），帧层叠放常驻，切帧零闪烁；呼吸动画挂在容器上。
 */
import hi0 from './frames/hi-0.png';
import hi1 from './frames/hi-1.png';
import hi2 from './frames/hi-2.png';
import jw0 from './frames/jianwan-0.png';
import jw1 from './frames/jianwan-1.png';
import jw2 from './frames/jianwan-2.png';

export const FRAME_SETS: Record<string, string[]> = {
  jianxia: [hi0, hi1, hi2],
  jianwan: [jw0, jw1, jw2],
};

/** 按形象 id 取帧集（未知形象回退见夏，保证不空渲染） */
export function framesOf(petId: string): string[] {
  return FRAME_SETS[petId] ?? FRAME_SETS.jianxia;
}

export interface PetSpriteProps {
  frameIdx: number;
  size: number;
  frames: string[];
}

/** 透明帧渲染器（无白圈；drop-shadow 只作用于非透明像素） */
export function PetSprite({ frameIdx, size, frames }: PetSpriteProps): JSX.Element {
  return (
    <div className="pet-sprite" style={{ width: size, height: size }}>
      {frames.map((f, i) => (
        <div
          key={i}
          className="pet-frame"
          style={{ backgroundImage: `url(${f})`, opacity: i === frameIdx ? 1 : 0 }}
        />
      ))}
    </div>
  );
}
