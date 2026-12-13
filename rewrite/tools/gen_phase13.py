#!/usr/bin/env python3
"""EnchantTable.lua -> rewrite/server/phase13_data.h (Phase 13).

Parses KncWX2Server/ServerResource/TW/EnchantTable.lua (the TW2014-03
enchant table the TWHK server build loads) into lookup tables for the
ENCHANT_ITEM / DELETE_ITEM / REPAIR_ITEM handlers:

  - probability rows (normal / rare / plus / event) -> lottery weights for
    results {Up1, NoChange, Down1, DownTo0, Break} == NetError
    ERR_ENCHANT_RESULT_00..04 (XSLEnchantItemManager::SetEnchantProbability_LUA
    adds them in exactly that order);
  - support-material enchant limits (SetSupportMaterialLimit /
    SetEventSupportMaterialLimit);
  - the four legacy single stones (SetWeapon/RareWeapon/Armor/RareArmor
    EnchantStone -- SERV_MULTIPLE_BLESSED_ENCHANT_STONE OFF -> int getters);
  - level-range item lookups: new enchant stones (AddEnchantStoneInfo),
    support material + event variant, restore scroll + event variant,
    enchant-plus items, destroy-guard items.

SetEnchantRate (level -> stat multiplier) is emitted as EnchantRateFor
for the GetEquippedStat enchant-rate step (Inventory.cpp:2364 -- Phase 20,
closes D11-3; the old "client display only" claim was wrong). AddAttachItemInfo
/ AddDropRandomEnchantInfo / AddCubeRandomEnchantInfo feed the attach / drop
random-enchant systems (out of Phase 13 scope) and are skipped.

Usage:
    python3 rewrite/tools/gen_phase13.py
"""

import os
import re
import sys

REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
LUA = os.path.join(REPO, "KncWX2Server/ServerResource/TW/EnchantTable.lua")
OUT = os.path.join(REPO, "rewrite/server/phase13_data.h")

# CXSLItem::ITEM_TYPE values (XSLItem.h) -- the lua indexes ITEM_TYPE["..."].
ITEM_TYPE = {
    "IT_NONE": 0, "IT_WEAPON": 1, "IT_DEFENCE": 2, "IT_ACCESSORY": 3,
    "IT_SKILL": 4, "IT_QICK_SLOT": 5, "IT_MATERIAL": 6, "IT_SPECIAL": 7,
    "IT_QUEST": 8, "IT_OUTLAY": 9, "IT_ETC": 10, "IT_SKILL_MEMO": 11,
}


def read(path):
    with open(path, encoding="utf-8", errors="replace") as f:
        return f.read()


def strip_comments(text):
    text = re.sub(r"--\[\[.*?\]\]", "", text, flags=re.S)
    text = re.sub(r"--[^\n]*", "", text)
    return text


def parse_probs(text, fn):
    """SetEnchantProbability[_Event|Rare|Plus]( lv, { Up1=.., ... } ) rows."""
    out = {}
    pat = re.compile(
        rf"{fn}\(\s*(\d+)\s*,\s*\{{([^}}]*)\}}", re.S)
    for m in pat.finditer(text):
        lv = int(m.group(1))
        body = m.group(2)
        vals = []
        for key in ("Up1", "NoChange", "Down1", "DownTo0", "Break"):
            mm = re.search(rf"{key}\s*=\s*(-?[\d.]+)", body)
            if not mm:
                sys.exit(f"{fn} lv {lv}: missing {key}")
            vals.append(float(mm.group(1)))
        if lv in out:
            sys.exit(f"{fn}: duplicate level {lv}")
        out[lv] = vals
    return out


def parse_range_calls(text, fn, with_type):
    """AddXxxInfo( id[, ITEM_TYPE["T"]], lo, hi ) -> rows in file order."""
    rows = []
    typ = r',\s*ITEM_TYPE\["(\w+)"\]' if with_type else ""
    pat = re.compile(
        rf"{fn}\(\s*(-?\d+){typ}\s*,\s*(-?\d+)\s*,\s*(-?\d+)\s*\)")
    for m in pat.finditer(text):
        iid = int(m.group(1))
        if with_type:
            tname = m.group(2)
            if tname not in ITEM_TYPE:
                sys.exit(f"{fn}: unknown ITEM_TYPE {tname!r}")
            itype = ITEM_TYPE[tname]
            lo, hi = int(m.group(3)), int(m.group(4))
        else:
            itype = None
            lo, hi = int(m.group(2)), int(m.group(3))
        rows.append((lo, hi, iid) if itype is None else (lo, hi, iid, itype))
    return rows


def parse_int_call(text, fn):
    m = re.search(rf"{fn}\(\s*(-?\d+)\s*\)", text)
    if not m:
        sys.exit(f"{fn}: not found")
    return int(m.group(1))


