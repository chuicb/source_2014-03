// wire8.cpp -- A1 stub-ACK serialization (see wire8.h).
#include "wire8.h"

SERIALIZE_DEFINE_PUT( KEGS_RECOMMEND_USER_ACK, obj, ks )
{
    return ks.Put( obj. m_iOK )
        && ks.Put( obj. m_iRewardResurrectionStone )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_RECOMMEND_USER_ACK, obj, ks )
{
    return ks.Get( obj. m_iOK )
        && ks.Get( obj. m_iRewardResurrectionStone )
    ;
}

SERIALIZE_DEFINE_PUT( KEGS_UPDATE_QUEST_ACK, obj, ks )
{
    return ks.Put( obj. m_iOK )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_UPDATE_QUEST_ACK, obj, ks )
{
    return ks.Get( obj. m_iOK )
    ;
}

SERIALIZE_DEFINE_PUT( KEGS_CHANGE_MAP_ACK, obj, ks )
{
    return ks.Put( obj. m_iOK )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_CHANGE_MAP_ACK, obj, ks )
{
    return ks.Get( obj. m_iOK )
    ;
}

SERIALIZE_DEFINE_PUT( KEGS_EQUIP_TITLE_ACK, obj, ks )
{
    return ks.Put( obj. m_iOK )
        && ks.Put( obj. m_iTitleID )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_EQUIP_TITLE_ACK, obj, ks )
{
    return ks.Get( obj. m_iOK )
        && ks.Get( obj. m_iTitleID )
    ;
}

SERIALIZE_DEFINE_PUT( KEGS_NEW_USER_JOIN_ACK, obj, ks )
{
    return ks.Put( obj. m_iOK )
        && ks.Put( obj. m_iUserUID )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_NEW_USER_JOIN_ACK, obj, ks )
{
    return ks.Get( obj. m_iOK )
        && ks.Get( obj. m_iUserUID )
    ;
}

SERIALIZE_DEFINE_PUT( KEGS_WARP_BY_BUTTON_ACK, obj, ks )
{
    return ks.Put( obj. m_iOK )
        && ks.Put( obj. m_iED )
        && ks.Put( obj. m_iWarpPointMapID )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_WARP_BY_BUTTON_ACK, obj, ks )
{
    return ks.Get( obj. m_iOK )
        && ks.Get( obj. m_iED )
        && ks.Get( obj. m_iWarpPointMapID )
    ;
}

SERIALIZE_DEFINE_PUT( KEGS_SORT_CATEGORY_ITEM_ACK, obj, ks )
{
    return ks.Put( obj. m_iCategoryType )
        && ks.Put( obj. m_vecUpdatedInventorySlot )
        && ks.Put( obj. m_iOK )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_SORT_CATEGORY_ITEM_ACK, obj, ks )
{
    return ks.Get( obj. m_iCategoryType )
        && ks.Get( obj. m_vecUpdatedInventorySlot )
        && ks.Get( obj. m_iOK )
    ;
}

SERIALIZE_DEFINE_PUT( KEGS_CHANGE_INVENTORY_SLOT_ITEM_ACK, obj, ks )
{
    return ks.Put( obj. m_vecInventorySlotInfo )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_CHANGE_INVENTORY_SLOT_ITEM_ACK, obj, ks )
{
    return ks.Get( obj. m_vecInventorySlotInfo )
    ;
}

SERIALIZE_DEFINE_PUT( KEGS_USE_ITEM_IN_INVENTORY_ACK, obj, ks )
{
    return ks.Put( obj. m_iOK )
        && ks.Put( obj. m_vecKInventorySlotInfo )
        && ks.Put( obj. m_iUsedItemID )
        && ks.Put( obj. m_iWarpPointMapID )
        && ks.Put( obj. m_iED )
        && ks.Put( obj. m_iTempCode )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_USE_ITEM_IN_INVENTORY_ACK, obj, ks )
{
    return ks.Get( obj. m_iOK )
        && ks.Get( obj. m_vecKInventorySlotInfo )
        && ks.Get( obj. m_iUsedItemID )
        && ks.Get( obj. m_iWarpPointMapID )
        && ks.Get( obj. m_iED )
        && ks.Get( obj. m_iTempCode )
    ;
}

