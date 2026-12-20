/**
 * 粒子系統核心（事件模型 · 發射/生命週期 · handle 池 · 特效鏈）
 *
 * 規格：docs/rendering/03-particle.md
 * - §2 token-stream 格式（Initial/Fade so From A to B → CMinMax + 插值事件）
 * - §3 事件模型（**16 類全**，EventFactory :1670）+ §3.1 RunEvent 觸發語義
 *   （cpp:5402：fade：fNew≥min && fOld<max 窗內每幀；單發：跨界一次 ||
 *   (min==0&&fOld==0)）
 * - §4.1 CreateSequence（cpp:655：模板克隆、handle=index+stamp、池 0x10000）
 * - §4.2 Sequence OnFrameMove（cpp:2938-3266：latency→STOP→trace gap→
 *   seq velocity 位移→trigger 閘→粒子圈（死亡特效鏈/RunEvent/useLand）→
 *   發射 rate×dt 數+excess→InChain）
 * - §4.3 CParticle OnFrameMove（h:309-430：age/eventTimerOld/eventTimer/
 *   nowResetCrash 每幀；**死亡 = age ≥ lifetime**（h:337，非 eventTimer）；
 *   位移 = velocityToAccum 消費 → positionGap → dirSpeed 全軸 →
 *   blackHoleSpeed；gravity v+=g·dt + accum+=0.5·dt²·g cpp:3099-3101）
 * - §10.1 16 事件數值語義（fade 共通式 + 特種：SCALE 非 fade 乘、
 *   Crash 閘+窗、BlackHole/ResetCrash 直設、TEXUV XY、STRETCH；
 *   **D 類**：VELOCITY accum 雙步（cpp:1996-2053 BUG_FIX）、POSITION
 *   PositionGap（cpp:2106-2157）、ROTATE vec3 capture/lerp）
 * - §10.3 CreateNewParticle 初值順序（emitRadius[Min] 洞盒 → Initial 事件；
 *   **D 類**：SPHERICAL_EMIT 球座標分支 cpp:5057-5084 → emitOffset）
 * - §8 WebGPU 對應（CPU 模擬、instanced quad、blend per sequence）
 *
 * 骨架偏離點：tokenizer（§2 詞法）留 §9；SIZE fade 終值以事件固定值近似
 * （① 即設）—— part-final 捕捉語義僅特種類實作；rotate 為 rotate+
 * rotateLocal 合一欄（LOCAL_ROTATE_EFFECT 兩者相加後入 dirSpeed/渲染）。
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
  | 'ET_ROTATE' | 'ET_EVENTTIMER' | 'ET_TEXTURE'
  // ⑩ 特種 9 類（EventFactory :1670；docs §10.1 數值表）
  | 'ET_SCALE' | 'ET_DIR_SPEED' | 'ET_BLACKHOLE' | 'ET_RESET_CRASH'
  | 'ET_CRASH' | 'ET_TEX0UV' | 'ET_TEX1UV' | 'ET_TEX2UV' | 'ET_STRETCH';

export interface ParticleState {
  pos: [number, number, number];
  velocity: [number, number, number];
  color: [number, number, number, number];
  size: [number, number, number];
  /** D 類：rotate+rotateLocal 合一向量（deg；h:379-381 dirSpeed YawPitchRoll
   * 用 rotate+rotateLocal，LOCAL_ROTATE_EFFECT → ROTATE 事件寫此欄） */
  rotate: [number, number, number];
  eventTimer: number;
  eventTimerOld: number;
  textureID: number;
  lifetime: number;
  alive: boolean;
  /** h:314 age 每幀 +；h:337 死亡 = age ≥ lifetime（eventTimer 只驅事件相位） */
  age: number;
  /** DirSpeed 事件值（h:396 dirVec×dirSpeed×dt 消費） */
  dirSpeed: number;
  /** BlackHoleTime 事件值（>0 時序列圈寫 blackHoleSpeed） */
  blackHoleTime: number;
  /** h:389 pos += blackHoleSpeed×dt（序列圈每幀重算 (bhPos−pos)/time） */
  blackHoleSpeed: [number, number, number];
  /** Crash 事件值（渲染期位移，h:631；SKINMESH 亦有 posCrash 消費） */
  crash: [number, number, number];
  /** ResetCrash 事件值（Crash 閘） */
  resetCrash: number;
  /** h:316 每幀 +dt；Crash 事件消耗（cpp:2547-2550） */
  nowResetCrash: number;
  /** TEX0/1/2UV 事件值（UV 位移；quad render 套用 = TEX0UV → cell 包裹，
   *  TEX1/2UV 存值（port 單貼圖 quad 無 stage1/2，留待多貼圖管線）） */
  texUV0: [number, number];
  texUV1: [number, number];
  texUV2: [number, number];
  /** fade part-final（① 窗首捕、② 窗尾設、③ lerp 向它；cpp:2185-2200） */
  texUV0Final: [number, number];
  texUV1Final: [number, number];
  texUV2Final: [number, number];
  /** STRETCH 事件值（h:218 預設 1） */
  stretchScale: number;
  /** part-final 捕捉（特種 fade：① 窗首捕、② 窗尾設、③ lerp 向它） */
  sizeFinal: [number, number, number];
  dirSpeedFinal: number;
  stretchScaleFinal: number;
  /** D 類 velocityToAccumPos（h:224-228 ∫v 積分；VELOCITY 事件 flush、
   *  每幀 move 消費後清零 h:350-351；gravity 補 0.5·dt²·g cpp:3101） */
  velocityToAccum: [number, number, number];
  /** h:206 eventTimerVelocity（VELOCITY_ACCUM_BUG_FIX flush 基準時刻
   *  KTDX.h:375 已啟用；UpdateVelocityAccumPosAndEventTimer h:559-564） */
  eventTimerVelocity: number;
  /** D 類 PositionGap（h:225/h:373 每幀 move 後 pos += gap；
   *  POSITION fade ③ 寫欠量 cpp:2145-2155，①② 與非 fade 清零） */
  positionGap: [number, number, number];
  /** fade 捕捉終值（POSITION→positionFinal cpp:2110、VELOCITY→
   *  velocityFinal cpp:2022、ROTATE→rotateFinal） */
  positionFinal: [number, number, number];
  velocityFinal: [number, number, number];
  rotateFinal: [number, number, number];
  /** h:306 速度旋轉軸（trace 序列 SetAxisRotateDegree；位移向量旋轉用） */
  axisRotateDegree: [number, number, number];
}

