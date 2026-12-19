// ===========================================================================
// xmeshPlayer instance — CXMeshInstance 播放生命週期與事件觸發排程
// （XMeshPlayer 移植第二階段：模板解析見 xmeshPlayer.ts）
//
// 對應原始碼（build 旗標：KTDXLIB/KTDX.h:330 X2OPTIMIZE_…_SIMULATION、
//              :375 …_VELOCITY_ACCUM_BUG_FIX 皆定義；KTDXLIB/Always.h:2645
//              FIX_XMESH_PLAYER_GRAVITY_ERROR_TEST、:2660 EVENT_SCENE、
//              :3329 RAVEN_WEAPON_TAKER 皆定義 —— 即出貨活路徑）：
//   KTDXLIB/KTDGXMeshPlayer.h:1079-1091 enum INSTANCE_STATE（IS_PLAY/IS_DYING/
//                                       IS_DIE/IS_DYING_BY_CRASH）
//   KTDXLIB/KTDGXMeshPlayer.cpp:1573  CXMeshInstance::OnFrameMove
//   KTDXLIB/KTDGXMeshPlayer.cpp:1578  delay 守門（>0 扣秒回傳）
//   KTDXLIB/KTDGXMeshPlayer.cpp:1607-1608 before 值記錄（SIMULATION 版）
//   KTDXLIB/KTDGXMeshPlayer.cpp:1616-1620 狀態切換：IS_PLAY→PlayProcess、
//                                       IS_DIE→break（IS_DYING 迴圈被 :375 條掉）
//   KTDXLIB/KTDGXMeshPlayer.cpp:1633  RunEvent()
//   KTDXLIB/KTDGXMeshPlayer.cpp:1677  積分（FIX+SIMULATION 活路徑）：
//                                       vel += g·dt；accum += ½·g·dt² → :1683 pos += accum
//   KTDXLIB/KTDGXMeshPlayer.cpp:1737-1757 着地（bUseLand && nowLife>notCheckLand；
//                                       |vy|≤50 停、否則 vy×=−elasticCoeff；:1757）
//   KTDXLIB/KTDGXMeshPlayer.cpp:2057  PlayProcess：:2068 globalTime+=dt、
//                                       :2069 nowResetCrash+=dt、生命開關
//                                       :2074 LT_PLAY_COUNT、:2130-2132 LT_TIME
//                                       （≥max→PlayEnd）、:2152 LT_MANUAL(final=999999)
//   KTDXLIB/KTDGXMeshPlayer.cpp:2384-2391 PlayEnd → m_State = IS_DIE
//                                       （bUseDieEvent→IS_DYING 之徑 :2388-2389 已註解）
//   KTDXLIB/KTDGXMeshPlayer.cpp:1284-1290 建構抽樣 maxPlayCount/maxLifeTime/
//                                       die* ；:1297 gravity 抽樣
//   KTDXLIB/KTDGXMeshPlayer.cpp:2443  RunEvent（活路徑：僅 IS_PLAY 兩迴圈
//                                       + 結尾 UpdateVelocityAccumPosAndEventTimer
//                                       —— h:1291，:2634 呼叫）
//     anim 迴圈 :2459；fade :2477-2478（now≥min && before<max）；
//     非 fade :2493-2495（跨界 || (min==0 && before==0)）
//     global 迴圈 :2506；fade :2514-2515；非 fade :2530-2532
//     ——注意 :2495（anim 用 before==0）與 :2532（global 用 now==0）**不對稱**
//     ——port 如實直譯，不「修正」原檔。
//
// 移植範圍（第二階段）：狀態（IS_PLAY/IS_DYING_BY_CRASH/IS_DIE）+ 時間軸
// （global/ani/die/nowLife）+ 生命解析 + 觸發排程（fired 事件清單，含
// before/now 供後續套用）+ 積分/着地（事件**套用**至呈現屬性 = 第三階段，
// 20 個 CXMeshEvent_*::OnFrameMove 另接）。動畫時鐘：外部 AniClock（真蒙皮
// 接線用）或內建名目時鐘（C++ m_pXSkinAnim!=0 前提之 port 補足，docs 註記）。
// ===========================================================================

import type { XMeshEvent, XMeshTemplet } from './xmeshPlayer.js';

/** INSTANCE_STATE（h:1079-1091） */
export type XMeshInstanceState = 'IS_PLAY' | 'IS_DYING_BY_CRASH' | 'IS_DIE';

