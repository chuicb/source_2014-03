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

struct KEGS_USE_QUICK_SLOT_ACK
{
    int                 m_iOK;
    KInventoryItemInfo  m_InventorySlotInfo;
    int                 m_iItemID;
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
