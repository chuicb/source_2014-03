#!/usr/bin/env python3
"""build_particle_atlas — 粒子貼圖 atlas band（⑫=B）

來源：GameMajorParticle*.txt 的 `Initial Texture = "X.dds"` → 真 .dds（KOM 內）
→ 解碼（uncompressed BGRA / DXT1 / DXT5，純 python）→ 打包 512×512 band PNG
   + atlas.json（id/name/rect）。id 從 256 起（0..255 留字元碼，doc05 §3）。

產出：
  port/public/data/particle/atlas.png   band（畫進字元 atlas 下半 512..1024）
  port/public/data/particle/atlas.json  { cells: [{id,name,x,y,w,h}] }（band 內座標）

用法：python3 tools/build_particle_atlas.py [--kom-glob DIR/*.kom ...]
預設搜尋 /tmp/els/kom/*.kom 與 port/public/data/*.kom。
"""
import argparse, glob, io, json, os, struct, sys, zlib

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from kom_extract import parse_kom, extract_member  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_DIR = os.path.join(ROOT, 'port', 'public', 'data', 'particle')
BAND = 512
FIRST_ID = 256

# demo + 常用（⑫=B 最小集：四 demo effectset 的序列貼圖；擴充=加行重跑）
DEMO_TEXTURES = [
    'smoke02.dds',            # Impact_UnHound_Elsword_Rolling_Smash01
    'ColorBallGray.dds',      # Light_Lire_SI_A_Nature_Force01
    'Ice_Crystal_Ring01.dds', # SpinLiner_ES_Windmill01 / _Fire_02
    'GroundShockWave02.dds',  # Ground_ShockWave_Elsword_Rolling_Smash01
]


