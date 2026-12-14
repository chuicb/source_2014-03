// Per-connection session -- mirrors KncWX2Server/Common/Socket/Session.cpp
// (OnAcceptConnection / SendPacket(KEvent) / OnRecvCompleted) plus the
// GameServer user FSM slice used by Phases 1-3 (GSFSM.h: S_INIT=1 ->
// S_UID_UPDATED=3 after VERIFY_ACCOUNT, auto-hopped to S_LOGINED=4 because
// the in-process server plays the LoginServer role, then the 進村 chain:
// S_SERVER_SELECT=6 -> S_FIELD_MAP=7).
#pragma once

#include <atomic>
#include <chrono>
#include <cstdint>
#include <mutex>
#include <set>
#include <string>
#include <unordered_map>
#include <vector>

#include "KncSecurity/SecureBuffer.h"
#include "KncSecurity/SADatabase.h"
#include "KncSecurity/KncSecurity.h"
#include "event.h"
#include "frame.h"
#include "packets.h"
#include "wire3.h"
#include "wire4.h"    // Phase 4: KRoomInfo, KDungeonPlayResultInfo (4b)
#include "wire6.h"    // Phase 6: KFieldUserInfo (field presence)
#include "wire7.h"    // Phase 7: ChannelServer ECH_* types
#include "wire8.h"    // A1 stub-ACK surface (dispatch-gap run)
#include "unitdb.h"

class AuthDB;

class Session
{
public:
    static std::atomic<uint64_t> s_idGen;

    explicit Session( int fd );
    ~Session();

    // Phase 7: one process plays both roles -- GameServer (default) or
    // ChannelServer (separate listen port, ECH_* event space, ChannelUser
    // FSM S_INIT -> S_LOGINED). Handshake/framing are identical (KNetLayer).
    enum class Role { Game, Channel };
    void SetRole( Role r )              { m_role = r; }

    // Server side of the handshake: create SA, send E_ACCEPT_CONNECTION_NOT
    // with SPI=0 default SA, then switch session SPI (Session.cpp:577).
    bool OnAcceptConnection();

    // Blocking recv loop + dispatch. Returns when the connection ends.
    void Run();

    // Serialize + encrypt + frame a KEvent (Session.cpp::SendPacket(KEvent)).
    bool SendEvent( KEvent& ev );

    void SetMainVersion( std::wstring v )   { m_mainVersion = std::move( v ); }
    void SetUDPPort( int p )                { m_udpPort = p; }
    void SetChannelID( int c )              { m_channelID = c; }
    void SetAuthDB( AuthDB* db, bool autoCreate )
    {
        m_authDB = db;
        m_autoCreate = autoCreate;
    }
    // Phase 3: unit store + local server address (SELECT_SERVER_SET ACK).
    void SetUnitDB( UnitDB* db )            { m_unitDB = db; }

    // Phase 4: room broadcasts need a session-by-id lookup (in-process
    // replacement for KSession::GetSessionByUID in ERM_* relays).
    static Session* FindById( uint64_t id );
    void SetServerAddr( std::string ip, int tcpPort )
    {
        m_serverIP = std::move( ip );
        m_serverTcpPort = tcpPort;
    }

    uint64_t Id() const { return m_id; }
    void Close();

private:
    bool ProcessFrame( const std::vector<unsigned char>& secure );
    void Dispatch( KEvent& ev );
    void HandleConnectReq( KEvent& ev );
    void HandleVerifyAccountReq( KEvent& ev );

    // ---- Phase 7: ChannelServer (ChannelUser.cpp equivalents) ----
    void DispatchChannel( KEvent& ev );               // ECH_* only
    void HandleChVerifyAccountReq( KEvent& ev );      // :539 VERIFY_STATE(S_INIT)
    void HandleChGetChannelList( KEvent& ev );        // :1085 -> ACK + NOT
    void HandleChGetServerGroupList( KEvent& ev );    // :?    -> ACK + NOT
    void HandleChDisconnect( KEvent& ev );            // noparam ACK
    KChannelInfo MakeChannelInfo() const;             // same KChannelInfo as EGS
    void HandleDisconnectForChannelChange( KEvent& ev ); // GS: id-only ACK

