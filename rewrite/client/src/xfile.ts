/**
 * C5 remainder — binary DirectX `.x` parser (three.js model viewer input).
 *
 * Port of the assimp XFileParser semantics (oguna/Blender-XFileImporter
 * `xfile_parser.py`), **binary format only**: the 2014-03 KOMs ship meshes
 * as `xof 0303bin 0032` (extract_models.py bakes the MSZIP-compressed
 * `bzip` variants first). The 12 text-format `.x` files are out of scope
 * for v1 and throw with a clear message.
 *
 * Binary token stream (word = uint16le):
 *   0x0001 NAME  (dword len + bytes)   0x0002 STRING (dword len + bytes + 2)
 *   0x0006 int-list prefix  0x0007 float-list prefix
 *   0x000a '{'  0x000b '}'  0x000c '(' … 0x0014 ';'  0x001f template
 *
 * Scalar reads share ONE `binaryNumCount` counter: readInt() peeks a word —
 * 0x06 means "next dword is the array length", otherwise the count is 1
 * (the word was the value's low half and the high half follows). Each
 * subsequent read just decrements the counter. Same for readFloat/0x07.
 * GetNextToken() skips whole lists when it meets 0x06/0x07 at object
 * boundaries (never mid-array — arrays are always fully consumed first).
 */

export interface XMaterial {
  name: string;
  /** diffuse rgba */
  diffuse: [number, number, number, number];
  power: number;
  specular: [number, number, number];
  emissive: [number, number, number];
  /** texture filenames as written (basename, forward slashes) */
  textures: string[];
}

export interface XMesh {
  name: string;
  /** flat xyz per vertex */
  positions: number[];
  /** per-face vertex index lists (triangles+) */
  faces: number[][];
  /** flat xyz per normal (parallel to positions when present) */
  normals: number[];
  /** per-face normal index lists */
  normalFaces: number[][];
  /** flat uv per vertex */
  texCoords: number[];
  /** per-face material index (into materials[]), replicated if single */
  faceMaterials: number[];
  materials: XMaterial[];
}

export interface XFrame {
  name: string;
  /** row-major 4x4 (DirectX order) when FrameTransformMatrix present */
  matrix: number[] | null;
  meshes: XMesh[];
  children: XFrame[];
}

export interface XFile {
  frames: XFrame[];
  /** meshes declared outside any frame */
  globalMeshes: XMesh[];
  animTicksPerSecond: number | null;
}

class XParseError extends Error {
  constructor(msg: string) {
    super(`xfile: ${msg}`);
    this.name = 'XParseError';
  }
}

class XReader {
  private readonly buf: Uint8Array;
  private readonly view: DataView;
  pos = 0;
  /** shared int/float array counter (mirrors assimp binaryNumCount) */
  private numCount = 0;
  /** 4 or 8 — from header "0032"/"0064" */
  floatSize = 4;

  constructor(data: Uint8Array) {
    this.buf = data;
    this.view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  }

  get end(): number {
    return this.buf.length;
  }

  need(n: number): void {
    if (this.pos + n > this.end) throw new XParseError('unexpected end of file');
  }

  readWord(): number {
    this.need(2);
    const v = this.view.getUint16(this.pos, true);
    this.pos += 2;
    return v;
  }

  readDword(): number {
    this.need(4);
    const v = this.view.getUint32(this.pos, true);
    this.pos += 4;
    return v;
  }

  /** assimp ReadInt (binary branch) — shared numCount. */
  readInt(): number {
    if (this.numCount === 0) {
      const tmp = this.readWord();
      this.numCount = tmp === 0x06 ? this.readDword() : 1;
    }
    this.numCount -= 1;
    return this.readDword() | 0;
  }

  /** assimp ReadFloat (binary branch) — shares numCount with readInt. */
  readFloat(): number {
    if (this.numCount === 0) {
      const tmp = this.readWord();
      this.numCount = tmp === 0x07 ? this.readDword() : 1;
    }
    this.numCount -= 1;
    this.need(this.floatSize);
    const v = this.floatSize === 4
      ? this.view.getFloat32(this.pos, true)
      : this.view.getFloat64(this.pos, true);
    this.pos += this.floatSize;
    return v;
  }

  readVector3(): [number, number, number] {
    const x = this.readFloat();
    const y = this.readFloat();
    const z = this.readFloat();
    return [x, y, z];
  }

