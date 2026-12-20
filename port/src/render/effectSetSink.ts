/**
 * effectSetSink — EffectSink 真實實作（⑪：EffectSetPlayer → 真系統接線）
 *
 * 權威引證（X2Lib/X2EffectSet.cpp 各分支 sink 呼叫 ↔ 本模組路由）：
 *   - damage :231-355 CreateInstance → DamageEffectSystem（X2DamageEffect.cpp:845）
 *   - mesh :356-556 CreateInstance → XMeshSystem（KTDGXMeshPlayer CreateInstance）
 *   - particle :557-780 CreateSequence + SetAxisAngle/SetAddRotate(:571-576)
 *     + SetScaleFactor(h:1431) → ParticleSystem/SeqInstance
 *   - UpdateEffect sink.setPosition（:1322+ trace/traceMore 逐幀搬移）
 *   - DeleteEffect 逐型 sink.isLive 輪詢（:1141-1241）
 *   - CameraSink 九型 ← StartCameraShake :1694-1741 派發（camera.ts shake 實作）
 *
 * handle 語義：sink 層號碼全域唯一由呼叫端（播放器）持有 (channel, handle)；
 *  particle 通道為 index+stamp 包裝（ParticleSystem 自動回收 → get() null =
 *  isLive false，stamp 防懸空同 §4.1）。targetMesh 系（getTargetMeshMatrix/
 *  EffectPos/Rotate）demo 世界未註冊目標網格 → null（播放器有回退路徑）。
 */

import {
  ParticleSystem,
  type SequenceHandle,
} from './particle.js';
import { XMeshInstance } from './xmeshInstance.js';
import type { XMeshTemplet } from './xmeshPlayer.js';
import type { XMeshInstanceState } from './xmeshInstance.js';
import {
  DamageEffectSystem,
  type DamageSpawnReq,
} from './damageEffect.js';
import type { EffectSetEffect } from './effectSet.js';
import type {
  EffectSink,
  EffectChannel,
  SpawnRequest,
  TargetMeshRef,
  Vec3,
} from './effectSetPlayer.js';

// ---------------------------------------------------------------------------
// XMeshSystem：XMeshInstance 池（⑦ 單體 + handle 註冊；mesh 渲染留 §9）
// ---------------------------------------------------------------------------

export class XMeshSystem {
  private readonly templets = new Map<string, XMeshTemplet>();
  private readonly instances = new Map<number, XMeshInstance>();
  private readonly scales = new Map<number, Vec3>();
  private nextHandle = 1;
  private totalCreated = 0;
  /** 播放層（docs02 §3）：meshName → set 時長表；main.ts 以 xMeshAssets
   *  註冊，frameMove 前餵給實例（ANINAME 同幀就緒） */
  private durationProvider?: (meshName: string) => Map<string, number> | undefined;

  setDurationProvider(
    fn: (meshName: string) => Map<string, number> | undefined,
  ): void {
    this.durationProvider = fn;
  }

  addTemplet(t: XMeshTemplet): void {
    this.templets.set(t.name, t);
  }

  addTemplets(ts: Iterable<XMeshTemplet>): void {
    for (const t of ts) this.addTemplet(t);
  }

  /** damageEffect main-mesh 補接（port/README 留待 B）：唯讀 view 共用
   *  同一 Map——DamageEffectSystem.create 查 def.mainEffectName */
  get templetView(): ReadonlyMap<string, XMeshTemplet> {
    return this.templets;
  }

  /** CKTDGXMeshPlayer::CreateInstance 對位：模板缺 → null */
  create(name: string, pos: Vec3): number | null {
    const t = this.templets.get(name);
    if (!t) return null;
    const h = this.nextHandle++;
    this.instances.set(h, new XMeshInstance(t, { pos: [pos.x, pos.y, pos.z] }));
    this.totalCreated++;
    return h;
  }

  get(h: number): XMeshInstance | null {
    return this.instances.get(h) ?? null;
  }

  isLive(h: number): boolean {
    return this.instances.has(h);
  }

  setPosition(h: number, pos: Vec3): void {
    const inst = this.instances.get(h);
    if (inst) inst.pos = [pos.x, pos.y, pos.z];
  }

