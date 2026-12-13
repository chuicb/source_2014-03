#pragma once
// wire8.h -- A1 stub-ACK surface (2026-12-11 dispatch-gap run).
//
// The exe client registers AddServerPacket(<ACK>, timeout) before sending
// many REQs we do not implement; on timeout the original flow errors out.
// Two tiers here (layouts verified against x2.exe PutInto chains):
//   * Tier A: ACK == KPacketOK  -> reply {m_iOK = 0}.
//   * Tier B: real layout captured from the exe (flag truth).
// These are UNBLOCKING STUBS: success-empty replies, no game-state
// semantics. Real implementations replace them per feature.

#include "wire3.h"   // KPacketOK, KInventoryItemInfo, UidType
#include "wire4.h"   // KRoomInfo, KRoomSlotInfo (QUICK_JOIN)

// ---- Tier A: source `typedef KPacketOK <ACK>` (50) ----
using KEGS_ADMIN_CHANGE_AUTH_LEVEL_ACK = KPacketOK;
using KEGS_ADMIN_CHANGE_COUPLE_DATE_ACK = KPacketOK;
using KEGS_ADMIN_CHANGE_ED_ACK = KPacketOK;
using KEGS_ADMIN_INIT_SKILL_TREE_ACK = KPacketOK;
using KEGS_ADMIN_KICK_USER_ACK = KPacketOK;
using KEGS_APPLY_COUPON_ACK = KPacketOK;
using KEGS_APPLY_JOIN_GUILD_ACK = KPacketOK;
using KEGS_BATTLE_FIELD_NPC_LOAD_COMPLETE_ACK = KPacketOK;
using KEGS_BOSS_FIELD_INTRUDE_RESTRICTION_ACK = KPacketOK;
using KEGS_BREAK_PERSONAL_SHOP_ACK = KPacketOK;
using KEGS_BREAK_UP_ACK = KPacketOK;
using KEGS_BUY_PERSONAL_SHOP_ITEM_ACK = KPacketOK;
using KEGS_CALL_MY_LOVER_ACK = KPacketOK;
using KEGS_CANCEL_AUTO_PARTY_MAKING_ACK = KPacketOK;
using KEGS_CANCEL_MATCH_MAKING_ACK = KPacketOK;
using KEGS_CHANGE_GUILD_MESSAGE_ACK = KPacketOK;
using KEGS_CHANGE_LOVE_WORD_ACK = KPacketOK;
using KEGS_CHANGE_PITIN_ACK = KPacketOK;
using KEGS_CHANGE_PLAY_TIME_LIMIT_ACK = KPacketOK;
using KEGS_CHANGE_PVP_ITEMMODE_ACK = KPacketOK;
using KEGS_CHANGE_SECOND_SECURITY_PW_ACK = KPacketOK;
using KEGS_CHANGE_WINNING_NUM_KILL_ACK = KPacketOK;
using KEGS_CHAT_OPTION_INFO_WRITE_ACK = KPacketOK;
using KEGS_CHECK_CHANNEL_CHANGE_ACK = KPacketOK;
using KEGS_COMPARE_SECOND_SECURITY_PW_ACK = KPacketOK;
using KEGS_CREATE_SECOND_SECURITY_ACK = KPacketOK;
using KEGS_DELETE_APPLY_JOIN_GUILD_ACK = KPacketOK;
using KEGS_DELETE_SECOND_SECURITY_ACK = KPacketOK;
using KEGS_DELETE_SECOND_SECURITY_VERIFY_ACK = KPacketOK;
using KEGS_DEL_TUTORIAL_ACK = KPacketOK;
using KEGS_DISBAND_GUILD_ACK = KPacketOK;
using KEGS_GET_GUILD_SKILL_ACK = KPacketOK;
using KEGS_INVITE_GUILD_REPLY_ACK = KPacketOK;
using KEGS_JOIN_FIELD_CHANNEL_CHANGE_ACK = KPacketOK;
using KEGS_KEYBOARD_MAPPING_INFO_WRITE_ACK = KPacketOK;
using KEGS_KNM_INVITE_ACK = KPacketOK;
using KEGS_LEAVE_GAME_ACK = KPacketOK;
using KEGS_LEAVE_PERSONAL_SHOP_ACK = KPacketOK;
using KEGS_LEAVE_SQUARE_ACK = KPacketOK;
using KEGS_LEAVE_WEDDING_HALL_ACK = KPacketOK;
using KEGS_NEW_QUEST_ACK = KPacketOK;
using KEGS_PVP_NPC_UNIT_INFO_TO_SERVER_ACK = KPacketOK;
using KEGS_PVP_NPC_UNIT_RE_BIRTH_POS_ACK = KPacketOK;
using KEGS_PVP_PARTY_CHANGE_MATCH_INFO_ACK = KPacketOK;
using KEGS_REQUEST_MATCH_MAKING_ACK = KPacketOK;
using KEGS_REQUEST_TUTORIAL_ACK = KPacketOK;
using KEGS_SET_TC_REMAINING_TIME_ACK = KPacketOK;
using KEGS_STATE_CHANGE_GAME_INTRUDE_ACK = KPacketOK;
using KEGS_STOP_SALE_PSHOP_AGENCY_ACK = KPacketOK;
using KEGS_SYNC_BATTLE_FIELD_DAMAGED_MAP_ACK = KPacketOK;

// ---- Tier B: exe-verified layouts ----
struct KEGS_RECOMMEND_USER_ACK
{
    int m_iOK;
    int m_iRewardResurrectionStone;
};
SERIALIZE_DEFINE_TAG( KEGS_RECOMMEND_USER_ACK, eTAG_USERCLASS );

struct KEGS_UPDATE_QUEST_ACK
{
    int m_iOK;
};
SERIALIZE_DEFINE_TAG( KEGS_UPDATE_QUEST_ACK, eTAG_USERCLASS );

struct KEGS_CHANGE_MAP_ACK
{
    int m_iOK;
};
SERIALIZE_DEFINE_TAG( KEGS_CHANGE_MAP_ACK, eTAG_USERCLASS );

struct KEGS_EQUIP_TITLE_ACK
{
    int m_iOK;
    int m_iTitleID;
};
SERIALIZE_DEFINE_TAG( KEGS_EQUIP_TITLE_ACK, eTAG_USERCLASS );

struct KEGS_NEW_USER_JOIN_ACK
{
    int     m_iOK;
    UidType m_iUserUID;
};
SERIALIZE_DEFINE_TAG( KEGS_NEW_USER_JOIN_ACK, eTAG_USERCLASS );

struct KEGS_WARP_BY_BUTTON_ACK
{
    int m_iOK;
    int m_iED;
    int m_iWarpPointMapID;
};
SERIALIZE_DEFINE_TAG( KEGS_WARP_BY_BUTTON_ACK, eTAG_USERCLASS );

struct KEGS_SORT_CATEGORY_ITEM_ACK
{
    int                     m_iCategoryType;
    std::vector< UidType >   m_vecUpdatedInventorySlot;
    int                     m_iOK;
};
SERIALIZE_DEFINE_TAG( KEGS_SORT_CATEGORY_ITEM_ACK, eTAG_USERCLASS );

