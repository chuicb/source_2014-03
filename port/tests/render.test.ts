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
  flowFactor,
  FLOW_FREQ,
  type RenderParam,
} from '../src/render/renderTypes.js';
import { packCartoonUniform, boxMesh, CARTOON_UNIFORM_SIZE, celRampData } from '../src/render/cartoon.js';
import { variantFor, allVariants } from '../src/render/techniques.js';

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

// ---------------------------------------------------------------------------
// rendering/01–06 聚合：cel ramp（CTT×4 階）/ pack 擴充欄位 / flow 頻帶
// ---------------------------------------------------------------------------

test('cartoon：celRampData 10 型皆 256×4、配方兩兩相異', () => {
  const datas: Uint8Array[] = [];
  for (let ctt = 0; ctt < 10; ctt++) {
    const d = celRampData(ctt);
    assert.equal(d.length, 1024, `ctt=${ctt} size`);
    datas.push(d);
  }
  for (let a = 0; a < 10; a++) {
    for (let b = a + 1; b < 10; b++) {
      assert.ok(!datas[a].every((v, i) => v === datas[b][i]), `ctt ${a} vs ${b} distinct`);
    }
  }
});

test('cartoon：celRampData 色帶語意（NORMAL 單調 / DAMAGE 紅 / INVINCIBLE 白 / PETRIFIED 灰）', () => {
  const normal = celRampData(CTT.CTT_NORMAL);
  for (let x = 1; x < 256; x++) {
    assert.ok(normal[x * 4] >= normal[(x - 1) * 4], `normal band monotonic @${x}`);
  }
  const avg = (d: Uint8Array, off: number) => {
    let s = 0;
    for (let x = 0; x < 256; x++) s += d[x * 4 + off];
    return s / 256;
  };
  assert.ok(avg(celRampData(CTT.CTT_DAMAGE), 0) > avg(celRampData(CTT.CTT_DAMAGE), 2) + 40, 'damage redder');
  assert.ok(Math.abs(avg(normal, 0) - avg(normal, 2)) < 2, 'normal neutral');
  assert.ok(avg(celRampData(CTT.CTT_INVINCIBLE), 0) >= 220, 'invincible near-white');
  const pet = celRampData(CTT.CTT_PETRIFIED);
  assert.ok(Math.abs(avg(pet, 0) - avg(pet, 2)) < 16, 'petrified gray');
});

test('cartoon：packCartoonUniform flow 欄位（240B；f[28..35] 由變體決定）', () => {
  const vp = new Float32Array(16);
  for (let i = 0; i < 16; i++) vp[i] = i + 1;
  const p: RenderParam = {
    ...defaultRenderParam(),
    renderType: RT.RT_LIGHT_FLOW_WORLD_Y,
    fLightFlowWide: 0.5,
    fLightFlowImpact: 2.5,
  };
  const buf = new ArrayBuffer(CARTOON_UNIFORM_SIZE);
  packCartoonUniform(buf, vp, p);
  const f = new Float32Array(buf);
  assert.equal(CARTOON_UNIFORM_SIZE, 240);
  assert.equal(f[28], 0.5);
  assert.equal(f[29], 2.5);
  assert.equal(f[30], variantFor(RT.RT_LIGHT_FLOW_WORLD_Y).flowAxis); // 1
  assert.equal(f[31], variantFor(RT.RT_LIGHT_FLOW_WORLD_Y).flowSpace); // 0=world
  const pp: RenderParam = { ...p, renderType: RT.RT_LIGHT_FLOW_LOCAL_POINT, lightFlowPoint: [3, 4, 0] };
  packCartoonUniform(buf, vp, pp);
  const f2 = new Float32Array(buf);
  assert.equal(f2[32], 3);
  assert.equal(f2[33], 4);
  assert.equal(f2[35], 1); // usePoint（POINT 型）
  packCartoonUniform(buf, vp, p);
  assert.equal(new Float32Array(buf)[35], 0); // 非 POINT
});

