/**
 * X2SimplePathFinder —— 地面追擊決策核心（貪心狀態機，非 A*）
 *
 * 規格：docs/physics/10-ai-path-camera.md §4；原碼 X2Lib/X2SimplePathFinder.cpp
 *   - MOVESTATE（X2SimplePathFinder.h:9-40）
 *   - FollowTargetPath（cpp:50-566）決策樹：
 *       MAGIC_COLLISION_BOUND = fLineEndDetectRange（cpp:65）
 *       同線組：arrive gap → MS_WAIT（cpp:143-146）；WAIT+leave gap 保持（:150-153）；
 *               否則 MS_RIGHT(:157) / MS_LEFT(:161)（dot 方向，cpp:133-141）
 *       異線組（!bStayOnCurrLineGroup）：上跳探測
 *               GetLandPosition(pos + up*fMaxJumpUp)（cpp:170-174）、
 *               端點補償 LINE_RADIUS×1.5（cpp:183-194）、→ MS_JUMP（:223-233）
 *               下跳探測（cpp:245-285）→ MS_DOWN
 *       線端（nextLine/beforeLine <0 或 !bEnable，距端 < MAGIC_COLLISION_BOUND，
 *             cpp:313-336/:434-457）→ MS_JUMP_* / FORCE_* 或撞牆回轉（:397-404/:518-523）
 *       無解 fallback：rand FORCE（:551）/ MS_WAIT（:560）
 *   - Escape/Fly/BattleField 變體與 MS_FLY_* 見 roadmap（physics/10 §4.1）
 *
 * 骨架偏離點（roadmap 補齊）：
 *   - 原版 up-探測命中 LT_JUMP_UP_ABS/REL 時 switch break（不直接 MS_JUMP，cpp:211-216），
 *     本實作對「垂直重疊異組平台」一律回 MS_JUMP（簡化）；
 *   - default 分支的 m_bMonsterAllowed / pDestLineGroup 雙條件（cpp:218-231）未實作；
 *   - rand fallback 原版為真隨機，此處 injectable（測試決定性）。
 * 呼叫端語義：X2GUNPCAI::Moving → 依返回 state 發 SCT_AI_* 訊息
 * （X2GUNPCAI.cpp:1558 switch，physics/10 §3.4）。
 */

import { LINE_RADIUS, LINE_TYPE, LineMap, type Vec3 } from './linemap.js';

export enum MOVESTATE {
  MS_WAIT,
  MS_LEFT,
  MS_RIGHT,
  MS_JUMP,
  MS_DOWN,
  MS_FORCE_LEFT,
  MS_FORCE_RIGHT,
  MS_JUMP_LEFT,
  MS_JUMP_RIGHT,
  MS_DOWN_LEFT,
  MS_DOWN_RIGHT,
}

export interface PathQuery {
  currPos: Vec3;
  currLineIndex: number;
  dest: Vec3;
  destLineIndex: number;
  lines: LineMap;
  /** destGap：到達判定（CHASE_MOVE.DEST_GAP，physics/10 §3.1 lua 鍵） */
  destGap: number;
  /** moveGap：WAIT 狀態的脫離距離（CHASE_MOVE.MOVE_GAP） */
  moveGap: number;
  /** CHASE_MOVE.ONLY_THIS_LINE_GROUP：true 時禁止跨線組（X2GUNPCAI.cpp:1259） */
  stayOnCurrLineGroup: boolean;
  /** fLineEndDetectRange（預設 LINE_RADIUS×1.5，lua LINE_END_RANGE） */
  lineEndDetectRange?: number;
}

export interface PathResult {
  state: MOVESTATE;
  /** MS_* 方向類輸出時的位移方向（±1）；其餘 0 */
  dir: -1 | 0 | 1;
  /** 目的線組是否與當前相同（供 AI pivot/丟目標判定，X2GUNPCAI.cpp:1262-1266） */
  sameLineGroup: boolean;
}

const dot2 = (ax: number, az: number, bx: number, bz: number): number => ax * bx + az * bz;

/**
 * FollowTargetPath 地面子集（空中態 JUMP/DOWN 由 caller維持，本函式只處理
 * WAIT/LEFT/RIGHT/FORCE_* 地面態 —— 對應 cpp:98 之後的主分支）。
 * 隨機 fallback（:551/:560）以 injectable rand 供測試決定性。
 */
