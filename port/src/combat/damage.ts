/**
 * 傷害管線（DamageCheck → GetFinalDamage → DamageReact 後乘算 → 扣血）
 *
 * 規格：docs/physics/06-damage-pipeline.md
 * - §1 總流程（X2DamageManager.cpp:578/1260-1303、X2GUUser.cpp:7596）
 * - §2 命中間隔 Hit Gap + 群組傷害（X2DamageManager.cpp:1303/3377/3408、
 *   X2GameUnit.cpp:14643）與命中率 CalcHitDodgePercent（:2688）
 * - §4 GetFinalDamage（X2GameUnit.cpp:1987-2923）：4.3 攻防 Power、
 *   4.4 防禦率常數組（62/348）、4.5 乘算鏈
 * - §3.2/§10 DamageReact 後乘算與爆擊/背擊/雙擊/吸血（X2GUUser.cpp:8841-9146）
 * - 枚舉：X2DamageManager.h:197-239（REACT_TYPE）、:55-70（DAMAGE_TYPE）、
 *   X2Game.h:59（GAME_TYPE）
 *
 * 骨架偏離點（roadmap 補齊）：
 * - §4.5 ⑥-⑩（NPC 倒地/SMA/PVP 團隊/socket/Stigma/Henir…）與
 *   4.1 被動技能前置（ConfidenceVictory/Manaflow/SharpenArrow…）→
 *   以可插拔 hook（預設 1/0）佔位；
 * - 減免鏈的 parry/reduce%/骨盾/enchant/headshot 以輸入欄近似；
 * - CalcHitDodgePercent 的反擊窗/魔法反射早退未實作（必中條件由輸入指定）。
 */

// ---------------------------------------------------------------------------
// 枚舉
// ---------------------------------------------------------------------------

/** X2DamageManager.h:197-239 REACT_TYPE（順序 1:1） */
export const RT = {
  RT_NO_DAMAGE: 0,
  RT_SMALL_DAMAGE: 1,
  RT_BIG_DAMAGE: 2,
  RT_DOWN: 3,
  RT_UP: 4,
  RT_FLY: 5,
  RT_REVENGE: 6,
  RT_DUMMY_DAMAGE: 7,
  RT_GROGGY: 8,
  RT_GUARD: 9,
  RT_SENSOR: 10,
  RT_CREATE_DAMAGE_EFFECT: 11,
  RT_CREATE_EFFECT_SET: 12,
  RT_GRAPPLE: 13,
  RT_THROW: 14,
  RT_BOUNDING: 15,
  RT_DRAG_UP: 16,
  RT_REFLECT: 17,
  RT_FLIP_SAME_DIR: 18,
  RT_ABSORB_MAGIC: 19,
  RT_AVOIDANCE: 20,
  RT_FLIP_DIFF_DIR: 21,
  RT_FLIP_DIFF_DIR_DUMMY_DAMAGE: 22,
} as const;
export type ReactType = (typeof RT)[keyof typeof RT];

/** X2DamageManager.h:55-70 DAMAGE_TYPE */
export const DT = {
  DT_PHYSIC: 0,
  DT_MAGIC: 1,
  DT_MIX: 2,
  DT_WEAPON_PHYSIC: 3,
  DT_WEAPON_MAGIC: 4,
  DT_WEAPON_MIX: 5,
  DT_BUFF: 6,
} as const;
export type DamageType = (typeof DT)[keyof typeof DT];

/** X2Game.h:59 GAME_TYPE */
export const GT = {
  GT_NONE: 0,
  GT_PVP: 1,
  GT_DUNGEON: 2,
  GT_BATTLE_FIELD: 3,
} as const;
export type GameType = (typeof GT)[keyof typeof GT];

// ---------------------------------------------------------------------------
// §4.4 防禦率常數組（唯一常數組）
// ---------------------------------------------------------------------------

export const MAGIC_DEFENCE_POWER_DELTA = 62;
export const MAGIC_DEFENCE_POWER_LV1 = 410 - 62; // 348

/** fFullDefencePowerByAttackerLevel = 348 + 62 × attackerLevel */
export function fullDefencePowerByAttackerLevel(attackerLevel: number): number {
  return MAGIC_DEFENCE_POWER_LV1 + MAGIC_DEFENCE_POWER_DELTA * attackerLevel;
}

