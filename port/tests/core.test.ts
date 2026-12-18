import test from 'node:test';
import assert from 'node:assert/strict';
import { FixedTimestepLoop } from '../src/core/loop.js';
import { TrackingCamera, lookAtLH } from '../src/core/camera.js';
import { LINE_TYPE, LineMap } from '../src/game/linemap.js';
import { followTargetPath, MOVESTATE } from '../src/game/pathfinder.js';

test('FixedTimestepLoop 固定步長 + frameCount（physics/01 Future/Now 順序）', () => {
  const order: string[] = [];
  const loop = new FixedTimestepLoop({
    future: () => order.push('F'),
    now: () => order.push('N'),
    post: () => order.push('P'),
  });
  const r = loop.tick(1 / 60);
  assert.equal(r.steps, 1);
  assert.equal(loop.frameCount, 1);
  assert.deepEqual(order, ['F', 'N', 'P']); // Future → Now → post 不可倒置
  const r2 = loop.tick(1 / 60 * 2.5);
  assert.equal(r2.steps, 2); // 尾數留給 alpha
  assert.ok(r2.alpha > 0 && r2.alpha < 1);
  const r3 = loop.tick(10); // 標籤頁喚醒暴衝夾制
  assert.equal(r3.steps, 5); // maxSubSteps
});

test('TrackingCamera setTracking(0) 瞬移；Time>0 均速收斂（KTDGCamera.cpp:268）', () => {
  const cam = new TrackingCamera([0, 0, 0], [0, 0, 0]);
  cam.setTracking([100, 0, 0], [10, 0, 0], 0); // snap
  assert.deepEqual(cam.eye, [100, 0, 0]);
  assert.deepEqual(cam.lookAt, [10, 0, 0]);

  // snap 後 eye=[100,0,0]；2s 追回原點 → 速度 -50/s
  cam.setTracking([0, 0, 0], [0, 0, 0], 2, 2);
  cam.update(0.5);
  assert.ok(Math.abs(cam.eye[0] - 75) < 1e-9, `eye=${cam.eye[0]}`); // 100 - 50×0.5
  cam.update(1.5);
  assert.ok(Math.abs(cam.eye[0]) < 1e-9); // 2s 到位
  assert.equal(cam.isTracking, false);
});

test('lookAtLH 產出 column-major 4×4（D3DXMatrixLookAtLH 直譯）', () => {
  const m = lookAtLH([0, 0, -10], [0, 0, 0]);
  assert.equal(m.length, 16);
  // eye 在 -z，看向 +z：zaxis = [0,0,1]，translation -dot(z,eye)=10
  assert.equal(m[14], 10);
});

test('LineMap 線組查詢 + landPosition 下方落點（KTDGLineMap.h:1304/1038）', () => {
  const map = new LineMap();
  map.addLine({ startPos: [-100, 0, 0], endPos: [100, 0, 0], lineGroupID: 7 });
  map.addLine({ startPos: [-100, 200, 100], endPos: [100, 200, 100], lineGroupID: 9 });
  assert.equal(map.lineGroupIncludes(0), 7);
  assert.equal(map.lineGroupIncludes(1), 9);
  assert.equal(map.lineGroupIncludes(99), -1);

  const land = map.landPosition([0, 500, 10]); // 高處探測 → 落第0 條
  assert.ok(land);
  assert.equal(land!.lineIndex, 0);
  assert.ok(Math.abs(land!.pos[1]) < 1e-6);
  // 只落 y ≤ pos：探測點低於上方線 → 不落 line1；水平超出半徑 → 不落 line0
  assert.equal(map.landPosition([0, 150, 100]), null);
  // 探測點高於上方線且水平重疊 → 落 line1
  const land3 = map.landPosition([0, 300, 100]);
  assert.ok(land3 && land3.lineIndex === 1);
});

test('followTargetPath 同線組：arrive / 方向（cpp:143-161）', () => {
  const map = new LineMap();
  map.addLine({ startPos: [-400, 0, 0], endPos: [400, 0, 0], lineGroupID: 1 });
  const base = {
    currPos: [0, 0, 0] as const,
    currLineIndex: 0,
    lines: map,
    destGap: 50,
    moveGap: 30,
    stayOnCurrLineGroup: true,
    destLineIndex: 0,
  };
  // 到達
  let r = followTargetPath({ ...base, dest: [10, 0, 0] });
  assert.equal(r.state, MOVESTATE.MS_WAIT);
  // dirVector = +x；dest 在 +x 側 → MS_RIGHT；-x 側 → MS_LEFT
  r = followTargetPath({ ...base, dest: [300, 0, 0] });
  assert.equal(r.state, MOVESTATE.MS_RIGHT);
  r = followTargetPath({ ...base, dest: [-300, 0, 0] });
  assert.equal(r.state, MOVESTATE.MS_LEFT);
  assert.equal(r.sameLineGroup, true);
});

test('followTargetPath 異線組上跳 → MS_JUMP；stayOn 時不跨組', () => {
  const map = new LineMap();
  map.addLine({ startPos: [-400, 0, 0], endPos: [400, 0, 0], lineGroupID: 1 });
  // 垂直重疊的高台（原版探測 = curr 原地上跳 GetLandPosition，cpp:170-174）
  map.addLine({ startPos: [-100, 200, -30], endPos: [300, 200, 30], lineGroupID: 2 });
  const q = {
    currPos: [0, 0, 0] as const,
    currLineIndex: 0,
    dest: [100, 200, 0] as const,
    destLineIndex: 1,
    lines: map,
    destGap: 50,
    moveGap: 30,
    stayOnCurrLineGroup: false,
  };
  const r = followTargetPath(q);
  assert.equal(r.state, MOVESTATE.MS_JUMP);
  assert.equal(r.sameLineGroup, false);

  // stayOnCurrLineGroup=true → 不跨組（走線端/fallback，不回 MS_JUMP 到異組）
  const r2 = followTargetPath({ ...q, stayOnCurrLineGroup: true });
  assert.notEqual(r2.state, MOVESTATE.MS_JUMP);
});

test('followTargetPath 孤線線端 → 決定性 fallback（rand 注入）', () => {
  const map = new LineMap();
  map.addLine({ startPos: [-100, 0, 0], endPos: [100, 0, 0], lineGroupID: 1 }); // next/before 皆 -1
  map.addLine({ startPos: [280, 0, 0], endPos: [400, 0, 0], lineGroupID: 2 }); // dest 在異組（跳過同組方向分支）
  const q = {
    currPos: [95, 0, 0] as const,
    currLineIndex: 0,
    dest: [300, 0, 0] as const,
    destLineIndex: 1,
    lines: map,
    destGap: 10,
    moveGap: 5,
    stayOnCurrLineGroup: true,
    lineEndDetectRange: 45,
  };
  const rA = followTargetPath(q, () => 0.1); // <0.5 → FORCE
  const rB = followTargetPath(q, () => 0.9); // ≥0.5 → WAIT
  assert.ok(
    rA.state === MOVESTATE.MS_FORCE_RIGHT || rA.state === MOVESTATE.MS_FORCE_LEFT,
  );
  assert.equal(rB.state, MOVESTATE.MS_WAIT);
});
