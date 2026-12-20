// ===========================================================================
// xfile — DirectX 文字 .X（xof 0303txt）解析：Frame 層級 + Mesh + AnimationSet
// （⑭ XMesh mesh 渲染接線；KOG 特效 .X = docs/assets/04 §xof census）
//
// 對應原始碼／真檔證據：
//   data002.kom Effect_ElSword_FlameGagerLand.X（32,101 B，xof 0303txt 0032）
//   - template KOG 擴展：XSkinMeshHeader / VertexDuplicationIndices /
//     SkinWeights / FVFData / EffectInstance(+ParamFloats/String/DWord)
//     —— D 類 XSkinMesh 蒙皮：**SkinWeights 已落值**（bone/indices/weights/
//     offset；真檔 1,051 檔有實例、全 bzip 二進位 → xfileBin.ts；text 分支
//     同格式補解析）；其餘仍跳過（VertexDuplicationIndices/FVFData 渲染不用、
//     EffectInstance 真檔 0 實例）
//   - Material PDX12_-_Default { rgba;; power; spec;; emissive;;
//     TextureFilename { "FlameGager.tga" } }（D3DX Material 內聯格式）
//   - Frame BoxNN { FrameTransformMatrix(16 floats)；Frame { FTM;
//     Mesh { nV; xyz…; nF; n;idx…; MeshNormals/MeshMaterialList/
//     MeshTextureCoords } } }（外框=動畫目標、匿名內框持 Mesh）
//   - FlameGagerLand { Animation Anim-BoxNN { { BoxNN } AnimationKey×3 } }
//     KeyType 0=旋轉四元數、1=縮放、2=平移（D3DX decomposed 三軌）
//     時間= D3DX ticks（4800/s：檔內 key 距 160 = 1/30s）
//   - 四元數首鍵 (-1,0,0,0) ≡ bind 旋轉恆等 → 順序 **(w,x,y,z)**
//     （與 bind FTM 對拍驗證：首鍵 TRS ≡ bind 矩陣，見測試）
//   - FrameTransformMatrix 為 D3DX row-major（平移於 idx12-14）；
//     **原樣上傳即為 WGSL column-major 同義**（row-vector M 與
//     column-vector Mᵀ 的儲存一致 → 平移/旋轉映射皆同，測試對拍）
//
// 移植範圍：tokenizer + 結構解析（含 MeshNormals 面連通展開、D3DX Material
// 全欄位 diffuse/power/specular/emissive）+ 動畫軌求值 + TRS/矩陣工具 +⑯
// X_MESH_WGSL（半 Lambert + Blinn-Phong + emissive，法線 null → fullbright）
// （可測）。渲染接線 main.ts；EffectInstance 真檔 1,264 檔 0 使用（模板僅定義）
// → 材質參數全來自 Material 區塊。⑰ bzip 二進位 .X（1,173 檔）由 xfileBin.ts
// （parseXFileBytes 統一入口：decompressBzipX 字典鏈 + parseBinaryX token walker）
// 解析，輸出與本 parser 同構 XFileData。留待：per-face 多材質子集繪製、
// KSM 魔數檔（82 檔路由）、BillBoard。
// ===========================================================================

// ---------------------------------------------------------------- tokenizer
type XTok =
  | { t: 'num'; v: number }
  | { t: 'str'; v: string }
  | { t: 'id'; v: string }
  | { t: '{' } | { t: '}' } | { t: ';' } | { t: ',' };

function* lexX(text: string): Generator<XTok> {
  let i = 0;
  const n = text.length;
  while (i < n) {
    const c = text[i];
    if (c === ' ' || c === '\t' || c === '\r' || c === '\n') { i++; continue; }
    if (c === '{') { yield { t: '{' }; i++; continue; }
    if (c === '}') { yield { t: '}' }; i++; continue; }
    if (c === ';') { yield { t: ';' }; i++; continue; }
    if (c === ',') { yield { t: ',' }; i++; continue; }
    if (c === '"') {
      let j = i + 1;
      let s = '';
      while (j < n && text[j] !== '"') { s += text[j]; j++; }
      yield { t: 'str', v: s };
      i = j + 1;
      continue;
    }
    if ((c >= '0' && c <= '9') || (c === '-' && text[i + 1] >= '0' && text[i + 1] <= '9')
      || (c === '.' && text[i + 1] >= '0' && text[i + 1] <= '9')) {
      let j = i + 1;
      while (j < n && ((text[j] >= '0' && text[j] <= '9') || text[j] === '.'
        || text[j] === 'e' || text[j] === 'E'
        || ((text[j] === '+' || text[j] === '-') && (text[j - 1] === 'e' || text[j - 1] === 'E')))) j++;
      yield { t: 'num', v: parseFloat(text.slice(i, j)) };
      i = j;
      continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      // 識別字含 '-'（PDX12_-_Default、Anim-Box01）
      let j = i;
      while (j < n && /[A-Za-z0-9_-]/.test(text[j])) j++;
      yield { t: 'id', v: text.slice(i, j) };
      i = j;
      continue;
    }
    i++; // 其他（<GUID>、括號等）略過
  }
}

