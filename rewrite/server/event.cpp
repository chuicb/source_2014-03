// Serialization definitions for event structs -- mirrors the original layout
// where SERIALIZE_DEFINE_PUT/GET live in CommonPacket.cpp / Event.cpp, not in
// the packet headers (avoids multiple-definition across TUs).
#include "event.h"

SERIALIZE_DEFINE_PUT( KPerformerInfo, obj, ks )
{
    return ks.Put( obj.m_dwPerformerID ) &&
           ks.Put( obj.m_setUID );
}
SERIALIZE_DEFINE_GET( KPerformerInfo, obj, ks )
{
    return ks.Get( obj.m_dwPerformerID ) &&
           ks.Get( obj.m_setUID );
}

SERIALIZE_DEFINE_PUT( KEvent, obj, ks )
{
    return ks.Put( obj.m_kDestPerformer ) &&
           ks.Put( obj.m_anTrace[0] ) &&
           ks.Put( obj.m_anTrace[1] ) &&
           ks.Put( obj.m_usEventID ) &&
           ks.Put( obj.m_kbuff );
}
SERIALIZE_DEFINE_GET( KEvent, obj, ks )
{
    return ks.Get( obj.m_kDestPerformer ) &&
           ks.Get( obj.m_anTrace[0] ) &&
           ks.Get( obj.m_anTrace[1] ) &&
           ks.Get( obj.m_usEventID ) &&
           ks.Get( obj.m_kbuff );
}

SERIALIZE_DEFINE_PUT( KEGS_CONNECT_REQ, obj, ks )
{
    return ks.Put( obj.m_wstrVersion );
}
SERIALIZE_DEFINE_GET( KEGS_CONNECT_REQ, obj, ks )
{
    return ks.Get( obj.m_wstrVersion );
}

SERIALIZE_DEFINE_PUT( KEGS_CONNECT_ACK, obj, ks )
{
    return ks.Put( obj.m_iOK ) && ks.Put( obj.m_UDPPort ) && ks.Put( obj.m_iChannelID );
}
SERIALIZE_DEFINE_GET( KEGS_CONNECT_ACK, obj, ks )
{
    return ks.Get( obj.m_iOK ) && ks.Get( obj.m_UDPPort ) && ks.Get( obj.m_iChannelID );
}
