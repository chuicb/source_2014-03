/**
 * 技能樹（SkillTemplet · SkillTreeTemplet · UserSkillTree）
 *
 * 規格：docs/physics/09-skill-tree.md
 * - §1 三類分工（X2SkillTree.h:22/2005-2268、X2UserSkillTree.h:9/:212/:251）
 * - §2 載入管線（X2SkillTree.cpp:102-152）、AddSkillTemplet_LUA key（:337-988）、
 *   AddSkillTreeTemplet_LUA（:248）、SkillData.lua（§2.3：
 *   CalcLevelUpIncreaseSkillPoint(slot)=slot/10+4、AddSealSkillInfo、SPRT 曲線）
 * - §3 SKILL_TYPE（X2SkillTree.h:26+ 14 值）、ASUT（:56，6 值）
 * - §7 SKILL_ABILITY_TYPE 全量 142 值（X2SkillTree.h:1546 起）
 * - §4 與戰鬥掛鉤：GetSkillAbilityValue(SA_*, level)（06 §4.1）、
 *   m_vecSkillCoolTime[level-1]/m_vecMPConsumption[level-1]（07 §2.4）、
 *   GetPowerRate = m_vecPowerRate[level-1] × SPRT 曲線（06 §5）
 *
 * 骨架偏離點（roadmap 補齊）：
 * - 737 個 SKILL_ID 值與逐技能資料（NewSkillTempletVer2.lua 2.2MB）→
 *   資料驅動載入器留待 KOM/JS parser 段；
 * - SkillNote / SkillLevelUpSocket（§8）未實作；
 * - 舊制（非 UPGRADE_2013）欄位不載。
 */

// ---------------------------------------------------------------------------
// §3/§7 枚舉（X2SkillTree.h 逐值 1:1）
// ---------------------------------------------------------------------------

export const ST = {
  ST_NONE: 0,
  ST_PASSIVE_PHYSIC_ATTACK: 1,
  ST_PASSIVE_MAGIC_ATTACK: 2,
  ST_PASSIVE_MAGIC_DEFENCE: 3,
  ST_PASSIVE_PHYSIC_DEFENCE: 4,
  ST_BUFF: 5,
  ST_ACTIVE: 6,
  ST_SPECIAL_ACTIVE: 7,
  ST_PASSIVE: 8,
  ST_GUILD_PASSIVE_PHYSIC_ATTACK_MAGIC_DEFENCE: 9,
  ST_GUILD_PASSIVE_MAGIC_ATTCK_PHYSIC_DEFENCE: 10,
  ST_GUILD_PASSIVE: 11,
  ST_RELATIONSHIP_SKILL: 12,
  ST_HYPER_ACTIVE_SKILL: 13,
} as const;
export type SkillType = (typeof ST)[keyof typeof ST];

export const ASUT = {
  ASUT_NONE: 0,
  ASUT_GROUND: 1,
  ASUT_AIR: 2,
  ASUT_ANYTIME: 3,
  ASUT_AIR_ONLY: 4,
  ASUT_ANYTIME_EXCEPT_AIR: 5,
} as const;
export type ActiveSkillUseCondition = (typeof ASUT)[keyof typeof ASUT];

