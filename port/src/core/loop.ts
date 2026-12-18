/**
 * 幀管線（固定 timestep + Future/Now 相位）
 *
 * 規格：docs/physics/01-frame-loop.md §3 —— CX2GUUser::OnFrameMove
 * (X2Lib/X2GUUser.cpp:6443–6746) 的 Future / Now 兩相位：
 *   - Future 相位：僅本地單元跑（預測），DoFrameMoveFuture :6368
 *   - Now 相位：所有人跑，DoFrameMove :6389
 *   - 順序不可倒置：physics/01 §4「同步語義（改寫時必須 1:1）」
 *
 * 本模組把該語義抽成可測試的固定步長迴圈：
 *   tick(realDt) → 0..maxSubFrames 次 { future(fixedDt); now(fixedDt); }
 *   再以剩餘 alpha 供渲染插值（渲染層才插值，模擬層永不插值 —— 同步語義要求）。
 */

export interface FramePhases {
  /** 僅 local 單元的預測相位（physics/01 §3.1） */
  future?(fixedDt: number): void;
  /** 所有單元的確定相位（physics/01 §3.2） */
  now(fixedDt: number): void;
  /** CX2Game::OnFrameMove 尾段：PostProcess/掉落物/DamageEffect/相機 (X2Game.cpp:2461 §1 順序) */
  post?(fixedDt: number): void;
}

export const DEFAULT_FIXED_DT = 1 / 60;

export class FixedTimestepLoop {
  private accum = 0;
  /** 已執行的固定步計數（對應 FrameUDPPack 幀計數語義，physics/01 §1.1） */
  frameCount = 0;

  constructor(
    private readonly phases: FramePhases,
    private readonly fixedDt = DEFAULT_FIXED_DT,
    private readonly maxSubSteps = 5,
  ) {}

  /**
   * @param realDt 真實經過秒數（requestAnimationFrame delta，夾 upper 防標籤頁喚醒暴衝）
   * @returns 本幀完成的固定步數與渲染插值 alpha ∈ [0,1)
   */
  tick(realDt: number): { steps: number; alpha: number } {
    const capped = Math.min(realDt, this.fixedDt * this.maxSubSteps);
    this.accum += capped;
    let steps = 0;
    while (this.accum >= this.fixedDt && steps < this.maxSubSteps) {
      this.phases.future?.(this.fixedDt);
      this.phases.now(this.fixedDt);
      this.phases.post?.(this.fixedDt);
      this.frameCount++;
      this.accum -= this.fixedDt;
      steps++;
    }
    return { steps, alpha: this.accum / this.fixedDt };
  }
}
