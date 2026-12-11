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

    // ---- Phase 3: 進村鏈 (GSUserSession/GSUserGameCommon/GSUserField) ----
    case EGS_STATE_CHANGE_SERVER_SELECT_REQ:  // :2002
        HandleStateChangeServerSelect( ev );
        break;
    case EGS_CURRENT_TIME_REQ:               // GSUserGameCommon:6232
        HandleCurrentTime( ev );
        break;
    case EGS_GET_SERVER_SET_DATA_REQ:        // GSUserSession:2086
        HandleGetServerSetData( ev );
        break;
    case EGS_SELECT_SERVER_SET_REQ:          // GSUserSession:2166
        HandleSelectServerSet( ev );
        break;
    case EGS_GET_CHANNEL_LIST_REQ:           // GSUserSession:3464 (S_FIELD_MAP)
    case EGS_ENTRY_POINT_GET_CHANNEL_LIST_REQ:   // :3480 (no state gate)
        HandleChannelList( ev );
        break;
    case EGS_MY_UNIT_AND_INVENTORY_INFO_LIST_REQ:  // GSUserGameCommon:106
        HandleMyUnitList( ev );
        break;
    case EGS_CREATE_UNIT_REQ:                // GSUserGameCommon:324
        HandleCreateUnit( ev );
        break;
    case EGS_ENTRY_POINT_CHECK_NICK_NAME_REQ:     // :10836
        HandleCheckNickName( ev );
        break;
    case EGS_GET_CREATE_UNIT_TODAY_COUNT_REQ:     // :10929
        HandleCreateTodayCount( ev );
        break;
    case EGS_SELECT_UNIT_REQ:                // GSUserGameCommon:805
        HandleSelectUnit( ev );
        break;
    case EGS_GET_MY_INVENTORY_REQ:           // GSUserGameCommon:1158
        HandleGetMyInventory( ev );
        break;
    case EGS_STATE_CHANGE_FIELD_REQ:         // GSUserField:42
        HandleStateChangeField( ev );
        break;
    case EGS_FIELD_LOADING_COMPLETE_REQ:     // GSUserField:395
        HandleFieldLoadingComplete( ev );
        break;
    case EGS_DISCONNECT_FOR_SERVER_SELECT_REQ:    // GSUserSession:3510
        HandleDisconnectForServerSelect( ev );
        break;

    // fire-and-forget client pushes: accept, no reply
    case EGS_FIELD_UNIT_SYNC_DATA_NOT:       // GSUserField:691
    case EGS_UPDATE_PLAY_STATUS_NOT:         // sent on STATE_CHANGE ACK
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

    // Phase 3: in-process server plays the LoginServer role --
    // GSUserSession.cpp:1031 ELG_REGISTER_USER_ACK (VERIFY_STATE UID_UPDATED,
    // state != SERVER_SELECT) does I_TO_LOGINED right after the VERIFY ack.
    // Documented deviation: hop happens in-process immediately.
    m_accountUid  = ack.m_kAccountInfo.m_nUserUID;
    m_authLevel   = ack.m_kAccountInfo.m_iAuthLevel;
    m_accountName = ack.m_kAccountInfo.m_wstrName;
    m_state = GS_S_LOGINED;
    fprintf( stderr, "[sess %llu] FSM UID_UPDATED -> LOGINED (in-process ELG_REGISTER_USER_ACK)\n",
             (unsigned long long)m_id );
}

// ===========================================================================
// Phase 3: 進村鏈 handlers
// ===========================================================================

bool Session::CheckState( const char* what, std::initializer_list<int> states )
{
    for( int s : states )
    {
        if( m_state == s ) return true;
    }
    fprintf( stderr, "[sess %llu] %s rejected: state=%d\n",
             (unsigned long long)m_id, what, m_state );
    return false;
}

