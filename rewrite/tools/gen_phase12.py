#!/usr/bin/env python3
"""Phase 12 data generator: socket options + socket roll tables.

Sources (all original 2014-era files):
  rewrite/tools/data/OptionItemData.src.tsv
      SocketData rows (client data036.kom OptionItemData.lua, KOG bytecode
      decoded via lupa -- the committed plaintext intermediate; one
      AddSocketData_LUA record per line, pipe-separated).
  KncWX2Server/ServerResource/TW/SocketItemTable.lua
      g_pCX2SocketItem:AddSocketRandomData(SDT, groupID, rate)
      g_pCX2SocketItem:AddSocketGroup(groupID, beginLv, endLv, optionID, rate)
      (CXSLSocketItem::AddSocketRandomData_LUA / AddSocketGroup_LUA --
      TW region data, plain text).
  KncWX2Server/Common/X2Data/XSLSocketItem.h / .cpp
      enums SOCKET_DATA_TYPE / MAGIC_STONE_ITEM_ID / SOCKET_COUNT and the
      flag-resolved GetSocketDataType / IsMagicStoneItemID switch bodies
      (TWHK active-flag set -> identical to the shipped server).

Output: rewrite/server/phase12_data.h -- header-only tables + inline
switch ports (session.cpp AND testclient.cpp include it; each binary is
its own TU set, same ODR pattern as phase9_data.h).
"""
import argparse
import os
import re
import sys

REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import gen_phase9 as g9   # FLAGS / _strip_comments / _resolve_ifdefs / parse_enum


def parse_option_data(path):
    """OptionItemData.src.tsv -> list of row dicts (id order as committed)."""
    rows = []
    with open(path, encoding="utf-8") as f:
        for line in f:
            if line.startswith("--"):
                continue
            p = line.rstrip("\n").split("|")
            if len(p) < 3 or not p[0].isdigit():
                continue
            r = {
                "id": int(p[0]),
                "type": p[1],
                "stat": [0.0] * 5,
                "rel": [0.0] * 5,
                "flags": "",
                "addLevel": 0,
                "incHP": 0.0,
                "edPer": 0.0,
                "expPer": 0.0,
                "repair": 0.0,   # Phase 13: m_fRepairPriceSale (sidecar)
            }
            i = 2
            # TSV order is (AtkP, AtkM, DefP, DefM, HP); emit canonical
            # KStat order (HP, AtkP, AtkM, DefP, DefM) for both stat+rel.
            if i < len(p) and p[i] == "STAT":
                v = [float(x) for x in p[i + 1:i + 6]]
                r["stat"] = [v[4], v[0], v[1], v[2], v[3]]
                i += 6
            if i < len(p) and p[i] == "REL":
                v = [float(x) for x in p[i + 1:i + 6]]
                r["rel"] = [v[4], v[0], v[1], v[2], v[3]]
                i += 6
            while i < len(p):
                t = p[i]
                if t.startswith("F:"):
                    r["flags"] = t[2:]
                elif t.startswith("AL:"):
                    r["addLevel"] = int(t[3:])
                elif t.startswith("HP:"):
                    r["incHP"] = float(t[3:])
                elif t.startswith("ED:"):
                    r["edPer"] = float(t[3:])
                elif t.startswith("XP:"):
                    r["expPer"] = float(t[3:])
                i += 1
            rows.append(r)
    return rows


def parse_repair_data(path):
    """OptionItemRepair.src.tsv -> {option id: m_fRepairPriceSale}.

    Sidecar extracted from the same data036.kom OptionItemData.lua dump
    (44 rows carry m_fRepairPriceSale; the main TSV schema predates it).
    """
    out = {}
    if not path or not os.path.exists(path):
        return out
    with open(path, encoding="utf-8") as f:
        for line in f:
            if line.startswith("--"):
                continue
            p = line.rstrip("\n").split("|")
            if len(p) == 2 and p[0].isdigit():
                out[int(p[0])] = float(p[1])
    return out


def parse_socket_table(path):
    """SocketItemTable.lua -> (random rows, group rows)."""
    text = g9.read(path)
    rnd = re.findall(
        r"AddSocketRandomData\(\s*SOCKET_DATA_TYPE\[\"(\w+)\"\]\s*,\s*"
        r"(-?\d+)\s*,\s*(-?[\d.]+)\s*\)", text)
    grp = re.findall(
        r"AddSocketGroup\(\s*(-?\d+)\s*,\s*(-?\d+)\s*,\s*(-?\d+)\s*,\s*"
        r"(-?\d+)\s*,\s*(-?[\d.]+)\s*\)", text)
    if not rnd or not grp:
        sys.exit(f"socket table parse failed: {len(rnd)} random / {len(grp)} group")
    return (
        [(t, int(g), float(w)) for t, g, w in rnd],
        [(int(a), int(b), int(c), int(d), float(w))
         for a, b, c, d, w in grp],
    )


