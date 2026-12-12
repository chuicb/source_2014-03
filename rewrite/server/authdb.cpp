#include "authdb.h"

#include <cstdio>
#include <ctime>

#include "third_party/sqlite/sqlite3.h"

// ---------------------------------------------------------------------------
// UTF-8 <-> wstring (surrogate-pair aware both ways).

static std::string WideToUtf8( const std::wstring& w )
{
    std::string out;
    out.reserve( w.size() * 3 );
    for( size_t i = 0; i < w.size(); ++i )
    {
        unsigned int cp = (unsigned int)w[i];
        if( cp >= 0xD800 && cp <= 0xDBFF && i + 1 < w.size() )
        {
            unsigned int lo = (unsigned int)w[i + 1];
            if( lo >= 0xDC00 && lo <= 0xDFFF )
            {
                cp = 0x10000 + ( ( cp - 0xD800 ) << 10 ) + ( lo - 0xDC00 );
                ++i;
            }
        }
        if( cp < 0x80 ) out += (char)cp;
        else if( cp < 0x800 )
        {
            out += (char)( 0xC0 | ( cp >> 6 ) );
            out += (char)( 0x80 | ( cp & 0x3F ) );
        }
        else if( cp < 0x10000 )
        {
            out += (char)( 0xE0 | ( cp >> 12 ) );
            out += (char)( 0x80 | ( ( cp >> 6 ) & 0x3F ) );
            out += (char)( 0x80 | ( cp & 0x3F ) );
        }
        else
        {
            out += (char)( 0xF0 | ( cp >> 18 ) );
            out += (char)( 0x80 | ( ( cp >> 12 ) & 0x3F ) );
            out += (char)( 0x80 | ( ( cp >> 6 ) & 0x3F ) );
            out += (char)( 0x80 | ( cp & 0x3F ) );
        }
    }
    return out;
}

static std::wstring Utf8ToWide( const std::string& s )
{
    std::wstring out;
    out.reserve( s.size() );
    size_t i = 0;
    while( i < s.size() )
    {
        unsigned char c = (unsigned char)s[i];
        unsigned int cp = 0;
        size_t extra = 0;
        if( c < 0x80 ) { cp = c; extra = 0; }
        else if( ( c & 0xE0 ) == 0xC0 ) { cp = c & 0x1F; extra = 1; }
        else if( ( c & 0xF0 ) == 0xE0 ) { cp = c & 0x0F; extra = 2; }
        else if( ( c & 0xF8 ) == 0xF0 ) { cp = c & 0x07; extra = 3; }
        else { ++i; continue; }
        if( i + extra >= s.size() ) break;
        for( size_t k = 1; k <= extra; ++k )
            cp = ( cp << 6 ) | ( (unsigned char)s[i + k] & 0x3F );
        i += extra + 1;
        if( cp >= 0x10000 )
        {
            cp -= 0x10000;
            out += (wchar_t)( 0xD800 + ( cp >> 10 ) );
            out += (wchar_t)( 0xDC00 + ( cp & 0x3FF ) );
        }
        else out += (wchar_t)cp;
    }
    return out;
}

static std::string NowString()
{
    time_t t = time( nullptr );
    struct tm tmv;
    localtime_r( &t, &tmv );
    char buf[32];
    strftime( buf, sizeof( buf ), "%Y-%m-%d %H:%M:%S", &tmv );
    return buf;
}

// ---------------------------------------------------------------------------

AuthDB::~AuthDB()
{
    Close();
}

bool AuthDB::Exec( const char* sql )
{
    char* err = nullptr;
    int rc = sqlite3_exec( (sqlite3*)m_db, sql, nullptr, nullptr, &err );
    if( rc != SQLITE_OK )
    {
        fprintf( stderr, "[authdb] SQL error: %s\n  stmt: %.120s\n",
                 err ? err : "?", sql );
        sqlite3_free( err );
        return false;
    }
    return true;
}