// GSUserSession.cpp:2002 EGS_STATE_CHANGE_SERVER_SELECT_REQ (noparam)
void Session::HandleStateChangeServerSelect( KEvent& ev )
{
    (void)ev;
    // VERIFY_STATE( LOGINED | FIELD_MAP | ROOM ) -- LOGINED branch is the
    // normal first-entry path (no ResetUnitInfo / deselect).
    if( !CheckState( "STATE_CHANGE_SERVER_SELECT",
                     { GS_S_LOGINED, GS_S_FIELD_MAP, GS_S_ROOM } ) )
        return;

    if( m_state == GS_S_FIELD_MAP || m_state == GS_S_ROOM )
    {
        // ResetUnitInfo + leave-field logic (in-process: just deselect)
        m_charUID = 0;
        m_charName.clear();
        m_charClass = 0;
    }

    KEGS_STATE_CHANGE_SERVER_SELECT_ACK ack{};
    ack.m_iOK = 0;
    KEvent out;
    out.SetData( PI_GS_USER, nullptr, EGS_STATE_CHANGE_SERVER_SELECT_ACK, ack );
    SendEvent( out );

    m_state = GS_S_SERVER_SELECT;
    fprintf( stderr, "[sess %llu] FSM -> SERVER_SELECT\n",
             (unsigned long long)m_id );
}

// GSUserGameCommon.cpp:6232 EGS_CURRENT_TIME_REQ (noparam, no state gate)
void Session::HandleCurrentTime( KEvent& ev )
{
    (void)ev;
    KEGS_CURRENT_TIME_ACK ack{};
    // CTime::Format("%Y-%m-%d %H:%M:%S") + GetTime()
    time_t now = time( nullptr );
    struct tm tmv;
    localtime_r( &now, &tmv );
    wchar_t buf[32];
    swprintf( buf, 32, L"%04d-%02d-%02d %02d:%02d:%02d",
              tmv.tm_year + 1900, tmv.tm_mon + 1, tmv.tm_mday,
              tmv.tm_hour, tmv.tm_min, tmv.tm_sec );
    ack.m_wstrCurrentTime = buf;
    ack.m_tCurrentTime = (int64_t)now;
    KEvent out;
    out.SetData( PI_GS_USER, nullptr, EGS_CURRENT_TIME_ACK, ack );
    SendEvent( out );
}

// GSUserSession.cpp:2086 EGS_GET_SERVER_SET_DATA_REQ (noparam)
void Session::HandleGetServerSetData( KEvent& ev )
{
    (void)ev;
    // Client sends this immediately after entering X2StateServerSelect, so
    // SERVER_SELECT must be accepted (original gate: LOGINED|FIELD_MAP --
    // observed behaviour overrides the note in PORTING.md).
    if( !CheckState( "GET_SERVER_SET_DATA",
                     { GS_S_LOGINED, GS_S_SERVER_SELECT, GS_S_FIELD_MAP } ) )
        return;

    KEGS_GET_SERVER_SET_DATA_ACK ack{};
    ack.m_iOK = 0;
    KServerSetData ss{};                 // one server group, CCU 0 -> UCL_FREE
    ss.serverSetID = 1;
    ss.serverSetName = Utf8ToW( "\xEC\x86\x94\xEB\xA0\x88\xEC\x8A\xA4" );  // "sol-les" (original hardcodes Korean)
    ss.userCountLevel = (char)KServerSetData::UCL_FREE;
    ack.m_ServerSetList.push_back( ss );
    KEvent out;
    out.SetData( PI_GS_USER, nullptr, EGS_GET_SERVER_SET_DATA_ACK, ack );
    SendEvent( out );
}

// GSUserSession.cpp:2166 EGS_SELECT_SERVER_SET_REQ
void Session::HandleSelectServerSet( KEvent& ev )
{
    if( !CheckState( "SELECT_SERVER_SET", { GS_S_SERVER_SELECT } ) )
        return;

    KSerializer ks;
    ks.BeginReading( &ev.m_kbuff );
    KEGS_SELECT_SERVER_SET_REQ req{};
    if( !ks.Get( req ) )
    {
        ks.EndReading();
        fprintf( stderr, "[sess %llu] SELECT_SERVER_SET parse failed\n",
                 (unsigned long long)m_id );
        return;
    }
    ks.EndReading();

    KEGS_SELECT_SERVER_SET_ACK ack{};
    // blocked accounts: UAL_BLOCKED_2..9 == authLevel -2..-9 (Enum.h:23)
    if( m_authLevel <= -2 && m_authLevel >= -9 )
    {
        ack.m_iOK = ERR_ACCOUNT_BLOCK_01_P3;
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_SELECT_SERVER_SET_ACK, ack );
        SendEvent( out );
        Close();
        return;
    }
    ack.m_iOK = 0;
    ack.m_wstrIP = Utf8ToW( m_serverIP );   // GetLocalIPW()
    ack.m_usPort = (unsigned short)m_serverTcpPort;   // m_usPortMaster
    KEvent out;
    out.SetData( PI_GS_USER, nullptr, EGS_SELECT_SERVER_SET_ACK, ack );
    SendEvent( out );
}

