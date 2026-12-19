// postEffect — CKTDGPostEffect 狀態機 + XPostEffect.fx shader 移植測試（偏離③收束）
// 引證行號依 postEffect.ts 檔頭（KTDGPostEffect.cpp + KOM data041 XPostEffect.fx）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { WgslReflect } from 'wgsl_reflect/wgsl_reflect.module.js';
import {
  BLUR_KERNEL_RADIUS,
  BLUR_KERNEL_SIZE,
  BLUR_WEIGHTS,
  DOF_F_SCALE,
  POST_PARAM_NAMES,
  POST_TECHNIQUES,
  POST_EFFECT_WGSL,
  PostEffect,
  composeDof,
  composeFilter01,
  gaussian1D,
} from '../src/render/postEffect.js';

// cwd = port/（npm test）；repo 檔 KTDXLIB 在上一層
const CPP = '../KTDXLIB/KTDGPostEffect.cpp';
// data041.kom → public/data/fx/XPostEffect.fx（gitignore local）
const FX = 'public/data/fx/XPostEffect.fx';

const line = (text: string, n: number): string =>
  text.split(/\r?\n/)[n - 1] ?? '';

// ---------------------------------------------------------------------------
// WGSL 閘（同 wgsl.test.ts 模式：wgsl_reflect 離線解析）
// ---------------------------------------------------------------------------

test('POST_EFFECT_WGSL：語法可解析；entry = vsPassthrough ×6 fragment', () => {
  const r = new WgslReflect(POST_EFFECT_WGSL);
  assert.deepEqual(r.entry.vertex.map((e) => e.name), ['vsPassthrough']);
  assert.deepEqual(
    r.entry.fragment.map((e) => e.name).sort(),
    ['psBlurH', 'psBlurV', 'psDepth', 'psDof', 'psFilter01', 'psPassthrough'],
  );
  assert.equal(r.entry.compute.length, 0);
});

