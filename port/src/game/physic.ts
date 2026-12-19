/**
 * PhysicProcess（角色移動物理，十五步藍本的純邏輯核心）
 *
 * 規格：docs/physics/02-physicprocess.md（「TS 重寫移動核心的藍本」）
 * - §1 PhysicParam（X2GameUnit.h:1025）、lua INIT_PHYSIC 載入
 *   （X2GameUnit.cpp:3179/3198，Elsword：data036/Elsword_SwordMan.lua:27-35）
 * - §1.1 速度取用鏈（X2GameUnit.h:2612-2615 GetWalkSpeed 四層、
 *   X2BuffTemplet.h:761/909 AdditionalStatByBuff）
 * - §1.2 TIME_SPEED（X2GameUnit.h:4294、X2GUUser.cpp:13544-13549/14694-14711）
 * - §2 十五步（X2GUUser.cpp:19542-，步 2/3/4/5/8/11/14 實作，其餘 hook）
 * - §3 輸入→速度（X2GUUser.cpp:25420-25560，DECREASE_WALK_SPEED_FACTOR=0.33）
 * - §5.2 水域公式（:19848-19930）、§5.3 重力雙旗標（:19862-19896）
 * - 常數（X2GUNPC.h:18-21、步 14）：MAGIC_SPEED_BOUND=800、
 *   MAGIC_MAX_UNIT_DISPLACE=25、MAGIC_DEFAULT_UNIT_DISPLACE=15、
 *   MAGIC_DEFAULT_UNIT_WIDTH=100、MAGIC_LINE_TOUCH_BOUND=1.0、LINE_RADIUS=30
 *
 * 骨架偏離點（roadmap 補齊）：
 * - 步 1/6/7/9/10/12/13（接觸線還原/動畫位移/推擠/穿牆/區域矩形/強制位移）
 *   → hook 佔位（呼叫端回傳回滾旗標）；
 * - 步 11 落地吸附的端點特例/CanDown 穿平台 → 以 isOnLine+canDown hook 近似；
 * - 速度取用鏈的 buff 公式細部（X2BuffTemplet.h:909）→ 四層可插拔。
 */

import type { LuaTable } from '../data/luaTable.js';

// ---------------------------------------------------------------------------
// §1 PhysicParam + Elsword INIT_PHYSIC 預設
// ---------------------------------------------------------------------------

export interface PhysicParam {
  nowSpeed: { x: number; y: number };
  /** 持續修正速度；(-1,-1)=停用（lua PASSIVE_SPEED_X/Y） */
  passiveSpeed: { x: number; y: number };
  /** 下壓加速度（長按↓額外重力） */
  fDownAccel: number;
  /** 水平速度衰減率（鬆鍵減速） */
  fReloadAccel: number;
  fGAccel: number;
  /** 最大下落速度（負值） */
  fMaxGSpeed: number;
  fWalkSpeed: number;
  fRunSpeed: number;
  fJumpSpeed: number;
  fDashJumpSpeed: number;
}

/** Elsword INIT_PHYSIC（data036/Elsword_SwordMan.lua:27-35） */
export function elswordPhysicParam(): PhysicParam {
  return {
    nowSpeed: { x: 0, y: 0 },
    passiveSpeed: { x: -1, y: -1 },
    fDownAccel: 0,
    fReloadAccel: 2000,
    fGAccel: 4000,
    fMaxGSpeed: -2000,
    fWalkSpeed: 500,
    fRunSpeed: 740,
    fJumpSpeed: 1500,
    fDashJumpSpeed: 2300,
  };
}

/**
 * 以反編譯 lua 的 INIT_PHYSIC 表覆寫 PhysicParam（assets/02 §3 直吃產物；
 * X2GameUnit.cpp:3179 `LUA_GET_VALUE` 同義，缺 key 保留預設）。
 *
 * key 對映：RUN_SPEED→fRunSpeed、WALK_SPEED→fWalkSpeed、JUMP_SPEED→fJumpSpeed、
 * DASH_JUMP_SPEED→fDashJumpSpeed、RELOAD_ACCEL→fReloadAccel、
 * G_ACCEL→fGAccel、MAX_G_SPEED→fMaxGSpeed。
 */
