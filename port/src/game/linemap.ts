/**
 * KTDGLineMap 資料結構與查詢（linemap）
 *
 * 規格：docs/physics/03-linemap.md；原碼 KTDXLIB/KTDGLineMap.h
 *   - LINE_TYPE（KTDGLineMap.h:40-61）：LT_INVALID=-1, LT_NORMAL=0, LT_WALL,
 *     LT_POTAL, LT_HOLE, LT_JUMP_UP_REL, LT_JUMP_UP_ABS, LT_BUNGEE,
 *     LT_MONSTER_ROAD, LT_UNIT_ROAD, LT_OTHER_ROAD, LT_CLIFF
 *   - LineData（KTDGLineMap.h:279+）：lineIndex/lineType/bEnable/beforeLine/
 *     nextLine/startPos/endPos/dirVector/fLength + X2OPTIMIZE_LINEMAP_LINEGROUP
 *     下的 m_lineGroupID（:391）
 *   - LineGroupID（KTDGLineMap.h:240）：帶 ==/!=/< 的值型別（此處以 number 直譯）
 *   - 查詢：GetLineGroupIncludesLineData(int)（KTDGLineMap.h:1304）、
 *     GetLandPosition(pos, radius, outLine)（KTDGLineMap.h:1038，預設半徑 30 = LINE_RADIUS，
 *     X2GameUnit.h:6）
 *   - AddLine_LUA 鍵見 docs/physics/03 §AddLine
 *
 * 渲染層把 lines 畫成線段；AI/pathfinder 只依賴本模組的純查詢。
 */

export enum LINE_TYPE {
  LT_INVALID = -1,
  LT_NORMAL = 0,
  LT_WALL = 1,
  LT_POTAL = 2,
  LT_HOLE = 3,
  LT_JUMP_UP_REL = 4,
  LT_JUMP_UP_ABS = 5,
  LT_BUNGEE = 6,
  LT_MONSTER_ROAD = 7,
  LT_UNIT_ROAD = 8,
  LT_OTHER_ROAD = 9,
  LT_CLIFF = 10,
}

export type Vec3 = readonly [number, number, number];

export interface LineData {
  lineIndex: number;
  lineType: LINE_TYPE;
  bEnable: boolean;
  beforeLine: number; // -1 = 無（線端，pathfinder 撞牆判定用）
  nextLine: number;
  startPos: Vec3;
  endPos: Vec3;
  dirVector: Vec3;
  fLength: number;
  lineGroupID: number; // X2OPTIMIZE_LINEMAP_LINEGROUP（KTDGLineMap.h:391）
  bCanDown: boolean;
}

/** LINE_RADIUS = 30（X2GameUnit.h:6）——探測/邊界判定基礎常數 */
export const LINE_RADIUS = 30;

export class LineMap {
  readonly lines: LineData[] = [];

  /** 對應 AddLine_LUA（physics/03）：由 lua 表逐條建線，index = 陣列位址 */
  addLine(spec: {
    startPos: Vec3;
    endPos: Vec3;
    lineType?: LINE_TYPE;
    bEnable?: boolean;
    beforeLine?: number;
    nextLine?: number;
    lineGroupID?: number;
    bCanDown?: boolean;
  }): LineData {
    const dx = spec.endPos[0] - spec.startPos[0];
    const dy = spec.endPos[1] - spec.startPos[1];
    const dz = spec.endPos[2] - spec.startPos[2];
    const line: LineData = {
      lineIndex: this.lines.length,
      lineType: spec.lineType ?? LINE_TYPE.LT_NORMAL,
      bEnable: spec.bEnable ?? true,
      beforeLine: spec.beforeLine ?? -1,
      nextLine: spec.nextLine ?? -1,
      startPos: spec.startPos,
      endPos: spec.endPos,
      dirVector: [dx, dy, dz],
      fLength: Math.hypot(dx, dy, dz),
      lineGroupID: spec.lineGroupID ?? 0,
      bCanDown: spec.bCanDown ?? false,
    };
    this.lines.push(line);
    return line;
  }

  getLine(index: number): LineData | undefined {
    return index >= 0 && index < this.lines.length ? this.lines[index] : undefined;
  }

  /** GetLineGroupIncludesLineData(int)（KTDGLineMap.h:1304） */
  lineGroupIncludes(lineIndex: number): number {
    return this.getLine(lineIndex)?.lineGroupID ?? -1;
  }

  /**
   * GetLandPosition 簡化直譯（KTDGLineMap.h:1038）：
   * 從 pos 起，在半徑 fRadius 內找「y ≤ pos.y 且可站立」的線，回傳最近落點。
   * 原版含複雜掃描順序（physics/03 §查詢語義）；此處為 pathfinder 跳躍探測用的
   * 等價子集，差異點以 TODO 標註於 §roadmap。
   */
  landPosition(pos: Vec3, fRadius: number = LINE_RADIUS): { pos: Vec3; lineIndex: number } | null {
    let best: { pos: Vec3; lineIndex: number; dy: number } | null = null;
    for (const l of this.lines) {
      if (!l.bEnable) continue;
      const p = closestOnSegment(pos, l.startPos, l.endPos);
      const dist = Math.hypot(p[0] - pos[0], p[2] - pos[2]); // 水平距離
      if (dist > fRadius) continue;
      if (p[1] > pos[1] + 1e-3) continue; // 只落在下方/齊平
      const dy = pos[1] - p[1];
      if (!best || dy < best.dy) best = { pos: p, lineIndex: l.lineIndex, dy };
    }
    return best ? { pos: best.pos, lineIndex: best.lineIndex } : null;
  }
}

/** 線段最近點（3D，供 landPosition / 距離判定共用） */
export function closestOnSegment(p: Vec3, a: Vec3, b: Vec3): Vec3 {
  const ab: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const ap: Vec3 = [p[0] - a[0], p[1] - a[1], p[2] - a[2]];
  const len2 = ab[0] * ab[0] + ab[1] * ab[1] + ab[2] * ab[2];
  if (len2 < 1e-12) return a;
  let t = (ap[0] * ab[0] + ap[1] * ab[1] + ap[2] * ab[2]) / len2;
  t = Math.max(0, Math.min(1, t));
  return [a[0] + ab[0] * t, a[1] + ab[1] * t, a[2] + ab[2] * t];
}