const SA_NAMES = [
  'SA_INVALID', 'SA_EFFECTIVE_TIME', 'SA_EFFECTIVE_COUNT', 'SA_SKILL_ID',
  'SA_COMBO_ID', 'SA_EFFECTIVE_RATE', 'SA_ATK_REL', 'SA_ATK_PHYSIC_REL',
  'SA_ATK_MAGIC_REL', 'SA_DEF_PHYSIC_REL', 'SA_DEF_MAGIC_REL',
  'SA_TEAM_ATK_PHYSIC_REL', 'SA_TEAM_ATK_MAGIC_REL', 'SA_TEAM_DEF_PHYSIC_REL',
  'SA_TEAM_DEF_MAGIC_REL', 'SA_DAMAGE_REL', 'SA_DAMAGED_REL',
  'SA_UNFIXED_DEFENSE_REL', 'SA_SUMMON_ATK_REL', 'SA_MAX_HP_ABS',
  'SA_MAX_HP_REL', 'SA_MAX_MP_ABS', 'SA_MAX_MP_REL', 'SA_TELEPORT_RANGE_ABS',
  'SA_CHARGING_TIME', 'SA_HP_REL_TO_MP_ABS_1', 'SA_HP_REL_TO_MP_ABS_2',
  'SA_MP_CONSUME_REL', 'SA_MP_GAIN_ON_HIT_REL', 'SA_SCOPE_ABS',
  'SA_PROJECTILE_FIRE_COUNT', 'SA_PROJECTILE_RANGE_REL', 'SA_PROJECTILE_SIZE',
  'SA_PROJECTILE_PIERCING', 'SA_MOVE_SPEED', 'SA_JUMP_SPEED',
  'SA_ATK_PHYSIC_TO_ATK_MAGIC', 'SA_ATK_MAGIC_TO_ATK_PHYSIC',
  'SA_READY_TIME_REL', 'SA_FORCE_DOWN_REL', 'SA_FORCE_DOWN_MELEE_REL',
  'SA_FORCE_DOWN_RANGE_REL', 'SA_FORCE_DOWN_ABS', 'SA_MP_REGENERATION_ABS',
  'SA_MP_INTAKE_ABS', 'SA_TARGET_ANI_SPEED', 'SA_TARGET_MOVE_SPEED',
  'SA_TARGET_JUMP_SPEED', 'SA_TARGET_ATK_REL', 'SA_HP_INTAKE_REL_DAMAGE',
  'SA_ATK_CRITICAL_DAM_ABS', 'SA_ATK_CRITICAL_RATE_ABS',
  'SA_DEF_CRITICAL_DAM_ABS', 'SA_DEF_CRITICAL_RATE_ABS', 'SA_BACK_SPEED_X',
  'SA_ITEM_SPECIAL_ABILITY_REL', 'SA_MP_GAIN_GET_HIT_REL',
  'SA_SOUL_GAIN_ON_HIT_REL', 'SA_SOUL_GAIN_GET_HIT_REL',
  'SA_HP_GAIN_REL_MAX_HP', 'SA_ED_GAIN_REL',
  'SA_ATK_PHYSIC_PLUS_ATK_MAGIC_REL', 'SA_EXP_GAIN_REL',
  'SA_DAMAGE_ABSORB_REL_MAX_HP', 'SA_STRONG_MIND_ACTIVE_REL',
  'SA_STRONG_MIND_SPECIAL_ACTIVE_REL', 'SA_MP_RETAKE_ABS',
  'SA_RESIST_FIRE_ABS', 'SA_RESIST_WATER_ABS', 'SA_RESIST_GREEN_ABS',
  'SA_RESIST_WIND_ABS', 'SA_RESIST_LIGHT_ABS', 'SA_RESIST_DARK_ABS',
  'SA_ATK_MAGIC_FIRST_REL', 'SA_ATK_MAGIC_SECOND_REL', 'SA_ATK_MAGIC_THIRD_REL',
  'SA_REMOTE_SPEED_ABS', 'SA_DAMAGE_TYPE_CHANGE', 'SA_DAMAGE_TIME',
  'SA_RECOVER_MP_ABS', 'SA_TARGET_MANA', 'SA_TARGET_MANA_REL', 'SA_SIZE_ABS',
  'SA_REFLECT_REL', 'SA_EL_DEFENCE_ABS', 'SA_TARGET_HP_REL',
  'SA_TARGET_HITRATE_REL', 'SA_CHARGE_CANNON_BALL', 'SA_FIRE_DEFENCE_ABS',
  'SA_WATER_DEFENCE_ABS', 'SA_NATURE_DEFENCE_ABS', 'SA_WIND_DEFENCE_ABS',
  'SA_LIGHT_DEFENCE_ABS', 'SA_DARK_DEFENCE_ABS', 'SA_EDT_FIRE_RESIST_REL',
  'SA_EDT_FROZEN_RESIST_REL', 'SA_EDT_ICE_RESIST_REL', 'SA_EDT_POISON_RESIST_REL',
  'SA_EDT_Y_PRESSED_RESIST_REL', 'SA_EDT_LEG_WOUND_RESIST_REL',
  'SA_EDT_STUN_RESIST_REL', 'SA_EDT_CURSE_RESIST_REL', 'SA_EXPAND_CB',
  'SA_ANI_SPEED', 'SA_ACCURACY_PERCENT_ABS', 'SA_CRITICAL_EVASION_REL',
  'SA_DECREASE_REL', 'SA_ATK_ADD_DAMAGE_FIRST_ABS',
  'SA_ATK_ADD_DAMAGE_SECOND_ABS', 'SA_ATK_ADD_DAMAGE_THIRD_ABS',
  'SA_ATK_ADD_DAMAGE_FOURTH_ABS', 'SA_ATK_ADD_DAMAGE_FIFTH_ABS',
  'SA_TELEPORT_SPEED_REL', 'SA_MP_BURN_ABS', 'SA_SKILLDAMAGE_MULTIPLE_01',
  'SA_SKILLDAMAGE_MULTIPLE_02', 'SA_SKILLDAMAGE_MULTIPLE_03',
  'SA_SKILLDAMAGE_MULTIPLE_04', 'SA_SKILLDAMAGE_MULTIPLE_01_RATE',
  'SA_SKILLDAMAGE_MULTIPLE_02_RATE', 'SA_SKILLDAMAGE_MULTIPLE_03_RATE',
  'SA_SKILLDAMAGE_MULTIPLE_04_RATE', 'SA_EVASION_REL',
  'SA_REDUCE_EDT_TIME_REL', 'SA_OVERHEAT_HP', 'SA_SCOPE_ABS_HYPER',
  'SA_EFFECTIVE_TIME_HYPER', 'SA_AIR_MOVE_COUNT', 'SA_NOT_CANNONBALL_REL',
  'SA_INSERT_CANNONBALL_REL', 'SA_BE_SHOT_CANNONBALL_REL',
  'SA_CANNONBALL_DAMAGE_UP_REL', 'SA_FORCE_DOWN_REL_DAMAGE_RATE_BASE',
  'SA_SIEGE_SHELLING_REL', 'SA_EFFECTIVE_DAMAGED_ATTACK_BASE',
  'SA_FIRST_HYPER_EFFECTIVE', 'SA_SECOND_HYPER_EFFECTIVE',
  'SA_THIRD_HYPER_EFFECTIVE', 'SA_ATK_CRITICAL_RATE_ATK_BASE',
  'SA_PROJECTILE_CURVE_SPEED_REL', 'SA_DP_GAIN_REL', 'SA_DP_USE_REL',
] as const;

