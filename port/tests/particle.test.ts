import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import {
  MinMax,
  MinMaxVec3,
  ParticleSystem,
  makeTemplet,
  makeParticle,
  particleFrameMove,
  runEvent,
  rotYawPitchRoll,
  type ParticleEvent,
  type ParticleState,
} from '../src/render/particle.js';
import { parseParticleScript } from '../src/render/particleScript.js';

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
  // D 類 accum 消費制（h:345-351）：本幀位移來自上幀 flush 的
  // velocityToAccum（此處尚無 → 0）；gravity 立即入 v 與 0.5·dt²·g
  assert.ok(Math.abs(p.pos[0] - 0) < 1e-9);
  assert.ok(Math.abs(p.velocity[1] - (-5)) < 1e-9);
  assert.ok(Math.abs(p.velocityToAccum[1] - (-0.25)) < 1e-9); // 0.5·0.01·(−50)
  // 序列圈 flush 语义：accum += v×dt → 下幀 move 消費
  p.velocityToAccum[0] += p.velocity[0] * 0.1; // 100×0.1 = 10
  particleFrameMove(p, 0.1, [0, 0, 0]);
  assert.ok(Math.abs(p.pos[0] - 10) < 1e-9, `pos.x=${p.pos[0]}`);
  assert.equal(p.eventTimerOld, 0.1);
  assert.ok(p.alive);
  // 推到超生命
  for (let i = 0; i < 6; i++) particleFrameMove(p, 0.1, [0, 0, 0]);
  assert.ok(!p.alive); // 0.7 > 0.5（age 0.1×7）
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

// ---------------------------------------------------------------------------
// ⑩ 特種事件 + runtime 補完（docs §10.1 數值表 / cpp 16 事件 OnFrameMove）
// ---------------------------------------------------------------------------

test('⑩ SCALE：非 fade 乘、fade part-final 捕捉（cpp:1908-1960）', () => {
  // 非 fade：size ×= random（非覆寫）
  const e: ParticleEvent = {
    type: 'ET_SCALE', time: { min: 0.3, max: 0.3 }, fade: false,
    final: [2, 3, 1],
  };
  const p = makeParticle([0, 0, 0], 1, 0);
  p.size = [10, 20, 1];
  p.eventTimerOld = 0.2;
  p.eventTimer = 0.35;
  assert.equal(runEvent(e, p, 0.1, () => 0), true);
  assert.deepEqual(p.size, [20, 60, 1]);
  // fade：① 捕 final（live 不動）→ ③ lerp 向 final → ② 定值
  const ef: ParticleEvent = {
    type: 'ET_SCALE', time: { min: 0.2, max: 0.6 }, fade: true,
    final: [4, 4, 1],
  };
  const q = makeParticle([0, 0, 0], 2, 0);
  q.size = [10, 10, 1];
  q.eventTimerOld = 0.15;
  q.eventTimer = 0.25;
  assert.equal(runEvent(ef, q, 0.1, () => 0), true);
  assert.deepEqual(q.sizeFinal, [40, 40, 1]); // ① 捕 size×random
  // 同幀 ③（C++ if①; if②else③）：fOld clamp→min → ratio=(0.25−0.2)/(0.6−0.2)=0.125
  assert.ok(Math.abs(q.size[0] - 13.75) < 1e-9, `s=${q.size[0]}`); // 10+0.125×30
  // ③ 中段：ratio=(0.4−0.3)/(0.6−0.3)=1/3
  q.eventTimerOld = 0.3;
  q.eventTimer = 0.4;
  runEvent(ef, q, 0.1, () => 0);
  assert.ok(Math.abs(q.size[0] - 22.5) < 1e-9, `s=${q.size[0]}`); // 13.75+26.25/3
  // ② 窗尾定值
  q.eventTimerOld = 0.55;
  q.eventTimer = 0.7;
  runEvent(ef, q, 0.1, () => 0);
  assert.deepEqual(q.size, [40, 40, 1]);
});

