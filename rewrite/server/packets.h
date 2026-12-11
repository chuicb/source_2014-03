// Phase-2 packets -- exact TWHK wire field sets (ServerDefine.h flags verified:
// SERV_OTP_AUTH, SERV_MACHINE_ID_DUPLICATE_CHECK, SERV_DLL_LIST_CHECK_BEFOR_LOADING,
// SERV_SERIAL_NUMBER_AVAILABILITY_CHECK_IN_GAMESERVER, SERV_KOG_OTP_VERIFY (via
// SERV_GLOBAL_COMMON), SERV_CLIENT_PUBLIC_IP, SERV_CASH_ITEM_LIST,
// SERV_SECOND_SECURITY on; SERV_CHECK_MACHINE_LOCALTIME, SERV_EVENT_MONEY,
// SERV_HACKING_USER_CHECK_COUNT off; no TH/STEAM/AERIA channeling).
#pragma once

#include <cstdint>
#include <string>

#include "Serializer/Serializer.h"
#include "Serializer/SerBuffer.h"
#include "Serializer/SerializeMacro.h"
#include "event.h"   // KEvent, PI_GS_USER

typedef int64_t UidType;   // KncUidType.h: typedef __int64 UidType

// CommonPacket.h:355 KAccountBlockInfo -- SERV_HACKING_USER_CHECK_COUNT off -> 2 fields
struct KAccountBlockInfo
{
    std::wstring m_wstrEndTime;
    std::wstring m_wstrBlockReason;
};

// CommonPacket.h:343 KAccountOption -- single field
struct KAccountOption
{
    bool m_bPlayGuide = true;
};

// CommonPacket.h:364 DECL_DATA(KAccountInfo) -- full TWHK field set
struct KAccountInfo
{
    UidType         m_nUserUID = 0;
    std::wstring    m_wstrID;
    std::wstring    m_wstrName;
    int             m_iAuthLevel = 0;
    bool            m_bInternalUser = false;
    KAccountOption  m_kAccountOption;
    KAccountBlockInfo m_kAccountBlockInfo;
    bool            m_bIsRecommend = false;
    bool            m_bIsGuestUser = false;
    std::wstring    m_wstrOTP;
    std::wstring    m_wstrRegDate;      // SERV_CASH_ITEM_LIST
    std::wstring    m_wstrLastLogin;    // SERV_SECOND_SECURITY
    int             m_iChannelRandomKey = 0;  // SERV_DLL_LIST_CHECK_BEFOR_LOADING
};

// CommonPacket.h:267 DECL_DATA(KUserAuthenticateReq) -- TWHK field set
struct KUserAuthenticateReq
{
    bool            m_bDebugAuth = false;
    std::wstring    m_wstrUserID;
    std::wstring    m_wstrPasswd;
    std::wstring    m_wstrHWID;         // SERV_OTP_AUTH
    std::string     m_strMachineID;     // SERV_MACHINE_ID_DUPLICATE_CHECK
    int             m_kChannelRandomKey = 0;  // SERV_DLL_LIST_CHECK_BEFOR_LOADING
    char            m_charServerSN[12] = {};  // SERVER_SN=12, SERV_SERIAL_NUMBER_...
    int             m_iChannelingCode = 0;    // active (commented-out ifdef)
    bool            m_bManualLogin = false;   // SERV_KOG_OTP_VERIFY
};

// CommonPacket.h:6595 DECL_PACKET(EGS_VERIFY_ACCOUNT_ACK) -- TWHK field set
// (SERV_CLIENT_PUBLIC_IP + TOONILAND channeling on; SERV_EVENT_MONEY off)
struct KEGS_VERIFY_ACCOUNT_ACK
{
    int             m_iOK = 0;
    KAccountInfo    m_kAccountInfo;
    char            m_cHackingUserType = 0;   // SEnum::HUT_NORMAL = 0
    std::wstring    m_wstrAdURL;
    bool            m_bSex = false;
    uint32_t        m_uiAge = 0;
    uint32_t        m_uiNexonSN = 0;
    std::wstring    m_wstrClientIP;
    uint8_t         m_uChannelCode = 0;       // ctor default 0 (Nexon)
    std::wstring    m_wstrChannelUserID;
};

SERIALIZE_DEFINE_TAG( KAccountBlockInfo, eTAG_USERCLASS );
SERIALIZE_DEFINE_TAG( KAccountOption, eTAG_USERCLASS );
SERIALIZE_DEFINE_TAG( KAccountInfo, eTAG_USERCLASS );
SERIALIZE_DEFINE_TAG( KUserAuthenticateReq, eTAG_USERCLASS );
SERIALIZE_DEFINE_TAG( KEGS_VERIFY_ACCOUNT_ACK, eTAG_USERCLASS );

// NetError values used by Phase 2 (NetError_def.h verified ordinals)
enum NetErrorPhase2 : int
{
    NET_OK_P2            = 0,
    ERR_UNKNOWN_P2       = 1,
    ERR_VERIFY_00_P2     = 6,    // same-server duplicate login
    ERR_VERIFY_04_P2     = 10,   // user does not exist
    ERR_VERIFY_05_P2     = 11,   // deleted user
    ERR_VERIFY_06_P2     = 12,   // password mismatch
    ERR_ODBC_00_P2       = 175,  // invalid mark in ID (injection guard)
    ERR_ACCOUNT_BLOCK_00_P2 = 744,  // blocked account
};

// GSFSM.h states actually used in Phase 2
enum GsFsmState : int
{
    GS_STATE_ZERO = 0,
    GS_S_INIT = 1,
    GS_S_UID_UPDATED = 3,
};
