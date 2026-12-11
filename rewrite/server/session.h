// Per-connection session -- mirrors KncWX2Server/Common/Socket/Session.cpp
// (OnAcceptConnection / SendPacket(KEvent) / OnRecvCompleted) plus the
// GameServer user FSM slice used by Phases 1-2 (GSFSM.h: S_INIT=1 ->
// S_UID_UPDATED=3 after successful VERIFY_ACCOUNT).
#pragma once

#include <atomic>
#include <cstdint>
#include <mutex>
#include <string>
#include <unordered_map>
#include <vector>

#include "KncSecurity/SecureBuffer.h"
#include "KncSecurity/SADatabase.h"
#include "KncSecurity/KncSecurity.h"
#include "event.h"
#include "frame.h"
#include "packets.h"

class AuthDB;

class Session
{
public:
    explicit Session( int fd );
    ~Session();

    // Server side of the handshake: create SA, send E_ACCEPT_CONNECTION_NOT
    // with SPI=0 default SA, then switch session SPI (Session.cpp:577).
    bool OnAcceptConnection();

    // Blocking recv loop + dispatch. Returns when the connection ends.
    void Run();

    // Serialize + encrypt + frame a KEvent (Session.cpp::SendPacket(KEvent)).
    bool SendEvent( KEvent& ev );

    void SetMainVersion( std::wstring v )   { m_mainVersion = std::move( v ); }
    void SetUDPPort( int p )                { m_udpPort = p; }
    void SetChannelID( int c )              { m_channelID = c; }
    void SetAuthDB( AuthDB* db, bool autoCreate )
    {
        m_authDB = db;
        m_autoCreate = autoCreate;
    }

    uint64_t Id() const { return m_id; }
    void Close();

private:
    bool ProcessFrame( const std::vector<unsigned char>& secure );
    void Dispatch( KEvent& ev );
    void HandleConnectReq( KEvent& ev );
    void HandleVerifyAccountReq( KEvent& ev );

    // KODBC::IsInvalidMarkIn port (Odbc.cpp:1132 g_szInvalidMark)
    static bool IsInvalidMarkIn( const std::wstring& str );

    std::wstring PeerIp() const;

    int             m_fd;
    uint64_t        m_id;
    SpiType m_nSPIndex = 0;   // session SPI (0 until handshake)
    frame::Reassembler m_reasm;
    std::wstring    m_mainVersion;
    int             m_udpPort   = 0;
    int             m_channelID = 0;
    int             m_authFailCnt = 0;
    uint64_t        m_lastRecvMs = 0;
    std::atomic<bool> m_closed{ false };

    // GS user FSM (Phase 2)
    int             m_state = GS_S_INIT;
    AuthDB*         m_authDB = nullptr;
    bool            m_autoCreate = true;
    int64_t         m_loggedInUid = 0;   // registered in dup-login registry

    // same-server duplicate login: uid -> live session (OnNexonUserAuthenticateAck
    // double-connect check, ERR_VERIFY_00)
    static std::mutex              s_regMutex;
    static std::unordered_map<int64_t, Session*> s_uidRegistry;

    static std::atomic<uint64_t> s_idGen;
};
