/**
 * sprite.tsx：sprite 帧渲染器（2026-11-30 重构）。
 *
 * 帧素材是运行时资产（数据目录 media/pet/characters/<id>/<anim>/<n>.png），
 * 不写死在代码里、不提交 git，由 /api/pet-buddy/asset 直出。
 *
 * 渲染策略：把当前动画的所有帧层叠常驻，只切 opacity —— 切帧零闪烁、零重绘。
 * 帧列表为空（资产未就绪）时显示透明占位，避免闪白。
 */

/** 占位帧（1px 透明 gif） */
const PLACEHOLDER =
  'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

export interface PetSpriteProps {
  frames: string[];
  index: number;
  size: number;
}

/** 透明帧渲染器（无白圈；drop-shadow 由外层 CSS 只作用于非透明像素） */
export function PetSprite({ frames, index, size }: PetSpriteProps): JSX.Element {
  return (
    <div className="pet-sprite" style={{ width: size, height: size }}>
      {frames.map((f, i) => (
        <div
          key={`${f}#${i}`}
          className="pet-frame"
          style={{ backgroundImage: `url("${f}")`, opacity: i === index ? 1 : 0 }}
        />
      ))}
      {frames.length === 0 && (
        <div className="pet-frame pet-frame-empty" style={{ backgroundImage: `url(${PLACEHOLDER})` }} />
      )}
    </div>
  );
}
