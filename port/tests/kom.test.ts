import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deflateSync } from 'node:zlib';
import {
  parseKom,
  extractFile,
  extractAll,
  adler32,
  xorcrcDecrypt,
  inflateZlib,
  KomError,
  CRC32T,
  XOR_KEY_BYTES,
} from '../src/core/kom.js';

// ---------------------------------------------------------------------------
// fixture：合成 KOM（行為基準 = tools/kom_extract.py）
// ---------------------------------------------------------------------------

/** XORCRC 加密（decrypt 反向；種子/輪轉同 doc §5.2-§5.3） */
function xorcrcEncrypt(plain: Uint8Array, name: string, csize: number): Uint8Array {
  // f(x) = CRC32T[x] & 0xFF 的反查（解密: out = f(ulStored) ^ ulComp）
  const rev = new Uint8Array(256).fill(0xff);
  for (let x = 0; x < 256; x++) rev[CRC32T[x] & 0xff] = x;
  const pref: number[] = [];
  for (const ch of name) {
    const lo = ch.toLowerCase().codePointAt(0) ?? 0;
    pref.push(lo & 0xff);
    if (lo >> 8) pref.push((lo >> 8) & 0xff);
  }
  let s = csize;
  for (let i = 0; i < 4; i++) {
    if (s === 0) break;
    pref.push(s & 0xff);
    s = Math.floor(s / 256);
  }
  let crc = 0xffffffff;
  let off = 0;
  for (const b of pref) {
    crc = ((crc >>> 8) ^ CRC32T[(crc & 0xff) ^ b ^ XOR_KEY_BYTES[off]]) >>> 0;
    off = (off + 1) % 20;
  }
  const out = new Uint8Array(plain.length);
  for (let i = 0; i < plain.length; i++) {
    const ulComp = (crc & 0xff) ^ XOR_KEY_BYTES[off];
    off = (off + 1) % 20;
    const target = plain[i] ^ ulComp; // 必須 = CRC32T[ulStored] & 0xFF
    const ulStored = rev[target];
    assert.notEqual(ulStored, 0xff, 'reverse map hole');
    out[i] = ulStored ^ 0xff ^ ulComp;
    const ulEnc = CRC32T[ulStored];
    crc = ((crc >>> 8) ^ ((ulEnc & 0xffffff00) | ulStored)) >>> 0;
  }
  return out;
}

interface Member {
  name: string;
  plain: Uint8Array;
  algorithm: 0 | 2;
}

function buildKom(members: Member[]): Uint8Array {
  const recs = members.map((m) => {
    const z = new Uint8Array(deflateSync(m.plain));
    const stored = m.algorithm === 2 ? xorcrcEncrypt(z, m.name, z.length) : z;
    return {
      name: m.name,
      size: m.plain.length,
      csize: stored.length,
      checksum: adler32(stored).toString(16).padStart(8, '0'),
      algo: m.algorithm,
      stored,
    };
  });
  let xml = '<?xml version="1.0"?>\r\n<Files>\r\n';
  for (const r of recs) {
    xml += `  <File Name="${r.name}" Size="${r.size}" CompressedSize="${r.csize}" Checksum="${r.checksum}" FileTime="00000000" Algorithm="${r.algo}" />\r\n`;
  }
  xml += '</Files>\r\n';
  const xmlBytes = new TextEncoder().encode(xml);
  let payload = 0;
  for (const r of recs) payload += r.csize;
  const out = new Uint8Array(72 + xmlBytes.length + payload);
  const dv = new DataView(out.buffer);
  const ver = 'KOG GC TEAM MASSFILE V.0.3.'; // 27 bytes；其餘 0 結尾
  for (let i = 0; i < ver.length; i++) out[i] = ver.charCodeAt(i);
  dv.setUint32(52, recs.length, true);
  dv.setUint32(56, 1, true);
  dv.setUint32(60, 0x11223344, true);
  dv.setUint32(64, adler32(xmlBytes) >>> 0, true);
  dv.setUint32(68, xmlBytes.length, true);
  out.set(xmlBytes, 72);
  let off = 72 + xmlBytes.length;
  for (const r of recs) {
    out.set(r.stored, off);
    off += r.csize;
  }
  return out;
}

