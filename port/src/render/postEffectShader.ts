// postEffectShader — XPostEffect.fx 五 technique 的 WGSL 直譯
// 引用同 postEffect.ts 檔頭（fx 行號指 KOM data041 → public/data/fx/XPostEffect.fx）
//   VS(:166-199 透傳) / FILTER_VS(:181-199 四 offset；demo 用 texel 運算於 PS)
//   PS(:201-211) DEPTH_PS(:213-216) HGB/VGB(:143-163) DOF_PS(:247-299)
//   PS_FILTER01(:302-307)

/** 全屏 quad VS（fx:166-199 VS 直傳：Pos、Tex、Diffuse=白） */
export const POST_EFFECT_WGSL = /* wgsl */ `
struct QuadIn {
  @location(0) pos: vec2f,
  @location(1) uv: vec2f,
};
struct QuadOut {
  @builtin(position) position: vec4f,
  @location(0) uv: vec2f,
};

@group(0) @binding(0) var tex0: texture_2d<f32>;
@group(0) @binding(1) var depthTex: texture_2d<f32>; // depth24plus → unfilterable-float
@group(0) @binding(2) var filterTex: texture_2d<f32>;
@group(0) @binding(3) var samp: sampler;             // filtering（color）
@group(0) @binding(4) var<uniform> texSize: vec2f;
@group(0) @binding(5) var depthSamp: sampler;        // non-filtering（depth 不可 filter，spec: DescriptorSampleType）

@vertex
fn vsPassthrough(input: QuadIn) -> QuadOut {
  var out: QuadOut;
  out.position = vec4f(input.pos, 0.0, 1.0);
  out.uv = input.uv;
  return out;
}

// fx:201-211 PS —— 透傳取樣
@fragment
fn psPassthrough(input: QuadOut) -> @location(0) vec4f {
  return textureSample(tex0, samp, input.uv);
}

// fx:213-216 DEPTH_PS —— 深度圖取樣輸出
@fragment
fn psDepth(input: QuadOut) -> @location(0) vec4f {
  return textureSample(depthTex, depthSamp, input.uv);
}

// fx:119-135 BlurWeights（13-tap 高斯，逐字）
const BLUR_WEIGHTS: array<f32, 13> = array<f32, 13>(
  0.002216, 0.008764, 0.026995, 0.064759, 0.120985, 0.176033,
  0.199471, 0.176033, 0.120985, 0.064759, 0.026995, 0.008764, 0.002216,
);

// fx:143-153 HGBProcessPS（PixelKernelH x=-6..+6，texel = px/TexSize）
@fragment
fn psBlurH(input: QuadOut) -> @location(0) vec4f {
  var acc = vec4f(0.0);
  for (var i = 0; i < 13; i = i + 1) {
    let px = f32(i) - 6.0;
    let offset = vec2f(px / texSize.x, 0.0);
    acc = acc + textureSample(tex0, samp, input.uv + offset) * BLUR_WEIGHTS[i];
  }
  return acc;
}

// fx:155-165 VGBProcessPS（PixelKernelV y=-6..+6）
@fragment
fn psBlurV(input: QuadOut) -> @location(0) vec4f {
  var acc = vec4f(0.0);
  for (var i = 0; i < 13; i = i + 1) {
    let py = f32(i) - 6.0;
    let offset = vec2f(0.0, py / texSize.y);
    acc = acc + textureSample(tex0, samp, input.uv + offset) * BLUR_WEIGHTS[i];
  }
  return acc;
}

// fx:247-299 DOF_PS 活躍碼：
//   fScale = 1；fDepth = saturate(depth.r × fScale)
//   return lerp(OriCol, BlurCol, fDepth)
@fragment
fn psDof(input: QuadOut) -> @location(0) vec4f {
  let depth = textureSample(depthTex, depthSamp, input.uv).r;
  let ori = textureSample(tex0, samp, input.uv);
  let blur = textureSample(filterTex, samp, input.uv);
  let f = clamp(depth * 1.0, 0.0, 1.0);
  return mix(ori, blur, f);
}

// fx:302-307 PS_FILTER01 —— fDepth = FilterCol.a → lerp
@fragment
fn psFilter01(input: QuadOut) -> @location(0) vec4f {
  let ori = textureSample(tex0, samp, input.uv);
  let filterCol = textureSample(filterTex, samp, input.uv);
  let f = clamp(filterCol.a, 0.0, 1.0);
  return mix(ori, filterCol, f);
}
`;
