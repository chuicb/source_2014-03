// Phase-3 unit store implementation -- see unitdb.h.
#include "unitdb.h"
#include "settle.h"
// Phase 18 (D14-6): AddUnitItem derives item_state from the templet's
// random-socket group list (KInventoryItem ctor port).
#include "phase9_data.h"

#include <cctype>
#include <cstdio>
#include <cstring>
#include <ctime>
#include <regex>
#include <set>

#include "third_party/sqlite/sqlite3.h"

// ---------------------------------------------------------------------------
// UTF helpers (SQLite TEXT is UTF-8; wire wstrings are UTF-16LE via codec)
// ---------------------------------------------------------------------------
std::string WToUtf8( const std::wstring& w )
{
    std::string out;
    out.reserve( w.size() * 3 );
    for( wchar_t wc : w )
    {
        unsigned int c = (unsigned int)wc;
        if( c < 0x80 )
        {
            out.push_back( (char)c );
        }
        else if( c < 0x800 )
        {
            out.push_back( (char)( 0xC0 | ( c >> 6 ) ) );
            out.push_back( (char)( 0x80 | ( c & 0x3F ) ) );
        }
        else if( c < 0x10000 )
        {
            out.push_back( (char)( 0xE0 | ( c >> 12 ) ) );
            out.push_back( (char)( 0x80 | ( ( c >> 6 ) & 0x3F ) ) );
            out.push_back( (char)( 0x80 | ( c & 0x3F ) ) );
        }
        else
        {
            out.push_back( (char)( 0xF0 | ( c >> 18 ) ) );
            out.push_back( (char)( 0x80 | ( ( c >> 12 ) & 0x3F ) ) );
            out.push_back( (char)( 0x80 | ( ( c >> 6 ) & 0x3F ) ) );
            out.push_back( (char)( 0x80 | ( c & 0x3F ) ) );
        }
    }
    return out;
}

std::wstring Utf8ToW( const std::string& s )
{
    std::wstring out;
    out.reserve( s.size() );
    size_t i = 0;
    while( i < s.size() )
    {
        unsigned char c = (unsigned char)s[i];
        unsigned int cp = 0;
        int len = 1;
        if( c < 0x80 )             { cp = c;         len = 1; }
        else if( ( c & 0xE0 ) == 0xC0 ) { cp = c & 0x1F;  len = 2; }
        else if( ( c & 0xF0 ) == 0xE0 ) { cp = c & 0x0F;  len = 3; }
        else if( ( c & 0xF8 ) == 0xF0 ) { cp = c & 0x07;  len = 4; }
        else { ++i; continue; }
        if( i + (size_t)len > s.size() ) break;
        for( int k = 1; k < len; ++k )
            cp = ( cp << 6 ) | ( (unsigned char)s[i + k] & 0x3F );
        i += len;
        if( cp < 0x10000 )
            out.push_back( (wchar_t)cp );
        else
        {
            cp -= 0x10000;
            out.push_back( (wchar_t)( 0xD800 + ( cp >> 10 ) ) );
            out.push_back( (wchar_t)( 0xDC00 + ( cp & 0x3FF ) ) );
        }
    }
    return out;
}

// ---------------------------------------------------------------------------
// UnitDB
// ---------------------------------------------------------------------------
UnitDB::~UnitDB()
{
    Close();
}

bool UnitDB::Exec( const char* sql )
{
    char* err = nullptr;
    int rc = sqlite3_exec( (sqlite3*)m_db, sql, nullptr, nullptr, &err );
    if( rc != SQLITE_OK )
    {
        fprintf( stderr, "[unitdb] sql failed: %s\n  (%s)\n",
                 sql, err ? err : "?" );
        sqlite3_free( err );
        return false;
    }
    return true;
}

