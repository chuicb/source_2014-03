/**
 * CX2GUNPCAI 主 AI —— Targeting + Moving → SCT_AI_* 訊息（producer 端）
 *
 * 規格：docs/physics/10-ai-path-camera.md §3（3.1 AIData/lua 鍵、3.2
 * OnFrameMove 三分支、3.3 Targeting 共通流程、3.4 Moving）與 §6 移植對應；
 * 原碼（倉內本地 X2Lib）：
 * - X2GUNPCAI.h:5-121（TargetData/ChaseMoveData/PatrolMoveData/EscapeMoveData/
 *   EscapeCondition 預設）、X2NPCAI.h:35-50（TARGET_PRIORITY 枚舉）
 * - cpp:133-408 LoadAIDataFromLUA（clamp near≤8000/range≤9000/lost≤10000、
 *   heightLimit lua 預設 100、LINE_END_RANGE 預設 LINE_RADIUS×1.5、
 *   ESCAPE_CONDITION 補 0：rate/myHp/range 任一非 0 → 0 分別補 100/100/10000）
 * - cpp:860-1117 TargetingNPC（flee 解除→interval→success→preserve→escape
 *   條件→priority pick→nearRange 即中）
 * - cpp:1237-1970 Moving（dest 決定/線組棄置 :1253、patrol 漫遊、
 *   random jump :1383、FollowTargetPath :1530、switch :1558、
 *   walk/dash 切換 :1851-1880、DIR_CHANGE gate :1570-1615）
 * - 配套：stateMachine.ts SCT 訊息面（consumer）、pathfinder.ts followTargetPath
 *
 * 骨架偏離點（roadmap 補齊）：
 * - 只走 OnFrameMove 分支③（manual targeting func / group AI / INIT_SUB_AI /
 *   AI_FLY 未實作）；attacker→flee（:860）無 attacker 佇列 → 省略；
 * - EscapeTargetPath 不在 port pathfinder（physics/10 §4 roadmap）→
 *   flee 以「反向 dest + followTargetPath」近似；
 * - TARGET_HEIGHT_LIMIT 載入但本建置未使用（grep 僅 :158/:290 載入點）→ 同義保留；
 * - patrol 漫遊簡化為 pivot ± range 往返（原版 :1332-1368 邊端 nextLine/
 *   beforeLine 判定未搬）；patrolBeginRate 在無目標時擲；
 * - random jump（:1383-1445）實作 chase/flee 段；pathfinder 驅動的
 *   MS_JUMP/MS_DOWN 仍照 §3.4 step5 發訊。
 */

import { LINE_RADIUS, type Vec3 } from '../game/linemap.js';
import {
  followTargetPath,
  MOVESTATE,
  type PathQuery,
  type PathResult,
} from '../game/pathfinder.js';
import {
  SCT,
  aiChannels,
  pushAIMessage,
  type AiChannels,
  type Sct,
} from '../game/stateMachine.js';
import type { LuaTable } from '../data/luaTable.js';

// ---------------------------------------------------------------------------
// §3.1 AIData 結構與 lua 載入（X2GUNPCAI.h:5-121、cpp:133-408）
// ---------------------------------------------------------------------------

/** TARGET_PRIORITY（X2NPCAI.h:35-50 順序 1:1；lua 值形如 `TP_LOW_HP_FIRST`） */
export const TP = {
  RANDOM: 0,
  ONLY_ONE: 1,
  HIGH_LEVEL_FIRST: 2,
  LOW_LEVEL_FIRST: 3,
  HIGH_HP_FIRST: 4,
  LOW_HP_FIRST: 5,
  NEAR_FIRST: 6,
  FAR_FIRST: 7,
} as const;
export type TargetPriority = (typeof TP)[keyof typeof TP];

const TP_BY_NAME: Record<string, TargetPriority> = Object.fromEntries(
  Object.entries(TP).map(([k, v]) => [`TP_${k}`, v as TargetPriority]),
);

export interface TargetData {
  /** MANUAL_TARGETING_FUNC（OnFrameMove 分支①，骨架未實作 → 存字串） */
  manualTargetingFunc: string;
  targetNPC: boolean;
  priority: TargetPriority;
  targetInterval: number;
  /** lua 預設 100（cpp:158；h:12 的 C++ 預設 1000 不套用於 lua 路徑） */
  heightLimit: number;
  nearRange: number;
  range: number;
  lostRange: number;
  successRate: number;
  attackTargetRate: number;
  preserveLastTargetRate: number;
}

