/**
 * sprite.tsx：sprite 帧集与渲染器（2026-11-30 形象资产库动态化）。
 *
 * 帧素材不再构建期内联 base64（那是「写死在代码里、会被 git 提交」的旧方案），
 * 改为运行时按 URL 加载：
 * - 帧图落数据目录 <dataDir>/media/pet/characters/<charId>/<n>.png（gitignore 已覆盖）
 * - 元数据走 kv pet-buddy/characters，服务端 /api/pet-buddy/asset 直出
 * - fetchFrames(charId) 异步拉帧 URL 列表；未就绪回退占位（透明 + 呼吸动画）
 * - 引擎只切 opacity（不切 src），帧层叠放常驻，切帧零闪烁
 *
 * 帧数不再写死 3 帧：动作引用不存在的帧位时 playAction 夹到最大帧（不崩）。
 */
import { useEffect, useState } from 'react';

/** 服务端直出帧 URL（charId 经 CHAR_ID_RE 白名单；frame 为 0-63 整数） */
export function frameUrl(charId: string, frameIdx: number): string {
  return `/api/pet-buddy/asset?char=${encodeURIComponent(charId)}&frame=${frameIdx}.png`;
}

/** 占位帧（1px 透明 gif；未就绪时用于占位，不闪白） */
const PLACEHOLDER =
  'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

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
      {/* 帧未就绪（frames 为空）时占位呼吸，避免空白 */}
      {frames.length === 0 && (
        <div className="pet-frame pet-frame-empty" style={{ backgroundImage: `url(${PLACEHOLDER})` }} />
      )}
    </div>
  );
}

/**
 * 运行时拉取某形象的帧 URL 列表。
 * 调用方（PetOne）在形象 id 变化时重新拉取；帧数动态。
 * 返回 Promise<string[]>（空数组 = 尚未加载，PetSprite 显示占位）。
 */
export async function fetchFrames(charId: string, count: number): Promise<string[]> {
  // count 由元数据帧数决定；此处先给占位数组，真实帧由服务端 asset 直出。
  // 服务端 asset 不校验形象存在（按文件是否存在返回），故直接生成 URL 数组。
  const urls: string[] = [];
  for (let i = 0; i < count; i += 1) urls.push(frameUrl(charId, i));
  return urls;
}

/**
 * React hook：按形象 id 加载帧 URL 列表（幂等去抖，未就绪回退 []）。
 * count 传 0 表示未知（返回空，等元数据到位再拉）。
 */
export function useFrames(charId: string, count: number): string[] {
  const [frames, setFrames] = useState<string[]>([]);
  useEffect(() => {
    if (!charId || !count) { setFrames([]); return; }
    let alive = true;
    void fetchFrames(charId, count).then((f) => { if (alive) setFrames(f); });
    return () => { alive = false; };
  }, [charId, count]);
  return frames;
}

/** 兼容旧引用：未知形象回退空帧（由调用方按动态帧数组渲染） */
export function framesOf(petId: string): string[] {
  // 旧代码用 framesOf(inst.id) 拿静态帧；现在改由调用方用 useFrames + count 动态加载。
  // 保留签名兼容，返回空（调用方接管）。
  return [];
}