// ---------------------------------------------------------------- 資料型別
export interface XMeshData {
  /** 頂點 xyz（nV×3） */
  positions: number[];
  /** 面（每面 n+1 索引陣列，首項=頂點數；demo 全三角） */
  faces: number[][];
  /** UV（nV×2；缺 MeshTextureCoords → null） */
  uvs: number[] | null;
  /** 頂點法線 xyz（nV×3；缺 MeshNormals 或數量不合 → null） */
  normals: number[] | null;
  /** MeshMaterialList 參照名（demo 單材質） */
  materialRefs: string[];
  /** per-face 材質索引（長度=面數；缺省全0） */
  faceMats: number[];
  /** D 類 XSkinMesh：SkinWeights 實例（缺 → [] 剛體路徑；1,051 真檔有） */
  skins: XSkinWeight[];
}

/** SkinWeights 模板實例（transformNodeName + nWeights + indices + weights
 *  + matrixOffset；KTDXLIB/KTDXDeviceXSkinMesh.cpp LoadD3DXSkinnedMesh :1231
 *  → D3DXLoadMeshHierarchyFromXInMemory :1247 → D3DXSkinInfo） */
export interface XSkinWeight {
  /** 骨 frame 名（= Frame 樹節點名） */
  bone: string;
  /** 受影響頂點索引（長度 = weights） */
  vertexIndices: number[];
  /** 權重（和≈1；可 >4 進制/頂點） */
  weights: number[];
  /** matrixOffset（D3DX row-major 16 = mesh→bone 綁定逆，同 FTM 儲存約定） */
  offset: number[];
}

/** D3DX Material（`rgba;; power;; specular;; emissive;;` + 可選 TextureFilename）；
 *  EffectInstance 模板在 1,264 真檔中 0 使用 → 材質參數全來自此區塊 */
export interface XMaterial {
  /** diffuse rgba */
  diffuse: [number, number, number, number];
  /** specular power（D3D Power） */
  power: number;
  specular: [number, number, number];
  emissive: [number, number, number];
  texture: string | null;
}

export interface XFrameNode {
  name: string | null;
  /** FrameTransformMatrix 16 floats（D3DX row-major 原樣；WGSL 直用） */
  matrix: number[] | null;
  mesh: XMeshData | null;
  children: XFrameNode[];
}

/** 單軌動畫鍵（times= ticks；values= nVals×key 平坦） */
export interface XKeyTrack {
  times: number[];
  values: number[];
  nVals: number;
}

export interface XAnimation {
  /** Animation 對應的 Frame 名（{ Box01 } 參照） */
  frame: string;
  /** KeyType 0：四元數 — **已重排為 (x,y,z,w)**（檔內 (w,x,y,z)，見檔頭） */
  rot?: XKeyTrack;
  /** KeyType 1：縮放 */
  scale?: XKeyTrack;
  /** KeyType 2：平移 */
  pos?: XKeyTrack;
}

export interface XFileData {
  materials: Map<string, XMaterial>;
  frames: XFrameNode[];
  /** AnimationSet 名 → 各 Frame 軌 */
  animSets: Map<string, XAnimation[]>;
}

/** D3DX ticks/秒（檔內 key 距 160 = 1/30s 證；cpp m_fAniTime 秒 ×此值） */
export const X_TICKS_PER_SECOND = 4800;

/** MeshNormals → 每頂點法線（text/binary parser 共用）：
 * 面連通表與 Mesh faces 平行 → 逐角 normalIdx→vertexIdx 展開；
 * nN===nV → 直取；否則 null（真檔 12 法線/14 頂點案例） */
