import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LineMap } from '../src/game/linemap.js';
import { Player, emptyPlayerInput, ST_ATTACK_Z1, ST_ATTACK_Z2 } from '../src/game/player.js';
import { USI } from '../src/game/stateMachine.js';

function makePlayer(): { p: Player; map: LineMap } {
  const map = new LineMap();
  map.addLine({ startPos: [-400, 0, 0], endPos: [400, 0, 0], lineGroupID: 1 });
  map.addLine({ startPos: [-400, 0, 200], endPos: [400, 0, 200], lineGroupID: 1 });
  const p = new Player(map);
  return { p, map };
}

const step = (p: Player, input = emptyPlayerInput(), n = 1): void => {
  for (let i = 0; i < n; i++) p.update(1 / 60, input);
};

test('走路：狀態 WALK + 500/s 前進；鬆鍵衰減回 WAIT', () => {
  const { p } = makePlayer();
  const x0 = p.pos.x;
  const inp = { ...emptyPlayerInput(), pureRight: true };
  step(p, inp, 6); // 0.1s
  assert.equal(p.state, USI.USI_WALK);
  assert.ok(p.pos.x > x0);
  // ~500×0.1 = 50（首幀含狀態切換，夾制寬鬆）
  assert.ok(Math.abs(p.pos.x - x0 - 50) < 15, `dx=${p.pos.x - x0}`);
  // 鬆鍵 → 衰減 → WAIT
  step(p, emptyPlayerInput(), 30);
  assert.equal(p.state, USI.USI_WAIT);
  assert.equal(p.physic.nowSpeed.x, 0);
});

test('跳躍：JUMP_UP vy=1500 → 下降 JUMP_DOWN → 落地吸附', () => {
  const { p } = makePlayer();
  step(p, { ...emptyPlayerInput(), oneJump: true });
  assert.equal(p.state, USI.USI_JUMP_UP);
  // 同幀重力已套用：1500 − 4000/60
  assert.ok(Math.abs(p.physic.nowSpeed.y - (1500 - 4000 / 60)) < 1e-9);
  assert.ok(!p.bLandConnect);
  // 推進到下降
  step(p, emptyPlayerInput(), 40); // ~0.67s：vy 已過頂點
  assert.ok(p.state === USI.USI_JUMP_DOWN || p.state === USI.USI_JUMP_LANDING || p.state === USI.USI_WAIT);
  // 繼續直到落地
  step(p, emptyPlayerInput(), 120);
  assert.ok(p.bLandConnect || p.bFootOnLine);
  assert.equal(p.physic.nowSpeed.y, 0);
  assert.ok(Math.abs(p.pos.y) < 1e-6, `y=${p.pos.y}`);
  assert.equal(p.state, USI.USI_WAIT);
});

test('衝刺：純方向雙幀才成立（physics/02 §3）', () => {
  const { p } = makePlayer();
  const first = { ...emptyPlayerInput(), pureRight: true, pureBeforeRight: false };
  step(p, first);
  // 首幀前幀未按 → 不是 dash（走 walk）
  assert.equal(p.state, USI.USI_WALK);
  const second = { ...emptyPlayerInput(), pureRight: true, pureBeforeRight: true };
  step(p, second);
  assert.equal(p.state, USI.USI_DASH);
  assert.ok(Math.abs(p.physic.nowSpeed.x - 740) < 1e-9);
});

test('連段：A 起手 → 緩衝/直接段 Z1→Z2 → 動畫盡回 WAIT（physics/07 §2.3）', () => {
  const { p } = makePlayer();
  // 起手
  step(p, { ...emptyPlayerInput(), oneAttack: true });
  assert.equal(p.state, ST_ATTACK_Z1);
  assert.equal(p.comboHits, 0);
  // 推進到 0.15s（≤0.27 緩衝窗）按 A → 立 flag
  step(p, emptyPlayerInput(), 8); // ~0.133s
  step(p, { ...emptyPlayerInput(), oneAttack: true });
  assert.equal(p.bufferFlag, true);
  assert.equal(p.state, ST_ATTACK_Z1);
  // 緩衝釋放：flag && t>0.27 → Z2
  step(p, emptyPlayerInput(), 10); // ~0.3s
  assert.equal(p.state, ST_ATTACK_Z2);
  assert.equal(p.comboHits, 1);
  // 收尾：Z2 動畫 animTime > 0.45 → WAIT（~27 幀以上）
  step(p, emptyPlayerInput(), 40);
  assert.equal(p.state, USI.USI_WAIT);
  assert.equal(p.bufferFlag, false);
});

test('整合：走→跳→落回地面，狀態/位置/線索一致', () => {
  const { p } = makePlayer();
  step(p, { ...emptyPlayerInput(), pureRight: true }, 30); // 走 0.5s
  const xWalk = p.pos.x;
  step(p, { ...emptyPlayerInput(), oneJump: true }); // 跳
  assert.equal(p.state, USI.USI_JUMP_UP);
  step(p, emptyPlayerInput(), 150); // 落地
  assert.ok(p.pos.x > xWalk); // 跳躍中仍有慣性位移
  assert.ok(Math.abs(p.pos.y) < 1e-6);
  assert.equal(p.lineIndex, 0);
  assert.equal(p.state, USI.USI_WAIT);
  // 腳踏線：|dy|<1 && vy≤0
  assert.ok(p.bFootOnLine);
});
