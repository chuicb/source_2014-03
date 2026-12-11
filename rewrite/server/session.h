// Per-connection session — mirrors KncWX2Server/Common/Socket/Session.cpp
// (OnAcceptConnection / SendPacket(KEvent) / OnRecvCompleted) for Phase 1.
#pragma once

#include <atomic>
#include <cstdint>
#include <string>
#include <vector>

#include "KncSecurity/SecureBuffer.h"
#include "KncSecurity/SADatabase.h"
#include "KncSecurity/KncSecurity.h"
#include "event.h"
#include "frame.h"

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

    void Close();

    void SetMainVersion( std::wstring v )   { m_mainVersion = std::move( v ); }
    void SetUDPPort( int p )                { m_udpPort = p; }
    void SetChannelID( int c )              { m_channelID = c; }

    uint64_t Id() const { return m_id; }

private:
    bool ProcessFrame( const std::vector<unsigned char>& secure );
    void Dispatch( KEvent& ev );
    void HandleConnectReq( KEvent& ev );

    int             m_fd;
    uint64_t        m_id;
    SpiType m_nSPIndex = 0;   // session SPI (0 until handshake), global typedef
    frame::Reassembler m_reasm;
    std::wstring    m_mainVersion;
    int             m_udpPort   = 0;
    int             m_channelID = 0;
    int             m_authFailCnt = 0;
    uint64_t        m_lastRecvMs = 0;
    std::atomic<bool> m_closed{ false };

    static std::atomic<uint64_t> s_idGen;
};
