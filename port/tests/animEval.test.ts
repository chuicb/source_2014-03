import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import {
  matIdentity,
  matMul,
  matFromTRS,
  matDecomposeTRS,
  poseToLocals,
  transformPos,
  transformDir,
  nlerpQuat,
  setDuration,
  sampleSetLocals,
  buildParents,
  evaluateWorld,
  computePalette,
  skinMesh,
  skinFrame,
  type Mat,
  type Vec3,
  type Quat,
} from '../src/anim/animEval.js';
import {
  parseKsm,
  type KsmFrame,
  type KsmMeshContainer,
  type KacAnimationSet,
  EACType,
  D3DXPLAY,
} from '../src/anim/ksm.js';

const close = (a: number, b: number, eps = 1e-5): boolean => Math.abs(a - b) <= eps;
const closeV = (a: number[], b: number[], eps = 1e-5): boolean =>
  a.length === b.length && a.every((v, i) => close(v, b[i], eps));

function makeFrame(i: number, over: Partial<KsmFrame>): KsmFrame {
  return {
    index: i,
    name: `f${i}`,
    matrix: matIdentity(),
    boundRadius: 0,
    offMesh: 0,
    sibling: -1,
    firstChild: -1,
    ...over,
  };
}

/** 剛體反轉（R^T | -R^T t）——測試用 */
function invRigid(m: Mat): Mat {
  const o = matIdentity();
  // 轉置 3×3
  o[0] = m[0]; o[1] = m[4]; o[2] = m[8];
  o[4] = m[1]; o[5] = m[5]; o[6] = m[9];
  o[8] = m[2]; o[9] = m[6]; o[10] = m[10];
  // -R^T × t
  const t: Vec3 = [m[12], m[13], m[14]];
  const rt = transformPos(
    new Float32Array([o[0], o[1], o[2], 0, o[4], o[5], o[6], 0, o[8], o[9], o[10], 0, 0, 0, 0, 1]),
    t[0], t[1], t[2],
  );
  o[12] = -rt[0];
  o[13] = -rt[1];
  o[14] = -rt[2];
  return o;
}

// ---------------------------------------------------------------------------

test('matMul 列向量結合律：v×(A×B) = (v×A)×B', () => {
  const a = matFromTRS([1, 1, 1], [10, 0, 0], [0, 0, 0, 1]);
  const b = matFromTRS([2, 2, 2], [0, 5, 0], [0, 0, 0.3826834, 0.9238795]); // 45° z
  const v: Vec3 = [1, 2, 3];
  const lhs = transformPos(matMul(a, b), ...v);
  const rhsA = transformPos(a, ...v);
  const rhs = transformPos(b, ...rhsA);
  assert.ok(closeV(lhs, rhs), `${lhs} vs ${rhs}`);
  // 單位
  const p = transformPos(matMul(matIdentity(), a), ...v);
  assert.ok(closeV(p, transformPos(a, ...v)));
});

test('matFromTRS：平移末列 + 90° z 旋轉映射 + scale 列縮放', () => {
  const t = matFromTRS([1, 1, 1], [7, 8, 9], [0, 0, 0, 1]);
  assert.equal(t[12], 7);
  assert.equal(t[13], 8);
  assert.equal(t[14], 9);
  // 90° z：quat (0,0,sin45,cos45) → (1,0,0) 映到 (0,1,0)（列向量）
  const s = Math.SQRT1_2;
  const r = matFromTRS([1, 1, 1], [0, 0, 0], [0, 0, s, s]);
  const p = transformPos(r, 1, 0, 0);
  assert.ok(closeV(p, [0, 1, 0]), `${p}`);
  // scale：x×3
  const sc = matFromTRS([3, 1, 1], [0, 0, 0], [0, 0, 0, 1]);
  assert.ok(closeV(transformPos(sc, 2, 0, 0), [6, 0, 0]));
  // 法線方向（無平移）
  assert.ok(closeV(transformDir(t, 0, 0, 1), [0, 0, 1]));
});

test('nlerpQuat：反號短路 + 歸一', () => {
  const a: Quat = [0, 0, 0, 1];
  const b: Quat = [0, 0, 0, -1]; // 與 a 同旋轉（反號）
  const r = nlerpQuat(a, b, 0.5);
  // dot<0 → 反轉 b → lerp(a,a) = a 歸一
  assert.ok(closeV(r, [0, 0, 0, 1]), `${r}`);
  const q0: Quat = [0, 0, 0, 1];
  const q1: Quat = [0, 0, s45(), s45()];
  const mid = nlerpQuat(q0, q1, 0.5);
  const len = Math.hypot(...mid);
  assert.ok(close(len, 1, 1e-6));
});

function s45(): number {
  return Math.SQRT1_2;
}

