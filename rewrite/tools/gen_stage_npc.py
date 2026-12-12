#!/usr/bin/env python3
"""Generate rewrite/server/stage_npc.h from the decompiled dungeon script.

Phase 4c (PORTING deviation #1): the original CenterServer fills
EGS_DUNGEON_STAGE_LOAD_NOT.m_mapNPCData from the dungeon data files
(CXSLDungeon::GetNPCData -> SubStageData::LoadNPCData "NPC_GROUP" tables).
The server copy of those scripts is absent from this repo, but the client
KOM ships the same file -- decompiled copy:

    rewrite/tools/data/Dungeon_El_Forest_Gate_Normal.declua

This generator mirrors CXSLDungeonSubStage::SubStageData::FetchNPCData
(field defaults included) and resolves NPC_UNIT_ID.* / DUNGEON_ID.* via
the shared enums (XSLUnitManager.h / DungeonEnum.h).

Usage (ROOT = this file's parent.parent):

    python3 rewrite/tools/gen_stage_npc.py
"""
from __future__ import annotations

import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "tools" / "data"
OUT = ROOT / "server" / "stage_npc.h"


# ---------------------------------------------------------------- lua tables
class LuaParser:
    """Minimal lua table reader: enough for decompiled dungeon scripts."""

    def __init__(self, text: str):
        self.s = text
        self.i = 0

    def _ws(self):
        while self.i < len(self.s):
            c = self.s[self.i]
            if c in " \t\r\n":
                self.i += 1
            elif self.s.startswith("--", self.i):
                j = self.s.find("\n", self.i)
                self.i = len(self.s) if j < 0 else j + 1
            else:
                return

    def _ident(self) -> str:
        self._ws()
        m = re.match(r"[A-Za-z_][A-Za-z0-9_]*", self.s[self.i :])
        if not m:
            raise ValueError(f"ident expected at {self.i}: {self.s[self.i:self.i+40]!r}")
        self.i += m.end()
        return m.group(0)

    def _value(self):
        self._ws()
        c = self.s[self.i]
        if c == "{":
            return self.table()
        if c in "\"'":
            q = c
            j = self.i + 1
            while j < len(self.s) and self.s[j] != q:
                if self.s[j] == "\\":
                    j += 1
                j += 1
            v = self.s[self.i + 1 : j]
            self.i = j + 1
            return v
        m = re.match(r"-?\d+\.\d+|-?\d+", self.s[self.i :])
        if m:
            self.i += m.end()
            return float(m.group(0)) if "." in m.group(0) else int(m.group(0))
        # TRUE / FALSE / enum-ish identifiers (NPC_UNIT_ID.NUI_X, plain names)
        ident = self._ident()
        if ident in ("TRUE", "FALSE"):
            return ident == "TRUE"
        self._ws()
        if self.i < len(self.s) and self.s[self.i] == ".":
            self.i += 1
            ident = ident + "." + self._ident()
        return ident

    def table(self):
        self._ws()
        assert self.s[self.i] == "{", f"table expected at {self.i}"
        self.i += 1
        out: dict = {}
        arr: list = []
        is_arr = True
        while True:
            self._ws()
            if self.i >= len(self.s):
                raise ValueError("unterminated table")
            if self.s[self.i] == "}":
                self.i += 1
                break
            if self.s[self.i] == ",":
                self.i += 1
                continue
            # key?
            save = self.i
            key = None
            if re.match(r"[A-Za-z_][A-Za-z0-9_]*\s*=", self.s[self.i :]):
                key = self._ident()
                self._ws()
                assert self.s[self.i] == "="
                self.i += 1
            else:
                self.i = save
            val = self._value()
            if key is None:
                arr.append(val)
            else:
                is_arr = False
                out[key] = val
        return out if not is_arr else arr


def parse_root(path: Path) -> dict:
    text = path.read_text(encoding="utf-8", errors="replace")
    # strip a leading `NAME = ` if present
    m = re.match(r"\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*\{", text)
    if not m:
        raise ValueError(f"{path.name}: no top-level table")
    p = LuaParser(text)
    p.i = m.end() - 1
    return p.table()


