/**
 * 卡通管線（WebGPU：cel ramp 查表 + 反面外殼外框雙 pass）
 *
 * 規格：docs/rendering/06-cartoon-shader.md
 * - §2 反面外殼外框：VertCartoon 沿法線膨脹 g_fOutLineWide（fx :120/:133）、
 *   g_OutLineColor；CARTOON_OUTLINE_WIDTH=1.2
 * - §8.1 雙 pass：p0 卡通 + p1 黑邊（CARTOON_BLACK_EDGE technique）
 * - §6 WebGPU 對應：technique→pipeline 變體、外框→第二 draw cull front、
 *   ramp→sampler 查表（CartoonNormal.bmp 等價）
 * - §2 ramp 貼圖：CARTOON_TEX_TYPE 換 ramp（Buff 狀態 CTT_DAMAGE…）
 *
 * 骨架偏離點：單一 CTT_NORMAL ramp（4 階木刻近似）；LIGHT_FLOW/fog 進 shader
 * 欄位但 demo 未啟用；無紋理 albedo（以 color uniform 代替）。
 */

import {
  type RenderParam,
  applyRenderParamToUniforms,
  CARTOON_OUTLINE_WIDTH,
} from './renderTypes.js';

// ---------------------------------------------------------------------------
// WGSL（§8.1：p0 卡通 + p1 黑邊）
// ---------------------------------------------------------------------------

export const CARTOON_WGSL = /* wgsl */ `
struct U {
  viewProj : mat4x4f,
  color : vec4f,
  lightPos : vec4f,          // xyz = 光方向（normalized, w=1）
  outLine : vec4f,           // rgb = 描邊色, w = g_fOutLineWide
};
@group(0) @binding(0) var<uniform> u : U;
@group(0) @binding(1) var rampTex : texture_2d<f32>;
@group(0) @binding(2) var rampSmp : sampler;

struct VOut {
  @builtin(position) pos : vec4f,
  @location(0) nor : vec3f,
};

// p0 卡通：N·L → ramp 查表（stage1 木刻色階）
@vertex fn vsMain(@location(0) p : vec3f, @location(1) n : vec3f) -> VOut {
  var o : VOut;
  o.pos = u.viewProj * vec4f(p, 1.0);
  o.nor = n;
  return o;
}
@fragment fn fsMain(i : VOut) -> @location(0) vec4f {
  let nl = clamp(dot(normalize(i.nor), normalize(u.lightPos.xyz)), 0.0, 1.0);
  let rampC = textureSample(rampTex, rampSmp, vec2f(nl, 0.5));
  return vec4f(rampC.rgb * u.color.rgb, u.color.a);
}

// p1 黑邊：沿法線膨脹（VertCartoon :120），cull front 畫背面外殼
@vertex fn vsOutline(@location(0) p : vec3f, @location(1) n : vec3f) -> VOut {
  var o : VOut;
  let expanded = p + normalize(n) * u.outLine.w;
  o.pos = u.viewProj * vec4f(expanded, 1.0);
  o.nor = n;
  return o;
}
@fragment fn fsOutline(i : VOut) -> @location(0) vec4f {
  return u.outLine;
}
`;

// ---------------------------------------------------------------------------
// ramp 貼圖（CartoonNormal.bmp 等價：4 階木刻）
// ---------------------------------------------------------------------------

export function buildCelRampTexture(device: GPUDevice): GPUTexture {
  const W = 256;
  const tex = device.createTexture({
    size: { width: W, height: 1 },
    format: 'rgba8unorm',
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  });
  const data = new Uint8Array(W * 4);
  // 4 階：暗 0.35 / 半暗 0.6 / 半亮 0.85 / 亮 1.0（木刻近似）
  const bands = [0.35, 0.6, 0.85, 1.0];
  for (let x = 0; x < W; x++) {
    const t = x / (W - 1);
    const band = bands[Math.min(3, Math.floor(t * 4))];
    const v = Math.round(band * 255);
    data[x * 4] = v;
    data[x * 4 + 1] = v;
    data[x * 4 + 2] = v;
    data[x * 4 + 3] = 255;
  }
  device.queue.writeTexture({ texture: tex }, data, { bytesPerRow: W * 4, rowsPerImage: 1 }, { width: W, height: 1 });
  return tex;
}

// ---------------------------------------------------------------------------
// pipeline 建構（technique → pipeline 變體，§6）
// ---------------------------------------------------------------------------

export interface CartoonPipelines {
  main: GPURenderPipeline; // p0：卡通（cull back）
  outline: GPURenderPipeline; // p1：外框（cull front，§6 反面外殼）
  rampTex: GPUTexture;
  rampView: GPUTextureView;
  rampSmp: GPUSampler;
  uniformBuf: GPUBuffer;
  bindGroup: GPUBindGroup;
}

export const CARTOON_UNIFORM_SIZE = 112; // mat4(64) + 3×vec4(48)

export function buildCartoonPipelines(
  device: GPUDevice,
  format: GPUTextureFormat,
): CartoonPipelines {
  const module = device.createShaderModule({ code: CARTOON_WGSL });
  const mk = (vs: string, fs: string, cull: GPUCullMode): GPURenderPipeline =>
    device.createRenderPipeline({
      layout: 'auto',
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
      fragment: { module, entryPoint: fs, targets: [{ format }] },
      primitive: { topology: 'triangle-list', cullMode: cull },
    });
  const main = mk('vsMain', 'fsMain', 'back');
  const outline = mk('vsOutline', 'fsOutline', 'front');

  const rampTex = buildCelRampTexture(device);
  const rampView = rampTex.createView();
  const rampSmp = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });
  const uniformBuf = device.createBuffer({
    size: CARTOON_UNIFORM_SIZE,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });
  const bindGroup = device.createBindGroup({
    layout: main.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: { buffer: uniformBuf } },
      { binding: 1, resource: rampView },
      { binding: 2, resource: rampSmp },
    ],
  });
  return { main, outline, rampTex, rampView, rampSmp, uniformBuf, bindGroup };
}

// ---------------------------------------------------------------------------
// uniform 組包（RenderParam + viewProj → 112B）
// ---------------------------------------------------------------------------

export function packCartoonUniform(
  buf: ArrayBuffer,
  viewProj: Float32Array, // 16
  param: RenderParam,
): void {
  const u = applyRenderParamToUniforms(param);
  const f = new Float32Array(buf);
  f.set(viewProj, 0); // 0..15
  f.set(u.color, 16); // 16..19
  f.set([u.lightPos[0], u.lightPos[1], u.lightPos[2], 1], 20); // 20..23
  f.set([
    u.outLineColor[0], u.outLineColor[1], u.outLineColor[2],
    param.fOutLineWide || CARTOON_OUTLINE_WIDTH,
  ], 24); // 24..27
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