bool UnitDB::Open( const std::string& path )
{
    std::lock_guard<std::recursive_mutex> lock( m_mutex );
    if( m_open ) return true;

    sqlite3* db = nullptr;
    int rc = sqlite3_open_v2( path.c_str(), &db,
                              SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE
                              | SQLITE_OPEN_FULLMUTEX, nullptr );
    if( rc != SQLITE_OK )
    {
        fprintf( stderr, "[unitdb] open failed: %s (%s)\n", path.c_str(),
                 db ? sqlite3_errmsg( db ) : "open failed" );
        if( db ) sqlite3_close( db );
        return false;
    }
    m_db = db;
    m_open = true;

    const char* schema =
        "CREATE TABLE IF NOT EXISTS units("
        "  unit_uid  INTEGER PRIMARY KEY AUTOINCREMENT,"
        "  owner_uid INTEGER NOT NULL,"
        "  nick      TEXT NOT NULL UNIQUE,"
        "  unit_class INTEGER NOT NULL,"
        "  exp       INTEGER NOT NULL DEFAULT 0,"
        "  ed        INTEGER NOT NULL DEFAULT 0,"
        "  win       INTEGER NOT NULL DEFAULT 0,"
        "  lose      INTEGER NOT NULL DEFAULT 0,"
        "  create_date TEXT NOT NULL,"
        "  last_login  TEXT NOT NULL,"
        "  map_id    INTEGER NOT NULL DEFAULT 0,"
        "  last_line INTEGER NOT NULL DEFAULT 0,"
        "  last_pos  INTEGER NOT NULL DEFAULT 0"
        ");"
        "CREATE INDEX IF NOT EXISTS idx_units_owner ON units(owner_uid);"
        // GDungeonClear (DataBase .../dbo.GDungeonClear.table.sql):
        // UnitUID bigint, GameMode int, MaxScore int, MaxTotalRank tinyint,
        // RegDate smalldatetime -> SQLite types; PK on (UnitUID, GameMode)
        // matches FK_GDungeonClear_GUnit + PK_GDungeonClear_1 usage in the
        // gup_* dungeon SPs (one running row per unit per mode).
        "CREATE TABLE IF NOT EXISTS dungeon_clear("
        "  unit_uid      INTEGER NOT NULL,"
        "  game_mode     INTEGER NOT NULL,"
        "  max_score     INTEGER NOT NULL DEFAULT 0,"
        "  max_total_rank INTEGER NOT NULL DEFAULT 0,"
        "  reg_date      TEXT NOT NULL,"
        "  PRIMARY KEY (unit_uid, game_mode)"
        ");"
        // Phase 8 -- gup_create_unit seeds (DataBase dbo.GSkill / GSkillSlot /
        // GQuests / GSpirit table shapes, narrowed to the columns SELECT_UNIT
        // actually reads: GSGameDBThread.cpp P_GSkill_New_SEL fill).
        "CREATE TABLE IF NOT EXISTS unit_skills("
        "  unit_uid INTEGER NOT NULL,"
        "  skill_id INTEGER NOT NULL,"
        "  level    INTEGER NOT NULL DEFAULT 1,"
        "  cs_point INTEGER NOT NULL DEFAULT 0,"
        "  page     INTEGER NOT NULL DEFAULT 1,"
        "  PRIMARY KEY (unit_uid, skill_id)"
        ");"
        "CREATE TABLE IF NOT EXISTS unit_skill_slots("
        "  unit_uid INTEGER NOT NULL,"
        "  page     INTEGER NOT NULL DEFAULT 1,"
        "  slot01   INTEGER NOT NULL DEFAULT 0,"
        "  slot02   INTEGER NOT NULL DEFAULT 0,"
        "  slot03   INTEGER NOT NULL DEFAULT 0,"
        "  slot04   INTEGER NOT NULL DEFAULT 0,"
        "  PRIMARY KEY (unit_uid, page)"
        ");"
        "CREATE TABLE IF NOT EXISTS unit_quests("
        "  unit_uid INTEGER NOT NULL,"
        "  quest_id INTEGER NOT NULL,"
        "  sub0     INTEGER NOT NULL DEFAULT 0,"
        "  sub1     INTEGER NOT NULL DEFAULT 0,"
        "  sub2     INTEGER NOT NULL DEFAULT 0,"
        "  sub3     INTEGER NOT NULL DEFAULT 0,"
        "  sub4     INTEGER NOT NULL DEFAULT 0,"
        "  PRIMARY KEY (unit_uid, quest_id)"
        ");"
        "CREATE TABLE IF NOT EXISTS unit_spirit("
        "  unit_uid INTEGER PRIMARY KEY,"
        "  spirit   INTEGER NOT NULL DEFAULT 0"
        ");"
        // Phase 9 -- flat per-item inventory (GSUserInventory + ERM_GET_ITEM_
        // INSERT); item_uid = the client's global item UID space.
        "CREATE TABLE IF NOT EXISTS unit_items("
        "  item_uid     INTEGER PRIMARY KEY AUTOINCREMENT,"
        "  unit_uid     INTEGER NOT NULL,"
        "  item_id      INTEGER NOT NULL,"
        "  slot_category INTEGER NOT NULL DEFAULT 0,"
        "  slot_id      INTEGER NOT NULL DEFAULT -1,"
        "  quantity     INTEGER NOT NULL DEFAULT 0,"
        "  endurance    INTEGER NOT NULL DEFAULT 0,"
        "  enchant_level INTEGER NOT NULL DEFAULT 0,"
        "  period_type  INTEGER NOT NULL DEFAULT 2,"
        "  usage_type   INTEGER NOT NULL DEFAULT 10,"
        "  item_state   INTEGER NOT NULL DEFAULT 0,"
        "  item_socket  TEXT NOT NULL DEFAULT '[]',"
        // Phase 14: seal byte (m_ucSealData), random-socket options
        // (m_vecRandomSocket), expanded socket count (m_byteExpanded).
        "  seal_data    INTEGER NOT NULL DEFAULT 0,"
        "  random_socket TEXT NOT NULL DEFAULT '[]',"
        "  expanded_socket INTEGER NOT NULL DEFAULT 0"
        ");"
        "CREATE INDEX IF NOT EXISTS idx_unit_items_unit"
        "  ON unit_items ( unit_uid, slot_category, slot_id );";
    if( !Exec( schema ) )
    {
        Close();
        return false;
    }
    // Phase 12: databases created before sockets lack the column --
    // PRAGMA table_info + ALTER (tolerated no-op when already present).
    // Phase 14: same pattern for seal_data / random_socket /
    // expanded_socket.
    {
        static const struct { const char* name; const char* ddl; }
        kMigrate[] = {
            { "item_socket",
              "ALTER TABLE unit_items ADD COLUMN"
              " item_socket TEXT NOT NULL DEFAULT '[]';" },
            { "seal_data",
              "ALTER TABLE unit_items ADD COLUMN"
              " seal_data INTEGER NOT NULL DEFAULT 0;" },
            { "random_socket",
              "ALTER TABLE unit_items ADD COLUMN"
              " random_socket TEXT NOT NULL DEFAULT '[]';" },
            { "expanded_socket",
              "ALTER TABLE unit_items ADD COLUMN"
              " expanded_socket INTEGER NOT NULL DEFAULT 0;" },
        };
        for( const auto& mig : kMigrate )
        {
            sqlite3_stmt* stmt = nullptr;
            bool haveCol = false;
            if( sqlite3_prepare_v2( (sqlite3*)m_db,
                                    "PRAGMA table_info(unit_items);",
                                    -1, &stmt, nullptr ) == SQLITE_OK )
            {
                while( sqlite3_step( stmt ) == SQLITE_ROW )
                {
                    const char* name =
                        (const char*)sqlite3_column_text( stmt, 1 );
                    if( name != nullptr && std::string( name ) == mig.name )
                    {
                        haveCol = true;
                        break;
                    }
                }
            }
            if( stmt != nullptr )
                sqlite3_finalize( stmt );
            if( !haveCol )
            {
                sqlite3_exec( (sqlite3*)m_db, mig.ddl,
                              nullptr, nullptr, nullptr );
            }
        }
    }
    BackfillUnitState();
    fprintf( stderr, "[unitdb] opened %s\n", path.c_str() );
    return true;
}

