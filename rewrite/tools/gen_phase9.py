#!/usr/bin/env python3
"""Phase 9 data generator: drop tables + item templets + NPC-shop catalog.

Sources (all original 2014-era files):
  KncWX2Server/ServerResource/TW/DropTable.lua
      DropTable:AddToGroup(gid, itemID, weight)
      DropTable:AddMonsterDropInfo{ DungeonID, MonsterID, Exp, ED, EDProperty,
                                    DropItemList={{id,p}..}, DropGroupList={{gid,p}..} }
      (KDropTable::AddToGroup_LUA / AddMonsterDropInfo_LUA -- TW region data)
  KncWX2Server/ServerResource/TW/StaticDropTable.lua
      DropTable:AddStaticDropInfo{ DungeonID, Enable, DropItemList }  (Enable=false skipped)
  Item.lua  (client item templets; rage123450/hk Debug/Data/Item.lua, 46 MB --
             pass --item-lua; NOT committed, only the extracted subset is)
      g_pItemManager:AddItemTemplet{ m_ItemID, m_Price, m_PeriodType,
                                     m_Quantity, m_Endurance, m_ItemType }
  ShopItem.lua (KncWX2Server/ClientScript/Major/ShopItem.lua; --shop-lua)
      g_pItemManager:AddShopItemList_LUA{ SALE_ITEM={}, SALE_ITEM_NPC={{ITEM_LIST}} }
      server-side set is SALE_ITEM + SALE_ITEM_NPC ITEM_LIST only
      (AddShopItemGroup_LUA is a no-op server-side: "서버에서는 파싱할 필요가 없음")

Output: rewrite/server/phase9_data.h -- header-only tables (session.cpp ONLY,
function-local statics, same ODR pattern as stage_npc.h).
"""
import argparse
import os
import re
import sys

REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
ROOT = os.path.join(REPO, "rewrite")

# TWHK active-flag set (g++ -E -dM of ServerDefine.h, TWHK build) -- the
# same source gen_phase3..6 read; Phase 10 equip enums/class maps resolve
# their #ifdefs against it so member numbers match the shipped server.
FLAGS = set()
with open(os.path.join(ROOT, "tools", "active_flags_tw.txt")) as _f:
    for _line in _f:
        _line = _line.strip()
        if _line:
            FLAGS.add(_line)


def _strip_comments(text):
    text = re.sub(r"/\*.*?\*/", "", text, flags=re.S)
    out = []
    for line in text.splitlines():
        i = line.find("//")
        if i >= 0:
            line = line[:i]
        out.append(line)
    return "\n".join(out)


def _resolve_ifdefs(text, flags):
    """Resolve #ifdef/#ifndef/#if defined(...) / #else / #endif. Unknown
    #if forms: drop the directive, keep the body (gen_phase3 copy)."""
    out = []
    stack = []  # (parent_active, branch_active, seen_else)

    def cur():
        return all(s[1] for s in stack) if stack else True

    for line in text.splitlines():
        s = line.strip()
        m = re.match(r"#\s*ifdef\s+(\w+)", s)
        m2 = re.match(r"#\s*ifndef\s+(\w+)", s)
        m3 = re.match(r"#\s*if\s+(!\s*)?defined\s*\(\s*(\w+)\s*\)", s)
        if m:
            stack.append([cur(), cur() and (m.group(1) in flags), False]); continue
        if m2:
            stack.append([cur(), cur() and (m2.group(1) not in flags), False]); continue
        if m3:
            neg = bool(m3.group(1))
            cond = (m3.group(2) in flags) != neg
            stack.append([cur(), cur() and cond, False]); continue
        if re.match(r"#\s*if\s+defined\s*\(\s*\w+\s*\)\s*&&\s*defined\s*\(\s*\w+\s*\)", s):
            names = re.findall(r"defined\s*\(\s*(\w+)\s*\)", s)
            neg = s.lstrip("#").strip().startswith("if !defined")
            cond = all((n in flags) for n in names)
            if neg:
                cond = not cond
            stack.append([cur(), cur() and cond, False]); continue
        if re.match(r"#\s*else", s):
            if stack:
                stack[-1][1] = stack[-1][0] and not stack[-1][1]
            continue
        if re.match(r"#\s*endif", s):
            if stack:
                stack.pop()
            continue
        if re.match(r"#\s*if\b", s):
            stack.append([cur(), cur(), False]); continue
        if re.match(r"#\s*(elif|define|undef|pragma|error|warning|include)\b", s):
            continue
        if cur():
            out.append(line)
    return "\n".join(out)


def parse_enum(rel_path, enum_name):
    """Flag-resolved `enum enum_name { ... }` -> {member: int}."""
    path = os.path.join(REPO, rel_path)
    text = _resolve_ifdefs(
        _strip_comments(open(path, encoding="utf-8", errors="replace").read()),
        FLAGS)
    m = re.search(r"enum\s+" + re.escape(enum_name) + r"\s*\{", text)
    if not m:
        sys.exit(f"enum {enum_name} not found in {rel_path}")
    depth = 1
    i = m.end()
    while i < len(text) and depth:
        if text[i] == "{":
            depth += 1
        elif text[i] == "}":
            depth -= 1
        i += 1
    body = text[m.end():i - 1]
    out = {}
    nxt = 0
    for raw in body.split(","):
        raw = raw.strip()
        if not raw:
            continue
        mm = re.match(r"(\w+)\s*(?:=\s*(-?\d+))?\s*$", raw)
        if not mm:
            continue
        name = mm.group(1)
        if not name.isidentifier():
            continue
        if mm.group(2) is not None:
            nxt = int(mm.group(2))
        out[name] = nxt
        nxt += 1
    if not out:
        sys.exit(f"enum {enum_name}: no members parsed from {rel_path}")
    return out