// GSUserSession.cpp:3464/3480 channel list (GET_CHANNEL_LIST gated to
// S_FIELD_MAP; ENTRY_POINT variant has no state gate)
void Session::HandleChannelList( KEvent& ev )
{
    if( ev.m_usEventID == EGS_GET_CHANNEL_LIST_REQ &&
        !CheckState( "GET_CHANNEL_LIST", { GS_S_FIELD_MAP } ) )
        return;

    const bool entryPoint = ( ev.m_usEventID == EGS_ENTRY_POINT_GET_CHANNEL_LIST_REQ );

    if( entryPoint )
    {
        KEGS_ENTRY_POINT_GET_CHANNEL_LIST_ACK ack{};
        KChannelInfo ch{};
        ch.m_iServerUID = 1;
        ch.m_iChannelID = m_channelID;
        ch.m_wstrChannelName = Utf8ToW( "\xEC\xB1\x84\xEB\x84\x90" "1" );  // channel name (cosmetic)
        ch.m_iServerGroupID = 0;           // SEnum::SGI_SOLES = 0
        ch.m_wstrIP = Utf8ToW( m_serverIP );
        ch.m_usMasterPort = (unsigned short)m_serverTcpPort;
        ch.m_usNCUDPPort = (unsigned short)m_udpPort;
        ch.m_iMaxUser = 30;
        ch.m_iCurrentUser = 1;
        ch.m_iCurPartyCount = 0;
        ch.m_iPlayGamePartyCount = 0;
        ack.m_mapSolesChannelList.emplace( m_channelID, ch );
        // Gaia map + both bonus maps stay empty (single server group)
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_ENTRY_POINT_GET_CHANNEL_LIST_ACK, ack );
        SendEvent( out );
        return;
    }

    // EGS_GET_CHANNEL_LIST_ACK (SERV_CHANNEL_LIST_RENEWAL: vecChannelInfo +
    // bonus map) -- struct not generated; original KEGS_GET_CHANNEL_LIST_ACK
    // layout: {int iOK; int serverGroupID; vector<KChannelInfo>; map bonus}.
    // Client only requests this after entering the field; keep minimal:
    // reply via the entry-point packet shape is NOT valid here, so send the
    // dedicated ACK once its struct is wired (logged below).
    fprintf( stderr, "[sess %llu] GET_CHANNEL_LIST_REQ (field) received -- not yet answered\n",
             (unsigned long long)m_id );
}

// GSUserGameCommon.cpp:106 EGS_MY_UNIT_AND_INVENTORY_INFO_LIST_REQ (noparam)
void Session::HandleMyUnitList( KEvent& ev )
{
    (void)ev;
    if( !CheckState( "MY_UNIT_LIST", { GS_S_SERVER_SELECT, GS_S_CHECK_SECOND_PW } ) )
        return;
    if( m_unitDB == nullptr )
    {
        fprintf( stderr, "[sess %llu] MY_UNIT_LIST: no UnitDB\n",
                 (unsigned long long)m_id );
        return;
    }

    KEGS_MY_UNIT_AND_INVENTORY_INFO_LIST_ACK ack{};
    ack.m_iOK = 0;
    ack.m_nUnitSlot = 5;   // TWHK slot count (GSGameDBThread:8918; SP-sourced
                           // in the original -- see PORTING.md)
    std::vector<UnitDB::UnitRow> rows;
    m_unitDB->GetUnits( m_accountUid, rows );
    for( const auto& row : rows )
        ack.m_vecUnitInfo.push_back( BuildUnitInfo( row ) );

    KEvent out;
    out.SetData( PI_GS_USER, nullptr, EGS_MY_UNIT_AND_INVENTORY_INFO_LIST_ACK, ack );
    SendEvent( out );
    fprintf( stderr, "[sess %llu] MY_UNIT_LIST: %zu unit(s)\n",
             (unsigned long long)m_id, ack.m_vecUnitInfo.size() );
}

