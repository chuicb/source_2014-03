// ===========================================================================
// effectSetPlayer.ts — EffectSet 播放排程層（⑨：PlayEffectSet → EffectSetInstance
//   四相幀迴圈 + 位置/縮放/旋轉合成 + camera shake 派發）
//
// 權威引證（X2Lib/X2EffectSet.cpp / .h；行號 grep 實測）：
//   - 四相順序：OnFrameMove = CreateEffect → DeleteEffect → UpdateEffect →
//     StartCameraShake（cpp:65-72，各相 :76/:963/:1260/:1585）
//   - PlayEffectSet：cpp:1800 起（templet 缺/null unit → INVALID :1810-1817、
//     hyper/powerRate/lifeTime/scale 寫入 :1866-1869、非 custom →
//     m_vPosition=owner.GetPos() :1904、custom → rot/dir + GetZVector :1900-1901）
//   - CreateEffect：instance.tick 先行（h:562 elapsed+=dt）→ 逐 effect：
//     bTraceTargetDead 翻轉 :119（僅 START_WHEN_TRACE_TARGET_DEAD 效果觸發）、
//     時間門 :113-181（flip :113-121、!useAnimationTiming →
//     ESTT_CUSTOM :131-134、CUSTOM elapsed :179、start+delay==0 立即）、
//     created=true :187、無旗標跳過 :189-193、LIMIT_DISTANCE :195-215
//     （sq>0 :197 且 myUnit d²過遠 :208 → 跳過）、
//     pos/rot/scale 合成 :217-219、powerRate :234-271（<0 → owner.GetPowerRate、
//     ×= powerRateScale）、ET 派發（damage :231-355、mesh :356-556、
//     particle :557-780；particle rot≠0 → SetAxisAngle+SetAddRotate :571-576）、
//     EffectInstance 登記 :825/:879/:955、BONE_TRACE_TARGET_MESH → targetMesh
//     註冊 :828-844（damage）/:902-918（mesh；particle 不註冊）
//   - DeleteEffect：targetMesh 死 → 殺 :992-1004、TRACE_UNIT_DIE（Always.h:1652 活）
//     :1005-1016、game 模式 owner 失效 → 殺 :1032-1044、DELETE_SHAKE_COUNT
//     （curr>=count → 殺 :1061-1063；traceTarget isRight 翻轉 → ++curr :1068-1091）、
//     lifeTime>0 且 elapsed>lifeTime → 殺 :1112-1114、存活 = 尚有未建 effect
//     :1128-1135 或存在 alive && !PASSIVE_EFFECT 的 EffectInstance
//     （逐型 sink.isLive 輪詢 :1141-1241）→ 否則實例死 :1243
//   - UpdateEffect：trace||traceMore||traceMatrix 才更新 :1287-1292、
//     targetMesh 失效 → break（整輪中止）:1305-1311、GetEffectPosition :1299 →
//     sink.setPosition(pos, traceMore, traceMore) :1322+、traceMatrix →
//     GetCombineMatrix → SetUseDXMatrix :1416+
//   - StartCameraShake：無 game（inGame=false）→ return :1588-1589、
//     done[i] 跳過 :1613、時間門 :1619-1675（**直接用 templet
//     eEventTimerType，不做 useAnimationTiming coercion** :1627；
//     CUSTOM elapsed :1671）、done=true :1681、
//     距離門 :1681-1688（EFFECTSET_CAMERASHAKE_DISTANCE_IGNORE 活 Always.h:1189：
//     d²<sq 或 sq==IGNORE 才發；FIX_OBSERVER_MODE_CRASH 活 → myUnit null 不發）、
//     9 型派發 :1690-1745（Up/Down/UpDown(+NoReset)/Left/Right/LeftRight
//     (+NoReset)/Random :1696-1745）
//   - GetEffectPosition :2759（custom :2777、ESM_GAME traceTarget :2801 /
//     owner :2843（MODIFY_GET_BONE_POS 活：bone 找不到 → head :2854-2858）、
//     ESM_FIELD :2905）；offset SetEffectSetOffset :3563-3648（X→dirXZ 正規化
//     ×±isRight、Y 平移、Z→zVector×z；SERV_ 分支不編譯 → client 只有
//     owner/square 路徑）
//   - GetEffectScale :2964-2997（scale.x≠0 才整組乘、scaleOnLeft.x≠0 && !isRight、
//     damageEffectScale || (applyInstanceScale && 非 DAMAGE) → ×instance.scale）、
//     GetEffectRotation :2999-3058（rotateRel + applyUnitRotation → unitRot、
//     :3022 +localRotateDegree :3055；**mirror 分支 SERV_ 服務端不編譯**）、
//     GetUnitRotation :3060-3136、IsUnitRight :3138-3176、
//     GetZVector :3236-3258（(x,y,z)→(-z,0,x)，y≠0 才 normalize）
//   - ctor 預設 :2640-2748（delay0/powerRateScale1/scale(1,1,1)/
//     useAnimationTiming=true/currDeleteShakeCount0/boneTraceScale(1,1,1)）、
//     created/shakeDone 依 templet 尺寸 :2725-2742
//   - build flags（grep 實測全活）：MODIFY_CREATE_EFFECT_SET_LIMIT_DISTANCE
//     Always.h:1263、EFFECTSET_CAMERASHAKE_DISTANCE_IGNORE :1189、
//     MODIFY_EFFECT_SET_TRACE_BONE :1725、FIX_BONE_TRACE_TARGET_MESH_UNIT_TRACE
//     :31、MODIFY_GET_BONE_POS :2118、TRACE_UNIT_DIE_DELETE_EFFECTSET :1652、
//     ARA_CHANGE_CLASS_FIRST :2068、FIX_EFFECT_SCALE_BY_UNIT_SCALE :40、
//     RIDING_SYSTEM :1847、X2OPTIMIZE_EFFECTSET_NULL_CHECK_BUG_FIX KTDX.h:363
//
// 抽象：C++ 直呼 g_pX2Game/g_pData/單位物件 → 本層改注入
//   UnitView（單位外觀）/ EffectSink（effect 建立與輪詢）/ CameraSink（shake）
//   / EffectSetWorld（myUnitPos + inGame）；UI 頻道不需 inGame、GAME 頻道與
//   shake 相需要。pet（ESM_COMMON）、riding pet 動畫時鐘、EFFECT_TOOL、
//   ADD_RENA firstAttack、USE_SUB_ATTACK_LIST_SET 遊戲整合為後續 hook。
// ===========================================================================

