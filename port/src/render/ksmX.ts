// ===========================================================================
// ksmX — KSM 魔數檔 → XFileData 橋接（XSkinMesh Part B：⑰ 餘下 82 檔路由）
//
// 對應原始碼（本地 grep 核對）：
//   KTDXLIB/KTDXDeviceXSkinMesh.cpp:19-80（#pragma pack(1) struct：
//     KSMHeader 32B/KSMFrame 84B/KSMMeshContainer 56B/KSMMaterial 72B/
//     KSMBone 76B、絕對檔案位移）、:975 LoadKSkinnedMesh（magic+version
//     分流 → frame 樹 sibling/child 連結 :1036-1120）、:1524 ReadKSM
//     （materials/vertices/indices/attributes/bones → D3DXCreateSkinInfo
//     :1770、SetBoneInfluence :1836）、:1163 KAC blob（offset_Animation
//     Controller）。
//   字串/蒙皮權重佈局/FVF/索引寬度 → port/src/anim/ksm.ts 檔頭（KFileSerializer
//     RetrieveDupString、influences = DWORD[]+float[]、0x112 → stride32）。
//   KAC → XAnimation：時間即 raw ticks（tps=4800，makeAnimSetFromKac ÷tps
//     得秒 → raw 為 ticks；xFrameLocalMatrix evalTrack(tick) 同基）；rot 已
//     (x,y,z,w)（unpackKacKeys 初值 [0,0,0,1]）→ XAnimation.rot 同序。
//
// 輸出走既有 xmeshSystem → drawTree → skinMesh（Part A 蒙皮路徑）：
//   - frame 樹（matrix 原樣 D3DX row-major flat，同 .X FTM 約定）
//   - mesh → XMeshData（faces 為 [n,i0,i1,…] 計數前置，同文字 .X；
//     KSM 三角面 → [3,a,b,c]，buildXMeshGpu fan 首 tri 恆 degenerate 無害）
//   - KSMBone → XSkinWeight 1:1（offsetMatrix = BoneOffset 64B、
//     influences = vertexIndices+weights）
//   - KAC keyframed set → animSets（compressed type=1 不解碼 → 該 set 略過，
//     aniName 未中 → main.ts:1441 fallback 首 set）
// ===========================================================================

import {
  type XAnimation, type XFileData, type XFrameNode, type XKeyTrack,
  type XMaterial, type XMeshData, type XSkinWeight,
} from './xfile.js';
import {
  EACType, fvfOffsets, meshIndices, meshVertexFloats, parseKsm,
  type KacKeyChannel, type KsmFile, type KsmMeshContainer,
} from '../anim/ksm.js';

/** KAC 通道 → XKeyTrack（times 即 ticks、values 平坦 nVals×key） */
function kacChannelTrack<T extends readonly number[]>(
  channels: KacKeyChannel<T>[],
  nVals: number,
): XKeyTrack {
  const times: number[] = [];
  const values: number[] = [];
  for (const c of channels) {
    times.push(c.time);
    for (const v of c.value) values.push(v);
  }
  return { times, values, nVals };
}

