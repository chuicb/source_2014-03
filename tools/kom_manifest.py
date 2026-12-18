#!/usr/bin/env python3
"""KOM V0.3 manifest-only scanner: reads header + XML only (no payload).

Usage: kom_manifest.py <kom> [--tsv]
Output: per-file Name/Size/CompressedSize/Algorithm + extension census.
Header layout (KGCMassFileManager.cpp LoadMassFile): version[50] @0,
totalFiles UINT @52, bCompressed @56, filetime @60, adler32 @64,
xmlSize UINT @68, XML manifest @72.
"""
import struct, re, sys, collections, os

def scan(path):
    with open(path, 'rb') as f:
        head = f.read(72)
        if len(head) < 72:
            raise ValueError('too short')
        ver = head[:50].split(b'\x00')[0].decode('latin1', 'replace')
        total, bcomp, ftime, adler, xmlsize = struct.unpack('<IIIII', head[52:72])
        xml = f.read(xmlsize).decode('utf-8', 'replace')
    files = re.findall(
        r'<File\s+Name="([^"]*)"\s+Size="(\d+)"\s+CompressedSize="(\d+)"'
        r'\s+Checksum="([0-9a-fA-F]+)"\s+FileTime="([0-9a-fA-F]+)"'
        r'\s+Algorithm="(\d+)"',
        xml)
    return ver, total, bcomp, files

if __name__ == '__main__':
    path = sys.argv[1]
    ver, total, bcomp, files = scan(path)
    if '--tsv' in sys.argv:
        for name, size, csize, ck, ft, algo in files:
            print(f'{name}\t{size}\t{csize}\t{algo}')
    else:
        ext = collections.Counter(os.path.splitext(n)[1].lower() for n, *_ in files)
        print(f'{os.path.basename(path)}: ver={ver!r} total={total} '
              f'bCompressed={bcomp} entries={len(files)}')
        print('  ext:', ', '.join(f'{e or "(none)"}:{c}' for e, c in ext.most_common(15)))
        big = sorted(((int(s), n) for n, s, *_ in files), reverse=True)[:5]
        print('  biggest:', ', '.join(f'{n}({s//1024}KB)' for s, n in big))