test('⑩ DIRSPEED：設值 + 方向位移（cpp:2471 / h:394-417）', () => {
  const e: ParticleEvent = {
    type: 'ET_DIR_SPEED', time: { min: 0, max: 0 }, fade: false, final: 300,
  };
  const p = makeParticle([0, 0, 0], 1, 0);
  assert.equal(runEvent(e, p, 0, () => 0), true); // Initial
  assert.equal(p.dirSpeed, 300);
  // rotate=0 → 方向 (1,0,0)：pos.x += 300×dt
  particleFrameMove(p, 0.1, [0, 0, 0]);
  assert.ok(Math.abs(p.pos[0] - 30) < 1e-9, `x=${p.pos[0]}`);
  // STRETCH 同路徑
  const es: ParticleEvent = {
    type: 'ET_STRETCH', time: { min: 0, max: 0 }, fade: false, final: 2.5,
  };
  assert.equal(runEvent(es, p, 0, () => 0), true);
  assert.equal(p.stretchScale, 2.5);
});

test('⑩ BLACKHOLE：直設 + 序列圈 (bh−pos)/time 拉扯（cpp:2531 / :3034）', () => {
  const e: ParticleEvent = {
    type: 'ET_BLACKHOLE', time: { min: 0, max: 0 }, fade: false, final: 1,
  };
  const sys = new ParticleSystem(seq([0.5]));
  sys.addTemplet(makeTemplet({
    name: 'BH', emitRate: new MinMax(100), lifetime: new MinMax(10),
    numParticles: 1, events: [e], blackHolePos: [100, 0, 0],
  }));
  const h = sys.createSequence('BH', [0, 0, 0])!;
  const inst = sys.get(h)!;
  sys.onFrameMove(0.1);
  const p = inst.particles[0];
  assert.equal(p.blackHoleTime, 1); // Initial 直設
  // 上幀寫入 speed：序列圈在 frameMove 後算 (100−pos)/1 → 下幀消費
  const x0 = p.pos[0];
  sys.onFrameMove(0.1); // 寫入 speed=(100−pos)/time（本幀不消費）
  sys.onFrameMove(0.1); // 消費上幀 speed → 位移
  assert.ok(p.pos[0] > x0, `拉扯：${x0} → ${p.pos[0]}`);
});

test('⑩ RESETCRASH/CRASH：閘 + 事件窗（cpp:2545-2584）', () => {
  const p = makeParticle([0, 0, 0], 5, 0);
  const er: ParticleEvent = {
    type: 'ET_RESET_CRASH', time: { min: 0, max: 0 }, fade: false, final: 0.2,
  };
  runEvent(er, p, 0, () => 0);
  assert.equal(p.resetCrash, 0.2);
  // Crash 窗 [1,2]：nowResetCrash(0) < resetCrash(0.2) → 閘擋
  const ec: ParticleEvent = {
    type: 'ET_CRASH', time: { min: 1, max: 2 }, fade: true,
    final: [5, 0, 0],
  };
  p.eventTimerOld = 0.9;
  p.eventTimer = 1.1;
  runEvent(ec, p, 0.1, () => 0); // 觸發但閘擋
  assert.deepEqual(p.crash, [0, 0, 0]);
  assert.equal(p.nowResetCrash, 0); // 未消耗
  // 推進過閘（nowResetCrash += dt 路徑）→ 消耗 + 窗內 random
  p.nowResetCrash = 0.3;
  p.eventTimerOld = 1.1;
  p.eventTimer = 1.3;
  runEvent(ec, p, 0.1, () => 0);
  assert.equal(p.nowResetCrash, 0); // 消耗
  assert.deepEqual(p.crash, [5, 0, 0]);
  // 跨窗幀（fOld<max≤fNew）：觸發但 fNew 超窗 → (0,0,0)
  p.nowResetCrash = 0.3;
  p.eventTimerOld = 1.9;
  p.eventTimer = 2.1;
  runEvent(ec, p, 0.1, () => 0);
  assert.deepEqual(p.crash, [0, 0, 0]);
});