def fnum(v):
    if v == int(v) and abs(v) < 1e15:
        return str(int(v))
    return repr(float(v))


def main():
    text = strip_comments(read(LUA))

    probs = parse_probs(text, "SetEnchantProbability")
    probs_event = parse_probs(text, "SetEnchantProbability_Event")
    probs_rare = parse_probs(text, "SetEnchantRareProbability")
    probs_plus = parse_probs(text, "SetEnchantPlusProbability")

    limit = parse_int_call(text, "SetSupportMaterialLimit")
    event_limit = parse_int_call(text, "SetEventSupportMaterialLimit")

    old_weapon = parse_int_call(text, "SetWeaponEnchantStone")
    old_rare_weapon = parse_int_call(text, "SetRareWeaponEnchantStone")
    old_armor = parse_int_call(text, "SetArmorEnchantStone")
    old_rare_armor = parse_int_call(text, "SetRareArmorEnchantStone")

    stones = parse_range_calls(text, "AddEnchantStoneInfo", with_type=True)
    support = parse_range_calls(text, "AddSupportMaterialInfo", False)
    support_ev = parse_range_calls(text, "AddEventSupportMaterialInfo", False)
    restore = parse_range_calls(text, "AddRestoreItemInfo", with_type=True)
    restore_ev = parse_range_calls(text, "AddEventRestoreItemInfo",
                                   with_type=True)
    plus = parse_range_calls(text, "AddEnchantPlusInfo", False)
    guard = parse_range_calls(text, "AddDestroyGuardInfo", False)

    # SetEnchantRate(level, percent) -> stat multiplier per enchant level
    # (GetEquippedStat step 6; XSLEnchantItemManager::m_mapEnchantRate).
    rates = {int(m.group(1)): float(m.group(2)) for m in re.finditer(
        r"SetEnchantRate\(\s*(\d+)\s*,\s*([\d.]+)\s*\)", text)}

    # sanity: normal/rare/plus/event tables cover the levels the handlers use
    for name, tbl in (("prob", probs), ("probEvent", probs_event),
                      ("probPlus", probs_plus)):
        want = set(range(1, 21))
        if set(tbl) != want:
            sys.exit(f"{name}: levels {sorted(tbl)} != 1..20")
    if set(probs_rare) != set(range(1, 10)):
        sys.exit(f"probRare: levels {sorted(probs_rare)} != 1..9")
    if not stones or not support or not support_ev:
        sys.exit("stone/support tables empty")
    if set(rates) != set(range(0, 21)):
        sys.exit(f"rates: levels {sorted(rates)} != 0..20")

    A = []
    A.append("// AUTO-GENERATED by rewrite/tools/gen_phase13.py -- do not edit.")
    A.append("// Phase 13: EnchantTable_TW (ServerResource/TW/EnchantTable.lua)")
    A.append("// for EGS_ENCHANT_ITEM / EGS_DELETE_ITEM / EGS_REPAIR_ITEM.")
    A.append("// Probability rows are lottery weights for ERR_ENCHANT_RESULT")
    A.append("// 00..04 in SetEnchantProbability_LUA order")
    A.append("// (Up1, NoChange, Down1, DownTo0, Break). SetEnchantRate rows")
    A.append("// are emitted as EnchantRateFor (GetEquippedStat step 6).")
    A.append("// Included by session.cpp and testclient.cpp (per-TU statics).")
    A.append("#pragma once")
    A.append("")
    A.append("#include <cstdint>")
    A.append("")
    A.append("namespace Phase13 {")
    A.append("")
    A.append("// {Up1, NoChange, Down1, DownTo0, Break} weights; index = the")
    A.append("// target level passed to GetEnchantResult (current + 1).")
    A.append("struct ProbRow { float w[5]; };")
    A.append("")
    for title, tbl, n in (
            ("kProb", probs, 20),
            ("kProbEvent", probs_event, 20),
            ("kProbRare", probs_rare, 9),
            ("kProbPlus", probs_plus, 20)):
        A.append(f"inline const ProbRow {title}[{n + 1}] = {{")
        A.append("    { { 0.f, 0.f, 0.f, 0.f, 0.f } },  // index 0 unused")
        for lv in range(1, n + 1):
            w = tbl.get(lv, [0.0] * 5)
            A.append("    { { " + ", ".join(fnum(x) for x in w) + " } },")
        A.append("};")
        A.append("")
    A.append(f"constexpr int kSupportLimit = {limit};")
    A.append(f"constexpr int kEventSupportLimit = {event_limit};")
    A.append("")
    A.append("// Legacy single stones (SERV_MULTIPLE_BLESSED_ENCHANT_STONE")
    A.append("// OFF -> scalar getters, XSLEnchantItemManager.h:71-76).")
    A.append(f"constexpr int kOldWeaponStone = {old_weapon};")
    A.append(f"constexpr int kOldRareWeaponStone = {old_rare_weapon};")
    A.append(f"constexpr int kOldArmorStone = {old_armor};")
    A.append(f"constexpr int kOldRareArmorStone = {old_rare_armor};")
    A.append("")
    A.append("// Level-range item lookups (Add*Info rows, file order kept --")
    A.append("// MULTI getters walk in insertion order and take the first id")
    A.append("// present in the inventory).")
    A.append("struct LvItem { int lo; int hi; int id; };")
    A.append("struct LvTypeItem { int lo; int hi; int id; int itype; };")
    A.append("")
    A.append("inline const LvTypeItem kStoneInfo[] = {")
    for lo, hi, iid, itype in stones:
        A.append(f"    {{ {lo}, {hi}, {iid}, {itype} }},")
    A.append("};")
    A.append("")
    A.append("inline const LvItem kSupport[] = {")
    for lo, hi, iid in support:
        A.append(f"    {{ {lo}, {hi}, {iid} }},")
    A.append("};")
    A.append("inline const LvItem kSupportEvent[] = {")
    for lo, hi, iid in support_ev:
        A.append(f"    {{ {lo}, {hi}, {iid} }},")
    A.append("};")
    A.append("inline const LvTypeItem kRestore[] = {")
    for lo, hi, iid, itype in restore:
        A.append(f"    {{ {lo}, {hi}, {iid}, {itype} }},")
    A.append("};")
    A.append("inline const LvTypeItem kRestoreEvent[] = {")
    for lo, hi, iid, itype in restore_ev:
        A.append(f"    {{ {lo}, {hi}, {iid}, {itype} }},")
    A.append("};")
    A.append("inline const LvItem kEnchantPlus[] = {")
    for lo, hi, iid in plus:
        A.append(f"    {{ {lo}, {hi}, {iid} }},")
    A.append("};")
    A.append("inline const LvItem kDestroyGuard[] = {")
    for lo, hi, iid in guard:
        A.append(f"    {{ {lo}, {hi}, {iid} }},")
    A.append("};")
    A.append("")
    A.append("// MULTI getters: every id whose range covers lv (inventory")
    A.append("// presence is checked by the caller, in this order).")
    A.append("template <typename R>")
    A.append("inline int CollectLv(const R* rows, int n, int lv, int* out,")
    A.append("                     int maxOut) {")
    A.append("    int c = 0;")
    A.append("    for (int i = 0; i < n && c < maxOut; ++i)")
    A.append("        if (rows[i].lo <= lv && lv <= rows[i].hi)")
    A.append("            out[c++] = rows[i].id;")
    A.append("    return c;")
    A.append("}")
    A.append("")
    A.append("inline int StoneForLevel(int lv, int itype) {")
    A.append("    for (const LvTypeItem& r : kStoneInfo)")
    A.append("        if (r.itype == itype && r.lo <= lv && lv <= r.hi)")
    A.append("            return r.id;")
    A.append("    return 0;")
    A.append("}")
    A.append("")
    A.append("inline int FirstInLvRange(const LvItem* rows, int n, int lv) {")
    A.append("    for (int i = 0; i < n; ++i)")
    A.append("        if (rows[i].lo <= lv && lv <= rows[i].hi)")
    A.append("            return rows[i].id;")
    A.append("    return 0;")
    A.append("}")
    A.append("")
    A.append("inline int SupportForLevel(int lv) {")
    A.append("    return FirstInLvRange(kSupport,")
    A.append(f"        {len(support)}, lv);")
    A.append("}")
    A.append("")
    A.append("// SetEnchantRate: stat multiplier applied to the pre-rate base")
    A.append("// stat in GetEquippedStat step 6 (Inventory.cpp:2364); levels")
    A.append("// outside the table fall back to 1.f (GetEnchantRate miss).")
    A.append("inline float EnchantRateFor(int lv) {")
    A.append("    static const float kRate[21] = {")
    for i in range(0, 21, 5):
        chunk = ", ".join(f"{rates[j]:.2f}f" for j in range(i, min(i + 5, 21)))
        A.append(f"        {chunk},")
    A.append("    };")
    A.append("    return (lv >= 0 && lv <= 20) ? kRate[lv] : 1.0f;")
    A.append("}")
    A.append("")
    A.append("}  // namespace Phase13")

    with open(OUT, "w", encoding="utf-8") as f:
        f.write("\n".join(A) + "\n")
    print(f"wrote {OUT}: {len(probs)} prob / {len(probs_rare)} rare / "
          f"{len(probs_plus)} plus / {len(probs_event)} event rows, "
          f"{len(stones)} stones, {len(support)}+{len(support_ev)} support, "
          f"{len(restore)}+{len(restore_ev)} restore, {len(plus)} plus, "
          f"{len(guard)} guard")


if __name__ == "__main__":
    main()
