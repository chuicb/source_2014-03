/**
 * BattleFieldBuffTemplet.lua → BuffTemplet[]（docs/physics/08 §2 表結構、
 * §6.1 條目全文、§8.3 BBT/FINALIZER 子表 key）
 *
 * - 檔案形式：`g_pBuffTempletManager:AddBuffTemplet_LUA({...})` 條目呼叫
 *   （luaTable 頂層呼叫語句 → AddBuffTemplet_LUA 鍵下1-based 陣列）
 * - §6.1 結構定律：BEHAVIOR/FINALIZER/DISPLAYER 各含 `COMBINATION = {枚舉...}`
 *   + **與枚舉同名子表**放參數；Displayer 可省略
 * - enum 哨兵（BUFF_TEMPLET_ID.BTI_* / ENCHANT_TYPE.ET_* /
 *   BUFF_BEHAVIOR_TYPE.BBT_* / BUFF_FINALIZER_TYPE.BFT_* /
 *   BUFF_CHANGE_TYPE.BCT_* / BUFF_RELATION_TYPE.BRT_* /
 *   BUFF_DURATION_TIME_TYPE.BDTT_*）→ 以 Enum.lua 解析（同目錄反編譯產物，
 *   C++ 端註冊的全域 enum 表；X2Lib header 僅收錄部分值不可為憑）
 * - §8.3 子表 key → BuffBehavior：BUFF_CHANGE_TYPE / BUFF_CHANGE_RELATION…
 *   （BUFF_RELATION_TYPE）/ TIME_INTERVAL；無參數行為（Identity/STUN…）
 *   → flag=true 近似
 * - FINALIZER：BFT_* 子表的 BUFF_DURATION_TIME_TYPE → durationTimeType；
 *   **檔內不含時長秒數**（X2BuffFinalizerTemplet.cpp:141 只讀 TYPE，秒數由
 *   呼叫端 SetDurationTime）→ threshold 留 undefined
 *
 * 骨架偏離點（roadmap 補齊）：
 * - DISPLAYER（186 條有）不入 BuffTemplet（視覺接 rendering/01 RenderParam）；
 * - BUFF_NAME/BUFF_DESC（STR_ID_* 哨兵）、icon 欄未收（UI 另接）；
 * - BBT 特例 key（PHANTOM_BLADE_*、BIG_BANG_STREAM 子表）未收。
 */
import {
  parseLuaTables,
  LuaParseError,
  type LuaTable,
  type LuaValue,
} from '../data/luaTable.js';
import {
  type BuffTemplet,
  type BuffBehavior,
  type BuffFinalizer,
} from './buff.js';

// ---------------------------------------------------------------------------
// 共用工具（skillData 同型）
// ---------------------------------------------------------------------------

/** 呼叫累積陣列（'1','2',…）→ LuaTable[]；非陣列/缺鍵 → [] */
export function callArray(root: LuaTable, key: string): LuaTable[] {
  const v = root[key];
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return [];
  return Object.values(v as LuaTable).filter(
    (x): x is LuaTable => x !== null && typeof x === 'object',
  );
}

/** 點路徑末段：`BUFF_BEHAVIOR_TYPE.BBT_STUN` → `BBT_STUN`（裸名原樣） */
export function lastSegment(v: LuaValue, what: string): string {
  if (typeof v !== 'string') {
    throw new LuaParseError(`${what} 預期 enum 哨兵字串，得 ${String(v)}`, 0);
  }
  const i = v.lastIndexOf('.');
  return i >= 0 ? v.slice(i + 1) : v;
}

/** enums.<表>.<名> 解析；缺名 → 帶名錯誤 */
export function resolveEnum(
  enums: LuaTable,
  table: string,
  v: LuaValue,
  what: string,
): number {
  const name = lastSegment(v, what);
  const tbl = enums[table];
  if (tbl === null || typeof tbl !== 'object') {
    throw new LuaParseError(`Enum.lua 缺表 ${table}`, 0);
  }
  const val = (tbl as LuaTable)[name];
  if (typeof val !== 'number') {
    throw new LuaParseError(`${table} 缺 enum 值 ${name}（${what}）`, 0);
  }
  return val;
}

export function numField(t: LuaTable, key: string, dflt: number): number {
  const v = t[key];
  return typeof v === 'number' ? v : dflt;
}

export function arrField(t: LuaTable, key: string): number[] {
  const v = t[key];
  if (v === null || typeof v !== 'object') return [];
  return Object.values(v as LuaTable).filter(
    (x): x is number => typeof x === 'number',
  );
}

// ---------------------------------------------------------------------------
// 載入器
// ---------------------------------------------------------------------------

/**
 * 解析 BattleFieldBuffTemplet.lua（真檔319 條）。
 *
 * @param src  BattleFieldBuffTemplet.lua 原始碼
 * @param enums Enum.lua 解析根（parseLuaTables）
 */
