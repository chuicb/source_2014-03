import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  RT,
  RT_END,
  TECHNIQUE_NAMES,
  CTT,
  CARTOON_OUTLINE_WIDTH,
  defaultRenderParam,
  applyRenderParamToUniforms,
  computeFog,
  fogFactor,
  type RenderParam,
} from '../src/render/renderTypes.js';
import { packCartoonUniform, boxMesh, CARTOON_UNIFORM_SIZE } from '../src/render/cartoon.js';

test('RENDER_TYPE ↔ technique 名稱表（docs §1，19 techniques）', () => {
  assert.equal(Object.keys(RT).length, 19);
  assert.equal(RT_END, 19);
  assert.equal(TECHNIQUE_NAMES.length, 19);
  assert.equal(TECHNIQUE_NAMES[RT.RT_REAL_COLOR], 'REAL_COLOR');
  assert.equal(TECHNIQUE_NAMES[RT.RT_CARTOON_BLACK_EDGE], 'CARTOON_BLACK_EDGE');
  assert.equal(TECHNIQUE_NAMES[RT.RT_CARTOON_FADE], 'CARTOON_FADE');
  assert.equal(TECHNIQUE_NAMES[RT.RT_CARTOON_FADE_NONTEX], 'CARTOON_FADE_NONTEX');
  assert.equal(Object.keys(CTT).length, 10); // ramp 貼圖 10 種（§2）
  assert.equal(CTT.CTT_DAMAGE, 5);
  assert.equal(CTT.CTT_SCARLET, 9);
});

test('RenderParam 預設 = 單位預設 RT_CARTOON_BLACK_EDGE + 1.2 描邊', () => {
  const p = defaultRenderParam();
  assert.equal(p.renderType, RT.RT_CARTOON_BLACK_EDGE); // X2GameUnit.cpp:108
  assert.equal(p.fOutLineWide, CARTOON_OUTLINE_WIDTH); // X2Define.h:263
  assert.equal(p.cartoonTexType, CTT.CTT_NORMAL);
  assert.equal(p.cullMode, 'back');
  assert.equal(p.bZWriteEnable, true);
});

test('applyRenderParamToUniforms：光向量化 + RT 分支（§8.3）', () => {
  const p = defaultRenderParam();
  const u = applyRenderParamToUniforms(p);
  // normalize(lightPos)
  const len = Math.hypot(0.5, 1.0, -0.3);
  assert.ok(Math.abs(u.lightPos[0] - 0.5 / len) < 1e-9);
  assert.ok(Math.abs(u.lightPos[1] - 1.0 / len) < 1e-9);
  // BLACK_EDGE：僅 outLineWide（欄位仍在但語意只取 wide）
  const be = applyRenderParamToUniforms({ ...p, renderType: RT.RT_BLACK_EDGE });
  assert.equal(be.fOutLineWide, CARTOON_OUTLINE_WIDTH);
  // COLOR_EDGE：outLineColor 帶入
  const ce = applyRenderParamToUniforms({
    ...p, renderType: RT.RT_COLOR_EDGE, outLineColor: [1, 0, 0, 1],
  });
  assert.deepEqual(ce.outLineColor, [1, 0, 0, 1]);
  // POINT 流光：lightFlowPoint 帶入
  const fp = applyRenderParamToUniforms({
    ...p, renderType: RT.RT_LIGHT_FLOW_LOCAL_POINT, lightFlowPoint: [5, 6, 7],
  });
  assert.deepEqual(fp.lightFlowPoint, [5, 6, 7]);
});

test('FOG_WORLD 霧公式（§8.4 cpp:348-410 + VS_Fog fx:192-198）', () => {
  const p: RenderParam = { ...defaultRenderParam(), bFog: false, bFogShow: false };
  const off = computeFog(p, [0, 0, 0]);
  assert.equal(off.g_bFog, false);
  // 啟用：xFar/(Far-Near) 等斜率
  const on = computeFog(
    { ...p, bFog: true, bFogShow: true, fogNearX: 1000, fogFarX: 11000, fogNearY: 0, fogFarY: 10000, fogDensity: 0.5 },
    [0, 0, 0],
  );
  assert.equal(on.g_bFog, true);
  assert.ok(Math.abs(on.g_fFog[0] - 11000 / 10000) < 1e-9);
  assert.ok(Math.abs(on.g_fFog[1] - -1 / 10000) < 1e-9);
  assert.ok(Math.abs(on.g_fFog[3] - 1 / 10000) < 1e-9);
  // fogFactor = max(xfog, yfog) − density
  // eye 原點、點 (100,0,0)：xfog = 1.1 + 100×(−0.0001) = 1.09；yfog = 1 + 0 = 1 → max 1.09 − 0.5
  // eye 原點、點 (100,0,0)：dist=100 → xfog=1.1−0.01=1.09；yfog=1 → max−0.5
  const f = fogFactor(on, [100, 0, 0]);
  assert.ok(Math.abs(f - (1.1 - 0.01 - 0.5)) < 1e-9, `f=${f}`);
  // 高度霧取大：點 (0, 5000, 0) yfog = 1 + 0.5 = 1.5 > xfog
  const f2 = fogFactor(on, [0, 5000, 0]);
  assert.ok(Math.abs(f2 - (1 + 0.5 - 0.5)) < 1e-9, `f2=${f2}`);
  assert.equal(fogFactor(off, [100, 0, 0]), 0); // 關閉 → 0
});

test('packCartoonUniform 112B 佈局 + boxMesh 幾何', () => {
  const buf = new ArrayBuffer(CARTOON_UNIFORM_SIZE);
  const vp = new Float32Array(16);
  for (let i = 0; i < 16; i++) vp[i] = i;
  packCartoonUniform(buf, vp, defaultRenderParam());
  const f = new Float32Array(buf);
  assert.equal(f[0], 0);
  assert.equal(f[15], 15); // viewProj 0..15
  assert.equal(f[16], 1); // color r（預設白）
  // lightPos 歸一化後長度 1
  const len = Math.hypot(f[20], f[21], f[22]);
  assert.ok(Math.abs(len - 1) < 1e-6, `len=${len}`);
  assert.equal(f[23], 1); // w=1
  assert.ok(Math.abs(f[27] - CARTOON_OUTLINE_WIDTH) < 1e-6); // outLine.w = wide（f32 舍入）
  // boxMesh：24 頂點（6 面×4）+ 36 索引；法線單位長
  const m = boxMesh(0, 0, 0, 30, 90, 20);
  assert.equal(m.verts.length / 6, 24);
  assert.equal(m.indices.length, 36);
  for (let i = 0; i < 24; i++) {
    const nx = m.verts[i * 6 + 3];
    const ny = m.verts[i * 6 + 4];
    const nz = m.verts[i * 6 + 5];
    assert.ok(Math.abs(Math.hypot(nx, ny, nz) - 1) < 1e-6);
  }
  assert.equal(Math.max(...m.indices), 23); // 索引範圍
});
