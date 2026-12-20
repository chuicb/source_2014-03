import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { WgslReflect } from 'wgsl_reflect/wgsl_reflect.module.js';
import {
  parseXFile, evalTrack, mat4FromTRS, mat4FromRaw, mat4ToTRS, mat4Mul,
  quatFromYawPitchRoll, xFrameLocalMatrix, X_TICKS_PER_SECOND, X_MESH_WGSL,
  type XFileData, type XAnimation, type XFrameNode,
} from '../src/render/xfile.js';
import { rotYawPitchRoll } from '../src/render/particle.js';

const X_PATH = 'public/data/xmesh/Effect_ElSword_FlameGagerLand.X';
function loadReal(): XFileData | null {
  if (!existsSync(X_PATH)) return null;
  return parseXFile(readFileSync(X_PATH, 'latin1'));
}

// ---------------------------------------------------------------- 合成小檔
const SYN = `xof 0303txt 0032
Material Mat0 {
  0.9;0.8;0.7;1.0;;
  10.0;;
  0.1;0.1;0.1;;
  0.0;0.0;0.0;;
  TextureFilename {
    "Skin.tga";
  }
}
Frame Root {
  FrameTransformMatrix {
    1,0,0,0,
    0,1,0,0,
    0,0,1,0,
    10,20,30,1;;
  }
  Frame Child {
    Mesh {
      3;
      0;0;0;,
      1;0;0;,
      0;1;0;;
      2;
      3;0,1,2;,
      3;2,1,0;;
      MeshNormals {
        3;
        0;0;1;,0;0;1;,0;0;1;;
        2;
        3;0,1,2;,3;2,1,0;;
      }
      MeshMaterialList {
        1;
        2;
        0;
        0;
        {
          Mat0
        }
      }
      MeshTextureCoords {
        3;
        0;0;,1;0;,0;1;;
      }
    }
  }
}
AnimSet {
  Animation Anim-Root {
    {
      Root
    }
    AnimationKey {
      1;
      2;
      0;3;1,1,1;;
      60;3;2,2,2;;
    }
    AnimationKey {
      0;
      1;
      160;4;-1,0,0,0;;
    }
  }
}
`;

test('parseXFile: 合成檔 Frame 層級 + Mesh + 材質', () => {
  const d = parseXFile(SYN);
  assert.equal(d.materials.size, 1);
  assert.deepEqual(d.materials.get('Mat0'), {
    diffuse: [0.9, 0.8, 0.7, 1.0], power: 10,
    specular: [0.1, 0.1, 0.1], emissive: [0, 0, 0], texture: 'Skin.tga',
  });
  assert.equal(d.frames.length, 1);
  const root = d.frames[0];
  assert.equal(root.name, 'Root');
  assert.deepEqual(root.matrix, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 10, 20, 30, 1]);
  assert.equal(root.children.length, 1);
  const mesh = root.children[0].mesh!;
  assert.ok(mesh, 'inner frame mesh');
  assert.equal(root.children[0].name, 'Child');
  assert.equal(mesh.positions.length, 9);
  assert.equal(mesh.faces.length, 2);
  assert.deepEqual(mesh.faces[0], [3, 0, 1, 2]);
  assert.deepEqual(mesh.faces[1], [3, 2, 1, 0]);
  assert.equal(mesh.uvs!.length, 6);
  assert.deepEqual(mesh.normals, [0, 0, 1, 0, 0, 1, 0, 0, 1]);
  assert.deepEqual(mesh.materialRefs, ['Mat0']);
  assert.deepEqual(mesh.faceMats, [0, 0]);
  // 動畫集
  assert.deepEqual([...d.animSets.keys()], ['AnimSet']);
  const anims = d.animSets.get('AnimSet')!;
  assert.equal(anims.length, 1);
  const a = anims[0];
  assert.equal(a.frame, 'Root');
  assert.equal(a.scale!.nVals, 3);
  assert.deepEqual(a.scale!.times, [0, 60]);
  // type0 首鍵 (w,x,y,z)=(-1,0,0,0) → 重排 (x,y,z,w)=(0,0,0,-1)
  assert.deepEqual(a.rot!.values, [0, 0, 0, -1]);
});