import type {
  EffectSetEffect,
  EffectSetCameraShake,
  EffectSetTemplet,
  EffectSetEffectType,
  EffectSetShakeType,
} from './effectSet.js';
import { IGNORE_DISTANCE } from './effectSet.js';

export type Vec3 = { x: number; y: number; z: number };

export const v3 = (x = 0, y = 0, z = 0): Vec3 => ({ x, y, z });
const add = (a: Vec3, b: Vec3): Vec3 => ({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z });
const sub = (a: Vec3, b: Vec3): Vec3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const mul = (a: Vec3, s: number): Vec3 => ({ x: a.x * s, y: a.y * s, z: a.z * s });
const distSq = (a: Vec3, b: Vec3): number => {
  const d = sub(a, b);
  return d.x * d.x + d.y * d.y + d.z * d.z;
};
const eq0 = (a: Vec3): boolean => a.x === 0 && a.y === 0 && a.z === 0;
/** X2EffectSet.cpp:3236-3258 GetZVector：(x,y,z)→(-z,0,x)；原 y≠0 → normalize */
export function getZVector(dir: Vec3): Vec3 {
  const z: Vec3 = { x: dir.z === 0 ? 0 : -dir.z, y: 0, z: dir.x }; // 避 -0
  if (dir.y !== 0) {
    const len = Math.hypot(z.x, z.y, z.z);
    if (len > 0) return mul(z, 1 / len);
  }
  return z;
}

// ===== 注入介面 =====

/** 單位外觀（owner / traceTarget / field square 共用） */
export interface UnitView {
  readonly pos: Vec3;
  readonly landPos: Vec3;
  /** ESM_GAME: GetRotateDegree；ESM_FIELD: GetDirDegree */
  readonly rotateDegree: Vec3;
  /** offset X 用（正規化前可帶 y） */
  readonly dirVector: Vec3;
  /** offset Z 用（GetZVector 結果） */
  readonly zVector: Vec3;
  readonly isRight: boolean;
  /** DELETE_SHAKE_COUNT 翻轉偵測（:1068-1091）；缺省視為不翻轉 */
  readonly isRightBefore?: boolean;
  /** trace target 死亡判定（:117-121） */
  readonly hp?: number;
  /** XSkinAnim GetNowAnimationTime（ESTT_ANIM 時鐘） */
  readonly animTime?: number;
  /** 單位是否仍存在（weak optr 失效 → 實例死 :1032-1044）；缺省 true */
  readonly alive?: boolean;
  /** GetPowerRate（damage powerRate<0 決議 :246-250） */
  readonly powerRate?: number;
  /** GetScaleByUnit（FIX_EFFECT_SCALE_BY_UNIT_SCALE traceMatrix 除法） */
  readonly scaleByUnit?: Vec3;
  /** MODIFY_GET_BONE_POS：null → 調用端回退 headBonePos（:2854-2858） */
  bonePos?(name: string): Vec3 | null;
  headBonePos?(): Vec3;
  weaponBonePos?(weaponIndex: number, boneName: string, modelIndex: number): Vec3;
  /** RIDING_SYSTEM（Always.h:1847）：騎乘中 → ESTT_ANIM 改用其 animTime（:154-158） */
  readonly ridingOn?: boolean;
  readonly ridingPetAnimTime?: number;
}

