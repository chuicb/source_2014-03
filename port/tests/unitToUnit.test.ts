/**
 * unitToUnit —— docs/physics/06 §13 傷害碰撞主迭代（X2DamageManager.cpp:1260-1594）
 *
 * 覆蓋：過濾器 ①-⑦、三層 attack set 掃描（:3256-3284）、命中骰（noMiss/
 * 回復型永不 miss）、DamageReact 改寫 → NO_DAMAGE 不 push、miss 支線
 * （EvasionHit01 hook + 仍 push + retval 不置）、CT_GUARD → m_bGuard、
 * RT_THROW/RT_GRAPPLE 前置與單抓早退、hitUnitList dedup、firstAttack hook。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  unitToUnit,
  makeUnitToUnitDamageData,
  type UnitToUnitAttacker,
  type UnitToUnitDefender,
  type UnitToUnitDamageData,
  type HitUnitRecord,
} from '../src/combat/unitToUnit.js';
import {
  UnitCollisionSets,
  CT,
  type CollisionData,
} from '../src/combat/collision.js';
import { RT, type ReactType } from '../src/combat/damage.js';

// ---------------------------------------------------------------------------
// 夾具
// ---------------------------------------------------------------------------

function sphere(x: number, over: Partial<CollisionData> = {}): CollisionData {
  return {
    type: CT.CT_SPHERE, boneFrame: '',
    center: { x, y: 50, z: 0 },
    m_fRadius: 30, m_fScaleRadius: 1,
    scale: { x: 1, y: 1 }, enabled: true,
    ...over,
  };
}

function attackerBoxes(): UnitCollisionSets {
  const s = new UnitCollisionSets();
  s.equipAttackBox('weapon', sphere(0, { m_fRadius: 50 }));
  return s;
}

function attacker(over: Partial<UnitToUnitAttacker> = {}): UnitToUnitAttacker {
  return { uid: 1, team: 1, isUser: true, boxes: attackerBoxes(), ...over };
}

function defender(uid: number, over: Partial<UnitToUnitDefender> = {}): UnitToUnitDefender {
  return {
    uid, team: 0, dead: false, grapplingMe: null,
    boxes: [sphere(60)], // 與攻擊球心距 60 ≤ 50+30 → 命中
    ...over,
  };
}

interface RunOpt {
  dd?: Partial<UnitToUnitDamageData>;
  atk?: Partial<UnitToUnitAttacker>;
  defs?: (UnitToUnitDefender | null)[];
  list?: HitUnitRecord[];
  roll?: () => number;
  onlyThis?: boolean;
  attackUnitUID?: number;
  grappledTarget?: UnitToUnitDefender | null;
  damageReact?: (d: UnitToUnitDefender, dd: UnitToUnitDamageData) => void;
  attackResult?: (d: UnitToUnitDefender) => void;
  onMiss?: (d: UnitToUnitDefender) => void;
  onFirstAttack?: () => void;
  collisionAvailable?: boolean;
}

function run(o: RunOpt = {}) {
  const list = o.list ?? [];
  const damageData = makeUnitToUnitDamageData(o.dd);
  const res = unitToUnit({
    damageData,
    attacker: attacker(o.atk),
    defenders: o.defs ?? [defender(2)],
    hitUnitList: list,
    bAttackOnlyThisUnit: o.onlyThis,
    attackUnitUID: o.attackUnitUID,
    grappledTarget: o.grappledTarget,
    collisionAvailable: o.collisionAvailable,
    roll: o.roll ?? (() => 0.5),
    damageReact: o.damageReact,
    attackResult: o.attackResult ? (d) => o.attackResult!(d) : undefined,
    onMiss: o.onMiss,
    onFirstAttack: o.onFirstAttack,
  });
  return { res, list, damageData };
}

// ---------------------------------------------------------------------------
// 過濾器 ①-⑦
// ---------------------------------------------------------------------------

test('過濾：null/死亡/隊伍三分支/onlyAttackBasic/已抓/ dedup/ 碰撞不可用', () => {
  // ① null → skip
  assert.equal(run({ defs: [null] }).res.hit, false);
  // ⑤ dead → skip
  assert.equal(run({ defs: [defender(2, { dead: true })] }).res.hit, false);
  // ④ 預設（ourTeam=false, allTeam=false）：同隊 skip、敵隊 hit
  assert.equal(run({ defs: [defender(2, { team: 1 })] }).res.hit, false);
  assert.equal(run({ defs: [defender(2, { team: 0 })] }).res.hit, true);
  // ④ attackOurTeam=true：反轉（同隊 hit、敵隊 skip）
  assert.equal(run({ dd: { attackOurTeam: true }, defs: [defender(2, { team: 1 })] }).res.hit, true);
  assert.equal(run({ dd: { attackOurTeam: true }, defs: [defender(2, { team: 0 })] }).res.hit, false);
  // ④ attackAllTeam=true：只排除自己
  assert.equal(run({ dd: { attackAllTeam: true }, defs: [defender(1, { team: 1 })] }).res.hit, false);
  assert.equal(run({ dd: { attackAllTeam: true }, defs: [defender(9, { team: 1 })] }).res.hit, true);
  // ④ bAttackOnlyThisUnit：僅限指定 UID（即使敵隊）
  assert.equal(
    run({ onlyThis: true, attackUnitUID: 5, defs: [defender(2), defender(5)] }).res.hits.length,
    1,
  );
  assert.equal(
    run({ onlyThis: true, attackUnitUID: 5, defs: [defender(2), defender(5)] }).res.hits[0],
    5,
  );
  // ② ONLY_BASIC：NPC 非 NCT_BASIC(0) → skip；user（undefined）不受篩
  assert.equal(
    run({ dd: { onlyAttackBasic: true }, defs: [defender(2, { npcClassType: 1 })] }).res.hit,
    false,
  );
  assert.equal(
    run({ dd: { onlyAttackBasic: true }, defs: [defender(2, { npcClassType: 0 })] }).res.hit,
    true,
  );
  assert.equal(
    run({ dd: { onlyAttackBasic: true }, defs: [defender(2)] }).res.hit,
    true,
  );
  // ③ RT_GRAPPLE：defender 已被抓 → skip；非 GRAPPLE 不受此篩
  assert.equal(
    run({ dd: { reactType: RT.RT_GRAPPLE }, defs: [defender(2, { grapplingMe: 7 })] }).res.hit,
    false,
  );
  assert.equal(
    run({ defs: [defender(2, { grapplingMe: 7 })] }).res.hit,
    true,
  );
  // ⑥ hitUnitList 已含 → skip（dedup）
  const list: HitUnitRecord[] = [{ uid: 2, fRemainGap: 0.35 }];
  assert.equal(run({ list }).res.hit, false);
  // ⑦ collisionAvailable=false → skip
  assert.equal(run({ collisionAvailable: false }).res.hit, false);
});

// ---------------------------------------------------------------------------
// 三層掃描（:3256-3284）
// ---------------------------------------------------------------------------

test('三層 attack set 掃描：AttackList → SubAttackList → pair sub', () => {
  // 層1：預設 attackBoxes → 命中
  assert.equal(run().res.hit, true);
  // 層2：只有 subAttackBoxes
  const s2 = new UnitCollisionSets();
  s2.subAttackBoxes.set('sub', sphere(0, { m_fRadius: 50 }));
  assert.equal(run({ atk: { boxes: s2 } }).res.hit, true);
  // 層3：只有 pairSubAttackLists
  const s3 = new UnitCollisionSets();
  s3.pairSubAttackLists.push([sphere(0, { m_fRadius: 50 })]);
  assert.equal(run({ atk: { boxes: s3 } }).res.hit, true);
  // 全空 → 不中
  const s4 = new UnitCollisionSets();
  assert.equal(run({ atk: { boxes: s4 } }).res.hit, false);
  // 範圍外 → 不中
  assert.equal(run({ defs: [defender(2, { boxes: [sphere(999)] })] }).res.hit, false);
});

// ---------------------------------------------------------------------------
// 命中 / miss / NO_DAMAGE / guard
// ---------------------------------------------------------------------------

test('命中：reActResult=reActType + push fHitGap + attackResult + firstAttack', () => {
  let attacked = 0;
  let first = 0;
  const { res, list, damageData } = run({
    dd: { reactType: RT.RT_BIG_DAMAGE, fHitGap: 0.4 },
    attackResult: () => { attacked += 1; },
    onFirstAttack: () => { first += 1; },
  });
  assert.equal(res.hit, true);
  assert.deepEqual(res.hits, [2]);
  assert.equal(damageData.reActResult, RT.RT_BIG_DAMAGE); // :1298
  assert.equal(damageData.defenderUid, 2);
  assert.ok(damageData.impactPoint);
  assert.deepEqual(list, [{ uid: 2, fRemainGap: 0.4 }]); // :1303 push
  assert.equal(attacked, 1);
  assert.equal(first, 1);
  // dedup：同 list 再跑 → 不中、firstAttack 不重觸（list 非空）
  const again = unitToUnit({
    damageData: makeUnitToUnitDamageData(),
    attacker: attacker(),
    defenders: [defender(2)],
    hitUnitList: list,
    roll: () => 0.5,
    onFirstAttack: () => { first += 1; },
  });
  assert.equal(again.hit, false);
  assert.equal(first, 1);
});

test('miss：擲骰落空 → onMiss + reActResult=NO_DAMAGE + 仍 push + retval=false', () => {
  let missed = 0;
  const { res, list, damageData } = run({
    roll: () => 0.99,
    defs: [defender(2, { accuracyRate: 0 })], // hitRate=0 → 0.99 必 miss
    onMiss: () => { missed += 1; },
  });
  assert.equal(res.hit, false);
  assert.deepEqual(res.misses, [2]);
  assert.equal(missed, 1); // EvasionHit01/GuildSkill hook（:1503）
  assert.equal(damageData.reActResult, RT.RT_NO_DAMAGE); // :1510
  assert.equal(list.length, 1); // 仍 push（:1534）
  assert.equal(list[0].uid, 2);
});

test('DamageReact 改寫 → RT_NO_DAMAGE：continue 不 push（:1494）', () => {
  const { res, list, damageData } = run({
    damageReact: (d, dd) => { dd.reActResult = RT.RT_NO_DAMAGE; }, // 無敵改寫
  });
  assert.equal(res.hit, false);
  assert.deepEqual(res.noDamage, [2]);
  assert.equal(list.length, 0); // 不 push → 冷卻後可再試
  assert.equal(damageData.reActResult, RT.RT_NO_DAMAGE);
});

test('CT_GUARD 盒 → m_bGuard + guarded 名單（:1442）', () => {
  const { res, damageData } = run({
    defs: [defender(2, { boxes: [sphere(60, { type: CT.CT_GUARD })] })],
  });
  assert.equal(res.hit, true); // guard 盒以球近似可命中
  assert.equal(damageData.m_bGuard, true);
  assert.deepEqual(res.guarded, [2]);
});

test('回復型（recoveryType）永不 miss + noMiss 強制必中（:1451/:1460）', () => {
  // accuracyRate=0 + roll 0.99 → 一般必 miss；回復型 → 不擲直接 hit
  const rec = run({
    dd: { recoveryType: true },
    roll: () => 0.99,
    defs: [defender(2, { accuracyRate: 0 })],
  });
  assert.equal(rec.res.hit, true);
  assert.equal(rec.res.misses.length, 0);
  // noMiss：fHitPercent=1.0 → roll ≤1 必 hit
  const nm = run({
    dd: { noMiss: true },
    roll: () => 0.999,
    defs: [defender(2, { accuracyRate: 0 })],
  });
  assert.equal(nm.res.hit, true);
  // guaranteedWindow（反擊窗/魔法反射早退，:2688）
  const gw = run({
    roll: () => 0.999,
    defs: [defender(2, { accuracyRate: 0, guaranteedWindow: true })],
  });
  assert.equal(gw.res.hit, true);
});

// ---------------------------------------------------------------------------
// GRAPPLING 前置（:1277-1307 / :1573）
// ---------------------------------------------------------------------------

test('RT_THROW：抓著的目標直通 DamageReact+push；無目標 → false', () => {
  const held = defender(7, { team: 1 });
  const a = run({
    dd: { reactType: RT.RT_THROW },
    grappledTarget: held,
    damageReact: (d, dd) => { dd.reActResult = RT.RT_THROW; },
  });
  assert.equal(a.res.hit, true);
  assert.deepEqual(a.res.hits, [7]);
  assert.equal(a.list.length, 1);
  const b = run({ dd: { reactType: RT.RT_THROW }, grappledTarget: null });
  assert.equal(b.res.hit, false);
});

test('RT_GRAPPLE：已抓人 → false；命中後單抓早退（:1573）', () => {
  // 已抓著別人 → 不可再抓
  const taken = run({
    dd: { reactType: RT.RT_GRAPPLE },
    grappledTarget: defender(9),
  });
  assert.equal(taken.res.hit, false);
  // 首抓成立 → return（兩個在範圍內也只抓一隻）
  const grab = run({
    dd: { reactType: RT.RT_GRAPPLE },
    defs: [defender(2), defender(3, { boxes: [sphere(60)] })],
  });
  assert.equal(grab.res.hit, true);
  assert.equal(grab.res.hits.length, 1);
  assert.equal(grab.list.length, 1);
});
