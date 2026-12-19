/**
 * assets/04 — KSM/KAC 動作模型（doc assets/04-ksm-motion-format.md）
 *
 * 來源行號（本地已 grep 核對）：
 * - 檔案結構：KTDXDeviceXSkinMesh.cpp struct :19-80（#pragma pack(1)、
 *   絕對檔案位移）、LoadKSkinnedMesh :975、ReadKSM :1524、
 *   版本 KOGSKINNEDMESH_FORMAT_VERSION=0x0200（.h:24-25）、
 *   magic 分流 :254（'KSM ' → LoadKSkinnedMesh，否則標準 D3DX .x）
 * - 字串：KFileSerializer.cpp:615 RetrieveDupString（u32 長度 + cp949、
 *   0/0xFFFFFFFF = 無）
 * - KAC：KTDXAnimationController.cpp struct :25-79（KACHeader/
 *   KACAnimationSet 20B/KACKey 5B/KACKeyframedAnimation 8B+keys/
 *   KeyframedSet +sizes/CompressedSet +blob）、ReadFromMemory :1452、
 *   _ReadFromMemoryDeserializer :1549、
 *   讀端 cursor :1615-1690（anim 起點 = setOff+sizeof(KeyframedSet)+
 *   4×numAnims、每筆推進 dwSizeAnim、
 *   _UnpackKeys(numKeys, abKeys, **dwSizeAnim − sizeof(KACKeyframedAnimation)**)
 *   、writer :1889 size = sizeof(anim)+dwPackSize）
 * - _UnpackKeys :98-177（**逐行直譯**）：KACKey[numKeys]（5B packed）後接
 *   float 載荷；初值 scale(1,1,1)/trans 0/rot 單位四元數；
 *   bit0-2 scale XYZ、bit3-5 trans XYZ、bit6 rot(4f)、bit7 NOCHANGE_NOKEY；
 *   **輸出條件 `!(byType&NOCHANGE) || (byType&該通道位元)`**（普通 key 重發
 *   三通道累積值 + 當前 time；NOCHANGE key 只發有變通道；全無 → 跳過）；
 *   消耗 float 數必須 == (size−8)/4 否則 E_FAIL
 * - FVF：§8.3 抽樣 54 檔/329 mesh 全 0x112 = XYZ|NORMAL|TEX1 → stride 32；
 *   loader 斷言 stride==D3DXGetFVFVertexSize（:1645-1651，不符 KEM_ERROR264）
 * - 索引：m_dwOptions & D3DXMESH_32BIT（=0x001，d3dx9mesh.h）→ DWORD 否則
 *   WORD（:1639-1661 CopyMemory）
 * - 蒙皮權重（§8.3）：不在 FVF —— KSMBone{offsetMatrix64, iIndex_BoneFrame,
 *   numInfluences, offInfluences} 76B；influences blob = DWORD vertexIndex[]
 *   + float weight[]（骨主序），執行期 SetBoneInfluence（:1804-1814）
 * - D3DXPLAYBACK_TYPE（d3dx9anim.h）：LOOP=0/LOOP2=1/ONCE=2/ONCE2=3/
 *   PINGPONG=4/PINGPONG2=5（讀端 :1603 直轉）
 * - type=1 compressed：blob 即 D3DX GetCompressedData 原生輸出（§8.1，
 *   無自訂量化）—— 本檔只存 blob 不解碼
 * - sidecar .xET（§8.2 Load_LuaData :1365）與碰撞球 boundRadius>0（§5）：
 *   分別見 tet/XET 與 getCollisionFrames
 *
 * WebGPU 對應（doc §6）：frame 樹+矩陣 → joint 層級；FVF → interleaved
 * buffer（fvfOffsets）；KAC keyframed → CPU 插值（unpackKacKeys 已還原增量
 * 編碼為逐通道完整 key）；AttackBox frame → physics 06 判定框掛點。
 */

// ---------------------------------------------------------------------------
// 常數（struct 尺寸 pack(1)、D3DX 枚舉）
// ---------------------------------------------------------------------------

