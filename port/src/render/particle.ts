/**
 * 粒子系統核心（事件模型 · 發射/生命週期 · handle 池 · 特效鏈）
 *
 * 規格：docs/rendering/03-particle.md
 * - §2 token-stream 格式（Initial/Fade so From A to B → CMinMax + 插值事件）
 * - §3 事件模型（EVENT_TYPE 子集）+ §3.1 RunEvent 觸發語義（cpp:5402：
 *   fade：fNew≥min && fOld<max 窗內每幀；單發：跨界一次 || (min==0&&fOld==0)）
 * - §4.1 CreateSequence（cpp:655：模板克隆、handle=index+stamp、池 0x10000）
 * - §4.2 Sequence OnFrameMove（cpp:2938：latency/trigger/emit 積分（分數結轉）/
 *   粒子迴圈 RunEvent+積分+死亡→特效鏈/發射 rate×dt）
 * - §4.3 CParticle（h:186-688：EventTimer/Old 每幀、死亡=超 Lifetime）
 * - §10.1 16 事件數值語義（fade 共通式：fOld≤min→Final random、
 *   max≤fNew→定值、否則 ratio=(fNew−fOld)/(max−fOld) 線性）
 * - §10.3 CreateNewParticle 初值順序（球半徑 offset → Initial 事件 min==0）
 * - §8 WebGPU 對應（CPU 模擬、instanced quad、blend per sequence）
 *
 * 骨架偏離點：tokenizer（§2 詞法）與 PT_MESH/SKINMESH 粒子、BlackHole/
 * Crash 等特種事件留 roadmap；事件子集 = COLOR/SIZE/VELOCITY/ROTATE/
 * POSITION/EVENTTIMER/TEXTURE。
 */

// ---------------------------------------------------------------------------
// CMinMax（Random/XYZ 值關鍵字）
// ---------------------------------------------------------------------------

export interface Rng { (): number }

export class MinMax {
  min: number;
  max: number;
  constructor(min: number, max = min) {
    this.min = min;
    this.max = max;
  }

  random(rng: Rng): number {
    return this.min + (this.max - this.min) * rng();
  }
}

export class MinMaxVec3 {
  x: MinMax;
  y: MinMax;
  z: MinMax;
  constructor(x: MinMax, y: MinMax, z: MinMax) {
    this.x = x;
    this.y = y;
    this.z = z;
  }

  random(rng: Rng): [number, number, number] {
    return [this.x.random(rng), this.y.random(rng), this.z.random(rng)];
  }
}

// ---------------------------------------------------------------------------
// §3 事件模型 + §3.1 觸發語義
// ---------------------------------------------------------------------------

export type EventType =
  | 'ET_COLOR' | 'ET_SIZE' | 'ET_VELOCITY' | 'ET_POSITION'
  | 'ET_ROTATE' | 'ET_EVENTTIMER' | 'ET_TEXTURE';

export interface ParticleState {
  pos: [number, number, number];
  velocity: [number, number, number];
  color: [number, number, number, number];
  size: [number, number, number];
  rotate: number;
  eventTimer: number;
  eventTimerOld: number;
  textureID: number;
  lifetime: number;
  alive: boolean;
}

export interface ParticleEvent {
  type: EventType;
  /** m_ActualTime 生效時間窗 */
  time: { min: number; max: number };
  /** IsFade：插值 vs 單發 */
  fade: boolean;
  /** 目標值（fade 終值 / 單發值）；randomable 用 MinMax */
  final: number | [number, number, number] | [number, number, number, number];
  randomFinal?: boolean;
  /** 直接設型（EVENTTIMER/TEXTURE/單發） */
  direct?: boolean;
}

function randFinal(e: ParticleEvent, rng: Rng): number {
  if (e.randomFinal && typeof e.final === 'number') {
    const mm = e.final as unknown as MinMax;
    return mm.random(rng);
  }
  return e.final as number;
}

function randFinal3(e: ParticleEvent, rng: Rng): [number, number, number] {
  const f = e.final as [number, number, number];
  if (e.randomFinal) {
    const mm = e.final as unknown as MinMaxVec3;
    return mm.random(rng);
  }
  return f;
}

/**
 * RunEvent 觸發 + §10.1 共通數值語義。
 * 回傳本幀是否執行。
 */
