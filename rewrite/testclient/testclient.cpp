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

    ReleaseSecurity();
    if( g_fail == 0 )
    {
        printf( "\nPASS: all Phase 1+2 sub-tests green\n" );
        return 0;
    }
    printf( "\nFAIL: %d sub-test(s) failed\n", g_fail );
    return 1;
}