SERIALIZE_DEFINE_PUT( KEGS_USE_QUICK_SLOT_ACK, obj, ks )
{
    return ks.Put( obj. m_iOK )
        && ks.Put( obj. m_InventorySlotInfo )
        && ks.Put( obj. m_iItemID )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_USE_QUICK_SLOT_ACK, obj, ks )
{
    return ks.Get( obj. m_iOK )
        && ks.Get( obj. m_InventorySlotInfo )
        && ks.Get( obj. m_iItemID )
    ;
}


SERIALIZE_DEFINE_PUT( KEGS_CHECK_NICK_NAME_REQ, obj, ks )
{
    return ks.Put( obj. m_wstrNickName )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_CHECK_NICK_NAME_REQ, obj, ks )
{
    return ks.Get( obj. m_wstrNickName )
    ;
}
SERIALIZE_DEFINE_PUT( KItemQuantityUpdate, obj, ks )
{
    return ks.Put( obj. m_mapQuantityChange )
        && ks.Put( obj. m_vecDeleted )
    ;
}
SERIALIZE_DEFINE_GET( KItemQuantityUpdate, obj, ks )
{
    return ks.Get( obj. m_mapQuantityChange )
        && ks.Get( obj. m_vecDeleted )
    ;
}

SERIALIZE_DEFINE_PUT( KQuestAck, obj, ks )
{
    return ks.Put( obj. m_iOK )
        && ks.Put( obj. m_iQuestID )
        && ks.Put( obj. m_mapInsertedItem )
        && ks.Put( obj. m_kItemQuantityUpdate )
        && ks.Put( obj. m_vecUpdatedInventorySlot )
        && ks.Put( obj. m_mapItemInfo )
    ;
}
SERIALIZE_DEFINE_GET( KQuestAck, obj, ks )
{
    return ks.Get( obj. m_iOK )
        && ks.Get( obj. m_iQuestID )
        && ks.Get( obj. m_mapInsertedItem )
        && ks.Get( obj. m_kItemQuantityUpdate )
        && ks.Get( obj. m_vecUpdatedInventorySlot )
        && ks.Get( obj. m_mapItemInfo )
    ;
}

SERIALIZE_DEFINE_PUT( KEGS_UPDATE_UNIT_INFO_NOT, obj, ks )
{
    return ks.Put( obj. m_kUnitInfo )
        && ks.Put( obj. m_vecKInventorySlotInfo )
        && ks.Put( obj. m_mapItemObtained )
        && ks.Put( obj. m_bGameEnd )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_UPDATE_UNIT_INFO_NOT, obj, ks )
{
    return ks.Get( obj. m_kUnitInfo )
        && ks.Get( obj. m_vecKInventorySlotInfo )
        && ks.Get( obj. m_mapItemObtained )
        && ks.Get( obj. m_bGameEnd )
    ;
}

SERIALIZE_DEFINE_PUT( KEGS_QUEST_COMPLETE_ACK, obj, ks )
{
    return ks.Put( obj. m_iOK )
        && ks.Put( obj. m_kCompleteQuestInfo )
        && ks.Put( obj. m_kUpdateUnitInfo )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_QUEST_COMPLETE_ACK, obj, ks )
{
    return ks.Get( obj. m_iOK )
        && ks.Get( obj. m_kCompleteQuestInfo )
        && ks.Get( obj. m_kUpdateUnitInfo )
    ;
}

SERIALIZE_DEFINE_PUT( KGetSkillInfo, obj, ks )
{
    return ks.Put( obj. m_iSkillID )
        && ks.Put( obj. m_iBeforeSkillLevel )
        && ks.Put( obj. m_iSkillLevel )
        && ks.Put( obj. m_iSpendSkillCSPoint )
    ;
}
SERIALIZE_DEFINE_GET( KGetSkillInfo, obj, ks )
{
    return ks.Get( obj. m_iSkillID )
        && ks.Get( obj. m_iBeforeSkillLevel )
        && ks.Get( obj. m_iSkillLevel )
        && ks.Get( obj. m_iSpendSkillCSPoint )
    ;
}

