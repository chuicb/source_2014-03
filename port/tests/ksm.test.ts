import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseKsm,
  parseKac,
  readStr,
  fvfVertexSize,
  fvfOffsets,
  unpackKacKeys,
  getAnimationSet,
  getCollisionFrames,
  meshIndices,
  meshVertexFloats,
  KsmError,
  EACType,
  D3DXPLAY,
  D3DXMESH_32BIT,
  KAC_KEY_SIZE,
  type KsmFile,
} from '../src/anim/ksm.js';

// ---------------------------------------------------------------------------
// fixture：合成 KSM（結構照 doc §2/§3、pack(1)、絕對位移）
// ---------------------------------------------------------------------------

interface PackedKey {
  time: number;
  type: number;
  floats: number[];
}

interface KsmFixtureOpts {
  index32?: boolean;
}

// —— 重寫：明確三段（header+frames → mesh 區 → 字串區 → KAC） ——

function buildKsmImpl(opts: KsmFixtureOpts = {}): Uint8Array {
  const parts: number[] = [];
  const push = (...v: number[]): void => {
    parts.push(...v);
  };
  const f32s = (...vs: number[]): void => {
    for (const v of vs) {
      const arr = new ArrayBuffer(4);
      new DataView(arr).setFloat32(0, v, true);
      push(...new Uint8Array(arr));
    }
  };
  const u32 = (v: number): void => push(v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff);
  const align4 = (): void => {
    while (parts.length % 4 !== 0) parts.push(0);
  };

  // 記錄待回填位置
  const patch: { pos: number; value: number }[] = [];
  const u32patch = (v: number): number => {
    align4();
    const pos = parts.length;
    u32(v);
    return pos;
  };
  const setPatch = (pos: number, value: number): void => {
    patch.push({ pos, value });
  };

  // ── header ──
  push(0x4b, 0x53, 0x4d, 0x20); // 'KSM '
  u32(0x0200);
  const offACPos = u32patch(0);
  f32s(10, 20, 30);
  f32s(100);
  u32(3); // numFrames

  // 字串 ref：先占位、字串區寫入後統一 patch
  const strPatches: { pos: number; s: string }[] = [];
  const writeStrRef = (s: string): void => {
    strPatches.push({ pos: u32patch(0), s });
  };

  // ── frames：3 × 84 ──
  // frame0 Root：child=1, sibling=-1, no mesh, bound=0
  // frame1 Hand01：mesh, sibling=2, child=-1, bound=0
  // frame2 AttackBox：no mesh, bound=50（碰撞球）
  const frameMeshOff = [0, -1, 0]; // -1 = 待填 mesh header 位移
  const frameDefs = [
    { name: 'Root', sibling: -1, child: 1, bound: 0 },
    { name: 'Hand01', sibling: 2, child: -1, bound: 0 },
    { name: 'AttackBox', sibling: -1, child: -1, bound: 50 },
  ];
  const frameMeshPatch: number[] = [];
  for (const f of frameDefs) {
    writeStrRef(f.name); // offName
    for (let i = 0; i < 16; i++) f32s(i === 15 ? 1 : i * 0.01); // 4x4 矩陣（i==15=1 其餘列）
    f32s(f.bound);
    frameMeshPatch.push(u32patch(0)); // offMesh（frame1 稍後填）
    u32(f.sibling | 0);
    u32(f.child | 0);
  }

  // ── mesh 區（frame1 的 mesh header @56B + payload） ──
  // 先留 mesh header 56B（offMesh = 目前位移）
  align4();
  const meshHeaderPos = parts.length;
  setPatch(frameMeshPatch[1], meshHeaderPos); // frame1.offMesh
  // header 欄位（14 DWORD）——逐欄 patch
  const mh: Record<string, number> = {};
  mh.name = u32patch(0);
  mh.fvf = u32patch(0x112);
  mh.options = u32patch(opts.index32 ? D3DXMESH_32BIT : 0);
  mh.numMats = u32patch(1);
  mh.offMats = u32patch(0);
  mh.numVerts = u32patch(3);
  mh.offVerts = u32patch(0);
  mh.numFaces = u32patch(1);
  mh.offIdx = u32patch(0);
  mh.offAttr = u32patch(0);
  mh.numBones = u32patch(1);
  mh.offBones = u32patch(0);
  mh.numPalette = u32patch(16);
  mh.offNext = u32patch(0);

  // materials ×1（72B：68B D3DMATERIAL9 + offTex）
  align4();
  setPatch(mh.offMats, parts.length);
  f32s(1, 1, 1, 1); // Diffuse
  f32s(0, 0, 0, 1); // Ambient
  f32s(1, 1, 1, 1); // Specular
  f32s(0, 0, 0, 0); // Emissive
  f32s(16); // Power
  writeStrRef('body.tga'); // offTextureFilename

  // influences blob（先記 patch，bones 區引用它）
  align4();
  const infPos = parts.length;
  u32(0); u32(2); // vertexIndex[2]
  f32s(0.6, 0.4); // weight[2]

  // bones ×1（76B）
  align4();
  const bonePos = parts.length;
  for (let i = 0; i < 16; i++) f32s(i % 5 === 0 ? 1 : 0); // offset matrix
  u32(1); // iIndex_BoneFrame → frame1
  u32(2); // numInfluences
  const infOffPatch = u32patch(infPos); // offInfluences（絕對）
  // offInfluences 是絕對位移 → 直接填 infPos（非 patch）
  // u32patch 已寫0，改為 setPatch
  setPatch(infOffPatch, infPos);

  setPatch(mh.offBones, bonePos); // offBones 絕對位移

  // verts（3 × 8 floats = 96B：pos3+nor3+uv2）
  align4();
  setPatch(mh.offVerts, parts.length);
  // v0
  f32s(0, 0, 0, 0, 1, 0, 0, 0);
  // v1
  f32s(10, 0, 0, 0, 1, 0, 1, 0);
  // v2
  f32s(0, 10, 0, 0, 1, 0, 0, 1);

  // indices（1 face × 3；index32 ? u32 : u16）
  align4();
  setPatch(mh.offIdx, parts.length);
  if (opts.index32) {
    u32(0); u32(1); u32(2);
  } else {
    push(0, 0, 1, 0, 2, 0);
    align4();
  }

  // attributes（1 face DWORD）
  align4();
  setPatch(mh.offAttr, parts.length);
  u32(0);

  // mesh name 字串 ref（header.name）
  // —— 直接 patch：需要字串位移 → strPatches 統一處理，先記 pos
  // mh.name 已是 patch pos
  strPatches.push({ pos: mh.name, s: 'mesh_body' });

  // bone 的 offInfluences 已處理；bonePos 用於驗證（不需）

  // ── 字串區（KSM 端字串：frame 名 + mesh 名 + 貼圖名） ──
  align4();
  const strPos = new Map<string, number>();
  for (const p of strPatches) {
    if (!strPos.has(p.s)) {
      strPos.set(p.s, parts.length);
      const data = new TextEncoder().encode(p.s);
      u32(data.length);
      push(...data);
      align4();
    }
  }
  for (const p of strPatches) setPatch(p.pos, strPos.get(p.s)!);
  void bonePos;
  void frameMeshOff;

  // ── KAC blob ──
  align4();
  const acBase = parts.length;
  setPatch(offACPos, acBase);
  push(0x4b, 0x41, 0x43, 0x20); // 'KAC '
  u32(0x0100);
  u32(2); // numSets
  const set0Rel = u32patch(0); // offSets[0] 相對 blob
  const set1Rel = u32patch(0); // offSets[1]

  // set0 keyframed 'Wait'
  align4();
  const set0Pos = parts.length;
  setPatch(set0Rel, set0Pos - acBase);
  const s0name = u32patch(0); // offName（blob 相對 → patch）
  u32(EACType.EAC_KEYFRAMED);
  {
    const arr = new ArrayBuffer(8);
    new DataView(arr).setFloat64(0, 4800, true); // double tps
    push(...new Uint8Array(arr));
  }
  u32(D3DXPLAY.LOOP);
  u32(1); // numAnimations
  const animSizePos = u32patch(0); // adwSize_Animations[0]

  // packed keys：3 keys
  // key0 t=0 type=0x7F floats: 1,2,3 / 4,5,6 / 0,0,0,1（10 floats）
  // key1 t=10 type=0x01 floats: 9（1 float）
  // key2 t=20 type=0x80 floats: 無
  const keys: PackedKey[] = [
    { time: 0, type: 0x7f, floats: [1, 2, 3, 4, 5, 6, 0, 0, 0, 1] },
    { time: 10, type: 0x01, floats: [9] },
    { time: 20, type: 0x80, floats: [] },
  ];
  const animStart = parts.length;
  setPatch(animSizePos, 0); // size 稍後算
  u32(1); // frameIndex（→ frame1 Hand01）
  u32(keys.length); // numKeys
  const keysStart = parts.length;
  for (const k of keys) {
    const arr = new ArrayBuffer(4);
    new DataView(arr).setFloat32(0, k.time, true);
    push(...new Uint8Array(arr));
    push(k.type);
  }
  for (const k of keys) for (const f of k.floats) f32s(f);
  const animEnd = parts.length;
  // size = animEnd - animStart（含 8B header，:1889）
  patch.push({ pos: animSizePos, value: animEnd - animStart });
  void keysStart;

  // set1 compressed 'Attack'
  align4();
  const set1Pos = parts.length;
  setPatch(set1Rel, set1Pos - acBase);
  const s1name = u32patch(0);
  u32(EACType.EAC_COMPRESSED);
  {
    const arr = new ArrayBuffer(8);
    new DataView(arr).setFloat64(0, 4800, true);
    push(...new Uint8Array(arr));
  }
  u32(D3DXPLAY.ONCE);
  u32(4); // compressed size
  push(0xde, 0xad, 0xbe, 0xef);

  // KAC 字串區（blob 相對）
  align4();
  const acStrPos = new Map<string, number>();
  for (const s of ['Wait', 'Attack']) {
    acStrPos.set(s, parts.length - acBase);
    const data = new TextEncoder().encode(s);
    u32(data.length);
    push(...data);
    align4();
  }
  setPatch(s0name, acStrPos.get('Wait')!);
  setPatch(s1name, acStrPos.get('Attack')!);

  // ── 套用 patch ──
  const out = Uint8Array.from(parts);
  const dv = new DataView(out.buffer);
  for (const p of patch) dv.setUint32(p.pos, p.value >>> 0, true);
  return out;
}