# ------------------------------------------------------------------- enums
def parse_enum(path: Path, enum_name: str) -> dict[str, int]:
    text = path.read_text(encoding="utf-8", errors="replace")
    m = re.search(rf"enum\s+{enum_name}\s*\{{(.*?)\}};", text, re.S)
    if not m:
        raise ValueError(f"{path.name}: enum {enum_name} not found")
    out: dict[str, int] = {}
    next_val = 0
    for line in m.group(1).splitlines():
        line = line.split("//")[0].strip().rstrip(",")
        if not line:
            continue
        am = re.match(r"([A-Za-z_]\w*)\s*=\s*(-?\d+)$", line)
        if am:
            out[am.group(1)] = int(am.group(2))
            next_val = int(am.group(2)) + 1
            continue
        em = re.match(r"([A-Za-z_]\w*)$", line)
        if em:
            out[em.group(1)] = next_val
            next_val += 1
    return out


def resolve(name, enums: dict[str, int], what: str) -> int:
    if isinstance(name, (int, float)):
        return int(name)
    if not isinstance(name, str):
        raise ValueError(f"{what}: bad value {name!r}")
    leaf = name.split(".")[-1]
    if leaf not in enums:
        raise ValueError(f"{what}: unresolved symbol {name!r}")
    return enums[leaf]


# ------------------------------------------------------- dungeon meta table
def parse_dungeon_meta(path: Path, dung_enums: dict[str, int]) -> dict[int, dict]:
    """dungeonID -> {dataFile, minLevel, maxLevel, npcLevel, relative}."""
    text = path.read_text(encoding="utf-8", errors="replace")
    out: dict[int, dict] = {}
    for m in re.finditer(r"AddDungeonData\(\{(.*?)\}\)", text, re.S):
        body = m.group(1)

        def num(key: str, default: int) -> int:
            am = re.search(rf"{key}\s*=\s*(-?\d+)", body)
            return int(am.group(1)) if am else default

        dm = re.search(r"dungeonID\s*=\s*DUNGEON_ID\.([A-Za-z_]\w*)", body)
        fm = re.search(r'dataFileName\s*=\s*"([^"]+)"', body)
        if not dm:
            continue
        # the shipped DungeonEnum.h predates a few late event dungeons --
        # skip ids it does not know (we only need data-file lookups)
        leaf = dm.group(1)
        if leaf not in dung_enums:
            continue
        did = dung_enums[leaf]
        out[did] = {
            "dataFile": fm.group(1) if fm else "",
            "minLevel": num("m_MinLevel", 0),
            "maxLevel": num("m_MaxLevel", 0),
            "npcLevel": num("m_NPCLevel", 0),
            "relative": bool(re.search(r"m_bRelativeMonsterLevel\s*=\s*TRUE", body)),
        }
    return out


# ------------------------------------------------------------ NPC_GROUP data
# FetchNPCData defaults (XSLDungeonSubStage.cpp:137)
DEFAULTS = {
    "keyCode": -1,
    "focusCamera": False,
    "starts": [],
    "active": True,
    "showGage": True,
    "addX": 0.0,
    "addY": 0.0,
    "addZ": 0.0,
    "rate": 100,
    "level": 0,
    "hasBossGage": False,
    "showBossName": False,
    "showSubBossName": False,
    "siegeMode": False,
    "isRight": False,
    "noDrop": False,
    "unitScale": -1.0,
    "grade": 0,  # MG_NORMAL_NPC
    "bossGaugeHpLines": 1,
    "allyNpc": False,
}


def entry_from(table: dict, nui: dict[str, int]) -> dict:
    if "SUB_NPC0" in table:
        raise ValueError("SUB_NPC tables not present in 30040 data (unsupported)")
    e = dict(DEFAULTS)
    if "NPC_ID" not in table:
        raise ValueError("NPC_GROUP entry without NPC_ID")
    e["npcID"] = resolve(table["NPC_ID"], nui, "NPC_ID")
    if "KEY_CODE" in table:
        e["keyCode"] = int(table["KEY_CODE"])
    if "FOCUS_CAMERA" in table:
        e["focusCamera"] = bool(table["FOCUS_CAMERA"])
    if "START_POS" in table:
        sp = table["START_POS"]
        if not isinstance(sp, list):
            sp = [sp]
        e["starts"] = [int(x) for x in sp]
    for src, dst in (
        ("ACTIVE", "active"),
        ("GAGE_BAR", "showGage"),
        ("RATE", "rate"),
        ("LEVEL", "level"),
        ("HAVE_BOSS_GAGE", "hasBossGage"),
        ("SHOW_BOSS_NAME", "showBossName"),
        ("SHOW_SUB_BOSS_NAME", "showSubBossName"),
        ("SIEGE_MODE", "siegeMode"),
        ("IS_RIGHT", "isRight"),
        ("NO_DROP", "noDrop"),
        ("MONSTER_GRADE", "grade"),
        ("BOSS_GAUGE_HP_LINES", "bossGaugeHpLines"),
        ("ALLY_NPC", "allyNpc"),
    ):
        if src in table:
            v = table[src]
            if isinstance(v, bool):
                e[dst] = v
            elif isinstance(v, str):
                e[dst] = v == "TRUE"
            else:
                e[dst] = float(v) if dst == "unitScale" else int(v)
    for src, dst in (("ADD_POS_X", "addX"), ("ADD_POS_Y", "addY"), ("ADD_POS_Z", "addZ")):
        if src in table:
            e[dst] = float(table[src])
    if "UNIT_SCALE" in table:
        e["unitScale"] = float(table["UNIT_SCALE"])
    return e