bool AuthDB::Open( const std::string& path )
{
    std::lock_guard<std::recursive_mutex> lock( m_mutex );
    if( m_open ) return true;

    sqlite3* db = nullptr;
    int rc = sqlite3_open_v2( path.c_str(), &db,
                              SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE |
                              SQLITE_OPEN_FULLMUTEX, nullptr );
    if( rc != SQLITE_OK )
    {
        fprintf( stderr, "[authdb] cannot open '%s': %s\n",
                 path.c_str(), db ? sqlite3_errmsg( db ) : "open failed" );
        if( db ) sqlite3_close( db );
        return false;
    }
    m_db = db;

    // Schema mirrors the P_MUser_SEL_Auth row fetched in
    // LoginAccountDBThread.cpp (iOK is computed, not stored).
    if( !Exec(
        "CREATE TABLE IF NOT EXISTS accounts ("
        "  uid               INTEGER PRIMARY KEY AUTOINCREMENT,"
        "  id                TEXT NOT NULL UNIQUE,"
        "  password          TEXT NOT NULL,"
        "  name              TEXT,"
        "  auth_level        INTEGER NOT NULL DEFAULT 0,"
        "  play_guide        INTEGER NOT NULL DEFAULT 1,"
        "  internal_user     INTEGER NOT NULL DEFAULT 0,"
        "  block_end_time    TEXT NOT NULL DEFAULT '',"
        "  block_reason      TEXT NOT NULL DEFAULT '',"
        "  is_recommend      INTEGER NOT NULL DEFAULT 0,"
        "  reg_date          TEXT NOT NULL DEFAULT '',"
        "  last_login        TEXT NOT NULL DEFAULT '',"
        "  otp               TEXT NOT NULL DEFAULT '',"
        "  channel_random_key INTEGER NOT NULL DEFAULT 0,"
        "  sex               INTEGER NOT NULL DEFAULT 0,"
        "  age               INTEGER NOT NULL DEFAULT 0,"
        "  nexon_sn          INTEGER NOT NULL DEFAULT 0,"
        "  guest_user        INTEGER NOT NULL DEFAULT 0"
        ");" ) )
    {
        sqlite3_close( db );
        m_db = nullptr;
        return false;
    }

    m_open = true;
    fprintf( stderr, "[authdb] opened %s\n", path.c_str() );
    return true;
}

void AuthDB::Close()
{
    std::lock_guard<std::recursive_mutex> lock( m_mutex );
    if( m_open && m_db )
    {
        sqlite3_close( (sqlite3*)m_db );
        m_db = nullptr;
    }
    m_open = false;
}

AuthResult AuthDB::QueryMatch( const std::string& id8, const std::string& pw8 )
{
    AuthResult res;

    const char* sql =
        "SELECT uid, name, auth_level, play_guide, internal_user,"
        " block_end_time, block_reason, is_recommend, reg_date, last_login,"
        " otp, channel_random_key, sex, age, nexon_sn, guest_user"
        " FROM accounts WHERE id = ?1 AND password = ?2;";

    sqlite3_stmt* stmt = nullptr;
    if( sqlite3_prepare_v2( (sqlite3*)m_db, sql, -1, &stmt, nullptr ) != SQLITE_OK )
    {
        fprintf( stderr, "[authdb] prepare failed: %s\n",
                 sqlite3_errmsg( (sqlite3*)m_db ) );
        res.iOK = ERR_UNKNOWN_P2;
        return res;
    }
    sqlite3_bind_text( stmt, 1, id8.c_str(), (int)id8.size(), SQLITE_TRANSIENT );
    sqlite3_bind_text( stmt, 2, pw8.c_str(), (int)pw8.size(), SQLITE_TRANSIENT );

    if( sqlite3_step( stmt ) == SQLITE_ROW )
    {
        auto colW = [&]( int i ) -> std::wstring {
            const unsigned char* p = sqlite3_column_text( stmt, i );
            return p ? Utf8ToWide( (const char*)p ) : std::wstring();
        };
        auto colI = [&]( int i ) -> int { return sqlite3_column_int( stmt, i ); };

        KAccountInfo& a = res.kAccountInfo;
        a.m_nUserUID = sqlite3_column_int64( stmt, 0 );
        a.m_wstrName = colW( 1 );
        a.m_iAuthLevel = colI( 2 );
        a.m_kAccountOption.m_bPlayGuide = ( colI( 3 ) != 0 );
        a.m_bInternalUser = ( colI( 4 ) != 0 );
        a.m_kAccountBlockInfo.m_wstrEndTime = colW( 5 );
        a.m_kAccountBlockInfo.m_wstrBlockReason = colW( 6 );
        a.m_bIsRecommend = ( colI( 7 ) != 0 );
        a.m_wstrRegDate = colW( 8 );
        a.m_wstrLastLogin = colW( 9 );
        a.m_wstrOTP = colW( 10 );
        // col11 (channel_random_key) unused -- field off in the shipped build
        res.bSex = ( colI( 12 ) != 0 );
        res.uiAge = (uint32_t)colI( 13 );
        res.uiNexonSN = (uint32_t)colI( 14 );
        a.m_bIsGuestUser = ( colI( 15 ) != 0 );
        sqlite3_finalize( stmt );

        // SERV_ACCOUNT_BLOCK: block_end_time in the future ->
        // ERR_ACCOUNT_BLOCK_00 (GS rewrites it to NET_OK + disconnect).
        if( !a.m_kAccountBlockInfo.m_wstrEndTime.empty() &&
            WideToUtf8( a.m_kAccountBlockInfo.m_wstrEndTime ) > NowString() )
            res.iOK = ERR_ACCOUNT_BLOCK_00_P2;
        else
            res.iOK = NET_OK_P2;

        // touch last_login (mirrors SP updating last-connect time)
        std::string now = NowString();
        sqlite3_stmt* ustmt = nullptr;
        if( sqlite3_prepare_v2( (sqlite3*)m_db,
                "UPDATE accounts SET last_login = ?2 WHERE id = ?1;",
                -1, &ustmt, nullptr ) == SQLITE_OK )
        {
            sqlite3_bind_text( ustmt, 1, id8.c_str(), (int)id8.size(),
                               SQLITE_TRANSIENT );
            sqlite3_bind_text( ustmt, 2, now.c_str(), -1, SQLITE_TRANSIENT );
            sqlite3_step( ustmt );
            sqlite3_finalize( ustmt );
        }
        return res;
    }
    sqlite3_finalize( stmt );
    res.iOK = -99;   // sentinel: no matching row (caller distinguishes)
    return res;
}