export const KSM_MAGIC = 'KSM ';
export const KSM_VERSION = 0x0200; // KOGSKINNEDMESH_FORMAT_VERSION（.h:24-25）
export const KAC_MAGIC = 'KAC ';
export const KAC_VERSION = 0x0100; // KTDXAnimationController.h:4-5

export const KSM_HEADER_SIZE = 32;
export const KSM_FRAME_SIZE = 84;
export const KAC_SET_SIZE = 20; // KACAnimationSet
export const KAC_KEY_SIZE = 5; // KACKey{float, BYTE}
export const KAC_KEYFRAMED_ANIM_HEADER = 8; // {int frameIdx, DWORD numKeys}

/** D3DXMESH_32BIT（d3dx9mesh.h：0x001 → 32-bit indices） */
export const D3DXMESH_32BIT = 0x001;

/** D3DFVF 位元（§8.3 抽樣全 0x112 = XYZ|NORMAL|TEX1） */
export const D3DFVF = {
  XYZ: 0x002,
  XYZRHW: 0x004,
  NORMAL: 0x010,
  DIFFUSE: 0x040,
  SPECULAR: 0x080,
  TEX1: 0x100,
  TEX2: 0x200,
  TEX3: 0x400,
  TEX4: 0x800,
} as const;

/** EACAnimationSetType（KTDXAnimationController.cpp:27-28） */
export enum EACType {
  EAC_KEYFRAMED = 0,
  EAC_COMPRESSED = 1,
}

/** D3DXPLAYBACK_TYPE（d3dx9anim.h；讀端 :1603 直轉） */
export enum D3DXPLAY {
  LOOP = 0,
  LOOP2 = 1,
  ONCE = 2,
  ONCE2 = 3,
  PINGPONG = 4,
  PINGPONG2 = 5,
}

/** KEYTYPE 位元（KTDXAnimationController.cpp:84-95） */
export const KEYTYPE = {
  XSCALE: 1 << 0,
  YSCALE: 1 << 1,
  ZSCALE: 1 << 2,
  XTRANSLATION: 1 << 3,
  YTRANSLATION: 1 << 4,
  ZTRANSLATION: 1 << 5,
  ROTATION: 1 << 6,
  NOCHANGE_NOKEY: 1 << 7,
} as const;

export class KsmError extends Error {}

// ---------------------------------------------------------------------------
// 字串（RetrieveDupString，KFileSerializer.cpp:615）
// ---------------------------------------------------------------------------

const cp949 = new TextDecoder('euc-kr'); // cp949 ⊂ windows-949 ⊂ euc-kr

/** u32 長度 + cp949 bytes（無 NUL）；off 0/0xFFFFFFFF = null */
export function readStr(src: Uint8Array, off: number): string | null {
  if (off === 0 || off === 0xffffffff) return null;
  if (off + 4 > src.length) return null;
  const dv = new DataView(src.buffer, src.byteOffset, src.byteLength);
  const ln = dv.getUint32(off, true);
  if (ln > src.length - off - 4) return null;
  return cp949.decode(src.subarray(off + 4, off + 4 + ln));
}

// ---------------------------------------------------------------------------
// FVF（D3DXGetFVFVertexSize；§8.3 布局助手）
// ---------------------------------------------------------------------------

/** D3DXGetFVFVertexSize：不認識的組合 → throw（loader KEM_ERROR264 同語意） */
export function fvfVertexSize(fvf: number): number {
  let size = 0;
  if (fvf & D3DFVF.XYZ) size += 12;
  else if (fvf & D3DFVF.XYZRHW) size += 16;
  else throw new KsmError(`FVF: no position (${fvf.toString(16)})`);
  if (fvf & D3DFVF.NORMAL) size += 12;
  if (fvf & D3DFVF.DIFFUSE) size += 4;
  if (fvf & D3DFVF.SPECULAR) size += 4;
  const texMask = fvf & 0xf00;
  const texCount = texMask === 0 ? 0 : Math.log2(texMask >> 8) + 1; // TEX1..TEX4 連續位
  if ((texMask >> 8) !== ((1 << texCount) - 1)) {
    throw new KsmError(`FVF: non-contiguous texcoord bits (${fvf.toString(16)})`);
  }
  size += texCount * 8;
  return size;
}