const enc = (s: string) => new TextEncoder().encode(s);
const dec = (b: Uint8Array) => new TextDecoder().decode(b);

// ---------------------------------------------------------------------------

test('adler32 經典向量（doc §2 Checksum 語意）', () => {
  assert.equal(adler32(enc('Wikipedia')), 0x11e60398);
  assert.equal(adler32(new Uint8Array(0)), 1); // a 初值 1（Adler 慣例）
  assert.equal(adler32(new Uint8Array([1])), 0x00020002); // a=1+1=2, b=0+2=2
});

test('parseKom：header/XML/資料區累計偏移/formatVersion（§1-§3）', () => {
  const a = buildKom([
    { name: 'hello.lua', plain: enc('return 1\n'.repeat(50)), algorithm: 0 },
    { name: 'PC_A.dds', plain: new Uint8Array(300).fill(0xab), algorithm: 2 },
    { name: 'map.txt', plain: enc('地形資料 map map map'), algorithm: 0 },
  ]);
  const kom = parseKom(a);
  assert.ok(kom.version.startsWith('KOG GC TEAM MASSFILE V.0.3.'));
  assert.equal(kom.formatVersion, 3); // str[23]*10 + str[25]（KGCMassFileManager）
  assert.equal(kom.totalFiles, 3);
  assert.equal(kom.bCompressed, 1);
  assert.equal(kom.fileTime, 0x11223344);
  assert.equal(kom.entries.length, 3);
  // 資料區累計偏移
  const start = 72 + kom.xmlSize;
  assert.equal(kom.entries[0].offset, start);
  assert.equal(kom.entries[1].offset, start + kom.entries[0].compressedSize);
  assert.equal(
    kom.entries[2].offset,
    start + kom.entries[0].compressedSize + kom.entries[1].compressedSize,
  );
  // MakeUpperCase 查表（§1）
  assert.equal(kom.byName.get('HELLO.LUA')!.name, 'hello.lua');
  assert.equal(kom.byName.get('PC_A.DDS')!.algorithm, 2); // 鍵一律大寫（MakeUpperCase）
  // XML adler32 欄位（§1 @64）
  const xmlBytes = a.subarray(72, 72 + kom.xmlSize);
  assert.equal(adler32(xmlBytes), kom.xmlAdler32);
  // 數量不符 → throw
  const bad = a.slice();
  new DataView(bad.buffer).setUint32(52, 99, true);
  assert.throws(() => parseKom(bad), KomError);
  // 壞版本字串 → throw
  const bad2 = a.slice();
  bad2[0] = 0x58; // 'X'
  assert.throws(() => parseKOMGuard(bad2), /version/);
});

function parseKOMGuard(b: Uint8Array): unknown {
  return parseKom(b);
}

test('extract algo0：zlib round-trip + adler/size 驗證 + 查無回 null（§6）', async () => {
  const plain = 'local x = 0\nfor i=1,100 do x = x + i end\nreturn x\n';
  const kom = parseKom(buildKom([{ name: 'calc.lua', plain: enc(plain), algorithm: 0 }]));
  const got = await extractFile(kom, 'CALC.LUA'); // 大小寫不敏感
  assert.ok(got);
  assert.equal(dec(got!), plain);
  assert.equal(await extractFile(kom, 'missing.lua'), null);

  // 竄改封裝 bytes → adler32 不符 → throw（§2 Checksum 對封裝 bytes）
  const raw = buildKom([{ name: 'calc.lua', plain: enc(plain), algorithm: 0 }]);
  raw[raw.length - 1] ^= 0xff;
  const kom2 = parseKom(raw);
  await assert.rejects(() => extractFile(kom2, 'calc.lua'), /checksum/);
  // verify:false 跳過（仍會因 zlib 損毀失敗 —— 改動非資料區尾端無妨？用另一種：Size 錯誤）
  const raw3 = buildKom([{ name: 'calc.lua', plain: enc(plain), algorithm: 0 }]);
  // 改 manifest Size（解壓後長度宣告錯）→ size mismatch
  const xmlStr = dec(raw3.subarray(72, 72 + new DataView(raw3.buffer).getUint32(68, true)));
  const wrong = xmlStr.replace(`Size="${plain.length}"`, `Size="${plain.length + 7}"`);
  const wrongBytes = new TextEncoder().encode(wrong);
  const out = new Uint8Array(72 + wrongBytes.length + (raw3.length - 72 - xmlStr.length));
  out.set(raw3.subarray(0, 72), 0);
  new DataView(out.buffer).setUint32(68, wrongBytes.length, true);
  out.set(wrongBytes, 72);
  out.set(raw3.subarray(72 + xmlStr.length), 72 + wrongBytes.length);
  const kom3 = parseKom(out);
  await assert.rejects(() => extractFile(kom3, 'calc.lua'), /size mismatch/);
});