export interface ChaseMoveData {
  moveSplitRange: number;
  destGap: number;
  moveGap: number;
  dirChangeInterval: number;
  walkInterval: number;
  nearWalkRate: number;
  farWalkRate: number;
  jumpInterval: number;
  upJumpRate: number;
  upDownRate: number;
  downJumpRate: number;
  downDownRate: number;
  lineEndDetectRange: number;
  onlyThisLineGroup: boolean;
}

export interface PatrolMoveData {
  patrolBeginRate: number;
  patrolRange: number;
  patrolCoolingTime: number;
  onlyThisLineGroup: boolean;
}

export interface EscapeMoveData {
  moveSplitRange: number;
  escapeGap: number;
  walkInterval: number;
  nearWalkRate: number;
  farWalkRate: number;
  jumpInterval: number;
  upJumpRate: number;
  upDownRate: number;
  downJumpRate: number;
  downDownRate: number;
  lineEndDetectRange: number;
}

export interface EscapeCondition {
  escapeRate: number;
  /** HP 百分比門檻 */
  myHP: number;
  escapeRange: number;
  flagTrue: number;
}

export interface AIData {
  target: TargetData;
  chase: ChaseMoveData;
  patrol: PatrolMoveData;
  escape: EscapeMoveData;
  escapeCondition: EscapeCondition;
}

function defaultLineEnd(): number {
  return LINE_RADIUS * 1.5; // cpp:206 預設
}

function num(t: LuaTable | undefined, k: string, dflt: number): number {
  const v = t?.[k];
  return typeof v === 'number' ? v : dflt;
}
function bool(t: LuaTable | undefined, k: string, dflt: boolean): boolean {
  const v = t?.[k];
  return typeof v === 'boolean' ? v : dflt;
}
function sub(t: LuaTable | undefined, k: string): LuaTable | undefined {
  const v = t?.[k];
  return v !== null && typeof v === 'object' ? (v as LuaTable) : undefined;
}

