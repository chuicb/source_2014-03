/**
 * WGSL 離線閘（wgsl_reflect 解析，無 GPU —— 補上「WGSL 無法離線驗證」缺口）
 *
 * - rendering/01–06：CARTOON_WGSL 語法 + entry points（§8.1 vsBase/vsOutline
 *   × fsReal/fsCartoon/fsFlow/fsEdge）+ struct U 240B 佈局對齊
 *   packCartoonUniform float 表（×4 位元組）
 * - main.ts：LINE_WGSL 與批次著色（粒子/字型/UI）同過語法解析
 *
 * wgsl_reflect 1.6：純 JS 解析器（brendan-duncan/wgsl_reflect）。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { WgslReflect } from 'wgsl_reflect/wgsl_reflect.module.js';
import {
  CARTOON_WGSL, CARTOON_UNIFORM_SIZE, X_MESH_CARTOON_WGSL,
} from '../src/render/cartoon.js';

test('cartoon WGSL：語法可解析；entry = vsBase/vsOutline × fsReal/fsCartoon/fsFlow/fsEdge', () => {
  const r = new WgslReflect(CARTOON_WGSL);
  assert.deepEqual(r.entry.vertex.map((e) => e.name), ['vsBase', 'vsOutline']);
  assert.deepEqual(
    r.entry.fragment.map((e) => e.name).sort(),
    ['fsCartoon', 'fsEdge', 'fsFlow', 'fsReal'],
  );
  assert.equal(r.entry.compute.length, 0);
});

test('cartoon WGSL：struct U 240B 佈局 = packCartoonUniform float 表 ×4', () => {
  const r = new WgslReflect(CARTOON_WGSL);
  const u = r.structs.find((s) => s.name === 'U');
  assert.ok(u, 'struct U 存在');
  const want: Record<string, number> = {
    viewProj: 0, color: 64, lightPos: 80, outLine: 96,
    flow: 112, flowPoint: 128,
    fogF: 144, fogEye: 160, fogColor: 176, fogMisc: 192,
    texOff0: 208, texOff1: 224,
  };
  const got: Record<string, number> = {};
  for (const m of u.members) got[m.name] = m.offset;
  assert.deepEqual(got, want);
  // 最後欄位 texOff1(224) + vec4(16) = 240 = CARTOON_UNIFORM_SIZE
  const last = u.members[u.members.length - 1];
  assert.equal(last.name, 'texOff1');
  assert.equal(last.offset + last.size, CARTOON_UNIFORM_SIZE);
  assert.equal(CARTOON_UNIFORM_SIZE, 240);
});

test('main.ts WGSL（LINE_WGSL + 批次著色）：語法可解析', () => {
  const src = readFileSync(new URL('../../src/main.ts', import.meta.url), 'utf8');
  const blocks = [...src.matchAll(/\/\* wgsl \*\/ `([\s\S]*?)`/g)].map((m) => m[1]);
  assert.ok(blocks.length >= 2, `main.ts WGSL 塊數 ≥ 2（實得 ${blocks.length}）`);
  for (const [i, code] of blocks.entries()) {
    assert.doesNotThrow(
      () => new WgslReflect(code),
      `main.ts WGSL #${i} 解析失敗`,
    );
  }
});

test('X_MESH_CARTOON_WGSL：語法 + entry + U 224B 對位 X_MESH_WGSL', () => {
  const r = new WgslReflect(X_MESH_CARTOON_WGSL);
  assert.deepEqual(r.entry.vertex.map((e) => e.name), ['vs', 'vsOutline']);
  assert.deepEqual(r.entry.fragment.map((e) => e.name).sort(), ['fsCartoonX', 'fsEdgeX']);
  const u = r.structs.find((s) => s.name === 'U');
  assert.ok(u, 'struct U 存在');
  const want: Record<string, number> = {
    mvp: 0, model: 64, color: 128, light: 144, emissive: 160, specular: 176, eye: 192,
    texOffset: 208, // 粒子深化：PT_MESH TEX0UV 對位（卡通未用）
  };
  const got: Record<string, number> = {};
  for (const m of u.members) got[m.name] = m.offset;
  assert.deepEqual(got, want);
  const last = u.members[u.members.length - 1];
  // 末欄 texOffset(208)+vec2(8)=216 → uniform 對齊16 → 224 = xMeshUBO
  assert.equal(Math.ceil((last.offset + last.size) / 16) * 16, 224);
  // 綁定：0=uniform 1=ramp 2=sampler（cartoon 模式經 xMeshCartoonBind）
  assert.equal(r.uniforms.length, 1);
  assert.equal(r.textures.length, 1);
  assert.equal(r.samplers.length, 1);
});
