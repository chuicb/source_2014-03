import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  XAP,
  XAS,
  SkinAnim,
  makeAnimSet,
  evalJoint,
  computeTransitionTime,
  AniData,
  bindStateAnim,
  type AnimSet,
  type JointKey,
} from '../src/render/skinAnim.js';

function idleSet(): AnimSet {
  const keys: JointKey[] = [
    { time: 0, t: [0, 0, 0], q: [0, 0, 0, 1] },
    { time: 0.5, t: [0, 2, 0], q: [0, 0, 0, 1] },
    { time: 1.0, t: [0, 0, 0], q: [0, 0, 0, 1] },
  ];
  return makeAnimSet('Idle', 1.0, new Map([['root', keys]]));
}

function walkSet(): AnimSet {
  const keys: JointKey[] = [
    { time: 0, t: [0, 0, 0], q: [0, 0, 0, 1] },
    { time: 1.0, t: [10, 0, 0], q: [0, 0, 0, 1] },
  ];
  return makeAnimSet('Walk', 1.0, new Map([['root', keys]]));
}

test('混合時長規則（§3 :1247-1274）', () => {
  // 無 XET → max/10；下限 0.03
  assert.equal(computeTransitionTime(1.0), 0.1);
  assert.equal(computeTransitionTime(0.1), 0.03); // 0.01 → 下限 0.03
  // XET fTransitionTime=0 → max/10
  assert.equal(computeTransitionTime(1.0, 0), 0.1);
  // 否則 max(f, max/20)
  assert.equal(computeTransitionTime(1.0, 0.2), 0.2);
  assert.equal(computeTransitionTime(1.0, 0.01), 0.05); // max/20=0.05
});

test('鍵線求值：端點夾制 + 線性插值（§8 keyframe 查找）', () => {
  const set = idleSet();
  const keys = set.joints.get('root')!;
  assert.deepEqual(evalJoint(keys, -1).t, [0, 0, 0]); // 前夾
  assert.deepEqual(evalJoint(keys, 9).t, [0, 0, 0]); // 後夾（末幀）
  const mid = evalJoint(keys, 0.25);
  assert.ok(Math.abs(mid.t[1] - 1) < 1e-9, `t=${mid.t[1]}`); // 0→2 中點
  const w = walkSet();
  const wm = evalJoint(w.joints.get('root')!, 0.5);
  assert.ok(Math.abs(wm.t[0] - 5) < 1e-9);
});

test('ChangeAnim：雙軌輪替/硬切同軌/找不到 set 不切（§3）', () => {
  const a = new SkinAnim();
  a.resetAnimSet([idleSet(), walkSet()]);
  assert.ok(a.changeAnim('Idle', true, 0));
  assert.equal(a.nowTrack, 1); // m_NewTrack = (Now==0 ? 1 : 0) 首切換 → 軌1
  assert.ok(a.changeAnim('Walk', true, 0)); // 混合 → 換軌
  assert.equal(a.nowTrack, 0);
  assert.equal(a.state, XAS.XAS_STOP); // 未 Play
  assert.ok(a.changeAnim('Idle', false, 0)); // 硬切 → 同軌
  assert.equal(a.nowTrack, 0);
  assert.equal(a.track.set!.name, 'Idle');
  assert.equal(a.transitionLeft, 0.00001);
  // 名字錯 → false、沿用舊動畫
  assert.equal(a.changeAnim('Nope', true), false);
  assert.equal(a.track.set!.name, 'Idle');
});

test('OnFrameMove 播放型：LOOP 重播/ONE 停末幀/ONE_WAIT 凍結（§4）', () => {
  // LOOP：到尾重播 + playCount
  const a = new SkinAnim();
  a.resetAnimSet([idleSet()]);
  a.changeAnim('Idle', true, 0); // transT = max/10 = 0.1 → curr > 0.9 觸發
  a.play(XAP.XAP_LOOP);
  a.onFrameMove(1.0);
  assert.equal(a.state, XAS.XAS_PLAYING);
  assert.ok(a.currTime < 1.0); // 已重播（changeAnim 重設 currTime=0）
  assert.equal(a.playCount, 1);
  // ONE → STOP 停末幀
  const b = new SkinAnim();
  b.resetAnimSet([idleSet()]);
  b.changeAnim('Idle', true, 0);
  b.play(XAP.XAP_ONE);
  b.onFrameMove(0.5);
  b.onFrameMove(0.5);
  assert.equal(b.state, XAS.XAS_STOP);
  assert.equal(b.currTime, 1.0);
  b.onFrameMove(0.1); // STOP 不再推進
  assert.equal(b.currTime, 1.0);
  // ONE_WAIT → WAIT 凍結
  const c = new SkinAnim();
  c.resetAnimSet([idleSet()]);
  c.changeAnim('Idle', true, 0);
  c.play(XAP.XAP_ONE_WAIT);
  c.onFrameMove(0.95); // > max−transT(0.9) → WAIT
  assert.equal(c.state, XAS.XAS_WAIT);
  const t = c.getNowAnimationTime();
  c.onFrameMove(0.1); // WAIT 不推進
  assert.equal(c.getNowAnimationTime(), t);
});