def extract_function(rel_path, signature_re):
    """Inner brace block of one CXSLSocketItem method (flag-resolved,
    logging stripped, pre-transform)."""
    path = os.path.join(REPO, rel_path)
    text = open(path, encoding="euc-kr", errors="replace").read()
    m = re.search(signature_re, text)
    if not m:
        sys.exit(f"function not found: {signature_re} in {rel_path}")
    open_brace = text.find("{", m.end())
    end = text.find("\n}", open_brace)
    if open_brace < 0 or end < 0:
        sys.exit(f"function body not found: {signature_re}")
    body = text[open_brace + 1:end]
    body = g9._resolve_ifdefs(g9._strip_comments(body), g9.FLAGS)
    # drop logging statements (START_LOG(...) << ... << END_LOG;)
    body = re.sub(r"START_LOG\s*\(.*?END_LOG\s*;", "", body, flags=re.S)
    return body


def transform(body):
    """CXSLSocketItem/XSLItem identifiers -> Phase12 namespace names."""
    body = body.replace("CXSLItem::", "")
    body = body.replace("CXSLSocketItem::", "")
    # IN/OUT markers only appear in signatures (already cut), keep safe:
    body = re.sub(r"\b(IN|OUT)\s+", "", body)
    return body


def fnum(v):
    """C numeric literal: int when integral, shortest repr otherwise."""
    if v == int(v) and abs(v) < 1e15:
        return str(int(v))
    return repr(float(v))


