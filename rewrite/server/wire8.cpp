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
        && ks.Put( obj. m_ItemID )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_USE_QUICK_SLOT_ACK, obj, ks )
{
    return ks.Get( obj. m_iOK )
        && ks.Get( obj. m_InventorySlotInfo )
        && ks.Get( obj. m_ItemID )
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
SERIALIZE_DEFINE_PUT( KDeletedItemInfo, obj, ks )
{
    return ks.Put( obj. m_iItemUID )
        && ks.Put( obj. m_ucDeleteReason )
    ;
}
SERIALIZE_DEFINE_GET( KDeletedItemInfo, obj, ks )
{
    return ks.Get( obj. m_iItemUID )
        && ks.Get( obj. m_ucDeleteReason )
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

// ClientPacket.cpp:7896 -- [unitUID][level][baseStat][gameStat]
// (SERV_ELESIS_UPDATE_EVENT off -> no m_iNoteViewCount tail).
SERIALIZE_DEFINE_PUT( KEGS_CHAR_LEVEL_UP_NOT, obj, ks )
{
    return ks.Put( obj. m_iUnitUID )
        && ks.Put( obj. m_ucLevel )
        && ks.Put( obj. m_kBaseStat )
        && ks.Put( obj. m_kGameStat )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_CHAR_LEVEL_UP_NOT, obj, ks )
{
    return ks.Get( obj. m_iUnitUID )
        && ks.Get( obj. m_ucLevel )
        && ks.Get( obj. m_kBaseStat )
        && ks.Get( obj. m_kGameStat )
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

SERIALIZE_DEFINE_PUT( KEGS_GET_SKILL_REQ, obj, ks )
{
    return ks.Put( obj. m_vecNowLearnSkill )
        && ks.Put( obj. m_iActiveSkillPageNumber )
        && ks.Put( obj. m_mapSkillList )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_GET_SKILL_REQ, obj, ks )
{
    return ks.Get( obj. m_vecNowLearnSkill )
        && ks.Get( obj. m_iActiveSkillPageNumber )
        && ks.Get( obj. m_mapSkillList )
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
SERIALIZE_DEFINE_PUT( KEGS_RESURRECT_TO_CONTINUE_DUNGEON_REQ, obj, ks )
{
    return ks.Put( obj. m_bUseCash ) &&
           ks.Put( obj. m_iUsedByUnitUID ) &&
           ks.Put( obj. m_iUnitUID );
}
SERIALIZE_DEFINE_GET( KEGS_RESURRECT_TO_CONTINUE_DUNGEON_REQ, obj, ks )
{
    return ks.Get( obj. m_bUseCash ) &&
           ks.Get( obj. m_iUsedByUnitUID ) &&
           ks.Get( obj. m_iUnitUID );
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
        && ks.Put( obj. m_ItemID )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_USE_DEFENCE_DUNGEON_QUICK_SLOT_ACK, obj, ks )
{
    return ks.Get( obj. m_iOK )
        && ks.Get( obj. m_InventorySlotInfo )
        && ks.Get( obj. m_ItemID )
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

SERIALIZE_DEFINE_PUT( KEGS_BUY_ED_ITEM_REQ, obj, ks )
{
    return ks.Put( obj. m_bDebug )
        && ks.Put( obj. m_sPeriod )
        && ks.Put( obj. m_mapItem )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_BUY_ED_ITEM_REQ, obj, ks )
{
    return ks.Get( obj. m_bDebug )
        && ks.Get( obj. m_sPeriod )
        && ks.Get( obj. m_mapItem )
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

// Phase 13 REQs (field order == ClientPacket.h).
// EGS_REPAIR_ITEM_REQ: the exe serializer carries ONLY m_vecItemUID --
// the trailing m_iItemUID field (ClientPacket.h:3692) never reaches the
// wire (x2.exe.c:596239 PutInto / 596245 GetFrom, both single-field);
// the handler ignores it either way.
SERIALIZE_DEFINE_PUT( KEGS_REPAIR_ITEM_REQ, obj, ks )
{
    return ks.Put( obj. m_vecItemUID )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_REPAIR_ITEM_REQ, obj, ks )
{
    return ks.Get( obj. m_vecItemUID )
    ;
}
SERIALIZE_DEFINE_PUT( KEGS_DELETE_ITEM_REQ, obj, ks )
{
    return ks.Put( obj. m_iItemUID )
        && ks.Put( obj. m_iQuantity )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_DELETE_ITEM_REQ, obj, ks )
{
    return ks.Get( obj. m_iItemUID )
        && ks.Get( obj. m_iQuantity )
    ;
}

// Phase 14 REQ bodies (field order == exe PutInto / ClientPacket.h).
SERIALIZE_DEFINE_PUT( KEGS_IDENTIFY_ITEM_REQ, obj, ks )
{
    return ks.Put( obj. m_iItemUID )
        && ks.Put( obj. m_iQuantity )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_IDENTIFY_ITEM_REQ, obj, ks )
{
    return ks.Get( obj. m_iItemUID )
        && ks.Get( obj. m_iQuantity )
    ;
}

SERIALIZE_DEFINE_PUT( KEGS_SEAL_ITEM_REQ, obj, ks )
{
    return ks.Put( obj. m_iDestItemUID )
        && ks.Put( obj. m_iSealItemUID )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_SEAL_ITEM_REQ, obj, ks )
{
    return ks.Get( obj. m_iDestItemUID )
        && ks.Get( obj. m_iSealItemUID )
    ;
}

SERIALIZE_DEFINE_PUT( KEGS_UNSEAL_ITEM_REQ, obj, ks )
{
    return ks.Put( obj. m_iDestItemUID )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_UNSEAL_ITEM_REQ, obj, ks )
{
    return ks.Get( obj. m_iDestItemUID )
    ;
}

SERIALIZE_DEFINE_PUT( KEGS_ITEM_EVALUATE_REQ, obj, ks )
{
    return ks.Put( obj. m_iItemUID )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_ITEM_EVALUATE_REQ, obj, ks )
{
    return ks.Get( obj. m_iItemUID )
    ;
}

SERIALIZE_DEFINE_PUT( KEGS_RESTORE_ITEM_REQ, obj, ks )
{
    return ks.Put( obj. m_iItemUID )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_RESTORE_ITEM_REQ, obj, ks )
{
    return ks.Get( obj. m_iItemUID )
    ;
}

SERIALIZE_DEFINE_PUT( KEGS_RESTORE_ITEM_EVALUATE_REQ, obj, ks )
{
    return ks.Put( obj. m_iSupportItemUID )
        && ks.Put( obj. m_iTargetItemUID )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_RESTORE_ITEM_EVALUATE_REQ, obj, ks )
{
    return ks.Get( obj. m_iSupportItemUID )
        && ks.Get( obj. m_iTargetItemUID )
    ;
}

SERIALIZE_DEFINE_PUT( KEGS_SOCKET_EXPAND_ITEM_REQ, obj, ks )
{
    return ks.Put( obj. m_iMaterialItemUID )
        && ks.Put( obj. m_iTargetItemUID )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_SOCKET_EXPAND_ITEM_REQ, obj, ks )
{
    return ks.Get( obj. m_iMaterialItemUID )
        && ks.Get( obj. m_iTargetItemUID )
    ;
}

SERIALIZE_DEFINE_PUT( KEGS_USE_QUICK_SLOT_REQ, obj, ks )
{
    return ks.Put( obj. m_sSlotID )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_USE_QUICK_SLOT_REQ, obj, ks )
{
    return ks.Get( obj. m_sSlotID )
    ;
}

SERIALIZE_DEFINE_PUT( KEGS_USE_ITEM_IN_INVENTORY_REQ, obj, ks )
{
    return ks.Put( obj. m_iItemUID )
        && ks.Put( obj. m_iTempCode )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_USE_ITEM_IN_INVENTORY_REQ, obj, ks )
{
    return ks.Get( obj. m_iItemUID )
        && ks.Get( obj. m_iTempCode )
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

SERIALIZE_DEFINE_PUT( KEGS_UPDATE_COMMUNITY_OPTION_ACK, obj, ks )
{
    return ks.Put( obj. m_iOK )
        && ks.Put( obj. m_kDenyOptions )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_UPDATE_COMMUNITY_OPTION_ACK, obj, ks )
{
    return ks.Get( obj. m_iOK )
        && ks.Get( obj. m_kDenyOptions )
    ;
}

SERIALIZE_DEFINE_PUT( KCommunityUserInfo, obj, ks )
{
    return ks.Put( obj. m_iUnitUID )
        && ks.Put( obj. m_wstrNickName )
        && ks.Put( obj. m_cUnitClass )
        && ks.Put( obj. m_ucLevel )
        && ks.Put( obj. m_cState )
        && ks.Put( obj. m_iStateCode )
        && ks.Put( obj. m_iRoomUID )
        && ks.Put( obj. m_iED )
    ;
}
SERIALIZE_DEFINE_GET( KCommunityUserInfo, obj, ks )
{
    return ks.Get( obj. m_iUnitUID )
        && ks.Get( obj. m_wstrNickName )
        && ks.Get( obj. m_cUnitClass )
        && ks.Get( obj. m_ucLevel )
        && ks.Get( obj. m_cState )
        && ks.Get( obj. m_iStateCode )
        && ks.Get( obj. m_iRoomUID )
        && ks.Get( obj. m_iED )
    ;
}

SERIALIZE_DEFINE_PUT( KEGS_COMMUNITY_USER_LIST_ACK, obj, ks )
{
    return ks.Put( obj. m_iOK )
        && ks.Put( obj. m_uiTotalPage )
        && ks.Put( obj. m_uiViewPage )
        && ks.Put( obj. m_vecUserList )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_COMMUNITY_USER_LIST_ACK, obj, ks )
{
    return ks.Get( obj. m_iOK )
        && ks.Get( obj. m_uiTotalPage )
        && ks.Get( obj. m_uiViewPage )
        && ks.Get( obj. m_vecUserList )
    ;
}

SERIALIZE_DEFINE_PUT( KEGS_TUTORIAL_STUDENT_LIST_ACK, obj, ks )
{
    return ks.Put( obj. m_iOK )
        && ks.Put( obj. m_iTotalPage )
        && ks.Put( obj. m_iViewPage )
        && ks.Put( obj. m_vecTutorialStudentList )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_TUTORIAL_STUDENT_LIST_ACK, obj, ks )
{
    return ks.Get( obj. m_iOK )
        && ks.Get( obj. m_iTotalPage )
        && ks.Get( obj. m_iViewPage )
        && ks.Get( obj. m_vecTutorialStudentList )
    ;
}

SERIALIZE_DEFINE_PUT( KEGS_CHANGE_TEAM_ACK, obj, ks )
{
    return ks.Put( obj. m_iOK )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_CHANGE_TEAM_ACK, obj, ks )
{
    return ks.Get( obj. m_iOK )
    ;
}

SERIALIZE_DEFINE_PUT( KEGS_PVP_REMATCH_ACK, obj, ks )
{
    return ks.Put( obj. m_iOK )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_PVP_REMATCH_ACK, obj, ks )
{
    return ks.Get( obj. m_iOK )
    ;
}

SERIALIZE_DEFINE_PUT( KEGS_CHANGE_SLOT_OPEN_ACK, obj, ks )
{
    return ks.Put( obj. m_iOK )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_CHANGE_SLOT_OPEN_ACK, obj, ks )
{
    return ks.Get( obj. m_iOK )
    ;
}

SERIALIZE_DEFINE_PUT( KEGS_CHANGE_PVP_ROOM_NAME_ACK, obj, ks )
{
    return ks.Put( obj. m_wstrRoomName )
        && ks.Put( obj. m_iOK )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_CHANGE_PVP_ROOM_NAME_ACK, obj, ks )
{
    return ks.Get( obj. m_wstrRoomName )
        && ks.Get( obj. m_iOK )
    ;
}

SERIALIZE_DEFINE_PUT( KEGS_CHANGE_PVP_ROOM_PUBLIC_ACK, obj, ks )
{
    return ks.Put( obj. m_bPublic )
        && ks.Put( obj. m_iOK )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_CHANGE_PVP_ROOM_PUBLIC_ACK, obj, ks )
{
    return ks.Get( obj. m_bPublic )
        && ks.Get( obj. m_iOK )
    ;
}

SERIALIZE_DEFINE_PUT( KEGS_USE_MEGAPHONE_ACK, obj, ks )
{
    return ks.Put( obj. m_iOK )
        && ks.Put( obj. m_vecInventorySlotInfo )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_USE_MEGAPHONE_ACK, obj, ks )
{
    return ks.Get( obj. m_iOK )
        && ks.Get( obj. m_vecInventorySlotInfo )
    ;
}

SERIALIZE_DEFINE_PUT( KEGS_REQUEST_FRIEND_ACK, obj, ks )
{
    return ks.Put( obj. m_iOK )
        && ks.Put( obj. m_iUnitUID )
        && ks.Put( obj. m_wstrNickName )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_REQUEST_FRIEND_ACK, obj, ks )
{
    return ks.Get( obj. m_iOK )
        && ks.Get( obj. m_iUnitUID )
        && ks.Get( obj. m_wstrNickName )
    ;
}

SERIALIZE_DEFINE_PUT( KEGS_ACCEPT_FRIEND_ACK, obj, ks )
{
    return ks.Put( obj. m_iOK )
        && ks.Put( obj. m_iUnitUID )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_ACCEPT_FRIEND_ACK, obj, ks )
{
    return ks.Get( obj. m_iOK )
        && ks.Get( obj. m_iUnitUID )
    ;
}

SERIALIZE_DEFINE_PUT( KEGS_DELETE_FRIEND_ACK, obj, ks )
{
    return ks.Put( obj. m_iOK )
        && ks.Put( obj. m_iUnitUID )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_DELETE_FRIEND_ACK, obj, ks )
{
    return ks.Get( obj. m_iOK )
        && ks.Get( obj. m_iUnitUID )
    ;
}

SERIALIZE_DEFINE_PUT( KEGS_DENY_FRIEND_ACK, obj, ks )
{
    return ks.Put( obj. m_iOK )
        && ks.Put( obj. m_iUnitUID )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_DENY_FRIEND_ACK, obj, ks )
{
    return ks.Get( obj. m_iOK )
        && ks.Get( obj. m_iUnitUID )
    ;
}

SERIALIZE_DEFINE_PUT( KEGS_RESET_SKILL_ACK, obj, ks )
{
    return ks.Put( obj. m_iOK )
        && ks.Put( obj. m_iActiveSkillPageNumber )
        && ks.Put( obj. m_iDelSkillID )
        && ks.Put( obj. m_iSPoint )
        && ks.Put( obj. m_iCSPoint )
        && ks.Put( obj. m_vecInventorySlotInfo )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_RESET_SKILL_ACK, obj, ks )
{
    return ks.Get( obj. m_iOK )
        && ks.Get( obj. m_iActiveSkillPageNumber )
        && ks.Get( obj. m_iDelSkillID )
        && ks.Get( obj. m_iSPoint )
        && ks.Get( obj. m_iCSPoint )
        && ks.Get( obj. m_vecInventorySlotInfo )
    ;
}

SERIALIZE_DEFINE_PUT( KEGS_EXPAND_SKILL_PAGE_ACK, obj, ks )
{
    return ks.Put( obj. m_iOK )
        && ks.Put( obj. m_iED )
        && ks.Put( obj. m_iTheNumberOfSkillPagesAvailable )
        && ks.Put( obj. m_iSPointAvailable )
        && ks.Put( obj. m_iCSPointAvailable )
        && ks.Put( obj. m_vecSkillListLearned )
        && ks.Put( obj. m_vecUnsealedSkillID )
        && ks.Put( obj. m_bPayWithED )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_EXPAND_SKILL_PAGE_ACK, obj, ks )
{
    return ks.Get( obj. m_iOK )
        && ks.Get( obj. m_iED )
        && ks.Get( obj. m_iTheNumberOfSkillPagesAvailable )
        && ks.Get( obj. m_iSPointAvailable )
        && ks.Get( obj. m_iCSPointAvailable )
        && ks.Get( obj. m_vecSkillListLearned )
        && ks.Get( obj. m_vecUnsealedSkillID )
        && ks.Get( obj. m_bPayWithED )
    ;
}

SERIALIZE_DEFINE_PUT( KEGS_DECIDE_TO_USE_THIS_SKILL_PAGE_ACK, obj, ks )
{
    return ks.Put( obj. m_iOK )
        && ks.Put( obj. m_iSkillPagesNumberDecidedToUse )
        && ks.Put( obj. m_iSPointAvailable )
        && ks.Put( obj. m_iCSPointAvailable )
        && ks.Put( obj. m_kUserSkillPageData )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_DECIDE_TO_USE_THIS_SKILL_PAGE_ACK, obj, ks )
{
    return ks.Get( obj. m_iOK )
        && ks.Get( obj. m_iSkillPagesNumberDecidedToUse )
        && ks.Get( obj. m_iSPointAvailable )
        && ks.Get( obj. m_iCSPointAvailable )
        && ks.Get( obj. m_kUserSkillPageData )
    ;
}

SERIALIZE_DEFINE_PUT( KEGS_GET_NEXT_SKILL_PAGE_ED_ACK, obj, ks )
{
    return ks.Put( obj. m_iOK )
        && ks.Put( obj. m_iED )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_GET_NEXT_SKILL_PAGE_ED_ACK, obj, ks )
{
    return ks.Get( obj. m_iOK )
        && ks.Get( obj. m_iED )
    ;
}

SERIALIZE_DEFINE_PUT( KEGS_REG_SKILL_NOTE_MEMO_ACK, obj, ks )
{
    return ks.Put( obj. m_iOK )
        && ks.Put( obj. m_cSkillNotePageNum )
        && ks.Put( obj. m_iMemoID )
        && ks.Put( obj. m_vecInventorySlotInfo )
        && ks.Put( obj. m_vecSkillNote )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_REG_SKILL_NOTE_MEMO_ACK, obj, ks )
{
    return ks.Get( obj. m_iOK )
        && ks.Get( obj. m_cSkillNotePageNum )
        && ks.Get( obj. m_iMemoID )
        && ks.Get( obj. m_vecInventorySlotInfo )
        && ks.Get( obj. m_vecSkillNote )
    ;
}

SERIALIZE_DEFINE_PUT( KEGS_ENCHANT_ITEM_ACK, obj, ks )
{
    return ks.Put( obj. m_iOK )
        && ks.Put( obj. m_iED )
        && ks.Put( obj. m_iEnchantResult )
        && ks.Put( obj. m_iEnchantedItemUID )
        && ks.Put( obj. m_iEnchantedItemID )
        && ks.Put( obj. m_vecInventorySlotInfo )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_ENCHANT_ITEM_ACK, obj, ks )
{
    return ks.Get( obj. m_iOK )
        && ks.Get( obj. m_iED )
        && ks.Get( obj. m_iEnchantResult )
        && ks.Get( obj. m_iEnchantedItemUID )
        && ks.Get( obj. m_iEnchantedItemID )
        && ks.Get( obj. m_vecInventorySlotInfo )
    ;
}

// Phase 13: EGS_ENCHANT_ITEM_REQ (ClientPacket.h:4331, TWHK flags).
SERIALIZE_DEFINE_PUT( KEGS_ENCHANT_ITEM_REQ, obj, ks )
{
    return ks.Put( obj. m_iItemUID )
        && ks.Put( obj. m_bIsRareEnchantStone )
        && ks.Put( obj. m_bIsNewEnchant )
        && ks.Put( obj. m_bIsSupportMaterial )
        && ks.Put( obj. m_bIsEnchantPlus )
        && ks.Put( obj. m_bIsDestroyGuard )
        && ks.Put( obj. m_bDebug )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_ENCHANT_ITEM_REQ, obj, ks )
{
    return ks.Get( obj. m_iItemUID )
        && ks.Get( obj. m_bIsRareEnchantStone )
        && ks.Get( obj. m_bIsNewEnchant )
        && ks.Get( obj. m_bIsSupportMaterial )
        && ks.Get( obj. m_bIsEnchantPlus )
        && ks.Get( obj. m_bIsDestroyGuard )
        && ks.Get( obj. m_bDebug )
    ;
}

SERIALIZE_DEFINE_PUT( KEGS_SOCKET_ITEM_REQ, obj, ks )
{
    return ks.Put( obj. m_iItemUID )
        && ks.Put( obj. m_mapSocketInfo )
        && ks.Put( obj. m_bCheat )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_SOCKET_ITEM_REQ, obj, ks )
{
    return ks.Get( obj. m_iItemUID )
        && ks.Get( obj. m_mapSocketInfo )
        && ks.Get( obj. m_bCheat )
    ;
}

SERIALIZE_DEFINE_PUT( KEGS_SOCKET_ITEM_ACK, obj, ks )
{
    return ks.Put( obj. m_iOK )
        && ks.Put( obj. m_iED )
        && ks.Put( obj. m_iItemUID )
        && ks.Put( obj. m_vecInventorySlotInfo )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_SOCKET_ITEM_ACK, obj, ks )
{
    return ks.Get( obj. m_iOK )
        && ks.Get( obj. m_iED )
        && ks.Get( obj. m_iItemUID )
        && ks.Get( obj. m_vecInventorySlotInfo )
    ;
}

SERIALIZE_DEFINE_PUT( KEGS_IDENTIFY_ITEM_ACK, obj, ks )
{
    return ks.Put( obj. m_iOK )
        && ks.Put( obj. m_mapInsertedItem )
        && ks.Put( obj. m_vecKInventorySlotInfo )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_IDENTIFY_ITEM_ACK, obj, ks )
{
    return ks.Get( obj. m_iOK )
        && ks.Get( obj. m_mapInsertedItem )
        && ks.Get( obj. m_vecKInventorySlotInfo )
    ;
}

SERIALIZE_DEFINE_PUT( KEGS_SEAL_ITEM_ACK, obj, ks )
{
    return ks.Put( obj. m_iOK )
        && ks.Put( obj. m_vecInventorySlotInfo )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_SEAL_ITEM_ACK, obj, ks )
{
    return ks.Get( obj. m_iOK )
        && ks.Get( obj. m_vecInventorySlotInfo )
    ;
}

SERIALIZE_DEFINE_PUT( KEGS_RESOLVE_ITEM_ACK, obj, ks )
{
    return ks.Put( obj. m_iOK )
        && ks.Put( obj. m_bJackpot )
        && ks.Put( obj. m_mapInsertedItem )
        && ks.Put( obj. m_vecKInventorySlotInfo )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_RESOLVE_ITEM_ACK, obj, ks )
{
    return ks.Get( obj. m_iOK )
        && ks.Get( obj. m_bJackpot )
        && ks.Get( obj. m_mapInsertedItem )
        && ks.Get( obj. m_vecKInventorySlotInfo )
    ;
}

SERIALIZE_DEFINE_PUT( KEGS_ITEM_EVALUATE_ACK, obj, ks )
{
    return ks.Put( obj. m_iOK )
        && ks.Put( obj. m_iED )
        && ks.Put( obj. m_vecInventorySlotInfo )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_ITEM_EVALUATE_ACK, obj, ks )
{
    return ks.Get( obj. m_iOK )
        && ks.Get( obj. m_iED )
        && ks.Get( obj. m_vecInventorySlotInfo )
    ;
}

SERIALIZE_DEFINE_PUT( KEGS_RESTORE_ITEM_ACK, obj, ks )
{
    return ks.Put( obj. m_iOK )
        && ks.Put( obj. m_vecKInventorySlotInfo )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_RESTORE_ITEM_ACK, obj, ks )
{
    return ks.Get( obj. m_iOK )
        && ks.Get( obj. m_vecKInventorySlotInfo )
    ;
}

SERIALIZE_DEFINE_PUT( KEGS_RESTORE_ITEM_EVALUATE_ACK, obj, ks )
{
    return ks.Put( obj. m_iOK )
        && ks.Put( obj. m_vecInventorySlotInfo )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_RESTORE_ITEM_EVALUATE_ACK, obj, ks )
{
    return ks.Get( obj. m_iOK )
        && ks.Get( obj. m_vecInventorySlotInfo )
    ;
}

SERIALIZE_DEFINE_PUT( KEGS_ITEM_EXTRACT_ACK, obj, ks )
{
    return ks.Put( obj. m_iOK )
        && ks.Put( obj. m_vecKInventorySlotInfo )
        && ks.Put( obj. m_mapInsertedItem )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_ITEM_EXTRACT_ACK, obj, ks )
{
    return ks.Get( obj. m_iOK )
        && ks.Get( obj. m_vecKInventorySlotInfo )
        && ks.Get( obj. m_mapInsertedItem )
    ;
}

SERIALIZE_DEFINE_PUT( KEGS_ITEM_MANUFACTURE_ACK, obj, ks )
{
    return ks.Put( obj. m_iOK )
        && ks.Put( obj. m_mapInsertedItem )
        && ks.Put( obj. m_iED )
        && ks.Put( obj. m_vecKInventorySlotInfo )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_ITEM_MANUFACTURE_ACK, obj, ks )
{
    return ks.Get( obj. m_iOK )
        && ks.Get( obj. m_mapInsertedItem )
        && ks.Get( obj. m_iED )
        && ks.Get( obj. m_vecKInventorySlotInfo )
    ;
}

SERIALIZE_DEFINE_PUT( KEGS_ITEM_CONVERT_ACK, obj, ks )
{
    return ks.Put( obj. m_iOK )
        && ks.Put( obj. m_iED )
        && ks.Put( obj. m_vecInventorySlotInfo )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_ITEM_CONVERT_ACK, obj, ks )
{
    return ks.Get( obj. m_iOK )
        && ks.Get( obj. m_iED )
        && ks.Get( obj. m_vecInventorySlotInfo )
    ;
}

SERIALIZE_DEFINE_PUT( KEGS_ATTRIB_ENCHANT_ITEM_ACK, obj, ks )
{
    return ks.Put( obj. m_iOK )
        && ks.Put( obj. m_iED )
        && ks.Put( obj. m_iEnchantedItemUID )
        && ks.Put( obj. m_iEnchantedItemID )
        && ks.Put( obj. m_cAttribEnchantSlotNo )
        && ks.Put( obj. m_cAttribEnchantID )
        && ks.Put( obj. m_vecInventorySlotInfo )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_ATTRIB_ENCHANT_ITEM_ACK, obj, ks )
{
    return ks.Get( obj. m_iOK )
        && ks.Get( obj. m_iED )
        && ks.Get( obj. m_iEnchantedItemUID )
        && ks.Get( obj. m_iEnchantedItemID )
        && ks.Get( obj. m_cAttribEnchantSlotNo )
        && ks.Get( obj. m_cAttribEnchantID )
        && ks.Get( obj. m_vecInventorySlotInfo )
    ;
}

SERIALIZE_DEFINE_PUT( KEGS_ATTRIB_ATTACH_ITEM_ACK, obj, ks )
{
    return ks.Put( obj. m_iOK )
        && ks.Put( obj. m_vecInventorySlotInfo )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_ATTRIB_ATTACH_ITEM_ACK, obj, ks )
{
    return ks.Get( obj. m_iOK )
        && ks.Get( obj. m_vecInventorySlotInfo )
    ;
}

SERIALIZE_DEFINE_PUT( KEGS_ENCHANT_ATTACH_ITEM_ACK, obj, ks )
{
    return ks.Put( obj. m_iOK )
        && ks.Put( obj. m_vecKInventorySlotInfo )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_ENCHANT_ATTACH_ITEM_ACK, obj, ks )
{
    return ks.Get( obj. m_iOK )
        && ks.Get( obj. m_vecKInventorySlotInfo )
    ;
}

SERIALIZE_DEFINE_PUT( KEGS_SOCKET_EXPAND_ITEM_ACK, obj, ks )
{
    return ks.Put( obj. m_iOK )
        && ks.Put( obj. m_vecUpdatedInventorySlot )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_SOCKET_EXPAND_ITEM_ACK, obj, ks )
{
    return ks.Get( obj. m_iOK )
        && ks.Get( obj. m_vecUpdatedInventorySlot )
    ;
}

SERIALIZE_DEFINE_PUT( KEGS_GET_WISH_LIST_ACK, obj, ks )
{
    return ks.Put( obj. m_mapWishList )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_GET_WISH_LIST_ACK, obj, ks )
{
    return ks.Get( obj. m_mapWishList )
    ;
}

SERIALIZE_DEFINE_PUT( KEGS_MODIFY_WISH_LIST_ACK, obj, ks )
{
    return ks.Put( obj. m_iOK )
        && ks.Put( obj. m_vecWishListItemID )
        && ks.Put( obj. m_bIsDelete )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_MODIFY_WISH_LIST_ACK, obj, ks )
{
    return ks.Get( obj. m_iOK )
        && ks.Get( obj. m_vecWishListItemID )
        && ks.Get( obj. m_bIsDelete )
    ;
}

SERIALIZE_DEFINE_PUT( KDungeonRankingInfo, obj, ks )
{
    return ks.Put( obj. m_iRank )
        && ks.Put( obj. m_iUnitUID )
        && ks.Put( obj. m_wstrNickName )
        && ks.Put( obj. m_cUnitClass )
        && ks.Put( obj. m_ucLevel )
        && ks.Put( obj. m_iEXP )
    ;
}
SERIALIZE_DEFINE_GET( KDungeonRankingInfo, obj, ks )
{
    return ks.Get( obj. m_iRank )
        && ks.Get( obj. m_iUnitUID )
        && ks.Get( obj. m_wstrNickName )
        && ks.Get( obj. m_cUnitClass )
        && ks.Get( obj. m_ucLevel )
        && ks.Get( obj. m_iEXP )
    ;
}

SERIALIZE_DEFINE_PUT( KPvpRankingInfo, obj, ks )
{
    return ks.Put( obj. m_iRank )
        && ks.Put( obj. m_iUnitUID )
        && ks.Put( obj. m_wstrNickName )
        && ks.Put( obj. m_cUnitClass )
        && ks.Put( obj. m_ucLevel )
        && ks.Put( obj. m_cRank )
        && ks.Put( obj. m_iRPoint )
        && ks.Put( obj. m_iWin )
    ;
}
SERIALIZE_DEFINE_GET( KPvpRankingInfo, obj, ks )
{
    return ks.Get( obj. m_iRank )
        && ks.Get( obj. m_iUnitUID )
        && ks.Get( obj. m_wstrNickName )
        && ks.Get( obj. m_cUnitClass )
        && ks.Get( obj. m_ucLevel )
        && ks.Get( obj. m_cRank )
        && ks.Get( obj. m_iRPoint )
        && ks.Get( obj. m_iWin )
    ;
}

SERIALIZE_DEFINE_PUT( KEGS_GET_RANKING_INFO_ACK, obj, ks )
{
    return ks.Put( obj. m_iRankingType )
        && ks.Put( obj. m_uiViewPage )
        && ks.Put( obj. m_uiTotalPage )
        && ks.Put( obj. m_vecHenirRankingPage )
        && ks.Put( obj. m_vecDungeonRankingPage )
        && ks.Put( obj. m_vecPvpRankingPage )
        && ks.Put( obj. m_vecMyHenirRanking )
        && ks.Put( obj. m_vecMyDungeonRanking )
        && ks.Put( obj. m_vecMyPvpRanking )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_GET_RANKING_INFO_ACK, obj, ks )
{
    return ks.Get( obj. m_iRankingType )
        && ks.Get( obj. m_uiViewPage )
        && ks.Get( obj. m_uiTotalPage )
        && ks.Get( obj. m_vecHenirRankingPage )
        && ks.Get( obj. m_vecDungeonRankingPage )
        && ks.Get( obj. m_vecPvpRankingPage )
        && ks.Get( obj. m_vecMyHenirRanking )
        && ks.Get( obj. m_vecMyDungeonRanking )
        && ks.Get( obj. m_vecMyPvpRanking )
    ;
}

SERIALIZE_DEFINE_PUT( KTCInfo, obj, ks )
{
    return ks.Put( obj. m_iTCID )
        && ks.Put( obj. m_iDungeonID )
        && ks.Put( obj. m_RoomUID )
        && ks.Put( obj. m_cRoomType )
        && ks.Put( obj. m_wstrUDPRelayIP )
        && ks.Put( obj. m_usUDPRelayPort )
        && ks.Put( obj. m_fPlayTime )
    ;
}
SERIALIZE_DEFINE_GET( KTCInfo, obj, ks )
{
    return ks.Get( obj. m_iTCID )
        && ks.Get( obj. m_iDungeonID )
        && ks.Get( obj. m_RoomUID )
        && ks.Get( obj. m_cRoomType )
        && ks.Get( obj. m_wstrUDPRelayIP )
        && ks.Get( obj. m_usUDPRelayPort )
        && ks.Get( obj. m_fPlayTime )
    ;
}

SERIALIZE_DEFINE_PUT( KEGS_CREATE_TC_ROOM_ACK, obj, ks )
{
    return ks.Put( obj. m_iOK )
        && ks.Put( obj. m_kTCInfo )
        && ks.Put( obj. m_kRoomUserInfo )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_CREATE_TC_ROOM_ACK, obj, ks )
{
    return ks.Get( obj. m_iOK )
        && ks.Get( obj. m_kTCInfo )
        && ks.Get( obj. m_kRoomUserInfo )
    ;
}

SERIALIZE_DEFINE_PUT( KEGS_END_TC_GAME_ACK, obj, ks )
{
    return ks.Put( obj. m_iOK )
        && ks.Put( obj. m_bIsSuccess )
        && ks.Put( obj. m_kUnitInfo )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_END_TC_GAME_ACK, obj, ks )
{
    return ks.Get( obj. m_iOK )
        && ks.Get( obj. m_bIsSuccess )
        && ks.Get( obj. m_kUnitInfo )
    ;
}

SERIALIZE_DEFINE_PUT( KUserConnectTimeEventInfo, obj, ks )
{
    return ks.Put( obj. m_iEventID )
        && ks.Put( obj. m_fEventTime )
        && ks.Put( obj. m_kCTime )
        && ks.Put( obj. m_wstrEventName )
        && ks.Put( obj. m_bInit )
        && ks.Put( obj. m_bGiveOnce )
        && ks.Put( obj. m_bAccountEvent )
        && ks.Put( obj. m_fBackUpTime )
        && ks.Put( obj. m_bRepeatRewardEvent )
        && ks.Put( obj. m_iBeforeEventID )
        && ks.Put( obj. m_iEventItemID )
    ;
}
SERIALIZE_DEFINE_GET( KUserConnectTimeEventInfo, obj, ks )
{
    return ks.Get( obj. m_iEventID )
        && ks.Get( obj. m_fEventTime )
        && ks.Get( obj. m_kCTime )
        && ks.Get( obj. m_wstrEventName )
        && ks.Get( obj. m_bInit )
        && ks.Get( obj. m_bGiveOnce )
        && ks.Get( obj. m_bAccountEvent )
        && ks.Get( obj. m_fBackUpTime )
        && ks.Get( obj. m_bRepeatRewardEvent )
        && ks.Get( obj. m_iBeforeEventID )
        && ks.Get( obj. m_iEventItemID )
    ;
}

SERIALIZE_DEFINE_PUT( KChannelChangeInfo, obj, ks )
{
    return ks.Put( obj. m_mapEventDurationTime )
        && ks.Put( obj. m_iEquippedTitleID )
        && ks.Put( obj. m_bIsPcBang )
        && ks.Put( obj. m_iPcBangType )
        && ks.Put( obj. m_vecPcBangItemInfo )
        && ks.Put( obj. m_nUnitSlot )
        && ks.Put( obj. m_iSummonedRidingPetUID )
    ;
}
SERIALIZE_DEFINE_GET( KChannelChangeInfo, obj, ks )
{
    return ks.Get( obj. m_mapEventDurationTime )
        && ks.Get( obj. m_iEquippedTitleID )
        && ks.Get( obj. m_bIsPcBang )
        && ks.Get( obj. m_iPcBangType )
        && ks.Get( obj. m_vecPcBangItemInfo )
        && ks.Get( obj. m_nUnitSlot )
        && ks.Get( obj. m_iSummonedRidingPetUID )
    ;
}

SERIALIZE_DEFINE_PUT( KEGS_CONNECT_CHANNEL_CHANGE_ACK, obj, ks )
{
    return ks.Put( obj. m_iOK )
        && ks.Put( obj. m_kConnectAck )
        && ks.Put( obj. m_kVerifyAccountAck )
        && ks.Put( obj. m_kChangeUserInfo )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_CONNECT_CHANNEL_CHANGE_ACK, obj, ks )
{
    return ks.Get( obj. m_iOK )
        && ks.Get( obj. m_kConnectAck )
        && ks.Get( obj. m_kVerifyAccountAck )
        && ks.Get( obj. m_kChangeUserInfo )
    ;
}

SERIALIZE_DEFINE_PUT( KEGS_ITEM_EXCHANGE_ACK, obj, ks )
{
    return ks.Put( obj. m_iOK )
        && ks.Put( obj. m_vecKInventorySlotInfo )
        && ks.Put( obj. m_mapResultItem )
        && ks.Put( obj. m_iExchangeCount )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_ITEM_EXCHANGE_ACK, obj, ks )
{
    return ks.Get( obj. m_iOK )
        && ks.Get( obj. m_vecKInventorySlotInfo )
        && ks.Get( obj. m_mapResultItem )
        && ks.Get( obj. m_iExchangeCount )
    ;
}

SERIALIZE_DEFINE_PUT( KEGS_AGREE_HACK_USER_ACK, obj, ks )
{
    return ks.Put( obj. m_iOK )
        && ks.Put( obj. m_cHackingUserType )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_AGREE_HACK_USER_ACK, obj, ks )
{
    return ks.Get( obj. m_iOK )
        && ks.Get( obj. m_cHackingUserType )
    ;
}

SERIALIZE_DEFINE_PUT( KEGS_FORCED_EXIT_VOTE_ACK, obj, ks )
{
    return ks.Put( obj. m_iUserUID )
        && ks.Put( obj. m_iOK )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_FORCED_EXIT_VOTE_ACK, obj, ks )
{
    return ks.Get( obj. m_iUserUID )
        && ks.Get( obj. m_iOK )
    ;
}

SERIALIZE_DEFINE_PUT( KEGS_SELECT_REWARD_BOX_ACK, obj, ks )
{
    return ks.Put( obj. m_iOK )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_SELECT_REWARD_BOX_ACK, obj, ks )
{
    return ks.Get( obj. m_iOK )
    ;
}

SERIALIZE_DEFINE_PUT( KEGS_AUTO_PARTY_DUNGEON_GAME_ACK, obj, ks )
{
    return ks.Put( obj. m_iOK )
        && ks.Put( obj. m_wstrFailUserNickName )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_AUTO_PARTY_DUNGEON_GAME_ACK, obj, ks )
{
    return ks.Get( obj. m_iOK )
        && ks.Get( obj. m_wstrFailUserNickName )
    ;
}

SERIALIZE_DEFINE_PUT( KEGS_USER_COMMUNITY_SURVEY_NEW_ACK, obj, ks )
{
    return ks.Put( obj. unitUID )
        && ks.Put( obj. m_cCommunity_Tab_Type )
        && ks.Put( obj. m_iOK )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_USER_COMMUNITY_SURVEY_NEW_ACK, obj, ks )
{
    return ks.Get( obj. unitUID )
        && ks.Get( obj. m_cCommunity_Tab_Type )
        && ks.Get( obj. m_iOK )
    ;
}

SERIALIZE_DEFINE_PUT( KEGS_CHECK_TIME_EVENT_COMPLETE_ACK, obj, ks )
{
    return ks.Put( obj. m_iOK )
        && ks.Put( obj. m_iRewardCount )
        && ks.Put( obj. m_vecInventorySlotInfo )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_CHECK_TIME_EVENT_COMPLETE_ACK, obj, ks )
{
    return ks.Get( obj. m_iOK )
        && ks.Get( obj. m_iRewardCount )
        && ks.Get( obj. m_vecInventorySlotInfo )
    ;
}

SERIALIZE_DEFINE_PUT( KEGS_SUPPORT_MATERIAL_EVENT_TIME_ACK, obj, ks )
{
    return ks.Put( obj. m_bActive )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_SUPPORT_MATERIAL_EVENT_TIME_ACK, obj, ks )
{
    return ks.Get( obj. m_bActive )
    ;
}

SERIALIZE_DEFINE_PUT( KEGS_GET_ADVERTISEMENT_EVENT_ACK, obj, ks )
{
    return ks.Put( obj. m_vecAdvertisementURL )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_GET_ADVERTISEMENT_EVENT_ACK, obj, ks )
{
    return ks.Get( obj. m_vecAdvertisementURL )
    ;
}

SERIALIZE_DEFINE_PUT( KEGS_ALL_COMPLETED_QUEST_COMPLETE_ACK, obj, ks )
{
    return ks.Put( obj. m_iOK )
        && ks.Put( obj. m_vecQuestCompleteAck )
    ;
}
SERIALIZE_DEFINE_GET( KEGS_ALL_COMPLETED_QUEST_COMPLETE_ACK, obj, ks )
{
    return ks.Get( obj. m_iOK )
        && ks.Get( obj. m_vecQuestCompleteAck )
    ;
}

