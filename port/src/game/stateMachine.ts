/**
 * 狀態機（StateParam / UnitCondition / StateChange / 每幀執行 / 連段鏈）
 *
 * 規格：
 * - docs/physics/04-state-machine.md §1-§4（三層結構、資料結構、StateChange、
 *   每幀執行）、§9.1（連段驅動三件套）
 * - X2GameUnit.h:707-763（StateParam 欄位 + Init 預設值）、:912-960（UnitCondition）
 *   —— 倉內本地 X2Lib 原碼
 * - X2GUUser.h:296-405（USI_* USER_STATE_ID 枚舉）、:930+（UserUnitStateData 九回調）
 * - X2GUUser.cpp:7298-7460（StateChange：本地/冷卻拒絕、nextState、stateChangeNum++、
 *   bDirectChange flush 重放）；:6278-6430（DoStateEndStart：syncData.stateChangeNum
 *   vs unitCondition.stateChangeNum → StateEnd → 交換 → StateStart）
 * - X2GUAra.cpp:3935-3998（遷移決策：matched≠0 ? GetStateIdMatchedToChain()
 *   : GetStateIdChained()）
 *
 * 骨架偏離點（roadmap 補齊）：
 * - USI_* 數值已接真值：GUSI_END=5（X2GameUnit.h:91 GUSI_NONE=0…END）、
 *   USI_BASE=GUSI_END+1=6（X2GUUser.h:298；哨兵 —— cpp:662 m_OldStateId(USI_BASE)）、
 *   首狀態 USI_DIE_FRONT=USI_BASE+1=7（C++ 枚舉遞增，BASE 非狀態）；
 * - KProtectedType 同步校驗、EnchantShock/Frozen 的實際判定源、
 *   m_Receive 真佇列重放 → 以旗標/計數近似；
 * - 連段鏈 ConnectNextChainInfo 原版依 COMBO_AND_SKILL_CHAIN_TYPE 語意串接，
 *   骨架為序列串接。
 *
 * AI 訊息面（本檔後段）：
 * - X2GUNPC.h:38-72（STATE_CHANGE_TYPE 枚舉）、X2GUNPC.cpp:5714-5730
 *   （lua EVENT_PROCESS 載入：positional {enum, "StateName", [condName]}）、
 *   :5833-5866（SCT_CONDITION_TABLE 的 CT_* 表載入 ConditionTableData）、
 *   CommonEventProcess :21061-21930（守衛 + DIR_CHANGE 前置 + 規則迴圈 switch）
 * - docs/physics/04 §6.4（AI 以 SCT_AI_* 驅動遷移）、physics/10 §5-6
 *   （GUNPCAI 產訊息 → 本面消費，訊息為唯一耦合面）
 */

import type { LuaTable } from '../data/luaTable.js';

// ---------------------------------------------------------------------------
// §2.3 InputData（X2GameUnit.h:170-215+）：18 鍵 × (pure/one/pureDouble/oneDouble)
// ---------------------------------------------------------------------------

export const INPUT_KEYS = [
  'Left', 'Right', 'Up', 'Down',
  'Z', 'X', 'C', 'A', 'S', 'D', 'F',
  'Q', 'W', 'E', 'R', 'LShift', 'LAlt', 'Space',
] as const;
export type InputKey = (typeof INPUT_KEYS)[number];

export interface KeyInput {
  /** 按住中（前幀起持續） */
  pure: boolean;
  /** 本幀按下瞬間 */
  one: boolean;
  /** 雙擊後仍按住 */
  pureDouble: boolean;
  /** 雙擊瞬間 */
  oneDouble: boolean;
}

export type InputData = Record<InputKey, KeyInput>;

export function emptyInputData(): InputData {
  const d = {} as InputData;
  for (const k of INPUT_KEYS) d[k] = { pure: false, one: false, pureDouble: false, oneDouble: false };
  return d;
}

/** 衝刺判定：pureDouble + pure 配前幀比對（docs/physics/04 §2.3）。
 * 骨架取「雙擊按住的邊緣」：本幀成立且前幀未成立。 */
export function isDashEdge(cur: InputData, before: InputData, key: InputKey): boolean {
  const c = cur[key];
  const b = before[key];
  return c.pureDouble && c.pure && !(b.pureDouble && b.pure);
}

// ---------------------------------------------------------------------------
// §2.1 StateParam（X2GameUnit.h:707+，Init 預設值逐欄對應 :851-908）
// ---------------------------------------------------------------------------

