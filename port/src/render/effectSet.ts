// ===========================================================================
// EffectSet 編排層解析 — CX2EffectSet::AddEffectSetTemplet_LUA 移植
// （docs/rendering/03-particle.md §10.5 規格；粒子/mesh 的演出編排）
//
// 對應原始碼：
//   X2Lib/X2EffectSet.cpp:2196  AddEffectSetTemplet_LUA（權威讀取合約）
//   X2Lib/X2EffectSet.cpp:2205  NAME（預設 L""）；:2208 空 NAME → error 跳過；
//                             :2213 重名 → error 跳過（**先進先贏**：插入僅在
//                             :2460 通過檢查後執行）
//   X2Lib/X2EffectSet.cpp:2218  EVENT_TIMER_TYPE（ESTT_ANIM 預設）
//   X2Lib/X2EffectSet.cpp:2219  AFFECTED_BY_UNIT_SCALE（true 預設）
//   X2Lib/X2EffectSet.cpp:2222  DELETE_SHAKE_COUNT（-1 預設）
//   X2Lib/X2EffectSet.cpp:2228  EFFECTn 迴圈（BeginTable("EFFECT", i) 順序
//                             由0遞增，缺號即斷 —— port 同語義）
//   X2Lib/X2EffectSet.cpp:2233  EFFECT_TYPE（ET_INVALID 預設 → :2234 跳過）
//   X2Lib/X2EffectSet.cpp:2237  NAME 必填（空 → :2239 跳過）
//   X2Lib/X2EffectSet.cpp:2241-2350  欄位讀取（HYPER_NAME/START_TIME 0/
//                             BONE_NAME/WEAPON_*/POSITION_OFFSET_*/TRACE/
//                             TRACE_MORE/TRACE_MATRIX/REVERSE_Y/USE_LAND_
//                             POSITION/ROTATE_*/APPLY_UNIT_ROTATION **true**
//                             :2277/APPLY_INSTANCE_SCALE **true** :2289/
//                             SCALE_*/START_WHEN_TRACE_TARGET_DEAD/PASSIVE_
//                             EFFECT/USE_SUB_ATTACK_LIST_SET/SET_OVER_UI/
//                             BONE_TRACE_TARGET_MESH/TRACE_USER_TARGET_FORCE/
//                             LIMIT_DISTANCE -1 :2346 → >0 才平方)
//   X2Lib/X2EffectSet.cpp:2401  CAMERA_SHAKEn 迴圈（順序同上）
//   X2Lib/X2EffectSet.cpp:2405  SHAKE_TYPE（DECT_INVALID 預設 → :2406 跳過）
//   X2Lib/X2EffectSet.cpp:2409-2450  START_TIME 0、LIMIT_DISTANCE 缺省→sq=640,000(h:149) :2413
//                             （EFFECTSET_CAMERASHAKE_DISTANCE_IGNORE：
//                             IGNORE_DISTANCE(-1) → sq=-1 :2415-2416；
//                             0≠d → sq=d²）、ONE_DIR_SPEED :2424、
//                             TWO_DIR_TIME_GAP **0.05** :2428、
//                             EYE_SHAKE_COUNT :2432、LOOK_AT_* 等
//   X2Lib/X2EffectSet.h:69-80   enum EFFECT_TYPE（10 值）
//   X2Lib/X2EffectSet.h:83-86   enum EFFECT_SET_TIMER_TYPE（ESTT_ANIM/CUSTOM）
//   X2Lib/X2EffectSet.h:91      struct CameraShakeData
//   KTDXLIB/KTDGCamera.h:8-24   enum SHAKE_TYPE（DECT_* 10 值）
//   X2Lib/X2Define.h:34         #define IGNORE_DISTANCE -1
//   X2Lib/X2EffectSet.cpp:1800  PlayEffectSet（播放入口；排程移植 = 後續階段）
//
// 移植範圍（本階段 = 解析 + 模型 + 驗證語義）：明文 lua（KL 位元組經
// tools/kl_decompile.py 還原）→ templet 模型（C++ 預設值逐欄）+ 跳過語義
// （空 NAME/重名/ET_INVALID/DECT_INVALID）。播放排程（START_TIME 以
// ESTT_ANIM 動畫時間為鐘）= 後續階段。
// ===========================================================================