struct KEGS_CHANGE_INVENTORY_SLOT_ITEM_ACK
{
    std::vector< KInventoryItemInfo > m_vecInventorySlotInfo;
};
SERIALIZE_DEFINE_TAG( KEGS_CHANGE_INVENTORY_SLOT_ITEM_ACK, eTAG_USERCLASS );

// Phase 14: EGS_USE_ITEM_IN_INVENTORY_REQ (ClientPacket.h:5080) --
// item uid + temp code (pet auto-looting era always sends __int64).
struct KEGS_USE_ITEM_IN_INVENTORY_REQ
{
    UidType  m_iItemUID;
    int64_t  m_iTempCode;
};
SERIALIZE_DEFINE_TAG( KEGS_USE_ITEM_IN_INVENTORY_REQ, eTAG_USERCLASS );

struct KEGS_USE_ITEM_IN_INVENTORY_ACK
{
    int                                  m_iOK;
    std::vector< KInventoryItemInfo >    m_vecKInventorySlotInfo;
    int                                  m_iUsedItemID;
    int                                  m_iWarpPointMapID;
    int                                  m_iED;
    int64_t                              m_iTempCode;
};
SERIALIZE_DEFINE_TAG( KEGS_USE_ITEM_IN_INVENTORY_ACK, eTAG_USERCLASS );

// Phase 14: EGS_USE_QUICK_SLOT_REQ (ClientPacket.h:2360) -- EXPAND_SLOT
// ON -> short slot id (char variant is the disabled legacy path).
struct KEGS_USE_QUICK_SLOT_REQ
{
    short m_sSlotID;
};
SERIALIZE_DEFINE_TAG( KEGS_USE_QUICK_SLOT_REQ, eTAG_USERCLASS );

struct KEGS_USE_QUICK_SLOT_ACK
{
    int                 m_iOK;
    KInventoryItemInfo  m_InventorySlotInfo;
    int                 m_ItemID;
};
SERIALIZE_DEFINE_TAG( KEGS_USE_QUICK_SLOT_ACK, eTAG_USERCLASS );

// plain CHECK_NICK_NAME REQ = [wstrNickName] only (exe PutInto chain;
// the ENTRY_POINT variant adds m_iServerGroup).
struct KEGS_CHECK_NICK_NAME_REQ
{
    std::wstring m_wstrNickName;
};
SERIALIZE_DEFINE_TAG( KEGS_CHECK_NICK_NAME_REQ, eTAG_USERCLASS );

// NPC unit creation ACK is `// -> KPacketOK` in ClientPacket.h:1460 with
// no struct; alias it so the stub can reply with the shared type.
using KEGS_NPC_UNIT_CREATE_ACK = KPacketOK;

// ---- Tier C: A1-flow real-payload ACKs (chains verified vs x2.exe) ----
// Replies use EMPTY containers / zeroed scalars where the server has no
// real semantics yet; field ORDER and scalar types match the exe exactly.

// KDeletedItemInfo (CommonPacket.h:682) -- shipped exe strides the
// vector element at 9 bytes (obja = delta/9; QWORD uid + u8 reason).
struct KDeletedItemInfo
{
    UidType m_iItemUID;
    u_char  m_ucDeleteReason;
};
SERIALIZE_DEFINE_TAG( KDeletedItemInfo, eTAG_USERCLASS );

// KItemQuantityUpdate (CommonPacket.h:834) -- both containers echoed
// empty in our flows; element type kept source-exact (9 B/element).
struct KItemQuantityUpdate
{
    std::map< UidType, int >        m_mapQuantityChange;
    std::vector< KDeletedItemInfo > m_vecDeleted;
};
SERIALIZE_DEFINE_TAG( KItemQuantityUpdate, eTAG_USERCLASS );

// KQuestAck (CommonPacket.h:3891) -- SERV_QUEST_CLEAR_EXPAND active in
// the exe (all 5 fields present in PutInto).
struct KQuestAck
{
    int                              m_iOK;
    int                              m_iQuestID;
    std::map< int, int >             m_mapInsertedItem;
    KItemQuantityUpdate              m_kItemQuantityUpdate;
    std::vector< KInventoryItemInfo > m_vecUpdatedInventorySlot;
    std::map< UidType, KItemInfo >   m_mapItemInfo;
};
SERIALIZE_DEFINE_TAG( KQuestAck, eTAG_USERCLASS );
using KEGS_TALK_WITH_NPC_ACK = KQuestAck;   // ClientPacket.h:2191

// EGS_UPDATE_UNIT_INFO_NOT (ClientPacket.h:1879) -- nested in
// QUEST_COMPLETE_ACK (exe PutInto nests it after KCompleteQuestInfo).
struct KEGS_UPDATE_UNIT_INFO_NOT
{
    KUnitInfo                        m_kUnitInfo;
    std::vector< KInventoryItemInfo > m_vecKInventorySlotInfo;
    std::map< int, int >             m_mapItemObtained;
    bool                             m_bGameEnd;
};
SERIALIZE_DEFINE_TAG( KEGS_UPDATE_UNIT_INFO_NOT, eTAG_USERCLASS );

// EGS_CHAR_LEVEL_UP_NOT (ClientPacket.h:5390, ClientPacket.cpp:7896) --
// CheckCharLevelUp's level-rise notification (D11-6). SERV_ELESIS_
// UPDATE_EVENT is TW-OFF, so the m_iNoteViewCount tail is absent. The
// in-room branch carries base + game stat; the out-of-room branch sends
// only the base stat (m_kGameStat stays zero-initialized).
struct KEGS_CHAR_LEVEL_UP_NOT
{
    UidType      m_iUnitUID;
    unsigned char m_ucLevel;
    KStat        m_kBaseStat;
    KStat        m_kGameStat;

    KEGS_CHAR_LEVEL_UP_NOT()
    {
        m_iUnitUID = 0;
        m_ucLevel  = 0;
    }
};
SERIALIZE_DEFINE_TAG( KEGS_CHAR_LEVEL_UP_NOT, eTAG_USERCLASS );

// exe PutInto: [iOK][KCompleteQuestInfo][KUpdateUnitInfo] -- the
// SERV_DAILY_QUEST branch (KCompleteQuestInfo, not bare iQuestID) is on.
struct KEGS_QUEST_COMPLETE_ACK
{
    int                        m_iOK;
    KCompleteQuestInfo         m_kCompleteQuestInfo;
    KEGS_UPDATE_UNIT_INFO_NOT  m_kUpdateUnitInfo;
};
SERIALIZE_DEFINE_TAG( KEGS_QUEST_COMPLETE_ACK, eTAG_USERCLASS );

// KGetSkillInfo (CommonPacket.h:9648)
struct KGetSkillInfo
{
    int m_iSkillID;
    int m_iBeforeSkillLevel;
    int m_iSkillLevel;
    int m_iSpendSkillCSPoint;
};
SERIALIZE_DEFINE_TAG( KGetSkillInfo, eTAG_USERCLASS );

