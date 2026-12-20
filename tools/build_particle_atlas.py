#!/usr/bin/env python3
"""build_particle_atlas — 粒子貼圖 atlas（⑫=B；全24檔擴充 2026-12-18 v3）

來源：port/public/data/particle/ 的 **24 個粒子腳本**（GameMajorParticle
+ 2..23 + GameMinor；先跑 tools/extract_particle_scripts.py）全量
`Texture = "X.dds"/"X.tga"` → 真檔（173 KOM 搜尋）→ 解碼（uncompressed
BGRA / DXT1 / DXT3 / DXT5 / TGA type2，純 python）→ **>128² 降採樣
（box filter）** → shelf 打包 **寬畫布 2048×H**（v2 單欄 512 寬裝不下
1006 貼圖 ≈12M px；寬版 2048 → H≤7168 ✓）PNG + atlas.json。
id 從 256 起（0..255 留字元碼，doc05 §3）。

產出：
  port/public/data/particle/atlas.png   2048×H（畫進字元 atlas 下半 BAND_Y）
  port/public/data/particle/atlas.json
    { w: 2048, h: N, firstId: 256, cells: [{id,name,x,y,w,h}] }
    （x/y 為粒子區座標；x+w ≤ 2048、y+h ≤ h ≤ 7168 —— 配合 picchar
     ATLAS.SIZE=2048、ATLAS.HEIGHT=7680=BAND_Y512+7168；溢出 → assert）

用法：python3 tools/build_particle_atlas.py [--kom-glob DIR/*.kom ...]
預設搜尋 /tmp/els/kom/*.kom 與 port/public/data/*.kom。
"""
import argparse, glob, io, json, os, re, struct, sys, zlib

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from kom_extract import parse_kom, extract_member  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_DIR = os.path.join(ROOT, 'port', 'public', 'data', 'particle')
WIDTH = 2048         # 粒子區寬（= ATLAS.SIZE；glyph 佔左上 512×512）
FIRST_ID = 256
MAX_CAP = 128        # 邊長上限（>此值 box 降採樣）
MAX_REGION_H = 7168  # 粒子區高上限（= ATLAS.HEIGHT 7680 − BAND_Y 512）

# cpp X2Game.cpp:1579-1625 載入順序（與 main.ts 載入鏈一致）
SCRIPT_FILES = (['GameMajorParticle.txt']
                + [f'GameMajorParticle{i}.txt' for i in range(2, 24)]
                + ['GameMinorParticle.txt'])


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
            elif mode == '3':
                # DXT3：8B 顯式4-bit alpha + DXT1 色塊（色調規則同 DXT1）
                abits = int.from_bytes(data[off:off + 8], 'little')
                off += 8
                alpha = None  # 逐像素 4bit（下方用 abits）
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
            if c0 > c1 or mode in ('5', '3'):  # DXT3/5 色塊恆4-color模式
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
                    if mode == '5' and alpha is not None:
                        a = alpha[(abits >> (3 * (py * 4 + px))) & 7]
                    elif mode == '3':
                        a = ((abits >> (4 * (py * 4 + px))) & 0xF) * 17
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
        if fc == 'DXT3':
            return width, height, _decode_bc(blob[128:], width, height, '3')
        raise ValueError(f'unsupported fourCC {fc!r}')
    if bits not in (24, 32):
        raise ValueError(f'unsupported bits {bits}')
    # uncompressed BGRA（masks → byte shift）；A 缺 = 255（24bpp 無 A 欄）
    rmask, gmask, bmask, amask = masks
    def shift(m):
        # mask 最低位 = trailing zeros（R=0xff0000 → 16）
        return (m & -m).bit_length() - 1 if m else 0
    rs, gs, bs, as_ = shift(rmask), shift(gmask), shift(bmask), shift(amask)
    stride = bits // 8
    out = bytearray(width * height * 4)
    src = blob[128:128 + width * height * stride]
    for p in range(width * height):
        v = int.from_bytes(src[p * stride:p * stride + stride], 'little')
        out[p * 4] = (v >> rs) & 0xFF if rmask else 0
        out[p * 4 + 1] = (v >> gs) & 0xFF if gmask else 0
        out[p * 4 + 2] = (v >> bs) & 0xFF if bmask else 0
        out[p * 4 + 3] = (v >> as_) & 0xFF if amask else 255
    return width, height, out


