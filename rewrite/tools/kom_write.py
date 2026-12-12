#!/usr/bin/env python3
"""KOM V0.3 packer — rebuild a massfile with replaced entries (A1 config patch).

Companion to kom.py (reader). Format facts verified against
kaze170/Els_HK_2014-03-13 data/*.kom:

  header[0:52]   magic "KOG GC TEAM MASSFILE V.0.3." (NUL-padded)
  header[52:56]  uint32 count hint (21 for datai015 — equals entry count)
  header[56:60]  uint32 flag (=1)
  header[60:64]  uint32 filetime (verbatim, preserved)
  header[64:68]  uint32 adler32(xml bytes)          <-- recomputed on write
  header[68:72]  uint32 headersize (exact xml length, no trailing NUL)
  xml            <?xml version="1.0"?><Files><File Name=".." Size=".."
                 CompressedSize=".." Checksum=".." FileTime=".."
                 Algorithm=".." /></Files>  (single attr order, self-closed)
  blocks         entry i at 72+headersize+sum(prev CompressedSize)

Per-entry: Checksum == FileTime == adler32(stored blob)  (verified on all
21 entries of datai015; the client's LoadMassFile parses only
Name/Size/CompressedSize and never verifies header adler32, but we keep
both fields exact anyway).

Algorithm 2 (scripts): stored = XORCRC(keyc_encode(zlib.compress(plain)))
with seed = lowercase-name bytes + LE compressed-size; kom.keyc_decode is
the inverse — keyc_encode below is its exact reverse (asserted unique via
round-trip in _selftest()).

Usage:
  from kom_write import KomWriter
  w = KomWriter('datai015.kom')
  w.replace('Config_HK_SERVICE.lua', new_plain_bytes)
  w.save('datai015.patched.kom')
"""
import re
import zlib

from kom import Kom, keyc_decode, CRC_T, KEY_C, M32


def keyc_encode(name, plain):
    """Inverse of kom.keyc_decode: zlib-compressed plain -> stored blob."""
    raw = zlib.compress(plain)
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
    # low byte of CRC_T must be a permutation for a unique inverse
    # decode side (kom.keyc_decode): stored = enc[i]^0xFF^comp,
    # out[i] = (CRC_T[stored] & 0xFF) ^ comp  where `out` is the zlib stream.
    # Here `raw` IS that zlib stream: find stored with
    # (CRC_T[stored] & 0xFF) == raw[i] ^ comp, then enc[i] = stored^0xFF^comp.
    out = bytearray(len(raw))
    for i in range(len(raw)):
        comp = (crc & 0xFF) ^ key[i % 20]
        target = raw[i] ^ comp
        stored = None
        for cand in range(256):
            if (CRC_T[cand] & 0xFF) == target:
                stored = cand
                break
        if stored is None:
            raise ValueError('keyc_encode: no inverse at %d' % i)
        out[i] = stored ^ 0xFF ^ comp
        crc = (crc >> 8) ^ ((CRC_T[stored] & 0xFFFFFF00) | stored)
    return bytes(out)