// ClientPacket.h:2508 (TWHK: SERV_UPGRADE_SKILL_SYSTEM_2013 +
// SERV_SKILL_PAGE_SYSTEM on, SERV_SUB_QUEST_LEARN_NEW_SKILL off):
// learn-commit request -- active page + the skills to learn/upgrade.
struct KEGS_GET_SKILL_REQ
{
    std::vector< int >              m_vecNowLearnSkill;
    int                                m_iActiveSkillPageNumber;
    std::map< int, KGetSkillInfo >     m_mapSkillList;
};
SERIALIZE_DEFINE_TAG( KEGS_GET_SKILL_REQ, eTAG_USERCLASS );

struct KEGS_GET_SKILL_ACK
{
    int                                m_iOK;
    int                                m_iActiveSkillPageNumber;
    std::map< int, KGetSkillInfo >     m_mapSkillList;
    int                                m_iRemainSP;
    int                                m_iRemainCSP;
};
SERIALIZE_DEFINE_TAG( KEGS_GET_SKILL_ACK, eTAG_USERCLASS );

struct KEGS_INIT_SKILL_TREE_ACK
{
    int                                      m_iOK;
    int                                      m_iActiveSkillPageNumber;
    int                                      m_iSPoint;
    int                                      m_iCSPoint;
    std::vector< KInventoryItemInfo >        m_vecInventorySlotInfo;
};
SERIALIZE_DEFINE_TAG( KEGS_INIT_SKILL_TREE_ACK, eTAG_USERCLASS );

struct KEGS_CHANGE_SKILL_SLOT_ACK
{
    int m_iOK;
    int m_iSlotID;
    int m_iSkillID;
    int m_iSlotID2;
    int m_iSkillID2;
};
SERIALIZE_DEFINE_TAG( KEGS_CHANGE_SKILL_SLOT_ACK, eTAG_USERCLASS );

// KConnectionUnitInfo (CommonPacket.h:4116): SERV_PVP_NEW_SYSTEM +
// SERV_2012_PVP_SEASON2 + GUILD_TEST active (exe has cRank/wstrGuildName),
// SERV_LOCAL_RANKING_SYSTEM off (0 hits in the exe). 21 fields.
struct KConnectionUnitInfo
{
    UidType      m_iUnitUID;
    int          m_nKNMSN;
    char         m_cUnitClass;
    unsigned char m_ucLevel;
    std::wstring m_wstrCharName;
    char         m_cRank;
    int          m_iRPoint;
    uint32_t     m_uiPVPRanking;
    int          m_iWin;
    int          m_iLose;
    uint32_t     m_uiKillNum;
    int          m_iChannelID;
    char         m_cState;
    int          m_iStateCode;
    UidType      m_iPartyUID;
    UidType      m_iRoomUID;
    bool         m_bPublic;
    bool         m_bCanIntrude;
    int          m_iDungeonID;
    char         m_iRoomListID;
    std::wstring m_wstrGuildName;
};
SERIALIZE_DEFINE_TAG( KConnectionUnitInfo, eTAG_USERCLASS );

struct KEGS_SEARCH_UNIT_ACK
{
    int                 m_iOK;
    KConnectionUnitInfo m_kCUnitInfo;
};
SERIALIZE_DEFINE_TAG( KEGS_SEARCH_UNIT_ACK, eTAG_USERCLASS );
using KEGS_WATCH_UNIT_ACK = KEGS_SEARCH_UNIT_ACK;                  // :2418
using KEGS_GET_CONNECTION_UNIT_INFO_ACK = KEGS_SEARCH_UNIT_ACK;    // :2409

struct KEGS_CHANGE_NICK_NAME_ACK
{
    int          m_iOK;
    UidType      m_iUnitUID;
    std::wstring m_wstrNickName;
    bool         m_bCheckOnly;
};
SERIALIZE_DEFINE_TAG( KEGS_CHANGE_NICK_NAME_ACK, eTAG_USERCLASS );

struct KEGS_DELETE_UNIT_ACK
{
    int          m_iOK;
    UidType      m_iUnitUID;
    uint32_t     m_uiKNMSerialNum;
    int          m_iGuildUID;      // GUILD_TEST on in exe
    std::wstring m_wstrNickName;   // SERV_CHAR_LOG on in exe
    unsigned char m_ucLevel;
    char         m_cUnitClass;
};
SERIALIZE_DEFINE_TAG( KEGS_DELETE_UNIT_ACK, eTAG_USERCLASS );

struct KEGS_CHARACTER_LIST_ACK
{
    int                                       m_iOK;
    std::map< int, int >                      m_mapServerGroupUnitSlot;
    std::map< int, std::vector< KUnitInfo > > m_mapServerGroupUnitInfo;
    std::wstring                              m_strUserID;
};
SERIALIZE_DEFINE_TAG( KEGS_CHARACTER_LIST_ACK, eTAG_USERCLASS );

// ---- REQ echo types (payload ignored unless the stub echoes) ----
struct KEGS_CHANGE_NICK_NAME_REQ
{
    UidType      m_iUnitUID;
    std::wstring m_wstrNickName;
    bool         m_bCheckOnly;
};
SERIALIZE_DEFINE_TAG( KEGS_CHANGE_NICK_NAME_REQ, eTAG_USERCLASS );

struct KEGS_DELETE_UNIT_REQ
{
    UidType m_iUnitUID;
    UidType m_iUserUID;
};
SERIALIZE_DEFINE_TAG( KEGS_DELETE_UNIT_REQ, eTAG_USERCLASS );

struct KEGS_ENTRY_POINT_DELETE_UNIT_REQ
{
    UidType m_iUnitUID;
    UidType m_iUserUID;
    int     m_iServerGroup;
};
SERIALIZE_DEFINE_TAG( KEGS_ENTRY_POINT_DELETE_UNIT_REQ, eTAG_USERCLASS );

struct KEGS_ENTRY_POINT_CHANGE_NICK_NAME_REQ
{
    int          m_iServerGroup;
    UidType      m_iUnitUID;
    std::wstring m_wstrNickName;
    bool         m_bCheckOnly;
};
SERIALIZE_DEFINE_TAG( KEGS_ENTRY_POINT_CHANGE_NICK_NAME_REQ, eTAG_USERCLASS );

// ---- Chat (ClientPacket.h:680/709; chains verified vs x2.exe) ----
struct KEGS_CHAT_REQ
{
    char         m_cChatPacketType;   // CPT_TOTAL=0, PARTY=1, SYSTEM=2,
                                      // GUILD=3, WHISPER=4, MESSENGER=5,
                                      // MEGAPHONE=6 (enum at ClientPacket:682)
    char         m_cRoomChatType;
    UidType      m_ToUnitUID;
    std::wstring m_wstrRecieverUnitNickName;
    std::wstring m_wstrMsg;
};
SERIALIZE_DEFINE_TAG( KEGS_CHAT_REQ, eTAG_USERCLASS );
using KEGS_CHAT_ACK = KPacketOK;      // ClientPacket.h:707

struct KEGS_CHAT_NOT
{
    char         m_cChatPacketType;
    UidType      m_SenderUnitUID;
    std::wstring m_wstrSenderUnitNickName;
    std::wstring m_wstrRecieverUnitNickName;
    UidType      m_RecieverUnitUID;
    char         m_cRoomChatType;
    std::wstring m_wstrMsg;
};
SERIALIZE_DEFINE_TAG( KEGS_CHAT_NOT, eTAG_USERCLASS );

