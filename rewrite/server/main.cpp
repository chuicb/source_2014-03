// Phase-1 GameServer-lite listener.
// Accepts TCP, performs the E_ACCEPT_CONNECTION_NOT handshake, answers
// E_HEART_BEAT and EGS_CONNECT_REQ (version check) exactly like
// KncWX2Server GameServer does for a fresh connection.
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <string>
#include <thread>
#include <vector>

#include <arpa/inet.h>
#include <netinet/in.h>
#include <netinet/tcp.h>
#include <signal.h>
#include <sys/socket.h>
#include <unistd.h>

#include "KncSecurity/KncSecurity.h"
#include "authdb.h"
#include "session.h"
#include "unitdb.h"
#include "udpecho.h"

static void Usage( const char* argv0 )
{
    fprintf( stderr,
        "usage: %s [--port N] [--ch-port N] [--version STR] [--udp-port N] [--channel N]\n"
        "  --port        listen port            (default 9410, Game01-like)\n"
        "  --ch-port     ChannelServer port      (default 9414, ECH_*; 0=off)\n"
        "  --version     MainVersion string      (must match client Config lua)\n"
        "  --udp-port    EGS_CONNECT_ACK.m_UDPPort (default 0)\n"
        "  --channel     EGS_CONNECT_ACK.m_iChannelID (default 1)\n"
        "  --db PATH     SQLite account database   (default elsword.db)\n"
        "  --no-auto-create  reject unknown IDs instead of registering them\n",
        argv0 );
}