SERIALIZE_DEFINE_PUT( KEGS_GET_SKILL_ACK, obj, ks )
{
    return ks.Put( obj. m_iOK )
        && ks.Put( obj. m_iActiveSkillPageNumber )
        && ks.Put( obj. m_mapSkillList )
        && ks.Put( obj. m_iRemainSP )
        && ks.Put( obj. m_iRemainCSP )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_GET_SKILL_ACK, obj, ks )
{
    return ks.Get( obj. m_iOK )
        && ks.Get( obj. m_iActiveSkillPageNumber )
        && ks.Get( obj. m_mapSkillList )
        && ks.Get( obj. m_iRemainSP )
        && ks.Get( obj. m_iRemainCSP )
    ;
}

SERIALIZE_DEFINE_PUT( KEGS_INIT_SKILL_TREE_ACK, obj, ks )
{
    return ks.Put( obj. m_iOK )
        && ks.Put( obj. m_iActiveSkillPageNumber )
        && ks.Put( obj. m_iSPoint )
        && ks.Put( obj. m_iCSPoint )
        && ks.Put( obj. m_vecInventorySlotInfo )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_INIT_SKILL_TREE_ACK, obj, ks )
{
    return ks.Get( obj. m_iOK )
        && ks.Get( obj. m_iActiveSkillPageNumber )
        && ks.Get( obj. m_iSPoint )
        && ks.Get( obj. m_iCSPoint )
        && ks.Get( obj. m_vecInventorySlotInfo )
    ;
}

SERIALIZE_DEFINE_PUT( KEGS_CHANGE_SKILL_SLOT_ACK, obj, ks )
{
    return ks.Put( obj. m_iOK )
        && ks.Put( obj. m_iSlotID )
        && ks.Put( obj. m_iSkillID )
        && ks.Put( obj. m_iSlotID2 )
        && ks.Put( obj. m_iSkillID2 )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_CHANGE_SKILL_SLOT_ACK, obj, ks )
{
    return ks.Get( obj. m_iOK )
        && ks.Get( obj. m_iSlotID )
        && ks.Get( obj. m_iSkillID )
        && ks.Get( obj. m_iSlotID2 )
        && ks.Get( obj. m_iSkillID2 )
    ;
}

SERIALIZE_DEFINE_PUT( KConnectionUnitInfo, obj, ks )
{
    return ks.Put( obj. m_iUnitUID )
        && ks.Put( obj. m_nKNMSN )
        && ks.Put( obj. m_cUnitClass )
        && ks.Put( obj. m_ucLevel )
        && ks.Put( obj. m_wstrCharName )
        && ks.Put( obj. m_cRank )
        && ks.Put( obj. m_iRPoint )
        && ks.Put( obj. m_uiPVPRanking )
        && ks.Put( obj. m_iWin )
        && ks.Put( obj. m_iLose )
        && ks.Put( obj. m_uiKillNum )
        && ks.Put( obj. m_iChannelID )
        && ks.Put( obj. m_cState )
        && ks.Put( obj. m_iStateCode )
        && ks.Put( obj. m_iPartyUID )
        && ks.Put( obj. m_iRoomUID )
        && ks.Put( obj. m_bPublic )
        && ks.Put( obj. m_bCanIntrude )
        && ks.Put( obj. m_iDungeonID )
        && ks.Put( obj. m_iRoomListID )
        && ks.Put( obj. m_wstrGuildName )
    ;
}
SERIALIZE_DEFINE_GET( KConnectionUnitInfo, obj, ks )
{
    return ks.Get( obj. m_iUnitUID )
        && ks.Get( obj. m_nKNMSN )
        && ks.Get( obj. m_cUnitClass )
        && ks.Get( obj. m_ucLevel )
        && ks.Get( obj. m_wstrCharName )
        && ks.Get( obj. m_cRank )
        && ks.Get( obj. m_iRPoint )
        && ks.Get( obj. m_uiPVPRanking )
        && ks.Get( obj. m_iWin )
        && ks.Get( obj. m_iLose )
        && ks.Get( obj. m_uiKillNum )
        && ks.Get( obj. m_iChannelID )
        && ks.Get( obj. m_cState )
        && ks.Get( obj. m_iStateCode )
        && ks.Get( obj. m_iPartyUID )
        && ks.Get( obj. m_iRoomUID )
        && ks.Get( obj. m_bPublic )
        && ks.Get( obj. m_bCanIntrude )
        && ks.Get( obj. m_iDungeonID )
        && ks.Get( obj. m_iRoomListID )
        && ks.Get( obj. m_wstrGuildName )
    ;
}

