/**
 * 攻擊與連段（攻擊判定窗 · EVENT_PROCESS_TIME 宏 · Elsword 連段門檻 ·
 * 取消巨集 · 技能鍵管線）
 *
 * 規格：docs/physics/07-attack-combo.md
 * - §2.1 攻擊判定窗（X2GUUser.cpp:17916-17950，ATTACK_TIME# 開區間）、
 *   DAMAGEDATA_CHANGE_TIME 換傷害資料（X2GUElsword_SwordMan.cpp:4779/:36159）
 * - §7.3 EVENT_PROCESS_TIME 三時刻宏（X2GUUser.h:245-253 IF_STATE_CHANGE_ON_EX_STRUCT、
 *   解析 X2GUUser.cpp:13702/14551、上限 10 組 h:3837）
 * - §2.3/§8.1 Elsword 連段門檻（X2GUElsword_SwordMan.cpp:7476 ComboZ1、
 *   :7537/:7608/:7682/:7758/:7830 Z2-Z4/X1/X2、:7996 DashComboZ1…）
 *   —— 0.27/0.4/0.366/0.333… 為 C++ 硬編，lua 無
 * - §2.4 技能鍵管線（X2GUUser.cpp:20904 CommonSpecialAttackEventProcess、
 *   X2GUElsword_SwordMan.cpp:4965/5001/5207/5255、X2GUUser.h:4196-4199 陣列）
 * - §3 取消巨集（X2GUUser.h:82-176）
 *
 * 骨架偏離點（roadmap 補齊）：
 * - SpecialAttackEventProcess 的 SkillTemplet 查詢（09 §3）/ CheckSkillUseCondition /
 *   PVP 白名單 / hyper stone / memo 減 CD → 以輸入欄與 hook 近似；
 * - bEventFlagList 存 stateParam 隨 FrameData 同步的語意 → 以本幀陣列表近似；
 * - 職業變體門檻（ETK/ELK/ERS…）留表驅動佔位，Elsword 原生先行。
 */

// ---------------------------------------------------------------------------
// §2.1 攻擊判定窗（ATTACK_TIME#，animTime 嚴格開區間）
// ---------------------------------------------------------------------------

export interface AttackTimeWindow {
  start: number;
  end: number;
}

/** 對每個 m_vecAttackTime[i]：animTime > start && animTime < end → DamageCheck */
export function activeAttackWindows(windows: AttackTimeWindow[], animTime: number): number[] {
  const out: number[] = [];
  windows.forEach((w, i) => {
    if (animTime > w.start && animTime < w.end) out.push(i);
  });
  return out;
}

export interface DamageDataChangePoint {
  time: number;
  damageDataName: string;
}

/** DAMAGEDATA_CHANGE_TIME：時刻到了換 m_DamageData（:36159 SetDamageData） */
export function currentDamageDataName(
  baseName: string,
  changes: DamageDataChangePoint[],
  animTime: number,
): string {
  let name = baseName;
  for (const c of changes) if (animTime >= c.time) name = c.damageDataName;
  return name;
}

// ---------------------------------------------------------------------------
// §7.3 EVENT_PROCESS_TIME 三時刻宏
// ---------------------------------------------------------------------------

export interface EventProcessTime {
  keyInputStart: number;
  keyInputEnd: number;
  stateChange: number;
}

/** X2GUUser.h:245-253 IF_STATE_CHANGE_ON_EX_STRUCT：
 * if (flag && animTime > stateChange) → StateChange + flag=false
 * else if (keyInput && start ≤ animTime < end) → flag=true
 * 回傳是否觸發換狀態。 */
export function eventProcessOnEx(
  flags: boolean[],
  flagIndex: number,
  time: EventProcessTime,
  animTime: number,
  keyInput: boolean,
): number | null {
  if (flags[flagIndex] && animTime > time.stateChange) {
    flags[flagIndex] = false;
    return flagIndex; // 呼叫端以 stateChange 表決定目標（骨架回傳 flagIndex）
  }
  if (keyInput && animTime >= time.keyInputStart && animTime < time.keyInputEnd) {
    flags[flagIndex] = true;
  }
  return null;
}

// ---------------------------------------------------------------------------
// §2.3/§8.1 Elsword 連段門檻（C++ 硬編）
// ---------------------------------------------------------------------------