export interface ParticleEvent {
  type: EventType;
  /** m_ActualTime 生效時間窗 */
  time: { min: number; max: number };
  /** IsFade：插值 vs 單發 */
  fade: boolean;
  /** 目標值（fade 終值 / 單發值）；randomable 用 MinMax；TEXUV 為 [x,y] */
  final:
    | number
    | [number, number]
    | [number, number, number]
    | [number, number, number, number];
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

/** 特種 fade：① 捕 part-final（不動 live）的類（cpp Scale:1914 / DirSpeed:2477 /
 *  Stretch:2632；D 類補 Rotate cpp:2377-2408 SetRotateFinal/lerp；
 *  TEX0/1/2UV cpp:2185-2200/:2252-2267/:2318-2333 Set*UVFinal+lerp） */
const CAPTURE_TYPES: ReadonlySet<EventType> = new Set([
  'ET_SCALE', 'ET_DIR_SPEED', 'ET_STRETCH', 'ET_ROTATE',
  'ET_TEX0UV', 'ET_TEX1UV', 'ET_TEX2UV',
]);

/**
 * D 類 velocityToAccum：h:559-564 UpdateVelocityAccumPosAndEventTimer ——
 * accum += v×(t − eventTimerVelocity)（t > tV 才動）；VELOCITY 事件在改速前
 * 先 flush 舊速到窗點、改速後由序列圈尾 flush（cpp:5486）補新速段。
 */
function flushVelocityToAccum(part: ParticleState, t: number): void {
  if (part.eventTimerVelocity < t) {
    const d = t - part.eventTimerVelocity;
    part.velocityToAccum[0] += part.velocity[0] * d;
    part.velocityToAccum[1] += part.velocity[1] * d;
    part.velocityToAccum[2] += part.velocity[2] * d;
    part.eventTimerVelocity = t;
  }
}

/**
 * D 類 ET_VELOCITY fade（cpp:1996-2053，SIMULATION + VELOCITY_ACCUM_BUG_FIX
 * KTDX.h:330/:375）：① 窗首 flush(min) → velocityFinal=rand；③ 中段雙步
 * （先 v += remain×ratio×0.5、flush(fNew2)、再 v += remain×ratio——第二步
 * 以改後 v 累加 = cpp:2037-2043 忠實重現）；② 窗尾 v=final。
 * ①③② 為獨立 if（同幀可複合，② 終局覆蓋）。
 */
function velocityFade(
  e: ParticleEvent, part: ParticleState, fOld: number, fNew: number, rng: Rng,
): void {
  if (fOld <= e.time.min) {
    flushVelocityToAccum(part, e.time.min); // h:561 Update(min)
    part.velocityFinal = randFinal3(e, rng);
  }
  { // ③ 中段（fNew2 = min(fNew, max)）
    const lo = Math.max(part.eventTimerVelocity, e.time.min);
    const hi = Math.min(fNew, e.time.max);
    if (lo < hi) {
      const denom = e.time.max - lo || 1;
      const ratio = Math.min(1, Math.max(0, (hi - lo) / denom));
      const rem: [number, number, number] = [
        part.velocityFinal[0] - part.velocity[0],
        part.velocityFinal[1] - part.velocity[1],
        part.velocityFinal[2] - part.velocity[2],
      ];
      part.velocity[0] += rem[0] * (ratio * 0.5);
      part.velocity[1] += rem[1] * (ratio * 0.5);
      part.velocity[2] += rem[2] * (ratio * 0.5);
      flushVelocityToAccum(part, hi);
      part.velocity[0] += rem[0] * ratio;
      part.velocity[1] += rem[1] * ratio;
      part.velocity[2] += rem[2] * ratio;
    }
  }
  if (e.time.max <= fNew) {
    part.velocity = [...part.velocityFinal]; // ② SetVelocity(final, false)
  }
}

/**
 * D 類 ET_POSITION fade（cpp:2106-2157）：① 窗首 positionFinal=rand；
 * ② 窗尾 pos=rand、gap=0；③ 中段 gap = (final − pos) × clamp01 比率——
 * **不動 pos**，欠量由 h:373 每幀 move 後 pos += gap 消費。
 */
function positionFade(
  e: ParticleEvent, part: ParticleState, fOld: number, fNew: number, rng: Rng,
): void {
  if (fOld <= e.time.min) {
    part.positionFinal = randFinal3(e, rng);
  }
  if (e.time.max <= fNew) {
    part.pos = randFinal3(e, rng);
    part.positionGap = [0, 0, 0];
  } else {
    let lo = fOld;
    if (lo < e.time.min) lo = e.time.min;
    const denom = e.time.max - lo || 1;
    const ratio = Math.min(1, Math.max(0, (fNew - lo) / denom));
    part.positionGap = [
      (part.positionFinal[0] - part.pos[0]) * ratio,
      (part.positionFinal[1] - part.pos[1]) * ratio,
      (part.positionFinal[2] - part.pos[2]) * ratio,
    ];
  }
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
    if (e.type === 'ET_CRASH') {
      crashBody(e, part, rng);
      return ran;
    }
    if (e.type === 'ET_VELOCITY') { // D 類：accum 雙步（cpp:1996-2053）
      velocityFade(e, part, fOld, fNew, rng);
      return ran;
    }
    if (e.type === 'ET_POSITION') { // D 類：PositionGap（cpp:2106-2157）
      positionFade(e, part, fOld, fNew, rng);
      return ran;
    }
    if (CAPTURE_TYPES.has(e.type)) {
      // §10.1 特種 fade：①fOld≤min 捕 final ②max≤fNew 設 live ③clamp 線性
      if (fOld <= e.time.min) captureFinal(e, part, rng);
      if (e.time.max <= fNew) {
        setFromFinal(e, part);
      } else {
        let lo = fOld;
        if (lo < e.time.min) lo = e.time.min;
        const denom = e.time.max - lo || 1;
        const ratio = Math.min(1, Math.max(0, (fNew - lo) / denom));
        lerpToFinal(e, part, ratio);
      }
      return ran;
    }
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
    if (e.type === 'ET_CRASH') {
      crashBody(e, part, rng);
      return ran;
    }
    if (e.type === 'ET_VELOCITY') {
      // D 類單發（cpp:2000-2006 BUG_FIX）：Update(min) flush 舊速 → 設新速
      flushVelocityToAccum(part, Math.min(e.time.min, fNew));
      part.velocity = randFinal3(e, rng);
      return ran;
    }
    if (e.type === 'ET_POSITION') {
      // D 類單發（cpp:2099-2103）：直接設 + gap 清零
      part.pos = randFinal3(e, rng);
      part.positionGap = [0, 0, 0];
      return ran;
    }
    applyFinal(e, part, rng, false);
  }
  return ran;
}