/** EFFECT_TYPE（X2EffectSet.h:69-80） */
export const EFFECT_TYPES = [
  'ET_INVALID',
  'ET_DAMAGE_EFFECT',
  'ET_MESH_PLAYER_UI_MAJOR',
  'ET_MESH_PLAYER_UI_MINOR',
  'ET_MESH_PLAYER_GAME_MAJOR',
  'ET_MESH_PLAYER_GAME_MINOR',
  'ET_PARTICLE_UI_MAJOR',
  'ET_PARTICLE_UI_MINOR',
  'ET_PARTICLE_GAME_MAJOR',
  'ET_PARTICLE_GAME_MINOR',
] as const;
export type EffectSetEffectType = (typeof EFFECT_TYPES)[number];

/** EFFECT_SET_TIMER_TYPE（X2EffectSet.h:83-86） */
export const EFFECT_SET_TIMER_TYPES = ['ESTT_ANIM', 'ESTT_CUSTOM'] as const;
export type EffectSetTimerType = (typeof EFFECT_SET_TIMER_TYPES)[number];

/** SHAKE_TYPE（KTDGCamera.h:8-24；lua 側以 DAMAGE_EFFECT_CRASH_TYPE.* 呼叫） */
export const SHAKE_TYPES = [
  'DECT_INVALID',
  'DECT_UP',
  'DECT_DOWN',
  'DECT_UP_DOWN',
  'DECT_UP_DOWN_NO_RESET',
  'DECT_LEFT',
  'DECT_RIGHT',
  'DECT_LEFT_RIGHT',
  'DECT_LEFT_RIGHT_NO_RESET',
  'DECT_RANDOM',
] as const;
export type EffectSetShakeType = (typeof SHAKE_TYPES)[number];

/** IGNORE_DISTANCE（X2Define.h:34 = -1） */
export const IGNORE_DISTANCE = -1;
/** X2Define.h:31-32 — LIMIT_DISTANCE=800 → LIMIT_DISTANCE_SQ；shake 無 LIMIT 時 sq 預設 */
export const LIMIT_DISTANCE = 800;
export const LIMIT_DISTANCE_SQ = LIMIT_DISTANCE * LIMIT_DISTANCE;

// ===== Lua 值模型 =====

export type LuaValue =
  | { t: 'num'; v: number }
  | { t: 'str'; v: string }
  | { t: 'bool'; v: boolean }
  | { t: 'enum'; ns: string; name: string }
  | { t: 'ident'; name: string }
  | { t: 'table'; entries: Array<[string, LuaValue]> };

// ===== templet 模型（欄位 = C++ 合約；預設值逐欄） =====