test('⑩ TEX0UV/1UV/2UV：XY 落值（cpp:2172/2239/2305）', () => {
  const p = makeParticle([0, 0, 0], 1, 0);
  const mk = (t: 'ET_TEX0UV' | 'ET_TEX1UV' | 'ET_TEX2UV'): ParticleEvent => ({
    type: t, time: { min: 0, max: 0 }, fade: false, final: [0.25, 0.75],
  });
  assert.equal(runEvent(mk('ET_TEX0UV'), p, 0, () => 0), true);
  assert.equal(runEvent(mk('ET_TEX1UV'), p, 0, () => 0), true);
  assert.equal(runEvent(mk('ET_TEX2UV'), p, 0, () => 0), true);
  assert.deepEqual(p.texUV0, [0.25, 0.75]);
  assert.deepEqual(p.texUV1, [0.25, 0.75]);
  assert.deepEqual(p.texUV2, [0.25, 0.75]);
});

test('⑩ TEX0UV fade：①捕final ③lerp ②窗尾設（cpp:2185-2200 三段式）', () => {
  const e: ParticleEvent = {
    type: 'ET_TEX0UV', time: { min: 0.2, max: 0.6 }, fade: true, final: [0.5, -2],
  };
  const q = makeParticle([0, 0, 0], 2, 0);
  q.texUV0 = [0, 0];
  q.eventTimerOld = 0.15;
  q.eventTimer = 0.25;
  assert.equal(runEvent(e, q, 0.1, () => 0), true);
  assert.deepEqual(q.texUV0Final, [0.5, -2]); // ① 捕 final（live 不動）
  // ③ 同幀：lo=0.2 → ratio=(0.25−0.2)/(0.6−0.2)=0.125
  assert.ok(Math.abs(q.texUV0[0] - 0.0625) < 1e-9, `u=${q.texUV0[0]}`);
  assert.ok(Math.abs(q.texUV0[1] - -0.25) < 1e-9, `v=${q.texUV0[1]}`);
  // ③ 中段：fOld=0.3,fNew=0.4 → ratio=(0.4−0.3)/(0.6−0.3)=1/3
  q.eventTimerOld = 0.3;
  q.eventTimer = 0.4;
  runEvent(e, q, 0.1, () => 0);
  assert.ok(Math.abs(q.texUV0[0] - (0.0625 + (0.5 - 0.0625) / 3)) < 1e-9);
  // ② 窗尾定值
  q.eventTimerOld = 0.55;
  q.eventTimer = 0.7;
  runEvent(e, q, 0.1, () => 0);
  assert.deepEqual(q.texUV0, [0.5, -2]);
});

test('⑩ age 死亡：eventTimer 重置不續命（h:337 m_fAge ≥ m_fLifetime）', () => {
  const p = makeParticle([0, 0, 0], 0.5, 0);
  const et: ParticleEvent = {
    type: 'ET_EVENTTIMER', time: { min: 0.1, max: 0.1 }, fade: false, final: 0,
  };
  // 0.1s 時把 eventTimer 歸零（C++ EVENTTIMER 事件語義）
  p.eventTimerOld = 0.05;
  p.eventTimer = 0.15;
  runEvent(et, p, 0.1, () => 0);
  assert.equal(p.eventTimer, 0); // 事件改寫時間軸（事件相位）
  // 但 age 持續累積 → 仍於 0.5s 死亡
  let frames = 0;
  while (p.alive && frames < 20) {
    particleFrameMove(p, 0.1, [0, 0, 0]);
    frames++;
  }
  assert.equal(p.alive, false);
  assert.ok(Math.abs(p.age - 0.5) < 1e-9, `age=${p.age}`); // 5×0.1（死亡幀先判不移）
});

test('⑩ rotYawPitchRoll：(1,0,0) 對位 dirFromRotateDeg（h:394）', () => {
  // roll90°：(1,0,0) → (0,1,0)
  const r = rotYawPitchRoll([1, 0, 0], 0, 0, 90);
  assert.ok(Math.abs(r[0]) < 1e-9 && Math.abs(r[1] - 1) < 1e-9, `r=${r}`);
  // pitch90°：(1,0,0) → (1,0,0) 不變（Rx 不動 x 軸）
  const r2 = rotYawPitchRoll([1, 0, 0], 90, 0, 0);
  assert.ok(Math.abs(r2[0] - 1) < 1e-9 && Math.abs(r2[1]) < 1e-9, `r2=${r2}`);
  // yaw90°：(1,0,0) → (0,0,−1)（Ry：x'=cy·x+sy·z, z'=−sy·x+cy·z）
  const r3 = rotYawPitchRoll([1, 0, 0], 0, 90, 0);
  assert.ok(Math.abs(r3[2] + 1) < 1e-9, `r3=${r3}`);
});

