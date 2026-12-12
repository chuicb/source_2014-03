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
        def gsym(key, default=0):
            mm = re.search(rf"{key}\s*=\s*[A-Z_]+\.[A-Z_]+", block)
            if not mm:
                return default
            sym = mm.group(0).split(".")[-1]
            return sym
        period = gsym("m_PeriodType", "PT_INFINITY")
        itype = gsym("m_ItemType", "IT_NONE")
        out[iid] = {
            "price": gi("m_Price", 0),
            "quantity": gi("m_Quantity", 0),
            "endurance": gi("m_Endurance", 0),
            "period": period,
            "itemType": itype,
        }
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
    ap.add_argument("--out",
                    default=os.path.join(REPO, "rewrite/server/phase9_data.h"))
    args = ap.parse_args()

    for p in (args.drop_table, args.static_table, args.item_lua, args.shop_lua):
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
    templets = parse_item_templets(args.item_lua, wanted)

    missing = wanted - set(templets)
    if missing:
        print(f"warning: {len(missing)} referenced item(s) absent from Item.lua "
              f"(e.g. {sorted(missing)[:5]})", file=sys.stderr)

    # ---------------------------------------------------------------- emit
    period_enum = {"PT_INFINITY": 0, "PT_ENDURANCE": 1, "PT_QUANTITY": 2}
    itemtype_enum = {
        "IT_NONE": 0, "IT_WEAPON": 1, "IT_DEFENCE": 2, "IT_ACCESSORY": 3,
        "IT_SKILL": 4, "IT_QICK_SLOT": 5, "IT_MATERIAL": 6, "IT_SPECIAL": 7,
        "IT_QUEST": 8, "IT_OUTLAY": 9, "IT_ETC": 10, "IT_SKILL_MEMO": 11,
    }

    L = []
    L.append("// AUTO-GENERATED by rewrite/tools/gen_phase9.py -- do not edit.")
    L.append("// Phase 9 drop pipeline + item templets + NPC-shop catalog.")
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
    L.append("    int32_t quantity;   // m_Quantity")
    L.append("    int16_t endurance;  // m_Endurance")
    L.append("    uint8_t periodType; // PT_INFINITY=0 / PT_ENDURANCE=1 / PT_QUANTITY=2")
    L.append("    uint8_t itemType;   // CXSLItem::ITEM_TYPE (IT_OUTLAY=9 -> no inventory insert)")
    L.append("};")
    L.append("")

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
    L.append("inline const ItemTemplet Items[] = {")
    for iid in sorted(templets):
        t = templets[iid]
        p = period_enum.get(t["period"], 0)
        it = itemtype_enum.get(t["itemType"], 0)
        L.append(f"    {{ {iid}, {t['price']}, {t['quantity']}, {t['endurance']}, {p}, {it} }},")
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
    # 11696): ITEM_TYPE -> CXSLInventory SORT_TYPE bucket. Real IT values:
    # NONE0 WEAPON1 DEFENCE2 ACCESSORY3 SKILL4 QICK5 MATERIAL6 SPECIAL7
    # QUEST8 OUTLAY9 ETC10 SKILL_MEMO11 PET12 RIDING13 (XSLItem.h:17).
    # SKILL_NOTE is #defined (ServerDefine.h:222) -> MEMO goes SPECIAL;
    # fashion/pcbang flags are not parsed (deferred, PORTING Phase 9).
    L.append("inline int SuitableCategory(int itemType) {")
    L.append("    switch (itemType) {")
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