/**
 * Crash 事件體（cpp:2545-2568）：閘 nowResetCrash < resetCrash → 不動；
 * 否則消耗（=0）→ 事件窗內 random、窗外 (0,0,0)。fade/單發同體。
 */
function crashBody(e: ParticleEvent, part: ParticleState, rng: Rng): void {
  if (part.nowResetCrash < part.resetCrash) return;
  part.nowResetCrash = 0;
  const inWin = part.eventTimer >= e.time.min && part.eventTimer <= e.time.max;
  part.crash = inWin ? randFinal3(e, rng) : [0, 0, 0];
}

/** ① 捕 part-final（SIZE 捕 size×random 等，cpp Scale:1916） */
function captureFinal(e: ParticleEvent, part: ParticleState, rng: Rng): void {
  switch (e.type) {
    case 'ET_SCALE': {
      const r = randFinal3(e, rng);
      part.sizeFinal = [part.size[0] * r[0], part.size[1] * r[1], part.size[2] * r[2]];
      break;
    }
    case 'ET_DIR_SPEED':
      part.dirSpeedFinal = randFinal(e, rng);
      break;
    case 'ET_STRETCH':
      part.stretchScaleFinal = randFinal(e, rng);
      break;
    case 'ET_ROTATE':
      part.rotateFinal = randFinal3(e, rng); // D 類（cpp:2383 SetRotateFinal）
      break;
    case 'ET_TEX0UV':
      part.texUV0Final = [...(e.final as [number, number])]; // cpp:2185
      break;
    case 'ET_TEX1UV':
      part.texUV1Final = [...(e.final as [number, number])]; // cpp:2252
      break;
    case 'ET_TEX2UV':
      part.texUV2Final = [...(e.final as [number, number])]; // cpp:2318
      break;
    default:
      break;
  }
}

