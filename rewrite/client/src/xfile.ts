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
  /** set on `{ name }` material-list references (resolved post-parse) */
  isReference?: boolean;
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

/** one AnimationKey entry — `type` per .x spec: 0=quat(wxyz) 1=scale 2=pos 3/4=matrix(row-major16) */
export interface XAnimKey {
  time: number;
  type: number;
  values: number[];
}

/** one `Animation { { bone } AnimationKey… }` — keys drive a Frame by name */
export interface XAnimChannel {
  boneName: string;
  keys: XAnimKey[];
}

export interface XAnimationSet {
  name: string;
  channels: XAnimChannel[];
}

export interface XFile {
  frames: XFrame[];
  /** meshes declared outside any frame */
  globalMeshes: XMesh[];
  /** top-level `Material name { … }` objects (texture sources for refs) */
  globalMaterials: XMaterial[];
  animations: XAnimationSet[];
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
  /** false = text-format `xof 0303txt …` (assimp isBinaryFormat=false) */
  binary = true;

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

  private isSpace(b: number): boolean {
    return b === 0x20 || b === 0x0d || b === 0x0a || b === 0x09;
  }

  /** assimp FindNextNoneWhiteSpace (text): skip ws + `//`/`#` comments. */
  private findNextNoneWhiteSpace(): void {
    for (;;) {
      while (this.pos < this.end && this.isSpace(this.buf[this.pos])) this.pos++;
      if (this.pos >= this.end) return;
      const c = this.buf[this.pos];
      if (c === 0x23 /* # */ ||
          (c === 0x2f && this.pos + 1 < this.end && this.buf[this.pos + 1] === 0x2f)) {
        while (this.pos < this.end &&
               this.buf[this.pos] !== 0x0a && this.buf[this.pos] !== 0x0d) {
          this.pos++;
        }
      } else {
        return;
      }
    }
  }

  /** assimp ReadInt — binary (shared numCount) / text (digits + separator). */
  readInt(): number {
    if (this.binary) {
      if (this.numCount === 0) {
        const tmp = this.readWord();
        this.numCount = tmp === 0x06 ? this.readDword() : 1;
      }
      this.numCount -= 1;
      return this.readDword() | 0;
    }
    this.findNextNoneWhiteSpace();
    let negative = false;
    if (this.pos < this.end && this.buf[this.pos] === 0x2d) {
      negative = true;
      this.pos++;
    }
    if (this.pos >= this.end || this.buf[this.pos] < 0x30 || this.buf[this.pos] > 0x39) {
      throw new XParseError(`number expected @${this.pos}`);
    }
    let value = 0;
    while (this.pos < this.end &&
           this.buf[this.pos] >= 0x30 && this.buf[this.pos] <= 0x39) {
      value = value * 10 + (this.buf[this.pos] - 0x30);
      this.pos++;
    }
    this.checkForSeparator();
    return negative ? -value : value;
  }

