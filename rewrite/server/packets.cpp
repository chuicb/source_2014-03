// Phase-2 packet serialization -- field order copied verbatim from
// KncWX2Server/Common/CommonPacket.cpp (SERIALIZE_DEFINE_PUT/GET blocks).
// Lives in a .cpp for ODR (same layout as the original CommonPacket.cpp).
#include "packets.h"

SERIALIZE_DEFINE_PUT( KAccountBlockInfo, obj, ks )
{
    return ks.Put( obj.m_wstrEndTime ) &&
           ks.Put( obj.m_wstrBlockReason );
}
SERIALIZE_DEFINE_GET( KAccountBlockInfo, obj, ks )
{
    return ks.Get( obj.m_wstrEndTime ) &&
           ks.Get( obj.m_wstrBlockReason );
}

SERIALIZE_DEFINE_PUT( KAccountOption, obj, ks )
{
    return ks.Put( obj.m_bPlayGuide );
}
SERIALIZE_DEFINE_GET( KAccountOption, obj, ks )
{
    return ks.Get( obj.m_bPlayGuide );
}

SERIALIZE_DEFINE_PUT( KAccountInfo, obj, ks )
{
    return ks.Put( obj.m_nUserUID ) &&
           ks.Put( obj.m_wstrID ) &&
           ks.Put( obj.m_wstrName ) &&
           ks.Put( obj.m_iAuthLevel ) &&
           ks.Put( obj.m_bInternalUser ) &&
           ks.Put( obj.m_kAccountOption ) &&
           ks.Put( obj.m_kAccountBlockInfo ) &&
           ks.Put( obj.m_bIsRecommend ) &&
           ks.Put( obj.m_bIsGuestUser ) &&
           ks.Put( obj.m_wstrOTP ) &&
           ks.Put( obj.m_wstrRegDate ) &&       // SERV_CASH_ITEM_LIST
           ks.Put( obj.m_wstrLastLogin ) &&     // SERV_SECOND_SECURITY
           ks.Put( obj.m_iChannelRandomKey );   // SERV_DLL_LIST_CHECK_BEFOR_LOADING
}
SERIALIZE_DEFINE_GET( KAccountInfo, obj, ks )
{
    return ks.Get( obj.m_nUserUID ) &&
           ks.Get( obj.m_wstrID ) &&
           ks.Get( obj.m_wstrName ) &&
           ks.Get( obj.m_iAuthLevel ) &&
           ks.Get( obj.m_bInternalUser ) &&
           ks.Get( obj.m_kAccountOption ) &&
           ks.Get( obj.m_kAccountBlockInfo ) &&
           ks.Get( obj.m_bIsRecommend ) &&
           ks.Get( obj.m_bIsGuestUser ) &&
           ks.Get( obj.m_wstrOTP ) &&
           ks.Get( obj.m_wstrRegDate ) &&
           ks.Get( obj.m_wstrLastLogin ) &&
           ks.Get( obj.m_iChannelRandomKey );
}

SERIALIZE_DEFINE_PUT( KUserAuthenticateReq, obj, ks )
{
    bool ok = ks.Put( obj.m_bDebugAuth ) &&
              ks.Put( obj.m_wstrUserID ) &&
              ks.Put( obj.m_wstrPasswd ) &&
              ks.Put( obj.m_wstrHWID ) &&        // SERV_OTP_AUTH
              ks.Put( obj.m_strMachineID ) &&    // SERV_MACHINE_ID_DUPLICATE_CHECK
              ks.Put( obj.m_kChannelRandomKey ); // SERV_DLL_LIST_CHECK_BEFOR_LOADING
    for( int i = 0; ok && i < 12; ++i )          // SERVER_SN = 12
        ok = ks.Put( obj.m_charServerSN[i] );
    return ok &&
           ks.Put( obj.m_iChannelingCode ) &&    // active (commented ifdef)
           ks.Put( obj.m_bManualLogin );         // SERV_KOG_OTP_VERIFY
}
SERIALIZE_DEFINE_GET( KUserAuthenticateReq, obj, ks )
{
    bool ok = ks.Get( obj.m_bDebugAuth ) &&
              ks.Get( obj.m_wstrUserID ) &&
              ks.Get( obj.m_wstrPasswd ) &&
              ks.Get( obj.m_wstrHWID ) &&
              ks.Get( obj.m_strMachineID ) &&
              ks.Get( obj.m_kChannelRandomKey );
    for( int i = 0; ok && i < 12; ++i )
        ok = ks.Get( obj.m_charServerSN[i] );
    return ok &&
           ks.Get( obj.m_iChannelingCode ) &&
           ks.Get( obj.m_bManualLogin );
}

SERIALIZE_DEFINE_PUT( KEGS_VERIFY_ACCOUNT_ACK, obj, ks )
{
    return ks.Put( obj.m_iOK ) &&
           ks.Put( obj.m_kAccountInfo ) &&
           ks.Put( obj.m_cHackingUserType ) &&
           ks.Put( obj.m_wstrAdURL ) &&
           ks.Put( obj.m_bSex ) &&
           ks.Put( obj.m_uiAge ) &&
           ks.Put( obj.m_uiNexonSN ) &&
           ks.Put( obj.m_wstrClientIP ) &&      // SERV_CLIENT_PUBLIC_IP
           ks.Put( obj.m_uChannelCode ) &&      // SERV_TOONILAND_CHANNELING
           ks.Put( obj.m_wstrChannelUserID );
}
SERIALIZE_DEFINE_GET( KEGS_VERIFY_ACCOUNT_ACK, obj, ks )
{
    return ks.Get( obj.m_iOK ) &&
           ks.Get( obj.m_kAccountInfo ) &&
           ks.Get( obj.m_cHackingUserType ) &&
           ks.Get( obj.m_wstrAdURL ) &&
           ks.Get( obj.m_bSex ) &&
           ks.Get( obj.m_uiAge ) &&
           ks.Get( obj.m_uiNexonSN ) &&
           ks.Get( obj.m_wstrClientIP ) &&
           ks.Get( obj.m_uChannelCode ) &&
           ks.Get( obj.m_wstrChannelUserID );
}