/** docs §4.4：GT_DUNGEON/BATTLE_FIELD 與 GT_PVP 兩式 */
export function calcDefencePowerRate(
  defencePower: number,
  lvFactor: number,
  attackerLevel: number,
  gameType: GameType,
): number {
  const full = fullDefencePowerByAttackerLevel(attackerLevel);
  if (gameType === GT.GT_PVP) {
    // PVP 只取攻擊者等級防禦增量的 10%
    return defencePower / (MAGIC_DEFENCE_POWER_LV1 + (full - MAGIC_DEFENCE_POWER_LV1) * 0.1);
  }
  // GT_DUNGEON / GT_BATTLE_FIELD（GT_NONE 同式）
  return (defencePower * lvFactor) / full;
}

// ---------------------------------------------------------------------------
// §4 GetFinalDamage — 骨架子集（4.3 / 4.4 / 4.5 ①-⑤）
// ---------------------------------------------------------------------------

export interface FinalDamageInput {
  damageType: DamageType;
  gameType: GameType;
  attackerLevel: number;
  // 4.1 攻防基礎值
  physicAttack: number;
  magicAttack: number;
  physicDefence: number;
  magicDefence: number;
  /** DT_WEAPON_* 的武器攻（§4.3 只用 GetItemAttackPower） */
  weaponAttack?: number;
  // 4.2 係數
  lvFactor: number;
  /** 冰凍減防後的總率：1 − First/Second/ThirdDefenceDebuffPercent/100 */
  frozenDebuffDefenceRate?: number; // 預設 1
  /** penetrate 或 ignoreDefence → fPiercingDefenceFactor = 0 */
  piercing?: boolean;
  /** ENCHANT_BALANCE 衝擊 debuff → 0.1 */
  shockDebuffDefenceRate?: number; // 預設 0
  /** SI_P_ADM_SHADOW_DATH 等 */
  defenceRateBySkill?: number; // 預設 1
  // damage 表
  /** PHYSIC/MAGIC 的 powerRate；MIX 兩側同值（骨架簡化） */
  powerRate: number;
  // 4.5 ②-⑤
  dungeonRate?: number; // 預設 1
  pvpRate?: number; // 預設 1
  /** ③ GetFinalDamage_WayOfSword（X2GameUnit.h:2131 預設 1） */
  wayOfSwordRate?: number;
  /** ④ defender GetAdditionalFinalDefenceMultiplier（預設 1） */
  additionalFinalDefenceMultiplier?: number;
  /** ④ attacker melee/range GetAdditionalFinalDamageMultiplier（預設 1） */
  additionalFinalDamageMultiplier?: number;
  /** ⑤ 減傷%：m_DamageReducePercent + guard（上限 100；penetrate 跳過） */
  damageReducePercent?: number;
  // 可插拔 hook（① GetFinalDamageToBeChangedByActiveSkill、⑫ defender、⑬ attacker）
  hooks?: {
    byActiveSkill?: (dmg: number) => number;
    byDefenderSkill?: (dmg: number) => number;
    byAttackerSkill?: (dmg: number) => number;
  };
}

/** docs §4.3 攻/防 Power 依 damageType */
export function selectPower(input: FinalDamageInput): { atk: number; def: number; atkM?: number } {
  const {
    damageType, physicAttack, magicAttack, physicDefence, magicDefence, weaponAttack = 0,
  } = input;
  switch (damageType) {
    case DT.DT_PHYSIC:
      return { atk: physicAttack, def: physicDefence };
    case DT.DT_MAGIC:
      return { atk: magicAttack, def: magicDefence };
    case DT.DT_MIX:
      return {
        atk: physicAttack,
        atkM: magicAttack,
        def: (physicDefence + magicDefence) * 0.5,
      };
    case DT.DT_WEAPON_PHYSIC:
      return { atk: weaponAttack, def: physicDefence };
    case DT.DT_WEAPON_MAGIC:
      return { atk: weaponAttack, def: magicDefence };
    case DT.DT_WEAPON_MIX:
      return { atk: weaponAttack, def: (physicDefence + magicDefence) * 0.5 };
    default:
      return { atk: 0, def: 0 };
  }
}

