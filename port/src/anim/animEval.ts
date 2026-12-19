/**
 * assets/04 §6 對應 — KAC 動畫求值 + frame 層級 + bone palette + CPU 蒙皮
 *
 * 來源依據（doc assets/04 §6 + KTDXLib 約定）：
 * - D3DX 矩陣 = **列主序儲存 + 列向量慣例**（v' = v × M、平移在第 3 列
 *   m[3][0..2]）—— 與 KSM 內嵌 TransformationMatrix 同構，直接複用。
 * - 層級：childWorld = childLocal × parentWorld（列向量；D3DXFrame
 *   CombinedTransform 同序）
 * - palette[i] = boneOffset[i] × world[boneFrameIndex[i]]（mesh→bone→world，
 *   D3DXComputeMatrixPalette 同序；doc §8.3 influences 為骨主序）
 * - 通道採樣：_UnpackKeys 輸出的 scales/translations/rotations 各自帶 time
 *   （doc §3/ksm.ts）—— scale/trans 線性、rot nlerp（D3DX slerp 的稠密集
 *   近似；實測 keys 密集）；缺通道 = 預設（scale 1,1,1 / trans 0 / 單位
 *   四元數，D3DX 軌道語意），整軌缺失（frame 無動畫）→ 靜態矩陣
 * - LOOP（playback=0）：ticks 對 set 時長取模、末端夾到最後 key
 * - CPU 蒙皮（§6：FVF 頂點 → interleaved；骨主序 influences 累加）
 *   out = Σ w_j × (v × palette_j)、法線同 3×3 後歸一
 * - §7 真檔接線（skinAnim KAC 轉換的基元）：matDecomposeTRS（rest → JointKey
 *   靜態鍵）、poseToLocals（evaluatePose 空間 → 局部矩陣；缺名回退 fr.matrix
 *   = sampleSetLocals 同語意）、sampleVec3/sampleQuat 匯出（同一採樣語意）
 */

import type {
  KsmFile,
  KsmFrame,
  KsmMeshContainer,
  KacAnimationSet,
  KacKeyChannel,
} from './ksm.js';

export type Mat = Float32Array; // 16，D3DX 列主序
export type Vec3 = [number, number, number];
export type Quat = [number, number, number, number];

// ---------------------------------------------------------------------------
// 矩陣基礎（列向量慣例）
// ---------------------------------------------------------------------------

export function matIdentity(): Mat {
  const m = new Float32Array(16);
  m[0] = m[5] = m[10] = m[15] = 1;
  return m;
}

/** C = A × B（列向量：v×(A×B) = (v×A)×B） */
export function matMul(a: Mat, b: Mat): Mat {
  const o = new Float32Array(16);
  for (let i = 0; i < 4; i++) {
    for (let j = 0; j < 4; j++) {
      o[i * 4 + j] =
        a[i * 4] * b[j] +
        a[i * 4 + 1] * b[4 + j] +
        a[i * 4 + 2] * b[8 + j] +
        a[i * 4 + 3] * b[12 + j];
    }
  }
  return o;
}

/**
 * S × R × T（列向量；D3DXMatrixRotationQuaternion 的轉置形式 + 平移末列）。
 * R 列向量標準式轉置後：
 *   [ 1-2(y²+z²)  2(xy+wz)  2(xz-wy) ]
 *   [ 2(xy-wz)    1-2(x²+z²) 2(yz+wx) ]
 *   [ 2(xz+wy)    2(yz-wx)   1-2(x²+y²) ]
 */
