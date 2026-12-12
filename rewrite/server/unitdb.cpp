// Phase-3 unit store implementation -- see unitdb.h.
#include "unitdb.h"
#include "settle.h"

#include <cctype>
#include <cstdio>
#include <cstring>
#include <ctime>
#include <regex>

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
        ");";
    if( !Exec( schema ) )
    {
        Close();
        return false;
    }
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