// ---- Tier D: dungeon death/shop/item-system ACKs (exe chains) ----
// Convention: iOK=0 success-empty (single-player tolerates the missing
// server-side mutation until the next inventory sync); QUICK_JOIN and
// INTRUDE_START reply iOK=1 (fail-fast -- a phantom room would desync
// the room FSM).

// client->server only: the Tier D handler acks without reading the
// payload (session.cpp:646); fields follow exe SerializeHelper::PutInto
// (m_bUseCash, m_iUsedByUnitUID, m_iUnitUID).
struct KEGS_RESURRECT_TO_CONTINUE_DUNGEON_REQ
{
    bool     m_bUseCash;
    UidType  m_iUsedByUnitUID;
    UidType  m_iUnitUID;
};
SERIALIZE_DEFINE_TAG( KEGS_RESURRECT_TO_CONTINUE_DUNGEON_REQ, eTAG_USERCLASS );

struct KEGS_RESURRECT_TO_CONTINUE_DUNGEON_ACK
{
    int  m_iOK;
    int  m_iDungeonID;
    int  m_iNumResurrectionStone;
    int  m_iNumAutoPaymentResStone;   // AP_RESTONE on in exe
    bool m_bUseCash;
};
SERIALIZE_DEFINE_TAG( KEGS_RESURRECT_TO_CONTINUE_DUNGEON_ACK, eTAG_USERCLASS );

// no source struct exists (bare comment at ClientPacket.h:1298); the
// client's handler only DeleteServerPackets -- KPacketOK is the safest
// reply (extra bytes are ignored by id-only readers).
using KEGS_USER_UNIT_RE_BIRTH_POS_ACK = KPacketOK;

struct KEGS_STOP_DUNGEON_CONTINUE_TIME_ACK
{
    int  m_iOK;
    bool m_bIsStop;
};
SERIALIZE_DEFINE_TAG( KEGS_STOP_DUNGEON_CONTINUE_TIME_ACK, eTAG_USERCLASS );

struct KEGS_DUNGEON_SECRET_STAGE_ENTER_CHECK_ACK
{
    int  m_iOK;
    bool m_bCanEnterSecretStage;
};
SERIALIZE_DEFINE_TAG( KEGS_DUNGEON_SECRET_STAGE_ENTER_CHECK_ACK, eTAG_USERCLASS );

struct KEGS_USE_DEFENCE_DUNGEON_QUICK_SLOT_ACK
{
    int                 m_iOK;
    KInventoryItemInfo  m_InventorySlotInfo;
    int                 m_ItemID;
};
SERIALIZE_DEFINE_TAG( KEGS_USE_DEFENCE_DUNGEON_QUICK_SLOT_ACK, eTAG_USERCLASS );

struct KEGS_USE_FINALITY_SKILL_ACK
{
    int                                      m_iOK;
    std::vector< KInventoryItemInfo >        m_vecKInventorySlotInfo;
    bool                                     m_bNoConsume;  // BALANCE_FINALITY on
};
SERIALIZE_DEFINE_TAG( KEGS_USE_FINALITY_SKILL_ACK, eTAG_USERCLASS );

struct KEGS_CHECK_EXIST_MONSTER_UID_ACK
{
    int                     m_iOK;
    std::vector< int >      m_vecNotExistNpcUID;
};
SERIALIZE_DEFINE_TAG( KEGS_CHECK_EXIST_MONSTER_UID_ACK, eTAG_USERCLASS );

struct KEGS_INTRUDE_START_ACK
{
    int m_iOK;    // stub replies 1 (cannot intrude a running game)
};
SERIALIZE_DEFINE_TAG( KEGS_INTRUDE_START_ACK, eTAG_USERCLASS );

struct KEGS_QUICK_JOIN_ACK
{
    int                         m_iOK;   // stub replies 1 (no quick-join)
    KRoomInfo                   m_RoomInfo;
    std::vector< KRoomSlotInfo > m_vecSlot;
};
SERIALIZE_DEFINE_TAG( KEGS_QUICK_JOIN_ACK, eTAG_USERCLASS );

// ClientPacket.h:2032 DECL_PACKET(EGS_BUY_ED_ITEM_REQ)
struct KEGS_BUY_ED_ITEM_REQ
{
    bool                            m_bDebug;
    short                           m_sPeriod;    // cheat period, debug only
    std::map< int, int >            m_mapItem;    // itemID -> count
};
SERIALIZE_DEFINE_TAG( KEGS_BUY_ED_ITEM_REQ, eTAG_USERCLASS );

struct KEGS_BUY_ED_ITEM_ACK
{
    int                                      m_iOK;
    int                                      m_iED;
    int                                      m_iAPoint;   // PVP_NEW on
    std::vector< KInventoryItemInfo >        m_vecInventorySlotInfo;
};
SERIALIZE_DEFINE_TAG( KEGS_BUY_ED_ITEM_ACK, eTAG_USERCLASS );

struct KEGS_SELL_ED_ITEM_ACK
{
    int                 m_iOK;
    int                 m_iED;
    KInventoryItemInfo  m_kInventorySlotInfo;
};
SERIALIZE_DEFINE_TAG( KEGS_SELL_ED_ITEM_ACK, eTAG_USERCLASS );

// KGlobalCashInfo (CommonPacket_Global.h:10) -- 4 x u32 cash balances.
struct KGlobalCashInfo
{
    uint32_t m_ulCash[4];
};
SERIALIZE_DEFINE_TAG( KGlobalCashInfo, eTAG_USERCLASS );

struct KEGS_CHECK_BALANCE_ACK
{
    int              m_iOK;
    uint32_t         m_ulBalance;
    bool             m_bOnlyType;
    int              m_iCashType;
    KGlobalCashInfo  m_GlobalCashInfo;
};
SERIALIZE_DEFINE_TAG( KEGS_CHECK_BALANCE_ACK, eTAG_USERCLASS );

struct KEGS_CHECK_SUM_ACK
{
    int m_iOK;
};
SERIALIZE_DEFINE_TAG( KEGS_CHECK_SUM_ACK, eTAG_USERCLASS );

struct KEGS_OPEN_RANDOM_ITEM_ACK
{
    int                               m_iOK;
    int                               m_iRessurectionCount;
    int                               m_iRestoreSpirit;
    std::map< int, int >              m_mapInsertedItem;
    std::vector< KInventoryItemInfo > m_vecKInventorySlotInfo;
    int                               m_iED;   // CUBE_OPEN_ED_CONDITION on
};
SERIALIZE_DEFINE_TAG( KEGS_OPEN_RANDOM_ITEM_ACK, eTAG_USERCLASS );

// Phase 13: EGS_REPAIR_ITEM_REQ (ClientPacket.h:3686) -- the list of
// item uids to repair. The trailing m_iItemUID field exists in the
// decl but the exe serializer never writes it (x2.exe.c:596239/596245,
// single-field PutInto/GetFrom), so it stays off the wire; the original
// handler ignores it too.
struct KEGS_REPAIR_ITEM_REQ
{
    std::vector< UidType > m_vecItemUID;
    UidType                m_iItemUID;   // decl-only, not serialized
};
SERIALIZE_DEFINE_TAG( KEGS_REPAIR_ITEM_REQ, eTAG_USERCLASS );