// ---------------------------------------------------------------------------

const enc = (s: string) => new TextEncoder().encode(s);

test('readStr：u32 長度 + cp949、0/0xFFFFFFFF=無、越界=無（KFileSerializer.cpp:615）', () => {
  const b = new Uint8Array(64);
  new DataView(b.buffer).setUint32(8, 5, true);
  b.set(enc('Hello'), 12);
  assert.equal(readStr(b, 8), 'Hello');
  assert.equal(readStr(b, 0), null);
  assert.equal(readStr(b, 0xffffffff), null);
  assert.equal(readStr(b, 62), null); // off+4 超出資料
  // 長度宣告超出剩餘資料 → null（python 同）
  new DataView(b.buffer).setUint32(60, 100, true);
  assert.equal(readStr(b, 60), null);
  new DataView(b.buffer).setUint32(8, 999, true);
  assert.equal(readStr(b, 8), null);
});

test('fvfVertexSize / fvfOffsets：0x112=32（§8.3 抽樣全值）', () => {
  assert.equal(fvfVertexSize(0x112), 32); // XYZ12+NORMAL12+TEX1 8
  const l = fvfOffsets(0x112);
  assert.deepEqual(l, { stride: 32, position: 0, normal: 12, tex0: 24 });
  assert.equal(fvfVertexSize(0x002), 12); // 純 XYZ
  assert.equal(fvfVertexSize(0x142), 24); // XYZ12 + DIFFUSE4 + TEX1 8
  // 不認識 → throw（KEM_ERROR264 語意）
  assert.throws(() => fvfVertexSize(0x001), KsmError); // 無 position 位
});

