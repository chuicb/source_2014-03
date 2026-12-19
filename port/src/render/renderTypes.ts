/**
 * 渲染型別與 RenderParam（technique 對應、參數套用、霧公式）
 *
 * 規格：docs/rendering/01-pipeline.md §4（RENDER_TYPE、EFFECT_PARAMETER）、
 * docs/rendering/06-cartoon-shader.md
 * - §1 RENDER_TYPE ↔ technique（KTDGXRenderer.h:8、cpp:24-44，19 techniques）
 * - §2 卡通結構：反面外殼外框（VertCartoon 法線膨脹）、RenderParam（h:94-184）、
 *   CARTOON_OUTLINE_WIDTH=1.2（X2Define.h:263）、CARTOON_TEX_TYPE（h:39-51）
 * - §6 WebGPU 移植對應（technique→pipeline 變體、外框→第二 draw cull front、
 *   ramp→sampler 查表）
 * - §8.3 BeginRender 參數套用全表、§8.4 FOG_WORLD 霧公式（cpp:348-410）
 *
 * 骨架偏離點：texOffsetStage1 已接 ramp 滾動（cartoon fsCartoon，§6 UV 滾動）、
 * stage0/2 因 demo 無 albedo 紋理保留欄位未用；PostEffect DOF（§4）未實作。
 */

// ---------------------------------------------------------------------------
// §1 RENDER_TYPE（KTDGXRenderer.h:8，順序 1:1；RT_END=19+1）
// ---------------------------------------------------------------------------

export const RT = {
  RT_REAL_COLOR: 0,
  RT_CARTOON_BLACK_EDGE: 1,
  RT_CARTOON_COLOR_EDGE: 2,
  RT_ADD_CARTOON_BLACK_EDGE: 3,
  RT_ADD_CARTOON_COLOR_EDGE: 4,
  RT_CARTOON: 5,
  RT_ADD_CARTOON: 6,
  RT_BLACK_EDGE: 7,
  RT_COLOR_EDGE: 8,
  RT_LIGHT_FLOW_WORLD_X: 9,
  RT_LIGHT_FLOW_WORLD_Y: 10,
  RT_LIGHT_FLOW_WORLD_Z: 11,
  RT_LIGHT_FLOW_WORLD_POINT: 12,
  RT_LIGHT_FLOW_LOCAL_X: 13,
  RT_LIGHT_FLOW_LOCAL_Y: 14,
  RT_LIGHT_FLOW_LOCAL_Z: 15,
  RT_LIGHT_FLOW_LOCAL_POINT: 16,
  RT_CARTOON_FADE: 17,
  RT_CARTOON_FADE_NONTEX: 18,
} as const;
export type RenderType = (typeof RT)[keyof typeof RT];
export const RT_END = 19;

/** s_akTechniqueNames[]（cpp:24-44）名稱表 */
export const TECHNIQUE_NAMES = [
  'REAL_COLOR', 'CARTOON_BLACK_EDGE', 'CARTOON_COLOR_EDGE',
  'ADD_CARTOON_BLACK_EDGE', 'ADD_CARTOON_COLOR_EDGE', 'CARTOON', 'ADD_CARTOON',
  'BLACK_EDGE', 'COLOR_EDGE',
  'LIGHT_FLOW_WORLD_X', 'LIGHT_FLOW_WORLD_Y', 'LIGHT_FLOW_WORLD_Z', 'LIGHT_FLOW_WORLD_POINT',
  'LIGHT_FLOW_LOCAL_X', 'LIGHT_FLOW_LOCAL_Y', 'LIGHT_FLOW_LOCAL_Z', 'LIGHT_FLOW_LOCAL_POINT',
  'CARTOON_FADE', 'CARTOON_FADE_NONTEX',
] as const;

// ---------------------------------------------------------------------------
// CARTOON_TEX_TYPE（h:39-51，ramp 貼圖）
// ---------------------------------------------------------------------------

export const CTT = {
  CTT_NORMAL: 0,
  CTT_RED: 1,
  CTT_GREEN: 2,
  CTT_VIOLET: 3,
  CTT_NORMAL_COUNTER: 4,
  CTT_DAMAGE: 5,
  CTT_INVINCIBLE: 6,
  CTT_PETRIFIED: 7,
  CTT_SKYBLUE: 8,
  CTT_SCARLET: 9,
} as const;
export type CartoonTexType = (typeof CTT)[keyof typeof CTT];

// ---------------------------------------------------------------------------
// §2 RenderParam（h:94-184）+ CARTOON_OUTLINE_WIDTH
// ---------------------------------------------------------------------------