    // ---- Phase 3: 進村鏈 handlers (GSUserSession/GSUserGameCommon/GSUserField
    // equivalents; see PORTING.md Phase 3 for deviations) ----
    void HandleStateChangeServerSelect( KEvent& ev );   // GSUserSession.cpp:2002
    void HandleCurrentTime( KEvent& ev );               // GSUserGameCommon.cpp:6232
    void HandleGetServerSetData( KEvent& ev );          // GSUserSession.cpp:2086
    void HandleSelectServerSet( KEvent& ev );           // GSUserSession.cpp:2166
    void HandleChannelList( KEvent& ev );               // GSUserSession.cpp:3464/3480
    void HandleMyUnitList( KEvent& ev );                // GSUserGameCommon.cpp:106
    void HandleCreateUnit( KEvent& ev );                // GSUserGameCommon.cpp:324
    void HandleCheckNickName( KEvent& ev );             // GSUserRelationship.cpp
    void HandleEntryPointCheckNick( KEvent& ev );        // GSUserGameCommon.cpp:10836
    // A1 stub ACKs for unimplemented REQs (wire8.h) -- true = replied.
    bool TryA1StubAck( const KEvent& ev );
    void HandleChat( KEvent& ev );                  // EGS_CHAT_REQ -> CHAT_NOT relay
    void HandleCreateTodayCount( KEvent& ev );          // GSUserGameCommon.cpp:10929
    void HandleSelectUnit( KEvent& ev );                // GSUserGameCommon.cpp:805
    void HandleGetMyInventory( KEvent& ev );            // GSUserGameCommon.cpp:1158
    void HandleChangeInventorySlotItem( KEvent& ev );   // GSUserInventory.cpp:760
    void HandleSocketItem( KEvent& ev );                // GSUserInventory.cpp:3523
    // Phase 13: item lifecycle (GSUserInventory handlers + Inventory cores)
    void HandleDeleteItem( KEvent& ev );                // GSUserInventory.cpp:1145
    void HandleRepairItem( KEvent& ev );                // GSUserInventory.cpp:1476
    void HandleEnchantItem( KEvent& ev );               // GSUserInventory.cpp:3115
    // Phase 14: item lifecycle II (GSUserInventory.cpp handlers +
    // Inventory cores; codes = NetError_def_TW.h ordinals).
    void HandleSealItem( KEvent& ev );                  // :5592
    void HandleUnsealItem( KEvent& ev );                // :5604
    void HandleIdentifyItem( KEvent& ev );              // :4999
    void HandleItemEvaluate( KEvent& ev );              // :10273 (D12-2)
    void HandleRestoreItem( KEvent& ev );               // :5164 (D13-9)
    void HandleRestoreItemEvaluate( KEvent& ev );       // :10296
    void HandleSocketExpand( KEvent& ev );              // :10763 (D12-3)
    void HandleUseQuickSlot( KEvent& ev );            // :2360
    void HandleUseItemInInventory( KEvent& ev );        // :5080
    // Phase 16: temp inventory (PORTING D3) -- GSUserRoomCommon.cpp
    // 2971/3228 handlers + TempInventory.cpp AddTempInventoryItem core.
    void HandleGetTempItem( KEvent& ev );
    void HandleDeleteTempItem( KEvent& ev );
    bool AddTempItemP16( int itemID, char enchant,
                         KTempInventoryItemInfo& out );
    // Phase 17 (D8): room picked-item tally (see m_itemTally).
    void TallyPickedP17(
        const std::vector<KInventoryItemInfo>& touched );
    void SendUpdateChangeEquippedItem(                  // GSUserFunction.cpp:9370
        const std::vector<KInventoryItemInfo>& vec );
    // Phase 11: equipped-item stat bonuses (GetEquippedStat /
    // CalcCommonItemStat) feeding every KRoomUserInfo / ROOM NOT stat fill.
    // Phase 12: bIsDungeon gates DungeonOnly/PVPOnly socket options
    // (GetEquippedStat -> CalculateDungeon/PvpUnitStat dispatch).
    bool GetEquippedAddStat( UnitDB::StatRow& add, bool bIsDungeon );
    void FillRoomUserStat( KStat& out, int roomType, int pvpChannelClass );
    // D15-1: socket/set option EXP% + ED% sums (GetEquippedItemBonusRate)
    void EquippedBonusRates( bool bIsDungeon, float& expRate, float& edRate );
    void HandleStateChangeField( KEvent& ev );          // GSUserField.cpp:42
    void HandleFieldLoadingComplete( KEvent& ev );      // GSUserField.cpp:395

