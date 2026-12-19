/**
 * Buff 系統（Templet 三件套 · 疊加 · Factor · 每幀迭代）
 *
 * 規格：docs/physics/08-buff-system.md
 * - §1 三層架構（X2BuffTemplet.cpp:17 ParsingScript、克隆 GetClonePtr、
 *   m_vecBuffTempletPtr :3920 / m_vecBuffFactorPtr :3934）
 * - §2 Templet 表結構與 ACCUMULATION_LIMIT 語意（0=並存 / 1=替換 / ≥2=疊 N 層）
 * - §3 枚舉：BUFF_BEHAVIOR_TYPE（X2BuffFactor.h:10，73 值）、
 *   BUFF_FINALIZER_TYPE（:127，15 值）、BUFF_CHANGE_TYPE（:147）、
 *   BUFF_RELATION_TYPE（:156）
 * - §6.2 OnFrameMoveBuff 迭代（X2GameUnit.cpp:12635-12676：Behavior →
 *   FinalizerAndCheckFinish → 計數器/UnSet/DoFinish* → erase）
 * - §8.3 各類 ParsingBehavior lua key（X2BuffBehaviorTemplet.cpp:28-160）
 *
 * 骨架偏離點（roadmap 補齊）：
 * - Displayer（視覺）、KBuffFactor packet 同步、RenderParam 接 rendering/01；
 * - BCT_RELATION_VALUE 的 rate 單位（% vs 倍數）以 value/100 近似（骨架假設）；
 * - 每秒行為的 DRAW_TEXT、custom function 鉤子留 hook 佔位。
 */

// ---------------------------------------------------------------------------
// §3 枚舉（X2BuffFactor.h 逐值 1:1）
// ---------------------------------------------------------------------------

export const BBT = {
  BBT_NONE: 0,
  BBT_CHANGE_NOW_HP_PER_SECOND: 1,
  BBT_CHANGE_NOW_MP_PER_SECOND: 2,
  BBT_REVERSE_LEFT_RIGHT: 3,
  BBT_DASH_IMPOSSIBLE: 4,
  BBT_ATTACK_IMPOSSIBLE: 5,
  BBT_CHANGE_MAX_HP: 6,
  BBT_CHANGE_PHYSIC_ATTACK: 7,
  BBT_CHANGE_MAGIC_ATTACK: 8,
  BBT_CHANGE_PHYSIC_DEFENCE: 9,
  BBT_CHANGE_MAGIC_DEFENCE: 10,
  BBT_CHANGE_ANIM_SPEED: 11,
  BBT_CHANGE_WALK_RUN_SPEED: 12,
  BBT_CHANGE_JUMP_POWER: 13,
  BBT_CHANGE_ACCURACY: 14,
  BBT_CHANGE_AVOIDANCE: 15,
  BBT_CHANGE_CRITICAL_RATE: 16,
  BBT_CHANGE_CRITICAL_ATTACK: 17,
  BBT_CHANGE_ANTI_CRITICAL_RATE: 18,
  BBT_CHANGE_CRITICAL_DEFENCE: 19,
  BBT_CHANGE_ADDITIONAL_ATTACK: 20,
  BBT_CHANGE_ADDITIONAL_DEFENCE: 21,
  BBT_CREATE_BUFF_FACTOR: 22,
  BBT_ABSORB_EFFECT_ATTACK: 23,
  BBT_CHARGE_MP_HIT_MELEE_ATTACK: 24,
  BBT_CHARGE_MP_HIT_RANGE_ATTACK: 25,
  BBT_CHARGE_MP_HITTED: 26,
  BBT_CHANGE_HYPER_MODE: 27,
  BBT_SUPER_ARMOR: 28,
  BBT_CHANGE_FINAL_DAMAGE_MULTIPLIER_MELEE_ATTACK: 29,
  BBT_CHANGE_FINAL_DAMAGE_MULTIPLIER_RANGE_ATTACK: 30,
  BBT_CHANGE_FINAL_DEFENCE_MULTIPLIER: 31,
  BBT_CHANGE_FORCE_DOWN_MULTIPLIER_MELEE_ATTACK: 32,
  BBT_CHANGE_FORCE_DOWN_MULTIPLIER_RANGE_ATTACK: 33,
  BBT_RESET_SKILL_COOL_TIME: 34,
  BBT_CHANGE_UNIT_SCALE: 35,
  BBT_CHANGE_ATTRIBUTE_BLAZE_DEFENCE: 36,
  BBT_CHANGE_ATTRIBUTE_WATER_DEFENCE: 37,
  BBT_CHANGE_ATTRIBUTE_NATURE_DEFENCE: 38,
  BBT_CHANGE_ATTRIBUTE_WIND_DEFENCE: 39,
  BBT_CHANGE_ATTRIBUTE_LIGHT_DEFENCE: 40,
  BBT_CHANGE_ATTRIBUTE_DARK_DEFENCE: 41,
  BBT_CHANGE_EVERY_ATTRIBUTE_DEFENCE: 42,
  BBT_CUSTOM_FUNCTION: 43,
  BBT_DRAIN_HP_NORMAL_ATTACK: 44,
  BBT_EFFECT_SET_WITH_DAMAGE: 45,
  BBT_STUN: 46,
  BBT_FINISH_OTHER_BUFF_DEBUFF: 47,
  BBT_FROZEN: 48,
  BBT_CAN_PASS_UNIT: 49,
  BBT_ATTACK_ALL_TEAM: 50,
  BBT_NEVER_MOVE: 51,
  BBT_CHANGE_MAX_MP: 52,
  BBT_CHANGE_ATTACK_BY_TYPE: 53,
  BBT_CHANGE_ENCHANT_ATTACK_RATE: 54,
  BBT_EMPTY: 55,
  BBT_DOUBLE_ATTACK: 56,
  BBT_CHANGE_ATTACK_SPHERE_SCALE: 57,
  BBT_DOWN_IMPOSSIBLE: 58,
  BBT_ADD_SKILL_LEVEL: 59,
  BBT_SKILL_ATTACK_IMPOSSIBLE: 60,
  BBT_ZX_ATTACK_IMPOSSIBLE: 61,
  BBT_REFLECT_MAGIC: 62,
  BBT_CHANGE_CONSUME_MP_RATE: 63,
  BBT_Z_ATTACK_IMPOSSIBLE: 64,
  BBT_X_ATTACK_IMPOSSIBLE: 65,
  BBT_CHANGE_ATTRIBUTE_BLAZE_ATTACK_RATE: 66,
  BBT_CHANGE_ATTRIBUTE_WATER_ATTACK_RATE: 67,
  BBT_CHANGE_ATTRIBUTE_NATURE_ATTACK_RATE: 68,
  BBT_CHANGE_ATTRIBUTE_WIND_ATTACK_RATE: 69,
  BBT_CHANGE_ATTRIBUTE_LIGHT_ATTACK_RATE: 70,
  BBT_CHANGE_ATTRIBUTE_DARK_ATTACK_RATE: 71,
  BBT_CHANGE_HYPER_CHARGE_SPEED: 72,
} as const;
export type BehaviorType = (typeof BBT)[keyof typeof BBT];

