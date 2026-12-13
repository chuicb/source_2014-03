// Phase-3 unit store -- SQLite tables for characters created/selected during
// the 進村 (village-entry) chain. Mirrors the GameDB round-trips of
// GSGameDBThread.cpp (DBE_MY_UNIT_AND_INVENTORY_INFO_LIST / DBE_GAME_CREATE_UNIT
// / DBE_GAME_SELECT_UNIT) as direct queries, plus the TW StatTable.lua loader
// (KStatTable::SetUnitStat parse) and an exp-table approximation (the real
// ExpTable.lua ships with server resources not present in this tree -- see
// PORTING.md Phase-3 deviations).
#pragma once

#include <cstdint>
#include <map>
#include <mutex>
#include <string>
#include <utility>
#include <vector>

class UnitDB
{
public:
    struct UnitRow
    {
        int64_t unitUid  = 0;
        int64_t ownerUid = 0;
        std::wstring nick;
        int      unitClass = 0;
        int      exp       = 0;    // TOTAL exp (CheckLevelUp walks from 1)
        int64_t  ed        = 0;
        int      win       = 0;
        int      lose      = 0;
        std::wstring createDate;   // "YYYY-MM-DD HH:MM:SS"
        std::wstring lastLogin;
        int      mapId     = 0;    // last position (KLastPositionInfo)
        int      lastLine  = 0;
        int      lastPos   = 0;
    };

    // KStatTable::KUnitStatInfo (StatTable.cpp:68-90; lua values assigned to
    // ushort/uint -> truncate like the lua-to-int conversion does)
    struct StatRow
    {
        int hp = 0, atkP = 0, atkM = 0, defP = 0, defM = 0;
    };

    // Phase 8 (SELECT_UNIT fidelity) -- gup_create_unit seed rows:
    // GSkill / GSkillSlot / GQuests(13) / GSpirit -> SQLite mirrors.
    struct SkillRow
    {
        int skillId = 0, level = 0, csPoint = 0, page = 1;
    };
    struct SlotRow
    {
        int page = 1;
        int     slots[4] = { 0, 0, 0, 0 };   // GSkillSlot Slot01..Slot04
    };
    struct QuestRow
    {
        int questId = 0;
        int subs[5] = { 0, 0, 0, 0, 0 };     // ClearData 0..4
    };

    UnitDB() = default;
    ~UnitDB();
    UnitDB( const UnitDB& ) = delete;
    UnitDB& operator=( const UnitDB& ) = delete;

    bool Open( const std::string& path );
    void Close();

    // DBE_GAME_CREATE_UNIT_REQ: nick unique across server (ERR_CREATE_UNIT_01
    // on conflict), returns new unit uid or -1 with errOut = NetError.
    int64_t CreateUnit( int64_t owner, const std::wstring& nick, int cls,
                        int& errOut );

    // Phase 8: gup_create_unit seed parity -- insert-if-missing starting
    // skill (class 1..4: 10000/20030/30000/40010 lv1 + Slot01), quest 13
    // (ClearData0=1), spirit (StartSpirit data row not in this source tree ->
    // SpiritTable level*10 approximation; PORTING.md Phase 8).
    // exp drives the spirit level (units created before Phase 8 are
    // backfilled the same way at Open).
    bool SeedUnitState( int64_t unitUid, int cls, int exp );
    bool GetUnitSkills( int64_t unitUid, std::vector<SkillRow>& out );
    bool GetUnitSkillSlots( int64_t unitUid, std::vector<SlotRow>& out );
    bool GetUnitQuests( int64_t unitUid, std::vector<QuestRow>& out );
    bool GetUnitSpirit( int64_t unitUid, int& spirit );