test('buildParents：firstChild + sibling 鏈 → parent[]', () => {
  // 0: child=1；1: sibling=2；2: child=3；3 leaf
  const frames = [
    makeFrame(0, { firstChild: 1 }),
    makeFrame(1, { sibling: 2 }),
    makeFrame(2, { firstChild: 3 }),
    makeFrame(3, {}),
  ];
  assert.deepEqual(buildParents(frames), [-1, 0, 0, 2]);
});

test('evaluateWorld：world = local × parentWorld（列向量次序）', () => {
  // root = 90°z 旋轉 + 平移(10,0,0)、child 平移(0,5,0)
  // child 原點：origin×childLocal=(0,5,0) → ×rootWorld：旋轉→(-5,0,0)+t=(5,0,0)
  const s = Math.SQRT1_2;
  const frames = [makeFrame(0, { firstChild: 1 }), makeFrame(1, {})];
  const parents = buildParents(frames);
  const locals = [
    matFromTRS([1, 1, 1], [10, 0, 0], [0, 0, s, s]),
    matFromTRS([1, 1, 1], [0, 5, 0], [0, 0, 0, 1]),
  ];
  const world = evaluateWorld(locals, parents);
  const p = transformPos(world[1], 0, 0, 0);
  assert.ok(closeV(p, [5, 0, 0]), `${p}`);
  // 順序敏感：反序 matMul(local0, local1) → (10,5,0) ≠ (5,0,0)
  const wrong = transformPos(matMul(locals[0], locals[1]), 0, 0, 0);
  assert.ok(!closeV(wrong, p), `${wrong}`);
});

test('setDuration + sampleSetLocals：key時刻精確/中點線性/無軌用靜態/缺通道預設', () => {
  const staticM = matFromTRS([1, 1, 1], [99, 0, 0], [0, 0, 0, 1]);
  const frames = [makeFrame(0, { matrix: staticM }), makeFrame(1, {})];
  const set: KacAnimationSet = {
    name: 'Test',
    type: EACType.EAC_KEYFRAMED,
    ticksPerSecond: 4800,
    playback: D3DXPLAY.LOOP,
    compressed: null,
    animations: [
      {
        frameIndex: 1,
        numKeys: 2,
        scales: [
          { time: 0, value: [1, 1, 1] },
          { time: 100, value: [3, 3, 3] },
        ],
        translations: [
          { time: 0, value: [0, 0, 0] },
          { time: 100, value: [10, 0, 0] },
        ],
        rotations: [
          { time: 0, value: [0, 0, 0, 1] },
          { time: 100, value: [0, 0, 0, 1] },
        ],
      },
    ],
  };
  assert.equal(setDuration(set), 100);
  // t=50：中點
  const mid = sampleSetLocals(set, frames, 50);
  const p = transformPos(mid[1], 0, 0, 0);
  assert.ok(closeV(p, [5, 0, 0]), `${p}`);
  const s = mid[1][0]; // scale.x 作用在 [0][0]
  assert.ok(close(s, 2), `scale.x=${s}`);
  // t=0 精確
  const at0 = sampleSetLocals(set, frames, 0);
  assert.ok(closeV(transformPos(at0[1], 0, 0, 0), [0, 0, 0]));
  // LOOP 取模：t=150 → 50
  const wrap = sampleSetLocals(set, frames, 150);
  assert.ok(closeV(transformPos(wrap[1], 0, 0, 0), [5, 0, 0]));
  // 無軌 frame0 → 靜態
  assert.ok(closeV([...mid[0]], [...staticM]));
  // 缺通道（只給 translation 軌）→ scale 預設 1、rot 單位
  const set2: KacAnimationSet = {
    ...set,
    animations: [
      {
        frameIndex: 1,
        numKeys: 1,
        scales: [],
        translations: [{ time: 0, value: [4, 4, 4] }],
        rotations: [],
      },
    ],
  };
  const onlyT = sampleSetLocals(set2, frames, 0);
  assert.ok(close(onlyT[1][0], 1)); // scale.x 預設 1
  assert.ok(closeV(transformPos(onlyT[1], 1, 0, 0), [5, 4, 4]));
});

function makeMesh(over: Partial<KsmMeshContainer> = {}): KsmMeshContainer {
  // 2 頂點 0x112：v0=(0,0,0) n=(0,1,0)、v1=(10,0,0) n=(0,1,0)
  const vf = new Float32Array([
    0, 0, 0, 0, 1, 0, 0, 0,
    10, 0, 0, 0, 1, 0, 1, 0,
  ]);
  return {
    frameIndex: 0,
    frameName: null,
    name: 'm',
    fvf: 0x112,
    options: 0,
    numPalette: 2,
    vertexData: new Uint8Array(vf.buffer),
    stride: 32,
    indexData: new Uint8Array(12),
    indexIs32: false,
    attributes: null,
    materials: [],
    bones: [],
    numVertices: 2,
    numFaces: 0,
    ...over,
  };
}