/** 外部動畫時鐘（對位 CXSkinAnim：GetNowAnimationTime/GetMaxAnimationTime/IsAnimationEnd） */
export interface AniClock {
  now(): number;
  max(): number;
  /** IsAnimationEnd —— 觸發緣計一次播放結束（見檔頭第三段說明） */
  ended(): boolean;
}

export interface FiredXMeshEvent {
  area: 'global' | 'anim';
  name: string;
  fade: boolean;
  final: boolean;
  time: { min: number; max: number };
  /** 觸發幀的時鐘 before→now（anim 迴圈用 ani 時鐘；global 用 globalTime） */
  tOld: number;
  tNew: number;
  /** 原事件（引回模板，供第三階段套用） */
  event: XMeshEvent;
}

export interface XMeshUpdateResult {
  state: XMeshInstanceState;
  fired: FiredXMeshEvent[];
}

export interface XMeshInstanceOptions {
  /** 可重複（mulberry32 類）；預設 Math.random */
  rng?: () => number;
  /** 建構延遲秒（m_fDelayTime，cpp:1242 預設0） */
  delay?: number;
  /** 外部動畫時鐘（X_SKIN 真接線）；缺省→內建名目時鐘 */
  clock?: AniClock;
  /** 內建名目時鐘的動畫長度（X_MESH fAniMaxTime 之替代；預設1） */
  aniMax?: number;
  /** 初始位置（C++ Create 參數 pos，cpp:1279） */
  pos?: [number, number, number];
}

/** 內建名目時鐘：以 aniPlaySpeed 推進、抵 max 緣時 ended=true 並回捲（X_MESH 循環語義） */
class InternalAniClock implements AniClock {
  t = 0;
  private endedEdge = false;
  constructor(public readonly duration: number, private speed: () => number) {}
  now(): number { return this.t; }
  max(): number { return this.duration; }
  ended(): boolean {
    const e = this.endedEdge;
    this.endedEdge = false; // 緣觸發：讀取即清
    return e;
  }
  /** 由 instance 於時鐘屬性（X_MESH 或無外部 clock）時呼叫 */
  advance(dt: number): void {
    this.t += dt * this.speed();
    if (this.t > this.duration) {
      this.t = 0;
      this.endedEdge = true;
    }
  }
}

/**
 * CXMeshInstance 移植（檔頭引證；第三階段套用另接）。
 */
export class XMeshInstance {
  /** 狀態（cpp:1616 switch；RAVEN（Always.h:3329）crash → IS_DYING_BY_CRASH） */
  state: XMeshInstanceState = 'IS_PLAY';

  // 時間軸（PlayProcess :2068/:2146、建構 :1285）
  globalTime = 0;
  aniTime = 0;
  nowLifeTime = 0;
  nowResetCrash = 0;
  /** 前幀值（cpp:1603-1604） */
  aniTimeBefore = 0;
  globalTimeBefore = 0;
  /** velocity accum 時鐘（h:1291 m_fGlobalTimeVelocity） */
  globalTimeVelocity = 0;
  /** 建構抽樣（templet.landPosition 範圍；C++ m_fLandPosition 對位） */
  readonly landPosition: number;

  // 生命（建構抽樣 cpp:1284-1290）
  readonly maxPlayCount: number;
  readonly maxLifeTime: number;
  readonly maxDiePlayCount: number;
  readonly maxDieLifeTime: number;
  nowPlayCount = 0;
  finalTime: number;

  aniPlaySpeed = 1;
  delayTime: number;

  // 積分（cpp:1279/:1297/:1677/:1683）
  pos: [number, number, number];
  velocity: [number, number, number] = [0, 0, 0];
  readonly gravity: [number, number, number];
  private velAccum: [number, number, number] = [0, 0, 0];

  private clock: AniClock;
  private internal?: InternalAniClock;
  private readonly templet: XMeshTemplet;
  private readonly rng: () => number;