export interface StateParam {
  bLandConnect: boolean;
  bCanPushUnit: boolean;
  bCanPassUnit: boolean;
  /** invincibleTime = [start, end]（PROTECT_VECTOR2） */
  invincibleTime: [number, number];
  bInvincible: boolean;
  bSuperArmor: boolean;
  fRevengeStartTime: number;
  fRevengeEndTime: number;
  normalCamera: number;
  hitCamera: number;
  bResetCamera: boolean;
  bSuperArmorNotRed: boolean;
  fGuardDefence: number;
  bAttackState: boolean;
  fReflexMagicStartTime: number;
  fReflexMagicEndTime: number;
  bAllowDirChange: boolean;
  fSlashTraceTipWide: number;
  bApplyAnimMove: boolean;
  bFallDown: boolean;
  bGuardFront: boolean;
  bGuardBack: boolean;
  bDamageDown: boolean;
  bNotUseLandConnect: boolean;
}

export function defaultStateParam(): StateParam {
  return {
    bLandConnect: true,
    bCanPushUnit: true,
    bCanPassUnit: false,
    invincibleTime: [0, 0],
    bInvincible: false,
    bSuperArmor: false,
    fRevengeStartTime: -1.0,
    fRevengeEndTime: -1.0,
    normalCamera: 0,
    hitCamera: 0,
    bResetCamera: true,
    bSuperArmorNotRed: false,
    fGuardDefence: 0,
    bAttackState: false,
    fReflexMagicStartTime: -1.0,
    fReflexMagicEndTime: -1.0,
    bAllowDirChange: true,
    fSlashTraceTipWide: 4.0,
    bApplyAnimMove: true,
    bFallDown: true,
    bGuardFront: true,
    bGuardBack: true,
    bDamageDown: true,
    bNotUseLandConnect: false,
  };
}

// ---------------------------------------------------------------------------
// §2.2 UnitCondition（X2GameUnit.h:912-960）
// ---------------------------------------------------------------------------

export interface UnitCondition {
  nextState: number;
  nextSubState: number;
  /** 狀態開始到現在的時間（秒） */
  fStateTime: number;
  fStateTimeBack: number;
  bTransitionChange: boolean;
  fUnitWidth: number;
  fUnitHeight: number;
  dirDegree: [number, number, number];
  dirVector: [number, number, number];
  fStopTime: number;
  fStop2Time: number;
  bFootOnLine: boolean;
  landPosition: [number, number, number];
  bHit: boolean;
  bAttackerFront: boolean;
  /** 與 syncData.stateChangeNum 比對（union 簡化為 number） */
  stateChangeNum: number;
}

export function defaultUnitCondition(): UnitCondition {
  return {
    nextState: 0,
    nextSubState: 0,
    fStateTime: 0,
    fStateTimeBack: 0,
    bTransitionChange: false,
    fUnitWidth: 0,
    fUnitHeight: 0,
    dirDegree: [0, 0, 0],
    dirVector: [1, 0, 0],
    fStopTime: 0,
    fStop2Time: 0,
    bFootOnLine: false,
    landPosition: [0, 0, 0],
    bHit: false,
    bAttackerFront: false,
    stateChangeNum: 0,
  };
}

// ---------------------------------------------------------------------------
// USI_*（X2GUUser.h:296-405，順序 1:1；數值見頭部偏離點）
// ---------------------------------------------------------------------------

