import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import {
  defaultStateParam,
  defaultUnitCondition,
  StateMachine,
  ComboChainSystem,
  emptyInputData,
  isDashEdge,
  USI,
  USI_END,
  USI_BASE,
  SCT,
  aiChannels,
  pushAIMessage,
  pushUnUseAIMessage,
  runEventProcess,
  eventProcessFromLua,
  conditionTableFromLua,
  type AiChannels,
  type Sct,
  type EventProcessEnv,
  type EventProcessRule,
} from '../src/game/stateMachine.js';
import { parseLuaTables, type LuaTable } from '../src/data/luaTable.js';

test('StateParam Init 預設值（X2GameUnit.h:851-908）', () => {
  const p = defaultStateParam();
  assert.equal(p.bLandConnect, true);
  assert.equal(p.bCanPushUnit, true);
  assert.equal(p.bCanPassUnit, false);
  assert.equal(p.bInvincible, false);
  assert.equal(p.bSuperArmor, false);
  assert.equal(p.fRevengeStartTime, -1);
  assert.equal(p.fRevengeEndTime, -1);
  assert.equal(p.bResetCamera, true);
  assert.equal(p.fGuardDefence, 0);
  assert.equal(p.bAttackState, false);
  assert.equal(p.fReflexMagicStartTime, -1);
  assert.equal(p.fReflexMagicEndTime, -1);
  assert.equal(p.bAllowDirChange, true);
  assert.equal(p.fSlashTraceTipWide, 4);
  assert.equal(p.bApplyAnimMove, true);
  assert.equal(p.bFallDown, true);
  assert.equal(p.bGuardFront, true);
  assert.equal(p.bGuardBack, true);
  assert.equal(p.bDamageDown, true);
  assert.equal(p.bNotUseLandConnect, false);
});

test('UnitCondition 預設 + USI 枚舉完整性', () => {
  const c = defaultUnitCondition();
  assert.equal(c.fStateTime, 0);
  assert.equal(c.stateChangeNum, 0);
  assert.equal(c.bFootOnLine, false);
  assert.equal(c.dirVector[0], 1);
  // X2GUUser.h:296-405 順序抽查（USI_BASE=6=GUSI_END+1 哨兵；DIE_FRONT=BASE+1 起）
  assert.equal(USI_BASE, 6); // X2GameUnit.h:91 GUSI_END=5 → +1
  assert.equal(USI.USI_WAIT, USI_BASE + 7); // WAIT = 第7個狀態（索引6 +1）
  assert.equal(USI.USI_WALK, USI_BASE + 8);
  assert.equal(USI.USI_HYPER_MODE, USI_BASE + 17);
  assert.equal(USI.USI_SPECIAL_ATTACK_1, USI_BASE + 43);
  assert.equal(USI_END, USI_BASE + 1 + Object.keys(USI).length);
  assert.equal(USI.USI_WAIT, 13); // 絕對值抽查（6+1+6）
  assert.equal(USI_END, 88); // 6+1+81
});

test('stateChange：計數/nextState/bDirectChange；changeBlocked 拒絕', () => {
  const sm = new StateMachine(USI.USI_WAIT);
  assert.ok(sm.stateChange(USI.USI_WALK));
  assert.equal(sm.condition.stateChangeNum, 1);
  assert.equal(sm.condition.nextState, USI.USI_WALK);
  // bDirectChange 記錄待重放幀（flush m_Receive 近似）
  assert.ok(sm.stateChange(USI.USI_DASH, { bDirectChange: true }));
  assert.equal(sm.pendingReplayFrames, 1);
  // EnchantShock/Frozen 守衛
  sm.changeBlocked = true;
  assert.equal(sm.stateChange(USI.USI_JUMP_UP), false);
  assert.equal(sm.condition.stateChangeNum, 2);
});