/** ② 窗尾：live ← final */
function setFromFinal(e: ParticleEvent, part: ParticleState): void {
  switch (e.type) {
    case 'ET_SCALE': part.size = [...part.sizeFinal]; break;
    case 'ET_DIR_SPEED': part.dirSpeed = part.dirSpeedFinal; break;
    case 'ET_STRETCH': part.stretchScale = part.stretchScaleFinal; break;
    case 'ET_ROTATE': part.rotate = [...part.rotateFinal]; break;
    case 'ET_TEX0UV': part.texUV0 = [...part.texUV0Final]; break;
    case 'ET_TEX1UV': part.texUV1 = [...part.texUV1Final]; break;
    case 'ET_TEX2UV': part.texUV2 = [...part.texUV2Final]; break;
    default: break;
  }
}

/** ③ live → final 線性 */
function lerpToFinal(e: ParticleEvent, part: ParticleState, ratio: number): void {
  switch (e.type) {
    case 'ET_SCALE':
      part.size = [
        part.size[0] + (part.sizeFinal[0] - part.size[0]) * ratio,
        part.size[1] + (part.sizeFinal[1] - part.size[1]) * ratio,
        part.size[2] + (part.sizeFinal[2] - part.size[2]) * ratio,
      ];
      break;
    case 'ET_DIR_SPEED':
      part.dirSpeed += (part.dirSpeedFinal - part.dirSpeed) * ratio;
      break;
    case 'ET_STRETCH':
      part.stretchScale += (part.stretchScaleFinal - part.stretchScale) * ratio;
      break;
    case 'ET_ROTATE':
      part.rotate = [
        part.rotate[0] + (part.rotateFinal[0] - part.rotate[0]) * ratio,
        part.rotate[1] + (part.rotateFinal[1] - part.rotate[1]) * ratio,
        part.rotate[2] + (part.rotateFinal[2] - part.rotate[2]) * ratio,
      ];
      break;
    case 'ET_TEX0UV':
      part.texUV0 = [
        part.texUV0[0] + (part.texUV0Final[0] - part.texUV0[0]) * ratio,
        part.texUV0[1] + (part.texUV0Final[1] - part.texUV0[1]) * ratio,
      ];
      break;
    case 'ET_TEX1UV':
      part.texUV1 = [
        part.texUV1[0] + (part.texUV1Final[0] - part.texUV1[0]) * ratio,
        part.texUV1[1] + (part.texUV1Final[1] - part.texUV1[1]) * ratio,
      ];
      break;
    case 'ET_TEX2UV':
      part.texUV2 = [
        part.texUV2[0] + (part.texUV2Final[0] - part.texUV2[0]) * ratio,
        part.texUV2[1] + (part.texUV2Final[1] - part.texUV2[1]) * ratio,
      ];
      break;
    default:
      break;
  }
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
      // D 類後 fade/單發皆走 runEvent 特殊體（flush+雙步）；此為直設後備
      part.velocity = randFinal3(e, rng);
      break;
    case 'ET_POSITION':
      // D 類後 fade/單發皆走 positionFade（gap）；此為直設後備
      part.pos = randFinal3(e, rng);
      break;
    case 'ET_ROTATE':
      part.rotate = randFinal3(e, rng); // D 類：vec3 rotate+rotateLocal 合一
      break;
    case 'ET_EVENTTIMER':
      part.eventTimer = randFinal(e, rng);
      break;
    case 'ET_TEXTURE':
      part.textureID = e.final as number;
      break;
    case 'ET_SCALE': {
      // 非 fade：size ×= random（cpp:1910-1912，非覆寫）
      const r = randFinal3(e, rng);
      part.size = [part.size[0] * r[0], part.size[1] * r[1], part.size[2] * r[2]];
      break;
    }
    case 'ET_DIR_SPEED':
      part.dirSpeed = randFinal(e, rng);
      break;
    case 'ET_STRETCH':
      part.stretchScale = randFinal(e, rng);
      break;
    case 'ET_BLACKHOLE':
      part.blackHoleTime = randFinal(e, rng); // cpp:2531-2533 直設（無窗）
      break;
    case 'ET_RESET_CRASH':
      part.resetCrash = randFinal(e, rng); // cpp:2574-2576 直設
      break;
    case 'ET_TEX0UV':
      part.texUV0 = [...(e.final as [number, number])];
      break;
    case 'ET_TEX1UV':
      part.texUV1 = [...(e.final as [number, number])];
      break;
    case 'ET_TEX2UV':
      part.texUV2 = [...(e.final as [number, number])];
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
    case 'ET_ROTATE': {
      // D 類後 fade 走 CAPTURE_TYPES（rotateFinal lerp）；此為直設型後備
      const f = e.final as [number, number, number];
      part.rotate = [
        part.rotate[0] + (f[0] - part.rotate[0]) * ratio,
        part.rotate[1] + (f[1] - part.rotate[1]) * ratio,
        part.rotate[2] + (f[2] - part.rotate[2]) * ratio,
      ];
      break;
    }
    default:
      applyFinal(e, part, () => 0.5, false); // 其餘類到窗尾定值
      break;
  }
}

// ---------------------------------------------------------------------------
// 旋轉（D3DXMatrixRotationYawPitchRoll 對位：M = Ry(yaw)·Rx(pitch)·Rz(roll)）
// ---------------------------------------------------------------------------