test('⑩ latency：>0 凍結 time/發射（cpp:2960-2964）', () => {
  const sys = new ParticleSystem(seq([0.5]));
  sys.addTemplet(makeTemplet({
    name: 'L', emitRate: new MinMax(100), lifetime: new MinMax(10),
    numParticles: 5,
  }));
  const h = sys.createSequence('L', [0, 0, 0], { latency: 0.25 })!;
  const inst = sys.get(h)!;
  sys.onFrameMove(0.1); // latency 0.25→0.15：不發不推 time
  assert.equal(inst.particles.length, 0);
  assert.equal(inst.time, 0);
  sys.onFrameMove(0.1); // →0.05
  assert.equal(inst.particles.length, 0);
  sys.onFrameMove(0.1); // 0.05>0 → 遞減後 return（C++ check-before）
  assert.equal(inst.particles.length, 0);
  sys.onFrameMove(0.1); // −0.05 不 >0 → 放行
  assert.ok(inst.particles.length > 0);
  assert.ok(inst.time > 0);
});

test('⑩ trace：序列位移 gap 套用粒子 + axis 軸（cpp:2993-3001）', () => {
  const sys = new ParticleSystem(seq([0.5]));
  sys.addTemplet(makeTemplet({
    name: 'Tr', emitRate: new MinMax(100), lifetime: new MinMax(10),
    numParticles: 3, trace: true,
  }));
  const h = sys.createSequence('Tr', [0, 0, 0], { axisAngle: [0, 0, 90] })!;
  const inst = sys.get(h)!;
  sys.onFrameMove(0.1);
  const p = inst.particles[0];
  const x0 = p.pos[0];
  inst.pos = [50, 0, 0]; // 外部（EffectSet sink）SetPosition
  sys.onFrameMove(0.1);
  // gap = 50 → 粒子平移 + axis 軸記錄
  assert.ok(Math.abs(p.pos[0] - (x0 + 50)) < 1e-9, `x=${p.pos[0]}`);
  assert.deepEqual(p.axisRotateDegree, [0, 0, 90]);
});

test('⑩ seq velocity：序列自身速度×axis 旋轉位移（cpp:3002-3013）', () => {
  const sys = new ParticleSystem(seq([0.5]));
  sys.addTemplet(makeTemplet({
    name: 'V', emitRate: new MinMax(0), lifetime: new MinMax(10), numParticles: 0,
  }));
  const h = sys.createSequence('V', [0, 0, 0], { velocity: [100, 0, 0] })!;
  const inst = sys.get(h)!;
  sys.onFrameMove(0.1);
  assert.ok(Math.abs(inst.pos[0] - 10) < 1e-9, `x=${inst.pos[0]}`);
  // axis yaw90°：速度旋到 −z
  const h2 = sys.createSequence('V', [0, 0, 0], {
    velocity: [100, 0, 0], axisAngle: [0, 90, 0],
  })!;
  const inst2 = sys.get(h2)!;
  sys.onFrameMove(0.1);
  assert.ok(Math.abs(inst2.pos[2] - (-10)) < 1e-9, `z=${inst2.pos[2]}`);
});

test('⑩ UseLand：落地貼地 + 低速歸零/高速減半反彈（cpp:3072-3103）', () => {
  const sys = new ParticleSystem(seq([0.5]));
  sys.addTemplet(makeTemplet({
    name: 'Land', emitRate: new MinMax(100), lifetime: new MinMax(10),
    numParticles: 3, useLand: true, landPos: -100, gravity: [0, 0, 0],
  }));
  const h = sys.createSequence('Land', [0, 0, 0])!;
  const inst = sys.get(h)!;
  sys.onFrameMove(0.1);
  const p = inst.particles[0];
  // 推到地下
  p.pos[1] = -150;
  p.velocity[1] = -30; // |vy| ≤ 50 → 歸零
  sys.onFrameMove(0.1);
  assert.equal(p.pos[1], -100); // 貼地
  assert.equal(p.velocity[1], 0);
  // 高速反彈：vy ×= −0.5
  p.pos[1] = -150;
  p.velocity[1] = -800;
  sys.onFrameMove(0.1);
  assert.equal(p.pos[1], -100);
  assert.equal(p.velocity[1], 400);
});