AuthResult AuthDB::Authenticate( const std::wstring& wstrID,
                                 const std::wstring& wstrPassword,
                                 bool autoCreate )
{
    std::lock_guard<std::recursive_mutex> lock( m_mutex );
    AuthResult res;
    if( !m_open )
    {
        res.iOK = ERR_UNKNOWN_P2;
        return res;
    }

    std::string id8 = WideToUtf8( wstrID );
    std::string pw8 = WideToUtf8( wstrPassword );

    res = QueryMatch( id8, pw8 );
    if( res.iOK == NET_OK_P2 || res.iOK == ERR_ACCOUNT_BLOCK_00_P2 )
    {
        res.kAccountInfo.m_wstrID = wstrID;
        return res;
    }
    if( res.iOK != -99 )
        return res;   // hard error (prepare/step failed)

    // no row with this id+password -- distinguish missing vs wrong password
    const char* sqlExist = "SELECT uid FROM accounts WHERE id = ?1;";
    sqlite3_stmt* stmt = nullptr;
    if( sqlite3_prepare_v2( (sqlite3*)m_db, sqlExist, -1, &stmt, nullptr ) != SQLITE_OK )
    {
        res.iOK = ERR_UNKNOWN_P2;
        return res;
    }
    sqlite3_bind_text( stmt, 1, id8.c_str(), (int)id8.size(), SQLITE_TRANSIENT );
    bool exists = ( sqlite3_step( stmt ) == SQLITE_ROW );
    sqlite3_finalize( stmt );

    if( exists )
    {
        res.iOK = ERR_VERIFY_06_P2;   // SP status -3 -> password differs
        return res;
    }
    if( !autoCreate )
    {
        res.iOK = ERR_VERIFY_04_P2;   // SP status -1 -> user does not exist
        return res;
    }

    // auto-register (standalone replacement for the external Nexon account
    // provider; original TWHK LoginServer auto-creates only under AF_NEXON_*,
    // overseas builds expect pre-existing accounts).
    std::string now = NowString();
    const char* ins =
        "INSERT INTO accounts (id, password, name, reg_date, last_login)"
        " VALUES (?1, ?2, ?1, ?3, ?3);";
    if( sqlite3_prepare_v2( (sqlite3*)m_db, ins, -1, &stmt, nullptr ) != SQLITE_OK )
    {
        res.iOK = ERR_UNKNOWN_P2;
        return res;
    }
    sqlite3_bind_text( stmt, 1, id8.c_str(), (int)id8.size(), SQLITE_TRANSIENT );
    sqlite3_bind_text( stmt, 2, pw8.c_str(), (int)pw8.size(), SQLITE_TRANSIENT );
    sqlite3_bind_text( stmt, 3, now.c_str(), -1, SQLITE_TRANSIENT );
    int rc = sqlite3_step( stmt );
    sqlite3_finalize( stmt );
    if( rc != SQLITE_DONE )
    {
        res.iOK = ERR_UNKNOWN_P2;
        return res;
    }

    // fetch the fresh row (LoginAccountDBThread create -> FETCH_DATA -> NET_OK;
    // name defaults to the ID, auth_level=0)
    res = QueryMatch( id8, pw8 );
    if( res.iOK == NET_OK_P2 )
    {
        res.kAccountInfo.m_wstrID = wstrID;
        res.bCreated = true;
    }
    return res;
}
