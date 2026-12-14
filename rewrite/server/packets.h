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
    // A1: no m_iChannelRandomKey -- SERV_DLL_LIST_CHECK_BEFOR_LOADING is off in
    // the shipped TW build (x2.exe GetFrom(KAccountInfo) ends at wstrLastLogin).
};

// CommonPacket.h:267 DECL_DATA(KUserAuthenticateReq) -- TWHK field set
struct KUserAuthenticateReq
{
    bool            m_bDebugAuth = false;
    std::wstring    m_wstrUserID;
    std::wstring    m_wstrPasswd;
    std::wstring    m_wstrHWID;         // SERV_OTP_AUTH
    std::string     m_strMachineID;     // SERV_MACHINE_ID_DUPLICATE_CHECK
    // A1: shipped client PutInto(KUserAuthenticateReq) = 7 fields -- no
    // ChannelRandomKey / ServerSN (both flags off in the TW build).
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

// ClientPacket.h:4003 DECL_PACKET( ENX_USER_LOGIN_NOT ) -- the register-stage
// notification that unlocks the client's UDP port-check gate
// (X2StateServerSelect:1116 m_bENX_USER_LOGIN_NOT). Sent by the original GS
// after ELG_REGISTER_USER_ACK (GSUserSession.cpp:1101) i.e. right after the
// VERIFY ACK; without it the shipped client stalls before STATE_CHANGE.
struct KPcBangReward
{
    int             m_iPcBangType = -1;        // CommonPacket_Global.h:214 ctor
    float           m_fEXPRate = 0.0f;
    float           m_fEDRate = 0.0f;
    float           m_fVSPointRate = 0.0f;
    bool            m_bSpiritFree = false;
    float           m_fPetEXPRate = 0.0f;
    int             m_iAdditionalHenirReward = 0;
    bool            m_bSecretDungeonFree = false;
    bool            m_bAvatar = false;
    bool            m_bTitle = false;
};

struct KENX_USER_LOGIN_NOT
{
    bool            m_bIsGameBang = false;     // IsPcBang() -- never on our box
    KPcBangReward   m_kPcBangReward;           // GetPcBangReward() -- defaults
};

SERIALIZE_DEFINE_TAG( KPcBangReward, eTAG_USERCLASS );
SERIALIZE_DEFINE_TAG( KENX_USER_LOGIN_NOT, eTAG_USERCLASS );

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

    // Phase 3 (NetError_def.h sequential ordinals verified)
    ERR_CONNECT_00_P3    = 3,    // version mismatch
    ERR_CONNECT_04_P3    = 4,    // channel full
    ERR_VERIFY_11_P3     = 15,   // blocked account (SELECT_SERVER_SET)
    ERR_CREATE_UNIT_01_P3 = 26,  // nick exists
    ERR_CREATE_UNIT_02_P3 = 27,  // transaction error
    ERR_CREATE_UNIT_03_P3 = 28,  // unit template load failed (bad class)
    ERR_CREATE_UNIT_04_P3 = 29,  // bad nick length
    ERR_CREATE_UNIT_05_P3 = 30,  // no more units
    ERR_CREATE_UNIT_11_P3 = 1289, // not an init-normal job (advanced class)
    ERR_CREATE_UNIT_06_P3 = 31,  // nick reserved until date
    ERR_CREATE_UNIT_08_P3 = 33,  // forbidden nick
    ERR_SELECT_UNIT_06_P3 = 40,  // nick must change (__DELETED__)
    ERR_FIELD_00_P3      = 515,  // cannot enter village
    ERR_VERIFY_21_P3     = 578,  // second-security required (unused TW)
    ERR_SELECT_UNIT_07_P3 = 1081, // unit not owned by account
    ERR_ACCOUNT_BLOCK_01_P3 = 1405, // login blocked (LE1; NetError enum value)
    ERR_RESTORE_NICK_NAME_05_P3 = 333, // invalid nick
    ERR_RESTORE_NICK_NAME_06_P3 = 334, // bad nick length
};

// GSFSMState_def.h / GSFSMInput_def.h verified ordinals (full table)
enum GsFsmState : int
{
    GS_STATE_ZERO = 0,
    GS_S_INIT = 1,
    GS_S_EXIT = 2,
    GS_S_UID_UPDATED = 3,
    GS_S_LOGINED = 4,
    GS_S_CHECK_SECOND_PW = 5,
    GS_S_SERVER_SELECT = 6,
    GS_S_FIELD_MAP = 7,
    GS_S_ROOM = 8,
};

enum GsFsmInput : int
{
    GS_I_TO_INIT = 0,
    GS_I_TO_EXIT = 1,
    GS_I_TO_UID_UPDATED = 2,
    GS_I_TO_LOGINED = 3,
    GS_I_TO_SERVER_SELECT = 4,
    GS_I_TO_CHECK_SECOND_PW = 5,
    GS_I_TO_FIELD_MAP = 6,
    GS_I_TO_ROOM = 7,
};