  constructor(templet: XMeshTemplet, opts: XMeshInstanceOptions = {}) {
    this.templet = templet;
    this.rng = opts.rng ?? Math.random;
    this.maxPlayCount = Math.round(
      templet.playCount.min
      + (templet.playCount.max - templet.playCount.min) * this.rng(),
    );
    this.maxLifeTime =
      templet.lifeTime.min + (templet.lifeTime.max - templet.lifeTime.min) * this.rng();
    this.maxDiePlayCount = Math.round(
      templet.diePlayCount.min
      + (templet.diePlayCount.max - templet.diePlayCount.min) * this.rng(),
    );
    this.maxDieLifeTime =
      templet.dieLifeTime.min
      + (templet.dieLifeTime.max - templet.dieLifeTime.min) * this.rng();
    this.finalTime = 0;
    this.delayTime = opts.delay ?? 0;
    this.pos = [...(opts.pos ?? [0, 0, 0])] as [number, number, number];
    // gravity 抽樣（cpp:1297，CMinMax<D3DXVECTOR3> per-axis）
    const g = templet.gravity;
    this.gravity = [
      g[0].min + (g[0].max - g[0].min) * this.rng(),
      g[1].min + (g[1].max - g[1].min) * this.rng(),
      g[2].min + (g[2].max - g[2].min) * this.rng(),
    ];
    this.landPosition =
      templet.landPosition.min
      + (templet.landPosition.max - templet.landPosition.min) * this.rng();
    if (opts.clock) {
      this.clock = opts.clock;
    } else {
      this.internal = new InternalAniClock(opts.aniMax ?? 1, () => this.aniPlaySpeed);
      this.clock = this.internal;
    }
  }

  /** LT_MANUAL 外部結束 / PlayEnd（cpp:2384-2391 恆 → IS_DIE） */
  playEnd(): void {
    this.state = 'IS_DIE';
  }

  private playProcess(dt: number): void {
    // cpp:2068-2069（所有生命型別共通前綴）
    this.globalTime += dt;
    this.nowResetCrash += dt;

    const t = this.templet;
    if (t.lifeType === 'LT_PLAY_COUNT') {
      if (t.meshType === 'X_MESH') {
        // cpp:2078-2110：內部時鐘以速度推進、過 max 回捲計次
        this.aniTime += dt * this.aniPlaySpeed;
        if (t.bCrashLand && this.aniTime > t.fNotCheckLandTime
          && this.pos[1] <= this.landPosition) {
          this.nowPlayCount = this.maxPlayCount;
          this.state = 'IS_DYING_BY_CRASH'; // RAVEN_WEAPON_TAKER（Always.h:3329）
        }
        if (this.aniTime > this.clock.max()) {
          this.nowPlayCount++;
          if (this.nowPlayCount === this.maxPlayCount) this.playEnd();
          this.aniTime = 0;
        }
        this.finalTime = this.clock.max() / this.aniPlaySpeed * this.maxPlayCount;
      } else {
        // X_SKIN_MESH（cpp:2096-2127）：外部時鐘取樣
        this.aniTime = this.clock.now();
        if (t.bCrashLand && this.aniTime > t.fNotCheckLandTime && this.pos[1] <= this.landPosition) {
          this.nowPlayCount = this.maxPlayCount;
          this.state = 'IS_DYING_BY_CRASH';
        }
        if (this.clock.ended()) {
          this.nowPlayCount++;
          if (this.nowPlayCount === this.maxPlayCount) this.playEnd();
        }
        this.finalTime = this.clock.max() / this.aniPlaySpeed * this.maxPlayCount;
      }
    } else if (t.lifeType === 'LT_TIME') {
      // cpp:2130-2150：先判 ≥ 再累加（順序照抄）
      if (this.nowLifeTime >= this.maxLifeTime) {
        this.playEnd();
      } else if (t.bCrashLand && this.nowLifeTime > t.fNotCheckLandTime
        && this.pos[1] <= this.landPosition) {
        this.nowLifeTime = this.maxLifeTime;
        this.state = 'IS_DYING_BY_CRASH';
      } else {
        this.nowLifeTime += dt;
      }
      this.finalTime = this.maxLifeTime;
    } else {
      // LT_MANUAL（cpp:2152-2154）
      this.finalTime = 999999;
    }
    // X_MESH 於分支內自推 aniTime（cpp:2078）；名目時鐘（無外部 clock 之
    // X_SKIN 情境）於此推進並回捲
    if (this.internal && this.templet.meshType !== 'X_MESH') {
      this.internal.advance(dt);
    }
  }