export interface FvfLayout {
  stride: number;
  position: number; // float3 @
  normal?: number; // float3 @
  tex0?: number; // float2 @
  diffuse?: number; // unorm8x4 @
}

/** 0x112 等常見 FVF 的欄位偏移（§8.3：pos0/n12/uv24 stride32） */
export function fvfOffsets(fvf: number): FvfLayout {
  const stride = fvfVertexSize(fvf);
  let off = 0;
  const layout: FvfLayout = { stride, position: 0 };
  if (fvf & D3DFVF.XYZRHW) off += 16;
  else off += 12; // XYZ
  if (fvf & D3DFVF.NORMAL) {
    layout.normal = off;
    off += 12;
  }
  if (fvf & D3DFVF.DIFFUSE) {
    layout.diffuse = off;
    off += 4;
  }
  if (fvf & D3DFVF.SPECULAR) off += 4;
  if (fvf & D3DFVF.TEX1) {
    layout.tex0 = off;
    off += 8;
  }
  return layout;
}

// ---------------------------------------------------------------------------
// 對齊安全的型別檢視（pack(1) 檔案位移未必對齊 → 不對齊則複製）
// ---------------------------------------------------------------------------

function viewF32(src: Uint8Array, off: number, count: number): Float32Array {
  const byteOff = src.byteOffset + off;
  if (byteOff % 4 === 0) {
    return new Float32Array(src.buffer, byteOff, count);
  }
  return new Float32Array(src.slice(off, off + count * 4).buffer);
}

function viewU32(src: Uint8Array, off: number, count: number): Uint32Array {
  const byteOff = src.byteOffset + off;
  if (byteOff % 4 === 0) return new Uint32Array(src.buffer, byteOff, count);
  return new Uint32Array(src.slice(off, off + count * 4).buffer);
}

function viewU16(src: Uint8Array, off: number, count: number): Uint16Array {
  const byteOff = src.byteOffset + off;
  if (byteOff % 2 === 0) return new Uint16Array(src.buffer, byteOff, count);
  return new Uint16Array(src.slice(off, off + count * 2).buffer);
}

// ---------------------------------------------------------------------------
// struct（doc §2）
// ---------------------------------------------------------------------------

export interface KsmFrame {
  index: number;
  name: string | null;
  /** frame 局部變換 float4x4（64B，D3DXMATRIX 原始列主序儲存） */
  matrix: Float32Array;
  /** >0 才是碰撞體（注釋 :19-22） */
  boundRadius: number;
  offMesh: number; // 0 = 純骨骼 frame
  sibling: number; // -1 = 無
  firstChild: number;
}

export interface KsmMaterial {
  /** D3DMATERIAL9 68B（Diffuse/Ambient/Specular/Emissive 4×vec4 + Power） */
  material: Float32Array;
  texture: string | null; // offTextureFilename → 字串
}

export interface KsmInfluence {
  /** DWORD vertexIndex[numInfluences]（骨主序，§8.3） */
  vertexIndices: Uint32Array;
  /** float weight[numInfluences] */
  weights: Float32Array;
}

export interface KsmBone {
  offsetMatrix: Float32Array; // 64B
  boneFrameIndex: number; // iIndex_BoneFrame
  influences: KsmInfluence[];
}

export interface KsmMeshContainer {
  frameIndex: number;
  frameName: string | null;
  name: string | null;
  fvf: number;
  options: number; // 只存 D3DXMESH_32BIT（writer :1953）
  numPalette: number;
  /** 原始 FVF 陣列 bytes（CopyMemory :1639-1661） */
  vertexData: Uint8Array;
  stride: number; // 斷言 == D3DXGetFVFVertexSize（:1645-1651）
  /** WORD 或 DWORD（options & D3DXMESH_32BIT） */
  indexData: Uint8Array;
  indexIs32: boolean;
  /** 每面 DWORD attribute（D3DX subset，offAttributes） */
  attributes: Uint32Array | null;
  materials: KsmMaterial[];
  bones: KsmBone[];
  numVertices: number;
  numFaces: number;
}