export interface EffectSetEffect {
  /** EFFECT_TYPE（:2233；ET_INVALID → 該表跳過，不會出現於此） */
  effectType: EffectSetEffectType;
  /** NAME（:2237 必填） */
  name: string;
  hyperName: string; // :2241 ''
  startTime: number; // :2246 0
  boneName: string; // :2247 ''
  weaponBoneName: string; // :2249 ''
  weaponBoneWeaponIndex: number; // :2251 0
  weaponBoneModelIndex: number; // :2252 0
  ridingPetBoneName: string; // :2255 ''（RIDING_SYSTEM Always.h:1847）
  positionOffset: [number, number, number]; // :2257-2259 0
  trace: boolean; // :2260 false
  traceMore: boolean; // :2262 false
  traceMatrix: boolean; // :2265 false
  reverseY: boolean; // :2270 false（ARA_CHANGE_CLASS_FIRST）
  useLandPosition: boolean; // :2273 false
  rotate: [number, number, number]; // :2274-2276 0
  applyUnitRotation: boolean; // :2277 **true**
  applyInstanceScale: boolean; // :2289 **true**
  scale: [number, number, number]; // :2292-2294 0
  scaleOnLeft: [number, number, number]; // :2297-2299 0
  startWhenTraceTargetDead: boolean; // :2302 false
  passiveEffect: boolean; // :2303 false
  useSubAttackListSet: boolean; // :2305 false
  setOverUI: boolean; // :2309 false（FIX_ICE_HEATER_EVENT）
  boneTraceTargetMesh: boolean; // :2316 false（MODIFY_EFFECT_SET_TRACE_BONE）
  traceUserTargetForce: boolean; // :2322 false（FIX_BONE_TRACE_TARGET_MESH_UNIT_TRACE）
  /** :2346 -1 預設（檔內可為 IGNORE_DISTANCE → -1） */
  limitDistance: number;
  /** :2347-2350 d>0 → d²，否則 0（m_fLimitDistanceSq 初值） */
  limitDistanceSq: number;
  /** 非活路徑欄位（如 APPLY_UNIT_ROTATION_MIRROR — SERV_ 僅服務端） */
  extra: Record<string, LuaValue>;
}

export interface EffectSetCameraShake {
  /** SHAKE_TYPE（:2405；DECT_INVALID → 跳過） */
  shakeType: EffectSetShakeType;
  startTime: number; // :2409 0
  limitDistance: number; // :2413 0（可為 IGNORE_DISTANCE）
  /** :2415-2422 IGNORE→-1、0≠d→d²、否則 ctor LIMIT_DISTANCE_SQ=640,000（h:149） */
  limitDistanceSq: number;
  oneDirSpeed: number; // :2424 0
  oneDirAccel: number; // :2425 0
  twoDirGap: number; // :2426 0
  twoDirTime: number; // :2427 0
  twoDirTimeGap: number; // :2428 **0.05**
  fixedLookVec: boolean; // :2430 false
  eyeShakeCount: number; // :2432 0
  eyeMoveSpeed: [number, number]; // :2433-2434 0
  eyeMoveRange: [number, number]; // :2436-2437 0
  lookAtShakeCount: number; // :2439 0
  lookAtMoveSpeed: [number, number]; // :2440-2441 0
  lookAtMoveRange: [number, number]; // :2443-2444 0
  extra: Record<string, LuaValue>;
}

export interface EffectSetTemplet {
  name: string; // :2205（空 → set 層跳過，不會出現）
  eventTimerType: EffectSetTimerType; // :2218 ESTT_ANIM
  affectedByUnitScale: boolean; // :2219 true
  deleteShakeCount: number; // :2222 -1
  /** EFFECT0..N 順序（缺號即斷，:2228 語義） */
  effects: EffectSetEffect[];
  cameraShakes: EffectSetCameraShake[];
  /** C++ effect_error_proc（:2234/:2239）語義：型別無效/空名 → 跳過記錄 */
  skippedEffects: Array<{ index: number; reason: string }>;
  skippedCameraShakes: Array<{ index: number; reason: string }>;
}

export interface EffectSetParseResult {
  templets: EffectSetTemplet[];
  /** 重名（:2213 先進先贏，後者跳過） */
  duplicateNames: string[];
  /** set 層跳過（:2208 空 NAME / :2213 重名） */
  skippedSets: Array<{ index: number; reason: string }>;
}

// ===== 迷你 lua parser（字元級；文法：檔案 = AddEffectSetTemplet_LUA 呼叫列舉） =====

class EffectSetParser {
  private i = 0;
  constructor(private readonly src: string) {}

  private fail(msg: string): never {
    const line = this.src.slice(0, this.i).split('\n').length;
    throw new Error(`effectSet: ${msg} (line ${line})`);
  }

