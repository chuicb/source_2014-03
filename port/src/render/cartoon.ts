/**
 * 卡通管線（WebGPU：cel ramp 查表 + 反面外殼外框雙 pass + 全 technique 變體）
 *
 * 規格：docs/rendering/06-cartoon-shader.md + docs/rendering/01 §4
 * - §2 反面外殼外框：VertCartoon 沿法線膨脹 g_fOutLineWide（fx :120/:133）、
 *   g_OutLineColor；CARTOON_OUTLINE_WIDTH=1.2（X2Define.h:263）
 * - §8.1 雙 pass：p0 卡通 + p1 黑邊（**0 pixel shader** —— 像素端以 fragment
 *   entry 近似固定管線輸出）；FADE 走 real color 路徑
 * - §1/techniques.ts：19 technique → pipeline 變體（real/cartoon/cartoonAdd/
 *   outline/flow 五 pipeline + rampGroups[CTT]）
 * - §6 WebGPU 對應：technique→pipeline 變體、外框→第二 draw cull front、
 *   ramp→sampler 查表（CartoonNormal.bmp 等價）
 * - §8.3 BeginRender 參數套用全表（applyRenderParamToUniforms + pack）
 * - §8.4 FOG_WORLD：VS_Fog 公式入 vertex（computeFog/fogFactor 同式）
 * - §6 texOffset：stage1 = ramp（SetDeviceTexture(1)）→ ramp u 滾動
 *
 * 骨架偏離點（roadmap 補齊）：
 * - ramp 貼圖10 型以程序生成（原 CartoonNormal/Red/…bmp 未提取，色帶配方
 *   為近似）；LIGHT_FLOW 頻帶式見 renderTypes.flowFactor（fx 未逐行移植）；
 * - 無紋理 albedo（color uniform 代替）→ texOffsetStage0/2 保留欄位未用；
 * - LOCAL/World 流光在無世界矩陣的 demo 近似同座標系。
 */

import {
  type RenderParam,
  applyRenderParamToUniforms,
  computeFog,
  CARTOON_OUTLINE_WIDTH,
  CTT,
} from './renderTypes.js';
import { variantFor, type PipelineKey } from './techniques.js';

// ---------------------------------------------------------------------------
// WGSL（§8.1：vsBase/vsOutline × fsReal/fsCartoon/fsFlow/fsEdge）
// uniform 佈局 = packCartoonUniform（240B，float 序一一對應）
// ---------------------------------------------------------------------------

