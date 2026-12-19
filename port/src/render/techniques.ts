/**
 * RENDER_TYPE → technique 變體（docs/rendering/06 §1 對應表 + §8.1 pass 明細 +
 * §6 WebGPU pipeline key；docs/rendering/01 §4）
 *
 * - §1：19 個 technique ↔ s_akTechniqueNames[]（KTDGXRenderer.cpp:24-44，
 *   BOOST_STATIC_ASSERT == RT_END）；SetTechnique(m_ahTechniques[renderType])
 * - §8.1：**0 個 pixel shader**（grep -c PixelShader = 0，像素端全固定管線
 *   texstage）→ WebGPU 以 fragment entry 近似固定管線輸出；pass 結構：
 *   CARTOON_*_EDGE = p0 卡通 + p1 黑邊（雙 pass）、EDGE_ONLY = 只畫外框、
 *   FADE 走 real color 路徑、ADD_* = 加法混合
 * - §6：pipeline 變體 key = renderType（+ blend）；ramp/cartoonTexType 是
 *   紋理綁定差異（rampGroups[ctt]），不入 pipeline key
 *
 * 骨架偏離點（roadmap 補齊）：
 * - LIGHT_FLOW 頻帶公式為骨架近似（fx :1358-1492 未逐行移植，見
 *   renderTypes.flowFactor）；LOCAL/World 差異在無世界矩陣的 demo 近似為
 *   同座標系（原版 g_mWorldPalette）。
 */
import { RT, TECHNIQUE_NAMES } from './renderTypes.js';

/** p0 着色家族（§8.1 VS 陣列分組） */
export type ShadingMode = 'real' | 'cartoon' | 'flow';

/** pipeline 鍵（§6：technique → pipeline 變體；blend 差異併入 key） */
export type PipelineKey = 'real' | 'cartoon' | 'cartoonAdd' | 'outline' | 'flow';

export const PIPELINE_KEYS: readonly PipelineKey[] = [
  'real', 'cartoon', 'cartoonAdd', 'outline', 'flow',
];

export interface TechniqueVariant {
  rt: number;
  /** TECHNIQUE_NAMES[rt]（s_akTechniqueNames 1:1） */
  name: string;
  shading: ShadingMode;
  /** 主 pass（p0）pipeline；edgeOnly 時 = outline（單 pass 外框） */
  pipeline: PipelineKey;
  /** 雙 pass：p1 反面外殼外框（CARTOON_*_EDGE 四型 + ADD 兩型） */
  outlinePass: boolean;
  /** BLACK_EDGE/COLOR_EDGE：只畫外框（p0 即外框 pass） */
  edgeOnly: boolean;
  /** ADD_* → SrcBlend=ONE/DestBlend=ONE（§8.3 PushRenderState） */
  additive: boolean;
  /** 流光軸：0=x 1=y 2=z 3=point（POINT 型 → 以 lightFlowPoint 徑向） */
  flowAxis: 0 | 1 | 2 | 3;
  /** 0=world 1=local（§1 兩族） */
  flowSpace: 0 | 1;
}

function v(
  rt: number,
  shading: ShadingMode,
  pipeline: PipelineKey,
  over: Partial<TechniqueVariant> = {},
): TechniqueVariant {
  return {
    rt,
    name: TECHNIQUE_NAMES[rt],
    shading,
    pipeline,
    outlinePass: false,
    edgeOnly: false,
    additive: false,
    flowAxis: 0,
    flowSpace: 0,
    ...over,
  };
}

/** 19 變體表（§1/§8.1 逐列；序 = RENDER_TYPE 值序） */
const VARIANTS: readonly TechniqueVariant[] = [
  v(RT.RT_REAL_COLOR, 'real', 'real'), // :919 p0
  v(RT.RT_CARTOON_BLACK_EDGE, 'cartoon', 'cartoon', { outlinePass: true }), // :956 單位預設
  v(RT.RT_CARTOON_COLOR_EDGE, 'cartoon', 'cartoon', { outlinePass: true }), // :1090 彩邊
  v(RT.RT_ADD_CARTOON_BLACK_EDGE, 'cartoon', 'cartoonAdd', { outlinePass: true, additive: true }), // :1024
  v(RT.RT_ADD_CARTOON_COLOR_EDGE, 'cartoon', 'cartoonAdd', { outlinePass: true, additive: true }), // :1153
  v(RT.RT_CARTOON, 'cartoon', 'cartoon'), // :1217 無外框（飾品）
  v(RT.RT_ADD_CARTOON, 'cartoon', 'cartoonAdd', { additive: true }), // :1254
  v(RT.RT_BLACK_EDGE, 'real', 'outline', { edgeOnly: true }), // :1291 只畫外框
  v(RT.RT_COLOR_EDGE, 'real', 'outline', { edgeOnly: true }), // :1322 彩邊外框
  v(RT.RT_LIGHT_FLOW_WORLD_X, 'flow', 'flow', { flowAxis: 0, flowSpace: 0 }), // :1358
  v(RT.RT_LIGHT_FLOW_WORLD_Y, 'flow', 'flow', { flowAxis: 1, flowSpace: 0 }),
  v(RT.RT_LIGHT_FLOW_WORLD_Z, 'flow', 'flow', { flowAxis: 2, flowSpace: 0 }),
  v(RT.RT_LIGHT_FLOW_WORLD_POINT, 'flow', 'flow', { flowAxis: 3, flowSpace: 0 }), // :1415
  v(RT.RT_LIGHT_FLOW_LOCAL_X, 'flow', 'flow', { flowAxis: 0, flowSpace: 1 }), // :1435
  v(RT.RT_LIGHT_FLOW_LOCAL_Y, 'flow', 'flow', { flowAxis: 1, flowSpace: 1 }),
  v(RT.RT_LIGHT_FLOW_LOCAL_Z, 'flow', 'flow', { flowAxis: 2, flowSpace: 1 }),
  v(RT.RT_LIGHT_FLOW_LOCAL_POINT, 'flow', 'flow', { flowAxis: 3, flowSpace: 1 }), // :1492
  v(RT.RT_CARTOON_FADE, 'real', 'real'), // :1511 fade = real color 路徑
  v(RT.RT_CARTOON_FADE_NONTEX, 'real', 'real'), // :1535
];

/** renderType → 變體（0..18；越界 throw —— SetTechnique(m_ahTechniques[RT]) 同則） */
export function variantFor(renderType: number): TechniqueVariant {
  const got = VARIANTS[renderType];
  if (!got) {
    throw new RangeError(`renderType 越界：${renderType}（0..${VARIANTS.length - 1}）`);
  }
  return got;
}

export function allVariants(): readonly TechniqueVariant[] {
  return VARIANTS;
}