int main( int argc, char** argv )
{
    int port = 9410;
    int chPort = 9414;   // Phase 7 ChannelServer (ECH_*, ChannelUser FSM)
    int udpPort = 0;
    int channel = 1;
    // A1 wire truth: the original client sends
    // Config_HK_SERVICE.lua SetClientVersion_LUA("V4.0313.7") into
    // KEGS_CONNECT_REQ.m_wstrVersion (X2StateBeginning.cpp:4253 ->
    // g_pMain->m_ClientVersion). The source-drop config_gs.ini says
    // V4.0313.3 — an older KVersionCounter stamp; the shipped client
    // config is the side the CONNECT gate must match (PORTING.md §A1).
    std::string version = "V4.0313.7";
    std::string dbPath = "elsword.db";
    bool autoCreate = true;
    std::string serverAddr = "127.0.0.1";
    std::string statTable = "KncWX2Server/ServerResource/TW/StatTable.lua";

    for( int i = 1; i < argc; ++i )
    {
        auto arg = [&]( const char* s ) { return strcmp( argv[i], s ) == 0; };
        if( arg( "--port" ) && i + 1 < argc )        port = atoi( argv[++i] );
        else if( arg( "--ch-port" ) && i + 1 < argc ) chPort = atoi( argv[++i] );
        else if( arg( "--version" ) && i + 1 < argc ) version = argv[++i];
        else if( arg( "--udp-port" ) && i + 1 < argc ) udpPort = atoi( argv[++i] );
        else if( arg( "--channel" ) && i + 1 < argc )  channel = atoi( argv[++i] );
        else if( arg( "--db" ) && i + 1 < argc )       dbPath = argv[++i];
        else if( arg( "--server-addr" ) && i + 1 < argc ) serverAddr = argv[++i];
        else if( arg( "--stat-table" ) && i + 1 < argc )  statTable = argv[++i];
        else if( arg( "--no-auto-create" ) )           autoCreate = false;
        else { Usage( argv[0] ); return 2; }
    }

    // convert version to wide (UTF-8 -> wchar, BMP only -- version is ASCII)
    std::wstring wversion( version.begin(), version.end() );

    ::signal( SIGPIPE, SIG_IGN );
    KncSecurity::InitSecurity();

    // account database (Phase 2) -- P_MUser_SEL_Auth equivalent
    AuthDB authDB;
    if( !authDB.Open( dbPath ) )
    {
        fprintf( stderr, "failed to open account db '%s'\n", dbPath.c_str() );
        return 1;
    }

    // unit database + stat table (Phase 3)
    UnitDB unitDB;
    if( !unitDB.Open( dbPath ) )
    {
        fprintf( stderr, "failed to open unit db '%s'\n", dbPath.c_str() );
        return 1;
    }
    unitDB.LoadStatTable( statTable );

    int lfd = ::socket( AF_INET, SOCK_STREAM, 0 );
    if( lfd < 0 ) { perror( "socket" ); return 1; }
    int one = 1;
    ::setsockopt( lfd, SOL_SOCKET, SO_REUSEADDR, &one, sizeof( one ) );

    sockaddr_in addr;
    memset( &addr, 0, sizeof( addr ) );
    addr.sin_family = AF_INET;
    addr.sin_addr.s_addr = htonl( INADDR_ANY );
    addr.sin_port = htons( (uint16_t)port );
    if( ::bind( lfd, (sockaddr*)&addr, sizeof( addr ) ) < 0 )
    { perror( "bind" ); return 1; }
    if( ::listen( lfd, 16 ) < 0 ) { perror( "listen" ); return 1; }

    fprintf( stderr, "gs-lite listening on 0.0.0.0:%d version='%s' udpPort=%d channel=%d\n",
             port, version.c_str(), udpPort, channel );
    fprintf( stderr, "unit db ready, stat table='%s', server-addr=%s\n",
             statTable.c_str(), serverAddr.c_str() );

    // UDP XPT echo (Phase 3) -- replies to KXPTPortCheck on udpPort
    UdpEcho echo;
    if( !echo.Start( udpPort ) )
    {
        fprintf( stderr, "failed to start udp echo on %d\n", udpPort );
        return 1;
    }

    // Phase 7: ChannelServer listener (ECH_* event space, same KNetLayer
    // handshake). Runs in its own thread; channel info points at the GS.
    if( chPort > 0 )
    {
        int lfdCh = ::socket( AF_INET, SOCK_STREAM, 0 );
        if( lfdCh < 0 ) { perror( "socket(ch)" ); return 1; }
        ::setsockopt( lfdCh, SOL_SOCKET, SO_REUSEADDR, &one, sizeof( one ) );
        sockaddr_in addrCh;
        memset( &addrCh, 0, sizeof( addrCh ) );
        addrCh.sin_family = AF_INET;
        addrCh.sin_addr.s_addr = htonl( INADDR_ANY );
        addrCh.sin_port = htons( (uint16_t)chPort );
        if( ::bind( lfdCh, (sockaddr*)&addrCh, sizeof( addrCh ) ) < 0 )
        { perror( "bind(ch)" ); return 1; }
        if( ::listen( lfdCh, 16 ) < 0 ) { perror( "listen(ch)" ); return 1; }
        fprintf( stderr, "channel-server listening on 0.0.0.0:%d (ECH_*)\n",
                 chPort );

        std::thread( [lfdCh, wversion, udpPort, channel, port, one,
                      autoCreate, serverAddr, &authDB]() {
            std::vector<std::thread> pool;   // CH sessions (process lifetime)
            for( ;; )
            {
                sockaddr_in cli;
                socklen_t cl = sizeof( cli );
                int cfd = ::accept( lfdCh, (sockaddr*)&cli, &cl );
                if( cfd < 0 )
                {
                    if( errno == EINTR ) continue;
                    perror( "accept(ch)" );
                    break;
                }
                ::setsockopt( cfd, IPPROTO_TCP, TCP_NODELAY, &one,
                              sizeof( one ) );
                char ip[32];
                ::inet_ntop( AF_INET, &cli.sin_addr, ip, sizeof( ip ) );
                fprintf( stderr, "accepted [ch] %s:%d\n", ip,
                         ntohs( cli.sin_port ) );
                pool.emplace_back( [cfd, wversion, udpPort, channel, port,
                                    autoCreate, serverAddr,
                                    &authDB]() {
                    Session s( cfd );
                    s.SetRole( Session::Role::Channel );
                    s.SetMainVersion( wversion );
                    s.SetUDPPort( udpPort );
                    s.SetChannelID( channel );
                    s.SetAuthDB( &authDB, autoCreate );
                    s.SetServerAddr( serverAddr, port );  // channel -> GS
                    if( !s.OnAcceptConnection() ) { s.Close(); return; }
                    s.Run();
                } );
            }
        }).detach();
    }

    std::vector<std::thread> threads;
    for( ;; )
    {
        sockaddr_in cli;
        socklen_t cl = sizeof( cli );
        int cfd = ::accept( lfd, (sockaddr*)&cli, &cl );
        if( cfd < 0 )
        {
            if( errno == EINTR ) continue;
            perror( "accept" );
            break;
        }
        ::setsockopt( cfd, IPPROTO_TCP, TCP_NODELAY, &one, sizeof( one ) );
        char ip[32];
        ::inet_ntop( AF_INET, &cli.sin_addr, ip, sizeof( ip ) );
        fprintf( stderr, "accepted [gs] %s:%d\n", ip, ntohs( cli.sin_port ) );

        threads.emplace_back( [cfd, wversion, udpPort, channel, port,
                               &authDB, &unitDB, autoCreate, serverAddr]() {
            Session s( cfd );
            s.SetMainVersion( wversion );
            s.SetUDPPort( udpPort );
            s.SetChannelID( channel );
            s.SetAuthDB( &authDB, autoCreate );
            s.SetUnitDB( &unitDB );
            s.SetServerAddr( serverAddr, port );
            if( !s.OnAcceptConnection() ) { s.Close(); return; }
            s.Run();
        } );
    }

    for( auto& t : threads ) if( t.joinable() ) t.join();
    KncSecurity::ReleaseSecurity();
    return 0;
}
