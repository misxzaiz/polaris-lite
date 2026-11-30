/**
 * pet-buddy 客户端：形象资产库元数据（2026-11-30 形象动态化）。
 *
 * 形象元数据走服务端（kv pet-buddy/characters + 自有 HTTP 端点），
 * 客户端经 /api/pet-buddy/* 拉取/管理；帧图由 /api/pet-buddy/asset 直出。
 *
 * 与 store.ts 的配置（cap.kv config）分离：characters 是「形象资产库」，
 * config 是「每形象的显示/行为设置」，后者引用前者 id。
 */

export interface PetCharFrame {
  file: string;
  index: number;
}

export interface PetCharacter {
  id: string;
  name: string;
  builtin: boolean;
  frames: PetCharFrame[];
}

/** 内置兜底（服务端 seed 未跑时客户端也能展示双子名称） */
export const FALLBACK_CHARS: PetCharacter[] = [
  { id: 'jianxia', name: '见夏', builtin: true, frames: [] },
  { id: 'jianwan', name: '见晚', builtin: true, frames: [] },
];

/** 拉取形象列表（失败回退内置兜底，保证面板永远能列出双子） */
export async function fetchCharacters(api: unknown): Promise<PetCharacter[]> {
  // 用宿主 api dispatch 调自有端点？——宿主 dispatch 只支持 cap.kv 等 target。
  // 形象资产走自有 HTTP 端点，客户端用 fetch 直连（同源，cookie 自动带）。
  try {
    const r = await fetch('/api/pet-buddy/characters', { credentials: 'same-origin' });
    if (r.ok) {
      const j = (await r.json()) as { ok?: boolean; characters?: PetCharacter[] };
      if (Array.isArray(j.characters) && j.characters.length) return j.characters;
    }
  } catch { /* 服务端未就绪：兜底 */ }
  return FALLBACK_CHARS;
}

/** 帧图 URL（供 <img>/css background 使用） */
export function frameUrl(charId: string, frameIdx: number): string {
  return `/api/pet-buddy/asset?char=${encodeURIComponent(charId)}&frame=${frameIdx}.png`;
}