test('parseKsm：header/frames 樹/矩陣/碰撞 bound（doc §2）', () => {
  const raw = buildKsmImpl();
  const ksm = parseKsm(raw);
  assert.equal(ksm.version, 0x0200);
  assert.deepEqual(ksm.center, [10, 20, 30]);
  assert.equal(ksm.maxRadius, 100);
  assert.equal(ksm.numFrames, 3);
  assert.equal(ksm.frames.length, 3);
  const [root, hand, box] = ksm.frames;
  assert.equal(root.name, 'Root');
  assert.equal(root.sibling, -1);
  assert.equal(root.firstChild, 1);
  assert.equal(root.offMesh, 0); // 純骨骼
  assert.equal(hand.name, 'Hand01');
  assert.equal(hand.sibling, 2);
  assert.ok(hand.offMesh > 0);
  assert.equal(box.name, 'AttackBox');
  assert.equal(box.boundRadius, 50);
  // 矩陣：fixture i==15 ? 1 : i*0.01 → m[15]=1、m[0]=0
  assert.equal(root.matrix[15], 1);
  assert.equal(root.matrix[0], 0);
  // 碰撞球 = bound>0（§4 ComputeCollisionData）
  assert.deepEqual(getCollisionFrames(ksm).map((f) => f.name), ['AttackBox']);
});

