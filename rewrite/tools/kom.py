#!/usr/bin/env python3
"""KOM V0.3 unpacker (KOG GC TEAM MASSFILE V.0.3.)

Format (from X2ChinaLauncher/kom.cpp + X2KomFileViewer/X2KomFileManager.cpp):
  [0:52]   magic "KOG GC TEAM MASSFILE V.0.3." (NUL-padded)
  [52:56]  uint32 size        (file count hint; unused for V0.3)
  [56:60]  uint32 compressed  (flag)
  [60:64]  uint32 filetime
  [64:68]  uint32 adler32
  [68:72]  uint32 headersize
  [72:72+headersize]  XML: <Files><File Name=.. Checksum=.. CompressedSize=..
                                 Size=.. Algorithm=.. FileTime=../></Files>
  data blocks follow sequentially: block i at 72+headersize+sum(preceding
  CompressedSize), length CompressedSize.
  Algorithm 0 = inflate (zlib), 1 = lzma (unsupported here).

Usage:
  kom.py list   file.kom [glob]
  kom.py x      file.kom entry_name out_path
  kom.py xmatch file.kom glob out_dir   (extract all name matches)
"""
import sys
import zlib
import re
import os

# ---- XOR-CRC stream cipher (KOM V.0.3 Algorithm=2) ------------------------
# Ported from the repo's own client: KTDXLIB/KTDXCommonFunc.h XORCRCDecrypt
# (X2OPTIMIZE_ENFORCE_IMPORTANT_DATA_ENCRYPTION), keys XOR_KEY30/42/14/22/40
# each XOR XOR_KEY49, little-endian.  (pftmclub/els0114_new junekom.py has
# the same algorithm with the June-2017 key set — different constants.)
import struct as _struct

_XOR_KEYS = (0xCC3D4FFB, 0x593CDEAF, 0xCF4235DE, 0xDE34BD78, 0x52B34A75)
_XOR_KEY49 = 0x38D2DFA4
KEY_C = b''.join(_struct.pack('<I', k ^ _XOR_KEY49) for k in _XOR_KEYS)
CRC_T = []
for _i in range(256):
    _c = _i
    for _ in range(8):
        _c = (_c >> 1) ^ 0xEDB88320 if _c & 1 else _c >> 1
    CRC_T.append(_c)
M32 = 0xFFFFFFFF


def keyc_decode(name, raw):
    """V.0.3 Algorithm=2: XORCRCDecrypt (plain seed loop, no trailer).

    `name` = lowercase file name (basename; ASCII, 2 bytes/char when the
    wide char has a nonzero high byte), seed = name bytes + little-endian
    compressed size (max 4 bytes), then CRC-over-seed with the rotating
    XOR key, then per-byte decrypt.
    """
    seed = bytearray()
    for ch in name[:260]:
        c = ord(ch.lower()) if ch.isascii() else ord(ch)
        seed.append(c & 0xFF)
        if c >> 8:
            seed.append((c >> 8) & 0xFF)
    s = len(raw)
    for _ in range(4):
        if not s:
            break
        seed.append(s & 0xFF)
        s >>= 8
    crc, idx = M32, 0
    for b in seed:
        crc = (crc >> 8) ^ CRC_T[(crc & 0xFF) ^ b ^ KEY_C[idx]]
        idx = (idx + 1) % 20
    rot = idx % 20
    key = KEY_C[rot:] + KEY_C[:rot]
    out = bytearray(len(raw))
    for i in range(len(raw)):
        comp = (crc & 0xFF) ^ key[i % 20]
        stored = raw[i] ^ 0xFF ^ comp
        enc = CRC_T[stored]
        out[i] = (enc & 0xFF) ^ comp
        crc = (crc >> 8) ^ ((enc & 0xFFFFFF00) | stored)
    return bytes(out)


class Kom:
    def __init__(self, path):
        self.path = path
        with open(path, 'rb') as f:
            self.data = f.read()
        magic = self.data[:52].split(b'\0')[0]
        if magic != b'KOG GC TEAM MASSFILE V.0.3.':
            raise ValueError('not KOM V0.3: %r' % magic)
        self.filetime, self.adler32, self.headersize = (
            int.from_bytes(self.data[60:64], 'little'),
            int.from_bytes(self.data[64:68], 'little'),
            int.from_bytes(self.data[68:72], 'little'))
        xml = self.data[72:72 + self.headersize].decode('utf-8', 'replace')
        self.base = 72 + self.headersize
        self.entries = []  # (name, offset, csize, size, algo, checksum)
        off = self.base
        for m in re.finditer(r'<File\s+([^>]*?)/?>', xml):
            attrs = dict(re.findall(r'(\w+)="([^"]*)"', m.group(1)))
            name = attrs.get('Name', '')
            csize = int(attrs.get('CompressedSize', 0))
            size = int(attrs.get('Size', 0))
            algo = int(attrs.get('Algorithm', 0))
            cksum = attrs.get('Checksum', '0')
            self.entries.append((name, off, csize, size, algo, cksum))
            off += csize

    def read(self, name):
        for n, off, csize, size, algo, _ in self.entries:
            if n == name:
                blob = self.data[off:off + csize]
                if algo == 0:
                    try:
                        return zlib.decompress(blob)
                    except zlib.error:
                        # raw deflate fallback
                        return zlib.decompress(blob, -15)
                if algo == 2:
                    # key-C XOR-CRC decrypt, then zlib
                    return zlib.decompress(keyc_decode(name, blob))
                if algo == 1:
                    import lzma
                    return lzma.decompress(blob, format=lzma.FORMAT_ALONE)
                raise NotImplementedError('algorithm %d' % algo)
        raise KeyError(name)

    def names(self, glob=None):
        import fnmatch
        for n, *_ in self.entries:
            if glob is None or fnmatch.fnmatch(n.lower(), glob.lower()):
                yield n


def main():
    if len(sys.argv) < 3:
        print(__doc__)
        return 2
    cmd, path = sys.argv[1], sys.argv[2]
    k = Kom(path)
    if cmd == 'list':
        pat = sys.argv[3] if len(sys.argv) > 3 else None
        for n in k.names(pat):
            print(n)
    elif cmd == 'x':
        name, out = sys.argv[3], sys.argv[4]
        blob = k.read(name)
        os.makedirs(os.path.dirname(out) or '.', exist_ok=True)
        with open(out, 'wb') as f:
            f.write(blob)
        print('%s -> %s (%d bytes)' % (name, out, len(blob)))
    elif cmd == 'xmatch':
        pat, outdir = sys.argv[3], sys.argv[4]
        os.makedirs(outdir, exist_ok=True)
        count = 0
        for n in k.names(pat):
            blob = k.read(n)
            safe = n.replace('/', '_').replace('\\', '_')
            with open(os.path.join(outdir, safe), 'wb') as f:
                f.write(blob)
            count += 1
        print('extracted %d entries' % count)
    else:
        print('unknown cmd', cmd)
        return 2
    return 0


if __name__ == '__main__':
    sys.exit(main())