test('DoStateEndStart：sync ≠ stateChangeNum 才交換（X2GUUser.cpp:6278-6430）', () => {
  const sm = new StateMachine(USI.USI_WAIT);
  const order: string[] = [];
  sm.register(USI.USI_WAIT, { StateEnd: () => order.push('end:WAIT') });
  sm.register(USI.USI_WALK, { StateStart: () => order.push('start:WALK') });
  sm.stateChange(USI.USI_WALK);
  // 同步值相同 → 不動
  assert.equal(sm.doStateEndStart(sm.condition.stateChangeNum), false);
  // 舊同步值（排隊中的前一幀）→ 觸發交換
  sm.condition.fStateTime = 0.5;
  assert.equal(sm.doStateEndStart(sm.condition.stateChangeNum - 1), true);
  assert.equal(sm.currentState, USI.USI_WALK);
  assert.equal(sm.condition.fStateTime, 0);
  assert.deepEqual(order, ['end:WAIT', 'start:WALK']);
});

test('每幀執行順序：OnFrameMoveFuture → OnEventProcess → OnFrameMove（docs §4）', () => {
  const sm = new StateMachine(USI.USI_WALK);
  const order: string[] = [];
  sm.register(USI.USI_WALK, {
    OnFrameMoveFuture: () => order.push('future'),
    OnEventProcess: () => order.push('event'),
    OnFrameMove: () => order.push('frame'),
  });
  sm.doFrameMoveFuture(1 / 60);
  sm.doFrameMove(1 / 60);
  assert.deepEqual(order, ['future', 'event', 'frame']);
  assert.ok(Math.abs(sm.condition.fStateTime - 1 / 60) < 1e-9);
  // flushReplayedFrames 在新狀態下重放
  sm.stateChange(USI.USI_DASH, { bDirectChange: true });
  sm.doStateEndStart(sm.condition.stateChangeNum - 1);
  assert.equal(sm.flushReplayedFrames(), 1);
});

test('連段鏈：slot 映射 + hyper + matched 遷移決策（docs §9.1）', () => {
  const chain = new ComboChainSystem();
  chain.normalSkillStateID = [10, 11, 12, 13];
  chain.normalSkillStateIDSlotB = [20, 21, 22, 23];
  chain.aHyperSkillStateID = [30, 31, 32, 33];
  chain.aHyperSkillStateIDSlotB = [40, 41, 42, 43];
  // GetPressedSkillState（X2GUUser.cpp:33862-33880）
  assert.equal(chain.getPressedSkillState(0, false), 10);
  assert.equal(chain.getPressedSkillState(3, false), 13);
  assert.equal(chain.getPressedSkillState(4, false), 20);
  assert.equal(chain.getPressedSkillState(7, false), 23);
  assert.equal(chain.getPressedSkillState(1, true), 31);
  assert.equal(chain.getPressedSkillState(5, true), 41);

  // CreateComboAndSkillChain 串鏈 + 決策（X2GUAra.cpp:3935-3998）
  chain.createChain([{ stateID: 100 }, { stateID: 101 }, { stateID: 102 }]);
  const head = chain.head!;
  assert.equal(head.next!.stateID, 101);
  assert.equal(chain.decideTransition(head), 100); // 未命中 → 起手
  chain.setStateIdMatchedToChain(head, 250);
  assert.equal(chain.decideTransition(head), 250); // 命中 → 接續
  chain.resetChain(head);
  assert.equal(chain.decideTransition(head), 100);
});

test('InputData 衝刺邊緣（pureDouble+pure 前幀比對）', () => {
  const a = emptyInputData();
  const b = emptyInputData();
  assert.equal(isDashEdge(a, b, 'Right'), false);
  a.Right.pure = true;
  a.Right.pureDouble = true;
  assert.equal(isDashEdge(a, b, 'Right'), true); // 首幀成立
  b.Right.pure = true;
  b.Right.pureDouble = true;
  assert.equal(isDashEdge(a, b, 'Right'), false); // 持續按住不重複觸發
});


