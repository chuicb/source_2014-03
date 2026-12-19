import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  RT,
  DT,
  GT,
  MAGIC_DEFENCE_POWER_DELTA,
  MAGIC_DEFENCE_POWER_LV1,
  fullDefencePowerByAttackerLevel,
  calcDefencePowerRate,
  getFinalDamage,
  damageRateByDefencePowerRate,
  damageReactPost,
  rollHit,
  HitGapTracker,
  GroupDamageTracker,
} from '../src/combat/damage.js';

const seq = (vals: number[]) => {
  let i = 0;
  return () => vals[Math.min(i++, vals.length - 1)];
};

test('防禦率常數組（docs §4.4）', () => {
  assert.equal(MAGIC_DEFENCE_POWER_DELTA, 62);
  assert.equal(MAGIC_DEFENCE_POWER_LV1, 348);
  assert.equal(fullDefencePowerByAttackerLevel(1), 410);
  assert.equal(fullDefencePowerByAttackerLevel(40), 348 + 62 * 40);
  // GT_DUNGEON：def × lvFactor / full
  assert.equal(calcDefencePowerRate(410, 1, 1, GT.GT_DUNGEON), 1);
  // GT_PVP：分母只取 10% 等級增量
  const full = fullDefencePowerByAttackerLevel(40);
  assert.equal(
    calcDefencePowerRate(410, 1, 40, GT.GT_PVP),
    410 / (348 + (full - 348) * 0.1),
  );
});

test('攻防 Power 依 damageType（docs §4.3）', () => {
  const base = {
    gameType: GT.GT_DUNGEON, attackerLevel: 1, lvFactor: 1, powerRate: 1,
    physicAttack: 100, magicAttack: 200, physicDefence: 50, magicDefence: 150,
    weaponAttack: 999,
  };
  const dmg = getFinalDamage({ ...base, damageType: DT.DT_PHYSIC });
  // PHYSIC：100 × powerRate × (1 − 50×1/410)
  assert.ok(Math.abs(dmg - 100 * (1 - 50 / 410)) < 1e-9);
  const mix = getFinalDamage({ ...base, damageType: DT.DT_MIX });
  // MIX：def=(50+150)/2=100；0.5×(100+200) × (1 − 100/410)
  assert.ok(Math.abs(mix - 150 * (1 - 100 / 410)) < 1e-9);
  const wpn = getFinalDamage({ ...base, damageType: DT.DT_WEAPON_PHYSIC });
  assert.ok(Math.abs(wpn - 999 * (1 - 50 / 410)) < 1e-9);
});

test('GetFinalDamage 乘算鏈 ①-⑤ + clamp（docs §4.5）', () => {
  const base = {
    damageType: DT.DT_PHYSIC, gameType: GT.GT_DUNGEON,
    attackerLevel: 1, physicAttack: 100, magicAttack: 0,
    physicDefence: 0, magicDefence: 0, lvFactor: 1, powerRate: 2,
  };
  // ①：100×2×1 = 200；② dungeonRate 0.5 → 100；③ wayOfSword 1.5 → 150
  // ④ defMult 0.9 × atkMult 1.1 → 148.5；⑤ reduce 50% → 74.25
  const v = getFinalDamage({
    ...base,
    dungeonRate: 0.5,
    wayOfSwordRate: 1.5,
    additionalFinalDefenceMultiplier: 0.9,
    additionalFinalDamageMultiplier: 1.1,
    damageReducePercent: 50,
  });
  assert.ok(Math.abs(v - 74.25) < 1e-9, `got ${v}`);
  // penetrate 跳過 ⑤
  const pen = getFinalDamage({ ...base, damageReducePercent: 50, piercing: true });
  assert.equal(pen, 200);
  // clamp ≥ 0：reduce 100 → 0
  assert.equal(getFinalDamage({ ...base, damageReducePercent: 100 }), 0);
  // PVP 走 pvpRate
  const pvp = getFinalDamage({ ...base, gameType: GT.GT_PVP, pvpRate: 0.5 });
  assert.equal(pvp, 100);
  // 冰凍/衝擊 debuff 進防禦率（下限 0）
  const frozen = damageRateByDefencePowerRate({
    ...base, physicDefence: 410, frozenDebuffDefenceRate: 0.5, shockDebuffDefenceRate: 0.1,
  });
  assert.ok(Math.abs(frozen - Math.max(0, 1 - 1 * 0.5 * 1 - 0.1)) < 1e-9);
});