export interface ComboStepRule {
  /** 預輸入緩衝窗（oneZ/oneX 且 animTime ≤ bufferWindow → flag） */
  bufferWindow?: number;
  /** 直接接段窗：bufferWindow < animTime ≤ directWindow → 立即換段 */
  directWindow?: number;
  /** flag 釋放：flag && animTime > releaseAt → 換段（常 = bufferWindow） */
  releaseAt?: number;
  /** 自動接續（§8.1「自動接續」欄，無需輸入/flag）：animTime > t → 換段 */
  autoContinueAt?: number;
  /** 下一段狀態（Z1→Z2…） */
  nextState?: number;
  /** 反向 pure 鍵取消預輸入（bEventFlagList[0] = false） */
  reverseCancelsBuffer?: boolean;
  /** 動畫盡 → WAIT + CanNotAttackTime */
  endState: number;
  /** 收尾門檻（§8.1「收尾」欄，animTime > endAt → endState；缺省=動畫盡） */
  endAt?: number;
}

/** Elsword 原生門檻（§8.1；stateID 由呼叫端以 USI/ESSI 表提供） */
export interface ComboChainRules {
  z1: ComboStepRule;
  z2: ComboStepRule;
  z3: ComboStepRule;
  z4: ComboStepRule;
  x1: ComboStepRule;
  x2: ComboStepRule;
}

export interface ComboInput {
  oneZ: boolean;
  oneX: boolean;
  /** 方向 pure（反向取消用，骨架以 pureLeft/Right 概念值） */
  reverseDirection?: boolean;
  isAnimationEnd: boolean;
}

export interface ComboDecision {
  stateChange?: number;
  clearBufferFlag?: boolean;
  setBufferFlag?: boolean;
  canNotAttackTime?: number;
}

/** ComboZ1EventProcess 決策鏈（X2GUElsword_SwordMan.cpp:7476，§2.3 順序 1:1） */
export function evalComboStep(
  rule: ComboStepRule,
  animTime: number,
  input: ComboInput,
  bufferFlag: boolean,
  keys: { attack: 'oneZ' | 'oneX' },
): ComboDecision {
  const pressed = input[keys.attack];
  // ① 反向 pure 鍵 → 取消預輸入
  if (rule.reverseCancelsBuffer && input.reverseDirection && bufferFlag) {
    return { clearBufferFlag: true };
  }
  // ② 預輸入緩衝
  if (rule.bufferWindow !== undefined && pressed && animTime <= rule.bufferWindow) {
    return { setBufferFlag: true };
  }
  // ③ 視窗內直接接段
  if (
    rule.directWindow !== undefined && pressed
    && animTime > (rule.bufferWindow ?? 0) && animTime <= rule.directWindow
  ) {
    return { stateChange: rule.nextState };
  }
  // ④ 緩衝釋放
  if (rule.releaseAt !== undefined && bufferFlag && animTime > rule.releaseAt) {
    return { stateChange: rule.nextState, clearBufferFlag: true };
  }
  // ⑤ 自動接續（Z3 >0.333、X1 >0.43… §8.1）
  if (rule.autoContinueAt !== undefined && animTime > rule.autoContinueAt) {
    return { stateChange: rule.nextState };
  }
  // ⑥ 收尾（動畫盡或 endAt）
  if (input.isAnimationEnd || (rule.endAt !== undefined && animTime > rule.endAt)) {
    return { stateChange: rule.endState, canNotAttackTime: 0.1 };
  }
  return {};
}

/** §8.1 Elsword 門檻表（數值直譯；stateID 佔位由呼叫端傳入） */
export function elswordComboRules(states: {
  Z2: number; Z3: number; Z4: number; X2: number; X3: number; WAIT: number;
}): ComboChainRules {
  return {
    z1: {
      bufferWindow: 0.27, directWindow: 0.4, releaseAt: 0.27,
      reverseCancelsBuffer: true, nextState: states.Z2, endState: states.WAIT,
    },
    z2: {
      // §8.1：oneZ ≤0.366 → flag；>0.366 → Z3（釋放即接，無直接段窗）
      bufferWindow: 0.366, releaseAt: 0.366,
      nextState: states.Z3, endState: states.WAIT,
    },
    z3: { autoContinueAt: 0.333, nextState: states.Z4, endState: states.WAIT },
    z4: { endAt: 0.7, endState: states.WAIT },
    x1: { autoContinueAt: 0.43, nextState: states.X2, endState: states.WAIT },
    x2: { bufferWindow: 0.5, directWindow: 0.5, releaseAt: 0.5, nextState: states.X3, endState: states.WAIT },
  };
}