export const BFT = {
  BFT_NONE: 0,
  BFT_TIME: 1,
  BFT_HIT_COUNT: 2,
  BFT_HITTED_COUNT: 3,
  BFT_STATE_CHANGE: 4,
  BFT_DAMAGE_VALUE: 5,
  BFT_PASS_HP: 6,
  BFT_PASS_MP: 7,
  BFT_IMMEDIATE: 8,
  BFT_DUNGEON_STAGE_CHANGE: 9,
  BFT_LIVE_CREATOR: 10,
  BFT_FINISH_HYPER: 11,
  BFT_RIDING_ON_OR_NOT: 12,
  BFT_X2STATE_CHANGE: 13,
  BFT_BUFF: 14,
} as const;
export type FinalizerType = (typeof BFT)[keyof typeof BFT];

export const BCT = {
  BCT_SWAP_VALUE: 0,
  BCT_FIX_VALUE: 1,
  BCT_RELATION_VALUE: 2,
  BCT_PERCENT: 3,
} as const;
export type ChangeType = (typeof BCT)[keyof typeof BCT];

export const BRT = {
  BRT_MAX_HP: 0,
  BRT_PHYSIC_ATTACK: 1,
  BRT_MAGIC_ATTACK: 2,
  BRT_MIX_ATTACK: 3,
  BRT_PHYSIC_DEFENCE: 4,
  BRT_MAGIC_DEFENCE: 5,
  BRT_MIX_DEFENCE: 6,
} as const;
export type RelationType = (typeof BRT)[keyof typeof BRT];

// ---------------------------------------------------------------------------
// §2 Templet 藍圖與實例
// ---------------------------------------------------------------------------

export interface BuffBehavior {
  type: BehaviorType;
  /** ChangeStat/DoubleAttack… 的 BUFF_CHANGE_TYPE */
  changeType?: ChangeType;
  value?: number;
  relationType?: RelationType;
  /** BBT_CHANGE_NOW_*_PER_SECOND 的 TIME_INTERVAL */
  timeInterval?: number;
  /** Identity 類（STUN/FROZEN/CAN_PASS_UNIT…）的開關 */
  flag?: boolean;
}

