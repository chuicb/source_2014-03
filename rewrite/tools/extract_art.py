#!/usr/bin/env python3
"""C5 art pipeline — extract textures from the 2014-03 KOM archives and
convert them to PNG for the web client (client/public/art/).

Sources are the kaze170/Els_HK_2014-03-13 data/*.kom files (the same set
tools/kom.py was built against; see CLIENT_PLAN.md §3). Only TGA is handled:
the field/HUD textures we ship are type 2 (uncompressed) or type 10 (RLE),
24/32 bpp, BGR(A), bottom-up (descriptor bit 5 clear). DDS (DXT) lives in
the KOMs too but is not needed for the C5 art set.

PNG output is written with a minimal stdlib encoder (zlib + CRC) — no PIL.

Usage:  python3 rewrite/tools/extract_art.py [--kom-dir DIR]
Idempotent: rewrites every file in MANIFEST.
"""
import os
import struct
import sys
import zlib
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(Path(__file__).resolve().parent))
from kom import Kom  # noqa: E402

OUT_DIR = ROOT / "client" / "public" / "art"

# (source kom, entry name, output file, where the client uses it)
MANIFEST = [
    ("data007.kom", "Dragon_Road_Scarp.tga", "village_ground.png",
     "village ground band (renderVillage)"),
    ("data002.kom", "Altera_Village_light_up.tga", "village_glow.png",
     "village sun glow (renderVillage)"),
    ("data002.kom", "sp1a-2.tga", "dungeon_ground.png",
     "dungeon floor tile (renderDungeon)"),
    ("data007.kom", "Besma_Besma_Lake_Tent.tga", "stage_banner.png",
     "dungeon stage emblem on the back wall (renderDungeon)"),
    ("data004.kom", "Item_PotionHp_1.tga", "hud_potion_hp.png",
     "HUD HP potion icon"),
    ("data004.kom", "Item_PotionMp_1.tga", "hud_potion_mp.png",
     "HUD MP potion icon"),
    ("data005.kom", "Elsword01_basic_face.tga", "unit_face.png",
     "unit portrait (village + HUD)"),
]


# ---- TGA decode -----------------------------------------------------------

def decode_tga(data: bytes):
    """Return (width, height, rgba_bytes row-major top-down)."""
    if len(data) < 18:
        raise ValueError("truncated TGA")
    idlen, cmaptype, imgtype = data[0], data[1], data[2]
    if cmaptype != 0:
        raise ValueError(f"colormapped TGA not supported (type={imgtype})")
    w, h = struct.unpack("<HH", data[12:16])
    bpp, desc = data[16], data[17]
    if bpp not in (24, 32) or imgtype not in (2, 10):
        raise ValueError(f"unsupported TGA type={imgtype} bpp={bpp}")
    px = bpp // 8
    off = 18 + idlen
    raw = data[off:]

    # 1. gather pixels in file order (bottom-up unless desc bit5 set)
    pixels = bytearray(w * h * px)
    if imgtype == 2:
        need = w * h * px
        if len(raw) < need:
            raise ValueError("truncated uncompressed payload")
        pixels[:] = raw[:need]
    else:  # RLE (type 10)
        i = 0
        o = 0
        total = w * h
        while o < total:
            if i >= len(raw):
                raise ValueError("truncated RLE payload")
            hdrb = raw[i]
            i += 1
            count = (hdrb & 0x7F) + 1
            if hdrb & 0x80:  # run packet
                pkt = raw[i:i + px]
                i += px
                for _ in range(count):
                    pixels[o * px:(o + 1) * px] = pkt
                    o += 1
            else:  # literal packet
                n = count * px
                pixels[o * px:(o + 1) * px] = raw[i:i + n]
                i += n
                o += count

    # 2. BGR(A) -> RGBA, flip vertically if bottom-up (desc bit5 == 0)
    top_down = bool(desc & 0x20)
    rgba = bytearray(w * h * 4)
    for y in range(h):
        src_y = y if top_down else h - 1 - y
        for x in range(w):
            s = (src_y * w + x) * px
            d = (y * w + x) * 4
            rgba[d] = pixels[s + 2]
            rgba[d + 1] = pixels[s + 1]
            rgba[d + 2] = pixels[s]
            rgba[d + 3] = pixels[s + 3] if px == 4 else 255
    return w, h, bytes(rgba)


# ---- minimal PNG encoder (RGB/RGBA8) -------------------------------------

def _chunk(tag: bytes, payload: bytes) -> bytes:
    return (
        struct.pack(">I", len(payload))
        + tag
        + payload
        + struct.pack(">I", zlib.crc32(tag + payload) & 0xFFFFFFFF)
    )


def encode_png(w: int, h: int, rgba: bytes) -> bytes:
    color_type = 6 if len(rgba) == w * h * 4 else 2
    step = 4 if color_type == 6 else 3
    raw = bytearray()
    for y in range(h):
        raw.append(0)  # filter: none
        raw += rgba[y * w * step:(y + 1) * w * step]
    return (
        b"\x89PNG\r\n\x1a\n"
        + _chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, color_type, 0, 0, 0))
        + _chunk(b"IDAT", zlib.compress(bytes(raw), 9))
        + _chunk(b"IEND", b"")
    )


# ---- driver ---------------------------------------------------------------

def main() -> int:
    kom_dir = Path(sys.argv[sys.argv.index("--kom-dir") + 1]) if "--kom-dir" in sys.argv \
        else Path("/tmp/kom")
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    errors = 0
    for kom_name, entry, out_name, use in MANIFEST:
        src = kom_dir / kom_name
        if not src.exists():
            print(f"MISSING KOM {src}", file=sys.stderr)
            errors += 1
            continue
        try:
            blob = Kom(str(src)).read(entry)
            w, h, rgba = decode_tga(blob)
            png = encode_png(w, h, rgba)
            (OUT_DIR / out_name).write_bytes(png)
            print(f"  {out_name}: {w}x{h} ({len(png)}B) <- {kom_name}:{entry} — {use}")
        except Exception as e:  # noqa: BLE001 — report and continue
            print(f"FAIL {kom_name}:{entry}: {e}", file=sys.stderr)
            errors += 1
    if errors:
        print(f"{errors} error(s)", file=sys.stderr)
        return 1
    print(f"wrote {len(MANIFEST)} textures to {OUT_DIR}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
