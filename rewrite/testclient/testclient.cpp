// Phase 1+2 integration test client.
// Mirrors X2ServerProtocol client behavior:
//   connect -> recv E_ACCEPT_CONNECTION_NOT -> SADB::Insert (regenerates SPI,
//   exactly like X2ServerProtocol/Socket/Session.cpp:523-529) ->
//   E_HEART_BEAT -> EGS_CONNECT_REQ -> EGS_VERIFY_ACCOUNT_REQ.
// Exit code 0 = every sub-test passed.
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <map>
#include <string>
#include <vector>

#include <arpa/inet.h>
#include <netinet/in.h>
#include <netinet/tcp.h>
#include <signal.h>
#include <sys/socket.h>
#include <sys/time.h>
#include <unistd.h>

#include "KncSecurity/SecureBuffer.h"
#include "KncSecurity/SADatabase.h"
#include "KncSecurity/KncSecurity.h"
#include "event.h"
#include "frame.h"
#include "packets.h"
#include "wire3.h"
#include "wire4.h"
#include "wire8.h"    // Phase 4b: KEGS_UPDATE_UNIT_INFO_NOT
#include "wire5.h"
#include "wire7.h"    // Phase 7: ChannelServer ECH_* types
#include "phase12_data.h"   // Phase 12: SocketData for socket goldens
#include "phase15_data.h"   // Phase 15: set bonus tiers
#include "third_party/sqlite/sqlite3.h"

using namespace KncSecurity;

// ---------------------------------------------------------------------------
// wire helpers (shared by all sub-tests)

// per-connection reassemblers: P5 runs two sessions concurrently, and a
// shared buffer would mix frames from the two sockets (flaky PLAY_START)
static std::map<int, frame::Reassembler> g_reasmByFd;
static frame::Reassembler& ReasmFor( int fd ) { return g_reasmByFd[fd]; }

static bool RecvFrame( int fd, std::vector<unsigned char>& out )
{
    unsigned char buf[4096];
    frame::Reassembler& reasm = ReasmFor( fd );
    for( ;; )
    {
        int r = reasm.Pop( out );
        if( r == 1 ) return true;
        if( r < 0 ) { fprintf( stderr, "client: bad frame\n" ); return false; }
        ssize_t n = ::recv( fd, buf, sizeof( buf ), 0 );
        if( n <= 0 ) { fprintf( stderr, "client: recv failed/timeout\n" ); return false; }
        reasm.Append( buf, (size_t)n );
    }
}

static bool SendEvent( int fd, SpiType spi, KEvent& ev )
{
    KSerializer ks;
    KSerBuffer kbuff;
    ks.BeginWriting( &kbuff );
    ks.Put( ev );
    ks.EndWriting();

    KByteStream bsbuff;
    bsbuff.assign( (const unsigned char*)kbuff.GetData(), kbuff.GetLength() );

    KSecureBuffer sec( spi );
    if( !sec.Create_notRWM( bsbuff ) ) { fprintf( stderr, "client: encrypt failed\n" ); return false; }
    return frame::SendFramed( fd, sec.GetDataPtr(), sec.GetSize() );
}

static bool RecvEvent( int fd, SpiType spi, KEvent& ev )
{
    std::vector<unsigned char> frameData;
    if( !RecvFrame( fd, frameData ) ) return false;

    KSecureBuffer sec( spi, frameData.data(), (unsigned long)frameData.size() );
    if( !sec.IsAuthentic_notRWM( true ) )
    {
        fprintf( stderr, "client: auth failed (spi=%u len=%zu)\n",
                 (unsigned)spi, frameData.size() );
        return false;
    }
    KByteStream payload;
    if( !sec.GetPayload_notRWM( payload, false ) ) return false;

    KSerializer ks;
    KSerBuffer kb;
    kb.Write( payload.data(), payload.length() );
    ks.BeginReading( &kb );
    if( !ks.Get( ev ) ) return false;
    ks.EndReading();
    ev.m_kbuff.UnCompress();
    return true;
}

static int TcpConnect( const char* host, int port )
{
    int fd = ::socket( AF_INET, SOCK_STREAM, 0 );
    if( fd < 0 ) return -1;
    sockaddr_in addr;
    memset( &addr, 0, sizeof( addr ) );
    addr.sin_family = AF_INET;
    addr.sin_port = htons( (uint16_t)port );
    ::inet_pton( AF_INET, host, &addr.sin_addr );
    if( ::connect( fd, (sockaddr*)&addr, sizeof( addr ) ) < 0 )
    {
        perror( "connect" );
        ::close( fd );
        return -1;
    }
    int one = 1;
    ::setsockopt( fd, IPPROTO_TCP, TCP_NODELAY, &one, sizeof( one ) );
    struct timeval tv{ 5, 0 };
    ::setsockopt( fd, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof( tv ) );
    ReasmFor( fd ).Clear();   // fd numbers get reused across sub-tests
    return fd;
}

// handshake: returns SPI for subsequent packets
static bool DoHandshake( int fd, SpiType& spiOut )
{
    KEvent hs;
    if( !RecvEvent( fd, 0, hs ) ) return false;
    if( hs.m_usEventID != E_ACCEPT_CONNECTION_NOT )
    {
        fprintf( stderr, "expected E_ACCEPT_CONNECTION_NOT(%d), got %u\n",
                 E_ACCEPT_CONNECTION_NOT, hs.m_usEventID );
        return false;
    }
    KSerializer ks;
    ks.BeginReading( &hs.m_kbuff );
    SpiType spiServer = 0;
    KSecurityAssociation kSA;
    ks.Get( spiServer );
    ks.Get( kSA );
    ks.EndReading();
    // X2ServerProtocol/Socket/Session.cpp:529 -- Insert OUT-param REGENERATES
    // our SPI (keys shared, ID differs); server ignores the embedded SPI.
    SpiType spiLocal = spiServer;
    GetSADB().Insert( spiLocal, kSA );
    spiOut = spiLocal;
    printf( "  handshake OK (server SPI=%u, local SPI=%u)\n",
            (unsigned)spiServer, (unsigned)spiLocal );
    return true;
}

static bool DoHeartbeat( int fd, SpiType spi )
{
    KEvent hb;
    char cDummy = 0;
    hb.SetData( PI_GS_USER, nullptr, E_HEART_BEAT, cDummy );
    return SendEvent( fd, spi, hb );
}

static bool DoConnect( int fd, SpiType spi, const std::string& version,
                       KEGS_CONNECT_ACK& out )
{
    KEvent creq;
    KEGS_CONNECT_REQ req;
    req.m_wstrVersion.assign( version.begin(), version.end() );
    creq.SetData( PI_GS_USER, nullptr, EGS_CONNECT_REQ, req );
    if( !SendEvent( fd, spi, creq ) ) return false;

    KEvent cack;
    if( !RecvEvent( fd, spi, cack ) ) return false;
    if( cack.m_usEventID != EGS_CONNECT_ACK )
    {
        fprintf( stderr, "expected EGS_CONNECT_ACK(%d), got %u\n",
                 EGS_CONNECT_ACK, cack.m_usEventID );
        return false;
    }
    KSerializer ks;
    ks.BeginReading( &cack.m_kbuff );
    ks.Get( out );
    ks.EndReading();
    return true;
}

static bool DoVerify( int fd, SpiType spi, const std::string& id,
                      const std::string& pw, KEGS_VERIFY_ACCOUNT_ACK& out )
{
    KEvent vreq;
    KUserAuthenticateReq req;
    req.m_wstrUserID.assign( id.begin(), id.end() );
    req.m_wstrPasswd.assign( pw.begin(), pw.end() );
    req.m_iChannelingCode = 0;
    vreq.SetData( PI_GS_USER, nullptr, EGS_VERIFY_ACCOUNT_REQ, req );
    if( !SendEvent( fd, spi, vreq ) ) return false;

    KEvent vack;
    if( !RecvEvent( fd, spi, vack ) ) return false;
    if( vack.m_usEventID != EGS_VERIFY_ACCOUNT_ACK )
    {
        fprintf( stderr, "expected EGS_VERIFY_ACCOUNT_ACK(%d), got %u\n",
                 EGS_VERIFY_ACCOUNT_ACK, vack.m_usEventID );
        return false;
    }
    KSerializer ks;
    ks.BeginReading( &vack.m_kbuff );
    ks.Get( out );
    ks.EndReading();

    // A1: success is followed by ENX_USER_LOGIN_NOT (original
    // GSUserSession ELG_REGISTER_USER_ACK path) which unlocks the shipped
    // client's UDP port-check gate (X2StateServerSelect:1116).
    if( out.m_iOK == 0 )
    {
        KEvent enxEv;
        if( !RecvEvent( fd, spi, enxEv ) ) return false;
        if( enxEv.m_usEventID != ENX_USER_LOGIN_NOT )
        {
            fprintf( stderr, "expected ENX_USER_LOGIN_NOT(%d), got %u\n",
                     ENX_USER_LOGIN_NOT, enxEv.m_usEventID );
            return false;
        }
        KENX_USER_LOGIN_NOT enx;
        KSerializer eks;
        eks.BeginReading( &enxEv.m_kbuff );
        if( !eks.Get( enx ) )
        {
            fprintf( stderr, "ENX_USER_LOGIN_NOT parse failed\n" );
            return false;
        }
        eks.EndReading();
        fprintf( stderr, "[testclient] ENX ok: isGameBang=%d pcBangType=%d\n",
                 (int)enx.m_bIsGameBang, enx.m_kPcBangReward.m_iPcBangType );
    }
    return true;
}


// receive events until `want` arrives; validates each intermediate packet
// parses cleanly. Returns false on timeout/error.
static bool RecvUntil( int fd, SpiType spi, unsigned want,
                       KEvent* outEv = nullptr,
                       std::vector<unsigned>* seen = nullptr,
                       std::vector<KEvent>* seenAll = nullptr )
{
    for( int i = 0; i < 16; ++i )
    {
        KEvent ev;
        if( !RecvEvent( fd, spi, ev ) ) return false;
        if( seen ) seen->push_back( ev.m_usEventID );
        if( seenAll ) seenAll->push_back( ev );
        if( ev.m_usEventID == want )
        {
            if( outEv ) *outEv = ev;
            return true;
        }
        // drain-parsing: must deserialize without error
        KSerializer ks;
        ks.BeginReading( &ev.m_kbuff );
        ks.EndReading();
    }
    return false;
}

static bool SendSimple( int fd, SpiType spi, unsigned short eventID )
{
    KEvent ev;
    char dummy = 0;
    ev.SetData( PI_GS_USER, nullptr, eventID, dummy );
    return SendEvent( fd, spi, ev );
}

// ---------------------------------------------------------------------------
// sub-tests

static int g_fail = 0;
#define CHECK( cond, msg ) do { \
    if( cond ) printf( "  PASS: %s\n", msg ); \
    else { printf( "  FAIL: %s\n", msg ); ++g_fail; } \
} while( 0 )

static const char* g_host = "127.0.0.1";
static int         g_chPort = 9414;   // Phase 7 ChannelServer (ECH_*)
static int         g_port = 9410;
// wire truth from Config_HK_SERVICE.lua SetClientVersion_LUA (A1): the
// string the original x2.exe puts in KEGS_CONNECT_REQ.m_wstrVersion
static const std::string VERSION = "V4.0313.7";

static void Test_Connect_VersionOk()
{
    printf( "[P1] CONNECT correct version\n" );
    int fd = TcpConnect( g_host, g_port );
    if( fd < 0 ) { CHECK( false, "connect" ); return; }
    SpiType spi = 0;
    bool ok = DoHandshake( fd, spi );
    CHECK( ok, "handshake" );
    if( ok ) ok = DoHeartbeat( fd, spi );
    CHECK( ok, "heartbeat" );
    KEGS_CONNECT_ACK ack;
    ok = ok && DoConnect( fd, spi, VERSION, ack );
    CHECK( ok && ack.m_iOK == 0, "CONNECT iOK==0" );
    printf( "    (udpPort=%d channel=%d)\n", ack.m_UDPPort, ack.m_iChannelID );
    ::close( fd );
}

static void Test_Connect_VersionBad()
{
    printf( "[P1] CONNECT wrong version\n" );
    int fd = TcpConnect( g_host, g_port );
    if( fd < 0 ) { CHECK( false, "connect" ); return; }
    SpiType spi = 0;
    bool ok = DoHandshake( fd, spi );
    KEGS_CONNECT_ACK ack;
    ok = ok && DoConnect( fd, spi, "WRONG_VERSION", ack );
    CHECK( ok && ack.m_iOK == 3, "CONNECT rejected iOK==3 (ERR_CONNECT_00)" );
    ::close( fd );
}

static void Test_Verify_NewAccount()
{
    printf( "[P2] VERIFY auto-creates new account\n" );
    int fd = TcpConnect( g_host, g_port );
    if( fd < 0 ) { CHECK( false, "connect" ); return; }
    SpiType spi = 0;
    bool ok = DoHandshake( fd, spi );
    KEGS_CONNECT_ACK cc;
    ok = ok && DoConnect( fd, spi, VERSION, cc ) && cc.m_iOK == 0;
    CHECK( ok, "CONNECT first (S_INIT)" );

    KEGS_VERIFY_ACCOUNT_ACK ack;
    ok = ok && DoVerify( fd, spi, "phase2user", "s3cret!", ack );
    CHECK( ok && ack.m_iOK == 0, "VERIFY iOK==0" );
    CHECK( ack.m_kAccountInfo.m_wstrID == L"phase2user", "AccountInfo.m_wstrID" );
    CHECK( ack.m_kAccountInfo.m_nUserUID > 0, "AccountInfo.m_nUserUID > 0" );
    CHECK( !ack.m_kAccountInfo.m_wstrRegDate.empty(), "AccountInfo.m_wstrRegDate set" );
    CHECK( ack.m_kAccountInfo.m_iAuthLevel == 0, "AccountInfo.m_iAuthLevel == 0" );
    CHECK( ack.m_cHackingUserType == 0, "m_cHackingUserType == HUT_NORMAL" );
    CHECK( ack.m_uChannelCode == 0, "m_uChannelCode == 0 (Nexon default)" );
    printf( "    (uid=%lld reg='%ls')\n",
            (long long)ack.m_kAccountInfo.m_nUserUID,
            ack.m_kAccountInfo.m_wstrRegDate.c_str() );
    ::close( fd );
}

static void Test_Verify_WrongPassword()
{
    printf( "[P2] VERIFY wrong password\n" );
    int fd = TcpConnect( g_host, g_port );
    if( fd < 0 ) { CHECK( false, "connect" ); return; }
    SpiType spi = 0;
    bool ok = DoHandshake( fd, spi );
    KEGS_CONNECT_ACK cc;
    ok = ok && DoConnect( fd, spi, VERSION, cc ) && cc.m_iOK == 0;

    KEGS_VERIFY_ACCOUNT_ACK ack;
    ok = ok && DoVerify( fd, spi, "phase2user", "WRONG_PW", ack );
    CHECK( ok && ack.m_iOK == 12, "VERIFY iOK==12 (ERR_VERIFY_06 pw differs)" );
    // server must disconnect after a failed auth (ReserveDestroy)
    unsigned char b;
    struct timeval tv{ 2, 0 };
    ::setsockopt( fd, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof( tv ) );
    ssize_t n = ::recv( fd, &b, 1, 0 );
    CHECK( n == 0, "server closed connection after auth failure" );
    ::close( fd );
}

static void Test_Verify_InvalidMark()
{
    printf( "[P2] VERIFY invalid mark in ID (injection guard)\n" );
    int fd = TcpConnect( g_host, g_port );
    if( fd < 0 ) { CHECK( false, "connect" ); return; }
    SpiType spi = 0;
    bool ok = DoHandshake( fd, spi );
    KEGS_CONNECT_ACK cc;
    ok = ok && DoConnect( fd, spi, VERSION, cc ) && cc.m_iOK == 0;

    KEGS_VERIFY_ACCOUNT_ACK ack;
    ok = ok && DoVerify( fd, spi, "bad;id", "x", ack );
    CHECK( ok && ack.m_iOK == 175, "VERIFY iOK==175 (ERR_ODBC_00)" );
    // injection failure does NOT disconnect (GSUserSession.cpp:374 return)
    unsigned char b;
    struct timeval tv{ 1, 0 };
    ::setsockopt( fd, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof( tv ) );
    ssize_t n = ::recv( fd, &b, 1, 0 );
    CHECK( n < 0, "connection stays open after injection reject" );
    ::close( fd );
}

static void Test_Verify_DuplicateLogin()
{
    printf( "[P2] VERIFY duplicate login (same UID, same server)\n" );
    int fdA = TcpConnect( g_host, g_port );
    if( fdA < 0 ) { CHECK( false, "connect A" ); return; }
    SpiType spiA = 0;
    bool okA = DoHandshake( fdA, spiA );
    KEGS_CONNECT_ACK ccA;
    okA = okA && DoConnect( fdA, spiA, VERSION, ccA ) && ccA.m_iOK == 0;
    KEGS_VERIFY_ACCOUNT_ACK ackA;
    okA = okA && DoVerify( fdA, spiA, "phase2user", "s3cret!", ackA );
    CHECK( okA && ackA.m_iOK == 0, "session A logged in" );
    if( !okA ) { ::close( fdA ); return; }

    int fdB = TcpConnect( g_host, g_port );
    if( fdB < 0 ) { CHECK( false, "connect B" ); ::close( fdA ); return; }
    SpiType spiB = 0;
    bool okB = DoHandshake( fdB, spiB );
    KEGS_CONNECT_ACK ccB;
    okB = okB && DoConnect( fdB, spiB, VERSION, ccB ) && ccB.m_iOK == 0;
    KEGS_VERIFY_ACCOUNT_ACK ackB;
    okB = okB && DoVerify( fdB, spiB, "phase2user", "s3cret!", ackB );
    CHECK( okB && ackB.m_iOK == 6, "session B rejected iOK==6 (ERR_VERIFY_00)" );

    // server must have killed session A (ReserveDestroy on the old actor)
    unsigned char b;
    struct timeval tv{ 2, 0 };
    ::setsockopt( fdA, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof( tv ) );
    ssize_t n = ::recv( fdA, &b, 1, 0 );
    CHECK( n == 0, "session A closed by server" );

    ::close( fdA );
    ::close( fdB );
}


// ---------------------------------------------------------------------------
// Phase 3 tests

static void Test_StateGate_EarlySelectUnit()
{
    printf( "[P3] SELECT_UNIT in LOGINED state is rejected (no ACK)\n" );
    int fd = TcpConnect( g_host, g_port );
    if( fd < 0 ) { CHECK( false, "connect" ); return; }
    SpiType spi = 0;
    bool ok = DoHandshake( fd, spi );
    KEGS_CONNECT_ACK cc;
    ok = ok && DoConnect( fd, spi, VERSION, cc ) && cc.m_iOK == 0;
    KEGS_VERIFY_ACCOUNT_ACK vac;
    ok = ok && DoVerify( fd, spi, "phase2user", "s3cret!", vac ) && vac.m_iOK == 0;
    CHECK( ok, "logged in" );
    if( !ok ) { ::close( fd ); return; }

    KEGS_SELECT_UNIT_REQ req;
    req.m_iUnitUID = 1;
    KEvent ev;
    ev.SetData( PI_GS_USER, nullptr, EGS_SELECT_UNIT_REQ, req );
    ok = SendEvent( fd, spi, ev );
    CHECK( ok, "SELECT_UNIT sent (wrong state)" );
    KEvent r;
    bool got = RecvEvent( fd, spi, r );
    // source _VERIFY_STATE_REPEAT_FILTER answers ERR_WRONG_STATE_00 (531)
    // as an ACK on the request's own event id (support_FSM.h:826-838)
    CHECK( got && r.m_usEventID == EGS_SELECT_UNIT_ACK,
           "wrong-state SELECT_UNIT replies ACK" );
    if( got )
    {
        KSerializer ks;
        ks.BeginReading( &r.m_kbuff );
        KEGS_SELECT_UNIT_ACK sa;
        ks.Get( sa );
        ks.EndReading();
        CHECK( sa.m_iOK == 531, "wrong-state SELECT_UNIT iOK==531" );
    }
    ::close( fd );
}

static void Test_UdpXpt_Echo()
{
    printf( "[P3] UDP XPT port-check echo\n" );
    int fd = ::socket( AF_INET, SOCK_DGRAM, 0 );
    if( fd < 0 ) { CHECK( false, "udp socket" ); return; }
    struct timeval tv{ 2, 0 };
    ::setsockopt( fd, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof( tv ) );

    // build KXPTPortCheck REQ: int64 uid, uint32 internalIP, uint16 internalPort
    unsigned char pkt[1 + 8 + 4 + 2];
    pkt[0] = 17;   // XPT_PORT_CHECK_REQ event id (CKTDNUDP::SendData prepends it)
    uint64_t uid = 123456789;
    uint32_t ip = htonl( 0x7f000001 );               // 127.0.0.1 network order
    uint16_t port = htons( 50000 );
    memcpy( pkt + 1, &uid, 8 );
    memcpy( pkt + 9, &ip, 4 );
    memcpy( pkt + 13, &port, 2 );

    sockaddr_in sa;
    memset( &sa, 0, sizeof( sa ) );
    sa.sin_family = AF_INET;
    sa.sin_port = htons( 9411 );
    sa.sin_addr.s_addr = inet_addr( g_host );
    if( ::sendto( fd, pkt, sizeof( pkt ), 0, (sockaddr*)&sa, sizeof( sa ) ) < 0 )
    {
        CHECK( false, "sendto" );
        ::close( fd );
        return;
    }

    unsigned char resp[64];
    ssize_t n = ::recv( fd, resp, sizeof( resp ), 0 );
    // echo: [id][uint32 ip (as-is)][int32 port (host order)]
    CHECK( n == 1 + 4 + 4, "echo reply length == 9" );
    if( n == 9 )
    {
        CHECK( resp[0] == 18, "echo reply is XPT_PORT_CHECK_ACK" );
        uint32_t rip;
        int32_t rport;
        memcpy( &rip, resp + 1, 4 );
        memcpy( &rport, resp + 5, 4 );
        // server echoes inet_addr(server-addr) + our source port (host order)
        CHECK( rip == inet_addr( "127.0.0.1" ), "echo ip == server-addr" );
        CHECK( rport > 0 && rport < 65536, "echo port looks valid" );
        printf( "    (ip=%u.%u.%u.%u port=%d)\n",
                rip & 0xff, (rip >> 8) & 0xff, (rip >> 16) & 0xff,
                (rip >> 24) & 0xff, rport );
    }
    ::close( fd );
}

// The whole village-entry chain in one session, mirroring X2StateServerSelect
// through X2StateVillage::OnEnter.
static void Test_EntryChain_ToVillage()
{
    printf( "[P3] entry chain: SERVER_SELECT -> village\n" );
    int fd = TcpConnect( g_host, g_port );
    if( fd < 0 ) { CHECK( false, "connect" ); return; }
    SpiType spi = 0;
    bool ok = DoHandshake( fd, spi );
    KEGS_CONNECT_ACK cc;
    ok = ok && DoConnect( fd, spi, VERSION, cc ) && cc.m_iOK == 0;
    KEGS_VERIFY_ACCOUNT_ACK vac;
    ok = ok && DoVerify( fd, spi, "phase2user", "s3cret!", vac ) && vac.m_iOK == 0;
    CHECK( ok, "CONNECT + VERIFY" );
    if( !ok ) { ::close( fd ); return; }

    // --- UDP XPT port check comes first in the real client (async) ---
    Test_UdpXpt_Echo();

    // --- GET_SERVER_SET_DATA (BEFORE server-select: the original gate is
    // LOGINED|FIELD_MAP -- GSUserSession.cpp:2086 -- so the packet goes
    // out while still LOGINED, before StateTransition(I_TO_SERVER_SELECT)) ---
    KEvent ev;
    ok = SendSimple( fd, spi, EGS_GET_SERVER_SET_DATA_REQ );
    ok = ok && RecvEvent( fd, spi, ev ) && ev.m_usEventID == EGS_GET_SERVER_SET_DATA_ACK;
    if( ok )
    {
        KSerializer ks;
        ks.BeginReading( &ev.m_kbuff );
        KEGS_GET_SERVER_SET_DATA_ACK gack;
        ks.Get( gack );
        ks.EndReading();
        CHECK( gack.m_iOK == 0 && gack.m_ServerSetList.size() == 1 &&
               gack.m_ServerSetList[0].serverSetID == 1,
               "GET_SERVER_SET_DATA: 1 set (id=1)" );
    }
    else CHECK( false, "GET_SERVER_SET_DATA ACK" );

    // --- STATE_CHANGE_SERVER_SELECT ---
    ok = SendSimple( fd, spi, EGS_STATE_CHANGE_SERVER_SELECT_REQ );
    ok = ok && RecvEvent( fd, spi, ev ) &&
         ev.m_usEventID == EGS_STATE_CHANGE_SERVER_SELECT_ACK;
    CHECK( ok, "STATE_CHANGE_SERVER_SELECT ACK" );

    // --- CURRENT_TIME ---
    ok = SendSimple( fd, spi, EGS_CURRENT_TIME_REQ );
    ok = ok && RecvEvent( fd, spi, ev ) && ev.m_usEventID == EGS_CURRENT_TIME_ACK;
    if( ok )
    {
        KSerializer ks;
        ks.BeginReading( &ev.m_kbuff );
        KEGS_CURRENT_TIME_ACK ack;
        ks.Get( ack );
        ks.EndReading();
        CHECK( !ack.m_wstrCurrentTime.empty() && ack.m_tCurrentTime > 0,
               "CURRENT_TIME populated" );
        printf( "    (time='%ls')\n", ack.m_wstrCurrentTime.c_str() );
    }
    else CHECK( false, "CURRENT_TIME ACK" );

    // --- SELECT_SERVER_SET ---
    {
        KEGS_SELECT_UNIT_REQ dummy;  // placeholder to keep includes honest
        (void)dummy;
    }
    {
        KEGS_SELECT_SERVER_SET_REQ req;
        req.m_ServerSetID = 1;
        KEvent q;
        q.SetData( PI_GS_USER, nullptr, EGS_SELECT_SERVER_SET_REQ, req );
        ok = SendEvent( fd, spi, q );
    }
    ok = ok && RecvEvent( fd, spi, ev ) && ev.m_usEventID == EGS_SELECT_SERVER_SET_ACK;
    if( ok )
    {
        KSerializer ks;
        ks.BeginReading( &ev.m_kbuff );
        KEGS_SELECT_SERVER_SET_ACK ack;
        ks.Get( ack );
        ks.EndReading();
        CHECK( ack.m_iOK == 0 && !ack.m_wstrIP.empty() && ack.m_usPort == 9410,
               "SELECT_SERVER_SET -> ip + masterPort" );
        printf( "    (ip='%ls' port=%u)\n",
                ack.m_wstrIP.c_str(), ack.m_usPort );
    }
    else CHECK( false, "SELECT_SERVER_SET ACK" );

    // --- MY_UNIT list ---
    int64_t unitUid = 0;
    ok = SendSimple( fd, spi, EGS_MY_UNIT_AND_INVENTORY_INFO_LIST_REQ );
    ok = ok && RecvEvent( fd, spi, ev ) &&
         ev.m_usEventID == EGS_MY_UNIT_AND_INVENTORY_INFO_LIST_ACK;
    if( ok )
    {
        KSerializer ks;
        ks.BeginReading( &ev.m_kbuff );
        KEGS_MY_UNIT_AND_INVENTORY_INFO_LIST_ACK ack;
        ks.Get( ack );
        ks.EndReading();
        CHECK( ack.m_iOK == 0, "MY_UNIT list iOK==0" );
        printf( "    (slot=%d units=%zu)\n",
                ack.m_nUnitSlot, ack.m_vecUnitInfo.size() );
        if( !ack.m_vecUnitInfo.empty() )
            unitUid = ack.m_vecUnitInfo[0].m_nUnitUID;
    }
    else CHECK( false, "MY_UNIT ACK" );

    // --- CREATE_UNIT when the account has no unit yet ---
    if( unitUid == 0 )
    {
        KEGS_CREATE_UNIT_REQ creq;
        creq.m_wstrNickName = L"Villager1";
        creq.m_iClass = 2;   // Elsword
        KEvent q;
        q.SetData( PI_GS_USER, nullptr, EGS_CREATE_UNIT_REQ, creq );
        ok = SendEvent( fd, spi, q );
        ok = ok && RecvEvent( fd, spi, ev ) && ev.m_usEventID == EGS_CREATE_UNIT_ACK;
        if( ok )
        {
            KSerializer ks;
            ks.BeginReading( &ev.m_kbuff );
            KEGS_CREATE_UNIT_ACK ack;
            ks.Get( ack );
            ks.EndReading();
            CHECK( ack.m_iOK == 0 && ack.m_kUnitInfo.m_nUnitUID > 0,
                   "CREATE_UNIT ok" );
            unitUid = ack.m_kUnitInfo.m_nUnitUID;
            printf( "    (new uid=%lld class=%d nick='%ls')\n",
                    (long long)unitUid, ack.m_kUnitInfo.m_cUnitClass,
                    ack.m_kUnitInfo.m_wstrNickName.c_str() );

            // duplicate nick must be rejected
            KEvent dup;
            dup.SetData( PI_GS_USER, nullptr, EGS_CREATE_UNIT_REQ, creq );
            SendEvent( fd, spi, dup );
            if( RecvEvent( fd, spi, ev ) &&
                ev.m_usEventID == EGS_CREATE_UNIT_ACK )
            {
                KSerializer ks2;
                ks2.BeginReading( &ev.m_kbuff );
                KEGS_CREATE_UNIT_ACK dack;
                ks2.Get( dack );
                ks2.EndReading();
                CHECK( dack.m_iOK == 26, "duplicate nick -> iOK==26" );
            }
        }
        else CHECK( false, "CREATE_UNIT ACK" );
    }

    // --- SELECT_UNIT: NOT_1..NOT_5 then ACK ---
    if( unitUid > 0 )
    {
        KEGS_SELECT_UNIT_REQ sreq;
        sreq.m_iUnitUID = unitUid;
        KEvent q;
        q.SetData( PI_GS_USER, nullptr, EGS_SELECT_UNIT_REQ, sreq );
        ok = SendEvent( fd, spi, q );
        std::vector<unsigned> seen;
        std::vector<KEvent> seenAll;
        ok = ok && RecvUntil( fd, spi, EGS_SELECT_UNIT_ACK, &ev, &seen, &seenAll );
        CHECK( ok, "SELECT_UNIT ACK after NOTs" );
        if( ok )
        {
            int nots = 0;
            for( unsigned id : seen )
                if( id >= EGS_SELECT_UNIT_1_NOT && id <= EGS_SELECT_UNIT_5_NOT )
                    ++nots;
            CHECK( nots == 5, "all 5 SELECT_UNIT_NOTs delivered" );
            KSerializer ks;
            ks.BeginReading( &ev.m_kbuff );
            KEGS_SELECT_UNIT_ACK ack;
            ks.Get( ack );
            ks.EndReading();
            CHECK( ack.m_iOK == 0, "SELECT_UNIT iOK==0" );

            // Phase 8: NOT_1 carries the seeded skill page + spirit,
            // NOT_2 the seeded quest 13 (gup_create_unit parity).
            for( const KEvent& nev : seenAll )
            {
                if( nev.m_usEventID == EGS_SELECT_UNIT_1_NOT )
                {
                    KSerializer nks;
                    nks.BeginReading( &nev.m_kbuff );
                    KEGS_SELECT_UNIT_1_NOT n1;
                    CHECK( nks.Get( n1 ), "NOT_1 parses" );
                    nks.EndReading();
                    CHECK( n1.m_vecUserSkillPageData.size() == 1,
                           "NOT_1 one skill page" );
                    if( !n1.m_vecUserSkillPageData.empty() )
                    {
                        const auto& pg = n1.m_vecUserSkillPageData[0];
                        CHECK( pg.m_vecUserSkillData.size() >= 1,
                               "NOT_1 acquired skill seeded" );
                        bool gotEquipped = false;
                        for( int i = 0; i < 4; ++i )
                            if( pg.m_aEquippedSkill[i].m_iSkillID != 0 )
                                gotEquipped = true;
                        CHECK( gotEquipped, "NOT_1 equipped slot01 set" );
                        CHECK( pg.m_usSkillPoint >= 0, "NOT_1 remaining SP" );
                    }
                    CHECK( n1.m_kUnitInfo.m_iSpirit > 0,
                           "NOT_1 UnitInfo spirit seeded" );
                    CHECK( n1.m_kUnitInfo.m_iSpiritMax == 4800,
                           "NOT_1 UnitInfo spirit max = MAX_SPIRIT" );
                }
                else if( nev.m_usEventID == EGS_SELECT_UNIT_2_NOT )
                {
                    KSerializer nks;
                    nks.BeginReading( &nev.m_kbuff );
                    KEGS_SELECT_UNIT_2_NOT n2;
                    CHECK( nks.Get( n2 ), "NOT_2 parses" );
                    nks.EndReading();
                    bool quest13 = false;
                    for( const auto& qinst : n2.m_vecQuest )
                    {
                        if( qinst.m_iID != 13 ) continue;
                        quest13 = true;
                        CHECK( qinst.m_vecSubQuestInstance.size() == 5,
                               "quest 13 has 5 sub quests" );
                        if( qinst.m_vecSubQuestInstance.size() == 5 )
                            CHECK( qinst.m_vecSubQuestInstance[0].m_ucClearData == 1,
                                   "quest 13 ClearData0 = 1" );
                    }
                    CHECK( quest13, "NOT_2 quest 13 seeded" );
                }
            }
        }
    }
    else CHECK( false, "no unit uid for SELECT_UNIT" );

    // --- STATE_CHANGE_FIELD ---
    {
        KEGS_STATE_CHANGE_FIELD_REQ req;
        req.m_iMapID = 1;      // village map (server-side accepts >0)
        req.m_bUseWarpItem = false;
        KEvent q;
        q.SetData( PI_GS_USER, nullptr, EGS_STATE_CHANGE_FIELD_REQ, req );
        ok = SendEvent( fd, spi, q );
    }
    ok = ok && RecvEvent( fd, spi, ev ) && ev.m_usEventID == EGS_STATE_CHANGE_FIELD_ACK;
    if( ok )
    {
        KSerializer ks;
        ks.BeginReading( &ev.m_kbuff );
        KEGS_STATE_CHANGE_FIELD_ACK ack;
        ks.Get( ack );
        ks.EndReading();
        CHECK( ack.m_iOK == 0, "STATE_CHANGE_FIELD iOK==0" );
    }
    else CHECK( false, "STATE_CHANGE_FIELD ACK" );

    // --- FIELD_LOADING_COMPLETE -> village (S_FIELD_MAP) ---
    {
        KEGS_FIELD_LOADING_COMPLETE_REQ req;
        memset( &req, 0, sizeof( req ) );
        KEvent q;
        q.SetData( PI_GS_USER, nullptr, EGS_FIELD_LOADING_COMPLETE_REQ, req );
        ok = SendEvent( fd, spi, q );
    }
    ok = ok && RecvEvent( fd, spi, ev ) &&
         ev.m_usEventID == EGS_FIELD_LOADING_COMPLETE_ACK;
    if( ok )
    {
        KSerializer ks;
        ks.BeginReading( &ev.m_kbuff );
        KEGS_FIELD_LOADING_COMPLETE_ACK ack;
        ks.Get( ack );
        ks.EndReading();
        CHECK( ack.m_iOK == 0, "FIELD_LOADING_COMPLETE iOK==0 (village)" );
    }
    else CHECK( false, "FIELD_LOADING_COMPLETE ACK" );

    // --- GET_SKILL in-field (Phase 8: learn-commit semantics; original
    // GSUserGameCommon.cpp:4339 gate S_FIELD_MAP/S_ROOM, empty change list
    // -> ERR_SKILL_09 = 190, non-empty -> templet-gated learn (unsupported
    // in the rewrite -> ERR_SKILL_17 = 197)) ---
    {
        KEGS_GET_SKILL_REQ greq{};
        greq.m_iActiveSkillPageNumber = 1;
        KEvent gq;
        gq.SetData( PI_GS_USER, nullptr, EGS_GET_SKILL_REQ, greq );
        ok = SendEvent( fd, spi, gq );
        ok = ok && RecvEvent( fd, spi, ev ) &&
             ev.m_usEventID == EGS_GET_SKILL_ACK;
        if( ok )
        {
            KSerializer ks;
            ks.BeginReading( &ev.m_kbuff );
            KEGS_GET_SKILL_ACK gack;
            ks.Get( gack );
            ks.EndReading();
            CHECK( gack.m_iOK == 190,
                   "GET_SKILL empty change list -> ERR_SKILL_09 (190)" );
        }
        else CHECK( false, "GET_SKILL ACK (empty list)" );

        KGetSkillInfo change{};
        change.m_iSkillID = 10000;
        change.m_iBeforeSkillLevel = 1;
        change.m_iSkillLevel = 2;
        change.m_iSpendSkillCSPoint = 0;
        greq.m_mapSkillList[10000] = change;
        gq.SetData( PI_GS_USER, nullptr, EGS_GET_SKILL_REQ, greq );
        ok = SendEvent( fd, spi, gq );
        ok = ok && RecvEvent( fd, spi, ev ) &&
             ev.m_usEventID == EGS_GET_SKILL_ACK;
        if( ok )
        {
            KSerializer ks;
            ks.BeginReading( &ev.m_kbuff );
            KEGS_GET_SKILL_ACK gack;
            ks.Get( gack );
            ks.EndReading();
            CHECK( gack.m_iOK == 197,
                   "GET_SKILL non-empty -> ERR_SKILL_17 (197, no templet)" );
        }
        else CHECK( false, "GET_SKILL ACK (non-empty list)" );
    }

    // --- GET_MY_INVENTORY in-field (original gate: S_FIELD_MAP only) ---
    // Phase 9: a non-empty inventory precedes the ACK with per-category
    // SELECT_UNIT_INVENTORY_INFO_NOTs (Inventory.cpp:382) -- drain to the
    // ACK like the original client does.
    ok = SendSimple( fd, spi, EGS_GET_MY_INVENTORY_REQ );
    {
        std::vector<unsigned> seen;
        std::vector<KEvent> seenAll;
        ok = ok && RecvUntil( fd, spi, EGS_GET_MY_INVENTORY_ACK, &ev,
                              &seen, &seenAll );
        if( ok )
        {
            KSerializer ks;
            ks.BeginReading( &ev.m_kbuff );
            KEGS_GET_MY_INVENTORY_ACK ack;
            ks.Get( ack );
            ks.EndReading();
            CHECK( ack.m_iOK == 0 && !ack.m_bIsRecommend &&
                   !ack.m_bSharingBank,
                   "GET_MY_INVENTORY iOK==0 in-field" );
            // every inventory NOT must carry a non-empty slot map
            bool notsOk = true;
            for( const auto& e : seenAll )
            {
                if( e.m_usEventID != EGS_SELECT_UNIT_INVENTORY_INFO_NOT )
                    continue;
                KSerializer nks;
                nks.BeginReading( &e.m_kbuff );
                KEGS_SELECT_UNIT_INVENTORY_INFO_NOT n;
                nks.Get( n );
                nks.EndReading();
                if( n.m_mapItem.empty() ) notsOk = false;
            }
            CHECK( notsOk, "GET_MY_INVENTORY NOTs carry items" );
        }
        else CHECK( false, "GET_MY_INVENTORY ACK in-field" );
    }

    ::close( fd );
}


// ---------------------------------------------------------------------------
// Phase 4: one full solo dungeon run against the in-process room FSM
// (El Forest Gate Normal 30040: sub0 -> sub1 -> stage1 -> game end).
// P5_SqlExec is defined further down (with the P5 helpers) but the P9
// fixture wipe inside Test_P4 needs it earlier.
static bool P5_SqlExec( const char* sql );

static void Test_P4_DungeonRun()
{
    printf( "[P4] dungeon run: tutorial room -> solo clear -> back to WAIT\n" );
    int fd = TcpConnect( g_host, g_port );
    if( fd < 0 ) { CHECK( false, "connect" ); return; }
    SpiType spi = 0;
    bool ok = DoHandshake( fd, spi );
    KEGS_CONNECT_ACK cc;
    ok = ok && DoConnect( fd, spi, VERSION, cc ) && cc.m_iOK == 0;
    KEGS_VERIFY_ACCOUNT_ACK vac;
    ok = ok && DoVerify( fd, spi, "phase2user", "s3cret!", vac ) && vac.m_iOK == 0;
    CHECK( ok, "CONNECT + VERIFY" );
    if( !ok ) { ::close( fd ); return; }

    // Phase 21 (D11-6): park the unit just below the lv2 threshold
    // (march_exptable: lv2 = 600) BEFORE SELECT caches the level, so the
    // run's kill/result EXP crosses it and the settlement must fire
    // EGS_CHAR_LEVEL_UP_NOT. Later phases re-seed exp themselves.
    P5_SqlExec( "UPDATE units SET exp=590 WHERE nick='Villager1';" );

    KEvent ev;

    // --- preamble: same entry chain as the P3 village test ---
    ok = SendSimple( fd, spi, EGS_STATE_CHANGE_SERVER_SELECT_REQ );
    ok = ok && RecvEvent( fd, spi, ev ) &&
         ev.m_usEventID == EGS_STATE_CHANGE_SERVER_SELECT_ACK;
    CHECK( ok, "STATE_CHANGE_SERVER_SELECT ACK" );

    {
        KEGS_SELECT_SERVER_SET_REQ sreq;
        sreq.m_ServerSetID = 1;
        KEvent q;
        q.SetData( PI_GS_USER, nullptr, EGS_SELECT_SERVER_SET_REQ, sreq );
        ok = SendEvent( fd, spi, q );
    }
    ok = ok && RecvEvent( fd, spi, ev ) &&
         ev.m_usEventID == EGS_SELECT_SERVER_SET_ACK;

    int64_t unitUid = 0;
    ok = SendSimple( fd, spi, EGS_MY_UNIT_AND_INVENTORY_INFO_LIST_REQ );
    ok = ok && RecvEvent( fd, spi, ev ) &&
         ev.m_usEventID == EGS_MY_UNIT_AND_INVENTORY_INFO_LIST_ACK;
    if( ok )
    {
        KSerializer ks;
        ks.BeginReading( &ev.m_kbuff );
        KEGS_MY_UNIT_AND_INVENTORY_INFO_LIST_ACK ack;
        ks.Get( ack );
        ks.EndReading();
        if( !ack.m_vecUnitInfo.empty() )
            unitUid = ack.m_vecUnitInfo[0].m_nUnitUID;
    }
    if( unitUid == 0 )
    {
        KEGS_CREATE_UNIT_REQ creq;
        creq.m_wstrNickName = L"Villager1";
        creq.m_iClass = 2;
        KEvent q;
        q.SetData( PI_GS_USER, nullptr, EGS_CREATE_UNIT_REQ, creq );
        ok = SendEvent( fd, spi, q );
        ok = ok && RecvEvent( fd, spi, ev ) &&
             ev.m_usEventID == EGS_CREATE_UNIT_ACK;
        if( ok )
        {
            KSerializer ks;
            ks.BeginReading( &ev.m_kbuff );
            KEGS_CREATE_UNIT_ACK ack;
            ks.Get( ack );
            ks.EndReading();
            unitUid = ack.m_kUnitInfo.m_nUnitUID;
        }
    }
    CHECK( unitUid > 0, "unit uid" );
    if( unitUid == 0 ) { ::close( fd ); return; }

    {
        KEGS_SELECT_UNIT_REQ sreq;
        sreq.m_iUnitUID = unitUid;
        KEvent q;
        q.SetData( PI_GS_USER, nullptr, EGS_SELECT_UNIT_REQ, sreq );
        ok = SendEvent( fd, spi, q );
        ok = ok && RecvUntil( fd, spi, EGS_SELECT_UNIT_ACK );
        CHECK( ok, "SELECT_UNIT ACK" );
    }

    {
        KEGS_STATE_CHANGE_FIELD_REQ req;
        req.m_iMapID = 1;
        req.m_bUseWarpItem = false;
        KEvent q;
        q.SetData( PI_GS_USER, nullptr, EGS_STATE_CHANGE_FIELD_REQ, req );
        ok = SendEvent( fd, spi, q );
        ok = ok && RecvEvent( fd, spi, ev ) &&
             ev.m_usEventID == EGS_STATE_CHANGE_FIELD_ACK;
        CHECK( ok, "STATE_CHANGE_FIELD ACK" );

        KEGS_FIELD_LOADING_COMPLETE_REQ lreq;
        memset( &lreq, 0, sizeof( lreq ) );
        KEvent q2;
        q2.SetData( PI_GS_USER, nullptr, EGS_FIELD_LOADING_COMPLETE_REQ, lreq );
        ok = SendEvent( fd, spi, q2 );
        ok = ok && RecvEvent( fd, spi, ev ) &&
             ev.m_usEventID == EGS_FIELD_LOADING_COMPLETE_ACK;
        CHECK( ok, "FIELD_LOADING_COMPLETE ACK" );
    }

    // --- CREATE_TUTORIAL_ROOM (30040, solo) ---
    {
        KEGS_CREATE_TUTORIAL_ROOM_REQ req{};
        req.m_RoomInfo.m_RoomType = 1;         // RT_DUNGEON (source switch)
        req.m_RoomInfo.m_iDungeonID = 30040;
        req.m_RoomInfo.m_DifficultyLevel = 0;
        KEvent q;
        q.SetData( PI_GS_USER, nullptr, EGS_CREATE_TUTORIAL_ROOM_REQ, req );
        ok = SendEvent( fd, spi, q );
        ok = ok && RecvEvent( fd, spi, ev ) &&
             ev.m_usEventID == EGS_CREATE_TUTORIAL_ROOM_ACK;
        if( ok )
        {
            KSerializer ks;
            ks.BeginReading( &ev.m_kbuff );
            KEGS_CREATE_TUTORIAL_ROOM_ACK ack;
            ks.Get( ack );
            ks.EndReading();
            CHECK( ack.m_iOK == 0 && ack.m_vecSlot.size() == 1 &&
                   ack.m_RoomInfo.m_RoomUID != 0,
                   "CREATE_TUTORIAL iOK==0, 1 slot, room uid" );
            printf( "    (room=%lld dungeon=%d state=%d)\n",
                    (long long)ack.m_RoomInfo.m_RoomUID,
                    ack.m_RoomInfo.m_iDungeonID,
                    (int)ack.m_RoomInfo.m_RoomState );
        }
        else CHECK( false, "CREATE_TUTORIAL ACK" );
    }

    // --- rank push (MUST-reply; carries a struct payload) ---
    {
        KEGS_MY_USER_UNIT_INFO_TO_SERVER_REQ req{};
        KEvent q;
        q.SetData( PI_GS_USER, nullptr,
                   EGS_MY_USER_UNIT_INFO_TO_SERVER_REQ, req );
        ok = SendEvent( fd, spi, q );
        ok = ok && RecvEvent( fd, spi, ev ) &&
             ev.m_usEventID == EGS_MY_USER_UNIT_INFO_TO_SERVER_ACK;
        CHECK( ok, "MY_USER_UNIT_INFO ACK" );
    }

    // --- difficulty (typedef int payload, room UI, WAIT state) ---
    {
        int diff = 0;
        KEvent q;
        q.SetData( PI_GS_USER, nullptr, EGS_CHANGE_DUNGEON_DIFFICULTY_REQ, diff );
        ok = SendEvent( fd, spi, q );
        ok = ok && RecvEvent( fd, spi, ev ) &&
             ev.m_usEventID == EGS_CHANGE_DUNGEON_DIFFICULTY_ACK;
        CHECK( ok, "CHANGE_DIFFICULTY ACK" );
        // followed by the broadcast NOT to the room
        ok = RecvEvent( fd, spi, ev ) &&
             ev.m_usEventID == EGS_CHANGE_DUNGEON_DIFFICULTY_NOT;
        CHECK( ok, "CHANGE_DIFFICULTY NOT" );
    }

    // --- READY ---
    {
        KEGS_CHANGE_READY_REQ req;
        req.m_bReady = true;
        KEvent q;
        q.SetData( PI_GS_USER, nullptr, EGS_CHANGE_READY_REQ, req );
        ok = SendEvent( fd, spi, q );
        ok = ok && RecvEvent( fd, spi, ev ) &&
             ev.m_usEventID == EGS_CHANGE_READY_ACK;
        CHECK( ok, "CHANGE_READY ACK" );
        ok = RecvEvent( fd, spi, ev ) &&
             ev.m_usEventID == EGS_CHANGE_READY_NOT;
        CHECK( ok, "CHANGE_READY NOT" );
    }

    // --- GAME_START (host + ready) ---
    {
        KEGS_STATE_CHANGE_GAME_START_REQ req{};
        req.m_sWorldID = 63;
        req.m_iDungeonID = 30040;
        KEvent q;
        q.SetData( PI_GS_USER, nullptr, EGS_STATE_CHANGE_GAME_START_REQ, req );
        ok = SendEvent( fd, spi, q );
        ok = ok && RecvEvent( fd, spi, ev ) &&
             ev.m_usEventID == EGS_STATE_CHANGE_GAME_START_ACK;
        CHECK( ok, "GAME_START ACK" );
        ok = RecvEvent( fd, spi, ev ) &&
             ev.m_usEventID == EGS_STATE_CHANGE_GAME_START_NOT;
        if( ok )
        {
            KSerializer ks;
            ks.BeginReading( &ev.m_kbuff );
            KEGS_STATE_CHANGE_GAME_START_NOT notPkt;
            ks.Get( notPkt );
            ks.EndReading();
            CHECK( notPkt.m_iGameType == 2 && notPkt.m_vecSlot.size() == 1,
                   "GAME_START_NOT: GT_DUNGEON + 1 slot" );
        }
        else CHECK( false, "GAME_START NOT" );
    }

    // --- GAME_LOADING 100% -> ALL_UNIT_OK + PLAY_START ---
    {
        KEGS_GAME_LOADING_REQ req;
        req.m_iLoadingProgress = 100;
        req.m_iUnitLevel = 1;
        KEvent q;
        q.SetData( PI_GS_USER, nullptr, EGS_GAME_LOADING_REQ, req );
        ok = SendEvent( fd, spi, q );
        ok = ok && RecvEvent( fd, spi, ev ) &&
             ev.m_usEventID == EGS_GAME_LOADING_ACK;
        CHECK( ok, "GAME_LOADING ACK" );
        // GAME_LOADING_NOT (150) + ALL_UNIT_OK_NOT (151) precede PLAY_START
        ok = RecvUntil( fd, spi, EGS_PLAY_START_NOT, &ev );
        CHECK( ok, "PLAY_START_NOT after loading" );
        if( ok )
        {
            KSerializer ks;
            ks.BeginReading( &ev.m_kbuff );
            KEGS_PLAY_START_NOT notPkt;
            ks.Get( notPkt );
            ks.EndReading();
            CHECK( notPkt.m_iDungeonID == 30040, "PLAY_START dungeon=30040" );
            printf( "    (playStart dungeon=%d state=%d slots=%zu)\n",
                    notPkt.m_iDungeonID, (int)notPkt.m_RoomState,
                    notPkt.m_vecSlot.size() );
        }
    }

    // --- placeholder damage ride (PLAY_INFO_NOT, no reply) ---
    {
        KEGS_DUNGEON_PLAY_INFO_TO_SERVER_NOT notPkt{};
        KEvent q;
        q.SetData( PI_GS_USER, nullptr,
                   EGS_DUNGEON_PLAY_INFO_TO_SERVER_NOT, notPkt );
        SendEvent( fd, spi, q );     // server must stay silent
    }

    // --- NPC create/die + user die + get item (MUST-reply coverage) ---
    int64_t npcUid = 0;
    {
        KEGS_NPC_UNIT_CREATE_REQ req{};
        KNPCUnitReq one{};
        one.m_NPCID = 40001;
        one.m_Level = 1;
        one.m_bActive = true;
        req.m_vecNPCUnitReq.push_back( one );
        KEvent q;
        q.SetData( PI_GS_USER, nullptr, EGS_NPC_UNIT_CREATE_REQ, req );
        ok = SendEvent( fd, spi, q );
        ok = ok && RecvEvent( fd, spi, ev ) &&
             ev.m_usEventID == EGS_NPC_UNIT_CREATE_ACK;
        CHECK( ok, "NPC_CREATE ACK" );
        ok = RecvEvent( fd, spi, ev ) &&
             ev.m_usEventID == EGS_NPC_UNIT_CREATE_NOT;
        if( ok )
        {
            KSerializer ks;
            ks.BeginReading( &ev.m_kbuff );
            KEGS_NPC_UNIT_CREATE_NOT notPkt;
            ks.Get( notPkt );
            ks.EndReading();
            CHECK( notPkt.m_vecNPCUnitAck.size() == 1 &&
                   notPkt.m_vecNPCUnitAck[0].m_kNPCUnitReq.m_UID > 0,
                   "NPC_CREATE NOT assigns uid" );
            if( !notPkt.m_vecNPCUnitAck.empty() )
                npcUid = notPkt.m_vecNPCUnitAck[0].m_kNPCUnitReq.m_UID;
        }
        else CHECK( false, "NPC_CREATE NOT" );
    }
    {
        KEGS_NPC_UNIT_DIE_REQ req{};
        req.m_nDieNPCUID = (int)npcUid;
        KEvent q;
        q.SetData( PI_GS_USER, nullptr, EGS_NPC_UNIT_DIE_REQ, req );
        ok = SendEvent( fd, spi, q );
        ok = ok && RecvEvent( fd, spi, ev ) &&
             ev.m_usEventID == EGS_NPC_UNIT_DIE_ACK;
        CHECK( ok, "NPC_DIE ACK" );
        ok = RecvEvent( fd, spi, ev ) &&
             ev.m_usEventID == EGS_NPC_UNIT_DIE_NOT;
        CHECK( ok, "NPC_DIE NOT" );
    }
    {
        // miss path: uid0 never exists -> ERR_ITEM_00 (94), DungeonRoom:7972
        KEGS_GET_ITEM_REQ req{};
        KEvent q;
        q.SetData( PI_GS_USER, nullptr, EGS_GET_ITEM_REQ, req );
        ok = SendEvent( fd, spi, q );
        ok = ok && RecvEvent( fd, spi, ev ) &&
             ev.m_usEventID == EGS_GET_ITEM_ACK;
        CHECK( ok, "GET_ITEM ACK" );
        if( ok )
        {
            KSerializer ks;
            ks.BeginReading( &ev.m_kbuff );
            KPacketOK ack;
            ks.Get( ack );
            ks.EndReading();
            CHECK( ack.m_iOK == 94, "GET_ITEM miss -> ERR_ITEM_00 (94)" );
        }
    }

    // --- Phase 9: drop roll + pickup chain (DungeonRoom.cpp:6560-6881,
    // :7937). npc21 has a real TW DropTable row (DungeonID=0 fallback):
    // ED=16 EDProperty=100 (always rolls) + groups 6002/6004/6008 whose
    // weights sum to 100 -> every kill drops 2-3 ED coins then exactly one
    // group item (70000-family: PT_QUANTITY / IT_OUTLAY -> never stored).
    std::vector<std::pair<int64_t, int>> coinPicks;
    int64_t lastItemUid = 0;
    int lastItemId = 0;
    int64_t earnedED = 0;
    int edBase = 0;   // unit ED snapshot from the off-sale buy ack
    {
        for( int k = 0; k < 5; ++k )
        {
            // CREATE npc21 lv1 active
            int64_t uid = 0;
            {
                KEGS_NPC_UNIT_CREATE_REQ creq{};
                KNPCUnitReq one{};
                one.m_NPCID = 21;
                one.m_Level = 1;
                one.m_bActive = true;
                creq.m_vecNPCUnitReq.push_back( one );
                KEvent q;
                q.SetData( PI_GS_USER, nullptr,
                           EGS_NPC_UNIT_CREATE_REQ, creq );
                ok = SendEvent( fd, spi, q );
                ok = ok && RecvEvent( fd, spi, ev ) &&
                     ev.m_usEventID == EGS_NPC_UNIT_CREATE_ACK;
                CHECK( ok, "P9 NPC_CREATE ACK" );
                ok = RecvEvent( fd, spi, ev ) &&
                     ev.m_usEventID == EGS_NPC_UNIT_CREATE_NOT;
                CHECK( ok, "P9 NPC_CREATE NOT" );
                if( ok )
                {
                    KSerializer ks;
                    ks.BeginReading( &ev.m_kbuff );
                    KEGS_NPC_UNIT_CREATE_NOT np;
                    ks.Get( np );
                    ks.EndReading();
                    CHECK( np.m_vecNPCUnitAck.size() == 1 &&
                           np.m_vecNPCUnitAck[0].m_kNPCUnitReq.m_UID > 0,
                           "P9 NPC_CREATE uid assigned" );
                    if( !np.m_vecNPCUnitAck.empty() )
                        uid = np.m_vecNPCUnitAck[0].m_kNPCUnitReq.m_UID;
                }
            }
            // DIE -> ACK -> DIE_NOT -> DROP_ITEM_NOT (server order)
            {
                KEGS_NPC_UNIT_DIE_REQ dreq{};
                dreq.m_nDieNPCUID = (int)uid;
                KEvent q;
                q.SetData( PI_GS_USER, nullptr, EGS_NPC_UNIT_DIE_REQ,
                           dreq );
                ok = SendEvent( fd, spi, q );
                ok = ok && RecvEvent( fd, spi, ev ) &&
                     ev.m_usEventID == EGS_NPC_UNIT_DIE_ACK;
                CHECK( ok, "P9 NPC_DIE ACK" );
                ok = RecvEvent( fd, spi, ev ) &&
                     ev.m_usEventID == EGS_NPC_UNIT_DIE_NOT;
                CHECK( ok, "P9 NPC_DIE NOT" );
                ok = RecvEvent( fd, spi, ev ) &&
                     ev.m_usEventID == EGS_DROP_ITEM_NOT;
                CHECK( ok, "P9 DROP_ITEM_NOT after die" );
                if( ok )
                {
                    KSerializer ks;
                    ks.BeginReading( &ev.m_kbuff );
                    KEGS_DROP_ITEM_NOT dp;
                    ks.Get( dp );
                    ks.EndReading();
                    CHECK( !dp.m_DropItemDataList.empty(),
                           "P9 drop list non-empty" );
                    if( !dp.m_DropItemDataList.empty() )
                    {
                        // ED coins first (CreateItemProcess order), the
                        // group item last.
                        const KDropItemData& c0 =
                            dp.m_DropItemDataList.front();
                        CHECK( c0.m_iItemID == 127000 ||
                               c0.m_iItemID == 127010 ||
                               c0.m_iItemID == 127020,
                               "P9 first drop is an ED coin" );
                        CHECK( c0.m_iDropItemUID > 0 && c0.m_fSpeed >= 1.0f,
                               "P9 coin uid/speed from CreateItemProcess" );
                        for( const auto& d : dp.m_DropItemDataList )
                            if( d.m_iItemID == 127000 ||
                                d.m_iItemID == 127010 ||
                                d.m_iItemID == 127020 )
                                coinPicks.push_back(
                                    { d.m_iDropItemUID, d.m_iItemID } );
                        const KDropItemData& last =
                            dp.m_DropItemDataList.back();
                        CHECK( last.m_iItemID != 127000 &&
                               last.m_iItemID != 127010 &&
                               last.m_iItemID != 127020,
                               "P9 group item is not an ED coin" );
                        lastItemUid = last.m_iDropItemUID;
                        lastItemId = last.m_iItemID;
                    }
                }
            }
        }
        CHECK( coinPicks.size() >= 10, "P9 five kills -> >=10 ED coins" );

        // wrong item id: real uid + bogus item -> ERR_ITEM_05 (98)
        {
            KEGS_GET_ITEM_REQ req{};
            req.m_iDropItemUID = (int)coinPicks.front().first;
            req.m_kItemInfo.m_iItemID = 1;
            KEvent q;
            q.SetData( PI_GS_USER, nullptr, EGS_GET_ITEM_REQ, req );
            ok = SendEvent( fd, spi, q );
            ok = ok && RecvEvent( fd, spi, ev ) &&
                 ev.m_usEventID == EGS_GET_ITEM_ACK;
            CHECK( ok, "P9 mismatch GET_ITEM ACK" );
            if( ok )
            {
                KSerializer ks;
                ks.BeginReading( &ev.m_kbuff );
                KPacketOK ack;
                ks.Get( ack );
                ks.EndReading();
                CHECK( ack.m_iOK == 98, "P9 wrong itemID -> ERR_ITEM_05" );
            }
        }

        // pick every ED coin: ACK0 -> GET_ITEM_NOT with mapGetED sum
        for( const auto& c : coinPicks )
        {
            KEGS_GET_ITEM_REQ req{};
            req.m_iDropItemUID = (int)c.first;
            req.m_kItemInfo.m_iItemID = c.second;
            KEvent q;
            q.SetData( PI_GS_USER, nullptr, EGS_GET_ITEM_REQ, req );
            ok = SendEvent( fd, spi, q );
            ok = ok && RecvEvent( fd, spi, ev ) &&
                 ev.m_usEventID == EGS_GET_ITEM_ACK;
            CHECK( ok, "P9 coin GET_ITEM ACK" );
            if( ok )
            {
                KSerializer ks;
                ks.BeginReading( &ev.m_kbuff );
                KPacketOK ack;
                ks.Get( ack );
                ks.EndReading();
                CHECK( ack.m_iOK == 0, "P9 coin pickup iOK==0" );
            }
            ok = RecvEvent( fd, spi, ev ) &&
                 ev.m_usEventID == EGS_GET_ITEM_NOT;
            CHECK( ok, "P9 coin GET_ITEM_NOT" );
            if( ok )
            {
                KSerializer ks;
                ks.BeginReading( &ev.m_kbuff );
                KEGS_GET_ITEM_NOT np;
                ks.Get( np );
                ks.EndReading();
                auto it = np.m_mapGetED.begin();
                CHECK( it != np.m_mapGetED.end() &&
                       it->second.SumED() > 0,
                       "P9 coin GET_ITEM_NOT carries ED" );
                if( it != np.m_mapGetED.end() )
                    earnedED += it->second.SumED();
            }
        }

        // double pick -> ERR_ITEM_01 (95)
        {
            KEGS_GET_ITEM_REQ req{};
            req.m_iDropItemUID = (int)coinPicks.front().first;
            req.m_kItemInfo.m_iItemID = coinPicks.front().second;
            KEvent q;
            q.SetData( PI_GS_USER, nullptr, EGS_GET_ITEM_REQ, req );
            ok = SendEvent( fd, spi, q );
            ok = ok && RecvEvent( fd, spi, ev ) &&
                 ev.m_usEventID == EGS_GET_ITEM_ACK;
            CHECK( ok, "P9 re-pick GET_ITEM ACK" );
            if( ok )
            {
                KSerializer ks;
                ks.BeginReading( &ev.m_kbuff );
                KPacketOK ack;
                ks.Get( ack );
                ks.EndReading();
                CHECK( ack.m_iOK == 95, "P9 re-pick -> ERR_ITEM_01" );
            }
        }

        // group item (IT_OUTLAY): ACK0 + GET_ITEM_NOT without mapGetED,
        // no REALTIME_NOT (outlay never enters the inventory)
        if( lastItemUid > 0 )
        {
            KEGS_GET_ITEM_REQ req{};
            req.m_iDropItemUID = (int)lastItemUid;
            req.m_kItemInfo.m_iItemID = lastItemId;
            KEvent q;
            q.SetData( PI_GS_USER, nullptr, EGS_GET_ITEM_REQ, req );
            ok = SendEvent( fd, spi, q );
            ok = ok && RecvEvent( fd, spi, ev ) &&
                 ev.m_usEventID == EGS_GET_ITEM_ACK;
            CHECK( ok, "P9 outlay GET_ITEM ACK" );
            if( ok )
            {
                KSerializer ks;
                ks.BeginReading( &ev.m_kbuff );
                KPacketOK ack;
                ks.Get( ack );
                ks.EndReading();
                CHECK( ack.m_iOK == 0, "P9 outlay pickup iOK==0" );
            }
            ok = RecvEvent( fd, spi, ev ) &&
                 ev.m_usEventID == EGS_GET_ITEM_NOT;
            CHECK( ok, "P9 outlay GET_ITEM_NOT" );
            if( ok )
            {
                KSerializer ks;
                ks.BeginReading( &ev.m_kbuff );
                KEGS_GET_ITEM_NOT np;
                ks.Get( np );
                ks.EndReading();
                CHECK( np.m_mapGetED.empty(),
                       "P9 outlay GET_ITEM_NOT has no ED" );
            }
        }
        CHECK( earnedED >= 120, "P9 five kills earned >=120 ED" );
    }
    // USER_DIE AFTER the Phase 9 block: a dead room member is skipped by
    // the original per-member drop loop (IsDie -> continue), so the pickup
    // assertions above must run while alive.
    {
        KEGS_USER_UNIT_DIE_REQ req{};
        req.m_ucDieReason = 0;
        KEvent q;
        q.SetData( PI_GS_USER, nullptr, EGS_USER_UNIT_DIE_REQ, req );
        ok = SendEvent( fd, spi, q );
        ok = ok && RecvEvent( fd, spi, ev ) &&
             ev.m_usEventID == EGS_USER_UNIT_DIE_ACK;
        CHECK( ok, "USER_DIE ACK" );
        ok = RecvEvent( fd, spi, ev ) &&
             ev.m_usEventID == EGS_USER_UNIT_DIE_NOT;
        CHECK( ok, "USER_DIE NOT" );
    }

    // --- stage 0 load ---
    {
        KEGS_DUNGEON_STAGE_LOAD_REQ req{};
        req.m_iStageID = 0;
        KEvent q;
        q.SetData( PI_GS_USER, nullptr, EGS_DUNGEON_STAGE_LOAD_REQ, req );
        ok = SendEvent( fd, spi, q );
        ok = ok && RecvEvent( fd, spi, ev ) &&
             ev.m_usEventID == EGS_DUNGEON_STAGE_LOAD_ACK;
        CHECK( ok, "STAGE_LOAD ACK" );
        ok = RecvEvent( fd, spi, ev ) &&
             ev.m_usEventID == EGS_DUNGEON_STAGE_LOAD_NOT;
        CHECK( ok, "STAGE_LOAD NOT" );
        if( ok )
        {
            // Phase 4c: the NOT now carries the dungeon script's NPC_GROUP
            // list (deviation #1 closed) -- stage0/sub0 has 7 entries.
            KSerializer ks;
            ks.BeginReading( &ev.m_kbuff );
            KEGS_DUNGEON_STAGE_LOAD_NOT notPkt;
            ks.Get( notPkt );
            ks.EndReading();
            size_t n = 0;
            for( auto& kv : notPkt.m_mapNPCData )
                n += kv.second.m_NPCList.size();
            printf( "  stage0 npc entries: %zu\n", n );
            CHECK( notPkt.m_iStageID == 0 && n >= 5,
                   "STAGE_LOAD NPC list from dungeon script" );
            // D9b (Phase 19): no active GET_ITEM_DROP event -> original
            // sends REE_DROP_EVENT_PROB_DEFAULT (1) and pc-bang false.
            CHECK( notPkt.m_fItemDropEventProbRate == 1.0f &&
                   notPkt.m_bWithPlayPcBangEvent == false,
                   "STAGE_LOAD drop-event rate 1 / no pc-bang" );
        }
        else CHECK( false, "STAGE_LOAD NOT payload" );

        KEGS_DUNGEON_STAGE_LOAD_COMPLETE_REQ creq{};
        KEvent q2;
        q2.SetData( PI_GS_USER, nullptr,
                    EGS_DUNGEON_STAGE_LOAD_COMPLETE_REQ, creq );
        ok = SendEvent( fd, spi, q2 );
        ok = ok && RecvEvent( fd, spi, ev ) &&
             ev.m_usEventID == EGS_DUNGEON_STAGE_LOAD_COMPLETE_ACK;
        CHECK( ok, "STAGE_LOAD_COMPLETE ACK" );
        // LOAD_COMPLETE_NOT (188) then STAGE_START_NOT (189)
        ok = RecvUntil( fd, spi, EGS_DUNGEON_STAGE_START_NOT );
        CHECK( ok, "STAGE_START_NOT" );
    }

    // --- sub stage 0: open -> load complete -> start -> clear ---
    auto subOpenLoadStart = [&]( char sub ) -> bool {
        KEGS_DUNGEON_SUB_STAGE_OPEN_REQ oreq{};
        oreq.m_iSubStageID = sub;
        KEvent q;
        q.SetData( PI_GS_USER, nullptr, EGS_DUNGEON_SUB_STAGE_OPEN_REQ, oreq );
        if( !SendEvent( fd, spi, q ) ) return false;
        if( !RecvEvent( fd, spi, ev ) ||
            ev.m_usEventID != EGS_DUNGEON_SUB_STAGE_OPEN_ACK ) return false;
        if( !RecvEvent( fd, spi, ev ) ||
            ev.m_usEventID != EGS_DUNGEON_SUB_STAGE_OPEN_NOT ) return false;

        KEGS_DUNGEON_SUB_STAGE_LOAD_COMPLETE_REQ lreq{};
        lreq.m_iSubStageID = sub;
        KEvent q2;
        q2.SetData( PI_GS_USER, nullptr,
                    EGS_DUNGEON_SUB_STAGE_LOAD_COMPLETE_REQ, lreq );
        if( !SendEvent( fd, spi, q2 ) ) return false;
        if( !RecvEvent( fd, spi, ev ) ||
            ev.m_usEventID != EGS_DUNGEON_SUB_STAGE_LOAD_COMPLETE_ACK )
            return false;
        if( !RecvEvent( fd, spi, ev ) ||
            ev.m_usEventID != EGS_DUNGEON_SUB_STAGE_START_NOT ) return false;
        {
            KSerializer ks;
            ks.BeginReading( &ev.m_kbuff );
            KEGS_DUNGEON_SUB_STAGE_START_NOT notPkt;
            ks.Get( notPkt );
            ks.EndReading();
            if( notPkt.m_iSubStageID != sub ) return false;
        }
        return true;
    };
    auto subClear = [&]( int& clearType, int& stage, int& sub ) -> bool {
        KEGS_DUNGEON_SUB_STAGE_CLEAR_REQ req{};
        req.m_iClearConditionIndex = 0;
        KEvent q;
        q.SetData( PI_GS_USER, nullptr, EGS_DUNGEON_SUB_STAGE_CLEAR_REQ, req );
        if( !SendEvent( fd, spi, q ) ) return false;
        if( !RecvEvent( fd, spi, ev ) ||
            ev.m_usEventID != EGS_DUNGEON_SUB_STAGE_CLEAR_ACK ) return false;
        KSerializer ks;
        ks.BeginReading( &ev.m_kbuff );
        KEGS_DUNGEON_SUB_STAGE_CLEAR_ACK ack;
        ks.Get( ack );
        ks.EndReading();
        clearType = ack.m_iClearType;
        stage = ack.m_iStageIndex;
        sub = ack.m_iSubStageIndex;
        return ack.m_iOK == 0;
    };

    int ct = -1, nx = -1, ns = -1;
    ok = subOpenLoadStart( 0 );
    CHECK( ok, "sub0 open/load/start" );
    ok = subClear( ct, nx, ns );
    CHECK( ok && ct == 0 && nx == 0 && ns == 1,
           "sub0 clear -> CT_SUB next=(0,1)" );
    printf( "    (clearType=%d next stage=%d sub=%d)\n", ct, nx, ns );

    // --- sub stage 1 (same stage) ---
    ok = subOpenLoadStart( 1 );
    CHECK( ok, "sub1 open/load/start" );
    ok = subClear( ct, nx, ns );
    CHECK( ok && ct == 1 && nx == 1 && ns == 0,
           "sub1 clear -> CT_STAGE next=(1,0)" );
    printf( "    (clearType=%d next stage=%d sub=%d)\n", ct, nx, ns );

    // --- stage 1 load ---
    std::vector<int> stageNpcs;      // Phase 4c: uid list for KILLALLNPC
    {
        KEGS_DUNGEON_STAGE_LOAD_REQ req{};
        req.m_iStageID = 1;
        KEvent q;
        q.SetData( PI_GS_USER, nullptr, EGS_DUNGEON_STAGE_LOAD_REQ, req );
        ok = SendEvent( fd, spi, q );
        ok = ok && RecvEvent( fd, spi, ev ) &&
             ev.m_usEventID == EGS_DUNGEON_STAGE_LOAD_ACK;
        CHECK( ok, "stage1 STAGE_LOAD ACK" );
        ok = RecvEvent( fd, spi, ev ) &&
             ev.m_usEventID == EGS_DUNGEON_STAGE_LOAD_NOT;
        CHECK( ok, "stage1 STAGE_LOAD NOT" );
        if( ok )
        {
            KSerializer ks;
            ks.BeginReading( &ev.m_kbuff );
            KEGS_DUNGEON_STAGE_LOAD_NOT notPkt;
            ks.Get( notPkt );
            ks.EndReading();
            for( auto& kv : notPkt.m_mapNPCData )
                for( auto& n : kv.second.m_NPCList )
                    stageNpcs.push_back( n.m_UID );
            printf( "  stage1 npc uids: %zu\n", stageNpcs.size() );
            CHECK( !stageNpcs.empty(),
                   "STAGE_LOAD stage1 carries NPC list" );
        }

        KEGS_DUNGEON_STAGE_LOAD_COMPLETE_REQ creq{};
        KEvent q2;
        q2.SetData( PI_GS_USER, nullptr,
                    EGS_DUNGEON_STAGE_LOAD_COMPLETE_REQ, creq );
        ok = SendEvent( fd, spi, q2 );
        ok = ok && RecvEvent( fd, spi, ev ) &&
             ev.m_usEventID == EGS_DUNGEON_STAGE_LOAD_COMPLETE_ACK;
        CHECK( ok, "stage1 STAGE_LOAD_COMPLETE ACK" );
        ok = RecvUntil( fd, spi, EGS_DUNGEON_STAGE_START_NOT );
        CHECK( ok, "stage1 STAGE_START_NOT" );
    }

    // --- stage1 sub0 -> CT_GAME ---
    ok = subOpenLoadStart( 0 );
    CHECK( ok, "stage1 sub0 open/load/start" );
    ok = subClear( ct, nx, ns );
    CHECK( ok && ct == 3, "stage1 sub0 clear -> CT_GAME" );
    printf( "    (clearType=%d next stage=%d sub=%d)\n", ct, nx, ns );

    // --- Phase 4c: kill-all check (real validation) + end game ---
    // (a) NEGATIVE: stage1 NPCs alive -> bResult == false, NO NOT.
    ok = SendSimple( fd, spi, EGS_DUNGEON_KILLALLNPC_CHECK_REQ );
    ok = ok && RecvEvent( fd, spi, ev ) &&
         ev.m_usEventID == EGS_DUNGEON_KILLALLNPC_CHECK_ACK;
    if( ok )
    {
        KSerializer ks;
        ks.BeginReading( &ev.m_kbuff );
        KEGS_DUNGEON_KILLALLNPC_CHECK_ACK ack;
        ks.Get( ack );
        ks.EndReading();
        CHECK( !ack.m_bResult, "KILLALLNPC false while NPCs alive" );
    }
    else CHECK( false, "KILLALLNPC negative ACK" );

    // (b) kill every NPC the script put in stage1 (count-agnostic)
    for( size_t i = 0; i < stageNpcs.size(); ++i )
    {
        KEGS_NPC_UNIT_DIE_REQ die{};
        die.m_nDieNPCUID = stageNpcs[i];
        KEvent q;
        q.SetData( PI_GS_USER, nullptr, EGS_NPC_UNIT_DIE_REQ, die );
        ok = SendEvent( fd, spi, q );
        ok = ok && RecvEvent( fd, spi, ev ) &&
             ev.m_usEventID == EGS_NPC_UNIT_DIE_ACK;
        ok = ok && RecvEvent( fd, spi, ev ) &&
             ev.m_usEventID == EGS_NPC_UNIT_DIE_NOT;
        if( !ok ) break;
    }
    CHECK( ok, "stage1 NPC list killed (ACK+NOT each)" );

    // (c) POSITIVE: all dead -> bResult == true + id-only NOT broadcast.
    ok = SendSimple( fd, spi, EGS_DUNGEON_KILLALLNPC_CHECK_REQ );
    ok = ok && RecvEvent( fd, spi, ev ) &&
         ev.m_usEventID == EGS_DUNGEON_KILLALLNPC_CHECK_ACK;
    if( ok )
    {
        KSerializer ks;
        ks.BeginReading( &ev.m_kbuff );
        KEGS_DUNGEON_KILLALLNPC_CHECK_ACK ack;
        ks.Get( ack );
        ks.EndReading();
        CHECK( ack.m_bResult, "KILLALLNPC bResult==true" );
    }
    else CHECK( false, "KILLALLNPC ACK" );
    ok = RecvEvent( fd, spi, ev ) &&
         ev.m_usEventID == EGS_DUNGEON_KILLALLNPC_CHECK_NOT;
    CHECK( ok, "KILLALLNPC_CHECK_NOT broadcast" );

    {
        KEGS_END_GAME_REQ req{};
        req.m_iWinTeam = 0;
        KEvent q;
        q.SetData( PI_GS_USER, nullptr, EGS_END_GAME_REQ, req );
        ok = SendEvent( fd, spi, q );
        ok = ok && RecvEvent( fd, spi, ev ) &&
             ev.m_usEventID == EGS_END_GAME_ACK;
        CHECK( ok, "END_GAME ACK" );
        ok = RecvEvent( fd, spi, ev ) && ev.m_usEventID == EGS_END_GAME_NOT;
        CHECK( ok, "END_GAME NOT" );

        // Phase 4b: the original client pushes its play report from
        // Handler_EGS_END_GAME_NOT (X2StateDungeonGame.cpp:2607); the
        // server answers RESULT_DATA only after every member reported.
        {
            KEGS_MY_USER_UNIT_INFO_TO_SERVER_REQ req{};
            req.m_kMyPlayResult.m_TotalScore = 100;
            req.m_kMyPlayResult.m_ComboScore = 50;
            req.m_kMyPlayResult.m_TechScore = 200;
            KEvent q;
            q.SetData( PI_GS_USER, nullptr,
                       EGS_MY_USER_UNIT_INFO_TO_SERVER_REQ, req );
            ok = SendEvent( fd, spi, q );
            ok = ok && RecvEvent( fd, spi, ev ) &&
                 ev.m_usEventID == EGS_MY_USER_UNIT_INFO_TO_SERVER_ACK;
            CHECK( ok, "MY_USER_UNIT_INFO ACK (post END_GAME)" );
        }
        ok = RecvEvent( fd, spi, ev ) &&
             ev.m_usEventID == EGS_END_GAME_DUNGEON_RESULT_DATA_NOT;
        if( ok )
        {
            KSerializer ks;
            ks.BeginReading( &ev.m_kbuff );
            KEGS_END_GAME_DUNGEON_RESULT_DATA_NOT notPkt;
            ks.Get( notPkt );
            ks.EndReading();
            CHECK( notPkt.m_iDungeonID == 30040 &&
                   notPkt.m_vecDungeonUnitInfo.size() == 1,
                   "RESULT_DATA dungeon=30040, 1 unit" );
            // Phase 4b: settlement data is real now
            if( notPkt.m_vecDungeonUnitInfo.size() == 1 )
            {
                const KDungeonUnitResultInfo& u =
                    notPkt.m_vecDungeonUnitInfo[0];
                CHECK( u.m_nKillNPCNum >= 1, "RESULT kill count >= 1" );
                CHECK( u.m_nComboScore == 50 &&
                       u.m_nTotalScore == 100,
                       "RESULT scores echo the play report" );
            }
        }
        else CHECK( false, "RESULT_DATA NOT" );

        // Phase 23: CheckCharLevelUp's refresh chain precedes the result
        // tail (GSUserFunction:8363 gameEnd=false -> :8388 CHAR_LEVEL_UP
        // -> GSUserDungeon:1446 gameEnd=true), so a level rise arrives as
        // UPDATE(gameEnd=false) -> CHAR_LEVEL_UP -> UPDATE(gameEnd=true).
        ok = RecvEvent( fd, spi, ev ) &&
             ev.m_usEventID == EGS_UPDATE_UNIT_INFO_NOT;
        if( ok )
        {
            KSerializer ks;
            ks.BeginReading( &ev.m_kbuff );
            KEGS_UPDATE_UNIT_INFO_NOT up;
            ks.Get( up );
            ks.EndReading();
            CHECK( !up.m_bGameEnd &&
                   up.m_kUnitInfo.m_nUnitUID == unitUid &&
                   up.m_kUnitInfo.m_ucLevel >= 2,
                   "level-up UPDATE_UNIT_INFO (gameEnd=false, lv>=2)" );
        }
        else CHECK( false, "level-up UPDATE_UNIT_INFO NOT" );

        // Phase 21 (D11-6): the level rise through the result fires
        // EGS_CHAR_LEVEL_UP_NOT between the two unit updates
        // (CheckCharLevelUp -> room broadcast; payload = the leveler's
        // uid/level + base stat + dungeon game stat).
        ok = RecvEvent( fd, spi, ev ) &&
             ev.m_usEventID == EGS_CHAR_LEVEL_UP_NOT;
        if( ok )
        {
            KSerializer ks;
            ks.BeginReading( &ev.m_kbuff );
            KEGS_CHAR_LEVEL_UP_NOT lv;
            ks.Get( lv );
            ks.EndReading();
            CHECK( lv.m_iUnitUID == unitUid && lv.m_ucLevel >= 2 &&
                   lv.m_kBaseStat.m_iBaseHP > 0 &&
                   lv.m_kGameStat.m_iBaseHP >= lv.m_kBaseStat.m_iBaseHP,
                   "CHAR_LEVEL_UP_NOT uid/level/base+game stat" );
        }
        else CHECK( false, "CHAR_LEVEL_UP_NOT after result" );

        // Phase 23: the result's own update (GSUserDungeon:1446) closes
        // the chain (DungeonRoom.cpp:1767 then BroadCastUpdateUnitInfo).
        ok = RecvEvent( fd, spi, ev ) &&
             ev.m_usEventID == EGS_UPDATE_UNIT_INFO_NOT;
        if( ok )
        {
            KSerializer ks;
            ks.BeginReading( &ev.m_kbuff );
            KEGS_UPDATE_UNIT_INFO_NOT up;
            ks.Get( up );
            ks.EndReading();
            CHECK( up.m_bGameEnd && up.m_kUnitInfo.m_nUnitUID > 0,
                   "UPDATE_UNIT_INFO (gameEnd, unit uid)" );
        }
        else CHECK( false, "UPDATE_UNIT_INFO NOT" );
    }

    // --- result state + success -> room WAIT ---
    {
        KEGS_STATE_CHANGE_RESULT_REQ req{};
        KEvent q;
        q.SetData( PI_GS_USER, nullptr, EGS_STATE_CHANGE_RESULT_REQ, req );
        ok = SendEvent( fd, spi, q );
        ok = ok && RecvEvent( fd, spi, ev ) &&
             ev.m_usEventID == EGS_STATE_CHANGE_RESULT_ACK;
        CHECK( ok, "STATE_CHANGE_RESULT ACK" );
        ok = RecvEvent( fd, spi, ev ) &&
             ev.m_usEventID == EGS_STATE_CHANGE_RESULT_NOT;
        if( ok )
        {
            KSerializer ks;
            ks.BeginReading( &ev.m_kbuff );
            KEGS_STATE_CHANGE_RESULT_NOT notPkt;
            ks.Get( notPkt );
            ks.EndReading();
            CHECK( notPkt.m_cRoomState == 7, "RESULT_NOT room state=RESULT" );
        }
        else CHECK( false, "RESULT NOT" );
    }
    {
        KEGS_RESULT_SUCCESS_REQ req{};
        KEvent q;
        q.SetData( PI_GS_USER, nullptr, EGS_RESULT_SUCCESS_REQ, req );
        ok = SendEvent( fd, spi, q );
        ok = ok && RecvEvent( fd, spi, ev ) &&
             ev.m_usEventID == EGS_RESULT_SUCCESS_ACK;
        CHECK( ok, "RESULT_SUCCESS ACK (room back to WAIT)" );
    }

    // --- leave + re-create proves the room was destroyed ---
    {
        KEGS_LEAVE_ROOM_REQ req{};
        KEvent q;
        q.SetData( PI_GS_USER, nullptr, EGS_LEAVE_ROOM_REQ, req );
        ok = SendEvent( fd, spi, q );
        ok = ok && RecvEvent( fd, spi, ev ) &&
             ev.m_usEventID == EGS_LEAVE_ROOM_ACK;
        CHECK( ok, "LEAVE_ROOM ACK" );
    }
    // back to the field: CREATE_TUTORIAL gate is SERVER_SELECT|FIELD_MAP
    // (the original client also returns to the lobby/field first)
    {
        KEGS_STATE_CHANGE_FIELD_REQ req;
        req.m_iMapID = 1;
        req.m_bUseWarpItem = false;
        KEvent q;
        q.SetData( PI_GS_USER, nullptr, EGS_STATE_CHANGE_FIELD_REQ, req );
        ok = SendEvent( fd, spi, q );
        ok = ok && RecvEvent( fd, spi, ev ) &&
             ev.m_usEventID == EGS_STATE_CHANGE_FIELD_ACK;
        CHECK( ok, "post-LEAVE STATE_CHANGE_FIELD ACK" );

        KEGS_FIELD_LOADING_COMPLETE_REQ lreq;
        memset( &lreq, 0, sizeof( lreq ) );
        KEvent q2;
        q2.SetData( PI_GS_USER, nullptr,
                    EGS_FIELD_LOADING_COMPLETE_REQ, lreq );
        ok = SendEvent( fd, spi, q2 );
        ok = ok && RecvEvent( fd, spi, ev ) &&
             ev.m_usEventID == EGS_FIELD_LOADING_COMPLETE_ACK;
        CHECK( ok, "post-LEAVE FIELD_LOADING_COMPLETE ACK" );
    }
    // --- Phase 9: NPC shop buy + inventory fill (GSUserInventory.cpp:91
    // PrepareBuy; GET_MY_INVENTORY -> per-category NOTs) --------------
    {
        // not-on-sale item: honey90090 has a templet but is not in
        // SALE_ITEM/ITEM_LIST -> ERR_BUY_ED_ITEM_06 (895), no ED spent
        {
            KEGS_BUY_ED_ITEM_REQ req{};
            req.m_bDebug = false;
            req.m_sPeriod = 0;
            req.m_mapItem[90090] = 1;
            KEvent q;
            q.SetData( PI_GS_USER, nullptr, EGS_BUY_ED_ITEM_REQ, req );
            ok = SendEvent( fd, spi, q );
            ok = ok && RecvEvent( fd, spi, ev ) &&
                 ev.m_usEventID == EGS_BUY_ED_ITEM_ACK;
            CHECK( ok, "P9 buy off-sale ACK" );
            if( ok )
            {
                KSerializer ks;
                ks.BeginReading( &ev.m_kbuff );
                KEGS_BUY_ED_ITEM_ACK ack;
                ks.Get( ack );
                ks.EndReading();
                CHECK( ack.m_iOK == 895,
                       "P9 off-sale -> ERR_BUY_ED_ITEM_06 (895)" );
                // baseline: unit ED as of the failed buy (DB persists
                // across runs, so read it here instead of assuming 0)
                edBase = ack.m_iED;
                CHECK( edBase > 0, "P9 unit holds picked ED" );
            }
        }
        // real shop item77000: price100, PT_QUANTITY qty100, IT_QICK_SLOT
        // -> ST_QUICK_SLOT(6). ED baseline = the off-sale ack above.
        {
            // Villager1 persists across runs (the previous run's P16
            // leaves stacks behind) -- clear them so count=1 starts fresh
            P5_SqlExec( "DELETE FROM unit_items WHERE item_id = 77000"
                        " AND unit_uid = (SELECT unit_uid FROM units"
                        " WHERE nick='Villager1');" );
            KEGS_BUY_ED_ITEM_REQ req{};
            req.m_bDebug = false;
            req.m_sPeriod = 0;
            req.m_mapItem[77000] = 1;
            KEvent q;
            q.SetData( PI_GS_USER, nullptr, EGS_BUY_ED_ITEM_REQ, req );
            ok = SendEvent( fd, spi, q );
            ok = ok && RecvEvent( fd, spi, ev ) &&
                 ev.m_usEventID == EGS_BUY_ED_ITEM_ACK;
            CHECK( ok, "P9 buy77000 ACK" );
            if( ok )
            {
                KSerializer ks;
                ks.BeginReading( &ev.m_kbuff );
                KEGS_BUY_ED_ITEM_ACK ack;
                ks.Get( ack );
                ks.EndReading();
                CHECK( ack.m_iOK == 0, "P9 buy77000 iOK==0" );
                CHECK( ack.m_iED == edBase - 100,
                       "P9 buy deducts price*qty" );
                CHECK( ack.m_vecInventorySlotInfo.size() == 1,
                       "P9 buy returns one inserted slot" );
                if( !ack.m_vecInventorySlotInfo.empty() )
                {
                    const KInventoryItemInfo& s =
                        ack.m_vecInventorySlotInfo[0];
                    CHECK( s.m_kItemInfo.m_iItemID == 77000 &&
                           s.m_kItemInfo.m_iQuantity == 1 &&
                           s.m_cSlotCategory == 6 &&
                           s.m_iItemUID > 0,
                           "P9 bought slot fields (qty1, cat6)" );
                }
            }
        }
        // inventory now lists the bought stack in ST_QUICK_SLOT (6)
        {
            ok = SendSimple( fd, spi, EGS_GET_MY_INVENTORY_REQ );
            std::vector<unsigned> seen;
            std::vector<KEvent> seenAll;
            ok = ok && RecvUntil( fd, spi, EGS_GET_MY_INVENTORY_ACK, &ev,
                                  &seen, &seenAll );
            CHECK( ok, "P9 GET_MY_INVENTORY ACK after buy" );
            bool found = false;
            for( const auto& e : seenAll )
            {
                if( e.m_usEventID != EGS_SELECT_UNIT_INVENTORY_INFO_NOT )
                    continue;
                KSerializer ks;
                ks.BeginReading( &e.m_kbuff );
                KEGS_SELECT_UNIT_INVENTORY_INFO_NOT n;
                ks.Get( n );
                ks.EndReading();
                if( n.m_iSlotCategory != 6 ) continue;
                for( const auto& kv : n.m_mapItem )
                    if( kv.second.m_kItemInfo.m_iItemID == 77000 &&
                        kv.second.m_kItemInfo.m_iQuantity == 1 )
                        found = true;
            }
            CHECK( found,
                   "P9 GET_MY_INVENTORY lists77000 qty1 in cat6" );
        }
    }
    {
        KEGS_CREATE_TUTORIAL_ROOM_REQ req{};
        req.m_RoomInfo.m_RoomType = 1;         // RT_DUNGEON (source switch)
        req.m_RoomInfo.m_iDungeonID = 30040;
        KEvent q;
        q.SetData( PI_GS_USER, nullptr, EGS_CREATE_TUTORIAL_ROOM_REQ, req );
        ok = SendEvent( fd, spi, q );
        ok = ok && RecvEvent( fd, spi, ev ) &&
             ev.m_usEventID == EGS_CREATE_TUTORIAL_ROOM_ACK;
        if( ok )
        {
            KSerializer ks;
            ks.BeginReading( &ev.m_kbuff );
            KEGS_CREATE_TUTORIAL_ROOM_ACK ack;
            ks.Get( ack );
            ks.EndReading();
            CHECK( ack.m_iOK == 0, "re-create after run iOK==0" );
        }
        else CHECK( false, "re-create ACK" );

        KEGS_LEAVE_ROOM_REQ lreq{};
        KEvent q2;
        q2.SetData( PI_GS_USER, nullptr, EGS_LEAVE_ROOM_REQ, lreq );
        SendEvent( fd, spi, q2 );
        RecvEvent( fd, spi, ev );
    }

    ::close( fd );
}

// ===========================================================================
// Phase 5: party / trade / pvp-list -- two sessions per sub-test.
// ===========================================================================

static bool P5_SqlExec( const char* sql )
{
    sqlite3* db = nullptr;
    if( sqlite3_open( "elsword.db", &db ) != SQLITE_OK )
        return false;
    char* err = nullptr;
    int rc = sqlite3_exec( db, sql, nullptr, nullptr, &err );
    if( err )
    {
        printf( "  sqlite: %s\n", err );
        sqlite3_free( err );
    }
    sqlite3_close( db );
    return rc == SQLITE_OK;
}

static long long P5_SqlED( const char* nick )
{
    sqlite3* db = nullptr;
    if( sqlite3_open( "elsword.db", &db ) != SQLITE_OK )
        return -1;
    long long ed = -1;
    sqlite3_stmt* st = nullptr;
    if( sqlite3_prepare_v2( db, "SELECT ed FROM units WHERE nick=?", -1,
                            &st, nullptr ) == SQLITE_OK )
    {
        sqlite3_bind_text( st, 1, nick, -1, SQLITE_TRANSIENT );
        if( sqlite3_step( st ) == SQLITE_ROW )
            ed = sqlite3_column_int64( st, 0 );
        sqlite3_finalize( st );
    }
    sqlite3_close( db );
    return ed;
}

// Phase 21 (D16-3): scalar COUNT probe -- one prepared statement, first
// column of the first row (open/prepare/step/close like P5_SqlED).
static long long P5_SqlCount( const char* sql )
{
    sqlite3* db = nullptr;
    if( sqlite3_open( "elsword.db", &db ) != SQLITE_OK )
        return -1;
    long long n = -1;
    sqlite3_stmt* st = nullptr;
    if( sqlite3_prepare_v2( db, sql, -1, &st, nullptr ) == SQLITE_OK )
    {
        if( sqlite3_step( st ) == SQLITE_ROW )
            n = sqlite3_column_int64( st, 0 );
        sqlite3_finalize( st );
    }
    sqlite3_close( db );
    return n;
}

// Full village-entry preamble (connect -> FIELD_MAP).  Returns fd, or -1.
static int P5_EnterField( const char* account, const char* pw, const char* nick,
                          SpiType& spi, int64_t& uid )
{
    uid = 0;
    int fd = TcpConnect( g_host, g_port );
    if( fd < 0 )
        return -1;
    spi = 0;
    bool ok = DoHandshake( fd, spi );
    KEGS_CONNECT_ACK cc;
    ok = ok && DoConnect( fd, spi, VERSION, cc ) && cc.m_iOK == 0;
    KEGS_VERIFY_ACCOUNT_ACK vac;
    ok = ok && DoVerify( fd, spi, account, pw, vac ) && vac.m_iOK == 0;
    if( !ok )
    {
        ::close( fd );
        return -1;
    }

    KEvent ev;
    ok = SendSimple( fd, spi, EGS_STATE_CHANGE_SERVER_SELECT_REQ ) &&
         RecvUntil( fd, spi, EGS_STATE_CHANGE_SERVER_SELECT_ACK );
    {
        KEGS_SELECT_SERVER_SET_REQ sreq;
        sreq.m_ServerSetID = 1;
        KEvent q;
        q.SetData( PI_GS_USER, nullptr, EGS_SELECT_SERVER_SET_REQ, sreq );
        ok = ok && SendEvent( fd, spi, q ) &&
             RecvUntil( fd, spi, EGS_SELECT_SERVER_SET_ACK );
    }
    ok = ok && SendSimple( fd, spi, EGS_MY_UNIT_AND_INVENTORY_INFO_LIST_REQ ) &&
         RecvUntil( fd, spi, EGS_MY_UNIT_AND_INVENTORY_INFO_LIST_ACK, &ev );
    if( ok )
    {
        KSerializer ks;
        ks.BeginReading( &ev.m_kbuff );
        KEGS_MY_UNIT_AND_INVENTORY_INFO_LIST_ACK ack;
        ks.Get( ack );
        ks.EndReading();
        if( !ack.m_vecUnitInfo.empty() )
            uid = ack.m_vecUnitInfo[0].m_nUnitUID;
    }
    if( uid == 0 )
    {
        KEGS_CREATE_UNIT_REQ creq;
        // ASCII-only nicks: widen byte-by-byte (plain `= const char*` under
        // -fpermissive silently stores garbage -- the unit2 nick bug)
        for( const char* p = nick; *p != '\0'; ++p )
            creq.m_wstrNickName.push_back( (wchar_t)(unsigned char)*p );
        creq.m_iClass = 2;
        KEvent q;
        q.SetData( PI_GS_USER, nullptr, EGS_CREATE_UNIT_REQ, creq );
        ok = ok && SendEvent( fd, spi, q ) &&
             RecvUntil( fd, spi, EGS_CREATE_UNIT_ACK, &ev );
        if( ok )
        {
            KSerializer ks;
            ks.BeginReading( &ev.m_kbuff );
            KEGS_CREATE_UNIT_ACK ack;
            ks.Get( ack );
            ks.EndReading();
            uid = ack.m_kUnitInfo.m_nUnitUID;
        }
    }
    if( uid > 0 )
    {
        KEGS_SELECT_UNIT_REQ sreq;
        sreq.m_iUnitUID = uid;
        KEvent q;
        q.SetData( PI_GS_USER, nullptr, EGS_SELECT_UNIT_REQ, sreq );
        ok = ok && SendEvent( fd, spi, q ) &&
             RecvUntil( fd, spi, EGS_SELECT_UNIT_ACK );
    }
    if( ok )
    {
        KEGS_STATE_CHANGE_FIELD_REQ req;
        req.m_iMapID = 1;
        req.m_bUseWarpItem = false;
        KEvent q;
        q.SetData( PI_GS_USER, nullptr, EGS_STATE_CHANGE_FIELD_REQ, req );
        ok = ok && SendEvent( fd, spi, q ) &&
             RecvUntil( fd, spi, EGS_STATE_CHANGE_FIELD_ACK );
    }
    if( ok )
    {
        KEGS_FIELD_LOADING_COMPLETE_REQ lreq;
        memset( &lreq, 0, sizeof( lreq ) );
        KEvent q;
        q.SetData( PI_GS_USER, nullptr, EGS_FIELD_LOADING_COMPLETE_REQ, lreq );
        ok = ok && SendEvent( fd, spi, q ) &&
             RecvUntil( fd, spi, EGS_FIELD_LOADING_COMPLETE_ACK );
    }
    if( !ok || uid == 0 )
    {
        ::close( fd );
        return -1;
    }
    return fd;
}

template <typename T>
static bool P5_Send( int fd, SpiType spi, unsigned short id, const T& pkt )
{
    KEvent q;
    q.SetData( PI_GS_USER, nullptr, id, pkt );
    return SendEvent( fd, spi, q );
}

static void Test_P5_PartyTradePvp()
{
    printf( "[P5] party lifecycle + trade (ED) + pvp room list\n" );

    // level 3 (march_exptable: lv3 starts at 1900 exp -- PVP list gate)
    // and starting ED for the trade sub-test
    P5_SqlExec( "UPDATE units SET exp=1900, ed=1000 WHERE nick='Villager1';" );
    P5_SqlExec( "UPDATE units SET exp=1900, ed=500 WHERE nick='Villager2';" );

    // ---------------- P5a: party invite -> join -> start -> room handoff ----
    {
        SpiType spiA = 0, spiB = 0;
        int64_t uidA = 0, uidB = 0;
        // Phase 23 seeds: A sits one exp point below the lv4 threshold
        // (1899/1900) so the first kill's realtime apply (and the
        // settlement bonus on top) crosses it and the settlement level-up
        // fires its refresh chain; B is parked at lv13 (83100) with a
        // 21300 gap to lv14 so its own share of the kills + bonus never
        // crosses. Seeded BEFORE login: m_notifiedLevel snapshots at
        // SELECT, so later exp can only ever rise past it (never demote).
        P5_SqlExec( "UPDATE units SET exp=1899 WHERE nick='Villager1';" );
        P5_SqlExec( "UPDATE units SET exp=83100 WHERE nick='Villager2';" );
        int fdA = P5_EnterField( "phase2user", "s3cret!", "Villager1",
                                 spiA, uidA );
        int fdB = P5_EnterField( "phase5userB", "b-secret!", "Villager2",
                                 spiB, uidB );
        CHECK( fdA >= 0 && fdB >= 0, "P5a both sessions in field" );
        CHECK( uidA > 0 && uidB > 0 && uidA != uidB, "P5a unit uids" );

        if( fdA >= 0 && fdB >= 0 )
        {
            KEvent ev;
            uint64_t partyUID = 0;

            // --- invite (A creates the party on first invite) ---
            {
                KEGS_INVITE_PARTY_REQ req;
                req.m_iReceiverUID = uidB;
                req.m_wstrNickName = L"Villager2";
                req.m_iServerGroupID = 1;
                req.m_kCreatePartyInfo.m_cPartyType =
                    KPartyInfo::PT_DUNGEON_PARTY;
                req.m_kCreatePartyInfo.m_iDungeonID = 30040;
                req.m_kCreatePartyInfo.m_DifficultyLevel = 0;
                req.m_kCreatePartyInfo.m_cGetItemType = 1;
                req.m_kCreatePartyInfo.m_cDungeonMode = 0;
                CHECK( P5_Send( fdA, spiA, EGS_INVITE_PARTY_REQ, req ),
                       "P5a send INVITE_PARTY" );
                bool okA = RecvUntil( fdA, spiA, EGS_INVITE_PARTY_ACK, &ev );
                int ackOK = -1;
                if( okA )
                {
                    KSerializer ks;
                    ks.BeginReading( &ev.m_kbuff );
                    KEGS_INVITE_PARTY_ACK ack;
                    ks.Get( ack );
                    ks.EndReading();
                    ackOK = ack.m_iOK;
                }
                CHECK( okA && ackOK == 0, "P5a INVITE_PARTY_ACK iOK==0" );

                bool okB = RecvUntil( fdB, spiB, EGS_INVITE_PARTY_NOT, &ev );
                int64_t hostUID = 0;
                if( okB )
                {
                    KSerializer ks;
                    ks.BeginReading( &ev.m_kbuff );
                    KEGS_INVITE_PARTY_NOT notPkt;
                    ks.Get( notPkt );
                    ks.EndReading();
                    partyUID = (uint64_t)notPkt.m_iPartyUID;
                    hostUID = notPkt.m_iHostUnitUID;
                }
                CHECK( okB && partyUID > 0 && hostUID == uidA,
                       "P5a INVITE_PARTY_NOT host==A" );
            }

            // --- accept: both sides get JOIN_PARTY_NOT ---
            {
                KEGS_INVITE_PARTY_REPLY_NOT req;
                req.m_iPartyUID = (UidType)partyUID;
                req.m_iHostUnitUID = uidA;
                req.m_cReplyReason = KEGS_INVITE_PARTY_REPLY_NOT::RR_ACCEPT;
                CHECK( P5_Send( fdB, spiB, EGS_INVITE_PARTY_REPLY_NOT, req ),
                       "P5a send invite accept" );
                bool okA = RecvUntil( fdA, spiA, EGS_JOIN_PARTY_NOT, &ev );
                size_t usersA = 0;
                if( okA )
                {
                    KSerializer ks;
                    ks.BeginReading( &ev.m_kbuff );
                    KEGS_JOIN_PARTY_NOT notPkt;
                    ks.Get( notPkt );
                    ks.EndReading();
                    usersA = notPkt.m_vecPartyUserInfo.size();
                }
                CHECK( okA && usersA == 2, "P5a A JOIN_PARTY_NOT 2 users" );
                bool okB = RecvUntil( fdB, spiB, EGS_JOIN_PARTY_NOT, &ev );
                size_t usersB = 0;
                if( okB )
                {
                    KSerializer ks;
                    ks.BeginReading( &ev.m_kbuff );
                    KEGS_JOIN_PARTY_NOT notPkt;
                    ks.Get( notPkt );
                    ks.EndReading();
                    usersB = notPkt.m_vecPartyUserInfo.size();
                }
                CHECK( okB && usersB == 2, "P5a B JOIN_PARTY_NOT 2 users" );
            }

            // --- host-only error paths ---
            {
                KEGS_PARTY_CHANGE_READY_REQ req;
                req.m_bReady = true;
                P5_Send( fdA, spiA, EGS_PARTY_CHANGE_READY_REQ, req );
                bool ok = RecvUntil( fdA, spiA, EGS_PARTY_CHANGE_READY_ACK, &ev );
                int code = -1;
                if( ok )
                {
                    KSerializer ks;
                    ks.BeginReading( &ev.m_kbuff );
                    KPacketOK ack;
                    ks.Get( ack );
                    ks.EndReading();
                    code = ack.m_iOK;
                }
                CHECK( ok && code == 231, "P5a host READY -> ERR_PARTY_32" );

                KEGS_PARTY_CHANGE_DUNGEON_REQ dreq;
                dreq.m_iDungeonID = 30041;
                dreq.m_DifficultyLevel = 0;
                dreq.m_cDungeonMode = 0;
                P5_Send( fdB, spiB, EGS_PARTY_CHANGE_DUNGEON_REQ, dreq );
                ok = RecvUntil( fdB, spiB, EGS_PARTY_CHANGE_DUNGEON_ACK, &ev );
                code = -1;
                if( ok )
                {
                    KSerializer ks;
                    ks.BeginReading( &ev.m_kbuff );
                    KPacketOK ack;
                    ks.Get( ack );
                    ks.EndReading();
                    code = ack.m_iOK;
                }
                CHECK( ok && code == 225, "P5a guest CHANGE_DUNGEON -> 225" );
            }

            // --- guest ready toggle (NOT to both) ---
            {
                KEGS_PARTY_CHANGE_READY_REQ req;
                req.m_bReady = true;
                P5_Send( fdB, spiB, EGS_PARTY_CHANGE_READY_REQ, req );
                bool okB = RecvUntil( fdB, spiB, EGS_PARTY_CHANGE_READY_NOT, &ev );
                bool okA = RecvUntil( fdA, spiA, EGS_PARTY_CHANGE_READY_NOT, &ev );
                CHECK( okA && okB, "P5a READY NOT to both" );
            }

            // --- host changes the dungeon (ACK + NOT both sides) ---
            {
                KEGS_PARTY_CHANGE_DUNGEON_REQ req;
                req.m_iDungeonID = 30040;
                req.m_DifficultyLevel = 0;
                req.m_cDungeonMode = 0;
                P5_Send( fdA, spiA, EGS_PARTY_CHANGE_DUNGEON_REQ, req );
                bool okA1 = RecvUntil( fdA, spiA, EGS_PARTY_CHANGE_DUNGEON_ACK, &ev );
                bool okA2 = RecvUntil( fdA, spiA, EGS_PARTY_CHANGE_DUNGEON_NOT, &ev );
                bool okB = RecvUntil( fdB, spiB, EGS_PARTY_CHANGE_DUNGEON_NOT, &ev );
                CHECK( okA1 && okA2 && okB, "P5a CHANGE_DUNGEON ACK+NOT" );
            }

            // --- host op: GET_ITEM_TYPE (char payload) ---
            {
                char v = 2;
                P5_Send( fdA, spiA, EGS_PARTY_CHANGE_GET_ITEM_TYPE_REQ, v );
                bool okA1 = RecvUntil( fdA, spiA,
                                       EGS_PARTY_CHANGE_GET_ITEM_TYPE_ACK, &ev );
                bool okA2 = RecvUntil( fdA, spiA,
                                       EGS_PARTY_CHANGE_GET_ITEM_TYPE_NOT, &ev );
                bool okB = RecvUntil( fdB, spiB,
                                      EGS_PARTY_CHANGE_GET_ITEM_TYPE_NOT, &ev );
                CHECK( okA1 && okA2 && okB, "P5a GET_ITEM_TYPE ACK+NOT" );
            }

            // --- quick start: ACK + opinion poll, both accept, room opens ---
            {
                KEGS_QUICK_START_DUNGEON_GAME_REQ req;
                req.m_iDungeonID = 30040;
                req.m_DifficultyLevel = 0;
                req.m_cGetItemType = 1;
                req.m_cDungeonMode = 0;
                P5_Send( fdA, spiA, EGS_QUICK_START_DUNGEON_GAME_REQ, req );
                bool okAck = RecvUntil( fdA, spiA,
                                        EGS_QUICK_START_DUNGEON_GAME_ACK, &ev );
                int code = -1;
                if( okAck )
                {
                    KSerializer ks;
                    ks.BeginReading( &ev.m_kbuff );
                    KEGS_QUICK_START_DUNGEON_GAME_ACK ack;
                    ks.Get( ack );
                    ks.EndReading();
                    code = ack.m_iOK;
                }
                CHECK( okAck && code == 0, "P5a QUICK_START_ACK iOK==0" );

                bool okOA = RecvUntil( fdA, spiA,
 EGS_PARTY_GAME_START_OPINION_CHECK_NOT, &ev );
                bool okOB = RecvUntil( fdB, spiB,
                                      EGS_PARTY_GAME_START_OPINION_CHECK_NOT, &ev );
                int dungeon = 0;
                if( okOA )
                {
                    KSerializer ks;
                    ks.BeginReading( &ev.m_kbuff );
                    KEGS_PARTY_GAME_START_OPINION_CHECK_NOT notPkt;
                    ks.Get( notPkt );
                    ks.EndReading();
                    dungeon = notPkt.m_iDungeonID;
                }
                CHECK( okOA && okOB && dungeon == 30040,
                       "P5a OPINION_CHECK_NOT dungeon=30040" );

                KEGS_PARTY_GAME_START_OPINION_CHECK_REPLY_NOT rep;
                rep.m_bAccept = true;
                rep.m_iReason = 0;
                P5_Send( fdA, spiA,
                         EGS_PARTY_GAME_START_OPINION_CHECK_REPLY_NOT, rep );
                P5_Send( fdB, spiB,
                         EGS_PARTY_GAME_START_OPINION_CHECK_REPLY_NOT, rep );

                bool okGA = RecvUntil( fdA, spiA, EGS_PARTY_GAME_START_NOT, &ev );
                size_t slotsA = 0;
                int stateA = -1, dungeonA = 0;
                if( okGA )
                {
                    KSerializer ks;
                    ks.BeginReading( &ev.m_kbuff );
                    KEGS_PARTY_GAME_START_NOT notPkt;
                    ks.Get( notPkt );
                    ks.EndReading();
                    slotsA = notPkt.m_vecSlot.size();
                    stateA = (int)notPkt.m_RoomInfo.m_RoomState;
                    dungeonA = notPkt.m_RoomInfo.m_iDungeonID;
                }
                CHECK( okGA && slotsA == 2 && stateA == 3 && dungeonA == 30040,
                       "P5a GAME_START_NOT 2 slots WAIT dungeon=30040" );
                bool okGB = RecvUntil( fdB, spiB, EGS_PARTY_GAME_START_NOT, &ev );
                CHECK( okGB, "P5a B GAME_START_NOT" );
            }

            // --- handoff into the Phase-4 room chain (host starts) ---
            {
                KEGS_STATE_CHANGE_GAME_START_REQ req{};
                req.m_sWorldID = 63;
                req.m_iDungeonID = 30040;
                P5_Send( fdA, spiA, EGS_STATE_CHANGE_GAME_START_REQ, req );
                bool okA1 = RecvUntil( fdA, spiA,
                                       EGS_STATE_CHANGE_GAME_START_ACK, &ev );
                bool okA2 = RecvUntil( fdA, spiA,
                                       EGS_STATE_CHANGE_GAME_START_NOT, &ev );
                bool okB = RecvUntil( fdB, spiB,
                                      EGS_STATE_CHANGE_GAME_START_NOT, &ev );
                size_t slots = 0;
                if( okA2 )
                {
                    KSerializer ks;
                    ks.BeginReading( &ev.m_kbuff );
                    KEGS_STATE_CHANGE_GAME_START_NOT notPkt;
                    ks.Get( notPkt );
                    ks.EndReading();
                    slots = notPkt.m_vecSlot.size();
                }
                CHECK( okA1 && okA2 && okB && slots == 2,
                       "P5a GAME_START ACK+NOT (2 slots)" );

                KEGS_GAME_LOADING_REQ lreq;
                lreq.m_iLoadingProgress = 100;
                lreq.m_iUnitLevel = 3;
                P5_Send( fdA, spiA, EGS_GAME_LOADING_REQ, lreq );
                P5_Send( fdB, spiB, EGS_GAME_LOADING_REQ, lreq );
                bool okPA = RecvUntil( fdA, spiA, EGS_PLAY_START_NOT, &ev );
                bool okPB = RecvUntil( fdB, spiB, EGS_PLAY_START_NOT, &ev );
                CHECK( okPA && okPB, "P5a PLAY_START after 2x loading" );
            }

            // --- Phase 23: seed the settlement bonus with two kills ----
            // Result EXP = % of earned kill EXP (settle.h ComposeExp:
            // clear/rank/mvp = (base+party)*rate, base = m_rewardEXP from
            // NPC kills), so a kill-less run settles with bonus 0 and
            // never fires the level-up chain. NPC level 6 stays inside
            // LevelBalance's n<=3 window for the lv3 unit (settle.cpp:
            // 132); TypeFactor of a plain NPC = 1. The kill-time realtime
            // apply (session.cpp:5020) already crosses A's 1899->1900
            // threshold, and B shares the same exp (gap 21300, no
            // crossing). P16-style create+die needs no stage flow.
            for( int k = 0; k < 2; ++k )
            {
                int64_t npcUid = 0;
                {
                    KEGS_NPC_UNIT_CREATE_REQ req{};
                    KNPCUnitReq one{};
                    one.m_NPCID = 26;   // kMonster14 (P16's drop npc)
                    one.m_Level = 6;
                    one.m_bActive = true;
                    req.m_vecNPCUnitReq.push_back( one );
                    P5_Send( fdA, spiA, EGS_NPC_UNIT_CREATE_REQ, req );
                    bool c1 = RecvUntil( fdA, spiA,
                                         EGS_NPC_UNIT_CREATE_ACK, &ev );
                    bool c2 = RecvEvent( fdA, spiA, ev ) &&
                              ev.m_usEventID == EGS_NPC_UNIT_CREATE_NOT;
                    if( c1 && c2 )
                    {
                        KSerializer ks;
                        ks.BeginReading( &ev.m_kbuff );
                        KEGS_NPC_UNIT_CREATE_NOT np;
                        ks.Get( np );
                        ks.EndReading();
                        if( !np.m_vecNPCUnitAck.empty() )
                            npcUid =
                                np.m_vecNPCUnitAck[0].m_kNPCUnitReq.m_UID;
                    }
                    CHECK( c1 && c2 && npcUid > 0,
                           "P23 NPC_CREATE uid (kill seed)" );
                }
                {
                    KEGS_NPC_UNIT_DIE_REQ die{};
                    die.m_nDieNPCUID = (int)npcUid;
                    P5_Send( fdA, spiA, EGS_NPC_UNIT_DIE_REQ, die );
                    bool d1 = RecvUntil( fdA, spiA,
                                         EGS_NPC_UNIT_DIE_ACK, &ev );
                    bool d2 = RecvEvent( fdA, spiA, ev ) &&
                              ev.m_usEventID == EGS_NPC_UNIT_DIE_NOT;
                    bool d3 = RecvEvent( fdA, spiA, ev ) &&
                              ev.m_usEventID == EGS_DROP_ITEM_NOT;
                    CHECK( d1 && d2 && d3,
                           "P23 NPC_DIE ACK/NOT/DROP (A)" );
                    // B sees the room broadcasts (its CREATE_NOT may
                    // already be buffered from the create above)
                    bool e1 = RecvUntil( fdB, spiB,
                                         EGS_NPC_UNIT_DIE_NOT, &ev );
                    bool e2 = RecvEvent( fdB, spiB, ev ) &&
                              ev.m_usEventID == EGS_DROP_ITEM_NOT;
                    CHECK( e1 && e2, "P23 NPC_DIE NOT/DROP (B)" );
                }
            }

            // --- Phase 23: party settlement level-up refresh -----------
            // A crosses lv3->lv4 (seed 1899 + kill exp); B sits far from
            // its next threshold so only A levels. Original order inside
            // the result handler: party NOT (every member incl. self) ->
            // UPDATE(gameEnd=false, self) -> CHAR_LEVEL_UP (room) ->
            // UPDATE(gameEnd=true).
            {
                KEGS_END_GAME_REQ ereq{};
                ereq.m_iWinTeam = 0;
                P5_Send( fdA, spiA, EGS_END_GAME_REQ, ereq );
                bool e1 = RecvUntil( fdA, spiA, EGS_END_GAME_ACK, &ev );
                bool e2 = RecvUntil( fdA, spiA, EGS_END_GAME_NOT, &ev );
                bool e3 = RecvUntil( fdB, spiB, EGS_END_GAME_NOT, &ev );
                CHECK( e1 && e2 && e3, "P23 party END_GAME ACK+NOT both" );

                // the server answers RESULT_DATA only after EVERY member
                // reported (RunSettlement single-shot)
                KEGS_MY_USER_UNIT_INFO_TO_SERVER_REQ rreq{};
                rreq.m_kMyPlayResult.m_TotalScore = 100;
                rreq.m_kMyPlayResult.m_ComboScore = 50;
                rreq.m_kMyPlayResult.m_TechScore = 200;
                P5_Send( fdA, spiA, EGS_MY_USER_UNIT_INFO_TO_SERVER_REQ,
                         rreq );
                bool rA = RecvUntil( fdA, spiA,
                                     EGS_MY_USER_UNIT_INFO_TO_SERVER_ACK,
                                     &ev );
                P5_Send( fdB, spiB, EGS_MY_USER_UNIT_INFO_TO_SERVER_REQ,
                         rreq );
                bool rB = RecvUntil( fdB, spiB,
                                     EGS_MY_USER_UNIT_INFO_TO_SERVER_ACK,
                                     &ev );
                CHECK( rA && rB, "P23 both play reports ACK" );

                bool sA = RecvUntil( fdA, spiA,
                                     EGS_END_GAME_DUNGEON_RESULT_DATA_NOT,
                                     &ev );
                bool sB = RecvUntil( fdB, spiB,
                                     EGS_END_GAME_DUNGEON_RESULT_DATA_NOT,
                                     &ev );
                CHECK( sA && sB, "P23 RESULT_DATA both" );

                // A (the leveler): strict chain party -> unit(false) ->
                // CHAR_LEVEL_UP -> unit(true)
                bool pA = RecvUntil( fdA, spiA,
                                     EGS_UPDATE_PARTY_USER_INFO_NOT, &ev );
                if( pA )
                {
                    KSerializer ks;
                    ks.BeginReading( &ev.m_kbuff );
                    KEGS_UPDATE_PARTY_USER_INFO_NOT pn;
                    ks.Get( pn );
                    ks.EndReading();
                    CHECK( pn.m_iUnitUID == uidA && pn.m_ucLevel >= 2 &&
                           pn.m_cState == 7 /* CUS_DUNGEON_PLAY */ &&
                           pn.m_iStateCode == 0,
                           "P23 party NOT: A leveled dungeon state" );
                }
                else CHECK( false, "P23 A UPDATE_PARTY_USER_INFO_NOT" );

                bool uA1 = RecvEvent( fdA, spiA, ev ) &&
                           ev.m_usEventID == EGS_UPDATE_UNIT_INFO_NOT;
                if( uA1 )
                {
                    KSerializer ks;
                    ks.BeginReading( &ev.m_kbuff );
                    KEGS_UPDATE_UNIT_INFO_NOT up;
                    ks.Get( up );
                    ks.EndReading();
                    CHECK( !up.m_bGameEnd &&
                           up.m_kUnitInfo.m_nUnitUID == uidA &&
                           up.m_kUnitInfo.m_ucLevel >= 2,
                           "P23 A UPDATE gameEnd=false lv>=2" );
                }
                else CHECK( false, "P23 A level-up UPDATE_UNIT_INFO" );

                bool lA = RecvEvent( fdA, spiA, ev ) &&
                          ev.m_usEventID == EGS_CHAR_LEVEL_UP_NOT;
                if( lA )
                {
                    KSerializer ks;
                    ks.BeginReading( &ev.m_kbuff );
                    KEGS_CHAR_LEVEL_UP_NOT lv;
                    ks.Get( lv );
                    ks.EndReading();
                    CHECK( lv.m_iUnitUID == uidA && lv.m_ucLevel >= 2,
                           "P23 A CHAR_LEVEL_UP_NOT uid/lv" );
                }
                else CHECK( false, "P23 A CHAR_LEVEL_UP_NOT" );

                bool uA2 = RecvEvent( fdA, spiA, ev ) &&
                           ev.m_usEventID == EGS_UPDATE_UNIT_INFO_NOT;
                if( uA2 )
                {
                    KSerializer ks;
                    ks.BeginReading( &ev.m_kbuff );
                    KEGS_UPDATE_UNIT_INFO_NOT up;
                    ks.Get( up );
                    ks.EndReading();
                    CHECK( up.m_bGameEnd,
                           "P23 A UPDATE gameEnd=true closes chain" );
                }
                else CHECK( false, "P23 A result UPDATE_UNIT_INFO" );

                // B: skip-tolerant (its own gameEnd=true update may inter-
                // leave with A's broadcast depending on iteration order)
                bool pB = RecvUntil( fdB, spiB,
                                     EGS_UPDATE_PARTY_USER_INFO_NOT, &ev );
                if( pB )
                {
                    KSerializer ks;
                    ks.BeginReading( &ev.m_kbuff );
                    KEGS_UPDATE_PARTY_USER_INFO_NOT pn;
                    ks.Get( pn );
                    ks.EndReading();
                    CHECK( pn.m_iUnitUID == uidA && pn.m_ucLevel >= 2 &&
                           pn.m_cState == 7 && pn.m_iStateCode == 0,
                           "P23 party NOT reaches B with A's refresh" );
                }
                else CHECK( false, "P23 B UPDATE_PARTY_USER_INFO_NOT" );

                KEGS_UPDATE_UNIT_INFO_NOT upB;
                bool uB = false;
                for( ;; )
                {
                    if( !RecvUntil( fdB, spiB, EGS_UPDATE_UNIT_INFO_NOT,
                                    &ev ) )
                        break;
                    KSerializer ks;
                    ks.BeginReading( &ev.m_kbuff );
                    ks.Get( upB );
                    ks.EndReading();
                    if( upB.m_bGameEnd )
                    {
                        uB = true;
                        break;
                    }
                }
                CHECK( uB && upB.m_kUnitInfo.m_nUnitUID == uidB,
                       "P23 B result UPDATE gameEnd=true" );
            }

            // disconnect: room + party teardown happens server-side
            ::close( fdA );
            ::close( fdB );
        }
        else
        {
            if( fdA >= 0 ) ::close( fdA );
            if( fdB >= 0 ) ::close( fdB );
        }
    }

    // ---------------- P5b: personal trade with real ED transfer -------------
    {
        // re-seed (P5a may have run against the same rows)
        P5_SqlExec( "UPDATE units SET ed=1000 WHERE nick='Villager1';" );
        P5_SqlExec( "UPDATE units SET ed=500 WHERE nick='Villager2';" );

        SpiType spiA = 0, spiB = 0;
        int64_t uidA = 0, uidB = 0;
        int fdA = P5_EnterField( "phase2user", "s3cret!", "Villager1",
                                 spiA, uidA );
        int fdB = P5_EnterField( "phase5userB", "b-secret!", "Villager2",
                                 spiB, uidB );
        CHECK( fdA >= 0 && fdB >= 0, "P5b both sessions in field" );

        if( fdA >= 0 && fdB >= 0 )
        {
            KEvent ev;
            uint64_t tradeUID = 0;

            // --- request / accept ---
            {
                KEGS_REQUEST_TRADE_REQ req;
                req.m_iUnitUID = uidB;
                P5_Send( fdA, spiA, EGS_REQUEST_TRADE_REQ, req );
                bool okA = RecvUntil( fdA, spiA, EGS_REQUEST_TRADE_ACK, &ev );
                int code = -1;
                if( okA )
                {
                    KSerializer ks;
                    ks.BeginReading( &ev.m_kbuff );
                    KEGS_REQUEST_TRADE_ACK ack;
                    ks.Get( ack );
                    ks.EndReading();
                    code = ack.m_iOK;
                }
                CHECK( okA && code == 0, "P5b REQUEST_TRADE_ACK iOK==0" );
                bool okB = RecvUntil( fdB, spiB, EGS_REQUEST_TRADE_NOT, &ev );
                CHECK( okB, "P5b B REQUEST_TRADE_NOT" );

                KEGS_REQUEST_TRADE_REPLY_NOT rep;
                rep.m_iReceiverUID = uidA;   // inviter uid (client echo)
                rep.m_bAccept = true;
                P5_Send( fdB, spiB, EGS_REQUEST_TRADE_REPLY_NOT, rep );
                bool okC1 = RecvUntil( fdA, spiA, EGS_CREATE_TRADE_NOT, &ev );
                if( okC1 )
                {
                    KSerializer ks;
                    ks.BeginReading( &ev.m_kbuff );
                    KEGS_CREATE_TRADE_NOT notPkt;
                    ks.Get( notPkt );
                    ks.EndReading();
                    tradeUID = (uint64_t)notPkt.m_iTradeUID;
                }
                bool okC2 = RecvUntil( fdB, spiB, EGS_CREATE_TRADE_NOT, &ev );
                bool okI1 = RecvUntil( fdA, spiA, EGS_TRADE_USER_INFO_NOT, &ev );
                bool okI2 = RecvUntil( fdB, spiB, EGS_TRADE_USER_INFO_NOT, &ev );
                CHECK( okC1 && okC2 && okI1 && okI2 && tradeUID > 0,
                       "P5b CREATE_TRADE + USER_INFO both sides" );
            }

            // Phase 21 (D13-3): a LIVE trade session must gate the
            // enchant path with ERR_ITEM_14 = 652 (Inventory.cpp:3121
            // trade / personal-shop gate; personal shop is not modelled,
            // so the m_tradeUID check is the whole gate). The gate fires
            // before any item lookup -> a zeroed req still hits it.
            {
                KEGS_ENCHANT_ITEM_REQ ereq{};
                bool sent = P5_Send( fdA, spiA, EGS_ENCHANT_ITEM_REQ, ereq );
                bool got = sent &&
                           RecvUntil( fdA, spiA, EGS_ENCHANT_ITEM_ACK, &ev );
                int code = -1;
                if( got )
                {
                    KSerializer ks;
                    ks.BeginReading( &ev.m_kbuff );
                    KEGS_ENCHANT_ITEM_ACK ack;
                    ks.Get( ack );
                    ks.EndReading();
                    code = ack.m_iOK;
                }
                CHECK( got && code == 652,
                       "P5b live trade gates enchant -> ERR_ITEM_14 (652)" );
            }

            // --- ED offers (A: 1000->offer100, B: 500->offer50) ---
            {
                KEGS_UPDATE_TRADE_ED_REQ req;
                req.m_iED = 100;
                P5_Send( fdA, spiA, EGS_UPDATE_TRADE_ED_REQ, req );
                bool okA1 = RecvUntil( fdA, spiA, EGS_UPDATE_TRADE_ED_ACK, &ev );
                bool okA2 = RecvUntil( fdA, spiA, EGS_UPDATE_TRADE_ED_NOT, &ev );
                bool okB = RecvUntil( fdB, spiB, EGS_UPDATE_TRADE_ED_NOT, &ev );
                CHECK( okA1 && okA2 && okB, "P5b A ED offer 100" );

                req.m_iED = 50;
                P5_Send( fdB, spiB, EGS_UPDATE_TRADE_ED_REQ, req );
                bool okB1 = RecvUntil( fdB, spiB, EGS_UPDATE_TRADE_ED_ACK, &ev );
                bool okB2 = RecvUntil( fdB, spiB, EGS_UPDATE_TRADE_ED_NOT, &ev );
                bool okA = RecvUntil( fdA, spiA, EGS_UPDATE_TRADE_ED_NOT, &ev );
                CHECK( okB1 && okB2 && okA, "P5b B ED offer 50" );

                // over-balance offer must be refused with ERR_TRADE_04
                req.m_iED = 99999;
                P5_Send( fdA, spiA, EGS_UPDATE_TRADE_ED_REQ, req );
                bool ok = RecvUntil( fdA, spiA, EGS_UPDATE_TRADE_ED_ACK, &ev );
                int code = -1;
                if( ok )
                {
                    KSerializer ks;
                    ks.BeginReading( &ev.m_kbuff );
                    KPacketOK ack;
                    ks.Get( ack );
                    ks.EndReading();
                    code = ack.m_iOK;
                }
                CHECK( ok && code == 261, "P5b ED overflow -> ERR_TRADE_04" );
            }

            // --- offer + approve on both sides -> COMPLETE with new ED ---
            {
                CHECK( SendSimple( fdA, spiA, EGS_OFFER_TRADE_REQ ),
                       "P5b A OFFER" );
                bool okA1 = RecvUntil( fdA, spiA, EGS_OFFER_TRADE_ACK, &ev );
                bool okA2 = RecvUntil( fdA, spiA, EGS_OFFER_TRADE_NOT, &ev );
                bool okB = RecvUntil( fdB, spiB, EGS_OFFER_TRADE_NOT, &ev );
                CHECK( okA1 && okA2 && okB, "P5b A OFFER ACK+NOT" );

                CHECK( SendSimple( fdB, spiB, EGS_OFFER_TRADE_REQ ),
                       "P5b B OFFER" );
                bool okB1 = RecvUntil( fdB, spiB, EGS_OFFER_TRADE_ACK, &ev );
                bool okB2 = RecvUntil( fdB, spiB, EGS_OFFER_TRADE_NOT, &ev );
                bool okA = RecvUntil( fdA, spiA, EGS_OFFER_TRADE_NOT, &ev );
                CHECK( okB1 && okB2 && okA, "P5b B OFFER ACK+NOT" );

                CHECK( SendSimple( fdA, spiA, EGS_APPROVE_TRADE_REQ ),
                       "P5b A APPROVE" );
                bool okAp1 = RecvUntil( fdA, spiA, EGS_APPROVE_TRADE_ACK, &ev );
                bool okAp2 = RecvUntil( fdA, spiA, EGS_APPROVE_TRADE_NOT, &ev );
                bool okApB = RecvUntil( fdB, spiB, EGS_APPROVE_TRADE_NOT, &ev );
                CHECK( okAp1 && okAp2 && okApB, "P5b A APPROVE ACK+NOT" );

                CHECK( SendSimple( fdB, spiB, EGS_APPROVE_TRADE_REQ ),
                       "P5b B APPROVE" );
                bool okBp1 = RecvUntil( fdB, spiB, EGS_APPROVE_TRADE_ACK, &ev );
                bool okBp2 = RecvUntil( fdB, spiB, EGS_APPROVE_TRADE_NOT, &ev );
                bool okCA = RecvUntil( fdA, spiA, EGS_TRADE_COMPLETE_NOT, &ev );
                int edA = -1;
                if( okCA )
                {
                    KSerializer ks;
                    ks.BeginReading( &ev.m_kbuff );
                    KEGS_TRADE_COMPLETE_NOT notPkt;
                    ks.Get( notPkt );
                    ks.EndReading();
                    edA = notPkt.m_iED;
                }
                bool okCB = RecvUntil( fdB, spiB, EGS_TRADE_COMPLETE_NOT, &ev );
                int edB = -1;
                if( okCB )
                {
                    KSerializer ks;
                    ks.BeginReading( &ev.m_kbuff );
                    KEGS_TRADE_COMPLETE_NOT notPkt;
                    ks.Get( notPkt );
                    ks.EndReading();
                    edB = notPkt.m_iED;
                }
                CHECK( okB1 && okB2 && okCA && okCB,
                       "P5b B APPROVE + COMPLETE both" );
                CHECK( edA == 950, "P5b A new ED == 1000-100+50 == 950" );
                CHECK( edB == 550, "P5b B new ED == 500-50+100 == 550" );
            }

            ::close( fdA );
            ::close( fdB );

            // persisted to sqlite?
            CHECK( P5_SqlED( "Villager1" ) == 950, "P5b sqlite Villager1 ed=950" );
            CHECK( P5_SqlED( "Villager2" ) == 550, "P5b sqlite Villager2 ed=550" );
        }
        else
        {
            if( fdA >= 0 ) ::close( fdA );
            if( fdB >= 0 ) ::close( fdB );
        }
    }

    // ---------------- P5c: RT_PVP create + room list + pvp invite -----------
    {
        // Villager2 only exists after P5a created it -> (re)seed the level-3
        // gate now that both unit rows are present
        P5_SqlExec( "UPDATE units SET exp=1900 WHERE nick='Villager1';" );
        P5_SqlExec( "UPDATE units SET exp=1900 WHERE nick='Villager2';" );

        SpiType spi1 = 0, spi2 = 0;
        int64_t uid1 = 0, uid2 = 0;
        int fd1 = P5_EnterField( "phase2user", "s3cret!", "Villager1",
                                 spi1, uid1 );
        int fd2 = P5_EnterField( "phase5userB", "b-secret!", "Villager2",
                                 spi2, uid2 );
        CHECK( fd1 >= 0 && fd2 >= 0, "P5c both sessions in field" );

        if( fd1 >= 0 && fd2 >= 0 )
        {
            KEvent ev;
            uint64_t roomUID = 0;

            // --- OPEN_PVP first: the real lobby flow channels both sessions
            // (FREE id=3 auto-selected -> listID=3) before create/list ---
            {
                auto openPvp = [&]( int fd, SpiType spi, const char* who ) {
                    CHECK( SendSimple( fd, spi, EGS_OPEN_PVP_ROOM_LIST_REQ ),
                           who );
                    bool ok = RecvUntil( fd, spi,
                                         EGS_OPEN_PVP_ROOM_LIST_ACK, &ev );
                    int code = -1;
                    size_t chans = 0;
                    unsigned connect = 0;
                    bool hasFree = false, hasPlay = false;
                    if( ok )
                    {
                        KSerializer ks;
                        ks.BeginReading( &ev.m_kbuff );
                        KEGS_OPEN_PVP_ROOM_LIST_ACK ack;
                        ks.Get( ack );
                        ks.EndReading();
                        code = ack.m_iOK;
                        chans = ack.m_vecChannel.size();
                        connect = ack.m_iConnectChannelID;
                        for( const auto& c : ack.m_vecChannel )
                        {
                            if( c.m_iChannelID == 3 &&
                                c.m_cPVPChannelClass ==
                                    KPVPChannelInfo::PCC_FREE &&
                                c.m_iMinRating == 0 &&
                                c.m_iMaxRating == 100000000 )
                                hasFree = true;
                            if( c.m_iChannelID == 5 &&
                                c.m_cPVPChannelClass ==
                                    KPVPChannelInfo::PCC_PLAY )
                                hasPlay = true;
                        }
                    }
                    CHECK( ok && code == 0 && chans == 2 && connect == 3 &&
                           hasFree && hasPlay,
                           "P5c OPEN channels [PLAY5, FREE3] connect=3" );
                };
                openPvp( fd1, spi1, "P5c fd1 send OPEN_PVP_ROOM_LIST" );
                openPvp( fd2, spi2, "P5c fd2 send OPEN_PVP_ROOM_LIST" );
            }

            // --- CREATE_ROOM RT_PVP (real path, Phase 5) ---
            {
                KEGS_CREATE_ROOM_REQ req;
                req.m_bObserver = false;
                req.m_RoomInfo.m_RoomType = 0;              // RT_PVP
                req.m_RoomInfo.m_RoomName = L"duel";
                req.m_RoomInfo.m_iPVPChannelClass =
                    KPVPChannelInfo::PCC_PLAY;              // skips win-kill
                req.m_RoomInfo.m_PVPGameType = 1;
                req.m_RoomInfo.m_WinKillNum = 5;
                req.m_RoomInfo.m_fPlayTime = 180.0f;
                req.m_RoomInfo.m_MaxSlot = 4;
                CHECK( P5_Send( fd1, spi1, EGS_CREATE_ROOM_REQ, req ),
                       "P5c send CREATE_ROOM RT_PVP" );
                bool ok = RecvUntil( fd1, spi1, EGS_CREATE_ROOM_ACK, &ev );
                int code = -1;
                size_t slots = 0;
                if( ok )
                {
                    KSerializer ks;
                    ks.BeginReading( &ev.m_kbuff );
                    KEGS_CREATE_ROOM_ACK ack;
                    ks.Get( ack );
                    ks.EndReading();
                    code = ack.m_iOK;
                    slots = ack.m_vecSlot.size();
                    roomUID = (uint64_t)ack.m_RoomInfo.m_RoomUID;
                }
                CHECK( ok && code == 0 && slots == 1 && roomUID > 0,
                       "P5c CREATE_ROOM RT_PVP iOK==0" );
            }

            // --- ROOM_LIST pages the new room in (viewer on the same
            // channel; game-type bucket: room is PGT_TEAM_DEATH=1) ---
            {
                auto listPage = [&]( char gameType, bool expectFound ) {
                    KEGS_ROOM_LIST_REQ req;
                    req.m_nViewPage = 1;
                    req.m_cPVPGameType = gameType;
                    P5_Send( fd2, spi2, EGS_ROOM_LIST_REQ, req );
                    bool ok = RecvUntil( fd2, spi2, EGS_ROOM_LIST_ACK, &ev );
                    bool found = false;
                    unsigned total = 0;
                    if( ok )
                    {
                        KSerializer ks;
                        ks.BeginReading( &ev.m_kbuff );
                        KEGS_ROOM_LIST_ACK ack;
                        ks.Get( ack );
                        ks.EndReading();
                        total = ack.m_nTotalPage;
                        for( const auto& r : ack.m_vRoomInfo )
                            if( (uint64_t)r.m_RoomUID == roomUID )
                                found = true;
                    }
                    return ok && found == expectFound && total >= 1;
                };
                CHECK( listPage( 1, true ),
                       "P5c ROOM_LIST (PGT_TEAM_DEATH) contains the room" );
                CHECK( listPage( 0, false ),
                       "P5c ROOM_LIST (PGT_TEAM) filters the room out" );
            }

            // --- channel switch validation ---
            {
                unsigned int bad = 9999;
                P5_Send( fd2, spi2, EGS_CHANGE_PVP_ROOM_LIST_REQ, bad );
                bool ok = RecvUntil( fd2, spi2, EGS_CHANGE_PVP_ROOM_LIST_ACK, &ev );
                int code = -1;
                if( ok )
                {
                    KSerializer ks;
                    ks.BeginReading( &ev.m_kbuff );
                    KPacketOK ack;
                    ks.Get( ack );
                    ks.EndReading();
                    code = ack.m_iOK;
                }
                CHECK( ok && code == 43 /*ERR_CHANNEL_04*/,
                       "P5c CHANGE_PVP unknown channel -> 43" );

                unsigned int ch = 3;
                P5_Send( fd2, spi2, EGS_CHANGE_PVP_ROOM_LIST_REQ, ch );
                ok = RecvUntil( fd2, spi2, EGS_CHANGE_PVP_ROOM_LIST_ACK, &ev );
                code = -1;
                if( ok )
                {
                    KSerializer ks;
                    ks.BeginReading( &ev.m_kbuff );
                    KPacketOK ack;
                    ks.Get( ack );
                    ks.EndReading();
                    code = ack.m_iOK;
                }
                CHECK( ok && code == 0, "P5c CHANGE_PVP_ROOM_LIST ACK" );
            }

            // --- room owner invites the field player ---
            {
                KEGS_INVITE_PVP_ROOM_REQ req;
                req.m_iUnitUID = uid2;
                P5_Send( fd1, spi1, EGS_INVITE_PVP_ROOM_REQ, req );
                bool okA = RecvUntil( fd1, spi1, EGS_INVITE_PVP_ROOM_ACK, &ev );
                int code = -1;
                std::wstring nick;
                if( okA )
                {
                    KSerializer ks;
                    ks.BeginReading( &ev.m_kbuff );
                    KEGS_INVITE_PVP_ROOM_ACK ack;
                    ks.Get( ack );
                    ks.EndReading();
                    code = ack.m_iOK;
                    nick = ack.m_wstrNickName;
                }
                CHECK( okA && code == 0 && nick == L"Villager2",
                       "P5c INVITE_PVP_ROOM_ACK nick" );
                bool okB = RecvUntil( fd2, spi2, EGS_INVITE_PVP_ROOM_NOT, &ev );
                CHECK( okB, "P5c B INVITE_PVP_ROOM_NOT" );
            }

            ::close( fd1 );
            ::close( fd2 );
        }
        else
        {
            if( fd1 >= 0 ) ::close( fd1 );
            if( fd2 >= 0 ) ::close( fd2 );
        }
    }
}

// ---------------------------------------------------------------------------
// Phase 10: inventory slot moves + equip rebroadcast (GSUserInventory.cpp:760
// -> Inventory.cpp:5268 MoveItem; SendUpdateChangeEquippedItem 9370). The
// session runs at level 4 (exp=3900 pre-set before SELECT: the weapon gates
// are UseLevel 4 / 6) with debug-bought test items (bDebug waives ED and the
// seller gate exactly like Inventory.cpp PrepareBuy).
static void Test_P10_Equip()
{
    printf( "\n[P10] slot moves + equip (field + room rebroadcast)\n" );
    // Clean slate: elsword.db accumulates across runs (debug buys + P4
    // pickups), and leftover rows -- e.g. a second ring from a previous
    // run -- would pollute the equipped-exclusion asserts.
    P5_SqlExec( "DELETE FROM unit_items WHERE unit_uid = "
                "(SELECT unit_uid FROM units WHERE nick='Villager1');" );
    // SELECT caches level from exp (LevelUp ladder: 3900 -> level 4) --
    // must run before P5_EnterField's SELECT_UNIT.
    P5_SqlExec( "UPDATE units SET exp=3900 WHERE nick='Villager1';" );
    SpiType spi = 0;
    int64_t uid = 0;
    int fd = P5_EnterField( "phase2user", "s3cret!", "Villager1", spi, uid );
    if( fd < 0 ) { CHECK( false, "P10 enter field" ); return; }
    KEvent ev;
    bool ok = uid > 0;
    CHECK( ok, "P10 field + unit uid" );

    // --- debug buys: ring 63000 (it3, EP_AC_RING=23 -> NESI slot 17),
    // necklace 64000 (EP_AC_NECKLESS=24 -> slot 18), weapons 2004000
    // (UseLevel 4) and 2006000 (UseLevel 6), plus stack 77000 (PT_QUANTITY
    // cap 100, IT_QUICK -> ST_QUICK_SLOT) bought twice for two rows ---
    int ringC = -1, ringS = -1, neckC = -1, neckS = -1;
    int w4C = -1, w4S = -1, w6C = -1, w6S = -1;
    int stC = -1, stS1 = -1, stS2 = -1;
    int64_t ringUid = 0, neckUid = 0, stUid1 = 0, stUid2 = 0;
    {
        KEGS_BUY_ED_ITEM_REQ req;
        req.m_bDebug = true;
        req.m_sPeriod = 0;
        req.m_mapItem[63000] = 1;
        req.m_mapItem[64000] = 1;
        req.m_mapItem[2004000] = 1;
        req.m_mapItem[2006000] = 1;
        req.m_mapItem[77000] = 100;   // units -> one qty100 stack row
        KEvent q;
        q.SetData( PI_GS_USER, nullptr, EGS_BUY_ED_ITEM_REQ, req );
        ok = SendEvent( fd, spi, q ) &&
             RecvUntil( fd, spi, EGS_BUY_ED_ITEM_ACK, &ev );
        CHECK( ok, "P10 debug BUY ACK" );
        if( ok )
        {
            KSerializer ks;
            ks.BeginReading( &ev.m_kbuff );
            KEGS_BUY_ED_ITEM_ACK ack;
            ks.Get( ack );
            ks.EndReading();
            CHECK( ack.m_iOK == 0 && ack.m_vecInventorySlotInfo.size() == 5,
                   "P10 BUY vec==5 (debug)" );
            for( const auto& it : ack.m_vecInventorySlotInfo )
            {
                const int iid = it.m_kItemInfo.m_iItemID;
                if( iid == 63000 ) {
                    ringC = it.m_cSlotCategory; ringS = it.m_sSlotID;
                    ringUid = it.m_iItemUID;
                } else if( iid == 64000 ) {
                    neckC = it.m_cSlotCategory; neckS = it.m_sSlotID;
                    neckUid = it.m_iItemUID;
                } else if( iid == 2004000 ) {
                    w4C = it.m_cSlotCategory; w4S = it.m_sSlotID;
                } else if( iid == 2006000 ) {
                    w6C = it.m_cSlotCategory; w6S = it.m_sSlotID;
                } else if( iid == 77000 ) {
                    stC = it.m_cSlotCategory; stS1 = it.m_sSlotID;
                    stUid1 = it.m_iItemUID;
                }
            }
            CHECK( ringS >= 0 && neckS >= 0 && w4S >= 0 && w6S >= 0 &&
                   stS1 >= 0, "P10 BUY slots assigned" );
        }
        // second stack row (fresh InsertNewItem: no cross-row merge)
        req.m_mapItem.clear();
        req.m_mapItem[77000] = 100;   // units -> fresh qty100 row (cap)
        KEvent q2;
        q2.SetData( PI_GS_USER, nullptr, EGS_BUY_ED_ITEM_REQ, req );
        ok = SendEvent( fd, spi, q2 ) &&
             RecvUntil( fd, spi, EGS_BUY_ED_ITEM_ACK, &ev );
        CHECK( ok, "P10 debug BUY stack#2 ACK" );
        if( ok )
        {
            KSerializer ks;
            ks.BeginReading( &ev.m_kbuff );
            KEGS_BUY_ED_ITEM_ACK ack;
            ks.Get( ack );
            ks.EndReading();
            CHECK( ack.m_iOK == 0 && ack.m_vecInventorySlotInfo.size() == 1,
                   "P10 BUY stack#2 vec==1" );
            if( !ack.m_vecInventorySlotInfo.empty() )
            {
                stS2 = ack.m_vecInventorySlotInfo[0].m_sSlotID;
                stUid2 = ack.m_vecInventorySlotInfo[0].m_iItemUID;
            }
            CHECK( stS2 >= 0 && stS2 != stS1, "P10 stack#2 slot" );
        }
    }
    if( !ok ) { ::close( fd ); return; }

    std::vector<KInventoryItemInfo> lastVec;
    auto changeSlot = [&]( int fc, int fs, int tc, int ts ) -> bool {
        KEGS_CHANGE_INVENTORY_SLOT_ITEM_REQ req;
        req.m_cFromSlotType = (char)fc;
        req.m_iFromSlotID = fs;
        req.m_cToSlotType = (char)tc;
        req.m_iToSlotID = ts;
        KEvent q;
        q.SetData( PI_GS_USER, nullptr,
                   EGS_CHANGE_INVENTORY_SLOT_ITEM_REQ, req );
        if( !SendEvent( fd, spi, q ) ) return false;
        if( !RecvEvent( fd, spi, ev ) ||
            ev.m_usEventID != EGS_CHANGE_INVENTORY_SLOT_ITEM_ACK )
            return false;
        KSerializer ks;
        ks.BeginReading( &ev.m_kbuff );
        KEGS_CHANGE_INVENTORY_SLOT_ITEM_ACK ack;
        ks.Get( ack );
        ks.EndReading();
        lastVec = ack.m_vecInventorySlotInfo;
        return true;
    };
    auto recvFieldNot = [&]( int64_t& outUid,
                             std::vector<KInventoryItemInfo>& outVec,
                             int& outTitle ) -> bool {
        if( !RecvEvent( fd, spi, ev ) ||
            ev.m_usEventID != EGS_CHANGE_EQUIPPED_ITEM_IN_FIELD_NOT )
            return false;
        KSerializer ks;
        ks.BeginReading( &ev.m_kbuff );
        KEGS_CHANGE_EQUIPPED_ITEM_IN_FIELD_NOT n;
        ks.Get( n );
        ks.EndReading();
        outUid = n.m_iUnitUID;
        outVec = n.m_vecInventorySlotInfo;
        outTitle = n.m_iEquippedTitleID;
        return true;
    };

    // --- equip ring -> ACK vec [source emptied, moved into E_EQUIP 17]
    // + FIELD NOT (self included) ---
    int64_t nUid = 0;
    int nTitle = -1;
    std::vector<KInventoryItemInfo> nVec;
    ok = changeSlot( ringC, ringS, 9 /* ST_E_EQUIP */,
                     17 /* NESI_AC_RING */ );
    CHECK( ok && lastVec.size() == 2 &&
           lastVec[0].m_iItemUID == 0 &&
           lastVec[0].m_cSlotCategory == ringC &&
           lastVec[0].m_sSlotID == ringS &&
           lastVec[1].m_iItemUID == ringUid &&
           lastVec[1].m_cSlotCategory == 9 &&
           lastVec[1].m_sSlotID == 17,
           "P10 equip ring ACK (empty src + E_EQUIP slot)" );
    ok = recvFieldNot( nUid, nVec, nTitle );
    CHECK( ok && nUid == uid && nVec.size() == 1 &&
           nVec[0].m_iItemUID == ringUid &&
           nVec[0].m_cSlotCategory == 9 && nTitle == 0,
           "P10 FIELD NOT carries the E_EQUIP slot (self)" );

    // --- GET_MY_INVENTORY: equipped ring excluded from the E_EQUIP cat
    // NOTs (original skips ST_E_EQUIP), neck echoes usageType=periodType
    // (0) and m_sPeriod=0 (remaining period of a normal item) ---
    {
        std::vector<unsigned> seen;
        std::vector<KEvent> seenAll;
        ok = SendSimple( fd, spi, EGS_GET_MY_INVENTORY_REQ ) &&
             RecvUntil( fd, spi, EGS_GET_MY_INVENTORY_ACK, &ev,
                        &seen, &seenAll );
        CHECK( ok, "P10 GET_MY_INVENTORY after equip" );
        bool ringGone = true, noEquipCat = true, usageOk = false;
        for( const auto& e : seenAll )
        {
            if( e.m_usEventID != EGS_SELECT_UNIT_INVENTORY_INFO_NOT )
                continue;
            KSerializer nks;
            nks.BeginReading( &e.m_kbuff );
            KEGS_SELECT_UNIT_INVENTORY_INFO_NOT n;
            nks.Get( n );
            nks.EndReading();
            if( n.m_iSlotCategory == 9 /* ST_E_EQUIP */ )
                noEquipCat = false;
            for( const auto& kv : n.m_mapItem )
            {
                const auto& info = kv.second;
                if( info.m_kItemInfo.m_iItemID == 63000 )
                    ringGone = false;
                if( info.m_kItemInfo.m_iItemID == 64000 )
                    usageOk = ( info.m_kItemInfo.m_cUsageType == 0 &&
                                info.m_kItemInfo.m_sPeriod == 0 );
            }
        }
        CHECK( ringGone, "P10 equipped ring excluded from inventory NOTs" );
        CHECK( noEquipCat, "P10 GET skips the E_EQUIP category NOT" );
        CHECK( usageOk, "P10 usageType==periodType(0), m_sPeriod==0" );
    }

    // --- unequip back -> ACK + FIELD NOT (empty E_EQUIP slot entry) ---
    ok = changeSlot( 9, 17, ringC, ringS );
    CHECK( ok && lastVec.size() == 2 && lastVec[0].m_iItemUID == 0 &&
           lastVec[0].m_cSlotCategory == 9 &&
           lastVec[1].m_iItemUID == ringUid &&
           lastVec[1].m_cSlotCategory == ringC,
           "P10 unequip ring ACK" );
    ok = recvFieldNot( nUid, nVec, nTitle );
    CHECK( ok && nUid == uid && nVec.size() == 1 &&
           nVec[0].m_iItemUID == 0 && nVec[0].m_cSlotCategory == 9,
           "P10 FIELD NOT for emptied E_EQUIP slot" );

    // --- level gate: UseLevel 6 weapon vs level-4 unit -> empty ACK ---
    ok = changeSlot( w6C, w6S, 9, 9 /* NESI_WEAPON_HAND */ );
    CHECK( ok && lastVec.empty(), "P10 level-6 weapon rejected (empty ACK)" );

    // --- weapon equip at level 4 passes UseLevel + ONE_UNIT class gate ---
    ok = changeSlot( w4C, w4S, 9, 9 );
    CHECK( ok && lastVec.size() == 2 && lastVec[1].m_cSlotCategory == 9 &&
           lastVec[1].m_sSlotID == 9,
           "P10 level-4 weapon equips" );
    ok = recvFieldNot( nUid, nVec, nTitle );
    CHECK( ok && nVec.size() == 1 && nVec[0].m_cSlotCategory == 9 &&
           nVec[0].m_iItemUID > 0,
           "P10 weapon FIELD NOT" );
    ok = changeSlot( 9, 9, w4C, w4S );   // unequip for later asserts
    CHECK( ok && lastVec.size() == 2, "P10 weapon unequip ACK" );
    ok = recvFieldNot( nUid, nVec, nTitle );
    CHECK( ok, "P10 weapon unequip FIELD NOT" );

    // --- wrong slot: ring -> weapon NESI slot -> EP mismatch, empty ACK
    // (also proves no stray NOT is queued: the ACK must arrive next) ---
    ok = changeSlot( ringC, ringS, 9, 9 );
    CHECK( ok && lastVec.empty(),
           "P10 ring->weapon slot rejected (empty ACK)" );

    // --- swap ring <-> necklace (both ST_ACCESSORY): positions exchange,
    // vec = [from-slot now holds neck, to-slot now holds ring] ---
    ok = changeSlot( ringC, ringS, neckC, neckS );
    CHECK( ok && lastVec.size() == 2 &&
           lastVec[0].m_iItemUID == neckUid &&
           lastVec[0].m_sSlotID == ringS &&
           lastVec[1].m_iItemUID == ringUid &&
           lastVec[1].m_sSlotID == neckS,
           "P10 swap ring/neck (positions exchanged)" );

    // --- stack merge: move stack#2 onto stack#1 (same id, PT_QUANTITY,
    // cap 100). Fresh rows are both full (100), so partial them first via
    // sqlite (standing in for prior sell/consume): dst 50, src 1 ->
    // increased=1, src hits 0 -> row deleted, dst=51, vec=[empty src, dst] ---
    {
        char sql[192];
        snprintf( sql, sizeof(sql),
                  "UPDATE unit_items SET quantity=50 WHERE item_uid=%lld;"
                  "UPDATE unit_items SET quantity=1 WHERE item_uid=%lld;",
                  (long long)stUid1, (long long)stUid2 );
        CHECK( P5_SqlExec( sql ), "P10 partial stacks via sqlite" );
        ok = changeSlot( stC, stS2, stC, stS1 );
        CHECK( ok && lastVec.size() == 2 &&
               lastVec[0].m_iItemUID == 0 && lastVec[0].m_sSlotID == stS2 &&
               lastVec[1].m_iItemUID == stUid1 &&
               lastVec[1].m_sSlotID == stS1 &&
               lastVec[1].m_kItemInfo.m_iQuantity == 51,
               "P10 stack merge (src deleted, dst qty==51)" );
    }

    // --- ROOM rebroadcast: tutorial room (RT_DUNGEON) ---
    {
        KEGS_CREATE_TUTORIAL_ROOM_REQ creq{};
        // KRoomInfo() defaults m_RoomType to -1; the tutorial entry is a
        // dungeon room (RT_DUNGEON=1) -- the ROOM NOT filter needs it.
        creq.m_RoomInfo.m_RoomType = 1;
        creq.m_RoomInfo.m_iDungeonID = 30040;
        creq.m_RoomInfo.m_DifficultyLevel = 0;
        KEvent q;
        q.SetData( PI_GS_USER, nullptr, EGS_CREATE_TUTORIAL_ROOM_REQ, creq );
        ok = SendEvent( fd, spi, q ) &&
             RecvUntil( fd, spi, EGS_CREATE_TUTORIAL_ROOM_ACK, &ev );
        CHECK( ok, "P10 CREATE_TUTORIAL ACK" );
        if( ok )
        {
            // ring now lives at neckS (after the swap)
            ok = changeSlot( neckC, neckS, 9, 17 );
            CHECK( ok && lastVec.size() == 2, "P10 room equip ACK" );
            ok = RecvEvent( fd, spi, ev ) &&
                 ev.m_usEventID == EGS_CHANGE_EQUIPPED_ITEM_IN_ROOM_NOT;
            CHECK( ok, "P10 ROOM NOT after equip" );
            if( ok )
            {
                KSerializer ks;
                ks.BeginReading( &ev.m_kbuff );
                KEGS_CHANGE_EQUIPPED_ITEM_IN_ROOM_NOT n;
                ks.Get( n );
                ks.EndReading();
                CHECK( n.m_cChangeEquippedPacketType ==
                           KEGS_CHANGE_EQUIPPED_ITEM_IN_ROOM_NOT::
                               CEPT_CHANGE_EQUIP &&
                       n.m_UnitUID == uid &&
                       n.m_vecInventorySlotInfo.size() == 1 &&
                       n.m_vecInventorySlotInfo[0].m_cSlotCategory == 9 &&
                       n.m_vecInventorySlotInfo[0].m_iItemUID == ringUid &&
                       n.m_kGameStat.m_iBaseHP > 0 &&
                       n.m_iEquippedTitleID == 0,
                       "P10 ROOM NOT payload (CEPT, uid, stat, title0)" );
            }
            ok = changeSlot( 9, 17, neckC, neckS );
            CHECK( ok && lastVec.size() == 2, "P10 room unequip ACK" );
            ok = RecvEvent( fd, spi, ev ) &&
                 ev.m_usEventID == EGS_CHANGE_EQUIPPED_ITEM_IN_ROOM_NOT;
            CHECK( ok, "P10 ROOM NOT after unequip" );
        }
        KEGS_LEAVE_ROOM_REQ lreq{};
        KEvent q2;
        q2.SetData( PI_GS_USER, nullptr, EGS_LEAVE_ROOM_REQ, lreq );
        ok = SendEvent( fd, spi, q2 ) &&
             RecvUntil( fd, spi, EGS_LEAVE_ROOM_ACK, &ev );
        CHECK( ok, "P10 LEAVE_ROOM ACK" );
    }

    ::close( fd );
    printf( "[P10] done\n" );
}

// ---------------------------------------------------------------------------
// Phase 11: equipped-item stat bonuses (KInventory::GetEquippedStat +
// CXSLCharacterStatTable::CalcCommonItemStat). Every ROOM NOT carries the
// FULL stat block, so the equip contribution is the exact delta between an
// equipped and an unequipped NOT -- no need to know the character's base.
// Goldens: ring 63000 = flat HP+1200; common weapon 10040201 (rel 7/4/4,
// EP_WEAPON_HAND, UT_ARME first job -> A == B) = AtkP+393 / AtkM+535 via
// CalcAtkDefStat/CalcHPStat; flat weapon 2004000 = AtkP+209 / AtkM+285.
static void Test_P11_Stat()
{
    printf( "\n[P11] equipped stat bonuses (flat + common item paths)\n" );
    // fresh inventory so leftover P10 rows cannot skew the deltas
    P5_SqlExec( "DELETE FROM unit_items WHERE unit_uid = "
                "(SELECT unit_uid FROM units WHERE nick='Villager1');" );
    P5_SqlExec( "UPDATE units SET exp=3900 WHERE nick='Villager1';" );
    SpiType spi = 0;
    int64_t uid = 0;
    int fd = P5_EnterField( "phase2user", "s3cret!", "Villager1", spi, uid );
    if( fd < 0 ) { CHECK( false, "P11 enter field" ); return; }
    KEvent ev;
    bool ok = uid > 0;
    CHECK( ok, "P11 field + unit uid" );

    int ringC = -1, ringS = -1, cwC = -1, cwS = -1, fwC = -1, fwS = -1;
    {
        KEGS_BUY_ED_ITEM_REQ req;
        req.m_bDebug = true;
        req.m_sPeriod = 0;
        req.m_mapItem[63000] = 1;       // ring: flat m_Stat HP 1200
        req.m_mapItem[10040201] = 1;    // common weapon (rel 7/4/4)
        req.m_mapItem[2004000] = 1;     // flat weapon atk 209 / 285
        KEvent q;
        q.SetData( PI_GS_USER, nullptr, EGS_BUY_ED_ITEM_REQ, req );
        ok = SendEvent( fd, spi, q ) &&
             RecvUntil( fd, spi, EGS_BUY_ED_ITEM_ACK, &ev );
        CHECK( ok, "P11 debug BUY ACK" );
        if( ok )
        {
            KSerializer ks;
            ks.BeginReading( &ev.m_kbuff );
            KEGS_BUY_ED_ITEM_ACK ack;
            ks.Get( ack );
            ks.EndReading();
            CHECK( ack.m_iOK == 0 && ack.m_vecInventorySlotInfo.size() == 3,
                   "P11 BUY vec==3 (debug)" );
            for( const auto& it : ack.m_vecInventorySlotInfo )
            {
                const int iid = it.m_kItemInfo.m_iItemID;
                if( iid == 63000 ) {
                    ringC = it.m_cSlotCategory; ringS = it.m_sSlotID;
                } else if( iid == 10040201 ) {
                    cwC = it.m_cSlotCategory; cwS = it.m_sSlotID;
                } else if( iid == 2004000 ) {
                    fwC = it.m_cSlotCategory; fwS = it.m_sSlotID;
                }
            }
            CHECK( ringS >= 0 && cwS >= 0 && fwS >= 0,
                   "P11 BUY slots assigned" );
        }
    }
    if( !ok ) { ::close( fd ); return; }

    auto changeSlot = [&]( int fc, int fs, int tc, int ts ) -> bool {
        KEGS_CHANGE_INVENTORY_SLOT_ITEM_REQ req;
        req.m_cFromSlotType = (char)fc;
        req.m_iFromSlotID = fs;
        req.m_cToSlotType = (char)tc;
        req.m_iToSlotID = ts;
        KEvent q;
        q.SetData( PI_GS_USER, nullptr,
                   EGS_CHANGE_INVENTORY_SLOT_ITEM_REQ, req );
        return SendEvent( fd, spi, q ) &&
               RecvEvent( fd, spi, ev ) &&
               ev.m_usEventID == EGS_CHANGE_INVENTORY_SLOT_ITEM_ACK;
    };
    auto roomStat = [&]( KStat& out ) -> bool {
        if( !RecvEvent( fd, spi, ev ) ||
            ev.m_usEventID != EGS_CHANGE_EQUIPPED_ITEM_IN_ROOM_NOT )
            return false;
        KSerializer ks;
        ks.BeginReading( &ev.m_kbuff );
        KEGS_CHANGE_EQUIPPED_ITEM_IN_ROOM_NOT n;
        ks.Get( n );
        ks.EndReading();
        out = n.m_kGameStat;
        return true;
    };

    // ---- tutorial room (RT_DUNGEON) ----
    {
        KEGS_CREATE_TUTORIAL_ROOM_REQ creq{};
        creq.m_RoomInfo.m_RoomType = 1;
        creq.m_RoomInfo.m_iDungeonID = 30040;
        creq.m_RoomInfo.m_DifficultyLevel = 0;
        KEvent q;
        q.SetData( PI_GS_USER, nullptr, EGS_CREATE_TUTORIAL_ROOM_REQ, creq );
        ok = SendEvent( fd, spi, q ) &&
             RecvUntil( fd, spi, EGS_CREATE_TUTORIAL_ROOM_ACK, &ev );
        CHECK( ok, "P11 CREATE_TUTORIAL ACK" );
    }
    if( !ok ) { ::close( fd ); return; }

    KStat sRingOn, sBase, sCwOn, sCwOff, sFwOn, sFwOff;

    // ring: flat HP +1200, no atk/def
    ok = changeSlot( ringC, ringS, 9, 17 ) && roomStat( sRingOn );
    CHECK( ok, "P11 ring equip NOT" );
    ok = changeSlot( 9, 17, ringC, ringS ) && roomStat( sBase );
    CHECK( ok, "P11 ring unequip NOT (base)" );
    CHECK( sRingOn.m_iBaseHP - sBase.m_iBaseHP == 1200,
           "P11 ring flat m_Stat: HP +1200" );
    CHECK( sRingOn.m_iAtkPhysic == sBase.m_iAtkPhysic &&
           sRingOn.m_iAtkMagic == sBase.m_iAtkMagic &&
           sRingOn.m_iDefPhysic == sBase.m_iDefPhysic &&
           sRingOn.m_iDefMagic == sBase.m_iDefMagic,
           "P11 ring contributes no atk/def" );

    // common weapon: CalcCommonItemStat golden (A==B first job)
    ok = changeSlot( cwC, cwS, 9, 9 ) && roomStat( sCwOn );
    CHECK( ok, "P11 common weapon equip NOT" );
    CHECK( sCwOn.m_iAtkPhysic - sBase.m_iAtkPhysic == 393,
           "P11 common weapon AtkP +393 (CalcAtkDefStat golden)" );
    CHECK( sCwOn.m_iAtkMagic - sBase.m_iAtkMagic == 535,
           "P11 common weapon AtkM +535 (CalcAtkDefStat golden)" );
    CHECK( sCwOn.m_iBaseHP == sBase.m_iBaseHP &&
           sCwOn.m_iDefPhysic == sBase.m_iDefPhysic &&
           sCwOn.m_iDefMagic == sBase.m_iDefMagic,
           "P11 common weapon HP/def deltas 0 (rel 0 + C=0 slots)" );
    // D11-3 (Phase 20): enchant rate table (EnchantTable SetEnchantRate
    // lv1=1.03) scales the pre-rate base stat (Inventory.cpp:2364):
    // (int)(393*1.03)=404, (int)(535*1.03)=551; enchant 0 restores the
    // rate-1 golden above.
    {
        KStat sE1, sE0;
        P5_SqlExec( "UPDATE unit_items SET enchant_level=1 WHERE item_id="
                    "10040201 AND unit_uid=(SELECT unit_uid FROM units "
                    "WHERE nick='Villager1');" );
        ok = changeSlot( 9, 9, cwC, cwS ) && roomStat( sE1 ) &&
             changeSlot( cwC, cwS, 9, 9 ) && roomStat( sE1 );
        CHECK( ok, "P11 enchant1 re-equip NOT" );
        CHECK( sE1.m_iAtkPhysic - sBase.m_iAtkPhysic == 404 &&
               sE1.m_iAtkMagic - sBase.m_iAtkMagic == 551 &&
               sE1.m_iBaseHP == sBase.m_iBaseHP,
               "P11 enchant1 rate 1.03: AtkP +404 / AtkM +551" );
        P5_SqlExec( "UPDATE unit_items SET enchant_level=0 WHERE item_id="
                    "10040201 AND unit_uid=(SELECT unit_uid FROM units "
                    "WHERE nick='Villager1');" );
        ok = changeSlot( 9, 9, cwC, cwS ) && roomStat( sE0 ) &&
             changeSlot( cwC, cwS, 9, 9 ) && roomStat( sE0 );
        CHECK( ok && sE0.m_iAtkPhysic - sBase.m_iAtkPhysic == 393 &&
               sE0.m_iAtkMagic - sBase.m_iAtkMagic == 535,
               "P11 enchant0 restores rate-1 golden (393/535)" );
    }
    ok = changeSlot( 9, 9, cwC, cwS ) && roomStat( sCwOff );
    CHECK( ok && sCwOff.m_iBaseHP == sBase.m_iBaseHP &&
           sCwOff.m_iAtkPhysic == sBase.m_iAtkPhysic &&
           sCwOff.m_iAtkMagic == sBase.m_iAtkMagic &&
           sCwOff.m_iDefPhysic == sBase.m_iDefPhysic &&
           sCwOff.m_iDefMagic == sBase.m_iDefMagic,
           "P11 common weapon unequip restores base" );

    // flat weapon
    ok = changeSlot( fwC, fwS, 9, 9 ) && roomStat( sFwOn );
    CHECK( ok, "P11 flat weapon equip NOT" );
    CHECK( sFwOn.m_iAtkPhysic - sBase.m_iAtkPhysic == 209 &&
           sFwOn.m_iAtkMagic - sBase.m_iAtkMagic == 285 &&
           sFwOn.m_iBaseHP == sBase.m_iBaseHP &&
           sFwOn.m_iDefPhysic == sBase.m_iDefPhysic &&
           sFwOn.m_iDefMagic == sBase.m_iDefMagic,
           "P11 flat weapon m_Stat: AtkP +209 / AtkM +285" );
    // D11-3 (Phase 20): second table row -- lv2 = 1.06:
    // (int)(209*1.06)=221, (int)(285*1.06)=302; back to enchant 0 before
    // the existing unequip assert.
    {
        KStat sE2, sE0;
        P5_SqlExec( "UPDATE unit_items SET enchant_level=2 WHERE item_id="
                    "2004000 AND unit_uid=(SELECT unit_uid FROM units "
                    "WHERE nick='Villager1');" );
        ok = changeSlot( 9, 9, fwC, fwS ) && roomStat( sE2 ) &&
             changeSlot( fwC, fwS, 9, 9 ) && roomStat( sE2 );
        CHECK( ok, "P11 enchant2 re-equip NOT" );
        CHECK( sE2.m_iAtkPhysic - sBase.m_iAtkPhysic == 221 &&
               sE2.m_iAtkMagic - sBase.m_iAtkMagic == 302,
               "P11 enchant2 rate 1.06: AtkP +221 / AtkM +302" );
        P5_SqlExec( "UPDATE unit_items SET enchant_level=0 WHERE item_id="
                    "2004000 AND unit_uid=(SELECT unit_uid FROM units "
                    "WHERE nick='Villager1');" );
        ok = changeSlot( 9, 9, fwC, fwS ) && roomStat( sE0 ) &&
             changeSlot( fwC, fwS, 9, 9 ) && roomStat( sE0 );
        CHECK( ok && sE0.m_iAtkPhysic - sBase.m_iAtkPhysic == 209 &&
               sE0.m_iAtkMagic - sBase.m_iAtkMagic == 285,
               "P11 enchant0 restores flat golden (209/285)" );
    }
    ok = changeSlot( 9, 9, fwC, fwS ) && roomStat( sFwOff );
    CHECK( ok && sFwOff.m_iAtkPhysic == sBase.m_iAtkPhysic &&
           sFwOff.m_iAtkMagic == sBase.m_iAtkMagic,
           "P11 flat weapon unequip restores base" );

    KEGS_LEAVE_ROOM_REQ lreq{};
    KEvent q2;
    q2.SetData( PI_GS_USER, nullptr, EGS_LEAVE_ROOM_REQ, lreq );
    ok = SendEvent( fd, spi, q2 ) &&
         RecvUntil( fd, spi, EGS_LEAVE_ROOM_ACK, &ev );
    CHECK( ok, "P11 LEAVE_ROOM ACK" );

    ::close( fd );
    printf( "[P11] done\n" );
}

// ---------------------------------------------------------------------------
// Phase 12: EGS_SOCKET_ITEM_REQ (insert socket).
static std::string P12_SqlSocket( const char* nick, int itemId )
{
    sqlite3* db = nullptr;
    if( sqlite3_open( "elsword.db", &db ) != SQLITE_OK )
        return "?";
    std::string out;
    sqlite3_stmt* st = nullptr;
    if( sqlite3_prepare_v2( db,
            "SELECT item_socket FROM unit_items WHERE item_id=? AND unit_uid="
            "(SELECT unit_uid FROM units WHERE nick=?)", -1, &st,
            nullptr ) == SQLITE_OK )
    {
        sqlite3_bind_int( st, 1, itemId );
        sqlite3_bind_text( st, 2, nick, -1, SQLITE_TRANSIENT );
        if( sqlite3_step( st ) == SQLITE_ROW )
        {
            const char* s = (const char*)sqlite3_column_text( st, 0 );
            out = s ? s : "";
        }
        sqlite3_finalize( st );
    }
    sqlite3_close( db );
    return out;
}

// GetSocketOptionStat port: expected stat delta for one socket option list
// (levelLinked=false for every weapon-pool option at enchant 4 -- verified
// against the generated tables -- and dungeon/pvp gates all clear).
struct P12Delta { long hp, atkP, atkM, defP, defM; };
static P12Delta P12_SocketDelta( const std::vector<int>& vec, bool dungeon,
                                 int itemLevel, float& hpRate )
{
    P12Delta d{ 0, 0, 0, 0, 0 };
    const int hpOne = itemLevel <= 0 ? 0 : 100 + 15 * ( itemLevel - 1 );
    for( int id : vec )
    {
        if( id == 0 )
            continue;
        const Phase12::SocketDataRow* sd = Phase12::FindSocketData( id );
        if( !sd )
            continue;
        if( sd->dungeonOnly && !dungeon )
            continue;
        if( sd->pvpOnly && dungeon )
            continue;
        float inc = sd->incHP;
        if( hpRate + inc > 0.5f )
            inc = 0.5f - hpRate;
        hpRate += inc;
        d.hp += (long)(int)( ( inc + 0.0005f ) * 100 ) * hpOne;
        const int mult = sd->levelLinked ? itemLevel + sd->addLevel : 1;
        d.hp   += (long)(int)( sd->stat[0] * mult );
        d.atkP += (long)(int)( sd->stat[1] * mult );
        d.atkM += (long)(int)( sd->stat[2] * mult );
        d.defP += (long)(int)( sd->stat[3] * mult );
        d.defM += (long)(int)( sd->stat[4] * mult );
    }
    return d;
}

// Phase 12 acceptance (fixtures verified against the client Item.lua
// m_vecSocketOption + OptionItemData):
//   shop carries no socket-option items -> every item is bought through the
//   m_bDebug gate; weapon 10040201 (RARE -> 2 sockets, common stats 393/535),
//   stone 109945 (PT_QUANTITY=100), accessories 30165 (FACE3, flat def 30/30
//   + option 2301 HP rate 0.01), 30177 (BODY, flat atk 3/3 def 18/18 +
//   2302 rate 0.02) and 30186 (ARM, flat atk -15/-15 def 10/10 + 2306 rate
//   0.06). All three equippable at unit level 4 (useLevel 0) -> hpOnePoint
//   = 145; combined socket HP = (1+2+6)*145 = 1305 through the shared
//   fTotalIncHPRate accumulator. (Templet options 2601/2602 on the old
//   30169/30167 fixtures are all-zero no-ops -- verified from Item.lua.)
static void Test_P12_Sockets()
{
    printf( "\n[P12] socket insert (EGS_SOCKET_ITEM_REQ) + socket stat\n" );
    P5_SqlExec( "DELETE FROM unit_items WHERE unit_uid = "
                "(SELECT unit_uid FROM units WHERE nick='Villager1');" );
    P5_SqlExec( "UPDATE units SET exp=3900 WHERE nick='Villager1';" );
    // P5b leaves ed=950; the insert chain costs 336 + 1008 (occupied slot
    // x3) -> top up so both rolls clear the ED gate (394 otherwise).
    P5_SqlExec( "UPDATE units SET ed=100000 WHERE nick='Villager1';" );

    SpiType spi = 0;
    int64_t uid = 0;
    int fd = P5_EnterField( "phase2user", "s3cret!", "Villager1", spi, uid );
    if( fd < 0 ) { CHECK( false, "P12 enter field" ); return; }
    KEvent ev;
    bool ok = uid > 0;
    CHECK( ok, "P12 field + unit uid" );

    // --- buy: weapon + stone + two accessories (debug gate, price 0) ---
    KEGS_BUY_ED_ITEM_REQ buy{};
    buy.m_bDebug = true;
    buy.m_sPeriod = 0;
    buy.m_mapItem[10040201] = 1;   // RARE weapon, 2 sockets
    buy.m_mapItem[109945] = 100;   // units -> one qty100 stack
    // accessory fixtures (verified against Item.lua m_vecSocketOption):
    // 30165 FACE3 ep19->slot13: flat defP/defM 30 + opt2301 HP rate 0.01
    // 30177 BODY  ep20->slot14: flat atk 3/3 def 18/18 + opt2302 rate 0.02
    // 30186 ARM   ep22->slot16: flat atk -15/-15 def 10/10 + opt2306 0.06
    buy.m_mapItem[30165] = 1;
    buy.m_mapItem[30177] = 1;
    buy.m_mapItem[30186] = 1;
    {
        KEvent q;
        q.SetData( PI_GS_USER, nullptr, EGS_BUY_ED_ITEM_REQ, buy );
        ok = SendEvent( fd, spi, q ) &&
             RecvUntil( fd, spi, EGS_BUY_ED_ITEM_ACK, &ev );
        CHECK( ok, "P12 BUY ack" );
        KEGS_BUY_ED_ITEM_ACK b_ack;
        KSerializer ks;
        ks.BeginReading( &ev.m_kbuff );
        ks.Get( b_ack );
        ks.EndReading();
        CHECK( b_ack.m_iOK == 0 &&
               b_ack.m_vecInventorySlotInfo.size() == 5,
               "P12 BUY vec==5" );
        const long long ed0 = b_ack.m_iED;
        long long uidW = -1, uidS = -1, uidA = -1, uidB = -1, uidC = -1;
        int wC = -1, sC = -1, aC = -1, bC = -1, cC = -1;
        int wS = -1, aS = -1, bS = -1, cS = -1;
        for( const auto& it : b_ack.m_vecInventorySlotInfo )
        {
            switch( it.m_kItemInfo.m_iItemID )
            {
            case 10040201:
                uidW = it.m_iItemUID; wC = it.m_cSlotCategory;
                wS = it.m_sSlotID; break;
            case 109945:
                uidS = it.m_iItemUID; sC = it.m_cSlotCategory; break;
            case 30165:
                uidA = it.m_iItemUID; aC = it.m_cSlotCategory;
                aS = it.m_sSlotID; break;
            case 30177:
                uidB = it.m_iItemUID; bC = it.m_cSlotCategory;
                bS = it.m_sSlotID; break;
            case 30186:
                uidC = it.m_iItemUID; cC = it.m_cSlotCategory;
                cS = it.m_sSlotID; break;
            default: break;
            }
        }
        // SuitableCategory: weapon->1, accessory->2, special->4; map order
        // (30165 < 30177 < 30186) -> accessory slots (2,0)/(2,1)/(2,2).
        CHECK( uidW > 0 && uidS > 0 && uidA > 0 && uidB > 0 && uidC > 0 &&
               wC == 1 && sC == 4 && aC == 2 && bC == 2 && cC == 2 &&
               wS == 0 && aS == 0 && bS == 1 && cS == 2,
               "P12 BUY rows (cats 1/4/2/2/2, slots 0/0/0/1/2)" );

        // --- socket request helper ---
        auto sockReq = [&]( int64_t target, int slot, int64_t stone,
                            bool cheat,
                            KEGS_SOCKET_ITEM_ACK& out ) -> bool {
            KEGS_SOCKET_ITEM_REQ req{};
            req.m_iItemUID = target;
            req.m_mapSocketInfo.insert( { slot, stone } );
            req.m_bCheat = cheat;
            KEvent q;
            q.SetData( PI_GS_USER, nullptr, EGS_SOCKET_ITEM_REQ, req );
            if( !SendEvent( fd, spi, q ) || !RecvEvent( fd, spi, ev ) )
                return false;
            if( ev.m_usEventID != EGS_SOCKET_ITEM_ACK )
                return false;
            KSerializer r;
            r.BeginReading( &ev.m_kbuff );
            r.Get( out );
            r.EndReading();
            return true;
        };
        auto sockErr = [&]( int64_t target, int slot, int64_t stone,
                            bool cheat, int expect ) {
            KEGS_SOCKET_ITEM_ACK ack;
            CHECK( sockReq( target, slot, stone, cheat, ack ),
                   "P12 sock req delivered" );
            char b[160];
            snprintf( b, sizeof( b ), "P12 socket err %d == %d",
                      ack.m_iOK, expect );
            CHECK( ack.m_iOK == expect, b );
        };
        auto weaponSockets = [&]( const KEGS_SOCKET_ITEM_ACK& ack,
                                  std::vector<int>& out ) -> bool {
            for( const auto& it : ack.m_vecInventorySlotInfo )
            {
                if( it.m_kItemInfo.m_iItemID == 10040201 )
                {
                    out = it.m_kItemInfo.m_vecItemSocket;
                    return true;
                }
            }
            return false;
        };
        auto stoneQty = [&]( const KEGS_SOCKET_ITEM_ACK& ack ) -> int {
            for( const auto& it : ack.m_vecInventorySlotInfo )
                if( it.m_kItemInfo.m_iItemID == 109945 )
                    return it.m_kItemInfo.m_iQuantity;
            return -1;
        };

        // --- negatives: cheat gate (16), non-stone (395), slot bound (392)
        sockErr( uidW, 0, uidA, true, 16 );    // cheat gate (D-note)
        sockErr( uidW, 0, uidA, false, 395 );  // accessory is not a stone
        sockErr( uidW, 2, uidS, false, 392 );  // RARE weapon -> 2 sockets

        // --- positive #1: empty slot 0 -> cost 336 ---
        {
            KEGS_SOCKET_ITEM_ACK ack;
            CHECK( sockReq( uidW, 0, uidS, false, ack ), "P12 insert#1" );
            CHECK( ack.m_iOK == 0, "P12 insert#1 iOK0" );
            CHECK( ack.m_iED == ed0 - 336, "P12 insert#1 cost 336" );
            std::vector<int> socks;
            CHECK( weaponSockets( ack, socks ) && socks.size() >= 1 &&
                   socks[0] != 0, "P12 insert#1 socket written" );
            if( !socks.empty() && socks[0] != 0 )
            {
                const Phase12::SocketDataRow* sd =
                    Phase12::FindSocketData( socks[0] );
                CHECK( sd != nullptr && sd->type == 1,
                       "P12 option type WEAPON_NORMAL" );
            }
            CHECK( stoneQty( ack ) == 99, "P12 stone 100->99" );
        }
        // --- positive #2: occupied slot -> cost 336*3 = 1008, qty 98 ---
        int opt2 = 0;
        {
            KEGS_SOCKET_ITEM_ACK ack;
            CHECK( sockReq( uidW, 0, uidS, false, ack ), "P12 insert#2" );
            CHECK( ack.m_iOK == 0, "P12 insert#2 iOK0" );
            CHECK( ack.m_iED == ed0 - 336 - 1008, "P12 insert#2 cost 1008" );
            std::vector<int> socks;
            CHECK( weaponSockets( ack, socks ) && socks.size() >= 1 &&
                   socks[0] != 0, "P12 insert#2 socket written" );
            opt2 = socks.empty() ? 0 : socks[0];
            CHECK( stoneQty( ack ) == 98, "P12 stone 99->98" );
        }
        CHECK( opt2 != 0, "P12 final option id" );

        // --- stat phase (P11 pattern: tutorial room + changeSlot NOTs) ---
        {
            KEGS_CREATE_TUTORIAL_ROOM_REQ creq{};
            creq.m_RoomInfo.m_RoomType = 1;
            creq.m_RoomInfo.m_iDungeonID = 30040;
            creq.m_RoomInfo.m_DifficultyLevel = 0;
            KEvent q;
            q.SetData( PI_GS_USER, nullptr, EGS_CREATE_TUTORIAL_ROOM_REQ,
                       creq );
            ok = SendEvent( fd, spi, q ) &&
                 RecvUntil( fd, spi, EGS_CREATE_TUTORIAL_ROOM_ACK, &ev );
            CHECK( ok, "P12 CREATE_TUTORIAL ACK" );
        }
        if( !ok ) { ::close( fd ); return; }

        auto changeSlot = [&]( int fc, int fs, int tc, int ts ) -> bool {
            KEGS_CHANGE_INVENTORY_SLOT_ITEM_REQ req{};
            req.m_cFromSlotType = (char)fc;
            req.m_iFromSlotID = fs;
            req.m_cToSlotType = (char)tc;
            req.m_iToSlotID = ts;
            KEvent q;
            q.SetData( PI_GS_USER, nullptr,
                       EGS_CHANGE_INVENTORY_SLOT_ITEM_REQ, req );
            return SendEvent( fd, spi, q ) && RecvEvent( fd, spi, ev ) &&
                   ev.m_usEventID == EGS_CHANGE_INVENTORY_SLOT_ITEM_ACK;
        };
        auto roomStat = [&]( KStat& out ) -> bool {
            if( !RecvEvent( fd, spi, ev ) ||
                ev.m_usEventID != EGS_CHANGE_EQUIPPED_ITEM_IN_ROOM_NOT )
                return false;
            KSerializer ks;
            ks.BeginReading( &ev.m_kbuff );
            KEGS_CHANGE_EQUIPPED_ITEM_IN_ROOM_NOT n;
            ks.Get( n );
            ks.EndReading();
            out = n.m_kGameStat;
            return true;
        };

        // weapon 10040201 -> NESI_WEAPON_HAND (9); accessory E_EQUIP slots
        // via SuitSlotP10: FACE3(ep19)->13, BODY(ep20)->14, ARM(ep22)->16.
        const int kSlotW = 9, kSlotF3 = 13, kSlotBody = 14, kSlotArm = 16;
        KStat sBase{}, sW0{};
        ok = changeSlot( wC, wS, 9, kSlotW ) && roomStat( sW0 );
        CHECK( ok, "P12 weapon equip NOT (pre-insert)" );
        ok = changeSlot( 9, kSlotW, wC, 0 ) && roomStat( sBase );
        CHECK( ok, "P12 weapon unequip NOT (base)" );
        // P11 regression: common stats as an equip delta (same method).
        CHECK( sW0.m_iAtkPhysic - sBase.m_iAtkPhysic == 393 &&
               sW0.m_iAtkMagic - sBase.m_iAtkMagic == 535 &&
               sW0.m_iBaseHP - sBase.m_iBaseHP == 0 &&
               sW0.m_iDefPhysic - sBase.m_iDefPhysic == 0 &&
               sW0.m_iDefMagic - sBase.m_iDefMagic == 0,
               "P12 weapon pre-insert P11 goldens (delta)" );

        // re-equip: golden = P11 common stats + socket delta of opt2.
        KStat sW1{};
        ok = changeSlot( wC, wS, 9, kSlotW ) && roomStat( sW1 );
        CHECK( ok, "P12 weapon equip NOT (post-insert)" );
        {
            float rate = 0.0f;
            const P12Delta d = P12_SocketDelta( { opt2 }, true, 4, rate );
            char msg[200];
            snprintf( msg, sizeof( msg ),
                      "P12 weapon socket delta (got hp%+d atkP%+d atkM%+d "
                      "defP%+d defM%+d, want hp%+ld atkP%+ld atkM%+ld "
                      "defP%+ld defM%+ld)",
                      sW1.m_iBaseHP - sBase.m_iBaseHP,
                      sW1.m_iAtkPhysic - sBase.m_iAtkPhysic,
                      sW1.m_iAtkMagic - sBase.m_iAtkMagic,
                      sW1.m_iDefPhysic - sBase.m_iDefPhysic,
                      sW1.m_iDefMagic - sBase.m_iDefMagic,
                      d.hp, 393 + d.atkP, 535 + d.atkM, d.defP, d.defM );
            CHECK( sW1.m_iBaseHP - sBase.m_iBaseHP == d.hp &&
                   sW1.m_iAtkPhysic - sBase.m_iAtkPhysic == 393 + d.atkP &&
                   sW1.m_iAtkMagic - sBase.m_iAtkMagic == 535 + d.atkM &&
                   sW1.m_iDefPhysic - sBase.m_iDefPhysic == d.defP &&
                   sW1.m_iDefMagic - sBase.m_iDefMagic == d.defM, msg );
        }
        ok = changeSlot( 9, kSlotW, wC, 0 ) && roomStat( sBase );
        CHECK( ok, "P12 weapon unequip NOT (base 2)" );

        // --- three accessories equippable at once: flat m_Stat + templet
        // socket HP-rate options through the SHARED fTotalIncHPRate ---
        //   30165: defP/defM +30, opt2301 (0.01 -> 1 * 145 HP)
        //   30177: atkP/atkM +3, defP/defM +18, opt2302 (0.02 -> 2 * 145)
        //   30186: atkP/atkM -15, defP/defM +10, opt2306 (0.06 -> 6 * 145)
        //   combined: HP +1305, atkP/atkM -12, defP/defM +58
        KStat sAcc{};
        ok = changeSlot( aC, aS, 9, kSlotF3 ) && roomStat( sAcc );
        CHECK( ok, "P12 30165 equip NOT" );
        ok = changeSlot( bC, bS, 9, kSlotBody ) && roomStat( sAcc );
        CHECK( ok, "P12 30177 equip NOT" );
        ok = changeSlot( cC, cS, 9, kSlotArm ) && roomStat( sAcc );
        CHECK( ok, "P12 30186 equip NOT" );
        {
            const int dHP = sAcc.m_iBaseHP - sBase.m_iBaseHP;
            const int dAtkP = sAcc.m_iAtkPhysic - sBase.m_iAtkPhysic;
            const int dAtkM = sAcc.m_iAtkMagic - sBase.m_iAtkMagic;
            const int dDefP = sAcc.m_iDefPhysic - sBase.m_iDefPhysic;
            const int dDefM = sAcc.m_iDefMagic - sBase.m_iDefMagic;
            char msg[220];
            snprintf( msg, sizeof( msg ),
                      "P12 acc combo (got hp%+d atkP%+d atkM%+d defP%+d "
                      "defM%+d, want hp+1305 atkP-12 atkM-12 defP+58 "
                      "defM+58)", dHP, dAtkP, dAtkM, dDefP, dDefM );
            CHECK( dHP == 1305 && dAtkP == -12 && dAtkM == -12 &&
                   dDefP == 58 && dDefM == 58, msg );
        }
        KStat sBack{};
        ok = changeSlot( 9, kSlotArm, cC, cS ) && roomStat( sBack );
        CHECK( ok, "P12 30186 unequip NOT" );
        ok = changeSlot( 9, kSlotBody, bC, bS ) && roomStat( sBack );
        CHECK( ok, "P12 30177 unequip NOT" );
        ok = changeSlot( 9, kSlotF3, aC, aS ) && roomStat( sBack );
        CHECK( ok && sBack.m_iBaseHP == sBase.m_iBaseHP &&
               sBack.m_iAtkPhysic == sBase.m_iAtkPhysic &&
               sBack.m_iAtkMagic == sBase.m_iAtkMagic &&
               sBack.m_iDefPhysic == sBase.m_iDefPhysic &&
               sBack.m_iDefMagic == sBase.m_iDefMagic,
               "P12 accs unequip NOT (back to base)" );

        // --- leave + persistence round-trip (item_socket column) ---
        {
            KEGS_LEAVE_ROOM_REQ lreq{};
            KEvent q2;
            q2.SetData( PI_GS_USER, nullptr, EGS_LEAVE_ROOM_REQ, lreq );
            ok = SendEvent( fd, spi, q2 ) &&
                 RecvUntil( fd, spi, EGS_LEAVE_ROOM_ACK, &ev );
        }
        CHECK( ok, "P12 LEAVE_ROOM ack" );
        {
            char want[32];
            snprintf( want, sizeof( want ), "[%d]", opt2 );
            const std::string got = P12_SqlSocket( "Villager1", 10040201 );
            char msg[96];
            snprintf( msg, sizeof( msg ), "P12 persist sockets %s == %s",
                      got.c_str(), want );
            CHECK( got == want, msg );
        }
    }
    ::close( fd );
    printf( "[P12] done\n" );
}

// ---------------------------------------------------------------------------
// Phase 13: item lifecycle -- EGS_ENCHANT_ITEM_REQ / EGS_DELETE_ITEM_REQ /
// EGS_REPAIR_ITEM_REQ (GSUserInventory.cpp:3115/1145/1476). RNG rolls are
// branched (accept SUCCESS|NO_CHANGE and assert the matching level), all
// error codes come from the source order of gates, and persistence is
// verified through the DB (handlers re-read unit_items per request).
static long long P13_SqlInt( const char* sql )
{
    sqlite3* db = nullptr;
    if( sqlite3_open( "elsword.db", &db ) != SQLITE_OK )
        return -1;
    long long v = -1;
    sqlite3_stmt* st = nullptr;
    if( sqlite3_prepare_v2( db, sql, -1, &st, nullptr ) == SQLITE_OK &&
        sqlite3_step( st ) == SQLITE_ROW )
        v = sqlite3_column_int64( st, 0 );
    sqlite3_finalize( st );
    sqlite3_close( db );
    return v;
}

static void Test_P13_Lifecycle()
{
    printf( "\n[P13] item lifecycle: enchant / delete / repair\n" );
    P5_SqlExec( "DELETE FROM unit_items WHERE unit_uid="
                "(SELECT unit_uid FROM units WHERE nick='Villager1');" );
    P5_SqlExec( "UPDATE units SET ed=1000000 WHERE nick='Villager1';" );

    SpiType spi = 0;
    int64_t uid = 0;
    int fd = P5_EnterField( "phase2user", "s3cret!", "Villager1", spi, uid );
    if( fd < 0 ) { CHECK( false, "P13 enter field" ); return; }
    KEvent ev;
    bool ok = uid > 0;
    CHECK( ok, "P13 field + unit uid" );

    // SQL shortcuts (handlers re-read the DB every request).
    auto sqlQty = []( int64_t iuid ) -> long long {
        char b[160];
        snprintf( b, sizeof( b ),
                  "SELECT quantity FROM unit_items WHERE item_uid=%lld;",
                  (long long)iuid );
        return P13_SqlInt( b );
    };
    auto sqlLv = []( int64_t iuid ) -> long long {
        char b[160];
        snprintf( b, sizeof( b ),
                  "SELECT enchant_level FROM unit_items WHERE item_uid=%lld;",
                  (long long)iuid );
        return P13_SqlInt( b );
    };
    auto sqlRow = []( int64_t iuid ) -> long long {
        char b[160];
        snprintf( b, sizeof( b ),
                  "SELECT count(*) FROM unit_items WHERE item_uid=%lld;",
                  (long long)iuid );
        return P13_SqlInt( b );
    };
    auto edNow = []() -> long long {
        return P13_SqlInt( "SELECT ed FROM units WHERE nick='Villager1';" );
    };

    // --- fixtures: 2 weapons (enchant + repair), normal stones, a DELETE
    // stack and a canEnchant=false accessory (debug gate = free).
    int64_t uidW1 = -1, uidW2 = -1, uidStone = -1, uidStack = -1;
    int64_t uidNoEnc = -1;
    {
        KEGS_BUY_ED_ITEM_REQ buy{};
        buy.m_bDebug = true;
        buy.m_sPeriod = 0;
        // BUY map value = number of stacks; these templets stack at 100.
        buy.m_mapItem[10040201] = 2;   // weapon x2 (canEnchant, PT_ENDURANCE)
        buy.m_mapItem[109945] = 100;   // units -> qty100 stack fixture
        buy.m_mapItem[109950] = 100;   // units -> one qty100 stack
        buy.m_mapItem[30165] = 1;      // canEnchant=false
        KEvent q;
        q.SetData( PI_GS_USER, nullptr, EGS_BUY_ED_ITEM_REQ, buy );
        ok = SendEvent( fd, spi, q ) &&
             RecvUntil( fd, spi, EGS_BUY_ED_ITEM_ACK, &ev );
        CHECK( ok, "P13 BUY ack" );
        if( !ok ) { ::close( fd ); return; }
        KEGS_BUY_ED_ITEM_ACK b;
        KSerializer ks;
        ks.BeginReading( &ev.m_kbuff );
        ks.Get( b );
        ks.EndReading();
        CHECK( b.m_iOK == 0 && b.m_vecInventorySlotInfo.size() == 5,
               "P13 BUY vec==5" );
        int wSeen = 0;
        for( const auto& it : b.m_vecInventorySlotInfo )
        {
            switch( it.m_kItemInfo.m_iItemID )
            {
            case 10040201:
                if( wSeen++ == 0 ) uidW1 = it.m_iItemUID;
                else uidW2 = it.m_iItemUID;
                break;
            case 109945: uidStack = it.m_iItemUID; break;
            case 109950: uidStone = it.m_iItemUID; break;
            case 30165:  uidNoEnc = it.m_iItemUID; break;
            default: break;
            }
        }
        CHECK( uidW1 > 0 && uidW2 > 0 && uidStone > 0 && uidStack > 0 &&
               uidNoEnc > 0, "P13 BUY uids" );
    }

    // --- request helpers ---
    auto ench = [&]( int64_t target, bool rare, bool neu, bool sup,
                     bool plus, bool guard, bool dbg,
                     KEGS_ENCHANT_ITEM_ACK& out ) -> bool {
        KEGS_ENCHANT_ITEM_REQ req{};
        req.m_iItemUID = target;
        req.m_bIsRareEnchantStone = rare;
        req.m_bIsNewEnchant = neu;
        req.m_bIsSupportMaterial = sup;
        req.m_bIsEnchantPlus = plus;
        req.m_bIsDestroyGuard = guard;
        req.m_bDebug = dbg;
        KEvent q;
        q.SetData( PI_GS_USER, nullptr, EGS_ENCHANT_ITEM_REQ, req );
        if( !SendEvent( fd, spi, q ) || !RecvEvent( fd, spi, ev ) )
            return false;
        if( ev.m_usEventID != EGS_ENCHANT_ITEM_ACK )
            return false;
        KSerializer r;
        r.BeginReading( &ev.m_kbuff );
        r.Get( out );
        r.EndReading();
        return true;
    };
    auto enchErr = [&]( int64_t target, bool rare, bool sup, bool dbg,
                        int expect, const char* what ) {
        KEGS_ENCHANT_ITEM_ACK a;
        CHECK( ench( target, rare, false, sup, false, false, dbg, a ),
               "P13 enchant req delivered" );
        char b[200];
        snprintf( b, sizeof( b ), "P13 enchant %s ok %d == %d",
                  what, a.m_iOK, expect );
        CHECK( a.m_iOK == expect, b );
    };
    auto del = [&]( int64_t target, int qty,
                    KEGS_DELETE_ITEM_ACK& out ) -> bool {
        KEGS_DELETE_ITEM_REQ req{};
        req.m_iItemUID = target;
        req.m_iQuantity = qty;
        KEvent q;
        q.SetData( PI_GS_USER, nullptr, EGS_DELETE_ITEM_REQ, req );
        if( !SendEvent( fd, spi, q ) || !RecvEvent( fd, spi, ev ) )
            return false;
        if( ev.m_usEventID != EGS_DELETE_ITEM_ACK )
            return false;
        KSerializer r;
        r.BeginReading( &ev.m_kbuff );
        r.Get( out );
        r.EndReading();
        return true;
    };
    auto rep = [&]( const std::vector<int64_t>& uids,
                    KEGS_REPAIR_ITEM_ACK& out ) -> bool {
        KEGS_REPAIR_ITEM_REQ req{};
        req.m_vecItemUID.assign( uids.begin(), uids.end() );
        req.m_iItemUID = 0;   // decl-only, never serialized (exe truth)
        KEvent q;
        q.SetData( PI_GS_USER, nullptr, EGS_REPAIR_ITEM_REQ, req );
        if( !SendEvent( fd, spi, q ) || !RecvEvent( fd, spi, ev ) )
            return false;
        if( ev.m_usEventID != EGS_REPAIR_ITEM_ACK )
            return false;
        KSerializer r;
        r.BeginReading( &ev.m_kbuff );
        r.Get( out );
        r.EndReading();
        return true;
    };
    auto vecFind = []( const std::vector<KInventoryItemInfo>& vec,
                       int64_t iuid, KInventoryItemInfo& out ) -> bool {
        for( const auto& it : vec )
            if( it.m_iItemUID == iuid )
            {
                out = it;
                return true;
            }
        return false;
    };

    // ==================== ENCHANT: positive normal roll ====================
    // weapon lv0, normal stone 109950, cost = (int)(33600 * .1 * .5)
    // = 1680; result is SUCCESS(+1) 80% or NO_CHANGE 20% -- both consume
    // the stone and the ED fee.
    {
        const long long ed0 = edNow();
        KEGS_ENCHANT_ITEM_ACK a;
        ok = ench( uidW1, false, false, false, false, false, false, a );
        CHECK( ok, "P13 enchant#1 delivered" );
        CHECK( a.m_iOK == 0, "P13 enchant#1 iOK0" );
        CHECK( a.m_iED == ed0 - 1680, "P13 enchant#1 fee 1680" );
        CHECK( a.m_iEnchantResult == 387 || a.m_iEnchantResult == 388,
               "P13 enchant#1 result SUCCESS|NO_CHANGE" );
        const long long wantLv =
            ( a.m_iEnchantResult == 387 ) ? 1 : 0;
        char bmsg[200];
        snprintf( bmsg, sizeof( bmsg ), "P13 enchant#1 lv %lld == %lld",
                  sqlLv( uidW1 ), wantLv );
        CHECK( sqlLv( uidW1 ) == wantLv, bmsg );
        snprintf( bmsg, sizeof( bmsg ), "P13 enchant#1 stone %lld == 99",
                  sqlQty( uidStone ) );
        CHECK( sqlQty( uidStone ) == 99, bmsg );
        snprintf( bmsg, sizeof( bmsg ), "P13 enchant#1 ed %lld == %lld",
                  edNow(), ed0 - 1680 );
        CHECK( edNow() == ed0 - 1680, bmsg );
        KInventoryItemInfo row{};
        CHECK( vecFind( a.m_vecInventorySlotInfo, uidW1, row ) &&
               row.m_kItemInfo.m_cEnchantLevel == (char)wantLv,
               "P13 enchant#1 ACK target row lv" );
    }

    // ==================== ENCHANT: rare roll at lv2 ======================
    // rare table covers lv1..9 only; at target lv3 weights are 80/20
    // (SUCCESS/NO_CHANGE). Rare stone 152000121 is SQL-inserted (not in
    // the shop templet subset).
    {
        char b[200];
        snprintf( b, sizeof( b ),
                  "UPDATE unit_items SET enchant_level=2 WHERE item_uid=%lld;",
                  (long long)uidW1 );
        P5_SqlExec( b );
        P5_SqlExec( "INSERT INTO unit_items(unit_uid, item_id, slot_category,"
                    " slot_id, quantity, endurance, enchant_level, period_type,"
                    " usage_type) VALUES((SELECT unit_uid FROM units WHERE"
                    " nick='Villager1'), 152000121, 4, 2, 10, 0, 0, 2, 7);" );
        const long long rareUid = P13_SqlInt(
            "SELECT item_uid FROM unit_items WHERE item_id=152000121;" );
        CHECK( rareUid > 0, "P13 rare stone row" );
        const long long ed0 = edNow();
        KEGS_ENCHANT_ITEM_ACK a;
        ok = ench( uidW1, true, false, false, false, false, false, a );
        CHECK( ok, "P13 enchant rare delivered" );
        CHECK( a.m_iOK == 0, "P13 enchant rare iOK0" );
        CHECK( a.m_iED == ed0 - 1680, "P13 enchant rare fee 1680" );
        CHECK( a.m_iEnchantResult == 387 || a.m_iEnchantResult == 388,
               "P13 enchant rare result SUCCESS|NO_CHANGE" );
        const long long wantLv =
            ( a.m_iEnchantResult == 387 ) ? 3 : 2;
        snprintf( b, sizeof( b ), "P13 enchant rare lv %lld == %lld",
                  sqlLv( uidW1 ), wantLv );
        CHECK( sqlLv( uidW1 ) == wantLv, b );
        snprintf( b, sizeof( b ), "P13 enchant rare stone %lld == 9",
                  sqlQty( rareUid ) );
        CHECK( sqlQty( rareUid ) == 9, b );
        // back to lv0 for the negative battery
        snprintf( b, sizeof( b ),
                  "UPDATE unit_items SET enchant_level=0 WHERE item_uid=%lld;",
                  (long long)uidW1 );
        P5_SqlExec( b );
    }

    // ==================== ENCHANT: negative gates ========================
    enchErr( uidW1, false, false, true,  16,  "cheat flag" );      // VER_12
    enchErr( uidNoEnc, false, false, false, 369, "canEnchant off" );
    {
        char b[200];
        snprintf( b, sizeof( b ),
                  "UPDATE unit_items SET enchant_level=20 WHERE item_uid=%lld;",
                  (long long)uidW1 );
        P5_SqlExec( b );
        enchErr( uidW1, false, false, false, 370, "lv>=20" );
        snprintf( b, sizeof( b ),
                  "UPDATE unit_items SET enchant_level=0 WHERE item_uid=%lld;",
                  (long long)uidW1 );
        P5_SqlExec( b );
    }
    {
        P5_SqlExec( "UPDATE units SET ed=100 WHERE nick='Villager1';" );
        enchErr( uidW1, false, false, false, 373, "ED below fee" );
        P5_SqlExec( "UPDATE units SET ed=1000000 WHERE nick='Villager1';" );
    }
    // stone missing (roll never reached)
    P5_SqlExec( "DELETE FROM unit_items WHERE item_id=109950;" );
    enchErr( uidW1, false, false, false, 371, "stone missing" );
    // stones back (BUY re-adds; slot scan finds a free material slot)
    {
        KEGS_BUY_ED_ITEM_REQ buy{};
        buy.m_bDebug = true;
        buy.m_sPeriod = 0;
        buy.m_mapItem[109950] = 100;   // units -> one qty100 stack
        KEvent q;
        q.SetData( PI_GS_USER, nullptr, EGS_BUY_ED_ITEM_REQ, buy );
        ok = SendEvent( fd, spi, q ) &&
             RecvUntil( fd, spi, EGS_BUY_ED_ITEM_ACK, &ev );
        CHECK( ok, "P13 stone re-buy ack" );
        if( !ok ) { ::close( fd ); return; }
    }
    const long long stoneUid2 = P13_SqlInt(
        "SELECT item_uid FROM unit_items WHERE item_id=109950;" );
    CHECK( stoneUid2 > 0 && sqlQty( stoneUid2 ) == 100,
           "P13 stone re-buy row" );
    // equipped target (stone resolve happens BEFORE this gate)
    P5_SqlExec( "INSERT INTO unit_items(unit_uid, item_id, slot_category,"
                " slot_id, quantity, endurance, enchant_level, period_type,"
                " usage_type) VALUES((SELECT unit_uid FROM units WHERE"
                " nick='Villager1'), 10040201, 9, 9, 1, 10000, 0, 1, 1);" );
    {
        const long long eqUid = P13_SqlInt(
            "SELECT item_uid FROM unit_items WHERE slot_category=9"
            " AND slot_id=9;" );
        CHECK( eqUid > 0, "P13 equipped fixture row" );
        enchErr( eqUid, false, false, false, 374, "E_EQUIP target" );
        char b[200];
        snprintf( b, sizeof( b ),
                  "DELETE FROM unit_items WHERE item_uid=%lld;",
                  (long long)eqUid );
        P5_SqlExec( b );
    }
    // support material missing (roll runs first, no mutation happens)
    {
        const long long ed0 = edNow();
        const long long lv0 = sqlLv( uidW1 );
        enchErr( uidW1, false, true, false, 375, "support missing" );
        CHECK( edNow() == ed0, "P13 support-fail keeps ED" );
        CHECK( sqlLv( uidW1 ) == lv0, "P13 support-fail keeps lv" );
        CHECK( sqlQty( stoneUid2 ) == 100, "P13 support-fail keeps stone" );
    }

    // ==================== DELETE =========================================
    {
        KEGS_DELETE_ITEM_ACK a;
        // full stack (qty == held) -> row deleted
        ok = del( uidStack, 100, a );   // qty == held (one stack of 100)
        CHECK( ok && a.m_iOK == 0, "P13 delete full stack" );
        CHECK( sqlRow( uidStack ) == 0, "P13 delete full stack row gone" );
        CHECK( a.m_kInventoryItemInfo.m_iItemUID == 0 &&
               a.m_kInventoryItemInfo.m_cSlotCategory == 4,
               "P13 delete ACK empty slot (cat4)" );
    }
    // partial stack: re-add 50, take 20 -> 30 remain
    P5_SqlExec( "INSERT INTO unit_items(unit_uid, item_id, slot_category,"
                " slot_id, quantity, endurance, enchant_level, period_type,"
                " usage_type) VALUES((SELECT unit_uid FROM units WHERE"
                " nick='Villager1'), 109945, 4, 5, 50, 0, 0, 2, 7);" );
    {
        const long long stUid = P13_SqlInt(
            "SELECT item_uid FROM unit_items WHERE item_id=109945;" );
        CHECK( stUid > 0, "P13 partial stack row" );
        KEGS_DELETE_ITEM_ACK a;
        ok = del( stUid, 20, a );
        CHECK( ok && a.m_iOK == 0, "P13 delete partial" );
        CHECK( sqlQty( stUid ) == 30, "P13 delete partial 50->30" );
        CHECK( a.m_kInventoryItemInfo.m_kItemInfo.m_iQuantity == 30,
               "P13 delete ACK qty 30" );
        // qty 0 -> ERR_ITEM_15 (746), no mutation
        ok = del( stUid, 0, a );
        CHECK( ok && a.m_iOK == 746, "P13 delete qty0 -> 746" );
        CHECK( sqlQty( stUid ) == 30, "P13 delete qty0 keeps 30" );
        // qty > held -> ERR_ITEM_04 (97)
        ok = del( stUid, 31, a );
        CHECK( ok && a.m_iOK == 97, "P13 delete qty>held -> 97" );
        CHECK( sqlQty( stUid ) == 30, "P13 delete over keeps 30" );
        // non-stack with qty != 1 -> 97 (weapon is PT_ENDURANCE)
        ok = del( uidW1, 2, a );
        CHECK( ok && a.m_iOK == 97, "P13 delete non-stack qty2 -> 97" );
        CHECK( sqlRow( uidW1 ) == 1, "P13 delete weapon keeps row" );
        // missing uid -> 97
        ok = del( 999999999, 1, a );
        CHECK( ok && a.m_iOK == 97, "P13 delete missing uid -> 97" );
        // SPT_NONE + IT_QUEST (quest item 90070) -> ERR_ITEM_17 (789)
        P5_SqlExec( "INSERT INTO unit_items(unit_uid, item_id, slot_category,"
                    " slot_id, quantity, endurance, enchant_level, period_type,"
                    " usage_type) VALUES((SELECT unit_uid FROM units WHERE"
                    " nick='Villager1'), 90070, 5, 50, 1, 0, 0, 0, 0);" );
        const long long qUid = P13_SqlInt(
            "SELECT item_uid FROM unit_items WHERE item_id=90070;" );
        CHECK( qUid > 0, "P13 quest fixture row" );
        ok = del( qUid, 1, a );
        CHECK( ok && a.m_iOK == 789, "P13 delete quest -> 789" );
        CHECK( sqlRow( qUid ) == 1, "P13 delete quest keeps row" );
        char b[200];
        snprintf( b, sizeof( b ),
                  "DELETE FROM unit_items WHERE item_uid=%lld;",
                  (long long)qUid );
        P5_SqlExec( b );
    }

    // ==================== REPAIR =========================================
    {
        // damage the second weapon: 6000 points missing -> cost
        // (int)(2.4 * 6000) = 14400 (no socket options -> discount 0)
        char b[200];
        snprintf( b, sizeof( b ),
                  "UPDATE unit_items SET endurance=4000 WHERE item_uid=%lld;",
                  (long long)uidW2 );
        P5_SqlExec( b );
        const long long ed0 = edNow();
        KEGS_REPAIR_ITEM_ACK a;
        ok = rep( { uidW2 }, a );
        CHECK( ok && a.m_iOK == 0, "P13 repair iOK0" );
        snprintf( b, sizeof( b ), "P13 repair ed %lld == %lld",
                  (long long)a.m_iED, ed0 - 14400 );
        CHECK( a.m_iED == ed0 - 14400, b );
        CHECK( a.m_iAPoint == 0, "P13 repair APoint untouched" );
        CHECK( a.m_vecInventorySlotInfo.size() == 1,
               "P13 repair ACK vec==1" );
        {
            char q[200];
            snprintf( q, sizeof( q ),
                      "SELECT endurance FROM unit_items WHERE item_uid=%lld;",
                      (long long)uidW2 );
            CHECK( P13_SqlInt( q ) == 10000, "P13 repair persist 10000" );
        }
        KInventoryItemInfo row{};
        CHECK( vecFind( a.m_vecInventorySlotInfo, uidW2, row ) &&
               row.m_kItemInfo.m_sEndurance == 10000,
               "P13 repair ACK row endurance" );
        CHECK( edNow() == ed0 - 14400, "P13 repair ED persisted" );
        // multi-uid: only rows that actually gain endurance land in the
        // ACK vec -- the original IncreaseEndurance loop
        // `if( iEndurance <= 0 ) continue;` (Inventory.cpp:8454) skips
        // already-full rows, so re-damage W2 and repair {W2, W1(full)}
        // -> exactly one row back, W2 only, cost charged once.
        snprintf( b, sizeof( b ),
                  "UPDATE unit_items SET endurance=4000 WHERE item_uid=%lld;",
                  (long long)uidW2 );
        P5_SqlExec( b );
        const long long ed1 = edNow();
        ok = rep( { uidW2, uidW1 }, a );
        CHECK( ok && a.m_iOK == 0 &&
               a.m_vecInventorySlotInfo.size() == 1 &&
               vecFind( a.m_vecInventorySlotInfo, uidW2, row ) &&
               a.m_iED == ed1 - 14400,
               "P13 repair multi-uid vec==1 (full row skipped)" );
        // missing uid -> ERR_ITEM_07 (100)
        ok = rep( { 999999999 }, a );
        CHECK( ok && a.m_iOK == 100, "P13 repair missing uid -> 100" );
        // non-PT_ENDURANCE row (quantity stone) -> 100
        ok = rep( { stoneUid2 }, a );
        CHECK( ok && a.m_iOK == 100, "P13 repair quantity item -> 100" );
    }

    // ==================== REPAIR in a room: equipped-zero NOT ============
    {
        KEGS_CREATE_TUTORIAL_ROOM_REQ creq{};
        creq.m_RoomInfo.m_RoomType = 1;
        creq.m_RoomInfo.m_iDungeonID = 30040;
        creq.m_RoomInfo.m_DifficultyLevel = 0;
        KEvent q;
        q.SetData( PI_GS_USER, nullptr, EGS_CREATE_TUTORIAL_ROOM_REQ, creq );
        ok = SendEvent( fd, spi, q ) &&
             RecvUntil( fd, spi, EGS_CREATE_TUTORIAL_ROOM_ACK, &ev );
        CHECK( ok, "P13 CREATE_TUTORIAL ack" );
        if( !ok ) { ::close( fd ); return; }

        // an equipped weapon at endurance 0: repair succeeds AND the
        // handler re-sends the row to this client as REPAIR_ITEM_NOT
        // (RT_DUNGEON room; ERM_SET_UNIT_INFO_NOT relay is D13)
        P5_SqlExec( "INSERT INTO unit_items(unit_uid, item_id, slot_category,"
                    " slot_id, quantity, endurance, enchant_level, period_type,"
                    " usage_type) VALUES((SELECT unit_uid FROM units WHERE"
                    " nick='Villager1'), 10040201, 9, 10, 1, 0, 0, 1, 1);" );
        const long long zUid = P13_SqlInt(
            "SELECT item_uid FROM unit_items WHERE slot_category=9"
            " AND slot_id=10;" );
        CHECK( zUid > 0, "P13 zero-endurance fixture row" );
        KEGS_REPAIR_ITEM_ACK a;
        ok = rep( { zUid }, a );
        CHECK( ok && a.m_iOK == 0, "P13 room repair iOK0" );
        CHECK( a.m_iED > 0 && a.m_vecInventorySlotInfo.size() == 1,
               "P13 room repair ACK vec==1" );
        {
            KEvent n;
            ok = RecvEvent( fd, spi, n ) &&
                 n.m_usEventID == EGS_REPAIR_ITEM_NOT;
            CHECK( ok, "P13 REPAIR_ITEM_NOT delivered" );
            if( ok )
            {
                KEGS_CHANGE_EQUIPPED_ITEM_IN_ROOM_NOT kNot;
                KSerializer r;
                r.BeginReading( &n.m_kbuff );
                r.Get( kNot );
                r.EndReading();
                KInventoryItemInfo row{};
                CHECK( vecFind( kNot.m_vecInventorySlotInfo, zUid, row ) &&
                       row.m_kItemInfo.m_sEndurance == 10000,
                       "P13 REPAIR_ITEM_NOT row restored" );
            }
        }
        KEGS_LEAVE_ROOM_REQ lreq{};
        KEvent q2;
        q2.SetData( PI_GS_USER, nullptr, EGS_LEAVE_ROOM_REQ, lreq );
        ok = SendEvent( fd, spi, q2 ) &&
             RecvUntil( fd, spi, EGS_LEAVE_ROOM_ACK, &ev );
        CHECK( ok, "P13 LEAVE_ROOM ack" );
    }

    ::close( fd );
    printf( "[P13] done\n" );
}

// ---------------------------------------------------------------------------
// Phase 14: item lifecycle II -- SEAL/UNSEAL, IDENTIFY, ITEM_EVALUATE
// (D12-2), RESTORE_ITEM (D13-9), RESTORE_ITEM_EVALUATE, SOCKET_EXPAND
// (D12-3), USE_QUICK_SLOT (S_ROOM), USE_ITEM_IN_INVENTORY. Codes =
// NetError_def_TW.h ordinals. Fixtures: debug BUY (templets in
// phase9) + SQL inserts for 206910 / 270851 / 117434 (absent from the
// phase9 item table).
static void Test_P14_Lifecycle()
{
    printf( "\\n[P14] item lifecycle II: seal / identify / evaluate /"
            " restore / socket / quick / use\\n" );
    P5_SqlExec( "DELETE FROM unit_items WHERE unit_uid="
                "(SELECT unit_uid FROM units WHERE nick='Villager1');" );
    // level 3 (lv3 starts at 1900 exp) for the useLv=5 gate; ED covers
    // the evaluate fee (146400 * .05 = 7320).
    P5_SqlExec( "UPDATE units SET exp=1900, ed=1000000"
                " WHERE nick='Villager1';" );

    SpiType spi = 0;
    int64_t uid = 0;
    int fd = P5_EnterField( "phase2user", "s3cret!", "Villager1", spi, uid );
    if( fd < 0 ) { CHECK( false, "P14 enter field" ); return; }
    KEvent ev;
    bool ok = uid > 0;
    CHECK( ok, "P14 field + unit uid" );

    // --- SQL helpers ---
    auto sqlUid = []( int itemId, int ord ) -> int64_t {
        char b[280];
        snprintf( b, sizeof( b ),
                  "SELECT item_uid FROM unit_items WHERE unit_uid="
                  "(SELECT unit_uid FROM units WHERE nick='Villager1')"
                  " AND item_id=%d ORDER BY item_uid LIMIT 1 OFFSET %d;",
                  itemId, ord );
        return (int64_t)P13_SqlInt( b );
    };
    auto sqlQty = []( int64_t iuid ) -> long long {
        char b[160];
        snprintf( b, sizeof( b ),
                  "SELECT quantity FROM unit_items WHERE item_uid=%lld;",
                  (long long)iuid );
        return P13_SqlInt( b );
    };
    auto sqlInt14 = []( const char* col, int64_t iuid ) -> long long {
        char b[200];
        snprintf( b, sizeof( b ),
                  "SELECT %s FROM unit_items WHERE item_uid=%lld;",
                  col, (long long)iuid );
        return P13_SqlInt( b );
    };
    auto sqlEd = []() -> long long {
        return P13_SqlInt(
            "SELECT ed FROM units WHERE nick='Villager1';" );
    };
    auto sqlCount = []( const char* tail ) -> long long {
        char b[240];
        snprintf( b, sizeof( b ),
                  "SELECT count(*) FROM unit_items WHERE unit_uid="
                  "(SELECT unit_uid FROM units WHERE nick='Villager1')"
                  " %s;", tail );
        return P13_SqlInt( b );
    };

    // --- request helper: one REQ -> matching ACK, parsed into out ---
    auto req14 = [&]( unsigned short reqId, unsigned short ackId,
                      const auto& pkt, auto& out ) -> bool {
        KEvent q;
        q.SetData( PI_GS_USER, nullptr, reqId, pkt );
        if( !SendEvent( fd, spi, q ) || !RecvUntil( fd, spi, ackId, &ev ) )
            return false;
        KSerializer r;
        r.BeginReading( &ev.m_kbuff );
        const bool parsed = r.Get( out );
        r.EndReading();
        return parsed;
    };
    auto vecFind = []( const std::vector<KInventoryItemInfo>& vec,
                       int64_t iuid, KInventoryItemInfo& out ) -> bool {
        for( const auto& it : vec )
            if( it.m_iItemUID == iuid )
            {
                out = it;
                return true;
            }
        return false;
    };

    // ==================== fixtures ====================
    {
        KEGS_BUY_ED_ITEM_REQ buy{};
        buy.m_bDebug = true;
        buy.m_sPeriod = 0;
        buy.m_mapItem[30155] = 4;   // seal / eval / restore / expand targets
        buy.m_mapItem[214390] = 100;  // units -> qty100 scroll stack
        buy.m_mapItem[130047] = 100;  // units -> qty100 stack
        buy.m_mapItem[130054] = 100;  // units -> qty100 stack
        buy.m_mapItem[130545] = 100;  // units -> qty100 stack
        buy.m_mapItem[72000]  = 100;  // units -> qty100 potion stack
        buy.m_mapItem[78020]  = 100;  // units -> qty100 stack
        buy.m_mapItem[601001] = 10;   // units -> qty10 memo stack (Q=10)
        KEvent q;
        q.SetData( PI_GS_USER, nullptr, EGS_BUY_ED_ITEM_REQ, buy );
        ok = SendEvent( fd, spi, q ) &&
             RecvUntil( fd, spi, EGS_BUY_ED_ITEM_ACK, &ev );
        CHECK( ok, "P14 BUY ack" );
        if( !ok ) { ::close( fd ); return; }
        KEGS_BUY_ED_ITEM_ACK b;
        KSerializer ks;
        ks.BeginReading( &ev.m_kbuff );
        ks.Get( b );
        ks.EndReading();
        CHECK( b.m_iOK == 0 && b.m_vecInventorySlotInfo.size() == 11,
               "P14 BUY vec==11 (4 weapons + 7 stacks)" );
    }
    {
        // restore scroll / miracle cube / socket-expand material: not
        // in the phase9 item table -> direct SQL rows in ST_MATERIAL
        // (slots 0..2; the category is empty after the DELETE).
        const char* ins[] = {
            "INSERT INTO unit_items(unit_uid,item_id,slot_category,slot_id,"
            "quantity,endurance,enchant_level,period_type,usage_type) VALUES("
            "(SELECT unit_uid FROM units WHERE nick='Villager1'),"
            "206910,3,0,1,0,0,2,7);",
            "INSERT INTO unit_items(unit_uid,item_id,slot_category,slot_id,"
            "quantity,endurance,enchant_level,period_type,usage_type) VALUES("
            "(SELECT unit_uid FROM units WHERE nick='Villager1'),"
            "270851,3,1,2,0,0,2,7);",
            "INSERT INTO unit_items(unit_uid,item_id,slot_category,slot_id,"
            "quantity,endurance,enchant_level,period_type,usage_type) VALUES("
            "(SELECT unit_uid FROM units WHERE nick='Villager1'),"
            "117434,3,2,2,0,0,2,7);",
        };
        for( const char* s : ins )
            P5_SqlExec( s );
    }

    const int64_t uidSeal    = sqlUid( 30155, 0 );
    const int64_t uidEval    = sqlUid( 30155, 1 );
    const int64_t uidRestore = sqlUid( 30155, 2 );
    const int64_t uidExpand  = sqlUid( 30155, 3 );
    const int64_t uidScroll  = sqlUid( 214390, 0 );
    const int64_t uidSrc     = sqlUid( 130047, 0 );
    const int64_t uidReq     = sqlUid( 130054, 0 );
    const int64_t uidNoCube  = sqlUid( 130545, 0 );
    const int64_t uidQuick   = sqlUid( 72000, 0 );
    const int64_t uidUse     = sqlUid( 78020, 0 );
    const int64_t uidLvl     = sqlUid( 601001, 0 );
    const int64_t uidRScroll = sqlUid( 206910, 0 );
    const int64_t uidCube    = sqlUid( 270851, 0 );
    const int64_t uidMat     = sqlUid( 117434, 0 );
    CHECK( uidSeal > 0 && uidEval > 0 && uidRestore > 0 &&
           uidExpand > 0 && uidScroll > 0 && uidSrc > 0 &&
           uidReq > 0 && uidNoCube > 0 && uidQuick > 0 &&
           uidUse > 0 && uidLvl > 0 && uidRScroll > 0 &&
           uidCube > 0 && uidMat > 0, "P14 fixture uids" );
    {
        char b[200];
        snprintf( b, sizeof( b ),
                  "UPDATE unit_items SET enchant_level=-3"
                  " WHERE item_uid=%lld;", (long long)uidRestore );
        P5_SqlExec( b );   // broken restore target
    }

    // ==================== SEAL / UNSEAL ====================
    {
        KEGS_SEAL_ITEM_REQ r{};
        KEGS_SEAL_ITEM_ACK a{};
        r.m_iDestItemUID = 999999999;
        r.m_iSealItemUID = uidScroll;
        ok = req14( EGS_SEAL_ITEM_REQ, EGS_SEAL_ITEM_ACK, r, a );
        CHECK( ok && a.m_iOK == 579, "P14 seal missing dest -> 579" );

        r.m_iDestItemUID = uidSeal;
        r.m_iSealItemUID = uidLvl;         // wrong grade scroll
        ok = req14( EGS_SEAL_ITEM_REQ, EGS_SEAL_ITEM_ACK, r, a );
        CHECK( ok && a.m_iOK == 589, "P14 seal wrong scroll -> 589" );

        r.m_iSealItemUID = uidScroll;      // 214390 = IG_ELITE twin
        ok = req14( EGS_SEAL_ITEM_REQ, EGS_SEAL_ITEM_ACK, r, a );
        CHECK( ok && a.m_iOK == 0, "P14 seal ok iOK0" );
        CHECK( a.m_vecInventorySlotInfo.size() == 2,
               "P14 seal ack vec==2 [scroll, dest]" );
        KInventoryItemInfo row{};
        CHECK( vecFind( a.m_vecInventorySlotInfo, uidScroll, row ) &&
               row.m_kItemInfo.m_iQuantity == 99,
               "P14 seal ack scroll qty 100->99" );
        CHECK( vecFind( a.m_vecInventorySlotInfo, uidSeal, row ) &&
               row.m_kItemInfo.m_ucSealData == 101,
               "P14 seal ack dest sealData 0->101" );
        char msg[120];
        snprintf( msg, sizeof( msg ), "P14 seal sql seal=%lld (want 101)",
                  sqlInt14( "seal_data", uidSeal ) );
        CHECK( sqlInt14( "seal_data", uidSeal ) == 101, msg );
        snprintf( msg, sizeof( msg ), "P14 seal sql scroll qty=%lld",
                  sqlQty( uidScroll ) );
        CHECK( sqlQty( uidScroll ) == 99, msg );

        ok = req14( EGS_SEAL_ITEM_REQ, EGS_SEAL_ITEM_ACK, r, a );
        CHECK( ok && a.m_iOK == 583, "P14 reseal -> 583" );

        KEGS_UNSEAL_ITEM_REQ ur{};
        KEGS_UNSEAL_ITEM_ACK ua{};
        ur.m_iDestItemUID = uidSeal;
        ok = req14( EGS_UNSEAL_ITEM_REQ, EGS_UNSEAL_ITEM_ACK, ur, ua );
        CHECK( ok && ua.m_iOK == 0 &&
               ua.m_vecInventorySlotInfo.size() == 1 &&
               ua.m_vecInventorySlotInfo[0].m_kItemInfo.m_ucSealData == 1,
               "P14 unseal ok sealData 101->1 (count kept)" );
        CHECK( sqlInt14( "seal_data", uidSeal ) == 1,
               "P14 unseal sql seal==1" );
        ok = req14( EGS_UNSEAL_ITEM_REQ, EGS_UNSEAL_ITEM_ACK, ur, ua );
        CHECK( ok && ua.m_iOK == 593, "P14 unseal again -> 593" );
        ur.m_iDestItemUID = 999999999;
        ok = req14( EGS_UNSEAL_ITEM_REQ, EGS_UNSEAL_ITEM_ACK, ur, ua );
        CHECK( ok && ua.m_iOK == 579, "P14 unseal missing -> 579" );
    }

    // ==================== IDENTIFY ====================
    {
        KEGS_IDENTIFY_ITEM_REQ r{};
        KEGS_IDENTIFY_ITEM_ACK a{};
        r.m_iItemUID = 999999999;
        r.m_iQuantity = 1;
        ok = req14( EGS_IDENTIFY_ITEM_REQ, EGS_IDENTIFY_ITEM_ACK, r, a );
        CHECK( ok && a.m_iOK == 468, "P14 identify missing src -> 468" );

        r.m_iItemUID = uidSeal;            // no KIdentifyInfo
        ok = req14( EGS_IDENTIFY_ITEM_REQ, EGS_IDENTIFY_ITEM_ACK, r, a );
        CHECK( ok && a.m_iOK == 467, "P14 identify no info -> 467" );

        r.m_iItemUID = uidSrc;
        r.m_iQuantity = 101;               // src qty is 100
        ok = req14( EGS_IDENTIFY_ITEM_REQ, EGS_IDENTIFY_ITEM_ACK, r, a );
        CHECK( ok && a.m_iOK == 468, "P14 identify qty>have -> 468" );

        r.m_iQuantity = 3;
        ok = req14( EGS_IDENTIFY_ITEM_REQ, EGS_IDENTIFY_ITEM_ACK, r, a );
        CHECK( ok && a.m_iOK == 0, "P14 identify ok iOK0" );
        int sum = 0;
        for( const auto& kv : a.m_mapInsertedItem )
            sum += kv.second;
        CHECK( sum == 3, "P14 identify mapInserted sums to 3" );
        KInventoryItemInfo row{};
        CHECK( vecFind( a.m_vecKInventorySlotInfo, uidSrc, row ) &&
               row.m_kItemInfo.m_iQuantity == 97,
               "P14 identify ack src 100->97" );
        CHECK( vecFind( a.m_vecKInventorySlotInfo, uidReq, row ) &&
               row.m_kItemInfo.m_iQuantity == 97,
               "P14 identify ack require 100->97" );
        char msg[140];
        snprintf( msg, sizeof( msg ),
                  "P14 identify sql src=%lld req=%lld (want 97/97)",
                  sqlQty( uidSrc ), sqlQty( uidReq ) );
        CHECK( sqlQty( uidSrc ) == 97 && sqlQty( uidReq ) == 97, msg );
        CHECK( a.m_vecKInventorySlotInfo.size() >= 4,
               "P14 identify ack vec >= [src, require, results]" );
    }

    // ==================== ITEM_EVALUATE ====================
    {
        KEGS_ITEM_EVALUATE_REQ r{};
        KEGS_ITEM_EVALUATE_ACK a{};
        r.m_iItemUID = 999999999;
        ok = req14( EGS_ITEM_EVALUATE_REQ, EGS_ITEM_EVALUATE_ACK, r, a );
        CHECK( ok && a.m_iOK == 1266, "P14 evaluate missing -> 1266" );

        r.m_iItemUID = uidRestore;         // enchant -3 -> broken
        ok = req14( EGS_ITEM_EVALUATE_REQ, EGS_ITEM_EVALUATE_ACK, r, a );
        CHECK( ok && a.m_iOK == 1270, "P14 evaluate broken -> 1270" );

        r.m_iItemUID = uidNoCube;          // rsgOff -1 -> no rsg list
        ok = req14( EGS_ITEM_EVALUATE_REQ, EGS_ITEM_EVALUATE_ACK, r, a );
        CHECK( ok && a.m_iOK == 1270, "P14 evaluate no-rsg -> 1270" );

        r.m_iItemUID = uidEval;
        const long long ed0 = sqlEd();
        ok = req14( EGS_ITEM_EVALUATE_REQ, EGS_ITEM_EVALUATE_ACK, r, a );
        CHECK( ok && a.m_iOK == 0, "P14 evaluate ok iOK0" );
        CHECK( a.m_iED == ed0 - 7320, "P14 evaluate fee 7320" );
        char msg[160];
        snprintf( msg, sizeof( msg ),
                  "P14 evaluate sql ed=%lld (want %lld), random len=%lld,"
                  " state=%lld",
                  sqlEd(), ed0 - 7320,
                  sqlInt14( "length(random_socket)", uidEval ),
                  sqlInt14( "item_state", uidEval ) );
        CHECK( sqlEd() == ed0 - 7320 &&
               sqlInt14( "length(random_socket)", uidEval ) > 2 &&
               sqlInt14( "item_state", uidEval ) == 1, msg );
        KInventoryItemInfo row{};
        CHECK( vecFind( a.m_vecInventorySlotInfo, uidEval, row ) &&
               row.m_kItemInfo.m_vecRandomSocket.size() == 1 &&
               row.m_kItemInfo.m_cItemState == 1,
               "P14 evaluate ack row sockets=1 state=1" );

        ok = req14( EGS_ITEM_EVALUATE_REQ, EGS_ITEM_EVALUATE_ACK, r, a );
        CHECK( ok && a.m_iOK == 1265, "P14 re-evaluate -> 1265" );

        // fee gate: drop ED below the 7320 fee on an unrolled target.
        P5_SqlExec( "UPDATE units SET ed=100 WHERE nick='Villager1';" );
        r.m_iItemUID = uidSeal;
        ok = req14( EGS_ITEM_EVALUATE_REQ, EGS_ITEM_EVALUATE_ACK, r, a );
        CHECK( ok && a.m_iOK == 1267 && a.m_iED == 100,
               "P14 evaluate low ED -> 1267 (iED=100)" );
        P5_SqlExec( "UPDATE units SET ed=1000000 WHERE nick='Villager1';" );
    }

    // ==================== RESTORE_ITEM_EVALUATE ====================
    {
        KEGS_RESTORE_ITEM_EVALUATE_REQ r{};
        KEGS_RESTORE_ITEM_EVALUATE_ACK a{};
        r.m_iSupportItemUID = uidCube;
        r.m_iTargetItemUID = 999999999;
        ok = req14( EGS_RESTORE_ITEM_EVALUATE_REQ,
                    EGS_RESTORE_ITEM_EVALUATE_ACK, r, a );
        CHECK( ok && a.m_iOK == 1266, "P14 restore-eval missing -> 1266" );

        r.m_iTargetItemUID = uidSeal;      // never rolled -> assigned 0
        ok = req14( EGS_RESTORE_ITEM_EVALUATE_REQ,
                    EGS_RESTORE_ITEM_EVALUATE_ACK, r, a );
        CHECK( ok && a.m_iOK == 1270, "P14 restore-eval no sockets -> 1270" );

        r.m_iSupportItemUID = uidNoCube;   // 130545 is not a cube
        r.m_iTargetItemUID = uidEval;
        ok = req14( EGS_RESTORE_ITEM_EVALUATE_REQ,
                    EGS_RESTORE_ITEM_EVALUATE_ACK, r, a );
        CHECK( ok && a.m_iOK == 1264, "P14 restore-eval bad cube -> 1264" );

        r.m_iSupportItemUID = uidCube;
        {
            char b[200];
            snprintf( b, sizeof( b ),
                      "UPDATE unit_items SET quantity=0"
                      " WHERE item_uid=%lld;", (long long)uidCube );
            P5_SqlExec( b );
        }
        ok = req14( EGS_RESTORE_ITEM_EVALUATE_REQ,
                    EGS_RESTORE_ITEM_EVALUATE_ACK, r, a );
        CHECK( ok && a.m_iOK == 1269, "P14 restore-eval cube qty0 -> 1269" );
        {
            char b[200];
            snprintf( b, sizeof( b ),
                      "UPDATE unit_items SET quantity=2"
                      " WHERE item_uid=%lld;", (long long)uidCube );
            P5_SqlExec( b );
        }
        ok = req14( EGS_RESTORE_ITEM_EVALUATE_REQ,
                    EGS_RESTORE_ITEM_EVALUATE_ACK, r, a );
        CHECK( ok && a.m_iOK == 0, "P14 restore-eval ok iOK0" );
        CHECK( a.m_vecInventorySlotInfo.size() == 2,
               "P14 restore-eval ack vec==2 [cube, target]" );
        KInventoryItemInfo row{};
        CHECK( vecFind( a.m_vecInventorySlotInfo, uidCube, row ) &&
               row.m_kItemInfo.m_iQuantity == 1,
               "P14 restore-eval ack cube 2->1" );
        CHECK( vecFind( a.m_vecInventorySlotInfo, uidEval, row ) &&
               row.m_kItemInfo.m_vecRandomSocket.empty() &&
               row.m_kItemInfo.m_cItemState == 2,
               "P14 restore-eval ack sockets cleared state=2" );
        char msg[140];
        snprintf( msg, sizeof( msg ),
                  "P14 restore-eval sql cube qty=%lld random len=%lld"
                  " state=%lld",
                  sqlQty( uidCube ),
                  sqlInt14( "length(random_socket)", uidEval ),
                  sqlInt14( "item_state", uidEval ) );
        CHECK( sqlQty( uidCube ) == 1 &&
               sqlInt14( "length(random_socket)", uidEval ) == 2 &&
               sqlInt14( "item_state", uidEval ) == 2, msg );
    }

    // ==================== RESTORE_ITEM (D13-9) ====================
    {
        KEGS_RESTORE_ITEM_REQ r{};
        KEGS_RESTORE_ITEM_ACK a{};
        r.m_iItemUID = 999999999;
        ok = req14( EGS_RESTORE_ITEM_REQ, EGS_RESTORE_ITEM_ACK, r, a );
        CHECK( ok && a.m_iOK == 380, "P14 restore missing -> 380" );

        r.m_iItemUID = uidSeal;            // enchant 0 -> not broken
        ok = req14( EGS_RESTORE_ITEM_REQ, EGS_RESTORE_ITEM_ACK, r, a );
        CHECK( ok && a.m_iOK == 383, "P14 restore not-broken -> 383" );

        r.m_iItemUID = uidRestore;
        P5_SqlExec( "DELETE FROM unit_items WHERE item_uid="
                    "(SELECT item_uid FROM unit_items WHERE unit_uid="
                    "(SELECT unit_uid FROM units WHERE nick='Villager1')"
                    " AND item_id=206910);" );
        ok = req14( EGS_RESTORE_ITEM_REQ, EGS_RESTORE_ITEM_ACK, r, a );
        CHECK( ok && a.m_iOK == 384, "P14 restore no scroll -> 384" );
        P5_SqlExec( "INSERT INTO unit_items(unit_uid,item_id,slot_category,"
                    "slot_id,quantity,endurance,enchant_level,period_type,"
                    "usage_type) VALUES((SELECT unit_uid FROM units WHERE"
                    " nick='Villager1'),206910,3,0,1,0,0,2,7);" );

        ok = req14( EGS_RESTORE_ITEM_REQ, EGS_RESTORE_ITEM_ACK, r, a );
        CHECK( ok && a.m_iOK == 0, "P14 restore ok iOK0" );
        CHECK( a.m_vecKInventorySlotInfo.size() == 2,
               "P14 restore ack vec==2 [target, scroll]" );
        KInventoryItemInfo row{};
        CHECK( vecFind( a.m_vecKInventorySlotInfo, uidRestore, row ) &&
               row.m_kItemInfo.m_cEnchantLevel == 3,
               "P14 restore ack enchant -3 -> 3 (+6 = 2x level)" );
        const KInventoryItemInfo& scr =
            a.m_vecKInventorySlotInfo.back();
        CHECK( scr.m_iItemUID == 0 && scr.m_cSlotCategory == 3 &&
               scr.m_sSlotID == 0,
               "P14 restore ack scroll slot emptied" );
        char msg[140];
        snprintf( msg, sizeof( msg ),
                  "P14 restore sql enchant=%lld scroll rows=%lld",
                  sqlInt14( "enchant_level", uidRestore ),
                  sqlCount( "AND item_id=206910" ) );
        CHECK( sqlInt14( "enchant_level", uidRestore ) == 3 &&
               sqlCount( "AND item_id=206910" ) == 0, msg );
    }

    // ==================== SOCKET_EXPAND (D12-3) ====================
    {
        KEGS_SOCKET_EXPAND_ITEM_REQ r{};
        KEGS_SOCKET_EXPAND_ITEM_ACK a{};
        r.m_iTargetItemUID = 999999999;
        r.m_iMaterialItemUID = uidMat;
        ok = req14( EGS_SOCKET_EXPAND_ITEM_REQ,
                    EGS_SOCKET_EXPAND_ITEM_ACK, r, a );
        CHECK( ok && a.m_iOK == 1384, "P14 expand missing target -> 1384" );

        r.m_iTargetItemUID = uidExpand;
        r.m_iMaterialItemUID = uidScroll;   // weapon needs 117434
        ok = req14( EGS_SOCKET_EXPAND_ITEM_REQ,
                    EGS_SOCKET_EXPAND_ITEM_ACK, r, a );
        CHECK( ok && a.m_iOK == 1382, "P14 expand wrong material -> 1382" );

        r.m_iMaterialItemUID = 999999999;
        ok = req14( EGS_SOCKET_EXPAND_ITEM_REQ,
                    EGS_SOCKET_EXPAND_ITEM_ACK, r, a );
        CHECK( ok && a.m_iOK == 1378, "P14 expand missing material -> 1378" );

        r.m_iMaterialItemUID = uidMat;
        ok = req14( EGS_SOCKET_EXPAND_ITEM_REQ,
                    EGS_SOCKET_EXPAND_ITEM_ACK, r, a );
        CHECK( ok && a.m_iOK == 0, "P14 expand ok iOK0" );
        CHECK( a.m_vecUpdatedInventorySlot.size() == 2,
               "P14 expand ack vec==2 [material, target]" );
        KInventoryItemInfo row{};
        CHECK( vecFind( a.m_vecUpdatedInventorySlot, uidMat, row ) &&
               row.m_kItemInfo.m_iQuantity == 1,
               "P14 expand ack material 2->1" );
        CHECK( vecFind( a.m_vecUpdatedInventorySlot, uidExpand, row ) &&
               row.m_kItemInfo.m_byteExpandedSocketNum == 1,
               "P14 expand ack expanded 0->1" );
        char msg[140];
        snprintf( msg, sizeof( msg ),
                  "P14 expand sql expanded=%lld mat qty=%lld",
                  sqlInt14( "expanded_socket", uidExpand ),
                  sqlQty( uidMat ) );
        CHECK( sqlInt14( "expanded_socket", uidExpand ) == 1 &&
               sqlQty( uidMat ) == 1, msg );

        ok = req14( EGS_SOCKET_EXPAND_ITEM_REQ,
                    EGS_SOCKET_EXPAND_ITEM_ACK, r, a );
        CHECK( ok && a.m_iOK == 1383, "P14 re-expand -> 1383" );
    }

    // ==================== USE_ITEM_IN_INVENTORY ====================
    {
        KEGS_USE_ITEM_IN_INVENTORY_REQ r{};
        KEGS_USE_ITEM_IN_INVENTORY_ACK a{};
        r.m_iItemUID = 999999999;
        r.m_iTempCode = 77;
        ok = req14( EGS_USE_ITEM_IN_INVENTORY_REQ,
                    EGS_USE_ITEM_IN_INVENTORY_ACK, r, a );
        CHECK( ok && a.m_iOK == 501, "P14 use missing -> 501" );

        r.m_iItemUID = uidNoCube;          // canUseInventory = false
        ok = req14( EGS_USE_ITEM_IN_INVENTORY_REQ,
                    EGS_USE_ITEM_IN_INVENTORY_ACK, r, a );
        CHECK( ok && a.m_iOK == 503, "P14 use !canUse -> 503" );

        r.m_iItemUID = uidLvl;             // useLv 5 > unit level 3
        ok = req14( EGS_USE_ITEM_IN_INVENTORY_REQ,
                    EGS_USE_ITEM_IN_INVENTORY_ACK, r, a );
        CHECK( ok && a.m_iOK == 502, "P14 use level -> 502" );

        r.m_iItemUID = uidUse;             // 78020 qty100 canUse lv0
        const long long ed0 = sqlEd();
        ok = req14( EGS_USE_ITEM_IN_INVENTORY_REQ,
                    EGS_USE_ITEM_IN_INVENTORY_ACK, r, a );
        CHECK( ok && a.m_iOK == 0, "P14 use ok iOK0" );
        CHECK( a.m_iUsedItemID == 78020 && a.m_iWarpPointMapID == 0 &&
               a.m_iTempCode == 77 && a.m_iED == ed0,
               "P14 use ack ids/temp/ED" );
        KInventoryItemInfo row{};
        CHECK( vecFind( a.m_vecKInventorySlotInfo, uidUse, row ) &&
               row.m_kItemInfo.m_iQuantity == 99,
               "P14 use ack qty 100->99" );
        char msg[120];
        snprintf( msg, sizeof( msg ), "P14 use sql qty=%lld",
                  sqlQty( uidUse ) );
        CHECK( sqlQty( uidUse ) == 99, msg );
    }

    // ==================== USE_QUICK_SLOT (S_ROOM) ====================
    {
        // VERIFY_STATE is S_ROOM only -- open an RT_PVP room (Phase 5
        // path) to get there from the field.
        KEGS_CREATE_ROOM_REQ creq{};
        creq.m_bObserver = false;
        creq.m_RoomInfo.m_RoomType = 0;            // RT_PVP
        creq.m_RoomInfo.m_RoomName = L"p14";
        creq.m_RoomInfo.m_iPVPChannelClass = KPVPChannelInfo::PCC_PLAY;
        creq.m_RoomInfo.m_PVPGameType = 1;
        creq.m_RoomInfo.m_WinKillNum = 5;
        creq.m_RoomInfo.m_fPlayTime = 180.0f;
        creq.m_RoomInfo.m_MaxSlot = 4;
        KEGS_CREATE_ROOM_ACK cack{};
        ok = req14( EGS_CREATE_ROOM_REQ, EGS_CREATE_ROOM_ACK, creq, cack );
        CHECK( ok && cack.m_iOK == 0, "P14 CREATE_ROOM RT_PVP iOK0" );

        KEGS_USE_QUICK_SLOT_REQ r{};
        KEGS_USE_QUICK_SLOT_ACK a{};
        r.m_sSlotID = 16;                   // BaseSlotSize(ST_QUICK)=16
        ok = req14( EGS_USE_QUICK_SLOT_REQ, EGS_USE_QUICK_SLOT_ACK, r, a );
        CHECK( ok && a.m_iOK == 101, "P14 quick slot range -> 101" );

        r.m_sSlotID = 1;                    // empty slot
        ok = req14( EGS_USE_QUICK_SLOT_REQ, EGS_USE_QUICK_SLOT_ACK, r, a );
        CHECK( ok && a.m_iOK == 101, "P14 quick empty -> 101" );

        r.m_sSlotID = 0;
        ok = req14( EGS_USE_QUICK_SLOT_REQ, EGS_USE_QUICK_SLOT_ACK, r, a );
        CHECK( ok && a.m_iOK == 0, "P14 quick ok iOK0" );
        CHECK( a.m_ItemID == 72000 &&
               a.m_InventorySlotInfo.m_iItemUID == uidQuick &&
               a.m_InventorySlotInfo.m_kItemInfo.m_iQuantity == 99,
               "P14 quick ack item/uid/qty 100->99" );
        char msg[120];
        snprintf( msg, sizeof( msg ), "P14 quick sql qty=%lld",
                  sqlQty( uidQuick ) );
        CHECK( sqlQty( uidQuick ) == 99, msg );

        ok = req14( EGS_USE_QUICK_SLOT_REQ, EGS_USE_QUICK_SLOT_ACK, r, a );
        CHECK( ok && a.m_iOK == 101,
               "P14 quick cooldown (60s) -> 101" );

        KEGS_LEAVE_ROOM_REQ lreq{};
        KEGS_LEAVE_ROOM_ACK lack{};
        ok = req14( EGS_LEAVE_ROOM_REQ, EGS_LEAVE_ROOM_ACK, lreq, lack );
        CHECK( ok, "P14 LEAVE_ROOM ack" );
    }

    ::close( fd );
    printf( "[P14] done\n" );
}

// ---------------------------------------------------------------------------
// Phase 15: set bonus (GetEquippedStat step 9 -- closes D11-2 / D12-1).
// Fixtures (Item.lua m_SetID + tools/data/SetItem.src.tsv); Villager1 is
// UC_ARME_VIOLET_MAGE (unit_class=2) so the ARME twin sets equip:
//   set 151: five FASHION defence pieces 130235..130239, tiers 2/4/5 --
//     tier2 [2802] and tier4 [2802,5640] are KStat no-ops, tier5 adds
//     options 314/414/520/620 = +100 atkP/atkM/defP/defM.  Piece socket
//     2302 (130235/36) = HP rate 0.02 -> +2*145 HP at unit level 4
//     (exp 3900, hpOnePoint = 100+15*(4-1) = 145).
//   set 221: five FASHION defence pieces 130560..130564 (socket 1401
//     all-zero; flat stats 5/5/30/30 on BODY+LEG, 10/10/10/10 on HAIR),
//     tier5 = option 2320 HP rate 0.2 -> +20*145 = +2900 HP.
//   set 2689: 30247/30248 carry m_SetID but SetItem ships no row ->
//     GetSetItem null path (no bonus, no crash): 30247 flat/socket 0,
//     30248 flat atk 10/10 + socket 40103 zero.
// Tier pick = highest exact needPartsNum <= count (Inventory.cpp:2477
// walk-down); unknown set ids skip at 9-1 before any count.
static void Test_P15_SetBonus()
{
    printf( "\n[P15] set bonus (step 9: tiers 2/4/5 + null-set path)\n" );
    // fresh inventory so P14 leftovers cannot skew the deltas
    P5_SqlExec( "DELETE FROM unit_items WHERE unit_uid = "
                "(SELECT unit_uid FROM units WHERE nick='Villager1');" );
    P5_SqlExec( "UPDATE units SET exp=3900 WHERE nick='Villager1';" );
    SpiType spi = 0;
    int64_t uid = 0;
    int fd = P5_EnterField( "phase2user", "s3cret!", "Villager1", spi, uid );
    if( fd < 0 ) { CHECK( false, "P15 enter field" ); return; }
    KEvent ev;
    bool ok = uid > 0;
    CHECK( ok, "P15 field + unit uid" );

    // inventory slots of the twelve bought pieces (item id -> cat/slot)
    std::map<int, std::pair<int, int>> inv;
    {
        KEGS_BUY_ED_ITEM_REQ req;
        req.m_bDebug = true;
        req.m_sPeriod = 0;
        req.m_mapItem[130235] = 1;   // set151 BODY (fashion)
        req.m_mapItem[130236] = 1;   // set151 LEG
        req.m_mapItem[130237] = 1;   // set151 HAND
        req.m_mapItem[130238] = 1;   // set151 FOOT
        req.m_mapItem[130239] = 1;   // set151 HAIR
        req.m_mapItem[130560] = 1;   // set221 BODY
        req.m_mapItem[130561] = 1;   // set221 LEG
        req.m_mapItem[130562] = 1;   // set221 HAND
        req.m_mapItem[130563] = 1;   // set221 FOOT
        req.m_mapItem[130564] = 1;   // set221 HAIR
        req.m_mapItem[30247] = 1;    // set2689 FACE3 (no SetItem row)
        req.m_mapItem[30248] = 1;    // set2689 LEG
        KEvent q;
        q.SetData( PI_GS_USER, nullptr, EGS_BUY_ED_ITEM_REQ, req );
        ok = SendEvent( fd, spi, q ) &&
             RecvUntil( fd, spi, EGS_BUY_ED_ITEM_ACK, &ev );
        CHECK( ok, "P15 debug BUY ACK" );
        if( ok )
        {
            KSerializer ks;
            ks.BeginReading( &ev.m_kbuff );
            KEGS_BUY_ED_ITEM_ACK ack;
            ks.Get( ack );
            ks.EndReading();
            CHECK( ack.m_iOK == 0 && ack.m_vecInventorySlotInfo.size() == 12,
                   "P15 BUY vec==12 (debug)" );
            for( const auto& it : ack.m_vecInventorySlotInfo )
                inv[it.m_kItemInfo.m_iItemID] =
                    std::make_pair( (int)it.m_cSlotCategory,
                                    (int)it.m_sSlotID );
            CHECK( (int)inv.size() == 12, "P15 BUY slots assigned" );
        }
    }
    if( !ok ) { ::close( fd ); return; }

    auto changeSlot = [&]( int fc, int fs, int tc, int ts ) -> bool {
        KEGS_CHANGE_INVENTORY_SLOT_ITEM_REQ req;
        req.m_cFromSlotType = (char)fc;
        req.m_iFromSlotID = fs;
        req.m_cToSlotType = (char)tc;
        req.m_iToSlotID = ts;
        KEvent q;
        q.SetData( PI_GS_USER, nullptr,
                   EGS_CHANGE_INVENTORY_SLOT_ITEM_REQ, req );
        return SendEvent( fd, spi, q ) &&
               RecvEvent( fd, spi, ev ) &&
               ev.m_usEventID == EGS_CHANGE_INVENTORY_SLOT_ITEM_ACK;
    };
    auto roomStat = [&]( KStat& out ) -> bool {
        if( !RecvEvent( fd, spi, ev ) ||
            ev.m_usEventID != EGS_CHANGE_EQUIPPED_ITEM_IN_ROOM_NOT )
            return false;
        KSerializer ks;
        ks.BeginReading( &ev.m_kbuff );
        KEGS_CHANGE_EQUIPPED_ITEM_IN_ROOM_NOT n;
        ks.Get( n );
        ks.EndReading();
        out = n.m_kGameStat;
        return true;
    };
    struct P15Delta { long hp, atkP, atkM, defP, defM; };
    auto delta = []( const KStat& a, const KStat& b ) -> P15Delta {
        return P15Delta{ (long)a.m_iBaseHP - (long)b.m_iBaseHP,
                         (long)a.m_iAtkPhysic - (long)b.m_iAtkPhysic,
                         (long)a.m_iAtkMagic - (long)b.m_iAtkMagic,
                         (long)a.m_iDefPhysic - (long)b.m_iDefPhysic,
                         (long)a.m_iDefMagic - (long)b.m_iDefMagic };
    };
    auto isD = []( const P15Delta& d, long hp, long ap, long am,
                   long dp, long dm ) {
        bool r = d.hp == hp && d.atkP == ap && d.atkM == am &&
                 d.defP == dp && d.defM == dm;
        if( !r )
            fprintf( stderr, "[P15] delta got (%ld,%ld,%ld,%ld,%ld) "
                     "want (%ld,%ld,%ld,%ld,%ld)\n",
                     d.hp, d.atkP, d.atkM, d.defP, d.defM,
                     hp, ap, am, dp, dm );
        return r;
    };
    auto equip = [&]( int iid, int nesi, KStat& out ) -> bool {
        const auto s = inv.at( iid );
        return changeSlot( s.first, s.second, 9, nesi ) && roomStat( out );
    };
    auto unequip = [&]( int iid, int nesi, KStat& out ) -> bool {
        const auto s = inv.at( iid );
        return changeSlot( 9, nesi, s.first, s.second ) && roomStat( out );
    };

    // ---- tutorial room (RT_DUNGEON, bIsDungeon = true) ----
    {
        KEGS_CREATE_TUTORIAL_ROOM_REQ creq{};
        creq.m_RoomInfo.m_RoomType = 1;
        creq.m_RoomInfo.m_iDungeonID = 30040;
        creq.m_RoomInfo.m_DifficultyLevel = 0;
        KEvent q;
        q.SetData( PI_GS_USER, nullptr, EGS_CREATE_TUTORIAL_ROOM_REQ, creq );
        ok = SendEvent( fd, spi, q ) &&
             RecvUntil( fd, spi, EGS_CREATE_TUTORIAL_ROOM_ACK, &ev );
        CHECK( ok, "P15 CREATE_TUTORIAL ACK" );
    }
    if( !ok ) { ::close( fd ); return; }

    // NESI E_EQUIP slot ids (phase9_data.h NOW_EQIP_SLOT_ID)
    const int kHair = 0, kBody = 2, kLeg = 4, kHand = 6, kFoot = 8;
    const int kFace3 = 13, kAcLeg = 15;

    // ---- baseline: one set151 piece alone (count 1 -> no tier) ----
    KStat sA, sBase;
    ok = equip( 130235, kBody, sA ) && unequip( 130235, kBody, sBase );
    CHECK( ok && isD( delta( sA, sBase ), 290, 0, 0, 0, 0 ),
           "P15 piece socket 2302: +290 HP (2*145), no atk/def" );

    // ---- set 150: count 1..5, tier5 (+100 x4) only at the fifth ----
    KStat s1, s2, s3, s4, s5, s4b;
    ok = equip( 130235, kBody, s1 );
    CHECK( ok && isD( delta( s1, sBase ), 290, 0, 0, 0, 0 ),
           "P15 set151 count1: piece sockets only, no tier" );
    ok = equip( 130236, kLeg, s2 );
    CHECK( ok && isD( delta( s2, s1 ), 290, 0, 0, 0, 0 ),
           "P15 set151 count2: tier2 = KStat no-op" );
    ok = equip( 130237, kHand, s3 );
    CHECK( ok && isD( delta( s3, s2 ), 0, 0, 0, 0, 0 ),
           "P15 set151 count3: walk-down picks tier2 (no-op)" );
    ok = equip( 130238, kFoot, s4 );
    CHECK( ok && isD( delta( s4, s3 ), 0, 0, 0, 0, 0 ),
           "P15 set151 count4: tier4 = KStat no-op" );
    ok = equip( 130239, kHair, s5 );
    CHECK( ok && isD( delta( s5, s4 ), 0, 100, 100, 100, 100 ),
           "P15 set151 count5: tier5 options 314/414/520/620 = +100 x4" );
    ok = unequip( 130239, kHair, s4b );
    CHECK( ok && isD( delta( s4b, s5 ), 0, -100, -100, -100, -100 ),
           "P15 set151 unequip: back to tier4 (-100 x4)" );
    KStat sBack;
    ok = unequip( 130238, kFoot, sBack ) &&
         unequip( 130237, kHand, sBack ) &&
         unequip( 130236, kLeg, sBack ) &&
         unequip( 130235, kBody, sBack );
    CHECK( ok && isD( delta( sBack, sBase ), 0, 0, 0, 0, 0 ),
           "P15 set151 full unequip restores base" );

    // ---- set 220: tiers 2/4 no-op, tier5 = HP-rate 0.2 -> +2900 ----
    KStat t1, t2, t3, t4, t5, tBack;
    ok = equip( 130560, kBody, t1 );
    CHECK( ok && isD( delta( t1, sBase ), 0, 5, 5, 30, 30 ),
           "P15 set221 count1: flat 5/5/30/30, no tier" );
    ok = equip( 130561, kLeg, t2 );
    CHECK( ok && isD( delta( t2, t1 ), 0, 5, 5, 30, 30 ),
           "P15 set221 count2: tier2 = KStat no-op + flat 5/5/30/30" );
    ok = equip( 130562, kHand, t3 );
    CHECK( ok && isD( delta( t3, t2 ), 0, 25, 25, 0, 0 ),
           "P15 set221 count3: flat atk 25/25 (HAND), tier2 no-op" );
    ok = equip( 130563, kFoot, t4 );
    CHECK( ok && isD( delta( t4, t3 ), 0, 25, 25, 0, 0 ),
           "P15 set221 count4: flat atk 25/25 (FOOT), tier4 no-op" );
    ok = equip( 130564, kHair, t5 );
    CHECK( ok && isD( delta( t5, t4 ), 2900, 10, 10, 10, 10 ),
           "P15 set221 count5: tier5 2320 -> +2900 HP + flat 10x4" );
    ok = unequip( 130564, kHair, tBack ) &&
         unequip( 130563, kFoot, tBack ) &&
         unequip( 130562, kHand, tBack ) &&
         unequip( 130561, kLeg, tBack ) &&
         unequip( 130560, kBody, tBack );
    CHECK( ok && isD( delta( tBack, sBase ), 0, 0, 0, 0, 0 ),
           "P15 set221 full unequip restores base" );

    // ---- set 2689: m_SetID set, no SetItem row -> GetSetItem null ----
    KStat n1, n2, nBack;
    ok = equip( 30247, kFace3, n1 );
    CHECK( ok && isD( delta( n1, sBase ), 0, 0, 0, 0, 0 ),
           "P15 null set2689 piece1: no bonus, no crash (9-1 skip)" );
    ok = equip( 30248, kAcLeg, n2 );
    CHECK( ok && isD( delta( n2, n1 ), 0, 10, 10, 0, 0 ),
           "P15 null set2689 piece2: flat atk 10/10 only" );
    ok = unequip( 30248, kAcLeg, nBack ) &&
         unequip( 30247, kFace3, nBack );
    CHECK( ok && isD( delta( nBack, sBase ), 0, 0, 0, 0, 0 ),
           "P15 null set2689 unequip restores base" );

    KEGS_LEAVE_ROOM_REQ lreq{};
    KEvent q2;
    q2.SetData( PI_GS_USER, nullptr, EGS_LEAVE_ROOM_REQ, lreq );
    ok = SendEvent( fd, spi, q2 ) &&
         RecvUntil( fd, spi, EGS_LEAVE_ROOM_ACK, &ev );
    CHECK( ok, "P15 LEAVE_ROOM ACK" );

    ::close( fd );
    printf( "[P15] done\n" );
}

// ---------------------------------------------------------------------------
// Phase 16: inventory space truth (PORTING D3/D7) + temp inventory (D3).
// BUY count = UNITS (merge into PT_QUANTITY stacks first, remainder ->
// rows of min(rem, templet.quantity); ENDURANCE one qty1 row per unit,
// Inventory.cpp:6008 #else walk); a full category fails the space gate
// BEFORE any mutation (ERR_BUY_ED_ITEM_05 = 151, ED untouched); a drop
// pickup whose insert cannot fit parks in the temp inventory
// (EGS_GET_ITEM_TEMP_INVENTORY_NOT); claim: miss -> 104, full -> 105
// (temp kept), success -> 0 + slots; delete always ACK0; LEAVE_ROOM
// clears the temp list.
static void Test_P16_InventorySpace()
{
    printf( "\n[P16] space truth (D3/D7) + temp inventory\n" );
    // fresh inventory so the units/merge tests start from empty
    P5_SqlExec( "DELETE FROM unit_items WHERE unit_uid = "
                "(SELECT unit_uid FROM units WHERE nick='Villager1');" );
    SpiType spi = 0;
    int64_t uid = 0;
    int fd = P5_EnterField( "phase2user", "s3cret!", "Villager1", spi, uid );
    if( fd < 0 ) { CHECK( false, "P16 enter field" ); return; }
    KEvent ev;
    bool ok = uid > 0;
    CHECK( ok, "P16 field + unit uid" );

    int lastED = -1;
    std::vector<KInventoryItemInfo> lastVec;
    auto buy = [&]( int iid, int count, bool debug, int wantOK,
                    size_t wantVec ) -> bool {
        KEGS_BUY_ED_ITEM_REQ req;
        req.m_bDebug = debug;
        req.m_sPeriod = 0;
        req.m_mapItem[iid] = count;
        KEvent q;
        q.SetData( PI_GS_USER, nullptr, EGS_BUY_ED_ITEM_REQ, req );
        if( !( SendEvent( fd, spi, q ) &&
               RecvUntil( fd, spi, EGS_BUY_ED_ITEM_ACK, &ev ) ) )
            return false;
        KSerializer ks;
        ks.BeginReading( &ev.m_kbuff );
        KEGS_BUY_ED_ITEM_ACK ack;
        ks.Get( ack );
        ks.EndReading();
        lastED = ack.m_iED;
        lastVec = ack.m_vecInventorySlotInfo;
        if( ack.m_iOK != wantOK ||
            ack.m_vecInventorySlotInfo.size() != wantVec )
        {
            fprintf( stderr, "[P16] buy id=%d count=%d debug=%d: iOK=%d "
                     "(want %d) vec=%zu (want %zu)\n", iid, count,
                     (int)debug, ack.m_iOK, wantOK,
                     ack.m_vecInventorySlotInfo.size(), wantVec );
            return false;
        }
        return true;
    };

    // ---- units semantics on a fresh unit -------------------------------
    // price = price * count: one real unit of77000 (price100) = -100 ED
    const long long ed0 = P5_SqlED( "Villager1" );
    CHECK( ed0 > 0, "P16 unit holds ED" );
    ok = buy( 77000, 1, false, 0, 1 );
    CHECK( ok && lastED == (int)( ed0 - 100 ),
           "P16 buy price*count: ED -100 for count=1" );
    CHECK( ok && lastVec.size() == 1 &&
           lastVec[0].m_kItemInfo.m_iQuantity == 1,
           "P16 count=units: fresh QUANTITY row qty1 (original: qty100)" );
    // +50 merges into the existing stack (PrepareInsert merge-first)
    ok = buy( 77000, 50, true, 0, 1 );
    CHECK( ok && lastVec.size() == 1 &&
           lastVec[0].m_kItemInfo.m_iQuantity == 51,
           "P16 merge: +50 into qty1 stack -> qty51, one slot touched" );
    // +99: stack fills to the templet cap100, remainder50 -> new row
    ok = buy( 77000, 99, true, 0, 2 );
    CHECK( ok && lastVec.size() == 2 &&
           lastVec[0].m_kItemInfo.m_iQuantity == 100 &&
           lastVec[1].m_kItemInfo.m_iQuantity == 50,
           "P16 overflow: fill to100 + new row min(rem,Q)=50" );
    // ENDURANCE: count = units -> three separate qty1 rows
    ok = buy( 10040201, 3, true, 0, 3 );
    CHECK( ok, "P16 endurance count=units: three rows" );
    CHECK( lastED == (int)( ed0 - 100 ),
           "P16 debug buys leave ED untouched" );

    // ---- fill every shop category (ST_EQUIP..ST_AVARTA) to its cap ----
    // filler = templet30247 (period0); NOT EXISTS keeps the buy rows
    {
        static char sql[1 << 20];
        size_t off = 0;
        auto sizeOf = []( int c ) -> int {
            switch( c ) {
            case 4: return 24;      // ST_SPECIAL
            case 7: return 224;     // ST_AVARTA
            default: return 16;     // equip/acc/material/quest/quick
            }
        };
        for( int cat = 1; cat <= 7; ++cat )
        {
            for( int sl = 0; sl < sizeOf( cat ); ++sl )
            {
                int n = snprintf( sql + off, sizeof( sql ) - off,
                    "INSERT INTO unit_items(unit_uid,item_id,"
                    "slot_category,slot_id,quantity,period_type,usage_type)"
                    " SELECT %lld,30247,%d,%d,1,0,3"
                    " WHERE NOT EXISTS(SELECT 1 FROM unit_items"
                    " WHERE unit_uid=%lld AND slot_category=%d"
                    " AND slot_id=%d);",
                    (long long)uid, cat, sl, (long long)uid, cat, sl );
                if( n <= 0 || off + (size_t)n >= sizeof( sql ) )
                {
                    off = sizeof( sql );   // signal overflow
                    break;
                }
                off += (size_t)n;
            }
            if( off >= sizeof( sql ) )
                break;
        }
        CHECK( off < sizeof( sql ), "P16 fill SQL built" );
        ok = off < sizeof( sql ) && P5_SqlExec( sql );
        CHECK( ok, "P16 fill all categories to cap" );
    }

    // ---- full category: BUY -> ERR_BUY_ED_ITEM_05, ED untouched -------
    ok = buy( 72000, 1, false, 151, 0 );
    CHECK( ok && lastED == (int)( ed0 - 100 ),
           "P16 full cat BUY -> 151, ED untouched" );

    // ---- dungeon run: group-item drop parks in the temp inventory -----
    {
        KEGS_CREATE_TUTORIAL_ROOM_REQ creq{};
        creq.m_RoomInfo.m_RoomType = 1;
        creq.m_RoomInfo.m_iDungeonID = 30040;
        creq.m_RoomInfo.m_DifficultyLevel = 0;
        KEvent q;
        q.SetData( PI_GS_USER, nullptr, EGS_CREATE_TUTORIAL_ROOM_REQ, creq );
        ok = SendEvent( fd, spi, q ) &&
             RecvUntil( fd, spi, EGS_CREATE_TUTORIAL_ROOM_ACK, &ev );
        CHECK( ok, "P16 CREATE_TUTORIAL ACK" );
    }
    if( !ok ) { ::close( fd ); return; }
    {
        KEGS_MY_USER_UNIT_INFO_TO_SERVER_REQ req{};
        KEvent q;
        q.SetData( PI_GS_USER, nullptr,
                   EGS_MY_USER_UNIT_INFO_TO_SERVER_REQ, req );
        ok = SendEvent( fd, spi, q ) &&
             RecvUntil( fd, spi, EGS_MY_USER_UNIT_INFO_TO_SERVER_ACK, &ev );
        CHECK( ok, "P16 MY_USER_UNIT_INFO ACK" );
    }
    {
        int diff = 0;
        KEvent q;
        q.SetData( PI_GS_USER, nullptr, EGS_CHANGE_DUNGEON_DIFFICULTY_REQ,
                   diff );
        ok = SendEvent( fd, spi, q ) &&
             RecvUntil( fd, spi, EGS_CHANGE_DUNGEON_DIFFICULTY_ACK, &ev );
        CHECK( ok, "P16 CHANGE_DIFFICULTY ACK" );
        ok = RecvEvent( fd, spi, ev ) &&
             ev.m_usEventID == EGS_CHANGE_DUNGEON_DIFFICULTY_NOT;
        CHECK( ok, "P16 CHANGE_DIFFICULTY NOT" );
    }
    {
        KEGS_CHANGE_READY_REQ req;
        req.m_bReady = true;
        KEvent q;
        q.SetData( PI_GS_USER, nullptr, EGS_CHANGE_READY_REQ, req );
        ok = SendEvent( fd, spi, q ) &&
             RecvUntil( fd, spi, EGS_CHANGE_READY_ACK, &ev );
        CHECK( ok, "P16 CHANGE_READY ACK" );
        ok = RecvEvent( fd, spi, ev ) && ev.m_usEventID == EGS_CHANGE_READY_NOT;
        CHECK( ok, "P16 CHANGE_READY NOT" );
    }
    {
        KEGS_STATE_CHANGE_GAME_START_REQ req{};
        req.m_sWorldID = 63;
        req.m_iDungeonID = 30040;
        KEvent q;
        q.SetData( PI_GS_USER, nullptr, EGS_STATE_CHANGE_GAME_START_REQ,
                   req );
        ok = SendEvent( fd, spi, q ) &&
             RecvUntil( fd, spi, EGS_STATE_CHANGE_GAME_START_ACK, &ev );
        CHECK( ok, "P16 GAME_START ACK" );
        ok = RecvEvent( fd, spi, ev ) &&
             ev.m_usEventID == EGS_STATE_CHANGE_GAME_START_NOT;
        CHECK( ok, "P16 GAME_START NOT" );
    }
    {
        KEGS_GAME_LOADING_REQ req;
        req.m_iLoadingProgress = 100;
        req.m_iUnitLevel = 1;
        KEvent q;
        q.SetData( PI_GS_USER, nullptr, EGS_GAME_LOADING_REQ, req );
        ok = SendEvent( fd, spi, q ) &&
             RecvUntil( fd, spi, EGS_GAME_LOADING_ACK, &ev );
        CHECK( ok, "P16 GAME_LOADING ACK" );
        ok = RecvUntil( fd, spi, EGS_PLAY_START_NOT, &ev );
        CHECK( ok, "P16 PLAY_START_NOT after loading" );
    }
    if( !ok ) { ::close( fd ); return; }

    // one kill loop: park the group-item drop (coins never insert)
    int tempUID = 0;
    int tempItem = 0;
    for( int kill = 0; kill < 12 && tempUID == 0; ++kill )
    {
        int64_t npcUid = 0;
        {
            KEGS_NPC_UNIT_CREATE_REQ req{};
            KNPCUnitReq one{};
            one.m_NPCID = 26;   // kMonster14: ~90%/kill group drop (4012 -> 109945 QUANTITY)
            one.m_Level = 1;
            one.m_bActive = true;
            req.m_vecNPCUnitReq.push_back( one );
            KEvent q;
            q.SetData( PI_GS_USER, nullptr, EGS_NPC_UNIT_CREATE_REQ, req );
            ok = SendEvent( fd, spi, q ) &&
                 RecvUntil( fd, spi, EGS_NPC_UNIT_CREATE_ACK, &ev );
            if( !ok ) { CHECK( false, "P16 NPC_CREATE ACK" ); break; }
            ok = RecvEvent( fd, spi, ev ) &&
                 ev.m_usEventID == EGS_NPC_UNIT_CREATE_NOT;
            if( !ok ) { CHECK( false, "P16 NPC_CREATE NOT" ); break; }
            KSerializer ks;
            ks.BeginReading( &ev.m_kbuff );
            KEGS_NPC_UNIT_CREATE_NOT np;
            ks.Get( np );
            ks.EndReading();
            if( np.m_vecNPCUnitAck.empty() ||
                np.m_vecNPCUnitAck[0].m_kNPCUnitReq.m_UID <= 0 )
            {
                CHECK( false, "P16 NPC_CREATE uid assigned" );
                break;
            }
            npcUid = np.m_vecNPCUnitAck[0].m_kNPCUnitReq.m_UID;
        }
        {
            KEGS_NPC_UNIT_DIE_REQ req{};
            req.m_nDieNPCUID = (int)npcUid;
            KEvent q;
            q.SetData( PI_GS_USER, nullptr, EGS_NPC_UNIT_DIE_REQ, req );
            ok = SendEvent( fd, spi, q ) &&
                 RecvUntil( fd, spi, EGS_NPC_UNIT_DIE_ACK, &ev );
            if( !ok ) { CHECK( false, "P16 NPC_DIE ACK" ); break; }
            ok = RecvEvent( fd, spi, ev ) &&
                 ev.m_usEventID == EGS_NPC_UNIT_DIE_NOT;
            if( !ok ) { CHECK( false, "P16 NPC_DIE NOT" ); break; }
            ok = RecvEvent( fd, spi, ev ) &&
                 ev.m_usEventID == EGS_DROP_ITEM_NOT;
            if( !ok ) { CHECK( false, "P16 DROP_ITEM_NOT after die" ); break; }
            KSerializer ks;
            ks.BeginReading( &ev.m_kbuff );
            KEGS_DROP_ITEM_NOT dp;
            ks.Get( dp );
            ks.EndReading();
            // pick every non-coin drop; a full inventory parks it in temp
            for( const auto& d : dp.m_DropItemDataList )
            {
                if( d.m_iItemID == 127000 || d.m_iItemID == 127010 ||
                    d.m_iItemID == 127020 )
                    continue;   // ED coins never enter the inventory
                KEGS_GET_ITEM_REQ req{};
                req.m_iDropItemUID = d.m_iDropItemUID;
                req.m_kItemInfo.m_iItemID = d.m_iItemID;
                KEvent q;
                q.SetData( PI_GS_USER, nullptr, EGS_GET_ITEM_REQ, req );
                bool gok = SendEvent( fd, spi, q ) &&
                           RecvUntil( fd, spi, EGS_GET_ITEM_ACK, &ev );
                if( gok )
                {
                    KSerializer ks2;
                    ks2.BeginReading( &ev.m_kbuff );
                    KPacketOK gack;
                    ks2.Get( gack );
                    ks2.EndReading();
                    if( gack.m_iOK != 0 )
                    {
                        fprintf( stderr, "[P16] GET_ITEM id=%d -> %d\n",
                                 d.m_iItemID, gack.m_iOK );
                        continue;
                    }
                }
                // insert cannot fit -> TEMP_INVENTORY_NOT after the
                // room GET_ITEM_NOT broadcast (npc26 never drops OUTLAY,
                // so the temp packet always follows)
                if( RecvUntil( fd, spi,
                               EGS_GET_ITEM_TEMP_INVENTORY_NOT, &ev ) )
                {
                    KSerializer ks3;
                    ks3.BeginReading( &ev.m_kbuff );
                    KEGS_GET_ITEM_TEMP_INVENTORY_NOT tn;
                    ks3.Get( tn );
                    ks3.EndReading();
                    tempUID = tn.m_kTempInvenItem.m_iTempItemUID;
                    tempItem = tn.m_kTempInvenItem.m_iItemID;
                    fprintf( stderr,
                             "[P16] parked temp uid=%d item=%d qty=%d\n",
                             tempUID, tempItem,
                             tn.m_kTempInvenItem.m_iQuantity );
                    break;
                }
            }
        }
    }
    CHECK( tempUID > 0, "P16 group drop parks in temp inventory" );
    if( tempUID <= 0 ) { ::close( fd ); return; }

    // ---- claim while the inventory is still full -> ERR_ITEM_12 ------
    {
        KEGS_GET_TEMP_ITEM_REQ req{};
        req.m_iTempItemUID = tempUID;
        KEvent q;
        q.SetData( PI_GS_USER, nullptr, EGS_GET_TEMP_ITEM_REQ, req );
        ok = SendEvent( fd, spi, q ) &&
             RecvUntil( fd, spi, EGS_GET_TEMP_ITEM_ACK, &ev );
        CHECK( ok, "P16 claim-full ACK" );
        if( ok )
        {
            KSerializer ks;
            ks.BeginReading( &ev.m_kbuff );
            KEGS_GET_TEMP_ITEM_ACK ack;
            ks.Get( ack );
            ks.EndReading();
            CHECK( ack.m_iOK == 105 && ack.m_iTempItemUID == tempUID,
                   "P16 full inventory claim -> ERR_ITEM_12 (105)" );
        }
    }

    // ---- free one slot per category (drop the first filler each) ------
    {
        char sql[512];
        snprintf( sql, sizeof( sql ),
                  "DELETE FROM unit_items WHERE item_uid IN "
                  "(SELECT MIN(item_uid) FROM unit_items WHERE unit_uid=%lld"
                  " AND item_id=30247 GROUP BY slot_category);",
                  (long long)uid );
        CHECK( P5_SqlExec( sql ), "P16 free one slot per category" );
    }

    // ---- claim now succeeds -> ACK0 + one slot; second claim -> 104 ---
    {
        KEGS_GET_TEMP_ITEM_REQ req{};
        req.m_iTempItemUID = tempUID;
        KEvent q;
        q.SetData( PI_GS_USER, nullptr, EGS_GET_TEMP_ITEM_REQ, req );
        ok = SendEvent( fd, spi, q ) &&
             RecvUntil( fd, spi, EGS_GET_TEMP_ITEM_ACK, &ev );
        CHECK( ok, "P16 claim-ok ACK" );
        if( ok )
        {
            KSerializer ks;
            ks.BeginReading( &ev.m_kbuff );
            KEGS_GET_TEMP_ITEM_ACK ack;
            ks.Get( ack );
            ks.EndReading();
            CHECK( ack.m_iOK == 0 && ack.m_iItemID == tempItem &&
                   ack.m_iTempItemUID == tempUID &&
                   ack.m_vecInventorySlotInfo.size() == 1,
                   "P16 claim ok: ACK0 + itemID + one slot" );
        }
        // gone now -> ERR_ITEM_11
        ok = SendEvent( fd, spi, q ) &&
             RecvUntil( fd, spi, EGS_GET_TEMP_ITEM_ACK, &ev );
        CHECK( ok, "P16 re-claim ACK" );
        if( ok )
        {
            KSerializer ks;
            ks.BeginReading( &ev.m_kbuff );
            KEGS_GET_TEMP_ITEM_ACK ack;
            ks.Get( ack );
            ks.EndReading();
            CHECK( ack.m_iOK == 104, "P16 claimed temp gone -> 104" );
        }
    }

    // ---- DELETE_TEMP: park another one, delete it (always ACK0) -------
    auto parkOne = [&]() -> int {
        // refill so the next pickup cannot fit
        static char sql[1 << 20];
        size_t off = 0;
        auto sizeOf = []( int c ) -> int {
            switch( c ) {
            case 4: return 24;
            case 7: return 224;
            default: return 16;
            }
        };
        for( int cat = 1; cat <= 7; ++cat )
            for( int sl = 0; sl < sizeOf( cat ); ++sl )
            {
                int n = snprintf( sql + off, sizeof( sql ) - off,
                    "INSERT INTO unit_items(unit_uid,item_id,"
                    "slot_category,slot_id,quantity,period_type,usage_type)"
                    " SELECT %lld,30247,%d,%d,1,0,3"
                    " WHERE NOT EXISTS(SELECT 1 FROM unit_items"
                    " WHERE unit_uid=%lld AND slot_category=%d"
                    " AND slot_id=%d);",
                    (long long)uid, cat, sl, (long long)uid, cat, sl );
                if( n <= 0 || off + (size_t)n >= sizeof( sql ) )
                    return -1;
                off += (size_t)n;
            }
        if( !P5_SqlExec( sql ) )
            return -1;
        for( int attempt = 0; attempt < 12; ++attempt )
        {
            int64_t npcUid = 0;
            KEGS_NPC_UNIT_CREATE_REQ nreq{};
            KNPCUnitReq one{};
            one.m_NPCID = 26;   // kMonster14: ~90%/kill group drop (4012 -> 109945 QUANTITY)
            one.m_Level = 1;
            one.m_bActive = true;
            nreq.m_vecNPCUnitReq.push_back( one );
            KEvent q;
            q.SetData( PI_GS_USER, nullptr, EGS_NPC_UNIT_CREATE_REQ, nreq );
            if( !( SendEvent( fd, spi, q ) &&
                   RecvUntil( fd, spi, EGS_NPC_UNIT_CREATE_ACK, &ev ) ) )
                return -1;
            if( !( RecvEvent( fd, spi, ev ) &&
                   ev.m_usEventID == EGS_NPC_UNIT_CREATE_NOT ) )
                return -1;
            KSerializer ks;
            ks.BeginReading( &ev.m_kbuff );
            KEGS_NPC_UNIT_CREATE_NOT np;
            ks.Get( np );
            ks.EndReading();
            if( np.m_vecNPCUnitAck.empty() )
                return -1;
            npcUid = np.m_vecNPCUnitAck[0].m_kNPCUnitReq.m_UID;
            KEGS_NPC_UNIT_DIE_REQ dreq{};
            dreq.m_nDieNPCUID = (int)npcUid;
            KEvent q2;
            q2.SetData( PI_GS_USER, nullptr, EGS_NPC_UNIT_DIE_REQ, dreq );
            if( !( SendEvent( fd, spi, q2 ) &&
                   RecvUntil( fd, spi, EGS_NPC_UNIT_DIE_ACK, &ev ) ) )
                return -1;
            if( !( RecvEvent( fd, spi, ev ) &&
                   ev.m_usEventID == EGS_NPC_UNIT_DIE_NOT ) )
                return -1;
            if( !( RecvEvent( fd, spi, ev ) &&
                   ev.m_usEventID == EGS_DROP_ITEM_NOT ) )
                return -1;
            KSerializer ks2;
            ks2.BeginReading( &ev.m_kbuff );
            KEGS_DROP_ITEM_NOT dp;
            ks2.Get( dp );
            ks2.EndReading();
            for( const auto& d : dp.m_DropItemDataList )
            {
                if( d.m_iItemID == 127000 || d.m_iItemID == 127010 ||
                    d.m_iItemID == 127020 )
                    continue;
                KEGS_GET_ITEM_REQ greq{};
                greq.m_iDropItemUID = d.m_iDropItemUID;
                greq.m_kItemInfo.m_iItemID = d.m_iItemID;
                KEvent q3;
                q3.SetData( PI_GS_USER, nullptr, EGS_GET_ITEM_REQ, greq );
                if( !( SendEvent( fd, spi, q3 ) &&
                       RecvUntil( fd, spi, EGS_GET_ITEM_ACK, &ev ) ) )
                    continue;
                if( RecvUntil( fd, spi,
                               EGS_GET_ITEM_TEMP_INVENTORY_NOT, &ev ) )
                {
                    KSerializer ks3;
                    ks3.BeginReading( &ev.m_kbuff );
                    KEGS_GET_ITEM_TEMP_INVENTORY_NOT tn;
                    ks3.Get( tn );
                    ks3.EndReading();
                    return tn.m_kTempInvenItem.m_iTempItemUID;
                }
            }
        }
        return -1;
    };

    int t2 = parkOne();
    CHECK( t2 > 0, "P16 park second temp item" );
    if( t2 > 0 )
    {
        KEGS_DELETE_TEMP_ITEM_REQ dreq{};
        dreq.m_iTempItemUID = t2;
        KEvent q;
        q.SetData( PI_GS_USER, nullptr, EGS_DELETE_TEMP_ITEM_REQ, dreq );
        ok = SendEvent( fd, spi, q ) &&
             RecvUntil( fd, spi, EGS_DELETE_TEMP_ITEM_ACK, &ev );
        CHECK( ok, "P16 DELETE_TEMP ACK" );
        if( ok )
        {
            KSerializer ks;
            ks.BeginReading( &ev.m_kbuff );
            KEGS_DELETE_TEMP_ITEM_ACK ack;
            ks.Get( ack );
            ks.EndReading();
            CHECK( ack.m_iOK == 0 && ack.m_iTempItemUID == t2,
                   "P16 DELETE_TEMP always ACK0" );
        }
        // deleted -> claim misses with104 (also: missing uid -> ACK0 warn)
        KEGS_GET_TEMP_ITEM_REQ creq{};
        creq.m_iTempItemUID = t2;
        KEvent q2;
        q2.SetData( PI_GS_USER, nullptr, EGS_GET_TEMP_ITEM_REQ, creq );
        ok = SendEvent( fd, spi, q2 ) &&
             RecvUntil( fd, spi, EGS_GET_TEMP_ITEM_ACK, &ev );
        CHECK( ok, "P16 claim-deleted ACK" );
        if( ok )
        {
            KSerializer ks;
            ks.BeginReading( &ev.m_kbuff );
            KEGS_GET_TEMP_ITEM_ACK ack;
            ks.Get( ack );
            ks.EndReading();
            CHECK( ack.m_iOK == 104, "P16 deleted temp claim -> 104" );
        }
        // missing uid delete: still ACK0 (original warns only)
        dreq.m_iTempItemUID = t2 + 9999;
        KEvent q3;
        q3.SetData( PI_GS_USER, nullptr, EGS_DELETE_TEMP_ITEM_REQ, dreq );
        ok = SendEvent( fd, spi, q3 ) &&
             RecvUntil( fd, spi, EGS_DELETE_TEMP_ITEM_ACK, &ev );
        CHECK( ok, "P16 DELETE missing uid ACK" );
        if( ok )
        {
            KSerializer ks;
            ks.BeginReading( &ev.m_kbuff );
            KEGS_DELETE_TEMP_ITEM_ACK ack;
            ks.Get( ack );
            ks.EndReading();
            CHECK( ack.m_iOK == 0, "P16 DELETE missing uid still ACK0" );
        }
    }

    // ---- LEAVE_ROOM clears the pending temp list ----------------------
    int t3 = parkOne();
    CHECK( t3 > 0, "P16 park third temp item" );
    if( t3 > 0 )
    {
        KEGS_LEAVE_ROOM_REQ lreq{};
        KEvent q;
        q.SetData( PI_GS_USER, nullptr, EGS_LEAVE_ROOM_REQ, lreq );
        ok = SendEvent( fd, spi, q ) &&
             RecvUntil( fd, spi, EGS_LEAVE_ROOM_ACK, &ev );
        CHECK( ok, "P16 LEAVE_ROOM ACK" );
        // state stays S_ROOM until STATE_CHANGE_FIELD -> gate still open
        KEGS_GET_TEMP_ITEM_REQ creq{};
        creq.m_iTempItemUID = t3;
        KEvent q2;
        q2.SetData( PI_GS_USER, nullptr, EGS_GET_TEMP_ITEM_REQ, creq );
        ok = SendEvent( fd, spi, q2 ) &&
             RecvUntil( fd, spi, EGS_GET_TEMP_ITEM_ACK, &ev );
        CHECK( ok, "P16 claim-after-leave ACK" );
        if( ok )
        {
            KSerializer ks;
            ks.BeginReading( &ev.m_kbuff );
            KEGS_GET_TEMP_ITEM_ACK ack;
            ks.Get( ack );
            ks.EndReading();
            CHECK( ack.m_iOK == 104,
                   "P16 LEAVE_ROOM clears temp inventory" );
        }
    }

    ::close( fd );
    printf( "[P16] done\n" );
}

// ---------------------------------------------------------------------------
// Phase 17 (D8): GET_MY_INVENTORY once-only gate (Inventory.h:911
// m_setGetMyInventory -- GetInventoryInfo bForce=false marks the category
// on the first call even when empty, so a second call carries no NOTs at
// all; cleared by KInventory::Init at SELECT_UNIT) and the picked-item
// tally: GSUserRoomCommon.cpp:2808/:3068 ERM_GET_ITEM_COMPLETE_NOT ->
// RoomUser::AddItem (+1 per distinct item id, map value ignored) ->
// ResultProcess.cpp:1776 -> GSUserDungeon.cpp:1447
// EGS_UPDATE_UNIT_INFO_NOT.m_mapItemObtained (result-screen lines).
// Depends on Test_P16 leaving a non-empty inventory (main order).
static void Test_P17_RoomTally()
{
    printf( "\n[P17] GET_MY_INVENTORY once-only + picked-item tally\n" );
    SpiType spi = 0;
    int64_t uid = 0;
    int fd = P5_EnterField( "phase2user", "s3cret!", "Villager1", spi, uid );
    if( fd < 0 ) { CHECK( false, "P17 enter field" ); return; }
    KEvent ev;
    bool ok = uid > 0;
    CHECK( ok, "P17 field + unit uid" );

    // ---- (a) once-only: first call carries NOTs, second call is bare ---
    {
        int nots = 0;
        ok = SendSimple( fd, spi, EGS_GET_MY_INVENTORY_REQ );
        CHECK( ok, "P17 first GET_MY_INVENTORY sent" );
        for( ;; )
        {
            if( !RecvEvent( fd, spi, ev ) ) break;
            if( ev.m_usEventID == EGS_GET_MY_INVENTORY_ACK ) break;
            if( ev.m_usEventID == EGS_SELECT_UNIT_INVENTORY_INFO_NOT )
                ++nots;
        }
        CHECK( nots > 0, "P17 first GET_MY_INVENTORY carries category NOTs" );

        ok = SendSimple( fd, spi, EGS_GET_MY_INVENTORY_REQ );
        std::vector<unsigned> seen;
        ok = RecvUntil( fd, spi, EGS_GET_MY_INVENTORY_ACK, &ev, &seen );
        bool anyNot = false;
        for( unsigned id : seen )
            if( id == EGS_SELECT_UNIT_INVENTORY_INFO_NOT ) anyNot = true;
        CHECK( ok && !anyNot,
               "P17 second GET_MY_INVENTORY is once-only (ACK, no NOTs)" );
    }

    // ---- (b) dungeon run: one direct pickup + one claim pickup --------
    // fresh inventory so the first pickup inserts directly (no temp)
    P5_SqlExec( "DELETE FROM unit_items WHERE unit_uid = "
                "(SELECT unit_uid FROM units WHERE nick='Villager1');" );

    {
        KEGS_CREATE_TUTORIAL_ROOM_REQ creq{};
        creq.m_RoomInfo.m_RoomType = 1;
        creq.m_RoomInfo.m_iDungeonID = 30040;
        creq.m_RoomInfo.m_DifficultyLevel = 0;
        KEvent q;
        q.SetData( PI_GS_USER, nullptr, EGS_CREATE_TUTORIAL_ROOM_REQ, creq );
        ok = SendEvent( fd, spi, q ) &&
             RecvUntil( fd, spi, EGS_CREATE_TUTORIAL_ROOM_ACK, &ev );
        CHECK( ok, "P17 CREATE_TUTORIAL ACK" );
    }
    if( !ok ) { ::close( fd ); return; }
    {
        KEGS_MY_USER_UNIT_INFO_TO_SERVER_REQ req{};
        KEvent q;
        q.SetData( PI_GS_USER, nullptr,
                   EGS_MY_USER_UNIT_INFO_TO_SERVER_REQ, req );
        ok = SendEvent( fd, spi, q ) &&
             RecvUntil( fd, spi, EGS_MY_USER_UNIT_INFO_TO_SERVER_ACK, &ev );
        CHECK( ok, "P17 MY_USER_UNIT_INFO ACK" );
    }
    {
        int diff = 0;
        KEvent q;
        q.SetData( PI_GS_USER, nullptr, EGS_CHANGE_DUNGEON_DIFFICULTY_REQ,
                   diff );
        ok = SendEvent( fd, spi, q ) &&
             RecvUntil( fd, spi, EGS_CHANGE_DUNGEON_DIFFICULTY_ACK, &ev );
        CHECK( ok, "P17 CHANGE_DIFFICULTY ACK" );
        ok = RecvEvent( fd, spi, ev ) &&
             ev.m_usEventID == EGS_CHANGE_DUNGEON_DIFFICULTY_NOT;
        CHECK( ok, "P17 CHANGE_DIFFICULTY NOT" );
    }
    {
        KEGS_CHANGE_READY_REQ req;
        req.m_bReady = true;
        KEvent q;
        q.SetData( PI_GS_USER, nullptr, EGS_CHANGE_READY_REQ, req );
        ok = SendEvent( fd, spi, q ) &&
             RecvUntil( fd, spi, EGS_CHANGE_READY_ACK, &ev );
        CHECK( ok, "P17 CHANGE_READY ACK" );
        ok = RecvEvent( fd, spi, ev ) && ev.m_usEventID == EGS_CHANGE_READY_NOT;
        CHECK( ok, "P17 CHANGE_READY NOT" );
    }
    {
        KEGS_STATE_CHANGE_GAME_START_REQ req{};
        req.m_sWorldID = 63;
        req.m_iDungeonID = 30040;
        KEvent q;
        q.SetData( PI_GS_USER, nullptr, EGS_STATE_CHANGE_GAME_START_REQ,
                   req );
        ok = SendEvent( fd, spi, q ) &&
             RecvUntil( fd, spi, EGS_STATE_CHANGE_GAME_START_ACK, &ev );
        CHECK( ok, "P17 GAME_START ACK" );
        ok = RecvEvent( fd, spi, ev ) &&
             ev.m_usEventID == EGS_STATE_CHANGE_GAME_START_NOT;
        CHECK( ok, "P17 GAME_START NOT" );
    }
    {
        KEGS_GAME_LOADING_REQ req;
        req.m_iLoadingProgress = 100;
        req.m_iUnitLevel = 1;
        KEvent q;
        q.SetData( PI_GS_USER, nullptr, EGS_GAME_LOADING_REQ, req );
        ok = SendEvent( fd, spi, q ) &&
             RecvUntil( fd, spi, EGS_GAME_LOADING_ACK, &ev );
        CHECK( ok, "P17 GAME_LOADING ACK" );
        ok = RecvUntil( fd, spi, EGS_PLAY_START_NOT, &ev );
        CHECK( ok, "P17 PLAY_START_NOT after loading" );
    }
    if( !ok ) { ::close( fd ); return; }

    // kill loop: create NPC26 (kMonster14 ~90% group drop), die it, pick
    // the first non-coin drop; returns the picked item id or -1.
    auto killAndPick = [&]( bool wantTemp, int& outItem,
                            int& outTemp ) -> bool {
        for( int attempt = 0; attempt < 12; ++attempt )
        {
            int64_t npcUid = 0;
            {
                KEGS_NPC_UNIT_CREATE_REQ nreq{};
                KNPCUnitReq one{};
                one.m_NPCID = 26;
                one.m_Level = 1;
                one.m_bActive = true;
                nreq.m_vecNPCUnitReq.push_back( one );
                KEvent q;
                q.SetData( PI_GS_USER, nullptr, EGS_NPC_UNIT_CREATE_REQ,
                           nreq );
                if( !( SendEvent( fd, spi, q ) &&
                       RecvUntil( fd, spi, EGS_NPC_UNIT_CREATE_ACK, &ev ) ) )
                    return false;
                if( !( RecvEvent( fd, spi, ev ) &&
                       ev.m_usEventID == EGS_NPC_UNIT_CREATE_NOT ) )
                    return false;
                KSerializer ks;
                ks.BeginReading( &ev.m_kbuff );
                KEGS_NPC_UNIT_CREATE_NOT np;
                ks.Get( np );
                ks.EndReading();
                if( np.m_vecNPCUnitAck.empty() ||
                    np.m_vecNPCUnitAck[0].m_kNPCUnitReq.m_UID <= 0 )
                    return false;
                npcUid = np.m_vecNPCUnitAck[0].m_kNPCUnitReq.m_UID;
            }
            {
                KEGS_NPC_UNIT_DIE_REQ dreq{};
                dreq.m_nDieNPCUID = (int)npcUid;
                KEvent q;
                q.SetData( PI_GS_USER, nullptr, EGS_NPC_UNIT_DIE_REQ, dreq );
                if( !( SendEvent( fd, spi, q ) &&
                       RecvUntil( fd, spi, EGS_NPC_UNIT_DIE_ACK, &ev ) ) )
                    return false;
                if( !( RecvEvent( fd, spi, ev ) &&
                       ev.m_usEventID == EGS_NPC_UNIT_DIE_NOT ) )
                    return false;
                if( !( RecvEvent( fd, spi, ev ) &&
                       ev.m_usEventID == EGS_DROP_ITEM_NOT ) )
                    return false;
                KSerializer ks;
                ks.BeginReading( &ev.m_kbuff );
                KEGS_DROP_ITEM_NOT dp;
                ks.Get( dp );
                ks.EndReading();
                for( const auto& d : dp.m_DropItemDataList )
                {
                    if( d.m_iItemID == 127000 || d.m_iItemID == 127010 ||
                        d.m_iItemID == 127020 )
                        continue;   // ED coins never enter the inventory
                    KEGS_GET_ITEM_REQ greq{};
                    greq.m_iDropItemUID = d.m_iDropItemUID;
                    greq.m_kItemInfo.m_iItemID = d.m_iItemID;
                    KEvent q2;
                    q2.SetData( PI_GS_USER, nullptr, EGS_GET_ITEM_REQ,
                                greq );
                    if( !( SendEvent( fd, spi, q2 ) &&
                           RecvUntil( fd, spi, EGS_GET_ITEM_ACK, &ev ) ) )
                        return false;
                    {
                        KSerializer ks2;
                        ks2.BeginReading( &ev.m_kbuff );
                        KPacketOK gack;
                        ks2.Get( gack );
                        ks2.EndReading();
                        if( gack.m_iOK != 0 )
                            continue;
                    }
                    outItem = d.m_iItemID;
                    if( wantTemp )
                    {
                        if( RecvUntil( fd, spi,
                                       EGS_GET_ITEM_TEMP_INVENTORY_NOT,
                                       &ev ) )
                        {
                            KSerializer ks3;
                            ks3.BeginReading( &ev.m_kbuff );
                            KEGS_GET_ITEM_TEMP_INVENTORY_NOT tn;
                            ks3.Get( tn );
                            ks3.EndReading();
                            outTemp = tn.m_kTempInvenItem.m_iTempItemUID;
                            return outTemp > 0;
                        }
                        return false;
                    }
                    // direct insert: the REALTIME_NOT must follow the
                    // GET_ITEM_NOT broadcast
                    return RecvUntil( fd, spi,
                                      EGS_GET_ITEM_REALTIME_NOT, &ev );
                }
            }
        }
        return false;
    };

    int directId = -1, directTmp = 0;
    ok = killAndPick( false, directId, directTmp );
    CHECK( ok && directId > 0, "P17 direct pickup (RT NOT) after wipe" );

    // Pin the temp-park path: drop ids roll off the live server RNG
    // (shifted by every e2e/testclient run since server start), so the
    // second drop can legally match directId -- PrepareInsert would then
    // MERGE into that PT_QUANTITY stack (cap 100) and never reach the
    // temp branch, cascading the four asserts below. The settlement
    // tally is room-memory (TallyPickedP17), so removing the row does
    // not affect it; D16-3 then validates the surviving fill rows.
    {
        char sql[256];
        snprintf( sql, sizeof(sql),
                  "DELETE FROM unit_items WHERE unit_uid=%lld AND item_id=%d;",
                  (long long)uid, directId );
        CHECK( P5_SqlExec( sql ), "P17 drop direct-pickup row (pin temp path)" );
    }

    // fill every category to the cap so the next pickup cannot fit
    {
        static char sql[1 << 20];
        size_t off = 0;
        auto sizeOf = []( int c ) -> int {
            switch( c ) {
            case 4: return 24;
            case 7: return 224;
            default: return 16;
            }
        };
        for( int cat = 1; cat <= 7; ++cat )
        {
            for( int sl = 0; sl < sizeOf( cat ); ++sl )
            {
                int n = snprintf( sql + off, sizeof( sql ) - off,
                    "INSERT INTO unit_items(unit_uid,item_id,"
                    "slot_category,slot_id,quantity,period_type,usage_type)"
                    " SELECT %lld,30247,%d,%d,1,0,3"
                    " WHERE NOT EXISTS(SELECT 1 FROM unit_items"
                    " WHERE unit_uid=%lld AND slot_category=%d"
                    " AND slot_id=%d);",
                    (long long)uid, cat, sl, (long long)uid, cat, sl );
                if( n <= 0 || off + (size_t)n >= sizeof( sql ) )
                { off = sizeof( sql ); break; }
                off += (size_t)n;
            }
            if( off >= sizeof( sql ) ) break;
        }
        ok = off < sizeof( sql ) && P5_SqlExec( sql );
        CHECK( ok, "P17 fill all categories to cap" );
    }

    int claimId = -1, tempUID = 0;
    ok = killAndPick( true, claimId, tempUID );
    CHECK( ok && tempUID > 0, "P17 second pickup parks in temp" );

    // free one slot per category, then claim -> ACK0 (tally site #2)
    {
        char sql[512];
        snprintf( sql, sizeof( sql ),
                  "DELETE FROM unit_items WHERE item_uid IN "
                  "(SELECT MIN(item_uid) FROM unit_items WHERE unit_uid=%lld"
                  " AND item_id=30247 GROUP BY slot_category);",
                  (long long)uid );
        CHECK( P5_SqlExec( sql ), "P17 free one slot per category" );
    }
    int claimOk = -1;
    {
        KEGS_GET_TEMP_ITEM_REQ creq{};
        creq.m_iTempItemUID = tempUID;
        KEvent q;
        q.SetData( PI_GS_USER, nullptr, EGS_GET_TEMP_ITEM_REQ, creq );
        ok = SendEvent( fd, spi, q ) &&
             RecvUntil( fd, spi, EGS_GET_TEMP_ITEM_ACK, &ev );
        CHECK( ok, "P17 claim ACK" );
        if( ok )
        {
            KSerializer ks;
            ks.BeginReading( &ev.m_kbuff );
            KEGS_GET_TEMP_ITEM_ACK ack;
            ks.Get( ack );
            ks.EndReading();
            claimOk = ack.m_iOK;
            CHECK( ack.m_iOK == 0 && ack.m_iTempItemUID == tempUID,
                   "P17 claim ok (ACK0)" );
        }
    }

    // ---- settlement: UPDATE_UNIT_INFO_NOT carries the tally ------------
    {
        KEGS_END_GAME_REQ req{};
        KEvent q;
        q.SetData( PI_GS_USER, nullptr, EGS_END_GAME_REQ, req );
        ok = SendEvent( fd, spi, q ) &&
             RecvUntil( fd, spi, EGS_END_GAME_ACK, &ev );
        CHECK( ok, "P17 END_GAME ACK" );
        ok = RecvUntil( fd, spi, EGS_END_GAME_NOT, &ev );
        CHECK( ok, "P17 END_GAME NOT" );
    }
    {
        KEGS_MY_USER_UNIT_INFO_TO_SERVER_REQ req{};
        req.m_kMyPlayResult.m_TotalScore = 100;
        req.m_kMyPlayResult.m_ComboScore = 50;
        req.m_kMyPlayResult.m_TechScore = 200;
        KEvent q;
        q.SetData( PI_GS_USER, nullptr,
                   EGS_MY_USER_UNIT_INFO_TO_SERVER_REQ, req );
        ok = SendEvent( fd, spi, q ) &&
             RecvUntil( fd, spi, EGS_MY_USER_UNIT_INFO_TO_SERVER_ACK, &ev );
        CHECK( ok, "P17 MY_USER_UNIT_INFO ACK (post END_GAME)" );
    }
    ok = RecvUntil( fd, spi, EGS_END_GAME_DUNGEON_RESULT_DATA_NOT, &ev );
    CHECK( ok, "P17 RESULT_DATA NOT" );
    // Phase 23: a level-up at settlement inserts a gameEnd=false refresh
    // (GSUserFunction:8363) ahead of the result's own gameEnd=true update
    // (GSUserDungeon:1446) -- skip to the latter.
    KEGS_UPDATE_UNIT_INFO_NOT up;
    for( ;; )
    {
        ok = RecvUntil( fd, spi, EGS_UPDATE_UNIT_INFO_NOT, &ev );
        if( !ok )
            break;
        KSerializer ks;
        ks.BeginReading( &ev.m_kbuff );
        ks.Get( up );
        ks.EndReading();
        if( up.m_bGameEnd )
            break;
    }
    CHECK( ok, "P17 UPDATE_UNIT_INFO NOT" );
    if( ok )
    {
        CHECK( up.m_bGameEnd, "P17 UPDATE_UNIT_INFO gameEnd" );
        long sum = 0;
        for( const auto& kv : up.m_mapItemObtained )
            sum += kv.second;
        const auto it = up.m_mapItemObtained.find( directId );
        CHECK( it != up.m_mapItemObtained.end() && it->second >= 1,
               "P17 tally counts the direct pickup" );
        fprintf( stderr, "[P17] tally sum=%ld direct=%d(claim=%d ok=%d)\n",
                 sum, directId, claimId, claimOk );
        CHECK( claimOk == 0 && sum >= 2,
               "P17 tally counts direct + claim (sum >= 2)" );
    }

    // Phase 21 (D16-3): ground pickup inserts quantity=1 -- BOTH original
    // GET_ITEM builds hardcode kItemInfo.m_iQuantity = 1
    // (GSUserRoomCommon.cpp:2693 / :4500), so a PT_QUANTITY templet with
    // stack cap 100 (e.g. 109945) must land as a single unit. The
    // inventory was wiped at P17 start, so every surviving row is either
    // a qty1 30247 fill or one of the two pickups -- none may carry
    // templet-quantity inflation.
    {
        long long bad = P5_SqlCount(
            "SELECT COUNT(*) FROM unit_items WHERE unit_uid ="
            " (SELECT unit_uid FROM units WHERE nick='Villager1')"
            " AND quantity != 1;" );
        CHECK( bad == 0, "P17 every inventory row is quantity==1 (D16-3)" );
    }

    {
        KEGS_LEAVE_ROOM_REQ lreq{};
        KEvent q;
        q.SetData( PI_GS_USER, nullptr, EGS_LEAVE_ROOM_REQ, lreq );
        ok = SendEvent( fd, spi, q ) &&
             RecvUntil( fd, spi, EGS_LEAVE_ROOM_ACK, &ev );
        CHECK( ok, "P17 LEAVE_ROOM ACK" );
    }
    ::close( fd );
    printf( "[P17] done\n" );
}

// ---------------------------------------------------------------------------
// Phase 18 (D14-6): item_state init -- KInventoryItem ctor
// CheckAndUpdateItemState (InventoryItem.cpp:105/:370) derives the state
// on EVERY construction, so a stored value is never trusted: templet with
// a random-socket group list + no assigned random sockets ->
// IS_NOT_EVALUATED(2), else IS_NORMAL(1) (missing templet -> 1).
// Covers both paths: raw-DB rows (schema default 0 must be ignored on
// read) and AddUnitItem inserts (must store the derived value).
static void Test_P18_ItemStateInit()
{
    printf( "\n[P18] item_state init (D14-6 derive on insert + read)\n" );
    char sql[512];

    // ---- legacy rows: raw SQL insert leaves item_state at default 0 ----
    P5_SqlExec( "DELETE FROM unit_items WHERE unit_uid = "
                "(SELECT unit_uid FROM units WHERE nick='Villager1');" );
    P5_SqlExec( "INSERT INTO unit_items(unit_uid,item_id,slot_category,"
                "slot_id,quantity,period_type,usage_type) SELECT unit_uid,"
                "30155,5,0,1,1,1 FROM units WHERE nick='Villager1';" );
    P5_SqlExec( "INSERT INTO unit_items(unit_uid,item_id,slot_category,"
                "slot_id,quantity,period_type,usage_type) SELECT unit_uid,"
                "77000,5,1,1,2,10 FROM units WHERE nick='Villager1';" );
    const long long legRsg = P13_SqlInt(
        "SELECT item_uid FROM unit_items WHERE item_id=30155;" );
    const long long legPlain = P13_SqlInt(
        "SELECT item_uid FROM unit_items WHERE item_id=77000;" );
    CHECK( legRsg > 0 && legPlain > 0, "P18 legacy rows inserted" );
    snprintf( sql, sizeof( sql ),
              "SELECT item_state FROM unit_items WHERE item_uid=%lld;",
              legRsg );
    CHECK( P13_SqlInt( sql ) == 0, "P18 raw insert stores state 0" );

    SpiType spi = 0;
    int64_t uid = 0;
    int fd = P5_EnterField( "phase2user", "s3cret!", "Villager1", spi, uid );
    if( fd < 0 ) { CHECK( false, "P18 enter field" ); return; }
    KEvent ev;
    CHECK( uid > 0, "P18 field + unit uid" );

    // ---- read path: first GET_MY_INVENTORY must derive 2/1 --------------
    {
        bool sent = SendSimple( fd, spi, EGS_GET_MY_INVENTORY_REQ );
        CHECK( sent, "P18 GET_MY_INVENTORY sent" );
        int stRsg = -1, stPlain = -1;
        for( ;; )
        {
            if( !RecvEvent( fd, spi, ev ) ) break;
            if( ev.m_usEventID == EGS_GET_MY_INVENTORY_ACK ) break;
            if( ev.m_usEventID != EGS_SELECT_UNIT_INVENTORY_INFO_NOT )
                continue;
            KSerializer ks;
            ks.BeginReading( &ev.m_kbuff );
            KEGS_SELECT_UNIT_INVENTORY_INFO_NOT n;
            ks.Get( n );
            ks.EndReading();
            for( const auto& kv : n.m_mapItem )
            {
                if( kv.second.m_iItemUID == legRsg )
                    stRsg = kv.second.m_kItemInfo.m_cItemState;
                if( kv.second.m_iItemUID == legPlain )
                    stPlain = kv.second.m_kItemInfo.m_cItemState;
            }
        }
        CHECK( stRsg == 2,
               "P18 read-derive: raw rsg row (stored 0) displays 2" );
        CHECK( stPlain == 1,
               "P18 read-derive: raw plain row (stored 0) displays 1" );
    }

    // ---- insert path: debug BUY both items -> stored + wire derived ----
    long long buyRsg = 0, buyPlain = 0;
    {
        KEGS_BUY_ED_ITEM_REQ buy{};
        buy.m_bDebug = true;
        buy.m_sPeriod = 0;
        buy.m_mapItem[30155] = 1;   // rsg {1010} -> 2
        buy.m_mapItem[77000] = 1;   // no rsg      -> 1
        KEvent q;
        q.SetData( PI_GS_USER, nullptr, EGS_BUY_ED_ITEM_REQ, buy );
        bool ok = SendEvent( fd, spi, q ) &&
                  RecvUntil( fd, spi, EGS_BUY_ED_ITEM_ACK, &ev );
        CHECK( ok, "P18 BUY ACK" );
        if( ok )
        {
            KSerializer ks;
            ks.BeginReading( &ev.m_kbuff );
            KEGS_BUY_ED_ITEM_ACK ack;
            ks.Get( ack );
            ks.EndReading();
            CHECK( ack.m_iOK == 0 && ack.m_vecInventorySlotInfo.size() == 2,
                   "P18 BUY ok, two rows" );
            buyRsg = P13_SqlInt( "SELECT item_uid FROM unit_items WHERE"
                                 " item_id=30155 ORDER BY item_uid DESC"
                                 " LIMIT 1;" );
            buyPlain = P13_SqlInt( "SELECT item_uid FROM unit_items WHERE"
                                   " item_id=77000 ORDER BY item_uid DESC"
                                   " LIMIT 1;" );
            CHECK( buyRsg > 0 && buyPlain > 0 &&
                   buyRsg != legRsg && buyPlain != legPlain,
                   "P18 bought rows distinct from legacy" );
            snprintf( sql, sizeof( sql ),
                      "SELECT item_state FROM unit_items WHERE"
                      " item_uid=%lld;", buyRsg );
            const long long st1 = P13_SqlInt( sql );
            snprintf( sql, sizeof( sql ),
                      "SELECT item_state FROM unit_items WHERE"
                      " item_uid=%lld;", buyPlain );
            const long long st2 = P13_SqlInt( sql );
            CHECK( st1 == 2 && st2 == 1,
                   "P18 insert-derive stores 2 (rsg) / 1 (plain)" );
            int w1 = -1, w2 = -1;
            for( const auto& row : ack.m_vecInventorySlotInfo )
            {
                if( row.m_iItemUID == buyRsg )
                    w1 = row.m_kItemInfo.m_cItemState;
                if( row.m_iItemUID == buyPlain )
                    w2 = row.m_kItemInfo.m_cItemState;
                if( row.m_iItemUID == legRsg || row.m_iItemUID == legPlain )
                    CHECK( false, "P18 BUY vec must not carry legacy rows" );
            }
            CHECK( w1 == 2 && w2 == 1,
                   "P18 BUY wire rows display derived 2/1" );
        }
    }

    ::close( fd );
    printf( "[P18] done\n" );
}

// ---------------------------------------------------------------------------
// Phase 20 (D13-7): EnchantItem sealed gate -- IsSealedItem fires before
// the templet gates (Inventory.cpp:12341 -> ERR_ENCHANT_ITEM_14, ordinal
// 596 = NetError_def.h:601 line-5; D13-7's note said 586, which is the
// SEAL handler's broken-item error instead). The pc-bang half (690) is
// data-dead: the NotDBUpdateItem grant system is an unmodelled island and
// Item.lua ships zero m_bIsPcBang templets.
static void Test_P20_EnchantFidelity()
{
    printf( "\n[P20] enchant fidelity: sealed gate596 / unseal reopens\n" );
    P5_SqlExec( "DELETE FROM unit_items WHERE unit_uid="
                "(SELECT unit_uid FROM units WHERE nick='Villager1');" );
    P5_SqlExec( "UPDATE units SET ed=1000000 WHERE nick='Villager1';" );

    SpiType spi = 0;
    int64_t uid = 0;
    int fd = P5_EnterField( "phase2user", "s3cret!", "Villager1", spi, uid );
    if( fd < 0 ) { CHECK( false, "P20 enter field" ); return; }
    KEvent ev;
    bool ok = uid > 0;
    CHECK( ok, "P20 field + unit uid" );

    // --- SQL helpers (P14 pattern) ---
    auto sqlUid = []( int itemId, int ord ) -> int64_t {
        char b[280];
        snprintf( b, sizeof( b ),
                  "SELECT item_uid FROM unit_items WHERE unit_uid="
                  "(SELECT unit_uid FROM units WHERE nick='Villager1')"
                  " AND item_id=%d ORDER BY item_uid LIMIT 1 OFFSET %d;",
                  itemId, ord );
        return (int64_t)P13_SqlInt( b );
    };
    auto sqlInt20 = []( const char* col, int64_t iuid ) -> long long {
        char b[200];
        snprintf( b, sizeof( b ), "SELECT %s FROM unit_items"
                  " WHERE item_uid=%lld;", col, (long long)iuid );
        return P13_SqlInt( b );
    };
    auto sqlEd = []() -> long long {
        return P13_SqlInt( "SELECT ed FROM units WHERE nick='Villager1';" );
    };
    auto sqlStoneQty = []() -> long long {
        return P13_SqlInt(
            "SELECT quantity FROM unit_items WHERE item_uid="
            "(SELECT item_uid FROM unit_items WHERE unit_uid="
            "(SELECT unit_uid FROM units WHERE nick='Villager1')"
            " AND item_id=109950 LIMIT 1);" );
    };
    // one REQ -> matching ACK, parsed into out (req14 pattern).
    auto req20 = [&]( unsigned short reqId, unsigned short ackId,
                      const auto& pkt, auto& out ) -> bool {
        KEvent q;
        q.SetData( PI_GS_USER, nullptr, reqId, pkt );
        if( !SendEvent( fd, spi, q ) || !RecvUntil( fd, spi, ackId, &ev ) )
            return false;
        KSerializer r;
        r.BeginReading( &ev.m_kbuff );
        const bool parsed = r.Get( out );
        r.EndReading();
        return parsed;
    };
    auto ench20 = [&]( int64_t target, KEGS_ENCHANT_ITEM_ACK& out ) -> bool {
        KEGS_ENCHANT_ITEM_REQ req{};
        req.m_iItemUID = target;
        req.m_bIsRareEnchantStone = false;
        req.m_bIsNewEnchant = false;      // old weapon stone path (P13)
        req.m_bIsSupportMaterial = false;
        req.m_bIsEnchantPlus = false;
        req.m_bIsDestroyGuard = false;
        req.m_bDebug = false;
        KEvent q;
        q.SetData( PI_GS_USER, nullptr, EGS_ENCHANT_ITEM_REQ, req );
        if( !SendEvent( fd, spi, q ) || !RecvEvent( fd, spi, ev ) )
            return false;
        if( ev.m_usEventID != EGS_ENCHANT_ITEM_ACK )
            return false;
        KSerializer r;
        r.BeginReading( &ev.m_kbuff );
        r.Get( out );
        r.EndReading();
        return true;
    };

    // --- fixtures: flail (weapon, canEnchant, P14 proved this scroll
    // seals it), elite seal scroll, old weapon stone ---
    int64_t uidW = -1, uidScroll = -1;
    {
        KEGS_BUY_ED_ITEM_REQ buy{};
        buy.m_bDebug = true;
        buy.m_sPeriod = 0;
        buy.m_mapItem[30155] = 1;      // Baradon's Flail (IT_WEAPON)
        buy.m_mapItem[214390] = 100;   // Poru Seal (violet) -> qty100
        buy.m_mapItem[109950] = 100;   // old weapon stone -> qty100
        KEvent q;
        q.SetData( PI_GS_USER, nullptr, EGS_BUY_ED_ITEM_REQ, buy );
        ok = SendEvent( fd, spi, q ) &&
             RecvUntil( fd, spi, EGS_BUY_ED_ITEM_ACK, &ev );
        CHECK( ok, "P20 BUY ack" );
        if( ok )
        {
            KSerializer ks;
            ks.BeginReading( &ev.m_kbuff );
            KEGS_BUY_ED_ITEM_ACK b;
            ks.Get( b );
            ks.EndReading();
            CHECK( b.m_iOK == 0 && b.m_vecInventorySlotInfo.size() == 3,
                   "P20 BUY vec==3 (debug)" );
        }
        uidW = sqlUid( 30155, 0 );
        uidScroll = sqlUid( 214390, 0 );
        CHECK( uidW > 0 && uidScroll > 0, "P20 fixture uids" );
    }
    if( !ok ) { ::close( fd ); return; }

    // ==================== SEAL -> ENCHANT must reject596 ====================
    {
        KEGS_SEAL_ITEM_REQ r{};
        KEGS_SEAL_ITEM_ACK a{};
        r.m_iDestItemUID = uidW;
        r.m_iSealItemUID = uidScroll;
        ok = req20( EGS_SEAL_ITEM_REQ, EGS_SEAL_ITEM_ACK, r, a );
        CHECK( ok && a.m_iOK == 0, "P20 seal ok iOK0" );
        char msg[140];
        snprintf( msg, sizeof( msg ), "P20 seal sql seal_data=%lld (want 101)",
                  sqlInt20( "seal_data", uidW ) );
        CHECK( sqlInt20( "seal_data", uidW ) == 101, msg );

        KEGS_ENCHANT_ITEM_ACK e;
        ok = ench20( uidW, e );
        CHECK( ok, "P20 sealed enchant delivered" );
        snprintf( msg, sizeof( msg ), "P20 sealed enchant ok %d == 596",
                  e.m_iOK );
        CHECK( e.m_iOK == 596, msg );
        snprintf( msg, sizeof( msg ), "P20 sealed enchant lv untouched %lld",
                  sqlInt20( "enchant_level", uidW ) );
        CHECK( sqlInt20( "enchant_level", uidW ) == 0, msg );
        const long long stone0 = sqlStoneQty();
        snprintf( msg, sizeof( msg ), "P20 sealed enchant stone untouched"
                  " %lld", stone0 );
        CHECK( stone0 == 100, msg );
    }

    // ==================== UNSEAL -> gate opens -> full path ====================
    {
        KEGS_UNSEAL_ITEM_REQ ur{};
        KEGS_UNSEAL_ITEM_ACK ua{};
        ur.m_iDestItemUID = uidW;
        ok = req20( EGS_UNSEAL_ITEM_REQ, EGS_UNSEAL_ITEM_ACK, ur, ua );
        CHECK( ok && ua.m_iOK == 0, "P20 unseal ok iOK0" );
        char msg[160];
        snprintf( msg, sizeof( msg ), "P20 unseal sql seal_data=%lld (want 1)",
                  sqlInt20( "seal_data", uidW ) );
        CHECK( sqlInt20( "seal_data", uidW ) == 1, msg );

        const long long ed0 = sqlEd();
        KEGS_ENCHANT_ITEM_ACK e;
        ok = ench20( uidW, e );
        CHECK( ok, "P20 open enchant delivered" );
        snprintf( msg, sizeof( msg ), "P20 open enchant ok %d == 0", e.m_iOK );
        CHECK( e.m_iOK == 0, msg );
        snprintf( msg, sizeof( msg ), "P20 open enchant fee ed %lld == %lld",
                  e.m_iED, ed0 - 7320 );
        CHECK( e.m_iED == ed0 - 7320, msg );   // (int)(146400*.1*.5)=7320
        CHECK( e.m_iEnchantResult == 387 || e.m_iEnchantResult == 388,
               "P20 open enchant result SUCCESS|NO_CHANGE" );
        const long long wantLv =
            ( e.m_iEnchantResult == 387 ) ? 1 : 0;
        snprintf( msg, sizeof( msg ), "P20 open enchant lv %lld == %lld",
                  sqlInt20( "enchant_level", uidW ), wantLv );
        CHECK( sqlInt20( "enchant_level", uidW ) == wantLv, msg );
        snprintf( msg, sizeof( msg ), "P20 open enchant stone %lld == 99",
                  sqlStoneQty() );
        CHECK( sqlStoneQty() == 99, msg );
    }

    ::close( fd );
    printf( "[P20] done\n" );
}

// ---------------------------------------------------------------------------
// Phase 21 audit closes:
//   D16-4 -- DropTable rows whose DropItemList carries ids < 1e6 (small
//            unary weights) were misclassified as GROUP ids by the old
//            IsGroupID(id<1000000) test (FindGroup miss -> itemID=-1 ->
//            never dropped). npc25's d0-fallback row is
//            DropItemList={90070,60} with no groups: pre-fix it can
//            never drop, post-fix it drops whenever the [0,100] roulette
//            lands <=60.
//   D15-1 -- equipped socket EXP/ED rate pipe. The rate options (54
//            SocketData rows with expPer/edPer > 0) are data-unreachable
//            through normal play (kSockOptPool 0/586, kSocketGroup 0
//            rows, set tiers 0, Items baked 0), so the fixture injects
//            [60901,13361] (expPer 0.01 neutral / edPer 1.0 dungeonOnly)
//            into the equipped row's item_socket -- the exact column the
//            stone-insert flow persists to (SetItemSocket) and the rate
//            walk reads (r.sockets) -- standing in for a DB-era socketed
//            item. Exact asserts: EXP socket == (int)(base*0.01f)
//            (min-1 floor), ED bonus == base (edPer 1.0).
//   D10-8 -- UC_ONE_CLASS lv48 second-job weapon (2148000, uclass104):
//            level48 >= useLevel48 passes the level gate, so the reject
//            isolates CompareUnitClass's ONE_CLASS arm. The positive arm
//            needs a third-job unit (class-change island) -- unreachable.
// ---------------------------------------------------------------------------
static void Test_P21_AuditCloses()
{
    printf( "\n[P21] audit closes: D16-4 unary drops, D15-1 rate pipe, "
            "D10-8 lv48 ONE_CLASS\n" );

    // lv48 seed: kTotalExpByLevel[47] = 21337100 (TotalExpForLevel uses
    // index level-1). Must precede the SELECT inside P5_EnterField; the
    // CHAR_LEVEL_UP_NOT only fires on a post-SELECT rise, so no NOT is
    // pending here (P4 covers the NOT itself).
    P5_SqlExec( "UPDATE units SET exp=21337100 WHERE nick='Villager1';" );

    SpiType spi = 0;
    int64_t uid = 0;
    int fd = P5_EnterField( "phase2user", "s3cret!", "Villager1", spi, uid );
    if( fd < 0 ) { CHECK( false, "P21 enter field" ); return; }
    KEvent ev;
    bool ok = uid > 0;
    CHECK( ok, "P21 field + unit uid" );
    if( !ok ) { ::close( fd ); return; }

    // ---- D10-8: ONE_CLASS lv48 weapon must NOT equip ------------------
    {
        int c = -1, s = -1;
        KEGS_BUY_ED_ITEM_REQ breq;
        breq.m_bDebug = true;
        breq.m_sPeriod = 0;
        breq.m_mapItem[2148000] = 1;
        KEvent q;
        q.SetData( PI_GS_USER, nullptr, EGS_BUY_ED_ITEM_REQ, breq );
        ok = SendEvent( fd, spi, q ) &&
             RecvUntil( fd, spi, EGS_BUY_ED_ITEM_ACK, &ev );
        CHECK( ok, "P21 D10-8 debug BUY 2148000" );
        if( ok )
        {
            KSerializer ks;
            ks.BeginReading( &ev.m_kbuff );
            KEGS_BUY_ED_ITEM_ACK ack;
            ks.Get( ack );
            ks.EndReading();
            CHECK( ack.m_iOK == 0, "P21 D10-8 BUY ok" );
            for( const auto& it : ack.m_vecInventorySlotInfo )
                if( it.m_kItemInfo.m_iItemID == 2148000 )
                {
                    c = it.m_cSlotCategory;
                    s = it.m_sSlotID;
                }
        }
        CHECK( c >= 0 && s >= 0, "P21 D10-8 bought row located" );
        if( c >= 0 )
        {
            KEGS_CHANGE_INVENTORY_SLOT_ITEM_REQ mreq;
            mreq.m_cFromSlotType = (char)c;
            mreq.m_iFromSlotID = s;
            mreq.m_cToSlotType = 9;
            mreq.m_iToSlotID = 9;   // NESI_WEAPON_HAND
            KEvent q2;
            q2.SetData( PI_GS_USER, nullptr,
                        EGS_CHANGE_INVENTORY_SLOT_ITEM_REQ, mreq );
            ok = SendEvent( fd, spi, q2 ) &&
                 RecvEvent( fd, spi, ev ) &&
                 ev.m_usEventID == EGS_CHANGE_INVENTORY_SLOT_ITEM_ACK;
            bool rejected = false;
            if( ok )
            {
                KSerializer ks;
                ks.BeginReading( &ev.m_kbuff );
                KEGS_CHANGE_INVENTORY_SLOT_ITEM_ACK ack;
                ks.Get( ack );
                ks.EndReading();
                // gate failure = reply({}) (empty vec, no NOT follows)
                rejected = ack.m_vecInventorySlotInfo.empty();
            }
            CHECK( ok && rejected,
                   "P21 D10-8 ONE_CLASS lv48 weapon rejected (empty ACK)" );
        }
    }

    // ---- shared dungeon-room entry (P17 pattern: field -> PLAY) -------
    auto enterRoom = []( int f, SpiType sp ) -> bool {
        KEvent e2;
        KEGS_CREATE_TUTORIAL_ROOM_REQ creq{};
        creq.m_RoomInfo.m_RoomType = 1;
        creq.m_RoomInfo.m_iDungeonID = 30040;
        creq.m_RoomInfo.m_DifficultyLevel = 0;
        KEvent q;
        q.SetData( PI_GS_USER, nullptr, EGS_CREATE_TUTORIAL_ROOM_REQ, creq );
        bool o = SendEvent( f, sp, q ) &&
                 RecvUntil( f, sp, EGS_CREATE_TUTORIAL_ROOM_ACK, &e2 );
        if( !o ) return false;
        KEGS_MY_USER_UNIT_INFO_TO_SERVER_REQ r1{};
        q.SetData( PI_GS_USER, nullptr,
                   EGS_MY_USER_UNIT_INFO_TO_SERVER_REQ, r1 );
        o = SendEvent( f, sp, q ) &&
            RecvUntil( f, sp, EGS_MY_USER_UNIT_INFO_TO_SERVER_ACK, &e2 );
        if( !o ) return false;
        int diff = 0;
        q.SetData( PI_GS_USER, nullptr,
                   EGS_CHANGE_DUNGEON_DIFFICULTY_REQ, diff );
        o = SendEvent( f, sp, q ) &&
            RecvUntil( f, sp, EGS_CHANGE_DUNGEON_DIFFICULTY_ACK, &e2 ) &&
            RecvEvent( f, sp, e2 ) &&
            e2.m_usEventID == EGS_CHANGE_DUNGEON_DIFFICULTY_NOT;
        if( !o ) return false;
        KEGS_CHANGE_READY_REQ r2;
        r2.m_bReady = true;
        q.SetData( PI_GS_USER, nullptr, EGS_CHANGE_READY_REQ, r2 );
        o = SendEvent( f, sp, q ) &&
            RecvUntil( f, sp, EGS_CHANGE_READY_ACK, &e2 ) &&
            RecvEvent( f, sp, e2 ) &&
            e2.m_usEventID == EGS_CHANGE_READY_NOT;
        if( !o ) return false;
        KEGS_STATE_CHANGE_GAME_START_REQ g{};
        g.m_sWorldID = 63;
        g.m_iDungeonID = 30040;
        q.SetData( PI_GS_USER, nullptr,
                   EGS_STATE_CHANGE_GAME_START_REQ, g );
        o = SendEvent( f, sp, q ) &&
            RecvUntil( f, sp, EGS_STATE_CHANGE_GAME_START_ACK, &e2 ) &&
            RecvEvent( f, sp, e2 ) &&
            e2.m_usEventID == EGS_STATE_CHANGE_GAME_START_NOT;
        if( !o ) return false;
        KEGS_GAME_LOADING_REQ lg;
        lg.m_iLoadingProgress = 100;
        lg.m_iUnitLevel = 48;
        q.SetData( PI_GS_USER, nullptr, EGS_GAME_LOADING_REQ, lg );
        o = SendEvent( f, sp, q ) &&
            RecvUntil( f, sp, EGS_GAME_LOADING_ACK, &e2 ) &&
            RecvUntil( f, sp, EGS_PLAY_START_NOT, &e2 );
        return o;
    };

    // spawn + die one npc; returns the DIE_NOT event (EXP list inside)
    auto spawnDie = []( int f, SpiType sp, int npcId, int level,
                        KEvent& dieNot, bool* got ) -> bool {
        *got = false;
        KEvent e2;
        KEGS_NPC_UNIT_CREATE_REQ nreq{};
        KNPCUnitReq one{};
        one.m_NPCID = npcId;
        one.m_Level = level;
        one.m_bActive = true;
        nreq.m_vecNPCUnitReq.push_back( one );
        KEvent q;
        q.SetData( PI_GS_USER, nullptr, EGS_NPC_UNIT_CREATE_REQ, nreq );
        if( !( SendEvent( f, sp, q ) &&
               RecvUntil( f, sp, EGS_NPC_UNIT_CREATE_ACK, &e2 ) &&
               RecvEvent( f, sp, e2 ) &&
               e2.m_usEventID == EGS_NPC_UNIT_CREATE_NOT ) )
            return false;
        KSerializer ks;
        ks.BeginReading( &e2.m_kbuff );
        KEGS_NPC_UNIT_CREATE_NOT np;
        ks.Get( np );
        ks.EndReading();
        if( np.m_vecNPCUnitAck.empty() ||
            np.m_vecNPCUnitAck[0].m_kNPCUnitReq.m_UID <= 0 )
            return false;
        KEGS_NPC_UNIT_DIE_REQ dreq{};
        dreq.m_nDieNPCUID =
            (int)np.m_vecNPCUnitAck[0].m_kNPCUnitReq.m_UID;
        q.SetData( PI_GS_USER, nullptr, EGS_NPC_UNIT_DIE_REQ, dreq );
        if( !( SendEvent( f, sp, q ) &&
               RecvUntil( f, sp, EGS_NPC_UNIT_DIE_ACK, &e2 ) &&
               RecvEvent( f, sp, e2 ) &&
               e2.m_usEventID == EGS_NPC_UNIT_DIE_NOT ) )
            return false;
        dieNot = e2;
        *got = true;
        return true;
    };

    auto leaveRoom = []( int f, SpiType sp ) -> bool {
        KEvent e2;
        KEGS_LEAVE_ROOM_REQ lreq{};
        KEvent q;
        q.SetData( PI_GS_USER, nullptr, EGS_LEAVE_ROOM_REQ, lreq );
        return SendEvent( f, sp, q ) &&
               RecvUntil( f, sp, EGS_LEAVE_ROOM_ACK, &e2 );
    };

    // ---- session 1: rate-pipe dormant (baseline) ----------------------
    ok = enterRoom( fd, spi );
    CHECK( ok, "P21 session1 room PLAY" );
    if( ok )
    {
        // D16-4: drop the [0,100] roulette shortens blanks; use a 1s
        // recv timeout for the bounded DROP wait (restore to 5s after).
        {
            struct timeval tv1{ 1, 0 };
            ::setsockopt( fd, SOL_SOCKET, SO_RCVTIMEO, &tv1,
                          sizeof( tv1 ) );
        }
        bool found = false;
        for( int i = 0; i < 16 && !found; ++i )
        {
            KEvent dn;
            bool got = false;
            if( !spawnDie( fd, spi, 25, 1, dn, &got ) || !got )
            {
                CHECK( false, "P21 D16-4 npc25 create/die" );
                break;
            }
            // blank rolls emit no DROP_ITEM_NOT at all -> bounded wait
            KEvent de;
            if( RecvUntil( fd, spi, EGS_DROP_ITEM_NOT, &de ) )
            {
                KSerializer ks;
                ks.BeginReading( &de.m_kbuff );
                KEGS_DROP_ITEM_NOT dp;
                ks.Get( dp );
                ks.EndReading();
                for( const auto& d : dp.m_DropItemDataList )
                    if( d.m_iItemID == 90070 )
                        found = true;
            }
        }
        {
            struct timeval tv5{ 5, 0 };
            ::setsockopt( fd, SOL_SOCKET, SO_RCVTIMEO, &tv5,
                          sizeof( tv5 ) );
        }
        CHECK( found,
               "P21 D16-4 small-unary item dropped (npc25 -> 90070)" );

        // D15-1 baseline: no rate option equipped -> socket EXP == 0
        // (npc21 at level 47 keeps the level gap <= 3, lb=1; base EXP
        // > 0 proves the grant ran at all).
        {
            KEvent dn;
            bool got = false;
            if( spawnDie( fd, spi, 21, 47, dn, &got ) && got )
            {
                KSerializer ks;
                ks.BeginReading( &dn.m_kbuff );
                KEGS_NPC_UNIT_DIE_NOT n;
                ks.Get( n );
                ks.EndReading();
                auto it = n.m_EXPList.find( (UidType)uid );
                CHECK( it != n.m_EXPList.end() &&
                       it->second.m_iEXP > 0 &&
                       it->second.m_iSocketOptEXP == 0,
                       "P21 D15-1 baseline socket EXP == 0" );
            }
            else
                CHECK( false, "P21 D15-1 baseline kill" );
        }
        // the baseline kill's DROP_ITEM_NOT (if any) is still queued --
        // LEAVE_ROOM's RecvUntil skips it.
        ok = leaveRoom( fd, spi );
        CHECK( ok, "P21 LEAVE_ROOM after baseline" );
    }

    // ---- D15-1 fixture: fresh weapon + injected rate options ----------
    {
        P5_SqlExec( "DELETE FROM unit_items WHERE unit_uid ="
                    " (SELECT unit_uid FROM units WHERE nick='Villager1');" );
        int c = -1, s = -1;
        KEGS_BUY_ED_ITEM_REQ breq;
        breq.m_bDebug = true;
        breq.m_sPeriod = 0;
        breq.m_mapItem[10040201] = 1;
        KEvent q;
        q.SetData( PI_GS_USER, nullptr, EGS_BUY_ED_ITEM_REQ, breq );
        ok = SendEvent( fd, spi, q ) &&
             RecvUntil( fd, spi, EGS_BUY_ED_ITEM_ACK, &ev );
        CHECK( ok, "P21 D15-1 debug BUY 10040201" );
        if( ok )
        {
            KSerializer ks;
            ks.BeginReading( &ev.m_kbuff );
            KEGS_BUY_ED_ITEM_ACK ack;
            ks.Get( ack );
            ks.EndReading();
            CHECK( ack.m_iOK == 0, "P21 D15-1 BUY ok" );
            for( const auto& it : ack.m_vecInventorySlotInfo )
                if( it.m_kItemInfo.m_iItemID == 10040201 )
                {
                    c = it.m_cSlotCategory;
                    s = it.m_sSlotID;
                }
        }
        CHECK( c >= 0 && s >= 0, "P21 D15-1 bought row located" );
        if( c >= 0 )
        {
            KEGS_CHANGE_INVENTORY_SLOT_ITEM_REQ mreq;
            mreq.m_cFromSlotType = (char)c;
            mreq.m_iFromSlotID = s;
            mreq.m_cToSlotType = 9;
            mreq.m_iToSlotID = 9;   // NESI_WEAPON_HAND
            KEvent q2;
            q2.SetData( PI_GS_USER, nullptr,
                        EGS_CHANGE_INVENTORY_SLOT_ITEM_REQ, mreq );
            ok = SendEvent( fd, spi, q2 ) &&
                 RecvEvent( fd, spi, ev ) &&
                 ev.m_usEventID == EGS_CHANGE_INVENTORY_SLOT_ITEM_ACK;
            bool moved = false;
            if( ok )
            {
                KSerializer ks;
                ks.BeginReading( &ev.m_kbuff );
                KEGS_CHANGE_INVENTORY_SLOT_ITEM_ACK ack;
                ks.Get( ack );
                ks.EndReading();
                moved = ack.m_vecInventorySlotInfo.size() == 2;
            }
            CHECK( moved, "P21 D15-1 weapon equipped to (9,9)" );
        }
        // inject the two rate options into the EQUIPPED row's item_socket
        // BEFORE the session-2 join (FillRoomUserStat caches
        // m_bonusExpRate/m_bonusEdRate at join time).
        {
            char sql[512];
            snprintf( sql, sizeof( sql ),
                      "UPDATE unit_items SET item_socket='[60901,13361]'"
                      " WHERE unit_uid=%lld AND item_id=10040201"
                      " AND slot_category=9;",
                      (long long)uid );
            ok = P5_SqlExec( sql );
            long long n = P5_SqlCount(
                "SELECT COUNT(*) FROM unit_items WHERE unit_uid ="
                " (SELECT unit_uid FROM units WHERE nick='Villager1')"
                " AND item_id=10040201 AND slot_category=9"
                " AND item_socket='[60901,13361]';" );
            CHECK( ok && n == 1, "P21 D15-1 rate options injected" );
        }
        ::close( fd );
        fd = -1;
    }

    // ---- session 2: rate pipe active ----------------------------------
    {
        SpiType spi2 = 0;
        int64_t uid2 = 0;
        fd = P5_EnterField( "phase2user", "s3cret!", "Villager1",
                            spi2, uid2 );
        if( fd < 0 ) { CHECK( false, "P21 session2 enter field" ); return; }
        ok = uid2 > 0 && enterRoom( fd, spi2 );
        CHECK( ok, "P21 session2 room PLAY" );
        if( ok )
        {
            bool expOk = false, edOk = false;
            for( int i = 0; i < 4 && !( expOk && edOk ); ++i )
            {
                KEvent dn;
                bool got = false;
                if( !spawnDie( fd, spi2, 21, 47, dn, &got ) || !got )
                {
                    CHECK( false, "P21 D15-1 rate kill" );
                    break;
                }
                if( !expOk )
                {
                    KSerializer ks;
                    ks.BeginReading( &dn.m_kbuff );
                    KEGS_NPC_UNIT_DIE_NOT n;
                    ks.Get( n );
                    ks.EndReading();
                    auto it = n.m_EXPList.find( (UidType)uid2 );
                    if( it != n.m_EXPList.end() && it->second.m_iEXP > 0 )
                    {
                        // sockExp = (int)(iEXP * 0.01f), min-1 floor when
                        // the product rounds to 0 (lb=1 at gap<=3)
                        int want = (int)( it->second.m_iEXP * 0.01f );
                        if( want == 0 ) want = 1;
                        if( it->second.m_iSocketOptEXP == want )
                            expOk = true;
                    }
                }
                if( !edOk )
                {
                    KEvent de;
                    if( RecvUntil( fd, spi2, EGS_DROP_ITEM_NOT, &de ) )
                    {
                        KSerializer ks;
                        ks.BeginReading( &de.m_kbuff );
                        KEGS_DROP_ITEM_NOT dp;
                        ks.Get( dp );
                        ks.EndReading();
                        for( const auto& d : dp.m_DropItemDataList )
                        {
                            if( d.m_iItemID != 127000 &&
                                d.m_iItemID != 127010 &&
                                d.m_iItemID != 127020 )
                                continue;
                            KEGS_GET_ITEM_REQ greq{};
                            greq.m_iDropItemUID = d.m_iDropItemUID;
                            greq.m_kItemInfo.m_iItemID = d.m_iItemID;
                            KEvent q;
                            q.SetData( PI_GS_USER, nullptr,
                                       EGS_GET_ITEM_REQ, greq );
                            if( !( SendEvent( fd, spi2, q ) &&
                                   RecvUntil( fd, spi2,
                                              EGS_GET_ITEM_ACK, &de ) ) )
                                continue;
                            {
                                KSerializer k2;
                                k2.BeginReading( &de.m_kbuff );
                                KPacketOK ack;
                                k2.Get( ack );
                                k2.EndReading();
                                if( ack.m_iOK != 0 ) continue;
                            }
                            if( !( RecvUntil( fd, spi2,
                                              EGS_GET_ITEM_NOT, &de ) ) )
                                continue;
                            KSerializer k3;
                            k3.BeginReading( &de.m_kbuff );
                            KEGS_GET_ITEM_NOT np;
                            k3.Get( np );
                            k3.EndReading();
                            auto e = np.m_mapGetED.find( (UidType)uid2 );
                            if( e != np.m_mapGetED.end() &&
                                e->second.m_iED > 0 &&
                                e->second.m_iBonusED == e->second.m_iED )
                                edOk = true;
                            break;   // one coin per drop list is enough
                        }
                    }
                }
            }
            CHECK( expOk,
                   "P21 D15-1 socket EXP rate applied "
                   "(m_iSocketOptEXP == (int)(base*0.01f))" );
            CHECK( edOk,
                   "P21 D15-1 socket ED rate applied "
                   "(bonus == base, edPer 1.0)" );
            ok = leaveRoom( fd, spi2 );
            CHECK( ok, "P21 LEAVE_ROOM after rate kills" );
        }
        ::close( fd );
    }

    // cleanup the injected fixture row (later runs re-seed from scratch)
    P5_SqlExec( "UPDATE unit_items SET item_socket='[]' WHERE unit_uid ="
                " (SELECT unit_uid FROM units WHERE nick='Villager1')"
                " AND item_id=10040201;" );
    printf( "[P21] done\n" );
}

// ---------------------------------------------------------------------------
// Phase 7: ChannelServer (ECH_*) -- separate listen port, same handshake.
// ChannelUser flow: VERIFY (S_INIT) -> GET_CHANNEL_LIST ACK+NOT ->
// GET_SERVERGROUP_LIST ACK+NOT -> DISCONNECT id-only ACK, plus the S_INIT
// state gate (GET_CHANNEL_LIST before VERIFY must get no reply).
static void Test_P7_ChannelServer()
{
    printf( "\n[P7] ChannelServer ECH_* flow (port %d)\n", g_chPort );
    int fd = TcpConnect( g_host, g_chPort );
    if( fd < 0 )
    {
        CHECK( false, "P7 connect ch-port" );
        return;
    }

    SpiType spi = 0;
    bool ok = DoHandshake( fd, spi );
    CHECK( ok, "P7 handshake" );
    if( !ok )
    {
        ::close( fd );
        return;
    }

    // -- ECH_VERIFY_ACCOUNT_REQ -> ACK (ChannelUser.cpp:539, S_INIT gate)
    {
        KEvent reqEv;
        KECH_VERIFY_ACCOUNT_REQ req;
        req.m_bLogin = true;
        req.m_wstrID = L"phase2user";
        req.m_wstrPassword = L"s3cret!";
        req.m_iChannelingCode = 0;
        req.m_strMachineID.clear();
        req.m_bIDVerified = false;
        reqEv.SetData( PI_GS_USER, nullptr, ECH_VERIFY_ACCOUNT_REQ, req );
        ok = SendEvent( fd, spi, reqEv );

        KEvent ackEv;
        KECH_VERIFY_ACCOUNT_ACK ack{};
        ok = ok && RecvEvent( fd, spi, ackEv ) &&
             ackEv.m_usEventID == ECH_VERIFY_ACCOUNT_ACK;
        if( ok )
        {
            KSerializer ks;
            ks.BeginReading( &ackEv.m_kbuff );
            ok = ks.Get( ack );
            ks.EndReading();
        }
        CHECK( ok && ack.m_iOK == 0 && ack.m_iUserUID > 0,
               "P7 CH VERIFY ok (iOK=0, uid>0)" );
        CHECK( ok && !ack.m_wstrPassport.empty() &&
               ack.m_wstrCurrentTime.size() >= 19 &&
               ack.m_wstrUserID == L"phase2user",
               "P7 CH VERIFY passport + time + OTP id" );
    }

    // -- ECH_GET_CHANNEL_LIST_REQ (id-only) -> ACK{OK} + NOT (live channel)
    {
        ok = SendSimple( fd, spi, ECH_GET_CHANNEL_LIST_REQ );
        KEvent ev;
        KPacketOK aok{};
        ok = ok && RecvEvent( fd, spi, ev ) &&
             ev.m_usEventID == ECH_GET_CHANNEL_LIST_ACK;
        if( ok )
        {
            KSerializer ks;
            ks.BeginReading( &ev.m_kbuff );
            ok = ks.Get( aok );
            ks.EndReading();
        }
        CHECK( ok && aok.m_iOK == 0, "P7 CH GET_CHANNEL_LIST ACK" );

        KECH_GET_CHANNEL_LIST_NOT notPkt{};
        ok = RecvEvent( fd, spi, ev ) &&
             ev.m_usEventID == ECH_GET_CHANNEL_LIST_NOT;
        if( ok )
        {
            KSerializer ks;
            ks.BeginReading( &ev.m_kbuff );
            ok = ks.Get( notPkt );
            ks.EndReading();
        }
        auto it = notPkt.m_mapChannelList.begin();
        CHECK( ok && notPkt.m_iServerGroupID == 0 &&
               !notPkt.m_mapChannelList.empty() &&
               !it->second.m_wstrIP.empty() &&
               it->second.m_usMasterPort == (unsigned short)g_port,
               "P7 CH NOT carries live channel (ip + GS port)" );
    }

    // -- ECH_GET_SERVERGROUP_LIST_REQ -> ACK{OK} + NOT (SERVER_GROUP_UI_ADVANCED)
    {
        ok = SendSimple( fd, spi, ECH_GET_SERVERGROUP_LIST_REQ );
        KEvent ev;
        KPacketOK aok{};
        ok = ok && RecvEvent( fd, spi, ev ) &&
             ev.m_usEventID == ECH_GET_SERVERGROUP_LIST_ACK;
        if( ok )
        {
            KSerializer ks;
            ks.BeginReading( &ev.m_kbuff );
            ok = ks.Get( aok );
            ks.EndReading();
        }
        CHECK( ok && aok.m_iOK == 0, "P7 CH GET_SERVERGROUP_LIST ACK" );

        KECH_GET_SERVERGROUP_LIST_NOT notPkt{};
        ok = RecvEvent( fd, spi, ev ) &&
             ev.m_usEventID == ECH_GET_SERVERGROUP_LIST_NOT;
        if( ok )
        {
            KSerializer ks;
            ks.BeginReading( &ev.m_kbuff );
            ok = ks.Get( notPkt );
            ks.EndReading();
        }
        auto it = notPkt.m_mapServerGroupList.begin();
        CHECK( ok && !notPkt.m_mapServerGroupList.empty() &&
               it->second.m_bEnable &&
               it->second.m_usMasterPort == (unsigned short)g_port,
               "P7 CH NOT carries enabled server group" );
    }

    // -- ECH_DISCONNECT_REQ (id-only) -> id-only ACK
    {
        ok = SendSimple( fd, spi, ECH_DISCONNECT_REQ );
        KEvent ev;
        ok = ok && RecvEvent( fd, spi, ev ) &&
             ev.m_usEventID == ECH_DISCONNECT_ACK;
        CHECK( ok, "P7 CH DISCONNECT ACK" );
    }
    ::close( fd );

    // -- state gate: GET_CHANNEL_LIST on a fresh S_INIT connection -> no reply
    {
        int fd2 = TcpConnect( g_host, g_chPort );
        SpiType spi2 = 0;
        bool ok2 = fd2 >= 0 && DoHandshake( fd2, spi2 );
        if( ok2 )
        {
            ok2 = SendSimple( fd2, spi2, ECH_GET_CHANNEL_LIST_REQ );
            KEvent ev;
            bool gotReply = ok2 && RecvEvent( fd2, spi2, ev );
            CHECK( !gotReply,
                   "P7 CH GET_CHANNEL_LIST gated at S_INIT (no reply)" );
        }
        else
        {
            CHECK( false, "P7 negative-path connect" );
        }
        if( fd2 >= 0 ) ::close( fd2 );
    }
}

int main( int argc, char** argv )
{
    const char* host = g_host;
    int port = g_port;
    for( int i = 1; i < argc; ++i )
    {
        auto arg = [&]( const char* s ) { return strcmp( argv[i], s ) == 0; };
        if( arg( "--host" ) && i + 1 < argc ) host = argv[++i];
        else if( arg( "--port" ) && i + 1 < argc ) port = atoi( argv[++i] );
        else if( arg( "--ch-port" ) && i + 1 < argc ) g_chPort = atoi( argv[++i] );
        else { fprintf( stderr, "usage: %s [--host H] [--port N] [--ch-port N]\n", argv[0] ); return 2; }
    }
    g_host = host;
    g_port = port;

    ::signal( SIGPIPE, SIG_IGN );
    InitSecurity();

    Test_Connect_VersionOk();
    Test_Connect_VersionBad();
    Test_Verify_NewAccount();
    Test_Verify_WrongPassword();
    Test_Verify_InvalidMark();
    Test_Verify_DuplicateLogin();

    // Phase 3
    Test_StateGate_EarlySelectUnit();
    Test_EntryChain_ToVillage();

    // Phase 4
    Test_P4_DungeonRun();

    // Phase 5
    Test_P5_PartyTradePvp();

    // Phase 10 (after P5: shares its account/unit; exp pre-set to 3900)
    Test_P10_Equip();

    // Phase 11 (fresh inventory + room NOT stat deltas)
    Test_P11_Stat();

    // Phase 12 (socket insert + socket stat segments)
    Test_P12_Sockets();

    // Phase 13 (enchant / delete / repair item lifecycle)
    Test_P13_Lifecycle();

    // Phase 14 (seal / identify / evaluate / restore / socket / quick / use)
    Test_P14_Lifecycle();
    Test_P15_SetBonus();

    // Phase 16 (inventory space truth D3/D7 + temp inventory)
    Test_P16_InventorySpace();

    // Phase 17 (D8: GET_MY_INVENTORY once-only + picked-item tally)
    Test_P17_RoomTally();

    // Phase 18 (D14-6: item_state derive on insert + read)
    Test_P18_ItemStateInit();

    // Phase 20 (D13-7: EnchantItem sealed gate596; D11-3 rate asserts in
    // Test_P11_Stat)
    Test_P20_EnchantFidelity();

    // Phase 21 audit closes (D13-3 trade gate652 in P5b, D16-3 qty==1 in
    // P17, D16-4/D15-1/D10-8 here)
    Test_P21_AuditCloses();

    // Phase 7 (Phase 6 field sync is covered by client e2e, not testclient)
    Test_P7_ChannelServer();

    ReleaseSecurity();
    if( g_fail == 0 )
    {
        printf( "\nPASS: all Phase 1+2+3+4+5+7+10+11+12+13+14+15+16+17+18+20+21+23 sub-tests green\n" );
        return 0;
    }
    printf( "\nFAIL: %d sub-test(s) failed\n", g_fail );
    return 1;
}