test('extract algo2：XORCRCDecrypt → zlib round-trip（doc §5 全鏈）', async () => {
  const text = 'KOM 加密成員測試 — 2014-01-17 unpack-hack 防護\n'.repeat(20);
  const bin = new Uint8Array(512);
  for (let i = 0; i < bin.length; i++) bin[i] = (i * 37 + 11) & 0xff;
  const kom = parseKom(
    buildKom([
      { name: 'Encrypted_Lua.lua', plain: enc(text), algorithm: 2 },
      { name: 'tex.tga', plain: bin, algorithm: 2 },
      { name: 'plain.txt', plain: enc('raw'), algorithm: 0 },
    ]),
  );
  const got1 = await extractFile(kom, 'encrypted_lua.lua');
  assert.equal(dec(got1!), text);
  const got2 = await extractFile(kom, 'TEX.TGA');
  assert.deepEqual(got2!, bin);
  const got3 = await extractFile(kom, 'plain.txt');
  assert.equal(dec(got3!), 'raw');
  // 金鑰 offset 由 seed 繼續（doc §5.4）：decrypt(encrypt(x)) == x 已由上 round-trip 蓋章
  // 全量
  const all = await extractAll(kom);
  assert.equal(all.size, 3);
});

test('xorcrcDecrypt 種子規則：csize 最小長度編碼 + 名 tolow（§5.2/§5.4）', () => {
  // 同名同 csize → 相同輸出（決定性）
  const z = new Uint8Array(deflateSync(enc('seed test '.repeat(30))));
  const e = xorcrcEncrypt(z, 'File_Name.TXT', z.length);
  const d1 = xorcrcDecrypt(e, 'file_name.txt', z.length); // tolower 等價
  const d2 = xorcrcDecrypt(e, 'FILE_NAME.TXT', z.length);
  assert.deepEqual(d1, z);
  assert.deepEqual(d2, z);
  // 高元組（非 ASCII 名）：種子含 2-byte wchar
  const e2 = xorcrcEncrypt(z, '檔案.txt', z.length);
  assert.deepEqual(xorcrcDecrypt(e2, '檔案.txt', z.length), z);
  // csize 變 → 種子變 → 解不出（等同不同檔）
  const wrong = xorcrcDecrypt(e, 'File_Name.TXT', z.length + 1);
  assert.notDeepEqual(wrong, z);
});

test("inflateZlib：DecompressionStream('deflate') = zlib wbits=15", async () => {
  const plain = enc('The quick brown fox jumps over the lazy dog'.repeat(10));
  const z = new Uint8Array(deflateSync(plain));
  const out = await inflateZlib(z);
  assert.deepEqual(out, plain);
  // 對非 zlib 應拒（DeflateStream error）
  await assert.rejects(() => inflateZlib(new Uint8Array([1, 2, 3, 4, 5])));
});

test('extractAll 混合庫：0 失敗 + 回傳鍵為 manifest 原名', async () => {
  const members: Member[] = [];
  for (let i = 0; i < 10; i++) {
    members.push({
      name: `data_${i}.lua`,
      plain: enc(`-- content ${i}\n`.repeat(10 + i)),
      algorithm: i % 2 === 0 ? 0 : 2,
    });
  }
  const kom = parseKom(buildKom(members));
  const all = await extractAll(kom);
  assert.equal(all.size, 10);
  for (let i = 0; i < 10; i++) {
    assert.equal(dec(all.get(`data_${i}.lua`)!), `-- content ${i}\n`.repeat(10 + i));
  }
});
