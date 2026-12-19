/**
 * rendering/04 — TET 貼圖 UV 矩形（doc04 §9.1 KTETFormat 雙格式之二進位、§6 SetTex key）
 *
 * 來源行號（doc04 §9.1，KTDXDeviceTET_Preprocessing.h/.cpp）：
 * - OpenFile（cpp:19-62）：先試二進位、失敗回落 Lua 腳本（舊 .tet = lua）
 * - KTETFormatHeader（h:10-23）：#pragma pack(1)、
 *   DWORD m_dwMagic = 'TET '（KTET_FORMAT_MAGIC）、
 *   DWORD m_dwVersion = 0x0100、DWORD m_dwNumTextureUV
 * - 每筆（h:25-40）：DWORD keyOffset + KTETFormatTextureUV{
 *     D3DXVECTOR2 leftTop, rightBottom, leftBottom(-1,-1), rightTop(-1,-1), rectSize }
 *   → 4 + 5×8 = 44 bytes
 * - 驗證長度 = sizeof(Header) + num×(4+sizeof(UV))；
 *   key 字串表 GetString(dwOffset)：WORD 長度前綴 + bytes（cpp:57+）
 * - 載入路徑（KTDXDeviceTexture.cpp:178-210）：texture _Load 時取同名
 *   "<deviceID 去尾 3 字>TET" mass 檔 → 解析 → KEY → TEXTURE_UV map
 * - Lua 版（AddRect_LUA(key, lt, rt, lb, rb) / RotateRect_LUA）→ PostProcess
 *   匯出二進位（cpp:40-53, 751, 805）—— 本檔只做二進位（離線已匯出）。
 *
 * 用途（§6）：SetTex(file, key) 的 key → tga 內子矩形 UV → 2D 批次。
 */

export interface TetRect {
  key: string;
  /** UV 五元組（D3DXVECTOR2 依序） */
  leftTop: [number, number];
  rightBottom: [number, number];
  leftBottom: [number, number];
  rightTop: [number, number];
  rectSize: [number, number];
}

export const TET_MAGIC = 'TET ';
export const TET_VERSION = 0x0100;
const HEADER_SIZE = 12; // 3 × DWORD
const RECORD_SIZE = 4 + 5 * 8; // keyOffset + 5 × vec2f

/**
 * 解析二進位 TET → key → UV 矩形表。
 * 長度不足 / magic / version 不符 → throw（原碼 OpenFile 失敗回落 Lua，
 * port 端由呼叫端決定回落策略）。
 */
export function parseTET(src: ArrayBuffer | Uint8Array): Map<string, TetRect> {
  const bytes = src instanceof Uint8Array ? src : new Uint8Array(src);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.byteLength < HEADER_SIZE) throw new Error('TET: too short');
  const magic = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
  if (magic !== TET_MAGIC) throw new Error(`TET: bad magic ${JSON.stringify(magic)}`);
  const version = dv.getUint32(4, true);
  if (version !== TET_VERSION) throw new Error(`TET: bad version 0x${version.toString(16)}`);
  const num = dv.getUint32(8, true);
  if (bytes.byteLength < HEADER_SIZE + num * RECORD_SIZE) {
    throw new Error('TET: truncated records');
  }

  // 先收集記錄（keyOffset + UV），再讀字串表（keyOffset 指向 WORD 前綴字串）
  const out = new Map<string, TetRect>();
  const raw: { keyOffset: number; uv: Float64Array }[] = [];
  for (let i = 0; i < num; i++) {
    const off = HEADER_SIZE + i * RECORD_SIZE;
    const keyOffset = dv.getUint32(off, true);
    const uv: number[] = [];
    for (let v = 0; v < 10; v++) uv.push(dv.getFloat32(off + 4 + v * 4, true));
    raw.push({ keyOffset, uv: Float64Array.from(uv) });
  }
  for (const r of raw) {
    const key = readKey(bytes, r.keyOffset);
    out.set(key, {
      key,
      leftTop: [r.uv[0], r.uv[1]],
      rightBottom: [r.uv[2], r.uv[3]],
      leftBottom: [r.uv[4], r.uv[5]],
      rightTop: [r.uv[6], r.uv[7]],
      rectSize: [r.uv[8], r.uv[9]],
    });
  }
  return out;
}

/** GetString(dwOffset)：WORD 長度前綴 + bytes（cpp:57+） */
function readKey(bytes: Uint8Array, offset: number): string {
  if (offset + 2 > bytes.byteLength) throw new Error('TET: key offset OOB');
  const len = bytes[offset] | (bytes[offset + 1] << 8);
  if (offset + 2 + len > bytes.byteLength) throw new Error('TET: key length OOB');
  let s = '';
  for (let i = 0; i < len; i++) s += String.fromCharCode(bytes[offset + 2 + i]);
  return s;
}

/** 查 key → UV（§6 SetTex 第二參數；查無 → null） */
export function getTetRect(
  table: Map<string, TetRect>,
  key: string,
): TetRect | null {
  return table.get(key) ?? null;
}
