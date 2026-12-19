// ===========================================================================
// XSkinMesh Part B — KSM 魔數檔路由（⑰ 餘下 82 檔 → XFileData → 蒙皮路徑）
//   對應 KTDXLIB/KTDXDeviceXSkinMesh.cpp:975 LoadKSkinnedMesh /
//   :1524 ReadKSM；橋接實作 port/src/render/ksmX.ts 檔頭。
// ===========================================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { parseXFileBytes } from '../src/render/xfileBin.js';
import { ksmToXFileData } from '../src/render/ksmX.js';
import { parseKsm } from '../src/anim/ksm.js';
import { mat4Identity } from '../src/render/xfile.js';
import { collectFrameWorlds, skinMesh } from '../src/render/skinning.js';
import type { XFrameNode, XMeshData } from '../src/render/xfile.js';

const DIR = 'public/data/xmesh';

/** 全部 KSM 魔數檔（82；資料未落地 → 空 → 測試靜默 skip） */
function ksmFiles(): string[] {
  if (!fs.existsSync(DIR)) return [];
  return fs.readdirSync(DIR).filter((f) =>
    /\.(x|X)$/.test(f)
    && fs.readFileSync(path.join(DIR, f)).slice(0, 4).toString('latin1') === 'KSM ');
}

function collectMeshes(ns: XFrameNode[]): XMeshData[] {
  const out: XMeshData[] = [];
  for (const n of ns) {
    if (n.mesh) out.push(n.mesh);
    out.push(...collectMeshes(n.children));
  }
  return out;
}

function countNodes(ns: XFrameNode[]): number {
  let n = 0;
  for (const x of ns) n += 1 + countNodes(x.children);
  return n;
}

test('Part B 路由：82 個 KSM 檔 parseXFileBytes 全數通過（⑰ 閉環）', () => {
  const files = ksmFiles();
  if (files.length === 0) return; // 資料未落地 → 靜默
  assert.equal(files.length, 82, 'KSM 魔數檔普查 = 82');
  for (const f of files) {
    const bytes = new Uint8Array(fs.readFileSync(path.join(DIR, f)));
    const xf = parseXFileBytes(bytes); // 不 throw 即通過
    assert.ok(xf.frames.length > 0, `${f}: frame 樹非空`);
    assert.ok(xf.materials instanceof Map, `${f}: materials Map`);
    assert.ok(xf.animSets instanceof Map, `${f}: animSets Map`);
  }
});

test('Part B：frame 樹完整性（節點總數 = numFrames、mesh 掛對 frame）', () => {
  const files = ksmFiles();
  if (files.length === 0) return;
  for (const f of files) {
    const raw = new Uint8Array(fs.readFileSync(path.join(DIR, f)));
    const ksm = parseKsm(raw);
    const xf = ksmToXFileData(ksm);
    assert.equal(countNodes(xf.frames), ksm.numFrames, `${f}: 節點數`);
    const meshes = collectMeshes(xf.frames);
    assert.equal(meshes.length, ksm.meshes.length, `${f}: mesh 數`);
    // 每個轉出的 mesh 都有頂點與面
    for (const m of meshes) {
      assert.ok(m.positions.length > 0, `${f}: positions 非空`);
      assert.equal(m.positions.length % 3, 0);
      assert.equal(m.faces.length, m.faceMats.length, `${f}: faceMats 對面數`);
    }
  }
});

test('Part B：KSMBone → XSkinWeight（bone 名 ∈ frame、offset 16、權重對齊）', () => {
  const files = ksmFiles();
  if (files.length === 0) return;
  let skinnedMeshes = 0;
  for (const f of files) {
    const raw = new Uint8Array(fs.readFileSync(path.join(DIR, f)));
    const ksm = parseKsm(raw);
    const xf = ksmToXFileData(ksm);
    const frameNames = new Set(
      ksm.frames.map((fr) => fr.name).filter((n): n is string => n !== null),
    );
    for (const m of collectMeshes(xf.frames)) {
      if (m.skins.length === 0) continue;
      skinnedMeshes++;
      for (const s of m.skins) {
        assert.ok(frameNames.has(s.bone), `${f}: bone ${s.bone} ∈ frames`);
        assert.equal(s.offset.length, 16, `${f}: offset 16`);
        assert.equal(s.vertexIndices.length, s.weights.length, `${f}: idx/weight 對齊`);
        assert.ok(s.vertexIndices.length > 0, `${f}: influences 非空`);
      }
    }
  }
  assert.ok(skinnedMeshes > 0, '82 檔中至少一顆 skinned mesh');
});

test('Part B：KAC → animSets（keyframed set 名 + rot nVals=4、時間 ticks）', () => {
  const files = ksmFiles();
  if (files.length === 0) return;
  let withSets = 0;
  for (const f of files) {
    const raw = new Uint8Array(fs.readFileSync(path.join(DIR, f)));
    const ksm = parseKsm(raw);
    const xf = ksmToXFileData(ksm);
    const keyframed = (ksm.ac?.sets ?? []).filter(
      (s) => s.type === 0 && s.animations.length > 0 && s.name,
    );
    for (const s of keyframed) {
      const anims = xf.animSets.get(s.name!);
      assert.ok(anims !== undefined, `${f}: set ${s.name} 已轉`);
      assert.ok(anims.length > 0);
      withSets++;
      for (const a of anims) {
        if (a.rot) {
          assert.equal(a.rot.nVals, 4, `${f}: rot nVals`);
          assert.equal(a.rot.times.length * 4, a.rot.values.length);
          assert.ok(a.rot.times.every((t, i, arr) => i === 0 || t >= arr[i - 1]),
            `${f}: 時間遞增`);
        }
        if (a.pos) assert.equal(a.pos.nVals, 3);
        if (a.scale) assert.equal(a.scale.nVals, 3);
      }
    }
  }
  assert.ok(withSets > 0, '至少一個 keyframed KAC set 已轉 animSets');
});

test('Part B：蒙皮 smoke — KSM mesh × bind 骨世界 → 有限值（無 NaN）', () => {
  const files = ksmFiles();
  if (files.length === 0) return;
  let done = false;
  for (const f of files) {
    const raw = new Uint8Array(fs.readFileSync(path.join(DIR, f)));
    const xf = parseXFileBytes(raw);
    const meshes = collectMeshes(xf.frames);
    const skinned = meshes.find((m) => m.skins.length > 0);
    if (skinned === undefined) continue;
    const bones = collectFrameWorlds(xf.frames, mat4Identity(), undefined, 0);
    const out = skinMesh(skinned, bones, mat4Identity());
    assert.ok(out, `${f}: skinMesh 產出`);
    for (const v of out.positions) assert.ok(Number.isFinite(v), `${f}: 無 NaN`);
    if (out.normals) {
      for (const v of out.normals) assert.ok(Number.isFinite(v));
    }
    done = true;
    break;
  }
  assert.ok(done, '至少一顆 skinned KSM 完成蒙皮 smoke');
});

test('Part B：非 KSM/xof 垃圾仍明確 throw（xMeshFailed HUD 契約）', () => {
  assert.throws(
    () => parseXFileBytes(new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7])),
    /unknown header/,
  );
});