export interface SpawnRequest {
  /** hyper 且 HYPER_NAME 非空 → 已換名（:281-292 等） */
  name: string;
  pos: Vec3;
  rotation: Vec3;
  scale: Vec3;
  /** owner/field 的 land y；sink 依其粒子/網格 templet 的 useLand 決定採用 */
  landY?: number;
  /** ET_DAMAGE_EFFECT 專用 powerRate */
  powerRate?: number;
  setOverUI?: boolean;
}

export type EffectChannel =
  | 'DAMAGE'
  | 'MESH_UI_MAJOR'
  | 'MESH_UI_MINOR'
  | 'MESH_GAME_MAJOR'
  | 'MESH_GAME_MINOR'
  | 'PARTICLE_UI_MAJOR'
  | 'PARTICLE_UI_MINOR'
  | 'PARTICLE_GAME_MAJOR'
  | 'PARTICLE_GAME_MINOR';

export function channelOf(et: EffectSetEffectType): EffectChannel | null {
  switch (et) {
    case 'ET_DAMAGE_EFFECT': return 'DAMAGE';
    case 'ET_MESH_PLAYER_UI_MAJOR': return 'MESH_UI_MAJOR';
    case 'ET_MESH_PLAYER_UI_MINOR': return 'MESH_UI_MINOR';
    case 'ET_MESH_PLAYER_GAME_MAJOR': return 'MESH_GAME_MAJOR';
    case 'ET_MESH_PLAYER_GAME_MINOR': return 'MESH_GAME_MINOR';
    case 'ET_PARTICLE_UI_MAJOR': return 'PARTICLE_UI_MAJOR';
    case 'ET_PARTICLE_UI_MINOR': return 'PARTICLE_UI_MINOR';
    case 'ET_PARTICLE_GAME_MAJOR': return 'PARTICLE_GAME_MAJOR';
    case 'ET_PARTICLE_GAME_MINOR': return 'PARTICLE_GAME_MINOR';
    default: return null;
  }
}

/** effect 建立/輪詢/逐幀外觀（C++ 各 CreateSequence/CreateInstance 對位） */
export interface EffectSink {
  createDamageEffect(req: SpawnRequest): number | null;
  createMeshPlayer(channel: EffectChannel, req: SpawnRequest): number | null;
  createParticleSequence(channel: EffectChannel, req: SpawnRequest): number | null;
  /** 建立後統一 SetScale/ScaleFactor（traceMatrix 除法已由播放器算好） */
  setScale(channel: EffectChannel, handle: number, scale: Vec3): void;
  /** particle rot≠0 → SetAxisAngle+SetAddRotate（:571-576） */
  setParticleRotation?(handle: number, rot: Vec3): void;
  isLive(channel: EffectChannel, handle: number): boolean;
  /** UpdateEffect：trace 類逐幀搬移（particle 帶 traceMore 兩旗 :1320） */
  setPosition(channel: EffectChannel, handle: number, pos: Vec3, traceMore: boolean): void;
  /** TRACE_MATRIX：目標網格合成矩陣（16 列主序）→ SetUseDXMatrix（:1416+） */
  getTargetMeshMatrix?(targetMesh: TargetMeshRef): number[] | null;
  setEffectMatrix?(channel: EffectChannel, handle: number, m: number[]): void;
  /** MODIFY_EFFECT_SET_TRACE_BONE：目標網格上的 effect 位置（:2766-2775） */
  getTargetMeshEffectPos?(targetMesh: TargetMeshRef, data: EffectSetEffect): Vec3 | null;
  /** 目標網格旋轉（GetEffectRotation :3007-3014）；null → 回退 unitRot */
  getTargetMeshRotate?(targetMesh: TargetMeshRef): Vec3 | null;
}

/** CKTDGCamera 9 型 shake（KTDGCamera.h:8-24 SHAKE_TYPE 對位） */
export interface CameraSink {
  upCrash(speed: number, accel: number): void;
  downCrash(speed: number, accel: number): void;
  upDown(gap: number, time: number, timeGap: number): void;
  upDownNoReset(gap: number, time: number): void;
  leftCrash(speed: number, accel: number): void;
  rightCrash(speed: number, accel: number): void;
  leftRight(gap: number, time: number, timeGap: number): void;
  leftRightNoReset(gap: number, time: number): void;
  random(
    eyeCount: number, eyeSpeedMin: number, eyeSpeedMax: number,
    eyeRangeMin: number, eyeRangeMax: number,
    lookCount: number, lookSpeedMin: number, lookSpeedMax: number,
    lookRangeMin: number, lookRangeMax: number,
    fixedLook: boolean,
  ): void;
}

export interface EffectSetWorld {
  sink: EffectSink;
  camera?: CameraSink | null;
  /** g_pX2Game 存在（GAME 頻道 spawn + shake 相；field=false） */
  inGame?: boolean;
  /** GetMyUnit pos（LIMIT :206-208、shake 距離 :1683）；null → 門不生效 */
  myUnitPos?: Vec3 | null;
}

export interface TargetMeshRef {
  channel: EffectChannel;
  handle: number;
}