struct KEGS_REPAIR_ITEM_ACK
{
    int                               m_iOK;
    int                               m_iED;
    int                               m_iAPoint;   // PVP_NEW on
    std::vector< KInventoryItemInfo > m_vecInventorySlotInfo;
};
SERIALIZE_DEFINE_TAG( KEGS_REPAIR_ITEM_ACK, eTAG_USERCLASS );

// Phase 13: EGS_DELETE_ITEM_REQ (ClientPacket.h:2280) -- uid + stack
// quantity (non-stack items must send 1; DiscardItem otherwise rejects).
struct KEGS_DELETE_ITEM_REQ
{
    UidType m_iItemUID;
    int     m_iQuantity;
};
SERIALIZE_DEFINE_TAG( KEGS_DELETE_ITEM_REQ, eTAG_USERCLASS );

struct KEGS_DELETE_ITEM_ACK
{
    int                 m_iOK;
    KInventoryItemInfo  m_kInventoryItemInfo;
};
SERIALIZE_DEFINE_TAG( KEGS_DELETE_ITEM_ACK, eTAG_USERCLASS );

struct KEGS_GET_TEMP_ITEM_ACK
{
    int                               m_iOK;
    int                               m_iItemID;
    int                               m_iTempItemUID;
    std::vector< KInventoryItemInfo > m_vecInventorySlotInfo;
};
SERIALIZE_DEFINE_TAG( KEGS_GET_TEMP_ITEM_ACK, eTAG_USERCLASS );

struct KEGS_DELETE_TEMP_ITEM_ACK
{
    int m_iOK;
    int m_iTempItemUID;
};
SERIALIZE_DEFINE_TAG( KEGS_DELETE_TEMP_ITEM_ACK, eTAG_USERCLASS );

struct KEGS_2013_EVENT_MISSION_COMPLETE_ACK
{
    int                               m_iOK;
    int                               m_iRewardedLevel;
    std::vector< KInventoryItemInfo > m_vecInventorySlotInfo;
};
SERIALIZE_DEFINE_TAG( KEGS_2013_EVENT_MISSION_COMPLETE_ACK, eTAG_USERCLASS );

// KPacketOK typedefs found only in Common/OnlyGlobal/Packet/*.h
using KEGS_START_CHECK_POWER_ACK = KPacketOK;
using KEGS_2014_EVENT_MISSION_COMPLETE_ACK = KPacketOK;

// ---- Tier E: room-lobby / social / skill-page / crafting / ranking ----
// Chains verified vs x2.exe; success-empty unless noted.

struct KEGS_UPDATE_COMMUNITY_OPTION_ACK
{
    int          m_iOK;
    KDenyOptions m_kDenyOptions;
};
SERIALIZE_DEFINE_TAG( KEGS_UPDATE_COMMUNITY_OPTION_ACK, eTAG_USERCLASS );

struct KCommunityUserInfo               // CommonPacket.h:6174 (ED_MONITORING on)
{
    UidType      m_iUnitUID;
    std::wstring m_wstrNickName;
    char         m_cUnitClass;
    unsigned char m_ucLevel;
    char         m_cState;
    UidType      m_iStateCode;
    UidType      m_iRoomUID;
    int          m_iED;
};
SERIALIZE_DEFINE_TAG( KCommunityUserInfo, eTAG_USERCLASS );

struct KEGS_COMMUNITY_USER_LIST_ACK
{
    int                              m_iOK;
    uint32_t                         m_uiTotalPage;
    uint32_t                         m_uiViewPage;
    std::vector< KCommunityUserInfo > m_vecUserList;
};
SERIALIZE_DEFINE_TAG( KEGS_COMMUNITY_USER_LIST_ACK, eTAG_USERCLASS );

struct KEGS_TUTORIAL_STUDENT_LIST_ACK
{
    int                               m_iOK;
    int                               m_iTotalPage;
    int                               m_iViewPage;
    std::vector< KTutorialUnitInfo >  m_vecTutorialStudentList;
};
SERIALIZE_DEFINE_TAG( KEGS_TUTORIAL_STUDENT_LIST_ACK, eTAG_USERCLASS );

struct KEGS_CHANGE_TEAM_ACK { int m_iOK; };
SERIALIZE_DEFINE_TAG( KEGS_CHANGE_TEAM_ACK, eTAG_USERCLASS );
struct KEGS_PVP_REMATCH_ACK { int m_iOK; };
SERIALIZE_DEFINE_TAG( KEGS_PVP_REMATCH_ACK, eTAG_USERCLASS );
struct KEGS_CHANGE_SLOT_OPEN_ACK { int m_iOK; };
SERIALIZE_DEFINE_TAG( KEGS_CHANGE_SLOT_OPEN_ACK, eTAG_USERCLASS );

// exe order: wstr first, then iOK
struct KEGS_CHANGE_PVP_ROOM_NAME_ACK
{
    std::wstring m_wstrRoomName;
    int          m_iOK;
};
SERIALIZE_DEFINE_TAG( KEGS_CHANGE_PVP_ROOM_NAME_ACK, eTAG_USERCLASS );

// exe order: bPublic first, then iOK
struct KEGS_CHANGE_PVP_ROOM_PUBLIC_ACK
{
    bool m_bPublic;
    int  m_iOK;
};
SERIALIZE_DEFINE_TAG( KEGS_CHANGE_PVP_ROOM_PUBLIC_ACK, eTAG_USERCLASS );

struct KEGS_USE_MEGAPHONE_ACK
{
    int                        m_iOK;
    std::vector< KInventoryItemInfo > m_vecInventorySlotInfo;
};
SERIALIZE_DEFINE_TAG( KEGS_USE_MEGAPHONE_ACK, eTAG_USERCLASS );

struct KEGS_REQUEST_FRIEND_ACK
{
    int          m_iOK;
    UidType      m_iUnitUID;
    std::wstring m_wstrNickName;
};
SERIALIZE_DEFINE_TAG( KEGS_REQUEST_FRIEND_ACK, eTAG_USERCLASS );
struct KEGS_ACCEPT_FRIEND_ACK { int m_iOK; UidType m_iUnitUID; };
SERIALIZE_DEFINE_TAG( KEGS_ACCEPT_FRIEND_ACK, eTAG_USERCLASS );
struct KEGS_DELETE_FRIEND_ACK { int m_iOK; UidType m_iUnitUID; };
SERIALIZE_DEFINE_TAG( KEGS_DELETE_FRIEND_ACK, eTAG_USERCLASS );
struct KEGS_DENY_FRIEND_ACK { int m_iOK; UidType m_iUnitUID; };
SERIALIZE_DEFINE_TAG( KEGS_DENY_FRIEND_ACK, eTAG_USERCLASS );

struct KEGS_RESET_SKILL_ACK
{
    int                        m_iOK;
    int                        m_iActiveSkillPageNumber;
    int                        m_iDelSkillID;
    int                        m_iSPoint;
    int                        m_iCSPoint;
    std::vector< KInventoryItemInfo > m_vecInventorySlotInfo;
};
SERIALIZE_DEFINE_TAG( KEGS_RESET_SKILL_ACK, eTAG_USERCLASS );