// GSUserGameCommon.cpp:324 EGS_CREATE_UNIT_REQ
void Session::HandleCreateUnit( KEvent& ev )
{
    if( !CheckState( "CREATE_UNIT", { GS_S_SERVER_SELECT } ) )
        return;
    if( m_unitDB == nullptr ) return;

    KSerializer ks;
    ks.BeginReading( &ev.m_kbuff );
    KEGS_CREATE_UNIT_REQ req{};
    if( !ks.Get( req ) )
    {
        ks.EndReading();
        fprintf( stderr, "[sess %llu] CREATE_UNIT parse failed\n",
                 (unsigned long long)m_id );
        return;
    }
    ks.EndReading();

    KEGS_CREATE_UNIT_ACK ack{};
    ack.m_iOK = ERR_UNKNOWN_P2;

    // SERV_LIMIT_UNIT: iLimitType = 8 (Elesis) for TWHK -> all base types ok;
    // SERV_CHECK_CREATE_UNIT_CLASS: IsInitNormalJob -> base classes 1..8 only
    if( req.m_iClass < 1 || req.m_iClass > 8 )
    {
        ack.m_iOK = ERR_CREATE_UNIT_03_P3;
    }
    else
    {
        // nick length in "ACP bytes" (WideCharToMultiByte CP_ACP): ASCII = 1,
        // Hangul/symbols ~2 -> approximate byte length (PORTING.md)
        size_t byteLen = 0;
        for( wchar_t c : req.m_wstrNickName )
            byteLen += ( c < 0x80 ) ? 1 : 2;
        if( byteLen == 0 || byteLen > 12 || byteLen < 2 )
        {
            ack.m_iOK = ERR_CREATE_UNIT_04_P3;
        }
        else if( IsInvalidMarkIn( req.m_wstrNickName ) )
        {
            ack.m_iOK = ERR_ODBC_00_P2;
        }
        else
        {
            int err = 0;
            int64_t uid = m_unitDB->CreateUnit( m_accountUid, req.m_wstrNickName,
                                                req.m_iClass, err );
            if( uid < 0 )
            {
                ack.m_iOK = ( err == 26 ) ? ERR_CREATE_UNIT_01_P3
                           : ( err == 30 ) ? ERR_CREATE_UNIT_05_P3
                                           : ERR_CREATE_UNIT_02_P3;
            }
            else
            {
                UnitDB::UnitRow row;
                if( m_unitDB->GetUnit( uid, m_accountUid, row ) )
                    ack.m_kUnitInfo = BuildUnitInfo( row );
                ack.m_iOK = 0;
                // m_vecSkillSlot stays empty; m_wstrEnableDate empty
                // (only used with ERR_CREATE_UNIT_06)
                fprintf( stderr, "[sess %llu] CREATE_UNIT ok uid=%lld class=%d nick='%ls'\n",
                         (unsigned long long)m_id, (long long)uid,
                         req.m_iClass, req.m_wstrNickName.c_str() );
            }
        }
    }

    KEvent out;
    out.SetData( PI_GS_USER, nullptr, EGS_CREATE_UNIT_ACK, ack );
    SendEvent( out );
}

