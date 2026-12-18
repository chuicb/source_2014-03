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
 * - USI_* 數值以 USI_BASE=1001 起連續編號（原版 = GUSI_END+1 起，
 *   GUSI_* 在 X2GUNPC 側，尚未解析實際數值）；
 * - KProtectedType 同步校驗、EnchantShock/Frozen 的實際判定源、
 *   m_Receive 真佇列重放 → 以旗標/計數近似；
 * - 連段鏈 ConnectNextChainInfo 原版依 COMBO_AND_SKILL_CHAIN_TYPE 語意串接，
 *   骨架為序列串接。
 */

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

export const USI_BASE = 1001; // 偏離點：原版 = GUSI_END + 1
type UsiName = `USI_${(typeof USI_NAMES)[number]}`;
export const USI: Record<UsiName, number> = Object.fromEntries(
  USI_NAMES.map((n, i) => [`USI_${n}`, USI_BASE + i]),
) as Record<UsiName, number>;

export const USI_END = USI_BASE + USI_NAMES.length;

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
