// Phase-3 UDP port-check echo -- see udpecho.h.
#include "udpecho.h"

#include <arpa/inet.h>
#include <cstdio>
#include <cstring>
#include <netinet/in.h>
#include <sys/socket.h>
#include <unistd.h>

UdpEcho::~UdpEcho()
{
    Stop();
}

bool UdpEcho::Start( int port )
{
    m_fd = ::socket( AF_INET, SOCK_DGRAM, 0 );
    if( m_fd < 0 )
    {
        perror( "[udpecho] socket" );
        return false;
    }

    sockaddr_in local{};
    local.sin_family = AF_INET;
    local.sin_addr.s_addr = htonl( INADDR_ANY );
    local.sin_port = htons( (uint16_t)port );
    if( ::bind( m_fd, (sockaddr*)&local, sizeof( local ) ) < 0 )
    {
        perror( "[udpecho] bind" );
        ::close( m_fd );
        m_fd = -1;
        return false;
    }

    // non-blocking so Stop() can join promptly
    struct timeval tv{ 0, 200000 };   // 200ms
    setsockopt( m_fd, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof( tv ) );

    m_stop = false;
    m_thread = std::thread( &UdpEcho::Run, this );
    fprintf( stderr, "[udpecho] listening on udp/%d (XPT_PORT_CHECK %u/%u)\n",
             port, (unsigned)UDP_XPT_PORT_CHECK_REQ,
             (unsigned)UDP_XPT_PORT_CHECK_ACK );
    return true;
}

void UdpEcho::Stop()
{
    m_stop = true;
    if( m_thread.joinable() )
        m_thread.join();
    if( m_fd >= 0 )
    {
        ::close( m_fd );
        m_fd = -1;
    }
}

void UdpEcho::Run()
{
    unsigned char buf[2048];
    while( !m_stop )
    {
        sockaddr_in sender{};
        socklen_t slen = sizeof( sender );
        ssize_t n = ::recvfrom( m_fd, buf, sizeof( buf ), 0,
                                (sockaddr*)&sender, &slen );
        if( n < 0 )
            continue;   // timeout / transient

        if( n == 1 + (ssize_t)sizeof( KXPT_PORT_CHECK_REQ_Wire ) &&
            buf[0] == UDP_XPT_PORT_CHECK_REQ )
        {
            KXPT_PORT_CHECK_REQ_Wire req;
            memcpy( &req, buf + 1, sizeof( req ) );

            KXPT_PORT_CHECK_ACK_Wire ack;
            ack.ip   = sender.sin_addr.s_addr;          // network order as-is
            ack.port = (int32_t)ntohs( sender.sin_port );  // host order

            unsigned char out[1 + sizeof( ack )];
            out[0] = UDP_XPT_PORT_CHECK_ACK;
            memcpy( out + 1, &ack, sizeof( ack ) );
            ::sendto( m_fd, out, sizeof( out ), 0,
                      (sockaddr*)&sender, sizeof( sender ) );

            fprintf( stderr,
                     "[udpecho] PORT_CHECK uid=%lld internal=%u:%u -> %s:%d\n",
                     (long long)req.uid, req.internalIp, req.internalPort,
                     inet_ntoa( sender.sin_addr ), ack.port );
        }
        else
        {
            fprintf( stderr, "[udpecho] ignored datagram (%zd bytes, id=%u)\n",
                     n, (unsigned)buf[0] );
        }
    }
}