export function applyInitPhysic(p: PhysicParam, ip: LuaTable): void {
  const num = (k: string): number | undefined =>
    typeof ip[k] === 'number' ? (ip[k] as number) : undefined;
  type NumField =
    | 'fReloadAccel' | 'fGAccel' | 'fMaxGSpeed' | 'fDownAccel'
    | 'fWalkSpeed' | 'fRunSpeed' | 'fJumpSpeed' | 'fDashJumpSpeed';
  const map: Array<[string, NumField]> = [
    ['RUN_SPEED', 'fRunSpeed'],
    ['WALK_SPEED', 'fWalkSpeed'],
    ['JUMP_SPEED', 'fJumpSpeed'],
    ['DASH_JUMP_SPEED', 'fDashJumpSpeed'],
    ['RELOAD_ACCEL', 'fReloadAccel'],
    ['G_ACCEL', 'fGAccel'],
    ['MAX_G_SPEED', 'fMaxGSpeed'],
  ];
  for (const [luaKey, field] of map) {
    const v = num(luaKey);
    if (v !== undefined) p[field] = v;
  }
}

// ---------------------------------------------------------------------------
// §1.1 速度取用鏈（base → buff → socket% → rate 四層）
// ---------------------------------------------------------------------------

export interface SpeedLayers {
  /** lua base（SetBasicStatValue） */
  basic: number;
  /** buff FIX/RELATION 加算總和 */
  buffAdd?: number;
  /** buff 被動乘算總和（×(1+PassiveSum) 語意簡化為乘數） */
  buffMul?: number; // 預設 1
  /** socket 選項 %（SetOptionValue，小數） */
  socketPercent?: number; // 預設 0
  /** enchant freeze 臨時倍率 m_fRunJumpSpeedRate（預設 1） */
  rate?: number;
}

/** 四層合成（缺一不可；公式細部見頭部偏離點） */
export function composeSpeed(l: SpeedLayers): number {
  const withAdd = l.basic + (l.buffAdd ?? 0);
  const withBuff = withAdd * (l.buffMul ?? 1);
  const withSocket = withBuff * (1 + (l.socketPercent ?? 0));
  return withSocket * (l.rate ?? 1);
}

// ---------------------------------------------------------------------------
// §1.2 TIME_SPEED（動畫時間點改速）
// ---------------------------------------------------------------------------

export interface SpeedFactor {
  vSpeed: { x: number; y: number; z: number };
  /** 1=nowSpeed+=vSpeed；2=nowSpeed=vSpeed；3=passiveSpeed=vSpeed */
  iFlag: 1 | 2 | 3;
}

/** CommonFrameMoveFuture :14694-14711：越過 vSpeed.z 時套用並 erase（一次性） */
export function applySpeedFactors(
  factors: SpeedFactor[],
  animTime: number,
  nowSpeed: { x: number; y: number },
  passiveSpeed: { x: number; y: number },
): void {
  for (let i = factors.length - 1; i >= 0; i--) {
    const f = factors[i];
    if (animTime >= f.vSpeed.z) {
      if (f.iFlag === 1) {
        nowSpeed.x += f.vSpeed.x;
        nowSpeed.y += f.vSpeed.y;
      } else if (f.iFlag === 2) {
        nowSpeed.x = f.vSpeed.x;
        nowSpeed.y = f.vSpeed.y;
      } else {
        passiveSpeed.x = f.vSpeed.x;
        passiveSpeed.y = f.vSpeed.y;
      }
      factors.splice(i, 1);
    }
  }
}

// ---------------------------------------------------------------------------
// §5.2 水域參數 + §5.3 重力旗標
// ---------------------------------------------------------------------------

export interface WaterParams {
  bUnderWater: boolean;
  /** 世界絕對 Y（UNDERWATER_HEIGHT） */
  m_fWaterHeight: number;
  /** 預設 0.6 */
  m_fBuoyancy: number;
  /** 預設 0.8 */
  m_fResistance: number;
}