class KomWriter:
    def __init__(self, path):
        self.k = Kom(path)
        self.plain = {}       # name -> new plain bytes (replacements)
        self.dropped = set()

    def replace(self, name, plain):
        if not any(n == name for n, *_ in self.k.entries):
            raise KeyError(name)
        self.plain[name] = plain

    def _encode_entry(self, name, plain, algo):
        if algo == 2:
            return keyc_encode(name, plain)
        if algo == 0:
            return zlib.compress(plain)
        raise NotImplementedError('algo %d' % algo)

    def build(self):
        k = self.k
        # original xml + per-entry raws
        xml = k.data[72:72 + k.headersize]
        raws, attrs_changed = [], {}
        for name, off, csize, size, algo, cksum in k.entries:
            if name in self.plain:
                new_raw = self._encode_entry(name, self.plain[name], algo)
                raws.append(new_raw)
                attrs_changed[name] = (
                    b'Size="%d"' % len(self.plain[name]),
                    b'CompressedSize="%d"' % len(new_raw),
                    b'%08x' % (zlib.adler32(new_raw) & 0xFFFFFFFF),
                )
            else:
                raws.append(k.data[off:off + csize])
        # rewrite xml attrs for replaced entries (in place, same attr order)
        new_xml = xml
        if attrs_changed:
            def _fix(m):
                body = m.group(1)
                nm = re.search(rb'Name="([^"]*)"', body).group(1).decode()
                if nm not in attrs_changed:
                    return m.group(0)
                size_a, csize_a, ck_a = attrs_changed[nm]
                body = re.sub(rb'Size="\d+"', size_a, body, count=1)
                body = re.sub(rb'CompressedSize="\d+"', csize_a, body, count=1)
                body = re.sub(rb'Checksum="[0-9a-fA-F]+"',
                              b'Checksum="' + ck_a + b'"', body, count=1)
                # FileTime mirrors Checksum in this packer's output
                body = re.sub(rb'FileTime="[0-9a-fA-F]+"',
                              b'FileTime="' + ck_a + b'"', body, count=1)
                return b'<File ' + body + b'/>'
            new_xml = re.sub(rb'<File\s+([^>]*?)/?>', _fix, xml)
        header = bytearray(k.data[:72])
        adler = zlib.adler32(new_xml) & 0xFFFFFFFF
        header[64:68] = adler.to_bytes(4, 'little')
        header[68:72] = len(new_xml).to_bytes(4, 'little')
        return bytes(header) + new_xml + b''.join(raws)

    def save(self, path):
        blob = self.build()
        with open(path, 'wb') as f:
            f.write(blob)
        return len(blob)


def _selftest(path='datai015.kom'):
    """Round-trip: replace HK config with its own extracted bytes -> the
    rebuilt kom must read back identical AND every unchanged entry must be
    byte-identical to the source file."""
    import os
    cand = [path, '/tmp/a1/komscan/datai015.kom']
    src = next(p for p in cand if os.path.exists(p))
    k = Kom(src)
    w = KomWriter(src)
    plain = k.read('Config_HK_SERVICE.lua')
    w.replace('Config_HK_SERVICE.lua', plain)
    out = w.build()
    k2 = Kom.__new__(Kom)
    # re-init reader from bytes via temp
    import tempfile
    fd, tmp = tempfile.mkstemp(suffix='.kom')
    os.write(fd, out)
    os.close(fd)
    k2 = Kom(tmp)
    ok_plain = k2.read('Config_HK_SERVICE.lua') == plain
    # unchanged entries byte-identical
    ok_entries = all(
        k2.data[o2:o2 + c2] == k.data[o:o + c]
        for (n, o, c, *_), (n2, o2, c2, *_) in zip(k.entries, k2.entries)
        if n != 'Config_HK_SERVICE.lua'
    )
    os.unlink(tmp)
    # xml must stay libxml-well-formed (the client parses with xmlReadMemory)
    import xml.etree.ElementTree as ET
    hs2 = int.from_bytes(out[68:72], 'little')
    try:
        root = ET.fromstring(out[72:72 + hs2])
        ok_xml = (root.tag == 'Files' and len(root) == len(k.entries)
                  and all(f.get('Name') and f.get('CompressedSize')
                          for f in root))
    except ET.ParseError:
        ok_xml = False
    # keyc round-trip on a fresh payload (keyc_decode yields the zlib
    # stream — decompression is Kom.read's job)
    probe = b'g_pMain:SetClientVersion_LUA("V4.0313.7")\n' * 7
    rt = zlib.decompress(
        keyc_decode('Config_HK_SERVICE.lua',
                    keyc_encode('Config_HK_SERVICE.lua', probe))) == probe
    print('selftest: plain_ok=%s unchanged_entries_ok=%s xml_ok=%s '
          'keyc_roundtrip=%s'
          % (ok_plain, ok_entries, ok_xml, rt))
    return ok_plain and ok_entries and ok_xml and rt


if __name__ == '__main__':
    import sys
    if len(sys.argv) > 1 and sys.argv[1] == 'selftest':
        sys.exit(0 if _selftest() else 1)
    print(__doc__)
