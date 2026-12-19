// ===========================================================================
// XSkinMesh CPU 蒙皮（D 類）— skinning.ts 矩陣慣例對拍 + 真實 .X 資產
//   A. 純約定對拍：offset 先、world 後（combined=mat4Mul(world,offset)）
//   B. AV_Dying_End.X（bzip 實例）→ parseXFileBytes → skins 落值
// 對應 KTDXLIB/KTDXDeviceXSkinMesh.cpp:1231（D3DX skin v×Offset×World）
// ===========================================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { mat4Identity, type Mat4, type XFrameNode, type XMeshData, type XSkinWeight } from '../src/render/xfile.js';
import { collectFrameWorlds, skinMesh } from '../src/render/skinning.js';
import { parseXFileBytes } from '../src/render/xfileBin.js';

/** 單頂點 mesh（v=(1,0,0)）+ 指定 skins */
const mkMesh = (skins: XSkinWeight[]): XMeshData => ({
  positions: [1, 0, 0],
  faces: [[0, 0, 0]],
  uvs: null,
  normals: null,
  materialRefs: [],
  faceMats: [0],
  skins,
});

/** flat T(dx,dy,dz)（column-vector 平移，m12-14） */
const tFlat = (dx: number, dy: number, dz: number): Mat4 => {
  const m = mat4Identity();
  m[12] = dx;
  m[13] = dy;
  m[14] = dz;
  return m;
};

/** flat Rz90（column-vector：col0=(0,1,0) col1=(-1,0,0)） */
const rz90Flat = (): Mat4 => {
  const m = mat4Identity();
  m[0] = 0; m[1] = 1;
  m[4] = -1; m[5] = 0;
  return m;
};

const skinOf = (bone: string, offset: Mat4): XSkinWeight => ({
  bone,
  vertexIndices: [0],
  weights: [1],
  offset: Array.from(offset),
});

test('skin: offset=T5 / world=I → v+5（offset 先）', () => {
  const skinned = skinMesh(
    mkMesh([skinOf('B', tFlat(5, 0, 0))]),
    new Map([['B', mat4Identity()]]),
    mat4Identity(),
  );
  assert.ok(skinned);
  assert.deepEqual(
    Array.from(skinned.positions).map((n) => Math.round(n * 1e4) / 1e4),
    [6, 0, 0],
  );
});

test('skin: offset=I / world=T10 → v+10（world 後）', () => {
  const skinned = skinMesh(
    mkMesh([skinOf('B', mat4Identity())]),
    new Map([['B', tFlat(10, 0, 0)]]),
    mat4Identity(),
  );
  assert.ok(skinned);
  assert.deepEqual(
    Array.from(skinned.positions).map((n) => Math.round(n * 1e4) / 1e4),
    [11, 0, 0],
  );
});

test('skin: combined=mat4Mul(world,offset) — offset=T1 + world=T10 → 1+1+10=12', () => {
  const skinned = skinMesh(
    mkMesh([skinOf('B', tFlat(1, 0, 0))]),
    new Map([['B', tFlat(10, 0, 0)]]),
    mat4Identity(),
  );
  assert.ok(skinned);
  assert.deepEqual(
    Array.from(skinned.positions).map((n) => Math.round(n * 1e4) / 1e4),
    [12, 0, 0],
  );
});

test('skin: offset=I / world=Rz90 → (1,0,0)→(0,1,0)（col 抽取）', () => {
  const skinned = skinMesh(
    mkMesh([skinOf('B', mat4Identity())]),
    new Map([['B', rz90Flat()]]),
    mat4Identity(),
  );
  assert.ok(skinned);
  const p = Array.from(skinned.positions).map((n) => Math.round(n * 1e4) / 1e4);
  assert.deepEqual(p, [0, 1, 0]);
});

test('skin: 缺骨 influence 剔除 → fallback 剛體', () => {
  const skinned = skinMesh(
    mkMesh([skinOf('GHOST', tFlat(5, 0, 0))]),
    new Map(), // 無骨
    tFlat(3, 0, 0), // fallback world
  );
  assert.ok(skinned);
  assert.deepEqual(
    Array.from(skinned.positions).map((n) => Math.round(n * 1e4) / 1e4),
    [4, 0, 0],
  );
});

test('skin: 權重正規化（兩骨 0.5/0.5 → 平均位移）', () => {
  const mesh = mkMesh([]);
  mesh.skins = [
    { bone: 'A', vertexIndices: [0], weights: [0.5], offset: Array.from(tFlat(0, 0, 0)) },
    { bone: 'B', vertexIndices: [0], weights: [0.5], offset: Array.from(tFlat(0, 0, 0)) },
  ];
  const skinned = skinMesh(
    mesh,
    new Map([['A', tFlat(4, 0, 0)], ['B', tFlat(8, 0, 0)]]),
    mat4Identity(),
  );
  assert.ok(skinned);
  const p = Array.from(skinned.positions).map((n) => Math.round(n * 1e4) / 1e4);
  // v=1 → 0.5×(1+4) + 0.5×(1+8) = 2.5 + 4.5 = 7
  assert.deepEqual(p, [7, 0, 0]);
});

test('collectFrameWorlds: root T10 × child T5 → child world = +15', () => {
  const flatT = (d: number): number[] => [
    1, 0, 0, 0,
    0, 1, 0, 0,
    0, 0, 1, 0,
    d, 0, 0, 1,
  ];
  const child: XFrameNode = { name: 'Bone01', matrix: flatT(5), mesh: null, children: [] };
  const root: XFrameNode = { name: 'Root', matrix: flatT(10), mesh: null, children: [child] };
  const worlds = collectFrameWorlds([root], mat4Identity(), undefined, 0);
  const w = worlds.get('Bone01');
  assert.ok(w);
  // xformPoint(w, 1,0,0) — col 抽取
  const x = w[0] * 1 + w[4] * 0 + w[8] * 0 + w[12];
  assert.equal(Math.round(x * 1e4) / 1e4, 16); // 1 + 5 + 10
});

test('資產閘門：AV_Dying_End.X → skins 落值（bone=Bip01_Spine1）', () => {
  const p = 'public/data/xmesh/AV_Dying_End.X';
  if (!fs.existsSync(p)) return; // 資料未落地 → 靜默（extract 重現）
    const xf = parseXFileBytes(fs.readFileSync(p)); // parseXFileBytes 內部解 bzip
  const collect = (ns: XFrameNode[]): XMeshData[] => {
    const out: XMeshData[] = [];
    for (const n of ns) {
      if (n.mesh) out.push(n.mesh);
      out.push(...collect(n.children));
    }
    return out;
  };
  const meshes = collect(xf.frames);
  const skinned = meshes.find((m) => m.skins.length > 0);
  assert.ok(skinned, 'AV_Dying_End 應含 SkinWeights 實例');
  const s0 = skinned.skins[0];
  assert.equal(s0.bone, 'Bip01_Spine1');
  assert.ok(s0.vertexIndices.length > 0, 'vertexIndices 非空');
  assert.equal(s0.vertexIndices.length, skinned.skins[0].weights.length);
  assert.equal(s0.offset.length, 16, 'matrixOffset 16');
});