export function defaultWaterParams(): WaterParams {
  return { bUnderWater: false, m_fWaterHeight: 0, m_fBuoyancy: 0.6, m_fResistance: 0.8 };
}

export interface GravitySwitches {
  /** bLandConnect：踩線上 */
  bLandConnect: boolean;
  /** C++ 硬編技能狀態（§5.3） */
  m_bDisableGravity: boolean;
  /** lua 窗口 DISABLE_GRAVITY_TIME_START/END */
  m_bDisableGravityInScript: boolean;
  m_bRidingMachine: boolean;
}

// ---------------------------------------------------------------------------
// §2 PhysicProcess 核心步驟
// ---------------------------------------------------------------------------

export interface LineLike {
  index: number;
  /** 傳送帶速度（步 5，無則 0） */
  m_fSpeed: number;
}

export interface UnitMoveState {
  pos: { x: number; y: number; z: number };
  physic: PhysicParam;
  water: WaterParams;
  gravity: GravitySwitches;
  /** 步 4 方向（bIsRight → ±1，離地時 y=0 由呼叫端給 dir） */
  dirVector: { x: number; y: number; z: number };
  bIsRight: boolean;
  fSlowFactor: number; // 水中阻力累乘（初值 1）
  /** 步 5 腳踏線 */
  bFootOnLine: boolean;
  footLine?: LineLike;
  /** 步 14 landing（呼叫端 landPosition.y） */
  landY: number;
}

/** 步 2：水平衰減向 0（fReloadAccel × dt） */
export function stepHorizontalDecay(physic: PhysicParam, dt: number): void {
  const { nowSpeed } = physic;
  const dec = physic.fReloadAccel * dt;
  if (nowSpeed.x > 0) nowSpeed.x = Math.max(0, nowSpeed.x - dec);
  else if (nowSpeed.x < 0) nowSpeed.x = Math.min(0, nowSpeed.x + dec);
}

/** 步 3：水域/重力（§5.2 公式、§5.3 雙旗標；含 fDownAccel 不乘浮力） */
export function stepVertical(physic: PhysicParam, state: UnitMoveState, dt: number): void {
  const inWater = state.water.bUnderWater && state.pos.y <= state.water.m_fWaterHeight;
  const buoy = inWater ? state.water.m_fBuoyancy : 1.0;
  const g = state.gravity;
  const gravityOn = !g.bLandConnect && !g.m_bDisableGravity
    && !g.m_bDisableGravityInScript && !g.m_bRidingMachine;
  if (gravityOn) {
    physic.nowSpeed.y -= physic.fGAccel * dt * buoy;
    const clamp = physic.fMaxGSpeed * buoy;
    if (physic.nowSpeed.y < clamp) physic.nowSpeed.y = clamp;
    physic.nowSpeed.y -= physic.fDownAccel * dt; // 不乘浮力
    if (physic.nowSpeed.y < clamp) physic.nowSpeed.y = clamp;
  } else {
    physic.nowSpeed.y = 0; // 懸停
  }
}

/** 步 4：水平位移（dir × nowSpeed.x × fSlowFactor × dt；水中 resistance） */
export function stepHorizontalMove(state: UnitMoveState, dt: number): number {
  let slow = state.fSlowFactor;
  const inWater = state.water.bUnderWater && state.pos.y <= state.water.m_fWaterHeight;
  if (inWater) slow *= state.water.m_fResistance;
  const dx = state.dirVector.x * state.physic.nowSpeed.x * slow * dt;
  const dz = state.dirVector.z * state.physic.nowSpeed.x * slow * dt;
  state.pos.x += dx;
  state.pos.z += dz;
  return dx;
}

/** 步 5：傳送帶（bFootOnLine && 線有 m_fSpeed） */
export function stepConveyor(state: UnitMoveState, dt: number): void {
  if (state.bFootOnLine && state.footLine && state.footLine.m_fSpeed !== 0) {
    state.pos.x += state.dirVector.x * state.footLine.m_fSpeed * dt;
    state.pos.z += state.dirVector.z * state.footLine.m_fSpeed * dt;
  }
}

