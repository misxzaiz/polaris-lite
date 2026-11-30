/**
 * pet-buddy 插件：全局桌宠（2026-11-30 多实例 + 世界层）。
 *
 * 一个或多个小人形象在应用任意位置活动：
 * - 挂宿主 overlay-global 容器（插件 CSS 禁 fixed 的合规路径）
 * - 形象 = 见夏「披外套JK酷飒版」/ 见晚「披毛绒外套白金格纹」设定卡 sprite
 *   （3 帧打招呼，pet-sprite skill 管线产物，构建期内联 base64）
 * - 多实例同屏：store 里按 id 分片（显隐/坐标/尺寸/游走/层次/角色卡/记忆/模型/工作区），
 *   见夏见晚各自独立聊天、各自游走，互不干扰
 * - 世界层：房间 / 海边两个自绘场景（CSS 图形），小人落在场景里走动
 * - 动作系统（actions.ts）：声明式脚本，AI 经 pet_action 工具注册，客户端按脚本播放
 * - 躲猫猫：全局开启后小人缩小伪装，点中即算找到（得分存 kv）
 * - 层次：front=浮在内容上 / behind=磨砂横条压在下半身、视觉藏到文字后
 * - 无白圈：统一走透明帧 PetSprite + drop-shadow
 * - auto 触发：setup 订阅 cap.ai.chat:event，message.done 经 autoBus 通知各实例播 auto 动作
 */
import { useEffect, useRef, useState } from 'react';
import type { LitePlugin, SlotHostApi } from '@sdk';
import { getIsNarrow, subscribeNarrow } from '../shell-chrome/narrowBridge';
import { emitAutoReact } from './autoBus';
import { fetchActions, type PetAction } from './actions';
import { fetchCharacters, type PetCharacter } from './characters';
import {
  createDefaultConfig, loadConfig, loadPositions, petNameOf, saveConfig, savePosition,
  setCharacterNames, subscribeConfig, subscribeReset, setPetApi, type PetConfig, type WorldId,
} from './store';
import { PetOne } from './PetOne';
import { PetWorld } from './PetWorld';
import { PetSettingsPanel } from './Panel';
import './pet.css';

/** 宿主 api 引用（setup 注入；agent-bash 教训：漏注入=死代码消除） */
const hostApiRef: { current: SlotHostApi | null } = { current: null };

type Pos = { x: number; y: number };
type PosMap = Record<string, Pos>;

const WORLD_LABEL: Record<WorldId, string> = { desk: '桌面', room: '房间', seaside: '海边' };