test('cartoon：packCartoonUniform §8.4 霧欄位（f[36..48]；bFog → fogEye.w）', () => {
  const vp = new Float32Array(16);
  for (let i = 0; i < 16; i++) vp[i] = i + 1;
  const on: RenderParam = {
    ...defaultRenderParam(),
    bFog: true, bFogShow: true,
    fogNearX: 0, fogFarX: 10000, fogNearY: 0, fogFarY: 3000,
    fogDensity: 0.25, fogColor: [0.1, 0.2, 0.3, 1],
  };
  const buf = new ArrayBuffer(CARTOON_UNIFORM_SIZE);
  packCartoonUniform(buf, vp, on, [10, 20, 30]);
  const f = new Float32Array(buf);
  assert.equal(f[43], 1); // fogEye.w = bFog
  assert.equal(f[40], 10);
  assert.equal(f[41], 20);
  assert.equal(f[42], 30);
  assert.ok(Math.abs(f[36] - 1) < 1e-6); // far/(far−near) = 10000/10000
  assert.ok(Math.abs(f[37] - -1 / 10000) < 1e-9);
  assert.ok(Math.abs(f[44] - 0.1) < 1e-6, 'fogColor.r (f32)');
  assert.equal(f[48], 0.25); // density
  packCartoonUniform(buf, vp, { ...defaultRenderParam() });
  assert.equal(new Float32Array(buf)[43], 0); // 關霧
});

test('cartoon：packCartoonUniform texOffset 欄位（f[52..57]；stage1=ramp 滾動）', () => {
  const vp = new Float32Array(16);
  for (let i = 0; i < 16; i++) vp[i] = i + 1;
  const p: RenderParam = {
    ...defaultRenderParam(),
    texOffsetStage0: [0.1, 0.2],
    texOffsetStage1: [0.3, 0.4],
    texOffsetStage2: [0.5, 0.6],
  };
  const buf = new ArrayBuffer(CARTOON_UNIFORM_SIZE);
  packCartoonUniform(buf, vp, p);
  const f = new Float32Array(buf);
  const approx = (got: number, want: number) => assert.ok(Math.abs(got - want) < 1e-6, `${got} ≈ ${want}`);
  approx(f[52], 0.1);
  approx(f[53], 0.2);
  approx(f[54], 0.3); // stage1.x = ramp 滾動（fsCartoon）
  approx(f[55], 0.4);
  approx(f[56], 0.5);
  approx(f[57], 0.6);
  // 前28 float 相容回歸
  assert.equal(f[0], 1);
  assert.equal(f[15], 16);
  assert.equal(f[16], 1);
  approx(f[27], 1.2); // fOutLineWide || CARTOON_OUTLINE_WIDTH（f32 回讀）
});

test('renderTypes：flowFactor 頻帶式（wide=0→0；WORLD_X 用 x；POINT 徑向；Y/Z 軸）', () => {
  const p: RenderParam = { ...defaultRenderParam(), renderType: RT.RT_LIGHT_FLOW_WORLD_X };
  assert.equal(flowFactor(p, [123, 45, 67]), 0); // wide=0
  const q: RenderParam = { ...p, fLightFlowWide: 2, fLightFlowImpact: 0 };
  assert.ok(Math.abs(flowFactor(q, [0, 0, 0]) - 1) < 1e-9); // sin(0)=0 → 2×0.5
  const xc = Math.PI / FLOW_FREQ;
  assert.ok(Math.abs(flowFactor(q, [xc, 99, 99]) - 1) < 1e-6); // sin(π)=0
  assert.ok(Math.abs(flowFactor(q, [0, 777, 0]) - 1) < 1e-9); // y 不影響 WORLD_X
  const pt: RenderParam = {
    ...defaultRenderParam(),
    renderType: RT.RT_LIGHT_FLOW_WORLD_POINT,
    fLightFlowWide: 1,
    fLightFlowImpact: 0,
    lightFlowPoint: [10, 0, 0],
  };
  const want = 0.5 + 0.5 * Math.sin(5 * FLOW_FREQ); // 距離5
  assert.ok(Math.abs(flowFactor(pt, [10, 3, 4]) - want) < 1e-9);
  const y: RenderParam = { ...pt, renderType: RT.RT_LIGHT_FLOW_WORLD_Y, lightFlowPoint: [0, 0, 0] };
  // wide=1、sin(π)=0 → band=0.5 → 0.5
  assert.ok(Math.abs(flowFactor(y, [0, Math.PI / FLOW_FREQ, 0]) - 0.5) < 1e-6);
  const z: RenderParam = { ...pt, renderType: RT.RT_LIGHT_FLOW_LOCAL_Z, lightFlowPoint: [0, 0, 0] };
  assert.ok(Math.abs(flowFactor(z, [0, 0, 0]) - 0.5) < 1e-9); // coord=0 → 0.5×1
});

test('techniques：allVariants 19 型、pipeline 鍵5、越界抛錯', () => {
  const all = allVariants();
  assert.equal(all.length, 19);
  assert.equal(all.map((v) => v.name).join(','), TECHNIQUE_NAMES.join(','));
  assert.throws(() => variantFor(19));
  assert.throws(() => variantFor(-1));
});
