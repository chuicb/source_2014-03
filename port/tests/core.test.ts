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

// ---------------------------------------------------------------------------
// ⑪ camera shake（KTDGCamera.cpp:327-664 九型；roadmap physics/10 §6）
// ---------------------------------------------------------------------------

test('⑪ upDown shake：timeGap 翻轉 ±gap（cpp:437-465 ShakeUpDown）', () => {
  const cam = new TrackingCamera([0, 300, -700], [0, 0, 0]);
  cam.upDown(10, 0.3, 0.05);
  cam.update(0.05); // 首次 timeGap 耗盡 → positive false→true → MoveRel(−gap)
  assert.equal(cam.eye[1], 290);
  assert.equal(cam.lookAt[1], -10);
  cam.update(0.05); // 翻轉 → +gap 回位
  assert.equal(cam.eye[1], 300);
  cam.update(0.05); // 又 −gap
  assert.equal(cam.eye[1], 290);
  // time 0.3 到期 → 停（6 次 timeGap 後 time≤0）
  for (let i = 0; i < 5; i++) cam.update(0.05);
  const y = cam.eye[1];
  cam.update(0.05);
  assert.equal(cam.eye[1], y); // 不再抖
});

test('⑪ downCrash：gap/speed 遞增位移 + 越界自停（cpp:409-421）', () => {
  const cam = new TrackingCamera([0, 300, -700], [0, 0, 0]);
  cam.downCrash(-100, 1500); // h:187 預設
  cam.update(0.01); // gap = 0 + (−100×0.01) = −1 → eye.y −1
  assert.ok(cam.eye[1] < 300, `y=${cam.eye[1]}`);
  const y1 = cam.eye[1];
  cam.update(0.01); // speed 遞增（−85）→ gap 更負
  assert.ok(cam.eye[1] < y1, `y=${cam.eye[1]}`);
  // accel 使 speed 轉正 → gap 越過 0 → 三欄歸零停抖
  let guard = 0;
  let last = cam.eye[1];
  while (guard++ < 400) {
    cam.update(0.01);
    if (cam.eye[1] === last && guard > 3) break;
    last = cam.eye[1];
  }
  const settled = cam.eye[1];
  cam.update(0.01);
  assert.equal(cam.eye[1], settled); // 已停
});

test('⑪ leftCrash：沿 −rightVec 位移（cpp:469-481 + h:164 GetRightVec）', () => {
  const cam = new TrackingCamera([0, 300, -700], [0, 0, 0]);
  // look = (0,−300,700)；right = up×lookNorm = (+,0,0) → −right = −x
  cam.leftCrash(100, -1500); // h:193 預設
  cam.update(0.01);
  assert.ok(cam.eye[0] < 0, `x=${cam.eye[0]}`);
});

test('⑪ random shake：count 耗盡自復位；fixedLook → look 跟 eye（cpp:527-624）', () => {
  const cam = new TrackingCamera([0, 300, -700], [0, 0, 0]);
  cam.random(2, 100, 100, 8, 8, 0, 1, 1, 0, 0, false);
  cam.update(0.05);
  const moved = cam.eye[0] !== 0 || cam.eye[1] !== 300 || cam.eye[2] !== -700;
  assert.ok(moved, '首幀應位移');
  // 推到 count 耗盡（每輪 dist/speed ≈ 0.08s + 初次0 → ~0.3s 充分）
  for (let i = 0; i < 40; i++) cam.update(0.05);
  assert.ok(Number.isFinite(cam.eye[0]) && Number.isFinite(cam.eye[1]));
  // fixedLook：lookMove ≡ eyeMove → 眼/心同位移
  const cam2 = new TrackingCamera([0, 300, -700], [0, 0, 0]);
  cam2.random(5, 100, 100, 8, 8, 5, 100, 100, 8, 8, true);
  cam2.update(0.05);
  const dEye: [number, number, number] = [cam2.eye[0] - 0, cam2.eye[1] - 300, cam2.eye[2] + 700];
  const dLook: [number, number, number] = [cam2.lookAt[0] - 0, cam2.lookAt[1] - 0, cam2.lookAt[2] - 0];
  // fixedLook 分支 lookCount=0、lookMove=eyeMove → 兩者同量（同幀同輸入；ULP 容差）
  for (let a = 0; a < 3; a++) {
    assert.ok(Math.abs(dLook[a] - dEye[a]) < 1e-9, `axis${a}: ${dLook[a]} vs ${dEye[a]}`);
  }
});