export const CARTOON_OUTLINE_WIDTH = 1.2; // X2Define.h:263

export interface RenderParam {
  renderType: RenderType;
  cartoonTexType: CartoonTexType;
  lightPos: [number, number, number];
  fOutLineWide: number;
  outLineColor: [number, number, number, number];
  color: [number, number, number, number];
  fLightFlowWide: number;
  fLightFlowImpact: number;
  lightFlowPoint: [number, number, number];
  texOffsetStage0: [number, number];
  texOffsetStage1: [number, number];
  texOffsetStage2: [number, number];
  bAlphaBlend: boolean;
  bZWriteEnable: boolean;
  bZEnable: boolean;
  cullMode: 'none' | 'front' | 'back';
  srcBlend: 'src-alpha' | 'one';
  destBlend: 'inv-src-alpha' | 'one';
  bAlphaTestEnable: boolean;
  // FOG 欄（h:122-133）
  bFog: boolean;
  bFogShow: boolean;
  fogColor: [number, number, number, number];
  fogNearX: number;
  fogFarX: number;
  fogNearY: number;
  fogFarY: number;
  fogDensity: number;
}

/** 單位預設 = RT_CARTOON_BLACK_EDGE（X2GameUnit.cpp:108 m_BasicRenderType） */
export function defaultRenderParam(): RenderParam {
  return {
    renderType: RT.RT_CARTOON_BLACK_EDGE,
    cartoonTexType: CTT.CTT_NORMAL,
    lightPos: [0.5, 1.0, -0.3],
    fOutLineWide: CARTOON_OUTLINE_WIDTH,
    outLineColor: [0, 0, 0, 1],
    color: [1, 1, 1, 1],
    fLightFlowWide: 0,
    fLightFlowImpact: 0,
    lightFlowPoint: [0, 0, 0],
    texOffsetStage0: [0, 0],
    texOffsetStage1: [0, 0],
    texOffsetStage2: [0, 0],
    bAlphaBlend: false,
    bZWriteEnable: true,
    bZEnable: true,
    cullMode: 'back',
    srcBlend: 'src-alpha',
    destBlend: 'inv-src-alpha',
    bAlphaTestEnable: true,
    bFog: false,
    bFogShow: false,
    fogColor: [0, 0, 0, 0],
    fogNearX: 0,
    fogFarX: 10000,
    fogNearY: 0,
    fogFarY: 10000,
    fogDensity: 0,
  };
}

// ---------------------------------------------------------------------------
// §8.3 BeginRender 參數套用（→ shader uniform 結構，純函式可測）
// ---------------------------------------------------------------------------

export interface CartoonUniforms {
  color: [number, number, number, number];
  lightPos: [number, number, number]; // normalize(lightPos, w=1)
  fOutLineWide: number;
  outLineColor: [number, number, number, number];
  cartoonTexType: CartoonTexType;
  texOffsetStage0: [number, number];
  texOffsetStage1: [number, number];
  texOffsetStage2: [number, number];
  fLightFlowWide: number;
  fLightFlowImpact: number;
  lightFlowPoint: [number, number, number];
}

function normalize3(v: [number, number, number]): [number, number, number] {
  const len = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / len, v[1] / len, v[2] / len];
}

/** switch(renderType)（cpp:418-610）的參數子集 → uniforms */
export function applyRenderParamToUniforms(p: RenderParam): CartoonUniforms {
  const u: CartoonUniforms = {
    color: p.color,
    lightPos: normalize3(p.lightPos),
    fOutLineWide: p.fOutLineWide,
    outLineColor: p.outLineColor,
    cartoonTexType: p.cartoonTexType,
    texOffsetStage0: p.texOffsetStage0,
    texOffsetStage1: p.texOffsetStage1,
    texOffsetStage2: p.texOffsetStage2,
    fLightFlowWide: p.fLightFlowWide,
    fLightFlowImpact: p.fLightFlowImpact,
    lightFlowPoint: p.lightFlowPoint,
  };
  switch (p.renderType) {
    case RT.RT_BLACK_EDGE:
      // 僅 g_fOutLineWide（§8.3）
      u.fOutLineWide = p.fOutLineWide;
      break;
    case RT.RT_COLOR_EDGE:
      // g_OutLineColor + g_fOutLineWide
      u.outLineColor = p.outLineColor;
      break;
    case RT.RT_LIGHT_FLOW_WORLD_POINT:
    case RT.RT_LIGHT_FLOW_LOCAL_POINT:
      u.lightFlowPoint = p.lightFlowPoint; // (pt, w=1)
      break;
    default:
      break; // CARTOON 系全欄位帶入（上列初值）
  }
  return u;
}