export function xExpandNormals(
  vecs: number[], nN: number, faces: number[][], nFaces: number[][], nV: number,
): number[] | null {
  if (nFaces.length === faces.length) {
    const per = new Array<number>(nV * 3).fill(0);
    for (let f = 0; f < nFaces.length; f++) {
      const mf = faces[f];
      const nf = nFaces[f];
      for (let k = 1; k < mf.length && k < nf.length; k++) {
        const vi = mf[k];
        const ni = nf[k];
        per[vi * 3] = vecs[ni * 3];
        per[vi * 3 + 1] = vecs[ni * 3 + 1];
        per[vi * 3 + 2] = vecs[ni * 3 + 2];
      }
    }
    return per;
  }
  if (nN === nV) return vecs;
  return null;
}

// ---------------------------------------------------------------- 解析
export function parseXFile(text: string): XFileData {
  const toks = [...lexX(text)];
  let i = 0;
  const peek = (): XTok | undefined => toks[i];
  const next = (): XTok => {
    const t = toks[i];
    if (!t) throw new Error('xfile: unexpected EOF');
    i++;
    return t;
  };
  const eat = (t: XTok['t']): void => {
    const g = next();
    if (g.t !== t) throw new Error(`xfile: expected ${t}, got ${g.t}`);
  };
  const skipBlock = (): void => {
    // 呼叫時下一 token 為 '{'
    eat('{');
    let d = 1;
    while (d > 0) {
      const t = next();
      if (t.t === '{') d++;
      else if (t.t === '}') d--;
    }
  };
  /** 分隔符 run（; 或 ,） */
  const seps = (): void => {
    while (peek() && (peek()!.t === ';' || peek()!.t === ',')) next();
  };
  const readNum = (): number => {
    const t = next();
    if (t.t !== 'num') throw new Error(`xfile: expected number, got ${t.t}`);
    return t.v;
  };
  const readInt = (): number => Math.round(readNum());

  const materials = new Map<string, XMaterial>();
  const frames: XFrameNode[] = [];
  const animSets = new Map<string, XAnimation[]>();

  const parseMesh = (): XMeshData => {
    eat('{');
    seps();
    const nV = readInt();
    seps();
    const positions: number[] = [];
    for (let v = 0; v < nV; v++) {
      // 真檔格式 `x;y;z;,`（分量 ';'、列尾 ','）
      for (let c = 0; c < 3; c++) { positions.push(readNum()); seps(); }
    }
    const nF = readInt();
    seps();
    const faces: number[][] = [];
    for (let f = 0; f < nF; f++) {
      const n = readInt();
      seps(); // `3;` 後進索引
      const idx: number[] = [n];
      for (let k = 0; k < n; k++) { idx.push(readInt()); seps(); }
      faces.push(idx);
    }
    let uvs: number[] | null = null;
    let normals: number[] | null = null;
    const materialRefs: string[] = [];
    let faceMats: number[] = [];
    const skins: XSkinWeight[] = [];
    // 子區塊
    while (peek() && peek()!.t !== '}') {
      const t = next();
      if (t.t !== 'id') { continue; }
      if (t.v === 'MeshNormals') {
        // { nNormals; vecs ;; nFaces; faces } — 面連通表與 Mesh faces 平行，
        // 逐角把 normalIdx → vertexIdx 展開成每頂點法線（真檔 12 法線/14 頂點）
        eat('{');
        seps();
        const nN = readInt();
        seps();
        const vecs: number[] = [];
        for (let k = 0; k < nN; k++) {
          for (let c = 0; c < 3; c++) { vecs.push(readNum()); seps(); }
        }
        const nNF = readInt();
        seps();
        const nFaces: number[][] = [];
        for (let f = 0; f < nNF; f++) {
          const n = readInt();
          seps();
          const idx: number[] = [n];
          for (let k = 0; k < n; k++) { idx.push(readInt()); seps(); }
          nFaces.push(idx);
        }
        if (nNF === faces.length || nN === nV) {
          normals = xExpandNormals(vecs, nN, faces, nFaces, nV);
        } else {
          normals = null;
        }
        eat('}');
      } else if (t.v === 'MeshTextureCoords') {
        eat('{');
        seps();
        const n = readInt();
        seps();
        uvs = [];
        for (let k = 0; k < n; k++) {
          const u = readNum(); seps(); // `u;v;,`
          const v = readNum(); seps();
          uvs.push(u, v);
        }
        eat('}');
      } else if (t.v === 'MeshMaterialList') {
        eat('{');
        seps();
        const nMat = readInt();
        seps();
        const nFaceMat = readInt();
        seps();
        faceMats = [];
        for (let k = 0; k < nFaceMat; k++) { faceMats.push(readInt()); seps(); }
        // { RefName } 參照（可能多個）
        while (peek() && peek()!.t !== '}') {
          const r = next();
          if (r.t === '{') {
            const nameTok = next();
            if (nameTok.t === 'id' || nameTok.t === 'str') materialRefs.push(nameTok.v);
            // 收到配對 '}'
            while (peek() && peek()!.t !== '}') next();
            if (peek()?.t === '}') next();
          }
        }
        if (peek()?.t === '}') next();
        void nMat;
      } else if (t.v === 'SkinWeights') {
        // D 類：`SkinWeights { "bone"; n; idx…; w…; m0..m15; }`
        // （MS .X 模板；真檔 0 text 實例 —— 全 bzip 二進位走 xfileBin，
        //   此分支補齊文法對稱）
        eat('{');
        seps();
        const bt = next();
        if (bt.t !== 'str' && bt.t !== 'id') {
          throw new Error(`xfile: SkinWeights bone name, got ${bt.t}`);
        }
        const bone = bt.v;
        seps();
        const nW = readInt();
        seps();
        const vertexIndices: number[] = [];
        for (let k = 0; k < nW; k++) { vertexIndices.push(readInt()); seps(); }
        const weights: number[] = [];
        for (let k = 0; k < nW; k++) { weights.push(readNum()); seps(); }
        const offset: number[] = [];
        for (let k = 0; k < 16; k++) { offset.push(readNum()); seps(); }
        eat('}');
        skins.push({ bone, vertexIndices, weights, offset });
      } else {
        // MeshVertexColors / VertexDuplicationIndices / 未知 → 平衡跳過
        if (peek()?.t === '{') skipBlock();
      }
    }
    eat('}');
    if (faceMats.length === 0) faceMats = faces.map(() => 0);
    return { positions, faces, uvs, normals, materialRefs, faceMats, skins };
  };

  const parseFrame = (name: string | null): XFrameNode => {
    const node: XFrameNode = { name, matrix: null, mesh: null, children: [] };
    eat('{');
    while (peek() && peek()!.t !== '}') {
      const t = next();
      if (t.t !== 'id') continue;
      if (t.v === 'FrameTransformMatrix') {
        eat('{');
        const m: number[] = [];
        for (let k = 0; k < 16; k++) { m.push(readNum()); seps(); }
        eat('}');
        node.matrix = m;
      } else if (t.v === 'Frame') {
        // Frame [name] { … }
        let childName: string | null = null;
        if (peek() && peek()!.t === 'id') childName = (next() as { v: string }).v;
        node.children.push(parseFrame(childName));
      } else if (t.v === 'Mesh') {
        node.mesh = parseMesh();
      } else if (peek()?.t === '{') {
        skipBlock(); // FrameRenderMode 等
      }
    }
    eat('}');
    return node;
  };

  const readKeyTrack = (): { type: number; track: XKeyTrack } => {
    eat('{');
    seps();
    const type = readInt();
    seps();
    const nKeys = readInt();
    seps();
    const times: number[] = [];
    const values: number[] = [];
    let nVals = 0;
    for (let k = 0; k < nKeys; k++) {
      const time = readInt();
      seps();
      const nv = readInt();
      seps();
      if (k === 0) nVals = nv;
      times.push(time);
      for (let v = 0; v < nv; v++) { values.push(readNum()); seps(); }
    }
    eat('}');
    // KeyType 0 (w,x,y,z) → 重排 (x,y,z,w)（檔頭證據）
    if (type === 0) {
      for (let k = 0; k < values.length; k += 4) {
        const w = values[k];
        values[k] = values[k + 1];
        values[k + 1] = values[k + 2];
        values[k + 2] = values[k + 3];
        values[k + 3] = w;
      }
    }
    return { type, track: { times, values, nVals } };
  };

  const parseAnimation = (): XAnimation | null => {
    // Animation <name> { { FrameRef } AnimationKey… }
    if (peek() && peek()!.t === 'id') next(); // Anim-Box01
    eat('{');
    let frame = '';
    while (peek() && peek()!.t !== '}') {
      const t = next();
      if (t.t === '{') {
        // { FrameRef }
        const ref = next();
        if (ref.t === 'id' || ref.t === 'str') frame = ref.v;
        while (peek() && peek()!.t !== '}') next();
        if (peek()?.t === '}') next();
      } else if (t.t === 'id' && t.v === 'AnimationKey') {
        // handled below via lookahead — see next branch
        const { type, track } = readKeyTrack();
        // 延後掛上：先存 pending（parseAnimation 末尾組裝）
        pending.push({ type, track });
      }
    }
    eat('}');
    if (!frame) return null;
    const anim: XAnimation = { frame };
    for (const p of pending) {
      if (p.type === 0) anim.rot = p.track;
      else if (p.type === 1) anim.scale = p.track;
      else if (p.type === 2) anim.pos = p.track;
    }
    return anim;
  };
  let pending: { type: number; track: XKeyTrack }[] = [];

  // 頂層掃描
  while (peek()) {
    const t = next();
    if (t.t !== 'id') continue;
    if (t.v === 'template') {
      // template Name { … } — 平衡跳
      if (peek() && peek()!.t === 'id') next();
      if (peek()?.t === '{') skipBlock();
    } else if (t.v === 'Material') {
      const nameTok = next();
      const name = nameTok.t === 'id' || nameTok.t === 'str' ? nameTok.v : '?';
      eat('{');
      // D3DX Material 內聯：r,g,b,a;; power;; r,g,b;; r,g,b;; [TextureFilename{…}]
      const nums: number[] = [];
      let texture: string | null = null;
      while (peek() && peek()!.t !== '}') {
        const b = next();
        if (b.t === 'num') { nums.push(b.v); seps(); }
        else if (b.t === 'id' && b.v === 'TextureFilename') {
          eat('{');
          const sTok = next();
          if (sTok.t === 'str') texture = sTok.v;
          while (peek() && peek()!.t !== '}') next();
          if (peek()?.t === '}') next();
        } else if (b.t === '{') {
          skipBlock();
        }
        // ';' ',' 自然略過
      }
      eat('}');
      materials.set(name, {
        diffuse: [nums[0] ?? 1, nums[1] ?? 1, nums[2] ?? 1, nums[3] ?? 1],
        power: nums[4] ?? 0,
        specular: [nums[5] ?? 0, nums[6] ?? 0, nums[7] ?? 0],
        emissive: [nums[8] ?? 0, nums[9] ?? 0, nums[10] ?? 0],
        texture,
      });
    } else if (t.v === 'Frame') {
      let name: string | null = null;
      if (peek() && peek()!.t === 'id') name = (next() as { v: string }).v;
      frames.push(parseFrame(name));
    } else if (peek()?.t === '{') {
      // 裸名區塊：AnimationSet（含 Animation）→ 試解析；否則跳過
      const save = i;
      try {
        pending = [];
        const anims: XAnimation[] = [];
        eat('{');
        while (peek() && peek()!.t !== '}') {
          const a = next();
          if (a.t === 'id' && a.v === 'Animation') {
            const anim = parseAnimation();
            if (anim) anims.push(anim);
          } else if (peek()?.t === '{') {
            skipBlock();
          }
        }
        eat('}');
        if (anims.length > 0) animSets.set(t.v, anims);
      } catch {
        i = save; // 非 AnimationSet → 還原並跳一個區塊
        skipBlock();
      }
    }
  }

  return { materials, frames, animSets };
}