export const CARTOON_WGSL = /* wgsl */ `
struct U {
  viewProj : mat4x4f,   // 0..15
  color : vec4f,        // 16
  lightPos : vec4f,     // 20（xyz 光向，w=1）
  outLine : vec4f,      // 24（rgb 描邊色，w = g_fOutLineWide）
  flow : vec4f,         // 28（wide, impact, axis, space）
  flowPoint : vec4f,    // 32（xyz, usePoint）
  fogF : vec4f,         // 36（§8.4 g_fFog 斜率/截距）
  fogEye : vec4f,       // 40（xyz eye, w = g_bFog）
  fogColor : vec4f,     // 44
  fogMisc : vec4f,      // 48（density）
  texOff0 : vec4f,      // 52（stage0.xy, stage1.xy —— stage1=ramp）
  texOff1 : vec4f,      // 56（stage2.xy）
};
@group(0) @binding(0) var<uniform> u : U;
@group(0) @binding(1) var rampTex : texture_2d<f32>;
@group(0) @binding(2) var rampSmp : sampler;

struct VOut {
  @builtin(position) pos : vec4f,
  @location(0) nor : vec3f,
  @location(1) wpos : vec3f,
  @location(2) fog : f32,
};

// §8.4 VS_Fog（fx:192-198）：max(距離霧, 高度霧) − density；關閉 → 0
fn fogAt(wp : vec3f) -> f32 {
  if (u.fogEye.w < 0.5) { return 0.0; }
  let xpos = wp - u.fogEye.xyz;
  let xfog = u.fogF.x + length(xpos) * u.fogF.y;
  let yfog = u.fogF.z + wp.y * u.fogF.w;
  return max(xfog, yfog) - u.fogMisc.x;
}

// 霧混合：fog 回傳值 = 能見度（近1遠0，§8.4 測試語意）→ mix(fogColor, color, vis)
fn applyFog(c : vec4f, f : f32) -> vec4f {
  let vis = clamp(f, 0.0, 1.0);
  return vec4f(mix(u.fogColor.rgb, c.rgb, vis), c.a);
}

@vertex fn vsBase(@location(0) p : vec3f, @location(1) n : vec3f) -> VOut {
  var o : VOut;
  o.pos = u.viewProj * vec4f(p, 1.0);
  o.nor = n;
  o.wpos = p;
  o.fog = fogAt(p);
  return o;
}

// p1 外框：沿法線膨脹（VertCartoon fx:120），cull front 畫背面外殼
@vertex fn vsOutline(@location(0) p : vec3f, @location(1) n : vec3f) -> VOut {
  var o : VOut;
  let expanded = p + normalize(n) * u.outLine.w;
  o.pos = u.viewProj * vec4f(expanded, 1.0);
  o.nor = n;
  o.wpos = expanded;
  o.fog = fogAt(expanded);
  return o;
}

// REAL_COLOR / CARTOON_FADE（§8.1：fade 走 real color 路徑）
@fragment fn fsReal(i : VOut) -> @location(0) vec4f {
  return applyFog(u.color, i.fog);
}

// 卡通：N·L → ramp 查表（stage1；texOffsetStage1 滾動 = §6 UV 滾動接線）
@fragment fn fsCartoon(i : VOut) -> @location(0) vec4f {
  let nl = clamp(dot(normalize(i.nor), normalize(u.lightPos.xyz)), 0.0, 1.0);
  let u0 = fract(nl + u.texOff0.z);
  let rampC = textureSample(rampTex, rampSmp, vec2f(u0, 0.5));
  let c = vec4f(rampC.rgb * u.color.rgb, u.color.a);
  return applyFog(c, i.fog);
}

// LIGHT_FLOW（§6：flow wide/impact/point uniform；頻帶式 = flowFactor 同式，
// FLOW_FREQ=0.05 骨架近似）
@fragment fn fsFlow(i : VOut) -> @location(0) vec4f {
  var coord : f32;
  if (u.flowPoint.w > 0.5) {
    coord = distance(i.wpos, u.flowPoint.xyz);
  } else if (u.flow.z < 0.5) {
    coord = i.wpos.x;
  } else if (u.flow.z < 1.5) {
    coord = i.wpos.y;
  } else {
    coord = i.wpos.z;
  }
  let band = 0.5 + 0.5 * sin(coord * 0.05 + u.flow.y);
  let glow = u.flow.x * band;
  let c = vec4f(u.color.rgb + vec3f(glow), u.color.a);
  return applyFog(c, i.fog);
}

// 外框/EDGE_ONLY：g_OutLineColor（+霧）
@fragment fn fsEdge(i : VOut) -> @location(0) vec4f {
  return applyFog(u.outLine, i.fog);
}
`;

// ---------------------------------------------------------------------------
// X_MESH 卡通變體（RT_CARTOON* 粒子 MeshRenderType / XMesh templet
// RenderType → 描邊；port/README 留待補接）—— UBO 佈局 = X_MESH_WGSL
// 208B（mvp/model/color/light/emissive/specular/eye），綁定 0=UBO
// 1=ramp 2=sampler（粒子 mesh cpp 固定 CTT_NORMAL :4884）。
// **UBO 約定（cartoon 模式）**：mvp=viewProj、model=世界（非蒙皮）/
// I（蒙皮頂點已世界）→ vs 端 viewProj×model 合成；vsOutline 沿世界法線
// 膨脹（寬 = emissive.w，cpp :4888-4891 距離規則餵入）；fsEdge 描邊色
// = specular.rgb（BLACK_EDGE 黑 / COLOR_EDGE = 粒子色）。
// 未接（資料 0 實例/另案）：LIGHT_FLOW → 標準管線、ADD_* → 標準管線、
// 霧（xMesh 路徑本無）、mesh 貼圖 × ramp 乘算（粒子色直出，同單位卡通）。
// ---------------------------------------------------------------------------

