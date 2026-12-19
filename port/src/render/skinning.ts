// ===========================================================================
// skinning — XSkinMesh CPU 蒙皮（D 類：X_SKIN_MESH 骨骼蒙皮）
//
// 對應原始碼：
//   KTDXLIB/KTDXDeviceXSkinMesh.cpp:1231 LoadD3DXSkinnedMesh →
//     :1247 D3DXLoadMeshHierarchyFromXInMemory（.X 層級 + SkinWeights）
//     → CMultiAnimAllocateHierarchy（:2552 CreateFrame）+ D3DXSkinInfo
//   KTDXLIB/KTDGXMeshPlayer.cpp:1382 X_SKIN_MESH → OpenXSkinMesh →
//     :1390 CKTDGXSkinAnim::SetAnimXSkinAnim（播放實例，docs/rendering/02 §1）
//   矩陣約定（xfile.ts 檔頭）：flat = column-major（mat4Mul(A,B)=A·B，
//     apply-B-first；抽取 col0 = m[0..2]）—— 與 drawTree 層級合成同式。
//   SkinWeights.matrixOffset = mesh→bone 綁定逆（D3DX row-major 與 FTM 同
//     儲存）→ combined = mat4Mul(worldBone, offset)：先 offset 後 world
//     （D3DX skinning v×Offset×World 同序）。
//
// 範圍：CPU 蒙皮（demo 同幀可見實例少；NPC KSM 管線同為 CPU 蒙皮先例）。
// 骨名缺 frame → 該 influence 剔除後正規化；全缺 → fallback 剛體矩陣。
// ===========================================================================

import {
  mat4Mul, xFrameLocalMatrix, xFrameLocalBlend,
  type Mat4, type XAnimation, type XFrameNode, type XMeshData,
} from './xfile.js';

/**
 * 收集 Frame 樹每節點的世界矩陣（合成序同 main.ts drawTree：
 * world = mat4Mul(parent, xFrameLocalMatrix(node, anim, tick))）。
 * 回傳 name → world（骨名查找表；null name 節點略過）。
 * 播放層雙軌（docs02 §3/§8）：prevAnims/prevTick/blendW 與 drawTree 同參
 * （骨世界必須與渲染姿勢同步混合）。
 */
export function collectFrameWorlds(
  nodes: readonly XFrameNode[],
  parent: Mat4,
  anims: XAnimation[] | undefined,
  tick: number,
  out: Map<string, Mat4> = new Map(),
  prevAnims: XAnimation[] | undefined = undefined,
  prevTick = 0,
  blendW = 0,
): Map<string, Mat4> {
  for (const node of nodes) {
    const anim = node.name && anims
      ? anims.find((a) => a.frame === node.name)
      : undefined;
    const prev = node.name && prevAnims
      ? prevAnims.find((a) => a.frame === node.name)
      : undefined;
    const world = mat4Mul(parent, blendW > 0
      ? xFrameLocalBlend(node, prev, prevTick, anim, tick, blendW)
      : xFrameLocalMatrix(node, anim, tick));
    if (node.name !== null && node.name !== '') out.set(node.name, world);
    collectFrameWorlds(node.children, world, anims, tick, out,
      prevAnims, prevTick, blendW);
  }
  return out;
}

/** flat（column-major）變換點（col0 抽取；同 WGSL `m * vec4(p,1)`） */
function xformPoint(
  m: ArrayLike<number>, x: number, y: number, z: number,
): [number, number, number] {
  return [
    m[0] * x + m[4] * y + m[8] * z + m[12],
    m[1] * x + m[5] * y + m[9] * z + m[13],
    m[2] * x + m[6] * y + m[10] * z + m[14],
  ];
}

/** flat 變換方向（無平移；法線用——非均勻縮放下為近似，同 shader 文件） */
function xformDir(
  m: ArrayLike<number>, x: number, y: number, z: number,
): [number, number, number] {
  return [
    m[0] * x + m[4] * y + m[8] * z,
    m[1] * x + m[5] * y + m[9] * z,
    m[2] * x + m[6] * y + m[10] * z,
  ];
}

