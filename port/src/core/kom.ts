/**
 * assets/01 — KOM V.0.3 解析與提取（doc assets/01-kom-format.md，實測 100%）
 *
 * 來源行號（本地已 grep 核對於 doc assets/01）：
 * - 檔案結構：KGCMassFileManager.cpp:110 LoadMassFile ——
 *   version[50] @0（版本字串 "KOG GC TEAM MASSFILE V.0.3."、
 *   version = str[23]*10 + str[25]）、iTotalFileNo @52、bCompressed @56、
 *   filetime @60、XML adler32 @64、headersize @68、XML manifest @72；
 *   成員名載入一律 MakeUpperCase（比對不區分大小寫）
 * - XML：<File Name Size CompressedSize Checksum FileTime Algorithm/>
 *   Checksum = adler32(**封裝後** bytes) 8 位 hex（§2 實測）
 * - 資料區：72+headersize 起、依 manifest 順序以 CompressedSize 相鄰（§3）
 * - Algorithm：0 = 僅 zlib（wbits=15）、1 = lzma（本資料集未出現）、
 *   2 = XORCRCDecrypt 後 zlib（§4；KTDX.h:405,407 unpack-hack 開關）
 * - XORCRCDecrypt（KTDXCommonFunc.h，§5 已驗證）：
 *   金鑰 = LE((XOR_KEY{30,42,14,22,40} ^ XOR_KEY49)) 20 bytes（§5.1）、
 *   種子 = 成員名 tolow 的 wchar 低/高元組 + CompressedSize 最小長度編碼
 *   （★ 高位 0 不寫、最多 4 bytes，§5.4）、
 *   seed 段 CalculateWithoutEncrypt（不取補碼）、
 *   主體 CalculateAndDecrypt（b^0xFF 即 ~b）、金鑰 offset 由 seed 繼續不重置
 *   （§5.4 除錯心得）
 * - 對應工具：tools/kom_extract.py（本 repo，行為基準）
 *
 * WebGPU 對應（doc assets/01 §6 工具語意）：瀏覽器端 DecompressionStream
 * ('deflate' = zlib wbits=15) 取代 zlib.decompress；其餘純 CPU 直譯。
 */

// ---------------------------------------------------------------------------
// §5.1 金鑰 / CRC32 表（reflected poly 0xEDB88320，CRC_32.h 建表法）
// ---------------------------------------------------------------------------

export const XOR_KEYS = [0xcc3d4ffb, 0x593cdeaf, 0xcf4235de, 0xde34bd78, 0x52b34a75] as const;
export const XOR_KEY49 = 0x38d2dfa4;

/** 20-byte 金鑰：LE32(k ^ XOR_KEY49) 依序串接（doc §5.1） */
export const XOR_KEY_BYTES: Uint8Array = (() => {
  const key = new Uint8Array(20);
  XOR_KEYS.forEach((k, i) => {
    const v = (k ^ XOR_KEY49) >>> 0;
    key[i * 4] = v & 0xff;
    key[i * 4 + 1] = (v >>> 8) & 0xff;
    key[i * 4 + 2] = (v >>> 16) & 0xff;
    key[i * 4 + 3] = (v >>> 24) & 0xff;
  });
  return key;
})();

/** 標準 reflected CRC-32 表（工具/測試用：XORCRC 加解密共用） */
export const CRC32T: Uint32Array = (() => {
  const T = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let crc = i;
    for (let j = 0; j < 8; j++) {
      crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
    }
    T[i] = crc >>> 0;
  }
  return T;
})();

// ---------------------------------------------------------------------------
// Adler-32（Checksum = adler32(封裝 bytes)，doc §2/§6）
// ---------------------------------------------------------------------------

export function adler32(data: Uint8Array): number {
  let a = 1;
  let b = 0;
  let i = 0;
  const n = data.length;
  while (i < n) {
    const end = Math.min(i + 5552, n); // 5552：避免 a/b 溢位的安全塊界
    for (; i < end; i++) {
      a += data[i];
      b += a;
    }
    a %= 65521;
    b %= 65521;
  }
  return ((b << 16) | a) >>> 0;
}