test('⑩ emitRadiusMin 洞盒：偏移不入洞（cpp:5095-5130 PARTICLE_EMIT_REGION_TEST）', () => {
  const sys = new ParticleSystem(seq([0.5, 0.5, 0.5, 0.5])); // coin 恆 ≥0.5 → 上半
  sys.addTemplet(makeTemplet({
    name: 'Hole', emitRate: new MinMax(100), lifetime: new MinMax(10),
    numParticles: 100,
    emitRadius: new MinMaxVec3(
      new MinMax(-100, 100), new MinMax(-100, 100), new MinMax(-100, 100),
    ),
    emitRadiusMin: new MinMaxVec3(
      new MinMax(-10, 10), new MinMax(-10, 10), new MinMax(-10, 10),
    ),
  }));
  const h = sys.createSequence('Hole', [0, 0, 0])!;
  const inst = sys.get(h)!;
  for (let i = 0; i < 5; i++) sys.onFrameMove(0.05);
  // 洞盒分支：每軸 coin → [r.min, mn.min]（= [−100,−10]）或 [mn.max, r.max]
  for (const p of inst.particles) {
    for (let a = 0; a < 3; a++) {
      const v = p.pos[a];
      const inHole = v > -10 && v < 10;
      assert.equal(inHole, false, `axis${a} v=${v} 不入洞`);
    }
  }
});

test('⑩ 真檔整合：UseLand 序列模擬 → 粒子不穿地（landPos 預設 0）', (t) => {
  const path = 'public/data/particle/GameMajorParticle.txt';
  if (!existsSync(path)) {
    t.skip('asset 未產出（data036.kom → port/public/data/particle/）');
    return;
  }
  const r = parseParticleScript(readFileSync(path, 'utf8'));
  const sys = new ParticleSystem(seq([0.3, 0.7, 0.3, 0.7, 0.3, 0.7]));
  for (const q of r.sequences) sys.addTemplet(q);
  const landSeqs = r.sequences.filter((q: { useLand: boolean }) => q.useLand);
  assert.ok(landSeqs.length > 0);
  const handles = landSeqs.slice(0, 40).map((q: { name: string }) =>
    sys.createSequence(q.name, [0, 0, 0])!).filter(Boolean);
  for (let i = 0; i < 60; i++) sys.onFrameMove(1 / 30);
  let checked = 0;
  for (const h of handles) {
    const inst = sys.get(h);
    if (!inst) continue;
    for (const p of inst.particles) {
      assert.ok(p.pos[1] >= -1e-6, `穿地 y=${p.pos[1]} seq=${inst.templet.name}`);
      checked++;
    }
  }
  assert.ok(checked > 0, '模擬需有存活粒子');
});

// ---------------------------------------------------------------- D 類（效果全做）

test('D 類 VELOCITY 單發 → velocityToAccum flush鏈（cpp:2000-2006/:5486）', () => {
  const sys = new ParticleSystem(seq([0]));
  sys.addTemplet(makeTemplet({
    name: 'Vel', emitRate: new MinMax(0), lifetime: new MinMax(10),
    events: [{
      type: 'ET_VELOCITY', time: { min: 0.5, max: 0.5 }, fade: false,
      final: [100, 0, 0],
    }],
  }));
  const h = sys.createSequence('Vel', [0, 0, 0])!;
  const inst = sys.get(h)!;
  const p = inst.spawnAt([0, 0, 0]);
  p.velocity = [10, 0, 0];
  // 幀1（dt 0.4）：move 消費 0 → 事件未跨界 → 圈尾 flush(0.4)：10×0.4
  sys.onFrameMove(0.4);
  assert.ok(Math.abs(p.velocityToAccum[0] - 4) < 1e-9, `a=${p.velocityToAccum[0]}`);
  // 幀2（dt 0.2，跨 min=0.5）：move 先消費 4 → pos=4；事件 flush(0.5)
  // 補舊速 10×0.1 → 設 100 → 圈尾 flush(0.6) 補 100×0.1 → accum=11
  sys.onFrameMove(0.2);
  assert.ok(Math.abs(p.pos[0] - 4) < 1e-9, `pos=${p.pos[0]}`);
  assert.equal(p.velocity[0], 100);
  assert.ok(Math.abs(p.velocityToAccum[0] - 11) < 1e-9, `a=${p.velocityToAccum[0]}`);
  // 幀3（dt 0.1）：move 消費 11 → pos=15；圈尾 flush → 100×0.1
  sys.onFrameMove(0.1);
  assert.ok(Math.abs(p.pos[0] - 15) < 1e-9, `pos=${p.pos[0]}`);
});

