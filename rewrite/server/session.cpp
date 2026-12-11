#include "session.h"

#include <cerrno>
#include <cstdio>
#include <cstring>
#include <sys/socket.h>
#include <netinet/in.h>
#include <arpa/inet.h>
#include <sys/time.h>
#include <chrono>

#include "authdb.h"

using namespace KncSecurity;

std::atomic<uint64_t> Session::s_idGen{ 1 };
std::mutex Session::s_regMutex;
std::unordered_map<int64_t, Session*> Session::s_uidRegistry;

static uint64_t NowMs()
{
    using namespace std::chrono;
    return (uint64_t)duration_cast<milliseconds>(
        steady_clock::now().time_since_epoch() ).count();
}

Session::Session( int fd ) : m_fd( fd ), m_id( s_idGen++ )
{
    m_lastRecvMs = NowMs();
}

Session::~Session()
{
    Close();
}

std::wstring Session::PeerIp() const
{
    sockaddr_in addr;
    socklen_t len = sizeof( addr );
    memset( &addr, 0, sizeof( addr ) );
    if( m_fd >= 0 && ::getpeername( m_fd, (sockaddr*)&addr, &len ) == 0 )
    {
        char buf[INET_ADDRSTRLEN] = {};
        ::inet_ntop( AF_INET, &addr.sin_addr, buf, sizeof( buf ) );
        // KncUtil::toWideString(GetIPStr()) -- narrow ASCII -> wstring
        std::wstring w;
        for( const char* p = buf; *p; ++p ) w += (wchar_t)(unsigned char)*p;
        return w;
    }
    return std::wstring();
}

void Session::Close()
{
    bool expected = false;
    if( m_closed.compare_exchange_strong( expected, true ) )
    {
        // unregister from duplicate-login registry before tearing down
        if( m_loggedInUid != 0 )
        {
            std::lock_guard<std::mutex> lock( s_regMutex );
            auto it = s_uidRegistry.find( m_loggedInUid );
            if( it != s_uidRegistry.end() && it->second == this )
                s_uidRegistry.erase( it );
            m_loggedInUid = 0;
        }

        if( m_fd >= 0 )
        {
            ::shutdown( m_fd, SHUT_RDWR );
            ::close( m_fd );
            m_fd = -1;
        }
        if( m_nSPIndex != 0 )
        {
            // Session.cpp dtor: erase our SA from SADB
            GetSADB().Delete( m_nSPIndex );
            m_nSPIndex = 0;
        }
    }
}

bool Session::OnAcceptConnection()
{
    // Session.cpp:585-605 -- CreateNewSA, send E_ACCEPT_CONNECTION_NOT
    // (payload: SPI + SA) using SPI=0 default SA, then adopt new SPI.
    SpiType nSpiNew = 0;
    const KSecurityAssociation* pkSA = GetSADB().CreateNewSA( nSpiNew );

    KEvent kEvent;
    kEvent.m_usEventID = E_ACCEPT_CONNECTION_NOT;

    KSerializer ks;
    ks.BeginWriting( &kEvent.m_kbuff );
    ks.Put( nSpiNew );      // USHORT, BE via serializer
    ks.Put( *pkSA );        // {authKey, cryptoKey, seq, last, mask}
    ks.EndWriting();

    if( !SendEvent( kEvent ) )
    {
        fprintf( stderr, "[sess %llu] handshake send failed\n",
                 (unsigned long long)m_id );
        return false;
    }
    m_nSPIndex = nSpiNew;
    fprintf( stderr, "[sess %llu] handshake sent, SPI=%u\n",
             (unsigned long long)m_id, (unsigned)nSpiNew );
    return true;
}

bool Session::SendEvent( KEvent& ev )
{
    // Session.cpp::SendPacket(KEvent): serialize whole event -> Create_notRWM
    // -> [u16 LE total][secure]
    KSerializer ks;
    KSerBuffer kbuff;
    ks.BeginWriting( &kbuff );
    ks.Put( ev );
    ks.EndWriting();

    KByteStream bsbuff;
    bsbuff.assign( (const unsigned char*)kbuff.GetData(), kbuff.GetLength() );

    KSecureBuffer kSecBuff( m_nSPIndex );
    if( !kSecBuff.Create_notRWM( bsbuff ) )
    {
        fprintf( stderr, "[sess %llu] encrypt failed\n", (unsigned long long)m_id );
        return false;
    }
    return frame::SendFramed( m_fd, kSecBuff.GetDataPtr(), kSecBuff.GetSize() );
}