/** 步 8：垂直位移（上升被擋 → 夾住；否則 pos.y += vy×dt） */
export function stepVerticalMove(
  state: UnitMoveState,
  dt: number,
  canPassUp = true,
): void {
  const vy = state.physic.nowSpeed.y;
  if (vy > 0 && !canPassUp) {
    state.physic.nowSpeed.y = 0;
    return;
  }
  state.pos.y += vy * dt;
}

export interface LandingResult {
  touched: boolean;
  /** 下落/靜止 → 完整吸附（呼叫端依 landY 改 pos.y） */
  snapY: boolean;
  clearVerticalSpeed: boolean;
}

/** 步 11：落地判定（上升只同步 x,z；下落/靜止吸附+清速） */
export function stepLanding(
  state: UnitMoveState,
  isOnLine: boolean,
  onLineConnect: boolean,
): LandingResult {
  const vy = state.physic.nowSpeed.y;
  if (isOnLine) {
    if (vy > 0) {
      // 上升中：只同步 x,z（y 不動）
      return { touched: true, snapY: false, clearVerticalSpeed: false };
    }
    // 下落/靜止：完整吸附、nowSpeed.y=0、fDownAccel=0
    state.pos.y = state.landY;
    state.physic.nowSpeed.y = 0;
    state.physic.fDownAccel = 0;
    return { touched: true, snapY: true, clearVerticalSpeed: true };
  }
  if (state.gravity.bLandConnect && onLineConnect) {
    state.pos.y = state.landY;
    state.physic.nowSpeed.y = 0;
    state.physic.fDownAccel = 0;
    return { touched: false, snapY: true, clearVerticalSpeed: true };
  }
  return { touched: false, snapY: false, clearVerticalSpeed: false };
}

/** 步 14：腳踏線（|pos.y − landPos.y| < 1.0 && nowSpeed.y ≤ 0） */
export function stepFootOnLine(state: UnitMoveState): boolean {
  return Math.abs(state.pos.y - state.landY) < 1.0 && state.physic.nowSpeed.y <= 0;
}

// ---------------------------------------------------------------------------
// §3 輸入 → 速度
// ---------------------------------------------------------------------------

export const DECREASE_WALK_SPEED_FACTOR = 0.33;
export const MAGIC_SPEED_BOUND = 800;
export const MAGIC_MAX_UNIT_DISPLACE = 25;
export const MAGIC_DEFAULT_UNIT_DISPLACE = 15;
export const MAGIC_DEFAULT_UNIT_WIDTH = 100;
export const MAGIC_LINE_TOUCH_BOUND = 1.0;
export const LINE_RADIUS = 30;

/** Walk（25420）：nowSpeed.x = GetWalkSpeed()；方向由 dirVector(bIsRight) 決定（步 4） */
export function inputWalk(physic: PhysicParam, walkSpeed: number): void {
  physic.nowSpeed.x = Math.abs(walkSpeed);
}

/** Dash（25511）：本幀與前幀都按住才成立（m_BeforeInputData pure 判定） */
export function inputDash(
  physic: PhysicParam, dashSpeed: number,
  pureThisFrame: boolean, pureBeforeFrame: boolean,
): boolean {
  if (!(pureThisFrame && pureBeforeFrame)) return false;
  physic.nowSpeed.x = Math.abs(dashSpeed);
  return true;
}

/** DashJumpLandingStartFuture：nowSpeed.x *= 0.5 */
export function onDashJumpLandingStart(physic: PhysicParam): void {
  physic.nowSpeed.x *= 0.5;
}

/** DamageAirSmallStartFuture：vy += 700；vx ∓= walk×0.33（bAttackerFront） */
export function onDamageAirSmallStart(physic: PhysicParam, walkSpeed: number, attackerFront: boolean): void {
  physic.nowSpeed.y += 700;
  const dx = walkSpeed * DECREASE_WALK_SPEED_FACTOR;
  physic.nowSpeed.x += attackerFront ? -dx : dx;
}