SERIALIZE_DEFINE_PUT( KEGS_SEARCH_UNIT_ACK, obj, ks )
{
    return ks.Put( obj. m_iOK )
        && ks.Put( obj. m_kCUnitInfo )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_SEARCH_UNIT_ACK, obj, ks )
{
    return ks.Get( obj. m_iOK )
        && ks.Get( obj. m_kCUnitInfo )
    ;
}

SERIALIZE_DEFINE_PUT( KEGS_CHANGE_NICK_NAME_ACK, obj, ks )
{
    return ks.Put( obj. m_iOK )
        && ks.Put( obj. m_iUnitUID )
        && ks.Put( obj. m_wstrNickName )
        && ks.Put( obj. m_bCheckOnly )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_CHANGE_NICK_NAME_ACK, obj, ks )
{
    return ks.Get( obj. m_iOK )
        && ks.Get( obj. m_iUnitUID )
        && ks.Get( obj. m_wstrNickName )
        && ks.Get( obj. m_bCheckOnly )
    ;
}

SERIALIZE_DEFINE_PUT( KEGS_DELETE_UNIT_ACK, obj, ks )
{
    return ks.Put( obj. m_iOK )
        && ks.Put( obj. m_iUnitUID )
        && ks.Put( obj. m_uiKNMSerialNum )
        && ks.Put( obj. m_iGuildUID )
        && ks.Put( obj. m_wstrNickName )
        && ks.Put( obj. m_ucLevel )
        && ks.Put( obj. m_cUnitClass )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_DELETE_UNIT_ACK, obj, ks )
{
    return ks.Get( obj. m_iOK )
        && ks.Get( obj. m_iUnitUID )
        && ks.Get( obj. m_uiKNMSerialNum )
        && ks.Get( obj. m_iGuildUID )
        && ks.Get( obj. m_wstrNickName )
        && ks.Get( obj. m_ucLevel )
        && ks.Get( obj. m_cUnitClass )
    ;
}

SERIALIZE_DEFINE_PUT( KEGS_CHARACTER_LIST_ACK, obj, ks )
{
    return ks.Put( obj. m_iOK )
        && ks.Put( obj. m_mapServerGroupUnitSlot )
        && ks.Put( obj. m_mapServerGroupUnitInfo )
        && ks.Put( obj. m_strUserID )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_CHARACTER_LIST_ACK, obj, ks )
{
    return ks.Get( obj. m_iOK )
        && ks.Get( obj. m_mapServerGroupUnitSlot )
        && ks.Get( obj. m_mapServerGroupUnitInfo )
        && ks.Get( obj. m_strUserID )
    ;
}

SERIALIZE_DEFINE_PUT( KEGS_CHANGE_NICK_NAME_REQ, obj, ks )
{
    return ks.Put( obj. m_iUnitUID )
        && ks.Put( obj. m_wstrNickName )
        && ks.Put( obj. m_bCheckOnly )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_CHANGE_NICK_NAME_REQ, obj, ks )
{
    return ks.Get( obj. m_iUnitUID )
        && ks.Get( obj. m_wstrNickName )
        && ks.Get( obj. m_bCheckOnly )
    ;
}

SERIALIZE_DEFINE_PUT( KEGS_DELETE_UNIT_REQ, obj, ks )
{
    return ks.Put( obj. m_iUnitUID )
        && ks.Put( obj. m_iUserUID )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_DELETE_UNIT_REQ, obj, ks )
{
    return ks.Get( obj. m_iUnitUID )
        && ks.Get( obj. m_iUserUID )
    ;
}

SERIALIZE_DEFINE_PUT( KEGS_ENTRY_POINT_DELETE_UNIT_REQ, obj, ks )
{
    return ks.Put( obj. m_iUnitUID )
        && ks.Put( obj. m_iUserUID )
        && ks.Put( obj. m_iServerGroup )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_ENTRY_POINT_DELETE_UNIT_REQ, obj, ks )
{
    return ks.Get( obj. m_iUnitUID )
        && ks.Get( obj. m_iUserUID )
        && ks.Get( obj. m_iServerGroup )
    ;
}