const USI_NAMES = [
  'DIE_FRONT', 'DIE_BACK',
  'START', 'START_INTRUDE',
  'WIN', 'LOSE',
  'WAIT', 'WALK', 'JUMP_READY', 'JUMP_UP', 'JUMP_DOWN', 'JUMP_LANDING',
  'DASH', 'DASH_END', 'DASH_JUMP', 'DASH_JUMP_LANDING',
  'HYPER_MODE',
  'DAMAGE_GROGGY',
  'DAMAGE_SMALL_FRONT', 'DAMAGE_SMALL_BACK',
  'DAMAGE_BIG_FRONT', 'DAMAGE_BIG_BACK',
  'DAMAGE_DOWN_FRONT', 'DAMAGE_DOWN_BACK',
  'DAMAGE_STANDUP_FRONT', 'DAMAGE_STANDUP_BACK',
  'DAMAGE_AIR_SMALL', 'DAMAGE_AIR_DOWN', 'DAMAGE_AIR_DOWN_INVINCIBLE',
  'DAMAGE_AIR_DOWN_LANDING', 'DAMAGE_AIR_FALL', 'DAMAGE_AIR_UP',
  'DAMAGE_AIR_FLY_FRONT', 'DAMAGE_AIR_FLY_BACK',
  'DAMAGE_REVENGE', 'DAMAGE_GRAPPLED_FRONT',
  'RIDING_HYPER_MODE',
  'PEPPER_RUN_READY', 'PEPPER_RUN', 'PEPPER_RUN_END',
  'PEPPER_RUN_JUMP_UP', 'PEPPER_RUN_JUMP_DOWN',
  'SPECIAL_ATTACK_1', 'SPECIAL_ATTACK_HYPER_1',
  'SPECIAL_ATTACK_2', 'SPECIAL_ATTACK_HYPER_2',
  'SPECIAL_ATTACK_3', 'SPECIAL_ATTACK_HYPER_3',
  'SPECIAL_ATTACK_4', 'SPECIAL_ATTACK_HYPER_4',
  'SPECIAL_ATTACK_SLOTB_1', 'SPECIAL_ATTACK_SLOTB_HYPER_1',
  'SPECIAL_ATTACK_SLOTB_2', 'SPECIAL_ATTACK_SLOTB_HYPER_2',
  'SPECIAL_ATTACK_SLOTB_3', 'SPECIAL_ATTACK_SLOTB_HYPER_3',
  'SPECIAL_ATTACK_SLOTB_4', 'SPECIAL_ATTACK_SLOTB_HYPER_4',
  'THROW_ITEM', 'INSTALL_ITEM',
  'RIDING_START', 'RIDING_ON', 'RIDING_OFF',
  'RIDING_WAIT_HABIT', 'RIDING_WAIT', 'RIDING_WALK',
  'RIDING_JUMP_UP', 'RIDING_JUMP_DOWN', 'RIDING_JUMP_LANDING',
  'RIDING_DASH', 'RIDING_DASH_END', 'RIDING_DASH_JUMP', 'RIDING_DASH_JUMP_LANDING',
  'RIDING_DAMAGE_FRONT', 'RIDING_DAMAGE_BACK', 'RIDING_DIE',
  'RIDING_ATTACK_Z', 'RIDING_JUMP_ATTACK_Z', 'RIDING_ATTACK_X',
  'RIDING_SPECIAL_ATTACK', 'RIDING_SPECIAL_MOVE',
] as const;

/** GUSI_END + 1 = 6（X2GameUnit.h:91 GUSI_END=5；X2GUUser.h:298）。哨兵非狀態 */
export const USI_BASE = 6;
type UsiName = `USI_${(typeof USI_NAMES)[number]}`;
/** 首狀態 DIE_FRONT = USI_BASE+1（C++：BASE 後首個枚舉再 +1）→ +1+i */
export const USI: Record<UsiName, number> = Object.fromEntries(
  USI_NAMES.map((n, i) => [`USI_${n}`, USI_BASE + 1 + i]),
) as Record<UsiName, number>;

/** 末狀態 +1（C++ USI_END；=6+1+81=88） */
export const USI_END = USI_BASE + 1 + USI_NAMES.length;

// ---------------------------------------------------------------------------
// §3/§4 狀態機核心（X2GUUser.cpp:7298-7460, 6278-6430；docs §4）
// ---------------------------------------------------------------------------

export interface StateCallbacks {
  StateInit?: () => void;
  StateStartFuture?: () => void;
  StateStart?: () => void;
  OnFrameMoveFuture?: (dt: number) => void;
  OnFrameMove?: (dt: number) => void;
  OnCameraMove?: (dt: number) => void;
  OnEventProcess?: () => void;
  StateEndFuture?: () => void;
  StateEnd?: () => void;
}

export interface StateChangeOptions {
  bDirectChange?: boolean;
}

export class StateMachine {
  readonly condition: UnitCondition = defaultUnitCondition();
  /** 目前狀態（m_StateList 的索引／USI 值） */
  currentState: number;
  private callbacks = new Map<number, StateCallbacks>();
  /** EnchantShock / Frozen 等拒絕遷移（X2GUUser.cpp:7298+ 開頭守衛） */
  changeBlocked = false;
  /** bDirectChange=true 時待重放的排隊幀數（flush m_Receive 近似） */
  pendingReplayFrames = 0;
  /** 呼叫端語義記錄（測試/除錯用） */
  readonly log: string[] = [];