type SaName = `SA_${string}`;
export const SA: Record<SaName, number> = Object.fromEntries(
  SA_NAMES.map((n, i) => [n, i]),
) as Record<SaName, number>;
export const SA_COUNT = SA_NAMES.length; // 142

// ---------------------------------------------------------------------------
// §1/§2 模板資料結構
// ---------------------------------------------------------------------------

/** SkillTemplet（X2SkillTree.h:2005-2268 骨架欄位；每級向量 2013 制） */
export interface SkillTemplet {
  id: number;
  type: SkillType;
  /** m_SkillCoolTime[level-1] */
  skillCoolTime: number[];
  /** m_MPConsumption[level-1] */
  mpConsumption: number[];
  /** m_RequireCharacterLevel[level-1] */
  requireCharacterLevel: number[];
  /** SA_* → per-level 向量（m_mapSkillAbility） */
  skillAbility: Map<number, number[]>;
  /** m_vecPowerRate[level-1]（SPRT 類型另掛曲線） */
  powerRate: number[];
  /** SPRT_* 曲線 id（AddSkillPowerRate_LUA） */
  powerRateSqrt?: number;
  activeSkillUseCondition: ActiveSkillUseCondition;
  requireLearnSkillPoint: number;
  requireUpgradeSkillPoint: number;
}

/** SkillTreeTemplet 樹節點（AddSkillTreeTemplet_LUA :248） */
export interface SkillTreeTemplet {
  unitClass: number;
  skillId: number;
  /** m_iMasterLevel → m_iMaxSkillLevel */
  maxSkillLevel: number;
  /** m_iRowIndex → 樹列 */
  tier: number;
  /** m_iColumnIndex */
  indexInTier: number;
  /** m_iPrecedingSkill（前置技能） */
  precedingSkill: number;
}

/** SPRT 傷害倍率曲線（AddSkillPowerRate_LUA m_Value） */
export interface SkillPowerRateCurve {
  id: number;
  values: number[]; // 1-based 級 → index level-1
}

// ---------------------------------------------------------------------------
// §2.3 SkillData.lua 公式與封印
// ---------------------------------------------------------------------------

/** CalcLevelUpIncreaseSkillPoint(slot) = slot/10 + 4（每級 SP） */
export function calcLevelUpIncreaseSkillPoint(slot: number): number {
  return Math.floor(slot / 10) + 4;
}

/** AddSealSkillInfo：封印解鎖道具 → 技能清單 */
export interface SealSkillInfo {
  itemId: number;
  unitClassType: number;
  skillIds: number[];
}

