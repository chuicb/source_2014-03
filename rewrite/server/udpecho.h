// Phase-3 UDP port-check echo -- KncWX2Server/Common/Socket/LBSUdpEcho.cpp
// _ProcessRecvData case XPT_PORT_CHECK_REQ (active branch, lines 241-295):
//   recv [1-byte event ID][raw packed struct]; reply to the sender with
//   [XPT_PORT_CHECK_ACK][KXPT_PORT_CHECK_ACK {ip, port}].
// XPT IDs: XPT_BASIC = CKTDNUDP::SP_END = 16 -> REQ=17, ACK=18
// (KTDNUDP.h SYSTEM_PACKET enum1..15 + SP_END; X2UDPPacket.h X2_PACKET_TYPE).
#pragma once

#include <atomic>
#include <thread>

class UdpEcho
{
public:
    UdpEcho() = default;
    ~UdpEcho();

    UdpEcho( const UdpEcho& ) = delete;
    UdpEcho& operator=( const UdpEcho& ) = delete;

    bool Start( int port );
    void Stop();

private:
    void Run();

    int              m_fd = -1;
    std::thread      m_thread;
    std::atomic<bool> m_stop{ false };
};

// Event IDs (char, first byte of each datagram)
enum : unsigned char
{
    UDP_XPT_PORT_CHECK_REQ  = 17,
    UDP_XPT_PORT_CHECK_ACK  = 18,
};

// Packed payloads (KXPT_PORT_CHECK_REQ / ACK from X2UDPPacket.h, #pragma pack(1);
// u_long is 4 bytes on the Windows wire -- fixed-width here).
#pragma pack( push, 1 )
struct KXPT_PORT_CHECK_REQ_Wire
{
    int64_t  uid;              // m_UserUID
    uint32_t internalIp;       // m_InternalIPAddress
    uint16_t internalPort;     // m_usInternalPort
};
struct KXPT_PORT_CHECK_ACK_Wire
{
    uint32_t ip;               // sender address (network byte order as-is)
    int32_t  port;             // sender port (host order)
};
#pragma pack( pop )