// ---------------------------------------------------------------- 動畫求值
/** 線性求值單軌（tick 前/後夾到端點；D3DX linear） */
export function evalTrack(track: XKeyTrack, tick: number): number[] {
  const { times, values, nVals } = track;
  if (times.length === 0) return [];
  if (tick <= times[0]) return values.slice(0, nVals);
  const last = times.length - 1;
  if (tick >= times[last]) return values.slice(last * nVals, (last + 1) * nVals);
  let k = 0;
  while (k + 1 < last && times[k + 1] <= tick) k++;
  const t0 = times[k];
  const t1 = times[k + 1];
  const f = t1 === t0 ? 0 : (tick - t0) / (t1 - t0);
  const out: number[] = [];
  for (let c = 0; c < nVals; c++) {
    const a = values[k * nVals + c];
    const b = values[(k + 1) * nVals + c];
    out.push(a + (b - a) * f);
  }
  return out;
}

// ---------------------------------------------------------------- 矩陣工具
export type Mat4 = Float32Array; // column-major（WGSL mat4x4 直用）

/** column-major a×b（v' = a·(b·v)：b 先作用） */
export function mat4Mul(a: Mat4, b: Mat4): Mat4 {
  const o = new Float32Array(16);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      let s = 0;
      for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k];
      o[c * 4 + r] = s;
    }
  }
  return o;
}