export function runEvent(
  e: ParticleEvent,
  part: ParticleState,
  dt: number,
  rng: Rng,
): boolean {
  const fOld = part.eventTimerOld;
  const fNew = part.eventTimer;
  let ran = false;
  if (e.fade) {
    // SIMULATION 建置：fNew ≥ min && fOld < max（窗內每幀）
    if (!(fNew >= e.time.min && fOld < e.time.max)) return false;
    ran = true;
    // §10.1 共通 fade 式
    if (fOld <= e.time.min) {
      applyFinal(e, part, rng, true); // ① SetFinal(random)
    } else if (e.time.max <= fNew) {
      applyFinal(e, part, rng, false); // ② 到時定值
    } else {
      // ③ ratio = clamp01((fNew−fOld)/(max−fOld)) 線性
      const denom = e.time.max - fOld || 1;
      const ratio = Math.min(1, Math.max(0, (fNew - fOld) / denom));
      applyInterp(e, part, ratio);
    }
  } else {
    // 單發：跨界一次 || (min==0 && fOld==0)
    if (!((fOld < e.time.min && fNew >= e.time.min) || (e.time.min === 0 && fOld === 0))) {
      return false;
    }
    ran = true;
    applyFinal(e, part, rng, false);
  }
  return ran;
}

function applyFinal(e: ParticleEvent, part: ParticleState, rng: Rng, _useRandom: boolean): void {
  switch (e.type) {
    case 'ET_COLOR':
      part.color = [...(e.randomFinal ? (e.final as unknown as [number, number, number, number]) : e.final as [number, number, number, number])] as [number, number, number, number];
      if (e.randomFinal) {
        // 顏色隨機版：final 為 MinMax 族（骨架以固定值近似）
        part.color = e.final as [number, number, number, number];
      }
      break;
    case 'ET_SIZE':
      part.size = randFinal3(e, rng);
      break;
    case 'ET_VELOCITY':
      part.velocity = randFinal3(e, rng); // §10.1：加速度積分簡化為設速
      break;
    case 'ET_POSITION':
      part.pos = randFinal3(e, rng); // PositionGap 簡化為直接設（偏離已註記）
      break;
    case 'ET_ROTATE':
      part.rotate = randFinal(e, rng);
      break;
    case 'ET_EVENTTIMER':
      part.eventTimer = randFinal(e, rng);
      break;
    case 'ET_TEXTURE':
      part.textureID = e.final as number;
      break;
    default:
      break;
  }
}

function applyInterp(e: ParticleEvent, part: ParticleState, ratio: number): void {
  switch (e.type) {
    case 'ET_SIZE': {
      const f = e.final as [number, number, number];
      part.size = [
        part.size[0] + (f[0] - part.size[0]) * ratio,
        part.size[1] + (f[1] - part.size[1]) * ratio,
        part.size[2] + (f[2] - part.size[2]) * ratio,
      ];
      break;
    }
    case 'ET_COLOR': {
      const f = e.final as [number, number, number, number];
      part.color = [
        part.color[0] + (f[0] - part.color[0]) * ratio,
        part.color[1] + (f[1] - part.color[1]) * ratio,
        part.color[2] + (f[2] - part.color[2]) * ratio,
        part.color[3] + (f[3] - part.color[3]) * ratio,
      ];
      break;
    }
    case 'ET_ROTATE':
      part.rotate += ((e.final as number) - part.rotate) * ratio;
      break;
    default:
      applyFinal(e, part, () => 0.5, false); // 其餘類到窗尾定值
      break;
  }
}

// ---------------------------------------------------------------------------
// §4.3 CParticle
// ---------------------------------------------------------------------------

export function makeParticle(
  pos: [number, number, number],
  lifetime: number,
  eventTimerStart: number,
): ParticleState {
  return {
    pos: [...pos],
    velocity: [0, 0, 0],
    color: [1, 1, 1, 1],
    size: [32, 32, 1],
    rotate: 0,
    eventTimer: eventTimerStart,
    eventTimerOld: eventTimerStart,
    textureID: 0,
    lifetime,
    alive: true,
  };
}

/** 每幀：Old=cur、cur+=dt、積分、死亡判定（EventTimer > Lifetime） */
export function particleFrameMove(
  p: ParticleState,
  dt: number,
  gravity: [number, number, number],
): void {
  if (!p.alive) return;
  p.eventTimerOld = p.eventTimer;
  p.eventTimer += dt;
  p.pos[0] += p.velocity[0] * dt;
  p.pos[1] += p.velocity[1] * dt;
  p.pos[2] += p.velocity[2] * dt;
  p.velocity[0] += gravity[0] * dt;
  p.velocity[1] += gravity[1] * dt;
  p.velocity[2] += gravity[2] * dt;
  if (p.eventTimer > p.lifetime) p.alive = false;
}

// ---------------------------------------------------------------------------
// 序列模板與實例（§4.2）
// ---------------------------------------------------------------------------