  /** assimp ReadFloat — shares numCount with readInt in binary mode. */
  readFloat(): number {
    if (this.binary) {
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
    this.findNextNoneWhiteSpace();
    // MSVC NaN/IND literals written by exporters (assimp handles these)
    const rest = this.buf.subarray(this.pos, this.pos + 10);
    const text = String.fromCharCode(...rest);
    for (const pat of ['-1.#IND00', '1.#IND00', '-1.#QNAN0', '1.#QNAN0', '-1.#SNAN0', '1.#SNAN0']) {
      if (text.startsWith(pat)) {
        this.pos += pat.length;
        this.checkForSeparator();
        return 0;
      }
    }
    const start = this.pos;
    while (this.pos < this.end) {
      const c = this.buf[this.pos];
      const digit = c >= 0x30 && c <= 0x39;
      if (digit || c === 0x2d || c === 0x2b || c === 0x2e ||
          c === 0x65 /* e */ || c === 0x45 /* E */) {
        this.pos++;
      } else {
        break;
      }
    }
    if (this.pos === start) throw new XParseError(`number expected @${this.pos}`);
    const v = parseFloat(String.fromCharCode(...this.buf.subarray(start, this.pos)));
    if (Number.isNaN(v)) throw new XParseError(`bad float @${start}`);
    this.checkForSeparator();
    return v;
  }

  /** text: expect one `,` or `;` (binary: no-op — mirrors assimp). */
  checkForSeparator(): void {
    if (this.binary) return;
    const t = this.getToken();
    if (t !== ',' && t !== ';') {
      throw new XParseError(`separator ',' or ';' expected, got "${t}" @${this.pos}`);
    }
  }

  /** text: expect one `;` (binary: no-op). */
  checkForSemicolon(): void {
    if (this.binary) return;
    const t = this.getToken();
    if (t !== ';') {
      throw new XParseError(`semicolon expected, got "${t}" @${this.pos}`);
    }
  }

  /** text: consume one `,`/`;` if present, else no-op (binary: no-op). */
  testForSeparator(): void {
    if (this.binary) return;
    const save = this.pos;
    this.findNextNoneWhiteSpace();
    if (this.pos < this.end &&
        (this.buf[this.pos] === 0x2c || this.buf[this.pos] === 0x3b)) {
      this.pos++;
    } else {
      this.pos = save;
    }
  }

  /** text: raw-check for a second `;` right at the cursor (assimp quirk). */
  skipRawSemicolon(): void {
    if (this.binary) return;
    if (this.pos < this.end && this.buf[this.pos] === 0x3b) this.pos++;
  }

  readVector3(): [number, number, number] {
    const x = this.readFloat();
    const y = this.readFloat();
    const z = this.readFloat();
    this.testForSeparator();
    return [x, y, z];
  }

  readVector2(): [number, number] {
    const x = this.readFloat();
    const y = this.readFloat();
    this.testForSeparator();
    return [x, y];
  }

  /** text: quoted `"name";` — binary: plain token (assimp GetNextTokenAsString). */
  getTokAsString(): string {
    if (this.binary) {
      const t = this.getToken();
      if (t === null) throw new XParseError('EOF reading string');
      return t;
    }
    this.findNextNoneWhiteSpace();
    if (this.pos >= this.end || this.buf[this.pos] !== 0x22 /* " */) {
      throw new XParseError(`quotation mark expected @${this.pos}`);
    }
    this.pos++;
    const start = this.pos;
    while (this.pos < this.end && this.buf[this.pos] !== 0x22) this.pos++;
    if (this.pos >= this.end) throw new XParseError('unterminated string');
    const s = String.fromCharCode(...this.buf.subarray(start, this.pos));
    this.pos++; // closing quote
    // assimp then requires `;` immediately after the quote
    if (this.pos < this.end && this.buf[this.pos] === 0x3b) this.pos++;
    return s;
  }

  /**
   * assimp GetNextToken: binary → NAME/STRING/delimiter (lists skipped);
   * text → whitespace-delimited word, single-char `; } { ,` kept whole.
   * Returns null at end of data.
   */
  getToken(): string | null {
    if (!this.binary) {
      this.findNextNoneWhiteSpace();
      if (this.pos >= this.end) return null;
      let s = '';
      while (this.pos < this.end && !this.isSpace(this.buf[this.pos])) {
        const c = this.buf[this.pos];
        if (c === 0x3b || c === 0x7d || c === 0x7b || c === 0x2c /* ; } { , */) {
          if (!s) {
            s = String.fromCharCode(c);
            this.pos++;
          }
          break;
        }
        s += String.fromCharCode(c);
        this.pos++;
      }
      return s;
    }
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
  const name = r.getTokAsString();
  r.checkClosingBrace();
  // exporters sometimes write backslash paths
  return name.replace(/\\\\/g, '/');
}

function parseMaterial(r: XReader): XMaterial {
  const name = r.readHead() || 'material';
  // text: `r,g,b,a;;` / `p;` / `r,g,b;;` groups (assimp ReadRGBA/ReadFloat/ReadRGB)
  const diffuse: [number, number, number, number] = [
    r.readFloat(), r.readFloat(), r.readFloat(), r.readFloat()];
  r.testForSeparator();
  const power = r.readFloat();
  const specular: [number, number, number] = [
    r.readFloat(), r.readFloat(), r.readFloat()];
  r.testForSeparator();
  const emissive: [number, number, number] = [
    r.readFloat(), r.readFloat(), r.readFloat()];
  r.testForSeparator();
  const mat: XMaterial = { name, diffuse, power, specular, emissive, textures: [] };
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
    r.testForSeparator();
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
    const [u, v] = r.readVector2();
    mesh.texCoords.push(u, v);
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
  r.skipRawSemicolon(); // text: optional second `;` after the index list
  while (mesh.faceMaterials.length < mesh.faces.length) {
    mesh.faceMaterials.push(mesh.faceMaterials[0] ?? 0);
  }
  for (;;) {
    const t = r.getToken();
    if (t === null) throw new XParseError('EOF in material list');
    if (t === '}') break;
    if (t === '{') {
      // material reference: { materialName } — resolved against the
      // file's global Material objects after parsing
      const refName = r.getToken();
      mesh.materials.push({
        name: refName ?? 'ref',
        diffuse: [1, 1, 1, 1],
        power: 1,
        specular: [0, 0, 0],
        emissive: [0, 0, 0],
        textures: [],
        isReference: true,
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
  r.getTokAsString(); // transform node name (`"Bone01-0";` in text mode)
  const numWeights = r.readInt();
  for (let i = 0; i < numWeights; i++) r.readInt(); // vertex indices
  for (let i = 0; i < numWeights; i++) r.readFloat(); // weights
  for (let i = 0; i < 16; i++) r.readFloat(); // offset matrix
  r.checkForSemicolon(); // text: `;;` after the matrix row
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
    r.testForSeparator(); // text: trailing `,` / `;` after each face row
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
      r.checkForSemicolon(); // text: `;;` after the matrix row
      r.checkClosingBrace();
    } else if (t === 'Mesh') frame.meshes.push(parseMesh(r));
    else skipUnknown(r);
  }
  return frame;
}

/** skip `AnimationKey` payloads (viewer v1 plays no animation). */
function parseAnimationKey(r: XReader): XAnimKey[] {
  r.readHead();
  const keyType = r.readInt();
  const numKeys = r.readInt();
  const keys: XAnimKey[] = [];
  for (let k = 0; k < numKeys; k++) {
    const time = r.readInt();
    let values: number[];
    if (keyType === 0) {
      r.readInt(); // must be 4
      values = [];
      for (let i = 0; i < 4; i++) values.push(r.readFloat());
      r.checkForSemicolon(); // text: `;;` after quaternion (assimp)
    } else if (keyType === 1 || keyType === 2) {
      r.readInt(); // must be 3
      values = [r.readFloat(), r.readFloat(), r.readFloat()];
      r.testForSeparator(); // text: ReadVector3 trailing separator
    } else if (keyType === 3 || keyType === 4) {
      r.readInt(); // must be 16
      values = [];
      for (let i = 0; i < 16; i++) values.push(r.readFloat());
      r.checkForSemicolon(); // text: `;;` after matrix (assimp)
    } else {
      throw new XParseError(`unknown animation key type ${keyType}`);
    }
    keys.push({ time, type: keyType, values });
    r.checkForSeparator(); // per-key `,` / `;` (assimp: after every key)
  }
  r.checkClosingBrace();
  return keys;
}

function parseAnimation(r: XReader): XAnimChannel {
  r.readHead();
  const channel: XAnimChannel = { boneName: '', keys: [] };
  for (;;) {
    const t = r.getToken();
    if (t === null) throw new XParseError('EOF in animation');
    if (t === '}') break;
    if (t === 'AnimationKey') channel.keys.push(...parseAnimationKey(r));
    else if (t === '{') {
      channel.boneName = r.getToken() ?? '';
      r.checkClosingBrace();
    } else skipUnknown(r);
  }
  return channel;
}

/**
 * Parse a DirectX `.x` file — binary (`xof 0303bin …`) or text
 * (`xof 0303txt …`). bzip-compressed files must be MSZIP-decompressed
 * first (tools/extract_models.py bakes them as `bin`).
 */
export function parseXFile(data: Uint8Array): XFile {
  const header = new TextDecoder('latin1').decode(data.subarray(0, 16));
  const m = /^xof (\d{2})(\d{2})(bin|txt) (\d{2})(\d{2})$/.exec(header);
  if (!m) throw new XParseError(`bad header "${header}"`);
  const r = new XReader(data);
  r.binary = m[3] === 'bin';
  r.pos = 16;
  r.floatSize = parseInt(m[5] + m[6], 10) === 64 ? 8 : 4;

  const out: XFile = {
    frames: [], globalMeshes: [], globalMaterials: [], animations: [],
    animTicksPerSecond: null,
  };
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
      const set: XAnimationSet = { name: r.readHead() || 'animset', channels: [] };
      for (;;) {
        const s = r.getToken();
        if (s === null || s === '}') break;
        if (s === 'Animation') set.channels.push(parseAnimation(r));
        else skipUnknown(r);
      }
      out.animations.push(set);
    } else if (t === 'Material') {
      out.globalMaterials.push(parseMaterial(r));
    } else if (t === '}') {
      // stray close at top level — assimp warns, we ignore
    } else {
      skipUnknown(r);
    }
  }

  // resolve `{ name }` material references against global Material objects
  // (text-format exporters define PDX materials top-level, meshes reference them)
  const resolve = (meshes: XMesh[]): void => {
    for (const mesh of meshes) {
      for (let i = 0; i < mesh.materials.length; i++) {
        const mat = mesh.materials[i];
        if (!mat.isReference) continue;
        const global = out.globalMaterials.find((g) => g.name === mat.name);
        if (global) mesh.materials[i] = { ...global, name: mat.name };
      }
    }
  };
  for (const frame of out.frames) {
    const walk = (f: XFrame): void => {
      resolve(f.meshes);
      for (const c of f.children) walk(c);
    };
    walk(frame);
  }
  resolve(out.globalMeshes);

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
