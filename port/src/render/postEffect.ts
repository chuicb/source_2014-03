// ===========================================================================
// postEffect — CKTDGPostEffect + XPostEffect.fx 後處理（roadmap 偏離③收束）
// （docs/rendering/06-cartoon-shader.md §4/§8.6：DOF 為「實驗性」後處理）
//
// 對應原始碼：
//   KTDXLIB/KTDGPostEffect.h:6-55   class CKTDGPostEffect（technique[5]/參數 handle/TexScale）
//   KTDXLIB/KTDGPostEffect.cpp:30   enable=false、:31 processing=false
//   KTDXLIB/KTDGPostEffect.cpp:45   m_fTexScale = 2.f（RT ×2 尺寸 :135）
//   KTDXLIB/KTDGPostEffect.cpp:67   BeginRender 守門（effect/rt null → return）
//                                   → :70 processing=true；:76-80 EndRender → false
//   KTDXLIB/KTDGPostEffect.cpp:85   RenderPost 守門（effect&&rt&&enable）
//                                   :104-110 iTech=0；FILTER01+filter+hideDialog→4
//                                   :119 RenderQuadRHWPost 全屏 quad
//   KTDXLIB/KTDGPostEffect.cpp:147  LoadDataFile(L"XPostEffect.fx")（KOM 資產）
//   KTDXLIB/KTDGPostEffect.cpp:160-164 五 technique：PostEffectTest(/Depth/
//                                   Filter/DOF/Filter01)（[3]=DOF :163）
//   KTDXLIB/KTDGPostEffect.cpp:166-177 參數 handle：TexSizeX/Y、MAP_WIDTH/HEIGHT、
//                                   Tex0、DepthTex、FilterTex、weight、offsetX/Y
//
// FX 真檔（KOM data041.kom → public/data/fx/XPostEffect.fx，400 行，行號已驗）：
//   :71  g_cKernelSize = 13；:73-88/95-110 PixelKernelH/V ±6
//   :119-135 BlurWeights 13-tap 高斯（值逐字直抄）
//   :143 HGBProcessPS / :155 VGBProcessPS（水平→垂直兩 pass）
//   :201 PS 透傳 / :213 DEPTH_PS / :302 PS_FILTER01
//   :247-299 DOF_PS：depth=saturate(DepthTex.r×fScale)（fScale=1）
//             → lerp(OriCol, BlurCol, depth)（:298-299）
//   :310/:320/:330/:359/:381 五 technique 定義
//
// 移植範圍：狀態機 + 五 shader 的 WGSL（POST_EFFECT_WGSL，wgsl gate 驗證）
// + DOF/高斯數學 CPU 鏡像（可測）。**⑬=C demo 接線（main.ts）**：場景 pass
// → color RT（viewport×texScale，cpp:135）+ depth24plus 前置（cartoon/line/
// particle 管線帶 depthStencil 寫深度 → DepthTex），post chain 全屏 quad →
// swapchain；Delete=enable（doc06 §4 DIK_DELETE）、O=technique 循環 [0,1,3,2]
// （[4] Filter01.tga 缺檔不入）；depth 取樣走 non-filtering depthSamp（spec：
// depth 格式僅 depth/unfilterable-float sample type）。C++ 側 RenderPost 只選
// technique 0/4，DOF[3] 載入但未被自動選用（實驗性殘留 → demo 手動開放）。
// ===========================================================================

import { POST_EFFECT_WGSL } from './postEffectShader.js';

export { POST_EFFECT_WGSL };

/** 五 technique 名（KTDGPostEffect.cpp:160-164 直序） */
export const POST_TECHNIQUES = [
  'PostEffectTest',        // [0] PS 透傳（fx:310）
  'PostEffectTestDepth',   // [1] DEPTH_PS（fx:320）
  'PostEffectTestFilter',  // [2] HGB→VGB 高斯兩 pass（fx:330）
  'PostEffectTestDOF',     // [3] DOF_PS（fx:359；實驗性）
  'PostEffectTestFilter01',// [4] PS_FILTER01（fx:381）
] as const;
export type PostTechnique = (typeof POST_TECHNIQUES)[number];

/** 參數 handle 名（KTDGPostEffect.cpp:166-177 直序） */
export const POST_PARAM_NAMES = {
  texSizeX: 'TexSizeX',
  texSizeY: 'TexSizeY',
  mapWidth: 'MAP_WIDTH',
  mapHeight: 'MAP_HEIGHT',
  tex: 'Tex0',
  depthTex: 'DepthTex',
  filterTex: 'FilterTex',
  weight: 'weight',
  offsetX: 'offsetX',
  offsetY: 'offsetY',
} as const;

/** 13-tap 高斯權重（XPostEffect.fx:119-135 逐字） */
export const BLUR_WEIGHTS: readonly number[] = [
  0.002216, 0.008764, 0.026995, 0.064759, 0.120985, 0.176033,
  0.199471, 0.176033, 0.120985, 0.064759, 0.026995, 0.008764, 0.002216,
];

/** kernel 半徑（PixelKernelH/V：-6..+6，fx:71-110） */
export const BLUR_KERNEL_RADIUS = 6;
export const BLUR_KERNEL_SIZE = 13;

/** DOF fScale（fx:293 活躍碼 float fScale = 1.f；被註解舊版用 fCenter/fScale 另存） */
export const DOF_F_SCALE = 1.0;