void UnitDB::Close()
{
    std::lock_guard<std::recursive_mutex> lock( m_mutex );
    if( m_db )
    {
        sqlite3_close( (sqlite3*)m_db );
        m_db = nullptr;
    }
    m_open = false;
}

std::wstring UnitDB::NowString()
{
    time_t t = time( nullptr );
    struct tm tmv;
    localtime_r( &t, &tmv );
    wchar_t buf[32];
    swprintf( buf, 32, L"%04d-%02d-%02d %02d:%02d:%02d",
              tmv.tm_year + 1900, tmv.tm_mon + 1, tmv.tm_mday,
              tmv.tm_hour, tmv.tm_min, tmv.tm_sec );
    return buf;
}

bool UnitDB::NickExists( const std::wstring& nick )
{
    std::lock_guard<std::recursive_mutex> lock( m_mutex );
    if( !m_open ) return false;
    const char* sql = "SELECT 1 FROM units WHERE nick = ? LIMIT 1;";
    sqlite3_stmt* stmt = nullptr;
    if( sqlite3_prepare_v2( (sqlite3*)m_db, sql, -1, &stmt, nullptr ) != SQLITE_OK )
        return false;
    std::string n8 = WToUtf8( nick );
    sqlite3_bind_text( stmt, 1, n8.c_str(), (int)n8.size(), SQLITE_TRANSIENT );
    bool exists = ( sqlite3_step( stmt ) == SQLITE_ROW );
    sqlite3_finalize( stmt );
    return exists;
}

int64_t UnitDB::CreateUnit( int64_t owner, const std::wstring& nick, int cls,
                            int& errOut )
{
    std::lock_guard<std::recursive_mutex> lock( m_mutex );
    errOut = 0;
    if( !m_open ) { errOut = 27; return -1; }   // ERR_CREATE_UNIT_02

    if( NickExists( nick ) )
    {
        errOut = 26;                            // ERR_CREATE_UNIT_01
        return -1;
    }

    std::string n8 = WToUtf8( nick );
    std::string now8 = WToUtf8( NowString() );
    const char* sql =
        "INSERT INTO units(owner_uid, nick, unit_class, exp, ed, win, lose,"
        " create_date, last_login, map_id, last_line, last_pos)"
        " VALUES(?,?,?,?,0,0,0,?,?,0,0,0);";
    sqlite3_stmt* stmt = nullptr;
    if( sqlite3_prepare_v2( (sqlite3*)m_db, sql, -1, &stmt, nullptr ) != SQLITE_OK )
    {
        fprintf( stderr, "[unitdb] CreateUnit prepare: %s\n",
                 sqlite3_errmsg( (sqlite3*)m_db ) );
        errOut = 27;
        return -1;
    }
    // column order: owner_uid, nick, unit_class, exp, ed, win, lose,
    // create_date, last_login, map_id, last_line, last_pos
    sqlite3_bind_int64( stmt, 1, owner );
    sqlite3_bind_text( stmt, 2, n8.c_str(), (int)n8.size(), SQLITE_TRANSIENT );
    sqlite3_bind_int( stmt, 3, cls );
    sqlite3_bind_int( stmt, 4, 0 );     // exp
    sqlite3_bind_text( stmt, 5, now8.c_str(), (int)now8.size(), SQLITE_TRANSIENT );  // create_date
    sqlite3_bind_text( stmt, 6, now8.c_str(), (int)now8.size(), SQLITE_TRANSIENT );  // last_login
    int rc = sqlite3_step( stmt );
    sqlite3_finalize( stmt );
    if( rc != SQLITE_DONE )
    {
        // UNIQUE race -> duplicate nick
        fprintf( stderr, "[unitdb] CreateUnit insert rc=%d (%s)\n", rc,
                 sqlite3_errmsg( (sqlite3*)m_db ) );
        errOut = 26;
        return -1;
    }
    return sqlite3_last_insert_rowid( (sqlite3*)m_db );
}

bool UnitDB::GetUnits( int64_t owner, std::vector<UnitRow>& out )
{
    std::lock_guard<std::recursive_mutex> lock( m_mutex );
    out.clear();
    if( !m_open ) return false;
    const char* sql =
        "SELECT unit_uid, owner_uid, nick, unit_class, exp, ed, win, lose,"
        " create_date, last_login, map_id, last_line, last_pos"
        " FROM units WHERE owner_uid = ? ORDER BY unit_uid;";
    sqlite3_stmt* stmt = nullptr;
    if( sqlite3_prepare_v2( (sqlite3*)m_db, sql, -1, &stmt, nullptr ) != SQLITE_OK )
        return false;
    sqlite3_bind_int64( stmt, 1, owner );
    while( sqlite3_step( stmt ) == SQLITE_ROW )
    {
        UnitRow r;
        r.unitUid   = sqlite3_column_int64( stmt, 0 );
        r.ownerUid  = sqlite3_column_int64( stmt, 1 );
        r.nick      = Utf8ToW( (const char*)sqlite3_column_text( stmt, 2 ) );
        r.unitClass = sqlite3_column_int( stmt, 3 );
        r.exp       = sqlite3_column_int( stmt, 4 );
        r.ed        = sqlite3_column_int64( stmt, 5 );
        r.win       = sqlite3_column_int( stmt, 6 );
        r.lose      = sqlite3_column_int( stmt, 7 );
        r.createDate = Utf8ToW( (const char*)sqlite3_column_text( stmt, 8 ) );
        r.lastLogin  = Utf8ToW( (const char*)sqlite3_column_text( stmt, 9 ) );
        r.mapId     = sqlite3_column_int( stmt, 10 );
        r.lastLine  = sqlite3_column_int( stmt, 11 );
        r.lastPos   = sqlite3_column_int( stmt, 12 );
        out.push_back( std::move( r ) );
    }
    sqlite3_finalize( stmt );
    return true;
}

