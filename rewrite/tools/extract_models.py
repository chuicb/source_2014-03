#!/usr/bin/env python3
"""C5 remainder — extract real .x meshes + their DDS textures from the
2014-03 KOMs for the three.js model viewer.

Two mesh flavours ship in the 2014-03 koms (census: 507 bzip + 1 bin +
12 txt + ~170 KSM = locked):

* `xof 0303bzip0032` — DirectX binary .x behind Microsoft MSZIP compression
  (each block = WORD uncompLen, WORD compLen, `CK` magic, raw deflate),
  decompressed here to plain `bin`. Layout proven against the 507 entries:

    [0:16]   b'xof 0303bzip0032'
    [16:20]  DWORD totalUncompressed (advisory; exporters disagree on
             whether the 16-byte header is counted)
    blocks:  WORD blockUncomp, WORD compLen, b'CK', compLen-2 raw deflate
             next block = blockStart + 4 + compLen

Output (committed, mirrors extract_art.py baking PNGs into public/art):
    client/public/models/<stem>.x      decompressed binary .x
    client/public/textures/<entry>.dds raw DXT1/DXT5 surface
    client/public/models/manifest.json mesh -> texture map for the viewer

Usage:  python3 rewrite/tools/extract_models.py [--kom-dir DIR]
"""
import json
import re
import struct
import sys
import zlib
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from kom import Kom  # noqa: E402

# (source kom, entry name, output stem, why this one)
MANIFEST = [
    ("data002.kom", "Stone_EarthBreaker.x", "stone_earthbreaker",
     "large textured prop/monster mesh -> Stone_BM.dds"),
    ("data002.kom", "darkness_attackB1_stone.X", "darkness_stone",
     "mid-size textured mesh -> darkness_attackB1_stone.dds"),
    ("data002.kom", "KARUSO_SUPPRESSION_BOSS_SA_A_Lance.X", "karuso_lance",
     "boss weapon mesh -> Green_Lance.dds"),
    ("data002.kom", "monster_gliter_shield_M01.X", "gliter_shield",
     "small shield mesh -> monster_gliter_shield_M01.dds"),
]

# The 12 plain-text `xof 0303txt 0032` meshes (skill/effect meshes) — copied
# verbatim, their .tga surfaces paired in. Full census of the 2014-03 koms:
# 507 bzip + 1 bin (baked above) + 12 txt (here) + ~170 KSM (locked, RE).
TEXT_MANIFEST = [
    ("data002.kom", "Arme_Evasion.X", "arme_evasion",
     "skill effect mesh -> Arme_Evasion.tga"),
    ("data002.kom", "Catastrophe_Laser_MEMO.X", "catastrophe_laser_memo",
     "boss laser effect -> Laser_Benders_MEMO.tga"),
    ("data002.kom", "ChargeMPA.X", "chargempa",
     "MP charge effect -> ChargeSoulA.tga"),
    ("data002.kom", "ChargeMPB.X", "chargempb",
     "MP charge effect -> ChargeSoulB.tga"),
    ("data002.kom", "DiveKickBombing01.x", "divekickbombing01",
     "Lire dive-kick effect -> Lire_03_DiveBombingKick01.tga"),
    ("data002.kom", "Effect_ElSword_FlameGager.X", "flamegager",
     "Elsword skill effect -> FlameGager.tga"),
    ("data002.kom", "Effect_ElSword_FlameGagerLand.X", "flamegager_land",
     "Elsword skill landing -> FlameGager.tga"),
    ("data002.kom", "Effect_ElSword_MagnumBlade.X", "magnumblade",
     "Elsword skill effect -> Effect_ElSword_MagnumBlade.tga"),
    ("data002.kom", "Effect_ElSword_MagnumBladeFire.X", "magnumblade_fire",
     "Elsword skill fire variant -> Effect_ElSword_MagnumBladeFire.tga"),
    ("data002.kom", "Effect_ElSword_MegaSlash.X", "megaslash",
     "Elsword skill effect -> MegaSlash.tga"),
    ("data002.kom", "Effect_ElSword_MegaSlashBackDust.X", "megaslash_backdust",
     "MegaSlash back dust -> MegaSlash.tga"),
    ("data002.kom", "Effect_ElSword_dropdown.X", "dropdown",
     "Elsword dropdown effect -> DropDown.tga"),
]