/** INIT_AI 表 → AIData（LoadAIDataFromLUA :133-408；INIT_SUB_AI/AI_FLY 未實作） */
export function loadAIDataFromLua(initAi: LuaTable): AIData {
  const tt = sub(initAi, 'TARGET');
  const tc = sub(initAi, 'CHASE_MOVE');
  const tp = sub(initAi, 'PATROL_MOVE');
  const te = sub(initAi, 'ESCAPE_MOVE');
  const tx = sub(initAi, 'ESCAPE_CONDITION');

  // TARGET_PRIORITY：反編譯產物為 `TARGET_PRIORITY.TP_*` 哨兵字串（檔內無 enum 表）
  let priority: TargetPriority = TP.RANDOM;
  const rawPri = tt?.TARGET_PRIORITY;
  if (typeof rawPri === 'number') priority = rawPri as TargetPriority;
  else if (typeof rawPri === 'string') {
    const pfx = 'TARGET_PRIORITY.';
    const name = rawPri.startsWith(pfx) ? rawPri.slice(pfx.length) : rawPri;
    const p = TP_BY_NAME[name];
    if (p !== undefined) priority = p;
  }

  const target: TargetData = {
    manualTargetingFunc: typeof tt?.MANUAL_TARGETING_FUNC === 'string' ? tt.MANUAL_TARGETING_FUNC : '',
    targetNPC: bool(tt, 'TARGET_NPC', false),
    priority,
    targetInterval: num(tt, 'TARGET_INTERVAL', 0),
    heightLimit: num(tt, 'TARGET_HEIGHT_LIMIT', 100), // cpp:158
    nearRange: Math.min(num(tt, 'TARGET_NEAR_RANGE', 0), 8000), // cpp:163
    range: Math.min(num(tt, 'TARGET_RANGE', 0), 9000), // cpp:167
    lostRange: Math.min(num(tt, 'TARGET_LOST_RANGE', 0), 10000), // cpp:171
    successRate: num(tt, 'TARGET_SUCCESS_RATE', 0),
    attackTargetRate: num(tt, 'ATTACK_TARGET_RATE', 0),
    preserveLastTargetRate: num(tt, 'PRESERVE_LAST_TARGET_RATE', 0),
  };

  const chase: ChaseMoveData = {
    moveSplitRange: num(tc, 'MOVE_SPLIT_RANGE', 0),
    destGap: num(tc, 'DEST_GAP', 0),
    moveGap: num(tc, 'MOVE_GAP', 0),
    dirChangeInterval: num(tc, 'DIR_CHANGE_INTERVAL', 0),
    walkInterval: num(tc, 'WALK_INTERVAL', 0),
    nearWalkRate: num(tc, 'NEAR_WALK_RATE', 0),
    farWalkRate: num(tc, 'FAR_WALK_RATE', 0),
    jumpInterval: num(tc, 'JUMP_INTERVAL', 0),
    upJumpRate: num(tc, 'UP_JUMP_RATE', 0),
    upDownRate: num(tc, 'UP_DOWN_RATE', 0),
    downJumpRate: num(tc, 'DOWN_JUMP_RATE', 0),
    downDownRate: num(tc, 'DOWN_DOWN_RATE', 0),
    lineEndDetectRange: num(tc, 'LINE_END_RANGE', defaultLineEnd()),
    onlyThisLineGroup: bool(tc, 'ONLY_THIS_LINE_GROUP', false),
  };

  const patrol: PatrolMoveData = {
    patrolBeginRate: num(tp, 'PATROL_BEGIN_RATE', 0),
    patrolRange: num(tp, 'PATROL_RANGE', 0),
    patrolCoolingTime: num(tp, 'PATROL_COOL_TIME', 0),
    onlyThisLineGroup: bool(tp, 'ONLY_THIS_LINE_GROUP', false),
  };

  const escape: EscapeMoveData = {
    moveSplitRange: num(te, 'MOVE_SPLIT_RANGE', 0),
    escapeGap: num(te, 'ESCAPE_GAP', 0),
    walkInterval: num(te, 'WALK_INTERVAL', 0),
    nearWalkRate: num(te, 'NEAR_WALK_RATE', 0),
    farWalkRate: num(te, 'FAR_WALK_RATE', 0),
    jumpInterval: num(te, 'JUMP_INTERVAL', 0),
    upJumpRate: num(te, 'UP_JUMP_RATE', 0),
    upDownRate: num(te, 'UP_DOWN_RATE', 0),
    downJumpRate: num(te, 'DOWN_JUMP_RATE', 0),
    downDownRate: num(te, 'DOWN_DOWN_RATE', 0),
    lineEndDetectRange: num(te, 'LINE_END_RANGE', defaultLineEnd()),
  };

  const escapeCondition: EscapeCondition = {
    escapeRate: num(tx, 'RATE', 0),
    myHP: num(tx, 'MY_HP', 0),
    escapeRange: num(tx, 'ESCAPE_RANGE', 0),
    flagTrue: num(tx, 'FLAG_TRUE', -1),
  };
  // ESCAPE_CONDITION 補 0（cpp:194-210：任一非 0 → 0 值分別補 100/100/10000）
  if (escapeCondition.escapeRate !== 0 || escapeCondition.myHP !== 0 || escapeCondition.escapeRange !== 0) {
    if (escapeCondition.escapeRate === 0) escapeCondition.escapeRate = 100;
    if (escapeCondition.myHP === 0) escapeCondition.myHP = 100;
    if (escapeCondition.escapeRange === 0) escapeCondition.escapeRange = 10000;
  }

  return { target, chase, patrol, escape, escapeCondition };
}

// ---------------------------------------------------------------------------
// §3.3 Targeting（TargetingNPC 共通流程，cpp:860-1117；doc §3.3 步 1-8）
// ---------------------------------------------------------------------------

export interface TargetCandidate {
  uid: number;
  pos: Vec3;
  hp: number;
  level: number;
}

export interface AiSelf {
  pos: Vec3;
  lineIndex: number;
  footOnLine: boolean;
  isRight: boolean;
  /** 當前 HP 百分比（0-100，ESCAPE_CONDITION.MY_HP 比對） */
  hpRatio: number;
}