def parse_class_maps():
    """XSLUnit.cpp class-grade/type maps (flag-resolved) -> three pair
    lists of (from, to) member names: DownGrade, BaseGrade, ToUnitType."""
    path = os.path.join(REPO, "KncWX2Server/Common/X2Data/XSLUnit.cpp")
    text = _resolve_ifdefs(
        _strip_comments(open(path, encoding="utf-8", errors="replace").read()),
        FLAGS)

    def pairs(fn):
        m = re.search(r"CXSLUnit::\w+\s+CXSLUnit::" + fn + r"\s*\([^)]*\)\s*\{",
                      text)
        if not m:
            sys.exit(f"{fn} not found in XSLUnit.cpp")
        depth = 1
        i = m.end()
        while i < len(text) and depth:
            if text[i] == "{":
                depth += 1
            elif text[i] == "}":
                depth -= 1
            i += 1
        body = text[m.end():i - 1]
        res = []
        pending = []
        for line in body.splitlines():
            # `case A: return B;` may share one line (tab-indented originals)
            # while grouped cases span lines -- collect both shapes.
            pending.extend(re.findall(r"case\s+(?:CXSLUnit::)?(UC_\w+)\s*:",
                                      line))
            rm = re.search(r"return\s+(?:CXSLUnit::)?((?:UC|UT)_\w+)\s*;", line)
            if rm and pending:
                for p in pending:
                    res.append((p, rm.group(1)))
                pending = []
        if not res:
            sys.exit(f"{fn}: no case pairs parsed")
        return res

    return (pairs("GetUnitClassDownGrade"), pairs("GetUnitClassBaseGrade"),
            pairs("GetUnitClassToUnitType"))


def read(path):
    with open(path, encoding="utf-8", errors="replace") as f:
        return f.read()


def parse_pair_list(text):
    """{{ id, p }, { id, p },} -> [(id, p), ...]"""
    return [(int(a), float(b)) for a, b in re.findall(
        r"\{\s*(-?\d+)\s*,\s*(-?[\d.]+)\s*\}", text)]


def parse_drop_table(path):
    text = read(path)
    groups = {}   # gid -> [(itemID, weight)]
    for m in re.finditer(r"AddToGroup\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(-?[\d.]+)\s*\)", text):
        gid, iid, w = int(m.group(1)), int(m.group(2)), float(m.group(3))
        groups.setdefault(gid, []).append((iid, w))
    monsters = []  # (dungeonId, npcId, exp, ed, edProperty, items, groupRefs)
    for m in re.finditer(
            r"AddMonsterDropInfo\s*\{(.*?)\n\}", text, re.S):
        body = m.group(1)
        def gi(key, default=0):
            mm = re.search(rf"{key}\s*=\s*(-?\d+)", body)
            return int(mm.group(1)) if mm else default
        def gf(key, default=0.0):
            mm = re.search(rf"{key}\s*=\s*(-?[\d.]+)", body)
            return float(mm.group(1)) if mm else default
        dungeon = gi("DungeonID", -1)
        npc = gi("MonsterID", -1)
        if dungeon == -1 or npc == -1:
            continue
        exp = gi("Exp", -1)
        ed = gi("ED", -1)
        edp = gf("EDProperty", 0.0)
        items = []
        gm = re.search(r"DropItemList\s*=\s*\{(.*)\}", body)  # single-line lists (verified:0 multiline)
        if gm:
            items = parse_pair_list(gm.group(1))
        grefs = []
        gm = re.search(r"DropGroupList\s*=\s*\{(.*)\}", body)  # greedy to last } on the line
        if gm:
            grefs = parse_pair_list(gm.group(1))
        monsters.append((dungeon, npc, exp, ed, edp, items, grefs))
    return groups, monsters


def parse_static_table(path):
    text = read(path)
    out = []  # (dungeonId, items)
    for m in re.finditer(r"AddStaticDropInfo\s*\{(.*?)\n\}", text, re.S):
        body = m.group(1)
        dm = re.search(r"DungeonID\s*=\s*(-?\d+)", body)
        if not dm:
            continue
        em = re.search(r"Enable\s*=\s*(True|False)", body)
        if em and em.group(1) == "False":
            continue
        items = []
        gm = re.search(r"DropItemList\s*=\s*\{(.*)\}", body)  # single-line lists (verified:0 multiline)
        if gm:
            items = parse_pair_list(gm.group(1))
        out.append((int(dm.group(1)), items))
    return out


