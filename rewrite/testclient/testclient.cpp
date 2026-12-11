// Phase 1+2 integration test client.
// Mirrors X2ServerProtocol client behavior:
//   connect -> recv E_ACCEPT_CONNECTION_NOT -> SADB::Insert (regenerates SPI,
//   exactly like X2ServerProtocol/Socket/Session.cpp:523-529) ->
//   E_HEART_BEAT -> EGS_CONNECT_REQ -> EGS_VERIFY_ACCOUNT_REQ.
// Exit code 0 = every sub-test passed.
#include <cstdio>
#include <cstdlib>
#include <cstring>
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

using namespace KncSecurity;

// ---------------------------------------------------------------------------
// wire helpers (shared by all sub-tests)

static frame::Reassembler g_reasm;   // one connection at a time per scope

static bool RecvFrame( int fd, std::vector<unsigned char>& out )
{
    unsigned char buf[4096];
    for( ;; )
    {
        int r = g_reasm.Pop( out );
        if( r == 1 ) return true;
        if( r < 0 ) { fprintf( stderr, "client: bad frame\n" ); return false; }
        ssize_t n = ::recv( fd, buf, sizeof( buf ), 0 );
        if( n <= 0 ) { fprintf( stderr, "client: recv failed/timeout\n" ); return false; }
        g_reasm.Append( buf, (size_t)n );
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
    g_reasm.Clear();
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
    return true;
}


// receive events until `want` arrives; validates each intermediate packet
// parses cleanly. Returns false on timeout/error.
static bool RecvUntil( int fd, SpiType spi, unsigned want,
                       std::vector<unsigned>* seen = nullptr )
{
    for( int i = 0; i < 16; ++i )
    {
        KEvent ev;
        if( !RecvEvent( fd, spi, ev ) ) return false;
        if( seen ) seen->push_back( ev.m_usEventID );
        if( ev.m_usEventID == want ) return true;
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
static int         g_port = 9410;
static const std::string VERSION = "20140313";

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
    bool got = RecvEvent( fd, spi, r );   // must time out: no reply in LOGINED
    CHECK( !got, "no reply in LOGINED state" );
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

    // --- STATE_CHANGE_SERVER_SELECT ---
    ok = SendSimple( fd, spi, EGS_STATE_CHANGE_SERVER_SELECT_REQ );
    KEvent ev;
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

    // --- GET_SERVER_SET_DATA ---
    ok = SendSimple( fd, spi, EGS_GET_SERVER_SET_DATA_REQ );
    ok = ok && RecvEvent( fd, spi, ev ) && ev.m_usEventID == EGS_GET_SERVER_SET_DATA_ACK;
    if( ok )
    {
        KSerializer ks;
        ks.BeginReading( &ev.m_kbuff );
        KEGS_GET_SERVER_SET_DATA_ACK ack;
        ks.Get( ack );
        ks.EndReading();
        CHECK( ack.m_iOK == 0 && ack.m_ServerSetList.size() == 1 &&
               ack.m_ServerSetList[0].serverSetID == 1,
               "GET_SERVER_SET_DATA: 1 set (id=1)" );
    }
    else CHECK( false, "GET_SERVER_SET_DATA ACK" );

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
        ok = ok && RecvUntil( fd, spi, EGS_SELECT_UNIT_ACK, &seen );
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

    // --- GET_MY_INVENTORY in-field (original gate: S_FIELD_MAP only) ---
    ok = SendSimple( fd, spi, EGS_GET_MY_INVENTORY_REQ );
    ok = ok && RecvEvent( fd, spi, ev ) &&
         ev.m_usEventID == EGS_GET_MY_INVENTORY_ACK;
    if( ok )
    {
        KSerializer ks;
        ks.BeginReading( &ev.m_kbuff );
        KEGS_GET_MY_INVENTORY_ACK ack;
        ks.Get( ack );
        ks.EndReading();
        CHECK( ack.m_iOK == 0 && !ack.m_bIsRecommend && !ack.m_bSharingBank,
               "GET_MY_INVENTORY iOK==0 in-field" );
    }
    else CHECK( false, "GET_MY_INVENTORY ACK in-field" );

    ::close( fd );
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
        else { fprintf( stderr, "usage: %s [--host H] [--port N]\n", argv[0] ); return 2; }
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

    ReleaseSecurity();
    if( g_fail == 0 )
    {
        printf( "\nPASS: all Phase 1+2+3 sub-tests green\n" );
        return 0;
    }
    printf( "\nFAIL: %d sub-test(s) failed\n", g_fail );
    return 1;
}