/** docs §4.5：fDamageRateByDefencePowerRate（下限 0） */
export function damageRateByDefencePowerRate(input: FinalDamageInput): number {
  const frozen = input.frozenDebuffDefenceRate ?? 1;
  const skill = input.defenceRateBySkill ?? 1;
  const shock = input.shockDebuffDefenceRate ?? 0;
  const { def } = selectPower(input);
  const rate = calcDefencePowerRate(def, input.lvFactor, input.attackerLevel, input.gameType);
  return Math.max(0, 1 - rate * frozen * skill - shock);
}

/** docs §4 GetFinalDamage 骨架鏈（①-⑤ + hook，clamp ≥ 0） */
export function getFinalDamage(input: FinalDamageInput): number {
  const { atk, atkM } = selectPower(input);
  const dmgRate = damageRateByDefencePowerRate(input);

  // ① fAttackerPowerRateByMotion × fDamageRateByDefencePowerRate
  let dmg: number;
  if (input.damageType === DT.DT_MIX && atkM !== undefined) {
    dmg = 0.5 * (atk * input.powerRate + atkM * input.powerRate) * dmgRate;
  } else {
    dmg = atk * input.powerRate * dmgRate;
  }
  dmg = input.hooks?.byActiveSkill?.(dmg) ?? dmg;

  // ② 場地倍率
  dmg *= input.gameType === GT.GT_PVP ? (input.pvpRate ?? 1) : (input.dungeonRate ?? 1);
  // ③ WayOfSword
  dmg *= input.wayOfSwordRate ?? 1;
  // ④ 附加倍率（(mult−1) 加成語意等價 ×mult）
  dmg *= input.additionalFinalDefenceMultiplier ?? 1;
  dmg *= input.additionalFinalDamageMultiplier ?? 1;
  // ⑤ 減傷%（penetrate 跳過；rate 上限 100）
  if (!input.piercing) {
    const reduce = Math.min(100, Math.max(0, input.damageReducePercent ?? 0));
    dmg *= (100 - reduce) / 100;
  }
  dmg = input.hooks?.byDefenderSkill?.(dmg) ?? dmg;
  dmg = input.hooks?.byAttackerSkill?.(dmg) ?? dmg;

  return Math.max(0, dmg);
}

// ---------------------------------------------------------------------------
// §3.2 + §10 DamageReact 後乘算（parry → 減免 → 爆擊 → 背擊 → 雙擊 → 吸血）
// ---------------------------------------------------------------------------

export interface ReactPostInput {
  finalDamage: number;
  /** Raven parry / Eve maneuver：×0.25（:8853/:8885） */
  parry?: boolean;
  /** GetBasicReducedDamagePercent − monster 修正（m_bPenetrate 時跳過） */
  reducedPercent?: number; // 0..1
  penetrate?: boolean;
  // 爆擊（§10.1）
  criticalRate: number;
  /** GetCriticalValue（攻側） */
  criticalValue: number;
  /** GetCriticalDefence（防側） */
  criticalDefence: number;
  /** 防禦方 antiCritical 扣減（下限 0） */
  antiCriticalRate?: number;
  isMagicDamage?: boolean;
  /** 背擊時爆擊率 ×1.5（ADD_BACKATTACK :8987） */
  isBackAttack?: boolean;
  // 背擊（§10.2 非爆擊 ×1.1）
  backAttackMultiplier?: number; // 預設 1.1
  // 雙擊（§10.3 ×2）
  doubleAttack?: boolean;
  // 吸血（§10.3 fDrainHpRate）
  drainHpRate?: number;
  /** 決定性測試注入（原版 GetRandomFloat(SRO_ATTACK_CRITICAL)） */
  roll: () => number;
}

export interface ReactPostResult {
  damage: number;
  critical: boolean;
  backAttack: boolean;
  doubleAttack: boolean;
  drain: number;
}