// ---------------------------------------------------------------------------
// §6.4 SCT_AI_* 訊息面（X2GUNPC.h:38-72 / CommonEventProcess :21061+）
// ---------------------------------------------------------------------------

interface EnvHandle {
  env: EventProcessEnv;
  changes: number[];
  rights: boolean[];
  drops: number;
  resets: number;
}

function makeEnv(over: Partial<EventProcessEnv> = {}): EnvHandle {
  const h: EnvHandle = { env: undefined as unknown as EventProcessEnv, changes: [], rights: [], drops: 0, resets: 0 };
  const base: EventProcessEnv = {
    pendingStateChange: () => false,
    waitCooling: () => false,
    nowState: 1,
    isRight: true,
    allowDirChange: true,
    isAnimEnd: () => false,
    isOnSomething: () => true,
    nowSpeedY: 0,
    canDown: () => true,
    dropDown: () => { h.drops++; },
    setRight: (v) => { h.rights.push(v); },
    stateChange: (n) => { h.changes.push(n); },
    aiResetPrevMessage: () => { h.resets++; },
    ...over,
  };
  h.env = base;
  return h;
}

const RULE = (type: Sct, next = 42): EventProcessRule => ({ type, nextStateID: next });

test('SCT 枚舉 1:1（X2GUNPC.h:38-72 順序）', () => {
  assert.equal(SCT.NO_CHANGE, 0);
  assert.equal(SCT.CONDITION_TABLE, 7);
  assert.equal(SCT.AI_WAIT, 9);
  assert.equal(SCT.AI_DIR_CHANGE, 16);
  assert.equal(SCT.AI_SELF_COMMAND_TRANSIT, 25);
  assert.equal(SCT.AI_MESSAGE_END, 26);
});

test('pushAIMessage：DASH 降級（GetEnableDash=false, :27837）+ 雙通道', () => {
  const ch = aiChannels();
  pushAIMessage(ch, SCT.AI_DASH, false, false);
  assert.equal(ch.aiMessage, SCT.AI_WALK); // 降級
  assert.equal(ch.aiIsRight, false);
  pushAIMessage(ch, SCT.AI_DASH, true, true);
  assert.equal(ch.aiMessage, SCT.AI_DASH); // enableDash → 保留
  pushUnUseAIMessage(ch, SCT.AI_SELF_COMMAND_TRANSIT);
  assert.equal(ch.unUseAIMessage, SCT.AI_SELF_COMMAND_TRANSIT);
});

test('守衛：pendingStateChange / waitCooling → 不求值（:21287/:21291）', () => {
  const ch = aiChannels();
  pushAIMessage(ch, SCT.AI_WAIT, true);
  const a = makeEnv({ pendingStateChange: () => true });
  assert.equal(runEventProcess([RULE(SCT.AI_WAIT)], ch, a.env), false);
  assert.equal(a.changes.length, 0);
  assert.equal(ch.aiMessage, SCT.AI_WAIT); // 未消費
  const b = makeEnv({ waitCooling: () => true });
  assert.equal(runEventProcess([RULE(SCT.AI_WAIT)], ch, b.env), false);
  assert.equal(b.changes.length, 0);
});

test('DIR_CHANGE 前置：守衛前套朝向、不 clear（:21251）', () => {
  const ch = aiChannels();
  pushAIMessage(ch, SCT.AI_DIR_CHANGE, false);
  const h = makeEnv({ pendingStateChange: () => true }); // 守衛成立仍套
  assert.equal(runEventProcess([RULE(SCT.AI_WAIT)], ch, h.env), false);
  assert.deepEqual(h.rights, [false]); // aiIsRight=false 套入
  assert.equal(ch.aiMessage, SCT.AI_DIR_CHANGE); // 不 clear
  const h2 = makeEnv({ allowDirChange: false });
  runEventProcess([], ch, h2.env);
  assert.deepEqual(h2.rights, []); // bAllowDirChange=false → 跳過
});

