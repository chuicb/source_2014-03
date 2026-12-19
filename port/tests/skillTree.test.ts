import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ST,
  ASUT,
  SA,
  SA_COUNT,
  UserSkillTree,
  calcLevelUpIncreaseSkillPoint,
  getSkillMpConsume,
  getSkillCoolTime,
  getPowerRate,
  getSkillAbilityValue,
  checkSkillUseCondition,
  type SkillTemplet,
  type SkillTreeTemplet,
  type SkillPowerRateCurve,
} from '../src/progress/skillTree.js';

test('枚舉完整性（X2SkillTree.h:26/56/1546）', () => {
  assert.equal(Object.keys(ST).length, 14);
  assert.equal(ST.ST_NONE, 0);
  assert.equal(ST.ST_ACTIVE, 6);
  assert.equal(ST.ST_HYPER_ACTIVE_SKILL, 13);
  assert.equal(Object.keys(ASUT).length, 6);
  assert.equal(ASUT.ASUT_ANYTIME_EXCEPT_AIR, 5);
  // SKILL_ABILITY_TYPE 全量 142（docs §7）
  assert.equal(SA_COUNT, 142);
  assert.equal(SA.SA_INVALID, 0);
  assert.equal(SA.SA_ATK_REL, 6);
  assert.equal(SA.SA_UNFIXED_DEFENSE_REL, 17); // 06 §4.4 SharpenArrow/ShadowDath 讀此
  assert.equal(SA.SA_DP_USE_REL, 141);
});

function skillTemplet(over: Partial<SkillTemplet> = {}): SkillTemplet {
  return {
    id: 1200,
    type: ST.ST_ACTIVE,
    skillCoolTime: [5, 4.5, 4],
    mpConsumption: [30, 35, 40],
    requireCharacterLevel: [20, 24, 28],
    skillAbility: new Map([[SA.SA_ATK_REL, [1.1, 1.15, 1.2]]]),
    powerRate: [1, 1.1, 1.2],
    activeSkillUseCondition: ASUT.ASUT_GROUND,
    requireLearnSkillPoint: 1,
    requireUpgradeSkillPoint: 1,
    ...over,
  };
}

function tree(over: Partial<SkillTreeTemplet> = {}): SkillTreeTemplet {
  return {
    unitClass: 1, skillId: 1200, maxSkillLevel: 3,
    tier: 1, indexInTier: 0, precedingSkill: 0, ...over,
  };
}

test('每級存取器：MP/冷卻/powerRate×SPRT/能力值（docs §4）', () => {
  const t = skillTemplet();
  assert.equal(getSkillMpConsume(t, 1), 30);
  assert.equal(getSkillMpConsume(t, 3), 40);
  assert.equal(getSkillCoolTime(t, 2), 4.5);
  assert.equal(getSkillMpConsume(t, 9), 0); // 越界 → 0
  // GetPowerRate = m_vecPowerRate[level-1] × SPRT 曲線
  const curve: SkillPowerRateCurve = { id: 7, values: [1, 1.0225, 1.045] };
  const t2 = skillTemplet({ powerRateSqrt: 7 });
  assert.equal(getPowerRate(t2, 2, curve), 1.1 * 1.0225);
  assert.equal(getPowerRate(t, 2, curve), 1.1); // id 不符 → 無曲線
  // GetSkillAbilityValue(SA_ATK_REL, level)
  assert.equal(getSkillAbilityValue(t, SA.SA_ATK_REL, 2), 1.15);
  assert.equal(getSkillAbilityValue(t, SA.SA_DAMAGE_REL, 1), 0); // 未配置 → 0
});

test('每級 SP 公式 slot/10+4（SkillData.lua §2.3）', () => {
  assert.equal(calcLevelUpIncreaseSkillPoint(0), 4);
  assert.equal(calcLevelUpIncreaseSkillPoint(9), 4);
  assert.equal(calcLevelUpIncreaseSkillPoint(10), 5);
  assert.equal(calcLevelUpIncreaseSkillPoint(26), 6);
});

test('UserSkillTree：前置技能/SP/上限（docs §1）', () => {
  const t = skillTemplet();
  const treeWithPre = tree({ precedingSkill: 900 });
  const ts = new UserSkillTree(10, [treeWithPre], new Map([[1200, t]]));
  // 前置未學 → 不可學
  assert.equal(ts.canLearn(1200), false);
  // 學前置（另一節點，無前置）
  const preTree = tree({ skillId: 900, maxSkillLevel: 1, precedingSkill: 0 });
  const ts2 = new UserSkillTree(10, [treeWithPre, preTree], new Map([[1200, t]]));
  assert.ok(ts2.learn(900));
  assert.equal(ts2.getSkillLevel(900), 1);
  assert.equal(ts2.skillPoints, 10 - 1); // requireLearnSkillPoint=1
  // 前置就位 → 可學 1200
  assert.ok(ts2.canLearn(1200));
  assert.ok(ts2.learn(1200));
  // 升級 SP = slot/10+4 = floor(1/10)+4 = 4
  assert.ok(ts2.skillPoints >= 4);
  assert.ok(ts2.learn(1200)); // lv2
  assert.equal(ts2.getSkillLevel(1200), 2);
  // 上限 maxSkillLevel=3 → 第 4 級不可
  assert.ok(ts2.learn(1200)); // lv3
  assert.equal(ts2.canLearn(1200), false);
  // GetSkillLevelAndCSP
  const r = ts2.getSkillLevelAndCSP(1200);
  assert.equal(r.level, 3);
  assert.equal(r.skillPoint, ts2.skillPoints);
  // 未知技能
  assert.equal(ts2.canLearn(4242), false);
});

test('CheckSkillUseCondition（ASUT × 單位狀態，07 §2.4）', () => {
  const ground = { onGround: true, inAir: false, beingHit: false };
  const air = { onGround: false, inAir: true, beingHit: false };
  assert.ok(checkSkillUseCondition(ASUT.ASUT_GROUND, ground));
  assert.ok(!checkSkillUseCondition(ASUT.ASUT_GROUND, air));
  assert.ok(checkSkillUseCondition(ASUT.ASUT_AIR_ONLY, air));
  assert.ok(!checkSkillUseCondition(ASUT.ASUT_AIR_ONLY, ground));
  assert.ok(checkSkillUseCondition(ASUT.ASUT_ANYTIME, air));
  assert.ok(checkSkillUseCondition(ASUT.ASUT_ANYTIME_EXCEPT_AIR, ground));
  assert.ok(!checkSkillUseCondition(ASUT.ASUT_ANYTIME_EXCEPT_AIR, air));
});
