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

    void*       m_db = nullptr;   // sqlite3*
    mutable std::recursive_mutex m_mutex;
    bool        m_open = false;
    std::map<std::pair<int, int>, StatRow> m_stats;   // (class, level) -> stats
};

// wstring <-> UTF-8 for SQLite TEXT (wire strings are UTF-16LE via codec).
std::string  WToUtf8( const std::wstring& w );
std::wstring Utf8ToW( const std::string& s );