  /**
   * assimp GetNextToken (binary branch): returns the next NAME/STRING or a
   * single-char delimiter ('{', '}', …); skips scalar/list/guid payloads.
   * Returns null at end of data.
   */
  getToken(): string | null {
    if (this.end - this.pos < 2) return null;
    const tok = this.readWord();
    switch (tok) {
      case 0x0001: {
        const l = this.readDword();
        this.need(l);
        const s = new TextDecoder('latin1').decode(
          this.buf.subarray(this.pos, this.pos + l));
        this.pos += l;
        return s;
      }
      case 0x0002: {
        const l = this.readDword();
        this.need(l + 2);
        const s = new TextDecoder('latin1').decode(
          this.buf.subarray(this.pos, this.pos + l));
        this.pos += l + 2;
        return s;
      }
      case 0x0003: this.pos += 4; return '<integer>';
      case 0x0005: this.pos += 16; return '<guid>';
      case 0x0006: {
        const l = this.readDword();
        this.pos += l * 4;
        return '<int_list>';
      }
      case 0x0007: {
        const l = this.readDword();
        this.pos += l * this.floatSize;
        return '<flt_list>';
      }
      case 0x000a: return '{';
      case 0x000b: return '}';
      case 0x000c: return '(';
      case 0x000d: return ')';
      case 0x000e: return '[';
      case 0x000f: return ']';
      case 0x0010: return '<';
      case 0x0011: return '>';
      case 0x0012: return '.';
      case 0x0013: return ',';
      case 0x0014: return ';';
      case 0x001f: return 'template';
      case 0x0028: return 'WORD';
      case 0x0029: return 'DWORD';
      case 0x002a: return 'FLOAT';
      case 0x002b: return 'DOUBLE';
      case 0x002c: return 'CHAR';
      case 0x002d: return 'UCHAR';
      case 0x002e: return 'SWORD';
      case 0x002f: return 'SDWORD';
      case 0x0030: return 'void';
      case 0x0031: return 'string';
      case 0x0032: return 'unicode';
      case 0x0033: return 'cstring';
      case 0x0034: return 'array';
      default:
        throw new XParseError(`unknown token 0x${tok.toString(16)} @${this.pos - 2}`);
    }
  }

  /** assimp ReadHeadOfDataObject — name token(s) + '{'. */
  readHead(): string {
    const nameOrBrace = this.getToken();
    if (nameOrBrace === null) throw new XParseError('EOF reading object head');
    if (nameOrBrace !== '{') {
      const next = this.getToken();
      if (next !== '{') {
        throw new XParseError(
          `opening brace expected after "${nameOrBrace}", got "${next}"`);
      }
      return nameOrBrace;
    }
    return '';
  }

  checkClosingBrace(): void {
    const t = this.getToken();
    if (t !== '}') {
      throw new XParseError(`closing brace expected, got "${t}" @${this.pos}`);
    }
  }
}

/** assimp ParseUnknownDataObject — swallow `{ … }` by brace counting. */
function skipUnknown(r: XReader): void {
  for (;;) {
    const t = r.getToken();
    if (t === null) throw new XParseError('EOF in unknown object');
    if (t === '{') break;
  }
  let counter = 1;
  while (counter > 0) {
    const t = r.getToken();
    if (t === null) throw new XParseError('EOF in unknown object');
    if (t === '{') counter += 1;
    else if (t === '}') counter -= 1;
  }
}

function parseTextureFilename(r: XReader): string {
  r.readHead();
  const name = r.getToken();
  if (name === null) throw new XParseError('EOF reading texture filename');
  r.checkClosingBrace();
  // exporters sometimes write backslash paths
  return name.replace(/\\\\/g, '/');
}

function parseMaterial(r: XReader): XMaterial {
  const name = r.readHead() || 'material';
  const mat: XMaterial = {
    name,
    diffuse: [r.readFloat(), r.readFloat(), r.readFloat(), r.readFloat()],
    power: r.readFloat(),
    specular: [r.readFloat(), r.readFloat(), r.readFloat()],
    emissive: [r.readFloat(), r.readFloat(), r.readFloat()],
    textures: [],
  };
  for (;;) {
    const t = r.getToken();
    if (t === null) throw new XParseError('EOF in material');
    if (t === '}') break;
    if (t === 'TextureFilename' || t === 'TextureFileName') {
      mat.textures.push(parseTextureFilename(r));
    } else if (t === 'NormalmapFilename' || t === 'NormalmapFileName') {
      parseTextureFilename(r); // normal map — not used by the viewer
    } else {
      skipUnknown(r);
    }
  }
  return mat;
}