SERIALIZE_DEFINE_PUT( KEGS_ENTRY_POINT_CHANGE_NICK_NAME_REQ, obj, ks )
{
    return ks.Put( obj. m_iServerGroup )
        && ks.Put( obj. m_iUnitUID )
        && ks.Put( obj. m_wstrNickName )
        && ks.Put( obj. m_bCheckOnly )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_ENTRY_POINT_CHANGE_NICK_NAME_REQ, obj, ks )
{
    return ks.Get( obj. m_iServerGroup )
        && ks.Get( obj. m_iUnitUID )
        && ks.Get( obj. m_wstrNickName )
        && ks.Get( obj. m_bCheckOnly )
    ;
}


SERIALIZE_DEFINE_PUT( KEGS_CHAT_REQ, obj, ks )
{
    return ks.Put( obj. m_cChatPacketType )
        && ks.Put( obj. m_cRoomChatType )
        && ks.Put( obj. m_ToUnitUID )
        && ks.Put( obj. m_wstrRecieverUnitNickName )
        && ks.Put( obj. m_wstrMsg )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_CHAT_REQ, obj, ks )
{
    return ks.Get( obj. m_cChatPacketType )
        && ks.Get( obj. m_cRoomChatType )
        && ks.Get( obj. m_ToUnitUID )
        && ks.Get( obj. m_wstrRecieverUnitNickName )
        && ks.Get( obj. m_wstrMsg )
    ;
}
SERIALIZE_DEFINE_PUT( KEGS_CHAT_NOT, obj, ks )
{
    return ks.Put( obj. m_cChatPacketType )
        && ks.Put( obj. m_SenderUnitUID )
        && ks.Put( obj. m_wstrSenderUnitNickName )
        && ks.Put( obj. m_wstrRecieverUnitNickName )
        && ks.Put( obj. m_RecieverUnitUID )
        && ks.Put( obj. m_cRoomChatType )
        && ks.Put( obj. m_wstrMsg )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_CHAT_NOT, obj, ks )
{
    return ks.Get( obj. m_cChatPacketType )
        && ks.Get( obj. m_SenderUnitUID )
        && ks.Get( obj. m_wstrSenderUnitNickName )
        && ks.Get( obj. m_wstrRecieverUnitNickName )
        && ks.Get( obj. m_RecieverUnitUID )
        && ks.Get( obj. m_cRoomChatType )
        && ks.Get( obj. m_wstrMsg )
    ;
}
SERIALIZE_DEFINE_PUT( KEGS_RESURRECT_TO_CONTINUE_DUNGEON_ACK, obj, ks )
{
    return ks.Put( obj. m_iOK )
        && ks.Put( obj. m_iDungeonID )
        && ks.Put( obj. m_iNumResurrectionStone )
        && ks.Put( obj. m_iNumAutoPaymentResStone )
        && ks.Put( obj. m_bUseCash )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_RESURRECT_TO_CONTINUE_DUNGEON_ACK, obj, ks )
{
    return ks.Get( obj. m_iOK )
        && ks.Get( obj. m_iDungeonID )
        && ks.Get( obj. m_iNumResurrectionStone )
        && ks.Get( obj. m_iNumAutoPaymentResStone )
        && ks.Get( obj. m_bUseCash )
    ;
}

SERIALIZE_DEFINE_PUT( KEGS_STOP_DUNGEON_CONTINUE_TIME_ACK, obj, ks )
{
    return ks.Put( obj. m_iOK )
        && ks.Put( obj. m_bIsStop )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_STOP_DUNGEON_CONTINUE_TIME_ACK, obj, ks )
{
    return ks.Get( obj. m_iOK )
        && ks.Get( obj. m_bIsStop )
    ;
}

SERIALIZE_DEFINE_PUT( KEGS_DUNGEON_SECRET_STAGE_ENTER_CHECK_ACK, obj, ks )
{
    return ks.Put( obj. m_iOK )
        && ks.Put( obj. m_bCanEnterSecretStage )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_DUNGEON_SECRET_STAGE_ENTER_CHECK_ACK, obj, ks )
{
    return ks.Get( obj. m_iOK )
        && ks.Get( obj. m_bCanEnterSecretStage )
    ;
}

