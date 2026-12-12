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
