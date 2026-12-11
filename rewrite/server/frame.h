// TCP framing -- mirrors KncWX2Server/Common/Socket/Session.cpp:
//   wire = [u16 LE totalLen (includes these 2 bytes)][KSecureBuffer]
//   MAX_PACKET_SIZE = 32768 (Overlapped.h)
#pragma once

#include <cstdint>
#include <cstring>
#include <vector>
#include <unistd.h>
#include <sys/socket.h>
#include <errno.h>

namespace frame
{
    constexpr uint16_t MAX_PACKET_SIZE = 32768;

    inline bool SendAll( int fd, const void* data, size_t len )
    {
        const unsigned char* p = (const unsigned char*)data;
        size_t off = 0;
        while( off < len )
        {
            ssize_t n = ::send( fd, p + off, len - off, MSG_NOSIGNAL );
            if( n <= 0 )
            {
                if( n < 0 && errno == EINTR ) continue;
                return false;
            }
            off += (size_t)n;
        }
        return true;
    }

    // Build [u16 LE total][payload] and send.
    inline bool SendFramed( int fd, const void* payload, size_t len )
    {
        if( len + 2 > MAX_PACKET_SIZE ) return false;
        unsigned char hdr[2];
        uint16_t total = (uint16_t)( len + 2 );
        hdr[0] = (unsigned char)( total & 0xFF );          // LE (Session.cpp memcpy)
        hdr[1] = (unsigned char)( ( total >> 8 ) & 0xFF );
        if( !SendAll( fd, hdr, 2 ) ) return false;
        return SendAll( fd, payload, len );
    }

    // Incremental frame extractor over a byte stream.
    class Reassembler
    {
    public:
        // Append received bytes; returns false on protocol violation.
        bool Append( const void* data, size_t len )
        {
            m_buf.insert( m_buf.end(), (const unsigned char*)data,
                          (const unsigned char*)data + len );
            return true;
        }

        // Pop one complete frame (without the 2-byte length prefix).
        // Returns: 1 = got frame, 0 = need more data, -1 = protocol error.
        int Pop( std::vector<unsigned char>& out )
        {
            if( m_buf.size() < 2 ) return 0;
            uint16_t total = (uint16_t)( m_buf[0] | ( m_buf[1] << 8 ) );  // LE
            if( total < 2 || total > MAX_PACKET_SIZE ) return -1;
            if( m_buf.size() < total ) return 0;
            out.assign( m_buf.begin() + 2, m_buf.begin() + total );
            m_buf.erase( m_buf.begin(), m_buf.begin() + total );
            return 1;
        }

        void Clear() { m_buf.clear(); }

    private:
        std::vector<unsigned char> m_buf;
    };
}