SERIALIZE_DEFINE_PUT( KEGS_USE_DEFENCE_DUNGEON_QUICK_SLOT_ACK, obj, ks )
{
    return ks.Put( obj. m_iOK )
        && ks.Put( obj. m_InventorySlotInfo )
        && ks.Put( obj. m_iItemID )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_USE_DEFENCE_DUNGEON_QUICK_SLOT_ACK, obj, ks )
{
    return ks.Get( obj. m_iOK )
        && ks.Get( obj. m_InventorySlotInfo )
        && ks.Get( obj. m_iItemID )
    ;
}

SERIALIZE_DEFINE_PUT( KEGS_USE_FINALITY_SKILL_ACK, obj, ks )
{
    return ks.Put( obj. m_iOK )
        && ks.Put( obj. m_vecKInventorySlotInfo )
        && ks.Put( obj. m_bNoConsume )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_USE_FINALITY_SKILL_ACK, obj, ks )
{
    return ks.Get( obj. m_iOK )
        && ks.Get( obj. m_vecKInventorySlotInfo )
        && ks.Get( obj. m_bNoConsume )
    ;
}

SERIALIZE_DEFINE_PUT( KEGS_CHECK_EXIST_MONSTER_UID_ACK, obj, ks )
{
    return ks.Put( obj. m_iOK )
        && ks.Put( obj. m_vecNotExistNpcUID )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_CHECK_EXIST_MONSTER_UID_ACK, obj, ks )
{
    return ks.Get( obj. m_iOK )
        && ks.Get( obj. m_vecNotExistNpcUID )
    ;
}

SERIALIZE_DEFINE_PUT( KEGS_INTRUDE_START_ACK, obj, ks )
{
    return ks.Put( obj. m_iOK )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_INTRUDE_START_ACK, obj, ks )
{
    return ks.Get( obj. m_iOK )
    ;
}

SERIALIZE_DEFINE_PUT( KEGS_QUICK_JOIN_ACK, obj, ks )
{
    return ks.Put( obj. m_iOK )
        && ks.Put( obj. m_RoomInfo )
        && ks.Put( obj. m_vecSlot )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_QUICK_JOIN_ACK, obj, ks )
{
    return ks.Get( obj. m_iOK )
        && ks.Get( obj. m_RoomInfo )
        && ks.Get( obj. m_vecSlot )
    ;
}

SERIALIZE_DEFINE_PUT( KEGS_BUY_ED_ITEM_ACK, obj, ks )
{
    return ks.Put( obj. m_iOK )
        && ks.Put( obj. m_iED )
        && ks.Put( obj. m_iAPoint )
        && ks.Put( obj. m_vecInventorySlotInfo )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_BUY_ED_ITEM_ACK, obj, ks )
{
    return ks.Get( obj. m_iOK )
        && ks.Get( obj. m_iED )
        && ks.Get( obj. m_iAPoint )
        && ks.Get( obj. m_vecInventorySlotInfo )
    ;
}

SERIALIZE_DEFINE_PUT( KEGS_SELL_ED_ITEM_ACK, obj, ks )
{
    return ks.Put( obj. m_iOK )
        && ks.Put( obj. m_iED )
        && ks.Put( obj. m_kInventorySlotInfo )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_SELL_ED_ITEM_ACK, obj, ks )
{
    return ks.Get( obj. m_iOK )
        && ks.Get( obj. m_iED )
        && ks.Get( obj. m_kInventorySlotInfo )
    ;
}

SERIALIZE_DEFINE_PUT( KGlobalCashInfo, obj, ks )
{
    return ks.Put( obj. m_ulCash[0] )
        && ks.Put( obj. m_ulCash[1] )
        && ks.Put( obj. m_ulCash[2] )
        && ks.Put( obj. m_ulCash[3] )
    ;
}
SERIALIZE_DEFINE_GET( KGlobalCashInfo, obj, ks )
{
    return ks.Get( obj. m_ulCash[0] )
        && ks.Get( obj. m_ulCash[1] )
        && ks.Get( obj. m_ulCash[2] )
        && ks.Get( obj. m_ulCash[3] )
    ;
}