test('AI_WAIT / AI_JUMP：match → StateChange + clear 雙通道', () => {
  const ch = aiChannels();
  pushAIMessage(ch, SCT.AI_WAIT, true);
  const h = makeEnv();
  assert.equal(runEventProcess([RULE(SCT.AI_WAIT, 7)], ch, h.env), true);
  assert.deepEqual(h.changes, [7]);
  assert.equal(ch.aiMessage, SCT.NO_CHANGE);
  assert.equal(ch.unUseAIMessage, SCT.NO_CHANGE);
  // 第二條 AI 規則因通道已清不連發
  pushAIMessage(ch, SCT.AI_WAIT, true);
  const h2 = makeEnv();
  runEventProcess([RULE(SCT.AI_WAIT, 7), RULE(SCT.AI_JUMP, 9)], ch, h2.env);
  assert.deepEqual(h2.changes, [7]); // 只有 WAIT 發
});

test('AI_WALK：同 state 同朝向 → 只 clear 不遷移；朝向異 → 套朝向+遷移（:21423）', () => {
  // 同 state 同朝向
  const ch1 = aiChannels();
  pushAIMessage(ch1, SCT.AI_WALK, true); // aiIsRight=true
  const h1 = makeEnv({ nowState: 42, isRight: true });
  assert.equal(runEventProcess([RULE(SCT.AI_WALK, 42)], ch1, h1.env), false);
  assert.equal(h1.changes.length, 0);
  assert.equal(ch1.aiMessage, SCT.NO_CHANGE); // 仍 clear
  // 朝向不同
  const ch2 = aiChannels();
  pushAIMessage(ch2, SCT.AI_WALK, false);
  const h2 = makeEnv({ nowState: 42, isRight: true });
  assert.equal(runEventProcess([RULE(SCT.AI_WALK, 42)], ch2, h2.env), true);
  assert.deepEqual(h2.rights, [false]);
  assert.deepEqual(h2.changes, [42]);
});

test('AI_DASH：無條件套朝向+遷移（:21456）；FLY_* 與 WALK 同型', () => {
  const ch = aiChannels();
  pushAIMessage(ch, SCT.AI_DASH, false);
  const h = makeEnv({ nowState: 42, isRight: true });
  assert.equal(runEventProcess([RULE(SCT.AI_DASH, 7)], ch, h.env), true);
  assert.deepEqual(h.rights, [false]);
  assert.deepEqual(h.changes, [7]);
  // FLY 同型：同 state 同朝向不遷移
  const ch2 = aiChannels();
  pushAIMessage(ch2, SCT.AI_FLY_FRONT, true);
  const h2 = makeEnv({ nowState: 7, isRight: true });
  assert.equal(runEventProcess([RULE(SCT.AI_FLY_FRONT, 7)], ch2, h2.env), false);
  assert.equal(h2.changes.length, 0);
  assert.equal(ch2.aiMessage, SCT.NO_CHANGE);
});

test('AI_DOWN：CanDown gate（false → 不遷移不 clear）；DOWN_DIR 無查核（:21494/:21540）', () => {
  const ch = aiChannels();
  pushAIMessage(ch, SCT.AI_DOWN, true);
  const h = makeEnv({ canDown: () => false });
  assert.equal(runEventProcess([RULE(SCT.AI_DOWN, 7)], ch, h.env), false);
  assert.equal(h.changes.length, 0);
  assert.equal(ch.aiMessage, SCT.AI_DOWN); // 未 clear
  const h2 = makeEnv({ canDown: () => true });
  pushAIMessage(ch, SCT.AI_DOWN, true);
  assert.equal(runEventProcess([RULE(SCT.AI_DOWN, 7)], ch, h2.env), true);
  assert.equal(h2.drops, 1);
  assert.deepEqual(h2.changes, [7]);
  // DOWN_DIR：無 CanDown 查核
  const ch3 = aiChannels();
  pushAIMessage(ch3, SCT.AI_DOWN_DIR, true);
  const h3 = makeEnv({ canDown: () => false });
  assert.equal(runEventProcess([RULE(SCT.AI_DOWN_DIR, 7)], ch3, h3.env), true);
  assert.equal(h3.drops, 1);
});