test('parseXFile: template 區塊跳過', () => {
  const d = parseXFile(`xof 0303txt 0032
template XSkinMeshHeader {
  <3d82ab40-628e-11cf-a31d-00aa00b16e65>;
  DWORD nBones;
}
Frame A { }
`);
  assert.equal(d.frames.length, 1);
  assert.equal(d.frames[0].name, 'A');
});

// ---------------------------------------------------------------- 動畫求值
test('evalTrack: 夾端/線性插值', () => {
  const t = { times: [160, 320], values: [0, 10, 4, 20], nVals: 2 };
  assert.deepEqual(evalTrack(t, 0), [0, 10]); // 前夾
  assert.deepEqual(evalTrack(t, 160), [0, 10]);
  assert.deepEqual(evalTrack(t, 240), [2, 15]);
  assert.deepEqual(evalTrack(t, 9999), [4, 20]); // 後夾
  assert.equal(X_TICKS_PER_SECOND, 4800);
});

test('mat4FromTRS / mat4Mul / mat4ToTRS: 基本合成', () => {
  const m = mat4FromTRS([1, 2, 3], [0, 0, 0, 1], [1, 1, 1]);
  assert.deepEqual([...m.slice(12)], [1, 2, 3, 1]);
  const tr = mat4FromTRS([5, 0, 0], [0, 0, 0, 1], [1, 1, 1]);
  const mm = mat4Mul(m, tr); // 先 tr 後 m → 平移 (6,2,3)
  assert.equal(mm[12], 6);
  const { pos, scale } = mat4ToTRS(mat4FromRaw([2, 0, 0, 0, 0, 3, 0, 0, 0, 0, 4, 0, 7, 8, 9, 1]));
  assert.deepEqual(pos, [7, 8, 9]);
  assert.deepEqual(scale, [2, 3, 4]);
  // 90° 繞 Z quat (x,y,z,w)=(0,0,s2,s2)：x 軸 → y 軸
  const r = mat4FromTRS([0, 0, 0], [0, 0, Math.SQRT1_2, Math.SQRT1_2], [1, 1, 1]);
  assert.ok(Math.abs(r[1] - 1) < 1e-6, `r[1]=${r[1]}`);
});

test('manifest meshes.json v2：全 templet .X 索引（⑮ 懶載入）', (t) => {
  const p = 'public/data/xmesh/meshes.json';
  if (!existsSync(p)) { t.skip('asset 未產出（跑 tools/extract_xmesh.py）'); return; }
  const man = JSON.parse(readFileSync(p, 'utf8')) as {
    meshes: { file: string; texture: string | null }[];
  };
  assert.ok(man.meshes.length >= 1000, `entries=${man.meshes.length}`);
  const names = new Set(man.meshes.map((m) => m.file));
  assert.ok(names.has('Effect_ElSword_FlameGagerLand.X'), 'demo mesh 在 manifest');
  for (const m of man.meshes) {
    // D 類：粒子 PT_MESH 的 .Y（= 文字 X，頭 `xof 0303txt`）同入 manifest
    const lf = m.file.toLowerCase();
    assert.ok(lf.endsWith('.x') || lf.endsWith('.y'), m.file);
    if (m.texture !== null) assert.ok(m.texture.endsWith('.png'), m.texture);
  }
  // D 類粒子 mesh 樣本（GameMajorParticle.txt Mesh= → .Y）
  assert.ok(names.has('Head_MarkerR2.y'), 'PT_MESH .Y 在 manifest');
});