function makeBone(offset: Mat, boneFrame: number, vi: number[], w: number[]) {
  return {
    offsetMatrix: offset,
    boneFrameIndex: boneFrame,
    influences: [
      {
        vertexIndices: Uint32Array.from(vi),
        weights: Float32Array.from(w),
      },
    ],
  };
}

test('computePalette：offset=inverse(world) → 單位（bind pose 慣例驗證）', () => {
  const world = matFromTRS([1, 1, 1], [5, 6, 7], [0, 0, s45(), s45()]);
  const mesh = makeMesh({ bones: [makeBone(invRigid(world), 0, [0], [1])] });
  const [pal] = computePalette(mesh, [world]);
  // offset × world ≈ I
  const p = transformPos(pal, 3, 4, 5);
  assert.ok(closeV(p, [3, 4, 5]), `${p}`);
});

test('skinMesh：單骨全權重 = 變換；雙骨 0.5/0.5 = 混合；法線歸一', () => {
  // 骨0：平移 (100,0,0)
  const m0 = matFromTRS([1, 1, 1], [100, 0, 0], [0, 0, 0, 1]);
  // 骨1：scale 2×
  const m1 = matFromTRS([2, 2, 2], [0, 0, 0], [0, 0, 0, 1]);
  const mesh = makeMesh({
    bones: [
      makeBone(m0, 0, [0, 1], [1, 0]), // v0 全權重骨0、v1 權重0
      makeBone(m1, 1, [0, 1], [0, 1]), // v1 全權重骨1（骨0 對 v1 權重0）
    ],
  });
  const sk = skinMesh(mesh, [m0, m1]);
  // v0 → (0,0,0)+100 = (100,0,0)
  assert.ok(closeV([sk.verts[0], sk.verts[1], sk.verts[2]], [100, 0, 0]));
  // v1 → (10,0,0)×2 = (20,0,0)
  assert.ok(closeV([sk.verts[6], sk.verts[7], sk.verts[8]], [20, 0, 0]));
  // 法線：骨0 不旋轉 → (0,1,0)；骨1 scale 均勻 → 方向不變
  assert.ok(closeV([sk.verts[3], sk.verts[4], sk.verts[5]], [0, 1, 0]));
  assert.ok(closeV([sk.verts[9], sk.verts[10], sk.verts[11]], [0, 1, 0]));

  // 雙骨混合：v0 = 0.5×骨0 + 0.5×骨1
  const mesh2 = makeMesh({
    bones: [makeBone(m0, 0, [0], [0.5]), makeBone(m1, 1, [0], [0.5])],
  });
  const sk2 = skinMesh(mesh2, [m0, m1]);
  // 0.5×(0+100,0,0) + 0.5×(0,0,0) = (50,0,0)
  assert.ok(closeV([sk2.verts[0], sk2.verts[1], sk2.verts[2]], [50, 0, 0]));
  assert.equal(sk.numVerts, 2);
  assert.equal(sk.verts.length, 12); // 2 × (pos3+nor3)
});

// ---------------------------------------------------------------------------
// 真實檔（workspace 有 public/motion/… 才跑；缺席 skip）
// ---------------------------------------------------------------------------

const REAL_MOTION = 'public/motion/Motion_NPC_RUBEN_ANNE.x';

test('真實檔：靜態 pose palette ≈ I（D3DX 慣例 + 層級次序實測）', (t) => {
  if (!existsSync(REAL_MOTION)) {
    t.skip('asset 未解壓（kom_extract → port/public/motion/）');
    return;
  }
  const ksm = parseKsm(new Uint8Array(readFileSync(REAL_MOTION)));
  // 靜態 locals（無動畫）→ world → palette = offset × world ≈ I（bind pose）
  const locals = ksm.frames.map((f) => Float32Array.from(f.matrix));
  const parents = buildParents(ksm.frames);
  const world = evaluateWorld(locals, parents);
  let maxErr = 0;
  for (const mesh of ksm.meshes) {
    for (const pal of computePalette(mesh, world)) {
      // 對基向量與原點取誤差
      for (const probe of [
        [0, 0, 0],
        [1, 0, 0],
        [0, 1, 0],
        [0, 0, 1],
      ] as Vec3[]) {
        const p = transformPos(pal, ...probe);
        const err = Math.max(
          Math.abs(p[0] - probe[0]),
          Math.abs(p[1] - probe[1]),
          Math.abs(p[2] - probe[2]),
        );
        maxErr = Math.max(maxErr, err);
      }
    }
  }
  // 慣例正確 → 極小浮點誤差；錯序/錯轉置 → O(1) 誤差
  assert.ok(maxErr < 1e-2, `maxErr=${maxErr}（慣例可能不符）`);
});