// GSUserGameCommon.cpp:10836 EGS_ENTRY_POINT_CHECK_NICK_NAME_REQ
void Session::HandleCheckNickName( KEvent& ev )
{
    KSerializer ks;
    ks.BeginReading( &ev.m_kbuff );
    KEGS_ENTRY_POINT_CHECK_NICK_NAME_REQ req{};
    if( !ks.Get( req ) )
    {
        ks.EndReading();
        fprintf( stderr, "[sess %llu] CHECK_NICK_NAME parse failed\n",
                 (unsigned long long)m_id );
        return;
    }
    ks.EndReading();

    KEGS_CHECK_NICK_NAME_ACK ack{};
    ack.m_iUnitUID = 0;
    ack.m_wstrNickName = req.m_wstrNickName;

    size_t byteLen = 0;
    for( wchar_t c : req.m_wstrNickName )
        byteLen += ( c < 0x80 ) ? 1 : 2;
    if( byteLen == 0 || byteLen > 12 )
        ack.m_iOK = ERR_RESTORE_NICK_NAME_06_P3;
    else if( IsInvalidMarkIn( req.m_wstrNickName ) )
        ack.m_iOK = ERR_RESTORE_NICK_NAME_05_P3;
    else if( m_unitDB && m_unitDB->NickExists( req.m_wstrNickName ) )
        ack.m_iOK = ERR_CREATE_UNIT_01_P3;   // DB path: nick already used
    else
        ack.m_iOK = 0;

    KEvent out;
    out.SetData( PI_GS_USER, nullptr, EGS_ENTRY_POINT_CHECK_NICK_NAME_ACK, ack );
    SendEvent( out );
}

// GSUserGameCommon.cpp:10929 EGS_GET_CREATE_UNIT_TODAY_COUNT_REQ (noparam)
void Session::HandleCreateTodayCount( KEvent& ev )
{
    (void)ev;
    KEGS_GET_CREATE_UNIT_TODAY_COUNT_ACK ack{};
    ack.m_iUserUID = m_accountUid;
    ack.m_mapCreateCharCountToday.emplace( 0, 0 );   // SGI_SOLES = 0, count 0
    KEvent out;
    out.SetData( PI_GS_USER, nullptr, EGS_GET_CREATE_UNIT_TODAY_COUNT_ACK, ack );
    SendEvent( out );
}

// KUnitInfo fill -- DBE_MY_UNIT enrichment loop (GSUserGameCommon.cpp:209-300)
// + DBE_ACCOUNT_SELECT_UNIT success fill (:1055+).
KUnitInfo Session::BuildUnitInfo( const UnitDB::UnitRow& row )
{
    KUnitInfo info;   // original ctor initializes the tail fields

    info.m_iOwnerUserUID  = m_accountUid;
    info.m_cAuthLevel     = (char)m_authLevel;
    info.m_nUnitUID       = row.unitUid;
    info.m_uiKNMSerialNum = 0;              // DB value (new unit: 0)
    info.m_cUnitClass     = (char)row.unitClass;
    info.m_wstrNickName   = row.nick;

    // P2P endpoint from the UDP port check (GetP2PIP/GetP2PPort): until the
    // XPT exchange completes we report the TCP peer address, port 0.
    info.m_wstrIP  = PeerIp();
    info.m_usPort  = 0;

    info.m_iED  = (int)row.ed;
    info.m_iEXP = row.exp;
    info.m_ucLevel = (unsigned char)UnitDB::CheckLevelUp( row.exp );
    info.m_nNowBaseLevelEXP = UnitDB::TotalExpForLevel( info.m_ucLevel );
    info.m_nNextBaseLevelEXP = UnitDB::TotalExpForLevel( info.m_ucLevel + 1 );

    // PVP season2: GetPvpRankForClient (GSUserFunction.cpp:17839) --
    // <10 official matches -> PVPRANK_RANK_ARRANGE (=1)
    info.m_iOfficialMatchCnt = 0;
    info.m_iRating = 0;
    info.m_iMaxRating = 0;
    info.m_iRPoint = 0;
    info.m_iAPoint = 0;
    info.m_bIsWinBeforeMatch = false;
    info.m_cRank = 1;
    info.m_fKFactor = 0.0f;
    info.m_bIsRedistributionUser = false;
    info.m_iPastSeasonWin = 0;

    info.m_nStraightVictories = 0;

    // KStatTable::GetUnitStat(class, level) added onto the DB base stats
    // (new units: DB base = 0 -> table values only)
    UnitDB::StatRow st;
    if( m_unitDB && m_unitDB->GetUnitStat( row.unitClass, info.m_ucLevel, st ) )
    {
        info.m_kStat.m_iBaseHP    += st.hp;
        info.m_kStat.m_iAtkPhysic += st.atkP;
        info.m_kStat.m_iAtkMagic  += st.atkM;
        info.m_kStat.m_iDefPhysic += st.defP;
        info.m_kStat.m_iDefMagic  += st.defM;
    }

    info.m_kLastPos.m_iMapID = row.mapId;
    info.m_kLastPos.m_ucLastTouchLineIndex = (unsigned char)row.lastLine;
    info.m_kLastPos.m_usLastPosValue = (unsigned short)row.lastPos;

    info.m_iWin  = row.win;
    info.m_iLose = row.lose;
    info.m_wstrLastLoginTime = row.lastLogin;

    return info;
}