  constructor(initialState: number) {
    this.currentState = initialState;
    this.condition.nextState = initialState;
  }

  register(stateId: number, cb: StateCallbacks): void {
    this.callbacks.set(stateId, cb);
  }

  /** X2GUUser.cpp:7298-7460：
   * 守衛拒絕 → 設 nextState/nextSubState → stateChangeNum++ →
   * bDirectChange 時 flush 排隊幀（此處記 pendingReplayFrames） */
  stateChange(target: number, opts: StateChangeOptions = {}): boolean {
    if (this.changeBlocked) return false;
    this.condition.nextState = target;
    this.condition.stateChangeNum += 1;
    if (opts.bDirectChange) this.pendingReplayFrames += 1;
    this.log.push(`change:${this.currentState}->${target}`);
    return true;
  }

  /** X2GUUser.cpp:6278-6430 DoStateEndStart：
   * syncData.stateChangeNum ≠ unitCondition.stateChangeNum →
   * StateEnd(舊) → 交換 → StateStart(新)、fStateTime 歸零 */
  doStateEndStart(syncStateChangeNum: number): boolean {
    if (syncStateChangeNum === this.condition.stateChangeNum) return false;
    const oldCbs = this.callbacks.get(this.currentState);
    oldCbs?.StateEnd?.();
    this.currentState = this.condition.nextState;
    this.condition.fStateTime = 0;
    const newCbs = this.callbacks.get(this.currentState);
    newCbs?.StateStart?.();
    this.log.push(`swap:${this.currentState}`);
    return true;
  }

  /** docs §4：DoFrameMoveFuture = OnFrameMoveFuture → OnEventProcess；
   * fStateTime 推進 */
  doFrameMoveFuture(dt: number): void {
    const cbs = this.callbacks.get(this.currentState);
    cbs?.OnFrameMoveFuture?.(dt);
    cbs?.OnEventProcess?.();
    this.condition.fStateTime += dt;
  }

  /** docs §4：DoFrameMove = OnFrameMove */
  doFrameMove(dt: number): void {
    this.callbacks.get(this.currentState)?.OnFrameMove?.(dt);
  }

  /** bDirectChange 排隊幀重放：每幀在「新狀態」下重放 DoFrameMoveFuture */
  flushReplayedFrames(): number {
    const n = this.pendingReplayFrames;
    for (let i = 0; i < n; i++) this.doFrameMoveFuture(1 / 60);
    this.pendingReplayFrames = 0;
    return n;
  }
}

// ---------------------------------------------------------------------------
// §9.1 連段鏈
// （X2ComboAndSkillChainSystem.cpp:15-70、X2GUUser.cpp:33862-33880/5956-5960、
//   X2GUAra.cpp:3935-3998）
// ---------------------------------------------------------------------------

export interface ChainEntry {
  /** iStateIdChained */
  stateID: number;
  skillID?: number;
  /** 0 = 一般（骨架序列串接的偏離點見頭部） */
  chainType?: number;
}

export interface ChainInfo extends ChainEntry {
  next?: ChainInfo;
  /** SetStateIdMatchedToChain 命中值（0 = 未命中） */
  matchedToChain: number;
}

export class ComboChainSystem {
  head?: ChainInfo;
  /** hyper 技能狀態表（aHyperSkillStateID / SlotB，X2GUUser.cpp:5919-5924） */
  normalSkillStateID: number[] = [];
  normalSkillStateIDSlotB: number[] = [];
  aHyperSkillStateID: number[] = [];
  aHyperSkillStateIDSlotB: number[] = [];

  /** CreateComboAndSkillChain（cpp:15-70）：解析 + ConnectNextChainInfo 串鏈 */
  createChain(entries: ChainEntry[]): void {
    this.head = undefined;
    let prev: ChainInfo | undefined;
    for (const e of entries) {
      const info: ChainInfo = { ...e, matchedToChain: 0 };
      if (prev) prev.next = info;
      else this.head = info;
      prev = info;
    }
  }

