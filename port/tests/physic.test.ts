import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  elswordPhysicParam,
  composeSpeed,
  applySpeedFactors,
  defaultWaterParams,
  stepHorizontalDecay,
  stepVertical,
  stepHorizontalMove,
  stepConveyor,
  stepVerticalMove,
  stepLanding,
  stepFootOnLine,
  inputWalk,
  inputDash,
  onDashJumpLandingStart,
  onDamageAirSmallStart,
  DECREASE_WALK_SPEED_FACTOR,
  type UnitMoveState,
  type PhysicParam,
} from '../src/game/physic.js';

function makeState(over: Partial<UnitMoveState> = {}): UnitMoveState {
  return {
    pos: { x: 0, y: 100, z: 0 },
    physic: elswordPhysicParam(),
    water: defaultWaterParams(),
    gravity: {
      bLandConnect: false, m_bDisableGravity: false,
      m_bDisableGravityInScript: false, m_bRidingMachine: false,
    },
    dirVector: { x: 1, y: 0, z: 0 },
    bIsRight: true,
    fSlowFactor: 1,
    bFootOnLine: false,
    landY: 0,
    ...over,
  };
}

test('PhysicParam Elsword INIT_PHYSIC（data036:27-35）', () => {
  const p = elswordPhysicParam();
  assert.equal(p.fRunSpeed, 740);
  assert.equal(p.fWalkSpeed, 500);
  assert.equal(p.fJumpSpeed, 1500);
  assert.equal(p.fDashJumpSpeed, 2300);
  assert.equal(p.fReloadAccel, 2000);
  assert.equal(p.fGAccel, 4000);
  assert.equal(p.fMaxGSpeed, -2000);
  assert.deepEqual(p.passiveSpeed, { x: -1, y: -1 }); // (-1,-1)=停用
});

test('速度取用鏈四層（docs §1.1）', () => {
  assert.equal(composeSpeed({ basic: 500 }), 500);
  // base + buffAdd → ×buffMul → ×(1+socket%) → ×rate
  const v = composeSpeed({
    basic: 500, buffAdd: 100, buffMul: 1.5, socketPercent: 0.1, rate: 0.9,
  });
  assert.ok(Math.abs(v - 600 * 1.5 * 1.1 * 0.9) < 1e-9);
});

test('TIME_SPEED 三種 flag（docs §1.2）', () => {
  const now = { x: 0, y: 0 };
  const passive = { x: -1, y: -1 };
  const factors = [
    { vSpeed: { x: 100, y: 0, z: 0.1 }, iFlag: 1 as const },
    { vSpeed: { x: 50, y: -50, z: 0.2 }, iFlag: 2 as const },
    { vSpeed: { x: 10, y: 20, z: 0.3 }, iFlag: 3 as const },
  ];
  applySpeedFactors(factors, 0.05, now, passive); // 未越過 → 不動
  assert.equal(now.x, 0);
  assert.equal(factors.length, 3);
  applySpeedFactors(factors, 0.1, now, passive); // flag1 累加
  assert.equal(now.x, 100);
  assert.equal(factors.length, 2);
  applySpeedFactors(factors, 0.25, now, passive); // flag2 覆寫（flag3 z=0.3 未到）
  assert.equal(now.x, 50);
  assert.equal(now.y, -50);
  assert.equal(factors.length, 1);
  applySpeedFactors(factors, 0.35, now, passive); // flag3 → passiveSpeed
  assert.deepEqual(passive, { x: 10, y: 20 });
  assert.equal(factors.length, 0);
});

test('步 2 水平衰減向 0（fReloadAccel×dt）', () => {
  const p = elswordPhysicParam();
  p.nowSpeed.x = 100;
  stepHorizontalDecay(p, 0.05); // -100 → 0
  assert.equal(p.nowSpeed.x, 0);
  p.nowSpeed.x = -50;
  stepHorizontalDecay(p, 0.01); // +20 → -30
  assert.equal(p.nowSpeed.x, -30);
});

test('步 3 重力：下降、夾 fMaxGSpeed、禁重力懸停（§5.3）', () => {
  const s = makeState();
  stepVertical(s.physic, s, 1 / 60);
  assert.ok(s.physic.nowSpeed.y < 0); // 下落
  // 長時間 → 夾 -2000
  for (let i = 0; i < 120; i++) stepVertical(s.physic, s, 1 / 60);
  assert.equal(s.physic.nowSpeed.y, -2000);
  // 雙旗標禁重力 → y=0 懸停
  const s2 = makeState();
  s2.gravity.m_bDisableGravity = true;
  s2.physic.nowSpeed.y = -999;
  stepVertical(s2.physic, s2, 1 / 60);
  assert.equal(s2.physic.nowSpeed.y, 0);
  // bLandConnect 同樣懸停
  const s3 = makeState();
  s3.gravity.bLandConnect = true;
  stepVertical(s3.physic, s3, 1 / 60);
  assert.equal(s3.physic.nowSpeed.y, 0);
});