export const X_MESH_CARTOON_WGSL = /* wgsl */ `
struct U {
  mvp : mat4x4f,      // 0（cartoon 模式 = viewProj）
  model : mat4x4f,    // 64（世界；蒙皮 = I）
  color : vec4f,      // 128（instColor × material.diffuse）
  light : vec4f,      // 144（xyz=光向，w=ambient——ramp 路徑未用）
  emissive : vec4f,   // 160（rgb 同原義；**w = 描邊寬**）
  specular : vec4f,   // 176（**rgb = 描邊色**；w 未用）
  eye : vec4f,        // 192（未用，保留佈局對位）
  texOffset : vec2f,  // 208（對位 X_MESH_WGSL；卡通 cel 無材質取樣 → 未用）
};
@group(0) @binding(0) var<uniform> u : U;
@group(0) @binding(1) var rampTex : texture_2d<f32>;
@group(0) @binding(2) var rampSmp : sampler;
struct VOut {
  @builtin(position) pos : vec4f,
  @location(0) nor : vec3f,
  @location(1) wpos : vec3f,
};
@vertex fn vs(@location(0) p : vec3f, @location(1) n : vec3f) -> VOut {
  var o : VOut;
  let wp = (u.model * vec4f(p, 1.0)).xyz;
  o.pos = u.mvp * vec4f(wp, 1.0);
  o.nor = (u.model * vec4f(n, 0.0)).xyz;
  o.wpos = wp;
  return o;
}
// p1 外框：沿世界法線膨脹（VertCartoon fx:120；寬 = emissive.w）
@vertex fn vsOutline(@location(0) p : vec3f, @location(1) n : vec3f) -> VOut {
  var o : VOut;
  let wp = (u.model * vec4f(p, 1.0)).xyz;
  let wn = (u.model * vec4f(n, 0.0)).xyz;
  let nl = length(wn);
  var dir = vec3f(0.0, 1.0, 0.0);
  if (nl > 1e-5) { dir = wn / nl; }
  let expanded = wp + dir * u.emissive.w;
  o.pos = u.mvp * vec4f(expanded, 1.0);
  o.nor = wn;
  o.wpos = expanded;
  return o;
}
// 卡通：N·L → ramp 查表 × 粒子色（CTT_NORMAL；同 fsCartoon 無霧版）
@fragment fn fsCartoonX(i : VOut) -> @location(0) vec4f {
  let nl = clamp(dot(normalize(i.nor), normalize(u.light.xyz)), 0.0, 1.0);
  let rampC = textureSample(rampTex, rampSmp, vec2f(nl, 0.5));
  return vec4f(rampC.rgb * u.color.rgb, u.color.a);
}
// 外框色：specular.rgb 儲存（BLACK_EDGE 黑 / COLOR_EDGE 粒子色）
@fragment fn fsEdgeX(i : VOut) -> @location(0) vec4f {
  return vec4f(u.specular.rgb, u.color.a);
}
`;

// ---------------------------------------------------------------------------
// ramp 貼圖（CartoonNormal.bmp 等價：4 階木刻；10 型程序近似 —— header 偏離點）
// ---------------------------------------------------------------------------

type Rgb = [number, number, number];

/** 各 CTT 的4 階色帶（暗→亮；tint 乘算 NORMAL 底） */
const RAMP_TINTS: Record<number, Rgb | 'inverse' | 'flat' | 'damage' | 'petrified'> = {
  [CTT.CTT_NORMAL]: [1, 1, 1],
  [CTT.CTT_RED]: [1, 0.45, 0.45],
  [CTT.CTT_GREEN]: [0.45, 1, 0.5],
  [CTT.CTT_VIOLET]: [0.75, 0.5, 1],
  [CTT.CTT_NORMAL_COUNTER]: 'inverse',
  [CTT.CTT_DAMAGE]: 'damage',
  [CTT.CTT_INVINCIBLE]: 'flat',
  [CTT.CTT_PETRIFIED]: 'petrified',
  [CTT.CTT_SKYBLUE]: [0.5, 0.8, 1],
  [CTT.CTT_SCARLET]: [0.9, 0.15, 0.1],
};

const NORMAL_BANDS = [0.35, 0.6, 0.85, 1.0];

/**
 * ramp 資料（256×4 RGBA，純函式可測）：
 * - 4 階木刻（§2 stage1 查表）；tint 型 = NORMAL × 色
 * - inverse（COUNTER）= 亮暗反轉；damage = 紅重色帶；flat（INVINCIBLE）≈白；
 *   petrified = 灰藍
 */
