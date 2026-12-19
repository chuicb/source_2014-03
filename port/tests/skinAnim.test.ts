import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import {
  XAP,
  XAS,
  SkinAnim,
  makeAnimSet,
  makeAnimSetFromKac,
  evalJoint,
  computeTransitionTime,
  AniData,
  bindStateAnim,
  type AnimSet,
  type JointKey,
} from '../src/render/skinAnim.js';
import { poseToLocals, evaluateWorld, buildParents, computePalette, transformPos, matFromTRS } from '../src/anim/animEval.js';
import { parseKsm, EACType, D3DXPLAY, type KacAnimationSet, type KsmFrame } from '../src/anim/ksm.js';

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

// ---------------------------------------------------------------------------
// JointKey.scale（KAC scales 通道）與 makeAnimSetFromKac（§7 真檔接線）
// ---------------------------------------------------------------------------

test('evalJoint：s 欄線性插值；缺 s = [1,1,1]', () => {
  const id: [number, number, number, number] = [0, 0, 0, 1];
  const keys: JointKey[] = [
    { time: 0, t: [0, 0, 0], q: id, s: [1, 1, 1] },
    { time: 1, t: [0, 0, 0], q: id, s: [3, 5, 7] },
  ];
  const mid = evalJoint(keys, 0.5);
  assert.deepEqual(mid.s, [2, 3, 4]);
  const noS: JointKey[] = [
    { time: 0, t: [0, 0, 0], q: id },
    { time: 1, t: [0, 0, 0], q: id },
  ];
  assert.deepEqual(evalJoint(noS, 0.5).s, [1, 1, 1]);
});

test('evaluatePose：雙軌過渡混合 s 欄', () => {
  const id: [number, number, number, number] = [0, 0, 0, 1];
  const a = makeAnimSet('A', 1.0, new Map([['root', [
    { time: 0, t: [0, 0, 0], q: id, s: [1, 1, 1] },
    { time: 1, t: [0, 0, 0], q: id, s: [1, 1, 1] },
  ]]]));
  const b = makeAnimSet('B', 1.0, new Map([['root', [
    { time: 0, t: [0, 0, 0], q: id, s: [5, 5, 5] },
    { time: 1, t: [0, 0, 0], q: id, s: [5, 5, 5] },
  ]]]));
  const sa = new SkinAnim();
  sa.resetAnimSet([a, b]);
  sa.changeAnim('A', false, 0);
  sa.play(XAP.XAP_LOOP);
  sa.changeAnim('B', true, 0); // A→B 混合（transT = maxTime/10 = 0.1s）
  sa.onFrameMove(0.095); // w ≈ 0.95 → s ≈ lerp(1, 5, 0.95) = 4.8
  const root = sa.evaluatePose().get('root');
  assert.ok(root, 'root 存在');
  const s0 = root.s ?? [1, 1, 1];
  assert.ok(s0[0] > 4 && s0[0] < 5.5, `過渡中 s≈5（實得 ${s0[0]}）`);
});

function mkFrame(name: string, matrix: Float32Array): KsmFrame {
  return { index: 0, name, matrix, boundRadius: 0, offMesh: 0, sibling: -1, firstChild: -1 };
}

test('makeAnimSetFromKac：ticks→秒、三通道聯集、無軌 frame 靜態分解', () => {
  const id = matFromTRS([1, 1, 1], [0, 0, 0], [0, 0, 0, 1]);
  const frames = [mkFrame('root', id), mkFrame('child', matFromTRS([1, 1, 1], [0, 4, 0], [0, 0, 0, 1]))];
  const set: KacAnimationSet = {
    name: 'Test',
    type: EACType.EAC_KEYFRAMED,
    ticksPerSecond: 4800,
    playback: D3DXPLAY.LOOP,
    animations: [{
      frameIndex: 0,
      numKeys: 2,
      scales: [],
      translations: [
        { time: 0, value: [0, 0, 0] },
        { time: 4800, value: [0, 5, 0] },
      ],
      rotations: [
        { time: 0, value: [0, 0, 0, 1] },
        { time: 2400, value: [0, 0.70710678, 0, 0.70710678] },
      ],
    }],
    compressed: null,
  };
  const anim = makeAnimSetFromKac(set, frames);
  assert.equal(anim.name, 'Test');
  assert.ok(Math.abs(anim.maxTime - 1.0) < 1e-9, `maxTime=4800/4800=1s（實得 ${anim.maxTime}）`);
  assert.equal(anim.joints.size, 2, '全 frame 入 joints');
  const root = anim.joints.get('root')!;
  // 時間聯集 {0,2400,4800} → {0,0.5,1}s
  assert.deepEqual(root.map((k) => k.time), [0, 0.5, 1]);
  assert.deepEqual(root[2].t, [0, 5, 0]); // translations 線性末端
  assert.deepEqual(root[1].s, [1, 1, 1]); // scales 缺 → fallback
  const child = anim.joints.get('child')!;
  assert.equal(child.length, 1);
  assert.deepEqual(child[0].t, [0, 4, 0]); // 靜態分解 t
  assert.deepEqual(child[0].s, [1, 1, 1]);
});