def ffloat(v):
    """C float literal with explicit '.' so 'f' suffix is valid (12.0f)."""
    s = repr(float(v))
    if "." not in s and "e" not in s and "E" not in s:
        s += ".0"
    return s + "f"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--option-data",
                    default=os.path.join(
                        REPO, "rewrite/tools/data/OptionItemData.src.tsv"))
    ap.add_argument("--repair-data",
                    default=os.path.join(
                        REPO, "rewrite/tools/data/OptionItemRepair.src.tsv"))
    ap.add_argument("--socket-table",
                    default=os.path.join(
                        REPO, "KncWX2Server/ServerResource/TW/SocketItemTable.lua"))
    ap.add_argument("--out",
                    default=os.path.join(REPO, "rewrite/server/phase12_data.h"))
    args = ap.parse_args()
    for p in (args.option_data, args.socket_table):
        if not os.path.exists(p):
            sys.exit(f"missing input: {p}")

    # enums (flag-resolved; XSLSocketItem.h is EUC-KR -- comments stripped)
    sdt = g9.parse_enum("KncWX2Server/Common/X2Data/XSLSocketItem.h",
                        "SOCKET_DATA_TYPE")
    msi = g9.parse_enum("KncWX2Server/Common/X2Data/XSLSocketItem.h",
                        "MAGIC_STONE_ITEM_ID")
    scc = g9.parse_enum("KncWX2Server/Common/X2Data/XSLSocketItem.h",
                        "SOCKET_COUNT")
    itype = g9.parse_enum("KncWX2Server/Common/X2Data/XSLItem.h", "ITEM_TYPE")
    igrade = g9.parse_enum("KncWX2Server/Common/X2Data/XSLItem.h", "ITEM_GRADE")

    rows = parse_option_data(args.option_data)
    repair_map = parse_repair_data(args.repair_data)
    for r in rows:
        r["repair"] = repair_map.get(r["id"], 0.0)
    rnd, grp = parse_socket_table(args.socket_table)

    # validate type strings against the enum
    for r in rows:
        if r["type"] not in sdt:
            sys.exit(f"option {r['id']}: unknown TYPE {r['type']!r}")
    for t, _g, _w in rnd:
        if t not in sdt:
            sys.exit(f"socket random: unknown TYPE {t!r}")

    # GetSocketDataType / IsMagicStoneItemID: flag-resolved switch bodies
    gsdt_body = transform(extract_function(
        "KncWX2Server/Common/X2Data/XSLSocketItem.cpp",
        r"SOCKET_DATA_TYPE CXSLSocketItem::GetSocketDataType\("))
    ims_body = transform(extract_function(
        "KncWX2Server/Common/X2Data/XSLSocketItem.cpp",
        r"bool CXSLSocketItem::IsMagicStoneItemID\("))

    L = []
    A = L.append
    A("// AUTO-GENERATED by rewrite/tools/gen_phase12.py -- do not edit.")
    A("// Phase 12: socket option data (OptionItemData) + socket roll tables")
    A("// (SocketItemTable_TW) + the flag-resolved GetSocketDataType /")
    A("// IsMagicStoneItemID switches (XSLSocketItem.cpp, TWHK flags).")
    A("// Sources: rewrite/tools/data/OptionItemData.src.tsv (client data036.kom")
    A("// OptionItemData.lua decoded), KncWX2Server/ServerResource/TW/")
    A("// SocketItemTable.lua, KncWX2Server/Common/X2Data/XSLSocketItem.*.")
    A("// Included by session.cpp AND testclient.cpp (each binary its own TU")
    A("// set -- same ODR pattern as phase9_data.h).")
    A("#pragma once")
    A("")
    A("#include <algorithm>")
    A("#include <cstdint>")
    A("#include <utility>")
    A("")
    A("namespace Phase12 {")
    A("")
    # ---------------- enums ----------------
    A("// CXSLItem::ITEM_TYPE / ITEM_GRADE (XSLItem.h).")
    A("enum {")
    for name in ("IT_NONE", "IT_WEAPON", "IT_DEFENCE", "IT_ACCESSORY", "IT_SKILL",
                 "IT_QICK_SLOT", "IT_MATERIAL", "IT_SPECIAL", "IT_QUEST",
                 "IT_OUTLAY", "IT_ETC", "IT_SKILL_MEMO"):
        if name in itype:
            A(f"    {name} = {itype[name]},")
    A("};")
    A("")
    A("enum {")
    for name in ("IG_NONE", "IG_UNIQUE", "IG_ELITE", "IG_RARE", "IG_NORMAL",
                 "IG_LOW"):
        if name in igrade:
            A(f"    {name} = {igrade[name]},")
    A("};")
    A("")
    A("// CXSLSocketItem::SOCKET_DATA_TYPE (XSLSocketItem.h:10).")
    A("enum SOCKET_DATA_TYPE {")
    for name, val in sorted(sdt.items(), key=lambda kv: kv[1]):
        A(f"    {name} = {val},")
    A("};")
    A("")
    A("// CXSLSocketItem::MAGIC_STONE_ITEM_ID (XSLSocketItem.h:157).")
    A("enum MAGIC_STONE_ITEM_ID {")
    for name, val in sorted(msi.items(), key=lambda kv: kv[1]):
        A(f"    {name} = {val},")
    A("};")
    A("")
    A("// CXSLSocketItem::SOCKET_COUNT (XSLSocketItem.h:270).")
    A("enum SOCKET_COUNT {")
    for name, val in sorted(scc.items(), key=lambda kv: (kv[1], kv[0])):
        A(f"    {name} = {val},")
    A("};")
    A("")
    # ---------------- SocketData ----------------
    A("// SocketData (XSLSocketItem.h) -- one row per OptionItemData ID.")
    A("// stat order: HP AtkPhysic AtkMagic DefPhysic DefMagic (float cast")
    A("// to int at use time, original (int) truncation).")
    A("struct SocketDataRow {")
    A("    int32_t id;")
    A("    int32_t type;      // SOCKET_DATA_TYPE")
    A("    float   stat[5];   // m_Stat")
    A("    float   rel[5];    // m_kStatRelLVData (GetAndAddStatRelationLevel)")
    A("    // stat/rel order: HP AtkPhysic AtkMagic DefPhysic DefMagic")
    A("    float   incHP;     // m_IncreaseHPRate (0.5 cap accumulator)")
    A("    uint8_t dungeonOnly;  // m_bDungeonOnly")
    A("    uint8_t pvpOnly;      // m_bPVPOnly")
    A("    uint8_t overlap;      // m_bOverLap (set-bonus era, unused)")
    A("    uint8_t levelLinked;  // m_bIsLevelLinkedStat")
    A("    int8_t  addLevel;     // m_cAddLevel (level-linked multiplier)")
    A("    float   edPer;        // m_fIncreaseEDPercent (unused: ED options)")
    A("    float   expPer;       // m_fIncreaseDCBExpPercent (unused)")
    # Phase 13: repair discount (GetRepairItemDiscount sums this per
    # equipped socket option; XSLSocketItem.h:318, sidecar-tsv).
    A("    float   repairPriceSale; // m_fRepairPriceSale (0 default)")
    A("};")
    A("")
    rows_sorted = sorted(rows, key=lambda r: r["id"])
    A("inline const SocketDataRow kSocketData[] = {")
    for r in rows_sorted:
        flags = r["flags"]
        fl = lambda c: "1" if c in flags else "0"
        A(f"    {{ {r['id']}, {sdt[r['type']]},"
          f" {{ {', '.join(fnum(v) for v in r['stat'])} }},"
          f" {{ {', '.join(fnum(v) for v in r['rel'])} }},"
          f" {fnum(r['incHP'])},"
          f" {fl('D')}, {fl('P')}, {fl('O')}, {fl('L')},"
          f" {r['addLevel']}, {fnum(r['edPer'])}, {fnum(r['expPer'])},"
          f" {fnum(r['repair'])} }},")
    A("};")
    A("")
    A("inline const SocketDataRow* FindSocketData(int32_t id) {")
    A("    const SocketDataRow* first = kSocketData;")
    A("    const SocketDataRow* last = kSocketData +")
    A("        sizeof(kSocketData) / sizeof(kSocketData[0]);")
    A("    if (first == last || id < first->id || id > (last - 1)->id)")
    A("        return nullptr;")
    A("    auto it = std::lower_bound(first, last, id,")
    A("        [](const SocketDataRow& r, int32_t v) { return r.id < v; });")
    A("    return (it != last && it->id == id) ? it : nullptr;")
    A("}")
    A("")
    # ---------------- roll tables ----------------
    A("// SocketItemTable:AddSocketRandomData (type -> group lottery).")
    A("struct SocketRandomRow { int32_t type; int32_t group; float rate; };")
    A("inline const SocketRandomRow kSocketRandom[] = {")
    for t, g, w in rnd:
        A(f"    {{ {sdt[t]}, {g}, {ffloat(w)} }},")
    A("};")
    A("")
    A("// SocketItemTable:AddSocketGroup (group -> (enchant range) -> option")
    A("// lottery). Same (group,begin,end) rows merge into one lottery.")
    A("struct SocketGroupRow {")
    A("    int32_t group; int32_t beginLv; int32_t endLv;")
    A("    int32_t option; float rate;")
    A("};")
    A("inline const SocketGroupRow kSocketGroup[] = {")
    for g, b, e, o, w in grp:
        A(f"    {{ {g}, {b}, {e}, {o}, {ffloat(w)} }},")
    A("};")
    A("")
    # ---------------- switch ports ----------------
    A("// XSLSocketItem.cpp:211 -- GetSocketDataType(stone, item type).")
    A("// Flag-resolved + logging stripped by gen_phase12; body otherwise")
    A("// verbatim (TWHK #ifdef set).")
    A("inline int GetSocketDataType(int iItemID, int iItemType) {")
    A(gsdt_body.rstrip())   # inner body already declares + returns
    A("}")
    A("")
    A("// XSLSocketItem.cpp:1173 -- IsMagicStoneItemID (insert-path gate).")
    A("inline bool IsMagicStoneItemID(int iItemID) {")
    A(ims_body.rstrip())
    A("}")
    A("")
    # ---------------- GetSocketCount ----------------
    A("// XSLSocketItem.cpp:68 -- GetSocketCount(grade, type): pure enum")
    A("// table (weapon LOW0/NORMAL1/RARE2/ELITE3/UNIQUE4, defence")
    A("// LOW0/NORMAL1/RARE1/ELITE2/UNIQUE3); IG_NONE/unknown -> SC_NONE.")
    A("inline int GetSocketCount(int iItemGrade, int iItemType) {")
    A("    const bool bIsWeapon = (iItemType == IT_WEAPON);")
    A("    switch (iItemGrade) {")
    A("    case IG_LOW:    return bIsWeapon ? SC_WEAPON_LOW")
    A("                                     : SC_DEFENCE_LOW;")
    A("    case IG_NORMAL: return bIsWeapon ? SC_WEAPON_NORMAL")
    A("                                     : SC_DEFENCE_NORMAL;")
    A("    case IG_RARE:   return bIsWeapon ? SC_WEAPON_RARE")
    A("                                     : SC_DEFENCE_RARE;")
    A("    case IG_ELITE:  return bIsWeapon ? SC_WEAPON_ELITE")
    A("                                     : SC_DEFENCE_ELITE;")
    A("    case IG_UNIQUE: return bIsWeapon ? SC_WEAPON_UNIQUE")
    A("                                     : SC_DEFENCE_UNIQUE;")
    A("    default:        return SC_NONE;")
    A("    }")
    A("}")
    A("")
    A("}   // namespace Phase12")

    with open(args.out, "w", encoding="utf-8") as f:
        f.write("\n".join(L) + "\n")
    print(f"wrote {args.out}: {len(rows)} socket data, {len(rnd)} random, "
          f"{len(grp)} group rows, {len(sdt)} SDT / {len(msi)} MSI enum")


if __name__ == "__main__":
    main()