function PetBuddy(): JSX.Element {
  const [narrow, setNarrow] = useState(getIsNarrow());
  const [cfg, setCfg] = useState<PetConfig>(createDefaultConfig);
  const [actions, setActions] = useState<PetAction[]>([]);
  const [characters, setCharacters] = useState<PetCharacter[]>([]);
  const [positions, setPositions] = useState<PosMap>({});
  const [overlayRoot, setOverlayRoot] = useState<HTMLElement | null>(null);
  const [resetSignal, setResetSignal] = useState(0);
  const [hiding, setHiding] = useState(false);
  const [toast, setToast] = useState('');
  const positionsRef = useRef<PosMap>({});
  positionsRef.current = positions;

  // 挂载：窄屏订阅 + 配置订阅 + 归位订阅 + 恢复存档 + 拉动作表（30s 轮询感知 AI 注册）
  useEffect(() => {
    setOverlayRoot(document.getElementById('plite-overlay-root'));
    const offNarrow = subscribeNarrow(setNarrow);
    const offCfg = subscribeConfig(setCfg);
    const offReset = subscribeReset(() => setResetSignal((n) => n + 1));
    void loadConfig().then(setCfg);
    // 坐标存档是异步到的：到货后发一次归位信号，让已挂载的实例立刻走到存档位
    void loadPositions().then((p) => { setPositions(p); setResetSignal((n) => n + 1); });

    const api: unknown = hostApiRef.current;
    let stop = false;
    const pull = (): void => { void fetchActions(api).then((a) => { if (!stop) setActions(a); }); };
    pull();
    // 形象资产库：拉取后注入名字映射（petNameOf 用），帧数由 characters 元数据决定
    const pullChars = (): void => {
      void fetchCharacters(api).then((cs) => {
        if (stop) return;
        setCharacters(cs);
        setCharacterNames(cs);
      });
    };
    pullChars();
    const timer = setInterval(pull, 30_000);
    return () => { stop = true; clearInterval(timer); offNarrow(); offCfg(); offReset(); };
  }, []);

  // toast 自动消失
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(''), 1600);
    return () => clearTimeout(t);
  }, [toast]);

  const patch = (next: Partial<PetConfig>): void => {
    setCfg((prev) => {
      const merged = { ...prev, ...next };
      void saveConfig(merged);
      return merged;
    });
  };

  const patchInstance = (id: string, next: Partial<PetConfig['instances'][number]>): void => {
    setCfg((prev) => {
      const merged = { ...prev, instances: prev.instances.map((i) => (i.id === id ? { ...i, ...next } : i)) };
      void saveConfig(merged);
      return merged;
    });
  };

  const onDrop = (id: string, pos: Pos): void => {
    const prev = positionsRef.current;
    setPositions({ ...prev, [id]: pos });
    void savePosition(id, pos, prev);
  };

  const onFound = (id: string): void => {
    setCfg((prev) => {
      const merged = { ...prev, foundScore: prev.foundScore + 1 };
      void saveConfig(merged);
      return merged;
    });
    setToast(`找到${petNameOf(id)}啦，+1`);
  };

  const toggleHide = (): void => {
    const next = !hiding;
    setHiding(next);
    setToast(next ? '她们藏起来啦，找找看' : '躲猫猫结束');
  };

  const setWorld = (w: WorldId): void => {
    setHiding(false);
    patch({ world: w });
    if (w !== 'desk') setToast(`进入${WORLD_LABEL[w]}（点她可以聊天）`);
  };

  const shown = cfg.instances.filter((i) => i.shown);

  // 形象帧数映射（characters 元数据）；未拉到前默认 3 帧（内置双子种子）
  const frameCounts: Record<string, number> = {};
  for (const c of characters) frameCounts[c.id] = c.frames?.length ?? 0;
  const frameCountOf = (id: string): number => frameCounts[id] ?? (id === 'jianxia' || id === 'jianwan' ? 3 : 0);

  return (
    <>
      {cfg.world !== 'desk' ? (
        <PetWorld
          cfg={cfg}
          narrow={narrow}
          actions={actions}
          overlayRoot={overlayRoot}
          hostApi={hostApiRef.current}
          hiding={hiding}
          resetSignal={resetSignal}
          onFound={onFound}
          onToggleHide={toggleHide}
          onWorld={setWorld}
          onHidePet={(id) => patchInstance(id, { shown: false })}
          onDrop={onDrop}
          onResize={(id, size) => patchInstance(id, { size })}
          frameCounts={frameCounts}
        />
      ) : (
        <>
          {shown.map((inst) => (
            <PetOne
              key={inst.id}
              inst={inst}
              narrow={narrow}
              autoReact={cfg.autoReact}
              actions={actions}
              overlayRoot={overlayRoot}
              hostApi={hostApiRef.current}
              initialPos={positions[inst.id] ?? null}
              resetSignal={resetSignal}
              hiding={hiding}
              onFound={onFound}
              onToggleHide={toggleHide}
              onWorld={setWorld}
              onHide={(id) => patchInstance(id, { shown: false })}
              onDrop={onDrop}
              onResize={(id, size) => patchInstance(id, { size })}
              frameCount={frameCountOf(inst.id)}
            />
          ))}
          {shown.length === 0 && (
            <button
              className="pet-dock"
              onClick={() => cfg.instances.forEach((i) => patchInstance(i.id, { shown: true }))}
              aria-label="展开桌宠"
              title="展开桌宠"
            >
              🐾
            </button>
          )}
        </>
      )}
      {toast && <div className="pet-toast">{toast}</div>}
    </>
  );
}

/* ---------------- 插件声明 ---------------- */

export const petBuddyPlugin: LitePlugin = {
  manifest: {
    id: 'pet-buddy',
    name: '桌宠',
    version: '0.6.0',
    capabilities: ['cap.kv', 'cap.model.admin'],
    provides: [],
    events: ['cap.ai.chat:event'],
    contributes: {
      // 桌宠以 overlay 挂件身份常驻：经 containers 契约贡献 overlay 容器组件，
      // 宿主 SlotLayout 若无此容器则静默不渲染（不破可用性）。
      containers: [{ container: 'overlay-global', component: 'PetBuddy', order: 1 }],
      // 管理面板：每个形象的显隐/大小/游走/层次/角色卡/记忆/模型/工作区 + 世界 + 得分
      slots: [{ slot: 'panel', component: 'PetSettingsPanel', order: 52, title: '桌宠' }],
    },
  },
  setup(api: SlotHostApi) {
    hostApiRef.current = api;
    setPetApi(api);
    // 对话结束自动触发：与 app-updater 同一 envelope（{source, kind, payload}，
    // 无 source 不认），只认 message.done；stream.error 不触发（避免半截回复误触发）。
    api.listen('cap.ai.chat:event', (raw) => {
      const env = raw as { source?: string; kind?: string } | null;
      if (!env?.source || env.kind !== 'message.done') return;
      emitAutoReact();
    });
  },
};

export { PetBuddy, PetSettingsPanel };

export default petBuddyPlugin;
