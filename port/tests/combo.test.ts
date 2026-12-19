import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  activeAttackWindows,
  currentDamageDataName,
  eventProcessOnEx,
  elswordComboRules,
  evalComboStep,
  CancelMacro,
  SKILL_KEY_TO_SLOT,
  skillStateIdForSlot,
  specialAttackEventProcess,
} from '../src/combat/combo.js';

test('攻擊判定窗：animTime 嚴格開區間（docs §2.1）', () => {
  const wins = [{ start: 0.1, end: 0.3 }, { start: 0.5, end: 0.6 }];
  assert.deepEqual(activeAttackWindows(wins, 0.1), []); // 開區間：端點不算
  assert.deepEqual(activeAttackWindows(wins, 0.2), [0]);
  assert.deepEqual(activeAttackWindows(wins, 0.3), []);
  assert.deepEqual(activeAttackWindows(wins, 0.55), [1]);
  assert.deepEqual(activeAttackWindows(wins, 0.45), []);
  // DAMAGEDATA_CHANGE_TIME 換資料（§2.1）
  const changes = [{ time: 0.3, damageDataName: 'DAMAGE_DATA_NEXT' }];
  assert.equal(currentDamageDataName('DAMAGE_DATA', changes, 0.29), 'DAMAGE_DATA');
  assert.equal(currentDamageDataName('DAMAGE_DATA', changes, 0.3), 'DAMAGE_DATA_NEXT');
});

test('EVENT_PROCESS_TIME 三時刻宏（docs §7.3 IF_STATE_CHANGE_ON_EX_STRUCT）', () => {
  // ESSI_COMBO_Z2 = {0, 0.366, 0.366}
  const flags = [false];
  const t = { keyInputStart: 0, keyInputEnd: 0.366, stateChange: 0.366 };
  // 窗內按鍵 → 立 flag
  assert.equal(eventProcessOnEx(flags, 0, t, 0.2, true), null);
  assert.equal(flags[0], true);
  // flag + animTime > stateChange → 換狀態、flag 清空
  assert.equal(eventProcessOnEx(flags, 0, t, 0.4, false), 0);
  assert.equal(flags[0], false);
  // 再跑一次（無 flag）→ 不換
  assert.equal(eventProcessOnEx(flags, 0, t, 0.5, false), null);
  // 窗外按鍵 → 不立 flag
  const f2 = [false];
  eventProcessOnEx(f2, 0, t, 0.366, true); // end 為開區間
  assert.equal(f2[0], false);
});

test('ComboZ1 決策鏈（docs §2.3/§8.1：0.27 緩衝 / 0.27-0.4 直接接）', () => {
  const rules = elswordComboRules({ Z2: 2, Z3: 3, Z4: 4, X2: 5, X3: 6, WAIT: 0 });
  const base = { oneZ: false, oneX: false, isAnimationEnd: false };
  // ① 反向鍵取消預輸入
  let d = evalComboStep(rules.z1, 0.2, { ...base, oneZ: true, reverseDirection: true }, true, { attack: 'oneZ' });
  assert.equal(d.clearBufferFlag, true);
  // ② 緩衝：oneZ ≤0.27 → flag
  d = evalComboStep(rules.z1, 0.2, { ...base, oneZ: true }, false, { attack: 'oneZ' });
  assert.equal(d.setBufferFlag, true);
  // ③ 直接段：0.27 < t ≤0.4 按 Z → Z2
  d = evalComboStep(rules.z1, 0.3, { ...base, oneZ: true }, false, { attack: 'oneZ' });
  assert.equal(d.stateChange, 2);
  // ④ 緩衝釋放：flag && t>0.27 → Z2（無需按鍵）
  d = evalComboStep(rules.z1, 0.3, base, true, { attack: 'oneZ' });
  assert.equal(d.stateChange, 2);
  assert.equal(d.clearBufferFlag, true);
  // ⑥ 動畫盡 → WAIT + CanNotAttack 0.1
  d = evalComboStep(rules.z1, 0.9, { ...base, isAnimationEnd: true }, false, { attack: 'oneZ' });
  assert.equal(d.stateChange, 0);
  assert.equal(d.canNotAttackTime, 0.1);
  // 無輸入過窗 → 無事
  d = evalComboStep(rules.z1, 0.35, base, false, { attack: 'oneZ' });
  assert.deepEqual(d, {});
});

