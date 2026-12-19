// xfileBin.ts — bzip 二進位 .X parser（phase ⑰）
//
// 結構證據（本機 recon，2026-12-18；以 port/public/data/xmesh/*.X 1,061 個
// `xof 0303bzip` 檔實地解碼取得，token 流 grammar 與 DirectX SDK 二進位 .X 一致）：
//   - 檔 = `xof 0303bzip0032`(16B) + u32 LE 總解壓長(含16) + members
//     member = u16 contentLen + u16 compLen + `CK` + raw-DEFLATE(compLen-2)
//     （dummy01: 16367 = 16+16351 exact）
//   - 多 member（輸出 >32KB 即切，content 逐段精確）：**後續 member 以「先前輸出末 32KB」
//     為 preset dictionary**（deflateSetDictionary 鏈）— 無 dict → `invalid distance too far
//     back`；實測 1,173 個 bzip 檔 1,172 可解。**已知損壞 1 檔**：
//     `A_AYR_STEAL_SOUL_SHADOW_E.X` member11@128226 framing 精確（cl/cp/CK 與後續 header
//     鏈全對）但流內 stored-block LEN/NLEN 損壞（非截斷：截斷報 unexpected end of file；
//     dict 各長度均同一錯）→ 原始數據損毀，載入走 xMeshFailed 既有失敗路徑。
//   - token：1=NAME(u32 len+ascii)、2=STRING(u32 len+bytes+`14 00` 尾)、
//     5=GUID(16B)、6=INT_LIST(u32 n+n×u32)、7=FLOAT_LIST(u32 n+n×f32)、
//     0x0a=開`{`、0x0b=閉`}`、0x1f=template 定義、0x14=STRING 尾/decl 成員尾。
//   - 物件 = `[NAME [NAME]] 0x0a items 0x0b`（template = 0x1f NAME 0a GUID decls 0b；
//     參照 = 0x0a NAME 0x0b，如 Animation 內 `{ Dummy01 }`）。
//   - template decl 專屬 token（僅出現在 0x1f 區）：0x28/0x29/0x2a/0x31 + NAME、
//     0x34 + u16 elemType + NAME、0x0e + NAME、0x0f、0x14 — skip 用。
//   - 內建物件語意（與文字格式同構）：
//     Mesh = INT[nV] + FLOAT[nV×3] + INT[nF,(n,idx×n)…] + 子物件 0b
//     MeshNormals/MeshTextureCoords = INT[count] + FLOAT + (faces INT) + 0b
//     MeshMaterialList = INT[nMat,nFaceMat,idx×nFaceMat] + 內聯 Material… + 0b
//     Material = FLOAT(11)=[diffuse4, power, specular3, emissive3] + TextureFilename{STRING}
//     AnimationKey = INT[type,nKeys,t0,nv0]+FLOAT(nv0) + (INT[t,nv]+FLOAT(nv))×(nKeys-1)
//     type4=矩陣鍵（16 floats；與文字 parser 同樣只掛 0/1/2，4 棄）
//   - 模板定義與實例可交錯出現（FVFData def @1723 於資料區中段）。
//
// 輸出與文字 parser（xfile.ts parseXFile）完全同構：XFileData。
import { inflateRaw } from 'pako';
import {
  parseXFile, xExpandNormals,
  type XFileData, type XMeshData, type XMaterial, type XFrameNode,
  type XAnimation, type XKeyTrack, type XSkinWeight,
} from './xfile.js';
import { KSM_MAGIC } from '../anim/ksm.js';
import { parseKsmXFile } from './ksmX.js';

// ---------------------------------------------------------------- 解壓
const BZIP_MAGIC = 'xof 0303bzip';
const BIN_MAGIC = 'xof 0303bin '; // 1 檔純二進位（DownEffect_ShockWave.X，無 bzip 外層）

function asciiAt(b: Uint8Array, off: number, n: number): string {
  let s = '';
  for (let i = 0; i < n; i++) s += String.fromCharCode(b[off + i]);
  return s;
}

