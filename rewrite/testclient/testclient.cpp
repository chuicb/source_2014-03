// Phase-1 integration test client.
// Mirrors X2ServerProtocol client behavior:
//   connect -> recv E_ACCEPT_CONNECTION_NOT -> SADB::Insert (regenerates SPI,
//   exactly like X2ServerProtocol/Socket/Session.cpp:523-529) ->
//   E_HEART_BEAT -> EGS_CONNECT_REQ -> expect EGS_CONNECT_ACK.
// Exit code 0 = handshake + version check round-trip verified.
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
#include <unistd.h>

#include "KncSecurity/SecureBuffer.h"
#include "KncSecurity/SADatabase.h"
#include "KncSecurity/KncSecurity.h"
#include "event.h"
#include "frame.h"

using namespace KncSecurity;

static bool RecvFrame( int fd, std::vector<unsigned char>& out, int timeoutSec )
{
    // simple: rely on SO_RCVTIMEO + Reassembler fed by raw recv
    static thread_local frame::Reassembler reasm;
    unsigned char buf[4096];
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
    // original client uses Create() (Session.cpp:353) — identical to
    // Create_notRWM for non-zero SPI (both append seq then increment).
    if( !sec.Create_notRWM( bsbuff ) ) { fprintf( stderr, "client: encrypt failed\n" ); return false; }
    return frame::SendFramed( fd, sec.GetDataPtr(), sec.GetSize() );
}

static bool RecvEvent( int fd, SpiType spi, KEvent& ev )
{
    std::vector<unsigned char> frameData;
    if( !RecvFrame( fd, frameData, 5 ) ) return false;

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

int main( int argc, char** argv )
{
    const char* host = "127.0.0.1";
    int port = 9410;
    std::string version = "20140313";
    for( int i = 1; i < argc; ++i )
    {
        auto arg = [&]( const char* s ) { return strcmp( argv[i], s ) == 0; };
        if( arg( "--host" ) && i + 1 < argc ) host = argv[++i];
        else if( arg( "--port" ) && i + 1 < argc ) port = atoi( argv[++i] );
        else if( arg( "--version" ) && i + 1 < argc ) version = argv[++i];
        else { fprintf( stderr, "usage: %s [--host H] [--port N] [--version STR]\n", argv[0] ); return 2; }
    }

    ::signal( SIGPIPE, SIG_IGN );
    InitSecurity();

    int fd = ::socket( AF_INET, SOCK_STREAM, 0 );
    sockaddr_in addr;
    memset( &addr, 0, sizeof( addr ) );
    addr.sin_family = AF_INET;
    addr.sin_port = htons( (uint16_t)port );
    ::inet_pton( AF_INET, host, &addr.sin_addr );
    if( ::connect( fd, (sockaddr*)&addr, sizeof( addr ) ) < 0 )
    {
        perror( "connect" );
        return 1;
    }
    int one = 1;
    ::setsockopt( fd, IPPROTO_TCP, TCP_NODELAY, &one, sizeof( one ) );
    struct timeval tv{ 5, 0 };
    ::setsockopt( fd, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof( tv ) );
    printf( "connected to %s:%d\n", host, port );

    // ---- 1. handshake ----
    KEvent hs;
    if( !RecvEvent( fd, 0, hs ) ) return 1;   // first packet uses SPI 0
    if( hs.m_usEventID != E_ACCEPT_CONNECTION_NOT )
    {
        fprintf( stderr, "expected E_ACCEPT_CONNECTION_NOT(%d), got %u\n",
                 E_ACCEPT_CONNECTION_NOT, hs.m_usEventID );
        return 1;
    }
    KSerializer ks;
    ks.BeginReading( &hs.m_kbuff );
    SpiType spi = 0;
    KSecurityAssociation kSA;
    ks.Get( spi );
    ks.Get( kSA );
    ks.EndReading();
    printf( "handshake: server SPI=%u authKey=%02x%02x... seq=%u\n",
            (unsigned)spi, kSA.GetAuthKey()[0], kSA.GetAuthKey()[1],
            (unsigned)kSA.GetSequenceNum() );

    // Mirror original client: Insert REGENERATES our SPI (Session.cpp:529) —
    // validates that the server ignores the embedded SPI on receive.
    GetSADB().Insert( spi, kSA );
    printf( "local SPI after Insert=%u (regenerated, keys shared)\n", (unsigned)spi );

    // ---- 2. heartbeat (payload = char, like UserProxy E_HEART_BEAT) ----
    KEvent hb;
    char cDummy = 0;
    hb.SetData( PI_GS_USER, nullptr, E_HEART_BEAT, cDummy );
    if( !SendEvent( fd, spi, hb ) ) return 1;
    printf( "heartbeat sent\n" );

    // ---- 3. EGS_CONNECT_REQ ----
    KEvent creq;
    KEGS_CONNECT_REQ req;
    req.m_wstrVersion.assign( version.begin(), version.end() );
    creq.SetData( PI_GS_USER, nullptr, EGS_CONNECT_REQ, req );
    if( !SendEvent( fd, spi, creq ) ) return 1;
    printf( "EGS_CONNECT_REQ sent (version='%s')\n", version.c_str() );

    // ---- 4. expect EGS_CONNECT_ACK ----
    KEvent cack;
    if( !RecvEvent( fd, spi, cack ) ) return 1;
    if( cack.m_usEventID != EGS_CONNECT_ACK )
    {
        fprintf( stderr, "expected EGS_CONNECT_ACK(%d), got %u\n",
                 EGS_CONNECT_ACK, cack.m_usEventID );
        return 1;
    }
    KSerializer ks2;
    ks2.BeginReading( &cack.m_kbuff );
    KEGS_CONNECT_ACK ack;
    ks2.Get( ack );
    ks2.EndReading();
    printf( "EGS_CONNECT_ACK: m_iOK=%d m_UDPPort=%d m_iChannelID=%d\n",
            ack.m_iOK, ack.m_UDPPort, ack.m_iChannelID );

    if( ack.m_iOK != 0 )
    {
        fprintf( stderr, "FAIL: server rejected connect (iOK=%d)\n", ack.m_iOK );
        return 1;
    }

    // ---- 5. one more heartbeat to confirm the session stays alive ----
    if( !SendEvent( fd, spi, hb ) ) return 1;

    ::close( fd );
    ReleaseSecurity();
    printf( "PASS: handshake + version check round-trip OK\n" );
    return 0;
}