// ---------------------------------------------------------------------------
// KAC（doc §3 + _UnpackKeys :98 直譯）
// ---------------------------------------------------------------------------

export interface KacKeyChannel<T> {
  time: number;
  value: T;
}

export interface KacKeyframedAnimation {
  frameIndex: number;
  numKeys: number;
  /** _UnpackKeys 輸出：每通道各自的 key 串（含 time，已還原增量） */
  scales: KacKeyChannel<[number, number, number]>[];
  translations: KacKeyChannel<[number, number, number]>[];
  rotations: KacKeyChannel<[number, number, number, number]>[];
}

export interface KacAnimationSet {
  name: string | null;
  type: EACType;
  ticksPerSecond: number; // 實測 4800
  playback: D3DXPLAY;
  /** type=0 */
  animations: KacKeyframedAnimation[];
  /** type=1：D3DX GetCompressedData 原生 blob（§8.1 不解碼） */
  compressed: Uint8Array | null;
}

export interface KacBlob {
  version: number;
  sets: KacAnimationSet[];
}

/**
 * _UnpackKeys 直譯（KTDXAnimationController.cpp:98-177）：
 * keys = KACKey[numKeys]（5B）、float 載荷緊接其後；
 * 初值 scale(1,1,1)/trans(0,0,0)/rot(0,0,0,1)；
 * 輸出條件 `!(byType&NOCHANGE) || (byType&通道位元)` —— 普通 key 重發三通道、
 * NOCHANGE key 只發有變通道；消耗 float 數必須剛好等於載荷。
 */
export function unpackKacKeys(
  src: Uint8Array,
  keysOff: number,
  numKeys: number,
  payloadSize: number,
): {
  scales: KacKeyChannel<[number, number, number]>[];
  translations: KacKeyChannel<[number, number, number]>[];
  rotations: KacKeyChannel<[number, number, number, number]>[];
} {
  if (numKeys <= 0) throw new KsmError('KAC: numKeys == 0');
  const keysBytes = KAC_KEY_SIZE * numKeys;
  if (payloadSize < keysBytes || (payloadSize - keysBytes) % 4 !== 0) {
    throw new KsmError('KAC: invalid packed keys size');
  }
  const dv = new DataView(src.buffer, src.byteOffset, src.byteLength);
  const dataFloats = (payloadSize - keysBytes) / 4;
  const scales: KacKeyChannel<[number, number, number]>[] = [];
  const translations: KacKeyChannel<[number, number, number]>[] = [];
  const rotations: KacKeyChannel<[number, number, number, number]>[] = [];

  let scale: [number, number, number] = [1, 1, 1];
  let trans: [number, number, number] = [0, 0, 0];
  let rot: [number, number, number, number] = [0, 0, 0, 1];
  let idx = 0; // float 載荷游標

  for (let k = 0; k < numKeys; k++) {
    const keyOff = keysOff + k * KAC_KEY_SIZE;
    const time = dv.getFloat32(keyOff, true);
    const byType = src[keyOff + 4];
    const nextFloat = (): number => {
      if (idx >= dataFloats) throw new KsmError('KAC: float payload overrun');
      return dv.getFloat32(keysOff + keysBytes + idx++ * 4, true);
    };
    if (byType & KEYTYPE.XSCALE) scale[0] = nextFloat();
    if (byType & KEYTYPE.YSCALE) scale[1] = nextFloat();
    if (byType & KEYTYPE.ZSCALE) scale[2] = nextFloat();
    if (byType & KEYTYPE.XTRANSLATION) trans[0] = nextFloat();
    if (byType & KEYTYPE.YTRANSLATION) trans[1] = nextFloat();
    if (byType & KEYTYPE.ZTRANSLATION) trans[2] = nextFloat();
    if (byType & KEYTYPE.ROTATION) {
      rot = [nextFloat(), nextFloat(), nextFloat(), nextFloat()];
    }
    const noChange = (byType & KEYTYPE.NOCHANGE_NOKEY) !== 0;
    if (!noChange || byType & (KEYTYPE.XSCALE | KEYTYPE.YSCALE | KEYTYPE.ZSCALE)) {
      scales.push({ time, value: [...scale] as [number, number, number] });
    }
    if (!noChange || byType & (KEYTYPE.XTRANSLATION | KEYTYPE.YTRANSLATION | KEYTYPE.ZTRANSLATION)) {
      translations.push({ time, value: [...trans] as [number, number, number] });
    }
    if (!noChange || byType & KEYTYPE.ROTATION) {
      rotations.push({ time, value: [...rot] as [number, number, number, number] });
    }
  }
  if (idx !== dataFloats) throw new KsmError('KAC: float payload not fully consumed');
  return { scales, translations, rotations };
}