def decode_tga(blob: bytes) -> tuple[int, int, bytearray]:
    """TGA truecolor type2（raw）/ type10（RLE）24/32bpp；
    desc bit5=0 → 底起列需翻轉（extract_xmesh.py 同規則）"""
    imgtype = blob[2]
    if imgtype not in (2, 10):
        raise ValueError(f'unsupported tga type {imgtype}')
    width, height = struct.unpack_from('<HH', blob, 12)
    bpp = blob[16]
    desc = blob[17]
    if bpp not in (16, 24, 32):
        raise ValueError(f'unsupported tga bpp {bpp}')
    stride = bpp // 8
    idlen = blob[0]
    src = blob[18 + idlen:]
    px_count = width * height
    # 解出 packed 串（raw 直讀；RLE 逐包）
    raw = bytearray(px_count * stride)
    if imgtype == 2:
        raw[:] = src[:px_count * stride]
    else:  # type10 RLE：packet header bit7=run、count=(b&0x7f)+1
        pos = 0
        outp = 0
        while outp < px_count * stride:
            hdr = src[pos]
            pos += 1
            count = (hdr & 0x7F) + 1
            if hdr & 0x80:  # run：1 像素重複
                px = src[pos:pos + stride]
                pos += stride
                for _ in range(count):
                    raw[outp:outp + stride] = px
                    outp += stride
            else:  # raw：count 個像素
                n = count * stride
                raw[outp:outp + n] = src[pos:pos + n]
                pos += n
                outp += n
    out = bytearray(px_count * 4)
    bottom_up = (desc & 0x20) == 0
    for y in range(height):
        sy = (height - 1 - y) if bottom_up else y
        for x in range(width):
            s = (sy * width + x) * stride
            d = (y * width + x) * 4
            if stride == 2:  # 16bpp RGB555（+attr bit 不作 alpha；恆不透明）
                v = raw[s] | (raw[s + 1] << 8)
                out[d] = ((v >> 10) & 31) * 255 // 31
                out[d + 1] = ((v >> 5) & 31) * 255 // 31
                out[d + 2] = (v & 31) * 255 // 31
                out[d + 3] = 255
            else:
                out[d] = raw[s + 2]      # BGR(A) → RGB(A)
                out[d + 1] = raw[s + 1]
                out[d + 2] = raw[s]
                out[d + 3] = raw[s + 3] if stride == 4 else 255
    return width, height, out


def downscale(rgba: bytearray, w: int, h: int, cap: int) -> tuple[int, int, bytearray]:
    """邊長 > cap → box filter 降採樣到 cap 內（保持比例，取 ≤cap 的2冪）"""
    if w <= cap and h <= cap:
        return w, h, rgba
    scale = max(w, h) / cap
    nw = max(1, int(w / scale))
    nh = max(1, int(h / scale))
    out = bytearray(nw * nh * 4)
    for y in range(nh):
        y0 = int(y * h / nh)
        y1 = max(y0 + 1, int((y + 1) * h / nh))
        for x in range(nw):
            x0 = int(x * w / nw)
            x1 = max(x0 + 1, int((x + 1) * w / nw))
            r = g = b = a = 0
            n = 0
            for yy in range(y0, y1):
                for xx in range(x0, x1):
                    p = (yy * w + xx) * 4
                    r += rgba[p]
                    g += rgba[p + 1]
                    b += rgba[p + 2]
                    a += rgba[p + 3]
                    n += 1
            d = (y * nw + x) * 4
            out[d] = r // n
            out[d + 1] = g // n
            out[d + 2] = b // n
            out[d + 3] = a // n
    return nw, nh, out


