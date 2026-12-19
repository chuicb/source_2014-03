import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MinMax,
  MinMaxVec3,
  ParticleSystem,
  makeTemplet,
  makeParticle,
  particleFrameMove,
  runEvent,
  type ParticleEvent,
  type ParticleState,
} from '../src/render/particle.js';

const seq = (vals: number[]) => {
  let i = 0;
  return () => vals[Math.min(i++, vals.length - 1)];
};

test('MinMax/MinMaxVec3 隨機範圍（§2 Random/XYZ 值關鍵字）', () => {
  const mm = new MinMax(10, 20);
  assert.equal(mm.random(() => 0), 10);
  assert.equal(mm.random(() => 1), 20);
  assert.equal(new MinMax(5).random(() => 0.5), 5); // 單值
  const v = new MinMaxVec3(new MinMax(-1, 1), new MinMax(0, 10), new MinMax(0));
  const r = v.random(() => 0.5);
  assert.equal(r[0], 0);
  assert.equal(r[1], 5);
  assert.equal(r[2], 0);
});

test('單發事件：跨界觸發一次（§3.1）', () => {
  const e: ParticleEvent = {
    type: 'ET_SIZE', time: { min: 0.3, max: 0.3 }, fade: false,
    final: [10, 10, 1],
  };
  const p = makeParticle([0, 0, 0], 1, 0);
  // 未到界
  p.eventTimerOld = 0.1;
  p.eventTimer = 0.2;
  assert.equal(runEvent(e, p, 0.1, () => 0), false);
  // 跨界 → 觸發
  p.eventTimerOld = 0.2;
  p.eventTimer = 0.35;
  assert.equal(runEvent(e, p, 0.1, () => 0), true);
  assert.equal(p.size[0], 10);
  // 已過界 → 不再觸發
  p.eventTimerOld = 0.35;
  p.eventTimer = 0.45;
  assert.equal(runEvent(e, p, 0.1, () => 0), false);
  // min==0 && fOld==0（Initial 路徑）
  const p0 = makeParticle([0, 0, 0], 1, 0);
  const e0: ParticleEvent = {
    type: 'ET_SIZE', time: { min: 0, max: 0 }, fade: false, final: [64, 64, 1],
  };
  assert.equal(runEvent(e0, p0, 0, () => 0), true);
  assert.equal(p0.size[0], 64);
});

test('Fade 事件：窗內每幀 + §10.1 三段式（§3.1）', () => {
  const e: ParticleEvent = {
    type: 'ET_SIZE', time: { min: 0.2, max: 0.6 }, fade: true,
    final: [100, 100, 1],
  };
  const p = makeParticle([0, 0, 0], 2, 0);
  // 窗前
  p.eventTimerOld = 0.0;
  p.eventTimer = 0.1;
  assert.equal(runEvent(e, p, 0.1, () => 0), false);
  // ① fOld ≤ min → Final（骨架以終值近似 random）
  p.eventTimerOld = 0.15;
  p.eventTimer = 0.25;
  assert.equal(runEvent(e, p, 0.1, () => 0), true);
  assert.equal(p.size[0], 100);
  // ③ 中段插值：size 重設後再測
  const p2 = makeParticle([0, 0, 0], 2, 0);
  p2.size = [0, 0, 1];
  p2.eventTimerOld = 0.3;
  p2.eventTimer = 0.4;
  // ratio = (0.4−0.3)/(0.6−0.3) = 1/3 → 0 + 100/3
  assert.equal(runEvent(e, p2, 0.1, () => 0), true);
  assert.ok(Math.abs(p2.size[0] - 100 / 3) < 1e-9, `s=${p2.size[0]}`);
  // ② max ≤ fNew → 定值
  const p3 = makeParticle([0, 0, 0], 2, 0);
  p3.size = [50, 50, 1];
  p3.eventTimerOld = 0.55;
  p3.eventTimer = 0.7;
  assert.equal(runEvent(e, p3, 0.1, () => 0), true);
  assert.equal(p3.size[0], 100);
  // 窗後 fade 條件 fOld < max 失敗 → 不跑
  p3.eventTimerOld = 0.7;
  p3.eventTimer = 0.8;
  assert.equal(runEvent(e, p3, 0.1, () => 0), false);
});

test('粒子積分 + 死亡（§4.3 EventTimer > Lifetime）', () => {
  const p = makeParticle([0, 0, 0], 0.5, 0);
  p.velocity = [100, 0, 0];
  particleFrameMove(p, 0.1, [0, -50, 0]);
  assert.ok(Math.abs(p.pos[0] - 10) < 1e-9);
  assert.ok(Math.abs(p.velocity[1] - (-5)) < 1e-9);
  assert.equal(p.eventTimerOld, 0);
  assert.ok(p.alive);
  // 推到超生命
  for (let i = 0; i < 6; i++) particleFrameMove(p, 0.1, [0, 0, 0]);
  assert.ok(!p.alive); // 0.6 > 0.5
});