export const mat4Identity = (): Mat4 => new Float32Array([
  1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1,
]);

/** D3DX 16 floats（row-major 原樣）→ Mat4（同儲存，見檔頭對拍） */
export function mat4FromRaw(m: readonly number[]): Mat4 {
  return Float32Array.from(m);
}

/** T·R·S（column-vector；quat (x,y,z,w)，gl-matrix 公式） */
export function mat4FromTRS(
  pos: readonly [number, number, number],
  quat: readonly [number, number, number, number],
  scale: readonly [number, number, number],
): Mat4 {
  const [x, y, z, w] = quat;
  const x2 = x + x; const y2 = y + y; const z2 = z + z;
  const xx = x * x2; const xy = x * y2; const xz = x * z2;
  const yy = y * y2; const yz = y * z2; const zz = z * z2;
  const wx = w * x2; const wy = w * y2; const wz = w * z2;
  const [sx, sy, sz] = scale;
  return new Float32Array([
    (1 - (yy + zz)) * sx, (xy + wz) * sx, (xz - wy) * sx, 0,
    (xy - wz) * sy, (1 - (xx + zz)) * sy, (yz + wx) * sy, 0,
    (xz + wy) * sz, (yz - wx) * sz, (1 - (xx + yy)) * sz, 0,
    pos[0], pos[1], pos[2], 1,
  ]);
}