export function matFromTRS(s: Vec3, t: Vec3, q: Quat): Mat {
  const [x, y, z, w] = q;
  const m = new Float32Array(16);
  const r00 = 1 - 2 * (y * y + z * z);
  const r01 = 2 * (x * y + w * z);
  const r02 = 2 * (x * z - w * y);
  const r10 = 2 * (x * y - w * z);
  const r11 = 1 - 2 * (x * x + z * z);
  const r12 = 2 * (y * z + w * x);
  const r20 = 2 * (x * z + w * y);
  const r21 = 2 * (y * z - w * x);
  const r22 = 1 - 2 * (x * x + y * y);
  m[0] = s[0] * r00; m[1] = s[0] * r01; m[2] = s[0] * r02; m[3] = 0;
  m[4] = s[1] * r10; m[5] = s[1] * r11; m[6] = s[1] * r12; m[7] = 0;
  m[8] = s[2] * r20; m[9] = s[2] * r21; m[10] = s[2] * r22; m[11] = 0;
  m[12] = t[0]; m[13] = t[1]; m[14] = t[2]; m[15] = 1;
  return m;
}

/**
 * TRS 分解（matFromTRS 的逆；rest 矩陣 → JointKey 靜態鍵）：
 * t = 第4列；s = 前3列長度（det<0 → z 軸反向吸收負 scale）；q = 正規化旋轉矩陣。
 */
export function matDecomposeTRS(m: Mat): { s: Vec3; t: Vec3; q: Quat } {
  const t: Vec3 = [m[12], m[13], m[14]];
  let sx = Math.hypot(m[0], m[1], m[2]);
  let sy = Math.hypot(m[4], m[5], m[6]);
  let sz = Math.hypot(m[8], m[9], m[10]);
  // det(R×scale) < 0 → 負 scale 吸收到 z
  const det =
    m[0] * (m[5] * m[10] - m[6] * m[9]) -
    m[1] * (m[4] * m[10] - m[6] * m[8]) +
    m[2] * (m[4] * m[9] - m[5] * m[8]);
  if (det < 0) sz = -sz;
  const r00 = sx !== 0 ? m[0] / sx : 1, r01 = sx !== 0 ? m[1] / sx : 0, r02 = sx !== 0 ? m[2] / sx : 0;
  const r10 = sy !== 0 ? m[4] / sy : 0, r11 = sy !== 0 ? m[5] / sy : 1;
  const r12 = sy !== 0 ? m[6] / sy : 0;
  const r20 = sz !== 0 ? m[8] / sz : 0, r21b = sz !== 0 ? m[9] / sz : 0, r22 = sz !== 0 ? m[10] / sz : 1;
  // 矩陣→四元數（Shepperd；列向量 v×M = 標準列式轉置 —— 反對稱項換號）
  const tr = r00 + r11 + r22;
  let q: Quat;
  if (tr > 0) {
    const s = Math.sqrt(tr + 1) * 2;
    q = [(r12 - r21b) / s, (r20 - r02) / s, (r01 - r10) / s, 0.25 * s];
  } else if (r00 > r11 && r00 > r22) {
    const s = Math.sqrt(1 + r00 - r11 - r22) * 2;
    q = [0.25 * s, (r01 + r10) / s, (r02 + r20) / s, (r12 - r21b) / s];
  } else if (r11 > r22) {
    const s = Math.sqrt(1 + r11 - r00 - r22) * 2;
    q = [(r01 + r10) / s, 0.25 * s, (r12 + r21b) / s, (r20 - r02) / s];
  } else {
    const s = Math.sqrt(1 + r22 - r00 - r11) * 2;
    q = [(r02 + r20) / s, (r12 + r21b) / s, 0.25 * s, (r01 - r10) / s];
  }
  const len = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
  return { s: [sx, sy, sz], t, q: [q[0] / len, q[1] / len, q[2] / len, q[3] / len] };
}

/** v × M（列向量位置） */
export function transformPos(m: Mat, x: number, y: number, z: number): Vec3 {
  return [
    x * m[0] + y * m[4] + z * m[8] + m[12],
    x * m[1] + y * m[5] + z * m[9] + m[13],
    x * m[2] + y * m[6] + z * m[10] + m[14],
  ];
}

/** v × M 的 3×3（方向/法線；不含平移） */
export function transformDir(m: Mat, x: number, y: number, z: number): Vec3 {
  return [
    x * m[0] + y * m[4] + z * m[8],
    x * m[1] + y * m[5] + z * m[9],
    x * m[2] + y * m[6] + z * m[10],
  ];
}