def stage_npc_from(declua: dict, nui: dict[str, int]) -> dict[int, list[list[dict]]]:
    """STAGE id -> [ substages -> entries ]."""
    stages: dict[int, list[list[dict]]] = {}
    for key, val in declua.items():
        sm = re.fullmatch(r"STAGE(\d+)", key)
        if not sm or not isinstance(val, dict):
            continue
        stage_id = int(sm.group(1))
        subs: list[list[dict]] = []
        for skey, sval in val.items():
            ssm = re.fullmatch(r"SUB_STAGE(\d+)", skey)
            if not ssm or not isinstance(sval, dict):
                continue
            sub_id = int(ssm.group(1))
            group = sval.get("NPC_GROUP", [])
            if not isinstance(group, list):
                group = [group]
            entries = [entry_from(t, nui) for t in group if isinstance(t, dict)]
            while len(subs) <= sub_id:
                subs.append([])
            subs[sub_id] = entries
        stages[stage_id] = subs
    return stages


# ------------------------------------------------------------------- output
def cxx_str(s: str) -> str:
    return '"' + s.replace("\\", "\\\\").replace('"', '\\"') + '"'


def emit(dungeons: dict[int, tuple[dict, dict[int, list[list[dict]]]]]) -> str:
    L: list[str] = []
    L.append("// AUTO-GENERATED by rewrite/tools/gen_stage_npc.py -- do not edit.")
    L.append("// Stage NPC spawn lists (NPC_GROUP) from the decompiled dungeon")
    L.append("// script, CXSLDungeon::GetNPCData / SubStageData::FetchNPCData")
    L.append("// field semantics. Included by session.cpp ONLY (function-local")
    L.append("// statics keep it ODR-safe under gnu++14).")
    L.append("#pragma once")
    L.append("")
    L.append("#include <map>")
    L.append("#include <vector>")
    L.append("")
    L.append("namespace StageNpc {")
    L.append("")
    L.append("struct Entry")
    L.append("{")
    L.append("    int   npcID;")
    L.append("    int   level;         // script LEVEL (relative dungeons add")
    L.append("                         // clamp(avgUserLevel, min, max) at load)")
    L.append("    int   grade;         // CXSLUnitManager::MONSTER_GRADE")
    L.append("    int   keyCode;")
    L.append("    int   rate;          // % roll at STAGE_LOAD (default 100)")
    L.append("    bool  active;")
    L.append("    bool  showGage;")
    L.append("    bool  focusCamera;")
    L.append("    bool  isRight;")
    L.append("    bool  noDrop;")
    L.append("    bool  hasBossGage;")
    L.append("    bool  showBossName;")
    L.append("    bool  showSubBossName;")
    L.append("    bool  siegeMode;")
    L.append("    bool  allyNpc;")
    L.append("    int   bossGaugeHpLines;")
    L.append("    float unitScale;")
    L.append("    float addX, addY, addZ;")
    L.append("    std::vector<int> starts;   // START_POS indices (random pick)")
    L.append("};")
    L.append("")
    L.append("struct Dungeon")
    L.append("{")
    L.append("    bool relative;      // m_bRelativeMonsterLevel")
    L.append("    int  minLevel;      // m_MinLevel (relative clamp)")
    L.append("    int  maxLevel;      // m_MaxLevel")
    L.append("    int  npcLevel;      // m_NPCLevel")
    L.append("    // stage id -> substages (index = SUB_STAGE id) -> NPC_GROUP")
    L.append("    std::map<int, std::vector<std::vector<Entry>>> stages;")
    L.append("};")
    L.append("")
    L.append("inline const std::map<int, Dungeon>& All()")
    L.append("{")
    L.append("    static const std::map<int, Dungeon> kAll = {")
    for did in sorted(dungeons):
        meta, stages = dungeons[did]
        L.append("        { %d, {" % did)
        L.append("            %s, %d, %d, %d, {" % (
            "true" if meta["relative"] else "false",
            meta["minLevel"], meta["maxLevel"], meta["npcLevel"]))
        for st in sorted(stages):
            # stages: map<int, vector<vector<Entry>>> -- the inner vector
            # index IS the substage id (holes kept as empty vectors)
            L.append("            { %d, {" % st)
            for sub_i, entries in enumerate(stages[st]):
                L.append("              {   // SUB_STAGE%d" % sub_i)
                for e in entries:
                    starts = ", ".join(str(x) for x in e["starts"])

                    def cfloat(v) -> str:
                        s = repr(float(v))
                        return s if ("." in s or "e" in s or "E" in s) \
                            else s + ".0"

                    L.append(
                        "                { %d, %d, %d, %d, %d, %s, %s, %s, %s, %s,"
                        " %s, %s, %s, %s, %s, %d, %sf, %sf, %sf, %sf, { %s } },"
                        % (
                            e["npcID"], e["level"], e["grade"], e["keyCode"],
                            e["rate"],
                            "true" if e["active"] else "false",
                            "true" if e["showGage"] else "false",
                            "true" if e["focusCamera"] else "false",
                            "true" if e["isRight"] else "false",
                            "true" if e["noDrop"] else "false",
                            "true" if e["hasBossGage"] else "false",
                            "true" if e["showBossName"] else "false",
                            "true" if e["showSubBossName"] else "false",
                            "true" if e["siegeMode"] else "false",
                            "true" if e["allyNpc"] else "false",
                            e["bossGaugeHpLines"],
                            cfloat(e["unitScale"]), cfloat(e["addX"]),
                            cfloat(e["addY"]), cfloat(e["addZ"]), starts,
                        ))
                L.append("              },")
            # close stage value vector + stage pair
            L.append("            } },")
        # close stages map + Dungeon aggregate + pair
        L.append("        } } },")
    L.append("    };")
    L.append("    return kAll;")
    L.append("}")
    L.append("")
    L.append("inline const Dungeon* Find(int dungeonIDAndDiff)")
    L.append("{")
    L.append("    auto& all = All();")
    L.append("    auto it = all.find(dungeonIDAndDiff);")
    L.append("    return it == all.end() ? nullptr : &it->second;")
    L.append("}")
    L.append("")
    L.append("}   // namespace StageNpc")
    L.append("")
    return "\n".join(L)