test('環境條件規則：MOTION_END/FOOT_ON_LINE/Y_SPEED（:21324+）', () => {
  // MOTION_END：animEnd → 遷移 + AI prev 重置（訊息通道不動）
  let h = makeEnv({ isAnimEnd: () => true });
  const ch = aiChannels();
  ch.aiMessage = SCT.AI_WALK; // 非本規則消費
  assert.equal(runEventProcess([RULE(SCT.MOTION_END, 3)], ch, h.env), true);
  assert.deepEqual(h.changes, [3]);
  assert.equal(h.resets, 1);
  assert.equal(ch.aiMessage, SCT.AI_WALK);
  // FOOT_ON_LINE_FALSE_DOWN：非落地 → drop+遷移
  h = makeEnv({ isOnSomething: () => false });
  assert.equal(runEventProcess([RULE(SCT.FOOT_ON_LINE_FALSE_DOWN, 5)], ch, h.env), true);
  assert.equal(h.drops, 1);
  // FOOT_ON_LINE_TRUE：落地才遷移
  h = makeEnv({ isOnSomething: () => true });
  assert.equal(runEventProcess([RULE(SCT.FOOT_ON_LINE_TRUE, 5)], ch, h.env), true);
  h = makeEnv({ isOnSomething: () => false });
  assert.equal(runEventProcess([RULE(SCT.FOOT_ON_LINE_TRUE, 5)], ch, h.env), false);
  // NEGATIVE_Y_SPEED：<= 0（含 0）
  h = makeEnv({ nowSpeedY: 0 });
  assert.equal(runEventProcess([RULE(SCT.NEGATIVE_Y_SPEED, 6)], ch, h.env), true);
  h = makeEnv({ nowSpeedY: 1 });
  assert.equal(runEventProcess([RULE(SCT.NEGATIVE_Y_SPEED, 6)], ch, h.env), false);
  h = makeEnv({ nowSpeedY: 1 });
  assert.equal(runEventProcess([RULE(SCT.POSITIVE_Y_SPEED, 6)], ch, h.env), true);
});

test('CONDITION hooks：FUNCTION/TABLE 呼叫與 enable gate（:21797/:21833）', () => {
  const ch = aiChannels();
  const calls: string[] = [];
  const h = makeEnv({
    evalCustomCondition: (n) => { calls.push(n); return n === 'ok'; },
    evalConditionTable: (r) => r.conditionTableName === 'CT_HIT',
  });
  const rules: EventProcessRule[] = [
    { type: SCT.CONDITION_FUNCTION, nextStateID: 1, customCondition: 'no' },
    { type: SCT.CONDITION_FUNCTION, nextStateID: 2, customCondition: 'ok' },
    { type: SCT.CONDITION_TABLE, nextStateID: 3, conditionTableName: 'CT_HIT' },
  ];
  assert.equal(runEventProcess(rules, ch, h.env), true);
  assert.deepEqual(calls, ['no', 'ok']);
  assert.deepEqual(h.changes, [2, 3]);
  // enable gate false → CT 規則 continue
  const h2 = makeEnv({ conditionTableEnabled: false, evalConditionTable: () => true });
  assert.equal(runEventProcess([{ type: SCT.CONDITION_TABLE, nextStateID: 3, conditionTableName: 'CT' }], ch, h2.env), false);
});