// ===== 實例 =====

/** C++ EffectInstance（h:430+ 等）：已建 effect 的 handle 記錄 */
interface LiveEffect {
  data: EffectSetEffect;
  channel: EffectChannel;
  handle: number;
  alive: boolean;
}

export interface PlayOptions {
  owner: UnitView;
  /** ESM_FIELD：owner 為 square 單位（bone/land/pos/dirDegree）；預設 ESM_GAME */
  field?: boolean;
  traceTarget?: UnitView | null;
  hyper?: boolean;
  /** PlayEffectSet 預設 -1（:1817 参数）→ ctor 0 後被覆寫 */
  powerRate?: number;
  lifeTime?: number;
  scale?: Vec3;
  customPosition?: boolean;
  position?: Vec3;
  rotationDegree?: Vec3;
  dirVector?: Vec3;
  delayTime?: number;
  useAnimationTiming?: boolean;
}

export class EffectSetInstance {
  readonly templet: EffectSetTemplet;
  readonly handle: number;
  readonly mode: 'game' | 'field';
  readonly owner: UnitView;
  readonly traceTarget: UnitView | null;

  hyper = false; // ctor :2645
  customPosition = false; // :2646
  position = v3(0, 0, 0); // :2647
  rotationDegree = v3(0, 0, 0); // :2648
  dirVector = v3(0, 0, 0); // :2649
  zVector = v3(0, 0, 0); // :2650
  delayTime = 0; // :2651
  powerRate = 0; // :2652（play 以 -1 覆寫 :1877）
  powerRateScale = 1; // :2653
  lifeTime = 0; // :2654（play 預設 -1 覆寫 :1878）
  scale = v3(1, 1, 1); // :2655
  damageEffectScale = false; // :2656
  prevElapsedTime = 0; // :2664
  elapsedTime = 0; // :2665
  useAnimationTiming = true; // :2666（ctor）
  currDeleteShakeCount = 0; // :2668
  localRotateDegree = v3(0, 0, 0); // :2696
  targetMesh: TargetMeshRef | null = null; // :2701（MODIFY_EFFECT_SET_TRACE_BONE）
  isTargetMeshRight = false; // :2707（SERV 用，client 註冊時仍寫）
  boneTraceTargetMeshScale = v3(1, 1, 1); // :2746（FIX_EFFECT_SCALE）
  createEffectSetTraceUnit = false; // :2683（TRACE_UNIT_DIE 開關）
  traceUnitDieDeleteEffectSet = true; // :2684

  readonly created: boolean[]; // :2725-2731
  readonly shakeDone: boolean[]; // :2737-2742
  readonly liveEffects: LiveEffect[] = [];
  alive = true;

  constructor(templet: EffectSetTemplet, handle: number, opts: PlayOptions) {
    this.templet = templet;
    this.handle = handle;
    this.mode = opts.field ? 'field' : 'game';
    this.owner = opts.owner;
    this.traceTarget = opts.traceTarget ?? null;
    this.hyper = opts.hyper ?? false; // :1866
    this.powerRate = opts.powerRate ?? -1; // :1867（PlayEffectSet 預設 -1）
    this.lifeTime = opts.lifeTime ?? -1; // :1868
    this.scale = opts.scale ? { ...opts.scale } : v3(1, 1, 1); // :1869
    this.delayTime = opts.delayTime ?? 0;
    this.useAnimationTiming = opts.useAnimationTiming ?? true;
    this.customPosition = opts.customPosition ?? false; // :1881
    if (this.customPosition) {
      this.position = opts.position ? { ...opts.position } : v3(); // :1884
      this.rotationDegree = opts.rotationDegree ? { ...opts.rotationDegree } : v3(); // :1885
      this.dirVector = opts.dirVector ? { ...opts.dirVector } : v3(); // :1886
      this.zVector = getZVector(this.dirVector); // :1901 GetZVector
    } else {
      this.position = { ...opts.owner.pos }; // :1904 凍結於播放點
    }
    this.created = new Array(templet.effects.length).fill(false);
    this.shakeDone = new Array(templet.cameraShakes.length).fill(false);
  }

  /** h:564-566 */
  tick(dt: number): void {
    this.prevElapsedTime = this.elapsedTime;
    this.elapsedTime += dt;
  }

  // ---- ESTT_ANIM 時鐘：m_pXSkinAnim=owner 的 skinAnim（:143-177；
  //      pet :145 / riding :154 分支 → UnitView.ridingOn 覆蓋；traceTarget 不參與） ----
  animClock(): number {
    const o = this.owner;
    if (o.ridingOn && o.ridingPetAnimTime !== undefined) return o.ridingPetAnimTime; // :154-158
    return o.animTime ?? 0; // :160-166（X2OPTIMIZE null check 活）
  }

  // ---- IsUnitRight :3138-3176 ----
  isUnitRight(): boolean {
    if (this.mode === 'game') {
      if (this.traceTarget) return this.traceTarget.isRight;
      return this.owner?.isRight ?? false;
    }
    return this.owner?.isRight ?? false;
  }