// ---------------------------------------------------------------------------
// §4/07 §2.4 存取器與使用條件
// ---------------------------------------------------------------------------

/** m_vecSkillCoolTime[level-1] / m_vecMPConsumption[level-1]（07 §2.4） */
export function getSkillMpConsume(t: SkillTemplet, level: number): number {
  return t.mpConsumption[level - 1] ?? 0;
}
export function getSkillCoolTime(t: SkillTemplet, level: number): number {
  return t.skillCoolTime[level - 1] ?? 0;
}

/** GetPowerRate = m_vecPowerRate[level-1] × SPRT 曲線（06 §5 來源） */
export function getPowerRate(t: SkillTemplet, level: number, curve?: SkillPowerRateCurve): number {
  const base = t.powerRate[level - 1] ?? 1;
  if (curve && t.powerRateSqrt === curve.id) {
    return base * (curve.values[level - 1] ?? 1);
  }
  return base;
}

/** GetSkillAbilityValue(SA_*, level)（06 §4.1 被動讀此） */
export function getSkillAbilityValue(t: SkillTemplet, abilityType: number, level: number): number {
  return t.skillAbility.get(abilityType)?.[level - 1] ?? 0;
}

export interface UnitStateForSkill {
  onGround: boolean;
  inAir: boolean;
  /** 受擊中（ASUT_ANYTIME_EXCEPT_AIR 語意外的限制另由呼叫端把關） */
  beingHit: boolean;
}

/** CheckSkillUseCondition（ASUT × 單位狀態，07 §2.4） */
export function checkSkillUseCondition(
  cond: ActiveSkillUseCondition,
  unit: UnitStateForSkill,
): boolean {
  switch (cond) {
    case ASUT.ASUT_NONE:
    case ASUT.ASUT_ANYTIME:
      return true;
    case ASUT.ASUT_GROUND:
      return unit.onGround;
    case ASUT.ASUT_AIR:
    case ASUT.ASUT_AIR_ONLY:
      return unit.inAir;
    case ASUT.ASUT_ANYTIME_EXCEPT_AIR:
      return !unit.inAir;
    default:
      return false;
  }
}

// ---------------------------------------------------------------------------
// §1 CX2UserSkillTree：玩家進度（:9/:212/:251）
// ---------------------------------------------------------------------------

export class UserSkillTree {
  /** skillId → 已學等級（0 = 未學） */
  private levels = new Map<number, number>();
  /** 剩餘技能點（SP） */
  skillPoints: number;
  private trees: SkillTreeTemplet[];
  private templets: Map<number, SkillTemplet>;

  constructor(
    skillPoints: number,
    trees: SkillTreeTemplet[],
    templets: Map<number, SkillTemplet>,
  ) {
    this.skillPoints = skillPoints;
    this.trees = trees;
    this.templets = templets;
  }

  private node(skillId: number): SkillTreeTemplet | undefined {
    return this.trees.find((n) => n.skillId === skillId);
  }

  /** GetSkillLevel（:212 骨架：不分 page/basic） */
  getSkillLevel(skillId: number): number {
    return this.levels.get(skillId) ?? 0;
  }

  /** GetSkillLevelAndCSP（:251）：等級 + 技能點 */
  getSkillLevelAndCSP(skillId: number): { level: number; skillPoint: number } {
    return { level: this.getSkillLevel(skillId), skillPoint: this.skillPoints };
  }

  /** 學習/升級規則（骨架）：前置技能 + SP + 等級上限 */
  canLearn(skillId: number): boolean {
    const n = this.node(skillId);
    if (!n) return false;
    const cur = this.getSkillLevel(skillId);
    if (cur >= n.maxSkillLevel) return false;
    if (n.precedingSkill > 0 && this.getSkillLevel(n.precedingSkill) <= 0) return false;
    const cost = cur === 0
      ? (this.templets.get(skillId)?.requireLearnSkillPoint ?? 1)
      : calcLevelUpIncreaseSkillPoint(cur);
    return this.skillPoints >= cost;
  }

  /** 回傳是否成功；成功扣 SP、level+1 */
  learn(skillId: number): boolean {
    if (!this.canLearn(skillId)) return false;
    const cur = this.getSkillLevel(skillId);
    const cost = cur === 0
      ? (this.templets.get(skillId)?.requireLearnSkillPoint ?? 1)
      : calcLevelUpIncreaseSkillPoint(cur);
    this.skillPoints -= cost;
    this.levels.set(skillId, cur + 1);
    return true;
  }
}