export interface TargetingState {
  target: TargetCandidate | null;
  fleeing: boolean;
  lostTarget: boolean;
  elapsedAfterLastTargeting: number;
}

export function targetingState(): TargetingState {
  return { target: null, fleeing: false, lostTarget: false, elapsedAfterLastTargeting: 0 };
}

const distSq = (a: Vec3, b: Vec3): number =>
  (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;

/** priority pick（cpp:999-1055 switch 1:1；LOW_HP/FAR 保留原碼比較符並註記） */
export function pickByPriority(
  priority: TargetPriority,
  candidates: readonly TargetCandidate[],
  selfPos: Vec3,
  rand: () => number,
): TargetCandidate | null {
  let picked: TargetCandidate | null = null;
  let pickedDistSq = 0;
  for (const c of candidates) {
    const d2 = distSq(c.pos, selfPos);
    switch (priority) {
      case TP.HIGH_LEVEL_FIRST:
        if (picked === null || c.level > picked.level) picked = c;
        break;
      case TP.LOW_LEVEL_FIRST:
        if (picked === null || c.level < picked.level) picked = c;
        break;
      case TP.HIGH_HP_FIRST:
        if (picked === null || c.hp > picked.hp) picked = c;
        break;
      case TP.LOW_HP_FIRST:
        // 原碼 :1027 為 `>`（與 HIGH 同，上游疑似 bug）→ 忠實保留
        if (picked === null || c.hp > picked.hp) picked = c;
        break;
      case TP.NEAR_FIRST:
        if (picked === null || d2 < pickedDistSq) {
          pickedDistSq = d2;
          picked = c;
        }
        break;
      case TP.FAR_FIRST:
        // 原碼 :1043 同為 `<`（與 NEAR 同，上游疑似 bug）→ 忠實保留
        if (picked === null || d2 < pickedDistSq) {
          pickedDistSq = d2;
          picked = c;
        }
        break;
      case TP.RANDOM:
        if (rand() * 100 < 50 || picked === null) picked = c;
        break;
      case TP.ONLY_ONE:
        if (picked === null) picked = c;
        break;
      default:
        break;
    }
  }
  return picked;
}

/**
 * Targeting 主流程（doc §3.3 步 2-8；步 1 attacker→flee 省略 —— 見頭部偏離點）。
 * 註：targetSuccessRate=0 時 `rand*100 ≥ 0` 恆成立 → 永不重新 acquisition
 * （原碼 :911 同義；real lua 皆設 100）。
 */
export function targeting(
  st: TargetingState,
  data: AIData,
  self: AiSelf,
  candidates: readonly TargetCandidate[],
  rand: () => number,
  dt: number,
): void {
  const t = data.target;
  // 步 2：flee 中 → 脫離 escapeGap² 解除 flee + ResetTarget（doc §3.3 步 2，:878）
  if (st.fleeing && st.target !== null) {
    if (distSq(st.target.pos, self.pos) > data.escape.escapeGap * data.escape.escapeGap) {
      st.target = null;
      st.fleeing = false;
    }
    return; // flee 中只 revalidate
  }
  // 步 3：targetInterval 門檻 → 只 revalidate（:892-901）
  st.elapsedAfterLastTargeting += dt;
  if (st.elapsedAfterLastTargeting < t.targetInterval) {
    if (st.target !== null && distSq(st.target.pos, self.pos) > t.lostRange * t.lostRange) {
      st.target = null;
      st.lostTarget = true;
    }
    return;
  }
  st.elapsedAfterLastTargeting = 0;
  // 步 4：successRate 擲（:904-911）
  if (rand() * 100 >= t.successRate) return;
  // 步 5：舊目標未死且 lostRange 內 → preserveLastTargetRate 機率續留（:927-930）
  if (st.target !== null) {
    const inLost = distSq(st.target.pos, self.pos) <= t.lostRange * t.lostRange;
    if (inLost && rand() * 100 <= t.preserveLastTargetRate) return;
    st.target = null;
    st.lostTarget = true;
  }
  // 步 8：視野過濾（range；nearRange 即中原碼 :975 非平方 → 忠實保留）
  const visible = candidates.filter((c) => {
    const d2 = distSq(c.pos, self.pos);
    if (d2 <= t.range * t.range) return true;
    return d2 < t.nearRange;
  });
  // 步 7：priority pick（:999-1055）
  const picked = pickByPriority(t.priority, visible, self.pos, rand);
  // 步 6：ESCAPE_CONDITION（hpRate ≤ myHp ∧ rand ≤ escapeRate）→ flee（:1087-1099）
  if (picked !== null && data.escapeCondition.escapeRate > 0 &&
      self.hpRatio <= data.escapeCondition.myHP &&
      rand() * 100 <= data.escapeCondition.escapeRate) {
    // flee 目標 = escapeRange 內最近候選（:961-971 pFleePicked 語意）
    let fleePick: TargetCandidate | null = null;
    let fleeD2 = 0;
    const er2 = data.escapeCondition.escapeRange * data.escapeCondition.escapeRange;
    for (const c of candidates) {
      const d2 = distSq(c.pos, self.pos);
      if (d2 < er2 && (fleePick === null || d2 < fleeD2)) {
        fleeD2 = d2;
        fleePick = c;
      }
    }
    if (fleePick !== null) {
      st.target = fleePick;
      st.fleeing = true;
      st.lostTarget = false;
      return;
    }
  }
  st.target = picked;
  st.lostTarget = picked === null;
  st.fleeing = false;
}

// ---------------------------------------------------------------------------
// §3.4 Moving（cpp:1237-1970；doc §3.4 步 1-6）
// ---------------------------------------------------------------------------

export interface MovingState {
  /** walk/dash 切換計時（:1851 m_fElapsedTimeAfterLastWalkRunUpdate） */
  walkRunTimer: number;
  /** DIR_CHANGE 間隔計時（:1574 m_fElapsedTimeAfterLastDirChange） */
  dirChangeTimer: number;
  /** random jump 計時（:1385 m_fElapsedTimeAfterLastRandomJump） */
  randomJumpTimer: number;
  /** patrol 漫遊（簡化 pivot ± range 往返，見頭部偏離點） */
  patrolling: boolean;
  patrolPivot: Vec3 | null;
  patrolDir: 1 | -1;
  patrolCooling: number;
}

export function movingState(): MovingState {
  return {
    walkRunTimer: 0,
    dirChangeTimer: 0,
    randomJumpTimer: 0,
    patrolling: false,
    patrolPivot: null,
    patrolDir: 1,
    patrolCooling: 0,
  };
}

export interface MovingEnv {
  data: AIData;
  lines: PathQuery['lines'];
  channels: AiChannels;
  enableDash: boolean;
  /** TargetingState.fleeing（C++ Moving 讀 m_bFleeing） */
  fleeing: boolean;
  /** 可注入（測試決定性；預設 followTargetPath） */
  pathFn?: (q: PathQuery, rand: () => number) => PathResult;
}

function pushSent(ch: AiChannels, msg: Sct, isRight: boolean, enableDash: boolean): Sct {
  pushAIMessage(ch, msg, isRight, enableDash);
  ch.prevAIMessage = msg; // SetPrevAIMessage（SEND_AI_MESSAGE 同義）
  return msg;
}

/**
 * Moving 主流程 → 推 SCT_AI_* 進 channels，回傳本幀發出的訊息。
 * doc §3.4：dest 決定 → 線組棄置 → random jump → pathfinder → switch →
 * walk/dash 切換 → patrol 進出。
 */
export function moving(
  st: MovingState,
  env: MovingEnv,
  self: AiSelf,
  target: TargetCandidate | null,
  rand: () => number,
  dt: number,
): Sct {
  const { data, channels, lines } = env;
  const pathFn = env.pathFn ?? ((q, r) => followTargetPath(q, r));

  // -- dest 決定（patrol / flee / chase） ---------------------------------
  let dest: Vec3 = self.pos;
  let destGap = data.chase.destGap;
  let moveGap = data.chase.moveGap;
  let stayOnGroup = data.chase.onlyThisLineGroup;
  if (st.patrolling || target === null) {
    // 步 2：patrol 漫遊（簡化 pivot ± range；邊端判定 :1332-1368 未搬）
    if (st.patrolPivot === null) st.patrolPivot = self.pos;
    if (st.patrolCooling > 0) {
      st.patrolCooling -= dt;
      dest = st.patrolPivot;
    } else {
      const px = st.patrolPivot[0];
      const pz = st.patrolPivot[2];
      const r = data.patrol.patrolRange;
      dest = [px + st.patrolDir * r, self.pos[1], pz];
      const atEnd = Math.abs(self.pos[0] - px) > r - 30;
      const overshoot = Math.abs(dest[0] - self.pos[0]) < 30 || atEnd;
      if (overshoot && Math.abs(self.pos[0] - px) >= r - 30) {
        st.patrolDir = st.patrolDir === 1 ? -1 : 1;
        st.patrolCooling = data.patrol.patrolCoolingTime;
      }
    }
    stayOnGroup = data.patrol.onlyThisLineGroup;
  } else if (env.fleeing) {
    // flee → 反向 dest（EscapeTargetPath 未搬，見頭部偏離點）
    dest = [
      self.pos[0] + (self.pos[0] - target.pos[0]) * 4,
      self.pos[1],
      self.pos[2] + (self.pos[2] - target.pos[2]) * 4,
    ];
    destGap = 150; // oasis :1539 硬編 150
    moveGap = data.escape.escapeGap;
    stayOnGroup = false;
  } else {
    dest = target.pos;
  }

  // -- 步 3：random jump（:1383-1445 chase/flee 段） ----------------------
  st.randomJumpTimer += dt;
  const jumpInterval = env.fleeing ? data.escape.jumpInterval : data.chase.jumpInterval;
  if (target !== null && !st.patrolling && jumpInterval > 0 && st.randomJumpTimer > jumpInterval) {
    st.randomJumpTimer = 0;
    const chance = rand() * 100;
    const up = dest[1] > self.pos[1];
    const upJ = env.fleeing ? data.escape.upJumpRate : data.chase.upJumpRate;
    const upD = env.fleeing ? data.escape.upDownRate : data.chase.upDownRate;
    const dnJ = env.fleeing ? data.escape.downJumpRate : data.chase.downJumpRate;
    const dnD = env.fleeing ? data.escape.downDownRate : data.chase.downDownRate;
    if (up && chance < upJ) return pushSent(channels, SCT.AI_JUMP, channels.aiIsRight, env.enableDash);
    if (up && 100 - chance < upD) return pushSent(channels, SCT.AI_DOWN, channels.aiIsRight, env.enableDash);
    if (!up && chance < dnJ) return pushSent(channels, SCT.AI_JUMP, channels.aiIsRight, env.enableDash);
    if (!up && 100 - chance < dnD) return pushSent(channels, SCT.AI_DOWN, channels.aiIsRight, env.enableDash);
  }

  // -- 步 4：pathfinder（:1530 FollowTargetPath） -------------------------
  const res = pathFn(
    {
      currPos: self.pos,
      currLineIndex: self.lineIndex,
      dest,
      destLineIndex: self.lineIndex,
      lines,
      destGap,
      moveGap,
      stayOnCurrLineGroup: stayOnGroup,
      lineEndDetectRange: data.chase.lineEndDetectRange,
    },
    rand,
  );

  // -- 步 1：chase 線組棄置（:1253-1280） --------------------------------
  if (!st.patrolling && !env.fleeing && target !== null &&
      data.chase.onlyThisLineGroup && !res.sameLineGroup) {
    st.patrolling = true;
    st.patrolPivot = self.pos;
    st.patrolCooling = 0;
    return pushSent(channels, SCT.AI_WAIT, channels.aiIsRight, env.enableDash);
  }

  // -- 步 5：switch(moveState) → 訊息（:1558-1700） ----------------------
  let message: Sct;
  let bAIIsRight = self.isRight;
  const prevIsTurnable =
    channels.prevAIMessage === SCT.AI_WAIT ||
    channels.prevAIMessage === SCT.AI_WALK ||
    channels.prevAIMessage === SCT.AI_DASH;
  switch (res.state) {
    case MOVESTATE.MS_WAIT:
      message = SCT.AI_WAIT;
      break;
    case MOVESTATE.MS_LEFT:
    case MOVESTATE.MS_FORCE_LEFT:
      bAIIsRight = false;
      if (self.isRight !== false && prevIsTurnable) {
        st.dirChangeTimer += dt;
        if (st.dirChangeTimer > data.chase.dirChangeInterval) {
          st.dirChangeTimer = 0;
          return pushSent(channels, SCT.AI_DIR_CHANGE, bAIIsRight, env.enableDash);
        }
      }
      message = SCT.AI_WALK;
      break;
    case MOVESTATE.MS_RIGHT:
    case MOVESTATE.MS_FORCE_RIGHT:
      bAIIsRight = true;
      if (self.isRight !== true && prevIsTurnable) {
        st.dirChangeTimer += dt;
        if (st.dirChangeTimer > data.chase.dirChangeInterval) {
          st.dirChangeTimer = 0;
          return pushSent(channels, SCT.AI_DIR_CHANGE, bAIIsRight, env.enableDash);
        }
      }
      message = SCT.AI_WALK;
      break;
    case MOVESTATE.MS_JUMP:
      message = SCT.AI_JUMP;
      break;
    case MOVESTATE.MS_DOWN:
      message = SCT.AI_DOWN;
      break;
    case MOVESTATE.MS_JUMP_LEFT:
      bAIIsRight = false;
      message = SCT.AI_JUMP_DIR;
      break;
    case MOVESTATE.MS_JUMP_RIGHT:
      bAIIsRight = true;
      message = SCT.AI_JUMP_DIR;
      break;
    case MOVESTATE.MS_DOWN_LEFT:
      bAIIsRight = false;
      message = SCT.AI_DOWN_DIR;
      break;
    case MOVESTATE.MS_DOWN_RIGHT:
      bAIIsRight = true;
      message = SCT.AI_DOWN_DIR;
      break;
    default:
      message = SCT.AI_WAIT;
      break;
  }

  // -- 步 6：walk/dash 切換（:1851-1880；near/far 依 moveSplitRange 分段） --
  const msgNum = message as number; // switch 不會直接給 DASH（toggle 才產出）
  if (prevIsTurnable && (msgNum === SCT.AI_WALK || msgNum === SCT.AI_DASH)) {
    st.walkRunTimer += dt;
    if (st.walkRunTimer > data.chase.walkInterval) {
      st.walkRunTimer = 0;
      const d2 = distSq(self.pos, dest);
      const near = d2 < data.chase.moveSplitRange * data.chase.moveSplitRange;
      const rate = near ? data.chase.nearWalkRate : data.chase.farWalkRate;
      message = rand() * 100 < rate ? SCT.AI_WALK : SCT.AI_DASH;
    }
  }

  // -- patrol 進出（patrolBeginRate：無目標時擲；到 destGap 內解 patrol） ----
  if (target === null && !st.patrolling && data.patrol.patrolBeginRate > 0 &&
      rand() * 100 < data.patrol.patrolBeginRate) {
    st.patrolling = true;
    st.patrolPivot = self.pos;
    st.patrolCooling = 0;
  }
  if (st.patrolling && target !== null && !env.fleeing &&
      distSq(self.pos, target.pos) <= data.chase.destGap * data.chase.destGap) {
    st.patrolling = false;
  }

  return pushSent(channels, message, bAIIsRight, env.enableDash);
}

// ---------------------------------------------------------------------------
// NpcAI：OnFrameMove 分支③（Targeting → Moving，cpp:54-132）
// ---------------------------------------------------------------------------

export class NpcAI {
  readonly data: AIData;
  readonly targ: TargetingState = targetingState();
  readonly mov: MovingState = movingState();
  readonly channels: AiChannels = aiChannels();
  enableDash = true;

  constructor(initAi: LuaTable) {
    this.data = loadAIDataFromLua(initAi);
  }

  /** 分支③：Targeting（打玩家）→ Moving（分支①② manual/group 未實作） */
  onFrameMove(
    dt: number,
    self: AiSelf,
    candidates: readonly TargetCandidate[],
    lines: PathQuery['lines'],
    rand: () => number = Math.random,
    pathFn?: (q: PathQuery, r: () => number) => PathResult,
  ): Sct {
    targeting(this.targ, this.data, self, candidates, rand, dt);
    const env: MovingEnv = {
      data: this.data,
      lines,
      channels: this.channels,
      enableDash: this.enableDash,
      fleeing: this.targ.fleeing,
      pathFn,
    };
    return moving(this.mov, env, self, this.targ.target, rand, dt);
  }
}