  /** GetPressedSkillState（X2GUUser.cpp:33862-33880）：
   * slot0-3 → aNormalSkillStateID[i]；slot4-7 → SlotB[i-4]；
   * hyper 時 → aHyperSkillStateID / SlotB */
  getPressedSkillState(slot: number, hyper: boolean): number {
    const i = slot & 3;
    const isSlotB = slot >= 4;
    if (hyper) return isSlotB ? (this.aHyperSkillStateIDSlotB[i] ?? 0) : (this.aHyperSkillStateID[i] ?? 0);
    return isSlotB ? (this.normalSkillStateIDSlotB[i] ?? 0) : (this.normalSkillStateID[i] ?? 0);
  }

  /** 按下技能鍵時（cpp:5956-5960）：ptrInfo->SetStateIdMatchedToChain(normalStateID) */
  setStateIdMatchedToChain(info: ChainInfo, normalStateID: number): void {
    info.matchedToChain = normalStateID;
  }

  /** 狀態啟動時 Reset（cpp:5552-5554） */
  resetChain(info: ChainInfo): void {
    info.matchedToChain = 0;
  }

  /** 遷移決策（X2GUAra.cpp:3935-3998）：
   * StateChange(matched ≠ 0 ? GetStateIdMatchedToChain() : GetStateIdChained()) */
  decideTransition(info: ChainInfo): number {
    return info.matchedToChain !== 0 ? info.matchedToChain : info.stateID;
  }
}


// ---------------------------------------------------------------------------
// §6.4 NPC AI 訊息面：STATE_CHANGE_TYPE + EVENT_PROCESS 規則求值
// （X2GUNPC.h:38-72 枚舉順序 1:1；X2GUNPC.cpp:27837 PushAIMessage、
//   CommonEventProcess :21061-21930；docs/physics/04 §6.4）
// ---------------------------------------------------------------------------

/** STATE_CHANGE_TYPE（X2GUNPC.h:38-72，數值 = 枚舉位次） */
export const SCT = {
  NO_CHANGE: 0,
  MOTION_END: 1,
  FOOT_ON_LINE_FALSE_DOWN: 2,
  FOOT_ON_LINE_TRUE: 3,
  POSITIVE_Y_SPEED: 4,
  NEGATIVE_Y_SPEED: 5,
  CONDITION_FUNCTION: 6,
  CONDITION_TABLE: 7,
  AI_MESSAGE_BEGIN: 8,
  AI_WAIT: 9,
  AI_WALK: 10,
  AI_DASH: 11,
  AI_JUMP: 12,
  AI_DOWN: 13,
  AI_JUMP_DIR: 14,
  AI_DOWN_DIR: 15,
  AI_DIR_CHANGE: 16,
  AI_FLY_FRONT: 17,
  AI_FLY_FRONT_UP: 18,
  AI_FLY_FRONT_DOWN: 19,
  AI_FLY_BACK: 20,
  AI_FLY_BACK_UP: 21,
  AI_FLY_BACK_DOWN: 22,
  AI_FLY_UP: 23,
  AI_FLY_DOWN: 24,
  AI_SELF_COMMAND_TRANSIT: 25,
  AI_MESSAGE_END: 26,
} as const;
export type Sct = (typeof SCT)[keyof typeof SCT];

/** `STATE_CHANGE_TYPE.SCT_*` 名字 → 值（lua 反編譯產物的 enum 引用形） */
const SCT_BY_NAME: Record<string, Sct> = Object.fromEntries(
  Object.entries(SCT).map(([k, v]) => [`SCT_${k}`, v as Sct]),
);

/** 訊息通道（CX2GUNPC 的 m_AIMessage / m_UnUseAIMessage / m_bAIIsRight /
 * m_pAI->m_PrevAIMessage；PushUnUseAIMessage 為群體 AI 的第二通道） */
export interface AiChannels {
  aiMessage: Sct;
  unUseAIMessage: Sct;
  aiIsRight: boolean;
  /** AI 側讀（physics/10 §6：DIR_CHANGE 間隔 gate 於 prev ∈ {WAIT,WALK,DASH}） */
  prevAIMessage: Sct;
}

export function aiChannels(): AiChannels {
  return { aiMessage: SCT.NO_CHANGE, unUseAIMessage: SCT.NO_CHANGE, aiIsRight: true, prevAIMessage: SCT.NO_CHANGE };
}

/** X2GUNPC.cpp:27837-27847：GetEnableDash()==false 時 DASH 降級 WALK */
export function pushAIMessage(ch: AiChannels, message: Sct, isRight: boolean, enableDash = true): void {
  if (!enableDash && message === SCT.AI_DASH) message = SCT.AI_WALK;
  ch.aiMessage = message;
  ch.aiIsRight = isRight;
}