  /** RunEvent（cpp:2443，活路徑 = IS_PLAY 兩迴圈 + h:1291 accum 更新） */
  private runEvent(): FiredXMeshEvent[] {
    const fired: FiredXMeshEvent[] = [];
    if (this.state !== 'IS_PLAY') return fired;
    const t = this.templet;

    // anim 迴圈（cpp:2459-2503）
    for (const ev of t.animEvents) {
      const time = ev.time;
      if (ev.fade) {
        // :2477-2478 now ≥ min && before < max
        if (this.aniTime >= time.min && this.aniTimeBefore < time.max) {
          fired.push({
            area: 'anim', name: ev.name, fade: true, final: ev.final,
            time, tOld: this.aniTimeBefore, tNew: this.aniTime, event: ev,
          });
        }
      } else if (
        // :2493-2495 跨界 || (min==0 && before==0)
        (this.aniTimeBefore < time.min && this.aniTime >= time.min)
        || (time.min === 0 && this.aniTimeBefore === 0)
      ) {
        fired.push({
          area: 'anim', name: ev.name, fade: false, final: ev.final,
          time, tOld: this.aniTimeBefore, tNew: this.aniTime, event: ev,
        });
      }
    }

    // global 迴圈（cpp:2506-2537）
    for (const ev of t.globalEvents) {
      const time = ev.time;
      if (ev.fade) {
        // :2514-2515
        if (this.globalTime >= time.min && this.globalTimeBefore < time.max) {
          fired.push({
            area: 'global', name: ev.name, fade: true, final: ev.final,
            time, tOld: this.globalTimeBefore, tNew: this.globalTime, event: ev,
          });
        }
      } else if (
        // :2530-2532 跨界 || (min==0 && **now==0**）——與 anim 不對稱，照抄
        (this.globalTimeBefore < time.min && this.globalTime >= time.min)
        || (time.min === 0 && this.globalTime === 0)
      ) {
        fired.push({
          area: 'global', name: ev.name, fade: false, final: ev.final,
          time, tOld: this.globalTimeBefore, tNew: this.globalTime, event: ev,
        });
      }
    }

    // UpdateVelocityAccumPosAndEventTimer(globalTime, false)（h:1291 非 ani 分支：
    // accum += vel × (t − velGlobalTime)；:2634 呼叫點）
    if (this.globalTimeVelocity < this.globalTime) {
      const d = this.globalTime - this.globalTimeVelocity;
      this.velAccum[0] += this.velocity[0] * d;
      this.velAccum[1] += this.velocity[1] * d;
      this.velAccum[2] += this.velocity[2] * d;
    }
    this.globalTimeVelocity = this.globalTime;
    return fired;
  }

  /** 進一幀（OnFrameMove cpp:1573 活路徑骨架：delay → before → 生命 → 事件 → 積分 → 着地） */
  update(dt: number): XMeshUpdateResult {
    // :1578-1581 delay 守門
    if (this.delayTime > 0) {
      this.delayTime -= dt;
      return { state: this.state, fired: [] };
    }
    // :1607-1608 before 記錄
    this.aniTimeBefore = this.aniTime;
    this.globalTimeBefore = this.globalTime;

    // :1616-1620 狀態切換（IS_DYING 迴圈被 KTDX.h:375 條掉；IS_DIE → 無）
    if (this.state === 'IS_PLAY') this.playProcess(dt);

    const fired = this.runEvent();

    // 積分（FIX+SIMULATION 活路徑 :1677 → :1683）
    this.velocity[0] += this.gravity[0] * dt;
    this.velocity[1] += this.gravity[1] * dt;
    this.velocity[2] += this.gravity[2] * dt;
    this.velAccum[0] += 0.5 * dt * dt * this.gravity[0];
    this.velAccum[1] += 0.5 * dt * dt * this.gravity[1];
    this.velAccum[2] += 0.5 * dt * dt * this.gravity[2];
    this.pos[0] += this.velAccum[0];
    this.pos[1] += this.velAccum[1];
    this.pos[2] += this.velAccum[2];
    this.velAccum = [0, 0, 0];

    // 着地（:1737 gate；landPosition=0 取向 —— templet.landPosition 為 CMinMax
    // 標量、C++ 於建構抽 m_fLandPosition；本階段以0為預設，抽樣欄位保留）
    const t = this.templet;
    if (t.bUseLand && this.nowLifeTime > t.fNotCheckLandTime) {
      if (this.pos[1] < this.landPosition) {
        this.pos[1] = this.landPosition;
        if (!t.bCrashLand) {
          if (this.velocity[1] < 0) {
            if (this.velocity[1] >= -50 && this.velocity[1] <= 50) {
              this.velocity[1] = 0; // :1749-1752
            } else {
              // :1757 vy ×= −elasticCoeff（每次命中抽樣）
              const ec = t.elasticCoeff.min
                + (t.elasticCoeff.max - t.elasticCoeff.min) * this.rng();
              this.velocity[1] *= -ec;
            }
          }
        }
      }
    }
    return { state: this.state, fired };
  }
}