/** 矩陣 → T/R(q)/S（demo bind 對拍與缺軌回退用；rot 恆等回退時傳 identity） */
export function mat4ToTRS(m: Mat4): {
  pos: [number, number, number];
  scale: [number, number, number];
} {
  const pos: [number, number, number] = [m[12], m[13], m[14]];
  const scale: [number, number, number] = [
    Math.hypot(m[0], m[1], m[2]),
    Math.hypot(m[4], m[5], m[6]),
    Math.hypot(m[8], m[9], m[10]),
  ];
  return { pos, scale };
}

/**
 * Frame 局部矩陣：該 frame 有動畫軌 → T·R·S（tick= D3DX ticks）；否則 bind。
 * 缺個別軌 → bind 對應分量（pos=平移、scale=欄長、rot=恆等）。
 */
export function xFrameLocalMatrix(
  node: XFrameNode,
  anim: XAnimation | undefined,
  tick: number,
): Mat4 {
  const bind = node.matrix ? mat4FromRaw(node.matrix) : mat4Identity();
  if (!anim || (!anim.rot && !anim.scale && !anim.pos)) return bind;
  const b = mat4ToTRS(bind);
  const pos: [number, number, number] = anim.pos
    ? (evalTrack(anim.pos, tick) as [number, number, number])
    : b.pos;
  const scale: [number, number, number] = anim.scale
    ? (evalTrack(anim.scale, tick) as [number, number, number])
    : b.scale;
  const quat: [number, number, number, number] = anim.rot
    ? (evalTrack(anim.rot, tick) as [number, number, number, number])
    : [0, 0, 0, 1];
  return mat4FromTRS(pos, quat, scale);
}

/**
 * 播放層雙軌混合（docs/rendering/02 §3 ChangeAnim 雙軌、§8 「自管 2 組
 * bone matrices + 交叉淡入 w=t/TransT」）：兩軌各自局部矩陣做線性淡入。
 * w=0 → 舊軌（prev）、w=1 → 新軌；affine 線性混合（短轉場近似，D3DX
 * KeyTrackWeight 亦為線性權重）。
 */
export function xFrameLocalBlend(
  node: XFrameNode,
  prevAnim: XAnimation | undefined, prevTick: number,
  nowAnim: XAnimation | undefined, nowTick: number,
  w: number,
): Mat4 {
  const a = xFrameLocalMatrix(node, prevAnim, prevTick);
  if (w <= 0) return a;
  const b = xFrameLocalMatrix(node, nowAnim, nowTick);
  if (w >= 1) return b;
  const o = new Float32Array(16);
  const inv = 1 - w;
  for (let i = 0; i < 16; i++) o[i] = a[i] * inv + b[i] * w;
  return o;
}