/** bzip framing → 壓縮前的二進位 .X 內容流（不含 xof 頭；多 member 串接） */
export function decompressBzipX(bytes: Uint8Array): Uint8Array {
  if (bytes.length < 24 || asciiAt(bytes, 0, 12) !== BZIP_MAGIC) {
    throw new Error('xfile: not a bzip .X');
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const total = dv.getUint32(16, true); // 總解壓長（含 16B 頭）
  const chunks: Uint8Array[] = [];
  let pos = 20;
  let got = 0;
  // ⑰：後續 member 以「先前所有輸出的末32KB」為 preset dictionary（deflateSetDictionary 鏈）
  let win = new Uint8Array(0);
  while (pos + 6 <= bytes.length) {
    const cl = dv.getUint16(pos, true);
    const cp = dv.getUint16(pos + 2, true);
    if (cp < 2 || pos + 4 + cp > bytes.length || asciiAt(bytes, pos + 4, 2) !== 'CK') break;
    const stream = bytes.subarray(pos + 6, pos + 4 + cp);
    let out: Uint8Array;
    try {
      out = win.length > 0 ? inflateRaw(stream, { dictionary: win }) : inflateRaw(stream);
    } catch (e) {
      throw new Error(`xfile: bzip member inflate failed @${pos}: ${String(e)}`);
    }
    if (out.length !== cl) {
      throw new Error(`xfile: bzip member len ${out.length} != ${cl} @${pos}`);
    }
    chunks.push(out);
    got += cl;
    const merged = new Uint8Array(win.length + out.length);
    merged.set(win);
    merged.set(out, win.length);
    win = merged.length > 32768 ? merged.subarray(merged.length - 32768) : merged;
    pos += 4 + cp;
  }
  if (chunks.length === 0 || got !== total - 16) {
    throw new Error(`xfile: bzip framing incomplete got=${got} expect=${total - 16}`);
  }
  if (chunks.length === 1) return chunks[0];
  const out = new Uint8Array(got);
  let o = 0;
  for (const c of chunks) { out.set(c, o); o += c.length; }
  return out;
}

// ---------------------------------------------------------------- token reader
const T_NAME = 1;
const T_STR = 2;
const T_GUID = 5;
const T_IL = 6;
const T_FL = 7;
const T_OPEN = 0x0a;
const T_CLOSE = 0x0b;
const T_TPL = 0x1f;
const T_STR_END = 0x14; // STRING 尾隨（實測 CHUNG_Cannon… 後 `14 00`）

type Payload =
  | { k: 'str'; v: string }
  | { k: 'guid' }
  | { k: 'il'; v: number[] }
  | { k: 'fl'; v: number[] };
type Item = Payload | { k: 'obj'; o: BinObj } | { k: 'ref'; name: string };
interface BinObj {
  type: string | null;
  name: string | null;
  items: Item[];
}

class BinReader {
  pos = 0;
  private dv: DataView;
  constructor(private b: Uint8Array) {
    this.dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  }
  get end(): number { return this.b.length; }
  u16(): number {
    if (this.pos + 2 > this.b.length) throw new Error('xfile: bin EOF u16');
    const v = this.dv.getUint16(this.pos, true);
    this.pos += 2;
    return v;
  }
  u32(): number {
    if (this.pos + 4 > this.b.length) throw new Error('xfile: bin EOF u32');
    const v = this.dv.getUint32(this.pos, true);
    this.pos += 4;
    return v;
  }
  f32(): number {
    const v = this.dv.getFloat32(this.pos, true);
    this.pos += 4;
    return v;
  }
  peekU16(): number {
    if (this.pos + 2 > this.b.length) throw new Error('xfile: bin EOF peek');
    return this.dv.getUint16(this.pos, true);
  }
  nameBody(): string {
    const n = this.u32();
    if (n > 4096 || this.pos + n > this.b.length) throw new Error(`xfile: bin bad name len ${n}`);
    const s = asciiAt(this.b, this.pos, n);
    this.pos += n;
    return s;
  }
  intList(): number[] {
    const n = this.u32();
    if (this.pos + n * 4 > this.b.length) throw new Error('xfile: bin EOF intlist');
    const a = new Array<number>(n);
    for (let i = 0; i < n; i++) a[i] = this.dv.getUint32(this.pos + i * 4, true);
    this.pos += n * 4;
    return a;
  }
  floatList(): number[] {
    const n = this.u32();
    if (this.pos + n * 4 > this.b.length) throw new Error('xfile: bin EOF floatlist');
    const a = new Array<number>(n);
    for (let i = 0; i < n; i++) a[i] = this.dv.getFloat32(this.pos + i * 4, true);
    this.pos += n * 4;
    return a;
  }
}

/** template 定義 skip：`1f NAME 0a GUID decls 0b`（decl token 專屬，深度 0a/0b 對帳） */
function skipTemplate(r: BinReader): void {
  const t = r.u16();
  if (t !== T_NAME) throw new Error(`xfile: bin tpl expected NAME, tok=0x${t.toString(16)}`);
  r.nameBody();
  if (r.u16() !== T_OPEN) throw new Error('xfile: bin tpl expected OPEN');
  let depth = 1;
  while (depth > 0) {
    const tok = r.u16();
    if (tok === T_OPEN) { depth++; continue; }
    if (tok === T_CLOSE) { depth--; continue; }
    if (tok === T_NAME) { r.nameBody(); continue; }
    if (tok === T_GUID) { r.pos += 16; continue; }
    if (tok === T_STR) {
      r.nameBody(); // len+bytes（與 NAME 同構）
      if (r.u16() !== T_STR_END) throw new Error('xfile: bin tpl str end');
      continue;
    }
    if (tok === 0x28 || tok === 0x29 || tok === 0x2a || tok === 0x31) {
      if (r.u16() !== T_NAME) throw new Error('xfile: bin decl expected NAME');
      r.nameBody();
      continue;
    }
    if (tok === 0x0e) {
      // 維度組：NAME 引用（dummy01 `0e NAME 0f`）或字面（`0e 03 u32 0f`、`0e 12×3 0f`）
      for (;;) {
        const x = r.u16();
        if (x === 0x0f) break;
        if (x === T_NAME) { r.nameBody(); continue; }
        if (x === T_GUID) { r.pos += 16; continue; } // optional member `[Type <guid>]`
        if (x === 0x03) { r.u32(); continue; }
        if (x === 0x12) continue;
        throw new Error(`xfile: bin dim tok 0x${x.toString(16)} @${r.pos - 2}`);
      }
      continue;
    }
    if (tok === 0x34) {
      // elem = 原始型別 token（0x29 等）+ NAME，或 user-type 直接 NAME（`34 01 NAME`）
      let x = r.u16();
      if (x !== T_NAME) x = r.u16();
      if (x !== T_NAME) throw new Error(`xfile: bin arr decl expected NAME, got 0x${x.toString(16)} @${r.pos - 2}`);
      r.nameBody();
      continue;
    }
    if (tok === T_STR_END || tok === 0x0f) continue;
    throw new Error(`xfile: bin tpl unknown tok 0x${tok.toString(16)} @${r.pos - 2}`);
  }
}

function readPayload(r: BinReader, tok: number): Payload {
  r.u16(); // 消耗 token 本體（parseItems 僅 peek）
  if (tok === T_GUID) { r.pos += 16; return { k: 'guid' }; }
  if (tok === T_STR) {
    const s = r.nameBody();
    if (r.u16() !== T_STR_END) throw new Error(`xfile: bin str missing 0x14 @${r.pos - 2}`);
    return { k: 'str', v: s };
  }
  if (tok === T_IL) return { k: 'il', v: r.intList() };
  if (tok === T_FL) return { k: 'fl', v: r.floatList() };
  throw new Error(`xfile: bin unknown tok 0x${tok.toString(16)} @${r.pos - 2}`);
}

/** 物件體（呼叫時 NAME 已讀為 type；或 OPEN 直入） */
function parseObjTail(r: BinReader, type: string | null): BinObj {
  let name: string | null = null;
  if (r.peekU16() === T_NAME) {
    r.u16();
    name = r.nameBody();
  }
  const t = r.peekU16();
  if (t === T_CLOSE) { r.u16(); return { type, name, items: [] }; }
  if (t !== T_OPEN) {
    throw new Error(`xfile: bin obj expected OPEN, tok=0x${t.toString(16)} @${r.pos}`);
  }
  r.u16();
  return { type, name, items: parseItems(r) };
}

function parseItems(r: BinReader): Item[] {
  const items: Item[] = [];
  for (;;) {
    if (r.pos >= r.end) throw new Error(`xfile: bin EOF in items @${r.pos}/${r.end}`);
    const tok = r.peekU16();
    if (tok === T_CLOSE) { r.u16(); return items; }
    if (tok === T_NAME) {
      r.u16();
      const nm = r.nameBody();
      const t2 = r.peekU16();
      if (t2 === T_NAME || t2 === T_OPEN) {
        // 物件（type=nm）— 以 nm 為 type 走 tail
        items.push({ k: 'obj', o: parseObjTail(r, nm) });
      } else {
        // bare ref（`{ Dummy01 }`：NAME 後即 `0b`）或 member 標籤 → 不吞 close
        items.push({ k: 'ref', name: nm });
      }
      continue;
    }
    if (tok === T_OPEN) { items.push({ k: 'obj', o: parseObj(r) }); continue; }
    if (tok === T_TPL) { skipTemplate(r); continue; }
    items.push(readPayload(r, tok));
  }
}

function parseObj(r: BinReader): BinObj {
  const tok = r.u16();
  if (tok === T_TPL) { skipTemplate(r); return { type: null, name: null, items: [] }; }
  if (tok === T_OPEN) {
    // 匿名物件（參照 `0a NAME 0b` 等）— items 直入，NAME+CLOSE = bare ref
    return { type: null, name: null, items: parseItems(r) };
  }
  if (tok === T_NAME) {
    const type = r.nameBody();
    return parseObjTail(r, type);
  }
  throw new Error(`xfile: bin top unexpected tok 0x${tok.toString(16)} @${r.pos - 2}`);
}

// ---------------------------------------------------------------- 組裝 XFileData
function firstOf<T extends Item['k']>(items: Item[], k: T): Extract<Item, { k: T }> | undefined {
  for (const it of items) if (it.k === k) return it as Extract<Item, { k: T }>;
  return undefined;
}

function buildMesh(o: BinObj, materials: Map<string, XMaterial>): XMeshData {
  let nV = 0;
  let positions: number[] = [];
  let faces: number[][] = [];
  let gotN = false;
  let gotP = false;
  let uvs: number[] | null = null;
  let rawNormals: { vecs: number[]; nN: number; nFaces: number[][] } | null = null;
  const materialRefs: string[] = [];
  let faceMats: number[] = [];
  const skins: XSkinWeight[] = [];
  let matSeq = 0;

  const applyMaterial = (mo: BinObj): void => {
    const key = mo.name ?? `?binmat${matSeq++}`;
    materials.set(key, buildMaterial(mo));
    materialRefs.push(key);
  };

  for (const it of o.items) {
    if (it.k === 'il') {
      if (!gotN) { nV = it.v[0] ?? 0; gotN = true; }
      else if (faces.length === 0) faces = parseFaceList(it.v);
      continue;
    }
    if (it.k === 'fl') {
      if (!gotP) { positions = it.v; gotP = true; }
      continue;
    }
    if (it.k !== 'obj') continue;
    const c = it.o;
    if (c.type === 'MeshNormals') {
      const il = firstOf(c.items, 'il');
      const fl = firstOf(c.items, 'fl');
      const il2 = c.items.filter((x): x is Extract<Item, { k: 'il' }> => x.k === 'il')[1];
      if (il && fl) rawNormals = { vecs: fl.v, nN: il.v[0] ?? 0, nFaces: il2 ? parseFaceList(il2.v) : [] };
    } else if (c.type === 'MeshTextureCoords') {
      const il = firstOf(c.items, 'il');
      const fl = firstOf(c.items, 'fl');
      if (il && fl) uvs = fl.v.slice(0, (il.v[0] ?? 0) * 2);
    } else if (c.type === 'MeshMaterialList') {
      const il = firstOf(c.items, 'il');
      if (il) {
        const nFaceMat = il.v[1] ?? 0;
        faceMats = il.v.slice(2, 2 + nFaceMat);
      }
      for (const sub of c.items) {
        if (sub.k === 'obj' && sub.o.type === 'Material') applyMaterial(sub.o);
        else if (sub.k === 'ref') materialRefs.push(sub.name);
      }
    } else if (c.type === 'SkinWeights') {
      // D 類 XSkinMesh：實例 = STR(bone) + IL[nW, idx×nW] + FL(weights+matrix
      // 合併 nW+16 或分開) —— AV_Dying_End.X 實測單 FL n=196+16
      const bone = firstOf(c.items, 'str')?.v ?? '';
      const il = c.items.find(
        (x): x is Extract<Item, { k: 'il' }> => x.k === 'il',
      );
      const fls = c.items.filter(
        (x): x is Extract<Item, { k: 'fl' }> => x.k === 'fl',
      );
      if (bone !== '' && il && fls.length > 0 && il.v.length >= 1) {
        const nW = il.v[0];
        const vertexIndices = il.v.slice(1, 1 + nW);
        const f0 = fls[0].v;
        const weights = f0.slice(0, nW);
        const offset = f0.length >= nW + 16
          ? f0.slice(nW, nW + 16)
          : (fls[1]?.v.slice(0, 16) ?? []);
        if (vertexIndices.length === nW && weights.length === nW
          && offset.length === 16) {
          skins.push({ bone, vertexIndices, weights, offset });
        }
      }
    }
    // VertexDuplicationIndices / FVFData → 渲染不用下略
  }

  let normals: number[] | null = null;
  if (rawNormals) {
    normals = xExpandNormals(rawNormals.vecs, rawNormals.nN, faces, rawNormals.nFaces, nV);
  }
  if (faceMats.length === 0) faceMats = faces.map(() => 0);
  return { positions, faces, uvs, normals, materialRefs, faceMats, skins };
}

/** INT_LIST 面資料 = [nF, (n, idx×n)…] → number[][]（首項=每面頂點數，同文字 parser） */
function parseFaceList(v: number[]): number[][] {
  const faces: number[][] = [];
  let i = 0;
  const nF = v[i++] ?? 0;
  for (let f = 0; f < nF && i < v.length; f++) {
    const n = v[i++];
    const idx: number[] = [n];
    for (let k = 0; k < n && i < v.length; k++) idx.push(v[i++]);
    faces.push(idx);
  }
  return faces;
}

function buildMaterial(o: BinObj): XMaterial {
  const fl = firstOf(o.items, 'fl');
  const a = fl?.v ?? [];
  let texture: string | null = null;
  for (const it of o.items) {
    if (it.k !== 'obj' || it.o.type !== 'TextureFilename') continue;
    const s = firstOf(it.o.items, 'str');
    if (s) texture = s.v;
  }
  return {
    diffuse: [a[0] ?? 1, a[1] ?? 1, a[2] ?? 1, a[3] ?? 1],
    power: a[4] ?? 0,
    specular: [a[5] ?? 0, a[6] ?? 0, a[7] ?? 0],
    emissive: [a[8] ?? 0, a[9] ?? 0, a[10] ?? 0],
    texture,
  };
}

function buildFrame(o: BinObj, materials: Map<string, XMaterial>): XFrameNode {
  const node: XFrameNode = { name: o.name, matrix: null, mesh: null, children: [] };
  for (const it of o.items) {
    if (it.k !== 'obj') continue;
    const c = it.o;
    if (c.type === 'Frame') node.children.push(buildFrame(c, materials));
    else if (c.type === 'FrameTransformMatrix') {
      const fl = firstOf(c.items, 'fl');
      if (fl) node.matrix = fl.v.slice(0, 16);
    } else if (c.type === 'Mesh') node.mesh = buildMesh(c, materials);
    // FrameRenderMode 等 → 略
  }
  return node;
}

/** AnimationKey → {type, track}（type0 (w,x,y,z)→(x,y,z,w)，同文字 parser） */
function readKeyTrack(o: BinObj): { type: number; track: XKeyTrack } | null {
  const ils = o.items.filter((x): x is Extract<Item, { k: 'il' }> => x.k === 'il');
  const fls = o.items.filter((x): x is Extract<Item, { k: 'fl' }> => x.k === 'fl');
  const h = ils[0]?.v;
  if (!h || h.length < 4 || fls.length === 0) return null;
  const type = h[0];
  const nKeys = h[1];
  const times: number[] = [h[2]];
  const nVals = h[3];
  const values: number[] = fls[0].v.slice(0, nVals);
  for (let k = 1; k < nKeys; k++) {
    const rec = ils[k]?.v;
    const fl = fls[k];
    if (!rec || rec.length < 2 || !fl) break;
    times.push(rec[0]);
    const nv = rec[1];
    for (let v = 0; v < nv && v < fl.v.length; v++) values.push(fl.v[v]);
  }
  if (type === 0) {
    for (let k = 0; k + 3 < values.length; k += 4) {
      const w = values[k];
      values[k] = values[k + 1];
      values[k + 1] = values[k + 2];
      values[k + 2] = values[k + 3];
      values[k + 3] = w;
    }
  }
  return { type, track: { times, values, nVals } };
}

function buildAnimation(o: BinObj): XAnimation | null {
  let frame = '';
  const pending: { type: number; track: XKeyTrack }[] = [];
  const visit = (items: Item[]): void => {
    for (const it of items) {
      if (it.k === 'ref') { frame = it.name; continue; }
      if (it.k !== 'obj') continue;
      const c = it.o;
      if (c.type === null) {
        // 匿名參照容器 `0a NAME 0b`
        visit(c.items);
      } else if (c.type === 'AnimationKey') {
        const kt = readKeyTrack(c);
        if (kt) pending.push(kt);
      }
    }
  };
  visit(o.items);
  if (!frame) return null;
  const anim: XAnimation = { frame };
  for (const p of pending) {
    if (p.type === 0) anim.rot = p.track;
    else if (p.type === 1) anim.scale = p.track;
    else if (p.type === 2) anim.pos = p.track;
    // type4（矩陣鍵）→ 棄（同文字 parser）
  }
  return anim;
}

/** 二進位流 → XFileData（與 parseXFile 輸出同構） */
export function parseBinaryX(stream: Uint8Array): XFileData {
  const r = new BinReader(stream);
  const materials = new Map<string, XMaterial>();
  const frames: XFrameNode[] = [];
  const animSets = new Map<string, XAnimation[]>();
  let matSeq = 0;

  const dispatch = (o: BinObj): void => {
    if (o.type === 'Frame' && o.name !== null) { frames.push(buildFrame(o, materials)); return; }
    if (o.type === 'Material') {
      const key = o.name ?? `?binmat${matSeq++}`;
      materials.set(key, buildMaterial(o));
      return;
    }
    if (o.type === 'AnimationSet') {
      const anims: XAnimation[] = [];
      for (const it of o.items) {
        if (it.k === 'obj' && it.o.type === 'Animation') {
          const a = buildAnimation(it.o);
          if (a) anims.push(a);
        }
      }
      if (anims.length > 0) animSets.set(o.name ?? `set${animSets.size}`, anims);
      return;
    }
    // 未知頂層（包裝容器）→ 遞迴找 Frame/AnimationSet
    for (const it of o.items) if (it.k === 'obj') dispatch(it.o);
  };

  while (r.pos < r.end) dispatch(parseObj(r));
  return { materials, frames, animSets };
}

// ---------------------------------------------------------------- 入口 sniff
/** 任意 .X bytes → XFileData：bzip → 解壓+二進位 parser；純 bin → 直 parse；
 * 其餘（xof 0303txt）→ 文字 parser（ASCII ⊂ utf8） */
export function parseXFileBytes(bytes: Uint8Array): XFileData {
  if (bytes.length >= 12 && asciiAt(bytes, 0, 12) === BZIP_MAGIC) {
    const data = decompressBzipX(bytes);
    // bzip 外層內也可能直接是 KSM（防御性；實測 82 檔皆 raw 'KSM '）
    if (data.length >= 4 && asciiAt(data, 0, 4) === KSM_MAGIC) {
      return parseKsmXFile(data);
    }
    return parseBinaryX(data);
  }
  // D 類 Part B：KSM 魔數檔（82 檔）→ 橋接 XFileData（蒙皮+KAC 動畫）
  if (bytes.length >= 4 && asciiAt(bytes, 0, 4) === KSM_MAGIC) {
    return parseKsmXFile(bytes);
  }
  if (bytes.length >= 16 && asciiAt(bytes, 0, 12) === BIN_MAGIC) {
    return parseBinaryX(bytes.subarray(16));
  }
  // 非 xof 頭 → 明確失敗走 xMeshFailed HUD，勿餵 lexX 造成「靜默空資產」
  if (bytes.length < 4 || asciiAt(bytes, 0, 4) !== 'xof ') {
    throw new Error('xfile: unknown header');
  }
  // 文字檔（xof 0303txt …）為純 ASCII → utf8 解碼等價 latin1
  let s = '';
  for (let i = 0; i < bytes.length; i += 8192) {
    s += String.fromCharCode(...bytes.subarray(i, i + 8192));
  }
  return parseXFile(s);
}
