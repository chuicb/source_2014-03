#!/usr/bin/env python3
"""extract_xmesh — XMesh 資產 v2：GameMajorXMeshPlayer 引用之**全部** .X

⑮（全 .X 萃取 + 懶載入）：
  1. 解析 port/public/data/xmesh/GameMajorXMeshPlayer.txt 的 MeshName
     （3,339 templet → ~1,312 unique .X；cpp OpenXMesh(meshName) 即檔名，
     KTDGXMeshPlayer.cpp:1368）
  2. 掃 kom XML 索引（/tmp/els/kom/*.kom，--kom-dir 可改）定位各檔
  3. 萃取 .X → port/public/data/xmesh/；收集 TextureFilename（全 tga）
  4. tga → PNG（type2 uncompressed / type10 RLE、24/32bpp、top/bottom-left）
  5. meshes.json：{meshes:[{file, texture}]} — texture 缺（kom 不在本機）→
     該筆省略；TextureFilename 缺 → texture:null（runtime 白底 fallback）

用法：python3 tools/extract_xmesh.py [--kom-dir DIR] [--script PATH]
      [--mesh FILE ...]（--mesh = 只萃取指定檔，除錯用）
"""
import argparse, glob, json, os, re, struct, sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from kom_extract import parse_kom, extract_member  # noqa: E402
from build_particle_atlas import write_png  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_DIR = os.path.join(ROOT, 'port', 'public', 'data', 'xmesh')
DEFAULT_KOM_DIR = '/tmp/els/kom'
DEFAULT_SCRIPT = os.path.join(OUT_DIR, 'GameMajorXMeshPlayer.txt')


# ---------------------------------------------------------------- TGA → RGBA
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
        o = i * 4          # TGA BGR(A) → RGBA
        out[o] = b[2]
        out[o + 1] = b[1]
        out[o + 2] = b[0]
        out[o + 3] = b[3] if px == 4 else 255

    n = w * h
    if imgtype == 2:
        for i in range(n):
            write_px(i, data[i * px:(i + 1) * px])
    else:  # RLE packet
        i = 0
        pos = 0
        while i < n:
            hdr = data[pos]
            pos += 1
            count = (hdr & 0x7F) + 1
            if hdr & 0x80:  # run
                b = data[pos:pos + px]
                pos += px
                for _ in range(count):
                    write_px(i, b)
                    i += 1
            else:  # raw
                for _ in range(count):
                    write_px(i, data[pos:pos + px])
                    pos += px
                    i += 1
    if not top_left:  # bottom-up → flip
        stride = w * 4
        flipped = bytearray(n * 4)
        for y in range(h):
            flipped[y * stride:(y + 1) * stride] = out[(h - 1 - y) * stride:(h - y) * stride]
        out = flipped
    return w, h, out


# ---------------------------------------------------------------- 主流程
def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument('--kom-dir', default=DEFAULT_KOM_DIR)
    ap.add_argument('--script', default=DEFAULT_SCRIPT)
    ap.add_argument('--mesh', action='append', default=[], help='只萃取指定 .X（除錯）')
    args = ap.parse_args()

    # 1) templet MeshName 集合
    if args.mesh:
        wanted = list(dict.fromkeys(args.mesh))
    else:
        if not os.path.exists(args.script):
            print(f'MISS script {args.script}', file=sys.stderr)
            return 1
        text = open(args.script, encoding='latin1').read()
        wanted = list(dict.fromkeys(re.findall(r'MeshName\s*=\s*"([^"]+)"', text)))
    want = {n.lower(): n for n in wanted}
    print(f'MeshName unique: {len(want)}')

    # 2) kom XML 索引（first hit wins；不解壓）——兩次 pass：
    #    pass-A 收 .X；pass-B 補貼圖（TextureFilename 事後才知）
    koms = sorted(glob.glob(os.path.join(args.kom_dir, '*.kom')))

    def build_index(need: set[str]) -> dict[str, tuple[str, str]]:
        idx: dict[str, tuple[str, str]] = {}
        for p in koms:
            try:
                _, files, _ = parse_kom(p)
            except Exception as e:  # noqa: BLE001
                print(f'! kom parse fail {p}: {e}', file=sys.stderr)
                continue
            for f in files:
                ln = f['name'].lower()
                if ln in need and ln not in idx:
                    idx[ln] = (p, f['name'])
        return idx

    index = build_index(set(want))
    print(f'located {len(index)}/{len(want)} in {len(koms)} koms')

    def grab_all(names: list[str], idx: dict[str, tuple[str, str]]) -> dict[str, bytes]:
        """依 kom 分組、每 kom 只 parse 一次（避免整檔重讀）"""
        by_kom: dict[str, list[str]] = {}
        for n in names:
            hit = idx.get(n.lower())
            if hit is not None:
                by_kom.setdefault(hit[0], []).append(hit[1])
        out: dict[str, bytes] = {}
        for p, members in by_kom.items():
            _, files, data = parse_kom(p)
            for m in members:
                b = extract_member(files, data, m)
                if b is not None:
                    out[m.lower()] = b
        return out

    os.makedirs(OUT_DIR, exist_ok=True)
    manifest = []
    tex_need: dict[str, str] = {}   # lower tga → 原名
    tex_png: dict[str, str] = {}    # lower tga → png檔名
    n_mesh = n_tex = 0
    blobs = grab_all(list(want.values()), index)
    for ln, orig in want.items():
        blob = blobs.get(ln)
        if blob is None:
            continue  # kom 不在本機 → 省略（runtime skip，同 cpp 開檔失敗）
        mt = blob.decode('latin1')
        with open(os.path.join(OUT_DIR, orig), 'w', encoding='latin1', newline='') as fh:
            fh.write(mt)
        n_mesh += 1
        m = re.search(r'TextureFilename\s*\{\s*"([^"]+)"', mt)
        tex_name = m.group(1) if m else None
        if tex_name:
            tex_need.setdefault(tex_name.lower(), tex_name)
        manifest.append({'file': orig, 'texture': tex_name})
        if n_mesh % 300 == 0:
            print(f'  .. {n_mesh} meshes')

    # 4) 貼圖 → PNG（pass-B 索引 + 同 kom 分組單次 parse）
    tex_index = build_index(set(tex_need))
    print(f'located {len(tex_index)}/{len(tex_need)} textures')
    tex_blobs = grab_all(list(tex_need.values()), tex_index)
    for tl, tname in tex_need.items():
        blob = tex_blobs.get(tl)
        if blob is None:
            print(f'! tex not in koms: {tname}', file=sys.stderr)
            continue
        try:
            tw, th, rgba = decode_tga(blob)
        except Exception as e:  # noqa: BLE001
            print(f'! tga decode fail {tname}: {e}', file=sys.stderr)
            continue
        png = tname.rsplit('.', 1)[0] + '.png'
        write_png(os.path.join(OUT_DIR, png), tw, th, bytes(rgba))
        tex_png[tl] = png
        n_tex += 1

    # manifest texture 欄位指到 png（無 tga → null）
    for e in manifest:
        tl = (e['texture'] or '').lower()
        e['texture'] = tex_png.get(tl) if e['texture'] else None

    with open(os.path.join(OUT_DIR, 'meshes.json'), 'w', encoding='utf-8') as fh:
        json.dump({'meshes': manifest}, fh, ensure_ascii=False, indent=1)
    print(f'done: {n_mesh} meshes, {n_tex} textures → {OUT_DIR}/meshes.json '
          f'(missing {len(want) - n_mesh})')
    return 0


if __name__ == '__main__':
    sys.exit(main())