// ---------------------------------------------------------------------------
// parseKsm（ReadKSM :1524 + KAC ReadFromMemory :1452）
// ---------------------------------------------------------------------------

export interface KsmFile {
  version: number;
  center: [number, number, number];
  maxRadius: number;
  numFrames: number;
  frames: KsmFrame[];
  meshes: KsmMeshContainer[];
  offAC: number;
  ac: KacBlob | null;
  data: Uint8Array;
}

export function parseKsm(src: Uint8Array): KsmFile {
  if (src.length < KSM_HEADER_SIZE) throw new KsmError('KSM: too short');
  const magic = String.fromCharCode(src[0], src[1], src[2], src[3]);
  if (magic !== KSM_MAGIC) throw new KsmError(`KSM: bad magic ${JSON.stringify(magic)}`);
  const dv = new DataView(src.buffer, src.byteOffset, src.byteLength);
  const version = dv.getUint32(4, true);
  const offAC = dv.getUint32(8, true);
  const center: [number, number, number] = [
    dv.getFloat32(12, true),
    dv.getFloat32(16, true),
    dv.getFloat32(20, true),
  ];
  const maxRadius = dv.getFloat32(24, true);
  const numFrames = dv.getUint32(28, true);

  // ── frames（84B × N @32） ──
  const frames: KsmFrame[] = [];
  for (let i = 0; i < numFrames; i++) {
    const base = KSM_HEADER_SIZE + i * KSM_FRAME_SIZE;
    if (base + KSM_FRAME_SIZE > src.length) throw new KsmError('KSM: frames truncated');
    const offName = dv.getUint32(base, true);
    const matrix = viewF32(src, base + 4, 16);
    const boundRadius = dv.getFloat32(base + 68, true);
    const offMesh = dv.getUint32(base + 72, true);
    const sibling = dv.getInt32(base + 76, true);
    const firstChild = dv.getInt32(base + 80, true);
    frames.push({
      index: i,
      name: readStr(src, offName),
      matrix: matrix.slice(), // 複製：避免長生命週期 view 釘住整包
      boundRadius,
      offMesh,
      sibling,
      firstChild,
    });
  }

  // ── mesh containers（frame.offMesh → 56B header） ──
  const meshes: KsmMeshContainer[] = [];
  for (const fr of frames) {
    if (fr.offMesh === 0) continue;
    const o = fr.offMesh;
    if (o + 56 > src.length) throw new KsmError('KSM: mesh header OOB');
    const nameOff = dv.getUint32(o, true);
    const fvf = dv.getUint32(o + 4, true);
    const options = dv.getUint32(o + 8, true);
    const numMats = dv.getUint32(o + 12, true);
    const offMats = dv.getUint32(o + 16, true);
    const numVerts = dv.getUint32(o + 20, true);
    const offVerts = dv.getUint32(o + 24, true);
    const numFaces = dv.getUint32(o + 28, true);
    const offIdx = dv.getUint32(o + 32, true);
    const offAttr = dv.getUint32(o + 36, true);
    const numBones = dv.getUint32(o + 40, true);
    const offBones = dv.getUint32(o + 44, true);
    const numPalette = dv.getUint32(o + 48, true);
    // +52 offNextMeshContainer（未用）

    const stride = fvfVertexSize(fvf); // 不符已知 FVF → throw（:1645 KEM_ERROR264）
    if (offVerts + numVerts * stride > src.length) throw new KsmError('KSM: verts OOB');

    const indexIs32 = (options & D3DXMESH_32BIT) !== 0;
    const idxCount = numFaces * 3;
    const idxBytes = idxCount * (indexIs32 ? 4 : 2);
    if (offIdx + idxBytes > src.length) throw new KsmError('KSM: indices OOB');

    const materials: KsmMaterial[] = [];
    for (let m = 0; m < numMats; m++) {
      const mo = offMats + m * 72; // KSMMaterial = D3DMATERIAL9(68) + DWORD offTex
      const texOff = dv.getUint32(mo + 68, true);
      materials.push({
        material: viewF32(src, mo, 17).slice(),
        texture: readStr(src, texOff),
      });
    }

    const bones: KsmBone[] = [];
    for (let b = 0; b < numBones; b++) {
      const bo = offBones + b * 76; // KSMBone = 64 + 4 + 4 + 4
      const offsetMatrix = viewF32(src, bo, 16).slice();
      const boneFrameIndex = dv.getInt32(bo + 64, true);
      const numInf = dv.getUint32(bo + 68, true);
      const offInf = dv.getUint32(bo + 72, true);
      // influences blob = DWORD vertexIndex[num] + float weight[num]（§8.3）
      if (offInf + numInf * 4 + numInf * 4 > src.length) throw new KsmError('KSM: influences OOB');
      bones.push({
        offsetMatrix,
        boneFrameIndex,
        influences: [
          {
            vertexIndices: viewU32(src, offInf, numInf).slice(),
            weights: viewF32(src, offInf + numInf * 4, numInf).slice(),
          },
        ],
      });
    }

    let attributes: Uint32Array | null = null;
    if (offAttr !== 0 && numFaces > 0) {
      if (offAttr + numFaces * 4 <= src.length) {
        attributes = viewU32(src, offAttr, numFaces).slice();
      }
    }

    meshes.push({
      frameIndex: frames.indexOf(fr),
      frameName: fr.name,
      name: readStr(src, nameOff),
      fvf,
      options,
      numPalette,
      vertexData: src.subarray(offVerts, offVerts + numVerts * stride),
      stride,
      indexData: src.subarray(offIdx, offIdx + idxBytes),
      indexIs32,
      attributes,
      materials,
      bones,
      numVertices: numVerts,
      numFaces,
    });
  }

  // ── KAC blob（offAC → 檔尾） ──
  let ac: KacBlob | null = null;
  if (offAC !== 0 && offAC < src.length) {
    ac = parseKac(src, offAC);
  }

  return {
    version,
    center,
    maxRadius,
    numFrames,
    frames,
    meshes,
    offAC,
    ac,
    data: src,
  };
}