/**
 * 以 Yaw(y)/Pitch(x)/Roll(z) 度旋轉向量。
 * 對位 D3DXVec3Transform(RotationYawPitchRoll)（CParticle::OnFrameMove :394-402、
 * 序列 seq-velocity :3008-3013）；(1,0,0) 特例 = dirFromRotateDeg 同式。
 */
export function rotYawPitchRoll(
  v: [number, number, number],
  xDeg: number,
  yDeg: number,
  zDeg: number,
): [number, number, number] {
  const d = Math.PI / 180;
  const cx = Math.cos(xDeg * d); const sx = Math.sin(xDeg * d);
  const cy = Math.cos(yDeg * d); const sy = Math.sin(yDeg * d);
  const cz = Math.cos(zDeg * d); const sz = Math.sin(zDeg * d);
  // M = Ry·Rx·Rz（驗 col1 = dirFromRotateDeg）
  const m00 = cy * cz + sy * sx * sz; const m01 = -cy * sz + sy * sx * cz; const m02 = sy * cx;
  const m10 = cx * sz; const m11 = cx * cz; const m12 = -sx;
  const m20 = -sy * cz + cy * sx * sz; const m21 = sy * sz + cy * sx * cz; const m22 = cy * cx;
  return [
    m00 * v[0] + m01 * v[1] + m02 * v[2],
    m10 * v[0] + m11 * v[1] + m12 * v[2],
    m20 * v[0] + m21 * v[1] + m22 * v[2],
  ];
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
    rotate: [0, 0, 0],
    eventTimer: eventTimerStart,
    eventTimerOld: eventTimerStart,
    textureID: 0,
    lifetime,
    alive: true,
    age: 0,
    dirSpeed: 0,
    blackHoleTime: 0,
    blackHoleSpeed: [0, 0, 0],
    crash: [0, 0, 0],
    resetCrash: 0,
    nowResetCrash: 0,
    texUV0: [0, 0],
    texUV1: [0, 0],
    texUV2: [0, 0],
    texUV0Final: [0, 0],
    texUV1Final: [0, 0],
    texUV2Final: [0, 0],
    stretchScale: 1, // h:218
    sizeFinal: [0, 0, 1],
    dirSpeedFinal: 0,
    stretchScaleFinal: 1,
    velocityToAccum: [0, 0, 0],
    eventTimerVelocity: eventTimerStart, // h:206 flush 基準 = 出生時刻
    positionGap: [0, 0, 0],
    positionFinal: [0, 0, 0],
    velocityFinal: [0, 0, 0],
    rotateFinal: [0, 0, 0],
    axisRotateDegree: [0, 0, 0],
  };
}

/**
 * 每幀（h:309-430 對位，D 類補齊 accum/gap/全軸 dirSpeed）：
 * age/nowResetCrash 遞增 → 死亡先判（age≥lifetime → 不移動不跑事件）→
 * 位移（velocityToAccum 消費+axis 旋轉 → positionGap → dirSpeed 全軸 →
 * blackHoleSpeed）→ gravity（v+=g·dt、accum+=0.5·dt²·g，cpp:3099-3101）。
 * 回傳本幀後是否存活。
 */