def parse_item_templets(item_lua, wanted):
    """Extract wanted itemIDs' templets from the 46 MB Item.lua."""
    text = read(item_lua)
    out = {}
    # split on the function call; each block runs until the closing "})"
    for m in re.finditer(r"AddItemTemplet\(\s*\{", text):
        start = m.end()
        end = text.find("})", start)
        if end < 0:
            continue
        block = text[start:end]
        idm = re.search(r"m_ItemID\s*=\s*(\d+)", block)
        if not idm:
            continue
        iid = int(idm.group(1))
        if iid not in wanted:
            continue
        def gi(key, default=0):
            mm = re.search(rf"{key}\s*=\s*(-?\d+)", block)
            return int(mm.group(1)) if mm else default
        def gf(key, default=0.0):
            mm = re.search(rf"{key}\s*=\s*(-?\d+(?:\.\d+)?)", block)
            return float(mm.group(1)) if mm else default
        def gsym(key, default=0):
            # NAMESPACE.SYMBOL -- symbols may contain digits (EP_AC_FACE1)
            mm = re.search(rf"{key}\s*=\s*[A-Za-z_][A-Za-z0-9_]*\."
                           rf"[A-Za-z_][A-Za-z0-9_]*", block)
            if not mm:
                return default
            sym = mm.group(0).split(".")[-1]
            return sym
        def gb(key):
            mm = re.search(rf"{key}\s*=\s*(true|false)", block, re.I)
            return bool(mm) and mm.group(1).lower() == "true"
        period = gsym("m_PeriodType", "PT_INFINITY")
        itype = gsym("m_ItemType", "IT_NONE")
        # Phase 11: flat m_Stat (5 floats, partial keys -> 0) and
        # m_Stat_Relation_Level (5 bytes, partial -> 0; any non-zero makes
        # the templet a "common item" -- XSLItemManager.cpp:322-328).
        stat = {k: 0.0 for k in
                ("hp", "atkP", "atkM", "defP", "defM")}
        sm = re.search(r"m_Stat\s*=\s*\{([^}]*)\}", block)
        if sm:
            for key, dst in (("m_fBaseHP", "hp"), ("m_fAtkPhysic", "atkP"),
                             ("m_fAtkMagic", "atkM"),
                             ("m_fDefPhysic", "defP"),
                             ("m_fDefMagic", "defM")):
                mm = re.search(rf"{key}\s*=\s*(-?\d+(?:\.\d+)?)",
                               sm.group(1))
                if mm:
                    stat[dst] = float(mm.group(1))
        rel = {k: 0 for k in ("hp", "atkP", "atkM", "defP", "defM")}
        rm = re.search(r"m_Stat_Relation_Level\s*=\s*\{([^}]*)\}", block,
                       re.S)
        if rm:
            for key, dst in (("m_byBaseHPRelLV", "hp"),
                             ("m_byAtkPhysicRelLV", "atkP"),
                             ("m_byAtkMagicRelLV", "atkM"),
                             ("m_byDefPhysicRelLV", "defP"),
                             ("m_byDefMagicRelLV", "defM")):
                mm = re.search(rf"{key}\s*=\s*(\d+)", rm.group(1))
                if mm:
                    rel[dst] = int(mm.group(1))
        # Phase 12: m_ItemGrade (absent -> IG_NORMAL, the
        # LUA_GET_VALUE_ENUM default in XSLItemManager.cpp:166) and the
        # templet's built-in socket options (m_vecSocketOption).
        grade = gsym("m_ItemGrade", "IG_NORMAL")
        sock_opt = []
        som = re.search(r"SOCKET_OPTION\s*=\s*\{([^}]*)\}", block)
        if som:
            sock_opt = [int(x) for x in re.findall(r"-?\d+", som.group(1))]
        # Phase 14: RANDOM_SOCKET_GROUP_ID (evaluate/ItemEvaluateCheck
        # walks the group list; pool like sockOpt).
        rsg = []
        rgm = re.search(r"RANDOM_SOCKET_GROUP_ID\s*=\s*\{([^}]*)\}", block)
        if rgm:
            rsg = [int(x) for x in re.findall(r"-?\d+", rgm.group(1))]
        out[iid] = {
            "price": gi("m_Price", 0),
            "quantity": gi("m_Quantity", 0),
            "endurance": gi("m_Endurance", 0),
            "period": period,
            "itemType": itype,
            # Phase 10: equip gates + E_EQUIP slot mapping
            "useLevel": gi("m_UseLevel", 0),
            "useCond": gsym("m_UseCondition", "UC_NONE"),
            "unitType": gsym("m_UnitType", "UT_NONE"),
            "unitClass": gsym("m_UnitClass", "UC_NONE"),
            "eqipPos": gsym("m_EqipPosition", "EP_NONE"),
            "fashion": gb("m_bFashion"),
            "noEquip": gb("m_bNoEquip"),
            "pcBang": gb("m_bIsPcBang"),
            # Phase 11: stat data for GetEquippedStat
            "stat": stat,
            "rel": rel,
            "isCommon": any(rel.values()),
            # Phase 12
            "grade": grade,
            "sockOpt": sock_opt,
            # Phase 13: enchant/delete/repair gates
            "canEnchant": gb("m_bCanEnchant"),
            "priceType": gsym("m_PriceType", "SPT_NONE"),
            "repairED": gf("m_RepairED", 0.0),
            # Phase 14: seal / identify / evaluate / quickslot / use-item
            "maxSealCount": gi("m_ucMaxSealCount", 0),
            "vested": gb("m_bVested"),
            "coolTime": gi("m_CoolTime", 0),
            "canUseInv": gb("m_bCanUseInventory"),
            "rsg": rsg,
            # Phase 15: m_SetID (set bonus collection in GetEquippedStat
            # step 9 -- XSLItemManager UpdateSetIDAndMaxLevelMap:345).
            "setId": gi("m_SetID", 0),
        }
    return out


def parse_char_stat_table(path, ep_enum, ut_enum, uc_enum):
    """CharacterStatTable.lua -> three {key: (atkP,defP,atkM,defM,hp)} maps.

    Rows are positional (TDT_TYPE=1 .. TDT_HP=6):
    { ENUM_NS.SYMBOL, atkP, defP, atkM, defM, hp }.
    """
    text = read(path)
    out = {}
    for tname, enum_map, ns in (
            ("EQIP_POSITION_RELATIVE_STAT_TABLE", ep_enum,
             "EQIP_POSITION"),
            ("CHARACTER_RELATIVE_STAT_TABLE", ut_enum, "UNIT_TYPE"),
            ("SECOND_CLASS_RELATIVE_STAT_TABLE", uc_enum,
             "UNIT_CLASS")):
        m = re.search(re.escape(tname) + r"\s*=\s*\{(.*?)\n\}", text, re.S)
        if not m:
            sys.exit(f"char stat table {tname} not found in {path}")
        rows = {}
        for rm in re.finditer(
                r"\{\s*([A-Za-z_]\w*)\.([A-Za-z_]\w*)\s*,([^}]*)\}", m.group(1),
                re.S):
            rns, sym, rest = rm.group(1), rm.group(2), rm.group(3)
            if rns != ns:
                sys.exit(f"{tname}: bad namespace {rns}.{sym}")
            if sym not in enum_map:
                sys.exit(f"{tname}: unknown symbol {ns}.{sym}")
            nums = [float(x) for x in re.findall(r"-?\d+(?:\.\d+)?", rest)]
            if len(nums) != 5:
                sys.exit(f"{tname}: row {sym} has {len(nums)} values")
            rows[enum_map[sym]] = tuple(nums)
        if not rows:
            sys.exit(f"{tname}: no rows parsed")
        out[tname] = rows
    return out


