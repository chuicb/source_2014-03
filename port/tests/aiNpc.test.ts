/**
 * aiNpc —— CX2GUNPCAI 主 AI producer 端（physics/10 §3）
 *
 * - loadAIDataFromLua：clamp/預設/ESCAPE補0/TP 哨兵（真檔 ANU.lua INIT_AI）
 * - pickByPriority：switch 1:1（含原碼 LOW_HP/FAR 比較符 quirk）
 * - targeting：interval/success/preserve/lost/escape 條件
 * - moving：pathFn 注入 → switch 發訊、DIR_CHANGE gate、walk/dash 切換
 * - 端到端：NpcAI → AiChannels → runEventProcess（physics/04 §6.4 消費面）
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import {
  TP,
  loadAIDataFromLua,
  pickByPriority,
  targeting,
  targetingState,
  moving,
  movingState,
  NpcAI,
  type AiSelf,
  type TargetCandidate,
  type MovingEnv,
} from '../src/ai/npc.js';
import {
  SCT,
  aiChannels,
  runEventProcess,
  type EventProcessRule,
} from '../src/game/stateMachine.js';
import { LineMap } from '../src/game/linemap.js';
import { MOVESTATE, type PathQuery, type PathResult } from '../src/game/pathfinder.js';
import { parseLuaTables, type LuaTable } from '../src/data/luaTable.js';

const REAL_ANU = 'public/data/ANU.lua';

function makeLines(): LineMap {
  const m = new LineMap();
  m.addLine({ startPos: [-400, 0, 0], endPos: [400, 0, 0], lineGroupID: 1 });
  return m;
}

const SELF = (over: Partial<AiSelf> = {}): AiSelf => ({
  pos: [0, 0, 0],
  lineIndex: 0,
  footOnLine: true,
  isRight: true,
  hpRatio: 100,
  ...over,
});

const CAND = (uid: number, x: number, hp = 100, level = 1): TargetCandidate => ({
  uid,
  pos: [x, 0, 0],
  hp,
  level,
});

// ---------------------------------------------------------------------------
// loadAIDataFromLua
// ---------------------------------------------------------------------------

test('loadAIDataFromLua：clamp 8000/9000/10000 + 預設 + ESCAPE 補 0', () => {
  const ai = loadAIDataFromLua(parseLuaTables(`
    INIT_AI = {
      TARGET = {
        TARGET_NEAR_RANGE = 9000, TARGET_RANGE = 9500, TARGET_LOST_RANGE = 12000,
        TARGET_PRIORITY = TARGET_PRIORITY.TP_NEAR_FIRST, TARGET_INTERVAL = 2,
        TARGET_SUCCESS_RATE = 80
      },
      CHASE_MOVE = { DEST_GAP = 500, MOVE_GAP = 600 },
      ESCAPE_CONDITION = { RATE = 50 }
    }
  `).INIT_AI as LuaTable);
  assert.equal(ai.target.nearRange, 8000); // clamp
  assert.equal(ai.target.range, 9000);
  assert.equal(ai.target.lostRange, 10000);
  assert.equal(ai.target.priority, TP.NEAR_FIRST); // 哨兵字串解析
  assert.equal(ai.target.heightLimit, 100); // lua 預設
  assert.equal(ai.chase.lineEndDetectRange, 45); // LINE_RADIUS×1.5
  assert.equal(ai.chase.onlyThisLineGroup, false);
  // ESCAPE 補 0（rate=50 非 0 → myHP 0→100、range 0→10000）
  assert.equal(ai.escapeCondition.escapeRate, 50);
  assert.equal(ai.escapeCondition.myHP, 100);
  assert.equal(ai.escapeCondition.escapeRange, 10000);
  // 無 ESCAPE_CONDITION 表 → 全 0（escape 不觸發）
  const ai2 = loadAIDataFromLua(parseLuaTables('INIT_AI = {}').INIT_AI as LuaTable);
  assert.equal(ai2.escapeCondition.escapeRate, 0);
  assert.equal(ai2.target.priority, TP.RANDOM); // 預設
});

test('真檔 ANU.lua INIT_AI：doc §3.1 鍵值逐一', (t) => {
  if (!existsSync(REAL_ANU)) {
    t.skip('asset 未產出（kl_decompile → port/public/data/）');
    return;
  }
  const tbl = parseLuaTables(readFileSync(REAL_ANU, 'utf8'));
  const ai = loadAIDataFromLua(tbl.INIT_AI as LuaTable);
  // TARGET（doc §3.1 範例值）
  assert.equal(ai.target.priority, TP.LOW_HP_FIRST); // TARGET_PRIORITY.TP_LOW_HP_FIRST
  assert.equal(ai.target.nearRange, 800);
  assert.equal(ai.target.lostRange, 1100);
  assert.equal(ai.target.range, 1000);
  assert.equal(ai.target.targetInterval, 3);
  assert.equal(ai.target.successRate, 100);
  assert.equal(ai.target.preserveLastTargetRate, 100);
  assert.equal(ai.target.attackTargetRate, 100);
  // CHASE_MOVE
  assert.equal(ai.chase.destGap, 500);
  assert.equal(ai.chase.moveGap, 600);
  assert.equal(ai.chase.moveSplitRange, 600);
  assert.equal(ai.chase.dirChangeInterval, 0.7);
  assert.equal(ai.chase.walkInterval, 3);
  assert.equal(ai.chase.nearWalkRate, 50);
  assert.equal(ai.chase.farWalkRate, 50);
  assert.equal(ai.chase.jumpInterval, 5);
  assert.equal(ai.chase.onlyThisLineGroup, false); // 表內未設
  // PATROL_MOVE
  assert.equal(ai.patrol.patrolBeginRate, 10);
  assert.equal(ai.patrol.patrolRange, 200);
  assert.equal(ai.patrol.patrolCoolingTime, 10);
  assert.equal(ai.patrol.onlyThisLineGroup, true); // TRUE
  // ESCAPE_MOVE（無 ESCAPE_CONDITION 表）
  assert.equal(ai.escape.escapeGap, 600);
  assert.equal(ai.escape.walkInterval, 1.5);
  assert.equal(ai.escape.upJumpRate, 100);
  assert.equal(ai.escape.upDownRate, 30);
  assert.equal(ai.escapeCondition.escapeRate, 0); // 不觸發 flee
});

// ---------------------------------------------------------------------------
// pickByPriority
// ---------------------------------------------------------------------------

test('pickByPriority：NEAR/ONLY_ONE/HIGH_LEVEL + LOW_HP 原碼 quirk', () => {
  const cands = [CAND(1, 300, 50, 3), CAND(2, 100, 90, 1), CAND(3, 200, 70, 5)];
  const near = pickByPriority(TP.NEAR_FIRST, cands, [0, 0, 0], () => 0.9);
  assert.equal(near?.uid, 2); // 最近
  const only = pickByPriority(TP.ONLY_ONE, cands, [0, 0, 0], () => 0.9);
  assert.equal(only?.uid, 1); // 第一個
  const hiLv = pickByPriority(TP.HIGH_LEVEL_FIRST, cands, [0, 0, 0], () => 0.9);
  assert.equal(hiLv?.uid, 3); // lv5
  // LOW_HP：原碼 :1027 為 `>` → 實取「高 HP」（忠實保留 quirk）
  const lowHp = pickByPriority(TP.LOW_HP_FIRST, cands, [0, 0, 0], () => 0.9);
  assert.equal(lowHp?.uid, 2); // hp90（quirk）
  assert.equal(pickByPriority(TP.NEAR_FIRST, [], [0, 0, 0], () => 0), null);
});

// ---------------------------------------------------------------------------
// targeting
// ---------------------------------------------------------------------------

test('targeting：interval 門檻 → success → pick；lostRange 丟目標；preserve 續留', () => {
  const ai = loadAIDataFromLua(parseLuaTables(`
    INIT_AI = { TARGET = {
      TARGET_INTERVAL = 1, TARGET_RANGE = 1000, TARGET_LOST_RANGE = 500,
      TARGET_SUCCESS_RATE = 100, PRESERVE_LAST_TARGET_RATE = 100,
      TARGET_PRIORITY = TARGET_PRIORITY.TP_NEAR_FIRST } }
  `).INIT_AI as LuaTable);
  const st = targetingState();
  const self = SELF();
  // interval 未到 → 不 acquisition
  targeting(st, ai, self, [CAND(1, 300)], () => 0.9, 0.5);
  assert.equal(st.target === null, true);
  // 過 interval → pick
  targeting(st, ai, self, [CAND(1, 300)], () => 0.9, 1.0);
  const picked = st.target; // assert.equal 的 asserts 簽名會縮型 → 取副本
  assert.equal(picked?.uid, 1);
  // 目標走遠（>lostRange²）但 interval 未到 → revalidate 丟失
  const far = targetingState();
  targeting(far, ai, self, [CAND(1, 300)], () => 0.9, 1.0);
  assert.equal(far.target?.uid, 1);
  targeting(far, ai, SELF({ pos: [2000, 0, 0] }), [CAND(1, 300)], () => 0.9, 0.5);
  assert.equal(far.target === null, true);
  assert.equal(far.lostTarget, true);
  // preserve=100 → 過 interval 仍續留
  const keep = targetingState();
  targeting(keep, ai, self, [CAND(1, 300)], () => 0.9, 1.0);
  targeting(keep, ai, self, [CAND(1, 300), CAND(2, 400)], () => 0.9, 1.0);
  assert.equal(keep.target?.uid, 1); // 舊目標續留（preserve 100）
});

test('targeting：ESCAPE_CONDITION（hp≤myHP ∧ rate）→ fleeing', () => {
  const ai = loadAIDataFromLua(parseLuaTables(`
    INIT_AI = {
      TARGET = { TARGET_INTERVAL = 0, TARGET_RANGE = 1000, TARGET_SUCCESS_RATE = 100,
                 PRESERVE_LAST_TARGET_RATE = 0, TARGET_PRIORITY = TARGET_PRIORITY.TP_NEAR_FIRST },
      ESCAPE_CONDITION = { RATE = 100, MY_HP = 50, ESCAPE_RANGE = 1000 },
      ESCAPE_MOVE = { ESCAPE_GAP = 600 }
    }
  `).INIT_AI as LuaTable);
  assert.equal(ai.escapeCondition.escapeRate, 100); // 補 0 路徑
  const st = targetingState();
  // HP 80 > 50 → 不逃
  targeting(st, ai, SELF({ hpRatio: 80 }), [CAND(1, 300)], () => 0.1, 1);
  assert.equal(st.fleeing, false);
  assert.equal(st.target?.uid, 1);
  // HP 30 ≤ 50 → flee（目標 = escapeRange 內最近）
  const st2 = targetingState();
  targeting(st2, ai, SELF({ hpRatio: 30 }), [CAND(1, 300), CAND(2, 700)], () => 0.1, 1);
  assert.equal(st2.fleeing, true);
  assert.equal(st2.target?.uid, 1);
  // flee 中脫離 escapeGap² → 解除
  targeting(st2, ai, SELF({ pos: [5000, 0, 0], hpRatio: 30 }), [CAND(1, 300)], () => 0.1, 1);
  assert.equal(st2.fleeing, false);
  assert.equal(st2.target === null, true);
});

// ---------------------------------------------------------------------------
// moving
// ---------------------------------------------------------------------------

function movingSetup(
  pathState: MOVESTATE,
  dir: -1 | 0 | 1,
  over: Partial<MovingEnv> = {},
): { st: ReturnType<typeof movingState>; env: MovingEnv; ch: ReturnType<typeof aiChannels> } {
  const ch = aiChannels();
  const pathFn = (q: PathQuery): PathResult => ({ state: pathState, dir, sameLineGroup: true });
  const ai = loadAIDataFromLua(parseLuaTables(`
    INIT_AI = { CHASE_MOVE = { DEST_GAP = 500, MOVE_GAP = 600, MOVE_SPLIT_RANGE = 600,
      WALK_INTERVAL = 0.2, NEAR_WALK_RATE = 50, FAR_WALK_RATE = 50,
      DIR_CHANGE_INTERVAL = 0.5 } }
  `).INIT_AI as LuaTable);
  const env: MovingEnv = {
    data: ai,
    lines: makeLines(),
    channels: ch,
    enableDash: true,
    fleeing: false,
    pathFn,
    ...over,
  };
  return { st: movingState(), env, ch };
}

test('moving：MS_RIGHT → AI_WALK + 朝向；prevAIMessage 同步', () => {
  const { st, env, ch } = movingSetup(MOVESTATE.MS_RIGHT, 1);
  const msg = moving(st, env, SELF({ isRight: false }), CAND(1, 600), () => 0.9, 1 / 60);
  assert.equal(msg, SCT.AI_WALK);
  assert.equal(ch.aiMessage, SCT.AI_WALK);
  assert.equal(ch.aiIsRight, true); // bAIIsRight = desired
  assert.equal(ch.prevAIMessage, SCT.AI_WALK);
});

test('moving：MS_WAIT → AI_WAIT；MS_JUMP/MS_DOWN_DIR 對映', () => {
  const a = movingSetup(MOVESTATE.MS_WAIT, 0);
  assert.equal(moving(a.st, a.env, SELF(), CAND(1, 600), () => 0.9, 1 / 60), SCT.AI_WAIT);
  const b = movingSetup(MOVESTATE.MS_JUMP, 0);
  assert.equal(moving(b.st, b.env, SELF(), CAND(1, 600), () => 0.9, 1 / 60), SCT.AI_JUMP);
  const c = movingSetup(MOVESTATE.MS_DOWN_LEFT, -1);
  assert.equal(moving(c.st, c.env, SELF(), CAND(1, 600), () => 0.9, 1 / 60), SCT.AI_DOWN_DIR);
  assert.equal(c.ch.aiIsRight, false);
});

test('moving：DIR_CHANGE gate（面朝反向 + prev∈{W,W,D} + 過 interval 先發 turn）', () => {
  const { st, env, ch } = movingSetup(MOVESTATE.MS_LEFT, -1);
  env.data.chase.walkInterval = 999; // 隔離 walk/dash 切換（本測只驗 turn gate）
  ch.prevAIMessage = SCT.AI_WALK; // 上一訊息可轉向
  // interval 0.5 未過 → 落到 WALK
  let msg = moving(st, env, SELF({ isRight: true }), CAND(1, 600), () => 0.9, 0.3);
  assert.equal(msg, SCT.AI_WALK);
  // 再過 0.3（累積 0.6 > 0.5）→ DIR_CHANGE 且不發 WALK
  msg = moving(st, env, SELF({ isRight: true }), CAND(1, 600), () => 0.9, 0.3);
  assert.equal(msg, SCT.AI_DIR_CHANGE);
  assert.equal(ch.aiMessage, SCT.AI_DIR_CHANGE);
  // prev 不可轉向（JUMP）→ 不走 gate，直接 WALK
  const s2 = movingSetup(MOVESTATE.MS_LEFT, -1);
  s2.env.data.chase.walkInterval = 999;
  s2.ch.prevAIMessage = SCT.AI_JUMP;
  msg = moving(s2.st, s2.env, SELF({ isRight: true }), CAND(1, 600), () => 0.9, 0.3);
  assert.equal(msg, SCT.AI_WALK);
});

test('moving：walk/dash 切換（walkInterval 過 → nearWalkRate 擲）', () => {
  const { st, env, ch } = movingSetup(MOVESTATE.MS_RIGHT, 1);
  ch.prevAIMessage = SCT.AI_WALK;
  // 前 0.2s 維持 switch 產出的 WALK
  let msg = moving(st, env, SELF({ isRight: true }), CAND(1, 100), () => 0.9, 0.15);
  assert.equal(msg, SCT.AI_WALK);
  // 累積 0.3 > 0.2 → 擲：rand=0.9 → 90 ≥ nearWalkRate 50 → DASH
  msg = moving(st, env, SELF({ isRight: true }), CAND(1, 100), () => 0.9, 0.15);
  assert.equal(msg, SCT.AI_DASH);
  assert.equal(ch.aiMessage, SCT.AI_DASH);
  assert.equal(env.enableDash, true);
  // enableDash=false → PushAIMessage 降級 WALK（:27837）
  const s2 = movingSetup(MOVESTATE.MS_RIGHT, 1, { enableDash: false });
  s2.ch.prevAIMessage = SCT.AI_WALK;
  moving(s2.st, s2.env, SELF({ isRight: true }), CAND(1, 100), () => 0.9, 0.15);
  moving(s2.st, s2.env, SELF({ isRight: true }), CAND(1, 100), () => 0.9, 0.15);
  assert.equal(s2.ch.aiMessage, SCT.AI_WALK); // 降級
});

test('moving：chase.onlyThisLineGroup 異線組 → 棄目標轉 patrol + AI_WAIT', () => {
  const ai = loadAIDataFromLua(parseLuaTables(`
    INIT_AI = { CHASE_MOVE = { ONLY_THIS_LINE_GROUP = TRUE, DEST_GAP = 500 } }
  `).INIT_AI as LuaTable);
  const ch = aiChannels();
  const env: MovingEnv = {
    data: ai,
    lines: makeLines(),
    channels: ch,
    enableDash: true,
    fleeing: false,
    pathFn: () => ({ state: MOVESTATE.MS_RIGHT, dir: 1, sameLineGroup: false }),
  };
  const st = movingState();
  const msg = moving(st, env, SELF(), CAND(1, 600), () => 0.9, 1 / 60);
  assert.equal(msg, SCT.AI_WAIT);
  assert.equal(st.patrolling, true); // 轉 patrol
});

// ---------------------------------------------------------------------------
// 端到端：NpcAI → AiChannels → runEventProcess（producer → consumer）
// ---------------------------------------------------------------------------

test('端到端：ANU INIT_AI 追擊 → AI_WALK 訊息 → EventProcess 切 WAIT↔WALK 狀態', (t) => {
  if (!existsSync(REAL_ANU)) {
    t.skip('asset 未產出（kl_decompile → port/public/data/）');
    return;
  }
  const tbl = parseLuaTables(readFileSync(REAL_ANU, 'utf8'));
  const ai = new NpcAI(tbl.INIT_AI as LuaTable);
  // demo 狀態表（ANU_WAIT/ANU_WALK 的 AI 遷移子集）
  const rules: Record<number, EventProcessRule[]> = {
    0: [{ type: SCT.AI_WALK, nextStateID: 1 }], // WAIT ← AI_WALK
    1: [{ type: SCT.AI_WAIT, nextStateID: 0 }], // WALK ← AI_WAIT
  };
  let state = 0;
  const self = SELF({ pos: [0, 0, 0] });
  const cands = [CAND(1, 700)];
  const lines = makeLines();
  const pathFn = (q: PathQuery): PathResult => ({
    state: q.currPos[0] < q.dest[0] - q.destGap ? MOVESTATE.MS_RIGHT : MOVESTATE.MS_WAIT,
    dir: q.currPos[0] < q.dest[0] ? 1 : -1,
    sameLineGroup: true,
  });
  let last: string = '';
  for (let i = 0; i < 10; i++) {
    // dt=0.4 → 累積過 interval3 需要 8 幀
    const msg = ai.onFrameMove(0.4, self, cands, lines, () => 0.9, pathFn);
    last = String(msg);
    const fired = runEventProcess(rules[state] ?? [], ai.channels, {
      pendingStateChange: () => false,
      waitCooling: () => false,
      nowState: state,
      isRight: self.isRight,
      allowDirChange: true,
      isAnimEnd: () => false,
      isOnSomething: () => true,
      nowSpeedY: 0,
      canDown: () => false,
      dropDown: () => {},
      setRight: () => {},
      stateChange: (n) => { state = n; },
    });
    if (fired) last = `state->${state}`;
  }
  // 目標在 700（≤range 1000）→ 取得後發 AI_WALK → 狀態切到 1
  assert.ok(ai.targ.target?.uid === 1, 'target acquired');
  assert.equal(state, 1, `state switched via EVENT_PROCESS (last=${last})`);
  // 再跑若干幀：pathfinder 到 destGap 內 → MS_WAIT → AI_WAIT → 切回 0
  self.pos = [650, 0, 0];
  for (let i = 0; i < 5; i++) {
    ai.onFrameMove(0.4, self, cands, lines, () => 0.9, pathFn);
    runEventProcess(rules[state] ?? [], ai.channels, {
      pendingStateChange: () => false,
      waitCooling: () => false,
      nowState: state,
      isRight: self.isRight,
      allowDirChange: true,
      isAnimEnd: () => false,
      isOnSomething: () => true,
      nowSpeedY: 0,
      canDown: () => false,
      dropDown: () => {},
      setRight: () => {},
      stateChange: (n) => { state = n; },
    });
  }
  assert.equal(state, 0, 'arrived → AI_WAIT → back to WAIT');
});