bool UnitDB::GetUnit( int64_t unitUid, int64_t owner, UnitRow& out )
{
    std::lock_guard<std::recursive_mutex> lock( m_mutex );
    if( !m_open ) return false;
    const char* sql =
        "SELECT unit_uid, owner_uid, nick, unit_class, exp, ed, win, lose,"
        " create_date, last_login, map_id, last_line, last_pos"
        " FROM units WHERE unit_uid = ?;";
    sqlite3_stmt* stmt = nullptr;
    if( sqlite3_prepare_v2( (sqlite3*)m_db, sql, -1, &stmt, nullptr ) != SQLITE_OK )
        return false;
    sqlite3_bind_int64( stmt, 1, unitUid );
    bool ok = false;
    if( sqlite3_step( stmt ) == SQLITE_ROW )
    {
        if( sqlite3_column_int64( stmt, 1 ) == owner )
        {
            out.unitUid   = sqlite3_column_int64( stmt, 0 );
            out.ownerUid  = sqlite3_column_int64( stmt, 1 );
            out.nick      = Utf8ToW( (const char*)sqlite3_column_text( stmt, 2 ) );
            out.unitClass = sqlite3_column_int( stmt, 3 );
            out.exp       = sqlite3_column_int( stmt, 4 );
            out.ed        = sqlite3_column_int64( stmt, 5 );
            out.win       = sqlite3_column_int( stmt, 6 );
            out.lose      = sqlite3_column_int( stmt, 7 );
            out.createDate = Utf8ToW( (const char*)sqlite3_column_text( stmt, 8 ) );
            out.lastLogin  = Utf8ToW( (const char*)sqlite3_column_text( stmt, 9 ) );
            out.mapId     = sqlite3_column_int( stmt, 10 );
            out.lastLine  = sqlite3_column_int( stmt, 11 );
            out.lastPos   = sqlite3_column_int( stmt, 12 );
            ok = true;
        }
    }
    sqlite3_finalize( stmt );
    return ok;
}

int UnitDB::CountUnits( int64_t owner )
{
    std::lock_guard<std::recursive_mutex> lock( m_mutex );
    if( !m_open ) return 0;
    const char* sql = "SELECT COUNT(*) FROM units WHERE owner_uid = ?;";
    sqlite3_stmt* stmt = nullptr;
    if( sqlite3_prepare_v2( (sqlite3*)m_db, sql, -1, &stmt, nullptr ) != SQLITE_OK )
        return 0;
    sqlite3_bind_int64( stmt, 1, owner );
    int n = 0;
    if( sqlite3_step( stmt ) == SQLITE_ROW )
        n = sqlite3_column_int( stmt, 0 );
    sqlite3_finalize( stmt );
    return n;
}

// ---------------------------------------------------------------------------
// Stat table (TW/StatTable.lua: StatTable:SetUnitStat( class, level, {...}))
// ---------------------------------------------------------------------------
bool UnitDB::RecordDungeonClear( int64_t unitUid, int gameMode,
                                 int maxScore, int maxRank )
{
    std::lock_guard<std::recursive_mutex> lock( m_mutex );
    if( !m_open || unitUid <= 0 ) return false;
    char sql[512];
    // running maxima (original gup SPs keep the best score/rank)
    snprintf( sql, sizeof( sql ),
              "INSERT INTO dungeon_clear(unit_uid, game_mode, max_score,"
              " max_total_rank, reg_date) VALUES(%lld, %d, %d, %d,"
              " datetime('now'))"
              " ON CONFLICT(unit_uid, game_mode) DO UPDATE SET"
              " max_score = MAX(max_score, excluded.max_score),"
              " max_total_rank = MAX(max_total_rank,"
              " excluded.max_total_rank),"
              " reg_date = excluded.reg_date;",
              (long long)unitUid, gameMode, maxScore, maxRank );
    return Exec( sql );
}

bool UnitDB::GetUnitItems( int64_t unitUid, std::vector<ItemRow>& out )
{
    std::lock_guard<std::recursive_mutex> lock( m_mutex );
    out.clear();
    if( !m_open ) return false;
    const char* sql =
        "SELECT item_uid, item_id, slot_category, slot_id, quantity,"
        " endurance, enchant_level, period_type, usage_type, item_state,"
        " item_socket, seal_data, random_socket, expanded_socket"
        " FROM unit_items WHERE unit_uid = ?"
        " ORDER BY slot_category, slot_id, item_uid;";
    sqlite3_stmt* stmt = nullptr;
    if( sqlite3_prepare_v2( (sqlite3*)m_db, sql, -1, &stmt, nullptr ) != SQLITE_OK )
        return false;
    sqlite3_bind_int64( stmt, 1, unitUid );
    while( sqlite3_step( stmt ) == SQLITE_ROW )
    {
        ItemRow r;
        r.itemUid      = sqlite3_column_int64( stmt, 0 );
        r.itemId       = sqlite3_column_int( stmt, 1 );
        r.slotCategory = sqlite3_column_int( stmt, 2 );
        r.slotId       = sqlite3_column_int( stmt, 3 );
        r.quantity     = sqlite3_column_int( stmt, 4 );
        r.endurance    = sqlite3_column_int( stmt, 5 );
        r.enchant      = sqlite3_column_int( stmt, 6 );
        r.periodType   = sqlite3_column_int( stmt, 7 );
        r.usageType    = sqlite3_column_int( stmt, 8 );
        r.itemState    = sqlite3_column_int( stmt, 9 );
        // Phase 12: '[1201,0]' socket list (0 = empty slot)
        // Phase 14: same shape for random_socket (col 12).
        auto parseIntList = []( const unsigned char* txt,
                                std::vector<int>& dst ) {
            if( txt == nullptr ) return;
            const char* p = (const char*)txt;
            for( ; *p; ++p )
            {
                if( *p < '0' || *p > '9' )
                    continue;
                int v = 0;
                while( *p >= '0' && *p <= '9' )
                {
                    v = v * 10 + ( *p - '0' );
                    ++p;
                }
                dst.push_back( v );
                if( *p == '\0' )
                    break;
            }
        };
        parseIntList( sqlite3_column_text( stmt, 10 ), r.sockets );
        r.sealData       = sqlite3_column_int( stmt, 11 );
        parseIntList( sqlite3_column_text( stmt, 12 ), r.randomSockets );
        r.expandedSocket = sqlite3_column_int( stmt, 13 );
        out.push_back( r );
    }
    sqlite3_finalize( stmt );
    return true;
}