void Session::Run()
{
    // Heartbeat watchdog: original disconnects after 15s without packets
    // (Session.cpp Tick: dwCurrentTick - m_dwHBTick <= 15000).
    const int HB_TIMEOUT_MS = 15000;
    unsigned char buf[4096];

    struct timeval tv;
    tv.tv_sec  = 1;
    tv.tv_usec = 0;
    ::setsockopt( m_fd, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof( tv ) );

    while( !m_closed )
    {
        ssize_t n = ::recv( m_fd, buf, sizeof( buf ), 0 );
        if( n == 0 )
        {
            fprintf( stderr, "[sess %llu] peer closed\n", (unsigned long long)m_id );
            break;
        }
        if( n < 0 )
        {
            if( errno == EINTR || errno == EAGAIN || errno == EWOULDBLOCK )
            {
                if( NowMs() - m_lastRecvMs > HB_TIMEOUT_MS )
                {
                    fprintf( stderr, "[sess %llu] heartbeat timeout\n",
                             (unsigned long long)m_id );
                    break;
                }
                continue;
            }
            fprintf( stderr, "[sess %llu] recv error\n", (unsigned long long)m_id );
            break;
        }

        m_lastRecvMs = NowMs();
        if( !m_reasm.Append( buf, (size_t)n ) ) break;

        std::vector<unsigned char> frameData;
        for( ;; )
        {
            int r = m_reasm.Pop( frameData );
            if( r == 0 ) break;
            if( r < 0 )
            {
                fprintf( stderr, "[sess %llu] bad frame length\n",
                         (unsigned long long)m_id );
                Close();
                return;
            }
            if( !ProcessFrame( frameData ) )
            {
                Close();
                return;
            }
        }
    }
    Close();
}

bool Session::ProcessFrame( const std::vector<unsigned char>& secure )
{
    // Session.cpp OnRecvCompleted L36-74: IsAuthentic_notRWM -> GetPayload_notRWM
    KSecureBuffer kSecBuff( m_nSPIndex, secure.data(),
                            (unsigned long)secure.size() );

    if( !kSecBuff.IsAuthentic_notRWM( true ) )
    {
        ++m_authFailCnt;
        fprintf( stderr, "[sess %llu] auth failed (cnt=%d, spi=%u, len=%zu)\n",
                 (unsigned long long)m_id, m_authFailCnt,
                 (unsigned)m_nSPIndex, secure.size() );
        if( m_authFailCnt > 100 ) return false;   // PacketAuthFailLimit
        return true;
    }

    KByteStream payload;
    if( !kSecBuff.GetPayload_notRWM( payload, false ) )
    {
        fprintf( stderr, "[sess %llu] payload extract failed\n",
                 (unsigned long long)m_id );
        return false;
    }

    KSerializer ks;
    KSerBuffer kbuff;
    kbuff.Write( payload.data(), payload.length() );

    KEvent ev;
    ks.BeginReading( &kbuff );
    if( !ks.Get( ev ) )
    {
        fprintf( stderr, "[sess %llu] KEvent parse failed\n",
                 (unsigned long long)m_id );
        return false;
    }
    ks.EndReading();

    ev.m_kbuff.UnCompress();   // no-op when not compressed

    Dispatch( ev );
    return !m_closed;
}

void Session::Dispatch( KEvent& ev )
{
    switch( ev.m_usEventID )
    {
    case E_HEART_BEAT:
        break;

    case E_ACCEPT_CONNECTION_NOT:
        break;

    case EGS_CONNECT_REQ:
        HandleConnectReq( ev );
        break;

    case EGS_VERIFY_ACCOUNT_REQ:
        HandleVerifyAccountReq( ev );
        break;

    default:
        fprintf( stderr, "[sess %llu] unhandled event %u (destPI=0x%x)\n",
                 (unsigned long long)m_id, ev.m_usEventID,
                 ev.m_kDestPerformer.m_dwPerformerID );
        break;
    }
}