function parseMeshNormals(r: XReader, mesh: XMesh): void {
  r.readHead();
  const numNormals = r.readInt();
  for (let i = 0; i < numNormals; i++) mesh.normals.push(...r.readVector3());
  const numFaces = r.readInt();
  if (numFaces !== mesh.faces.length) {
    throw new XParseError(
      `normal face count ${numFaces} != position face count ${mesh.faces.length}`);
  }
  for (let f = 0; f < numFaces; f++) {
    const n = r.readInt();
    const face: number[] = [];
    for (let i = 0; i < n; i++) face.push(r.readInt());
    mesh.normalFaces.push(face);
  }
  r.checkClosingBrace();
}

function parseMeshTextureCoords(r: XReader, mesh: XMesh): void {
  r.readHead();
  const numCoords = r.readInt();
  if (numCoords !== mesh.positions.length / 3) {
    throw new XParseError(
      `texcoord count ${numCoords} != vertex count ${mesh.positions.length / 3}`);
  }
  for (let i = 0; i < numCoords; i++) {
    mesh.texCoords.push(r.readFloat(), r.readFloat());
  }
  r.checkClosingBrace();
}

function parseMeshMaterialList(r: XReader, mesh: XMesh): void {
  r.readHead();
  r.readInt(); // material count (actual materials follow as objects)
  const numMatIndices = r.readInt();
  if (numMatIndices !== mesh.faces.length && numMatIndices !== 1) {
    throw new XParseError(
      `per-face material index count ${numMatIndices} != face count ${mesh.faces.length}`);
  }
  for (let i = 0; i < numMatIndices; i++) mesh.faceMaterials.push(r.readInt());
  while (mesh.faceMaterials.length < mesh.faces.length) {
    mesh.faceMaterials.push(mesh.faceMaterials[0] ?? 0);
  }
  for (;;) {
    const t = r.getToken();
    if (t === null) throw new XParseError('EOF in material list');
    if (t === '}') break;
    if (t === '{') {
      // material reference: { materialName }
      const refName = r.getToken();
      mesh.materials.push({
        name: refName ?? 'ref',
        diffuse: [1, 1, 1, 1],
        power: 1,
        specular: [0, 0, 0],
        emissive: [0, 0, 0],
        textures: [],
      });
      r.checkClosingBrace();
    } else if (t === 'Material') {
      mesh.materials.push(parseMaterial(r));
    } else if (t === ';') {
      // ignore
    } else {
      skipUnknown(r);
    }
  }
}

function parseSkinWeights(r: XReader): void {
  r.readHead();
  r.getToken(); // transform node name
  const numWeights = r.readInt();
  for (let i = 0; i < numWeights; i++) r.readInt(); // vertex indices
  for (let i = 0; i < numWeights; i++) r.readFloat(); // weights
  for (let i = 0; i < 16; i++) r.readFloat(); // offset matrix
  r.checkClosingBrace();
}

function parseSkinMeshHeader(r: XReader): void {
  r.readHead();
  r.readInt(); // maxSkinWeightsPerVertex
  r.readInt(); // maxSkinWeightsPerFace
  r.readInt(); // numBonesInMesh
  r.checkClosingBrace();
}

function parseMesh(r: XReader): XMesh {
  const name = r.readHead() || 'mesh';
  const mesh: XMesh = {
    name,
    positions: [],
    faces: [],
    normals: [],
    normalFaces: [],
    texCoords: [],
    faceMaterials: [],
    materials: [],
  };
  const numVertices = r.readInt();
  for (let i = 0; i < numVertices; i++) mesh.positions.push(...r.readVector3());
  const numFaces = r.readInt();
  for (let f = 0; f < numFaces; f++) {
    const n = r.readInt();
    if (n < 3) throw new XParseError(`invalid index count ${n} for face ${f}`);
    const face: number[] = [];
    for (let i = 0; i < n; i++) face.push(r.readInt());
    mesh.faces.push(face);
  }
  for (;;) {
    const t = r.getToken();
    if (t === null) throw new XParseError('EOF in mesh');
    if (t === '}') break;
    if (t === 'MeshNormals') parseMeshNormals(r, mesh);
    else if (t === 'MeshTextureCoords') parseMeshTextureCoords(r, mesh);
    else if (t === 'MeshVertexColors') skipUnknown(r);
    else if (t === 'MeshMaterialList') parseMeshMaterialList(r, mesh);
    else if (t === 'VertexDuplicationIndices') skipUnknown(r);
    else if (t === 'XSkinMeshHeader') parseSkinMeshHeader(r);
    else if (t === 'SkinWeights') parseSkinWeights(r);
    else skipUnknown(r);
  }
  return mesh;
}