int UnitDB::NextFreeSlot( int64_t unitUid, int slotCategory, int maxSlots )
{
    std::vector<ItemRow> items;
    if( !GetUnitItems( unitUid, items ) ) return -1;
    // first gap in the 0-based slot sequence of this category
    std::set<int> used;
    for( const auto& r : items )
        if( r.slotCategory == slotCategory ) used.insert( r.slotId );
    const int limit = ( maxSlots > 0 ) ? maxSlots : 10000;
    for( int i = 0; i < limit; ++i )
        if( used.count( i ) == 0 ) return i;
    return -1;
}

int64_t UnitDB::AddUnitItem( int64_t unitUid, int itemId, int slotCategory,
                             int slotId, int quantity, int endurance,
                             int periodType, int usageType, int enchant )
{
    std::lock_guard<std::recursive_mutex> lock( m_mutex );
    if( !m_open || unitUid <= 0 ) return -1;
    // Phase 18 (D14-6): KInventoryItem ctor CheckAndUpdateItemState
    // (InventoryItem.cpp:105/:370) runs on every construction, so each
    // freshly inserted row stores the derived state: templet with a
    // random-socket group list + no random sockets assigned yet ->
    // IS_NOT_EVALUATED(2), otherwise IS_NORMAL(1) (templet missing -> 1).
    // Fresh rows always carry an empty random-socket vector.
    int itemState = 1;
    {
        const Phase9::ItemTemplet* t = Phase9::FindItem( itemId );
        if( t != nullptr && t->rsgOff >= 0 && t->nRsg > 0 )
            itemState = 2;
    }
    const char* sql =
        "INSERT INTO unit_items(unit_uid, item_id, slot_category, slot_id,"
        " quantity, endurance, enchant_level, period_type, usage_type,"
        " item_state)"
        " VALUES(?,?,?,?,?,?,?,?,?,?);";
    sqlite3_stmt* stmt = nullptr;
    if( sqlite3_prepare_v2( (sqlite3*)m_db, sql, -1, &stmt, nullptr ) != SQLITE_OK )
        return -1;
    sqlite3_bind_int64( stmt, 1, unitUid );
    sqlite3_bind_int(   stmt, 2, itemId );
    sqlite3_bind_int(   stmt, 3, slotCategory );
    sqlite3_bind_int(   stmt, 4, slotId );
    sqlite3_bind_int(   stmt, 5, quantity );
    sqlite3_bind_int(   stmt, 6, endurance );
    sqlite3_bind_int(   stmt, 7, enchant );
    sqlite3_bind_int(   stmt, 8, periodType );
    sqlite3_bind_int(   stmt, 9, usageType );
    sqlite3_bind_int(   stmt, 10, itemState );
    const bool ok = ( sqlite3_step( stmt ) == SQLITE_DONE );
    const int64_t rowid = ok ? sqlite3_last_insert_rowid( (sqlite3*)m_db ) : -1;
    sqlite3_finalize( stmt );
    return ok && rowid > 0 ? rowid : -1;
}

// Phase 10: slot-move persistence for EGS_CHANGE_INVENTORY_SLOT_ITEM.
bool UnitDB::MoveItemSlot( int64_t unitUid, int64_t itemUid,
                           int slotCategory, int slotId )
{
    std::lock_guard<std::recursive_mutex> lock( m_mutex );
    if( !m_open || unitUid <= 0 || itemUid <= 0 ) return false;
    char sql[256];
    snprintf( sql, sizeof( sql ),
              "UPDATE unit_items SET slot_category=%d, slot_id=%d"
              " WHERE unit_uid=%lld AND item_uid=%lld;",
              slotCategory, slotId, (long long)unitUid,
              (long long)itemUid );
    return Exec( sql );
}

bool UnitDB::SetItemQuantity( int64_t unitUid, int64_t itemUid, int quantity )
{
    std::lock_guard<std::recursive_mutex> lock( m_mutex );
    if( !m_open || unitUid <= 0 || itemUid <= 0 || quantity < 0 ) return false;
    char sql[256];
    snprintf( sql, sizeof( sql ),
              "UPDATE unit_items SET quantity=%d"
              " WHERE unit_uid=%lld AND item_uid=%lld;",
              quantity, (long long)unitUid, (long long)itemUid );
    return Exec( sql );
}

bool UnitDB::DeleteUnitItem( int64_t unitUid, int64_t itemUid )
{
    std::lock_guard<std::recursive_mutex> lock( m_mutex );
    if( !m_open || unitUid <= 0 || itemUid <= 0 ) return false;
    char sql[256];
    snprintf( sql, sizeof( sql ),
              "DELETE FROM unit_items"
              " WHERE unit_uid=%lld AND item_uid=%lld;",
              (long long)unitUid, (long long)itemUid );
    return Exec( sql );
}

// Phase 12: KInventory::SocketItem persists the whole socket vector
// (DBE_SOCKET_ITEM_REQ m_vecSocketInfo) as '[int,int,...]'.
bool UnitDB::SetItemSocket( int64_t unitUid, int64_t itemUid,
                            const std::vector<int>& sockets )
{
    std::lock_guard<std::recursive_mutex> lock( m_mutex );
    if( !m_open || unitUid <= 0 || itemUid <= 0 ) return false;
    std::string json = "[";
    for( size_t i = 0; i < sockets.size(); ++i )
    {
        if( i != 0 )
            json += ",";
        json += std::to_string( sockets[i] );
    }
    json += "]";
    // values are digits/commas/brackets only -> safe to interpolate
    std::string sql =
        "UPDATE unit_items SET item_socket='" + json + "'"
        " WHERE unit_uid=" + std::to_string( (long long)unitUid ) +
        " AND item_uid=" + std::to_string( (long long)itemUid ) + ";";
    return Exec( sql.c_str() );
}

