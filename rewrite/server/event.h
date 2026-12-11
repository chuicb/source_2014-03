// KEvent / KPerformerInfo / Phase-1 packet structs.
// Declarations only -- SERIALIZE_DEFINE_PUT/GET live in event.cpp (mirrors the
// original layout where packet serialization is defined in CommonPacket.cpp).
#pragma once

#include <cstdint>
#include <set>

#include "Serializer/Serializer.h"
#include "Serializer/SerBuffer.h"
#include "Serializer/SerializeMacro.h"
#include "event_ids.h"

// PerformerID constants (from KncWX2Server/Common/KncSend.h, X2ServerProtocol/KncSend.h)
#define PC_USER                 0x00000002
#define SC_GAME                 0x00000200
#define PI_GS_USER              (SC_GAME | PC_USER)   // 0x202

struct KPerformerInfo
{
    DWORD       m_dwPerformerID = 0;
    std::set<int64_t> m_setUID;

    void AddUID( int64_t uid ) { m_setUID.insert( uid ); }
};

SERIALIZE_DEFINE_TAG( KPerformerInfo, eTAG_USERCLASS );

struct KEvent
{
    KPerformerInfo  m_kDestPerformer;
    int64_t         m_anTrace[2] = { -1, -1 };
    unsigned short  m_usEventID  = 0;
    KSerBuffer      m_kbuff;

    // KEvent::SetData(DWORD, trace[], eventID) -- Event.cpp:96
    void SetData( DWORD dwPerformerID, const int64_t anTrace[], unsigned short usEventID )
    {
        m_kDestPerformer.m_dwPerformerID = dwPerformerID;
        m_usEventID = usEventID;
        if( anTrace != nullptr )
        {
            m_anTrace[0] = anTrace[0];
            m_anTrace[1] = anTrace[1];
        }
        else
        {
            m_anTrace[0] = m_anTrace[1] = -1;
        }
    }

    // KEvent::SetData + serialize data into m_kbuff (Event.cpp:118)
    template <class T>
    void SetData( DWORD dwPerformerID, const int64_t anTrace[],
                  unsigned short usEventID, const T& data )
    {
        SetData( dwPerformerID, anTrace, usEventID );
        KSerializer ks;
        m_kbuff.Clear();
        ks.BeginWriting( &m_kbuff );
        ks.Put( data );
        ks.EndWriting();
    }
};

SERIALIZE_DEFINE_TAG( KEvent, eTAG_USERCLASS );

//////////////////////////////////////////////////////////////////////////
// Phase-1 packets (CommonPacket.h:6571 / 6576; UDP_CAN_NOT_SEND_USER_KICK off)

// DECL_PACKET( EGS_CONNECT_REQ ) { std::wstring m_wstrVersion; }
struct KEGS_CONNECT_REQ
{
    std::wstring m_wstrVersion;
};
SERIALIZE_DEFINE_TAG( KEGS_CONNECT_REQ, eTAG_USERCLASS );

// DECL_PACKET( EGS_CONNECT_ACK ) { int m_iOK; int m_UDPPort; int m_iChannelID; }
struct KEGS_CONNECT_ACK
{
    int m_iOK       = 0;
    int m_UDPPort   = 0;
    int m_iChannelID = 0;
};
SERIALIZE_DEFINE_TAG( KEGS_CONNECT_ACK, eTAG_USERCLASS );

// NetError values used by Phase 1 (NetError_def.h enum NetErrorEnum)
enum NetErrorPhase1 : int
{
    NET_OK_P1        = 0,   // success
    ERR_CONNECT_00_P1 = 3,  // version mismatch
    ERR_CONNECT_04_P1 = 4,  // server full
};