  setScale(h: number, scale: Vec3): void {
    this.scales.set(h, scale); // 渲染時取用（mesh 渲染留 §9）
  }

  getScale(h: number): Vec3 | null {
    return this.scales.get(h) ?? null;
  }

  /** ⑭ 渲染列舉：活實例 + renderScale（setScale 記帳=Vec3 物件；缺省
   *  instance.size=tuple —— 兩型別在此統一成 tuple） */
  *visible(): Iterable<{ handle: number; inst: XMeshInstance; scale: [number, number, number] }> {
    for (const [h, inst] of this.instances) {
      if ((inst.state as XMeshInstanceState) === 'IS_DIE') continue;
      const s = this.scales.get(h);
      yield { handle: h, inst, scale: s ? [s.x, s.y, s.z] : inst.size };
    }
  }

  /** IS_DIE → 移除（PlayEnd/壽命盡，⑦ 狀態機） */
  frameMove(dt: number): void {
    for (const [h, inst] of [...this.instances]) {
      if (this.durationProvider !== undefined) {
        const d = this.durationProvider(inst.templetData.meshName);
        if (d !== undefined) inst.animSetDurations = d; // 播放層（update 前）
      }
      inst.update(dt);
      if ((inst.state as XMeshInstanceState) === 'IS_DIE') {
        this.instances.delete(h);
        this.scales.delete(h);
      }
    }
  }

  stats(): { live: number; created: number } {
    return { live: this.instances.size, created: this.totalCreated };
  }
}

// ---------------------------------------------------------------------------
// GameEffectSink
// ---------------------------------------------------------------------------

export interface GameEffectSinkOptions {
  particles: ParticleSystem;
  xmesh: XMeshSystem;
  damage: DamageEffectSystem;
}

function toV3(p: [number, number, number]): Vec3 {
  return { x: p[0], y: p[1], z: p[2] };
}

export class GameEffectSink implements EffectSink {
  private readonly particles: ParticleSystem;
  readonly xmesh: XMeshSystem;
  readonly damage: DamageEffectSystem;
  /** particle 通道：sink 號 → SequenceHandle（index+stamp） */
  private readonly seqByHandle = new Map<number, SequenceHandle>();
  private nextParticleHandle = 1;
  /** 觀察面（HUD/測試） */
  readonly stats = { particleSpawns: 0, meshSpawns: 0, damageSpawns: 0, nullSpawns: 0 };

  constructor(opts: GameEffectSinkOptions) {
    this.particles = opts.particles;
    this.xmesh = opts.xmesh;
    this.damage = opts.damage;
  }

  /** ⑪ 兩系統逐幀（damage mesh 生死 + xmesh 池）；播放器 frameMove 之外呼叫 */
  frameMove(dt: number): void {
    this.xmesh.frameMove(dt);
    this.damage.frameMove(dt);
  }

  createDamageEffect(req: SpawnRequest): number | null {
    const h = this.damage.create({
      name: req.name,
      pos: [req.pos.x, req.pos.y, req.pos.z],
      rotation: [req.rotation.x, req.rotation.y, req.rotation.z],
      scale: [req.scale.x, req.scale.y, req.scale.z],
    } satisfies DamageSpawnReq);
    if (h === null) this.stats.nullSpawns++;
    else this.stats.damageSpawns++;
    return h;
  }

  createMeshPlayer(_channel: EffectChannel, req: SpawnRequest): number | null {
    const h = this.xmesh.create(req.name, req.pos);
    if (h === null) this.stats.nullSpawns++;
    else this.stats.meshSpawns++;
    return h;
  }

  createParticleSequence(_channel: EffectChannel, req: SpawnRequest): number | null {
    const sh = this.particles.createSequence(req.name, [req.pos.x, req.pos.y, req.pos.z]);
    if (!sh) {
      this.stats.nullSpawns++;
      return null;
    }
    const h = this.nextParticleHandle++;
    this.seqByHandle.set(h, sh);
    this.stats.particleSpawns++;
    return h;
  }

  private seqOf(handle: number): SequenceHandle | null {
    return this.seqByHandle.get(handle) ?? null;
  }

