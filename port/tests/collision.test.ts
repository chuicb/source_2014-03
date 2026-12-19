import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CT,
  AT,
  REACTER,
  HTD,
  collisionRadius,
  checkSphereToSphere,
  checkLineToSphere,
  collisionDataCheck,
  UnitCollisionSets,
  scanAttackOnDefender,
  checkCollisionGuard,
  makeDamageData,
  type CollisionData,
} from '../src/combat/collision.js';
import { RT } from '../src/combat/damage.js';

function sphere(over: Partial<CollisionData> = {}): CollisionData {
  return {
    type: CT.CT_SPHERE, boneFrame: 'Bip01_Head',
    center: { x: 0, y: 0, z: 0 },
    m_fRadius: 50, m_fScaleRadius: 1,
    scale: { x: 1, y: 1 }, enabled: true,
    ...over,
  };
}

function line(over: Partial<CollisionData> = {}): CollisionData {
  return {
    type: CT.CT_LINE, boneFrame: 'LineEnd',
    center: { x: -100, y: 0, z: 0 },
    end: { x: 100, y: 0, z: 0 },
    m_fRadius: 1, m_fScaleRadius: 1,
    scale: { x: 1, y: 1 }, enabled: true,
    ...over,
  };
}

test('碰撞半徑：radius × scaleRadius × scale（X；EVE_ELECTRA 取 Y 特例）', () => {
  assert.equal(collisionRadius(sphere({ m_fRadius: 50, m_fScaleRadius: 2, scale: { x: 1.5, y: 3 } })), 150);
  // EVE_ELECTRA scaleYAxis → Y 分量
  assert.equal(
    collisionRadius(sphere({ m_fRadius: 50, m_fScaleRadius: 1, scale: { x: 1.5, y: 3 }, scaleYAxis: true })),
    150,
  );
  // 一般取 X（y 大也不影響）
  assert.equal(collisionRadius(sphere({ m_fRadius: 10, scale: { x: 2, y: 99 } })), 20);
});

test('球×球：命中/未中 + 撞擊點中點', () => {
  const a = sphere({ center: { x: 0, y: 0, z: 0 }, m_fRadius: 50 });
  const b = sphere({ center: { x: 80, y: 0, z: 0 }, m_fRadius: 50 });
  const hit = checkSphereToSphere(a, b); // 80 ≤ 100
  assert.ok(hit.hit);
  assert.deepEqual(hit.impactPoint, { x: 40, y: 0, z: 0 });
  const miss = checkSphereToSphere(a, sphere({ center: { x: 120, y: 0, z: 0 }, m_fRadius: 50 }));
  assert.ok(!miss.hit);
  // 關閉的盒不撞
  assert.ok(!checkSphereToSphere(a, sphere({ center: { x: 0, y: 0, z: 0 }, enabled: false })).hit);
});

test('線×球：最近點距離判定 + 端點外夾制', () => {
  const ln = line(); // x∈[-100,100], y=0
  // 線上方 30 距離、球半徑 50 → 命中，撞擊點 = 線上最近點
  const hit = checkLineToSphere(ln, sphere({ center: { x: 10, y: 30, z: 0 }, m_fRadius: 50 }));
  assert.ok(hit.hit);
  assert.ok(Math.abs(hit.impactPoint!.x - 10) < 1e-9 && hit.impactPoint!.y === 0);
  // 線段範圍外（x=300）→ 夾到端點 (100,0,0)，距離 200 > 50 → 未中
  const miss = checkLineToSphere(ln, sphere({ center: { x: 300, y: 0, z: 0 }, m_fRadius: 50 }));
  assert.ok(!miss.hit);
  // 端點本身半徑內 → 命中
  const endHit = checkLineToSphere(ln, sphere({ center: { x: 140, y: 0, z: 0 }, m_fRadius: 50 }));
  assert.ok(endHit.hit);
  assert.ok(Math.abs(endHit.impactPoint!.x - 100) < 1e-9 && endHit.impactPoint!.y === 0);
});