// SendSelectUnitACK (GSUserFunction.cpp:17970) -- NOT_1..NOT_5 then ACK.
void Session::SendSelectUnitNotifies( const KUnitInfo& info, int iOK )
{
    {
        KEGS_SELECT_UNIT_1_NOT n{};
        n.m_iOK = iOK;
        n.m_kUnitInfo = info;
        n.m_wstrUnitCreateDate = info.m_wstrLastLoginTime;  // SERV_CHAR_LOG
        n.m_iRealDataED = info.m_iED;                       // SERV_LOGOUT_ED_CHECK
        n.m_wstrUnitLastLoginDate = info.m_wstrLastLoginTime;
        // inventory: no items for new units (PORTING.md deviation)
        n.m_mapInventorySlotSize.clear();
        n.m_mapItem.clear();
        n.m_iNumResurrectionStone = 0;
        n.m_iNumAutoPaymentResStone = 0;             // AP_RESTONE
        n.m_wstrAutoPayResStoneLastDate.clear();
        n.m_vecUserSkillPageData.clear();            // SERV_SKILL_PAGE_SYSTEM
        n.m_vecSkillUnsealed.clear();
        n.m_cSkillNoteMaxPageNum = 0;                // SERV_SKILL_NOTE
        n.m_mapSkillNote.clear();
        n.m_bIsNewUnitTradeBlock = false;            // SERV_NEW_UNIT_TRADE_LIMIT
        n.m_iNewUnitTradeBlockDay = 0;
        n.m_iNewUnitTradeBlockUnitClass = 0;
        // SERV_RELATIONSHIP_SYSTEM: love-skill level patch skipped (no skills)
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_SELECT_UNIT_1_NOT, n );
        SendEvent( out );
    }
    {
        KEGS_SELECT_UNIT_2_NOT n{};
        n.m_iOK = iOK;
        n.m_vecQuest.clear();
        n.m_vecCompletQuest.clear();
        n.m_mapRandomQuestList.clear();              // SERV_RANDOM_DAY_QUEST
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_SELECT_UNIT_2_NOT, n );
        SendEvent( out );
    }
    {
        KEGS_SELECT_UNIT_3_NOT n{};
        n.m_iOK = iOK;
        n.m_vecMission.clear();
        n.m_vecTitle.clear();
        n.m_iSummonedPetUID = 0;                     // SERV_PET_SYSTEM
        n.m_vecPetList.clear();
        n.m_vecCanEvolutionPetList.clear();
        n.m_vecNeverSummonPetList.clear();
        n.m_mapPetItem.clear();
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_SELECT_UNIT_3_NOT, n );
        SendEvent( out );
    }
    {
        KEGS_SELECT_UNIT_4_NOT n{};
        n.m_iOK = iOK;
        n.m_vecChatBlackList.clear();
        n.m_kDenyOptions = KDenyOptions( 0, 0, 0, 0, 0, 0 );  // all DOS_ON
        n.m_bIsRecommend = false;
        n.m_iRecommendUnitUID = 0;
        n.m_vecTutorialDBUnitInfo.clear();
        n.m_vecConnectTimeEvent.clear();
        n.m_vecCumulativeTimeEvent.clear();          // CUMULATIVE_TIME_EVENT
        n.m_vecHenirRanking.clear();
        // m_kMessengerInfo: empty maps/vectors
        n.m_kGamePlayStatus.Clear();                 // SERV_BATTLE_FIELD_SYSTEM
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_SELECT_UNIT_4_NOT, n );
        SendEvent( out );
    }
    {
        KEGS_SELECT_UNIT_5_NOT n{};
        n.m_iOK = iOK;
        n.m_bIsSpiritUpdated = false;
        n.m_mapCharGameCount.clear();                // SERV_CHAR_LOG
        // SERV_PSHOP_AGENCY / SERV_NEW_HENIR_TEST / SERV_CONTENT_MANAGER:
        // default-constructed payloads
        n.m_bCashShopOpen = false;                   // SERV_CONTENT_MANAGER
        n.m_bFirstSelect = false;                    // SERV_ARA_FIRST_SELECT_TUTORIAL
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_SELECT_UNIT_5_NOT, n );
        SendEvent( out );
    }
    {
        KEGS_SELECT_UNIT_ACK ack{};
        ack.m_iOK = iOK;
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_SELECT_UNIT_ACK, ack );
        SendEvent( out );
    }
}

