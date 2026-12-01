/**
 * pet-buddy 客户端：形象资产库元数据（2026-11-30 重构：manifest 动画模型）。
 *
 * 形象 = 一个 manifest.json（数据目录 media/pet/characters/<id>/），内含若干动画；
 * 动画 = { frames 显式路径, fps, loop, next }。
 * 客户端只拿「元数据（动画名 + 帧数 + 播放参数）」，帧图由 /api/pet-buddy/asset 直出。
 *
 * 与 store.ts 的实例配置分离：assets 是「形象资产库」，store 是「每形象的显示/行为设置」。
 */

/** 动画帧数 + 播放参数（服务端 manifest 的投影，不含图片本体） */
export interface AnimMeta {
  /** 帧数（0 = 该动画暂无帧） */
  count: number;
  /** 帧率（帧/秒） */
  fps: number;
  /** 是否循环 */
  loop: boolean;
  /** 非循环动画播完后的下一个动画名（通常 'idle'） */
  next?: string;
}

export interface PetCharacter {
  id: string;
  name: string;
  builtin: boolean;
  /** 默认动画名（空 = 'idle'） */
  default: string;
  /** 角色卡（人设提示词；空 = 无预设人设，走通用默认） */
  persona: string;
  /** 默认实例参数（新建配置时取用；缺省 = 服务端内置默认） */
  instance: { x?: number; y?: number; scale?: number; shown?: boolean; walk?: boolean };
  /** 自动随机动作候选（空 = 所有非 idle/walk 动画） */
  autoActions: string[];
  canvas: { w: number; h: number };
  /** 动画名 → 元数据 */
  animations: Record<string, AnimMeta>;
  /** 多视图参考图（views/：角色设定图，不参与动画） */
  views?: { count: number };
}

/** 内置兜底（服务端不可用时的空占位：仅保证面板/桌宠不崩，不写死具体形象） */
export const FALLBACK_CHARS: PetCharacter[] = [
];

/** 拉取形象列表（失败回退空兜底：资产库在外部数据目录，代码不预置形象）。 */
export async function fetchCharacters(): Promise<PetCharacter[]> {
  try {
    const r = await fetch('/api/pet-buddy/characters', { credentials: 'same-origin' });
    if (r.ok) {
      const j = (await r.json()) as { ok?: boolean; characters?: PetCharacter[] };
      if (Array.isArray(j.characters) && j.characters.length) return j.characters;
    }
  } catch { /* 服务端未就绪：兜底 */ }
  return FALLBACK_CHARS;
}

/** 资产版本戳（cache-bust）：上传/删除/刷新时更新，URL 变化强制浏览器取新图 */
let assetsVersion = Date.now();
export function bumpAssetsVersion(): void { assetsVersion = Date.now(); }

/** 帧图 URL（按动画分组；i = 动画内下标，服务端按数字排序解析实际文件） */
export function frameUrl(charId: string, anim: string, frameIdx: number): string {
  return `/api/pet-buddy/asset?char=${encodeURIComponent(charId)}&anim=${encodeURIComponent(anim)}&i=${frameIdx}&v=${assetsVersion}`;
}

/** 某动画的完整帧 URL 列表 */
export function animFrames(char: PetCharacter, anim: string): string[] {
  const meta = char.animations?.[anim];
  if (!meta || !meta.count) return [];
  const out: string[] = [];
  for (let i = 0; i < meta.count; i += 1) out.push(frameUrl(char.id, anim, i));
  return out;
}

/** 该形象第一个有帧的动画名（用于预览/兜底） */
export function firstAnimOf(char: PetCharacter): string {
  const d = char.default || 'idle';
  if ((char.animations?.[d]?.count ?? 0) > 0) return d;
  const hit = Object.keys(char.animations ?? {}).find((k) => (char.animations[k]?.count ?? 0) > 0);
  return hit ?? d;
}

/**
 * 预览用动画：取帧数最多的那个（默认动画优先，同帧数时胜出）。
 * 迁移后 idle 往往只有 1 帧，若直接取 default 会「静帧不动」；hi 等动作帧更多，预览才看得见动画。
 */
export function previewAnimOf(char: PetCharacter): string {
  const d = char.default || 'idle';
  const names = [d, ...Object.keys(char.animations ?? {}).filter((k) => k !== d)];
  let best = d;
  let bestCount = 0;
  for (const n of names) {
    const c = char.animations?.[n]?.count ?? 0;
    if (c > bestCount) { best = n; bestCount = c; }
  }
  return best;
}

/* ---------------- 资产库管理（写操作走 HTTP，同源 cookie） ---------------- */

async function sendJson(
  url: string,
  body: unknown,
  method = 'POST',
): Promise<{ ok: boolean; error?: string }> {
  try {
    const r = await fetch(url, {
      method,
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: method === 'DELETE' ? undefined : JSON.stringify(body),
    });
    if (r.ok) return { ok: true };
    const j = (await r.json().catch(() => ({}))) as { error?: string };
    return { ok: false, error: j.error ?? `HTTP ${r.status}` };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : '网络错误' };
  }
}

/** 注册形象 */
export function createCharacter(id: string, name: string): Promise<{ ok: boolean; error?: string }> {
  return sendJson('/api/pet-buddy/characters', { id, name });
}

/** 删除形象（服务端级联清帧文件） */
export function deleteCharacter(id: string): Promise<{ ok: boolean; error?: string }> {
  return sendJson(`/api/pet-buddy/characters/${encodeURIComponent(id)}`, null, 'DELETE');
}

/** 上传一帧到指定动画（base64 PNG） */
export function uploadFrame(
  charId: string,
  anim: string,
  index: number,
  base64: string,
): Promise<{ ok: boolean; error?: string }> {
  return sendJson(
    `/api/pet-buddy/characters/${encodeURIComponent(charId)}/frame`,
    { anim, index, data: base64 },
  );
}


/** 多视图参考图 URL（i = views 内下标；带版本戳，防浏览器旧缓存） */
export function viewUrl(charId: string, i: number): string {
  return `/api/pet-buddy/view?char=${encodeURIComponent(charId)}&i=${i}&v=${assetsVersion}`;
}

/** 上传一张多视图参考图（base64 PNG） */
export function uploadView(
  charId: string,
  base64: string,
): Promise<{ ok: boolean; error?: string }> {
  return sendJson(
    `/api/pet-buddy/characters/${encodeURIComponent(charId)}/view`,
    { data: base64 },
  );
}

/** 删除一张多视图参考图（服务端自动重排序号） */
export async function removeView(
  charId: string,
  i: number,
): Promise<{ ok: boolean; error?: string }> {
  try {
    const r = await fetch(
      `/api/pet-buddy/characters/${encodeURIComponent(charId)}/view/${i}`,
      { method: 'DELETE', credentials: 'same-origin' },
    );
    const j = (await r.json().catch(() => ({}))) as { ok?: boolean; error?: string };
    if (r.ok && j.ok) return { ok: true };
    return { ok: false, error: j.error ?? `HTTP ${r.status}` };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/** 文件 → base64（不含 data: 前缀） */
export async function fileToBase64(file: File): Promise<string> {
  const buf = await file.arrayBuffer();
  const bytes = new Uint8Array(buf);
  let bin = '';
  // 分块避免 String.fromCharCode 参数过多导致栈溢出（大图必踩）
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(bin);
}