  private skipWs(): void {
    while (this.i < this.src.length) {
      const c = this.src[this.i];
      if (c === ' ' || c === '\t' || c === '\n' || c === '\r') {
        this.i++;
      } else if (c === '-' && this.src[this.i + 1] === '-') {
        while (this.i < this.src.length && this.src[this.i] !== '\n') this.i++;
      } else break;
    }
  }

  private peek(): string {
    this.skipWs();
    return this.src[this.i] ?? '';
  }

  private eat(ch: string): void {
    if (this.peek() !== ch) this.fail(`expected '${ch}'`);
    this.i++;
  }

  private tryEat(ch: string): boolean {
    if (this.peek() === ch) {
      this.i++;
      return true;
    }
    return false;
  }

  private ident(): string {
    this.skipWs();
    const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(this.src.slice(this.i));
    if (!m) this.fail('expected identifier');
    this.i += m[0].length;
    return m[0];
  }

  private keyword(word: string): void {
    if (this.ident() !== word) this.fail(`expected '${word}'`);
  }

  private number(): number {
    this.skipWs();
    const m = /^-?\d+(\.\d+)?/.exec(this.src.slice(this.i));
    if (!m) this.fail('expected number');
    this.i += m[0].length;
    return Number(m[0]);
  }

  private string(): string {
    this.eat('"');
    let out = '';
    while (this.i < this.src.length && this.src[this.i] !== '"') {
      if (this.src[this.i] === '\\') {
        this.i++;
        out += this.src[this.i] ?? '';
      } else {
        out += this.src[this.i];
      }
      this.i++;
    }
    if (this.i >= this.src.length) this.fail('unterminated string');
    this.i++; // 收尾 "
    return out;
  }

  private value(): LuaValue {
    const c = this.peek();
    if (c === '{') return this.table();
    if (c === '"') return { t: 'str', v: this.string() };
    if (c === '-' || /\d/.test(c)) return { t: 'num', v: this.number() };
    const start = this.i;
    const id = this.ident();
    if (id === 'TRUE') return { t: 'bool', v: true };
    if (id === 'FALSE') return { t: 'bool', v: false };
    if (this.tryEat('.')) {
      const name = this.ident();
      return { t: 'enum', ns: id, name };
    }
    this.i = start;
    const bare = this.ident();
    return { t: 'ident', name: bare };
  }

  private table(): LuaValue {
    this.eat('{');
    const entries: Array<[string, LuaValue]> = [];
    while (this.peek() !== '}') {
      // 裸數字條目（真檔 ×5，如 `991.6,`）：原 lua array-part / 作者殘值 —
      // C++ 只以字串鍵讀取（:2233/:2405 起）→ parse-and-discard
      if (/[-\d]/.test(this.peek())) {
        this.value();
        if (this.tryEat(',')) continue;
        if (this.peek() === '}') break;
        this.fail('expected , or } after bare value');
      }
      const key = this.ident();
      this.eat('=');
      const v = this.value();
      entries.push([key, v]);
      if (!this.tryEat(',')) {
        if (this.peek() === '}') break;
        this.fail(`expected ',' or '}' after ${key}`);
      }
      if (this.peek() === '}') break; // 尾逗號寬容
    }
    this.eat('}');
    return { t: 'table', entries };
  }

  /** 檔案層：g_pEffectSet:AddEffectSetTemplet_LUA({...}) × N */
  parseScript(): Array<Record<string, LuaValue>> {
    const out: Array<Record<string, LuaValue>> = [];
    for (;;) {
      this.skipWs();
      if (this.i >= this.src.length) break;
      const start = this.i;
      const head = this.ident();
      if (head !== 'g_pEffectSet') this.fail(`expected g_pEffectSet, got ${head}`);
      this.eat(':');
      const fn = this.ident();
      if (fn !== 'AddEffectSetTemplet_LUA') this.fail(`expected AddEffectSetTemplet_LUA, got ${fn}`);
      this.eat('(');
      const tbl = this.table();
      this.eat(')');
      if (tbl.t !== 'table') this.fail('templet must be table');
      const map: Record<string, LuaValue> = {};
      for (const [k, v] of tbl.entries) map[k] = v; // lua 後者勝
      out.push(map);
      if (this.i <= start) this.fail('no progress');
    }
    return out;
  }
}