test('animTime 基準 + IsAnimationEnd + 速度鏈（§4.1/§5）', () => {
  const a = new SkinAnim();
  a.resetAnimSet([idleSet()]);
  a.changeAnim('Idle', false, 0);
  a.play(XAP.XAP_ONE_WAIT);
  a.onFrameMove(0.3);
  assert.ok(Math.abs(a.getNowAnimationTime() - 0.3) < 1e-9); // physics/07 時間基準
  assert.ok(!a.isAnimationEnd(0.1)); // 0.3+0.1 < 1.0−0.01
  assert.ok(a.isAnimationEnd(0.8)); // 0.3+0.8 > 0.99
  // 速度 ×2 → 推進加倍
  const b = new SkinAnim();
  b.resetAnimSet([idleSet()]);
  b.changeAnim('Idle', false, 0);
  b.play(XAP.XAP_LOOP);
  b.setPlaySpeed(2);
  b.onFrameMove(0.1);
  assert.ok(Math.abs(b.getNowAnimationTime() - 0.2) < 1e-9);
  assert.equal(b.track.speed, 2);
});

test('XET 側車：fTransitionTime 來源 + GetAniTexture（§6）', () => {
  const xet = new AniData('Walk', 0.2, 1.0);
  xet.addTexChange(0.0, 'Walk_00');
  xet.addTexChange(0.5, 'Walk_01');
  assert.equal(xet.getAniTexture(0.1), 'Walk_00');
  assert.equal(xet.getAniTexture(0.6), 'Walk_01');
  assert.equal(xet.getAniTexture(-1), null); // 事件前
  const a = new SkinAnim();
  a.resetAnimSet([walkSet()]);
  a.setAnimXET([xet]);
  // ChangeAnim 查側車 → 混合時長用 max(0.2, 1/20)=0.2
  a.changeAnim('Walk', true, 0);
  assert.equal(a.transitionTotal, 0.2);
  a.play(XAP.XAP_LOOP);
  a.onFrameMove(0.6);
  assert.equal(a.getAniTexture(), 'Walk_01');
});

test('姿勢求值：單軌插值 + 雙軌交叉淡入（§8）', () => {
  const a = new SkinAnim();
  a.resetAnimSet([idleSet(), walkSet()]);
  a.changeAnim('Idle', false, 0);
  a.play(XAP.XAP_LOOP);
  a.onFrameMove(0.25);
  let pose = a.evaluatePose();
  assert.ok(Math.abs(pose.get('root')!.t[1] - 1) < 1e-6); // idle 中點
  // 切 Walk 混合中：權重 w=0 → 舊姿勢；w→1 → 新姿勢
  a.changeAnim('Walk', true, 0);
  a.onFrameMove(0.05); // transT=0.1 → w=0.5
  pose = a.evaluatePose();
  const r = pose.get('root')!;
  // 舊軌 KeyTrackSpeed(0) 凍結在 0.25 → idle y=1.0；新 walk@0.05 → x=0.5；w=0.5 各半
  assert.ok(Math.abs(r.t[1] - 1.0 * 0.5) < 0.06, `y=${r.t[1]}`);
  assert.ok(Math.abs(r.t[0] - 0.5 * 0.5) < 0.06, `x=${r.t[0]}`);
});

test('狀態→動畫綁定流程（§2 :13411-13447）', () => {
  const a = new SkinAnim();
  a.resetAnimSet([idleSet(), walkSet()]);
  // 預設：TRANSITION true → 混合 + Play ONE_WAIT
  assert.ok(bindStateAnim(a, { animName: 'Idle' }));
  assert.equal(a.state, XAS.XAS_PLAYING);
  assert.equal(a.playType, XAP.XAP_ONE_WAIT);
  // TRANSITION false → 硬切
  assert.ok(bindStateAnim(a, { animName: 'Walk', transition: false }));
  assert.equal(a.transitionTotal, 0.00001);
  // directChange → 硬切（即使 binding 預設混合）
  assert.ok(bindStateAnim(a, { animName: 'Idle' }, { directChange: true }));
  assert.equal(a.transitionTotal, 0.00001);
  // animSpeed 進速度鏈
  assert.ok(bindStateAnim(a, { animName: 'Walk', animSpeed: 1.5 }));
  assert.equal(a.playSpeed, 1.5);
  // 綁定失敗（壞名）→ 不 Play（state 維持上一個）
  const before = a.state;
  assert.equal(bindStateAnim(a, { animName: 'Bad' }), false);
  assert.equal(a.state, before);
});