struct KEGS_EXPAND_SKILL_PAGE_ACK
{
    int                        m_iOK;
    int                        m_iED;
    int                        m_iTheNumberOfSkillPagesAvailable;
    int                        m_iSPointAvailable;
    int                        m_iCSPointAvailable;
    std::vector< int >         m_vecSkillListLearned;
    std::vector< short >       m_vecUnsealedSkillID;
    bool                       m_bPayWithED;
};
SERIALIZE_DEFINE_TAG( KEGS_EXPAND_SKILL_PAGE_ACK, eTAG_USERCLASS );

struct KEGS_DECIDE_TO_USE_THIS_SKILL_PAGE_ACK
{
    int                 m_iOK;
    int                 m_iSkillPagesNumberDecidedToUse;
    int                 m_iSPointAvailable;
    int                 m_iCSPointAvailable;
    KUserSkillPageData  m_kUserSkillPageData;
};
SERIALIZE_DEFINE_TAG( KEGS_DECIDE_TO_USE_THIS_SKILL_PAGE_ACK, eTAG_USERCLASS );

// = KEGS_GET_NEXT_BANK_ED_ACK (ClientPacket.h:10833 typedef)
struct KEGS_GET_NEXT_SKILL_PAGE_ED_ACK
{
    int m_iOK;
    int m_iED;
};
SERIALIZE_DEFINE_TAG( KEGS_GET_NEXT_SKILL_PAGE_ED_ACK, eTAG_USERCLASS );

struct KEGS_REG_SKILL_NOTE_MEMO_ACK
{
    int                        m_iOK;
    char                       m_cSkillNotePageNum;
    int                        m_iMemoID;
    std::vector< KInventoryItemInfo > m_vecInventorySlotInfo;
    std::vector< int >         m_vecSkillNote;
};
SERIALIZE_DEFINE_TAG( KEGS_REG_SKILL_NOTE_MEMO_ACK, eTAG_USERCLASS );

// Phase 13: EGS_ENCHANT_ITEM_REQ (ClientPacket.h:4331, TWHK flags:
// SERV_ENCHANT_PLUS_ITEM + SERV_DESTROY_GUARD_ITEM on -> both aux bools).
struct KEGS_ENCHANT_ITEM_REQ
{
    UidType m_iItemUID;
    bool    m_bIsRareEnchantStone;
    bool    m_bIsNewEnchant;
    bool    m_bIsSupportMaterial;
    bool    m_bIsEnchantPlus;
    bool    m_bIsDestroyGuard;
    bool    m_bDebug;
};
SERIALIZE_DEFINE_TAG( KEGS_ENCHANT_ITEM_REQ, eTAG_USERCLASS );

struct KEGS_ENCHANT_ITEM_ACK
{
    int                        m_iOK;
    int                        m_iED;
    int                        m_iEnchantResult;
    UidType                    m_iEnchantedItemUID;
    int                        m_iEnchantedItemID;
    std::vector< KInventoryItemInfo > m_vecInventorySlotInfo;
};
SERIALIZE_DEFINE_TAG( KEGS_ENCHANT_ITEM_ACK, eTAG_USERCLASS );

// KEGS_SOCKET_ITEM_REQ (ClientPacket.h:4365, SERV_SOCKET_NEW) --
// uid -> socket-index->stone-uid map -> cheat flag.
struct KEGS_SOCKET_ITEM_REQ
{
    UidType                    m_iItemUID;
    std::map< int, UidType >    m_mapSocketInfo;
    bool                        m_bCheat;
};
SERIALIZE_DEFINE_TAG( KEGS_SOCKET_ITEM_REQ, eTAG_USERCLASS );

struct KEGS_SOCKET_ITEM_ACK
{
    int                        m_iOK;
    int                        m_iED;
    UidType                    m_iItemUID;
    std::vector< KInventoryItemInfo > m_vecInventorySlotInfo;
};
SERIALIZE_DEFINE_TAG( KEGS_SOCKET_ITEM_ACK, eTAG_USERCLASS );

// Phase 14: EGS_IDENTIFY_ITEM_REQ (ClientPacket.h:4999) -- source item
// uid + stack quantity to identify in one shot.
struct KEGS_IDENTIFY_ITEM_REQ
{
    UidType m_iItemUID;
    int     m_iQuantity;
};
SERIALIZE_DEFINE_TAG( KEGS_IDENTIFY_ITEM_REQ, eTAG_USERCLASS );

struct KEGS_IDENTIFY_ITEM_ACK
{
    int                        m_iOK;
    std::map< int, int >       m_mapInsertedItem;
    std::vector< KInventoryItemInfo > m_vecKInventorySlotInfo;
};
SERIALIZE_DEFINE_TAG( KEGS_IDENTIFY_ITEM_ACK, eTAG_USERCLASS );

// Phase 14: EGS_SEAL_ITEM_REQ (ClientPacket.h:5592) -- dest item uid +
// scroll uid. EGS_UNSEAL_ITEM_REQ (:5604) carries only the dest uid.
struct KEGS_SEAL_ITEM_REQ
{
    UidType m_iDestItemUID;
    UidType m_iSealItemUID;
};
SERIALIZE_DEFINE_TAG( KEGS_SEAL_ITEM_REQ, eTAG_USERCLASS );

struct KEGS_UNSEAL_ITEM_REQ
{
    UidType m_iDestItemUID;
};
SERIALIZE_DEFINE_TAG( KEGS_UNSEAL_ITEM_REQ, eTAG_USERCLASS );

struct KEGS_SEAL_ITEM_ACK
{
    int                        m_iOK;
    std::vector< KInventoryItemInfo > m_vecInventorySlotInfo;
};
SERIALIZE_DEFINE_TAG( KEGS_SEAL_ITEM_ACK, eTAG_USERCLASS );
using KEGS_UNSEAL_ITEM_ACK = KEGS_SEAL_ITEM_ACK;   // ClientPacket.h:5609

struct KEGS_RESOLVE_ITEM_ACK
{
    int                        m_iOK;
    bool                       m_bJackpot;
    std::map< int, int >       m_mapInsertedItem;
    std::vector< KInventoryItemInfo > m_vecKInventorySlotInfo;
};
SERIALIZE_DEFINE_TAG( KEGS_RESOLVE_ITEM_ACK, eTAG_USERCLASS );

// Phase 14: EGS_ITEM_EVALUATE_REQ (ClientPacket.h:10273) -- random
// socket evaluation target uid.
struct KEGS_ITEM_EVALUATE_REQ
{
    UidType m_iItemUID;
};
SERIALIZE_DEFINE_TAG( KEGS_ITEM_EVALUATE_REQ, eTAG_USERCLASS );

struct KEGS_ITEM_EVALUATE_ACK
{
    int                        m_iOK;
    int                        m_iED;
    std::vector< KInventoryItemInfo > m_vecInventorySlotInfo;
};
SERIALIZE_DEFINE_TAG( KEGS_ITEM_EVALUATE_ACK, eTAG_USERCLASS );