test('DamageReact 後乘算：parry→減免→爆擊→背擊→雙擊→吸血（§3.2/§10）', () => {
  // parry ×0.25
  const parried = damageReactPost({
    finalDamage: 400, parry: true,
    criticalRate: 0, criticalValue: 0, criticalDefence: 1,
    roll: seq([0.99]),
  });
  assert.equal(parried.damage, 100);
  // 爆擊：rate 背擊 ×1.5、物理 critMult≥1.0 才乘
  const crit = damageReactPost({
    finalDamage: 100, criticalRate: 0.5, criticalValue: 2, criticalDefence: 1,
    isBackAttack: true, roll: seq([0.6]), // 0.6 ≤ 0.5×1.5=0.75 → 爆
  });
  assert.ok(crit.critical);
  assert.equal(crit.damage, 200);
  // 物理 critMult < 1 → 不乘（:9068-9071）
  const weak = damageReactPost({
    finalDamage: 100, criticalRate: 1, criticalValue: 0.5, criticalDefence: 1,
    roll: seq([0.0]),
  });
  assert.ok(weak.critical);
  assert.equal(weak.damage, 100);
  // 非爆擊背擊 ×1.1
  const back = damageReactPost({
    finalDamage: 100, criticalRate: 0, criticalValue: 0, criticalDefence: 1,
    isBackAttack: true, roll: seq([0.99]),
  });
  assert.ok(back.backAttack);
  assert.ok(Math.abs(back.damage - 110) < 1e-9);
  // 雙擊 ×2 + 吸血 30%
  const dbl = damageReactPost({
    finalDamage: 100, criticalRate: 0, criticalValue: 0, criticalDefence: 1,
    doubleAttack: true, drainHpRate: 0.3, roll: seq([0.99]),
  });
  assert.ok(dbl.doubleAttack);
  assert.equal(dbl.damage, 200);
  assert.equal(dbl.drain, 60);
  // antiCritical 扣減下限 0
  const anti = damageReactPost({
    finalDamage: 100, criticalRate: 0.3, criticalValue: 2, criticalDefence: 1,
    antiCriticalRate: 0.5, roll: seq([0.2]),
  });
  assert.ok(!anti.critical);
});

test('命中率擲骰（docs §2 CalcHitDodgePercent）', () => {
  assert.ok(rollHit({ guaranteed: true, roll: seq([0.99]) }));
  // hit 1.0 − evade(2.05+0−1)=1.05 → hitRate −0.05 → 恆 miss
  assert.ok(!rollHit({ avoidRate: 2.05, roll: seq([0.0]) }));
  // hit 1.0 − evade(1.0−1)=0 → roll ≤ 0 命中（0 ≤ 0）
  assert.ok(rollHit({ roll: seq([0.0]) }));
});

test('HitGap 與群組傷害計時器（docs §2）', () => {
  const gap = new HitGapTracker();
  assert.ok(gap.canHit(1, 2));
  gap.onHit(1, 2, 0.5);
  assert.ok(!gap.canHit(1, 2)); // 冷卻中跳過
  assert.ok(gap.canHit(2, 1)); // 其他配對不受影響
  gap.tick(0.3);
  assert.ok(!gap.canHit(1, 2));
  gap.tick(0.3);
  assert.ok(gap.canHit(1, 2)); // 到期

  const grp = new GroupDamageTracker();
  assert.ok(!grp.checkActive('Fire', 1, 0));
  grp.setGroup('Fire', 1, 0, 0.5);
  assert.ok(grp.checkActive('Fire', 1, 0)); // 同名同 UID 同型 → 跳過
  assert.ok(!grp.checkActive('Fire', 2, 0)); // 不同攻擊者
  grp.tick(0.6);
  assert.ok(!grp.checkActive('Fire', 1, 0)); // ≤0 移除
  assert.equal(grp.records.length, 0);
});