/** nlerp（dot<0 反轉短路；歸一） */
export function nlerpQuat(a: Quat, b: Quat, t: number): Quat {
  let dot = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
  const bb: Quat = dot < 0 ? [-b[0], -b[1], -b[2], -b[3]] : [b[0], b[1], b[2], b[3]];
  dot = Math.abs(dot);
  const r: Quat = [
    a[0] + (bb[0] - a[0]) * t,
    a[1] + (bb[1] - a[1]) * t,
    a[2] + (bb[2] - a[2]) * t,
    a[3] + (bb[3] - a[3]) * t,
  ];
  const len = Math.hypot(r[0], r[1], r[2], r[3]) || 1;
  return [r[0] / len, r[1] / len, r[2] / len, r[3] / len];
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/** 通道採樣：t ≤ first → first、≥ last → last（LOOP 末端夾持）、間線性/nlerp */
export function sampleVec3(keys: KacKeyChannel<Vec3>[], t: number, fallback: Vec3): Vec3 {
  if (keys.length === 0) return fallback;
  if (t <= keys[0].time) return [...keys[0].value] as Vec3;
  const last = keys[keys.length - 1];
  if (t >= last.time) return [...last.value] as Vec3;
  for (let i = 0; i < keys.length - 1; i++) {
    const a = keys[i];
    const b = keys[i + 1];
    if (t >= a.time && t < b.time) {
      const r = b.time > a.time ? (t - a.time) / (b.time - a.time) : 0;
      return [
        lerp(a.value[0], b.value[0], r),
        lerp(a.value[1], b.value[1], r),
        lerp(a.value[2], b.value[2], r),
      ];
    }
  }
  return [...last.value] as Vec3;
}

export function sampleQuat(keys: KacKeyChannel<Quat>[], t: number, fallback: Quat): Quat {
  if (keys.length === 0) return [...fallback] as Quat;
  if (t <= keys[0].time) return [...keys[0].value] as Quat;
  const last = keys[keys.length - 1];
  if (t >= last.time) return [...last.value] as Quat;
  for (let i = 0; i < keys.length - 1; i++) {
    const a = keys[i];
    const b = keys[i + 1];
    if (t >= a.time && t < b.time) {
      const r = b.time > a.time ? (t - a.time) / (b.time - a.time) : 0;
      return nlerpQuat(a.value, b.value, r);
    }
  }
  return [...last.value] as Quat;
}

// ---------------------------------------------------------------------------
// set 時長與局部矩陣採樣
// ---------------------------------------------------------------------------

/** set 時長（ticks）= 全通道最大 key time（LOOP 取模基準） */
export function setDuration(set: KacAnimationSet): number {
  let max = 0;
  for (const a of set.animations) {
    for (const arr of [a.scales, a.translations, a.rotations]) {
      if (arr.length > 0) max = Math.max(max, arr[arr.length - 1].time);
    }
  }
  return max;
}

/**
 * 採樣 set → 每 frame 的局部矩陣：
 * 有動畫軌 → TRS 合成（缺通道用 D3DX 預設）；無軌 → 靜態矩陣。
 */
export function sampleSetLocals(
  set: KacAnimationSet,
  frames: KsmFrame[],
  ticks: number,
): Mat[] {
  const byFrame = new Map<number, (typeof set.animations)[number]>();
  for (const a of set.animations) byFrame.set(a.frameIndex, a);
  const t = setDuration(set) > 0 ? ticks % setDuration(set) : 0;
  return frames.map((fr, i) => {
    const anim = byFrame.get(i);
    if (!anim) return Float32Array.from(fr.matrix); // frame 無軌 → 靜態
    const s = sampleVec3(anim.scales, t, [1, 1, 1]);
    const tr = sampleVec3(anim.translations, t, [0, 0, 0]);
    const q = sampleQuat(anim.rotations, t, [0, 0, 0, 1]);
    return matFromTRS(s, tr, q);
  });
}

// ---------------------------------------------------------------------------
// frame 樹 → parent / world
// ---------------------------------------------------------------------------

/** firstChild + sibling 鏈 → parent[]（-1 = root） */
export function buildParents(frames: KsmFrame[]): number[] {
  const parent = new Array<number>(frames.length).fill(-1);
  for (let i = 0; i < frames.length; i++) {
    let c = frames[i].firstChild;
    while (c >= 0 && c < frames.length) {
      parent[c] = i;
      c = frames[c].sibling;
    }
  }
  return parent;
}

/** world[i] = local[i] × world[parent]（列向量；root = local） */
export function evaluateWorld(locals: Mat[], parents: number[]): Mat[] {
  const world = new Array<Mat>(locals.length);
  const resolve = (i: number): Mat => {
    if (world[i]) return world[i];
    const p = parents[i];
    world[i] = p < 0 ? locals[i] : matMul(locals[i], resolve(p));
    return world[i];
  };
  for (let i = 0; i < locals.length; i++) resolve(i);
  return world;
}

// ---------------------------------------------------------------------------
// pose（skinAnim JointKey 空間）→ locals
// ---------------------------------------------------------------------------

/** skinAnim.evaluatePose 輸出的結構型（不依賴 skinAnim，避免模組環） */
export interface PoseJoint {
  t: Vec3;
  q: Quat;
  /** 缺 scale = [1,1,1]（KAC 靜態/TRS 合成語意） */
  s?: Vec3;
}

/**
 * pose → 每 frame 局部矩陣：有名鍵 → TRS 合成；缺名 → 靜態 fr.matrix
 * （sampleSetLocals 同語意 —— 動畫軌覆蓋、無軌保持 rest）。
 */
export function poseToLocals(
  pose: ReadonlyMap<string, PoseJoint>,
  frames: KsmFrame[],
): Mat[] {
  return frames.map((fr, i) => {
    const j = pose.get(fr.name ?? `frame${i}`);
    if (!j) return Float32Array.from(fr.matrix);
    return matFromTRS(j.s ?? [1, 1, 1], j.t, j.q);
  });
}

// ---------------------------------------------------------------------------
// bone palette + CPU 蒙皮（doc §6 / §8.3）
// ---------------------------------------------------------------------------

/** palette[b] = offset × world[boneFrame]（mesh→bone→world） */
export function computePalette(mesh: KsmMeshContainer, world: Mat[]): Mat[] {
  return mesh.bones.map((bone) => {
    const w = world[bone.boneFrameIndex] ?? matIdentity();
    return matMul(bone.offsetMatrix, w);
  });
}

export interface SkinnedMesh {
  /** pos3 + nor3 interleaved（cartoon VS 布局） */
  verts: Float32Array;
  numVerts: number;
}

/**
 * CPU 蒙皮（骨主序，§8.3：influences = bone→vertex 清單）：
 * out[v] = Σ_b w × (v × palette_b)、法線取 3×3 歸一。
 */
export function skinMesh(mesh: KsmMeshContainer, palette: Mat[]): SkinnedMesh {
  const n = mesh.numVertices;
  const pos = new Float32Array(n * 3);
  const nrm = new Float32Array(n * 3);
  const vf = meshVertexReader(mesh);
  for (let b = 0; b < mesh.bones.length; b++) {
    const m = palette[b];
    if (!m) continue;
    for (const inf of mesh.bones[b].influences) {
      for (let k = 0; k < inf.vertexIndices.length; k++) {
        const vi = inf.vertexIndices[k];
        if (vi >= n) continue;
        const w = inf.weights[k];
        if (w === 0) continue;
        const px = vf.pos[vi * 3];
        const py = vf.pos[vi * 3 + 1];
        const pz = vf.pos[vi * 3 + 2];
        const tp = transformPos(m, px, py, pz);
        pos[vi * 3] += tp[0] * w;
        pos[vi * 3 + 1] += tp[1] * w;
        pos[vi * 3 + 2] += tp[2] * w;
        const nx = vf.nor[vi * 3];
        const ny = vf.nor[vi * 3 + 1];
        const nz = vf.nor[vi * 3 + 2];
        const tn = transformDir(m, nx, ny, nz);
        nrm[vi * 3] += tn[0] * w;
        nrm[vi * 3 + 1] += tn[1] * w;
        nrm[vi * 3 + 2] += tn[2] * w;
      }
    }
  }
  // 未受影響的頂點（weights 全 0）→ 維持原位
  for (let v = 0; v < n; v++) {
    const len = Math.hypot(nrm[v * 3], nrm[v * 3 + 1], nrm[v * 3 + 2]);
    if (len > 1e-6) {
      nrm[v * 3] /= len;
      nrm[v * 3 + 1] /= len;
      nrm[v * 3 + 2] /= len;
    } else {
      const o = vf.nor;
      nrm[v * 3] = o[v * 3];
      nrm[v * 3 + 1] = o[v * 3 + 1];
      nrm[v * 3 + 2] = o[v * 3 + 2];
    }
  }
  // interleaved pos3+nor3
  const verts = new Float32Array(n * 6);
  for (let v = 0; v < n; v++) {
    verts[v * 6] = pos[v * 3];
    verts[v * 6 + 1] = pos[v * 3 + 1];
    verts[v * 6 + 2] = pos[v * 3 + 2];
    verts[v * 6 + 3] = nrm[v * 3];
    verts[v * 6 + 4] = nrm[v * 3 + 1];
    verts[v * 6 + 5] = nrm[v * 3 + 2];
  }
  return { verts, numVerts: n };
}

/** FVF 0x112 頂點讀取（pos3@0 + nor3@12；doc §8.3 抽樣唯一值） */
function meshVertexReader(mesh: KsmMeshContainer): { pos: Float32Array; nor: Float32Array } {
  if (mesh.fvf !== 0x112) {
    throw new Error(`skin: unsupported FVF 0x${mesh.fvf.toString(16)} (demo 僅 0x112)`);
  }
  // pack(1) 檔案位移未必 4 對齊 → 不對齊則複製（ksm.ts viewF32 同策略）
  const vd = mesh.vertexData;
  const f =
    vd.byteOffset % 4 === 0
      ? new Float32Array(vd.buffer, vd.byteOffset, vd.byteLength / 4)
      : new Float32Array(vd.slice().buffer);
  const n = mesh.numVertices;
  const pos = new Float32Array(n * 3);
  const nor = new Float32Array(n * 3);
  for (let v = 0; v < n; v++) {
    pos[v * 3] = f[v * 8];
    pos[v * 3 + 1] = f[v * 8 + 1];
    pos[v * 3 + 2] = f[v * 8 + 2];
    nor[v * 3] = f[v * 8 + 3];
    nor[v * 3 + 1] = f[v * 8 + 4];
    nor[v * 3 + 2] = f[v * 8 + 5];
  }
  return { pos, nor };
}

// ---------------------------------------------------------------------------
// 整檔一鍵：set @ ticks → 全 mesh 蒙皮結果（demo/測試用）
// ---------------------------------------------------------------------------

export interface SkinnedFrame {
  /** 各 mesh 的 interleaved verts（pos3+nor3） */
  meshes: SkinnedMesh[];
  world: Mat[];
  palette: Mat[][];
}

export function skinFrame(
  ksm: KsmFile,
  set: KacAnimationSet,
  ticks: number,
): SkinnedFrame {
  const locals = sampleSetLocals(set, ksm.frames, ticks);
  const parents = buildParents(ksm.frames);
  const world = evaluateWorld(locals, parents);
  const palette = ksm.meshes.map((m) => computePalette(m, world));
  const meshes = ksm.meshes.map((m, i) => skinMesh(m, palette[i]));
  return { meshes, world, palette };
}