// ===== 取值 helper（型別不符 → throw；缺 → 預設） =====

type RawTable = Record<string, LuaValue>;

function getNum(t: RawTable, key: string, dflt: number): number {
  const v = t[key];
  if (v === undefined) return dflt;
  if (v.t !== 'num') throw new Error(`effectSet: ${key} expected number, got ${v.t}`);
  return v.v;
}

function getStr(t: RawTable, key: string, dflt: string): string {
  const v = t[key];
  if (v === undefined) return dflt;
  if (v.t !== 'str') throw new Error(`effectSet: ${key} expected string, got ${v.t}`);
  return v.v;
}

function getBool(t: RawTable, key: string, dflt: boolean): boolean {
  const v = t[key];
  if (v === undefined) return dflt;
  if (v.t !== 'bool') throw new Error(`effectSet: ${key} expected bool, got ${v.t}`);
  return v.v;
}

function getEnum<T extends string>(
  t: RawTable, key: string, allowed: readonly T[], dflt: T,
): T {
  const v = t[key];
  if (v === undefined) return dflt;
  if (v.t !== 'enum') throw new Error(`effectSet: ${key} expected enum, got ${v.t}`);
  if (!(allowed as readonly string[]).includes(v.name)) {
    throw new Error(`effectSet: ${key} unknown enum value ${v.ns}.${v.name}`);
  }
  return v.name as T;
}

/** 數值欄位可帶 IGNORE_DISTANCE 識別符（X2Define.h:34 = -1） */
function getNumOrIdent(t: RawTable, key: string, dflt: number): number {
  const v = t[key];
  if (v === undefined) return dflt;
  if (v.t === 'num') return v.v;
  if (v.t === 'ident') {
    if (v.name === 'IGNORE_DISTANCE') return IGNORE_DISTANCE;
    throw new Error(`effectSet: ${key} unknown identifier ${v.name}`);
  }
  throw new Error(`effectSet: ${key} expected number, got ${v.t}`);
}

function get3(
  t: RawTable, kx: string, ky: string, kz: string, dflt: number,
): [number, number, number] {
  return [
    getNum(t, kx, dflt),
    getNum(t, ky, dflt),
    getNum(t, kz, dflt),
  ];
}

function get2(
  t: RawTable, kmin: string, kmax: string, dflt: number,
): [number, number] {
  return [getNum(t, kmin, dflt), getNum(t, kmax, dflt)];
}

// ===== 已知欄位集（活路徑；其餘進 extra） =====

const SET_KEYS = new Set([
  'NAME', 'EVENT_TIMER_TYPE', 'AFFECTED_BY_UNIT_SCALE', 'DELETE_SHAKE_COUNT',
]);

const EFFECT_KEYS = new Set([
  'EFFECT_TYPE', 'NAME', 'HYPER_NAME', 'START_TIME', 'BONE_NAME',
  'WEAPON_BONE_NAME', 'WEAPON_BONE_WEAPON_INDEX', 'WEAPON_BONE_MODEL_INDEX',
  'RIDING_PET_BONE_NAME', 'POSITION_OFFSET_X', 'POSITION_OFFSET_Y',
  'POSITION_OFFSET_Z', 'TRACE', 'TRACE_MORE', 'TRACE_MATRIX', 'REVERSE_Y',
  'USE_LAND_POSITION', 'ROTATE_X', 'ROTATE_Y', 'ROTATE_Z',
  'APPLY_UNIT_ROTATION', 'APPLY_INSTANCE_SCALE', 'SCALE_X', 'SCALE_Y',
  'SCALE_Z', 'SCALE_X_ON_LEFT', 'SCALE_Y_ON_LEFT', 'SCALE_Z_ON_LEFT',
  'START_WHEN_TRACE_TARGET_DEAD', 'PASSIVE_EFFECT', 'USE_SUB_ATTACK_LIST_SET',
  'SET_OVER_UI', 'BONE_TRACE_TARGET_MESH', 'TRACE_USER_TARGET_FORCE',
  'LIMIT_DISTANCE',
]);