def decode_image(name: str, blob: bytes) -> tuple[int, int, bytearray]:
    if blob[:4] == b'DDS ':
        return decode_dds(blob)
    if name.lower().endswith('.tga'):
        return decode_tga(blob)
    raise ValueError(f'unknown image format {name}')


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


def collect_script_textures(script_dir: str, script_files: list[str]) -> list[str]:
    """由**本地**粒子腳本（port 載入的同一批檔）收集 `Texture = "X"` 全名
    （Initial + 事件；小寫去重排序）。缺檔 → 提示先跑 extract_particle_scripts。"""
    names: set[str] = set()
    for script_name in script_files:
        path = os.path.join(script_dir, script_name)
        if not os.path.exists(path):
            raise FileNotFoundError(
                f'{path}（先跑 tools/extract_particle_scripts.py）')
        with open(path, encoding='latin1') as fh:
            text = fh.read()
        names.update(n.lower() for n in
                     re.findall(r'Texture\s*=\s*"([^"]+)"', text, re.I))
    return sorted(names)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument('--kom-glob', action='append', default=[],
                    help='重複指定；預設 /tmp/els/kom/*.kom + port/public/data/*.kom')
    ap.add_argument('--script-dir', default=OUT_DIR,
                    help='本地粒子腳本目錄（port 載入的同一批檔）')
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

    names = collect_script_textures(args.script_dir, SCRIPT_FILES)
    print(f'{len(SCRIPT_FILES)} scripts: {len(names)} unique textures')

    # 解碼 + 降採樣（cap128）+ 缺件清單
    decoded = []
    missing = []
    for n in names:
        try:
            blob = find_dds(n, kom_index)
            w, h, rgba = decode_image(n, blob)
            w, h, rgba = downscale(rgba, w, h, MAX_CAP)
            decoded.append((n, w, h, rgba))
        except FileNotFoundError:
            missing.append(n)
        except ValueError as e:
            print(f'  skip {n}: {e}', file=sys.stderr)
            missing.append(n)
    if missing:
        print(f'missing/undecodable {len(missing)}: {", ".join(missing[:12])}'
              + ('…' if len(missing) > 12 else ''), file=sys.stderr)

    # shelf packing（高→低排序降浪費；粒子區 WIDTH × MAX_REGION_H）
    decoded.sort(key=lambda t: (-t[2], -t[1], t[0]))
    region = bytearray(WIDTH * MAX_REGION_H * 4)  # 透明底
    cells = []
    x = y = row_h = 0
    for tex, w, h, rgba in decoded:
        if x + w > WIDTH:
            y += row_h
            x, row_h = 0, 0
        if y + h > MAX_REGION_H:
            raise ValueError(
                f'region overflow at {tex}（MAX_REGION_H {MAX_REGION_H} 不足 —— '
                f'同步調高 build 的 MAX_REGION_H 與 picchar ATLAS.HEIGHT）')
        for row in range(h):
            dst = ((y + row) * WIDTH + x) * 4
            src = row * w * 4
            region[dst:dst + w * 4] = rgba[src:src + w * 4]
        cid = FIRST_ID + len(cells)
        cells.append({'id': cid, 'name': tex, 'x': x, 'y': y, 'w': w, 'h': h})
        x += w
        row_h = max(row_h, h)
    used_h = y + row_h

    write_png(os.path.join(OUT_DIR, 'atlas.png'), WIDTH, used_h,
              bytes(region[:WIDTH * used_h * 4]))
    with open(os.path.join(OUT_DIR, 'atlas.json'), 'w', encoding='utf-8') as f:
        json.dump({'w': WIDTH, 'h': used_h, 'firstId': FIRST_ID,
                   'cells': cells}, f, ensure_ascii=False, indent=1)
    print(f'wrote {OUT_DIR}/atlas.png ({WIDTH}x{used_h}) + atlas.json '
          f'({len(cells)} cells, region {WIDTH}x{used_h} ≤ {MAX_REGION_H})')
    return 0


if __name__ == '__main__':
    sys.exit(main())
