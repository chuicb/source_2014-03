// SQLite account store -- mirrors LoginAccountDBThread.cpp's P_MUser_SEL_Auth
// semantics (status -1->ERR_VERIFY_04, -2->ERR_VERIFY_05, -3->ERR_VERIFY_06,
// 0->OK with account row). Original TWHK has no auto-create (accounts pre-exist
// via Nexon); our standalone server auto-registers on first login (documented
// deviation -- needed without an external account provider).
#pragma once

#include <cstdint>
#include <mutex>
#include <string>

#include "packets.h"

struct AuthResult
{
    int         iOK = ERR_UNKNOWN_P2;
    KAccountInfo kAccountInfo;
    bool        bSex = false;
    uint32_t    uiAge = 0;
    uint32_t    uiNexonSN = 0;
    bool        bCreated = false;   // account was auto-created this call
};

class AuthDB
{
public:
    AuthDB() = default;
    ~AuthDB();

    AuthDB( const AuthDB& ) = delete;
    AuthDB& operator=( const AuthDB& ) = delete;

    // Open/create the database file and ensure the accounts schema exists.
    bool Open( const std::string& path );

    // P_MUser_SEL_Auth equivalent. autoCreate: register unknown IDs (our
    // standalone replacement for the external Nexon account provider).
    AuthResult Authenticate( const std::wstring& wstrID,
                             const std::wstring& wstrPassword,
                             bool autoCreate );

    void Close();

private:
    bool Exec( const char* sql );
    // Runs the SELECT+password match; expects m_mutex held.
    AuthResult QueryMatch( const std::string& id8, const std::string& pw8 );

    void*       m_db = nullptr;   // sqlite3*
    // recursive: auto-create path re-enters QueryMatch under the same lock
    // (same lesson as KncSecurity SADatabase -- Windows CRITICAL_SECTION was
    // re-entrant; see PORTING.md #12).
    std::recursive_mutex m_mutex;
    bool        m_open = false;
};