// Phase 14: EGS_RESTORE_ITEM_REQ (ClientPacket.h:5164) -- broken item
// uid (restore enchant via scroll).
struct KEGS_RESTORE_ITEM_REQ
{
    UidType m_iItemUID;
};
SERIALIZE_DEFINE_TAG( KEGS_RESTORE_ITEM_REQ, eTAG_USERCLASS );

struct KEGS_RESTORE_ITEM_ACK
{
    int                        m_iOK;
    std::vector< KInventoryItemInfo > m_vecKInventorySlotInfo;
};
SERIALIZE_DEFINE_TAG( KEGS_RESTORE_ITEM_ACK, eTAG_USERCLASS );

// Phase 14: EGS_RESTORE_ITEM_EVALUATE_REQ (ClientPacket.h:10296) --
// miracle cube (support) uid + evaluated target uid.
struct KEGS_RESTORE_ITEM_EVALUATE_REQ
{
    UidType m_iSupportItemUID;
    UidType m_iTargetItemUID;
};
SERIALIZE_DEFINE_TAG( KEGS_RESTORE_ITEM_EVALUATE_REQ, eTAG_USERCLASS );

struct KEGS_RESTORE_ITEM_EVALUATE_ACK
{
    int                        m_iOK;
    std::vector< KInventoryItemInfo > m_vecInventorySlotInfo;
};
SERIALIZE_DEFINE_TAG( KEGS_RESTORE_ITEM_EVALUATE_ACK, eTAG_USERCLASS );

// exe order: vec BEFORE map
struct KEGS_ITEM_EXTRACT_ACK
{
    int                        m_iOK;
    std::vector< KInventoryItemInfo > m_vecKInventorySlotInfo;
    std::map< int, int >       m_mapInsertedItem;
};
SERIALIZE_DEFINE_TAG( KEGS_ITEM_EXTRACT_ACK, eTAG_USERCLASS );

// exe order: map, iED, vec
struct KEGS_ITEM_MANUFACTURE_ACK
{
    int                        m_iOK;
    std::map< int, int >       m_mapInsertedItem;
    int                        m_iED;
    std::vector< KInventoryItemInfo > m_vecKInventorySlotInfo;
};
SERIALIZE_DEFINE_TAG( KEGS_ITEM_MANUFACTURE_ACK, eTAG_USERCLASS );

struct KEGS_ITEM_CONVERT_ACK
{
    int                        m_iOK;
    int                        m_iED;
    std::vector< KInventoryItemInfo > m_vecInventorySlotInfo;
};
SERIALIZE_DEFINE_TAG( KEGS_ITEM_CONVERT_ACK, eTAG_USERCLASS );

struct KEGS_ATTRIB_ENCHANT_ITEM_ACK
{
    int                        m_iOK;
    int                        m_iED;
    UidType                    m_iEnchantedItemUID;
    int                        m_iEnchantedItemID;
    char                       m_cAttribEnchantSlotNo;
    char                       m_cAttribEnchantID;
    std::vector< KInventoryItemInfo > m_vecInventorySlotInfo;
};
SERIALIZE_DEFINE_TAG( KEGS_ATTRIB_ENCHANT_ITEM_ACK, eTAG_USERCLASS );

struct KEGS_ATTRIB_ATTACH_ITEM_ACK
{
    int                        m_iOK;
    std::vector< KInventoryItemInfo > m_vecInventorySlotInfo;
};
SERIALIZE_DEFINE_TAG( KEGS_ATTRIB_ATTACH_ITEM_ACK, eTAG_USERCLASS );

struct KEGS_ENCHANT_ATTACH_ITEM_ACK
{
    int                        m_iOK;
    std::vector< KInventoryItemInfo > m_vecKInventorySlotInfo;
};
SERIALIZE_DEFINE_TAG( KEGS_ENCHANT_ATTACH_ITEM_ACK, eTAG_USERCLASS );

// Phase 14: EGS_SOCKET_EXPAND_ITEM_REQ (ClientPacket.h:10763) --
// field-boss material uid + target uid.
struct KEGS_SOCKET_EXPAND_ITEM_REQ
{
    UidType m_iMaterialItemUID;
    UidType m_iTargetItemUID;
};
SERIALIZE_DEFINE_TAG( KEGS_SOCKET_EXPAND_ITEM_REQ, eTAG_USERCLASS );

struct KEGS_SOCKET_EXPAND_ITEM_ACK
{
    int                        m_iOK;
    std::vector< KInventoryItemInfo > m_vecUpdatedInventorySlot;
};
SERIALIZE_DEFINE_TAG( KEGS_SOCKET_EXPAND_ITEM_ACK, eTAG_USERCLASS );

// no iOK in the exe chain
struct KEGS_GET_WISH_LIST_ACK
{
    std::map< int, int >       m_mapWishList;
};
SERIALIZE_DEFINE_TAG( KEGS_GET_WISH_LIST_ACK, eTAG_USERCLASS );

struct KEGS_MODIFY_WISH_LIST_ACK
{
    int                        m_iOK;
    std::vector< int >         m_vecWishListItemID;
    bool                       m_bIsDelete;
};
SERIALIZE_DEFINE_TAG( KEGS_MODIFY_WISH_LIST_ACK, eTAG_USERCLASS );

// ranking elements (wire3.h supplies KHenirRankingInfo -- 8 fields,
// HENIR_RENEWAL_2013 off in the exe; vectors stay empty in the stub)
struct KDungeonRankingInfo
{
    int          m_iRank;
    UidType      m_iUnitUID;
    std::wstring m_wstrNickName;
    char         m_cUnitClass;
    unsigned char m_ucLevel;
    int          m_iEXP;
};
SERIALIZE_DEFINE_TAG( KDungeonRankingInfo, eTAG_USERCLASS );

struct KPvpRankingInfo
{
    int          m_iRank;
    UidType      m_iUnitUID;
    std::wstring m_wstrNickName;
    char         m_cUnitClass;
    unsigned char m_ucLevel;
    char         m_cRank;       // SEASON2 branch
    int          m_iRPoint;
    int          m_iWin;
};
SERIALIZE_DEFINE_TAG( KPvpRankingInfo, eTAG_USERCLASS );

// no iOK in the exe chain
struct KEGS_GET_RANKING_INFO_ACK
{
    int          m_iRankingType;
    uint32_t     m_uiViewPage;
    uint32_t     m_uiTotalPage;
    std::vector< KHenirRankingInfo >   m_vecHenirRankingPage;
    std::vector< KDungeonRankingInfo > m_vecDungeonRankingPage;
    std::vector< KPvpRankingInfo >     m_vecPvpRankingPage;
    std::vector< KHenirRankingInfo >   m_vecMyHenirRanking;
    std::vector< KDungeonRankingInfo > m_vecMyDungeonRanking;
    std::vector< KPvpRankingInfo >     m_vecMyPvpRanking;
};
SERIALIZE_DEFINE_TAG( KEGS_GET_RANKING_INFO_ACK, eTAG_USERCLASS );