export function celRampData(ctt: number): Uint8Array<ArrayBuffer> {
  const W = 256;
  const data = new Uint8Array(W * 4);
  const tint = RAMP_TINTS[ctt] ?? [1, 1, 1];
  for (let x = 0; x < W; x++) {
    const t = x / (W - 1);
    const bandIdx = Math.min(3, Math.floor(t * 4));
    let band = NORMAL_BANDS[bandIdx];
    let rgb: Rgb;
    if (tint === 'inverse') {
      band = NORMAL_BANDS[3 - bandIdx];
      rgb = [band, band, band];
    } else if (tint === 'damage') {
      const dmg: Rgb[] = [
        [0.5, 0.1, 0.1], [0.75, 0.2, 0.15], [1, 0.45, 0.3], [1, 0.7, 0.6],
      ];
      rgb = dmg[bandIdx];
    } else if (tint === 'flat') {
      const flat: Rgb[] = [
        [0.9, 0.9, 1], [0.95, 0.95, 1], [1, 1, 1], [1, 1, 1],
      ];
      rgb = flat[bandIdx];
    } else if (tint === 'petrified') {
      const pet: Rgb[] = [
        [0.45, 0.45, 0.5], [0.55, 0.55, 0.6], [0.65, 0.65, 0.7], [0.75, 0.75, 0.8],
      ];
      rgb = pet[bandIdx];
    } else {
      rgb = [band * tint[0], band * tint[1], band * tint[2]];
    }
    data[x * 4] = Math.round(Math.min(1, rgb[0]) * 255);
    data[x * 4 + 1] = Math.round(Math.min(1, rgb[1]) * 255);
    data[x * 4 + 2] = Math.round(Math.min(1, rgb[2]) * 255);
    data[x * 4 + 3] = 255;
  }
  return data;
}

export function buildCelRampTexture(device: GPUDevice, ctt: number): GPUTexture {
  const W = 256;
  const tex = device.createTexture({
    size: { width: W, height: 1 },
    format: 'rgba8unorm',
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  });
  const data = celRampData(ctt);
  device.queue.writeTexture(
    { texture: tex }, data,
    { bytesPerRow: W * 4, rowsPerImage: 1 }, { width: W, height: 1 },
  );
  return tex;
}

// ---------------------------------------------------------------------------
// pipeline 建構（§6 technique → 變體；共享 bind group layout → rampGroups 跨
// pipeline 可換）
// ---------------------------------------------------------------------------

export interface CartoonPipelines {
  /** 五 pipeline 鍵（techniques.PipelineKey） */
  pipelines: Record<PipelineKey, GPURenderPipeline>;
  /** rampGroups[ctt]：CTT 換 ramp（Buff 狀態 CTT_DAMAGE…，§2） */
  rampGroups: GPUBindGroup[];
  uniformBuf: GPUBuffer;
}

/** mat4(64) + 14×vec4(224) = 240B（packCartoonUniform 同式） */
export const CARTOON_UNIFORM_SIZE = 240;

const CTT_COUNT = 10;

export function buildCartoonPipelines(
  device: GPUDevice,
  format: GPUTextureFormat,
): CartoonPipelines {
  const module = device.createShaderModule({ code: CARTOON_WGSL });
  // 共享 layout：uniform（VS+FS）/ ramp 紋理（FS）/ sampler（FS）
  const bgl = device.createBindGroupLayout({
    entries: [
      {
        binding: 0,
        visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
        buffer: { type: 'uniform' },
      },
      { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
      { binding: 2, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
    ],
  });
  const layout = device.createPipelineLayout({ bindGroupLayouts: [bgl] });

  const mk = (
    vs: string,
    fs: string,
    cull: GPUCullMode,
    additive: boolean,
  ): GPURenderPipeline => {
    const blend: GPUBlendState = additive
      ? { color: { srcFactor: 'one', dstFactor: 'one' }, alpha: { srcFactor: 'one', dstFactor: 'one' } }
      : { color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha' }, alpha: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha' } };
    return device.createRenderPipeline({
      layout,
      vertex: {
        module, entryPoint: vs,
        buffers: [{
          arrayStride: 24, // pos3 + nor3 (f32)
          attributes: [
            { shaderLocation: 0, offset: 0, format: 'float32x3' },
            { shaderLocation: 1, offset: 12, format: 'float32x3' },
          ],
        }],
      },
      fragment: {
        module, entryPoint: fs,
        targets: [{ format, blend }],
      },
      primitive: { topology: 'triangle-list', cullMode: cull },
      // ⑬=C depth 前置（PostEffect DepthTex 來源；doc06 §4/§8）：卡通面寫深度
      depthStencil: {
        format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less',
      },
    });
  };

  const pipelines: Record<PipelineKey, GPURenderPipeline> = {
    real: mk('vsBase', 'fsReal', 'back', false),
    cartoon: mk('vsBase', 'fsCartoon', 'back', false),
    cartoonAdd: mk('vsBase', 'fsCartoon', 'back', true),
    outline: mk('vsOutline', 'fsEdge', 'front', false),
    flow: mk('vsBase', 'fsFlow', 'back', false),
  };

  const rampSmp = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });
  const uniformBuf = device.createBuffer({
    size: CARTOON_UNIFORM_SIZE,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });
  const rampGroups: GPUBindGroup[] = [];
  for (let ctt = 0; ctt < CTT_COUNT; ctt++) {
    const rampView = buildCelRampTexture(device, ctt).createView();
    rampGroups.push(device.createBindGroup({
      layout: bgl,
      entries: [
        { binding: 0, resource: { buffer: uniformBuf } },
        { binding: 1, resource: rampView },
        { binding: 2, resource: rampSmp },
      ],
    }));
  }
  return { pipelines, rampGroups, uniformBuf };
}