export interface SequenceTemplet {
  name: string;
  lifetime: MinMax;
  numParticles: number;
  emitRate: MinMax; // /秒
  emitRadius: MinMaxVec3;
  gravity: [number, number, number];
  layer: number;
  /** 特效鏈：粒子死亡時在屍體位置 CreateSequence（§4.2） */
  finalSeqNameList: string[];
  events: ParticleEvent[];
  /** TriggerCount ≤ m_Count → 停發（§4.2） */
  triggerCount: number; // 0=無限
  triggerTime: number; // 秒，0=無限
}

export function makeTemplet(over: Partial<SequenceTemplet> & { name: string }): SequenceTemplet {
  return {
    lifetime: new MinMax(1),
    numParticles: 100,
    emitRate: new MinMax(50),
    emitRadius: new MinMaxVec3(new MinMax(0), new MinMax(0), new MinMax(0)),
    gravity: [0, 0, 0],
    layer: 14,
    finalSeqNameList: [],
    events: [],
    triggerCount: 0,
    triggerTime: 0,
    ...over,
  };
}

export interface SequenceHandle {
  index: number;
  stamp: number;
}

export class ParticleSystem {
  private templets = new Map<string, SequenceTemplet>();
  /** handle 池（§4.1：index+stamp，上限 0x10000） */
  static readonly HANDLE_LIMIT = 0x10000;
  private pool: (SeqInstance | null)[] = [];
  private stamps: number[] = [];
  private freeList: number[] = [];
  private rng: Rng;

  constructor(rng: Rng = Math.random) {
    this.rng = rng;
  }

  addTemplet(t: SequenceTemplet): void {
    this.templets.set(t.name, t);
  }

  getTemplet(name: string): SequenceTemplet | undefined {
    return this.templets.get(name);
  }

  /** §4.1 CreateSequence：克隆模板 + 發 handle */
  createSequence(
    name: string,
    pos: [number, number, number],
    over: {
      emitRate?: MinMax;
      triggerCount?: number;
      triggerTime?: number;
      /** PicChar 常駐序列（X2Data LoadPicChar 終身一顆，doc05 §2）：空不自刪 */
      manual?: boolean;
    } = {},
  ): SequenceHandle | null {
    const t = this.templets.get(name);
    if (!t) return null; // 找不到 → NULL
    let idx: number;
    if (this.freeList.length > 0) idx = this.freeList.pop()!;
    else {
      idx = this.pool.length;
      if (idx >= ParticleSystem.HANDLE_LIMIT) return null; // 池滿 → NULL
      this.pool.push(null);
      this.stamps.push(0);
    }
    const inst = new SeqInstance({ ...t, ...over }, pos, this.rng, (seqName, p) => {
      // 特效鏈：屍體位置 CreateSequence（§4.2）
      this.createSequence(seqName, p);
    });
    this.pool[idx] = inst;
    return { index: idx, stamp: this.stamps[idx] };
  }

  /** PicChar DrawText 入口：向常駐序列手動發一顆（doc05 §5.5） */
  emitParticle(
    h: SequenceHandle,
    pos: [number, number, number],
    init?: { textureID?: number },
  ): ParticleState | null {
    const inst = this.get(h);
    if (!inst) return null;
    return inst.spawnAt(pos, init);
  }

  get(h: SequenceHandle): SeqInstance | null {
    const inst = this.pool[h.index];
    if (!inst || this.stamps[h.index] !== h.stamp) return null; // 懸空擋下
    return inst;
  }

  destroy(h: SequenceHandle): void {
    const inst = this.pool[h.index];
    if (!inst || this.stamps[h.index] !== h.stamp) return;
    this.pool[h.index] = null;
    this.stamps[h.index] += 1; // stamp 遞增避開 INVALID
    this.freeList.push(h.index);
  }

  onFrameMove(dt: number): void {
    for (let i = 0; i < this.pool.length; i++) {
      const inst = this.pool[i];
      if (!inst) continue;
      inst.onFrameMove(dt);
      if (inst.bDelete) {
        this.pool[i] = null;
        this.stamps[i] += 1;
        this.freeList.push(i);
      }
    }
  }

  /** 渲染取樣（§8：instanced quad 由呼叫端組） */
  *visibleParticles(): Generator<{ p: ParticleState; layer: number; seq: string }> {
    for (const inst of this.pool) {
      if (!inst) continue;
      for (const p of inst.particles) {
        if (p.alive) yield { p, layer: inst.templet.layer, seq: inst.templet.name };
      }
    }
  }
}

