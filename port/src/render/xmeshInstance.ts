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
// 20 個 CXMeshEvent_*::OnFrameMove 另接）。
//
// 播放層（docs/rendering/02 §1/§3/§4，XSkinMesh 播放）：
//   - 姿勢時鐘 poseTime（X_SKIN；m_pXSkinAnim 軌道時間對位——動畫系統獨立
//     於生命週期 → 所有 lifeType 共通推進）與事件鐘 aniTime 分離
//     （cpp:2105 GetNowAnimationTime 讀回僅 LT_PLAY_COUNT；LT_TIME/LT_MANUAL
//     事件鐘不動、姿勢照走——LT_TIME 1,870/3,338 多數因此受惠）。
//   - ANINAME → ChangeAnim(transition=true)+Play（cpp:2931-2942；set 未知
//     不切仍 Play、playType 預設 XAP_LOOP = h:288）→ 雙軌簿記
//     （aniPrevName/aniPrevTime 定格、TransT= newMax/10 無 XET :1269-1274、
//     下限 0.03 :1278、asset 未載 fallback 0.1 = h:41）。
//   - §4 結束語意：XAP_LOOP → 自我交叉淡入回捲（:773-779）、XAP_ONE →
//     XAS_STOP（:791 → NORENDER :849）、XAP_ONE_WAIT → XAS_WAIT（:795 凍結
//     姿勢）；IsAnimationEnd 同幀緣（m_bAnimEnd）→ nowPlayCount（:2111）。
//   - 混合權重 w=aniTransElapsed/aniTransDur（§8 w=t/TransT；render 端
//     xFrameLocalBlend 線性交叉淡入）；外部 AniClock（真蒙皮接線）路徑保留。
// ===========================================================================

// ===========================================================================
// ⑦ 事件套用層（20× CXMeshEvent_*::OnFrameMove → instance 呈現屬性袋）
//   事件體（cpp；SIMULATION+BUG_FIX 活路徑 `#ifdef` 上半）：
//     AniName:2918（X_MESH aniTime=0+換 AniData；X_SKIN ChangeAnim+Play）、
//     SlashTrace:2977（bool 直設）、AniSpeed:2997（random 直設）、
//     Color:3015-3040、OutLineColor:3077-3102、Position:3148-3183
//       （EVENT_SCENE 非fade 直設 pos+gap=0；fade 以 gap=remain×ratio 推進）、
//     Size:3219-3246、Velocity:3281-3349（BUG_FIX：flush(min)→設值；
//       fade：old≤min 捕 final + half-ratio 兩段 flush h:1291）、
//     Tex0UV:3387/Tex1UV:3449/Tex2UV:3511、
//     Rotate:3573-3608（**LOCAL_ROTATE_EFFECT → m_vRotateLocal**，
//       Always.h:3100 定義）、DirSpeed:3672-3698、BlackHoleTime:3735（直設）、
//     Crash:3753-3770（冷卻 nowResetCrash<resetCrash → return；結束段
//       max≤now → 0 否則 random）、ResetCrash:3787（直設）、
//     LightFlowImpact:3805/LightFlowPoint:3868、Sound:3928（m_SoundMap 播放→
//       port 以 playedSounds 觀察面）、RenderType:3953-3962
//       （**改 instance 的 templet 拷貝** renderType —— m_TempletData 為
//       per-instance 拷貝，故 port 建構 shallow clone）
//   標準 fade 三段（10 類共通，以 Color :3020-3038 為範本）：
//     非fade → random 直設；fade → (old≤min 捕 final) → (max≤now 貼 final)
//     → 否則 old'=max(old,min)、ratio=clamp((now−old')/(max−old'),0,1)、
//       cur += (final−cur)×ratio
//   final 修飾：SetFinalTime h:230-233（m_bFinal → ActualTime.max=finalTime；
//     RunEvent 每幀設：anim :2463-2471（aniMaxTime）、global :2508（m_fFinalTime）
//     → port：effTime = final ? [0, area對應clock.max/finalTime] : ev.time）
//   ctor 預設（cpp）：color/outline white :1302-1307、size(1,1,1) :1308-1310、
//     UV(0,0) :1323-1330、blackHolePosition 抽樣 :1298、blackHoleSpeed0 :1347、
//     dirSpeed0 :1338、lightFlow0 :1341、resetCrash **0.01** :1350、
//     nowResetCrash0 :1351、slashTrace false :1357、crash0 :2034
//   集成（OnFrameMove 後段）：posBefore :1575-1576、EVENT_SCENE gap :1635-1638、
//     bhSpeed=(bhPos−pos)/bhTime :1656、dirSpeed 移動 :1798（非 manual：以
//     rotate+rotateLocal 旋轉 +X；manual else :1817；dirSpeed==0 → 記
//     manualDirDegree :1828-1833）、bh 應用 :1833
//   velocity accum：flush(t,bAniTime) h:1291-1313（ani 分支以
//     globalTimeVelocity 反推 ani 對應時刻）、GetAniTimeVelocity h:1280-1289
// ===========================================================================