// ---------------------------------------------------------------------------
// §3 取消巨集（X2GUUser.h:82-176）：else if 鏈謂詞
// ---------------------------------------------------------------------------

export const CancelMacro = {
  /** WALK_CANCEL_AFTER(t)：animTime > t 且純方向鍵 */
  walkAfter: (animTime: number, t: number, pureDirection: boolean): boolean =>
    animTime > t && pureDirection,
  /** SKILL_CANCEL_AFTER(t)：animTime > t 且 SpecialAttackEventProcess() */
  skillAfter: (animTime: number, t: number, skillPressed: boolean): boolean =>
    animTime > t && skillPressed,
  /** ATTACK_CANCEL_AFTER(t) */
  attackAfter: (animTime: number, t: number, attackPressed: boolean): boolean =>
    animTime > t && attackPressed,
};

// ---------------------------------------------------------------------------
// §2.4 技能鍵管線（CommonSpecialAttackEventProcess 骨架）
// ---------------------------------------------------------------------------

/** oneA/S/D/C → slot0-3；oneQ/W/E/R → slot4-7（B 側展開槽） */
export const SKILL_KEY_TO_SLOT: Record<string, number> = {
  oneA: 0, oneS: 1, oneD: 2, oneC: 3,
  oneQ: 4, oneW: 5, oneE: 6, oneR: 7,
};

export interface SkillPipelineInput {
  /** 每幀一次閘（m_bSpecialAttackEventProcessedAtThisFrame） */
  processedAtThisFrame: boolean;
  isCanNotInput: boolean;
  /** 按下的技能鍵（SKILL_KEY_TO_SLOT 的 key；無 → null） */
  pressedKey?: string;
  coolTimeLeft: number;
  mp: number;
  mpConsume: number;
  /** 當前覺醒中（GetRemainHyperModeTime() > 0） */
  hyperMode: boolean;
  /** SpecialAttackNoStageChange 硬編例外（SI_A_ES_ENDURANCE…） */
  noStageChange?: boolean;
}

export interface SkillPipelineResult {
  used: boolean;
  consumeMp?: number;
  setCoolTime?: number;
  /** 目標 USI_SPECIAL_ATTACK_*（noStageChange 時 undefined） */
  targetState?: number;
}

/** X2GUUser.h:4196-4199 陣列語意：普通/覺醒 × 主槽/SlotB */
export function skillStateIdForSlot(
  slot: number,
  hyper: boolean,
  usi: {
    normal: number[]; // USI_SPECIAL_ATTACK_1..4
    hyperArr: number[]; // USI_SPECIAL_ATTACK_HYPER_1..4
    slotB: number[]; // USI_SPECIAL_ATTACK_SLOTB_1..4
    slotBHyper: number[]; // USI_SPECIAL_ATTACK_SLOTB_HYPER_1..4
  },
): number {
  const i = slot & 3;
  const isSlotB = slot >= 4;
  if (hyper) return isSlotB ? usi.slotBHyper[i] : usi.hyperArr[i];
  return isSlotB ? usi.slotB[i] : usi.normal[i];
}

/** CommonSpecialAttackEventProcess 骨架決策（X2GUUser.cpp:20904） */
export function specialAttackEventProcess(
  input: SkillPipelineInput,
  usi: Parameters<typeof skillStateIdForSlot>[2],
  coolTimeSet: number,
): SkillPipelineResult {
  if (input.processedAtThisFrame || input.isCanNotInput) return { used: false };
  if (!input.pressedKey || !(input.pressedKey in SKILL_KEY_TO_SLOT)) return { used: false };
  const slot = SKILL_KEY_TO_SLOT[input.pressedKey];
  // CD / MP 檢查（提示字由呼叫端 UI 層負責）
  if (input.coolTimeLeft > 0 || input.mp < input.mpConsume) return { used: false };
  if (input.noStageChange) {
    // SpecialAttackNoStageChange==true：已處理、跳過 StateChange（:5207/:5255）
    return { used: true, consumeMp: input.mpConsume, setCoolTime: coolTimeSet };
  }
  return {
    used: true,
    consumeMp: input.mpConsume,
    setCoolTime: coolTimeSet,
    targetState: skillStateIdForSlot(slot, input.hyperMode, usi),
  };
}