/** X2GUNPC.cpp:27849：第二通道（群體 AI FORCED_MOVE → SELF_COMMAND_TRANSIT 同時入兩道） */
export function pushUnUseAIMessage(ch: AiChannels, message: Sct): void {
  ch.unUseAIMessage = message;
}

/** lua EVENT_PROCESS 一條規則（NPCEventProcessData，X2GUNPC.h:737-757） */
export interface EventProcessRule {
  type: Sct;
  /** 目標狀態（lua 第 2 元素 StateName → GetStateID 解析） */
  nextStateID: number;
  /** SCT_CONDITION_TABLE 第 3 元素（CT_* 表名，存於狀態表內） */
  conditionTableName?: string;
  /** SCT_CONDITION_FUNCTION 第 3 元素（按名呼叫的 lua 條件函式） */
  customCondition?: string;
}

/** CT_* 條件表（ConditionTableData，X2GUNPC.cpp:5846-5866 載入 key 1:1；
 * -1/false = 未設。RATE ≥ 100 → -1（:5860-5861，恆真不擲）） */
export interface ConditionTableData {
  intervalID: number;
  distanceToTarget: number;
  distanceOverTarget: number;
  targetAboveMe: boolean;
  targetBelowMe: boolean;
  animPlayCount: number;
  rate: number;
  smallThenYSpeed: number;
  stateTimeOver: number;
  animTimer: number;
}

export function defaultConditionTable(): ConditionTableData {
  return {
    intervalID: -1,
    distanceToTarget: -1,
    distanceOverTarget: -1,
    targetAboveMe: false,
    targetBelowMe: false,
    animPlayCount: -1,
    rate: -1,
    smallThenYSpeed: -1,
    stateTimeOver: -1,
    animTimer: -1,
  };
}

/** CommonEventProcess 的環境面（守衛 + 單位狀態 + 遷移副作用；由呼叫端實作） */
export interface EventProcessEnv {
  /** 守衛 1（:21287）：syncStateChangeNum ≠ unitCondition.stateChangeNum → return */
  pendingStateChange(): boolean;
  /** 守衛 2（:21291）：nowState == Wait && m_fCoolTime > 0 → return */
  waitCooling(): boolean;
  nowState: number;
  /** 當前朝向（WALK/FLY 同 state 時比對 bIsRight ≠ m_bAIIsRight，:21429） */
  isRight: boolean;
  /** DIR_CHANGE 前置的 stateParam.bAllowDirChange（:21256） */
  allowDirChange: boolean;
  isAnimEnd(): boolean;
  isOnSomething(): boolean;
  nowSpeedY: number;
  /** SCT_AI_DOWN 專用（CanDown 穿平台，:21494）；*_DIR 的 DOWN 不查此項 */
  canDown(): boolean;
  /** y -= LINE_RADIUS * 1.5（FALSE_DOWN / DOWN / DOWN_DIR） */
  dropDown(): void;
  setRight(v: boolean): void;
  stateChange(next: number): void;
  /** SCT_MOTION_END 觸發時 m_pAI->SetPrevAIMessage(NO_CHANGE)（:21416） */
  aiResetPrevMessage?(): void;
  /** SCT_CONDITION_TABLE 全 gates（interval/距離/RATE/ANIM 計數…，:21833+；
   * 完整實作屬 AI 行（physics/10）—— 以 hook 注入） */
  evalConditionTable?(rule: EventProcessRule): boolean;
  /** SCT_CONDITION_FUNCTION 按名呼叫（:21797） */
  evalCustomCondition?(name: string): boolean;
  /** m_bEnableCondtionTableEventProcess（:21837 false → continue 跳過 CT 規則） */
  conditionTableEnabled?: boolean;
}

function aiMatch(ch: AiChannels, t: Sct): boolean {
  return ch.aiMessage === t || ch.unUseAIMessage === t;
}

function aiClear(ch: AiChannels): void {
  ch.aiMessage = SCT.NO_CHANGE;
  ch.unUseAIMessage = SCT.NO_CHANGE;
}

/** AI_FLY_* 與 AI_WALK 同型（:21640+）：狀態或朝向有異才遷移 + 套朝向 */
function walkLikeFire(env: EventProcessEnv, ch: AiChannels, rule: EventProcessRule): boolean {
  if (rule.nextStateID !== env.nowState || env.isRight !== ch.aiIsRight) {
    env.setRight(ch.aiIsRight);
    env.stateChange(rule.nextStateID);
    return true;
  }
  return false;
}