void Session::HandleConnectReq( KEvent& ev )
{
    // GSUserSession.cpp:285 IMPL_ON_FUNC(EGS_CONNECT_REQ) + GSUserFunction.cpp:4303
    KSerializer ks;
    ks.BeginReading( &ev.m_kbuff );
    KEGS_CONNECT_REQ req;
    if( !ks.Get( req ) )
    {
        fprintf( stderr, "[sess %llu] CONNECT_REQ parse failed\n",
                 (unsigned long long)m_id );
        return;
    }
    ks.EndReading();

    KEGS_CONNECT_ACK ack;

    if( req.m_wstrVersion != m_mainVersion )
    {
        fprintf( stderr, "[sess %llu] version mismatch: client='%ls' server='%ls'\n",
                 (unsigned long long)m_id,
                 req.m_wstrVersion.c_str(), m_mainVersion.c_str() );
        ack.m_iOK = ERR_CONNECT_00_P1;
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_CONNECT_ACK, ack );
        SendEvent( out );
        return;
    }

    ack.m_iOK       = NET_OK_P1;
    ack.m_UDPPort   = m_udpPort;
    ack.m_iChannelID = m_channelID;

    KEvent out;
    out.SetData( PI_GS_USER, nullptr, EGS_CONNECT_ACK, ack );
    if( !SendEvent( out ) ) return;

    fprintf( stderr, "[sess %llu] CONNECT ok version='%ls' udpPort=%d ch=%d\n",
             (unsigned long long)m_id, req.m_wstrVersion.c_str(),
             m_udpPort, m_channelID );
}

// Odbc.cpp:1132 g_szInvalidMark -- exact set (ASCII escapes only: source
// files must stay latin-1 safe per PORTING.md lesson).
bool Session::IsInvalidMarkIn( const std::wstring& str )
{
    static const wchar_t* kInvalid[] = {
        L"'",  L"\"", L";",  L"--", L" ",  L"\u3000", L"\t", L",",
        L"`",  L"^",  L"&",  L"*",  L"+",  L"=",  L"|",  L"{",
        L"}",  L":",  L"?",  L"<",  L">",  L"\u266A",
    };
    for( const wchar_t* mark : kInvalid )
    {
        if( str.find( mark ) != std::wstring::npos ) return true;
    }
    return false;
}