export function particleFrameMove(
  p: ParticleState,
  dt: number,
  gravity: [number, number, number],
): boolean {
  if (!p.alive) return false;
  p.age += dt;
  p.eventTimerOld = p.eventTimer;
  p.eventTimer += dt;
  p.nowResetCrash += dt; // h:316
  // h:337 死亡 = age ≥ lifetime（先判：死亡幀不移動）
  if (p.age >= p.lifetime) {
    p.alive = false;
    return false;
  }
  // 位移①：velocityToAccum 消費（h:345-350；可被 axisRotate 旋轉）。
  // h:323-327 noVelocityToAccum 重建路徑在 SIMULATION+BUG_FIX 下不觸發
  // （全 SetVelocity(...,false)，見檔頭）→ 恆 false，不設欄。
  let disp: [number, number, number] = [
    p.velocityToAccum[0], p.velocityToAccum[1], p.velocityToAccum[2],
  ];
  const ax = p.axisRotateDegree;
  if (ax[0] !== 0 || ax[1] !== 0 || ax[2] !== 0) {
    disp = rotYawPitchRoll(disp, ax[0], ax[1], ax[2]);
  }
  p.pos[0] += disp[0];
  p.pos[1] += disp[1];
  p.pos[2] += disp[2];
  p.velocityToAccum = [0, 0, 0]; // h:350-351 消費即清
  // 位移②：PositionGap（h:373 pos += gap；POSITION fade ③ 寫入的欠量）
  p.pos[0] += p.positionGap[0];
  p.pos[1] += p.positionGap[1];
  p.pos[2] += p.positionGap[2];
  // dirSpeed：dirVec=(1,0,0) 以 rotate 全軸 YawPitchRoll × dirSpeed × dt
  // （h:375-389；rotate = rotate+rotateLocal 合一，deg）
  if (p.dirSpeed !== 0) {
    const dir = rotYawPitchRoll([1, 0, 0], p.rotate[0], p.rotate[1], p.rotate[2]);
    p.pos[0] += dir[0] * p.dirSpeed * dt;
    p.pos[1] += dir[1] * p.dirSpeed * dt;
    p.pos[2] += dir[2] * p.dirSpeed * dt;
  }
  // blackHoleSpeed（序列圈上幀寫入）（h:389）
  p.pos[0] += p.blackHoleSpeed[0] * dt;
  p.pos[1] += p.blackHoleSpeed[1] * dt;
  p.pos[2] += p.blackHoleSpeed[2] * dt;
  // gravity（cpp:3099-3101）：v += g·dt；accum += 0.5·dt²·g
  p.velocity[0] += gravity[0] * dt;
  p.velocity[1] += gravity[1] * dt;
  p.velocity[2] += gravity[2] * dt;
  p.velocityToAccum[0] += 0.5 * dt * dt * gravity[0];
  p.velocityToAccum[1] += 0.5 * dt * dt * gravity[1];
  p.velocityToAccum[2] += 0.5 * dt * dt * gravity[2];
  return true;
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
  /** §10.3c 洞盒（EMITRADIUSMIN；≠0 → 挖洞發射，cpp:5095-5130） */
  emitRadiusMin: MinMaxVec3;
  gravity: [number, number, number];
  layer: number;
  /** 特效鏈：粒子死亡時在屍體位置 CreateSequence（§4.2） */
  finalSeqNameList: string[];
  events: ParticleEvent[];
  /** TriggerCount ≤ m_Count → 停發（§4.2） */
  triggerCount: number; // 0=無限
  triggerTime: number; // 秒，0=無限
  /** UseLand：粒子落地反彈（cpp:3072-3103；landPos 為地平面 y） */
  useLand: boolean;
  landPos: number;
  /** Trace：逐幀位置差套用粒子（cpp:2993-3001）+ 軸旋轉 */
  trace: boolean;
  /** BlackHolePos：序列黑洞中心（SetBlackHoleSpeed (bh−pos)/time） */
  blackHolePos: [number, number, number] | null;
  /** PT_*（PT_2D_PLANE/PT_3D_PLANE/PT_MESH/PT_SKINMESH；
   *  D 類 PT_MESH 渲染見 main.ts 粒子圈） */
  particleType: string;
  meshName: string;
  /** BILLBOARDTYPE（cpp:2697 序列預設 BT_ALL；quad/mesh 朝向，
   *  render/billboard.ts —— main.ts 粒子圈消費） */
  billBoardType: string;
  /** MESHRENDERTYPE（cpp:2727 預設 RT_REAL_COLOR；RT_REAL_COLOR/
   *  RT_CARTOON/RT_CARTOON_BLACK_EDGE/RT_CARTOON_COLOR_EDGE 四值
   *  ProcessMeshRenderType :6240-6265 —— PT_MESH 卡通描邊，main 消費） */
  meshRenderType: string;
  /** D 類 SPHERICAL_EMIT（cpp:1372-1376 token → h:134-136 Is*；
   *  發射分支 cpp:5057-5084：radius.max≠0 → 球座標 offset）——
   *  azimuth/polar 已轉弧度（cpp:1409-1420 deg×π/180） */
  sphericalEmitRadius?: MinMax;
  sphericalEmitAzimuth?: MinMax;
  sphericalEmitPolar?: MinMax;
  /** SPHERICAL_EMITROTATION（弧度 vec3；emit 時 YawPitchRoll 再 axisAngle） */
  sphericalEmitRotation?: [number, number, number];
  /** SOURCEBLENDMODE/DESTBLENDMODE（D3DBLEND_*；PT_MESH 管線變體用，
   *  預設 SRCALPHA/INVSRCALPHA 同 script常見值） */
  sourceBlend: string;
  destBlend: string;
  // CreateSequence 覆寫欄（§4.1 cpp:655 參數；非模板預設）
  /** 延遲啟動秒數（cpp:2960 m_LatencyTime） */
  latency?: number;
  /** 序列自身速度（cpp:3002-3013 位移×axis 旋轉） */
  velocity?: [number, number, number];
  /** 序列旋轉軸（emit 偏移與位移共用，cpp:5121-5133） */
  axisAngle?: [number, number, number];
}