/**
 * CommonEventProcess（X2GUNPC.cpp:21061-21930）：DIR_CHANGE 前置 → 守衛 →
 * 逐規則 switch。回傳本幀是否觸發至少一次 StateChange（C++ 迴圈不中斷，
 * AI 規則靠 clear 通道避免連發；後續非 AI 規則仍可能覆寫 nextState —— 忠實保留）。
 */
export function runEventProcess(
  rules: readonly EventProcessRule[],
  ch: AiChannels,
  env: EventProcessEnv,
): boolean {
  // :21251 DIR_CHANGE 前置（守衛之前；不 clear，持續強制朝向至 AI 改推新訊息）
  if (ch.aiMessage === SCT.AI_DIR_CHANGE && env.allowDirChange) {
    env.setRight(ch.aiIsRight);
  }
  if (env.pendingStateChange()) return false;
  if (env.waitCooling()) return false; // nowState==Wait && coolTime>0（:21291，呼叫端判定）
  let fired = false;
  for (const rule of rules) {
    switch (rule.type) {
      case SCT.MOTION_END: {
        if (env.isAnimEnd()) {
          env.stateChange(rule.nextStateID);
          env.aiResetPrevMessage?.();
          fired = true;
        }
        break;
      }
      case SCT.FOOT_ON_LINE_FALSE_DOWN: {
        if (!env.isOnSomething()) {
          env.dropDown();
          env.stateChange(rule.nextStateID);
          fired = true;
        }
        break;
      }
      case SCT.FOOT_ON_LINE_TRUE: {
        if (env.isOnSomething()) {
          env.stateChange(rule.nextStateID);
          fired = true;
        }
        break;
      }
      case SCT.POSITIVE_Y_SPEED: {
        if (env.nowSpeedY > 0) {
          env.stateChange(rule.nextStateID);
          fired = true;
        }
        break;
      }
      case SCT.NEGATIVE_Y_SPEED: {
        if (env.nowSpeedY <= 0) {
          env.stateChange(rule.nextStateID);
          fired = true;
        }
        break;
      }
      case SCT.AI_WAIT: {
        if (aiMatch(ch, rule.type)) {
          env.stateChange(rule.nextStateID);
          aiClear(ch);
          fired = true;
        }
        break;
      }
      case SCT.AI_WALK: {
        if (aiMatch(ch, rule.type)) {
          fired = walkLikeFire(env, ch, rule) || fired;
          aiClear(ch);
        }
        break;
      }
      case SCT.AI_DASH: {
        if (aiMatch(ch, rule.type)) {
          env.setRight(ch.aiIsRight);
          env.stateChange(rule.nextStateID);
          aiClear(ch);
          fired = true;
        }
        break;
      }
      case SCT.AI_JUMP: {
        if (aiMatch(ch, rule.type)) {
          env.stateChange(rule.nextStateID);
          aiClear(ch);
          fired = true;
        }
        break;
      }
      case SCT.AI_DOWN: {
        if (aiMatch(ch, rule.type) && env.canDown()) {
          env.dropDown();
          env.stateChange(rule.nextStateID);
          aiClear(ch);
          fired = true;
        }
        break;
      }
      case SCT.AI_JUMP_DIR: {
        if (aiMatch(ch, rule.type)) {
          env.setRight(ch.aiIsRight);
          env.stateChange(rule.nextStateID);
          aiClear(ch);
          fired = true;
        }
        break;
      }
      case SCT.AI_DOWN_DIR: {
        if (aiMatch(ch, rule.type)) {
          env.setRight(ch.aiIsRight);
          env.dropDown(); // 無 CanDown 查核（:21540+）
          env.stateChange(rule.nextStateID);
          aiClear(ch);
          fired = true;
        }
        break;
      }
      case SCT.AI_SELF_COMMAND_TRANSIT: {
        if (aiMatch(ch, rule.type)) {
          env.stateChange(rule.nextStateID);
          aiClear(ch);
          fired = true;
        }
        break;
      }
      case SCT.CONDITION_FUNCTION: {
        if (rule.customCondition && env.evalCustomCondition?.(rule.customCondition) === true) {
          env.stateChange(rule.nextStateID);
          fired = true;
        }
        break;
      }
      case SCT.CONDITION_TABLE: {
        if (env.conditionTableEnabled === false) continue;
        if (env.evalConditionTable?.(rule) === true) {
          env.stateChange(rule.nextStateID);
          fired = true;
        }
        break;
      }
      default: {
        // SCT_NO_CHANGE / SCT_AI_DIR_CHANGE（無規則案例）/ FLY_* 與 WALK 同型
        if (rule.type >= SCT.AI_FLY_FRONT && rule.type <= SCT.AI_FLY_DOWN && rule.type !== SCT.AI_DIR_CHANGE) {
          if (aiMatch(ch, rule.type)) {
            fired = walkLikeFire(env, ch, rule) || fired;
            aiClear(ch);
          }
        }
        break;
      }
    }
  }
  return fired;
}