/** docs §3.2 減免鏈 + §10.1-10.3：回傳扣血量與各旗標 */
export function damageReactPost(input: ReactPostInput): ReactPostResult {
  let dmg = input.finalDamage;
  if (input.parry) dmg *= 0.25;
  if (!input.penetrate) {
    const r = Math.min(1, Math.max(0, input.reducedPercent ?? 0));
    dmg *= 1 - r;
  }
  // 骨盾 / enchant resist / headshot：hook 佔位（見頭部偏離點）

  // §10.1 爆擊判定
  let rate = Math.max(0, input.criticalRate - (input.antiCriticalRate ?? 0));
  if (input.isBackAttack) rate *= 1.5;
  const critical = rate > 0 && input.roll() <= rate;
  let backAttack = false;
  if (critical) {
    const critMult = input.criticalValue * input.criticalDefence;
    if (input.isMagicDamage) {
      dmg *= critMult; // 魔法系直接乘
    } else if (critMult >= 1.0) {
      dmg *= critMult; // 物理系僅 ≥1.0 才乘（:9068-9071）
    }
  } else if (input.isBackAttack) {
    // §10.2 ADD_BACKATTACK :9080-9091
    dmg *= input.backAttackMultiplier ?? 1.1;
    backAttack = true;
  }

  // §10.3 Double Attack ×2
  const doubleAttack = input.doubleAttack === true;
  if (doubleAttack) dmg *= 2;

  dmg = Math.max(0, dmg);

  // §10.3 吸血（AT_SPECIAL 除外，呼叫端把關）
  const drain = dmg * (input.drainHpRate ?? 0);

  return { damage: dmg, critical, backAttack, doubleAttack, drain };
}

// ---------------------------------------------------------------------------
// §2 命中率（CalcHitDodgePercent 骨架）
// ---------------------------------------------------------------------------

export interface HitDodgeInput {
  /** 必中（反擊窗/魔法反射/m_bNoMiss 等早退 → 1.0） */
  guaranteed?: boolean;
  accuracyRate?: number; // GetAccuracyPercent，預設 1
  avoidRate?: number; // GetAvoidancePercent 基準 1.0
  extraEvadeRate?: number; // SMA 額外閃避，預設 0
  roll: () => number;
}

/** docs §2：fHitRate = attacker hit − defender evade；miss → RT_AVOIDANCE */
export function rollHit(input: HitDodgeInput): boolean {
  if (input.guaranteed) return true;
  const hit = (input.accuracyRate ?? 1) * 1.0;
  const evade = (input.avoidRate ?? 1.0) + (input.extraEvadeRate ?? 0) - 1.0;
  const hitRate = hit - evade;
  return input.roll() <= hitRate;
}

// ---------------------------------------------------------------------------
// §2 Hit Gap 與群組傷害計時器
// ---------------------------------------------------------------------------

/** 同一攻擊者對同一 defender 的再命中冷卻（fHitGap，lua HIT_GAP） */
export class HitGapTracker {
  private gaps = new Map<string, number>();

  private key(attackerUID: number, defenderUID: number): string {
    return `${attackerUID}:${defenderUID}`;
  }

  /** 期間該單位跳過（UnitToUnit :1303） */
  canHit(attackerUID: number, defenderUID: number): boolean {
    return (this.gaps.get(this.key(attackerUID, defenderUID)) ?? 0) <= 0;
  }

  onHit(attackerUID: number, defenderUID: number, hitGap: number): void {
    this.gaps.set(this.key(attackerUID, defenderUID), hitGap);
  }

  /** X2GameUnit.cpp:14643 每幀遞減（同 ProcessGroupDamageData 語意） */
  tick(dt: number): void {
    for (const [k, v] of this.gaps) {
      const n = v - dt;
      if (n <= 0) this.gaps.delete(k);
      else this.gaps.set(k, n);
    }
  }
}

export interface GroupDamageRecord {
  effectName: string;
  attackerUID: number;
  type: number;
  hitGap: number;
}

/** 群組傷害（CheckActiveGroupDamage :3377 / SetGroupDamage :3408） */
export class GroupDamageTracker {
  records: GroupDamageRecord[] = [];

  /** 有同攻擊者 UID+類型、同特效名、hitGap>0 的記錄 → 跳過本次傷害檢查 */
  checkActive(effectName: string, attackerUID: number, type: number): boolean {
    return this.records.some(
      (r) => r.effectName === effectName && r.attackerUID === attackerUID
        && r.type === type && r.hitGap > 0,
    );
  }

  setGroup(effectName: string, attackerUID: number, type: number, hitGap: number): void {
    const found = this.records.find(
      (r) => r.effectName === effectName && r.attackerUID === attackerUID && r.type === type,
    );
    if (found) found.hitGap = hitGap;
    else this.records.push({ effectName, attackerUID, type, hitGap });
  }

  /** 每幀 m_fHitGFap -= dt，≤0 移除（ProcessGroupDamageData :14643） */
  tick(dt: number): void {
    for (const r of this.records) r.hitGap -= dt;
    this.records = this.records.filter((r) => r.hitGap > 0);
  }
}