// ---------------------------------------------------------------------------
// §4.2 CParticleEventSequence::OnFrameMove
// ---------------------------------------------------------------------------

export class SeqInstance {
  readonly templet: SequenceTemplet;
  readonly particles: ParticleState[] = [];
  pos: [number, number, number];
  time = 0;
  bDelete = false;
  /** 分數結轉（低幀率不丟粒子，§4.2） */
  private excess = 0;
  private emitted = 0;
  private rng: Rng;
  private spawnFinal: (name: string, pos: [number, number, number]) => void;
  /** 常駐（手動）序列：空不自刪 —— PicChar 序列終身存活（doc05 §2） */
  readonly manual: boolean;

  constructor(
    templet: SequenceTemplet & { manual?: boolean },
    pos: [number, number, number],
    rng: Rng,
    spawnFinal: (name: string, pos: [number, number, number]) => void,
  ) {
    this.templet = templet;
    this.pos = [...pos];
    this.rng = rng;
    this.spawnFinal = spawnFinal;
    this.manual = templet.manual === true;
  }

  onFrameMove(dt: number): void {
    if (this.bDelete) return;
    // trigger 閘（§4.2）
    const trigTimeOut = this.templet.triggerTime > 0 && this.time >= this.templet.triggerTime;
    const trigCountOut = this.templet.triggerCount > 0 && this.emitted >= this.templet.triggerCount;
    const stopped = trigTimeOut || trigCountOut;

    // 粒子迴圈
    for (const p of this.particles) {
      if (!p.alive) continue;
      particleFrameMove(p, dt, this.templet.gravity);
      for (const e of this.templet.events) runEvent(e, p, dt, this.rng);
      if (!p.alive && this.templet.finalSeqNameList.length > 0) {
        for (const n of this.templet.finalSeqNameList) this.spawnFinal(n, [...p.pos]);
      }
    }
    // 回收死亡粒子
    for (let i = this.particles.length - 1; i >= 0; i--) {
      if (!this.particles[i].alive) this.particles.splice(i, 1);
    }

    this.time += dt;

    // 發射：rate×dt 整數 + 分數結轉（§4.2）
    if (!stopped) {
      const rate = this.templet.emitRate.random(this.rng);
      this.excess += rate * dt;
      let n = Math.floor(this.excess);
      this.excess -= n;
      const room = this.templet.numParticles - this.particles.length;
      n = Math.min(n, Math.max(0, room));
      for (let i = 0; i < n; i++) {
        this.createParticle();
        this.emitted += 1;
      }
    }

    // 全死且 trigger 完成 → 刪除（manual 常駐序列除外）
    if (!this.manual && (stopped || this.templet.numParticles === 0) && this.particles.length === 0) {
      this.bDelete = true;
    }
    // 無限發射但壽命已盡的靜態序列：時間制 triggerTime>0 已在上面；預設 0=永續
    if (!this.manual && this.templet.emitRate.max === 0 && this.particles.length === 0) {
      this.bDelete = true;
    }
  }

  /**
   * 手動加一顆（PicChar DrawText：CreateNewParticle(pos) + SetTextureID(ch)，
   * doc05 §5.5 運行鏈；§10.3 初值：lifetime → Initial 事件 → init 覆寫）。
   */
  spawnAt(pos: [number, number, number], init?: { textureID?: number }): ParticleState {
    const lifetime = this.templet.lifetime.random(this.rng);
    const p = makeParticle([...pos], lifetime, 0);
    for (const e of this.templet.events) {
      if (e.time.min === 0 && !e.fade) runEvent(e, p, 0, this.rng);
    }
    if (init && init.textureID !== undefined) p.textureID = init.textureID;
    this.particles.push(p);
    this.emitted += 1;
    return p;
  }

  /** §10.3 CreateNewParticle 初值順序（emitRadius offset → Initial 事件 min==0） */
  private createParticle(): void {
    const off = this.templet.emitRadius.random(this.rng);
    const pos: [number, number, number] = [
      this.pos[0] + off[0], this.pos[1] + off[1], this.pos[2] + off[2],
    ];
    const lifetime = this.templet.lifetime.random(this.rng);
    // 粒子出生錯開相位（§3.1：SetEventTimer(random in range)）
    const start = this.templet.lifetime.random(this.rng) * 0; // 骨架：0 起（EventTimer MinMax 未載）
    const p = makeParticle(pos, lifetime, start);
    // ⑤ Initial 事件（min==0）一次性套用
    for (const e of this.templet.events) {
      if (e.time.min === 0 && !e.fade) runEvent(e, p, 0, this.rng);
    }
    this.particles.push(p);
  }
}