    // Phase 6 (C6): field presence — EGS_CHANGE_USER_LIST_IN_SECTOR_NOT
    // join/leave exchange + EGS_FIELD_UNIT_SYNC_DATA_BROAD_NOT relay
    // (KField::JoinField / LeaveField + FieldUnitSync, in-process)
    void FieldJoin();                                   // register + exchange user lists
    void FieldLeave();                                  // unregister + broadcast del (idempotent)
    void FieldSyncRelay( KEvent& ev );                  // parse SYNC_DATA_NOT -> BROAD_NOT to peers
    static KFieldUserInfo MakeFieldUserInfo( const Session* s );
    void HandleDisconnectForServerSelect( KEvent& ev ); // GSUserSession.cpp:3510

    // ---- Phase 4: 地牢一局遊 handlers (GSUserRoomCommon/GSUserDungeon
    // equivalents; room-side logic lives in room.cpp -- PORTING.md Phase 4) ----
    void HandleCreateRoom( KEvent& ev );               // GSUserRoomCommon.cpp:51
    void HandleCreateTutorialRoom( KEvent& ev );       // GSUserRoomCommon.cpp:260
    void HandleJoinRoom( KEvent& ev );                 // GSUserRoomCommon.cpp:449
    void HandleLeaveRoom( KEvent& ev );                // GSUserRoomCommon.cpp:853
    void HandleChangeReady( KEvent& ev );              // GSUserRoomCommon (ready)
    void HandleGameStart( KEvent& ev );                // GSUserRoomCommon.cpp:1114
    void HandleGameLoading( KEvent& ev );              // GSUserRoomCommon.cpp:1259
    void HandleMyUserInfoToServer( KEvent& ev );       // GSUserRoomCommon.cpp:1787
    // Phase 4b: Result_DUNGEON port -- runs when every room member has
    // pushed its MY_USER_UNIT_INFO after END_GAME (original Room
    // S_RESULT gate + CheckDungeonUnitInfoSuccess).
    void RunSettlement( struct Room* room );
    void HandleDungeonPlayInfoNot( KEvent& ev );       // GSUserDungeon.cpp:63
    void HandleStageLoad( KEvent& ev );                // GSUserDungeon.cpp:70
    void HandleStageLoadComplete( KEvent& ev );        // GSUserDungeon.cpp:107
    void HandleSubStageOpen( KEvent& ev );             // GSUserDungeon.cpp:184
    void HandleSubStageGoNext( KEvent& ev );           // GSUserDungeon.cpp:213
    void HandleSubStageLoadComplete( KEvent& ev );     // GSUserDungeon.cpp:242
    void HandleSubStageClear( KEvent& ev );            // DungeonRoom.cpp:5470
    void HandleKillAllNpcCheck( KEvent& ev );          // dungeon end gate
    void HandleEndGame( KEvent& ev );                  // GSUserRoomCommon.cpp:1487
    void HandleStateChangeResult( KEvent& ev );        // GSUserRoomCommon.cpp:1566
    void HandleResultSuccess( KEvent& ev );            // result screen done
    void HandleNpcUnitCreate( KEvent& ev );            // GSUserRoomCommon.cpp:1826
    void HandleNpcUnitDie( KEvent& ev );               // GSUserRoomCommon.cpp:1875
    void HandleUserUnitDie( KEvent& ev );              // GSUserRoomCommon.cpp:1675
    void HandleGetItem( KEvent& ev );                  // GSUserRoomCommon.cpp:2530
    void HandleChangeDungeonDifficulty( KEvent& ev );  // typedef-int REQ