import type {
  XMeshEvent,
  XMeshEventValue,
  XMeshNumRange,
  XMeshTemplet,
} from './xmeshPlayer.js';

/** INSTANCE_STATE（h:1079-1091） */
export type XMeshInstanceState = 'IS_PLAY' | 'IS_DYING_BY_CRASH' | 'IS_DIE';

type Vec2 = [number, number];
type Vec3 = [number, number, number];
type Rgba = [number, number, number, number];

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);

/**
 * D3DXMatrixYawPitchRoll(yaw, pitch, roll) · (1,0,0)，角度制
 * （cpp:1800-1815：dir=(1,0,0) 以 rotate+rotateLocal 旋轉；R = Ry·Rx·Rz）
 */
function dirFromRotateDeg(xDeg: number, yDeg: number, zDeg: number): Vec3 {
  const d = Math.PI / 180;
  const x = xDeg * d;
  const y = yDeg * d;
  const z = zDeg * d;
  const cx = Math.cos(x);
  const sx = Math.sin(x);
  const cy = Math.cos(y);
  const sy = Math.sin(y);
  const cz = Math.cos(z);
  const sz = Math.sin(z);
  return [
    cz * cy + sz * sx * sy,
    sz * cx,
    -cz * sy + sz * sx * cy,
  ];
}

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
  /** ANINAME 換動畫時重置（C++ ChangeAnim → 動畫系統歸零） */
  reset(): void {
    this.t = 0;
    this.endedEdge = false;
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
  /** X_SKIN 姿勢時鐘（播放層 §4：m_pXSkinAnim 軌道時間；渲染取樣用——
   *  LT_TIME/LT_MANUAL 的 aniTime 事件鐘 cpp 不讀回（:2105 僅
   *  LT_PLAY_COUNT）而姿勢仍推進，兩鐘分離） */
  poseTime = 0;
  nowLifeTime = 0;
  nowResetCrash = 0;
  /** 前幀值（cpp:1603-1604） */
  aniTimeBefore = 0;
  globalTimeBefore = 0;
  /** velocity accum 時鐘（h:1291 m_fGlobalTimeVelocity） */
  globalTimeVelocity = 0;
  /** 建構抽樣（templet.landPosition 範圍；C++ m_fLandPosition 對位） */
  readonly landPosition: number;

  // ===== ⑦ 呈現屬性袋（h:1478-1540 事件驅動段；ctor 預設 cpp:1302-1357） =====
  color: Rgba = [1, 1, 1, 1]; // :1302 white
  colorFinal: Rgba = [1, 1, 1, 1]; // :1303
  outLineColor: Rgba = [1, 1, 1, 1]; // :1305
  outLineColorFinal: Rgba = [1, 1, 1, 1]; // :1306-1307
  size: Vec3 = [1, 1, 1]; // :1308
  sizeFinal: Vec3 = [1, 1, 1]; // :1309
  texStage0UV: Vec2 = [0, 0]; // :1323-1324
  texStage0UVFinal: Vec2 = [0, 0];
  texStage1UV: Vec2 = [0, 0]; // :1326-1327
  texStage1UVFinal: Vec2 = [0, 0];
  texStage2UV: Vec2 = [0, 0]; // :1329-1330
  texStage2UVFinal: Vec2 = [0, 0];
  /** LOCAL_ROTATE_EFFECT（Always.h:3100）：ROTATE 事件目標 = rotateLocal */
  rotateLocal: Vec3 = [0, 0, 0];
  rotate: Vec3 = [0, 0, 0]; // 渲染時 = angleDegree（:1459）
  rotateFinal: Vec3 = [0, 0, 0];
  dirSpeed = 0; // :1338
  dirSpeedFinal = 0;
  lightFlowImpact = 0; // :1341
  lightFlowImpactFinal = 0;
  lightFlowPoint: Vec3 = [0, 0, 0];
  lightFlowPointFinal: Vec3 = [0, 0, 0];
  blackHolePosition: Vec3; // :1298 抽樣
  blackHoleSpeed: Vec3 = [0, 0, 0]; // :1347
  blackHoleTime = 0;
  crash: Vec3 = [0, 0, 0]; // :2034
  resetCrash = 0.01; // :1350（nowResetCrash ⑥已有）
  slashTrace = false; // :1357
  positionGap: Vec3 = [0, 0, 0]; // EVENT_SCENE h:1497-1498
  positionFinal: Vec3 = [0, 0, 0];
  velocityFinal: Vec3 = [0, 0, 0];
  aniName?: string; // ANINAME（X_SKIN ChangeAnim；X_MESH 換 AniData）
  aniPlayType?: string;
  // ===== 播放層（docs/rendering/02 §1/§3/§4；CKTDGXSkinAnim 狀態機） =====
  /** XAS_STOP（ctor :36；未 Play 不渲染 :849）/ XAP_* 結束 → WAIT/STOP（§4） */
  aniAnimState: 'XAS_STOP' | 'XAS_PLAYING' | 'XAS_WAIT' = 'XAS_STOP';
  /** ChangeAnim 雙軌（§3）：舊 set 名（null = 無混合/硬切） */
  aniPrevName: string | null = null;
  /** 舊軌凍結時間（sec；cpp KeyTrackSpeed→0 近似：切換時定格） */
  aniPrevTime = 0;
  /** 混合時長 m_fTransitionTime（sec；§3 無 XET → newMax/10、下限 0.03；
   *  成員初值 0.1（h:41）——asset 未載時 fallback） */
  aniTransDur = 0.1;
  /** 混合已過（sec）→ w=elapsed/dur（§8 w=t/TransT）；Infinity=完成 */
  aniTransElapsed = Number.POSITIVE_INFINITY;
  /** name → set 時長（sec）；main.ts 依 asset.animSets 餵（§3 TransT 基準、
   *  §4 結束界；undefined = asset 未載 → fallback clock.max()） */
  animSetDurations?: Map<string, number>;
  playedSounds: string[] = []; // SOUND（m_SoundMap→觀察面）
  manualDir = false; // m_bManualDir（預設 false；Lua 側置）
  manualDirDegree: Vec3 = [0, 0, 0]; // :1828-1833 由移動反推
  posBefore: Vec3 = [0, 0, 0]; // :1575-1576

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
    // m_TempletData = *m_pOrgTemplet per-instance 拷貝（h:1418）——
    // RENDER_TYPE 事件（cpp:3954）會改 renderType，不可共用原模板
    this.templet = { ...templet };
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
    const bh = templet.blackHolePosition;
    this.blackHolePosition = [
      bh[0].min + (bh[0].max - bh[0].min) * this.rng(),
      bh[1].min + (bh[1].max - bh[1].min) * this.rng(),
      bh[2].min + (bh[2].max - bh[2].min) * this.rng(),
    ];
    if (opts.clock) {
      this.clock = opts.clock;
    } else {
      this.internal = new InternalAniClock(opts.aniMax ?? 1, () => this.aniPlaySpeed);
      this.clock = this.internal;
    }
  }

  /** instance 的 templet 拷貝（h:1418 m_TempletData；RENDER_TYPE 事件可改） */
  get templetData(): XMeshTemplet {
    return this.templet;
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

    // ── 播放層（docs/rendering/02 §4 OnFrameMove；m_pXSkinAnim 動畫系統
    //    獨立於實例生命週期 → 所有 lifeType 共通推進姿勢時鐘 poseTime）──
    let animEnd = false;
    let dur = this.clock.max();
    if (t.meshType === 'X_SKIN_MESH') {
      dur = this.animSetDurations?.get(this.aniName ?? '') ?? this.clock.max();
      if (this.internal) {
        if (this.aniAnimState === 'XAS_PLAYING') {
          this.poseTime += dt * this.aniPlaySpeed;
          const endAt = dur - this.aniTransDur;
          if (this.poseTime > endAt) {
            animEnd = true; // IsAnimationEnd（m_bAnimEnd，h:188 同幀緣）
            const playType = this.aniPlayType ?? 'XAP_LOOP'; // ctor h:37
            if (playType === 'XAP_ONE') {
              this.aniAnimState = 'XAS_STOP'; // cpp:791 → NORENDER :849
              this.poseTime = Math.max(endAt, 0);
            } else if (playType === 'XAP_ONE_WAIT') {
              this.aniAnimState = 'XAS_WAIT'; // cpp:795 凍結姿勢（每幀 refresh 0）
              this.poseTime = Math.max(endAt, 0);
            } else {
              // XAP_LOOP → ChangeAnim(同 set)（cpp:773-779）：自我交叉淡入
              this.aniPrevName = this.aniName ?? null;
              this.aniPrevTime = this.poseTime;
              this.aniTransDur = Math.max(dur / 10, 0.03);
              this.aniTransElapsed = 0;
              this.poseTime = 0;
            }
          } else {
            // 混合計時（WAIT/STOP 時凍結——AdvanceTime(0) 全局時間不動）
            this.aniTransElapsed = Math.min(
              this.aniTransElapsed + dt, this.aniTransDur,
            );
          }
        }
        // XAS_WAIT：poseTime 凍結；XAS_STOP：不更新
      } else {
        this.poseTime = this.clock.now(); // 外部時鐘（真蒙皮接線端自管）
      }
    }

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
        // X_SKIN_MESH（cpp:2105 m_fAniTime = GetNowAnimationTime() 讀回）
        this.aniTime = this.poseTime;
        if (t.bCrashLand && this.aniTime > t.fNotCheckLandTime && this.pos[1] <= this.landPosition) {
          this.nowPlayCount = this.maxPlayCount;
          this.state = 'IS_DYING_BY_CRASH';
        }
        // IsAnimationEnd 緣（cpp:2111；外部時鐘走 clock.ended()）
        if (animEnd || this.clock.ended()) {
          this.nowPlayCount++;
          if (this.nowPlayCount === this.maxPlayCount) this.playEnd();
        }
        this.finalTime = dur / this.aniPlaySpeed * this.maxPlayCount;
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
    // 播放層：X_SKIN 內建時鐘改由上方狀態機推進 poseTime（名目時鐘僅留
    // clock.max() fallback；X_MESH 分支內自推 aniTime（cpp:2078）不變）
  }

  private sampleRange(r: XMeshNumRange): number {
    return r.min + (r.max - r.min) * this.rng();
  }

  /** 事件值抽樣（xmeshPlayer XMeshEventValue；string 類由 switch 特處） */
  private sampleValue(v: XMeshEventValue): number[] {
    switch (v.kind) {
      case 'number': return [this.sampleRange(v.range)];
      case 'vec2': return [this.sampleRange(v.axes[0]), this.sampleRange(v.axes[1])];
      case 'vec3':
        return [
          this.sampleRange(v.axes[0]),
          this.sampleRange(v.axes[1]),
          this.sampleRange(v.axes[2]),
        ];
      case 'color':
        return [
          this.sampleRange(v.rgba[0]),
          this.sampleRange(v.rgba[1]),
          this.sampleRange(v.rgba[2]),
          this.sampleRange(v.rgba[3]),
        ];
      case 'bool': return [v.value ? 1 : 0];
      case 'string': return [];
    }
  }

  /**
   * 標準 fade 三段（cpp:3020-3038 Color 範本；10 類共通）：
   * 非fade → 直設 random；fade → (old≤min 捕 final) → (max≤now 貼)
   * → old'=max(old,min)、ratio=clamp((now−old')/(max−old'),0,1)、cur+=(final−cur)×ratio
   */
  private applyPair(
    cur: number[], fin: number[], ev: XMeshEvent,
    time: { min: number; max: number }, tOld: number, tNow: number,
  ): void {
    const sample = () => this.sampleValue(ev.value);
    if (!ev.fade) {
      const s = sample();
      for (let i = 0; i < cur.length; i++) cur[i] = s[i];
      return;
    }
    if (tOld <= time.min) {
      const s = sample();
      for (let i = 0; i < fin.length; i++) fin[i] = s[i];
    }
    if (time.max <= tNow) {
      for (let i = 0; i < cur.length; i++) cur[i] = fin[i];
      return;
    }
    let o = tOld;
    if (o < time.min) o = time.min;
    let r: number;
    if (time.max - o <= 0) r = tNow >= time.max ? 1 : 0;
    else r = clamp01((tNow - o) / (time.max - o));
    for (let i = 0; i < cur.length; i++) {
      cur[i] += (fin[i] - cur[i]) * r;
    }
  }

  /** UpdateVelocityAccumPosAndEventTimer（h:1291-1313 逐行） */
  private flushVelocityAccum(fTime: number, bAniTime: boolean): void {
    if (bAniTime) {
      if (
        this.aniTimeBefore <= fTime && fTime <= this.aniTime
        && this.globalTimeBefore <= this.globalTime
      ) {
        let r = (fTime - this.aniTimeBefore) / (this.aniTime - this.aniTimeBefore);
        r = clamp01(r);
        const gT = this.globalTimeBefore * (1 - r) + r * this.globalTime;
        if (this.globalTimeVelocity < gT) {
          const d = gT - this.globalTimeVelocity;
          this.velAccum[0] += this.velocity[0] * d;
          this.velAccum[1] += this.velocity[1] * d;
          this.velAccum[2] += this.velocity[2] * d;
        }
        this.globalTimeVelocity = gT;
      }
    } else {
      if (this.globalTimeVelocity < fTime) {
        const d = fTime - this.globalTimeVelocity;
        this.velAccum[0] += this.velocity[0] * d;
        this.velAccum[1] += this.velocity[1] * d;
        this.velAccum[2] += this.velocity[2] * d;
      }
      this.globalTimeVelocity = fTime;
    }
  }

  /** GetAniTimeVelocity（h:1280-1289）：globalTimeVelocity 反推 ani 對應時刻 */
  get aniTimeVelocity(): number {
    if (
      this.globalTimeBefore <= this.globalTime
      && this.aniTimeBefore <= this.aniTime
    ) {
      let r = (this.globalTimeVelocity - this.globalTimeBefore)
        / (this.globalTime - this.globalTimeBefore);
      r = clamp01(r);
      return this.aniTimeBefore * (1 - r) + r * this.aniTime;
    }
    return this.aniTime;
  }

  /** 20 類事件套用（檔頭引證；time = effective ActualTime） */
  private applyEvent(
    ev: XMeshEvent, time: { min: number; max: number },
    tOld: number, tNow: number, bAniTime: boolean,
  ): void {
    switch (ev.name) {
      case 'ANINAME': {
        // cpp:2931-2942：X_MESH aniTime=0（+換 AniData；port 無 XET → 記名）；
        // X_SKIN ChangeAnim(name, transition=true)+Play(playType)（預設
        // XAP_LOOP = CXMeshEvent_AniName ctor h:288）
        const name = ev.value.kind === 'string' ? ev.value.value : '';
        this.aniPlayType = ev.playType ?? 'XAP_LOOP';
        if (this.templet.meshType === 'X_SKIN_MESH') {
          // GetAnimSet 失敗 → 不切（沿用舊動畫），但仍 Play（:2937-2942）
          const dur = this.animSetDurations;
          const switchable = dur === undefined || dur.has(name);
          if (switchable) {
            // m_fTransitionTime 每次 ChangeAnim 都重算（:1269-1274 無 XET →
            // newMax/10、:1278 下限 0.03；asset 未載 fallback h:41=0.1）
            const newDur = dur?.get(name);
            this.aniTransDur = newDur !== undefined
              ? Math.max(newDur / 10, 0.03)
              : 0.1;
            if (this.aniName !== undefined && this.aniName !== '') {
              // ChangeAnim transition=true → 雙軌（§3）：舊軌定格於姿勢時刻
              this.aniPrevName = this.aniName;
              this.aniPrevTime = this.poseTime;
              this.aniTransElapsed = 0;
            } else {
              this.aniPrevName = null;
              this.aniTransElapsed = Number.POSITIVE_INFINITY;
            }
            this.aniName = name;
          }
          this.aniTime = 0;
          this.poseTime = 0; // SetTrackPosition(fStartTime=0) :1230
          this.aniAnimState = 'XAS_PLAYING'; // Play() :1079
        } else {
          this.aniName = name;
          this.aniTime = 0;
        }
        this.internal?.reset();
        break;
      }
      case 'ANISPEED': // :3004
        this.aniPlaySpeed = this.sampleValue(ev.value)[0];
        break;
      case 'SLASHTRACE': // :2979
        this.slashTrace = ev.value.kind === 'bool' ? ev.value.value : false;
        break;
      case 'COLOR': // :3020-3038
        this.applyPair(this.color, this.colorFinal, ev, time, tOld, tNow);
        break;
      case 'OUTLINECOLOR': // :3082-3100
        this.applyPair(this.outLineColor, this.outLineColorFinal, ev, time, tOld, tNow);
        break;
      case 'SIZE': // :3228-3244
        this.applyPair(this.size, this.sizeFinal, ev, time, tOld, tNow);
        break;
      case 'TEX0UV': // :3396-3414
        this.applyPair(this.texStage0UV, this.texStage0UVFinal, ev, time, tOld, tNow);
        break;
      case 'TEX1UV': // :3458-3476
        this.applyPair(this.texStage1UV, this.texStage1UVFinal, ev, time, tOld, tNow);
        break;
      case 'TEX2UV': // :3520-3538
        this.applyPair(this.texStage2UV, this.texStage2UVFinal, ev, time, tOld, tNow);
        break;
      case 'ROTATE': // :3586-3606（LOCAL_ROTATE_EFFECT → rotateLocal）
        this.applyPair(this.rotateLocal, this.rotateFinal, ev, time, tOld, tNow);
        break;
      case 'DIRSPEED': { // :3681-3696（標量對）
        const cur = [this.dirSpeed];
        const fin = [this.dirSpeedFinal];
        this.applyPair(cur, fin, ev, time, tOld, tNow);
        this.dirSpeed = cur[0];
        this.dirSpeedFinal = fin[0];
        break;
      }
      case 'LIGHTFLOWIMPACT': { // :3814-3832
        const cur = [this.lightFlowImpact];
        const fin = [this.lightFlowImpactFinal];
        this.applyPair(cur, fin, ev, time, tOld, tNow);
        this.lightFlowImpact = cur[0];
        this.lightFlowImpactFinal = fin[0];
        break;
      }
      case 'LIGHTFLOWPOINT': // :3877-3895
        this.applyPair(this.lightFlowPoint, this.lightFlowPointFinal, ev, time, tOld, tNow);
        break;
      case 'VELOCITY': // :3296-3349（BUG_FIX 活路徑）
        if (!ev.fade) {
          this.flushVelocityAccum(time.min, bAniTime);
          const s = this.sampleValue(ev.value);
          this.velocity[0] = s[0];
          this.velocity[1] = s[1];
          this.velocity[2] = s[2];
        } else {
          if (tOld <= time.min) {
            this.flushVelocityAccum(time.min, bAniTime);
            const s = this.sampleValue(ev.value);
            this.velocityFinal[0] = s[0];
            this.velocityFinal[1] = s[1];
            this.velocityFinal[2] = s[2];
          }
          const velClock = bAniTime ? this.aniTimeVelocity : this.globalTimeVelocity;
          const old2 = Math.max(velClock, time.min);
          const now2 = Math.min(tNow, time.max);
          if (old2 < now2) {
            let r = (now2 - old2) / (time.max - old2);
            r = clamp01(r);
            const vOld = [...this.velocity] as Vec3;
            const remain: Vec3 = [
              this.velocityFinal[0] - this.velocity[0],
              this.velocityFinal[1] - this.velocity[1],
              this.velocityFinal[2] - this.velocity[2],
            ];
            this.velocity[0] += remain[0] * (r * 0.5);
            this.velocity[1] += remain[1] * (r * 0.5);
            this.velocity[2] += remain[2] * (r * 0.5);
            this.flushVelocityAccum(now2, bAniTime);
            this.velocity[0] = vOld[0] + remain[0] * r;
            this.velocity[1] = vOld[1] + remain[1] * r;
            this.velocity[2] = vOld[2] + remain[2] * r;
          }
          if (time.max <= tNow) {
            this.velocity[0] = this.velocityFinal[0];
            this.velocity[1] = this.velocityFinal[1];
            this.velocity[2] = this.velocityFinal[2];
          }
        }
        break;
      case 'POSITION': { // :3157-3183（EVENT_SCENE）
        const sample = () => this.sampleValue(ev.value) as Vec3;
        if (!ev.fade) {
          this.pos = sample();
          this.positionGap = [0, 0, 0];
        } else {
          if (tOld <= time.min) this.positionFinal = sample();
          if (time.max <= tNow) {
            this.pos = sample();
            this.positionGap = [0, 0, 0];
          } else {
            let o = tOld;
            if (o < time.min) o = time.min;
            let r: number;
            if (time.max - o <= 0) r = tNow >= time.max ? 1 : 0;
            else r = clamp01((tNow - o) / (time.max - o));
            this.positionGap = [
              (this.positionFinal[0] - this.pos[0]) * r,
              (this.positionFinal[1] - this.pos[1]) * r,
              (this.positionFinal[2] - this.pos[2]) * r,
            ];
          }
        }
        break;
      }
      case 'BLACKHOLETIME': // :3737 直設
        this.blackHoleTime = this.sampleValue(ev.value)[0];
        break;
      case 'RESETCRASH': // :3789 直設
        this.resetCrash = this.sampleValue(ev.value)[0];
        break;
      case 'CRASH': // :3762-3770 冷卻 + 結束段
        if (this.nowResetCrash < this.resetCrash) return;
        this.nowResetCrash = 0;
        if (time.max <= tNow) this.crash = [0, 0, 0];
        else this.crash = this.sampleValue(ev.value) as Vec3;
        break;
      case 'SOUND': // :3936-3944（m_SoundMap → 觀察面）
        if (ev.value.kind === 'string') this.playedSounds.push(ev.value.value);
        break;
      case 'RENDER_TYPE': // :3962 改 instance templet 拷貝
        if (ev.value.kind === 'string') {
          this.templet.renderType =
            ev.value.value as XMeshTemplet['renderType'];
        }
        break;
      default:
        break; // 20 名之外（解析已擋）——防禦留空
    }
  }

  /** RunEvent（cpp:2443，活路徑 = IS_PLAY 兩迴圈 + h:1291 accum 更新） */
  private runEvent(): FiredXMeshEvent[] {
    const fired: FiredXMeshEvent[] = [];
    if (this.state !== 'IS_PLAY') return fired;
    const t = this.templet;

    // SetFinalTime（h:230-233）：final 事件 ActualTime=[0, finalTime]，
    // RunEvent 每幀設：anim → aniMax（:2463-2471，port=clock.max()）、
    // global → m_fFinalTime（:2508）
    const effTime = (ev: XMeshEvent, area: 'anim' | 'global') =>
      ev.final
        ? { min: 0, max: area === 'anim' ? this.clock.max() : this.finalTime }
        : ev.time;

    // anim 迴圈（cpp:2459-2503）
    for (const ev of t.animEvents) {
      const time = effTime(ev, 'anim');
      if (ev.fade) {
        // :2477-2478 now ≥ min && before < max
        if (this.aniTime >= time.min && this.aniTimeBefore < time.max) {
          fired.push({
            area: 'anim', name: ev.name, fade: true, final: ev.final,
            time, tOld: this.aniTimeBefore, tNew: this.aniTime, event: ev,
          });
          this.applyEvent(ev, time, this.aniTimeBefore, this.aniTime, true);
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
        this.applyEvent(ev, time, this.aniTimeBefore, this.aniTime, true);
      }
    }

    // global 迴圈（cpp:2506-2537）
    for (const ev of t.globalEvents) {
      const time = effTime(ev, 'global');
      if (ev.fade) {
        // :2514-2515
        if (this.globalTime >= time.min && this.globalTimeBefore < time.max) {
          fired.push({
            area: 'global', name: ev.name, fade: true, final: ev.final,
            time, tOld: this.globalTimeBefore, tNew: this.globalTime, event: ev,
          });
          this.applyEvent(ev, time, this.globalTimeBefore, this.globalTime, false);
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
        this.applyEvent(ev, time, this.globalTimeBefore, this.globalTime, false);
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

  /** 進一幀（OnFrameMove cpp:1573 活路徑骨架：delay → before → 生命 → 事件 → gap → 積分 → 着地 → dirSpeed → 黑洞） */
  update(dt: number): XMeshUpdateResult {
    // :1575-1576 posBefore（delay 前記錄）
    this.posBefore = [...this.pos] as Vec3;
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

    // EVENT_SCENE：m_vPos += m_vPositionGap（:1635-1638，每幀）
    this.pos[0] += this.positionGap[0];
    this.pos[1] += this.positionGap[1];
    this.pos[2] += this.positionGap[2];

    // 黑洞速度（:1656；bhTime 無遞減 —— 原檔無 -=）
    if (this.blackHoleTime > 0) {
      this.blackHoleSpeed = [
        (this.blackHolePosition[0] - this.pos[0]) / this.blackHoleTime,
        (this.blackHolePosition[1] - this.pos[1]) / this.blackHoleTime,
        (this.blackHolePosition[2] - this.pos[2]) / this.blackHoleTime,
      ];
    }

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

    // dirSpeed 移動（:1798-1833）
    if (this.dirSpeed !== 0) {
      if (!this.manualDir) {
        // :1800-1815 非 manual：以 rotate+rotateLocal 旋轉 +X（LOCAL_ROTATE_EFFECT）
        const dir = dirFromRotateDeg(
          this.rotate[0] + this.rotateLocal[0],
          this.rotate[1] + this.rotateLocal[1],
          this.rotate[2] + this.rotateLocal[2],
        );
        this.pos[0] += dir[0] * this.dirSpeed * dt;
        this.pos[1] += dir[1] * this.dirSpeed * dt;
        this.pos[2] += dir[2] * this.dirSpeed * dt;
      } else {
        // :1817-1825 manual：dir = radians(manualDirDegree) 直用（字面直譯；
        // rotate=GetDirVecToDegree 未接 —— 依賴後續渲染階段）
        const d = Math.PI / 180;
        this.pos[0] += this.manualDirDegree[0] * d * this.dirSpeed * dt;
        this.pos[1] += this.manualDirDegree[1] * d * this.dirSpeed * dt;
        this.pos[2] += this.manualDirDegree[2] * d * this.dirSpeed * dt;
      }
    } else {
      // :1828-1833 dirSpeed==0 → 由位移反推 manualDirDegree（正規化後
      // 逐分量 ToDegree —— 字面直譯）
      const d: Vec3 = [
        this.pos[0] - this.posBefore[0],
        this.pos[1] - this.posBefore[1],
        this.pos[2] - this.posBefore[2],
      ];
      const len = Math.hypot(d[0], d[1], d[2]);
      if (len > 0) {
        const k = (180 / Math.PI) / len;
        this.manualDirDegree = [d[0] * k, d[1] * k, d[2] * k];
      }
    }

    // 黑洞應用（:1833）
    this.pos[0] += this.blackHoleSpeed[0] * dt;
    this.pos[1] += this.blackHoleSpeed[1] * dt;
    this.pos[2] += this.blackHoleSpeed[2] * dt;

    return { state: this.state, fired };
  }
}