/**
 * CPU 蒙皮一顆 mesh：Σ w_i × combined_i（combined = worldBone ∘ offset）。
 *
 * @param mesh 含 skins 的 XMeshData（skins 空 → null，呼叫端走剛體）
 * @param bones 骨名 → 世界矩陣（collectFrameWorlds；含 instance 矩陣）
 * @param fallback 全骨缺失時的剛體矩陣（通常 = mesh 節點 world）
 * @returns 頂點位置/法線（模型→世界已含 instance；uv 不動由呼叫端沿用）
 */
export function skinMesh(
  mesh: XMeshData,
  bones: Map<string, Mat4>,
  fallback: Mat4,
): { positions: Float32Array; normals: Float32Array | null } | null {
  if (mesh.skins.length === 0) return null;
  const nV = (mesh.positions.length / 3) | 0;
  if (nV === 0) return null;

  // 頂點 → 有效 influences（骨名解析 + 權重 >0）
  interface Infl { m: Mat4; w: number }
  const infl: Infl[][] = new Array(nV);
  for (const sk of mesh.skins) {
    const world = bones.get(sk.bone);
    if (world === undefined) continue;
    const combined = mat4Mul(world, mat4From16(sk.offset)); // offset 先、world 後
    for (let i = 0; i < sk.vertexIndices.length; i++) {
      const vi = sk.vertexIndices[i];
      if (vi < 0 || vi >= nV) continue;
      const w = sk.weights[i] ?? 0;
      if (w === 0) continue;
      (infl[vi] ??= []).push({ m: combined, w });
    }
  }

  const positions = new Float32Array(nV * 3);
  const normals = mesh.normals !== null && mesh.normals.length === nV * 3
    ? new Float32Array(nV * 3)
    : null;
  const fb = fallback;
  for (let v = 0; v < nV; v++) {
    const list = infl[v];
    const px = mesh.positions[v * 3];
    const py = mesh.positions[v * 3 + 1];
    const pz = mesh.positions[v * 3 + 2];
    if (list === undefined || list.length === 0) {
      // 無 influence → fallback 剛體（同 rigid drawTree world）
      const p = xformPoint(fb, px, py, pz);
      positions[v * 3] = p[0];
      positions[v * 3 + 1] = p[1];
      positions[v * 3 + 2] = p[2];
      if (normals !== null && mesh.normals !== null) {
        const n = xformDir(
          fb, mesh.normals[v * 3], mesh.normals[v * 3 + 1], mesh.normals[v * 3 + 2],
        );
        const l = Math.hypot(n[0], n[1], n[2]) || 1;
        normals[v * 3] = n[0] / l;
        normals[v * 3 + 1] = n[1] / l;
        normals[v * 3 + 2] = n[2] / l;
      }
      continue;
    }
    // Σ w（正規化）× combined
    let sw = 0;
    for (const it of list) sw += it.w;
    const inv = sw > 0 ? 1 / sw : 0;
    let ox = 0; let oy = 0; let oz = 0;
    let nx = 0; let ny = 0; let nz = 0;
    for (const it of list) {
      const w = it.w * inv;
      const p = xformPoint(it.m, px, py, pz);
      ox += p[0] * w;
      oy += p[1] * w;
      oz += p[2] * w;
      if (normals !== null && mesh.normals !== null) {
        const n = xformDir(
          it.m,
          mesh.normals[v * 3], mesh.normals[v * 3 + 1], mesh.normals[v * 3 + 2],
        );
        nx += n[0] * w;
        ny += n[1] * w;
        nz += n[2] * w;
      }
    }
    positions[v * 3] = ox;
    positions[v * 3 + 1] = oy;
    positions[v * 3 + 2] = oz;
    if (normals !== null) {
      const l = Math.hypot(nx, ny, nz);
      if (l > 1e-8) {
        normals[v * 3] = nx / l;
        normals[v * 3 + 1] = ny / l;
        normals[v * 3 + 2] = nz / l;
      } else if (mesh.normals !== null) {
        normals[v * 3] = mesh.normals[v * 3];
        normals[v * 3 + 1] = mesh.normals[v * 3 + 1];
        normals[v * 3 + 2] = mesh.normals[v * 3 + 2];
      }
    }
  }
  return { positions, normals };
}

/** D3DX row-major 16 → Mat4（同 FrameTransformMatrix 原樣儲存約定） */
function mat4From16(m: readonly number[]): Mat4 {
  return Float32Array.from(m);
}
