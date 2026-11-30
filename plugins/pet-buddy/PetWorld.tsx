/**
 * PetWorld：她的房间 / 海边（2026-11-30 世界层第一步）。
 *
 * 世界 = 一层自绘场景（CSS 画的墙/地板/家具/海天），桌宠实例落在场景里走动，
 * 点她依旧弹就地对话气泡（气泡 portal 到 overlay.root，z-index 高于场景）。
 *
 * 设计取舍：场景全用 CSS 图形（无图片资源、无外部依赖、体积零增长），
 * 换场景只是换 class；状态（当前世界）存 cap.kv，跨设备一致。
 * 后续要出更复杂的房间/地图时，替换本组件的场景 div 即可，桌宠与对话逻辑不用动。
 */
import type { SlotHostApi } from '@sdk';
import type { PetAction } from './actions';
import { PetOne } from './PetOne';
import { petNameOf, type PetConfig, type WorldId } from './store';

export interface PetWorldProps {
  cfg: PetConfig;
  narrow: boolean;
  actions: PetAction[];
  overlayRoot: HTMLElement | null;
  hostApi: SlotHostApi | null;
  hiding: boolean;
  resetSignal: number;
  onFound: (id: string) => void;
  onToggleHide: () => void;
  onWorld: (w: WorldId) => void;
  onHidePet: (id: string) => void;
  onDrop: (id: string, pos: { x: number; y: number }) => void;
  /** 双指缩放/菜单加减后落盘尺寸 */
  onResize: (id: string, size: number) => void;
  /** 形象帧数映射（characters 元数据），PetOne 动态加载帧 */
  frameCounts: Record<string, number>;
}

function RoomScene(): JSX.Element {
  return (
    <>
      <div className="pw-wall" />
      <div className="pw-wainscot" />
      <div className="pw-floor" />
      {/* 窗 + 月 */}
      <div className="pw-window">
        <div className="pw-moon" />
        <div className="pw-star s1" /><div className="pw-star s2" /><div className="pw-star s3" />
        <div className="pw-mullion" />
      </div>
      {/* 床 */}
      <div className="pw-bed">
        <div className="pw-bed-head" />
        <div className="pw-pillow" />
        <div className="pw-quilt" />
      </div>
      {/* 书桌 + 台灯 + 椅子 */}
      <div className="pw-desk" />
      <div className="pw-lamp"><span /></div>
      <div className="pw-chair" />
      {/* 地毯 + 盆栽 */}
      <div className="pw-rug" />
      <div className="pw-plant"><span className="pw-pot" /><span className="pw-leaf l1" /><span className="pw-leaf l2" /><span className="pw-leaf l3" /></div>
      {/* 墙上挂画 */}
      <div className="pw-frame" />
    </>
  );
}

function SeasideScene(): JSX.Element {
  return (
    <>
      <div className="pw-seaside-sky" />
      <div className="pw-sun" />
      <div className="pw-cloud c1" /><div className="pw-cloud c2" />
      <div className="pw-sea" />
      <div className="pw-wave w1" /><div className="pw-wave w2" />
      <div className="pw-sand" />
      <div className="pw-umbrella"><span className="pw-umbrella-pole" /></div>
      <div className="pw-towel" />
      <div className="pw-starfish" />
      <div className="pw-palm"><span className="pw-trunk" /><span className="pw-frond f1" /><span className="pw-frond f2" /><span className="pw-frond f3" /></div>
    </>
  );
}

const WORLD_TITLE: Record<Exclude<WorldId, 'desk'>, string> = {
  room: '见夏与见晚的房间',
  seaside: '海边的午后',
};

/** 场景插画（运行时资产：<数据目录>/media/pet/world/<scene>.jpg，由服务端端点直出）。
 *  图没生成/加载失败时自然透明，下面那层 CSS 场景照旧兜底。 */
const artUrl = (world: 'room' | 'seaside'): string => `/api/pet-buddy/world-art?scene=${world}`;

export function PetWorld(props: PetWorldProps): JSX.Element {
  const { cfg, narrow, actions, overlayRoot, hostApi, hiding, resetSignal, frameCounts } = props;
  const world = cfg.world === 'seaside' ? 'seaside' : 'room';
  const pets = cfg.instances.filter((i) => i.shown);
  const isRoom = world === 'room';

  return (
    <div className={`pet-world pet-world-${world}`} role="dialog" aria-label={WORLD_TITLE[world]}>
      <div className="pet-world-scenery" aria-hidden="true">
        {isRoom ? <RoomScene /> : <SeasideScene />}
      </div>
      <div
        className="pet-world-art"
        aria-hidden="true"
        style={{ backgroundImage: `url("${artUrl(world)}")` }}
      />
      <div className="pet-world-vignette" aria-hidden="true" />

      {pets.map((inst, idx) => (
        <PetOne
          key={inst.id}
          inst={inst}
          narrow={narrow}
          autoReact={cfg.autoReact}
          actions={actions}
          overlayRoot={overlayRoot}
          hostApi={hostApi}
          // 世界里给一个落在地面上的默认位（存档坐标是桌面坐标系，会飘在半空）
          initialPos={idx === 0 ? { x: 0.32, y: 0.66 } : { x: 0.62, y: 0.72 }}
          resetSignal={resetSignal}
          hiding={hiding}
          onFound={props.onFound}
          onToggleHide={props.onToggleHide}
          onWorld={props.onWorld}
          onHide={props.onHidePet}
          onDrop={props.onDrop}
          onResize={props.onResize}
          inWorld
          frameCount={frameCounts[inst.id] ?? 0}
        />
      ))}

      <div className="pet-world-bar">
        <span className="pet-world-title">
          {WORLD_TITLE[world]}
          <em>{pets.length ? `${pets.map((p) => petNameOf(p.id)).join(' · ')}在里面` : '她俩都收起来了'}</em>
        </span>
        <div className="pet-world-actions">
          <button type="button" onClick={() => props.onWorld(isRoom ? 'seaside' : 'room')}>
            {isRoom ? '去海边' : '回房间'}
          </button>
          <button type="button" className="primary" onClick={() => props.onWorld('desk')}>回桌面</button>
        </div>
      </div>
    </div>
  );
}