function saturate(x: number): number {
  return x < 0 ? 0 : x > 1 ? 1 : x;
}

/**
 * DOF_PS 鏡像（XPostEffect.fx:296-299）：
 *   fDepth = saturate(depth.r × fScale)；return lerp(OriCol, BlurCol, fDepth)
 * depth=0 → 銳像、depth=1 → 全模糊（D3D 深度近小遠大 → 近清晰遠模糊）。
 */
export function composeDof(
  depthR: number,
  ori: readonly [number, number, number, number],
  blur: readonly [number, number, number, number],
  fScale: number = DOF_F_SCALE,
): [number, number, number, number] {
  const f = saturate(depthR * fScale);
  return [
    ori[0] + (blur[0] - ori[0]) * f,
    ori[1] + (blur[1] - ori[1]) * f,
    ori[2] + (blur[2] - ori[2]) * f,
    ori[3] + (blur[3] - ori[3]) * f,
  ];
}

/**
 * PS_FILTER01 鏡像（XPostEffect.fx:302-307）：fDepth = FilterCol.a → lerp。
 * 原檔無 saturate（與 DOF_PS 的 :298 不同），alpha 入值照抄。
 */
export function composeFilter01(
  ori: readonly [number, number, number, number],
  filterCol: readonly [number, number, number, number],
): [number, number, number, number] {
  const f = filterCol[3];
  return [
    ori[0] + (filterCol[0] - ori[0]) * f,
    ori[1] + (filterCol[1] - ori[1]) * f,
    ori[2] + (filterCol[2] - ori[2]) * f,
    ori[3] + (filterCol[3] - ori[3]) * f,
  ];
}

/** HGB/VGB 單軸高斯（fx:143-163；dir ∈ {(1,0),(0,1)}、offset 以 texel 計） */
export function gaussian1D(samples: readonly number[]): number {
  if (samples.length !== BLUR_KERNEL_SIZE) {
    throw new Error(`postEffect: expected ${BLUR_KERNEL_SIZE} samples`);
  }
  let acc = 0;
  for (let i = 0; i < BLUR_KERNEL_SIZE; i++) acc += samples[i] * BLUR_WEIGHTS[i];
  return acc;
}

export interface PostEffectOptions {
  /** effect 已建立（C++ m_pEffect != NULL） */
  hasEffect?: boolean;
  /** 場景 RT 已建立（C++ m_pPostEffectTex != NULL） */
  hasRT?: boolean;
  /** Filter01.tga 已載入（ADD_POSTEFEFCT_FILTER01，cpp:194） */
  hasFilter01?: boolean;
  /** DialogManager.GetHideDialog()（cpp:106） */
  hideDialog?: boolean;
}

/**
 * CKTDGPostEffect 狀態機移植（建構/Begin/End/RenderPost 守門邏輯直譯；
 * D3D 呼叫改為回傳決策 —— **⑬-C GPU 接線已落 main.ts**：scene RT+depth、
 * post chain、Delete/O 鍵，見檔頭）。
 */
export class PostEffect {
  /** m_bEnable（cpp:30，預設 false） */
  enable = false;
  /** m_bProcessing（cpp:31，預設 false） */
  processing = false;
  /** m_fTexScale（cpp:45，預設 2.f → RT = viewport ×2 :135） */
  texScale = 2;
  private opts: Required<PostEffectOptions>;

  constructor(opts: PostEffectOptions = {}) {
    this.opts = {
      hasEffect: opts.hasEffect ?? false,
      hasRT: opts.hasRT ?? false,
      hasFilter01: opts.hasFilter01 ?? false,
      hideDialog: opts.hideDialog ?? false,
    };
  }

  setResources(opts: PostEffectOptions): void {
    this.opts = { ...this.opts, ...opts };
  }

  /** BeginRender（cpp:67-71）：null 守門直接 return（processing 不變） */
  beginRender(): boolean {
    if (!this.opts.hasEffect || !this.opts.hasRT) return false;
    this.processing = true;
    return true;
  }

  /** EndRender（cpp:76-80）：null 守門直接 return */
  endRender(): boolean {
    if (!this.opts.hasEffect || !this.opts.hasRT) return false;
    this.processing = false;
    return true;
  }

  /**
   * RenderPost 技術選擇（cpp:85、104-110）：
   * 守門失敗 → null；預設 [0] 透傳；FILTER01 資源 + hideDialog → [4]。
   * [3] DOF 在原檔未被自動選用（實驗性），可用 force 指定。
   */
  renderPost(force?: number): number | null {
    if (!this.opts.hasEffect || !this.opts.hasRT || !this.enable) return null;
    let tech = 0;
    if (this.opts.hasFilter01 && this.opts.hideDialog) tech = 4;
    if (force !== undefined) {
      if (!Number.isInteger(force) || force < 0 || force > 4) {
        throw new Error(`postEffect: technique index out of range: ${force}`);
      }
      tech = force;
    }
    return tech;
  }

  /** RT 目標尺寸（cpp:135：viewport × m_fTexScale） */
  rtSize(viewportW: number, viewportH: number): { w: number; h: number } {
    return {
      w: Math.floor(viewportW * this.texScale),
      h: Math.floor(viewportH * this.texScale),
    };
  }
}