  // ---- GetUnitRotation :3060-3136 ----
  unitRotation(data: EffectSetEffect | null): Vec3 {
    if (data === null) return v3(); // :3065-3068
    if (this.customPosition) return this.rotationDegree; // :3070-3073
    if (this.mode === 'game') {
      if (this.traceTarget) return this.traceTarget.rotateDegree; // :3086-3088
      return this.owner?.rotateDegree ?? v3(); // :3089-3092
    }
    return this.owner?.rotateDegree ?? v3(); // field GetDirDegree :3101-3104
  }

  // ---- GetEffectRotation :2999-3058 ----
  getEffectRotation(data: EffectSetEffect, sink: EffectSink): Vec3 {
    let rot: Vec3 = { x: data.rotate[0], y: data.rotate[1], z: data.rotate[2] }; // m_vRotateRel
    if (data.applyUnitRotation) { // :2277 預設 true
      // MODIFY_EFFECT_SET_TRACE_BONE：targetMesh 存在 → 網格旋轉（:3007-3014）
      if (this.targetMesh && !data.traceUserTargetForce && sink.getTargetMeshRotate) {
        const mr = sink.getTargetMeshRotate(this.targetMesh);
        if (mr) {
          rot = add(rot, mr);
        } else {
          rot = add(rot, this.unitRotation(data));
        }
      } else {
        rot = add(rot, this.unitRotation(data)); // :3022
      }
      // SERV_ARA_CHANGE_CLASS_SECOND mirror 分支：服務端 only → client 不編譯
    }
    rot = add(rot, this.localRotateDegree); // :3055
    return rot;
  }

  // ---- GetEffectScale :2964-2997 ----
  getEffectScale(data: EffectSetEffect): Vec3 {
    let s = v3(1, 1, 1);
    if (data.scale[0] !== 0) { // :2970-2973（以 x 判，整組乘）
      s = { x: data.scale[0], y: data.scale[1], z: data.scale[2] };
    }
    if (data.scaleOnLeft[0] !== 0 && !this.isUnitRight()) { // :2977-2982
      s = { x: s.x * data.scaleOnLeft[0], y: s.y * data.scaleOnLeft[1], z: s.z * data.scaleOnLeft[2] };
    }
    // :2988-2994：damageEffectScale 或（applyInstanceScale 且非 DAMAGE）
    if (this.damageEffectScale || (data.applyInstanceScale && data.effectType !== 'ET_DAMAGE_EFFECT')) {
      s = { x: s.x * this.scale.x, y: s.y * this.scale.y, z: s.z * this.scale.z };
    }
    return s;
  }

  // ---- SetEffectSetOffset :3563-3648（client 只編 owner/square 路徑） ----
  applyOffset(pos: Vec3, offset: [number, number, number]): Vec3 {
    let p = { ...pos };
    const unit = this.owner;
    if (!unit) return p;
    if (offset[0] !== 0) { // X：dir 去 y 正規化 ×±isRight（:3592-3605）
      let dir: Vec3 = { ...unit.dirVector };
      if (dir.y !== 0) {
        dir = { x: dir.x, y: 0, z: dir.z };
        const len = Math.hypot(dir.x, dir.z);
        if (len > 0) dir = { x: dir.x / len, y: 0, z: dir.z / len };
      }
      p = add(p, mul(dir, unit.isRight ? offset[0] : -offset[0]));
    }
    if (offset[1] !== 0) p.y += offset[1]; // :3607-3611
    if (offset[2] !== 0) p = add(p, mul(unit.zVector, offset[2])); // :3614-3618
    return p;
  }

  // ---- GetEffectPosition :2759-2947 ----
  getEffectPosition(data: EffectSetEffect, sink: EffectSink): Vec3 {
    // targetMesh 骨骼路徑（MODIFY_EFFECT_SET_TRACE_BONE :2766-2775）
    if (this.targetMesh && sink.getTargetMeshEffectPos && !data.traceUserTargetForce) {
      const tp = sink.getTargetMeshEffectPos(this.targetMesh, data);
      if (tp) return this.applyOffset(tp, data.positionOffset);
    }
    if (this.customPosition) { // :2777-2787
      return this.applyOffset(this.position, data.positionOffset);
    }
    if (this.mode === 'game') {
      const unit = this.traceTarget ?? this.owner;
      if (!unit) return v3(0, 0, 0); // :2840 return 0
      let p: Vec3;
      const bone = data.boneName;
      if (bone) {
        if (bone === '_HEAD_BONE') {
          p = unit.headBonePos ? unit.headBonePos() : (unit.pos ? { ...unit.pos } : v3());
        } else if (this.traceTarget && unit === this.traceTarget) {
          // traceTarget 分支無 MODIFY_GET_BONE_POS 回退（:2812-2816）
          p = unit.bonePos ? unit.bonePos(bone) ?? v3() : v3();
        } else {
          // owner 分支：找不到 → head（MODIFY_GET_BONE_POS :2854-2858）
          const bp = unit.bonePos ? unit.bonePos(bone) : null;
          p = bp ?? (unit.headBonePos ? unit.headBonePos() : v3());
        }
      } else if (data.weaponBoneName) {
        p = unit.weaponBonePos
          ? unit.weaponBonePos(data.weaponBoneWeaponIndex, data.weaponBoneName, data.weaponBoneModelIndex)
          : { ...unit.pos };
      } else if (data.useLandPosition) {
        p = { ...unit.landPos }; // :2866-2871
      } else {
        p = { ...unit.pos };
      }
      return this.applyOffset(p, data.positionOffset);
    }
    // ESM_FIELD :2905-2927（square：bone / land / pos）
    const sq = this.owner;
    if (!sq) return v3(0, 0, 0);
    let p: Vec3;
    if (data.boneName) {
      p = sq.bonePos ? sq.bonePos(data.boneName) ?? v3() : v3();
    } else if (data.useLandPosition) {
      p = { ...sq.landPos };
    } else {
      p = { ...sq.pos };
    }
    return this.applyOffset(p, data.positionOffset);
  }
}