function parseFrame(r: XReader): XFrame {
  const frame: XFrame = {
    name: r.readHead() || 'frame',
    matrix: null,
    meshes: [],
    children: [],
  };
  for (;;) {
    const t = r.getToken();
    if (t === null) throw new XParseError('EOF in frame');
    if (t === '}') break;
    if (t === 'Frame') frame.children.push(parseFrame(r));
    else if (t === 'FrameTransformMatrix') {
      r.readHead();
      const m: number[] = [];
      for (let i = 0; i < 16; i++) m.push(r.readFloat());
      frame.matrix = m;
      r.checkClosingBrace();
    } else if (t === 'Mesh') frame.meshes.push(parseMesh(r));
    else skipUnknown(r);
  }
  return frame;
}

/** skip `AnimationKey` payloads (viewer v1 plays no animation). */
function parseAnimationKey(r: XReader): void {
  r.readHead();
  const keyType = r.readInt();
  const numKeys = r.readInt();
  for (let k = 0; k < numKeys; k++) {
    r.readInt(); // time
    if (keyType === 0) {
      r.readInt(); // must be 4
      for (let i = 0; i < 4; i++) r.readFloat();
    } else if (keyType === 1 || keyType === 2) {
      r.readInt(); // must be 3
      r.readFloat(); r.readFloat(); r.readFloat();
    } else if (keyType === 3 || keyType === 4) {
      r.readInt(); // must be 16
      for (let i = 0; i < 16; i++) r.readFloat();
    } else {
      throw new XParseError(`unknown animation key type ${keyType}`);
    }
  }
  r.checkClosingBrace();
}

function parseAnimation(r: XReader): void {
  r.readHead();
  for (;;) {
    const t = r.getToken();
    if (t === null) throw new XParseError('EOF in animation');
    if (t === '}') break;
    if (t === 'AnimationKey') parseAnimationKey(r);
    else if (t === '{') {
      r.getToken(); // bone name
      r.checkClosingBrace();
    } else skipUnknown(r);
  }
}

/**
 * Parse a binary DirectX `.x` file.
 * Throws on text-format files (v1 scope) or malformed data.
 */
export function parseXFile(data: Uint8Array): XFile {
  const header = new TextDecoder('latin1').decode(data.subarray(0, 16));
  const m = /^xof (\d{2})(\d{2})(bin|txt) (\d{2})(\d{2})$/.exec(header);
  if (!m) throw new XParseError(`bad header "${header}"`);
  if (m[3] !== 'bin') {
    throw new XParseError(
      `text-format .x ("${header}") is out of scope for v1 — extract_models.py bakes binary meshes only`);
  }
  const r = new XReader(data);
  r.pos = 16;
  r.floatSize = parseInt(m[5] + m[6], 10) === 64 ? 8 : 4;

  const out: XFile = { frames: [], globalMeshes: [], animTicksPerSecond: null };
  for (;;) {
    const t = r.getToken();
    if (t === null) break;
    if (t === 'template') {
      r.readHead();
      r.getToken(); // GUID
      for (;;) {
        const s = r.getToken();
        if (s === null || s === '}') break;
      }
    } else if (t === 'Frame') out.frames.push(parseFrame(r));
    else if (t === 'Mesh') out.globalMeshes.push(parseMesh(r));
    else if (t === 'AnimTicksPerSecond') {
      r.readHead();
      out.animTicksPerSecond = r.readInt();
      r.checkClosingBrace();
    } else if (t === 'AnimationSet') {
      r.readHead();
      for (;;) {
        const s = r.getToken();
        if (s === null || s === '}') break;
        if (s === 'Animation') parseAnimation(r);
        else skipUnknown(r);
      }
    } else if (t === 'Material') {
      // global material — parsed only to stay in sync; viewer uses mesh materials
      parseMaterial(r);
    } else if (t === '}') {
      // stray close at top level — assimp warns, we ignore
    } else {
      skipUnknown(r);
    }
  }
  return out;
}

/** convenience: collect every mesh in the file with its world frame matrix. */
export function collectMeshes(file: XFile): { mesh: XMesh; matrix: number[] | null }[] {
  const out: { mesh: XMesh; matrix: number[] | null }[] = [];
  const walk = (frame: XFrame, parent: number[] | null): void => {
    const m = frame.matrix ?? parent;
    for (const mesh of frame.meshes) out.push({ mesh, matrix: m });
    for (const child of frame.children) walk(child, m);
  };
  for (const frame of file.frames) walk(frame, null);
  for (const mesh of file.globalMeshes) out.push({ mesh, matrix: null });
  return out;
}