// ---------------------------------------------------------------------------
// §5 XORCRCDecrypt（KTDXCommonFunc.h 直譯；行為 = tools/kom_extract.py）
// ---------------------------------------------------------------------------

export class KomError extends Error {}

/**
 * Algorithm 2 解密：種子（名 tolow wchar + csize 最小長度編碼）推進 CRC 與
 * key offset → 主體逐 byte CalculateAndDecrypt → 回傳 zlib stream。
 */
export function xorcrcDecrypt(data: Uint8Array, name: string, compressedSize: number): Uint8Array {
  // ── 種子（§5.2：最小長度編碼 ★ 高位 0 不寫） ──
  const pref: number[] = [];
  for (const ch of name) {
    const lo = ch.toLowerCase().codePointAt(0) ?? 0;
    pref.push(lo & 0xff);
    if (lo >> 8) pref.push((lo >> 8) & 0xff);
  }
  let s = compressedSize;
  for (let i = 0; i < 4; i++) {
    if (s === 0) break;
    pref.push(s & 0xff);
    s = Math.floor(s / 256);
  }
  let crc = 0xffffffff;
  let off = 0;
  for (const b of pref) {
    // CalculateWithoutEncrypt（不取補碼）
    crc = ((crc >>> 8) ^ CRC32T[(crc & 0xff) ^ b ^ XOR_KEY_BYTES[off]]) >>> 0;
    off = (off + 1) % 20;
  }

  // ── 主體（§5.3：offset 由 seed 繼續、不重置） ──
  const out = new Uint8Array(data.length);
  for (let i = 0; i < data.length; i++) {
    const ulComp = (crc & 0xff) ^ XOR_KEY_BYTES[off];
    off = (off + 1) % 20;
    const ulStored = data[i] ^ 0xff ^ ulComp;
    const ulEnc = CRC32T[ulStored & 0xff];
    out[i] = (ulEnc & 0xff) ^ ulComp;
    crc = ((crc >>> 8) ^ ((ulEnc & 0xffffff00) | ulStored)) >>> 0;
  }
  return out;
}

// ---------------------------------------------------------------------------
// §1/§2/§3 檔案結構與 manifest
// ---------------------------------------------------------------------------

export interface KomEntry {
  /** manifest 原名 */
  name: string;
  /** MakeUpperCase 查表鍵（doc §1） */
  key: string;
  /** 解壓後大小 */
  size: number;
  /** 磁碟佔用（含加密） */
  compressedSize: number;
  /** adler32(封裝 bytes)，8 位 hex → number */
  checksum: number;
  fileTime: string;
  algorithm: number;
  /** 資料區絕對偏移（72+xmlSize 起累計） */
  offset: number;
}

export interface KomArchive {
  version: string;
  /** version = str[23]*10 + str[25]（KGCMassFileManager 版本判定） */
  formatVersion: number;
  totalFiles: number;
  bCompressed: number;
  fileTime: number;
  xmlAdler32: number;
  xmlSize: number;
  entries: KomEntry[];
  /** uppercase key → entry */
  byName: Map<string, KomEntry>;
  /** 整包 bytes（payload 為其 subarray） */
  data: Uint8Array;
}

const FILE_RE =
  /<File Name="([^"]+)" Size="(\d+)" CompressedSize="(\d+)" Checksum="([^"]*)" FileTime="([^"]*)" Algorithm="(\d+)"/g;