test('⑬=C depth 取樣走 depthSamp（binding5 non-filtering；depth 格式無 float sample type）', () => {
  // spec：depth24plus 只支援 depth/unfilterable-float → 不可配 filtering samp
  assert.match(POST_EFFECT_WGSL, /@binding\(5\) var depthSamp: sampler;/);
  assert.ok(!/textureSample\(depthTex, samp,/.test(POST_EFFECT_WGSL),
    'depth 不得用 filtering samp');
  const uses = POST_EFFECT_WGSL.match(/textureSample\(depthTex, depthSamp,/g) ?? [];
  assert.equal(uses.length, 2); // psDepth + psDof
  // color 路徑（tex0/filterTex）仍用 filtering samp
  const colorUses = POST_EFFECT_WGSL.match(/textureSample\((tex0|filterTex), samp,/g) ?? [];
  assert.ok(colorUses.length >= 4);
});

// ---------------------------------------------------------------------------
// C++ 引證（repo 檔恆在）
// ---------------------------------------------------------------------------

test('KTDGPostEffect.cpp 引證：texScale/五 technique/參數 handle 行號', () => {
  const cpp = readFileSync(CPP, 'utf8');
  assert.match(line(cpp, 45), /m_fTexScale\s*=\s*2\.f/);
  assert.match(line(cpp, 30), /m_bEnable\s*=\s*false/);
  for (let i = 0; i < 5; i++) {
    const l = line(cpp, 160 + i);
    assert.ok(l.includes(`m_hTechnique[${i}]`), `:160+${i} technique slot`);
    assert.ok(l.includes(`"${POST_TECHNIQUES[i]}"`), `:160+${i} name`);
  }
  for (const name of Object.values(POST_PARAM_NAMES)) {
    assert.ok(cpp.includes(`"${name}"`), `param ${name} in cpp:166-177`);
  }
  assert.match(line(cpp, 147), /LoadDataFile\( L"XPostEffect\.fx" \)/);
  assert.match(line(cpp, 135), /m_fTexScale/);
});

// ---------------------------------------------------------------------------
// 高斯 / DOF 數學（fx 直抄值）
// ---------------------------------------------------------------------------

test('BLUR_WEIGHTS：13-tap 逐字 + 歸一（fx:119-135）', () => {
  assert.equal(BLUR_WEIGHTS.length, BLUR_KERNEL_SIZE);
  assert.equal(BLUR_KERNEL_SIZE, 13);
  assert.equal(BLUR_KERNEL_RADIUS, 6);
  assert.equal(BLUR_WEIGHTS[6], 0.199471); // 中心權重
  assert.equal(BLUR_WEIGHTS[0], BLUR_WEIGHTS[12]); // 對稱
  // 檔內六位小數高斯截斷和 = 0.998975（非精確1 —— 原值照抄不重歸一）
  const sum = BLUR_WEIGHTS.reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(sum - 0.998975) < 1e-9, `sum=${sum}`);
  // 單位脈衝在中心 → 0.199471（gaussian1D 權重乘法和）
  const impulse = new Array(13).fill(0);
  impulse[6] = 1;
  assert.equal(gaussian1D(impulse), 0.199471);
  assert.throws(() => gaussian1D([1, 2, 3]), /expected 13 samples/);
});

test('composeDof：saturate(depth×fScale) → lerp（fx:298-299）', () => {
  const ori: [number, number, number, number] = [1, 0, 0, 1];
  const blur: [number, number, number, number] = [0, 0, 1, 1];
  assert.deepEqual(composeDof(0, ori, blur), [1, 0, 0, 1]); // 近 → 銳
  assert.deepEqual(composeDof(1, ori, blur), [0, 0, 1, 1]); // 遠 → 全模糊
  assert.deepEqual(composeDof(0.5, ori, blur), [0.5, 0, 0.5, 1]);
  assert.deepEqual(composeDof(2.5, ori, blur), [0, 0, 1, 1]); // saturate
  assert.deepEqual(composeDof(-1, ori, blur), [1, 0, 0, 1]); // saturate
  assert.equal(DOF_F_SCALE, 1);
  // fScale=0.5 → depth 1 只糊一半（參數化版）
  assert.deepEqual(composeDof(1, ori, blur, 0.5), [0.5, 0, 0.5, 1]);
});

test('composeFilter01：FilterCol.a → lerp（fx:302-307，無 saturate）', () => {
  const ori: [number, number, number, number] = [1, 1, 1, 1];
  assert.deepEqual(composeFilter01(ori, [0, 0, 0, 0]), [1, 1, 1, 1]); // a=0 → 銳
  // a=0.25 → 各分量 ori+(f-ori)×0.25（含 alpha：1+(0-1)×0.25=0.8125）
  assert.deepEqual(composeFilter01(ori, [0, 0, 0, 0.25]), [0.75, 0.75, 0.75, 0.8125]);
  assert.deepEqual(composeFilter01(ori, [0, 0, 0, 1]), [0, 0, 0, 1]); // a=1 → filter
});

// ---------------------------------------------------------------------------
// 狀態機（cpp:30/31/45/67-80/85-110 直譯）
// ---------------------------------------------------------------------------

test('PostEffect：預設狀態與 RT 尺寸（cpp:30/31/45/135）', () => {
  const p = new PostEffect();
  assert.equal(p.enable, false);
  assert.equal(p.processing, false);
  assert.equal(p.texScale, 2);
  assert.deepEqual(p.rtSize(1280, 720), { w: 2560, h: 1440 });
});

test('PostEffect：Begin/End null 守門（cpp:67-71/76-80）', () => {
  const p = new PostEffect({ hasEffect: false, hasRT: false });
  assert.equal(p.beginRender(), false);
  assert.equal(p.processing, false); // 守門 return 不動狀態
  p.setResources({ hasEffect: true, hasRT: true });
  assert.equal(p.beginRender(), true);
  assert.equal(p.processing, true);
  assert.equal(p.endRender(), true);
  assert.equal(p.processing, false);
});

test('PostEffect：RenderPost 選擇 0/4 + enable 守門（cpp:85/104-110）', () => {
  const p = new PostEffect({ hasEffect: true, hasRT: true });
  assert.equal(p.renderPost(), null); // enable=false → 守門
  p.enable = true;
  assert.equal(p.renderPost(), 0); // 預設透傳 technique[0]
  p.setResources({ hasFilter01: true, hideDialog: true });
  assert.equal(p.renderPost(), 4); // FILTER01 + hideDialog → [4]
  assert.equal(p.renderPost(3), 3); // DOF（實驗性）可強制選用
  assert.throws(() => p.renderPost(5), /out of range/);
  assert.throws(() => p.renderPost(1.5), /out of range/);
});

// ---------------------------------------------------------------------------
// FX 真檔引證（data041 → public/data/fx/XPostEffect.fx；缺檔跳過）
// ---------------------------------------------------------------------------

test('真檔 XPostEffect.fx：引證行 + BlurWeights 與模組逐字相等', (t) => {
  if (!existsSync(FX)) {
    t.skip('asset 未產出（data041.kom → port/public/data/fx/）');
    return;
  }
  const fx = readFileSync(FX, 'utf8');
  assert.match(line(fx, 71), /g_cKernelSize = 13/);
  assert.match(line(fx, 119), /BlurWeights/);
  assert.match(line(fx, 298), /saturate\( depth0\.r \* fScale \)/);
  assert.match(line(fx, 299), /lerp\(OriCol, BlurCol, fDepth\)/);
  assert.match(line(fx, 359), /technique PostEffectTestDOF/);
  assert.match(line(fx, 143), /HGBProcessPS/);
  assert.match(line(fx, 155), /VGBProcessPS/);
  // 檔內權重陣列值 → 與模組常數逐字相等（獨立來源交叉驗證）
  const block = fx.match(/static const float BlurWeights[\s\S]*?};/);
  assert.ok(block, 'BlurWeights block exists');
  const fileWeights = [...block[0].matchAll(/0\.\d+/g)].map((m) => parseFloat(m[0]));
  assert.deepEqual(fileWeights, [...BLUR_WEIGHTS]);
  // technique 名五連（fx:310/320/330/359/381）
  for (let i = 0; i < 5; i++) {
    assert.ok(
      fx.includes(`technique ${POST_TECHNIQUES[i]}`),
      `technique ${POST_TECHNIQUES[i]}`,
    );
  }
});
