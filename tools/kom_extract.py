#!/usr/bin/env python3
"""KOM V0.3 extractor (Elsword/GrandChase KOG GC TEAM MASSFILE V.0.3.)

Verified against source_2014-03:
  - header: version[50] @0, totalFiles UINT @52, bCompressed @56, filetime @60,
    adler32 @64, xmlSize UINT @68, XML manifest @72 (KGCMassFileManager.cpp LoadMassFile)
  - XML <File Name Size CompressedSize Checksum FileTime Algorithm/>
  - payloads: contiguous streams from 72+xmlSize, cumulative CompressedSize
  - Algorithm 0: raw zlib (deflate stream, wbits=15)
  - Algorithm 2: XORCRCDecrypt (KTDXCommonFunc.h, X2OPTIMIZE_ENFORCE_IMPORTANT_DATA_ENCRYPTION)
      key = LE bytes of (XOR_KEY{30,42,14,22,40} ^ XOR_KEY49), 20 bytes
      seed = lowercased filename (wchar low/high bytes) + minimal-LB size bytes of csize
      crc init 0xFFFFFFFF, key offset continues from seed into data phase
      per byte: ulComp=(crc^key); ulStored=b^0xFF^ulComp; out=(CRC32T[ulStored]^ulComp)&0xFF;
                crc=(crc>>8)^((CRC32T[ulStored]&0xFFFFFF00)|ulStored)
      then zlib
  - Checksum attr = adler32 of stored (encrypted/compressed) bytes
"""
import struct, zlib, re, os, sys

def _crc_table():
    T = [0]*256
    for i in range(256):
        crc = i
        for _ in range(8):
            crc = (0xEDB88320 ^ (crc >> 1)) if (crc & 1) else (crc >> 1)
        T[i] = crc
    return T

CRC32T = _crc_table()

XOR_KEYS = [0xcc3d4ffb, 0x593cdeaf, 0xcf4235de, 0xde34bd78, 0x52b34a75]  # XOR_KEY30,42,14,22,40
XOR_KEY49 = 0x38d2dfa4
KEY = b''.join(((k ^ XOR_KEY49) & 0xffffffff).to_bytes(4, 'little') for k in XOR_KEYS)  # 20 bytes

def xorcrc_decrypt(data: bytes, name: str, csize: int) -> bytes:
    pref = bytearray()
    for ch in name:
        lo = ord(ch.lower())
        pref.append(lo & 0xFF)
        if lo >> 8:
            pref.append((lo >> 8) & 0xFF)
    s = csize
    for _ in range(4):
        if s == 0:
            break
        pref.append(s & 0xFF)
        s >>= 8
    crc = 0xFFFFFFFF
    off = 0
    for b in pref:
        crc = ((crc >> 8) & 0xffffffff) ^ CRC32T[(crc & 0xFF) ^ b ^ KEY[off]]
        off = (off + 1) % 20
    out = bytearray(len(data))
    for i, b in enumerate(data):
        ulComp = (crc & 0xFF) ^ KEY[off]
        off = (off + 1) % 20
        ulStored = b ^ 0xFF ^ ulComp
        ulEnc = CRC32T[ulStored & 0xFF]
        out[i] = (ulEnc & 0xFF) ^ ulComp
        crc = ((crc >> 8) & 0xffffffff) ^ ((ulEnc & 0xFFFFFF00) | ulStored)
    return bytes(out)

# Check[Ssum]：本機 173 KOM 用 `Checksum=`；異版（如 1403 data048=550 筆）用
# `CheckSum=` — 兩格式實證並存，正則須通吃（A 類缺件補齊 recon 2026-12-20 抓）
FILE_RE = re.compile(
    r'<File Name="([^"]+)" Size="(\d+)" CompressedSize="(\d+)" Check[Ss]um="([^"]*)" FileTime="([^"]*)" Algorithm="(\d+)"')

def parse_kom(path):
    data = open(path, 'rb').read()
    ver = data[:50].split(b'\0')[0].decode('latin1')
    total, = struct.unpack_from('<I', data, 52)
    xml_size, = struct.unpack_from('<I', data, 68)
    xml = data[72:72 + xml_size].decode('utf-8', 'replace')
    files = []
    for m in FILE_RE.finditer(xml):
        files.append(dict(name=m.group(1), real=int(m.group(2)), csize=int(m.group(3)),
                          checksum=m.group(4), filetime=m.group(5), algo=int(m.group(6))))
    off = 72 + xml_size
    for f in files:
        f['abs'] = off
        off += f['csize']
    assert len(files) == total, (len(files), total)
    return ver, files, data

def extract_member(files, data, name):
    """name matched case-insensitively; returns plaintext bytes or None."""
    ln = name.lower()
    for f in files:
        if f['name'].lower() == ln:
            blob = data[f['abs']:f['abs'] + f['csize']]
            if f['algo'] == 0:
                return zlib.decompress(blob)
            if f['algo'] == 2:
                return zlib.decompress(xorcrc_decrypt(blob, f['name'], f['csize']))
            raise ValueError('unknown algorithm %d for %s' % (f['algo'], f['name']))
    return None

def extract_all(kom_path, out_dir, verify_checksum=True):
    ver, files, data = parse_kom(kom_path)
    os.makedirs(out_dir, exist_ok=True)
    ok = fail = 0
    for f in files:
        blob = data[f['abs']:f['abs'] + f['csize']]
        if verify_checksum and (zlib.adler32(blob) & 0xffffffff) != int(f['checksum'], 16):
            print('CHECKSUM MISMATCH', kom_path, f['name']); fail += 1; continue
        try:
            if f['algo'] == 0:
                plain = zlib.decompress(blob)
            elif f['algo'] == 2:
                plain = zlib.decompress(xorcrc_decrypt(blob, f['name'], f['csize']))
            else:
                raise ValueError('algo %d' % f['algo'])
            if len(plain) != f['real']:
                print('SIZE MISMATCH', f['name'], len(plain), f['real']); fail += 1; continue
            dst = os.path.join(out_dir, f['name'])
            os.makedirs(os.path.dirname(dst) or out_dir, exist_ok=True)
            with open(dst, 'wb') as fh:
                fh.write(plain)
            ok += 1
        except Exception as e:
            print('FAIL', f['name'], e); fail += 1
    return ok, fail

if __name__ == '__main__':
    kom = sys.argv[1]
    out = sys.argv[2]
    if len(sys.argv) > 3 and sys.argv[3] == '--one':
        ver, files, data = parse_kom(kom)
        plain = extract_member(files, data, sys.argv[4])
        open(out, 'wb').write(plain)
        print('wrote', out, len(plain))
    else:
        ok, fail = extract_all(kom, out)
        print('%s -> %d ok, %d fail' % (kom, ok, fail))