test('真實檔：skinFrame 全鏈（採樣+層級+蒙皮）產出合理 bbox', (t) => {
  if (!existsSync(REAL_MOTION)) {
    t.skip('asset 未解壓');
    return;
  }
  const ksm = parseKsm(new Uint8Array(readFileSync(REAL_MOTION)));
  const set = ksm.ac!.sets[0]; // Wait01
  const dur = setDuration(set);
  assert.ok(dur > 0);
  for (const ticks of [0, dur * 0.25, dur * 0.5, dur - 1]) {
    const frame = skinFrame(ksm, set, ticks);
    const body = frame.meshes[0];
    assert.equal(body.numVerts, 1302);
    // bbox：角色尺度 ~百位、z 附近（靜態中心 (3.7,120.3,-7.6) r=132）
    let min = [Infinity, Infinity, Infinity];
    let max = [-Infinity, -Infinity, -Infinity];
    for (let v = 0; v < body.numVerts; v++) {
      for (let c = 0; c < 3; c++) {
        const x = body.verts[v * 6 + c];
        min[c] = Math.min(min[c], x);
        max[c] = Math.max(max[c], x);
      }
    }
    const sizeY = max[1] - min[1];
    assert.ok(sizeY > 50 && sizeY < 400, `ticks=${ticks} sizeY=${sizeY}`);
    assert.ok(Number.isFinite(min[0]) && Number.isFinite(max[2]));
    // 頂點非全零（真的動了）
    let nonzero = 0;
    for (let v = 0; v < body.numVerts; v++) {
      if (Math.abs(body.verts[v * 6]) + Math.abs(body.verts[v * 6 + 1]) > 0.01) nonzero++;
    }
    assert.ok(nonzero > 100, `nonzero=${nonzero}`);
  }
});

// ---------------------------------------------------------------------------
// matDecomposeTRS / poseToLocals（rendering/02 §7 真檔接線的基元）
// ---------------------------------------------------------------------------

test('matDecomposeTRS：TRS → 矩陣 → 分解 → 重組 ≈ 原矩陣', () => {
  const cases: [Vec3, Vec3, Quat][] = [
    [[1, 1, 1], [0, 0, 0], [0, 0, 0, 1]],
    [[2, 3, 4], [10, -5, 7], [0, 0, 0, 1]],
    [[1, 1, 1], [1, 2, 3], [0, 0.70710678, 0, 0.70710678]],
    [[0.5, 2, 1], [-3, 0, 4], [0.38268343, 0, 0, 0.92387953]],
    [[1, 1, -1], [0, 0, 0], [0, 0, 0, 1]], // 負 z scale（det<0 分支）
  ];
  for (const [s, t, q] of cases) {
    const m = matFromTRS(s, t, q);
    const d = matDecomposeTRS(m);
    const m2 = matFromTRS(d.s, d.t, d.q);
    for (let i = 0; i < 16; i++) {
      assert.ok(Math.abs(m[i] - m2[i]) < 1e-4, `case ${JSON.stringify(s)}/${JSON.stringify(t)} idx=${i}: ${m[i]} vs ${m2[i]}`);
    }
    // 分解出的 t 還原
    assert.ok(Math.abs(d.t[0] - t[0]) < 1e-5 && Math.abs(d.t[1] - t[1]) < 1e-5);
  }
});

test('poseToLocals：有名鍵 → TRS 合成；缺名 → 靜態 fr.matrix（sampleSetLocals 同語意）', () => {
  const mk = (name: string, matrix: Float32Array): KsmFrame => ({
    index: 0, name, matrix, boundRadius: 0, offMesh: 0, sibling: -1, firstChild: -1,
  });
  const rest = matFromTRS([1, 1, 1], [5, 0, 0], [0, 0, 0, 1]);
  const frames = [mk('b0', rest), mk('b1', matFromTRS([1, 1, 1], [0, 9, 0], [0, 0, 0, 1]))];
  const pose = new Map<string, { t: Vec3; q: Quat; s?: Vec3 }>([
    ['b0', { t: [1, 2, 3], q: [0, 0, 0, 1], s: [2, 2, 2] }],
    // b1 故意缺席 → 回退靜態
  ]);
  const locals = poseToLocals(pose, frames);
  const want0 = matFromTRS([2, 2, 2], [1, 2, 3], [0, 0, 0, 1]);
  for (let i = 0; i < 16; i++) assert.ok(Math.abs(locals[0][i] - want0[i]) < 1e-5, `b0 idx=${i}`);
  for (let i = 0; i < 16; i++) assert.ok(Math.abs(locals[1][i] - frames[1].matrix[i]) < 1e-6, `b1 idx=${i}`);
});