// ---------------------------------------------------------------------------
// uniform 組包（§8.3 全表 + §8.4 霧 + flow/texOffset → 240B）
// ---------------------------------------------------------------------------

/**
 * 前28 float 與舊版相容（viewProj/color/lightPos/outLine）；其後：
 * flow(28) flowPoint(32) fogF(36) fogEye(40) fogColor(44) fogMisc(48)
 * texOff0(52) texOff1(56)。
 * eye 缺省 [0,0,0]（computeFog 用；demo 傳 cam.eye）。
 */
export function packCartoonUniform(
  buf: ArrayBuffer,
  viewProj: Float32Array, // 16
  param: RenderParam,
  eye: readonly [number, number, number] = [0, 0, 0],
): void {
  const u = applyRenderParamToUniforms(param);
  const fog = computeFog(param, eye);
  const variant = variantFor(param.renderType);
  const f = new Float32Array(buf);
  f.set(viewProj, 0); // 0..15
  f.set(u.color, 16); // 16..19
  f.set([u.lightPos[0], u.lightPos[1], u.lightPos[2], 1], 20); // 20..23
  f.set([
    u.outLineColor[0], u.outLineColor[1], u.outLineColor[2],
    param.fOutLineWide || CARTOON_OUTLINE_WIDTH,
  ], 24); // 24..27
  // flow：axis/space 由 renderType變體決定（techniques 1:1）
  f.set([param.fLightFlowWide, param.fLightFlowImpact, variant.flowAxis, variant.flowSpace], 28);
  f.set([
    param.lightFlowPoint[0], param.lightFlowPoint[1], param.lightFlowPoint[2],
    variant.flowAxis === 3 ? 1 : 0,
  ], 32);
  // §8.4 霧
  f.set(fog.g_fFog, 36);
  f.set([fog.g_fEye[0], fog.g_fEye[1], fog.g_fEye[2], fog.g_bFog ? 1 : 0], 40);
  f.set(fog.g_fColor, 44);
  f.set([fog.g_fDensity, 0, 0, 0], 48);
  // §6 texOffset（stage1 = ramp 滾動 → fsCartoon 用 texOff0.z）
  f.set([
    param.texOffsetStage0[0], param.texOffsetStage0[1],
    param.texOffsetStage1[0], param.texOffsetStage1[1],
  ], 52);
  f.set([param.texOffsetStage2[0], param.texOffsetStage2[1], 0, 0], 56);
}

// ---------------------------------------------------------------------------
// 盒網格（pos+nor 間插，36 索引）— demo 角色/木樁幾何
// ---------------------------------------------------------------------------

export interface BoxMesh {
  /** pos(3)+nor(3) 間插 */
  verts: Float32Array;
  indices: Uint16Array;
}

export function boxMesh(
  cx: number, cy: number, cz: number,
  hw: number, h: number, hd: number,
): BoxMesh {
  const c: [number, number, number][] = [
    [cx - hw, cy, cz - hd], [cx + hw, cy, cz - hd], [cx + hw, cy, cz + hd], [cx - hw, cy, cz + hd],
    [cx - hw, cy + h, cz - hd], [cx + hw, cy + h, cz - hd], [cx + hw, cy + h, cz + hd], [cx - hw, cy + h, cz + hd],
  ];
  // 6 面 × (4 頂點)：面序 -z +z -x +x -y +y
  const faces: { n: [number, number, number]; v: number[] }[] = [
    { n: [0, 0, -1], v: [0, 1, 2, 3] },
    { n: [0, 0, 1], v: [5, 4, 7, 6] },
    { n: [-1, 0, 0], v: [4, 0, 3, 7] },
    { n: [1, 0, 0], v: [1, 5, 6, 2] },
    { n: [0, -1, 0], v: [3, 2, 6, 7] },
    { n: [0, 1, 0], v: [4, 5, 1, 0] },
  ];
  const verts: number[] = [];
  const indices: number[] = [];
  let base = 0;
  for (const f of faces) {
    for (const vi of f.v) {
      verts.push(...c[vi], ...f.n);
    }
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
    base += 4;
  }
  return { verts: new Float32Array(verts), indices: new Uint16Array(indices) };
}