// ===== 播放器（CX2EffectSet 對位） =====

export class EffectSetPlayer {
  private readonly templets = new Map<string, EffectSetTemplet>();
  private readonly world: EffectSetWorld;
  private readonly live: EffectSetInstance[] = [];
  private nextHandle = 1;

  constructor(templets: Iterable<EffectSetTemplet>, world: EffectSetWorld) {
    for (const t of templets) this.templets.set(t.name, t);
    this.world = world;
  }

  /** ⑪ 漸進載入（AddEffectSetTemplet_LUA：重名先進先贏，⑧ 解析契約同位） */
  addTemplet(t: EffectSetTemplet): void {
    if (!this.templets.has(t.name)) this.templets.set(t.name, t);
  }

  get liveInstances(): readonly EffectSetInstance[] {
    return this.live;
  }

  /** PlayEffectSet :1800-1911：templet 缺 → null；owner 缺 → null */
  play(effectSetName: string, opts: PlayOptions): EffectSetInstance | null {
    const templet = this.templets.get(effectSetName);
    if (!templet) return null; // :1810-1811
    if (!opts.owner) return null; // :1813-1814（skinAnim null 對位）
    const inst = new EffectSetInstance(templet, this.nextHandle++, opts);
    this.live.push(inst);
    return inst;
  }

  /** CX2EffectSet::OnFrameMove :65-72 四相序 */
  frameMove(dt: number): void {
    // ① CreateEffect（:76）
    for (const inst of [...this.live]) this.createEffect(inst, dt);
    // ② DeleteEffect（:963）
    for (const inst of [...this.live]) {
      if (this.deleteEffect(inst)) {
        inst.alive = false;
        const i = this.live.indexOf(inst);
        if (i >= 0) this.live.splice(i, 1);
      }
    }
    // ③ UpdateEffect（:1260）
    for (const inst of this.live) this.updateEffect(inst);
    // ④ StartCameraShake（:1585）
    for (const inst of this.live) this.startCameraShake(inst);
  }

  private inGame(): boolean {
    return this.world.inGame !== false;
  }