test('兩個集合：武器盒增刪 + ENABLE/DISABLE_ATTACK_BOX（§2.1）', () => {
  const sets = new UnitCollisionSets();
  sets.addHurtBox(sphere({ center: { x: 0, y: 50, z: 0 } }));
  // 裝備/卸下武器（cpp:5172/5184）
  sets.equipAttackBox('sword', sphere({ m_fRadius: 40 }));
  assert.ok(sets.attackBoxes.has('sword'));
  sets.unequipAttackBox('sword');
  assert.ok(!sets.attackBoxes.has('sword'));
  // SetEnableAttackBox（cpp:1329）
  sets.equipAttackBox('sword', sphere({ m_fRadius: 40 }));
  sets.setEnableAttackBox('sword', false);
  assert.equal(sets.attackBoxes.get('sword')!.enabled, false);
  sets.setEnableAttackBox('sword', true);
  assert.equal(boxes(sets).enabled, true);
  function boxes(s: UnitCollisionSets): CollisionData {
    return s.attackBoxes.get('sword')!;
  }
});

test('掃描：attack vs hurt → 首個命中含撞擊點；停用盒跳過（§2.2）', () => {
  const attacker = new UnitCollisionSets();
  attacker.equipAttackBox('weapon', sphere({ center: { x: 30, y: 0, z: 0 }, m_fRadius: 40 }));
  attacker.equipAttackBox('offhand', sphere({ center: { x: 999, y: 0, z: 0 }, m_fRadius: 40 }));
  const defender = new UnitCollisionSets();
  defender.addHurtBox(sphere({ center: { x: 60, y: 0, z: 0 }, m_fRadius: 30 })); // 距 weapon 30 ≤70
  defender.addHurtBox(sphere({ center: { x: 60, y: 50, z: 0 }, m_fRadius: 10 }));
  const hit = scanAttackOnDefender(attacker, defender);
  assert.ok(hit);
  assert.equal(hit.attackBoxName, 'weapon');
  assert.equal(hit.hurtIndex, 0);
  assert.ok(Math.abs(hit.impactPoint.x - 45) < 1e-9); // 中點 (30+60)/2
  // 停用 weapon → 無命中
  attacker.setEnableAttackBox('weapon', false);
  assert.equal(scanAttackOnDefender(attacker, defender), null);
});

test('格擋：GUARD 盒 → RT_GUARD + HTD_GUARD_1/2（§4）', () => {
  const guard = sphere({ type: CT.CT_GUARD, center: { x: 0, y: 0, z: 0 }, m_fRadius: 50 });
  const atk = sphere({ center: { x: 40, y: 0, z: 0 }, m_fRadius: 30 });
  const front = checkCollisionGuard(guard, atk, true, RT.RT_GUARD);
  assert.ok(front.guarded);
  assert.equal(front.hittedType, HTD.HTD_GUARD_1); // 前向（骨架假設）
  assert.equal(front.react, RT.RT_GUARD);
  assert.equal(front.m_bGuard, true);
  const back = checkCollisionGuard(guard, atk, false, RT.RT_GUARD);
  assert.equal(back.hittedType, HTD.HTD_GUARD_2);
  // 未命中 / 關閉的 guard
  assert.ok(!checkCollisionGuard(guard, sphere({ center: { x: 500, y: 0, z: 0 } }), true, RT.RT_GUARD).guarded);
  assert.ok(!checkCollisionGuard({ ...guard, enabled: false }, atk, true, RT.RT_GUARD).guarded);
});

test('DamageData 骨架預設（§3.2）', () => {
  const d = makeDamageData();
  assert.equal(d.attackType, AT.AT_NORMAL);
  assert.equal(d.reacterType, REACTER.AT_UNIT);
  assert.equal(d.fHitAddMP, 6.0); // lua 預設（06 §10.4）
  assert.equal(d.fDungeonRate, 1);
  assert.equal(d.m_bGuard, false);
  const special = makeDamageData({ attackType: AT.AT_SPECIAL, reActResult: RT.RT_DOWN });
  assert.equal(special.attackType, AT.AT_SPECIAL);
  assert.equal(special.reActResult, RT.RT_DOWN);
});