    // Room helpers: lookup + state gate + broadcast to every occupied slot.
    class Room* GetRoom();                             // nullptr when not in one
    bool RoomGate( const char* what, int roomState );  // room FSM gate + log
    void SendToRoomPeers( KEvent& ev, bool includeSelf );

    // ---- Phase 5: party / trade / pvp-list handlers (GSUserNewParty /
    // GSUserTrade / GSUserRoomCommon / GSUserPvp equivalents; logic in
    // party.cpp / trade.cpp -- PORTING.md Phase 5) ----
    void HandleInviteParty( KEvent& ev );              // GSUserNewParty.cpp:59
    void HandleInvitePartyReply( KEvent& ev );         // NewPartyListManager.cpp:814
    void HandleLeaveParty( KEvent& ev );               // NewPartyListManager.cpp:243
    void HandleChangePartyReady( KEvent& ev );         // NewPartyListManager.cpp:644
    void HandleChangePartyDungeon( KEvent& ev );       // NewPartyListManager.cpp:735
    void HandlePartyQuickStart( KEvent& ev );          // GSUserNewParty.h:57
    void HandlePartyGameStart( KEvent& ev );           // alias of quick start
    void HandlePartyOpinionReply( KEvent& ev );        // NewCnParty opinion reply
    void HandleChangePartyHost( KEvent& ev );          // UidType REQ
    void HandleBanPartyUser( KEvent& ev );             // UidType REQ
    void HandleChangePartyGetItemType( KEvent& ev );   // char REQ
    void HandleChangePartyNumOfPer( KEvent& ev );      // char REQ
    void HandleChangePartyLimitLevel( KEvent& ev );    // bool REQ
    void HandleChangePartyCheckMinLevel( KEvent& ev ); // bool REQ
    void HandleChangePartyType( KEvent& ev );          // KPartyInfo REQ
    void HandleRequestTrade( KEvent& ev );             // GSUserTrade.cpp:23
    void HandleTradeReply( KEvent& ev );               // GSUserTrade.cpp:237
    void HandleUpdateTradeItem( KEvent& ev );          // GSUserTrade.cpp:398
    void HandleUpdateTradeEd( KEvent& ev );            // GSUserTrade.cpp:523
    void HandleOfferTrade( KEvent& ev );               // GSUserTrade.cpp:657
    void HandleApproveTrade( KEvent& ev );             // GSUserTrade.cpp:795
    void HandleBreakTrade( KEvent& ev );               // GSUserTrade.cpp:934
    void HandleRoomList( KEvent& ev );                 // GSUserRoomCommon.cpp:1634
    void HandleOpenPvpRoomList( KEvent& ev );          // GSUserPvp.cpp:40
    void HandleChangePvpRoomList( KEvent& ev );        // GSUserPvp.cpp:85
    void HandleInvitePvpRoom( KEvent& ev );            // GSUserPvp.cpp:100

    // Party helpers: membership lookup + broadcast to every joined member.
    class Party* GetParty();                           // nullptr when not in a party
    void SendToPartyPeers( KEvent& ev, bool includeSelf );
    static Session* FindByCharUID( int64_t charUID );  // invite-by-uid target
    void DoLeaveParty( int reason );   // remove self + LEAVE_NOT to the rest
    void DoBreakTrade( int reason, bool notifyPeer );  // teardown both sides
    // shared by QUICK_START (ack = QUICK_START_ACK) and PARTY_GAME_START
    // (ack = PARTY_GAME_START_ACK, KPacketOK) -- same EPM start pipeline
    void PartyGameStartCommon( KEvent& ev, uint16_t ackID, bool fromQuick );