bool UnitDB::SetItemEnchant( int64_t unitUid, int64_t itemUid, int enchant )
{
    std::lock_guard<std::recursive_mutex> lock( m_mutex );
    if( !m_open || unitUid <= 0 || itemUid <= 0 ) return false;
    char sql[256];
    snprintf( sql, sizeof( sql ),
              "UPDATE unit_items SET enchant_level=%d"
              " WHERE unit_uid=%lld AND item_uid=%lld;",
              enchant, (long long)unitUid, (long long)itemUid );
    return Exec( sql );
}

bool UnitDB::SetItemEndurance( int64_t unitUid, int64_t itemUid,
                               int endurance )
{
    std::lock_guard<std::recursive_mutex> lock( m_mutex );
    if( !m_open || unitUid <= 0 || itemUid <= 0 ) return false;
    char sql[256];
    snprintf( sql, sizeof( sql ),
              "UPDATE unit_items SET endurance=%d"
              " WHERE unit_uid=%lld AND item_uid=%lld;",
              endurance, (long long)unitUid, (long long)itemUid );
    return Exec( sql );
}

// Phase 14: seal byte / random sockets / expanded socket count.
bool UnitDB::SetItemSealData( int64_t unitUid, int64_t itemUid,
                              int sealData )
{
    std::lock_guard<std::recursive_mutex> lock( m_mutex );
    if( !m_open || unitUid <= 0 || itemUid <= 0 ) return false;
    char sql[256];
    snprintf( sql, sizeof( sql ),
              "UPDATE unit_items SET seal_data=%d"
              " WHERE unit_uid=%lld AND item_uid=%lld;",
              sealData, (long long)unitUid, (long long)itemUid );
    return Exec( sql );
}

bool UnitDB::SetItemState( int64_t unitUid, int64_t itemUid, int state )
{
    std::lock_guard<std::recursive_mutex> lock( m_mutex );
    if( !m_open || unitUid <= 0 || itemUid <= 0 ) return false;
    char sql[256];
    snprintf( sql, sizeof( sql ),
              "UPDATE unit_items SET item_state=%d"
              " WHERE unit_uid=%lld AND item_uid=%lld;",
              state, (long long)unitUid, (long long)itemUid );
    return Exec( sql );
}

bool UnitDB::SetItemRandomSocket( int64_t unitUid, int64_t itemUid,
                                  const std::vector<int>& randomSockets )
{
    std::lock_guard<std::recursive_mutex> lock( m_mutex );
    if( !m_open || unitUid <= 0 || itemUid <= 0 ) return false;
    std::string json = "[";
    for( size_t i = 0; i < randomSockets.size(); ++i )
    {
        if( i != 0 )
            json += ",";
        json += std::to_string( randomSockets[i] );
    }
    json += "]";
    // values are digits/commas/brackets only -> safe to interpolate
    std::string sql =
        "UPDATE unit_items SET random_socket='" + json + "'"
        " WHERE unit_uid=" + std::to_string( (long long)unitUid ) +
        " AND item_uid=" + std::to_string( (long long)itemUid ) + ";";
    return Exec( sql.c_str() );
}

bool UnitDB::SetItemExpandedSocket( int64_t unitUid, int64_t itemUid,
                                    int expandedSocket )
{
    std::lock_guard<std::recursive_mutex> lock( m_mutex );
    if( !m_open || unitUid <= 0 || itemUid <= 0 ) return false;
    char sql[256];
    snprintf( sql, sizeof( sql ),
              "UPDATE unit_items SET expanded_socket=%d"
              " WHERE unit_uid=%lld AND item_uid=%lld;",
              expandedSocket, (long long)unitUid, (long long)itemUid );
    return Exec( sql );
}

bool UnitDB::SetUnitED( int64_t unitUid, int64_t owner, int64_t ed )
{
    std::lock_guard<std::recursive_mutex> lock( m_mutex );
    if( !m_open || unitUid <= 0 || ed < 0 ) return false;
    char sql[256];
    snprintf( sql, sizeof( sql ),
              "UPDATE units SET ed=%lld WHERE unit_uid=%lld AND owner_uid=%lld;",
              (long long)ed, (long long)unitUid, (long long)owner );
    return Exec( sql );
}

bool UnitDB::SetUnitExp( int64_t unitUid, int64_t owner, int exp )
{
    std::lock_guard<std::recursive_mutex> lock( m_mutex );
    if( !m_open || unitUid <= 0 || exp < 0 ) return false;
    char sql[256];
    snprintf( sql, sizeof( sql ),
              "UPDATE units SET exp=%d WHERE unit_uid=%lld AND owner_uid=%lld;",
              exp, (long long)unitUid, (long long)owner );
    return Exec( sql );
}

int UnitDB::CountDungeonClear( int64_t unitUid )
{
    std::lock_guard<std::recursive_mutex> lock( m_mutex );
    if( !m_open ) return -1;
    sqlite3_stmt* st = nullptr;
    const char* q = "SELECT COUNT(*) FROM dungeon_clear WHERE unit_uid = ?";
    if( sqlite3_prepare_v2( m_db, q, -1, &st, nullptr ) != SQLITE_OK )
        return -1;
    sqlite3_bind_int64( st, 1, unitUid );
    int n = -1;
    if( sqlite3_step( st ) == SQLITE_ROW )
        n = sqlite3_column_int( st, 0 );
    sqlite3_finalize( st );
    return n;
}