/** lua EVENT_PROCESS → 規則陣列（X2GUNPC.cpp:5714-5730 positional 載入；
 * 反編譯產物第 1 元素為 `STATE_CHANGE_TYPE.SCT_*` enum 引用字串） */
export function eventProcessFromLua(
  entries: LuaTable,
  resolveStateId: (stateName: string) => number,
): EventProcessRule[] {
  const out: EventProcessRule[] = [];
  for (const k of Object.keys(entries).sort((a, b) => Number(a) - Number(b))) {
    const e = entries[k];
    if (e === null || typeof e !== 'object' || Array.isArray(e)) {
      throw new Error(`EVENT_PROCESS[${k}]: 需表元素`);
    }
    const arr = e as LuaTable;
    const rawType = arr['1'];
    let type: Sct;
    if (typeof rawType === 'number') {
      type = rawType as Sct;
    } else if (typeof rawType === 'string') {
      const pfx = 'STATE_CHANGE_TYPE.';
      const name = rawType.startsWith(pfx) ? rawType.slice(pfx.length) : rawType;
      const t = SCT_BY_NAME[name];
      if (t === undefined) throw new Error(`EVENT_PROCESS[${k}]: 未知 enum ${rawType}`);
      type = t;
    } else {
      throw new Error(`EVENT_PROCESS[${k}]: 第 1 元素需 enum`);
    }
    const stateName = arr['2'];
    if (typeof stateName !== 'string') throw new Error(`EVENT_PROCESS[${k}]: 第 2 元素需狀態名`);
    const rule: EventProcessRule = { type, nextStateID: resolveStateId(stateName) };
    const cond = arr['3'];
    if (typeof cond === 'string' && cond.length > 0) {
      if (type === SCT.CONDITION_TABLE) rule.conditionTableName = cond;
      else rule.customCondition = cond;
    }
    out.push(rule);
  }
  return out;
}

/** 狀態表內 CT_* 條件表 → ConditionTableData（X2GUNPC.cpp:5846-5866） */
export function conditionTableFromLua(t: LuaTable): ConditionTableData {
  const d = defaultConditionTable();
  const num = (k: string): number | undefined => (typeof t[k] === 'number' ? (t[k] as number) : undefined);
  const bool = (k: string): boolean | undefined => (typeof t[k] === 'boolean' ? (t[k] as boolean) : undefined);
  const v = num('EVENT_INTERVAL_ID');
  if (v !== undefined) d.intervalID = v;
  const dt = num('DISTANCE_TO_TARGET_NEAR');
  if (dt !== undefined) d.distanceToTarget = dt;
  const dov = num('DISTANCE_OVER_TARGET_NEAR');
  if (dov !== undefined) d.distanceOverTarget = dov;
  const ab = bool('TARGET_ABOVE_ME');
  if (ab !== undefined) d.targetAboveMe = ab;
  const be = bool('TARGET_BELOW_ME');
  if (be !== undefined) d.targetBelowMe = be;
  const ap = num('ANIM_PLAY_COUNT');
  if (ap !== undefined) d.animPlayCount = ap;
  const rate = num('RATE');
  if (rate !== undefined) d.rate = rate >= 100 ? -1 : rate; // :5860-5861
  const sy = num('SMALL_THEN_Y_SPEED');
  if (sy !== undefined) d.smallThenYSpeed = sy;
  const sto = num('STATE_TIME_OVER');
  if (sto !== undefined) d.stateTimeOver = sto;
  const at = num('ANIM_TIMER');
  if (at !== undefined) d.animTimer = at;
  return d;
}
