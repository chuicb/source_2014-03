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
        "usage: %s [--port N] [--version STR] [--udp-port N] [--channel N]\n"
        "  --port        listen port            (default 9410, Game01-like)\n"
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
    int udpPort = 0;
    int channel = 1;
    // A1 wire truth: KncWX2Server/GameServer/config/TW/config_gs.ini
    // [Version] Service Version = V4.0313.3 (HK uses config/TW/); the
    // original client sends it from Config_HK_SERVICE.lua SetClientVersion_LUA
    // (KVersionCounter stamps both sides with the same value).
    std::string version = "V4.0313.3";
    std::string dbPath = "elsword.db";
    bool autoCreate = true;
    std::string serverAddr = "127.0.0.1";
    std::string statTable = "KncWX2Server/ServerResource/TW/StatTable.lua";

    for( int i = 1; i < argc; ++i )
    {
        auto arg = [&]( const char* s ) { return strcmp( argv[i], s ) == 0; };
        if( arg( "--port" ) && i + 1 < argc )        port = atoi( argv[++i] );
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
        fprintf( stderr, "accepted %s:%d\n", ip, ntohs( cli.sin_port ) );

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