bool UnitDB::LoadStatTable( const std::string& luaPath )
{
    std::lock_guard<std::recursive_mutex> lock( m_mutex );
    FILE* f = fopen( luaPath.c_str(), "rb" );
    if( !f )
    {
        fprintf( stderr, "[unitdb] stat table not found: %s\n", luaPath.c_str() );
        return false;
    }
    std::string content;
    char buf[4096];
    size_t n;
    while( ( n = fread( buf, 1, sizeof( buf ), f ) ) > 0 )
        content.append( buf, n );
    fclose( f );

    // strip BOM
    if( content.size() >= 3 &&
        (unsigned char)content[0] == 0xEF &&
        (unsigned char)content[1] == 0xBB &&
        (unsigned char)content[2] == 0xBF )
        content.erase( 0, 3 );

    static const std::regex entry(
        R"(SetUnitStat\(\s*(-?\d+)\s*,\s*(-?\d+)\s*,\s*\{([^}]*)\})" );
    static const std::regex field(
        R"((AtkPhysic|AtkMagic|DefPhysic|DefMagic|HP)\s*=\s*(-?[0-9.]+))" );

    auto begin = std::sregex_iterator( content.begin(), content.end(), entry );
    auto end   = std::sregex_iterator();
    int count = 0;
    for( auto it = begin; it != end; ++it )
    {
        int cls   = std::stoi( (*it)[1].str() );
        int level = std::stoi( (*it)[2].str() );
        std::string fields = (*it)[3].str();
        StatRow s;
        for( auto fit = std::sregex_iterator( fields.begin(), fields.end(), field );
             fit != std::sregex_iterator(); ++fit )
        {
            double v = std::stod( (*fit)[2].str() );   // lua numbers truncate
            int iv = (int)v;
            const std::string& key = (*fit)[1].str();
            if( key == "AtkPhysic" ) s.atkP = iv;
            else if( key == "AtkMagic" ) s.atkM = iv;
            else if( key == "DefPhysic" ) s.defP = iv;
            else if( key == "DefMagic" ) s.defM = iv;
            else if( key == "HP" ) s.hp = iv;
        }
        m_stats[{ cls, level }] = s;
        ++count;
    }
    fprintf( stderr, "[unitdb] stat table: %d entries from %s\n",
             count, luaPath.c_str() );
    return count > 0;
}

bool UnitDB::GetUnitStat( int cls, int level, StatRow& out ) const
{
    std::lock_guard<std::recursive_mutex> lock( m_mutex );
    auto it = m_stats.find( { cls, level } );
    if( it == m_stats.end() )
        return false;
    out = it->second;
    return true;
}

// ---------------------------------------------------------------------------
// Real March 2014 ExpTable.lua curve (settle_data.h, generated by
// tools/gen_settle.py from tools/data/march_exptable.tsv). Level cap 70 =
// TW GameSysValTable AddLimitsMaxLevel(70). Replaces the old quadratic
// approximation (PORTING.md Phase-1 deviation now closed).
// ---------------------------------------------------------------------------
int UnitDB::TotalExpForLevel( int level )
{
    return Settle::TotalExpForLevel( level );
}

int UnitDB::CheckLevelUp( int totalExp )
{
    // level derived from cumulative exp (units stay consistent: exp is
    // monotonic), never demotes, capped at 70 like KExpTable.
    return Settle::LevelUp( 1, totalExp );
}

// ---------------------------------------------------------------------------
// Phase 8 -- gup_create_unit parity (DataBase .../dbo.gup_create_unit.proc.sql):
//   GSkill rows      : class 1 -> 10000, 2 -> 20030, 3 -> 30000, 4 -> 40010
//                      (level 1; no CS points; the SP has no class 5..9 block)
//   GSkillSlot rows  : Slot01 = the class skill, Slot02..04 empty -> page 1 only
//   GQuests rows     : quest 13 with ClearData0 = 1 (the tutorial intro)
//   GSpirit rows     : StartSpirit -- the GResurrectionStoneCnt data row that
//                      carries it is not in this source tree; approximate with
//                      SpiritTable.lua's per-level value (LEVEL * 10,
//                      lv1 = 10 .. lv80 = 800; PORTING.md Phase 8 deviation)
// All statements are insert-if-missing so SELECT_UNIT of pre-Phase-8 units
// (and repeated seeding) stays idempotent -- the original SP only ran at
// create time, backfill emulates that for units created before this phase.
// ---------------------------------------------------------------------------
static int StartingSkillForClass( int cls )
{
    switch( cls )
    {
    case 1: return 10000;   // Elsword (gup_create_unit GSkill block)
    case 2: return 20030;   // Arme
    case 3: return 30000;   // Lire
    case 4: return 40010;   // Raven
    default: return 0;      // class 5..9: no seed block in the SP
    }
}

static int SpiritForLevel( int level )
{
    // SpiritTable.lua AddSpiritTable_LUA: SPIRIT = LEVEL * 10 (rows 1..80);
    // m_iSpiritMax is the separate MAX_SPIRIT = 4800 (session.cpp).
    if( level < 1 ) level = 1;
    if( level > 80 ) level = 80;
    return level * 10;
}

bool UnitDB::SeedUnitState( int64_t unitUid, int cls, int exp )
{
    std::lock_guard<std::recursive_mutex> lock( m_mutex );
    if( !m_open ) return false;
    int rc = 1;   // optimistic if nothing to insert
    int skill = StartingSkillForClass( cls );

    if( skill > 0 )
    {
        rc = Exec( ( "INSERT OR IGNORE INTO unit_skills(unit_uid, skill_id,"
                     " level, cs_point, page) VALUES("
                     + std::to_string( unitUid ) + "," + std::to_string( skill )
                     + ",1,0,1);" ).c_str() );
        if( !rc ) return false;
        rc = Exec( ( "INSERT OR IGNORE INTO unit_skill_slots(unit_uid, page,"
                     " slot01, slot02, slot03, slot04) VALUES("
                     + std::to_string( unitUid ) + ",1,"
                     + std::to_string( skill ) + ",0,0,0);" ).c_str() );
        if( !rc ) return false;
    }
    rc = Exec( ( "INSERT OR IGNORE INTO unit_quests(unit_uid, quest_id,"
                 " sub0, sub1, sub2, sub3, sub4) VALUES("
                 + std::to_string( unitUid ) + ",13,1,0,0,0,0);" ).c_str() );
    if( !rc ) return false;
    int spirit = SpiritForLevel( CheckLevelUp( exp ) );
    rc = Exec( ( "INSERT OR IGNORE INTO unit_spirit(unit_uid, spirit) VALUES("
                 + std::to_string( unitUid ) + ","
                 + std::to_string( spirit ) + ");" ).c_str() );
    return rc != 0;
}