test('eventProcessFromLua：enum 字串/數值 + 第 3 元素分流（lua EVENT_PROCESS positional）', () => {
  const resolve = (n: string): number => ({ ANU_WALK: 11, ANU_WAIT: 10 }[n] ?? -1);
  const entries = parseLuaTables(`
    EP = {
      { STATE_CHANGE_TYPE.SCT_MOTION_END, "ANU_WAIT" },
      { STATE_CHANGE_TYPE.SCT_CONDITION_TABLE, "ANU_WALK", "CT_A" },
      { 12, "ANU_WAIT" }
    }
  `).EP as LuaTable;
  const rules = eventProcessFromLua(entries, resolve);
  assert.deepEqual(rules, [
    { type: SCT.MOTION_END, nextStateID: 10 },
    { type: SCT.CONDITION_TABLE, nextStateID: 11, conditionTableName: 'CT_A' },
    { type: SCT.AI_JUMP, nextStateID: 10 },
  ]);
  // 未知 enum → 拋錯
  assert.throws(() => eventProcessFromLua(
    parseLuaTables('EP = { { STATE_CHANGE_TYPE.SCT_NOPE, "X" } }').EP as LuaTable, resolve));
});

test('conditionTableFromLua：載入 key 1:1 + RATE ≥ 100 → -1（:5860）', () => {
  const ct = conditionTableFromLua(parseLuaTables(`
    CT = { RATE = 100, DISTANCE_TO_TARGET_NEAR = 500, EVENT_INTERVAL_ID = 0 }
  `).CT as LuaTable);
  assert.equal(ct.rate, -1);
  assert.equal(ct.distanceToTarget, 500);
  assert.equal(ct.intervalID, 0);
  assert.equal(ct.distanceOverTarget, -1); // 未設
  const d = conditionTableFromLua(parseLuaTables('CT = {}').CT as LuaTable);
  assert.deepEqual(d, conditionTableFromLua(parseLuaTables('CT = {}').CT as LuaTable));
});

test('真檔 ANU.lua：ANU_WAIT EVENT_PROCESS 8 規則 + CT_ANU_ATTACK_A', (t) => {
  if (!existsSync('public/data/ANU.lua')) {
    t.skip('asset 未產出（kl_decompile → port/public/data/）');
    return;
  }
  const tbl = parseLuaTables(readFileSync('public/data/ANU.lua', 'utf8'));
  // 檔內 ANU_* 狀態名 → 合成 id（真機由 GetStateID 解析）
  const ids: Record<string, number> = {};
  let next = 100;
  for (const k of Object.keys(tbl)) if (k.startsWith('ANU_')) ids[k] = next++;
  const wait = tbl.ANU_WAIT as LuaTable;
  const rules = eventProcessFromLua(wait.EVENT_PROCESS as LuaTable, (n) => ids[n] ?? -1);
  assert.equal(rules.length, 8);
  assert.deepEqual(
    rules.map((r) => r.type),
    [SCT.CONDITION_TABLE, SCT.CONDITION_TABLE, SCT.AI_WALK, SCT.AI_JUMP,
     SCT.AI_JUMP_DIR, SCT.AI_DOWN, SCT.AI_DOWN_DIR, SCT.FOOT_ON_LINE_FALSE_DOWN],
  );
  assert.equal(rules[0].conditionTableName, 'CT_ANU_ATTACK_A');
  assert.equal(rules[2].nextStateID, ids.ANU_WALK);
  assert.equal(rules[7].nextStateID, ids.ANU_JUMP_DOWN);
  // CT 表（狀態表內嵌）
  const ct = conditionTableFromLua(wait.CT_ANU_ATTACK_A as LuaTable);
  assert.equal(ct.rate, -1); // RATE=100
  assert.equal(ct.distanceToTarget, 500);
  assert.equal(ct.intervalID, 0);
  // 全檔狀態表數（ANU_*）供 AI 行參考
  assert.ok(Object.keys(ids).length >= 15, `ANU_* ≥ 15（得 ${Object.keys(ids).length}）`);
});