test('Z3/X1 自動接續（§8.1 無輸入門檻）', () => {
  const rules = elswordComboRules({ Z2: 2, Z3: 3, Z4: 4, X2: 5, X3: 6, WAIT: 0 });
  const base = { oneZ: false, oneX: false, isAnimationEnd: false };
  let d = evalComboStep(rules.z3, 0.35, base, false, { attack: 'oneZ' });
  assert.equal(d.stateChange, 4); // >0.333 → Z4
  d = evalComboStep(rules.z3, 0.3, base, false, { attack: 'oneZ' });
  assert.deepEqual(d, {});
  d = evalComboStep(rules.x1, 0.5, base, false, { attack: 'oneX' });
  assert.equal(d.stateChange, 5); // >0.43 → X2
  // z4 收尾 endAt 0.7
  d = evalComboStep(rules.z4, 0.75, base, false, { attack: 'oneZ' });
  assert.equal(d.stateChange, 0);
});

test('取消巨集（docs §3 X2GUUser.h:82-176）', () => {
  assert.ok(!CancelMacro.walkAfter(0.1, 0.2, true)); // 未過門檻
  assert.ok(CancelMacro.walkAfter(0.3, 0.2, true));
  assert.ok(!CancelMacro.walkAfter(0.3, 0.2, false)); // 無純方向鍵
  assert.ok(CancelMacro.skillAfter(0.5, 0.01, true));
  assert.ok(!CancelMacro.attackAfter(0.5, 0.6, true));
});

test('技能鍵管線（docs §2.4 CommonSpecialAttackEventProcess）', () => {
  const usi = {
    normal: [100, 101, 102, 103],
    hyperArr: [200, 201, 202, 203],
    slotB: [300, 301, 302, 303],
    slotBHyper: [400, 401, 402, 403],
  };
  // 鍵→槽映射
  assert.equal(SKILL_KEY_TO_SLOT.oneA, 0);
  assert.equal(SKILL_KEY_TO_SLOT.oneC, 3);
  assert.equal(SKILL_KEY_TO_SLOT.oneQ, 4);
  assert.equal(SKILL_KEY_TO_SLOT.oneR, 7);
  // 普通/覺醒 × 主槽/SlotB（X2GUUser.h:4196-4199 語意）
  assert.equal(skillStateIdForSlot(0, false, usi), 100);
  assert.equal(skillStateIdForSlot(3, false, usi), 103);
  assert.equal(skillStateIdForSlot(4, false, usi), 300);
  assert.equal(skillStateIdForSlot(1, true, usi), 201);
  assert.equal(skillStateIdForSlot(5, true, usi), 401);

  const ok = {
    processedAtThisFrame: false, isCanNotInput: false, pressedKey: 'oneQ',
    coolTimeLeft: 0, mp: 100, mpConsume: 30, hyperMode: false,
  };
  const r = specialAttackEventProcess(ok, usi, 5);
  assert.ok(r.used);
  assert.equal(r.consumeMp, 30);
  assert.equal(r.setCoolTime, 5);
  assert.equal(r.targetState, 300); // slotB 主槽
  // 每幀一次閘 / CD / MP 不足
  assert.equal(specialAttackEventProcess({ ...ok, processedAtThisFrame: true }, usi, 5).used, false);
  assert.equal(specialAttackEventProcess({ ...ok, coolTimeLeft: 1 }, usi, 5).used, false);
  assert.equal(specialAttackEventProcess({ ...ok, mp: 10 }, usi, 5).used, false);
  // 無鍵 / 非技能鍵
  assert.equal(specialAttackEventProcess({ ...ok, pressedKey: undefined }, usi, 5).used, false);
  assert.equal(specialAttackEventProcess({ ...ok, pressedKey: 'oneZ' }, usi, 5).used, false);
  // SpecialAttackNoStageChange：吃掉但不切狀態
  const nsc = specialAttackEventProcess({ ...ok, noStageChange: true }, usi, 5);
  assert.ok(nsc.used);
  assert.equal(nsc.targetState, undefined);
  assert.equal(nsc.consumeMp, 30);
});