    // Phase 9: inventory rows (GSUserInventory / ERM_GET_ITEM_INSERT).
    struct ItemRow
    {
        int64_t itemUid     = 0;   // global UID space (client map key)
        int     itemId      = 0;
        int     slotCategory = 0;  // CXSLInventory SORT_TYPE
        int     slotId      = -1;  // 0-based within category
        int     quantity    = 0;
        int     endurance   = 0;
        int     enchant     = 0;
        int     periodType  = 2;   // PT_*
        int     usageType   = 10;  // IT_*
        int     itemState   = 0;
        // Phase 12: m_vecItemSocket (item_socket TEXT '[int,...]' --
        // 0 = empty slot; the vector grows lazily on first read/write).
        std::vector<int> sockets;
        // Phase 14: seal byte (Seal()/Unseal()), random-socket options
        // (ItemEvaluateCheck result), expanded socket count.
        int     sealData    = 0;
        std::vector<int> randomSockets;
        int     expandedSocket = 0;
    };
    bool GetUnitItems( int64_t unitUid, std::vector<ItemRow>& out );
    // First unused 0-based slot of the category (-1 when closed).
    // Phase 16: maxSlots > 0 caps the scan at the category's BaseSlotSize
    // (original GetSlotSize walk) -- full category returns -1.
    int NextFreeSlot( int64_t unitUid, int slotCategory, int maxSlots = -1 );
    // INSERT one item; returns the new item_uid (>0) or -1.
    int64_t AddUnitItem( int64_t unitUid, int itemId, int slotCategory,
                         int slotId, int quantity, int endurance,
                         int periodType, int usageType, int enchant );
    // Phase 10: EGS_CHANGE_INVENTORY_SLOT_ITEM persistence -- move one row
    // to (slotCategory, slotId), adjust its stack, or delete it (merge).
    bool MoveItemSlot( int64_t unitUid, int64_t itemUid,
                       int slotCategory, int slotId );
    bool SetItemQuantity( int64_t unitUid, int64_t itemUid, int quantity );
    bool DeleteUnitItem( int64_t unitUid, int64_t itemUid );
    // Phase 12: persist m_vecItemSocket (KInventory::SocketItem step 11 ->
    // DBE_SOCKET_ITEM_REQ m_vecSocketInfo).
    bool SetItemSocket( int64_t unitUid, int64_t itemUid,
                        const std::vector<int>& sockets );
    // Phase 13: enchant level (DBE_ENCHANT_ITEM_REQ m_iLevelAfterEnchant)
    // and endurance restore (DBE_REPAIR_ITEM_REQ per-item update).
    bool SetItemEnchant( int64_t unitUid, int64_t itemUid, int enchant );
    bool SetItemEndurance( int64_t unitUid, int64_t itemUid, int endurance );
    // Phase 14: seal byte / random sockets / expanded socket count
    // (DBE_SEAL_ITEM / DBE_ITEM_EVALUATE / DBE_SOCKET_EXPAND updates).
    bool SetItemSealData( int64_t unitUid, int64_t itemUid, int sealData );
    bool SetItemRandomSocket( int64_t unitUid, int64_t itemUid,
                              const std::vector<int>& randomSockets );
    bool SetItemExpandedSocket( int64_t unitUid, int64_t itemUid,
                                int expandedSocket );
    // Phase 14: CheckAndUpdateItemState transitions (evaluate success ->
    // IS_NORMAL, restore-evaluate -> IS_NOT_EVALUATED).
    bool SetItemState( int64_t unitUid, int64_t itemUid, int state );

    // DBE_MY_UNIT_AND_INVENTORY_INFO_LIST: all units of an account.
    bool GetUnits( int64_t owner, std::vector<UnitRow>& out );

    // DBE_GAME_SELECT_UNIT: unit must belong to owner (ERR_SELECT_UNIT_07).
    bool GetUnit( int64_t unitUid, int64_t owner, UnitRow& out );

    int CountUnits( int64_t owner );
    bool NickExists( const std::wstring& nick );

    // KStatTable from ServerResource/TW/StatTable.lua (SetUnitStat lines).
    // Phase 4: dungeon clear records (GDungeonClear: UnitUID+GameMode key,
    // MaxScore/MaxTotalRank kept as running maxima -- gup_* SP semantics).
    bool RecordDungeonClear( int64_t unitUid, int gameMode,
                             int maxScore, int maxRank );

    // Phase 5: personal-trade ED settlement (units.ed transfer).
    bool SetUnitED( int64_t unitUid, int64_t owner, int64_t ed );

    // Phase 4b: dungeon EXP grant (units.exp = TOTAL exp; level is
    // always derived via CheckLevelUp).
    bool SetUnitExp( int64_t unitUid, int64_t owner, int exp );
    int CountDungeonClear( int64_t unitUid );

    bool LoadStatTable( const std::string& luaPath );
    bool GetUnitStat( int cls, int level, StatRow& out ) const;

    // KExpTable::GetRequireTotalExpbyLevel approximation (total exp to BE at
    // the given level). Level 1 = 0 like the lua special case.
    static int TotalExpForLevel( int level );

    // KExpTable::CheckLevelUp(1, totalExp) -- walk the approximation curve.
    static int CheckLevelUp( int totalExp );

    // current local time as "YYYY-MM-DD HH:MM:SS" (CTime::Format equivalent)
    static std::wstring NowString();

private:
    bool Exec( const char* sql );
    void BackfillUnitState();     // Phase 8: seed units created pre-Phase-8

    void*       m_db = nullptr;   // sqlite3*
    mutable std::recursive_mutex m_mutex;
    bool        m_open = false;
    std::map<std::pair<int, int>, StatRow> m_stats;   // (class, level) -> stats
};

// wstring <-> UTF-8 for SQLite TEXT (wire strings are UTF-16LE via codec).
std::string  WToUtf8( const std::wstring& w );
std::wstring Utf8ToW( const std::string& s );