test('parseKsm：mesh container（FVF/貼圖/頂點/索引/蒙皮 influences，§2/§8.3）', () => {
  const ksm = parseKsm(buildKsmImpl());
  assert.equal(ksm.meshes.length, 1);
  const m = ksm.meshes[0];
  assert.equal(m.frameName, 'Hand01');
  assert.equal(m.name, 'mesh_body');
  assert.equal(m.fvf, 0x112);
  assert.equal(m.stride, 32);
  assert.equal(m.numVertices, 3);
  assert.equal(m.numFaces, 1);
  assert.equal(m.numPalette, 16);
  assert.deepEqual(
    m.materials.map((x) => x.texture),
    ['body.tga'],
  );
  // 頂點 float 檢視：v1 pos = (10,0,0)
  const vf = meshVertexFloats(m);
  assert.equal(vf.length, 24); // 3 × 8
  assert.equal(vf[8], 10);
  assert.equal(vf[9], 0);
  // 索引 16-bit → u16 檢視 [0,1,2]
  assert.equal(m.indexIs32, false);
  assert.deepEqual([...meshIndices(m)], [0, 1, 2]);
  // attributes
  assert.deepEqual(m.attributes ? [...m.attributes] : null, [0]);
  // 蒙皮：1 bone → frame1、2 influences（骨主序 DWORD+float，§8.3）
  assert.equal(m.bones.length, 1);
  assert.equal(m.bones[0].boneFrameIndex, 1);
  const inf = m.bones[0].influences[0];
  assert.deepEqual([...inf.vertexIndices], [0, 2]);
  assert.ok(Math.abs(inf.weights[0] - 0.6) < 1e-6);
  assert.ok(Math.abs(inf.weights[1] - 0.4) < 1e-6);
});

test('index32 變體：options & D3DXMESH_32BIT → u32 索引', () => {
  const ksm = parseKsm(buildKsmImpl({ index32: true }));
  const m = ksm.meshes[0];
  assert.equal(m.indexIs32, true);
  assert.ok(m.options & D3DXMESH_32BIT);
  assert.deepEqual([...meshIndices(m)], [0, 1, 2]);
});

test('unpackKacKeys：增量還原 + 輸出條件直譯（_UnpackKeys :98-177）', () => {
  // 手構 buffer：2 keys + float 載荷
  // key0 t=0 type=0x7F（全通道）10 floats；key1 t=5 type=0x80（NOCHANGE）0 floats
  const keys = [
    { time: 0, type: 0x7f, floats: [1, 2, 3, 4, 5, 6, 0, 0, 0, 1] },
    { time: 5, type: 0x80, floats: [] as number[] },
  ];
  const payload = 5 * keys.length + 4 * 10;
  const buf = new Uint8Array(payload);
  const dv = new DataView(buf.buffer);
  let o = 0;
  for (const k of keys) {
    dv.setFloat32(o, k.time, true);
    buf[o + 4] = k.type;
    o += KAC_KEY_SIZE;
  }
  for (const k of keys) for (const f of k.floats) {
    dv.setFloat32(o, f, true);
    o += 4;
  }
  const r = unpackKacKeys(buf, 0, keys.length, payload);
  // 普通 key 重發三通道（time=0 全值）
  assert.equal(r.scales.length, 1); // key2 NOCHANGE 無通道位元 → 三通道全跳過
  assert.equal(r.translations.length, 1);
  assert.equal(r.rotations.length, 1);
  assert.deepEqual(r.scales[0], { time: 0, value: [1, 2, 3] });
  assert.deepEqual(r.translations[0], { time: 0, value: [4, 5, 6] });
  assert.deepEqual(r.rotations[0], { time: 0, value: [0, 0, 0, 1] });

  // 部分通道 key：只改 scale.x → 三通道都重發（!NOCHANGE）、scale 累積
  const keys2 = [
    { time: 0, type: 0x7f, floats: [1, 1, 1, 0, 0, 0, 0, 0, 0, 1] },
    { time: 8, type: 0x01, floats: [9] },
  ];
  const payload2 = 5 * 2 + 4 * 11;
  const buf2 = new Uint8Array(payload2);
  const dv2 = new DataView(buf2.buffer);
  o = 0;
  for (const k of keys2) {
    dv2.setFloat32(o, k.time, true);
    buf2[o + 4] = k.type;
    o += KAC_KEY_SIZE;
  }
  for (const k of keys2) for (const f of k.floats) {
    dv2.setFloat32(o, f, true);
    o += 4;
  }
  const r2 = unpackKacKeys(buf2, 0, 2, payload2);
  assert.equal(r2.scales.length, 2);
  assert.deepEqual(r2.scales[1], { time: 8, value: [9, 1, 1] }); // 增量：只改 x
  assert.deepEqual(r2.translations[1], { time: 8, value: [0, 0, 0] }); // 承載重發
  assert.equal(r2.rotations.length, 2);

  // float 未耗盡 → throw（dwIndex != dwDataSize）
  assert.throws(() => unpackKacKeys(buf2, 0, 2, payload2 + 4), KsmError);
  // 載荷不足 → overrun throw
  assert.throws(() => unpackKacKeys(buf2, 0, 2, payload2 - 4), KsmError);
});