test('D 類 POSITION fade → PositionGap（cpp:2106-2157 + h:373）', () => {
  const e: ParticleEvent = {
    type: 'ET_POSITION', time: { min: 0.2, max: 0.6 }, fade: true,
    final: [100, 0, 0],
  };
  const p = makeParticle([0, 0, 0], 10, 0);
  // 窗首：① 捕 positionFinal + ③ gap=(final−pos)×ratio
  // lo=max(fOld,min)=0.2、denom=0.4、ratio=(0.3−0.2)/0.4=0.25 → gap.x=25
  p.eventTimerOld = 0.1;
  p.eventTimer = 0.3;
  assert.equal(runEvent(e, p, 0.2, () => 0), true);
  assert.equal(p.positionFinal[0], 100);
  assert.ok(Math.abs(p.positionGap[0] - 25) < 1e-9, `gap=${p.positionGap[0]}`);
  assert.equal(p.pos[0], 0); // ③ 不動 pos
  // h:373 move 消費 gap
  particleFrameMove(p, 0.1, [0, 0, 0]);
  assert.ok(Math.abs(p.pos[0] - 25) < 1e-9, `pos=${p.pos[0]}`);
  // 窗尾 ②：pos=rand（final 定值 → 100）、gap=0
  p.eventTimerOld = 0.55;
  p.eventTimer = 0.7;
  assert.equal(runEvent(e, p, 0.1, () => 0), true);
  assert.equal(p.pos[0], 100);
  assert.equal(p.positionGap[0], 0);
});

test('D 類 dirSpeed 全軸方向：rotate=(0,90,0) → (1,0,0) 轉 −Z（h:375-389）', () => {
  const p = makeParticle([0, 0, 0], 10, 0);
  p.dirSpeed = 10;
  p.rotate = [0, 90, 0];
  particleFrameMove(p, 0.1, [0, 0, 0]);
  assert.ok(Math.abs(p.pos[2] - -1) < 1e-9, `z=${p.pos[2]}`);
  assert.ok(Math.abs(p.pos[0]) < 1e-9);
  // pitch=(90,0,0)：Rx(90) · (1,0,0) = (1,0,0) 不動；驗 roll=(0,0,90) → +Y
  const p2 = makeParticle([0, 0, 0], 10, 0);
  p2.dirSpeed = 10;
  p2.rotate = [0, 0, 90];
  particleFrameMove(p2, 0.1, [0, 0, 0]);
  assert.ok(Math.abs(p2.pos[1] - 1) < 1e-9, `y=${p2.pos[1]}`);
});

test('D 類 SPHERICAL_EMIT 發射：球座標 offset（cpp:5057-5084）', () => {
  const sys = new ParticleSystem(seq([0]));
  sys.addTemplet(makeTemplet({
    name: 'Sph', emitRate: new MinMax(10), numParticles: 1,
    lifetime: new MinMax(10),
    sphericalEmitRadius: new MinMax(10), // 固定 10
    sphericalEmitAzimuth: new MinMax(0), // 0 弧度
    sphericalEmitPolar: new MinMax(0),
  }));
  const h = sys.createSequence('Sph', [5, 0, 0])!;
  const inst = sys.get(h)!;
  sys.onFrameMove(1); // 發射 1 顆
  assert.equal(inst.particles.length, 1);
  const p = inst.particles[0];
  // offset = [10·cos0·cos0, 10·sin0, 10·sin0·cos0] = [10,0,0] → pos=[15,0,0]
  assert.ok(Math.abs(p.pos[0] - 15) < 1e-9, `x=${p.pos[0]}`);
  assert.ok(Math.abs(p.pos[1]) < 1e-9);
  assert.ok(Math.abs(p.pos[2]) < 1e-9);
});
