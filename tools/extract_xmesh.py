#!/usr/bin/env python3
"""extract_xmesh — XMesh demo 資產（⑭ XMesh mesh 渲染接線）

來源：data002.kom（docs/assets/04 §xof census：特效 .X = xof 0303txt）
  - 文字 .X（Frame/Mesh/AnimationSet + KOG template）→ port/public/data/xmesh/
  - 材質 TextureFilename（.tga）→ 解碼（type2 uncompressed / type10 RLE、
    24/32bpp、top/bottom-left）→ PNG 同目錄
  - meshes.json 清單（檔名 → 貼圖）供 main.ts 載入

用法：python3 tools/extract_xmesh.py [--kom /path/data002.kom]
"""
import argparse, json, os, re, struct, sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from kom_extract import parse_kom, extract_member  # noqa: E402
from build_particle_atlas import write_png  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_DIR = os.path.join(ROOT, 'port', 'public', 'data', 'xmesh')
DEFAULT_KOMS = ['/tmp/els/kom/data002.kom']
# demo：FLAME_GEYSER（EffectSet ET_MESH_PLAYER FlameGeyserLand）+ 主噴發 mesh
DEFAULT_MESHES = [
    'Effect_ElSword_FlameGagerLand.X',
    'Effect_ElSword_FlameGager.X',
]


def decode_tga(blob: bytes) -> tuple[int, int, bytearray]:
    idlen, cmaptype, imgtype = blob[0], blob[1], blob[2]
    assert cmaptype == 0, 'color-mapped not supported'
    w, h, bpp, desc = struct.unpack_from('<HHBB', blob, 12)
    assert imgtype in (2, 10), f'unsupported TGA type {imgtype}'
    assert bpp in (24, 32), f'unsupported bpp {bpp}'
    top_left = bool(desc & 0x20)
    px = bpp // 8
    data = blob[18 + idlen:]
    out = bytearray(w * h * 4)

    def write_px(i: int, b: bytes) -> None:
        # TGA BGR(A) → RGBA
        o = i * 4
        out[o] = b[2]
        out[o + 1] = b[1]
        out[o + 2] = b[0]
        out[o + 3] = b[3] if px == 4 else 255

    n = w * h
    if imgtype == 2:
        for i in range(n):
            write_px(i, data[i * px:(i + 1) * px])
    else:  # RLE
        i = 0
        pos = 0
        while i < n:
            hdr = data[pos]
            pos += 1
            count = (hdr & 0x7F) + 1
            if hdr & 0x80:  # run packet
                b = data[pos:pos + px]
                pos += px
                for _ in range(count):
                    write_px(i, b)
                    i += 1
            else:  # raw packet
                for _ in range(count):
                    write_px(i, data[pos:pos + px])
                    pos += px
                    i += 1
    if not top_left:  # bottom-up → flip rows
        stride = w * 4
        flipped = bytearray(n * 4)
        for y in range(h):
            flipped[y * stride:(y + 1) * stride] = out[(h - 1 - y) * stride:(h - y) * stride]
        out = flipped
    return w, h, out


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument('--kom', action='append', default=[], help='重複；預設 /tmp/els/kom/data002.kom')
    ap.add_argument('--mesh', action='append', default=[], help='重複；預設 demo 兩件')
    args = ap.parse_args()
    koms = args.kom or DEFAULT_KOMS
    meshes = args.mesh or DEFAULT_MESHES

    index = []  # (path, files, data)
    for p in koms:
        ver, files, data = parse_kom(p)
        index.append((p, files, data))

    def grab(name: str) -> bytes | None:
        ln = name.lower()
        for _, files, data in index:
            for f in files:
                if f['name'].lower() == ln:
                    return extract_member(files, data, f['name'])
        return None

    os.makedirs(OUT_DIR, exist_ok=True)
    manifest = {'meshes': []}
    tex_cache: dict[str, dict] = {}
    for mesh in meshes:
        blob = grab(mesh)
        if blob is None:
            print(f'MISS {mesh}', file=sys.stderr)
            return 1
        text = blob.decode('latin1')
        with open(os.path.join(OUT_DIR, mesh), 'w', encoding='latin1', newline='') as fh:
            fh.write(text)
        m = re.search(r'TextureFilename\s*\{\s*"([^"]+)"', text)
        tex_name = m.group(1) if m else None
        tex_png = None
        if tex_name and tex_name.lower() not in tex_cache:
            tga = grab(tex_name)
            if tga is None:
                print(f'MISS tex {tex_name} for {mesh}', file=sys.stderr)
                return 1
            tw, th, rgba = decode_tga(tga)
            tex_png = tex_name.rsplit('.', 1)[0] + '.png'
            write_png(os.path.join(OUT_DIR, tex_png), tw, th, bytes(rgba))
            tex_cache[tex_name.lower()] = {'tga': tex_name, 'png': tex_png, 'w': tw, 'h': th}
            print(f'  + tex {tex_name} {tw}x{th} → {tex_png}')
        elif tex_name:
            tex_png = tex_cache[tex_name.lower()]['png']
        manifest['meshes'].append({'file': mesh, 'texture': tex_png, 'tga': tex_name})
        print(f'  + mesh {mesh} tex={tex_name}')

    with open(os.path.join(OUT_DIR, 'meshes.json'), 'w', encoding='utf-8') as fh:
        json.dump(manifest, fh, ensure_ascii=False, indent=1)
    print(f'wrote {OUT_DIR}/meshes.json ({len(manifest["meshes"])} meshes, {len(tex_cache)} textures)')
    return 0


if __name__ == '__main__':
    sys.exit(main())