    // KUnitInfo fill: DBE_MY_UNIT enrichment loop (GSUserGameCommon.cpp:209-300)
    // and DBE_ACCOUNT_SELECT_UNIT success fill (:1055-1160).
    KUnitInfo BuildUnitInfo( const UnitDB::UnitRow& row );
    // SendSelectUnitACK (GSUserFunction.cpp:17970) -- NOT_1..5 + ACK order.
    void SendSelectUnitNotifies( const KUnitInfo& info, int iOK );

    // VERIFY_STATE-style guard: log + drop when the FSM state is wrong.
    bool CheckState( const char* what, std::initializer_list<int> states );

    // KODBC::IsInvalidMarkIn port (Odbc.cpp:1132 g_szInvalidMark)
    static bool IsInvalidMarkIn( const std::wstring& str );

    std::wstring PeerIp() const;

    int             m_fd;
    uint64_t        m_id;
    SpiType m_nSPIndex = 0;   // session SPI (0 until handshake)
    frame::Reassembler m_reasm;
    std::wstring m_mainVersion;
    int             m_udpPort   = 0;
    int             m_channelID = 0;
    int             m_authFailCnt = 0;
    uint64_t        m_lastRecvMs = 0;
    std::atomic<bool> m_closed{ false };

    // GS user FSM (Phase 2/3)
    int             m_state = GS_S_INIT;
    unsigned short  m_curReq = 0;   // REQ id being dispatched (wrong-state
                                    // ACK routing, source _VERIFY_STATE_*)
    AuthDB*         m_authDB = nullptr;
    bool            m_autoCreate = true;
    int64_t         m_loggedInUid = 0;   // registered in dup-login registry
    KAccountInfo    m_accountInfo;       // VERIFY fill, reused by CONNECT_CHANNEL_CHANGE

    // Phase 7: ChannelServer role + ChannelUser FSM (KCHFSM: S_INIT=0,
    // S_LOGINED after ECH_VERIFY_ACCOUNT; wait-queue system skipped)
    Role            m_role = Role::Game;
    int             m_chState = 0;       // 0 = S_INIT, 1 = S_LOGINED

    // Phase 3 session identity (filled by VERIFY success)
    int64_t         m_accountUid = 0;
    int             m_authLevel = 0;
    std::wstring    m_accountName;

    // Phase 3 selected unit (SELECT_UNIT -> STATE_CHANGE_FIELD)
    int64_t         m_charUID = 0;
    std::wstring    m_charName;
    int             m_charClass = 0;
    int             m_mapID = 0;
    UnitDB*         m_unitDB = nullptr;
    std::string     m_serverIP;
    int             m_serverTcpPort = 0;

    // Phase 4: in-process room membership (0 = not in a room)
    uint64_t        m_roomUID = 0;
    int             m_roomSlot = -1;
    int             m_lastLoadingState = 0;   // room FSM echo bookkeeping
    int             m_charLevel = 1;          // SELECT_UNIT (KRoomUserInfo)
    // D15-1: GetEquippedItemBonusRate snapshot (BT_SOCKET_OPT_EXP/ED_RATE)
    // filled by FillRoomUserStat's dungeon path, applied at the EXP/ED
    // grants (AddDungeonRewardEXP/ED).
    float           m_bonusExpRate = 0.0f;
    float           m_bonusEdRate = 0.0f;
    // D11-6: last level announced via EGS_CHAR_LEVEL_UP_NOT -- mirrors
    // KGSUser::m_ucLevel, which CheckCharLevelUp only advances when the
    // NOT fires (dungeon result / level-up item).
    int             m_notifiedLevel = 0;

    // ---- Phase 4b dungeon-settlement state (per room-user) ---------------
    // Final client report (EGS_MY_USER_UNIT_INFO_TO_SERVER_REQ replaces the
    // whole struct, RoomUser::SetDungeonUnitInfo); PLAY_INFO_NOT writes the
    // live subset into the same struct (RoomUser::SetDungeonPlayInfo).
    KDungeonPlayResultInfo m_playResult{};
    bool            m_playResultSet = false;  // report received for this run
    int             m_rewardEXP = 0;          // RoomUser::m_iRewardEXP (kill-time)
    int             m_rewardPartyEXP = 0;
    int             m_killCount = 0;          // RoomUser::m_nKillNPC
    bool            m_die = false;            // RoomUser::IsDie
    bool            m_earnedExp = false;      // GetHaveExpInDungeon flag
    int             m_oldExpAtStart = 0;      // RoomUser::GetOldEXP snapshot
    int             m_charExp = 0;            // for result EXP deltas