  // ---- ① :76-960 ----
  private createEffect(inst: EffectSetInstance, dt: number): void {
    inst.tick(dt); // :98（h:562）
    const sink = this.world.sink;
    const data = inst.templet;
    let traceTargetDead = false; // :110

    for (let i = 0; i < data.effects.length; i++) {
      if (inst.created[i]) continue; // :113-114
      const eff = data.effects[i];

      // :115-121 —— 僅帶旗標的效果翻轉 bTraceTargetDead
      if (
        !traceTargetDead &&
        eff.startWhenTraceTargetDead &&
        inst.traceTarget &&
        (inst.traceTarget.hp ?? 1) <= 0
      ) {
        traceTargetDead = true;
      }

      // :123-181 時間門（start+delay==0 → 立即）
      const due = eff.startTime + inst.delayTime;
      if (!traceTargetDead && due !== 0) {
        let timing = data.eventTimerType; // :127
        if (!inst.useAnimationTiming && timing === 'ESTT_ANIM') {
          timing = 'ESTT_CUSTOM'; // :131-134（EFFECT_TOOL 不編譯）
        }
        if (timing === 'ESTT_ANIM') {
          if (inst.animClock() < due) continue; // :143-177
        } else {
          if (inst.elapsedTime < due) continue; // :179
        }
      }

      inst.created[i] = true; // :187

      // :189-193 trace target 已死 → 無旗標效果只標記不生
      if (traceTargetDead && !eff.startWhenTraceTargetDead) continue;

      // :195-215 LIMIT_DISTANCE（sq>0 且有 myUnit 才擋；過遠 → 標記+跳）
      const sq = eff.limitDistanceSq;
      if (sq > 0 && this.world.myUnitPos && distSq(this.world.myUnitPos, inst.position) > sq) {
        continue; // :197-215（:208 d²比較）
      }

      const pos = inst.getEffectPosition(eff, sink); // :217
      const rot = inst.getEffectRotation(eff, sink); // :218
      let scale = inst.getEffectScale(eff); // :219

      // TRACE_MATRIX → 除 owner scale × boneTraceScale（FIX_EFFECT_SCALE :317-331 等）
      const ownerUnit = inst.owner;
      if (eff.traceMatrix && ownerUnit && ownerUnit.scaleByUnit) {
        const bu = ownerUnit.scaleByUnit;
        const bs = inst.boneTraceTargetMeshScale;
        scale = {
          x: scale.x / (bu.x || 1) / (bs.x || 1),
          y: scale.y / (bu.y || 1) / (bs.y || 1),
          z: scale.z / (bu.z || 1) / (bs.z || 1),
        };
      }

      const channel = channelOf(eff.effectType);
      if (!channel) continue;
      const isGameChannel =
        channel === 'DAMAGE' ||
        channel.endsWith('GAME_MAJOR') ||
        channel.endsWith('GAME_MINOR');
      if (isGameChannel && !this.inGame()) continue; // g_pX2Game null（:242 等）

      const name = inst.hyper && eff.hyperName ? eff.hyperName : eff.name;
      const req: SpawnRequest = {
        name,
        pos,
        rotation: rot,
        scale,
        landY: (inst.traceTarget ?? inst.owner)?.landPos.y,
        setOverUI: eff.setOverUI,
      };

      let handle: number | null = null;
      if (channel === 'DAMAGE') {
        // :234-271 powerRate 決議
        let pr = inst.powerRate;
        if (pr < 0) pr = inst.owner?.powerRate ?? 0; // :246-250（pet 分支不編譯）
        pr *= inst.powerRateScale; // :271
        handle = sink.createDamageEffect({ ...req, powerRate: pr });
      } else if (channel.startsWith('MESH')) {
        handle = sink.createMeshPlayer(channel, req);
      } else {
        handle = sink.createParticleSequence(channel, req);
      }
      if (handle === null) continue; // 建立失敗 → 不登記（C++ NULL 檢查）

      if (channel.startsWith('PARTICLE') && !eq0(rot) && sink.setParticleRotation) {
        sink.setParticleRotation(handle, rot); // :571-576
      }
      if (channel === 'DAMAGE' || channel.startsWith('MESH')) {
        sink.setScale(channel, handle, scale); // 各分支 SetScale/ScaleFactor
      } else {
        sink.setScale(channel, handle, scale);
      }

      // BONE_TRACE_TARGET_MESH 註冊（damage :828-844 / mesh :902-918；particle 不註冊）
      if (eff.boneTraceTargetMesh && !inst.targetMesh && channel !== 'PARTICLE_UI_MAJOR'
        && channel !== 'PARTICLE_UI_MINOR'
        && channel !== 'PARTICLE_GAME_MAJOR'
        && channel !== 'PARTICLE_GAME_MINOR') {
        inst.targetMesh = { channel, handle };
        inst.isTargetMeshRight = inst.owner?.isRight ?? false; // :837-842
        // :914-917 boneTraceTargetMeshScale：scale.x≈0 → (1,1,1)，否則 data.scale
        const e = 0.0009; // IsSamef
        inst.boneTraceTargetMeshScale =
          Math.abs(eff.scale[0]) < e ? v3(1, 1, 1) : v3(eff.scale[0], eff.scale[1], eff.scale[2]);
      }

      inst.liveEffects.push({ data: eff, channel, handle, alive: true }); // :825/:879/:955
    }
  }

  // ---- ② :963-1258 → true = 殺死實例 ----
  private deleteEffect(inst: EffectSetInstance): boolean {
    const sink = this.world.sink;
    // targetMesh 死 → 殺（:992-1004）
    if (inst.targetMesh && !sink.isLive(inst.targetMesh.channel, inst.targetMesh.handle)) {
      return true;
    }
    // TRACE_UNIT_DIE_DELETE_EFFECTSET（:1005-1016）
    if (
      inst.createEffectSetTraceUnit &&
      inst.traceUnitDieDeleteEffectSet &&
      (!inst.traceTarget || (inst.traceTarget.hp ?? 1) <= 0)
    ) {
      return true;
    }
    // game 模式 owner 失效 → 殺（:1032-1044）
    if (inst.mode === 'game' && inst.owner.alive === false) return true;

    // DELETE_SHAKE_COUNT（:1059-1091）
    const delCount = inst.templet.deleteShakeCount;
    if (delCount > 0) {
      if (inst.currDeleteShakeCount >= delCount) return true; // :1061-1063
      const t = inst.traceTarget;
      if (t && t.isRightBefore !== undefined && t.isRight !== t.isRightBefore) {
        inst.currDeleteShakeCount++; // :1068-1091（user 翻轉；NPC no-op）
      }
    }

    // lifeTime（:1112-1114）
    if (inst.lifeTime > 0 && inst.elapsedTime > inst.lifeTime) return true;

    // 存活聚合（:1128-1238）
    let keepAlive = inst.created.some((c) => !c); // :1128-1135
    for (const le of inst.liveEffects) {
      if (!le.alive) continue;
      if (!sink.isLive(le.channel, le.handle)) {
        le.alive = false; // :1141-1230 逐型輪詢
        continue;
      }
      if (!le.data.passiveEffect) keepAlive = true; // :1232-1236
    }
    return !keepAlive; // :1238
  }