// KTCInfo (CommonPacket.h:1799) -- CREATE_TC_ROOM replies fail-fast
// (iOK=1): a phantom TC room would desync the room FSM.
struct KTCInfo
{
    int          m_iTCID;
    int          m_iDungeonID;
    UidType      m_RoomUID;
    char         m_cRoomType;
    std::wstring m_wstrUDPRelayIP;
    uint16_t     m_usUDPRelayPort;
    float        m_fPlayTime;
};
SERIALIZE_DEFINE_TAG( KTCInfo, eTAG_USERCLASS );

struct KEGS_CREATE_TC_ROOM_ACK
{
    int            m_iOK;
    KTCInfo        m_kTCInfo;
    KRoomUserInfo  m_kRoomUserInfo;
};
SERIALIZE_DEFINE_TAG( KEGS_CREATE_TC_ROOM_ACK, eTAG_USERCLASS );

struct KEGS_END_TC_GAME_ACK
{
    int      m_iOK;
    bool     m_bIsSuccess;
    KUnitInfo m_kUnitInfo;
};
SERIALIZE_DEFINE_TAG( KEGS_END_TC_GAME_ACK, eTAG_USERCLASS );

// ---- Tier F: channel-change / dungeon-result / field-NPC / misc ----
// (chains verified vs x2.exe; CONNECT_CHANNEL_CHANGE fills real session
//  values instead of zeros -- see HandleChat-era session members).

// KChannelChangeInfo (CommonPacket.h:7151): TIME_EVENT_BUG_FIX branch
// declared as map<int,double> -- the wire shape of an EMPTY map is
// identical for both branches. Chain ends at iSummonedRidingPetUID
// (COBO / GLOBAL_EVENT_TABLE off in the exe).
// KUserConnectTimeEventInfo (CommonPacket.h:6944) -- exe PutInto writes
// these 11 fields (client flags: SERV_REPEAT_CONNECT__REWARD_ITEM_EVENT
// is server-only, m_bRepeatEvent absent from the exe body).
struct KUserConnectTimeEventInfo
{
    int          m_iEventID;
    float        m_fEventTime;
    int64_t      m_kCTime;
    std::wstring m_wstrEventName;
    bool         m_bInit;
    bool         m_bGiveOnce;
    bool         m_bAccountEvent;
    double       m_fBackUpTime;
    bool         m_bRepeatRewardEvent;
    int          m_iBeforeEventID;
    int          m_iEventItemID;
};
SERIALIZE_DEFINE_TAG( KUserConnectTimeEventInfo, eTAG_USERCLASS );

struct KChannelChangeInfo
{
    std::map< int, KUserConnectTimeEventInfo > m_mapEventDurationTime;
    int                              m_iEquippedTitleID;
    bool                             m_bIsPcBang;
    int                              m_iPcBangType;
    std::vector< KInventoryItemInfo > m_vecPcBangItemInfo;
    int                              m_nUnitSlot;
    UidType                          m_iSummonedRidingPetUID;
};
SERIALIZE_DEFINE_TAG( KChannelChangeInfo, eTAG_USERCLASS );

struct KEGS_CONNECT_CHANNEL_CHANGE_ACK
{
    int                      m_iOK;
    KEGS_CONNECT_ACK          m_kConnectAck;
    KEGS_VERIFY_ACCOUNT_ACK   m_kVerifyAccountAck;
    KChannelChangeInfo        m_kChangeUserInfo;
};
SERIALIZE_DEFINE_TAG( KEGS_CONNECT_CHANNEL_CHANGE_ACK, eTAG_USERCLASS );

struct KEGS_ITEM_EXCHANGE_ACK
{
    int                        m_iOK;
    std::vector< KInventoryItemInfo > m_vecKInventorySlotInfo;
    std::map< int, int >       m_mapResultItem;
    int                        m_iExchangeCount;
};
SERIALIZE_DEFINE_TAG( KEGS_ITEM_EXCHANGE_ACK, eTAG_USERCLASS );

struct KEGS_AGREE_HACK_USER_ACK
{
    int  m_iOK;
    char m_cHackingUserType;    // HUT_NORMAL = 0
};
SERIALIZE_DEFINE_TAG( KEGS_AGREE_HACK_USER_ACK, eTAG_USERCLASS );

// exe order: iUserUID FIRST, then iOK
struct KEGS_FORCED_EXIT_VOTE_ACK
{
    UidType m_iUserUID;
    int     m_iOK;
};
SERIALIZE_DEFINE_TAG( KEGS_FORCED_EXIT_VOTE_ACK, eTAG_USERCLASS );

using KEGS_BAN_USER_ACK = KPacketOK;   // ClientPacket.h:562

struct KEGS_SELECT_REWARD_BOX_ACK { int m_iOK; };
SERIALIZE_DEFINE_TAG( KEGS_SELECT_REWARD_BOX_ACK, eTAG_USERCLASS );

// no source struct (bare id registration in the result screen) --
// KPacketOK is the safest reply (id-only readers ignore the 4 bytes)
using KEGS_START_REWARD_BOX_SELECT_ACK = KPacketOK;

struct KEGS_AUTO_PARTY_DUNGEON_GAME_ACK
{
    int          m_iOK;
    std::wstring m_wstrFailUserNickName;
};
SERIALIZE_DEFINE_TAG( KEGS_AUTO_PARTY_DUNGEON_GAME_ACK, eTAG_USERCLASS );

// exe order: unitUID, tab, iOK
struct KEGS_USER_COMMUNITY_SURVEY_NEW_ACK
{
    UidType unitUID;
    int     m_cCommunity_Tab_Type;  // exe: Put((ByteOrder*)...) = 4 B (src int)
    int     m_iOK;
};
SERIALIZE_DEFINE_TAG( KEGS_USER_COMMUNITY_SURVEY_NEW_ACK, eTAG_USERCLASS );

struct KEGS_CHECK_TIME_EVENT_COMPLETE_ACK
{
    int                        m_iOK;
    int                        m_iRewardCount;
    std::vector< KInventoryItemInfo > m_vecInventorySlotInfo;
};
SERIALIZE_DEFINE_TAG( KEGS_CHECK_TIME_EVENT_COMPLETE_ACK, eTAG_USERCLASS );

// source: `typedef bool KEGS_SUPPORT_MATERIAL_EVENT_TIME_ACK` -- the
// wire is a single bool byte; the struct wrapper produces identical
// bytes (tags are off on the event wire).
struct KEGS_SUPPORT_MATERIAL_EVENT_TIME_ACK
{
    bool m_bActive;
};
SERIALIZE_DEFINE_TAG( KEGS_SUPPORT_MATERIAL_EVENT_TIME_ACK, eTAG_USERCLASS );

// no iOK in the exe chain
struct KEGS_GET_ADVERTISEMENT_EVENT_ACK
{
    std::vector< std::wstring > m_vecAdvertisementURL;
};
SERIALIZE_DEFINE_TAG( KEGS_GET_ADVERTISEMENT_EVENT_ACK, eTAG_USERCLASS );

struct KEGS_ALL_COMPLETED_QUEST_COMPLETE_ACK
{
    int m_iOK;
    std::vector< KEGS_QUEST_COMPLETE_ACK > m_vecQuestCompleteAck;
};
SERIALIZE_DEFINE_TAG( KEGS_ALL_COMPLETED_QUEST_COMPLETE_ACK, eTAG_USERCLASS );