/** KAC blob（doc §3；set 名/offset 皆相對 AC blob 起點） */
export function parseKac(src: Uint8Array, acOff: number): KacBlob | null {
  const magic = String.fromCharCode(src[acOff], src[acOff + 1], src[acOff + 2], src[acOff + 3]);
  if (magic !== KAC_MAGIC) return null; // python 同：非 KAC → 空
  const dv = new DataView(src.buffer, src.byteOffset, src.byteLength);
  const version = dv.getUint32(acOff + 4, true);
  const numSets = dv.getUint32(acOff + 8, true);
  const sets: KacAnimationSet[] = [];
  for (let i = 0; i < numSets; i++) {
    const setOff = acOff + dv.getUint32(acOff + 12 + i * 4, true); // offSets[] 相對 blob
    const nameOff = acOff + dv.getUint32(setOff, true); // ★ 相對 AC blob 起點（:1486 kInMemory_）
    const type = dv.getUint32(setOff + 4, true) as EACType;
    const ticksPerSecond = dv.getFloat64(setOff + 8, true); // double（實測 4800）
    const playback = dv.getUint32(setOff + 16, true) as D3DXPLAY;
    const name = readStr(src, nameOff);

    if (type === EACType.EAC_KEYFRAMED) {
      const numAnims = dv.getUint32(setOff + KAC_SET_SIZE, true);
      const sizesOff = setOff + KAC_SET_SIZE + 4;
      // 動畫起點 = setOff + sizeof(KeyframedSet=24) + 4×numAnims（:1615）
      let cursor = setOff + KAC_SET_SIZE + 4 + 4 * numAnims;
      const animations: KacKeyframedAnimation[] = [];
      for (let a = 0; a < numAnims; a++) {
        const dwSizeAnim = dv.getUint32(sizesOff + a * 4, true); // 含 8B header（:1889）
        if (cursor + dwSizeAnim > src.length) throw new KsmError('KSM: KAC anim OOB');
        const frameIndex = dv.getInt32(cursor, true);
        const numKeys = dv.getUint32(cursor + 4, true);
        const keysOff = cursor + KAC_KEYFRAMED_ANIM_HEADER;
        const payloadSize = dwSizeAnim - KAC_KEYFRAMED_ANIM_HEADER; // :1690
        const unpacked =
          numKeys > 0
            ? unpackKacKeys(src, keysOff, numKeys, payloadSize)
            : { scales: [], translations: [], rotations: [] };
        animations.push({ frameIndex, numKeys, ...unpacked });
        cursor += dwSizeAnim; // 每筆推進 dwSizeAnim
      }
      sets.push({ name, type, ticksPerSecond, playback, animations, compressed: null });
    } else if (type === EACType.EAC_COMPRESSED) {
      // KACCompressedAnimationSet：+ DWORD size + bytes（§8.1 blob 原生）
      const csize = dv.getUint32(setOff + KAC_SET_SIZE, true);
      const cdataOff = setOff + KAC_SET_SIZE + 4;
      if (cdataOff + csize > src.length) throw new KsmError('KSM: KAC compressed OOB');
      sets.push({
        name,
        type,
        ticksPerSecond,
        playback,
        animations: [],
        compressed: src.subarray(cdataOff, cdataOff + csize),
      });
    } else {
      throw new KsmError(`KAC: unknown set type ${type}`);
    }
  }
  return { version, sets };
}

