#!/usr/bin/env python3
"""ksm_parse.py — KOG KSM/KAC (.x) 動作模型格式解析器 v0.1

解析 `Motion_*.x`（magic 'KSM '，KOG 蒙皮網格+動畫合一檔）與內嵌 KAC 動畫控制器。
格式來源：KTDXDeviceXSkinMesh.cpp:19-80（struct, #pragma pack(1)）、
KTDXAnimationController.cpp:25-79（KAC struct）、
載入路徑：CKTDXDeviceXSkinMesh::XSkinMeshProxy::LoadKSkinnedMesh（同檔 :975）。

用法：
  python3 tools/ksm_parse.py <file.x> [--sets] [--frames] [--meshes]
預設輸出摘要；--sets 列出所有動畫集名稱。
"""
import argparse
import struct
import sys

# --- struct sizes (pack(1)) ---
# KSMHeader : DWORD magic, DWORD version, DWORD offAC, vec3 center(12), float radius, DWORD numFrames = 32
# KSMFrame  : DWORD offName, mat4x4(64), float boundRadius, DWORD offMesh, int sibling, int firstChild = 84
KSM_HEADER_SIZE = 32
KSM_FRAME_SIZE = 84
# KACAnimationSet : DWORD offName, DWORD type, double ticksPerSecond, DWORD playbackType = 20
KAC_SET_SIZE = 20


def read_str(data: bytes, off: int) -> str | None:
    """KMemoryDeserializer::RetrieveDupString：u32 長度 + 不含 NUL 的位元組串。"""
    if off in (0, 0xFFFFFFFF):
        return None
    if off + 4 > len(data):
        return None
    (ln,) = struct.unpack_from("<I", data, off)
    if ln > len(data) - off - 4:
        return None
    return data[off + 4 : off + 4 + ln].decode("cp949", "replace")


class KSM:
    def __init__(self, path: str):
        self.path = path
        with open(path, "rb") as f:
            self.data = f.read()
        d = self.data
        if d[:4] != b"KSM ":
            raise ValueError(f"not a KSM file (magic={d[:4]!r})")
        self.version, self.off_ac = struct.unpack_from("<II", d, 4)
        self.center = struct.unpack_from("<3f", d, 12)
        self.max_radius, self.num_frames = struct.unpack_from("<fI", d, 24)
        self.frames = self._parse_frames()
        self.meshes = self._parse_meshes()
        self.sets = self._parse_sets()

    def _frame_at(self, i: int):
        base = KSM_HEADER_SIZE + i * KSM_FRAME_SIZE
        d = self.data
        off_name, = struct.unpack_from("<I", d, base)
        bound, = struct.unpack_from("<f", d, base + 68)
        off_mc, sib, child = struct.unpack_from("<Iii", d, base + 72)
        return {
            "name": read_str(d, off_name),
            "off_mesh": off_mc,
            "sibling": sib,
            "child": child,
            "bound": bound,
        }

    def _parse_frames(self):
        return [self._frame_at(i) for i in range(self.num_frames)]

    def _parse_meshes(self):
        """KSMMeshContainer @ frame.off_mesh（絕對檔案 offset）。

        struct: offName, FVF, options, numMats, offMats, numVerts, offVerts,
                numFaces, offIdx, offAttr, numBones, offBones, numPalette, offNext (56B)
        """
        out = []
        d = self.data
        for i, fr in enumerate(self.frames):
            o = fr["off_mesh"]
            if not o:
                continue
            (name_o, fvf, options, num_mats, off_mats,
             num_verts, off_verts, num_faces, off_idx, off_attr,
             num_bones, off_bones, num_palette, _off_next) = struct.unpack_from("<14I", d, o)
            texs = []
            for m in range(num_mats):
                mo = off_mats + m * 72  # KSMMaterial = D3DMATERIAL9(68) + DWORD offTex = 72
                (tex_o,) = struct.unpack_from("<I", d, mo + 68)
                texs.append(read_str(d, tex_o))
            out.append({
                "frame": i,
                "frame_name": fr["name"],
                "name": read_str(d, name_o),
                "fvf": fvf,
                "options": options,
                "num_verts": num_verts,
                "num_faces": num_faces,
                "num_bones": num_bones,
                "num_palette": num_palette,
                "textures": texs,
            })
        return out

    def _parse_sets(self):
        """KAC blob @ header.off_ac：KACHeader{magic,ver,numSets,offSets[]} + sets。

        set 名稱 offset 相對 AC blob 起點（kInMemory_ 基準 = AC 區段）。
        type: 0=EAC_KEYFRAMED, 1=EAC_COMPRESSED。
        """
        d = self.data
        o = self.off_ac
        magic, ver, num = struct.unpack_from("<III", d, o)
        if d[o : o + 4] != b"KAC ":
            return []
        offs = struct.unpack_from(f"<{num}I", d, o + 12)
        out = []
        for ao in offs:
            s = o + ao
            name_o, typ, ticks, playback = struct.unpack_from("<IIdI", d, s)
            rec = {
                "name": read_str(d, o + name_o),
                "type": typ,
                "tps": ticks,
                "playback": playback,
                "num_anim": None,
            }
            if typ == 0:  # KACKeyframedAnimationSet: + DWORD numAnims, DWORD sizes[]
                (na,) = struct.unpack_from("<I", d, s + KAC_SET_SIZE)
                rec["num_anim"] = na
            out.append(rec)
        return out

    def summary(self) -> str:
        lines = [
            f"file        : {self.path}",
            f"size        : {len(self.data)} bytes",
            f"KSM version : {hex(self.version)}",
            f"center/radius: ({self.center[0]:.2f}, {self.center[1]:.2f}, "
            f"{self.center[2]:.2f}) r={self.max_radius:.2f}",
            f"frames      : {self.num_frames}",
            f"meshes      : {len(self.meshes)}",
            f"AC offset   : {self.off_ac} (KAC sets: {len(self.sets)})",
        ]
        for m in self.meshes:
            lines.append(
                f"  mesh[{m['frame']}] {m['frame_name']!r} name={m['name']!r} "
                f"V={m['num_verts']} F={m['num_faces']} bones={m['num_bones']} "
                f"tex={m['textures']}"
            )
        return "\n".join(lines)


def main() -> int:
    ap = argparse.ArgumentParser(description="Parse KSM/KAC .x motion file")
    ap.add_argument("file")
    ap.add_argument("--sets", action="store_true", help="list all animation sets")
    ap.add_argument("--frames", action="store_true", help="list all frames")
    args = ap.parse_args()
    k = KSM(args.file)
    print(k.summary())
    if args.frames:
        for i, fr in enumerate(k.frames):
            print(f"  [{i:3}] {fr['name']!r} mesh={fr['off_mesh']} "
                  f"sib={fr['sibling']} child={fr['child']} bound={fr['bound']:.2f}")
    if args.sets:
        print(f"animation sets ({len(k.sets)}):")
        for i, s in enumerate(k.sets):
            kind = "compressed" if s["type"] else "keyframed"
            print(f"  [{i:3}] {s['name']!r} {kind} tps={s['tps']:g} "
                  f"playback={s['playback']} anims={s['num_anim']}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