const SHAKE_KEYS = new Set([
  'SHAKE_TYPE', 'START_TIME', 'LIMIT_DISTANCE', 'ONE_DIR_SPEED',
  'ONE_DIR_ACCEL', 'TWO_DIR_GAP', 'TWO_DIR_TIME', 'TWO_DIR_TIME_GAP',
  'FIXED_LOOK_VEC', 'EYE_SHAKE_COUNT', 'EYE_MOVE_SPEED_MIN',
  'EYE_MOVE_SPEED_MAX', 'EYE_MOVE_RANGE_MIN', 'EYE_MOVE_RANGE_MAX',
  'LOOK_AT_SHAKE_COUNT', 'LOOK_AT_MOVE_SPEED_MIN', 'LOOK_AT_MOVE_SPEED_MAX',
  'LOOK_AT_MOVE_RANGE_MIN', 'LOOK_AT_MOVE_RANGE_MAX',
]);

function extrasOf(t: RawTable, known: Set<string>): Record<string, LuaValue> {
  const out: Record<string, LuaValue> = {};
  for (const k of Object.keys(t)) {
    if (!known.has(k)) out[k] = t[k];
  }
  return out;
}

// ===== templet 映射 =====

function mapEffect(raw: RawTable): EffectSetEffect {
  const limitDistance = getNumOrIdent(raw, 'LIMIT_DISTANCE', -1); // :2346
  return {
    effectType: getEnum(raw, 'EFFECT_TYPE', EFFECT_TYPES, 'ET_INVALID'), // :2233
    name: getStr(raw, 'NAME', ''), // :2237
    hyperName: getStr(raw, 'HYPER_NAME', ''), // :2241
    startTime: getNum(raw, 'START_TIME', 0), // :2246
    boneName: getStr(raw, 'BONE_NAME', ''), // :2247
    weaponBoneName: getStr(raw, 'WEAPON_BONE_NAME', ''), // :2249
    weaponBoneWeaponIndex: getNum(raw, 'WEAPON_BONE_WEAPON_INDEX', 0), // :2251
    weaponBoneModelIndex: getNum(raw, 'WEAPON_BONE_MODEL_INDEX', 0), // :2252
    ridingPetBoneName: getStr(raw, 'RIDING_PET_BONE_NAME', ''), // :2255
    positionOffset: get3(raw, 'POSITION_OFFSET_X', 'POSITION_OFFSET_Y',
      'POSITION_OFFSET_Z', 0), // :2257-2259
    trace: getBool(raw, 'TRACE', false), // :2260
    traceMore: getBool(raw, 'TRACE_MORE', false), // :2262
    traceMatrix: getBool(raw, 'TRACE_MATRIX', false), // :2265
    reverseY: getBool(raw, 'REVERSE_Y', false), // :2270
    useLandPosition: getBool(raw, 'USE_LAND_POSITION', false), // :2273
    rotate: get3(raw, 'ROTATE_X', 'ROTATE_Y', 'ROTATE_Z', 0), // :2274-2276
    applyUnitRotation: getBool(raw, 'APPLY_UNIT_ROTATION', true), // :2277
    applyInstanceScale: getBool(raw, 'APPLY_INSTANCE_SCALE', true), // :2289
    scale: get3(raw, 'SCALE_X', 'SCALE_Y', 'SCALE_Z', 0), // :2292-2294
    scaleOnLeft: get3(raw, 'SCALE_X_ON_LEFT', 'SCALE_Y_ON_LEFT',
      'SCALE_Z_ON_LEFT', 0), // :2297-2299
    startWhenTraceTargetDead: getBool(raw, 'START_WHEN_TRACE_TARGET_DEAD', false),
    passiveEffect: getBool(raw, 'PASSIVE_EFFECT', false),
    useSubAttackListSet: getBool(raw, 'USE_SUB_ATTACK_LIST_SET', false),
    setOverUI: getBool(raw, 'SET_OVER_UI', false),
    boneTraceTargetMesh: getBool(raw, 'BONE_TRACE_TARGET_MESH', false),
    traceUserTargetForce: getBool(raw, 'TRACE_USER_TARGET_FORCE', false),
    limitDistance,
    // :2347-2350（MODIFY_CREATE_EFFECT_SET_LIMIT_DISTANCE 活 Always.h:1263）：
    // d>0 → d²；否則 sq 保持 EffectData ctor 預設 **-1**（h:322，spawn 檢查 >0 才擋）
    limitDistanceSq: limitDistance > 0 ? limitDistance * limitDistance : -1,
    extra: extrasOf(raw, EFFECT_KEYS),
  };
}