// ---------------------------------------------------------------------------
// 查詢助手（§4 與遊戲對接 / §5 碰撞）
// ---------------------------------------------------------------------------

/** 動畫集查名（SetTrackAnimationSet 同名；先精確、再不分大小寫） */
export function getAnimationSet(ksm: KsmFile, name: string): KacAnimationSet | null {
  const sets = ksm.ac?.sets ?? [];
  for (const s of sets) if (s.name === name) return s;
  const lower = name.toLowerCase();
  for (const s of sets) if (s.name && s.name.toLowerCase() === lower) return s;
  return null;
}

/** boundRadius>0 的 frame = 碰撞球（§2/§4 ComputeCollisionData :568） */
export function getCollisionFrames(ksm: KsmFile): KsmFrame[] {
  return ksm.frames.filter((f) => f.boundRadius > 0);
}

/** mesh 索引檢視（WORD/DWORD；未對齊則複製） */
export function meshIndices(mesh: KsmMeshContainer): Uint16Array | Uint32Array {
  const count = mesh.numFaces * 3;
  return mesh.indexIs32
    ? viewU32(mesh.indexData, 0, count)
    : viewU16(mesh.indexData, 0, count);
}

/** mesh 頂點 float 檢視（FVF 佈局，0x112 → 8 floats/頂點） */
export function meshVertexFloats(mesh: KsmMeshContainer): Float32Array {
  return viewF32(mesh.vertexData, 0, (mesh.vertexData.length / 4) | 0);
}