/**
 * D 類：Yaw(y)/Pitch(x)/Roll(z)（**度**）→ quat，M = Ry·Rx·Rz —— 與
 * particle.rotYawPitchRoll 同式（D3DXMatrixRotationYawPitchRoll 對位）。
 * 用途：PT_MESH 粒子與 XMesh 實例世界矩陣的 R 分量
 * （KTDGXMeshPlayer.cpp:1842-1844 GetMatrix().Rotate(rotate+rotateLocal)）。
 */
export function quatFromYawPitchRoll(
  xDeg: number,
  yDeg: number,
  zDeg: number,
): [number, number, number, number] {
  const d = Math.PI / 360; // 半角
  const sx = Math.sin(xDeg * d); const cx = Math.cos(xDeg * d);
  const sy = Math.sin(yDeg * d); const cy = Math.cos(yDeg * d);
  const sz = Math.sin(zDeg * d); const cz = Math.cos(zDeg * d);
  // q = qy ⊗ qx ⊗ qz（Hamilton；Q = [x, y, z, w]）
  const qm = (
    a: [number, number, number, number],
    b: [number, number, number, number],
  ): [number, number, number, number] => [
    a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
    a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
    a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
    a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
  ];
  return qm([0, sy, 0, cy], qm([sx, 0, 0, cx], [0, 0, sz, cz]));
}

// ---------------------------------------------------------------- ⑯ shader
/** XMesh mesh WGSL（⑯：半 Lambert + Blinn-Phong + emissive；法線 null → fullbright。
 *  UBO 224B = mvp16+model16+color4+light4+emissive4+specular4+eye4+texOffset8；
 *  見 main.ts pack。texOffset = PT_MESH/PT_SKINMESH TEX0UV（粒子深化：cpp
 *  OnFrameRenderMesh_Draw renderParam.texOffsetStage0 → KTDGXRenderer
 *  g_TexOffSet01 → shader uv+offset；cpp:4811/:4900；0 = 直通零回歸） */
export const X_MESH_WGSL = `
struct U {
  mvp : mat4x4f,      // 0
  model : mat4x4f,    // 64（法線/世界點變換；非均勻縮放法線 = 近似）
  color : vec4f,      // 128（instColor × material.diffuse）
  light : vec4f,      // 144（xyz=光向, w=ambient）
  emissive : vec4f,   // 160
  specular : vec4f,   // 176（rgb + w=power）
  eye : vec4f,        // 192
  texOffset : vec2f,  // 208（TEX0UV 位移；16B 對齊 → struct 224）
};
@group(0) @binding(0) var<uniform> u : U;
@group(0) @binding(1) var tex : texture_2d<f32>;
@group(0) @binding(2) var smp : sampler;
struct VOut {
  @builtin(position) pos : vec4f,
  @location(0) uv : vec2f,
  @location(1) nor : vec3f,
  @location(2) wpos : vec3f,
};
@vertex fn vs(@location(0) p : vec3f, @location(1) n : vec3f, @location(2) t : vec2f) -> VOut {
  var o : VOut;
  o.pos = u.mvp * vec4f(p, 1.0);
  o.uv = t;
  o.nor = (u.model * vec4f(n, 0.0)).xyz;
  o.wpos = (u.model * vec4f(p, 1.0)).xyz;
  return o;
}
@fragment fn fs(i : VOut) -> @location(0) vec4f {
  let base = textureSample(tex, smp, i.uv + u.texOffset).rgb * u.color.rgb;
  let nl = length(i.nor);
  var rgb : vec3f;
  if (nl < 1e-5) {
    rgb = base; // 無 MeshNormals → fullbright
  } else {
    let n = i.nor / nl;
    let l = normalize(u.light.xyz);
    let half_l = 0.5 + 0.5 * dot(n, l);            // 半 Lambert
    let diff = u.light.w + (1.0 - u.light.w) * half_l;
    let v = normalize(u.eye.xyz - i.wpos);
    let h = normalize(l + v);
    let sp = pow(max(dot(n, h), 0.0), max(u.specular.w, 1.0)) * u.specular.rgb;
    rgb = base * diff + sp + u.emissive.rgb;
  }
  return vec4f(rgb, u.color.a);
}
`;