void UnitDB::BackfillUnitState()
{
    std::lock_guard<std::recursive_mutex> lock( m_mutex );
    if( !m_open ) return;
    const char* sql =
        "SELECT unit_uid, unit_class, exp FROM units;";
    sqlite3_stmt* stmt = nullptr;
    if( sqlite3_prepare_v2( (sqlite3*)m_db, sql, -1, &stmt, nullptr ) != SQLITE_OK )
    {
        fprintf( stderr, "[unitdb] backfill prepare: %s\n",
                 sqlite3_errmsg( (sqlite3*)m_db ) );
        return;
    }
    struct Pending { int64_t uid; int cls, exp; };
    std::vector<Pending> pending;
    while( sqlite3_step( stmt ) == SQLITE_ROW )
    {
        Pending p;
        p.uid = sqlite3_column_int64( stmt, 0 );
        p.cls = sqlite3_column_int( stmt, 1 );
        p.exp = sqlite3_column_int( stmt, 2 );
        pending.push_back( p );
    }
    sqlite3_finalize( stmt );
    for( const Pending& p : pending )
        SeedUnitState( p.uid, p.cls, p.exp );   // insert-if-missing only
}

bool UnitDB::GetUnitSkills( int64_t unitUid, std::vector<SkillRow>& out )
{
    std::lock_guard<std::recursive_mutex> lock( m_mutex );
    out.clear();
    if( !m_open ) return false;
    const char* sql =
        "SELECT skill_id, level, cs_point, page FROM unit_skills"
        " WHERE unit_uid = ? ORDER BY skill_id;";
    sqlite3_stmt* stmt = nullptr;
    if( sqlite3_prepare_v2( (sqlite3*)m_db, sql, -1, &stmt, nullptr ) != SQLITE_OK )
        return false;
    sqlite3_bind_int64( stmt, 1, unitUid );
    while( sqlite3_step( stmt ) == SQLITE_ROW )
    {
        SkillRow r;
        r.skillId = sqlite3_column_int( stmt, 0 );
        r.level   = sqlite3_column_int( stmt, 1 );
        r.csPoint = sqlite3_column_int( stmt, 2 );
        r.page    = sqlite3_column_int( stmt, 3 );
        out.push_back( r );
    }
    sqlite3_finalize( stmt );
    return true;
}

bool UnitDB::GetUnitSkillSlots( int64_t unitUid, std::vector<SlotRow>& out )
{
    std::lock_guard<std::recursive_mutex> lock( m_mutex );
    out.clear();
    if( !m_open ) return false;
    const char* sql =
        "SELECT page, slot01, slot02, slot03, slot04 FROM unit_skill_slots"
        " WHERE unit_uid = ? ORDER BY page;";
    sqlite3_stmt* stmt = nullptr;
    if( sqlite3_prepare_v2( (sqlite3*)m_db, sql, -1, &stmt, nullptr ) != SQLITE_OK )
        return false;
    sqlite3_bind_int64( stmt, 1, unitUid );
    while( sqlite3_step( stmt ) == SQLITE_ROW )
    {
        SlotRow r;
        r.page    = sqlite3_column_int( stmt, 0 );
        r.slots[0] = sqlite3_column_int( stmt, 1 );
        r.slots[1] = sqlite3_column_int( stmt, 2 );
        r.slots[2] = sqlite3_column_int( stmt, 3 );
        r.slots[3] = sqlite3_column_int( stmt, 4 );
        out.push_back( r );
    }
    sqlite3_finalize( stmt );
    return true;
}

bool UnitDB::GetUnitQuests( int64_t unitUid, std::vector<QuestRow>& out )
{
    std::lock_guard<std::recursive_mutex> lock( m_mutex );
    out.clear();
    if( !m_open ) return false;
    const char* sql =
        "SELECT quest_id, sub0, sub1, sub2, sub3, sub4 FROM unit_quests"
        " WHERE unit_uid = ? ORDER BY quest_id;";
    sqlite3_stmt* stmt = nullptr;
    if( sqlite3_prepare_v2( (sqlite3*)m_db, sql, -1, &stmt, nullptr ) != SQLITE_OK )
        return false;
    sqlite3_bind_int64( stmt, 1, unitUid );
    while( sqlite3_step( stmt ) == SQLITE_ROW )
    {
        QuestRow r;
        r.questId = sqlite3_column_int( stmt, 0 );
        r.subs[0] = sqlite3_column_int( stmt, 1 );
        r.subs[1] = sqlite3_column_int( stmt, 2 );
        r.subs[2] = sqlite3_column_int( stmt, 3 );
        r.subs[3] = sqlite3_column_int( stmt, 4 );
        r.subs[4] = sqlite3_column_int( stmt, 5 );
        out.push_back( r );
    }
    sqlite3_finalize( stmt );
    return true;
}

bool UnitDB::GetUnitSpirit( int64_t unitUid, int& spirit )
{
    std::lock_guard<std::recursive_mutex> lock( m_mutex );
    spirit = 0;
    if( !m_open ) return false;
    const char* sql = "SELECT spirit FROM unit_spirit WHERE unit_uid = ?;";
    sqlite3_stmt* stmt = nullptr;
    if( sqlite3_prepare_v2( (sqlite3*)m_db, sql, -1, &stmt, nullptr ) != SQLITE_OK )
        return false;
    sqlite3_bind_int64( stmt, 1, unitUid );
    if( sqlite3_step( stmt ) == SQLITE_ROW )
        spirit = sqlite3_column_int( stmt, 0 );
    sqlite3_finalize( stmt );
    return true;
}
