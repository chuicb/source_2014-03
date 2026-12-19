import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { LineMap } from '../src/game/linemap.js';
import { Player, emptyPlayerInput, ST_ATTACK_Z1, ST_ATTACK_Z2 } from '../src/game/player.js';
import { USI, USI_END } from '../src/game/stateMachine.js';
import { parseLuaTables } from '../src/data/luaTable.js';
import { Dummy } from '../src/game/dummy.js';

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

test('combat 整合：攻擊窗命中 → 扣血；HitGap 冷卻；窗外/落空不傷', () => {
  const { p } = makePlayer();
  const dummy = new Dummy(2, { x: p.pos.x + 100, y: 0, z: 0 }, 1000);
  const roll = () => 0.99; // 不爆擊（rate 0.1）

  // 起手
  step(p, { ...emptyPlayerInput(), oneAttack: true });
  assert.equal(p.state, ST_ATTACK_Z1);
  // 窗前（animTime < 0.1）→ 不傷
  assert.equal(p.tryHit(dummy), null);
  // 進入窗（ESSI_COMBO_Z1.ATTACK_TIME0 = (0.1, 0.2) 嚴格開區間）→ 命中
  step(p, emptyPlayerInput(), 8); // ~0.133s
  const dmg = p.tryHit(dummy);
  assert.ok(dmg !== null && dmg > 0, `dmg=${dmg}`);
  assert.ok(dummy.hp < 1000);
  assert.equal(dummy.hitCount, 1);
  // 同幀再打 → HitGap 冷卻（0.35s）擋下
  assert.equal(p.tryHit(dummy), null);
  // 冷卻過後（tick）→ 可再命中
  p.hitGap.tick(0.4);
  const dmg2 = p.tryHit(dummy);
  assert.ok(dmg2 !== null && dmg2 > 0);
  assert.equal(dummy.hitCount, 2);

  // 落空：dummy 搬走 → null
  dummy.pos.x = 5000;
  dummy.boxes.hurtBoxes[0].center.x = 5000;
  p.hitGap.tick(0.4);
  assert.equal(p.tryHit(dummy), null);
});

test('combat：窗外（收尾後）不再造成傷害', () => {
  const { p } = makePlayer();
  const dummy = new Dummy(2, { x: p.pos.x + 100, y: 0, z: 0 }, 1000);
  step(p, { ...emptyPlayerInput(), oneAttack: true });
  step(p, emptyPlayerInput(), 30); // ~0.5s > 0.2 窗外（Z1 真窗上界）
  assert.equal(p.tryHit(dummy), null);
  assert.equal(dummy.hp, 1000);
});

test('真狀態 id：ST_ATTACK_Z1/Z2 = ESSI_COMBO_Z1/Z2 = USI_END+11/+12（X2GUElsword_SwordMan.h:8-24）', () => {
  assert.equal(ST_ATTACK_Z1, USI_END + 11);
  assert.equal(ST_ATTACK_Z2, USI_END + 12);
  assert.equal(ST_ATTACK_Z1, 99); // USI_END=88（6+1+81）
  assert.equal(ST_ATTACK_Z2, 100);
  assert.ok(ST_ATTACK_Z1 > USI_END); // 與 USI 空間不重疊
});

test('真攻擊窗引用：Elsword_SwordMan.lua ESSI_COMBO_Z1/Z2.ATTACK_TIME0（缺席 skip）', (t) => {
  const luaPath = 'public/data/Elsword_SwordMan.lua';
  if (!existsSync(luaPath)) {
    t.skip('asset 未解壓（public/data/）');
    return;
  }
  const tbl = parseLuaTables(readFileSync(luaPath, 'utf8'));
  const readAt = (name: string): [number, number] => {
    const entry = tbl[name];
    assert.ok(entry && typeof entry === 'object', `${name} 存在`);
    const at = (entry as { ATTACK_TIME0?: unknown }).ATTACK_TIME0;
    assert.ok(at && typeof at === 'object', `${name}.ATTACK_TIME0 存在`);
    const arr = at as Record<string, unknown>;
    const s = arr['1'];
    const e = arr['2'];
    assert.ok(typeof s === 'number' && typeof e === 'number', '1-based 陣列');
    return [s, e];
  };
  assert.deepEqual(readAt('ESSI_COMBO_Z1'), [0.1, 0.2]); // lua:3715
  assert.deepEqual(readAt('ESSI_COMBO_Z2'), [0.2, 0.24]); // lua:3752
});

test('動畫綁定：狀態切換 → SkinAnim 播放對應 set（rendering/02 §2）', () => {
  const { p } = makePlayer();
  // 初始 WAIT → Idle LOOP
  assert.equal(p.anim.track.set!.name, 'Idle');
  assert.equal(p.anim.playType, 0 /* XAP_LOOP */);
  // 走 → Walk
  step(p, { ...emptyPlayerInput(), pureRight: true }, 3);
  assert.equal(p.anim.track.set!.name, 'Walk');
  assert.ok(p.anim.state === 1 /* PLAYING */);
  // 跳 → Jump ONE_WAIT
  step(p, { ...emptyPlayerInput(), oneJump: true });
  assert.equal(p.anim.track.set!.name, 'Jump');
  // 攻擊 → Attack ONE_WAIT（ESSI_COMBO_Z1/Z2 真值：XAP_ONE_WAIT + 硬切）
  step(p, emptyPlayerInput(), 60); // 落地回 WAIT
  step(p, { ...emptyPlayerInput(), oneAttack: true });
  assert.equal(p.anim.track.set!.name, 'Attack');
  assert.equal(p.anim.playType, 2 /* XAP_ONE_WAIT */);
  // root 有輸出（動畫在動）—— Attack 硬切（TRANSITION=FALSE）後 keys 的
  // X 向位移推進（demo Attack keys 位移在 X；不再經 Idle 混合的 Y 擺動）
  const r0 = p.anim.evaluatePose().get('root');
  assert.ok(r0);
  step(p, emptyPlayerInput(), 5);
  const r1 = p.anim.evaluatePose().get('root');
  assert.ok(r1);
  assert.notDeepEqual(r1.t, r0.t, 'root 位移隨時間變化');
});