function mapCameraShake(raw: RawTable): EffectSetCameraShake {
  const limitDistance = getNumOrIdent(raw, 'LIMIT_DISTANCE', 0); // :2413（IGNORE ident → -1）
  // :2414-2422（EFFECTSET_CAMERASHAKE_DISTANCE_IGNORE 活 Always.h:1189）：
  // IGNORE(-1) → sq=IGNORE；0≠d → d²；缺省/0 → 不寫 → 保持 CameraShakeData ctor
  // 預設 LIMIT_DISTANCE_SQ = 800² = 640,000（h:149 + X2Define.h:31-32）
  let limitDistanceSq = LIMIT_DISTANCE_SQ;
  if (limitDistance === IGNORE_DISTANCE) {
    limitDistanceSq = IGNORE_DISTANCE; // :2415-2416
  } else if (limitDistance !== 0) {
    limitDistanceSq = limitDistance * limitDistance; // :2418-2419
  }
  return {
    shakeType: getEnum(raw, 'SHAKE_TYPE', SHAKE_TYPES, 'DECT_INVALID'), // :2405
    startTime: getNum(raw, 'START_TIME', 0), // :2409
    limitDistance,
    limitDistanceSq,
    oneDirSpeed: getNum(raw, 'ONE_DIR_SPEED', 0), // :2424
    oneDirAccel: getNum(raw, 'ONE_DIR_ACCEL', 0), // :2425
    twoDirGap: getNum(raw, 'TWO_DIR_GAP', 0), // :2426
    twoDirTime: getNum(raw, 'TWO_DIR_TIME', 0), // :2427
    twoDirTimeGap: getNum(raw, 'TWO_DIR_TIME_GAP', 0.05), // :2428
    fixedLookVec: getBool(raw, 'FIXED_LOOK_VEC', false), // :2430
    eyeShakeCount: getNum(raw, 'EYE_SHAKE_COUNT', 0), // :2432
    eyeMoveSpeed: get2(raw, 'EYE_MOVE_SPEED_MIN', 'EYE_MOVE_SPEED_MAX', 0),
    eyeMoveRange: get2(raw, 'EYE_MOVE_RANGE_MIN', 'EYE_MOVE_RANGE_MAX', 0),
    lookAtShakeCount: getNum(raw, 'LOOK_AT_SHAKE_COUNT', 0), // :2439
    lookAtMoveSpeed: get2(raw, 'LOOK_AT_MOVE_SPEED_MIN',
      'LOOK_AT_MOVE_SPEED_MAX', 0),
    lookAtMoveRange: get2(raw, 'LOOK_AT_MOVE_RANGE_MIN',
      'LOOK_AT_MOVE_RANGE_MAX', 0),
    extra: extrasOf(raw, SHAKE_KEYS),
  };
}