// GSUserGameCommon.cpp:805 EGS_SELECT_UNIT_REQ
void Session::HandleSelectUnit( KEvent& ev )
{
    if( !CheckState( "SELECT_UNIT", { GS_S_SERVER_SELECT } ) )
        return;
    if( m_unitDB == nullptr ) return;

    KSerializer ks;
    ks.BeginReading( &ev.m_kbuff );
    KEGS_SELECT_UNIT_REQ req{};
    if( !ks.Get( req ) )
    {
        ks.EndReading();
        fprintf( stderr, "[sess %llu] SELECT_UNIT parse failed\n",
                 (unsigned long long)m_id );
        return;
    }
    ks.EndReading();

    // SECOND_SECURITY gate skipped: TWHK disables second pw
    // (ServerDefine_TWHK.h:743 SERV_DISABLE_SECOND_SECURITY).

    UnitDB::UnitRow row;
    if( !m_unitDB->GetUnit( req.m_iUnitUID, m_accountUid, row ) )
    {
        fprintf( stderr, "[sess %llu] SELECT_UNIT rejected: unit=%lld not owned\n",
                 (unsigned long long)m_id, (long long)req.m_iUnitUID );
        SendSelectUnitNotifies( KUnitInfo(), ERR_SELECT_UNIT_07_P3 );
        return;
    }
    if( row.nick == L"__DELETED__" )
    {
        SendSelectUnitNotifies( KUnitInfo(), ERR_SELECT_UNIT_06_P3 );
        return;
    }

    KUnitInfo info = BuildUnitInfo( row );
    m_charUID   = row.unitUid;
    m_charName  = row.nick;
    m_charClass = row.unitClass;
    m_mapID     = row.mapId;

    fprintf( stderr, "[sess %llu] SELECT_UNIT ok uid=%lld nick='%ls' class=%d\n",
             (unsigned long long)m_id, (long long)row.unitUid,
             row.nick.c_str(), row.unitClass );

    SendSelectUnitNotifies( info, 0 );
}

// GSUserGameCommon.cpp:1158 EGS_GET_MY_INVENTORY_REQ (noparam, S_FIELD_MAP)
void Session::HandleGetMyInventory( KEvent& ev )
{
    (void)ev;
    if( !CheckState( "GET_MY_INVENTORY", { GS_S_FIELD_MAP } ) )
        return;
    // per-category SELECT_UNIT_INVENTORY_INFO_NOTs: no items -> none sent
    KEGS_GET_MY_INVENTORY_ACK ack{};
    ack.m_iOK = 0;
    ack.m_bIsRecommend = false;   // m_kUserRecommendManager.IsRecommend()
    ack.m_bSharingBank = false;   // SERV_SHARING_BANK_QUEST_CASH
    KEvent out;
    out.SetData( PI_GS_USER, nullptr, EGS_GET_MY_INVENTORY_ACK, ack );
    SendEvent( out );
}