def main() -> int:
    nui = parse_enum(ROOT.parent / "KncWX2Server" / "Common" / "X2Data" /
                     "XSLUnitManager.h", "NPC_UNIT_ID")
    dung = parse_enum(ROOT.parent / "KncWX2Server" / "Common" / "Enum" /
                      "DungeonEnum.h", "DUNGEON_ID")
    meta = parse_dungeon_meta(DATA / "DungeonData.src.lua", dung)

    # one decompiled script per dungeon we have data for
    scripts = {
        "Dungeon_El_Forest_Gate_Normal.declua": ["DI_EL_FOREST_GATE_NORMAL"],
    }
    out: dict[int, tuple[dict, dict]] = {}
    for fname, ids in scripts.items():
        root = parse_root(DATA / fname)
        stages = stage_npc_from(root, nui)
        for did_name in ids:
            did = resolve(did_name, dung, "dungeon id")
            if did not in meta:
                raise ValueError(f"{did_name} missing from DungeonData.src.lua")
            out[did] = (meta[did], stages)

    # sanity: 30040 layout (stage0: 2 substages, stage1: 1 substage)
    st = out[30040][1]
    assert sorted(st) == [0, 1], f"stages {sorted(st)}"
    assert len(st[0]) == 2 and len(st[1]) == 1, "substages"
    total = sum(len(e) for subs in st.values() for e in subs)
    assert total >= 15, f"only {total} NPC_GROUP entries?"

    OUT.write_text(emit(out), encoding="utf-8")
    print(f"wrote {OUT} ({len(out)} dungeon(s), {total} npc entries)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