test('步 3/4 水域：浮力夾制 + 阻力（§5.2）', () => {
  const s = makeState();
  s.water = { bUnderWater: true, m_fWaterHeight: 200, m_fBuoyancy: 0.6, m_fResistance: 0.8 };
  // pos.y=100 ≤ 200 → 水中
  s.physic.nowSpeed.y = 0;
  stepVertical(s.physic, s, 1 / 60);
  const clamp = -2000 * 0.6;
  for (let i = 0; i < 120; i++) stepVertical(s.physic, s, 1 / 60);
  assert.equal(s.physic.nowSpeed.y, clamp); // fMaxGSpeed × buoyancy
  // 水平阻力：fSlowFactor × resistance
  s.physic.nowSpeed.x = 500;
  s.fSlowFactor = 1;
  const dx = stepHorizontalMove(s, 1 / 60);
  const expect = 1 * 0.8 * 500 * (1 / 60); // dir.x=1
  assert.ok(Math.abs(dx - expect) < 1e-9, `got ${dx} want ${expect}`);
  // 出水（y > waterHeight）→ 無阻力
  s.pos.y = 300;
  const dx2 = stepHorizontalMove(s, 1 / 60);
  assert.ok(Math.abs(dx2 - 500 / 60) < 1e-9);
});

test('步 4/5：水平位移方向與傳送帶', () => {
  const s = makeState({ dirVector: { x: -1, y: 0, z: 0 } }); // 朝左
  s.physic.nowSpeed.x = 600;
  const dx = stepHorizontalMove(s, 0.1);
  assert.ok(Math.abs(dx - (-60)) < 1e-9);
  assert.ok(Math.abs(s.pos.x - (-60)) < 1e-9);
  // 傳送帶
  const s2 = makeState();
  s2.bFootOnLine = true;
  s2.footLine = { index: 0, m_fSpeed: 300 };
  s2.pos.x = 0;
  stepConveyor(s2, 0.1);
  assert.ok(Math.abs(s2.pos.x - 30) < 1e-9);
  // 非腳踏線 → 不動
  const s3 = makeState({ bFootOnLine: false, footLine: { index: 0, m_fSpeed: 300 } });
  stepConveyor(s3, 0.1);
  assert.equal(s3.pos.x, 0);
});

test('步 8/11/14：垂直位移、落地吸附、腳踏線', () => {
  const s = makeState();
  s.physic.nowSpeed.y = -100;
  stepVerticalMove(s, 0.1);
  assert.ok(Math.abs(s.pos.y - 90) < 1e-9);
  // 上升被擋 → 夾住
  const s2 = makeState();
  s2.physic.nowSpeed.y = 500;
  stepVerticalMove(s2, 0.1, false);
  assert.equal(s2.physic.nowSpeed.y, 0);
  assert.equal(s2.pos.y, 100);
  // 落地：下落中觸線 → 吸附 + 清速 + 清 downAccel
  const s3 = makeState({ landY: 0 });
  s3.physic.nowSpeed.y = -800;
  s3.physic.fDownAccel = 50;
  const r = stepLanding(s3, true, false);
  assert.ok(r.touched && r.snapY && r.clearVerticalSpeed);
  assert.equal(s3.pos.y, 0);
  assert.equal(s3.physic.nowSpeed.y, 0);
  assert.equal(s3.physic.fDownAccel, 0);
  // 上升中觸線 → 只同步 x,z（y 不吸附）
  const s4 = makeState({ landY: 0 });
  s4.pos.y = 50;
  s4.physic.nowSpeed.y = 800;
  const r4 = stepLanding(s4, true, false);
  assert.ok(r4.touched && !r4.snapY && !r4.clearVerticalSpeed);
  assert.equal(s4.pos.y, 50);
  // 步 14：|dy|<1 且 vy≤0
  const s5 = makeState({ landY: 0.5 });
  s5.pos.y = 0.5;
  s5.physic.nowSpeed.y = 0;
  assert.ok(stepFootOnLine(s5));
  s5.pos.y = 2.0; // dy=1.5 ≥1
  assert.ok(!stepFootOnLine(s5));
  s5.pos.y = 0.5;
  s5.physic.nowSpeed.y = 10; // 上升
  assert.ok(!stepFootOnLine(s5));
});

test('§3 輸入→速度：walk/dash 雙幀/landing/受擊', () => {
  const p = elswordPhysicParam();
  inputWalk(p, 500);
  assert.equal(p.nowSpeed.x, 500);
  // dash 需本幀+前幀都按住
  assert.equal(inputDash(p, 740, false, true), false);
  assert.equal(p.nowSpeed.x, 500); // 不變
  assert.equal(inputDash(p, 740, true, true), true);
  assert.equal(p.nowSpeed.x, 740);
  // DashJumpLandingStartFuture ×0.5
  onDashJumpLandingStart(p);
  assert.equal(p.nowSpeed.x, 370);
  // DamageAirSmallStartFuture
  const p2 = elswordPhysicParam();
  onDamageAirSmallStart(p2, 500, true); // bAttackerFront → 減
  assert.equal(p2.nowSpeed.y, 700);
  assert.ok(Math.abs(p2.nowSpeed.x - (-500 * DECREASE_WALK_SPEED_FACTOR)) < 1e-9);
  const p3 = elswordPhysicParam();
  onDamageAirSmallStart(p3, 500, false);
  assert.ok(Math.abs(p3.nowSpeed.x - 500 * DECREASE_WALK_SPEED_FACTOR) < 1e-9);
});