test('KAC parse：blob 相對名/tps=4800/keyframed 動畫 + compressed blob（doc §3）', () => {
  const ksm = parseKsm(buildKsmImpl());
  assert.ok(ksm.ac);
  assert.equal(ksm.ac!.version, 0x0100);
  assert.equal(ksm.ac!.sets.length, 2);
  const [wait, attack] = ksm.ac!.sets;
  // set 名相對 AC blob 起點（:1486 kInMemory_）
  assert.equal(wait.name, 'Wait');
  assert.equal(wait.type, EACType.EAC_KEYFRAMED);
  assert.equal(wait.ticksPerSecond, 4800);
  assert.equal(wait.playback, D3DXPLAY.LOOP);
  assert.equal(wait.animations.length, 1);
  const anim = wait.animations[0];
  assert.equal(anim.frameIndex, 1);
  assert.equal(anim.numKeys, 3);
  // key0 全通道 → 3 通道各 1 筆；key1 只改 scale.x → 3 通道重發；key2 NOCHANGE → 跳過
  assert.equal(anim.scales.length, 2);
  assert.deepEqual(anim.scales[0], { time: 0, value: [1, 2, 3] });
  assert.deepEqual(anim.scales[1], { time: 10, value: [9, 2, 3] });
  assert.deepEqual(anim.translations[1], { time: 10, value: [4, 5, 6] });
  assert.equal(anim.rotations.length, 2);
  // compressed set（§8.1：blob 原生、不解碼）
  assert.equal(attack.name, 'Attack');
  assert.equal(attack.type, EACType.EAC_COMPRESSED);
  assert.equal(attack.playback, D3DXPLAY.ONCE);
  assert.deepEqual([...(attack.compressed ?? [])], [0xde, 0xad, 0xbe, 0xef]);
  assert.equal(attack.animations.length, 0);
  // getAnimationSet：精確 + 不分大小寫（SetTrackAnimationSet 同名）
  assert.equal(getAnimationSet(ksm, 'Wait'), wait);
  assert.equal(getAnimationSet(ksm, 'wait'), wait);
  assert.equal(getAnimationSet(ksm, 'Nope'), null);
});

test('parseKac：非 KAC magic → null；壞 struct → throw', () => {
  const raw = buildKsmImpl();
  const ksm = parseKsm(raw);
  assert.ok(ksm.ac);
  // offAC 指向 'KSM ' → null
  assert.equal(parseKac(raw, 0), null);
  // numSets 越界 → throw（OOB）
  const bad = raw.slice();
  const dv = new DataView(bad.buffer);
  const acOff = ksm.offAC;
  dv.setUint32(acOff + 8, 99, true); // numSets = 99
  assert.throws(() => parseKsm(bad), KsmError);
});

test('壞 magic / 截斷 → throw', () => {
  const raw = buildKsmImpl();
  const bad = raw.slice();
  bad[0] = 0x58;
  assert.throws(() => parseKsm(bad), /magic/);
  assert.throws(() => parseKsm(raw.subarray(0, 10)), /too short/);
});