export interface BuffFinalizer {
  type: FinalizerType;
  /** BFT_TIME 秒數；BFT_HIT_COUNT/HITTED_COUNT 次數（BattleField 檔內無此 key → undefined） */
  threshold?: number;
  /** BUFF_DURATION_TIME_TYPE（X2BuffFinalizerTemplet.cpp:141 只讀此；時長另由呼叫端 Set） */
  durationTimeType?: number;
}

export interface BuffTemplet {
  buffTempletId: number;
  isDebuff: boolean;
  /** 0=可重複並存, 1=替換, ≥2=可疊 N 層（§2） */
  accumulationLimit: number;
  /** 疊層倍率（ACCUMULATION_MULTIPLIER） */
  accumulationMultiplier: number;
  /** REGIST_TYPE → 對應 ENCHANT_TYPE 抗性（UCM） */
  registType: number;
  behaviors: BuffBehavior[];
  finalizers: BuffFinalizer[];
}

export interface BuffInstance {
  /** 克隆序號（同 id 多份並存，m_uiUniqueNum 區分） */
  uniqueNum: number;
  templet: BuffTemplet;
  /** 當前疊層數（≥1） */
  stacks: number;
  /** 剩餘時間（BFT_TIME） */
  timeLeft: number;
  /** 每幀數（IMMEDIATE：1 幀後結束） */
  age: number;
  /** 攻擊/受擊計數（BFT_HIT_COUNT/HITTED_COUNT） */
  hitCount: number;
  hittedCount: number;
  didFinish: boolean;
}

export function cloneBuffInstance(templet: BuffTemplet, uniqueNum: number): BuffInstance {
  return {
    uniqueNum,
    templet,
    stacks: 1,
    timeLeft: templet.finalizers.find((f) => f.type === BFT.BFT_TIME)?.threshold ?? Infinity,
    age: 0,
    hitCount: 0,
    hittedCount: 0,
    didFinish: false,
  };
}

// ---------------------------------------------------------------------------
// §8.3 ChangeStat：BCT × BRT 計算（骨架假設見頭部）
// ---------------------------------------------------------------------------

export interface RelationSources {
  maxHp: number;
  physicAttack: number;
  magicAttack: number;
  mixAttack: number;
  physicDefence: number;
  magicDefence: number;
  mixDefence: number;
}

/** BUFF_CHANGE_TYPE 分派：SWAP→覆蓋 / FIX→加值 / RELATION→聯動源×value% / PERCENT→base×value% */
export function computeChangeStat(
  base: number,
  changeType: ChangeType,
  value: number,
  relationType: RelationType,
  src: RelationSources,
): number {
  switch (changeType) {
    case BCT.BCT_SWAP_VALUE:
      return value;
    case BCT.BCT_FIX_VALUE:
      return base + value;
    case BCT.BCT_RELATION_VALUE: {
      const rel = [
        src.maxHp, src.physicAttack, src.magicAttack, src.mixAttack,
        src.physicDefence, src.magicDefence, src.mixDefence,
      ][relationType];
      return base + (rel * value) / 100;
    }
    case BCT.BCT_PERCENT:
      return base + (base * value) / 100;
    default:
      return base;
  }
}

// ---------------------------------------------------------------------------
// §6.2 OnFrameMoveBuff 迭代容器
// ---------------------------------------------------------------------------

export interface BuffHooks {
  onFinishBehavior?: (inst: BuffInstance) => void;
  onFinishDisplayer?: (inst: BuffInstance) => void;
  /** UnSetSpecificValueByBuffTempletID 近似 */
  onUnsetValue?: (inst: BuffInstance) => void;
  /** BBT_CHANGE_NOW_*_PER_SECOND 的每秒效果回調（value 疊層加權後） */
  onPerSecond?: (inst: BuffInstance, behavior: BuffBehavior, amount: number) => void;
}

export class BuffContainer {
  readonly instances: BuffInstance[] = [];
  numOfBuff = 0;
  numOfDebuff = 0;
  private nextUnique = 1;
  private hooks: BuffHooks;

  constructor(hooks: BuffHooks = {}) {
    this.hooks = hooks;
  }