test('發射積分：分數結轉 + numParticles 上限（§4.2）', () => {
  const sys = new ParticleSystem(seq([0.5]));
  sys.addTemplet(makeTemplet({
    name: 'Spark', emitRate: new MinMax(10), numParticles: 3,
    lifetime: new MinMax(10),
  }));
  const h = sys.createSequence('Spark', [0, 0, 0])!;
  const inst = sys.get(h)!;
  // rate 10/s × dt 0.05 = 0.5 → 首幀 0 顆（結轉）
  sys.onFrameMove(0.05);
  assert.equal(inst.particles.length, 0);
  // 第二幀 excess 1.0 → 1 顆
  sys.onFrameMove(0.05);
  assert.equal(inst.particles.length, 1);
  // 持續到上限 3
  for (let i = 0; i < 20; i++) sys.onFrameMove(0.05);
  assert.equal(inst.particles.length, 3);
});

test('特效鏈：粒子死亡 → 屍體位置 CreateSequence（§4.2 FinalSeqNameList）', () => {
  const sys = new ParticleSystem(seq([0.5]));
  sys.addTemplet(makeTemplet({
    name: 'Boom', emitRate: new MinMax(100), lifetime: new MinMax(0.05),
    numParticles: 50,
  }));
  sys.addTemplet(makeTemplet({
    name: 'After', emitRate: new MinMax(50), lifetime: new MinMax(1), numParticles: 20,
  }));
  const h = sys.createSequence('Boom', [5, 5, 5])!;
  // 手動掛鏈（模板層）
  sys.getTemplet('Boom')!.finalSeqNameList.push('After');
  sys.onFrameMove(0.01); // 發射
  const inst = sys.get(h)!;
  const born = inst.particles.length;
  assert.ok(born > 0);
  // 推過生命 → 死亡 → 鏈生成 After
  for (let i = 0; i < 10; i++) sys.onFrameMove(0.02);
  const after = [...sys.visibleParticles()].filter((x) => x.seq === 'After');
  assert.ok(after.length > 0, 'final sequence spawned');
});

test('handle 池：index+stamp、destroy 後舊 handle 懸空（§4.1/§8）', () => {
  const sys = new ParticleSystem();
  sys.addTemplet(makeTemplet({ name: 'X', emitRate: new MinMax(1) }));
  const h1 = sys.createSequence('X', [0, 0, 0])!;
  assert.ok(sys.get(h1));
  sys.destroy(h1);
  assert.equal(sys.get(h1), null); // stamp 遞增 → 懸空
  // 重用 index → 新 stamp
  const h2 = sys.createSequence('X', [1, 1, 1])!;
  assert.equal(h2.index, h1.index);
  assert.ok(h2.stamp > h1.stamp);
  assert.ok(sys.get(h2));
  assert.equal(sys.get(h1), null); // 舊 handle 仍無效
  // 找不到模板 → null
  assert.equal(sys.createSequence('Nope', [0, 0, 0]), null);
});

test('TriggerCount：發滿停發 → 粒子死光 → bDelete（§4.2）', () => {
  const sys = new ParticleSystem(seq([0.5]));
  sys.addTemplet(makeTemplet({
    name: 'T', emitRate: new MinMax(100), lifetime: new MinMax(0.05),
    numParticles: 50, triggerCount: 2,
  }));
  const h = sys.createSequence('T', [0, 0, 0])!;
  sys.onFrameMove(0.01);
  const inst = sys.get(h)!;
  assert.ok(inst.particles.length <= 2);
  // 繼續推：不再生、死光後刪除
  for (let i = 0; i < 10; i++) sys.onFrameMove(0.03);
  assert.equal(inst.bDelete, true);
  assert.equal(sys.get(h), null); // 自動回收
});

test('Color fade 插值（§10.1 標準 fade）', () => {
  const e: ParticleEvent = {
    type: 'ET_COLOR', time: { min: 0, max: 1 }, fade: true,
    final: [1, 0, 0, 1],
  };
  const p = makeParticle([0, 0, 0], 2, 0);
  p.color = [0, 0, 1, 1];
  p.eventTimerOld = 0.25;
  p.eventTimer = 0.5;
  // fOld(0.25) > min(0)、max(1) > fNew → ratio = (0.5−0.25)/(1−0.25)=1/3
  assert.equal(runEvent(e, p, 0.25, () => 0), true);
  assert.ok(Math.abs(p.color[0] - 1 / 3) < 1e-9, `r=${p.color[0]}`);
  assert.ok(Math.abs(p.color[2] - (1 + (0 - 1) * (1 / 3))) < 1e-9, `b=${p.color[2]}`);
});