    // serialize whole-frame writes: broadcasts from several session threads
    // (P5 party/trade) must not interleave on one socket
    std::mutex      m_sendMutex;

    // Phase 5: party / trade membership (0 = none)
    uint64_t        m_partyUID = 0;
    // P5 lobby (RoomListData.lua): current channel list the user is
    // browsing (OPEN_PVP auto-enters FREE=3; CHANGE_PVP switches it;
    // CREATE_ROOM stamps it onto the room, ROOM_LIST pages it, JOIN_ROOM
    // gate-rejects mismatched channels). 0 = no lobby selected.
    unsigned int    m_roomListID = 0;
    uint64_t        m_candidatePartyUID = 0;  // invited; not a member yet
    uint64_t        m_tradeUID = 0;           // active personal trade session
    int64_t         m_tradeReqFrom = 0;       // pending trade request (unit uid)
    // Phase 14: USE_QUICK_SLOT per-item cooldown (Inventory.h:909
    // m_mapItemCoolTime; TimerManager = boost::timer seconds).
    std::map<int64_t, std::chrono::steady_clock::time_point>
                    m_mapItemCoolTime;

    // Phase 16: temp inventory (TempInventory.h port) -- in-memory only,
    // uids from the session counter (SERV_ENTER_FIELD_QUEST_CLEAR), cleared
    // on LEAVE_ROOM (ClearTempInventory on room exit).
    std::map<int, KTempInventoryItemInfo> m_tempItems;
    int             m_tempNextUID = 0;

    // Phase 17 (D8): picked-item tally -- RoomUser::m_mapGetItemList port
    // (GSUserRoomCommon.cpp:2808/:3068 -> ERM_GET_ITEM_COMPLETE_NOT ->
    // DungeonRoom.cpp:8597 AddItem).  One +1 per distinct item id per
    // pickup (the original map VALUE is ignored by RoomUserManager::
    // AddItem), surfaced at settlement as EGS_UPDATE_UNIT_INFO_NOT.
    // m_mapItemObtained; cleared with the temp inventory on LEAVE_ROOM.
    std::map<int, int> m_itemTally;

    // Phase 17 (D8): GET_MY_INVENTORY once-only gate -- Inventory.h:911
    // m_setGetMyInventory (GetInventoryInfo bForce=false marks the cat on
    // first call even when empty, so later calls send no NOTs at all);
    // the original set is cleared by KInventory::Init at SELECT_UNIT.
    std::set<int>      m_invSentCats;

    // Phase 6 (C6): field presence — registry membership + last pose
    // (FIELD_UNIT_SYNC_DATA_NOT updates; initial KFieldUserInfo.m_vPos
    // comes from the FIELD_LOADING_COMPLETE req)
    bool            m_inField = false;
    float           m_fieldX = 0.0f;
    float           m_fieldY = 0.0f;
    bool            m_fieldRight = true;

    // same-server duplicate login: uid -> live session (OnNexonUserAuthenticateAck
    // double-connect check, ERR_VERIFY_00)
    static std::unordered_map<int64_t, Session*> s_uidRegistry;
    static std::mutex s_regMutex;
    // Phase 4: session id -> live session (room broadcasts)
    static std::unordered_map<uint64_t, Session*> s_idRegistry;
    static std::mutex s_idRegMutex;
    // Phase 5: charUID -> live session (party invite / trade by uid),
    // maintained by HandleSelectUnit / Close.
    static std::map<int64_t, Session*> s_byCharUID;
    static std::mutex s_charRegMutex;
    void RegisterCharUID();
    void UnregisterCharUID();
};
