import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  BBT,
  BFT,
  BCT,
  BRT,
  BuffContainer,
  cloneBuffInstance,
  computeChangeStat,
  type BuffTemplet,
  type RelationSources,
} from '../src/progress/buff.js';

function templet(over: Partial<BuffTemplet> = {}): BuffTemplet {
  return {
    buffTempletId: 100,
    isDebuff: false,
    accumulationLimit: 0,
    accumulationMultiplier: 1,
    registType: 0,
    behaviors: [],
    finalizers: [],
    ...over,
  };
}

test('枚舉完整性（X2BuffFactor.h:10/127/147/156）', () => {
  assert.equal(Object.keys(BBT).length, 73);
  assert.equal(BBT.BBT_NONE, 0);
  assert.equal(BBT.BBT_CHANGE_NOW_HP_PER_SECOND, 1);
  assert.equal(BBT.BBT_STUN, 46);
  assert.equal(BBT.BBT_EMPTY, 55);
  assert.equal(BBT.BBT_DOUBLE_ATTACK, 56);
  assert.equal(BBT.BBT_CHANGE_HYPER_CHARGE_SPEED, 72);
  assert.equal(Object.keys(BFT).length, 15);
  assert.equal(BFT.BFT_TIME, 1);
  assert.equal(BFT.BFT_IMMEDIATE, 8);
  assert.equal(BCT.BCT_PERCENT, 3);
  assert.equal(BRT.BRT_MIX_DEFENCE, 6);
});

test('ACCUMULATION_LIMIT 語意（docs §2）', () => {
  const c = new BuffContainer();
  // 0 = 可重複並存
  c.apply(templet({ accumulationLimit: 0 }));
  c.apply(templet({ accumulationLimit: 0 }));
  assert.equal(c.instances.length, 2);
  assert.equal(c.numOfBuff, 2);
  // 1 = 替換
  const c2 = new BuffContainer();
  c2.apply(templet({ accumulationLimit: 1 }));
  c2.apply(templet({ accumulationLimit: 1 }));
  assert.equal(c2.instances.length, 1);
  assert.equal(c2.numOfBuff, 1);
  // ≥2 = 疊 N 層（滿層後刷新）
  const c3 = new BuffContainer();
  const t = templet({
    accumulationLimit: 3,
    finalizers: [{ type: BFT.BFT_TIME, threshold: 5 }],
  });
  const a = c3.apply(t);
  assert.equal(a.stacks, 1);
  a.timeLeft = 1; // 模擬即將到期
  c3.apply(t);
  assert.equal(a.stacks, 2);
  c3.apply(t);
  assert.equal(a.stacks, 3);
  c3.apply(t); // 滿層 → 刷新時間
  assert.equal(a.stacks, 3);
  assert.equal(a.timeLeft, 5);
  assert.equal(c3.instances.length, 1);
});

test('BFT_TIME 倒數結束 → 計數/鉤子/移除（docs §6.2）', () => {
  const order: string[] = [];
  const c = new BuffContainer({
    onUnsetValue: (i) => order.push(`unset:${i.templet.buffTempletId}`),
    onFinishBehavior: () => order.push('finishBehavior'),
    onFinishDisplayer: () => order.push('finishDisplayer'),
  });
  c.apply(templet({
    finalizers: [{ type: BFT.BFT_TIME, threshold: 0.1 }],
  }));
  assert.equal(c.numOfBuff, 1);
  c.tick(0.05);
  assert.equal(c.instances.length, 1); // 0.05 > 0 → 倒數未盡
  c.tick(0.05);
  assert.equal(c.instances.length, 0); // ≤0 → 結束
  assert.equal(c.numOfBuff, 0);
  assert.deepEqual(order, ['unset:100', 'finishBehavior', 'finishDisplayer']);
  // debuff 計數走另一邊
  const c2 = new BuffContainer();
  c2.apply(templet({ isDebuff: true, accumulationLimit: 1 }));
  assert.equal(c2.numOfDebuff, 1);
  c2.reserveToFinish(c2.instances[0]);
  c2.tick(0.016);
  assert.equal(c2.numOfDebuff, 0);
});

test('HIT_COUNT / IMMEDIATE / STATE_CHANGE 結束器', () => {
  const c = new BuffContainer();
  const hit = c.apply(templet({
    finalizers: [{ type: BFT.BFT_HIT_COUNT, threshold: 3 }],
  }));
  c.notifyHit(hit);
  c.notifyHit(hit);
  c.tick(0.016);
  assert.equal(c.instances.length, 1);
  c.notifyHit(hit);
  c.tick(0.016);
  assert.equal(c.instances.length, 0);

  const imm = c.apply(templet({
    buffTempletId: 101, finalizers: [{ type: BFT.BFT_IMMEDIATE }],
  }));
  c.tick(0.016); // age=1 → 結束
  assert.ok(!c.instances.includes(imm));

  const st = c.apply(templet({ buffTempletId: 102, finalizers: [{ type: BFT.BFT_STATE_CHANGE }] }));
  assert.ok(c.instances.includes(st));
  c.notifyStateChange();
  c.tick(0.016);
  assert.ok(!c.instances.includes(st));
});

test('每秒資源行為：TIME_INTERVAL 門檻 × 疊層 × 倍率', () => {
  const got: number[] = [];
  const c = new BuffContainer({
    onPerSecond: (_i, _b, amount) => got.push(amount),
  });
  c.apply(templet({
    accumulationLimit: 2,
    accumulationMultiplier: 2,
    behaviors: [{
      type: BBT.BBT_CHANGE_NOW_HP_PER_SECOND,
      value: 5,
      timeInterval: 0.5, // 30 幀
    }],
  }));
  const inst = c.instances[0];
  c.apply(templet({ accumulationLimit: 2, accumulationMultiplier: 2, behaviors: inst.templet.behaviors }));
  for (let i = 0; i < 30; i++) c.tick(1 / 60);
  assert.deepEqual(got, [5 * 2 * 2]); // value × stacks × multiplier
});

test('computeChangeStat：BCT × BRT（docs §8.3）', () => {
  const src: RelationSources = {
    maxHp: 1000, physicAttack: 200, magicAttack: 300, mixAttack: 250,
    physicDefence: 150, magicDefence: 180, mixDefence: 165,
  };
  assert.equal(computeChangeStat(50, BCT.BCT_SWAP_VALUE, 99, BRT.BRT_MAX_HP, src), 99);
  assert.equal(computeChangeStat(50, BCT.BCT_FIX_VALUE, 30, BRT.BRT_MAX_HP, src), 80);
  // RELATION：聯動源 × value%（骨架假設）
  assert.equal(
    computeChangeStat(100, BCT.BCT_RELATION_VALUE, 10, BRT.BRT_PHYSIC_ATTACK, src),
    100 + 200 * 0.1,
  );
  assert.equal(computeChangeStat(200, BCT.BCT_PERCENT, 25, BRT.BRT_MAX_HP, src), 250);
});

test('克隆實例 identity：同 id 多份 uniqueNum 區分（docs §1）', () => {
  const t = templet();
  const a = cloneBuffInstance(t, 1);
  const b = cloneBuffInstance(t, 2);
  assert.notEqual(a.uniqueNum, b.uniqueNum);
  const c = new BuffContainer();
  c.apply(t);
  c.apply(t);
  assert.notEqual(c.instances[0].uniqueNum, c.instances[1].uniqueNum);
});