def mszip_decompress(raw: bytes) -> tuple[bytes, int]:
    """bzip .x -> (full binary .x with header re-prepended, totalUncomp).

    MSZIP blocks are raw-deflate streams that reference the previous block's
    output (a carried 32 KB window), which stock zlib refuses across streams.
    Seed each block by prefixing a synthetic BFINAL=0 stored block holding
    the history, then discard those leading bytes from the output.
    """
    if raw[:16] != b"xof 0303bzip0032":
        raise ValueError(f"not a bzip .x: {raw[:16]!r}")
    total = struct.unpack_from("<I", raw, 16)[0]
    out = bytearray()
    history = b""
    p = 20
    while p + 6 <= len(raw):
        block_uncomp = struct.unpack_from("<H", raw, p)[0]
        comp_len = struct.unpack_from("<H", raw, p + 2)[0]
        if raw[p + 4:p + 6] != b"CK":
            raise ValueError(f"MSZIP magic missing at {p}")
        body = raw[p + 6:p + 4 + comp_len]
        if history:
            # BFINAL=0, BTYPE=00 (stored), byte-aligned + LEN/NLEN + history
            seed = (b"\x00" + struct.pack("<H", len(history)) +
                    struct.pack("<H", (~len(history)) & 0xFFFF) + history)
            chunk = zlib.decompressobj(-15).decompress(seed + body)
            chunk = chunk[len(history):]
        else:
            chunk = zlib.decompress(body, -15)
        if len(chunk) != block_uncomp:
            raise ValueError(
                f"block at {p}: got {len(chunk)} bytes, header says {block_uncomp}")
        out += chunk
        history = (history + chunk)[-32768:]
        p += 4 + comp_len
    if p != len(raw):
        raise ValueError(f"trailing {len(raw) - p} bytes after last block")
    return b"xof 0303bin 0032" + bytes(out), total


def find_textures(body: bytes) -> list[str]:
    """texture filenames referenced by the mesh (Material TextureFilename)."""
    names = re.findall(rb"[\w\-][\w \-./\\]{0,76}\.(?:dds|tga)", body,
                       re.IGNORECASE)
    seen, ordered = set(), []
    for n in names:
        s = n.decode("latin1")
        if s not in seen:
            seen.add(s)
            ordered.append(s)
    return ordered


def main() -> int:
    kom_dir = Path(sys.argv[sys.argv.index("--kom-dir") + 1]) \
        if "--kom-dir" in sys.argv else Path("/tmp/kom")
    out_dir = Path(__file__).resolve().parent.parent / "client" / "public"
    model_dir = out_dir / "models"
    tex_dir = out_dir / "textures"
    model_dir.mkdir(parents=True, exist_ok=True)
    tex_dir.mkdir(parents=True, exist_ok=True)

    entries = []
    koms: dict[str, Kom] = {}

    def get_kom(name: str) -> Kom:
        if name not in koms:
            koms[name] = Kom(str(kom_dir / name))
        return koms[name]

    def pair_textures(k: Kom, full: bytes, wanted_ext: str) -> list[str]:
        """resolve texture refs in the mesh against the kom (case-insensitive)"""
        refs = find_textures(full)
        by_lower = {n.lower(): n for n in k.names()
                    if n.lower().endswith(wanted_ext)}
        out = []
        for ref in refs:
            actual = by_lower.get(ref.lower())
            if actual is None:
                continue
            data = k.read(actual)
            if wanted_ext == ".dds" and data[:4] != b"DDS ":
                raise ValueError(f"{actual}: not a DDS surface")
            (tex_dir / actual).write_bytes(data)
            out.append(actual)
        return out

    for kom_name, entry, stem, why in MANIFEST:
        k = get_kom(kom_name)
        raw = k.read(entry)
        full, total = mszip_decompress(raw)
        textures = pair_textures(k, full, ".dds")
        if not textures:
            raise ValueError(f"{entry}: no DDS texture found in {kom_name}")

        (model_dir / f"{stem}.x").write_bytes(full)
        entries.append({
            "model": f"models/{stem}.x",
            "entry": entry,
            "kom": kom_name,
            "textures": [f"textures/{t}" for t in textures],
            "bytes": len(raw),
            "uncompressed": len(full),
            "why": why,
        })
        print(f"  {stem}.x: {len(raw)} -> {len(full)}B, "
              f"texture {textures[0]} ({(tex_dir / textures[0]).stat().st_size}B)"
              f" — {why}")

    for kom_name, entry, stem, why in TEXT_MANIFEST:
        k = get_kom(kom_name)
        raw = k.read(entry)
        if raw[:16] != b"xof 0303txt 0032":
            raise ValueError(f"{entry}: expected text .x, got {raw[:16]!r}")
        textures = pair_textures(k, raw, ".tga")
        if not textures:
            raise ValueError(f"{entry}: no TGA texture found in {kom_name}")

        (model_dir / f"{stem}.x").write_bytes(raw)
        entries.append({
            "model": f"models/{stem}.x",
            "entry": entry,
            "kom": kom_name,
            "textures": [f"textures/{t}" for t in textures],
            "bytes": len(raw),
            "uncompressed": len(raw),
            "why": why,
        })
        print(f"  {stem}.x: txt {len(raw)}B, "
              f"texture {textures[0]} ({(tex_dir / textures[0]).stat().st_size}B)"
              f" — {why}")

    (model_dir / "manifest.json").write_text(
        json.dumps(entries, indent=2) + "\n", encoding="utf-8")
    print(f"manifest: {len(entries)} models -> {model_dir / 'manifest.json'}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