  /** 套用藍圖：依 ACCUMULATION_LIMIT 決定並存/替換/疊層（§2） */
  apply(templet: BuffTemplet): BuffInstance {
    const existing = this.instances.filter((i) => i.templet.buffTempletId === templet.buffTempletId && !i.didFinish);
    if (templet.accumulationLimit === 1) {
      // 替換：舊的直接移除（DoFinish* + 計數）
      for (const old of existing) this.finish(old);
      return this.pushNew(templet);
    }
    if (templet.accumulationLimit >= 2) {
      const cur = existing[0];
      if (cur) {
        if (cur.stacks < templet.accumulationLimit) {
          cur.stacks += 1; // 疊層
        } else {
          // 滿層：刷新（骨架假設 = 重置時間與計數）
          cur.timeLeft = templet.finalizers.find((f) => f.type === BFT.BFT_TIME)?.threshold ?? Infinity;
          cur.age = 0;
          cur.hitCount = 0;
          cur.hittedCount = 0;
        }
        return cur;
      }
    }
    return this.pushNew(templet);
  }

  private pushNew(templet: BuffTemplet): BuffInstance {
    const inst = cloneBuffInstance(templet, this.nextUnique++);
    this.instances.push(inst);
    if (templet.isDebuff) this.numOfDebuff += 1;
    else this.numOfBuff += 1;
    return inst;
  }

  /** 攻擊命中時（BFT_HIT_COUNT 來源，呼叫端 DamageReact/攻窗） */
  notifyHit(inst: BuffInstance): void {
    inst.hitCount += 1;
  }

  notifyHitted(inst: BuffInstance): void {
    inst.hittedCount += 1;
  }

  /** 狀態切換（BFT_STATE_CHANGE / BFT_X2STATE_CHANGE） */
  notifyStateChange(): void {
    for (const i of this.instances) {
      if (i.templet.finalizers.some((f) => f.type === BFT.BFT_STATE_CHANGE || f.type === BFT.BFT_X2STATE_CHANGE)) {
        i.didFinish = true;
      }
    }
  }

  /** 外部 ReserveToFinish */
  reserveToFinish(inst: BuffInstance): void {
    inst.didFinish = true;
  }

  private checkFinalizer(inst: BuffInstance): void {
    for (const f of inst.templet.finalizers) {
      switch (f.type) {
        case BFT.BFT_TIME:
          if (inst.timeLeft <= 0) inst.didFinish = true;
          break;
        case BFT.BFT_HIT_COUNT:
          if (f.threshold !== undefined && inst.hitCount >= f.threshold) inst.didFinish = true;
          break;
        case BFT.BFT_HITTED_COUNT:
          if (f.threshold !== undefined && inst.hittedCount >= f.threshold) inst.didFinish = true;
          break;
        case BFT.BFT_IMMEDIATE:
          if (inst.age >= 1) inst.didFinish = true; // 1 幀後
          break;
        default:
          break; // 其餘類型（PASS_HP/STAGE/LIVE_CREATOR…）由呼叫端事件驅動
      }
    }
  }

  private finish(inst: BuffInstance): void {
    if (inst.didFinish && this.instances.includes(inst)) {
      // 已由 tick 路徑標記
    }
    inst.didFinish = true;
    if (!this.instances.includes(inst)) return;
    if (inst.templet.isDebuff) this.numOfDebuff = Math.max(0, this.numOfDebuff - 1);
    else this.numOfBuff = Math.max(0, this.numOfBuff - 1);
    this.hooks.onUnsetValue?.(inst);
    this.hooks.onFinishBehavior?.(inst);
    this.hooks.onFinishDisplayer?.(inst);
    const idx = this.instances.indexOf(inst);
    if (idx >= 0) this.instances.splice(idx, 1);
  }

  /** OnFrameMoveBuff（X2GameUnit.cpp:12635）：Behavior → Finalizer → 結束回收 */
  tick(dt: number): void {
    for (const inst of [...this.instances]) {
      inst.age += 1;
      if (inst.timeLeft !== Infinity) inst.timeLeft -= dt;
      // Behavior：每秒資源（TIME_INTERVAL 累積門檻簡化為整段套用一次/interval）
      for (const b of inst.templet.behaviors) {
        if (
          (b.type === BBT.BBT_CHANGE_NOW_HP_PER_SECOND || b.type === BBT.BBT_CHANGE_NOW_MP_PER_SECOND)
          && b.timeInterval !== undefined && b.timeInterval > 0
        ) {
          const intervalFrames = Math.max(1, Math.round(b.timeInterval * 60));
          if (inst.age % intervalFrames === 0) {
            const amount = (b.value ?? 0) * inst.stacks * inst.templet.accumulationMultiplier;
            this.hooks.onPerSecond?.(inst, b, amount);
          }
        }
      }
      this.checkFinalizer(inst);
      if (inst.didFinish) this.finish(inst);
    }
  }

  has(buffTempletId: number): boolean {
    return this.instances.some((i) => i.templet.buffTempletId === buffTempletId);
  }
}