// ---------------------------------------------------------------------------
// 真實檔 Motion_Elsword.x（data033；缺席 skip）
// ---------------------------------------------------------------------------

const REAL_ELSWORD = 'public/motion/Motion_Elsword.x';

test('真實檔 Elsword：KAC → AnimSet → poseToLocals → palette 會動（蒙皮矩陣接通）', (t) => {
  if (!existsSync(REAL_ELSWORD)) {
    t.skip('asset 未解壓（data033.kom → port/public/motion/）');
    return;
  }
  const ksm = parseKsm(new Uint8Array(readFileSync(REAL_ELSWORD)));
  const ac = ksm.ac;
  assert.ok(ac && ac.sets.length > 0);
  for (const name of ['Wait_W0', 'Walk', 'ComboZ1']) {
    const found: KacAnimationSet | undefined = ac.sets.find((s) => s.name === name);
    assert.ok(found, `set ${name} 存在`);
    const anim = makeAnimSetFromKac(found, ksm.frames);
    assert.equal(anim.joints.size, ksm.frames.length, `${name}: 全 ${ksm.frames.length} frame`);
    assert.ok(anim.maxTime > 0.05 && anim.maxTime < 10, `${name}: maxTime=${anim.maxTime}s`);
    for (const keys of anim.joints.values()) {
      for (let i = 1; i < keys.length; i++) {
        assert.ok(keys[i].time >= keys[i - 1].time, `${name}: 鍵線遞增`);
      }
      assert.ok(keys[keys.length - 1].time <= anim.maxTime + 1e-6, `${name}: 時間 ≤ maxTime`);
    }
  }
  // Walk 中段姿勢 → locals → world → palette：與 bind pose 明顯不同（矩陣真的動了）
  const walk = makeAnimSetFromKac(ac.sets.find((s) => s.name === 'Walk')!, ksm.frames);
  const pose = new Map<string, JointKey>();
  for (const [n, keys] of walk.joints) pose.set(n, evalJoint(keys, walk.maxTime * 0.25));
  const locals = poseToLocals(pose, ksm.frames);
  const rest = ksm.frames.map((f) => Float32Array.from(f.matrix));
  const parents = buildParents(ksm.frames);
  const worldA = evaluateWorld(locals, parents);
  const worldB = evaluateWorld(rest, parents);
  let moved = 0;
  for (let i = 0; i < worldA.length; i++) {
    const pa = transformPos(worldA[i], 0, 0, 0);
    const pb = transformPos(worldB[i], 0, 0, 0);
    if (Math.hypot(pa[0] - pb[0], pa[1] - pb[1], pa[2] - pb[2]) > 1e-2) moved++;
  }
  assert.ok(moved > 5, `Walk 中段 >5 個 bone 偏離 rest（實得 ${moved}）`);
  // 蒙皮頂點 bbox 合理（不出現在原點尖刺以外的 NaN/爆量）
  const mesh = ksm.meshes.find((m) => m.bones.length > 0)!;
  const palette = computePalette(mesh, worldA);
  const sk = mesh.bones.length > 0 ? (() => {
    // skinMesh 由 animEval 匯入會造成重複 —— 此處只驗 palette 變換有限
    let maxR = 0;
    for (const p of palette) {
      const q = transformPos(p, 100, 100, 100);
      maxR = Math.max(maxR, Math.hypot(q[0], q[1], q[2]));
    }
    return maxR;
  })() : 0;
  assert.ok(Number.isFinite(sk) && sk < 10000, `palette 變換有限（${sk}）`);
  void matFromTRS;
});