SERIALIZE_DEFINE_PUT( KEGS_CHECK_BALANCE_ACK, obj, ks )
{
    return ks.Put( obj. m_iOK )
        && ks.Put( obj. m_ulBalance )
        && ks.Put( obj. m_bOnlyType )
        && ks.Put( obj. m_iCashType )
        && ks.Put( obj. m_GlobalCashInfo )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_CHECK_BALANCE_ACK, obj, ks )
{
    return ks.Get( obj. m_iOK )
        && ks.Get( obj. m_ulBalance )
        && ks.Get( obj. m_bOnlyType )
        && ks.Get( obj. m_iCashType )
        && ks.Get( obj. m_GlobalCashInfo )
    ;
}

SERIALIZE_DEFINE_PUT( KEGS_CHECK_SUM_ACK, obj, ks )
{
    return ks.Put( obj. m_iOK )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_CHECK_SUM_ACK, obj, ks )
{
    return ks.Get( obj. m_iOK )
    ;
}

SERIALIZE_DEFINE_PUT( KEGS_OPEN_RANDOM_ITEM_ACK, obj, ks )
{
    return ks.Put( obj. m_iOK )
        && ks.Put( obj. m_iRessurectionCount )
        && ks.Put( obj. m_iRestoreSpirit )
        && ks.Put( obj. m_mapInsertedItem )
        && ks.Put( obj. m_vecKInventorySlotInfo )
        && ks.Put( obj. m_iED )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_OPEN_RANDOM_ITEM_ACK, obj, ks )
{
    return ks.Get( obj. m_iOK )
        && ks.Get( obj. m_iRessurectionCount )
        && ks.Get( obj. m_iRestoreSpirit )
        && ks.Get( obj. m_mapInsertedItem )
        && ks.Get( obj. m_vecKInventorySlotInfo )
        && ks.Get( obj. m_iED )
    ;
}

SERIALIZE_DEFINE_PUT( KEGS_REPAIR_ITEM_ACK, obj, ks )
{
    return ks.Put( obj. m_iOK )
        && ks.Put( obj. m_iED )
        && ks.Put( obj. m_iAPoint )
        && ks.Put( obj. m_vecInventorySlotInfo )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_REPAIR_ITEM_ACK, obj, ks )
{
    return ks.Get( obj. m_iOK )
        && ks.Get( obj. m_iED )
        && ks.Get( obj. m_iAPoint )
        && ks.Get( obj. m_vecInventorySlotInfo )
    ;
}

SERIALIZE_DEFINE_PUT( KEGS_DELETE_ITEM_ACK, obj, ks )
{
    return ks.Put( obj. m_iOK )
        && ks.Put( obj. m_kInventoryItemInfo )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_DELETE_ITEM_ACK, obj, ks )
{
    return ks.Get( obj. m_iOK )
        && ks.Get( obj. m_kInventoryItemInfo )
    ;
}

SERIALIZE_DEFINE_PUT( KEGS_GET_TEMP_ITEM_ACK, obj, ks )
{
    return ks.Put( obj. m_iOK )
        && ks.Put( obj. m_iItemID )
        && ks.Put( obj. m_iTempItemUID )
        && ks.Put( obj. m_vecInventorySlotInfo )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_GET_TEMP_ITEM_ACK, obj, ks )
{
    return ks.Get( obj. m_iOK )
        && ks.Get( obj. m_iItemID )
        && ks.Get( obj. m_iTempItemUID )
        && ks.Get( obj. m_vecInventorySlotInfo )
    ;
}

SERIALIZE_DEFINE_PUT( KEGS_DELETE_TEMP_ITEM_ACK, obj, ks )
{
    return ks.Put( obj. m_iOK )
        && ks.Put( obj. m_iTempItemUID )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_DELETE_TEMP_ITEM_ACK, obj, ks )
{
    return ks.Get( obj. m_iOK )
        && ks.Get( obj. m_iTempItemUID )
    ;
}

SERIALIZE_DEFINE_PUT( KEGS_2013_EVENT_MISSION_COMPLETE_ACK, obj, ks )
{
    return ks.Put( obj. m_iOK )
        && ks.Put( obj. m_iRewardedLevel )
        && ks.Put( obj. m_vecInventorySlotInfo )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_2013_EVENT_MISSION_COMPLETE_ACK, obj, ks )
{
    return ks.Get( obj. m_iOK )
        && ks.Get( obj. m_iRewardedLevel )
        && ks.Get( obj. m_vecInventorySlotInfo )
    ;
}