  setScale(channel: EffectChannel, handle: number, scale: Vec3): void {
    if (channel.startsWith('PARTICLE')) {
      const sh = this.seqOf(handle);
      const seq = sh ? this.particles.get(sh) : null;
      if (seq) seq.scaleFactor = [scale.x, scale.y, scale.z]; // h:1431
      return;
    }
    if (channel === 'DAMAGE') {
      this.damage.setScale(handle, [scale.x, scale.y, scale.z]);
      return;
    }
    this.xmesh.setScale(handle, scale);
  }

  /** :571-576 SetAxisAngle+SetAddRotate（addRotate 渲染留後 → axisAngle 即可） */
  setParticleRotation(handle: number, rot: Vec3): void {
    const sh = this.seqOf(handle);
    const seq = sh ? this.particles.get(sh) : null;
    if (seq) seq.axisAngle = [rot.x, rot.y, rot.z];
  }

  isLive(channel: EffectChannel, handle: number): boolean {
    if (channel.startsWith('PARTICLE')) {
      const sh = this.seqOf(handle);
      return sh !== null && this.particles.get(sh) !== null; // 自動回收 → null
    }
    if (channel === 'DAMAGE') return this.damage.isLive(handle);
    return this.xmesh.isLive(handle);
  }

  setPosition(channel: EffectChannel, handle: number, pos: Vec3, _traceMore: boolean): void {
    if (channel.startsWith('PARTICLE')) {
      const sh = this.seqOf(handle);
      const seq = sh ? this.particles.get(sh) : null;
      if (seq) seq.pos = [pos.x, pos.y, pos.z];
      return;
    }
    if (channel === 'DAMAGE') {
      this.damage.setPosition(handle, [pos.x, pos.y, pos.z]);
      return;
    }
    this.xmesh.setPosition(handle, pos);
  }

  // ---- targetMesh 系（demo 世界無註冊目標網格 → null 回退） ----

  getTargetMeshMatrix(_t: TargetMeshRef): number[] | null {
    return null;
  }

  setEffectMatrix(_channel: EffectChannel, _handle: number, _m: number[]): void {
    // SetUseDXMatrix（:1416+）：demo 無目標網格矩陣來源 → 略（渲染留後）
  }

  getTargetMeshEffectPos(_t: TargetMeshRef, _d: EffectSetEffect): Vec3 | null {
    return null;
  }

  getTargetMeshRotate(_t: TargetMeshRef): Vec3 | null {
    return null;
  }
}

/** UnitView 簡易實作（demo dummy/自訂單位用） */
export interface SimpleUnitViewInit {
  pos: Vec3;
  landY?: number;
  rotate?: Vec3;
  dirVector?: Vec3;
  isRight?: boolean;
  hp?: number;
  animTime?: number;
  powerRate?: number;
  headOffsetY?: number;
}

export function simpleUnitView(init: SimpleUnitViewInit): {
  pos: Vec3;
  landPos: Vec3;
  rotateDegree: Vec3;
  dirVector: Vec3;
  zVector: Vec3;
  isRight: boolean;
  hp?: number;
  animTime?: number;
  powerRate?: number;
  bonePos(name: string): Vec3 | null;
  headBonePos(): Vec3;
} {
  const headY = init.headOffsetY ?? 100;
  return {
    get pos() { return init.pos; },
    landPos: { x: 0, y: init.landY ?? 0, z: 0 },
    rotateDegree: init.rotate ?? { x: 0, y: 0, z: 0 },
    dirVector: init.dirVector ?? { x: 1, y: 0, z: 0 },
    zVector: { x: 0, y: 0, z: 1 },
    isRight: init.isRight ?? false,
    ...(init.hp !== undefined ? { hp: init.hp } : {}),
    ...(init.animTime !== undefined ? { animTime: init.animTime } : {}),
    ...(init.powerRate !== undefined ? { powerRate: init.powerRate } : {}),
    bonePos: () => null, // MODIFY_GET_BONE_POS：null → head 回退（:2854-2858）
    headBonePos: () => ({ x: init.pos.x, y: init.pos.y + headY, z: init.pos.z }),
  };
}

export { toV3 };