// ------------------------------------------------------- 真檔（fixture 缺 → skip）
test('真檔 FlameGagerLand.X: 結構 census（data002.kom）', (t) => {
  const d = loadReal();
  if (!d) { t.skip('asset 未產出（跑 tools/extract_xmesh.py → port/public/data/xmesh/）'); return; }
  assert.deepEqual(d.materials.get('PDX12_-_Default'), {
    diffuse: [1, 1, 1, 1], power: 3.2,
    specular: [0, 0, 0], emissive: [0, 0, 0], texture: 'FlameGager.tga',
  });
  assert.equal(d.frames.length, 8);
  const verts = [14, 20, 15, 14, 14, 20, 15, 14];
  const faces = [6, 10, 7, 6, 6, 10, 7, 6];
  for (let b = 0; b < 8; b++) {
    const f: XFrameNode = d.frames[b];
    assert.equal(f.name, `Box0${b + 1}`);
    const mesh = f.children[0].mesh!;
    assert.equal(mesh.positions.length / 3, verts[b], `Box0${b + 1} verts`);
    assert.equal(mesh.faces.length, faces[b], `Box0${b + 1} faces`);
    assert.equal(mesh.uvs!.length / 2, verts[b], 'uv == nVerts');
    assert.equal(mesh.normals!.length / 3, verts[b], '法線數 == nV（⑯）');
    assert.deepEqual(mesh.materialRefs, ['PDX12_-_Default']);
  }
  const anims = d.animSets.get('FlameGagerLand');
  assert.ok(anims && anims.length === 8, '8 Animation（Box01..08）');
  const a1 = anims!.find((a) => a.frame === 'Box01')!;
  assert.equal(a1.rot!.times.length, 1);
  assert.equal(a1.scale!.times.length, 17);
  assert.equal(a1.pos!.times.length, 14);
  assert.equal(a1.scale!.times[0], 160);
  assert.equal(a1.pos!.times.at(-1), 2240); // 14鍵止 2240（scale17鍵才到 2720）
});

test('真檔: 首鍵 TRS ≡ bind FTM（(w,x,y,z)+4800ticks 慣例對拍）', (t) => {
  const d = loadReal();
  if (!d) { t.skip('fixture 未解出'); return; }
  const node = d.frames[0];
  const anim = d.animSets.get('FlameGagerLand')!.find((a) => a.frame === node.name)!;
  const local = xFrameLocalMatrix(node, anim, 0); // tick0 = 首鍵
  const bind = mat4FromRaw(node.matrix!);
  let maxerr = 0;
  for (let i = 0; i < 16; i++) maxerr = Math.max(maxerr, Math.abs(local[i] - bind[i]));
  assert.ok(maxerr < 1e-4, `maxerr=${maxerr}`);
});

test('真檔: xFrameLocalMatrix 缺軌回退 bind + tick 後夾', (t) => {
  const d = loadReal();
  if (!d) { t.skip('fixture 未解出'); return; }
  const node = d.frames[0];
  const anim = d.animSets.get('FlameGagerLand')!.find((a) => a.frame === node.name)!;
  const noRot: XAnimation = { frame: node.name!, scale: anim.scale, pos: anim.pos };
  // 缺 rot → rot=identity，其餘軌照算（首鍵≡bind → 仍 ≡bind）
  const m = xFrameLocalMatrix(node, noRot, 0);
  const bind = mat4FromRaw(node.matrix!);
  for (let i = 0; i < 16; i++) assert.ok(Math.abs(m[i] - bind[i]) < 1e-4, `i=${i}`);
  // 無動畫 node（匿名內框）→ bind 原樣
  const inner = node.children[0];
  assert.deepEqual([...xFrameLocalMatrix(inner, undefined, 0)], [...Float32Array.from(inner.matrix!)]);
  // 超過末鍵 → 末鍵值夾住（float32 容差）
  const end = xFrameLocalMatrix(node, anim, 999999);
  const { pos } = mat4ToTRS(end);
  const last = anim.pos!.values.slice(-3);
  for (let c = 0; c < 3; c++) assert.ok(Math.abs(pos[c] - last[c]) < 1e-3, `c=${c}`);
});