// ---------------------------------------------------------------------------
// §8.4 FOG_WORLD 霧公式（cpp:348-410 → VS_Fog）
// ---------------------------------------------------------------------------

export interface FogUniforms {
  /** (xFar/(xFar-xNear), -1/(xFar-xNear), yFar/(yFar-yNear), 1/(Far-Near)) */
  g_fFog: [number, number, number, number];
  g_fEye: [number, number, number];
  g_fColor: [number, number, number, number];
  g_fDensity: number;
  g_bFog: boolean;
}

/** bFogShow && bFog 才設；否則 g_bFog=false */
export function computeFog(p: RenderParam, eye: readonly [number, number, number]): FogUniforms {
  if (!(p.bFogShow && p.bFog)) {
    return {
      g_fFog: [0, 0, 0, 0], g_fEye: [eye[0], eye[1], eye[2]], g_fColor: p.fogColor,
      g_fDensity: p.fogDensity, g_bFog: false,
    };
  }
  const x = p.fogFarX - p.fogNearX;
  const y = p.fogFarY - p.fogNearY;
  return {
    g_fFog: [
      p.fogFarX / (x || 1), -1 / (x || 1),
      p.fogFarY / (y || 1), 1 / (y || 1),
    ],
    g_fEye: [eye[0], eye[1], eye[2]],
    g_fColor: p.fogColor,
    g_fDensity: p.fogDensity,
    g_bFog: true,
  };
}

/** VS_Fog（fx:192-198）：max(距離霧, 高度霧) − density */
export function fogFactor(fog: FogUniforms, worldPos: [number, number, number]): number {
  if (!fog.g_bFog) return 0;
  const dx = worldPos[0] - fog.g_fEye[0];
  const dy = worldPos[1] - fog.g_fEye[1];
  const dz = worldPos[2] - fog.g_fEye[2];
  const xfog = fog.g_fFog[0] + Math.sqrt(dx * dx + dy * dy + dz * dz) * fog.g_fFog[1];
  const yfog = fog.g_fFog[2] + worldPos[1] * fog.g_fFog[3];
  return Math.max(xfog, yfog) - fog.g_fDensity;
}

// ---------------------------------------------------------------------------
// §6 LIGHT_FLOW 頻帶（骨架近似；fx :1358-1492 未逐行移植 —— 本式為 TS/WGSL
// 共同規格，shader 以同式實作）
// ---------------------------------------------------------------------------

/**
 * 流光增強係數 ∈ [0, wide]：
 * - 軸向（axis 0..2）：coord = 世界座標該軸分量
 * - POINT（axis 3）：coord = 距 lightFlowPoint 徑向距離
 * - 頻帶：`wide × (0.5 + 0.5 × sin(coord × FLOW_FREQ + impact))`
 * - impact = 相位（呼叫端以時間驅動）；wide = 振幅（fLightFlowWide）
 * - LOCAL/World：demo 無世界矩陣 → 同座標（骨架偏離點見 techniques header）
 */
export const FLOW_FREQ = 0.05;

export function flowFactor(p: RenderParam, worldPos: [number, number, number]): number {
  if (p.fLightFlowWide === 0) return 0;
  let coord: number;
  if (p.renderType === RT.RT_LIGHT_FLOW_WORLD_POINT
    || p.renderType === RT.RT_LIGHT_FLOW_LOCAL_POINT) {
    const dx = worldPos[0] - p.lightFlowPoint[0];
    const dy = worldPos[1] - p.lightFlowPoint[1];
    const dz = worldPos[2] - p.lightFlowPoint[2];
    coord = Math.sqrt(dx * dx + dy * dy + dz * dz);
  } else if (
    p.renderType === RT.RT_LIGHT_FLOW_WORLD_Y || p.renderType === RT.RT_LIGHT_FLOW_LOCAL_Y
  ) {
    coord = worldPos[1];
  } else if (
    p.renderType === RT.RT_LIGHT_FLOW_WORLD_Z || p.renderType === RT.RT_LIGHT_FLOW_LOCAL_Z
  ) {
    coord = worldPos[2];
  } else {
    coord = worldPos[0];
  }
  const band = 0.5 + 0.5 * Math.sin(coord * FLOW_FREQ + p.fLightFlowImpact);
  return p.fLightFlowWide * band;
}