void Session::HandleVerifyAccountReq( KEvent& ev )
{
    // GSUserSession.cpp:311 IMPL_ON_FUNC(EGS_VERIFY_ACCOUNT_REQ) --
    // VERIFY_STATE_REPEAT_FILTER((1, S_INIT), REQ, ACK)
    if( m_state != GS_S_INIT )
    {
        fprintf( stderr, "[sess %llu] VERIFY dropped: state=%d (want S_INIT=%d)\n",
                 (unsigned long long)m_id, m_state, GS_S_INIT );
        return;
    }
    if( m_authDB == nullptr )
    {
        fprintf( stderr, "[sess %llu] VERIFY: no AuthDB configured\n",
                 (unsigned long long)m_id );
        return;
    }

    KSerializer ks;
    ks.BeginReading( &ev.m_kbuff );
    KUserAuthenticateReq req;
    if( !ks.Get( req ) )
    {
        fprintf( stderr, "[sess %llu] VERIFY_ACCOUNT_REQ parse failed\n",
                 (unsigned long long)m_id );
        return;
    }
    ks.EndReading();

    fprintf( stderr, "[sess %llu] VERIFY id='%ls' debugAuth=%d chCode=%d\n",
             (unsigned long long)m_id, req.m_wstrUserID.c_str(),
             (int)req.m_bDebugAuth, req.m_iChannelingCode );

    // SERV_GLOBAL_AUTH: overseas ignores bDebugAuth (GSUserSession.cpp:332)
    req.m_bDebugAuth = false;

    KEGS_VERIFY_ACCOUNT_ACK ack;

    // injection guard (GSUserSession.cpp:374) -- no disconnect on failure
    if( IsInvalidMarkIn( req.m_wstrUserID ) )
    {
        fprintf( stderr, "[sess %llu] VERIFY rejected: invalid mark in ID\n",
                 (unsigned long long)m_id );
        ack.m_iOK = ERR_ODBC_00_P2;
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_VERIFY_ACCOUNT_ACK, ack );
        SendEvent( out );
        return;
    }

    // P_MUser_SEL_Auth equivalent (LoginAccountDBThread.cpp:178)
    AuthResult r = m_authDB->Authenticate( req.m_wstrUserID, req.m_wstrPasswd,
                                           m_autoCreate );

    // same-server duplicate login (OnNexonUserAuthenticateAck:4447)
    if( r.iOK == NET_OK_P2 || r.iOK == ERR_ACCOUNT_BLOCK_00_P2 )
    {
        Session* pOld = nullptr;
        {
            std::lock_guard<std::mutex> lock( s_regMutex );
            auto it = s_uidRegistry.find( r.kAccountInfo.m_nUserUID );
            if( it != s_uidRegistry.end() && it->second != this &&
                !it->second->m_closed )
            {
                pOld = it->second;
                s_uidRegistry.erase( it );   // we'll close old outside the lock
            }
        }
        if( pOld != nullptr )
        {
            // old session destroyed; new one gets ERR_VERIFY_00 then dies too
            fprintf( stderr, "[sess %llu] duplicate login: killing old sess %llu (uid=%lld)\n",
                     (unsigned long long)m_id,
                     (unsigned long long)pOld->Id(),
                     (long long)r.kAccountInfo.m_nUserUID );
            pOld->Close();

            ack.m_iOK = ERR_VERIFY_00_P2;
            ack.m_kAccountInfo = r.kAccountInfo;
            ack.m_kAccountInfo.m_wstrID = req.m_wstrUserID;
            KEvent out;
            out.SetData( PI_GS_USER, nullptr, EGS_VERIFY_ACCOUNT_ACK, ack );
            SendEvent( out );
            Close();
            return;
        }
        // register this session for future duplicate checks
        {
            std::lock_guard<std::mutex> lock( s_regMutex );
            s_uidRegistry[r.kAccountInfo.m_nUserUID] = this;
            m_loggedInUid = r.kAccountInfo.m_nUserUID;
        }
    }

    // ---- fill the client ACK ----
    ack.m_iOK = r.iOK;
    ack.m_kAccountInfo = r.kAccountInfo;
    ack.m_kAccountInfo.m_wstrID = req.m_wstrUserID;

    if( r.iOK == NET_OK_P2 )
    {
        // GSUserFunction.cpp OnNexonUserAuthenticateAck success fill +
        // GSUserSession.cpp:866-879
        ack.m_kAccountInfo.m_bIsGuestUser = false;   // IsGuestUser() <- Nexon flag
        ack.m_cHackingUserType = 0;                  // SEnum::HUT_NORMAL
        ack.m_wstrAdURL.clear();                     // GetAdvertisementURL()
        ack.m_bSex = r.bSex;
        ack.m_uiAge = r.uiAge;
        ack.m_uiNexonSN = r.uiNexonSN;
        ack.m_wstrClientIP = PeerIp();               // KncUtil::toWideString(GetIPStr())
        ack.m_uChannelCode = 0;                      // Nexon channel code
        ack.m_wstrChannelUserID.clear();
    }
    else if( r.iOK == ERR_ACCOUNT_BLOCK_00_P2 )
    {
        // GSUserFunction.cpp:4401 -- blocked account: client sees NET_OK,
        // block reason rides in AccountInfo, then the session is destroyed.
        fprintf( stderr, "[sess %llu] account blocked until '%ls' reason='%ls'\n",
                 (unsigned long long)m_id,
                 ack.m_kAccountInfo.m_kAccountBlockInfo.m_wstrEndTime.c_str(),
                 ack.m_kAccountInfo.m_kAccountBlockInfo.m_wstrBlockReason.c_str() );
        ack.m_iOK = NET_OK_P2;
        ack.m_cHackingUserType = 0;
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_VERIFY_ACCOUNT_ACK, ack );
        SendEvent( out );
        Close();
        return;
    }
    else
    {
        // auth failure (OnNexonUserAuthenticateAck:4390) -- ACK then destroy
        fprintf( stderr, "[sess %llu] VERIFY failed iOK=%d id='%ls'\n",
                 (unsigned long long)m_id, r.iOK, req.m_wstrUserID.c_str() );
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_VERIFY_ACCOUNT_ACK, ack );
        SendEvent( out );
        Close();
        return;
    }

    KEvent out;
    out.SetData( PI_GS_USER, nullptr, EGS_VERIFY_ACCOUNT_ACK, ack );
    if( !SendEvent( out ) ) return;

    // StateTransition( KGSFSM::I_TO_UID_UPDATED ) -- GSUserSession.cpp:909
    m_state = GS_S_UID_UPDATED;
    fprintf( stderr, "[sess %llu] VERIFY ok: uid=%lld name='%ls' authLv=%d reg='%ls'%s\n",
             (unsigned long long)m_id,
             (long long)ack.m_kAccountInfo.m_nUserUID,
             ack.m_kAccountInfo.m_wstrName.c_str(),
             ack.m_kAccountInfo.m_iAuthLevel,
             ack.m_kAccountInfo.m_wstrRegDate.c_str(),
             r.bCreated ? " (auto-created)" : "" );
}