/**
 * 解析 EffectSet 明文 lua（KL → tools/kl_decompile.py 還原）。
 * 語義照抄 AddEffectSetTemplet_LUA（檔頭引證）：空 NAME/重名 set 跳過
 * （先進先贏）、ET_INVALID/空名 effect 跳過、DECT_INVALID shake 跳過、
 * EFFECTn/CAMERA_SHAKEn 順序由0遞增缺號即斷。
 */
export function parseEffectSetScript(text: string): EffectSetParseResult {
  const raws = new EffectSetParser(text).parseScript();
  const templets: EffectSetTemplet[] = [];
  const duplicateNames: string[] = [];
  const skippedSets: Array<{ index: number; reason: string }> = [];
  const seen = new Set<string>();

  raws.forEach((raw, index) => {
    const name = getStr(raw, 'NAME', ''); // :2205
    if (name === '') {
      skippedSets.push({ index, reason: 'empty NAME' }); // :2208
      return;
    }
    if (seen.has(name)) {
      duplicateNames.push(name); // :2213 先進先贏
      skippedSets.push({ index, reason: `duplicate NAME: ${name}` });
      return;
    }
    seen.add(name);

    const skippedEffects: EffectSetTemplet['skippedEffects'] = [];
    const effects: EffectSetEffect[] = [];
    // :2228 順序讀：缺號即斷
    for (let n = 0; ; n++) {
      const tbl = raw[`EFFECT${n}`];
      if (tbl === undefined) break;
      if (tbl.t !== 'table') throw new Error(`effectSet: EFFECT${n} expected table`);
      const sub = tbl.entries.length
        ? Object.fromEntries(tbl.entries) as RawTable
        : {};
      const effectType = getEnum(sub, 'EFFECT_TYPE', EFFECT_TYPES, 'ET_INVALID');
      if (effectType === 'ET_INVALID') {
        skippedEffects.push({ index: n, reason: 'ET_INVALID' }); // :2234
        continue;
      }
      const eff = mapEffect(sub);
      if (eff.name === '') {
        skippedEffects.push({ index: n, reason: 'empty NAME' }); // :2239
        continue;
      }
      effects.push(eff);
    }

    const skippedCameraShakes: EffectSetTemplet['skippedCameraShakes'] = [];
    const cameraShakes: EffectSetCameraShake[] = [];
    for (let n = 0; ; n++) {
      const tbl = raw[`CAMERA_SHAKE${n}`];
      if (tbl === undefined) break;
      if (tbl.t !== 'table') throw new Error(`effectSet: CAMERA_SHAKE${n} expected table`);
      const sub = tbl.entries.length
        ? Object.fromEntries(tbl.entries) as RawTable
        : {};
      const shakeType = getEnum(sub, 'SHAKE_TYPE', SHAKE_TYPES, 'DECT_INVALID');
      if (shakeType === 'DECT_INVALID') {
        skippedCameraShakes.push({ index: n, reason: 'DECT_INVALID' }); // :2406
        continue;
      }
      cameraShakes.push(mapCameraShake(sub));
    }

    templets.push({
      name,
      eventTimerType: getEnum(raw, 'EVENT_TIMER_TYPE',
        EFFECT_SET_TIMER_TYPES, 'ESTT_ANIM'), // :2218
      affectedByUnitScale: getBool(raw, 'AFFECTED_BY_UNIT_SCALE', true), // :2219
      deleteShakeCount: getNum(raw, 'DELETE_SHAKE_COUNT', -1), // :2222
      effects,
      cameraShakes,
      skippedEffects,
      skippedCameraShakes,
    });
  });

  return { templets, duplicateNames, skippedSets };
}