export function loadBuffTempletsFromLua(src: string, enums: LuaTable): BuffTemplet[] {
  const root = parseLuaTables(src);
  const entries = callArray(root, 'AddBuffTemplet_LUA');
  return entries.map((e, idx) => {
    const idRaw = e.BUFF_TEMPLET_ID;
    if (idRaw === undefined) {
      throw new LuaParseError(`第 ${idx + 1} 條缺 BUFF_TEMPLET_ID`, 0);
    }
    const behaviors = parseBehaviors(e, enums, idx);
    const finalizers = parseFinalizers(e, enums, idx);
    return {
      buffTempletId: resolveEnum(enums, 'BUFF_TEMPLET_ID', idRaw, `條目${idx + 1}`),
      isDebuff: e.IS_DEBUF === true,
      accumulationLimit: numField(e, 'ACCUMULATION_LIMIT', 0),
      accumulationMultiplier: numField(e, 'ACCUMULATION_MULTIPLIER', 1),
      registType:
        e.REGIST_TYPE === undefined
          ? 0
          : resolveEnum(enums, 'ENCHANT_TYPE', e.REGIST_TYPE, `條目${idx + 1} REGIST`),
      behaviors,
      finalizers,
    };
  });
}

/** §6.1：COMBINATION 列表 × 同名子表參數（§8.3 key → BuffBehavior 欄位） */
function parseBehaviors(
  e: LuaTable,
  enums: LuaTable,
  idx: number,
): BuffBehavior[] {
  const beh = e.BEHAVIOR;
  if (beh === null || typeof beh !== 'object') return [];
  const b = beh as LuaTable;
  const comb = b.COMBINATION;
  if (comb === null || typeof comb !== 'object') return [];
  const out: BuffBehavior[] = [];
  for (const raw of Object.values(comb as LuaTable)) {
    const type = resolveEnum(enums, 'BUFF_BEHAVIOR_TYPE', raw, `條目${idx + 1} BEHAVIOR`);
    const name = lastSegment(raw, 'BBT');
    const params = b[name];
    const p = params !== null && typeof params === 'object' ? (params as LuaTable) : {};
    const changeRaw = p.BUFF_CHANGE_TYPE;
    const changeType =
      changeRaw === undefined
        ? undefined
        : resolveEnum(enums, 'BUFF_CHANGE_TYPE', changeRaw, `條目${idx + 1} ${name}`);
    const relRaw = p.BUFF_RELATION_TYPE;
    const relationType =
      relRaw === undefined
        ? undefined
        : resolveEnum(enums, 'BUFF_RELATION_TYPE', relRaw, `條目${idx + 1} ${name}`);
    const timeInterval = typeof p.TIME_INTERVAL === 'number' ? p.TIME_INTERVAL : undefined;
    // §8.3：無 change/interval 參數 → Identity 類開關（flag近似，見 header）
    const flag = changeType === undefined && timeInterval === undefined ? true : undefined;
    const beh: BuffBehavior = {
      type: type as BuffBehavior['type'],
      ...(changeType !== undefined
        ? { changeType: changeType as NonNullable<BuffBehavior['changeType']> }
        : {}),
      ...(relationType !== undefined
        ? { relationType: relationType as NonNullable<BuffBehavior['relationType']> }
        : {}),
      ...(timeInterval !== undefined ? { timeInterval } : {}),
      ...(flag !== undefined ? { flag } : {}),
    };
    out.push(beh);
  }
  return out;
}

function parseFinalizers(
  e: LuaTable,
  enums: LuaTable,
  idx: number,
): BuffFinalizer[] {
  const fin = e.FINALIZER;
  if (fin === null || typeof fin !== 'object') return [];
  const f = fin as LuaTable;
  const comb = f.COMBINATION;
  if (comb === null || typeof comb !== 'object') return [];
  const out: BuffFinalizer[] = [];
  for (const raw of Object.values(comb as LuaTable)) {
    const type = resolveEnum(enums, 'BUFF_FINALIZER_TYPE', raw, `條目${idx + 1} FINALIZER`);
    const name = lastSegment(raw, 'BFT');
    const params = f[name];
    const p = params !== null && typeof params === 'object' ? (params as LuaTable) : {};
    const durRaw = p.BUFF_DURATION_TIME_TYPE;
    const durationTimeType =
      durRaw === undefined
        ? undefined
        : resolveEnum(enums, 'BUFF_DURATION_TIME_TYPE', durRaw, `條目${idx + 1} ${name}`);
    out.push({
      type: type as BuffFinalizer['type'],
      ...(durationTimeType !== undefined ? { durationTimeType } : {}),
    });
  }
  return out;
}
