#include "session.h"

#include <cerrno>
#include <cstdio>
#include <cstring>
#include <sys/socket.h>
#include <sys/time.h>
#include <chrono>

using namespace KncSecurity;

std::atomic<uint64_t> Session::s_idGen{ 1 };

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

void Session::Close()
{
    bool expected = false;
    if( m_closed.compare_exchange_strong( expected, true ) )
    {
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
    // Session.cpp:585-605 — CreateNewSA, send E_ACCEPT_CONNECTION_NOT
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

    // receive timeout so we can enforce the heartbeat window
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
        // Session.cpp: PacketAuthFailLimit (default 100) -> disconnect
        if( m_authFailCnt > 100 ) return false;
        return true;
    }

    KByteStream payload;
    if( !kSecBuff.GetPayload_notRWM( payload, false ) )   // already authenticated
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
        // filtered, no queueing (Session.cpp:644) — tick already refreshed
        break;

    case E_ACCEPT_CONNECTION_NOT:
        // server -> client only; ignore if echoed back
        break;

    case EGS_CONNECT_REQ:
        HandleConnectReq( ev );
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

    // version compare (OnConnectReq)
    if( req.m_wstrVersion != m_mainVersion )
    {
        fprintf( stderr, "[sess %llu] version mismatch: client='%ls' server='%ls'\n",
                 (unsigned long long)m_id,
                 req.m_wstrVersion.c_str(), m_mainVersion.c_str() );
        ack.m_iOK = ERR_CONNECT_00_P1;
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_CONNECT_ACK, ack );
        SendEvent( out );
        // original: ReserveDestroy() after sending ack
        return;
    }

    ack.m_iOK       = NET_OK_P1;
    ack.m_UDPPort   = m_udpPort;      // KNetLayer NCUDPPort (0 = not configured)
    ack.m_iChannelID = m_channelID;   // KChannelManager::GetChannelID()

    KEvent out;
    out.SetData( PI_GS_USER, nullptr, EGS_CONNECT_ACK, ack );
    if( !SendEvent( out ) ) return;

    fprintf( stderr, "[sess %llu] CONNECT ok version='%ls' udpPort=%d ch=%d\n",
             (unsigned long long)m_id, req.m_wstrVersion.c_str(),
             m_udpPort, m_channelID );
}