// GSUserField.cpp:42 EGS_STATE_CHANGE_FIELD_REQ
void Session::HandleStateChangeField( KEvent& ev )
{
    if( !CheckState( "STATE_CHANGE_FIELD",
                     { GS_S_SERVER_SELECT, GS_S_FIELD_MAP, GS_S_ROOM } ) )
        return;

    KSerializer ks;
    ks.BeginReading( &ev.m_kbuff );
    KEGS_STATE_CHANGE_FIELD_REQ req{};
    if( !ks.Get( req ) )
    {
        ks.EndReading();
        fprintf( stderr, "[sess %llu] STATE_CHANGE_FIELD parse failed\n",
                 (unsigned long long)m_id );
        return;
    }
    ks.EndReading();

    KEGS_STATE_CHANGE_FIELD_ACK ack{};
    ack.m_iOK = 0;
    ack.m_iLimitLevel = 0;
    ack.m_iRequireDungeonID = 0;

    // CheckEnterTheVillage/VerifyMapID run against CXSLMapData (client KOM)
    // -- unavailable server-side here: accept any positive map id
    // (PORTING.md deviation). Client only sends ids from its own map data.
    if( req.m_iMapID <= 0 || m_charUID == 0 )
    {
        ack.m_iOK = ERR_FIELD_00_P3;
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_STATE_CHANGE_FIELD_ACK, ack );
        SendEvent( out );
        return;
    }

    m_mapID = req.m_iMapID;
    KEvent out;
    out.SetData( PI_GS_USER, nullptr, EGS_STATE_CHANGE_FIELD_ACK, ack );
    SendEvent( out );
    fprintf( stderr, "[sess %llu] STATE_CHANGE_FIELD map=%d (loading)\n",
             (unsigned long long)m_id, req.m_iMapID );
}

// GSUserField.cpp:395 EGS_FIELD_LOADING_COMPLETE_REQ -> RoomManager join is
// in-process: acknowledge directly and enter S_FIELD_MAP (the original waits
// for ERM_JOIN_FIELD_ACK from the field thread first -- PORTING.md).
void Session::HandleFieldLoadingComplete( KEvent& ev )
{
    if( !CheckState( "FIELD_LOADING_COMPLETE",
                     { GS_S_SERVER_SELECT, GS_S_FIELD_MAP } ) )
        return;

    KSerializer ks;
    ks.BeginReading( &ev.m_kbuff );
    KEGS_FIELD_LOADING_COMPLETE_REQ req{};
    if( !ks.Get( req ) )
    {
        ks.EndReading();
        fprintf( stderr, "[sess %llu] FIELD_LOADING_COMPLETE parse failed\n",
                 (unsigned long long)m_id );
        return;
    }
    ks.EndReading();

    KEGS_FIELD_LOADING_COMPLETE_ACK ack{};   // = KPacketOK (GUIDELINE off)
    if( m_charUID == 0 )
    {
        ack.m_iOK = ERR_FIELD_00_P3;
    }
    else
    {
        ack.m_iOK = 0;
        m_state = GS_S_FIELD_MAP;            // I_TO_FIELD_MAP
        fprintf( stderr, "[sess %llu] FSM -> FIELD_MAP (village entered) map=%d pos=(%.1f,%d,%d)\n",
                 (unsigned long long)m_id, m_mapID,
                 req.m_vPos.x, (int)req.m_ucLastTouchLineIndex,
                 (int)req.m_usLastPosValue );
    }
    KEvent out;
    out.SetData( PI_GS_USER, nullptr, EGS_FIELD_LOADING_COMPLETE_ACK, ack );
    SendEvent( out );
}

// GSUserSession.cpp:3510 EGS_DISCONNECT_FOR_SERVER_SELECT_REQ (noparam)
void Session::HandleDisconnectForServerSelect( KEvent& ev )
{
    (void)ev;
    if( !CheckState( "DISCONNECT_FOR_SERVER_SELECT",
                     { GS_S_SERVER_SELECT, GS_S_FIELD_MAP, GS_S_CHECK_SECOND_PW } ) )
        return;

    if( m_charUID > 0 )
    {
        // OnDeselectUnit: persist last position + drop the selected unit
        // (DB write skipped -- last position is only updated in field sync,
        // which this server does not persist yet; PORTING.md)
        fprintf( stderr, "[sess %llu] deselect unit=%lld\n",
                 (unsigned long long)m_id, (long long)m_charUID );
        m_charUID = 0;
        m_charName.clear();
        m_charClass = 0;
    }
    // no-char path: original hops to LoginServer (double-connect cleanup) --
    // in-process: nothing to do
    KPacketOK ack{};
    ack.m_iOK = 0;
    KEvent out;
    out.SetData( PI_GS_USER, nullptr, EGS_DISCONNECT_FOR_SERVER_SELECT_ACK, ack );
    SendEvent( out );
}