/** LoadMassFile 直譯（KGCMassFileManager.cpp:110 + doc §1-§3） */
export function parseKom(src: Uint8Array): KomArchive {
  if (src.length < 72) throw new KomError('KOM: too short');
  let verEnd = 0;
  while (verEnd < 50 && src[verEnd] !== 0) verEnd++;
  let version = '';
  for (let i = 0; i < verEnd; i++) version += String.fromCharCode(src[i]); // latin1
  if (!version.startsWith('KOG GC TEAM MASSFILE')) {
    throw new KomError(`KOM: bad version string ${JSON.stringify(version)}`);
  }
  const dv = new DataView(src.buffer, src.byteOffset, src.byteLength);
  const totalFiles = dv.getUint32(52, true);
  const bCompressed = dv.getUint32(56, true);
  const fileTime = dv.getUint32(60, true);
  const xmlAdler32 = dv.getUint32(64, true);
  const xmlSize = dv.getUint32(68, true);
  if (72 + xmlSize > src.length) throw new KomError('KOM: xml out of range');
  const xmlBytes = src.subarray(72, 72 + xmlSize);
  const xml = new TextDecoder().decode(xmlBytes);

  const entries: KomEntry[] = [];
  FILE_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = FILE_RE.exec(xml)) !== null) {
    entries.push({
      name: m[1],
      key: m[1].toUpperCase(),
      size: Number(m[2]),
      compressedSize: Number(m[3]),
      checksum: parseInt(m[4], 16) >>> 0,
      fileTime: m[5],
      algorithm: Number(m[6]),
      offset: 0,
    });
  }
  if (entries.length !== totalFiles) {
    throw new KomError(`KOM: manifest count ${entries.length} != header ${totalFiles}`);
  }
  // §3：資料區相鄰排列
  let off = 72 + xmlSize;
  for (const e of entries) {
    e.offset = off;
    off += e.compressedSize;
  }
  if (off > src.length) throw new KomError('KOM: payload truncated');

  const byName = new Map<string, KomEntry>();
  for (const e of entries) byName.set(e.key, e); // MakeUpperCase（同名後者勝，與 map 行為一致）

  const formatVersion =
    verEnd > 25 ? Number(version.charCodeAt(23) - 48) * 10 + (version.charCodeAt(25) - 48) : 0;

  return {
    version,
    formatVersion,
    totalFiles,
    bCompressed,
    fileTime,
    xmlAdler32,
    xmlSize,
    entries,
    byName,
    data: src,
  };
}

// ---------------------------------------------------------------------------
// 提取（行為 = tools/kom_extract.py extract_member/extract_all §6 驗證語意）
// ---------------------------------------------------------------------------

/** zlib（wbits=15）解壓 —— 瀏覽器/Node 標準 DecompressionStream('deflate') */
export async function inflateZlib(data: Uint8Array): Promise<Uint8Array> {
  const ds = new DecompressionStream('deflate');
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(ds);
  const buf = await new Response(stream).arrayBuffer();
  return new Uint8Array(buf);
}

export interface ExtractOptions {
  /** 預設 true：adler32(stored)==Checksum 且 len(plain)==Size（§6） */
  verify?: boolean;
}

/**
 * 取單檔明文：名稱不分大小寫（MakeUpperCase）、查無回 null（python 同）。
 * Algorithm 0 → zlib；2 → XORCRCDecrypt → zlib；其餘 throw。
 */
export async function extractFile(
  kom: KomArchive,
  name: string,
  opts: ExtractOptions = {},
): Promise<Uint8Array | null> {
  const entry = kom.byName.get(name.toUpperCase()) ?? null;
  if (!entry) return null;
  const verify = opts.verify !== false;
  const stored = kom.data.subarray(entry.offset, entry.offset + entry.compressedSize);
  if (verify && adler32(stored) !== entry.checksum) {
    throw new KomError(`KOM: checksum mismatch ${entry.name}`);
  }
  let plain: Uint8Array;
  if (entry.algorithm === 0) {
    plain = await inflateZlib(stored);
  } else if (entry.algorithm === 2) {
    plain = await inflateZlib(xorcrcDecrypt(stored, entry.name, entry.compressedSize));
  } else {
    throw new KomError(`KOM: unknown algorithm ${entry.algorithm} for ${entry.name}`);
  }
  if (verify && plain.length !== entry.size) {
    throw new KomError(`KOM: size mismatch ${entry.name}: ${plain.length} != ${entry.size}`);
  }
  return plain;
}

/** 全量提取（§6：0 失敗語意）——回 {name → 明文} */
export async function extractAll(
  kom: KomArchive,
  opts: ExtractOptions = {},
): Promise<Map<string, Uint8Array>> {
  const out = new Map<string, Uint8Array>();
  for (const e of kom.entries) {
    const plain = await extractFile(kom, e.name, opts);
    if (plain) out.set(e.name, plain);
  }
  return out;
}
