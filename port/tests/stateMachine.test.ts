import { test } from 'node:test';
import assert from 'node:assert/strict';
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
} from '../src/game/stateMachine.js';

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
  // X2GUUser.h:296-405 順序抽查
  assert.equal(USI.USI_WAIT, USI_BASE + 6);
  assert.equal(USI.USI_WALK, USI_BASE + 7);
  assert.equal(USI.USI_HYPER_MODE, USI_BASE + 16);
  assert.equal(USI.USI_SPECIAL_ATTACK_1, USI_BASE + 42);
  assert.equal(USI_END, USI_BASE + Object.keys(USI).length);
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