def parse_shop(shop_lua):
    text = read(shop_lua)
    sell = set()
    for m in re.finditer(r"SALE_ITEM\s*=\s*\{(.*?)\}", text, re.S):
        for tok in re.findall(r"\d+", m.group(1)):
            sell.add(int(tok))
    for m in re.finditer(r"ITEM_LIST\s*=\s*\{(.*?)\}", text, re.S):
        for tok in re.findall(r"\d+", m.group(1)):
            sell.add(int(tok))
    return sell


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--drop-table",
                    default=os.path.join(REPO, "KncWX2Server/ServerResource/TW/DropTable.lua"))
    ap.add_argument("--static-table",
                    default=os.path.join(REPO, "KncWX2Server/ServerResource/TW/StaticDropTable.lua"))
    ap.add_argument("--item-lua", default="/tmp/Item.lua",
                    help="client Item.lua (rage123450/hk Debug/Data/Item.lua)")
    ap.add_argument("--shop-lua", default="/tmp/ShopItem.lua",
                    help="ClientScript/Major/ShopItem.lua")
    ap.add_argument("--char-stat-lua",
                    default=os.path.join(
                        REPO, "rewrite/tools/data/CharacterStatTable.src.lua"),
                    help="CharacterStatTable.lua (HK 2014-03-13 plaintext)")
    ap.add_argument("--out",
                    default=os.path.join(REPO, "rewrite/server/phase9_data.h"))
    args = ap.parse_args()

    for p in (args.drop_table, args.static_table, args.item_lua,
              args.shop_lua, args.char_stat_lua):
        if not os.path.exists(p):
            sys.exit(f"missing input: {p}")

    groups, monsters = parse_drop_table(args.drop_table)
    statics = parse_static_table(args.static_table)
    shop = parse_shop(args.shop_lua)

    # item templets: everything referenced by drops (unary + group members) + shop
    wanted = set(shop)
    for _d, _n, _e, _ed, _p, items, grefs in monsters:
        wanted.update(i for i, _ in items)
        for gid, _w in grefs:
            wanted.update(i for i, _ in groups.get(gid, []))
    for _d, items in statics:
        wanted.update(i for i, _ in items)
    wanted.update((127000, 127010, 127020))  # EDI_BRONZE/SILVER/GOLD_ED
    # Phase 11 test fixtures (P11 stat deltas): common weapon for UT_ARME
    # (UseLevel 4, rel 7/4/4 -> CalcCommonItemStat golden) + flat weapon.
    wanted.update((10040201,))
    # Phase 14 fixtures: seal target (vested, maxSeal 5, RSG {1010} ->
    # evaluate target too), seal scrolls (grade-gated), identify
    # stone/unknown pair, miracle cube, restore scrolls, socket-expand
    # materials, quickslot cooldown item, canUseInventory consumable.
    wanted.update((
        30155,             # vested weapon, maxSeal 5, RSG {1010}, grade ELITE
        214370, 214390,    # CI_SEAL_ITEM_NORMAL / ELITE scrolls
        130047, 130054,    # ATI_UNKNOWN + ATI_IDENTIFY_STONE (identify src/req)
        130048, 130049, 130050, 130051, 130052, 130053,  # identify results
        130055,            # ATI_UNKNOWN_STONE (reverse identify)
        270848,            # miracle cube Lv.1 (restore-eval support)
        270851,            # miracle cube Lv.41-50 (lv50 30155 target)
        206880, 130545,    # restore scroll weapon/defence Lv0-20
        206910,            # restore scroll weapon Lv41-50 (30155)
        72000,             # quickslot item m_CoolTime=60
        78020,             # m_bCanUseInventory=True consumable
        # socket-expand materials 117434/117435 absent from Item.lua
        # (FieldBossData-only ids) -> SQL fixture rows, no templet.
    ))
    # Phase 15 fixtures: set bonus -- ARME twins of the ELSWORD sets
    # (Villager1 is UC_ARME_VIOLET_MAGE): set 151 (fashion defence,
    # 5 pieces, tiers 2/4/5 -> tier5 = +100 atk/def via options
    # 314/414/520/620), set 221 (fashion defence with flat stats,
    # tier5 = option 2320 HP-rate 0.2), set 2689 (accessories absent
    # from SetItem data -> GetSetItem null path).
    wanted.update((
        130235, 130236, 130237, 130238, 130239,  # set151 five pieces
        130560, 130561, 130562, 130563, 130564,  # set221 five pieces
        30247, 30248,                            # set2689 no-data pair
    ))
    templets = parse_item_templets(args.item_lua, wanted)

    missing = wanted - set(templets)
    if missing:
        print(f"warning: {len(missing)} referenced item(s) absent from Item.lua "
              f"(e.g. {sorted(missing)[:5]})", file=sys.stderr)

    # ---------------------------------------------------------------- emit
    period_enum = {"PT_INFINITY": 0, "PT_ENDURANCE": 1, "PT_QUANTITY": 2}
    pricetype_enum = {"SPT_NONE": 0, "SPT_CASH": 1, "SPT_GP": 2}
    itemtype_enum = {
        "IT_NONE": 0, "IT_WEAPON": 1, "IT_DEFENCE": 2, "IT_ACCESSORY": 3,
        "IT_SKILL": 4, "IT_QICK_SLOT": 5, "IT_MATERIAL": 6, "IT_SPECIAL": 7,
        "IT_QUEST": 8, "IT_OUTLAY": 9, "IT_ETC": 10, "IT_SKILL_MEMO": 11,
    }

    # Phase 10: equip enums -- flag-resolved from the original headers so
    # member numbers match the TWHK server build exactly.
    ep_enum = parse_enum("KncWX2Server/Common/X2Data/XSLUnit.h",
                         "EQIP_POSITION")
    nesi_enum = parse_enum("KncWX2Server/Common/X2Data/XSLUnit.h",
                           "NOW_EQIP_SLOT_ID")
    ut_enum = parse_enum("KncWX2Server/Common/X2Data/XSLUnit.h", "UNIT_TYPE")
    uc_enum = parse_enum("KncWX2Server/Common/X2Data/XSLUnit.h", "UNIT_CLASS")
    usecond_enum = parse_enum("KncWX2Server/Common/X2Data/XSLItem.h",
                              "USE_CONDITION")
    ig_enum = parse_enum("KncWX2Server/Common/X2Data/XSLItem.h",
                         "ITEM_GRADE")   # Phase 12: socket cost/count grade
    down_pairs, base_pairs, type_pairs = parse_class_maps()
    # Phase 11: CXSLCharacterStatTable data (HK 2014-03-13 client).
    char_stat = parse_char_stat_table(args.char_stat_lua,
                                      ep_enum, ut_enum, uc_enum)

    L = []
    L.append("// AUTO-GENERATED by rewrite/tools/gen_phase9.py -- do not edit.")
    L.append("// Phase 9 drop pipeline + item templets + NPC-shop catalog.")
    L.append("// Phase 10: equip fields on ItemTemplet + inventory/equip enums")
    L.append("// + BaseSlotSize + CXSLUnit class-grade maps (TWHK flags).")
    L.append("// Phase 11: ItemTemplet stat/StatRelationLevel fields +")
    L.append("// CXSLCharacterStatTable (A/B/C) for GetEquippedStat.")
    L.append("// Sources: ServerResource/TW/DropTable.lua + StaticDropTable.lua")
    L.append("// (KDropTable lua API), client Item.lua templet subset,")
    L.append("// ClientScript/Major/ShopItem.lua (server npc-sell set = SALE_ITEM")
    L.append("// + SALE_ITEM_NPC ITEM_LIST; AddShopItemGroup_LUA is a server no-op).")
    L.append("// Included by session.cpp ONLY (function-local statics, ODR-safe")
    L.append("// under gnu++14 -- same pattern as stage_npc.h).")
    L.append("#pragma once")
    L.append("")
    L.append("#include <algorithm>")
    L.append("#include <cstdint>")
    L.append("#include <utility>")
    L.append("#include <vector>")
    L.append("")
    L.append("namespace Phase9 {")
    L.append("")
    L.append("struct Weighted { int id; float weight; };")
    L.append("")
    L.append("struct MonsterDrop {")
    L.append("    int   dungeonId;   // GetDungeonIDAndDif() key (dungeon+difficulty)")
    L.append("    int   npcId;")
    L.append("    int   exp;         // DropTable Exp marker (>0 -> NpcExpTable + endurance)")
    L.append("    int   ed;          // base ED (NormalNpcDropItem: 10 + ed*npcLevel)")
    L.append("    float edProperty;  // ED roll: (rand/RAND_MAX) < edProperty")
    L.append("    const Weighted* items;")
    L.append("    int   nItems;")
    L.append("    const Weighted* groups;   // DCP_ITEM_GROUP refs into Groups()")
    L.append("    int   nGroups;")
    L.append("};")
    L.append("")
    L.append("struct Group { int id; const Weighted* items; int n; };")
    L.append("")
    L.append("struct StaticDrop { int dungeonId; const Weighted* items; int n; };")
    L.append("")
    L.append("struct ItemTemplet {")
    L.append("    int32_t id;")
    L.append("    int32_t price;      // m_Price (ED shop price per unit)")
    L.append("    int32_t quantity;   // m_Quantity (max stack for PT_QUANTITY)")
    L.append("    int16_t endurance;  // m_Endurance")
    L.append("    uint8_t periodType; // PT_INFINITY=0 / PT_ENDURANCE=1 / PT_QUANTITY=2")
    L.append("    uint8_t itemType;   // CXSLItem::ITEM_TYPE (IT_OUTLAY=9 -> no inventory insert)")
    L.append("    int16_t useLevel;   // m_UseLevel (IsAbleToEquip level gate)")
    L.append("    uint8_t useCondition; // USE_CONDITION (UC_* -> USECOND_* below)")
    L.append("    uint8_t unitType;   // UNIT_TYPE m_UnitType")
    L.append("    int16_t unitClass;  // UNIT_CLASS m_UnitClass")
    L.append("    uint8_t eqipPosition; // EQIP_POSITION m_EqipPosition")
    L.append("    bool fashion;       // m_bFashion")
    L.append("    bool noEquip;       // m_bNoEquip")
    L.append("    bool pcBang;        // m_bIsPcBang (ST_PC_BANG gate)")
    # Phase 11: stat payloads for KInventory::GetEquippedStat
    L.append("    float statHP;       // m_Stat.m_fBaseHP (flat path)")
    L.append("    float statAtkP;     // m_Stat.m_fAtkPhysic")
    L.append("    float statAtkM;     // m_Stat.m_fAtkMagic")
    L.append("    float statDefP;     // m_Stat.m_fDefPhysic")
    L.append("    float statDefM;     // m_Stat.m_fDefMagic")
    L.append("    uint8_t relHP;      // m_Stat_Relation_Level bytes")
    L.append("    uint8_t relAtkP;")
    L.append("    uint8_t relAtkM;")
    L.append("    uint8_t relDefP;")
    L.append("    uint8_t relDefM;")
    L.append("    bool isCommon;      // any rel != 0 (XSLItemManager:322)")
    # Phase 12: socket fields -- m_ItemGrade (GetSocketCount / cost factor)
    # and the templet's built-in m_vecSocketOption (GetEquippedStat 8b).
    L.append("    uint8_t itemGrade;  // IG_* (absent -> IG_NORMAL, parser default)")
    L.append("    int32_t sockOptOff; // offset into kSockOptPool (-1 = none)")
    L.append("    int8_t nSockOpt;    // length of the templet socket-option list")
    # Phase 13: enchant/delete/repair gates (m_bCanEnchant / SHOP_PRICE_TYPE
    # / m_RepairED -- XSLItem.h:1323/63/1348).
    L.append("    bool canEnchant;    // m_bCanEnchant (absent -> false)")
    L.append("    uint8_t priceType;  // SHOP_PRICE_TYPE (SPT_NONE=0/CASH=1/GP=2)")
    L.append("    float repairED;     // m_RepairED (ED per 1 endurance restored)")
    # Phase 14: seal (SealItem/UnsealItem), evaluate (ItemEvaluateCheck
    # walks RANDOM_SOCKET_GROUP_ID), quickslot cooldown, use-in-inventory.
    L.append("    uint8_t maxSealCount; // m_ucMaxSealCount (255 = SEAL_COUNT_MAX)")
    L.append("    bool vested;        // m_bVested (Seal gate 08: false -> err)")
    L.append("    int16_t coolTime;   // m_CoolTime (seconds, quickslot gate)")
    L.append("    bool canUseInv;     // m_bCanUseInventory (UseItemInInventory)")
    L.append("    int32_t rsgOff;     // offset into kRsgPool (-1 = none)")
    L.append("    int8_t nRsg;        // length of RANDOM_SOCKET_GROUP_ID list")
    L.append("    int32_t setId;      // m_SetID (Phase 15 set bonus)")
    L.append("};")
    L.append("")

    # ---- Phase 10: inventory / equip enums (values == original TWHK) ----
    L.append("// CXSLInventory::INVENTORY_CATEGORY (XSLInventory.h) -- flat enum.")
    L.append("constexpr int ST_NONE = 0, ST_EQUIP = 1, ST_ACCESSORY = 2,")
    L.append("              ST_MATERIAL = 3, ST_SPECIAL = 4, ST_QUEST = 5,")
    L.append("              ST_QUICK_SLOT = 6, ST_AVARTA = 7, ST_BANK = 8,")
    L.append("              ST_E_EQUIP = 9, ST_E_SKILL = 10,")
    L.append("              ST_E_QUICK_SLOT = 11, ST_PC_BANG = 12,")
    L.append("              ST_PET = 13, ST_SHARE_BANK = 14,")
    L.append("              ST_E_DEFENCE_QUICK_SLOT = 15, ST_END = 16;")
    L.append("")

    def emit_enum_block(title, mapping, rename=None):
        L.append(title)
        for name, val in sorted(mapping.items(), key=lambda kv: kv[1]):
            # rename strips the shared UC_ prefix: UC_ONE_CLASS -> USECOND_ONE_CLASS
            out_name = name if rename is None else rename + name[3:]
            L.append(f"constexpr int {out_name} = {val};")
        L.append("")

    emit_enum_block(
        "// CXSLUnit::EQIP_POSITION (XSLUnit.h, TWHK flags).",
        ep_enum)
    emit_enum_block(
        "// CXSLUnit::NOW_EQIP_SLOT_ID -- E_EQUIP slot indices (NESI_END ="
        " slot count).", nesi_enum)
    emit_enum_block("// CXSLUnit::UNIT_TYPE.", ut_enum)
    emit_enum_block(
        "// CXSLUnit::UNIT_CLASS (renamed UCLASS_ to dodge the"
        " XSLItem UC_* collision).", uc_enum, rename="UCLASS_")
    emit_enum_block(
        "// CXSLItem::USE_CONDITION (renamed USECOND_*).",
        usecond_enum, rename="USECOND_")

    # KInventory::GetBaseSlotSize (Inventory.cpp:498) -- TWHK build:
    # default 16, SPECIAL 24 (SERV_REFORM_INVENTORY_INT), AVARTA 224
    # (REFORM_INVENTORY_TEST + AVATAR_CHARTER_FOUR), E_EQUIP = NESI_END,
    # bank 8, share-bank 48 (SERV_SHARING_BANK_TEST), pet 0, defence
    # quickslot 4 (SERV_NEW_DEFENCE_DUNGEON).
    L.append("// KInventory::GetBaseSlotSize (Inventory.cpp:498), TWHK flags.")
    L.append("inline int BaseSlotSize(int cat) {")
    L.append("    switch (cat) {")
    L.append("    case ST_NONE: return 0;")
    L.append("    case ST_BANK: return 8;")
    L.append("    case ST_SHARE_BANK: return 48;")
    L.append("    case ST_E_EQUIP: return NESI_END;")
    L.append("    case ST_E_SKILL: return 3;   // NSSI_END")
    L.append("    case ST_E_QUICK_SLOT: return 3;")
    L.append("    case ST_AVARTA: return 224;")
    L.append("    case ST_SPECIAL: return 24;")
    L.append("    case ST_PET: return 0;       // pets summon-gated anyway")
    L.append("    case ST_E_DEFENCE_QUICK_SLOT: return 4;")
    L.append("    default: return 16;         // TWHK default (equip/acc/...)")
    L.append("    }")
    L.append("}")
    L.append("")

    # CXSLUnit class-grade helpers (XSLUnit.cpp) -- numeric cases so the
    # header numbers (flag-resolved above) are the single source of truth.
    def emit_class_map(fn, pairs, to_kind):
        L.append(f"// CXSLUnit::{fn} (XSLUnit.cpp), TWHK flags.")
        L.append(f"inline int {fn}(int c) {{")
        L.append("    switch (c) {")
        for frm, to in pairs:
            fv = uc_enum.get(frm)
            if fv is None:
                sys.exit(f"{fn}: unknown member {frm}")
            if to_kind == "uc":
                tv = uc_enum.get(to)
                if tv is None:
                    sys.exit(f"{fn}: unknown target {to}")
            else:
                tv = ut_enum.get(to)
                if tv is None:
                    sys.exit(f"{fn}: unknown target {to}")
            L.append(f"    case {fv} /*{frm}*/: return {tv} /*{to}*/;")
        L.append("    }")
        L.append("    return 0;   // original falls off the switch -> UC_NONE")
        L.append("}")
        L.append("")

    emit_class_map("UnitClassDownGrade", down_pairs, "uc")
    emit_class_map("UnitClassBaseGrade", base_pairs, "uc")
    emit_class_map("UnitClassToUnitType", type_pairs, "ut")

    # ---- Phase 11: CXSLCharacterStatTable (CharacterStatTable.lua) ----
    L.append("// CXSLCharacterStatTable KCharStatData -- HK client"
             " 2014-03-13 CharacterStatTable.lua")
    L.append("// (tools/data/CharacterStatTable.src.lua); columns follow"
             " TDT order minus the enum:")
    L.append("// atkP, defP, atkM, defM, hp.")
    L.append("struct CharStatRow {")
    L.append("    float atkP, defP, atkM, defM, hp;")
    L.append("};")
    L.append("")
    for tname, title in (
            ("EQIP_POSITION_RELATIVE_STAT_TABLE",
             "EQIP_POSITION_RELATIVE_STAT_TABLE (per-equip-position C)"),
            ("CHARACTER_RELATIVE_STAT_TABLE",
             "CHARACTER_RELATIVE_STAT_TABLE (per-unit-type B)"),
            ("SECOND_CLASS_RELATIVE_STAT_TABLE",
             "SECOND_CLASS_RELATIVE_STAT_TABLE (per-2nd-job A)")):
        L.append(f"// {title}.")
        L.append(f"struct StatTableRow_{tname.split('_')[0].lower()} "
                 "{ int key; CharStatRow v; };")
        rows = char_stat[tname]
        L.append(f"inline const StatTableRow_{tname.split('_')[0].lower()} "
                 f"{tname}[] = {{")
        for key in sorted(rows):
            a, d, am, dm, hp = rows[key]
            L.append(f"    {{ {key}, {{ {a:g}, {d:g}, {am:g}, {dm:g},"
                     f" {hp:g} }} }},")
        L.append("};")
        L.append("")

    def emit_stat_finder(fn, tname):
        rowt = f"StatTableRow_{tname.split('_')[0].lower()}"
        L.append(f"inline const CharStatRow* {fn}(int key) {{")
        L.append(f"    for (const {rowt}& r : {tname})")
        L.append("        if (r.key == key) return &r.v;")
        L.append("    return nullptr;")
        L.append("}")
        L.append("")
    emit_stat_finder("FindEqipStat", "EQIP_POSITION_RELATIVE_STAT_TABLE")
    emit_stat_finder("FindUnitTypeStat", "CHARACTER_RELATIVE_STAT_TABLE")
    emit_stat_finder("FindClassStat", "SECOND_CLASS_RELATIVE_STAT_TABLE")

    # ---- weighted item lists (flat storage, pointers into it)
    flat_items = []   # list of Weighted dicts per owner
    def emit_weighted(name, pairs):
        if not pairs:
            L.append(f"inline const Weighted {name}[] = {{ {{ -1, 0.0f }} }};")
            return name, 0
        body = ", ".join(f"{{ {i}, {w!r}f }}" for i, w in pairs)
        L.append(f"inline const Weighted {name}[] = {{ {body} }};")
        return name, len(pairs)

    # groups
    L.append("// DropTable:AddToGroup -> KDropTable m_mapDropGroup (KLottery weights)")
    gnames = {}
    for gid in sorted(groups):
        nm, n = emit_weighted(f"kGroup{gid}", groups[gid])
        gnames[gid] = (nm, n)
    L.append("")
    L.append("inline const Group Groups[] = {")
    for gid in sorted(groups):
        nm, n = gnames[gid]
        L.append(f"    {{ {gid}, {nm}, {n} }},")
    L.append("};")
    L.append("")

    # monsters
    L.append("// DropTable:AddMonsterDropInfo (key: dungeon+difficulty, npc);")
    L.append("// lookup order = (dungeonIdAndDif, npc) then (0, npc) -- KDropTable")
    L.append("// NormalNpcDropItem fallback.")
    for idx, (dungeon, npc, exp, ed, edp, items, grefs) in enumerate(monsters):
        nm, n = emit_weighted(f"kM{idx}I", items)
        gn, ng = emit_weighted(f"kM{idx}G", grefs)
        L.append(f"inline const MonsterDrop kMonster{idx} = "
                 f"{{ {dungeon}, {npc}, {exp}, {ed}, {edp!r}f, {nm}, {n}, {gn}, {ng} }};")
    L.append("inline const MonsterDrop Monsters[] = {")
    for idx in range(len(monsters)):
        L.append(f"    kMonster{idx},")
    L.append("};")
    L.append("")

    # statics
    L.append("// StaticDropTable:AddStaticDropInfo (Enable=false skipped;")
    L.append("// no key -> StaticDropItem returns with no drops).")
    for idx, (dungeon, items) in enumerate(statics):
        nm, n = emit_weighted(f"kS{idx}I", items)
        L.append(f"inline const StaticDrop kStatic{idx} = {{ {dungeon}, {nm}, {n} }};")
    L.append("inline const StaticDrop Statics[] = {")
    for idx in range(len(statics)):
        L.append(f"    kStatic{idx},")
    L.append("};")
    L.append("")

    # item templets (sorted by id)
    L.append("// Item.lua templet subset for items reachable from drops + shop.")
    # Phase 12: flat pool of templet socket-option lists (m_vecSocketOption),
    # referenced from ItemTemplet.sockOptOff / nSockOpt.
    sock_pool = []
    sock_off = {}
    for iid in sorted(templets):
        opts = templets[iid]["sockOpt"]
        if not opts:
            continue
        sock_off[iid] = len(sock_pool)
        sock_pool.extend(opts)
    L.append("inline const int32_t kSockOptPool[] = {")
    for i in range(0, len(sock_pool), 16):
        L.append("    " + ", ".join(str(v) for v in sock_pool[i:i + 16]) + ",")
    if not sock_pool:
        L.append("    0,")
    L.append("};")
    L.append("")
    # Phase 14: flat pool of RANDOM_SOCKET_GROUP_ID lists (evaluate
    # walks kRsgPool[rsgOff .. rsgOff+nRsg)).
    rsg_pool = []
    rsg_off = {}
    for iid in sorted(templets):
        groups = templets[iid]["rsg"]
        if not groups:
            continue
        rsg_off[iid] = len(rsg_pool)
        rsg_pool.extend(groups)
    L.append("inline const int32_t kRsgPool[] = {")
    for i in range(0, len(rsg_pool), 16):
        L.append("    " + ", ".join(str(v) for v in rsg_pool[i:i + 16]) + ",")
    if not rsg_pool:
        L.append("    0,")
    L.append("};")
    L.append("")
    L.append("inline const ItemTemplet Items[] = {")
    for iid in sorted(templets):
        t = templets[iid]
        p = period_enum.get(t["period"], 0)
        it = itemtype_enum.get(t["itemType"], 0)
        ep = ep_enum.get(t["eqipPos"], 0)
        uc = usecond_enum.get(t["useCond"], 0)
        ut = ut_enum.get(t["unitType"], 0)
        ucl = uc_enum.get(t["unitClass"], 0)
        for key, sym, table in (("eqipPos", t["eqipPos"], ep_enum),
                                ("useCond", t["useCond"], usecond_enum),
                                ("unitType", t["unitType"], ut_enum),
                                ("unitClass", t["unitClass"], uc_enum)):
            if sym not in table:
                sys.exit(f"item {iid}: unknown {key} symbol {sym!r}")
        if t["grade"] not in ig_enum:
            sys.exit(f"item {iid}: unknown itemGrade symbol {t['grade']!r}")
        ig = ig_enum[t["grade"]]
        if t["priceType"] not in pricetype_enum:
            sys.exit(f"item {iid}: unknown priceType symbol {t['priceType']!r}")
        spt = pricetype_enum[t["priceType"]]
        soff = sock_off.get(iid, -1)
        sn = len(t["sockOpt"]) if soff >= 0 else 0
        roff = rsg_off.get(iid, -1)
        rn = len(t["rsg"]) if roff >= 0 else 0
        fl = lambda b: "true" if b else "false"
        s, r = t["stat"], t["rel"]
        L.append(
            f"    {{ {iid}, {t['price']}, {t['quantity']}, {t['endurance']},"
            f" {p}, {it}, {t['useLevel']}, {uc}, {ut}, {ucl}, {ep},"
            f" {fl(t['fashion'])}, {fl(t['noEquip'])},"
            f" {fl(t['pcBang'])},"
            f" {s['hp']:g}, {s['atkP']:g}, {s['atkM']:g},"
            f" {s['defP']:g}, {s['defM']:g},"
            f" {r['hp']}, {r['atkP']}, {r['atkM']}, {r['defP']},"
            f" {r['defM']}, {fl(t['isCommon'])},"
            f" {ig}, {soff}, {sn}, {fl(t['canEnchant'])}, {spt},"
            f" {t['repairED']:g}, {t['maxSealCount']}, {fl(t['vested'])},"
            f" {t['coolTime']}, {fl(t['canUseInv'])}, {roff}, {rn},"
            f" {t['setId']} }},")
    L.append("};")
    L.append("")

    # npc sell set
    L.append("// CXSLItemManager::m_setNpcSellEDItemList (ShopItem.lua server set).")
    L.append("inline const int32_t NpcSellItems[] = {")
    for iid in sorted(shop):
        L.append(f"    {iid},")
    L.append("};")
    L.append("")

    # lookup helpers
    L.append("inline const ItemTemplet* FindItem(int32_t id) {")
    L.append("    const ItemTemplet* first = Items;")
    L.append("    const ItemTemplet* last = Items + sizeof(Items) / sizeof(Items[0]);")
    L.append("    if (first == last || id < first->id || id > (last - 1)->id) return nullptr;")
    L.append("    auto it = std::lower_bound(first, last, id,")
    L.append("        [](const ItemTemplet& t, int32_t v) { return t.id < v; });")
    L.append("    return (it != last && it->id == id) ? it : nullptr;")
    L.append("}")
    L.append("")
    L.append("inline bool IsNpcSellEDItem(int32_t id) {")
    L.append("    const int32_t* first = NpcSellItems;")
    L.append("    const int32_t* last = NpcSellItems + sizeof(NpcSellItems) / sizeof(NpcSellItems[0]);")
    L.append("    return std::binary_search(first, last, id);")
    L.append("}")
    L.append("")
    # KInventory::GetSuitableCategory single-int overload (Inventory.cpp:
    # 11696): pcBang/fashion branch FIRST, then ITEM_TYPE -> SORT bucket.
    # Real IT values: NONE0 WEAPON1 DEFENCE2 ACCESSORY3 SKILL4 QICK5
    # MATERIAL6 SPECIAL7 QUEST8 OUTLAY9 ETC10 SKILL_MEMO11 PET12 RIDING13
    # (XSLItem.h:17). SKILL_NOTE is #defined -> MEMO goes SPECIAL.
    # Takes the templet now that gen parses m_bIsPcBang/m_bFashion (P10).
    L.append("inline int SuitableCategory(const ItemTemplet& t) {")
    L.append("    if (t.pcBang) return 12;    // ST_PC_BANG (SERV_PC_BANG_PRE)")
    L.append("    if (t.fashion) return 7;    // ST_AVARTA")
    L.append("    switch (t.itemType) {")
    L.append("    case 1: case 2: return 1;   // WEAPON/DEFENCE -> ST_EQUIP")
    L.append("    case 3:          return 2;   // ACCESSORY       -> ST_ACCESSORY")
    L.append("    case 5:          return 6;   // QICK_SLOT       -> ST_QUICK_SLOT")
    L.append("    case 6:          return 3;   // MATERIAL        -> ST_MATERIAL")
    L.append("    case 7:          return 4;   // SPECIAL         -> ST_SPECIAL")
    L.append("    case 8:          return 5;   // QUEST           -> ST_QUEST")
    L.append("    case 11: case 12: case 13: return 4;  // MEMO/PET/RIDING -> SPECIAL")
    L.append("    default:         return 0;   // NONE/SKILL/OUTLAY/ETC -> ST_NONE")
    L.append("    }")
    L.append("}")
    L.append("")
    L.append("// KDropTable::NormalNpcDropItem lookup: (dungeon, npc) then (0, npc).")
    L.append("inline const MonsterDrop* FindMonsterDrop(int dungeonId, int npcId) {")
    L.append("    const MonsterDrop* fallback = nullptr;")
    L.append("    for (const MonsterDrop& m : Monsters) {")
    L.append("        if (m.npcId != npcId) continue;")
    L.append("        if (m.dungeonId == dungeonId) return &m;")
    L.append("        if (m.dungeonId == 0) fallback = &m;")
    L.append("    }")
    L.append("    return fallback;")
    L.append("}")
    L.append("")
    L.append("inline const StaticDrop* FindStaticDrop(int dungeonId) {")
    L.append("    for (const StaticDrop& s : Statics)")
    L.append("        if (s.dungeonId == dungeonId) return &s;")
    L.append("    return nullptr;")
    L.append("}")
    L.append("")
    L.append("inline const Group* FindGroup(int id) {")
    L.append("    for (const Group& g : Groups)")
    L.append("        if (g.id == id) return &g;")
    L.append("    return nullptr;")
    L.append("}")
    L.append("")
    # Lottery cases carry item ids and group ids in one KLottery map; group
    # ids are small (AddToGroup), item ids are large -- the caller needs to
    # tell which kind came back out of LotDecide.
    L.append("inline bool IsGroupID(int id) { return id < 1000000; }")
    L.append("")
    # CXSLDungeon::IsItemDropDungeon (XSLDungeon.cpp:1191): blocks specific
    # quest-item ids in the tutorial dungeon. GetDungeonIDAndDif packs
    # dungeon+difficulty (difficulty 0..3) -- matching on the dungeon part.
    L.append("inline bool AllowedItemDrop(int itemId, int dungeonIdAndDiff) {")
    L.append("    const int dungeon = dungeonIdAndDiff - (dungeonIdAndDiff % 4);")
    L.append("    if (dungeon == 91620 || dungeon == 91630)")
    L.append("        return itemId != 123010 && itemId != 123020 && itemId != 123030;")
    L.append("    return true;")
    L.append("}")
    L.append("")
    L.append("} // namespace Phase9")
    L.append("")

    os.makedirs(os.path.dirname(args.out), exist_ok=True)
    with open(args.out, "w", encoding="utf-8") as f:
        f.write("\n".join(L))
    print(f"wrote {args.out}: {len(monsters)} monster drops, "
          f"{len(groups)} groups, {len(statics)} static drops, "
          f"{len(templets)}/{len(wanted)} templets, {len(shop)} shop items")


if __name__ == "__main__":
    main()
