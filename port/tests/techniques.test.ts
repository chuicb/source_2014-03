/**
 * 技術變體表（docs/rendering/06-cartoon-shader.md §1、§8.1；docs/rendering/01 §4）
 *
 * - §1：RENDER_TYPE（19，KTDGXRenderer.h:8）↔ technique ↔ pipeline 變體
 * - §8.1：0 pixel shader；雙 pass 僅 1–4（outlinePass）；7/8 edgeOnly；
 *   3/4/6 additive（ADD_*）；9–16 flow 軸/空間參數
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { variantFor, allVariants, PIPELINE_KEYS } from '../src/render/techniques.js';
import { RT, TECHNIQUE_NAMES } from '../src/render/renderTypes.js';

/** §8.1 雙 pass 四型；flow 八型（表內常數，測試獨立重導） */
const OUTLINE_RTS = [
  RT.RT_CARTOON_BLACK_EDGE, RT.RT_CARTOON_COLOR_EDGE,
  RT.RT_ADD_CARTOON_BLACK_EDGE, RT.RT_ADD_CARTOON_COLOR_EDGE,
];
const FLOW_RTS = [
  RT.RT_LIGHT_FLOW_WORLD_X, RT.RT_LIGHT_FLOW_WORLD_Y, RT.RT_LIGHT_FLOW_WORLD_Z,
  RT.RT_LIGHT_FLOW_WORLD_POINT, RT.RT_LIGHT_FLOW_LOCAL_X, RT.RT_LIGHT_FLOW_LOCAL_Y,
  RT.RT_LIGHT_FLOW_LOCAL_Z, RT.RT_LIGHT_FLOW_LOCAL_POINT,
];

describe('techniques：19 technique 變體表', () => {
  it('涵蓋 0..18 全部、名稱與 RENDER_TYPE 同序', () => {
    const all = allVariants();
    assert.equal(all.length, 19);
    assert.equal(TECHNIQUE_NAMES.length, 19);
    for (let rt = 0; rt < 19; rt++) {
      const v = variantFor(rt);
      assert.equal(v.rt, rt);
      assert.equal(v.name, TECHNIQUE_NAMES[rt]);
    }
    assert.equal(variantFor(RT.RT_REAL_COLOR).name, 'REAL_COLOR');
    assert.equal(variantFor(RT.RT_LIGHT_FLOW_LOCAL_POINT).name, 'LIGHT_FLOW_LOCAL_POINT');
    assert.equal(variantFor(RT.RT_CARTOON_FADE_NONTEX).name, 'CARTOON_FADE_NONTEX');
  });

  it('outlinePass ⇔ RT 1–4（§8.1 雙 pass）；7/8 edgeOnly', () => {
    const outlineRts = allVariants().filter((v) => v.outlinePass).map((v) => v.rt);
    assert.deepEqual(outlineRts, [...OUTLINE_RTS]);
    assert.deepEqual(outlineRts, [
      RT.RT_CARTOON_BLACK_EDGE, RT.RT_CARTOON_COLOR_EDGE,
      RT.RT_ADD_CARTOON_BLACK_EDGE, RT.RT_ADD_CARTOON_COLOR_EDGE,
    ]);
    assert.equal(variantFor(RT.RT_BLACK_EDGE).edgeOnly, true);
    assert.equal(variantFor(RT.RT_COLOR_EDGE).edgeOnly, true);
    assert.equal(variantFor(RT.RT_BLACK_EDGE).outlinePass, false); // edgeOnly 自身不走 p1
  });

  it('additive ⇔ ADD_*（3/4/6）；real ⇔ 0/17/18', () => {
    const add = allVariants().filter((v) => v.additive).map((v) => v.rt);
    assert.deepEqual(add, [RT.RT_ADD_CARTOON_BLACK_EDGE, RT.RT_ADD_CARTOON_COLOR_EDGE, RT.RT_ADD_CARTOON]);
    for (const rt of [RT.RT_REAL_COLOR, RT.RT_CARTOON_FADE, RT.RT_CARTOON_FADE_NONTEX]) {
      assert.equal(variantFor(rt).pipeline, 'real');
      assert.equal(variantFor(rt).shading, 'real');
      assert.equal(variantFor(rt).additive, false);
    }
  });

  it('flow：軸向/空間參數（9–12 World、13–16 Local；POINT=3）', () => {
    // [rt, axis, space]
    // space：0=world 1=local（techniques.ts flowSpace 註解）
    const expect: [number, number, number][] = [
      [RT.RT_LIGHT_FLOW_WORLD_X, 0, 0], [RT.RT_LIGHT_FLOW_WORLD_Y, 1, 0],
      [RT.RT_LIGHT_FLOW_WORLD_Z, 2, 0], [RT.RT_LIGHT_FLOW_WORLD_POINT, 3, 0],
      [RT.RT_LIGHT_FLOW_LOCAL_X, 0, 1], [RT.RT_LIGHT_FLOW_LOCAL_Y, 1, 1],
      [RT.RT_LIGHT_FLOW_LOCAL_Z, 2, 1], [RT.RT_LIGHT_FLOW_LOCAL_POINT, 3, 1],
    ];
    assert.equal(FLOW_RTS.length, 8);
    for (const [rt, axis, space] of expect) {
      const v = variantFor(rt);
      assert.equal(v.pipeline, 'flow', `rt=${rt}`);
      assert.equal(v.flowAxis, axis, `rt=${rt} axis`);
      assert.equal(v.flowSpace, space, `rt=${rt} space`);
    }
    // 黑邊/卡通主族非 flow pipeline（flowAxis 預設值不被 fsFlow 讀取）
    const cb = variantFor(RT.RT_CARTOON_BLACK_EDGE);
    assert.equal(cb.shading, 'cartoon');
    assert.notEqual(cb.pipeline, 'flow');
  });

  it('pipeline 鍵共5（real/cartoon/cartoonAdd/outline/flow）；範圍外抛错', () => {
    assert.equal(PIPELINE_KEYS.length, 5);
    assert.throws(() => variantFor(19));
    assert.throws(() => variantFor(-1));
    assert.throws(() => variantFor(99));
  });
});

describe('xMeshCartoonPlan 契約（RT_CARTOON* 描邊接線）', () => {
  it('粒子 MeshRenderType 四值 → shading/outline 映射', () => {
    // main.xMeshCartoonPlan 的決策核心（shading!=='cartoon' || additive →
    // 標準管線）——四粒子值在此表的行為釘死
    const real = variantFor(RT.RT_REAL_COLOR);
    assert.equal(real.shading, 'real'); // → 標準 xMesh 管線（貼圖路徑）
    const cart = variantFor(RT.RT_CARTOON);
    assert.equal(cart.shading, 'cartoon');
    assert.equal(cart.outlinePass, false); // cel 單 pass（無外框）
    const black = variantFor(RT.RT_CARTOON_BLACK_EDGE);
    assert.equal(black.shading, 'cartoon');
    assert.equal(black.outlinePass, true); // cel + 反面外殼
    assert.equal(black.edgeOnly, false);
    const color = variantFor(RT.RT_CARTOON_COLOR_EDGE);
    assert.equal(color.outlinePass, true);
    // XMesh templet 額外值：FADE→real（plan null → 標準）、
    // BLACK_EDGE→edgeOnly 單 pass 外框（plan 支援，cel 跳過）
    assert.equal(variantFor(RT.RT_CARTOON_FADE).shading, 'real');
    const edge = variantFor(RT.RT_BLACK_EDGE);
    assert.equal(edge.edgeOnly, true);
    assert.equal(edge.pipeline, 'outline');
  });
});