/** KSM mesh container → XMeshData（FVF 佈局 + 索引 + 材質 + 蒙皮） */
function ksmMeshToX(
  mesh: KsmMeshContainer,
  ksm: KsmFile,
  materials: Map<string, XMaterial>,
  matKeyPrefix: string,
): XMeshData {
  const lay = fvfOffsets(mesh.fvf);
  const fv = meshVertexFloats(mesh);
  const fStride = mesh.stride / 4; // float / 頂點
  const nV = mesh.numVertices;

  const positions: number[] = [];
  const normals: number[] | null = lay.normal !== undefined ? [] : null;
  const uvs: number[] | null = lay.tex0 !== undefined ? [] : null;
  for (let v = 0; v < nV; v++) {
    const base = v * fStride;
    positions.push(
      fv[base + lay.position / 4],
      fv[base + lay.position / 4 + 1],
      fv[base + lay.position / 4 + 2],
    );
    if (normals !== null && lay.normal !== undefined) {
      normals.push(
        fv[base + lay.normal / 4],
        fv[base + lay.normal / 4 + 1],
        fv[base + lay.normal / 4 + 2],
      );
    }
    if (uvs !== null && lay.tex0 !== undefined) {
      uvs.push(fv[base + lay.tex0 / 4], fv[base + lay.tex0 / 4 + 1]);
    }
  }

  // 索引（WORD/DWORD）→ [n, i0, i1, i2] 計數前置面（同文字 .X 約定）
  const idx = meshIndices(mesh);
  const faces: number[][] = [];
  for (let f = 0; f < mesh.numFaces; f++) {
    faces.push([3, idx[f * 3], idx[f * 3 + 1], idx[f * 3 + 2]]);
  }

  // 材質（D3DMATERIAL9：Diffuse0/Ambient4/Specular8/Emissive12/Power16）
  const materialRefs: string[] = [];
  mesh.materials.forEach((km, i) => {
    const key = `${matKeyPrefix}_${i}`;
    const m = km.material;
    materials.set(key, {
      diffuse: [m[0], m[1], m[2], m[3]],
      specular: [m[8], m[9], m[10]],
      emissive: [m[12], m[13], m[14]],
      power: m[16],
      texture: km.texture,
    });
    materialRefs.push(key);
  });
  const faceMats = mesh.attributes !== null
    ? Array.from(mesh.attributes)
    : faces.map(() => 0);

  // KSMBone → XSkinWeight 1:1（BoneOffset = mesh→bone 綁定逆）
  const skins: XSkinWeight[] = [];
  for (const b of mesh.bones) {
    const fr = ksm.frames[b.boneFrameIndex];
    const inf = b.influences[0];
    if (fr === undefined || inf === undefined) continue;
    const bone = fr.name ?? '';
    if (bone === '' || inf.vertexIndices.length === 0) continue;
    skins.push({
      bone,
      vertexIndices: Array.from(inf.vertexIndices),
      weights: Array.from(inf.weights),
      offset: Array.from(b.offsetMatrix),
    });
  }

  return {
    positions, faces, uvs, normals, materialRefs, faceMats, skins,
  };
}

/** KAC keyframed set → XAnimation[]（frame 名軌；時間 raw ticks） */
function kacSetToXAnimations(ksm: KsmFile, setIdx: number): XAnimation[] | null {
  const set = ksm.ac?.sets[setIdx];
  if (set === undefined || set.type !== EACType.EAC_KEYFRAMED) return null;
  const anims: XAnimation[] = [];
  for (const a of set.animations) {
    const fr = ksm.frames[a.frameIndex];
    if (fr === undefined || fr.name === null) continue;
    const xa: XAnimation = { frame: fr.name };
    if (a.rotations.length > 0) xa.rot = kacChannelTrack(a.rotations, 4);
    if (a.translations.length > 0) xa.pos = kacChannelTrack(a.translations, 3);
    if (a.scales.length > 0) xa.scale = kacChannelTrack(a.scales, 3);
    if (xa.rot !== undefined || xa.pos !== undefined || xa.scale !== undefined) {
      anims.push(xa);
    }
  }
  return anims.length > 0 ? anims : null;
}

/**
 * parseKsm 結果 → XFileData（xmeshSystem 直接消費）。
 * frame 樹：firstChild→sibling 鏈（LoadKSkinnedMesh :1036-1120 同構）、
 * 未被引用的 frame 為 root（cpp 以 refcount 斷言 root=0；這裡取全部未引用者）。
 */
export function ksmToXFileData(ksm: KsmFile): XFileData {
  const nodes: XFrameNode[] = ksm.frames.map((f) => ({
    name: f.name,
    matrix: Array.from(f.matrix),
    mesh: null,
    children: [],
  }));

  const referenced = new Set<number>();
  ksm.frames.forEach((f, i) => {
    if (f.firstChild < 0) return;
    let c = f.firstChild;
    while (c >= 0 && c < nodes.length) {
      nodes[i].children.push(nodes[c]);
      referenced.add(c);
      c = ksm.frames[c].sibling;
    }
  });
  const roots = nodes.filter((_, i) => !referenced.has(i));

  const materials = new Map<string, XMaterial>();
  for (const mesh of ksm.meshes) {
    const node = nodes[mesh.frameIndex];
    if (node === undefined) continue;
    node.mesh = ksmMeshToX(mesh, ksm, materials, `ksm${mesh.frameIndex}`);
  }

  const animSets = new Map<string, XAnimation[]>();
  ksm.ac?.sets.forEach((s, i) => {
    const anims = kacSetToXAnimations(ksm, i);
    if (anims !== null && s.name !== null && s.name !== '') {
      animSets.set(s.name, anims);
    }
  });

  return { materials, frames: roots, animSets };
}

/** KSM 魔數檔統一入口（parseXFileBytes 分流用） */
export function parseKsmXFile(bytes: Uint8Array): XFileData {
  return ksmToXFileData(parseKsm(bytes));
}