# ---------------------------------------------------------------- DDS 解碼
def _decode_bc(data: bytes, w: int, h: int, mode: str) -> bytearray:
    """DXT1/DXT5 → RGBA（純 python；4×4 block）。mode: '1' | '5'"""
    out = bytearray(w * h * 4)
    bw = (w + 3) // 4
    bh = (h + 3) // 4
    off = 0
    for by in range(bh):
        for bx in range(bw):
            if mode == '5':
                a0, a1 = data[off], data[off + 1]
                abits = int.from_bytes(data[off + 2:off + 8], 'little')
                off += 8
                alpha = [a0, a1]
                if a0 > a1:
                    for i in range(1, 7):
                        alpha.append(((7 - i) * a0 + i * a1) // 7)
                else:
                    for i in range(1, 5):
                        alpha.append(((5 - i) * a0 + i * a1) // 5)
                    alpha += [0, 255]
                c0, c1 = struct.unpack_from('<HH', data, off)
                idx = int.from_bytes(data[off + 4:off + 8], 'little')
                off += 8
            else:  # DXT1
                a0, a1 = None, None
                c0, c1 = struct.unpack_from('<HH', data, off)
                idx = int.from_bytes(data[off + 4:off + 8], 'little')
                off += 8
                alpha = None
            def rgb565(c):
                r = ((c >> 11) & 0x1F) * 255 // 31
                g = ((c >> 5) & 0x3F) * 255 // 63
                b = (c & 0x1F) * 255 // 31
                return r, g, b
            palette = []
            if c0 > c1 or mode == '5':
                r0, g0, b0 = rgb565(c0)
                r1, g1, b1 = rgb565(c1)
                palette = [
                    (r0, g0, b0, 255), (r1, g1, b1, 255),
                    ((2 * r0 + r1) // 3, (2 * g0 + g1) // 3, (2 * b0 + b1) // 3, 255),
                    ((r0 + 2 * r1) // 3, (g0 + 2 * g1) // 3, (b0 + 2 * b1) // 3, 255),
                ]
            else:
                r0, g0, b0 = rgb565(c0)
                r1, g1, b1 = rgb565(c1)
                palette = [
                    (r0, g0, b0, 255), (r1, g1, b1, 255),
                    ((r0 + r1) // 2, (g0 + g1) // 2, (b0 + b1) // 2, 255),
                    (0, 0, 0, 0),
                ]
            for py in range(4):
                for px in range(4):
                    i = (idx >> (2 * (py * 4 + px))) & 3
                    r, g, b, a = palette[i]
                    if alpha is not None:
                        a = alpha[(abits >> (3 * (py * 4 + px))) & 7]
                    x = bx * 4 + px
                    y = by * 4 + py
                    if x < w and y < h:
                        p = (y * w + x) * 4
                        out[p] = r
                        out[p + 1] = g
                        out[p + 2] = b
                        out[p + 3] = a
    return out


def decode_dds(blob: bytes) -> tuple[int, int, bytearray]:
    assert blob[:4] == b'DDS ', 'not DDS'
    height, width = struct.unpack_from('<II', blob, 12)
    pfflags, fourcc = struct.unpack_from('<II', blob, 80)
    bits, = struct.unpack_from('<I', blob, 88)
    masks = struct.unpack_from('<IIII', blob, 92)  # R,G,B,A
    if pfflags & 0x4:  # FOURCC
        fc = fourcc.to_bytes(4, 'little').decode('latin1')
        if fc == 'DXT1':
            return width, height, _decode_bc(blob[128:], width, height, '1')
        if fc == 'DXT5':
            return width, height, _decode_bc(blob[128:], width, height, '5')
        raise ValueError(f'unsupported fourCC {fc!r}')
    if bits != 32:
        raise ValueError(f'unsupported bits {bits}')
    # uncompressed RGBA（masks → byte shift）；A 缺 = 255
    rmask, gmask, bmask, amask = masks
    def shift(m):
        # mask 最低位 = trailing zeros（R=0xff0000 → 16）
        return (m & -m).bit_length() - 1 if m else 0
    rs, gs, bs, as_ = shift(rmask), shift(gmask), shift(bmask), shift(amask)
    out = bytearray(width * height * 4)
    src = blob[128:128 + width * height * 4]
    for p in range(width * height):
        v = int.from_bytes(src[p * 4:p * 4 + 4], 'little')
        out[p * 4] = (v >> rs) & 0xFF if rmask else 0
        out[p * 4 + 1] = (v >> gs) & 0xFF if gmask else 0
        out[p * 4 + 2] = (v >> bs) & 0xFF if bmask else 0
        out[p * 4 + 3] = (v >> as_) & 0xFF if amask else 255
    return width, height, out


# ---------------------------------------------------------------- PNG 导出
def write_png(path: str, w: int, h: int, rgba: bytes) -> None:
    def chunk(tag: bytes, data: bytes) -> bytes:
        return (struct.pack('>I', len(data)) + tag + data
                + struct.pack('>I', zlib.crc32(tag + data) & 0xFFFFFFFF))
    raw = b''.join(b'\x00' + rgba[y * w * 4:(y + 1) * w * 4] for y in range(h))
    png = (b'\x89PNG\r\n\x1a\n'
           + chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 6, 0, 0, 0))
           + chunk(b'IDAT', zlib.compress(raw, 9))
           + chunk(b'IEND', b''))
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, 'wb') as f:
        f.write(png)


# ---------------------------------------------------------------- 打包
def find_dds(name: str, kom_index: list) -> bytes:
    ln = name.lower()
    for kom_path, files, data in kom_index:
        for f in files:
            if f['name'].lower() == ln:
                blob = extract_member(files, data, f['name'])
                if blob is None:
                    raise ValueError(f'extract failed {name} in {kom_path}')
                return blob
    raise FileNotFoundError(name)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument('--kom-glob', action='append', default=[],
                    help='重複指定；預設 /tmp/els/kom/*.kom + port/public/data/*.kom')
    args = ap.parse_args()
    globs = args.kom_glob or [
        '/tmp/els/kom/*.kom',
        os.path.join(ROOT, 'port', 'public', 'data', '*.kom'),
    ]
    kom_index = []
    for g in globs:
        for p in sorted(glob.glob(g)):
            try:
                ver, files, data = parse_kom(p)
                kom_index.append((p, files, data))
            except Exception as e:  # noqa: BLE001
                print(f'skip {p}: {e}', file=sys.stderr)
    if not kom_index:
        print('no KOM found', file=sys.stderr)
        return 1

    band = bytearray(BAND * BAND * 4)  # 透明底
    cells = []
    # 簡單 shelf packing：列優先，x 推進
    x = y = row_h = 0
    for tex in DEMO_TEXTURES:
        blob = find_dds(tex, kom_index)
        w, h, rgba = decode_dds(blob)
        if x + w > BAND:
            y += row_h
            x, row_h = 0, 0
        if y + h > BAND:
            raise ValueError(f'band overflow at {tex}')
        for row in range(h):
            dst = ((y + row) * BAND + x) * 4
            src = row * w * 4
            band[dst:dst + w * 4] = rgba[src:src + w * 4]
        cells.append({'id': FIRST_ID + len(cells), 'name': tex,
                      'x': x, 'y': y, 'w': w, 'h': h})
        print(f'  + {tex} {w}x{h} @({x},{y}) id={FIRST_ID + len(cells)}')
        x += w
        row_h = max(row_h, h)

    write_png(os.path.join(OUT_DIR, 'atlas.png'), BAND, BAND, bytes(band))
    with open(os.path.join(OUT_DIR, 'atlas.json'), 'w', encoding='utf-8') as f:
        json.dump({'band': BAND, 'firstId': FIRST_ID, 'cells': cells}, f,
                  ensure_ascii=False, indent=1)
    print(f'wrote {OUT_DIR}/atlas.png + atlas.json ({len(cells)} cells)')
    return 0


if __name__ == '__main__':
    sys.exit(main())