export function makeTemplet(over: Partial<SequenceTemplet> & { name: string }): SequenceTemplet {
  return {
    lifetime: new MinMax(1),
    numParticles: 100,
    emitRate: new MinMax(50),
    emitRadius: new MinMaxVec3(new MinMax(0), new MinMax(0), new MinMax(0)),
    emitRadiusMin: new MinMaxVec3(new MinMax(0), new MinMax(0), new MinMax(0)),
    gravity: [0, 0, 0],
    layer: 14,
    finalSeqNameList: [],
    events: [],
    triggerCount: 0,
    triggerTime: 0,
    useLand: false,
    landPos: 0,
    trace: false,
    blackHolePos: null,
    particleType: 'PT_2D_PLANE',
    meshName: '',
    billBoardType: 'BT_ALL', // cpp:2697 序列預設
    meshRenderType: 'RT_REAL_COLOR', // cpp:2727 序列預設
    sourceBlend: 'D3DBLEND_SRCALPHA',
    destBlend: 'D3DBLEND_INVSRCALPHA',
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
      latency?: number;
      velocity?: [number, number, number];
      axisAngle?: [number, number, number];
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

  /** 渲染取樣（§8：instanced quad 由呼叫端組；⑪ 附 scaleFactor 供 sink 縮放） */
  *visibleParticles(): Generator<{
    p: ParticleState; layer: number; seq: string;
    scale: [number, number, number];
    /** D 類：PT_MESH 渲染需 particleType/meshName/blend（main.ts 粒子圈） */
    templet: SequenceTemplet;
  }> {
    for (const inst of this.pool) {
      if (!inst) continue;
      for (const p of inst.particles) {
        if (p.alive) {
          yield {
            p, layer: inst.templet.layer, seq: inst.templet.name,
            scale: inst.scaleFactor, templet: inst.templet,
          };
        }
      }
    }
  }
}

// ---------------------------------------------------------------------------
// §4.2 CParticleEventSequence::OnFrameMove（cpp:2938-3266）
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
  /** 延遲啟動（cpp:2960：>0 遞減 return，不推 time 不發射） */
  latency: number;
  /** 序列速度（cpp:3002；CreateSequence 覆寫） */
  private readonly velocity: [number, number, number];
  /** 序列旋轉軸（cpp:3008 + emit 偏移 :5121；⑪ sink setParticleRotation 可寫） */
  axisAngle: [number, number, number];
  /** SetScaleFactor（h:1431 m_ScaleFactor；X2EffectSet :599 粒子序列縮放） */
  scaleFactor: [number, number, number] = [1, 1, 1];
  /** Trace 上幀序列位置（cpp:2993 gap = pos − oldPos） */
  private oldPos: [number, number, number];

  constructor(
    templet: SequenceTemplet & { manual?: boolean },
    pos: [number, number, number],
    rng: Rng,
    spawnFinal: (name: string, pos: [number, number, number]) => void,
  ) {
    this.templet = templet;
    this.pos = [...pos];
    this.oldPos = [...pos];
    this.rng = rng;
    this.spawnFinal = spawnFinal;
    this.manual = templet.manual === true;
    this.latency = templet.latency ?? 0;
    this.velocity = templet.velocity ?? [0, 0, 0];
    this.axisAngle = [...(templet.axisAngle ?? [0, 0, 0])];
  }

  onFrameMove(dt: number): void {
    if (this.bDelete) return;
    // latency（cpp:2960-2964：>0 遞減 return —— time/發射全凍結）
    if (this.latency > 0) {
      this.latency -= dt;
      return;
    }
    // trace gap（cpp:2993-3001：本幀序列位移 → 套用粒子）
    let gap: [number, number, number] | null = null;
    if (this.templet.trace) {
      gap = [
        this.pos[0] - this.oldPos[0],
        this.pos[1] - this.oldPos[1],
        this.pos[2] - this.oldPos[2],
      ];
      this.oldPos = [...this.pos];
    }
    // 序列自身速度位移（cpp:3002-3013：axis 旋轉後加到 m_Position）
    if (this.velocity[0] !== 0 || this.velocity[1] !== 0 || this.velocity[2] !== 0) {
      const d = rotYawPitchRoll(
        [this.velocity[0] * dt, this.velocity[1] * dt, this.velocity[2] * dt],
        this.axisAngle[0], this.axisAngle[1], this.axisAngle[2],
      );
      this.pos[0] += d[0];
      this.pos[1] += d[1];
      this.pos[2] += d[2];
    }
    // trigger 閘（§4.2）
    const trigTimeOut = this.templet.triggerTime > 0 && this.time >= this.templet.triggerTime;
    const trigCountOut = this.templet.triggerCount > 0 && this.emitted >= this.templet.triggerCount;
    const stopped = trigTimeOut || trigCountOut;

    // 粒子迴圈（cpp:3018-3117：死亡→特效鏈；RunEvent→useLand）
    for (const p of this.particles) {
      if (!p.alive) continue;
      if (!particleFrameMove(p, dt, this.templet.gravity)) {
        // 死亡幀：特效鏈（cpp:3024-3032）——事件不跑（OnFrameMove false 先行）
        for (const n of this.templet.finalSeqNameList) this.spawnFinal(n, [...p.pos]);
        continue;
      }
      if (gap !== null) {
        p.pos[0] += gap[0];
        p.pos[1] += gap[1];
        p.pos[2] += gap[2];
        p.axisRotateDegree = this.axisAngle; // cpp:3030 SetAxisRotateDegree
      }
      // blackHoleSpeed 重算（cpp:3034-3038：上幀消費後更新）
      const bh = this.templet.blackHolePos;
      if (bh !== null && p.blackHoleTime > 0) {
        p.blackHoleSpeed = [
          (bh[0] - p.pos[0]) / p.blackHoleTime,
          (bh[1] - p.pos[1]) / p.blackHoleTime,
          (bh[2] - p.pos[2]) / p.blackHoleTime,
        ];
      }
      // RunEvent（cpp:3054）
      for (const e of this.templet.events) runEvent(e, p, dt, this.rng);
      // D 類：事件後 accum flush 到 eventTimer（cpp:5486 Update(fNew)——
      // gravity 已先行 v+=g·dt，此 flush 以新速補 dt 段，與 cpp 同序）
      flushVelocityToAccum(p, p.eventTimer);
      // UseLand（cpp:3072-3103：落地貼地 + 低速歸零 / 高速減速反彈；
      // D 類：SIMULATION 下同步寫 accum.y —— 低速=0、反彈=新速×dt cpp:3161-3168）
      if (this.templet.useLand && p.pos[1] < this.templet.landPos) {
        p.pos[1] = this.templet.landPos;
        if (p.velocity[1] < 0) {
          if (Math.abs(p.velocity[1]) <= 50) {
            p.velocity[1] = 0;
            p.velocityToAccum[1] = 0;
          } else {
            p.velocity[1] *= -0.5;
            p.velocityToAccum[1] = p.velocity[1] * dt;
          }
        }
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

  /**
   * §10.3 CreateNewParticle 初值順序（emitRadius 偏移（洞盒/軸旋轉）→
   * Initial 事件 min==0）。
   */
  private createParticle(): void {
    const off = this.emitOffset();
    const pos: [number, number, number] = [
      this.pos[0] + off[0], this.pos[1] + off[1], this.pos[2] + off[2],
    ];
    const lifetime = this.templet.lifetime.random(this.rng);
    // 粒子出生錯開相位（§3.1：SetEventTimer(random in range)）—— 骨架 0 起
    const start = this.templet.lifetime.random(this.rng) * 0;
    const p = makeParticle(pos, lifetime, start);
    // ⑤ Initial 事件（min==0）一次性套用
    for (const e of this.templet.events) {
      if (e.time.min === 0 && !e.fade) runEvent(e, p, 0, this.rng);
    }
    this.particles.push(p);
  }

  /** emitRadius 偏移（D 類：SPHERICAL_EMIT 分支 cpp:5057-5084 優先——
   *  radius.max≠0 → 球座標 offset → sphericalEmitRotation（弧度）→
   *  axisAngle（度）→ pos=partSysPos+offset；否則 emitRadius 洞盒分支
   *  cpp:5095-5133（PARTICLE_EMIT_REGION_TEST）→ axisAngle 旋轉偏移） */
  private emitOffset(): [number, number, number] {
    const sph = this.templet.sphericalEmitRadius;
    if (sph !== undefined && sph.max !== 0) {
      const radial = sph.random(this.rng);
      const az = (this.templet.sphericalEmitAzimuth ?? new MinMax(0)).random(this.rng);
      const pol = (this.templet.sphericalEmitPolar ?? new MinMax(0)).random(this.rng);
      let off: [number, number, number] = [
        radial * Math.cos(az) * Math.cos(pol),
        radial * Math.sin(pol),
        radial * Math.sin(az) * Math.cos(pol),
      ];
      const rot = this.templet.sphericalEmitRotation;
      if (rot !== undefined && (rot[0] !== 0 || rot[1] !== 0 || rot[2] !== 0)) {
        // cpp:5071 YawPitchRoll(rot.y, rot.x, rot.z)——rot 已是弧度 → 轉 deg
        const k = 180 / Math.PI;
        off = rotYawPitchRoll(off, rot[0] * k, rot[1] * k, rot[2] * k);
      }
      const ax = this.templet.axisAngle ?? [0, 0, 0];
      if (ax[0] !== 0 || ax[1] !== 0 || ax[2] !== 0) {
        off = rotYawPitchRoll(off, ax[0], ax[1], ax[2]); // cpp:5078 deg
      }
      return off;
    }
    const r = this.templet.emitRadius;
    const mn = this.templet.emitRadiusMin;
    const zeroMin =
      mn.x.min === 0 && mn.x.max === 0 && mn.y.min === 0 && mn.y.max === 0
      && mn.z.min === 0 && mn.z.max === 0;
    let off: [number, number, number];
    if (!zeroMin) {
      // 洞盒：各軸 50/50 取 [radius.min, min.min] 或 [min.max, radius.max]（:5097-5121）
      const coin = this.rng() < 0.5;
      off = [
        coin ? r.x.min + (mn.x.min - r.x.min) * this.rng()
          : mn.x.max + (r.x.max - mn.x.max) * this.rng(),
        coin ? r.y.min + (mn.y.min - r.y.min) * this.rng()
          : mn.y.max + (r.y.max - mn.y.max) * this.rng(),
        coin ? r.z.min + (mn.z.min - r.z.min) * this.rng()
          : mn.z.max + (r.z.max - mn.z.max) * this.rng(),
      ];
    } else {
      off = r.random(this.rng);
    }
    const ax = this.templet.axisAngle ?? [0, 0, 0];
    if (ax[0] !== 0 || ax[1] !== 0 || ax[2] !== 0) {
      return rotYawPitchRoll(off, ax[0], ax[1], ax[2]);
    }
    return off;
  }
}