test('X_MESH_WGSL 可反射 + 光照/blend 要件（⑯ offline 閘）', () => {
  const r = new WgslReflect(X_MESH_WGSL);
  assert.deepEqual(r.entry.vertex.map((e) => e.name), ['vs']);
  assert.deepEqual(r.entry.fragment.map((e) => e.name), ['fs']);
  assert.equal(r.entry.compute.length, 0);
  // 三個 bindings：uniform/texture/sampler
  assert.match(X_MESH_WGSL, /@binding\(0\) var<uniform> u : U;/);
  assert.match(X_MESH_WGSL, /@binding\(1\) var tex : texture_2d<f32>;/);
  assert.match(X_MESH_WGSL, /@binding\(2\) var smp : sampler;/);
  // ⑯ 要件：半 Lambert、Blinn-Phong power、emissive、法線 null → fullbright
  assert.match(X_MESH_WGSL, /0\.5 \+ 0\.5 \* dot\(n, l\)/);
  assert.match(X_MESH_WGSL, /pow\(max\(dot\(n, h\), 0\.0\), max\(u\.specular\.w, 1\.0\)\)/);
  assert.match(X_MESH_WGSL, /u\.emissive\.rgb/);
  assert.match(X_MESH_WGSL, /nl < 1e-5/);
  // UBO 欄位序 = main.ts pack（mvp/model/color/light/emissive/specular/eye/texOffset）
  assert.match(X_MESH_WGSL, /mvp : mat4x4f,/);
  assert.match(X_MESH_WGSL, /model : mat4x4f,/);
  // 粒子深化：PT_MESH TEX0UV —— fs uv + texOffset（cpp g_TexOffSet01 對位；
  // 0=直通；struct 末欄208 → 對齊16 = 224 = xMeshUBO）
  assert.match(X_MESH_WGSL, /texOffset : vec2f,/);
  assert.match(X_MESH_WGSL, /textureSample\(tex, smp, i\.uv \+ u\.texOffset\)/);
  const u = r.structs.find((s) => s.name === 'U');
  assert.ok(u, 'struct U 存在');
  const last = u.members[u.members.length - 1];
  assert.equal(last.name, 'texOffset');
  assert.equal(last.offset, 208);
  assert.equal(Math.ceil((last.offset + last.size) / 16) * 16, 224);
});

test('quatFromYawPitchRoll：與 rotYawPitchRoll 同式（M=Ry·Rx·Rz，D 類）', () => {
  // mat4FromTRS(quat) 旋轉任意向量 = particle.rotYawPitchRoll 同結果
  const v: [number, number, number] = [0.3, 0.7, -0.2];
  for (const e of [[30, 60, 90], [0, 0, 45], [10, -20, 30], [-70, 15, 0]]) {
    const m = mat4FromTRS([0, 0, 0], quatFromYawPitchRoll(e[0], e[1], e[2]), [1, 1, 1]);
    const out: [number, number, number] = [
      m[0] * v[0] + m[4] * v[1] + m[8] * v[2],
      m[1] * v[0] + m[5] * v[1] + m[9] * v[2],
      m[2] * v[0] + m[6] * v[1] + m[10] * v[2],
    ];
    const exp = rotYawPitchRoll(v, e[0], e[1], e[2]);
    for (let i = 0; i < 3; i++) {
      assert.ok(
        Math.abs(out[i] - exp[i]) < 1e-6,
        `euler=${e} i=${i} out=${out[i]} exp=${exp[i]}`,
      );
    }
  }
  // 單軸特例：yaw 90° → (1,0,0) 變 (0,0,−1)（col0 = m[0..2]）
  const q = quatFromYawPitchRoll(0, 90, 0);
  const m = mat4FromTRS([0, 0, 0], q, [1, 1, 1]);
  assert.ok(Math.abs(m[0]) < 1e-6, `m[0]=${m[0]}`);
  assert.ok(Math.abs(m[1]) < 1e-6, `m[1]=${m[1]}`);
  assert.ok(Math.abs(m[2] - -1) < 1e-6, `m[2]=${m[2]}`);
});