export function followTargetPath(q: PathQuery, rand: () => number = Math.random): PathResult {
  const curr = q.lines.getLine(q.currLineIndex);
  const destLine = q.lines.getLine(q.destLineIndex);
  const groupCurr = q.lines.lineGroupIncludes(q.currLineIndex);
  const groupDest = q.lines.lineGroupIncludes(q.destLineIndex);
  const sameLineGroup = groupCurr !== -1 && groupCurr === groupDest;

  const dx = q.dest[0] - q.currPos[0];
  const dz = q.dest[2] - q.currPos[2];
  const distSq = dx * dx + dz * dz + (q.dest[1] - q.currPos[1]) ** 2;

  // ── 同線組：arrive / leave / 方向（cpp:143-163） ──
  if (sameLineGroup && curr && destLine) {
    const arriveGap = q.destGap;
    if (distSq < arriveGap * arriveGap) {
      return { state: MOVESTATE.MS_WAIT, dir: 0, sameLineGroup }; // cpp:143-146
    }
    // （WAIT+leave-gap 保持由上一幀狀態決定，見 cpp:150-153 —— caller 傳入狀態）
    const fIsRight = dot2(curr.dirVector[0], curr.dirVector[2], dx, dz);
    if (fIsRight > 0) {
      return { state: MOVESTATE.MS_RIGHT, dir: 1, sameLineGroup }; // cpp:157
    }
    return { state: MOVESTATE.MS_LEFT, dir: -1, sameLineGroup }; // cpp:161
  }

  // ── 異線組：跨組跳（僅 !stayOnCurrLineGroup，cpp:166+） ──
  if (!q.stayOnCurrLineGroup && curr) {
    const destUp = q.dest[1] > q.currPos[1];
    const jumpUp = destUp
      ? ([q.currPos[0], q.currPos[1] + MAX_JUMP_UP, q.currPos[2]] as Vec3)
      : ([q.currPos[0], q.currPos[1] - LINE_RADIUS * 1.5, q.currPos[2]] as Vec3);
    const land = q.lines.landPosition(jumpUp, LINE_RADIUS * 1.5);
    if (land && land.lineIndex !== q.currLineIndex) {
      const landLine = q.lines.getLine(land.lineIndex);
      if (landLine && landLine.lineGroupID === groupDest) {
        return { state: destUp ? MOVESTATE.MS_JUMP : MOVESTATE.MS_DOWN, dir: 0, sameLineGroup };
      }
    }
    // 落點線組仍不同 → 走線端跳（下方統一處理）
  }

  // ── 線端判定（cpp:313-336 簡化：next/before 缺口 + 距端 < detectRange） ──
  const bound = q.lineEndDetectRange ?? LINE_RADIUS * 1.5;
  const atEnd = curr && (distToEnd(curr, q.currPos) < bound);
  if (curr && atEnd) {
    const towardDest = q.dest[0] > q.currPos[0] ? 1 : -1;
    if (curr.nextLine < 0 && curr.beforeLine < 0) {
      // 孤線：force 或 wait fallback（cpp:551-560）
      return rand() < 0.5
        ? { state: towardDest > 0 ? MOVESTATE.MS_FORCE_RIGHT : MOVESTATE.MS_FORCE_LEFT, dir: towardDest as -1 | 1, sameLineGroup }
        : { state: MOVESTATE.MS_WAIT, dir: 0, sameLineGroup };
    }
    const next = curr.nextLine < 0 ? curr.beforeLine : curr.nextLine;
    const nextLine = q.lines.getLine(next);
    if (!nextLine || !nextLine.bEnable) {
      // 撞牆回轉（cpp:397-404 / :518-523）
      const rev = towardDest > 0 ? MOVESTATE.MS_FORCE_LEFT : MOVESTATE.MS_FORCE_RIGHT;
      return { state: rev, dir: (-towardDest) as -1 | 1, sameLineGroup };
    }
    // 可跨：上/下跳依 dest 高度（cpp:363-374）
    return q.dest[1] > q.currPos[1] + 1
      ? { state: MOVESTATE.MS_JUMP, dir: 0, sameLineGroup }
      : { state: MOVESTATE.MS_DOWN, dir: 0, sameLineGroup };
  }

  // ── 無解 fallback ──
  return rand() < 0.5
    ? { state: MOVESTATE.MS_FORCE_RIGHT, dir: 1, sameLineGroup }
    : { state: MOVESTATE.MS_FORCE_LEFT, dir: -1, sameLineGroup };
}

/** 原版 GetLandPosition 探測上界：fMaxJumpUp 由單位給（X2GUNPCAI.cpp:1521 參數）；
 *  預設取 1000（TARGET_HEIGHT_LIMIT 量級，physics/10 §3.1） */
export const MAX_JUMP_UP = 1000;

function distToEnd(line: { startPos: Vec3; endPos: Vec3 }, p: Vec3): number {
  const a = Math.hypot(p[0] - line.startPos[0], p[2] - line.startPos[2]);
  const b = Math.hypot(p[0] - line.endPos[0], p[2] - line.endPos[2]);
  return Math.min(a, b);
}

/** LINE_TYPE 供 AI 分流（LT_UNIT_ROAD/LT_JUMP_UP_* 的強制分支，cpp:81-90） */
export { LINE_TYPE };