  // ---- ③ :1260-1583 ----
  private updateEffect(inst: EffectSetInstance): void {
    const sink = this.world.sink;
    for (const le of inst.liveEffects) {
      const eff = le.data;
      if (!eff.trace && !eff.traceMore && !eff.traceMatrix) continue; // :1287-1292
      if (!le.alive) continue;

      // targetMesh 失效 → 整輪 break（:1303-1309，FIX_BONE_TRACE 活）
      if (
        inst.targetMesh &&
        !eff.traceUserTargetForce &&
        !sink.isLive(inst.targetMesh.channel, inst.targetMesh.handle)
      ) {
        break; // :1305-1311
      }

      const pos = inst.getEffectPosition(eff, sink); // :1299
      sink.setPosition(le.channel, le.handle, pos, eff.traceMore); // :1322+

      if (eff.traceMatrix && sink.getTargetMeshMatrix && sink.setEffectMatrix && inst.targetMesh) {
        const m = sink.getTargetMeshMatrix(inst.targetMesh); // GetCombineMatrix :1416+
        if (m) sink.setEffectMatrix(le.channel, le.handle, m);
      }
    }
  }

  // ---- ④ :1585-1750 ----
  private startCameraShake(inst: EffectSetInstance): void {
    if (!this.inGame() || !this.world.camera) return; // :1588-1589 g_pX2Game null
    const cam = this.world.camera;
    const shakes = inst.templet.cameraShakes;

    for (let i = 0; i < shakes.length; i++) {
      if (inst.shakeDone[i]) continue; // :1613
      const sk = shakes[i];
      const due = sk.startTime + inst.delayTime;
      if (due !== 0) {
        // :1627 直接取 templet type —— **不做 useAnimationTiming coercion**
        if (inst.templet.eventTimerType === 'ESTT_ANIM') {
          if (inst.animClock() < due) continue; // :1636-1667
        } else {
          if (inst.elapsedTime < due) continue; // :1671
        }
      }
      inst.shakeDone[i] = true; // :1681

      // 距離門（:1681-1688，IGNORE 活 + myUnit null 不發）
      const sq = sk.limitDistanceSq;
      const myPos = this.world.myUnitPos;
      const inRange =
        (myPos !== null && myPos !== undefined && distSq(myPos, inst.position) < sq) ||
        sq === IGNORE_DISTANCE;
      if (!inRange) continue;

      this.dispatchShake(cam, sk);
    }
  }

  private dispatchShake(cam: CameraSink, sk: EffectSetCameraShake): void {
    const one = [sk.oneDirSpeed, sk.oneDirAccel] as const;
    const two = [sk.twoDirGap, sk.twoDirTime, sk.twoDirTimeGap] as const;
    const twoNR = [sk.twoDirGap, sk.twoDirTime] as const;
    const st: EffectSetShakeType = sk.shakeType;
    switch (st) {
      case 'DECT_UP': cam.upCrash(one[0], one[1]); break; // :1694-1697
      case 'DECT_DOWN': cam.downCrash(one[0], one[1]); break; // :1698-1701
      case 'DECT_UP_DOWN': cam.upDown(two[0], two[1], two[2]); break; // :1702-1705
      case 'DECT_UP_DOWN_NO_RESET': cam.upDownNoReset(twoNR[0], twoNR[1]); break; // :1706-1709
      case 'DECT_LEFT': cam.leftCrash(one[0], one[1]); break; // :1710-1713
      case 'DECT_RIGHT': cam.rightCrash(one[0], one[1]); break; // :1714-1717
      case 'DECT_LEFT_RIGHT': cam.leftRight(two[0], two[1], two[2]); break; // :1718-1721
      case 'DECT_LEFT_RIGHT_NO_RESET': cam.leftRightNoReset(twoNR[0], twoNR[1]); break; // :1722-1725
      case 'DECT_RANDOM': // :1734-1741
        cam.random(
          sk.eyeShakeCount,
          sk.eyeMoveSpeed[0], sk.eyeMoveSpeed[1],
          sk.eyeMoveRange[0], sk.eyeMoveRange[1],
          sk.lookAtShakeCount,
          sk.lookAtMoveSpeed[0], sk.lookAtMoveSpeed[1],
          sk.lookAtMoveRange[0], sk.lookAtMoveRange[1],
          sk.fixedLookVec,
        );
        break;
      default:
        break; // DECT_INVALID 不應存在（parse 已跳）
    }
  }
}
