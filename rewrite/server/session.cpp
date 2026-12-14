#include "session.h"

#include <cerrno>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <sys/socket.h>
#include <netinet/in.h>
#include <arpa/inet.h>
#include <sys/time.h>
#include <chrono>

#include "authdb.h"
#include "room.h"
#include "settle.h"   // Phase 4b: rank/EXP settlement (ResultData_new.lua port)
#include "stage_npc.h" // Phase 4c: stage NPC_GROUP lists (deviation #1)
#include "phase9_data.h" // Phase 9: drop tables + item templets (gen_phase9)
#include "phase12_data.h" // Phase 12: socket data + roll tables (gen_phase12)
#include "phase13_data.h" // Phase 13: enchant tables (gen_phase13)
#include "phase14_data.h" // Phase 14: identify/rsg/cube tables (gen_phase14)
#include "phase15_data.h" // Phase 15: set bonus tiers (gen_phase15)
#include "lottery_rng.h"  // Phase 22: boost minstd42 + uniform_real(0,100)
#include "party.h"
#include "trade.h"
#include "wire6.h"    // Phase 6: KFieldUserInfo + field sync packets

using namespace KncSecurity;

std::atomic<uint64_t> Session::s_idGen{ 1 };
std::mutex Session::s_regMutex;
std::unordered_map<int64_t, Session*> Session::s_uidRegistry;
std::mutex Session::s_idRegMutex;
std::unordered_map<uint64_t, Session*> Session::s_idRegistry;
std::map<int64_t, Session*> Session::s_byCharUID;
std::mutex Session::s_charRegMutex;

Session* Session::FindById( uint64_t id )
{
    std::lock_guard<std::mutex> lock( s_idRegMutex );
    auto it = s_idRegistry.find( id );
    return it == s_idRegistry.end() ? nullptr : it->second;
}

static uint64_t NowMs()
{
    using namespace std::chrono;
    return (uint64_t)duration_cast<milliseconds>(
        steady_clock::now().time_since_epoch() ).count();
}

Session::Session( int fd ) : m_fd( fd ), m_id( s_idGen++ )
{
    m_lastRecvMs = NowMs();
    {
        std::lock_guard<std::mutex> lock( s_idRegMutex );
        s_idRegistry[m_id] = this;
    }
}

Session::~Session()
{
    Close();
}

std::wstring Session::PeerIp() const
{
    sockaddr_in addr;
    socklen_t len = sizeof( addr );
    memset( &addr, 0, sizeof( addr ) );
    if( m_fd >= 0 && ::getpeername( m_fd, (sockaddr*)&addr, &len ) == 0 )
    {
        char buf[INET_ADDRSTRLEN] = {};
        ::inet_ntop( AF_INET, &addr.sin_addr, buf, sizeof( buf ) );
        // KncUtil::toWideString(GetIPStr()) -- narrow ASCII -> wstring
        std::wstring w;
        for( const char* p = buf; *p; ++p ) w += (wchar_t)(unsigned char)*p;
        return w;
    }
    return std::wstring();
}

void Session::Close()
{
    bool expected = false;
    if( m_closed.compare_exchange_strong( expected, true ) )
    {
        // Phase 4: leave the in-process room first (disconnect -> room slot
        // freed; KRoomUserManager::OnSessionDestroy equivalent)
        if( m_roomUID != 0 )
        {
            Room* room = RoomManager::Get().Find( m_roomUID );
            if( room )
            {
                if( room->Leave( m_id ) )
                    RoomManager::Get().Destroy( m_roomUID );
            }
            m_roomUID = 0;
            m_roomSlot = -1;
        }
        // Phase 6: drop field presence first so peers get the del NOT
        FieldLeave();
        // Phase 5: leave the party / break the trade before teardown
        // (KNewPartyListManager::OnSessionDestroy + EGS_BREAK_TRADE on
        // disconnect -- PORTING.md Phase 5).
        UnregisterCharUID();
        DoLeaveParty( 0 );
        DoBreakTrade( 0, true );
        {
            std::lock_guard<std::mutex> lock( s_idRegMutex );
            s_idRegistry.erase( m_id );
        }
        // unregister from duplicate-login registry before tearing down
        if( m_loggedInUid != 0 )
        {
            std::lock_guard<std::mutex> lock( s_regMutex );
            auto it = s_uidRegistry.find( m_loggedInUid );
            if( it != s_uidRegistry.end() && it->second == this )
                s_uidRegistry.erase( it );
            m_loggedInUid = 0;
        }

        if( m_fd >= 0 )
        {
            ::shutdown( m_fd, SHUT_RDWR );
            ::close( m_fd );
            m_fd = -1;
        }
        if( m_nSPIndex != 0 )
        {
            // Session.cpp dtor: erase our SA from SADB
            GetSADB().Delete( m_nSPIndex );
            m_nSPIndex = 0;
        }
    }
}

bool Session::OnAcceptConnection()
{
    // Session.cpp:585-605 -- CreateNewSA, send E_ACCEPT_CONNECTION_NOT
    // (payload: SPI + SA) using SPI=0 default SA, then adopt new SPI.
    SpiType nSpiNew = 0;
    const KSecurityAssociation* pkSA = GetSADB().CreateNewSA( nSpiNew );

    KEvent kEvent;
    kEvent.m_usEventID = E_ACCEPT_CONNECTION_NOT;

    KSerializer ks;
    ks.BeginWriting( &kEvent.m_kbuff );
    ks.Put( nSpiNew );      // USHORT, BE via serializer
    ks.Put( *pkSA );        // {authKey, cryptoKey, seq, last, mask}
    ks.EndWriting();

    if( !SendEvent( kEvent ) )
    {
        fprintf( stderr, "[sess %llu] handshake send failed\n",
                 (unsigned long long)m_id );
        return false;
    }
    m_nSPIndex = nSpiNew;
    fprintf( stderr, "[sess %llu] handshake sent, SPI=%u\n",
             (unsigned long long)m_id, (unsigned)nSpiNew );
    return true;
}

bool Session::SendEvent( KEvent& ev )
{
    // Session.cpp::SendPacket(KEvent): serialize whole event -> Create_notRWM
    // -> [u16 LE total][secure]
    std::lock_guard<std::mutex> sendLock( m_sendMutex );
    KSerializer ks;
    KSerBuffer kbuff;
    ks.BeginWriting( &kbuff );
    ks.Put( ev );
    ks.EndWriting();

    KByteStream bsbuff;
    bsbuff.assign( (const unsigned char*)kbuff.GetData(), kbuff.GetLength() );

    KSecureBuffer kSecBuff( m_nSPIndex );
    if( !kSecBuff.Create_notRWM( bsbuff ) )
    {
        fprintf( stderr, "[sess %llu] encrypt failed\n", (unsigned long long)m_id );
        return false;
    }
    return frame::SendFramed( m_fd, kSecBuff.GetDataPtr(), kSecBuff.GetSize() );
}

// Phase 8 -- SkillData.lua CalcLevelUpIncreaseSkillPoint (lua: arg/10 + 4,
// float math truncated by the lua-to-int cast): SP gained on the level-up
// from i to i+1. A unit's total entitlement = sum over levels 2..level;
// remaining SP = total - used (UserSkillTree.cpp:101 InitEverySkillPage).
// Used SP is 0 here: the rewrite does not load NewSkillTempletVer2, so skill
// costs are unknown (the original CalcUsed skips unknown templet skills the
// same way -> deviation only when the 2014 templet knew the skill).
static int TotalSkillPoint( int level )
{
    int sp = 0;
    for( int i = 2; i <= level; ++i )
        sp += static_cast<int>( i / 10.0 + 4 );   // lua float, cast truncates
    return sp;
}

void Session::Run()
{
    // Heartbeat watchdog: original disconnects after 15s without packets
    // (Session.cpp Tick: dwCurrentTick - m_dwHBTick <= 15000).
    const int HB_TIMEOUT_MS = 15000;
    unsigned char buf[4096];

    struct timeval tv;
    tv.tv_sec  = 1;
    tv.tv_usec = 0;
    ::setsockopt( m_fd, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof( tv ) );

    while( !m_closed )
    {
        ssize_t n = ::recv( m_fd, buf, sizeof( buf ), 0 );
        if( n == 0 )
        {
            fprintf( stderr, "[sess %llu] peer closed\n", (unsigned long long)m_id );
            break;
        }
        if( n < 0 )
        {
            if( errno == EINTR || errno == EAGAIN || errno == EWOULDBLOCK )
            {
                if( NowMs() - m_lastRecvMs > HB_TIMEOUT_MS )
                {
                    fprintf( stderr, "[sess %llu] heartbeat timeout\n",
                             (unsigned long long)m_id );
                    break;
                }
                continue;
            }
            fprintf( stderr, "[sess %llu] recv error\n", (unsigned long long)m_id );
            break;
        }

        m_lastRecvMs = NowMs();
        if( !m_reasm.Append( buf, (size_t)n ) ) break;

        std::vector<unsigned char> frameData;
        for( ;; )
        {
            int r = m_reasm.Pop( frameData );
            if( r == 0 ) break;
            if( r < 0 )
            {
                fprintf( stderr, "[sess %llu] bad frame length\n",
                         (unsigned long long)m_id );
                Close();
                return;
            }
            if( !ProcessFrame( frameData ) )
            {
                Close();
                return;
            }
        }
    }
    Close();
}

bool Session::ProcessFrame( const std::vector<unsigned char>& secure )
{
    // Session.cpp OnRecvCompleted L36-74: IsAuthentic_notRWM -> GetPayload_notRWM
    KSecureBuffer kSecBuff( m_nSPIndex, secure.data(),
                            (unsigned long)secure.size() );

    if( !kSecBuff.IsAuthentic_notRWM( true ) )
    {
        ++m_authFailCnt;
        fprintf( stderr, "[sess %llu] auth failed (cnt=%d, spi=%u, len=%zu)\n",
                 (unsigned long long)m_id, m_authFailCnt,
                 (unsigned)m_nSPIndex, secure.size() );
        if( m_authFailCnt > 100 ) return false;   // PacketAuthFailLimit
        return true;
    }

    KByteStream payload;
    if( !kSecBuff.GetPayload_notRWM( payload, false ) )
    {
        fprintf( stderr, "[sess %llu] payload extract failed\n",
                 (unsigned long long)m_id );
        return false;
    }

    KSerializer ks;
    KSerBuffer kbuff;
    kbuff.Write( payload.data(), payload.length() );

    KEvent ev;
    ks.BeginReading( &kbuff );
    if( !ks.Get( ev ) )
    {
        fprintf( stderr, "[sess %llu] KEvent parse failed\n",
                 (unsigned long long)m_id );
        return false;
    }
    ks.EndReading();

    ev.m_kbuff.UnCompress();   // no-op when not compressed

    Dispatch( ev );
    return !m_closed;
}

// field registry shared by FieldJoin/FieldLeave/HandleChat
static std::mutex g_fieldMu;
static std::map<int, std::map<int64_t, Session*>> g_fieldRegistry;

// ---------------------------------------------------------------------------
// EGS_CHAT_REQ -> EGS_CHAT_NOT relay (ClientPacket.h:680/709).
// CPT_TOTAL = field peers, CPT_PARTY = party members, CPT_WHISPER = the
// target session (+ sender echo); other channels echo to the sender only
// (no guild/messenger backends yet). The original client does not wait on
// CHAT_ACK, but the original server replies KPacketOK -- we do too.
void Session::HandleChat( KEvent& ev )
{
    // VERIFY_STATE( (n, KGSFSM::S_...) ): wrong-state replies
    // ERR_WRONG_STATE_00 (531) on this req's ACK (support_FSM.h)
    if( !CheckState( "CHAT", { GS_S_FIELD_MAP, GS_S_ROOM } ) )
        return;
    KEGS_CHAT_REQ req{};
    {
        KSerializer ks;
        ks.BeginReading( &ev.m_kbuff );
        bool ok = ks.Get( req );
        ks.EndReading();
        if( !ok )
        {
            fprintf( stderr, "[sess %llu] CHAT parse failed\n",
                     (unsigned long long)m_id );
            return;
        }
    }

    // source GSUserGameCommon.cpp chat gates: self-target -> ERR_CHAT_02,
    // party chat without a party -> ERR_PARTY_09, guild chat -> ERR_CHAT_03
    // (we never have a guild, so every CPT_GUILD packet is refused)
    if( m_charUID > 0 && req.m_ToUnitUID == m_charUID )
    {
        KPacketOK eack{};
        eack.m_iOK = 172;               // ERR_CHAT_02
        KEvent eo;
        eo.SetData( PI_GS_USER, nullptr, EGS_CHAT_ACK, eack );
        SendEvent( eo );
        return;
    }
    if( req.m_cChatPacketType == 1 /* CPT_PARTY */ && GetParty() == nullptr )
    {
        KPacketOK eack{};
        eack.m_iOK = 211;               // ERR_PARTY_09
        KEvent eo;
        eo.SetData( PI_GS_USER, nullptr, EGS_CHAT_ACK, eack );
        SendEvent( eo );
        return;
    }
    if( req.m_cChatPacketType == 3 /* CPT_GUILD */ )
    {
        KPacketOK eack{};
        eack.m_iOK = 173;               // ERR_CHAT_03
        KEvent eo;
        eo.SetData( PI_GS_USER, nullptr, EGS_CHAT_ACK, eack );
        SendEvent( eo );
        return;
    }

    KEGS_CHAT_NOT pkt{};
    pkt.m_cChatPacketType            = req.m_cChatPacketType;
    pkt.m_SenderUnitUID              = m_charUID;
    pkt.m_wstrSenderUnitNickName     = m_charName;
    pkt.m_wstrRecieverUnitNickName   = req.m_wstrRecieverUnitNickName;
    pkt.m_RecieverUnitUID            = req.m_ToUnitUID;
    pkt.m_cRoomChatType              = req.m_cRoomChatType;
    pkt.m_wstrMsg                    = req.m_wstrMsg;

    KEvent out;
    out.SetData( PI_GS_USER, nullptr, EGS_CHAT_NOT, pkt );

    // recipients are collected under the lock, sent outside it
    std::vector<Session*> targets;
    switch( req.m_cChatPacketType )
    {
    case 0:     // CPT_TOTAL -- field/village peers + self
    {
        std::lock_guard<std::mutex> lock( g_fieldMu );
        auto& users = g_fieldRegistry[ m_mapID ];
        for( const auto& kv : users )
        {
            Session* o = kv.second;
            if( o == nullptr || o->m_closed.load() ||
                o->m_state != GS_S_FIELD_MAP )
                continue;
            targets.push_back( o );
        }
        break;
    }
    case 1:     // CPT_PARTY -- party members + self
    {
        if( Party* p = GetParty() )
        {
            for( const auto& m : p->Members() )
            {
                Session* o = Session::FindById( (uint64_t)m.sessionID );
                if( o != nullptr && !o->m_closed.load() )
                    targets.push_back( o );
            }
        }
        break;
    }
    case 4:     // CPT_WHISPER -- target session (any field) + self echo
    {
        if( req.m_ToUnitUID != 0 )
        {
            std::lock_guard<std::mutex> lock( g_fieldMu );
            for( const auto& mapPair : g_fieldRegistry )
            {
                auto it = mapPair.second.find( req.m_ToUnitUID );
                if( it != mapPair.second.end() && it->second != nullptr &&
                    !it->second->m_closed.load() )
                {
                    targets.push_back( it->second );
                    break;
                }
            }
        }
        break;
    }
    default:    // SYSTEM/GUILD/MEGAPHONE/...: sender only for now
        break;
    }

    targets.push_back( this );
    for( Session* o : targets )
        o->SendEvent( out );

    KPacketOK ack{};
    ack.m_iOK = 0;
    KEvent ackOut;
    ackOut.SetData( PI_GS_USER, nullptr, EGS_CHAT_ACK, ack );
    SendEvent( ackOut );
}

// ---------------------------------------------------------------------------
// Phase 16: inventory space truth (PORTING D3/D7) -- declared here because
// TryA1StubAck (BUY) and HandleGetItem both precede the helper namespace;
// definitions live with InvSlotFromRow below.
namespace {
bool IsEnoughSpaceP16( const std::vector<UnitDB::ItemRow>& rows,
                       const std::map<int, int>& need );
struct InsertPlanP16
{
    struct Merge { int64_t uid; int cat; int slot; int qty; };
    struct NewRow { int cat; int slot; int qty; };
    std::vector<Merge> merges;
    std::vector<NewRow> news;
    int enchant = 0;
};
// Simulates the fill against `rows` (mutated even on failure -- callers
// discard the copy); all-or-nothing at the caller's plan/apply boundary.
bool PlanInsertP16( std::vector<UnitDB::ItemRow>& rows, int itemID, int qty,
                    int enchant, InsertPlanP16& plan );
bool ApplyInsertP16( UnitDB* db, int64_t charUID, int itemID,
                     const InsertPlanP16& plan,
                     std::vector<KInventoryItemInfo>& out );
} // namespace

// ---------------------------------------------------------------------------
// A1 stub ACKs -- the exe client registers AddServerPacket(<ACK>, timeout)
// before sending many REQs we do not implement; without a reply the flow
// stalls until timeout. Reply success-empty (layouts: wire8.h, verified
// against x2.exe PutInto chains). No game-state semantics: real feature
// handlers replace these case-by-case.
bool Session::TryA1StubAck( const KEvent& ev )
{
    switch( ev.m_usEventID )
    {
    case EGS_RECOMMEND_USER_REQ:
    {
        KEGS_RECOMMEND_USER_ACK ack{};
        ack.m_iOK = 0;
        ack.m_iRewardResurrectionStone = 0;
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_RECOMMEND_USER_ACK, ack );
        SendEvent( out );
        return true;
    }
    case EGS_UPDATE_QUEST_REQ:
    {
        KEGS_UPDATE_QUEST_ACK ack{};
        ack.m_iOK = 0;
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_UPDATE_QUEST_ACK, ack );
        SendEvent( out );
        return true;
    }
    case EGS_CHANGE_MAP_REQ:
    {
        KEGS_CHANGE_MAP_ACK ack{};
        ack.m_iOK = 0;
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_CHANGE_MAP_ACK, ack );
        SendEvent( out );
        return true;
    }
    case EGS_EQUIP_TITLE_REQ:
    {
        KEGS_EQUIP_TITLE_ACK ack{};
        ack.m_iOK = 0;
        ack.m_iTitleID = 0;
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_EQUIP_TITLE_ACK, ack );
        SendEvent( out );
        return true;
    }
    case EGS_NEW_USER_JOIN_REQ:
    {
        KEGS_NEW_USER_JOIN_ACK ack{};
        ack.m_iOK = 0;
        ack.m_iUserUID = m_accountUid;
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_NEW_USER_JOIN_ACK, ack );
        SendEvent( out );
        return true;
    }
    case EGS_WARP_BY_BUTTON_REQ:
    {
        KEGS_WARP_BY_BUTTON_ACK ack{};
        ack.m_iOK = 0;
        ack.m_iED = 0;
        ack.m_iWarpPointMapID = 0;
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_WARP_BY_BUTTON_ACK, ack );
        SendEvent( out );
        return true;
    }
    case EGS_SORT_CATEGORY_ITEM_REQ:
    {
        KEGS_SORT_CATEGORY_ITEM_ACK ack{};
        ack.m_iOK = 0;
        ack.m_iCategoryType = 0;
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_SORT_CATEGORY_ITEM_ACK, ack );
        SendEvent( out );
        return true;
    }
    case EGS_CHANGE_INVENTORY_SLOT_ITEM_REQ:
    {
        KEGS_CHANGE_INVENTORY_SLOT_ITEM_ACK ack{};
        // empty vec = no slots changed
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_CHANGE_INVENTORY_SLOT_ITEM_ACK, ack );
        SendEvent( out );
        return true;
    }

    // ---- Tier C: A1-flow real-payload stubs (wire8.h, exe chains) ----
    case EGS_TALK_WITH_NPC_REQ:
    {
        // village NPC dialog / tutorial chain (CX2TFieldNpc + CX2UIQuestNew)
        KQuestAck ack{};   // iOK=0, empty reward containers
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_TALK_WITH_NPC_ACK, ack );
        SendEvent( out );
        return true;
    }
    case EGS_QUEST_COMPLETE_REQ:
    {
        KEGS_QUEST_COMPLETE_ACK ack{};   // zeroed nested structs
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_QUEST_COMPLETE_ACK, ack );
        SendEvent( out );
        return true;
    }
    case EGS_GET_SKILL_REQ:
    {
        // GSUserGameCommon.cpp:4339-4417 -- learn-commit packet, not a skill
        // dump: VERIFY_STATE_REPEAT_FILTER(S_FIELD_MAP, S_ROOM); empty change
        // list -> ERR_SKILL_09; non-empty -> CheckGetNewSkill (templet-gated
        // learn path -- the rewrite has no NewSkillTempletVer2, so learn is
        // unsupported: ERR_SKILL_17 "not enough skill point", the closest
        // terminal code; PORTING.md Phase 8).
        if( !CheckState( "GET_SKILL", { GS_S_FIELD_MAP, GS_S_ROOM } ) )
            return true;   // original: no reply outside field/room
        KEGS_GET_SKILL_REQ req{};
        {
            KSerializer ks;
            ks.BeginReading( &ev.m_kbuff );
            bool parsed = ks.Get( req );
            ks.EndReading();
            if( !parsed ) return true;
        }
        KEGS_GET_SKILL_ACK ack{};
        ack.m_iOK = req.m_mapSkillList.empty() ? 190   // ERR_SKILL_09
                                               : 197;  // ERR_SKILL_17
        ack.m_iActiveSkillPageNumber = req.m_iActiveSkillPageNumber;
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_GET_SKILL_ACK, ack );
        SendEvent( out );
        return true;
    }
    case EGS_INIT_SKILL_TREE_REQ:
    {
        KEGS_INIT_SKILL_TREE_ACK ack{};
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_INIT_SKILL_TREE_ACK, ack );
        SendEvent( out );
        return true;
    }
    case EGS_CHANGE_SKILL_SLOT_REQ:
    {
        KEGS_CHANGE_SKILL_SLOT_ACK ack{};
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_CHANGE_SKILL_SLOT_ACK, ack );
        SendEvent( out );
        return true;
    }
    case EGS_SEARCH_UNIT_REQ:
    case EGS_WATCH_UNIT_REQ:
    case EGS_GET_CONNECTION_UNIT_INFO_REQ:
    {
        KEGS_SEARCH_UNIT_ACK ack{};   // zeroed KConnectionUnitInfo
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_SEARCH_UNIT_ACK, ack );
        SendEvent( out );
        return true;
    }
    case EGS_CHANGE_NICK_NAME_REQ:
    {
        // echo [iUnitUID][wstrNickName][bCheckOnly] with iOK=0
        KEGS_CHANGE_NICK_NAME_REQ req{};
        {
            KSerializer ks;
            ks.BeginReading( &ev.m_kbuff );
            bool ok = ks.Get( req );
            ks.EndReading();
            if( !ok ) req = KEGS_CHANGE_NICK_NAME_REQ{};
        }
        KEGS_CHANGE_NICK_NAME_ACK ack{};
        ack.m_iUnitUID    = req.m_iUnitUID;
        ack.m_wstrNickName = req.m_wstrNickName;
        ack.m_bCheckOnly  = req.m_bCheckOnly;
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_CHANGE_NICK_NAME_ACK, ack );
        SendEvent( out );
        return true;
    }
    case EGS_ENTRY_POINT_CHANGE_NICK_NAME_REQ:
    {
        // same ACK (no ENTRY_POINT ack id exists in the original either)
        KEGS_ENTRY_POINT_CHANGE_NICK_NAME_REQ req{};
        {
            KSerializer ks;
            ks.BeginReading( &ev.m_kbuff );
            bool ok = ks.Get( req );
            ks.EndReading();
            if( !ok ) req = KEGS_ENTRY_POINT_CHANGE_NICK_NAME_REQ{};
        }
        KEGS_CHANGE_NICK_NAME_ACK ack{};
        ack.m_iUnitUID    = req.m_iUnitUID;
        ack.m_wstrNickName = req.m_wstrNickName;
        ack.m_bCheckOnly  = req.m_bCheckOnly;
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_CHANGE_NICK_NAME_ACK, ack );
        SendEvent( out );
        return true;
    }
    case EGS_DELETE_UNIT_REQ:
    case EGS_ENTRY_POINT_DELETE_UNIT_REQ:
    {
        // echo the unit UID; the row is NOT deleted (UnitDB has no delete
        // yet) -- unblocks the dialog, char persists (documented stub).
        UidType unitUID = 0;
        if( ev.m_usEventID == EGS_ENTRY_POINT_DELETE_UNIT_REQ )
        {
            KEGS_ENTRY_POINT_DELETE_UNIT_REQ req{};
            KSerializer ks;
            ks.BeginReading( &ev.m_kbuff );
            bool ok = ks.Get( req );
            ks.EndReading();
            if( ok ) unitUID = req.m_iUnitUID;
        }
        else
        {
            KEGS_DELETE_UNIT_REQ req{};
            KSerializer ks;
            ks.BeginReading( &ev.m_kbuff );
            bool ok = ks.Get( req );
            ks.EndReading();
            if( ok ) unitUID = req.m_iUnitUID;
        }
        KEGS_DELETE_UNIT_ACK ack{};
        ack.m_iUnitUID = unitUID;
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_DELETE_UNIT_ACK, ack );
        SendEvent( out );
        return true;
    }
    case EGS_CHARACTER_LIST_REQ:
    {
        // real data: ServerSelect sends this before unit select
        // (CX2StateServerSelect::Handler_EGS_CHARACTER_LIST_REQ).
        KEGS_CHARACTER_LIST_ACK ack{};
        if( m_unitDB != nullptr )
        {
            std::vector<UnitDB::UnitRow> rows;
            m_unitDB->GetUnits( m_accountUid, rows );
            std::vector<KUnitInfo> units;
            units.reserve( rows.size() );
            for( const auto& row : rows )
                units.push_back( BuildUnitInfo( row ) );
            ack.m_mapServerGroupUnitSlot[0]    = 5;   // SGI_SOLES, 5 slots
            ack.m_mapServerGroupUnitInfo[0]    = std::move( units );
        }
        ack.m_strUserID = m_accountName;
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_CHARACTER_LIST_ACK, ack );
        SendEvent( out );
        return true;
    }

    // ---- Tier D: dungeon death / shop / item systems (wire8.h) ----
    case EGS_RESURRECT_TO_CONTINUE_DUNGEON_REQ:
    {
        KEGS_RESURRECT_TO_CONTINUE_DUNGEON_ACK ack{};   // iOK=0, stones 0
        KEvent out;
        out.SetData( PI_GS_USER, nullptr,
                     EGS_RESURRECT_TO_CONTINUE_DUNGEON_ACK, ack );
        SendEvent( out );
        m_die = false;   // RoomUser::SetDie(false) on resurrection
        return true;
    }
    case EGS_USER_UNIT_RE_BIRTH_POS_REQ:
    {
        KPacketOK ack{};   // no source struct; safest shape (see wire8.h)
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_USER_UNIT_RE_BIRTH_POS_ACK,
                     ack );
        SendEvent( out );
        return true;
    }
    case EGS_STOP_DUNGEON_CONTINUE_TIME_REQ:
    {
        KEGS_STOP_DUNGEON_CONTINUE_TIME_ACK ack{};
        ack.m_iOK = 0;
        KEvent out;
        out.SetData( PI_GS_USER, nullptr,
                     EGS_STOP_DUNGEON_CONTINUE_TIME_ACK, ack );
        SendEvent( out );
        return true;
    }
    case EGS_DUNGEON_SECRET_STAGE_ENTER_CHECK_REQ:
    {
        // honest answer: no secret stage in our dungeon scripts
        KEGS_DUNGEON_SECRET_STAGE_ENTER_CHECK_ACK ack{};
        ack.m_iOK = 0;
        ack.m_bCanEnterSecretStage = false;
        KEvent out;
        out.SetData( PI_GS_USER, nullptr,
                     EGS_DUNGEON_SECRET_STAGE_ENTER_CHECK_ACK, ack );
        SendEvent( out );
        return true;
    }
    case EGS_USE_DEFENCE_DUNGEON_QUICK_SLOT_REQ:
    {
        KEGS_USE_DEFENCE_DUNGEON_QUICK_SLOT_ACK ack{};
        KEvent out;
        out.SetData( PI_GS_USER, nullptr,
                     EGS_USE_DEFENCE_DUNGEON_QUICK_SLOT_ACK, ack );
        SendEvent( out );
        return true;
    }
    case EGS_USE_FINALITY_SKILL_REQ:
    {
        KEGS_USE_FINALITY_SKILL_ACK ack{};
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_USE_FINALITY_SKILL_ACK, ack );
        SendEvent( out );
        return true;
    }
    case EGS_START_CHECK_POWER_REQ:
    {
        KPacketOK ack{};
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_START_CHECK_POWER_ACK, ack );
        SendEvent( out );
        return true;
    }
    case EGS_CHECK_EXIST_MONSTER_UID_REQ:
    {
        KEGS_CHECK_EXIST_MONSTER_UID_ACK ack{};   // empty = all present
        KEvent out;
        out.SetData( PI_GS_USER, nullptr,
                     EGS_CHECK_EXIST_MONSTER_UID_ACK, ack );
        SendEvent( out );
        return true;
    }
    case EGS_INTRUDE_START_REQ:
    {
        // fail-fast: no intrude support (phantom room would desync)
        KEGS_INTRUDE_START_ACK ack{};
        ack.m_iOK = 1;
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_INTRUDE_START_ACK, ack );
        SendEvent( out );
        return true;
    }
    case EGS_QUICK_JOIN_REQ:
    {
        // fail-fast: no quick-join backend
        KEGS_QUICK_JOIN_ACK ack{};
        ack.m_iOK = 1;
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_QUICK_JOIN_ACK, ack );
        SendEvent( out );
        return true;
    }
    case EGS_BUY_ED_ITEM_REQ:
    {
        // GSUserInventory.cpp:91 BuyEDItem -> Inventory.cpp:5750
        // PrepareBuy: templet gate (ERR_BUY_ED_ITEM_05=151), npc-sell gate
        // (IsNpcSellEDItem -> 06=895, seller=0 skips it), price<0 -> 05,
        // total=price*qty, ED short -> 05, insert each (flat unit_items),
        // ED -= total. Deviations: no debug-ED cheat, DBE_BUY_ED_ITEM_REQ
        // is synchronous (PORTING Phase 9); slot caps + space gate landed
        // Phase 16 (IsEnoughSpaceP16 spends BaseSlotSize - occupied).
        KSerializer ks;
        ks.BeginReading( &ev.m_kbuff );
        KEGS_BUY_ED_ITEM_REQ req{};
        if( !ks.Get( req ) )
        {
            ks.EndReading();
            fprintf( stderr, "[sess %llu] BUY_ED_ITEM parse fail\n",
                     (unsigned long long)m_id );
            return true;
        }
        ks.EndReading();

        auto reply = [&]( int iOK, int ed ) {
            KEGS_BUY_ED_ITEM_ACK ack{};
            ack.m_iOK = iOK;
            ack.m_iED = ed;
            ack.m_iAPoint = 0;
            KEvent o;
            o.SetData( PI_GS_USER, nullptr, EGS_BUY_ED_ITEM_ACK, ack );
            SendEvent( o );
        };

        // KPacketGetMyUnitInfo ED snapshot (trade-style read-modify-write)
        UnitDB::UnitRow row;
        if( m_unitDB == nullptr ||
            !m_unitDB->GetUnit( m_charUID, m_loggedInUid, row ) )
        {
            reply( 151, 0 );   // ERR_BUY_ED_ITEM_05
            return true;
        }
        int iOK = 0;
        int64_t total = 0;
        std::vector<std::pair<int, int>> buys;   // itemID -> count
        for( const auto& kv : req.m_mapItem )
        {
            const Phase9::ItemTemplet* t = Phase9::FindItem( kv.first );
            if( t == nullptr || kv.second <= 0 )
            {
                iOK = 151;   // ERR_BUY_ED_ITEM_05
                break;
            }
            if( !req.m_bDebug && !Phase9::IsNpcSellEDItem( kv.first ) )
            {
                iOK = 895;   // ERR_BUY_ED_ITEM_06 (seller=0 skips the gate)
                break;
            }
            if( t->price < 0 )
            {
                iOK = 151;
                break;
            }
            // Inventory.cpp:5888: iTotalED += bDebug ? 0 : price * qty
            // (m_bDebug is the original GM-client cheat flag -- honored
            // exactly as the server does).
            total += req.m_bDebug ? 0
                                  : static_cast<int64_t>( t->price ) * kv.second;
            buys.push_back( { kv.first, kv.second } );
        }
        if( iOK == 0 && ( total > row.ed || total < 0 ) )
            iOK = 151;   // not enough ED (GetED() < iTotalED || iTotalED < 0)
        if( iOK != 0 )
        {
            reply( iOK, static_cast<int>( row.ed ) );
            return true;
        }

        // Phase 16: PrepareBuy space gate (Inventory.cpp:5916 ->
        // IsEnoughSpaceExist :1458) then the ACTIVE insert walk (the
        // SERV_AUTOMATICALLY_REGISTER copy-walk is flag-OFF; #else at
        // :6008): count = UNITS -- merge into existing stacks first,
        // remainder -> rows of min(rem, templet.quantity) (ENDURANCE: one
        // qty-1 row per unit). Plan every line before mutating, then
        // apply (original mutates inside PrepareBuy before the charge;
        // plan/apply keeps the buy atomic on slot exhaustion).
        std::vector<UnitDB::ItemRow> rows;
        if( m_unitDB == nullptr ||
            !m_unitDB->GetUnitItems( m_charUID, rows ) )
        {
            reply( 151, static_cast<int>( row.ed ) );
            return true;
        }
        std::map<int, int> need;
        for( const auto& b : buys )
            need[b.first] += b.second;
        if( !IsEnoughSpaceP16( rows, need ) )
        {
            reply( 151, static_cast<int>( row.ed ) );   // ERR_BUY_ED_ITEM_05
            return true;
        }
        std::vector<InsertPlanP16> plans;
        for( const auto& b : buys )
        {
            InsertPlanP16 p;
            if( !PlanInsertP16( rows, b.first, b.second, 0, p ) )
            {
                reply( 151, static_cast<int>( row.ed ) );
                return true;
            }
            plans.push_back( p );
        }
        std::vector<KInventoryItemInfo> inserted;
        for( size_t i = 0; i < buys.size(); ++i )
        {
            if( !ApplyInsertP16( m_unitDB, m_charUID, buys[i].first,
                                 plans[i], inserted ) )
            {
                reply( 151, static_cast<int>( row.ed ) );
                return true;
            }
        }

        const int64_t newED = row.ed - total;
        if( !m_unitDB->SetUnitED( m_charUID, m_loggedInUid, newED ) )
        {
            reply( 151, static_cast<int>( row.ed ) );
            return true;
        }
        KEGS_BUY_ED_ITEM_ACK ack{};
        ack.m_iOK = 0;
        ack.m_iED = static_cast<int>( newED );
        ack.m_iAPoint = 0;
        ack.m_vecInventorySlotInfo = inserted;
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_BUY_ED_ITEM_ACK, ack );
        SendEvent( out );
        fprintf( stderr, "[sess %llu] BUY_ED_ITEM ok items=%d total=%lld ed=%lld->%lld\n",
                 (unsigned long long)m_id, (int)inserted.size(),
                 (long long)total, (long long)row.ed, (long long)newED );
        return true;
    }
    case EGS_SELL_ED_ITEM_REQ:
    {
        KEGS_SELL_ED_ITEM_ACK ack{};
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_SELL_ED_ITEM_ACK, ack );
        SendEvent( out );
        return true;
    }
    case EGS_CHECK_BALANCE_REQ:
    {
        KEGS_CHECK_BALANCE_ACK ack{};   // balance 0 = "broke" -> shop blocks
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_CHECK_BALANCE_ACK, ack );
        SendEvent( out );
        return true;
    }
    case EGS_CHECK_SUM_REQ:
    {
        KEGS_CHECK_SUM_ACK ack{};
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_CHECK_SUM_ACK, ack );
        SendEvent( out );
        return true;
    }
    case EGS_OPEN_RANDOM_ITEM_REQ:
    {
        KEGS_OPEN_RANDOM_ITEM_ACK ack{};   // empty cube roll
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_OPEN_RANDOM_ITEM_ACK, ack );
        SendEvent( out );
        return true;
    }
    // Phase 13: EGS_DELETE_ITEM_REQ / EGS_REPAIR_ITEM_REQ moved from these
    // stubs to real Dispatch handlers (HandleDeleteItem / HandleRepairItem).
    case EGS_GET_TEMP_ITEM_REQ:
    {
        KEGS_GET_TEMP_ITEM_ACK ack{};
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_GET_TEMP_ITEM_ACK, ack );
        SendEvent( out );
        return true;
    }
    case EGS_DELETE_TEMP_ITEM_REQ:
    {
        KEGS_DELETE_TEMP_ITEM_ACK ack{};
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_DELETE_TEMP_ITEM_ACK, ack );
        SendEvent( out );
        return true;
    }
    case EGS_2013_EVENT_MISSION_COMPLETE_REQ:
    {
        KEGS_2013_EVENT_MISSION_COMPLETE_ACK ack{};
        KEvent out;
        out.SetData( PI_GS_USER, nullptr,
                     EGS_2013_EVENT_MISSION_COMPLETE_ACK, ack );
        SendEvent( out );
        return true;
    }

    case EGS_2014_EVENT_MISSION_COMPLETE_REQ:
    {
        KPacketOK ack{};
        KEvent out;
        out.SetData( PI_GS_USER, nullptr,
                     EGS_2014_EVENT_MISSION_COMPLETE_ACK, ack );
        SendEvent( out );
        return true;
    }

    // ---- Tier E: room-lobby / social / skill-page / crafting / ranking
    //         (wire8.h, exe chains; success-empty unless noted) ----
    case EGS_CHANGE_TEAM_REQ:   // room team change
    {
        KEGS_CHANGE_TEAM_ACK ack{};
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_CHANGE_TEAM_ACK, ack );
        SendEvent( out );
        return true;
    }
    case EGS_PVP_REMATCH_REQ:   // pvp rematch
    {
        KEGS_PVP_REMATCH_ACK ack{};
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_PVP_REMATCH_ACK, ack );
        SendEvent( out );
        return true;
    }
    case EGS_CHANGE_SLOT_OPEN_REQ:   // room slot open
    {
        KEGS_CHANGE_SLOT_OPEN_ACK ack{};
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_CHANGE_SLOT_OPEN_ACK, ack );
        SendEvent( out );
        return true;
    }
    case EGS_CHANGE_PVP_ROOM_NAME_REQ:   // wstr first per exe
    {
        KEGS_CHANGE_PVP_ROOM_NAME_ACK ack{};
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_CHANGE_PVP_ROOM_NAME_ACK, ack );
        SendEvent( out );
        return true;
    }
    case EGS_CHANGE_PVP_ROOM_PUBLIC_REQ:   // bPublic first per exe
    {
        KEGS_CHANGE_PVP_ROOM_PUBLIC_ACK ack{};
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_CHANGE_PVP_ROOM_PUBLIC_ACK, ack );
        SendEvent( out );
        return true;
    }
    case EGS_USE_MEGAPHONE_REQ:   // empty vec
    {
        KEGS_USE_MEGAPHONE_ACK ack{};
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_USE_MEGAPHONE_ACK, ack );
        SendEvent( out );
        return true;
    }
    case EGS_REQUEST_FRIEND_REQ:   // friend request
    {
        KEGS_REQUEST_FRIEND_ACK ack{};
        ack.m_iUnitUID = 0;
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_REQUEST_FRIEND_ACK, ack );
        SendEvent( out );
        return true;
    }
    case EGS_ACCEPT_FRIEND_REQ:   // friend accept
    {
        KEGS_ACCEPT_FRIEND_ACK ack{};
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_ACCEPT_FRIEND_ACK, ack );
        SendEvent( out );
        return true;
    }
    case EGS_DELETE_FRIEND_REQ:   // friend delete
    {
        KEGS_DELETE_FRIEND_ACK ack{};
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_DELETE_FRIEND_ACK, ack );
        SendEvent( out );
        return true;
    }
    case EGS_DENY_FRIEND_REQ:   // friend deny
    {
        KEGS_DENY_FRIEND_ACK ack{};
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_DENY_FRIEND_ACK, ack );
        SendEvent( out );
        return true;
    }
    case EGS_UPDATE_COMMUNITY_OPTION_REQ:   // deny options echo zeros
    {
        KEGS_UPDATE_COMMUNITY_OPTION_ACK ack{};
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_UPDATE_COMMUNITY_OPTION_ACK, ack );
        SendEvent( out );
        return true;
    }
    case EGS_COMMUNITY_USER_LIST_REQ:   // empty list (paging 0)
    {
        KEGS_COMMUNITY_USER_LIST_ACK ack{};
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_COMMUNITY_USER_LIST_ACK, ack );
        SendEvent( out );
        return true;
    }
    case EGS_TUTORIAL_STUDENT_LIST_REQ:   // empty list
    {
        KEGS_TUTORIAL_STUDENT_LIST_ACK ack{};
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_TUTORIAL_STUDENT_LIST_ACK, ack );
        SendEvent( out );
        return true;
    }
    case EGS_RESET_SKILL_REQ:   // skill reset
    {
        KEGS_RESET_SKILL_ACK ack{};
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_RESET_SKILL_ACK, ack );
        SendEvent( out );
        return true;
    }
    case EGS_EXPAND_SKILL_PAGE_REQ:   // skill page expand
    {
        KEGS_EXPAND_SKILL_PAGE_ACK ack{};
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_EXPAND_SKILL_PAGE_ACK, ack );
        SendEvent( out );
        return true;
    }
    case EGS_DECIDE_TO_USE_THIS_SKILL_PAGE_REQ:   // skill page decide
    {
        KEGS_DECIDE_TO_USE_THIS_SKILL_PAGE_ACK ack{};
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_DECIDE_TO_USE_THIS_SKILL_PAGE_ACK, ack );
        SendEvent( out );
        return true;
    }
    case EGS_GET_NEXT_SKILL_PAGE_ED_REQ:   // = GET_NEXT_BANK_ED {iOK,iED}
    {
        KEGS_GET_NEXT_SKILL_PAGE_ED_ACK ack{};
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_GET_NEXT_SKILL_PAGE_ED_ACK, ack );
        SendEvent( out );
        return true;
    }
    case EGS_REG_SKILL_NOTE_MEMO_REQ:   // skill note memo
    {
        KEGS_REG_SKILL_NOTE_MEMO_ACK ack{};
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_REG_SKILL_NOTE_MEMO_ACK, ack );
        SendEvent( out );
        return true;
    }
    // Phase 13: EGS_ENCHANT_ITEM_REQ moved from this stub to the real
    // Dispatch handler (HandleEnchantItem).
    // Phase 14: SEAL / UNSEAL / IDENTIFY moved to HandleSealItem,
    // HandleUnsealItem, HandleIdentifyItem.
    case EGS_RESOLVE_ITEM_REQ:   // resolve
    {
        KEGS_RESOLVE_ITEM_ACK ack{};
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_RESOLVE_ITEM_ACK, ack );
        SendEvent( out );
        return true;
    }
    // Phase 14: ITEM_EVALUATE / RESTORE_ITEM / RESTORE_ITEM_EVALUATE
    // moved to HandleItemEvaluate / HandleRestoreItem /
    // HandleRestoreItemEvaluate.
    case EGS_ITEM_EXTRACT_REQ:   // extract (vec before map)
    {
        KEGS_ITEM_EXTRACT_ACK ack{};
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_ITEM_EXTRACT_ACK, ack );
        SendEvent( out );
        return true;
    }
    case EGS_ITEM_MANUFACTURE_REQ:   // manufacture (map, iED, vec)
    {
        KEGS_ITEM_MANUFACTURE_ACK ack{};
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_ITEM_MANUFACTURE_ACK, ack );
        SendEvent( out );
        return true;
    }
    case EGS_ITEM_CONVERT_REQ:   // convert
    {
        KEGS_ITEM_CONVERT_ACK ack{};
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_ITEM_CONVERT_ACK, ack );
        SendEvent( out );
        return true;
    }
    case EGS_ATTRIB_ENCHANT_ITEM_REQ:   // attrib enchant
    {
        KEGS_ATTRIB_ENCHANT_ITEM_ACK ack{};
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_ATTRIB_ENCHANT_ITEM_ACK, ack );
        SendEvent( out );
        return true;
    }
    case EGS_ATTRIB_ATTACH_ITEM_REQ:   // attrib attach
    {
        KEGS_ATTRIB_ATTACH_ITEM_ACK ack{};
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_ATTRIB_ATTACH_ITEM_ACK, ack );
        SendEvent( out );
        return true;
    }
    case EGS_ENCHANT_ATTACH_ITEM_REQ:   // enchant attach
    {
        KEGS_ENCHANT_ATTACH_ITEM_ACK ack{};
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_ENCHANT_ATTACH_ITEM_ACK, ack );
        SendEvent( out );
        return true;
    }
    // Phase 14: SOCKET_EXPAND_ITEM moved to HandleSocketExpand.
    case EGS_GET_WISH_LIST_REQ:   // wish list (map only, no iOK)
    {
        KEGS_GET_WISH_LIST_ACK ack{};
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_GET_WISH_LIST_ACK, ack );
        SendEvent( out );
        return true;
    }
    case EGS_MODIFY_WISH_LIST_REQ:   // wish modify
    {
        KEGS_MODIFY_WISH_LIST_ACK ack{};
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_MODIFY_WISH_LIST_ACK, ack );
        SendEvent( out );
        return true;
    }
    case EGS_GET_RANKING_INFO_REQ:   // ranking (no iOK, 6 empty vecs)
    {
        KEGS_GET_RANKING_INFO_ACK ack{};
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_GET_RANKING_INFO_ACK, ack );
        SendEvent( out );
        return true;
    }
    case EGS_CREATE_TC_ROOM_REQ:   // TC room create FAIL
    {
        KEGS_CREATE_TC_ROOM_ACK ack{};
        ack.m_iOK = 1;   // fail-fast: no TC room backend
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_CREATE_TC_ROOM_ACK, ack );
        SendEvent( out );
        return true;
    }
    case EGS_END_TC_GAME_REQ:   // TC game end
    {
        KEGS_END_TC_GAME_ACK ack{};
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_END_TC_GAME_ACK, ack );
        SendEvent( out );
        return true;
    }

    // ---- Tier F: channel-change / dungeon-result / field-NPC / misc ----
    case EGS_CONNECT_CHANNEL_CHANGE_REQ:
    {
        // real-ish fill: current channel/udp + cached account info
        // (the client re-applies connect+verify state from this ACK)
        KEGS_CONNECT_CHANNEL_CHANGE_ACK ack{};
        ack.m_iOK = 0;
        ack.m_kConnectAck.m_iOK       = 0;
        ack.m_kConnectAck.m_UDPPort   = m_udpPort;
        ack.m_kConnectAck.m_iChannelID = m_channelID;
        ack.m_kVerifyAccountAck.m_iOK = 0;
        ack.m_kVerifyAccountAck.m_kAccountInfo = m_accountInfo;
        ack.m_kChangeUserInfo.m_nUnitSlot = 5;   // TWHK slot count
        KEvent out;
        out.SetData( PI_GS_USER, nullptr,
                     EGS_CONNECT_CHANNEL_CHANGE_ACK, ack );
        SendEvent( out );
        return true;
    }
    case EGS_ITEM_EXCHANGE_REQ:
    {
        KEGS_ITEM_EXCHANGE_ACK ack{};
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_ITEM_EXCHANGE_ACK, ack );
        SendEvent( out );
        return true;
    }
    case EGS_AGREE_HACK_USER_REQ:
    {
        KEGS_AGREE_HACK_USER_ACK ack{};   // HUT_NORMAL
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_AGREE_HACK_USER_ACK, ack );
        SendEvent( out );
        return true;
    }
    case EGS_FORCED_EXIT_VOTE_REQ:
    {
        KEGS_FORCED_EXIT_VOTE_ACK ack{};   // uid first, then iOK
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_FORCED_EXIT_VOTE_ACK, ack );
        SendEvent( out );
        return true;
    }
    case EGS_BAN_USER_REQ:
    {
        KPacketOK ack{};
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_BAN_USER_ACK, ack );
        SendEvent( out );
        return true;
    }
    case EGS_SELECT_REWARD_BOX_REQ:
    {
        KEGS_SELECT_REWARD_BOX_ACK ack{};
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_SELECT_REWARD_BOX_ACK, ack );
        SendEvent( out );
        return true;
    }
    case EGS_START_REWARD_BOX_SELECT_REQ:
    {
        KPacketOK ack{};
        KEvent out;
        out.SetData( PI_GS_USER, nullptr,
                     EGS_START_REWARD_BOX_SELECT_ACK, ack );
        SendEvent( out );
        return true;
    }
    case EGS_AUTO_PARTY_DUNGEON_GAME_REQ:
    {
        KEGS_AUTO_PARTY_DUNGEON_GAME_ACK ack{};
        KEvent out;
        out.SetData( PI_GS_USER, nullptr,
                     EGS_AUTO_PARTY_DUNGEON_GAME_ACK, ack );
        SendEvent( out );
        return true;
    }
    case EGS_USER_COMMUNITY_SURVEY_NEW_REQ:
    {
        KEGS_USER_COMMUNITY_SURVEY_NEW_ACK ack{};   // uid, tab, iOK
        KEvent out;
        out.SetData( PI_GS_USER, nullptr,
                     EGS_USER_COMMUNITY_SURVEY_NEW_ACK, ack );
        SendEvent( out );
        return true;
    }
    case EGS_CHECK_TIME_EVENT_COMPLETE_REQ:
    {
        KEGS_CHECK_TIME_EVENT_COMPLETE_ACK ack{};
        KEvent out;
        out.SetData( PI_GS_USER, nullptr,
                     EGS_CHECK_TIME_EVENT_COMPLETE_ACK, ack );
        SendEvent( out );
        return true;
    }
    case EGS_SUPPORT_MATERIAL_EVENT_TIME_REQ:
    {
        KEGS_SUPPORT_MATERIAL_EVENT_TIME_ACK ack{};
        ack.m_bActive = false;   // event not running
        KEvent out;
        out.SetData( PI_GS_USER, nullptr,
                     EGS_SUPPORT_MATERIAL_EVENT_TIME_ACK, ack );
        SendEvent( out );
        return true;
    }
    case EGS_GET_ADVERTISEMENT_EVENT_REQ:
    {
        KEGS_GET_ADVERTISEMENT_EVENT_ACK ack{};   // empty URL list
        KEvent out;
        out.SetData( PI_GS_USER, nullptr,
                     EGS_GET_ADVERTISEMENT_EVENT_ACK, ack );
        SendEvent( out );
        return true;
    }
    case EGS_ALL_COMPLETED_QUEST_COMPLETE_REQ:
    {
        KEGS_ALL_COMPLETED_QUEST_COMPLETE_ACK ack{};
        KEvent out;
        out.SetData( PI_GS_USER, nullptr,
                     EGS_ALL_COMPLETED_QUEST_COMPLETE_ACK, ack );
        SendEvent( out );
        return true;
    }
    default:
        break;
    }

    // Tier A: ACK typedef'd to KPacketOK -> {m_iOK = 0}.
    static const struct { unsigned short req; unsigned short ack; } kStubOk[] = {
        { EGS_ADMIN_CHANGE_AUTH_LEVEL_REQ, EGS_ADMIN_CHANGE_AUTH_LEVEL_ACK },
        { EGS_ADMIN_CHANGE_COUPLE_DATE_REQ, EGS_ADMIN_CHANGE_COUPLE_DATE_ACK },
        { EGS_ADMIN_CHANGE_ED_REQ, EGS_ADMIN_CHANGE_ED_ACK },
        { EGS_ADMIN_INIT_SKILL_TREE_REQ, EGS_ADMIN_INIT_SKILL_TREE_ACK },
        { EGS_ADMIN_KICK_USER_REQ, EGS_ADMIN_KICK_USER_ACK },
        { EGS_APPLY_COUPON_REQ, EGS_APPLY_COUPON_ACK },
        { EGS_APPLY_JOIN_GUILD_REQ, EGS_APPLY_JOIN_GUILD_ACK },
        { EGS_BATTLE_FIELD_NPC_LOAD_COMPLETE_REQ, EGS_BATTLE_FIELD_NPC_LOAD_COMPLETE_ACK },
        { EGS_BOSS_FIELD_INTRUDE_RESTRICTION_REQ, EGS_BOSS_FIELD_INTRUDE_RESTRICTION_ACK },
        { EGS_BREAK_PERSONAL_SHOP_REQ, EGS_BREAK_PERSONAL_SHOP_ACK },
        { EGS_BREAK_UP_REQ, EGS_BREAK_UP_ACK },
        { EGS_BUY_PERSONAL_SHOP_ITEM_REQ, EGS_BUY_PERSONAL_SHOP_ITEM_ACK },
        { EGS_CALL_MY_LOVER_REQ, EGS_CALL_MY_LOVER_ACK },
        { EGS_CANCEL_AUTO_PARTY_MAKING_REQ, EGS_CANCEL_AUTO_PARTY_MAKING_ACK },
        { EGS_CANCEL_MATCH_MAKING_REQ, EGS_CANCEL_MATCH_MAKING_ACK },
        { EGS_CHANGE_GUILD_MESSAGE_REQ, EGS_CHANGE_GUILD_MESSAGE_ACK },
        { EGS_CHANGE_LOVE_WORD_REQ, EGS_CHANGE_LOVE_WORD_ACK },
        { EGS_CHANGE_PITIN_REQ, EGS_CHANGE_PITIN_ACK },
        { EGS_CHANGE_PLAY_TIME_LIMIT_REQ, EGS_CHANGE_PLAY_TIME_LIMIT_ACK },
        { EGS_CHANGE_PVP_ITEMMODE_REQ, EGS_CHANGE_PVP_ITEMMODE_ACK },
        { EGS_CHANGE_SECOND_SECURITY_PW_REQ, EGS_CHANGE_SECOND_SECURITY_PW_ACK },
        { EGS_CHANGE_WINNING_NUM_KILL_REQ, EGS_CHANGE_WINNING_NUM_KILL_ACK },
        { EGS_CHAT_OPTION_INFO_WRITE_REQ, EGS_CHAT_OPTION_INFO_WRITE_ACK },
        { EGS_CHECK_CHANNEL_CHANGE_REQ, EGS_CHECK_CHANNEL_CHANGE_ACK },
        { EGS_COMPARE_SECOND_SECURITY_PW_REQ, EGS_COMPARE_SECOND_SECURITY_PW_ACK },
        { EGS_CREATE_SECOND_SECURITY_REQ, EGS_CREATE_SECOND_SECURITY_ACK },
        { EGS_DELETE_APPLY_JOIN_GUILD_REQ, EGS_DELETE_APPLY_JOIN_GUILD_ACK },
        { EGS_DELETE_SECOND_SECURITY_REQ, EGS_DELETE_SECOND_SECURITY_ACK },
        { EGS_DELETE_SECOND_SECURITY_VERIFY_REQ, EGS_DELETE_SECOND_SECURITY_VERIFY_ACK },
        { EGS_DEL_TUTORIAL_REQ, EGS_DEL_TUTORIAL_ACK },
        { EGS_DISBAND_GUILD_REQ, EGS_DISBAND_GUILD_ACK },
        { EGS_GET_GUILD_SKILL_REQ, EGS_GET_GUILD_SKILL_ACK },
        { EGS_INVITE_GUILD_REPLY_REQ, EGS_INVITE_GUILD_REPLY_ACK },
        { EGS_JOIN_FIELD_CHANNEL_CHANGE_REQ, EGS_JOIN_FIELD_CHANNEL_CHANGE_ACK },
        { EGS_KEYBOARD_MAPPING_INFO_WRITE_REQ, EGS_KEYBOARD_MAPPING_INFO_WRITE_ACK },
        { EGS_KNM_INVITE_REQ, EGS_KNM_INVITE_ACK },
        { EGS_LEAVE_GAME_REQ, EGS_LEAVE_GAME_ACK },
        { EGS_LEAVE_PERSONAL_SHOP_REQ, EGS_LEAVE_PERSONAL_SHOP_ACK },
        { EGS_LEAVE_SQUARE_REQ, EGS_LEAVE_SQUARE_ACK },
        { EGS_LEAVE_WEDDING_HALL_REQ, EGS_LEAVE_WEDDING_HALL_ACK },
        { EGS_NEW_QUEST_REQ, EGS_NEW_QUEST_ACK },
        { EGS_PVP_NPC_UNIT_INFO_TO_SERVER_REQ, EGS_PVP_NPC_UNIT_INFO_TO_SERVER_ACK },
        { EGS_PVP_NPC_UNIT_RE_BIRTH_POS_REQ, EGS_PVP_NPC_UNIT_RE_BIRTH_POS_ACK },
        { EGS_PVP_PARTY_CHANGE_MATCH_INFO_REQ, EGS_PVP_PARTY_CHANGE_MATCH_INFO_ACK },
        { EGS_REQUEST_MATCH_MAKING_REQ, EGS_REQUEST_MATCH_MAKING_ACK },
        { EGS_REQUEST_TUTORIAL_REQ, EGS_REQUEST_TUTORIAL_ACK },
        { EGS_SET_TC_REMAINING_TIME_REQ, EGS_SET_TC_REMAINING_TIME_ACK },
        { EGS_STATE_CHANGE_GAME_INTRUDE_REQ, EGS_STATE_CHANGE_GAME_INTRUDE_ACK },
        { EGS_STOP_SALE_PSHOP_AGENCY_REQ, EGS_STOP_SALE_PSHOP_AGENCY_ACK },
        { EGS_SYNC_BATTLE_FIELD_DAMAGED_MAP_REQ, EGS_SYNC_BATTLE_FIELD_DAMAGED_MAP_ACK },
        { EGS_NPC_UNIT_CREATE_REQ, EGS_NPC_UNIT_CREATE_ACK },
    };
    for( const auto& e : kStubOk )
    {
        if( ev.m_usEventID == e.req )
        {
            KPacketOK ack{};
            ack.m_iOK = 0;
            KEvent out;
            out.SetData( PI_GS_USER, nullptr, e.ack, ack );
            SendEvent( out );
            return true;
        }
    }
    return false;
}

void Session::Dispatch( KEvent& ev )
{
    // Phase 7: ChannelServer connections live in their own event space
    // (ChannelUser.cpp dispatch) -- no GS FSM involvement.
    if( m_role == Role::Channel )
    {
        DispatchChannel( ev );
        return;
    }
    m_curReq = ev.m_usEventID;

    switch( ev.m_usEventID )
    {
    case E_HEART_BEAT:
        break;

    case E_ACCEPT_CONNECTION_NOT:
        break;

    case EGS_CONNECT_REQ:
        HandleConnectReq( ev );
        break;

    case EGS_VERIFY_ACCOUNT_REQ:
        HandleVerifyAccountReq( ev );
        break;

    // ---- Phase 3: 進村鏈 (GSUserSession/GSUserGameCommon/GSUserField) ----
    case EGS_STATE_CHANGE_SERVER_SELECT_REQ:  // :2002
        HandleStateChangeServerSelect( ev );
        break;
    case EGS_CURRENT_TIME_REQ:               // GSUserGameCommon:6232
        HandleCurrentTime( ev );
        break;
    case EGS_GET_SERVER_SET_DATA_REQ:        // GSUserSession:2086
        HandleGetServerSetData( ev );
        break;
    case EGS_SELECT_SERVER_SET_REQ:          // GSUserSession:2166
        HandleSelectServerSet( ev );
        break;
    case EGS_GET_CHANNEL_LIST_REQ:           // GSUserSession:3464 (S_FIELD_MAP)
    case EGS_ENTRY_POINT_GET_CHANNEL_LIST_REQ:   // :3480 (no state gate)
        HandleChannelList( ev );
        break;
    case EGS_MY_UNIT_AND_INVENTORY_INFO_LIST_REQ:  // GSUserGameCommon:106
        HandleMyUnitList( ev );
        break;
    case EGS_CREATE_UNIT_REQ:                // GSUserGameCommon:324
        HandleCreateUnit( ev );
        break;
    case EGS_ENTRY_POINT_CHECK_NICK_NAME_REQ:     // :10836
        HandleEntryPointCheckNick( ev );
        break;
    case EGS_CHECK_NICK_NAME_REQ:                 // plain variant (char-create UI)
        HandleCheckNickName( ev );
        break;
    case EGS_GET_CREATE_UNIT_TODAY_COUNT_REQ:     // :10929
        HandleCreateTodayCount( ev );
        break;
    case EGS_SELECT_UNIT_REQ:                // GSUserGameCommon:805
        HandleSelectUnit( ev );
        break;
    case EGS_GET_MY_INVENTORY_REQ:           // GSUserGameCommon:1158
        HandleGetMyInventory( ev );
        break;
    case EGS_CHANGE_INVENTORY_SLOT_ITEM_REQ: // GSUserInventory.cpp:760
        HandleChangeInventorySlotItem( ev );
        break;
    case EGS_SOCKET_ITEM_REQ:               // GSUserInventory.cpp:3523
        HandleSocketItem( ev );
        break;
    // Phase 13: item lifecycle (GSUserInventory.cpp)
    case EGS_DELETE_ITEM_REQ:               // GSUserInventory.cpp:1145
        HandleDeleteItem( ev );
        break;
    case EGS_REPAIR_ITEM_REQ:               // GSUserInventory.cpp:1476
        HandleRepairItem( ev );
        break;
    case EGS_ENCHANT_ITEM_REQ:              // GSUserInventory.cpp:3115
        HandleEnchantItem( ev );
        break;
    case EGS_STATE_CHANGE_FIELD_REQ:         // GSUserField:42
        HandleStateChangeField( ev );
        break;
    case EGS_FIELD_LOADING_COMPLETE_REQ:     // GSUserField:395
        HandleFieldLoadingComplete( ev );
        break;
    case EGS_DISCONNECT_FOR_SERVER_SELECT_REQ:    // GSUserSession:3510
        HandleDisconnectForServerSelect( ev );
        break;
    case EGS_DISCONNECT_FOR_CHANNEL_CHANGE_REQ:   // EventID_Client.h:1004 (id-only)
        HandleDisconnectForChannelChange( ev );
        break;

    // fire-and-forget client pushes: accept, no reply
    case EGS_CHAT_REQ:                       // ClientPacket.h:680 -> CHAT_NOT
        HandleChat( ev );
        break;
    case EGS_FIELD_UNIT_SYNC_DATA_NOT:       // GSUserField:691
        FieldSyncRelay( ev );                // Phase 6: -> peers as BROAD_NOT
        break;
    case EGS_UPDATE_PLAY_STATUS_NOT:         // sent on STATE_CHANGE ACK
        break;

    // ---- Phase 4: 地牢一局遊 (GSUserRoomCommon / GSUserDungeon) ----
    case EGS_CREATE_ROOM_REQ:                // GSUserRoomCommon.cpp:51
        HandleCreateRoom( ev );
        break;
    case EGS_CREATE_TUTORIAL_ROOM_REQ:       // GSUserRoomCommon.cpp:260
        HandleCreateTutorialRoom( ev );
        break;
    case EGS_JOIN_ROOM_REQ:                  // GSUserRoomCommon.cpp:449
        HandleJoinRoom( ev );
        break;
    case EGS_LEAVE_ROOM_REQ:                 // GSUserRoomCommon.cpp:853
        HandleLeaveRoom( ev );
        break;
    case EGS_CHANGE_READY_REQ:               // ready -> start gate
        HandleChangeReady( ev );
        break;
    case EGS_STATE_CHANGE_GAME_START_REQ:    // GSUserRoomCommon.cpp:1114
        HandleGameStart( ev );
        break;
    case EGS_GAME_LOADING_REQ:               // GSUserRoomCommon.cpp:1259
        HandleGameLoading( ev );
        break;
    case EGS_MY_USER_UNIT_INFO_TO_SERVER_REQ: // GSUserRoomCommon.cpp:1787
        HandleMyUserInfoToServer( ev );
        break;
    case EGS_DUNGEON_PLAY_INFO_TO_SERVER_NOT: // GSUserDungeon.cpp:63
        HandleDungeonPlayInfoNot( ev );
        break;
    case EGS_DUNGEON_STAGE_LOAD_REQ:         // GSUserDungeon.cpp:70
        HandleStageLoad( ev );
        break;
    case EGS_DUNGEON_STAGE_LOAD_COMPLETE_REQ: // GSUserDungeon.cpp:107
        HandleStageLoadComplete( ev );
        break;
    case EGS_DUNGEON_SUB_STAGE_OPEN_REQ:     // GSUserDungeon.cpp:184
        HandleSubStageOpen( ev );
        break;
    case EGS_DUNGEON_SUB_STAGE_GO_NEXT_REQ:  // GSUserDungeon.cpp:213
        HandleSubStageGoNext( ev );
        break;
    case EGS_DUNGEON_SUB_STAGE_LOAD_COMPLETE_REQ: // GSUserDungeon.cpp:242
        HandleSubStageLoadComplete( ev );
        break;
    case EGS_DUNGEON_SUB_STAGE_CLEAR_REQ:    // DungeonRoom.cpp:5470
        HandleSubStageClear( ev );
        break;
    case EGS_DUNGEON_KILLALLNPC_CHECK_REQ:   // dungeon end (SendID)
        HandleKillAllNpcCheck( ev );
        break;
    case EGS_END_GAME_REQ:                   // GSUserRoomCommon.cpp:1487
        HandleEndGame( ev );
        break;
    case EGS_STATE_CHANGE_RESULT_REQ:        // GSUserRoomCommon.cpp:1566
        HandleStateChangeResult( ev );
        break;
    case EGS_RESULT_SUCCESS_REQ:             // result screen done
        HandleResultSuccess( ev );
        break;
    case EGS_NPC_UNIT_CREATE_REQ:            // GSUserRoomCommon.cpp:1826
        HandleNpcUnitCreate( ev );
        break;
    case EGS_NPC_UNIT_DIE_REQ:               // GSUserRoomCommon.cpp:1875
        HandleNpcUnitDie( ev );
        break;
    case EGS_USER_UNIT_DIE_REQ:              // GSUserRoomCommon.cpp:1675
        HandleUserUnitDie( ev );
        break;
    case EGS_GET_ITEM_REQ:                   // GSUserRoomCommon.cpp:2530
        HandleGetItem( ev );
        break;
    case EGS_GET_TEMP_ITEM_REQ:              // GSUserRoomCommon.cpp:2971
        HandleGetTempItem( ev );
        break;
    case EGS_DELETE_TEMP_ITEM_REQ:           // GSUserRoomCommon.cpp:3228
        HandleDeleteTempItem( ev );
        break;
    case EGS_CHANGE_DUNGEON_DIFFICULTY_REQ:  // typedef int (room UI)
        HandleChangeDungeonDifficulty( ev );
        break;

    // ---- Phase 5: party / trade / pvp-list ----
    case EGS_INVITE_PARTY_REQ:
        HandleInviteParty( ev );
        break;
    case EGS_INVITE_PARTY_REPLY_NOT:
        HandleInvitePartyReply( ev );
        break;
    case EGS_LEAVE_PARTY_REQ:
        HandleLeaveParty( ev );
        break;
    case EGS_PARTY_CHANGE_READY_REQ:
        HandleChangePartyReady( ev );
        break;
    case EGS_PARTY_CHANGE_DUNGEON_REQ:
        HandleChangePartyDungeon( ev );
        break;
    case EGS_QUICK_START_DUNGEON_GAME_REQ:
        HandlePartyQuickStart( ev );
        break;
    case EGS_PARTY_GAME_START_REQ:
        HandlePartyGameStart( ev );
        break;
    case EGS_PARTY_GAME_START_OPINION_CHECK_REPLY_NOT:
        HandlePartyOpinionReply( ev );
        break;
    case EGS_PARTY_CHANGE_HOST_REQ:
        HandleChangePartyHost( ev );
        break;
    case EGS_PARTY_BAN_USER_REQ:
        HandleBanPartyUser( ev );
        break;
    case EGS_PARTY_CHANGE_GET_ITEM_TYPE_REQ:
        HandleChangePartyGetItemType( ev );
        break;
    case EGS_PARTY_CHANGE_NUM_OF_PER_REQ:
        HandleChangePartyNumOfPer( ev );
        break;
    case EGS_PARTY_LIMIT_LEVEL_REQ:
        HandleChangePartyLimitLevel( ev );
        break;
    case EGS_PARTY_CHANGE_CHECK_MIN_LEVEL_REQ:
        HandleChangePartyCheckMinLevel( ev );
        break;
    case EGS_CHANGE_PARTY_TYPE_REQ:
        HandleChangePartyType( ev );
        break;
    case EGS_REQUEST_TRADE_REQ:
        HandleRequestTrade( ev );
        break;
    case EGS_REQUEST_TRADE_REPLY_NOT:
        HandleTradeReply( ev );
        break;
    case EGS_UPDATE_TRADE_ITEM_REQ:
        HandleUpdateTradeItem( ev );
        break;
    case EGS_UPDATE_TRADE_ED_REQ:
        HandleUpdateTradeEd( ev );
        break;
    case EGS_OFFER_TRADE_REQ:
        HandleOfferTrade( ev );
        break;
    case EGS_APPROVE_TRADE_REQ:
        HandleApproveTrade( ev );
        break;
    case EGS_BREAK_TRADE_REQ:
        HandleBreakTrade( ev );
        break;
    case EGS_ROOM_LIST_REQ:
        HandleRoomList( ev );
        break;
    case EGS_OPEN_PVP_ROOM_LIST_REQ:
        HandleOpenPvpRoomList( ev );
        break;
    case EGS_CHANGE_PVP_ROOM_LIST_REQ:
        HandleChangePvpRoomList( ev );
        break;
    case EGS_INVITE_PVP_ROOM_REQ:
        HandleInvitePvpRoom( ev );
        break;

    // in-room pushes: accept, no reply
    case EGS_DUNGEON_SECRET_STAGE_ENTER_SELECT_NOT:
    case EGS_UDP_CHECK_KICK_USER_NOT:
    case EGS_BAD_ATTITUDE_USER_CHECK_INFO_NOT:
    case EGS_DEFENCE_DUNGEON_WAVE_ID_NOT:
        break;

    // Phase 14: item lifecycle II (GSUserInventory.cpp:5592/5604/4999/
    // 10273/5164/10296/10763/2360/5080 -- NetError_def_TW.h ordinals).
    case EGS_SEAL_ITEM_REQ:
        HandleSealItem( ev );
        break;
    case EGS_UNSEAL_ITEM_REQ:
        HandleUnsealItem( ev );
        break;
    case EGS_IDENTIFY_ITEM_REQ:
        HandleIdentifyItem( ev );
        break;
    case EGS_ITEM_EVALUATE_REQ:
        HandleItemEvaluate( ev );
        break;
    case EGS_RESTORE_ITEM_REQ:
        HandleRestoreItem( ev );
        break;
    case EGS_RESTORE_ITEM_EVALUATE_REQ:
        HandleRestoreItemEvaluate( ev );
        break;
    case EGS_SOCKET_EXPAND_ITEM_REQ:
        HandleSocketExpand( ev );
        break;
    case EGS_USE_QUICK_SLOT_REQ:
        HandleUseQuickSlot( ev );
        break;
    case EGS_USE_ITEM_IN_INVENTORY_REQ:
        HandleUseItemInInventory( ev );
        break;

    default:
        // A1 stub-ACKs: reply success to REQs we do not implement yet
        // (the client registered a timeout wait for the ACK).
        if( TryA1StubAck( ev ) )
            break;
        fprintf( stderr, "[sess %llu] unhandled event %u (destPI=0x%x)\n",
                 (unsigned long long)m_id, ev.m_usEventID,
                 ev.m_kDestPerformer.m_dwPerformerID );
        break;
    }
}

void Session::HandleConnectReq( KEvent& ev )
{
    // VERIFY_STATE( (n, KGSFSM::S_...) ): wrong-state replies
    // ERR_WRONG_STATE_00 (531) on this req's ACK (support_FSM.h)
    if( !CheckState( "CONNECT", { GS_S_INIT } ) )
        return;
    // GSUserSession.cpp:285 IMPL_ON_FUNC(EGS_CONNECT_REQ) + GSUserFunction.cpp:4303
    KSerializer ks;
    ks.BeginReading( &ev.m_kbuff );
    KEGS_CONNECT_REQ req;
    if( !ks.Get( req ) )
    {
        fprintf( stderr, "[sess %llu] CONNECT_REQ parse failed\n",
                 (unsigned long long)m_id );
        return;
    }
    ks.EndReading();

    KEGS_CONNECT_ACK ack;

    if( req.m_wstrVersion != m_mainVersion )
    {
        fprintf( stderr, "[sess %llu] version mismatch: client='%ls' server='%ls'\n",
                 (unsigned long long)m_id,
                 req.m_wstrVersion.c_str(), m_mainVersion.c_str() );
        ack.m_iOK = ERR_CONNECT_00_P1;
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_CONNECT_ACK, ack );
        SendEvent( out );
        return;
    }

    ack.m_iOK       = NET_OK_P1;
    ack.m_UDPPort   = m_udpPort;
    ack.m_iChannelID = m_channelID;

    KEvent out;
    out.SetData( PI_GS_USER, nullptr, EGS_CONNECT_ACK, ack );
    if( !SendEvent( out ) ) return;

    fprintf( stderr, "[sess %llu] CONNECT ok version='%ls' udpPort=%d ch=%d\n",
             (unsigned long long)m_id, req.m_wstrVersion.c_str(),
             m_udpPort, m_channelID );
}

// Odbc.cpp:1132 g_szInvalidMark -- exact set (ASCII escapes only: source
// files must stay latin-1 safe per PORTING.md lesson).
bool Session::IsInvalidMarkIn( const std::wstring& str )
{
    static const wchar_t* kInvalid[] = {
        L"'",  L"\"", L";",  L"--", L" ",  L"\u3000", L"\t", L",",
        L"`",  L"^",  L"&",  L"*",  L"+",  L"=",  L"|",  L"{",
        L"}",  L":",  L"?",  L"<",  L">",  L"\u266A",
    };
    for( const wchar_t* mark : kInvalid )
    {
        if( str.find( mark ) != std::wstring::npos ) return true;
    }
    return false;
}

void Session::HandleVerifyAccountReq( KEvent& ev )
{
    // VERIFY_STATE( (n, KGSFSM::S_...) ): wrong-state replies
    // ERR_WRONG_STATE_00 (531) on this req's ACK (support_FSM.h)
    if( !CheckState( "VERIFY_ACCOUNT", { GS_S_INIT } ) )
        return;
    // GSUserSession.cpp:311 IMPL_ON_FUNC(EGS_VERIFY_ACCOUNT_REQ) --
    // VERIFY_STATE_REPEAT_FILTER((1, S_INIT), REQ, ACK)
    if( m_state != GS_S_INIT )
    {
        fprintf( stderr, "[sess %llu] VERIFY dropped: state=%d (want S_INIT=%d)\n",
                 (unsigned long long)m_id, m_state, GS_S_INIT );
        return;
    }
    if( m_authDB == nullptr )
    {
        fprintf( stderr, "[sess %llu] VERIFY: no AuthDB configured\n",
                 (unsigned long long)m_id );
        return;
    }

    KSerializer ks;
    ks.BeginReading( &ev.m_kbuff );
    KUserAuthenticateReq req;
    if( !ks.Get( req ) )
    {
        fprintf( stderr, "[sess %llu] VERIFY_ACCOUNT_REQ parse failed\n",
                 (unsigned long long)m_id );
        return;
    }
    ks.EndReading();

    fprintf( stderr, "[sess %llu] VERIFY id='%ls' debugAuth=%d chCode=%d\n",
             (unsigned long long)m_id, req.m_wstrUserID.c_str(),
             (int)req.m_bDebugAuth, req.m_iChannelingCode );

    // SERV_GLOBAL_AUTH: overseas ignores bDebugAuth (GSUserSession.cpp:332)
    req.m_bDebugAuth = false;

    KEGS_VERIFY_ACCOUNT_ACK ack;

    // injection guard (GSUserSession.cpp:374) -- no disconnect on failure
    if( IsInvalidMarkIn( req.m_wstrUserID ) )
    {
        fprintf( stderr, "[sess %llu] VERIFY rejected: invalid mark in ID\n",
                 (unsigned long long)m_id );
        ack.m_iOK = ERR_ODBC_00_P2;
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_VERIFY_ACCOUNT_ACK, ack );
        SendEvent( out );
        return;
    }

    // P_MUser_SEL_Auth equivalent (LoginAccountDBThread.cpp:178)
    AuthResult r = m_authDB->Authenticate( req.m_wstrUserID, req.m_wstrPasswd,
                                           m_autoCreate );

    // same-server duplicate login (OnNexonUserAuthenticateAck:4447)
    if( r.iOK == NET_OK_P2 || r.iOK == ERR_ACCOUNT_BLOCK_00_P2 )
    {
        Session* pOld = nullptr;
        {
            std::lock_guard<std::mutex> lock( s_regMutex );
            auto it = s_uidRegistry.find( r.kAccountInfo.m_nUserUID );
            if( it != s_uidRegistry.end() && it->second != this &&
                !it->second->m_closed )
            {
                pOld = it->second;
                s_uidRegistry.erase( it );   // we'll close old outside the lock
            }
        }
        if( pOld != nullptr )
        {
            // old session destroyed; new one gets ERR_VERIFY_00 then dies too
            fprintf( stderr, "[sess %llu] duplicate login: killing old sess %llu (uid=%lld)\n",
                     (unsigned long long)m_id,
                     (unsigned long long)pOld->Id(),
                     (long long)r.kAccountInfo.m_nUserUID );
            pOld->Close();

            ack.m_iOK = ERR_VERIFY_00_P2;
            ack.m_kAccountInfo = r.kAccountInfo;
            ack.m_kAccountInfo.m_wstrID = req.m_wstrUserID;
            KEvent out;
            out.SetData( PI_GS_USER, nullptr, EGS_VERIFY_ACCOUNT_ACK, ack );
            SendEvent( out );
            Close();
            return;
        }
        // register this session for future duplicate checks
        {
            std::lock_guard<std::mutex> lock( s_regMutex );
            s_uidRegistry[r.kAccountInfo.m_nUserUID] = this;
            m_loggedInUid = r.kAccountInfo.m_nUserUID;
        }
    }

    // ---- fill the client ACK ----
    ack.m_iOK = r.iOK;
    ack.m_kAccountInfo = r.kAccountInfo;
    ack.m_kAccountInfo.m_wstrID = req.m_wstrUserID;
    m_accountInfo = ack.m_kAccountInfo;   // cached for CONNECT_CHANNEL_CHANGE

    if( r.iOK == NET_OK_P2 )
    {
        // GSUserFunction.cpp OnNexonUserAuthenticateAck success fill +
        // GSUserSession.cpp:866-879
        ack.m_kAccountInfo.m_bIsGuestUser = false;   // IsGuestUser() <- Nexon flag
        ack.m_cHackingUserType = 0;                  // SEnum::HUT_NORMAL
        ack.m_wstrAdURL.clear();                     // GetAdvertisementURL()
        ack.m_bSex = r.bSex;
        ack.m_uiAge = r.uiAge;
        ack.m_uiNexonSN = r.uiNexonSN;
        ack.m_wstrClientIP = PeerIp();               // KncUtil::toWideString(GetIPStr())
        ack.m_uChannelCode = 0;                      // Nexon channel code
        ack.m_wstrChannelUserID.clear();
    }
    else if( r.iOK == ERR_ACCOUNT_BLOCK_00_P2 )
    {
        // GSUserFunction.cpp:4401 -- blocked account: client sees NET_OK,
        // block reason rides in AccountInfo, then the session is destroyed.
        fprintf( stderr, "[sess %llu] account blocked until '%ls' reason='%ls'\n",
                 (unsigned long long)m_id,
                 ack.m_kAccountInfo.m_kAccountBlockInfo.m_wstrEndTime.c_str(),
                 ack.m_kAccountInfo.m_kAccountBlockInfo.m_wstrBlockReason.c_str() );
        ack.m_iOK = NET_OK_P2;
        ack.m_cHackingUserType = 0;
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_VERIFY_ACCOUNT_ACK, ack );
        SendEvent( out );
        Close();
        return;
    }
    else
    {
        // auth failure (OnNexonUserAuthenticateAck:4390) -- ACK then destroy
        fprintf( stderr, "[sess %llu] VERIFY failed iOK=%d id='%ls'\n",
                 (unsigned long long)m_id, r.iOK, req.m_wstrUserID.c_str() );
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_VERIFY_ACCOUNT_ACK, ack );
        SendEvent( out );
        Close();
        return;
    }

    KEvent out;
    out.SetData( PI_GS_USER, nullptr, EGS_VERIFY_ACCOUNT_ACK, ack );
    if( !SendEvent( out ) ) return;

    // StateTransition( KGSFSM::I_TO_UID_UPDATED ) -- GSUserSession.cpp:909
    m_state = GS_S_UID_UPDATED;
    fprintf( stderr, "[sess %llu] VERIFY ok: uid=%lld name='%ls' authLv=%d reg='%ls'%s\n",
             (unsigned long long)m_id,
             (long long)ack.m_kAccountInfo.m_nUserUID,
             ack.m_kAccountInfo.m_wstrName.c_str(),
             ack.m_kAccountInfo.m_iAuthLevel,
             ack.m_kAccountInfo.m_wstrRegDate.c_str(),
             r.bCreated ? " (auto-created)" : "" );

    // Phase 3: in-process server plays the LoginServer role --
    // GSUserSession.cpp:1031 ELG_REGISTER_USER_ACK (VERIFY_STATE UID_UPDATED,
    // state != SERVER_SELECT) does I_TO_LOGINED right after the VERIFY ack.
    // Documented deviation: hop happens in-process immediately.
    m_accountUid  = ack.m_kAccountInfo.m_nUserUID;
    m_authLevel   = ack.m_kAccountInfo.m_iAuthLevel;
    m_accountName = ack.m_kAccountInfo.m_wstrName;
    m_state = GS_S_LOGINED;
    fprintf( stderr, "[sess %llu] FSM UID_UPDATED -> LOGINED (in-process ELG_REGISTER_USER_ACK)\n",
             (unsigned long long)m_id );

    // A1: GSUserSession.cpp:1101 -- the ELG_REGISTER_USER_ACK success path
    // sends ENX_USER_LOGIN_NOT right after the VERIFY ack. The shipped client
    // gates its UDP port-check (X2StateServerSelect:1116) on this packet;
    // without it the flow stalls before STATE_CHANGE_SERVER_SELECT.
    KENX_USER_LOGIN_NOT enx;
    enx.m_bIsGameBang = false;        // IsPcBang() -- never on our box
    // m_kPcBangReward keeps ctor defaults (GetPcBangReward() -- no PC-bang)
    KEvent enxOut;
    enxOut.SetData( PI_GS_USER, nullptr, ENX_USER_LOGIN_NOT, enx );
    if( !SendEvent( enxOut ) ) return;
    fprintf( stderr, "[sess %llu] ENX_USER_LOGIN_NOT sent (port-check gate)\n",
             (unsigned long long)m_id );
}

// ===========================================================================
// Phase 3: 進村鏈 handlers
// ===========================================================================

// wrong-state ACK routing: source support_FSM.h _VERIFY_STATE_REPEAT_FILTER
// answers ERR_WRONG_STATE_00 as an ACK on the request's own event id.
// Generated from Session::Dispatch (82 REQ cases).
static unsigned short WrongStateAckFor( unsigned short req )
{
    switch( req )
    {
    case EGS_APPROVE_TRADE_REQ: return EGS_APPROVE_TRADE_ACK;
    case EGS_BREAK_TRADE_REQ: return EGS_BREAK_TRADE_ACK;
    case EGS_CHANGE_DUNGEON_DIFFICULTY_REQ: return EGS_CHANGE_DUNGEON_DIFFICULTY_ACK;
    case EGS_CHANGE_INVENTORY_SLOT_ITEM_REQ: return EGS_CHANGE_INVENTORY_SLOT_ITEM_ACK;
    case EGS_CHANGE_PARTY_TYPE_REQ: return EGS_CHANGE_PARTY_TYPE_ACK;
    case EGS_CHANGE_PVP_ROOM_LIST_REQ: return EGS_CHANGE_PVP_ROOM_LIST_ACK;
    case EGS_CHANGE_READY_REQ: return EGS_CHANGE_READY_ACK;
    case EGS_CHAT_REQ: return EGS_CHAT_ACK;
    case EGS_CHECK_NICK_NAME_REQ: return EGS_CHECK_NICK_NAME_ACK;
    case EGS_CONNECT_REQ: return EGS_CONNECT_ACK;
    case EGS_CREATE_ROOM_REQ: return EGS_CREATE_ROOM_ACK;
    case EGS_CREATE_TUTORIAL_ROOM_REQ: return EGS_CREATE_TUTORIAL_ROOM_ACK;
    case EGS_CREATE_UNIT_REQ: return EGS_CREATE_UNIT_ACK;
    case EGS_CURRENT_TIME_REQ: return EGS_CURRENT_TIME_ACK;
    case EGS_DELETE_ITEM_REQ: return EGS_DELETE_ITEM_ACK;
    case EGS_DELETE_TEMP_ITEM_REQ: return EGS_DELETE_TEMP_ITEM_ACK;
    case EGS_DISCONNECT_FOR_CHANNEL_CHANGE_REQ: return EGS_DISCONNECT_FOR_CHANNEL_CHANGE_ACK;
    case EGS_DISCONNECT_FOR_SERVER_SELECT_REQ: return EGS_DISCONNECT_FOR_SERVER_SELECT_ACK;
    case EGS_DUNGEON_KILLALLNPC_CHECK_REQ: return EGS_DUNGEON_KILLALLNPC_CHECK_ACK;
    case EGS_DUNGEON_STAGE_LOAD_COMPLETE_REQ: return EGS_DUNGEON_STAGE_LOAD_COMPLETE_ACK;
    case EGS_DUNGEON_STAGE_LOAD_REQ: return EGS_DUNGEON_STAGE_LOAD_ACK;
    case EGS_DUNGEON_SUB_STAGE_CLEAR_REQ: return EGS_DUNGEON_SUB_STAGE_CLEAR_ACK;
    case EGS_DUNGEON_SUB_STAGE_GO_NEXT_REQ: return EGS_DUNGEON_SUB_STAGE_GO_NEXT_ACK;
    case EGS_DUNGEON_SUB_STAGE_LOAD_COMPLETE_REQ: return EGS_DUNGEON_SUB_STAGE_LOAD_COMPLETE_ACK;
    case EGS_DUNGEON_SUB_STAGE_OPEN_REQ: return EGS_DUNGEON_SUB_STAGE_OPEN_ACK;
    case EGS_ENCHANT_ITEM_REQ: return EGS_ENCHANT_ITEM_ACK;
    case EGS_END_GAME_REQ: return EGS_END_GAME_ACK;
    case EGS_ENTRY_POINT_CHECK_NICK_NAME_REQ: return EGS_CHECK_NICK_NAME_ACK;
    case EGS_ENTRY_POINT_GET_CHANNEL_LIST_REQ: return EGS_ENTRY_POINT_GET_CHANNEL_LIST_ACK;
    case EGS_FIELD_LOADING_COMPLETE_REQ: return EGS_FIELD_LOADING_COMPLETE_ACK;
    case EGS_GAME_LOADING_REQ: return EGS_GAME_LOADING_ACK;
    case EGS_GET_CHANNEL_LIST_REQ: return EGS_ENTRY_POINT_GET_CHANNEL_LIST_ACK;
    case EGS_GET_CREATE_UNIT_TODAY_COUNT_REQ: return EGS_GET_CREATE_UNIT_TODAY_COUNT_ACK;
    case EGS_GET_ITEM_REQ: return EGS_GET_ITEM_ACK;
    case EGS_GET_MY_INVENTORY_REQ: return EGS_GET_MY_INVENTORY_ACK;
    case EGS_GET_SERVER_SET_DATA_REQ: return EGS_GET_SERVER_SET_DATA_ACK;
    case EGS_GET_TEMP_ITEM_REQ: return EGS_GET_TEMP_ITEM_ACK;
    case EGS_IDENTIFY_ITEM_REQ: return EGS_IDENTIFY_ITEM_ACK;
    case EGS_INVITE_PARTY_REQ: return EGS_INVITE_PARTY_ACK;
    case EGS_INVITE_PVP_ROOM_REQ: return EGS_INVITE_PVP_ROOM_ACK;
    case EGS_ITEM_EVALUATE_REQ: return EGS_ITEM_EVALUATE_ACK;
    case EGS_JOIN_ROOM_REQ: return EGS_JOIN_ROOM_ACK;
    case EGS_LEAVE_PARTY_REQ: return EGS_LEAVE_PARTY_ACK;
    case EGS_LEAVE_ROOM_REQ: return EGS_LEAVE_ROOM_ACK;
    case EGS_MY_UNIT_AND_INVENTORY_INFO_LIST_REQ: return EGS_MY_UNIT_AND_INVENTORY_INFO_LIST_ACK;
    case EGS_MY_USER_UNIT_INFO_TO_SERVER_REQ: return EGS_MY_USER_UNIT_INFO_TO_SERVER_ACK;
    case EGS_NPC_UNIT_CREATE_REQ: return EGS_NPC_UNIT_CREATE_ACK;
    case EGS_NPC_UNIT_DIE_REQ: return EGS_NPC_UNIT_DIE_ACK;
    case EGS_OFFER_TRADE_REQ: return EGS_OFFER_TRADE_ACK;
    case EGS_OPEN_PVP_ROOM_LIST_REQ: return EGS_OPEN_PVP_ROOM_LIST_ACK;
    case EGS_PARTY_BAN_USER_REQ: return EGS_PARTY_BAN_USER_ACK;
    case EGS_PARTY_CHANGE_CHECK_MIN_LEVEL_REQ: return EGS_PARTY_CHANGE_CHECK_MIN_LEVEL_ACK;
    case EGS_PARTY_CHANGE_DUNGEON_REQ: return EGS_PARTY_CHANGE_DUNGEON_ACK;
    case EGS_PARTY_CHANGE_GET_ITEM_TYPE_REQ: return EGS_PARTY_CHANGE_GET_ITEM_TYPE_ACK;
    case EGS_PARTY_CHANGE_HOST_REQ: return EGS_PARTY_CHANGE_HOST_ACK;
    case EGS_PARTY_CHANGE_NUM_OF_PER_REQ: return EGS_PARTY_CHANGE_NUM_OF_PER_ACK;
    case EGS_PARTY_CHANGE_READY_REQ: return EGS_PARTY_CHANGE_READY_ACK;
    case EGS_PARTY_GAME_START_REQ: return EGS_PARTY_GAME_START_ACK;
    case EGS_PARTY_LIMIT_LEVEL_REQ: return EGS_PARTY_LIMIT_LEVEL_ACK;
    case EGS_QUICK_START_DUNGEON_GAME_REQ: return EGS_QUICK_START_DUNGEON_GAME_ACK;
    case EGS_REPAIR_ITEM_REQ: return EGS_REPAIR_ITEM_ACK;
    case EGS_REQUEST_TRADE_REQ: return EGS_REQUEST_TRADE_ACK;
    case EGS_RESTORE_ITEM_EVALUATE_REQ: return EGS_RESTORE_ITEM_EVALUATE_ACK;
    case EGS_RESTORE_ITEM_REQ: return EGS_RESTORE_ITEM_ACK;
    case EGS_RESULT_SUCCESS_REQ: return EGS_RESULT_SUCCESS_ACK;
    case EGS_ROOM_LIST_REQ: return EGS_ROOM_LIST_ACK;
    case EGS_SEAL_ITEM_REQ: return EGS_SEAL_ITEM_ACK;
    case EGS_SELECT_SERVER_SET_REQ: return EGS_SELECT_SERVER_SET_ACK;
    case EGS_SELECT_UNIT_REQ: return EGS_SELECT_UNIT_ACK;
    case EGS_SOCKET_EXPAND_ITEM_REQ: return EGS_SOCKET_EXPAND_ITEM_ACK;
    case EGS_SOCKET_ITEM_REQ: return EGS_SOCKET_ITEM_ACK;
    case EGS_STATE_CHANGE_FIELD_REQ: return EGS_STATE_CHANGE_FIELD_ACK;
    case EGS_STATE_CHANGE_GAME_START_REQ: return EGS_STATE_CHANGE_GAME_START_ACK;
    case EGS_STATE_CHANGE_RESULT_REQ: return EGS_STATE_CHANGE_RESULT_ACK;
    case EGS_STATE_CHANGE_SERVER_SELECT_REQ: return EGS_STATE_CHANGE_SERVER_SELECT_ACK;
    case EGS_UNSEAL_ITEM_REQ: return EGS_UNSEAL_ITEM_ACK;
    case EGS_UPDATE_TRADE_ED_REQ: return EGS_UPDATE_TRADE_ED_ACK;
    case EGS_UPDATE_TRADE_ITEM_REQ: return EGS_UPDATE_TRADE_ITEM_ACK;
    case EGS_USER_UNIT_DIE_REQ: return EGS_USER_UNIT_DIE_ACK;
    case EGS_USE_ITEM_IN_INVENTORY_REQ: return EGS_USE_ITEM_IN_INVENTORY_ACK;
    case EGS_USE_QUICK_SLOT_REQ: return EGS_USE_QUICK_SLOT_ACK;
    case EGS_VERIFY_ACCOUNT_REQ: return EGS_VERIFY_ACCOUNT_ACK;
    }
    return 0;
}

bool Session::CheckState( const char* what, std::initializer_list<int> states )
{
    for( int s : states )
    {
        if( m_state == s ) return true;
    }
    fprintf( stderr, "[sess %llu] %s rejected: state=%d\n",
             (unsigned long long)m_id, what, m_state );
    // source _VERIFY_STATE_REPEAT_FILTER: ACK ERR_WRONG_STATE_00 (531)
    // on the request's own event id (support_FSM.h:826-838)
    if( unsigned short ackId = WrongStateAckFor( m_curReq ) )
    {
        KPacketOK a{};
        a.m_iOK = 531;                  // NetError::ERR_WRONG_STATE_00
        KEvent o;
        o.SetData( PI_GS_USER, nullptr, ackId, a );
        SendEvent( o );
    }
    return false;
}

// GSUserSession.cpp:2002 EGS_STATE_CHANGE_SERVER_SELECT_REQ (noparam)
void Session::HandleStateChangeServerSelect( KEvent& ev )
{
    (void)ev;
    // VERIFY_STATE( LOGINED | FIELD_MAP | ROOM ) -- LOGINED branch is the
    // normal first-entry path (no ResetUnitInfo / deselect).
    if( !CheckState( "STATE_CHANGE_SERVER_SELECT",
                     { GS_S_LOGINED, GS_S_FIELD_MAP, GS_S_ROOM } ) )
        return;

    if( m_state == GS_S_FIELD_MAP || m_state == GS_S_ROOM )
    {
        // ResetUnitInfo + leave-field logic (in-process: just deselect)
        m_charUID = 0;
        m_charName.clear();
        m_charClass = 0;
    }

    KEGS_STATE_CHANGE_SERVER_SELECT_ACK ack{};
    ack.m_iOK = 0;
    KEvent out;
    out.SetData( PI_GS_USER, nullptr, EGS_STATE_CHANGE_SERVER_SELECT_ACK, ack );
    SendEvent( out );

    m_state = GS_S_SERVER_SELECT;
    fprintf( stderr, "[sess %llu] FSM -> SERVER_SELECT\n",
             (unsigned long long)m_id );
}

// GSUserGameCommon.cpp:6232 EGS_CURRENT_TIME_REQ (noparam, no state gate)
void Session::HandleCurrentTime( KEvent& ev )
{
    (void)ev;
    KEGS_CURRENT_TIME_ACK ack{};
    // CTime::Format("%Y-%m-%d %H:%M:%S") + GetTime()
    time_t now = time( nullptr );
    struct tm tmv;
    localtime_r( &now, &tmv );
    wchar_t buf[32];
    swprintf( buf, 32, L"%04d-%02d-%02d %02d:%02d:%02d",
              tmv.tm_year + 1900, tmv.tm_mon + 1, tmv.tm_mday,
              tmv.tm_hour, tmv.tm_min, tmv.tm_sec );
    ack.m_wstrCurrentTime = buf;
    ack.m_tCurrentTime = (int64_t)now;
    KEvent out;
    out.SetData( PI_GS_USER, nullptr, EGS_CURRENT_TIME_ACK, ack );
    SendEvent( out );
}

// GSUserSession.cpp:2086 EGS_GET_SERVER_SET_DATA_REQ (noparam)
void Session::HandleGetServerSetData( KEvent& ev )
{
    (void)ev;
    // original gate LOGINED|FIELD_MAP (GSUserSession.cpp:2086): the entry
    // chain sends this BEFORE STATE_CHANGE_SERVER_SELECT (while LOGINED) --
    // SERVER_SELECT is not accepted (testclient reordered to match).
    if( !CheckState( "GET_SERVER_SET_DATA",
                     { GS_S_LOGINED, GS_S_FIELD_MAP } ) )
        return;

    KEGS_GET_SERVER_SET_DATA_ACK ack{};
    ack.m_iOK = 0;
    KServerSetData ss{};                 // one server group, CCU 0 -> UCL_FREE
    ss.serverSetID = 1;
    ss.serverSetName = Utf8ToW( "\xEC\x86\x94\xEB\xA0\x88\xEC\x8A\xA4" );  // "sol-les" (original hardcodes Korean)
    ss.userCountLevel = (char)KServerSetData::UCL_FREE;
    ack.m_ServerSetList.push_back( ss );
    KEvent out;
    out.SetData( PI_GS_USER, nullptr, EGS_GET_SERVER_SET_DATA_ACK, ack );
    SendEvent( out );
}

// GSUserSession.cpp:2166 EGS_SELECT_SERVER_SET_REQ
void Session::HandleSelectServerSet( KEvent& ev )
{
    if( !CheckState( "SELECT_SERVER_SET", { GS_S_SERVER_SELECT } ) )
        return;

    KSerializer ks;
    ks.BeginReading( &ev.m_kbuff );
    KEGS_SELECT_SERVER_SET_REQ req{};
    if( !ks.Get( req ) )
    {
        ks.EndReading();
        fprintf( stderr, "[sess %llu] SELECT_SERVER_SET parse failed\n",
                 (unsigned long long)m_id );
        return;
    }
    ks.EndReading();

    KEGS_SELECT_SERVER_SET_ACK ack{};
    // GSUserSession.cpp:2176+: UAL_BLOCKED_2..9 (authLevel -2..-9 ==
    // Enum.h:23) -> ERR_VERIFY_11 (SERV_ACCOUNT_BLOCK_MESSAGE_RENEWAL is
    // off in this build; the #else branch is the compiled one)
    if( m_authLevel <= -2 && m_authLevel >= -9 )
    {
        ack.m_iOK = ERR_VERIFY_11_P3;
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_SELECT_SERVER_SET_ACK, ack );
        SendEvent( out );
        Close();
        return;
    }
    ack.m_iOK = 0;
    ack.m_wstrIP = Utf8ToW( m_serverIP );   // GetLocalIPW()
    ack.m_usPort = (unsigned short)m_serverTcpPort;   // m_usPortMaster
    KEvent out;
    out.SetData( PI_GS_USER, nullptr, EGS_SELECT_SERVER_SET_ACK, ack );
    SendEvent( out );
}

// GSUserSession.cpp:3464/3480 channel list (GET_CHANNEL_LIST gated to
// S_FIELD_MAP; ENTRY_POINT variant has no state gate)
void Session::HandleChannelList( KEvent& ev )
{
    if( ev.m_usEventID == EGS_GET_CHANNEL_LIST_REQ &&
        !CheckState( "GET_CHANNEL_LIST", { GS_S_FIELD_MAP } ) )
        return;

    const bool entryPoint = ( ev.m_usEventID == EGS_ENTRY_POINT_GET_CHANNEL_LIST_REQ );

    if( entryPoint )
    {
        KEGS_ENTRY_POINT_GET_CHANNEL_LIST_ACK ack{};
        KChannelInfo ch{};
        ch.m_iServerUID = 1;
        ch.m_iChannelID = m_channelID;
        ch.m_wstrChannelName = Utf8ToW( "\xEC\xB1\x84\xEB\x84\x90" "1" );  // channel name (cosmetic)
        ch.m_iServerGroupID = 0;           // SEnum::SGI_SOLES = 0
        ch.m_wstrIP = Utf8ToW( m_serverIP );
        ch.m_usMasterPort = (unsigned short)m_serverTcpPort;
        ch.m_usNCUDPPort = (unsigned short)m_udpPort;
        ch.m_iMaxUser = 30;
        ch.m_iCurrentUser = 1;
        ch.m_iCurPartyCount = 0;
        ch.m_iPlayGamePartyCount = 0;
        ack.m_mapSolesChannelList.emplace( m_channelID, ch );
        // Gaia map + both bonus maps stay empty (single server group)
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_ENTRY_POINT_GET_CHANNEL_LIST_ACK, ack );
        SendEvent( out );
        return;
    }

    // EGS_GET_CHANNEL_LIST_ACK (SERV_CHANNEL_LIST_RENEWAL active: iServerGroupID
    // + vecChannelInfo + bonus map) -- GSUserSession.cpp:3464; the in-field
    // minimap refresh (X2MiniMapUI:412) sends this, so A1 needs it answered.
    KEGS_GET_CHANNEL_LIST_ACK ack{};
    ack.m_iServerGroupID = 0;           // SEnum::SGI_SOLES (single group)
    KChannelInfo ch{};
    ch.m_iServerUID = 1;
    ch.m_iChannelID = m_channelID;
    ch.m_wstrChannelName = Utf8ToW( "\xEC\xB1\x84\xEB\x84\x90" "1" );  // same as entry point
    ch.m_iServerGroupID = 0;
    ch.m_wstrIP = Utf8ToW( m_serverIP );
    ch.m_usMasterPort = (unsigned short)m_serverTcpPort;
    ch.m_usNCUDPPort = (unsigned short)m_udpPort;
    ch.m_iMaxUser = 30;
    ch.m_iCurrentUser = 1;
    ch.m_iCurPartyCount = 0;
    ch.m_iPlayGamePartyCount = 0;
    ack.m_vecChannelInfo.push_back( ch );
    // m_mapChannelBonusInfo stays empty (no bonus events configured)
    KEvent out;
    out.SetData( PI_GS_USER, nullptr, EGS_GET_CHANNEL_LIST_ACK, ack );
    SendEvent( out );
    fprintf( stderr, "[sess %llu] GET_CHANNEL_LIST_REQ (field) -> ACK group=%d channels=%zu\n",
             (unsigned long long)m_id, ack.m_iServerGroupID,
             ack.m_vecChannelInfo.size() );
}

// ===========================================================================
// Phase 7 -- ChannelServer (ECH_*): ChannelUser.cpp equivalents. The
// ChannelServer listener spawns Sessions with Role::Channel; handshake and
// framing are the shared KNetLayer path (PORTING.md Phase 7).
// ===========================================================================

// ChannelUser.cpp:140 dispatch -- ECH_* event space only.
void Session::DispatchChannel( KEvent& ev )
{
    switch( ev.m_usEventID )
    {
    case E_HEART_BEAT:
        break;
    case E_ACCEPT_CONNECTION_NOT:
        break;
    case ECH_VERIFY_ACCOUNT_REQ:        // ChannelUser.cpp:539 (S_INIT)
        HandleChVerifyAccountReq( ev );
        break;
    case ECH_GET_CHANNEL_LIST_REQ:      // :1085 noparam (S_LOGINED)
        HandleChGetChannelList( ev );
        break;
    case ECH_GET_SERVERGROUP_LIST_REQ:  // SERVER_GROUP_UI_ADVANCED (S_LOGINED)
        HandleChGetServerGroupList( ev );
        break;
    case ECH_DISCONNECT_REQ:            // noparam (S_INIT | S_LOGINED)
        HandleChDisconnect( ev );
        break;
    case ECH_HACKING_TOOL_LIST_ACK:     // server-initiated scan reply: accept
        fprintf( stderr, "[sess %llu] CH HACKING_TOOL_LIST_ACK (ignored)\n",
                 (unsigned long long)m_id );
        break;
    default:
        fprintf( stderr, "[sess %llu] CH unhandled event %u\n",
                 (unsigned long long)m_id, ev.m_usEventID );
        break;
    }
}

// ChannelUser.cpp:539 IMPL_ON_FUNC( ECH_VERIFY_ACCOUNT_REQ ) -- the
// SERV_GLOBAL_AUTH path simplified to local accounts (P_MUser_SEL_Auth via
// AuthDB, same autoCreate as EGS_VERIFY): no publisher/OTP hops, no IP
// allowlist, no ChannelServer dup-login registry (PORTING.md deviations).
void Session::HandleChVerifyAccountReq( KEvent& ev )
{
    if( m_chState != 0 )   // VERIFY_STATE( (1, KCHFSM::S_INIT) )
    {
        fprintf( stderr, "[sess %llu] CH VERIFY dropped: state=%d (want S_INIT)\n",
                 (unsigned long long)m_id, m_chState );
        return;
    }
    if( m_authDB == nullptr )
    {
        fprintf( stderr, "[sess %llu] CH VERIFY: no AuthDB configured\n",
                 (unsigned long long)m_id );
        return;
    }

    KSerializer ks;
    ks.BeginReading( &ev.m_kbuff );
    KECH_VERIFY_ACCOUNT_REQ req;
    if( !ks.Get( req ) )
    {
        ks.EndReading();
        fprintf( stderr, "[sess %llu] CH VERIFY_ACCOUNT_REQ parse failed\n",
                 (unsigned long long)m_id );
        return;
    }
    ks.EndReading();

    fprintf( stderr, "[sess %llu] CH VERIFY id='%ls' login=%d chCode=%d\n",
             (unsigned long long)m_id, req.m_wstrID.c_str(),
             (int)req.m_bLogin, req.m_iChannelingCode );

    KECH_VERIFY_ACCOUNT_ACK ack;
    // injection guard (same g_szInvalidMark port as the GS path)
    if( IsInvalidMarkIn( req.m_wstrID ) )
    {
        fprintf( stderr, "[sess %llu] CH VERIFY rejected: invalid mark in ID\n",
                 (unsigned long long)m_id );
        ack.m_iOK = ERR_ODBC_00_P2;
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, ECH_VERIFY_ACCOUNT_ACK, ack );
        SendEvent( out );
        return;
    }

    AuthResult r = m_authDB->Authenticate( req.m_wstrID, req.m_wstrPassword,
                                           m_autoCreate );
    ack.m_iOK = r.iOK;                   // NET_OK_P2 == 0
    ack.m_iUserUID = r.kAccountInfo.m_nUserUID;
    ack.m_wstrPassport = L"passport";    // unused by our in-process GameServer
    ack.m_iChannelingCode = 0;           // GLOBAL_AUTH: Nexon channeling code
    {                                    // MASSFILE time fill (:707 CTime fmt)
        time_t now = time( nullptr );
        struct tm tmv;
        localtime_r( &now, &tmv );
        char buf[32];
        strftime( buf, sizeof( buf ), "%Y-%m-%d %H:%M:%S", &tmv );
        ack.m_wstrCurrentTime = Utf8ToW( buf );
    }
    ack.m_wstrUserID = req.m_wstrID;     // KOG_OTP echo
    ack.m_wstrPurchaseTok.clear();       // PURCHASE_TOKEN placeholder

    if( r.iOK == NET_OK_P2 )
        m_chState = 1;                   // I_TO_AUTHENTICATED -> S_LOGINED

    KEvent out;
    out.SetData( PI_GS_USER, nullptr, ECH_VERIFY_ACCOUNT_ACK, ack );
    SendEvent( out );
    fprintf( stderr, "[sess %llu] CH VERIFY %s uid=%lld -> state=%d\n",
             (unsigned long long)m_id,
             ( r.iOK == NET_OK_P2 ) ? "ok" : "failed",
             (long long)ack.m_iUserUID, m_chState );
}

// Same live KChannelInfo as the EGS channel-list ACKs: this process is the
// single game server the channel points at (HandleChannelList values).
KChannelInfo Session::MakeChannelInfo() const
{
    KChannelInfo ch{};
    ch.m_iServerUID = 1;
    ch.m_iChannelID = m_channelID;
    ch.m_wstrChannelName = Utf8ToW( "\xEC\xB1\x84\xEB\x84\x90" "1" );  // "channel1"
    ch.m_iServerGroupID = 0;            // SEnum::SGI_SOLES = 0
    ch.m_wstrIP = Utf8ToW( m_serverIP );
    ch.m_usMasterPort = (unsigned short)m_serverTcpPort;
    ch.m_usNCUDPPort = (unsigned short)m_udpPort;
    ch.m_iMaxUser = 30;
    ch.m_iCurrentUser = 1;
    ch.m_iCurPartyCount = 0;
    ch.m_iPlayGamePartyCount = 0;
    return ch;
}

// ChannelUser.cpp:1085 IMPL_ON_FUNC_NOPARAM( ECH_GET_CHANNEL_LIST_REQ ) --
// S_LOGINED: ACK{OK} then SendChannelList() = the NOT. Wait-queue system
// (SERV_WAIT_QUEUE_SYSTEM active) collapsed to its WQ_NONE pass-through.
void Session::HandleChGetChannelList( KEvent& ev )
{
    (void)ev;
    if( m_chState != 1 )   // VERIFY_STATE( (1, KCHFSM::S_LOGINED) )
    {
        fprintf( stderr, "[sess %llu] CH GET_CHANNEL_LIST dropped: state=%d\n",
                 (unsigned long long)m_id, m_chState );
        return;
    }

    KECH_GET_CHANNEL_LIST_ACK ack;
    ack.m_iOK = 0;                      // NetError::NET_OK
    KEvent outAck;
    outAck.SetData( PI_GS_USER, nullptr, ECH_GET_CHANNEL_LIST_ACK, ack );
    SendEvent( outAck );

    KECH_GET_CHANNEL_LIST_NOT notPkt;
    notPkt.m_iServerGroupID = 0;        // SEnum::SGI_SOLES
    notPkt.m_mapChannelList.emplace( m_channelID, MakeChannelInfo() );
    // m_mapChannelBonusList stays empty (no bonus events configured)
    KEvent outNot;
    outNot.SetData( PI_GS_USER, nullptr, ECH_GET_CHANNEL_LIST_NOT, notPkt );
    SendEvent( outNot );
    fprintf( stderr, "[sess %llu] CH GET_CHANNEL_LIST -> ACK + NOT group=%d channels=%zu\n",
             (unsigned long long)m_id, notPkt.m_iServerGroupID,
             notPkt.m_mapChannelList.size() );
}

// ChannelUser.cpp IMPL_ON_FUNC_NOPARAM( ECH_GET_SERVERGROUP_LIST_REQ ) --
// SERVER_GROUP_UI_ADVANCED (active in TWHK): ACK{OK} + NOT. Single group;
// values mirror HandleGetServerSetData / SELECT_SERVER_SET.
void Session::HandleChGetServerGroupList( KEvent& ev )
{
    (void)ev;
    if( m_chState != 1 )
    {
        fprintf( stderr, "[sess %llu] CH GET_SERVERGROUP_LIST dropped: state=%d\n",
                 (unsigned long long)m_id, m_chState );
        return;
    }

    KECH_GET_SERVERGROUP_LIST_ACK ack;
    ack.m_iOK = 0;
    KEvent outAck;
    outAck.SetData( PI_GS_USER, nullptr, ECH_GET_SERVERGROUP_LIST_ACK, ack );
    SendEvent( outAck );

    KECH_GET_SERVERGROUP_LIST_NOT notPkt;
    KServerGroupInfo g{};
    g.m_iOrder = 0;
    g.m_iServerGroupUID = 0;
    g.m_wstrServerGroupName = Utf8ToW( "\xEC\x86\x94\xEB\xA0\x88\xEC\x8A\xA4" );  // "sol-les"
    g.m_kServerIP = Utf8ToW( m_serverIP );
    g.m_usMasterPort = (unsigned short)m_serverTcpPort;
    g.m_usNCUDPPort = (unsigned short)m_udpPort;
    g.m_bEnable = true;
    notPkt.m_mapServerGroupList.emplace( 0, g );
    KEvent outNot;
    outNot.SetData( PI_GS_USER, nullptr, ECH_GET_SERVERGROUP_LIST_NOT, notPkt );
    SendEvent( outNot );
    fprintf( stderr, "[sess %llu] CH GET_SERVERGROUP_LIST -> ACK + NOT groups=%zu\n",
             (unsigned long long)m_id, notPkt.m_mapServerGroupList.size() );
}

// ChannelUser.cpp IMPL_ON_FUNC_NOPARAM( ECH_DISCONNECT_REQ ) -- id-only ACK
// (S_INIT | S_LOGINED accepted; wait-queue teardown skipped).
void Session::HandleChDisconnect( KEvent& ev )
{
    (void)ev;
    fprintf( stderr, "[sess %llu] CH DISCONNECT (state=%d)\n",
             (unsigned long long)m_id, m_chState );
    KEvent out;
    out.SetData( PI_GS_USER, nullptr, ECH_DISCONNECT_ACK );   // id-only
    SendEvent( out );
}

// EventID_Client.h:1004 -- id-only REQ/ACK (no DECL_PACKET in
// ClientPacket.h), same family as DISCONNECT_FOR_SERVER_SELECT.
void Session::HandleDisconnectForChannelChange( KEvent& ev )
{
    // VERIFY_STATE( (n, KGSFSM::S_...) ): wrong-state replies
    // ERR_WRONG_STATE_00 (531) on this req's ACK (support_FSM.h)
    if( !CheckState( "DISCONNECT_FOR_CHANNEL_CHANGE", { GS_S_FIELD_MAP } ) )
        return;
    (void)ev;
    KPacketOK ack{};
    ack.m_iOK = 0;
    KEvent out;
    out.SetData( PI_GS_USER, nullptr, EGS_DISCONNECT_FOR_CHANNEL_CHANGE_ACK,
                 ack );
    SendEvent( out );
    fprintf( stderr, "[sess %llu] DISCONNECT_FOR_CHANNEL_CHANGE -> ACK\n",
             (unsigned long long)m_id );
}

// GSUserGameCommon.cpp:106 EGS_MY_UNIT_AND_INVENTORY_INFO_LIST_REQ (noparam)
void Session::HandleMyUnitList( KEvent& ev )
{
    (void)ev;
    // original gate (GSUserGameCommon.cpp:105): SERVER_SELECT only --
    // CHECK_SECOND_PW is never entered (no assignment point in our FSM).
    if( !CheckState( "MY_UNIT_LIST", { GS_S_SERVER_SELECT } ) )
        return;
    if( m_unitDB == nullptr )
    {
        fprintf( stderr, "[sess %llu] MY_UNIT_LIST: no UnitDB\n",
                 (unsigned long long)m_id );
        return;
    }

    KEGS_MY_UNIT_AND_INVENTORY_INFO_LIST_ACK ack{};
    ack.m_iOK = 0;
    ack.m_nUnitSlot = 5;   // TWHK slot count (GSGameDBThread:8918; SP-sourced
                           // in the original -- see PORTING.md)
    std::vector<UnitDB::UnitRow> rows;
    m_unitDB->GetUnits( m_accountUid, rows );
    for( const auto& row : rows )
        ack.m_vecUnitInfo.push_back( BuildUnitInfo( row ) );

    KEvent out;
    out.SetData( PI_GS_USER, nullptr, EGS_MY_UNIT_AND_INVENTORY_INFO_LIST_ACK, ack );
    SendEvent( out );
    fprintf( stderr, "[sess %llu] MY_UNIT_LIST: %zu unit(s)\n",
             (unsigned long long)m_id, ack.m_vecUnitInfo.size() );
}

// GSUserGameCommon.cpp:324 EGS_CREATE_UNIT_REQ
void Session::HandleCreateUnit( KEvent& ev )
{
    if( !CheckState( "CREATE_UNIT", { GS_S_SERVER_SELECT } ) )
        return;
    if( m_unitDB == nullptr ) return;

    KSerializer ks;
    ks.BeginReading( &ev.m_kbuff );
    KEGS_CREATE_UNIT_REQ req{};
    if( !ks.Get( req ) )
    {
        ks.EndReading();
        fprintf( stderr, "[sess %llu] CREATE_UNIT parse failed\n",
                 (unsigned long long)m_id );
        return;
    }
    ks.EndReading();

    KEGS_CREATE_UNIT_ACK ack{};
    ack.m_iOK = ERR_UNKNOWN_P2;

    // source: no unit templet (bad class) -> ERR_CREATE_UNIT_03; TWHK
    // SERV_LIMIT_UNIT allows all base types (iLimitType = 8 -> Elesis)
    if( req.m_iClass < 1 || req.m_iClass > 64 )
    {
        ack.m_iOK = ERR_CREATE_UNIT_03_P3;
    }
    // source: CXSLUnit::IsInitNormalJob == false (advanced job) -> ERR_CREATE_UNIT_11
    else if( req.m_iClass > 8 )
    {
        ack.m_iOK = ERR_CREATE_UNIT_11_P3;
    }
    else
    {
        // nick length in "ACP bytes" (WideCharToMultiByte CP_ACP): ASCII = 1,
        // Hangul/symbols ~2 -> approximate byte length (PORTING.md)
        size_t byteLen = 0;
        for( wchar_t c : req.m_wstrNickName )
            byteLen += ( c < 0x80 ) ? 1 : 2;
        if( byteLen == 0 || byteLen > 12 || byteLen < 2 )
        {
            ack.m_iOK = ERR_CREATE_UNIT_04_P3;
        }
        // source order: name-exists check (PvpMatchManager analog) before
        // the invalid-mark check (ERR_ODBC_00)
        else if( m_unitDB && m_unitDB->NickExists( req.m_wstrNickName ) )
        {
            ack.m_iOK = ERR_CREATE_UNIT_01_P3;
        }
        else if( IsInvalidMarkIn( req.m_wstrNickName ) )
        {
            ack.m_iOK = ERR_ODBC_00_P2;
        }
        else
        {
            int err = 0;
            int64_t uid = m_unitDB->CreateUnit( m_accountUid, req.m_wstrNickName,
                                                req.m_iClass, err );
            if( uid < 0 )
            {
                ack.m_iOK = ( err == 26 ) ? ERR_CREATE_UNIT_01_P3
                           : ( err == 30 ) ? ERR_CREATE_UNIT_05_P3
                                           : ERR_CREATE_UNIT_02_P3;
            }
            else
            {
                // Phase 8: gup_create_unit seeds GSkill / GSkillSlot /
                // GQuests(13) / GSpirit right after the GUnit INSERT.
                m_unitDB->SeedUnitState( uid, req.m_iClass, 0 );
                UnitDB::UnitRow row;
                if( m_unitDB->GetUnit( uid, m_accountUid, row ) )
                    ack.m_kUnitInfo = BuildUnitInfo( row );
                ack.m_iOK = 0;
                // m_vecSkillSlot stays empty; m_wstrEnableDate empty
                // (only used with ERR_CREATE_UNIT_06)
                fprintf( stderr, "[sess %llu] CREATE_UNIT ok uid=%lld class=%d nick='%ls'\n",
                         (unsigned long long)m_id, (long long)uid,
                         req.m_iClass, req.m_wstrNickName.c_str() );
            }
        }
    }

    KEvent out;
    out.SetData( PI_GS_USER, nullptr, EGS_CREATE_UNIT_ACK, ack );
    SendEvent( out );
}

// GSUserGameCommon.cpp:10836 EGS_ENTRY_POINT_CHECK_NICK_NAME_REQ
// plain EGS_CHECK_NICK_NAME_REQ (GSUserRelationship.cpp: empty/self-name
// -> ERR_NEW_ACCOUNT_06, invalid mark -> ERR_ODBC_00; the duplicate-name
// check lives on the CREATE_UNIT DB path, not in this handler).
void Session::HandleCheckNickName( KEvent& ev )
{
    // VERIFY_STATE( (n, KGSFSM::S_...) ): wrong-state replies
    // ERR_WRONG_STATE_00 (531) on this req's ACK (support_FSM.h)
    if( !CheckState( "CHECK_NICK_NAME", { GS_S_FIELD_MAP, GS_S_ROOM } ) )
        return;
    KEGS_CHECK_NICK_NAME_REQ req{};
    KSerializer ks;
    ks.BeginReading( &ev.m_kbuff );
    bool ok = ks.Get( req );
    ks.EndReading();
    if( !ok )
    {
        fprintf( stderr, "[sess %llu] CHECK_NICK_NAME parse failed\n",
                 (unsigned long long)m_id );
        return;
    }

    KEGS_CHECK_NICK_NAME_ACK ack{};
    ack.m_iUnitUID = 0;
    ack.m_wstrNickName = req.m_wstrNickName;
    if( req.m_wstrNickName.empty() ||
        ( m_charUID > 0 && req.m_wstrNickName == m_charName ) )
        ack.m_iOK = 24;                     // ERR_NEW_ACCOUNT_06
    else if( IsInvalidMarkIn( req.m_wstrNickName ) )
        ack.m_iOK = 175;                    // ERR_ODBC_00
    else
        ack.m_iOK = 0;

    KEvent out;
    out.SetData( PI_GS_USER, nullptr, EGS_CHECK_NICK_NAME_ACK, ack );
    SendEvent( out );
}

// EGS_ENTRY_POINT_CHECK_NICK_NAME_REQ (GSUserGameCommon.cpp:10836:
// empty/len>12 chars -> ERR_RESTORE_NICK_NAME_06, filter/invalid mark ->
// ERR_RESTORE_NICK_NAME_05; no duplicate check and no self-name check).
void Session::HandleEntryPointCheckNick( KEvent& ev )
{
    KEGS_ENTRY_POINT_CHECK_NICK_NAME_REQ req{};
    KSerializer ks;
    ks.BeginReading( &ev.m_kbuff );
    bool ok = ks.Get( req );
    ks.EndReading();
    if( !ok )
    {
        fprintf( stderr, "[sess %llu] ENTRY_POINT_CHECK_NICK parse failed\n",
                 (unsigned long long)m_id );
        return;
    }

    KEGS_CHECK_NICK_NAME_ACK ack{};
    ack.m_iUnitUID = 0;
    ack.m_wstrNickName = req.m_wstrNickName;
    const size_t nickLen = req.m_wstrNickName.size();   // source: char count
    if( nickLen == 0 || nickLen > 12 )
        ack.m_iOK = ERR_RESTORE_NICK_NAME_06_P3;
    else if( IsInvalidMarkIn( req.m_wstrNickName ) )
        ack.m_iOK = ERR_RESTORE_NICK_NAME_05_P3;
    else
        ack.m_iOK = 0;

    KEvent out;
    out.SetData( PI_GS_USER, nullptr,
                 EGS_ENTRY_POINT_CHECK_NICK_NAME_ACK, ack );
    SendEvent( out );
}

// GSUserGameCommon.cpp:10929 EGS_GET_CREATE_UNIT_TODAY_COUNT_REQ (noparam)
void Session::HandleCreateTodayCount( KEvent& ev )
{
    (void)ev;
    KEGS_GET_CREATE_UNIT_TODAY_COUNT_ACK ack{};
    ack.m_iUserUID = m_accountUid;
    ack.m_mapCreateCharCountToday.emplace( 0, 0 );   // SGI_SOLES = 0, count 0
    KEvent out;
    out.SetData( PI_GS_USER, nullptr, EGS_GET_CREATE_UNIT_TODAY_COUNT_ACK, ack );
    SendEvent( out );
}

// KUnitInfo fill -- DBE_MY_UNIT enrichment loop (GSUserGameCommon.cpp:209-300)
// + DBE_ACCOUNT_SELECT_UNIT success fill (:1055+).
KUnitInfo Session::BuildUnitInfo( const UnitDB::UnitRow& row )
{
    KUnitInfo info;   // original ctor initializes the tail fields

    info.m_iOwnerUserUID  = m_accountUid;
    info.m_cAuthLevel     = (char)m_authLevel;
    info.m_nUnitUID       = row.unitUid;
    info.m_uiKNMSerialNum = 0;              // DB value (new unit: 0)
    info.m_cUnitClass     = (char)row.unitClass;
    info.m_wstrNickName   = row.nick;

    // P2P endpoint from the UDP port check (GetP2PIP/GetP2PPort): until the
    // XPT exchange completes we report the TCP peer address, port 0.
    info.m_wstrIP  = PeerIp();
    info.m_usPort  = 0;

    info.m_iED  = (int)row.ed;
    info.m_iEXP = row.exp;
    info.m_ucLevel = (unsigned char)UnitDB::CheckLevelUp( row.exp );
    info.m_nNowBaseLevelEXP = UnitDB::TotalExpForLevel( info.m_ucLevel );
    info.m_nNextBaseLevelEXP = UnitDB::TotalExpForLevel( info.m_ucLevel + 1 );

    // PVP season2: GetPvpRankForClient (GSUserFunction.cpp:17839) --
    // <10 official matches -> PVPRANK_RANK_ARRANGE (=1)
    info.m_iOfficialMatchCnt = 0;
    info.m_iRating = 0;
    info.m_iMaxRating = 0;
    info.m_iRPoint = 0;
    info.m_iAPoint = 0;
    info.m_bIsWinBeforeMatch = false;
    info.m_cRank = 1;
    info.m_fKFactor = 0.0f;
    info.m_bIsRedistributionUser = false;
    info.m_iPastSeasonWin = 0;

    info.m_nStraightVictories = 0;

    // KStatTable::GetUnitStat(class, level) added onto the DB base stats
    // (new units: DB base = 0 -> table values only)
    UnitDB::StatRow st;
    if( m_unitDB && m_unitDB->GetUnitStat( row.unitClass, info.m_ucLevel, st ) )
    {
        info.m_kStat.m_iBaseHP    += st.hp;
        info.m_kStat.m_iAtkPhysic += st.atkP;
        info.m_kStat.m_iAtkMagic  += st.atkM;
        info.m_kStat.m_iDefPhysic += st.defP;
        info.m_kStat.m_iDefMagic  += st.defM;
    }

    info.m_kLastPos.m_iMapID = row.mapId;
    info.m_kLastPos.m_ucLastTouchLineIndex = (unsigned char)row.lastLine;
    info.m_kLastPos.m_usLastPosValue = (unsigned short)row.lastPos;

    info.m_iWin  = row.win;
    info.m_iLose = row.lose;
    info.m_wstrLastLoginTime = row.lastLogin;

    // Phase 8: GSkillSlot -> m_UnitSkillData (GSGameDBThread.cpp:2153 fill;
    // no slot row -> KUnitSkillData ctor already defaults pages 1/1) and
    // GSpirit -> m_iSpirit / SpiritTable MAX_SPIRIT -> m_iSpiritMax
    // (GSUserFunction.cpp:4750 GetMaxSpirit).
    if( m_unitDB )
    {
        std::vector<UnitDB::SlotRow> slots;
        if( m_unitDB->GetUnitSkillSlots( row.unitUid, slots ) )
        {
            for( const UnitDB::SlotRow& s : slots )
            {
                if( s.page != 1 ) continue;   // only one page until slots open
                for( int i = 0; i < 4; ++i )
                    info.m_UnitSkillData.m_aEquippedSkill[i].m_iSkillID =
                        (short)s.slots[i];
            }
        }
        int spirit = 0;
        if( m_unitDB->GetUnitSpirit( row.unitUid, spirit ) )
            info.m_iSpirit = spirit;
    }
    info.m_iSpiritMax = 4800;   // SpiritTable.lua SetMaxSpirit MAX_SPIRIT

    return info;
}

// SendSelectUnitACK (GSUserFunction.cpp:17970) -- NOT_1..NOT_5 then ACK.
void Session::SendSelectUnitNotifies( const KUnitInfo& info, int iOK )
{
    {
        KEGS_SELECT_UNIT_1_NOT n{};
        n.m_iOK = iOK;
        n.m_kUnitInfo = info;
        n.m_wstrUnitCreateDate = info.m_wstrLastLoginTime;  // SERV_CHAR_LOG
        n.m_iRealDataED = info.m_iED;                       // SERV_LOGOUT_ED_CHECK
        n.m_wstrUnitLastLoginDate = info.m_wstrLastLoginTime;
        // inventory: no items for new units (PORTING.md deviation)
        n.m_mapInventorySlotSize.clear();
        n.m_mapItem.clear();
        n.m_iNumResurrectionStone = 0;
        n.m_iNumAutoPaymentResStone = 0;             // AP_RESTONE
        n.m_wstrAutoPayResStoneLastDate.clear();
        n.m_vecUserSkillPageData.clear();            // SERV_SKILL_PAGE_SYSTEM
        // Phase 8: page 1 data -- equipped slots (GSkillSlot -> UnitInfo
        // m_UnitSkillData) + acquired skills (P_GSkill_New_SEL) + remaining
        // SP (InitEverySkillPage: total entitlement minus used; used=0
        // without NewSkillTempletVer2). m_iSpirit / m_iSpiritMax ride
        // m_kUnitInfo (BuildUnitInfo fill above).
        if( iOK == 0 && m_unitDB && m_charUID != 0 )
        {
            KUserSkillPageData page;
            for( int i = 0; i < 4; ++i )
                page.m_aEquippedSkill[i] = info.m_UnitSkillData.m_aEquippedSkill[i];
            std::vector<UnitDB::SkillRow> skills;
            if( m_unitDB->GetUnitSkills( m_charUID, skills ) )
            {
                for( const UnitDB::SkillRow& s : skills )
                {
                    if( s.page != 1 ) continue;      // one page until slots open
                    page.m_vecUserSkillData.emplace_back(
                        (short)s.skillId,
                        (unsigned char)s.level,
                        (unsigned char)s.csPoint );
                }
            }
            page.m_usSkillPoint =
                (unsigned short)TotalSkillPoint( info.m_ucLevel );
            page.m_usCashSkillPoint = 0;             // CSP only from cash items
            n.m_vecUserSkillPageData.push_back( page );
        }
        n.m_vecSkillUnsealed.clear();
        n.m_cSkillNoteMaxPageNum = 0;                // SERV_SKILL_NOTE
        n.m_mapSkillNote.clear();
        n.m_bIsNewUnitTradeBlock = false;            // SERV_NEW_UNIT_TRADE_LIMIT
        n.m_iNewUnitTradeBlockDay = 0;
        n.m_iNewUnitTradeBlockUnitClass = 0;
        // SERV_RELATIONSHIP_SYSTEM: love-skill level patch skipped (no skills)
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_SELECT_UNIT_1_NOT, n );
        SendEvent( out );
    }
    {
        KEGS_SELECT_UNIT_2_NOT n{};
        n.m_iOK = iOK;
        n.m_vecQuest.clear();
        // Phase 8: P_GQuests_SEL fill (GSGameDBThread.cpp:1724-1735) --
        // KQuestInstance{m_iID=QuestID, owner, 5x KSubQuestInstance(ClearData)}
        // ; gup_create_unit seeds quest 13 with ClearData0 = 1.
        if( iOK == 0 && m_unitDB && m_charUID != 0 )
        {
            std::vector<UnitDB::QuestRow> quests;
            if( m_unitDB->GetUnitQuests( m_charUID, quests ) )
            {
                for( const UnitDB::QuestRow& q : quests )
                {
                    KQuestInstance kq;
                    kq.m_iID = q.questId;
                    kq.m_OwnorUnitUID = m_charUID;
                    for( int i = 0; i < 5; ++i )
                    {
                        KSubQuestInstance sub{};
                        sub.m_ucClearData = (unsigned char)q.subs[i];
                        kq.m_vecSubQuestInstance.push_back( sub );
                    }
                    n.m_vecQuest.push_back( kq );
                }
            }
        }
        n.m_vecCompletQuest.clear();
        n.m_mapRandomQuestList.clear();              // SERV_RANDOM_DAY_QUEST
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_SELECT_UNIT_2_NOT, n );
        SendEvent( out );
    }
    {
        KEGS_SELECT_UNIT_3_NOT n{};
        n.m_iOK = iOK;
        n.m_vecMission.clear();
        n.m_vecTitle.clear();
        n.m_iSummonedPetUID = 0;                     // SERV_PET_SYSTEM
        n.m_vecPetList.clear();
        n.m_vecCanEvolutionPetList.clear();
        n.m_vecNeverSummonPetList.clear();
        n.m_mapPetItem.clear();
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_SELECT_UNIT_3_NOT, n );
        SendEvent( out );
    }
    {
        KEGS_SELECT_UNIT_4_NOT n{};
        n.m_iOK = iOK;
        n.m_vecChatBlackList.clear();
        n.m_kDenyOptions = KDenyOptions( 0, 0, 0, 0, 0, 0 );  // all DOS_ON
        n.m_bIsRecommend = false;
        n.m_iRecommendUnitUID = 0;
        n.m_vecTutorialDBUnitInfo.clear();
        n.m_vecConnectTimeEvent.clear();
        n.m_vecCumulativeTimeEvent.clear();          // CUMULATIVE_TIME_EVENT
        n.m_vecHenirRanking.clear();
        // m_kMessengerInfo: empty maps/vectors
        n.m_kGamePlayStatus.Clear();                 // SERV_BATTLE_FIELD_SYSTEM
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_SELECT_UNIT_4_NOT, n );
        SendEvent( out );
    }
    {
        KEGS_SELECT_UNIT_5_NOT n{};
        n.m_iOK = iOK;
        n.m_bIsSpiritUpdated = false;
        n.m_mapCharGameCount.clear();                // SERV_CHAR_LOG
        // SERV_PSHOP_AGENCY / SERV_NEW_HENIR_TEST / SERV_CONTENT_MANAGER:
        // default-constructed payloads
        n.m_bCashShopOpen = false;                   // SERV_CONTENT_MANAGER
        n.m_bFirstSelect = false;                    // SERV_ARA_FIRST_SELECT_TUTORIAL
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_SELECT_UNIT_5_NOT, n );
        SendEvent( out );
    }
    {
        KEGS_SELECT_UNIT_ACK ack{};
        ack.m_iOK = iOK;
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_SELECT_UNIT_ACK, ack );
        SendEvent( out );
    }
}

// GSUserGameCommon.cpp:805 EGS_SELECT_UNIT_REQ
void Session::HandleSelectUnit( KEvent& ev )
{
    if( !CheckState( "SELECT_UNIT", { GS_S_SERVER_SELECT } ) )
        return;
    if( m_unitDB == nullptr ) return;

    KSerializer ks;
    ks.BeginReading( &ev.m_kbuff );
    KEGS_SELECT_UNIT_REQ req{};
    if( !ks.Get( req ) )
    {
        ks.EndReading();
        fprintf( stderr, "[sess %llu] SELECT_UNIT parse failed\n",
                 (unsigned long long)m_id );
        return;
    }
    ks.EndReading();

    // SECOND_SECURITY gate skipped: TWHK disables second pw
    // (ServerDefine_TWHK.h:743 SERV_DISABLE_SECOND_SECURITY).

    UnitDB::UnitRow row;
    if( !m_unitDB->GetUnit( req.m_iUnitUID, m_accountUid, row ) )
    {
        fprintf( stderr, "[sess %llu] SELECT_UNIT rejected: unit=%lld not owned\n",
                 (unsigned long long)m_id, (long long)req.m_iUnitUID );
        SendSelectUnitNotifies( KUnitInfo(), ERR_SELECT_UNIT_07_P3 );
        return;
    }
    if( row.nick == L"__DELETED__" )
    {
        SendSelectUnitNotifies( KUnitInfo(), ERR_SELECT_UNIT_06_P3 );
        return;
    }

    KUnitInfo info = BuildUnitInfo( row );
    m_charUID   = row.unitUid;
    m_charName  = row.nick;
    m_charClass = row.unitClass;
    m_mapID     = row.mapId;
    // Phase 17 (D8): KInventory::Init -> Clear() resets m_setGetMyInventory
    // on every SELECT_UNIT (GSUserFunction.cpp:4971), so the once-only
    // GET_MY_INVENTORY gate starts fresh per selected unit.
    m_invSentCats.clear();
    m_charLevel = UnitDB::CheckLevelUp( row.exp );   // Phase 4 (room slot)
    m_notifiedLevel = m_charLevel;          // D11-6: m_ucLevel snapshot
    m_charExp   = row.exp;
    RegisterCharUID();                               // Phase 5 (invite target)

    fprintf( stderr, "[sess %llu] SELECT_UNIT ok uid=%lld nick='%ls' class=%d\n",
             (unsigned long long)m_id, (long long)row.unitUid,
             row.nick.c_str(), row.unitClass );

    SendSelectUnitNotifies( info, 0 );
}

// GSUserGameCommon.cpp:1158 EGS_GET_MY_INVENTORY_REQ (noparam, S_FIELD_MAP)
// GSUserGameCommon.cpp:1158 EGS_GET_MY_INVENTORY_REQ -> per-category
// KEGS_SELECT_UNIT_INVENTORY_INFO_NOT (Inventory.cpp:382
// GetSelectUnitInventoryInfo: ST_EQUIP..ST_END skipping ST_BANK(8) and
// ST_E_EQUIP(9), empty categories omitted) + GET_MY_INVENTORY_ACK.
// Once-only gate: m_invSentCats (D8b, Phase 17); item state derived on
// read (D14-6, Phase 18).
// Deviations: no bank/equip split (flat table) -- PORTING Phase 9.
// Phase 18 (D14-6): KInventoryItem::CheckAndUpdateItemState
// (InventoryItem.cpp:370) runs inside the ctor on EVERY construction --
// the original never trusts a stored m_cItemState.  A templet that ships
// a random-socket group list while the item carries no assigned random
// sockets is "unevaluated" (IS_NOT_EVALUATED=2); everything else
// (including a missing templet) is IS_NORMAL=1.
static char DeriveItemState14( const UnitDB::ItemRow& r )
{
    const Phase9::ItemTemplet* t = Phase9::FindItem( r.itemId );
    if( t != nullptr && t->rsgOff >= 0 && t->nRsg > 0 &&
        r.randomSockets.empty() )
        return 2;
    return 1;
}
void Session::HandleGetMyInventory( KEvent& ev )
{
    (void)ev;
    if( !CheckState( "GET_MY_INVENTORY", { GS_S_FIELD_MAP } ) )
        return;

    if( m_unitDB != nullptr )
    {
        std::vector<UnitDB::ItemRow> items;
        m_unitDB->GetUnitItems( m_charUID, items );
        // group by category, skipping ST_NONE (0) / BANK (8) / E_EQUIP (9)
        // exactly like the original iteration bounds.
        std::map<int, std::map<UidType, KInventoryItemInfo>> byCat;
        for( const auto& r : items )
        {
            if( r.slotCategory <= 0 || r.slotCategory == 8 ||
                r.slotCategory == 9 )
                continue;
            KInventoryItemInfo info{};
            info.m_iItemUID = r.itemUid;
            info.m_cSlotCategory = (char)r.slotCategory;
            info.m_sSlotID = (short)r.slotId;
            info.m_kItemInfo.m_iItemID = r.itemId;
            // m_cUsageType == templet m_PeriodType in the original
            // (Inventory.cpp:9224); the usage_type column stores IT_*.
            info.m_kItemInfo.m_cUsageType = (char)r.periodType;
            info.m_kItemInfo.m_iQuantity = r.quantity;
            info.m_kItemInfo.m_sEndurance = (short)r.endurance;
            info.m_kItemInfo.m_cEnchantLevel = (char)r.enchant;
            info.m_kItemInfo.m_sPeriod = 0;   // remaining period: none
            info.m_kItemInfo.m_cItemState = DeriveItemState14( r );
            info.m_kItemInfo.m_vecItemSocket = r.sockets;  // Phase 12
            info.m_kItemInfo.m_ucSealData =
                (unsigned char)r.sealData;                // Phase 14
            info.m_kItemInfo.m_vecRandomSocket =
                r.randomSockets;                          // Phase 14
            info.m_kItemInfo.m_byteExpandedSocketNum =
                (unsigned char)r.expandedSocket;          // Phase 14
            byCat[r.slotCategory][r.itemUid] = info;
        }
        // D8b once-only (Inventory.cpp:382-400 + GetInventoryInfo:430-443):
        // iterate the original bounds [ST_EQUIP=1, ST_END=16) skipping
        // ST_BANK(8) / ST_E_EQUIP(9); GetInventoryInfo(bForce=false) marks
        // the category on the FIRST call even when empty, so a second
        // GET_MY_INVENTORY in the same session carries no NOTs at all
        // (empty maps are skipped before the send).
        for( int cat = 1; cat < 16; ++cat )
        {
            if( cat == 8 || cat == 9 )      // ST_BANK / ST_E_EQUIP
                continue;
            if( m_invSentCats.count( cat ) != 0 )
                continue;
            m_invSentCats.insert( cat );
            const auto it = byCat.find( cat );
            if( it == byCat.end() || it->second.empty() )
                continue;
            KEGS_SELECT_UNIT_INVENTORY_INFO_NOT n{};
            n.m_iSlotCategory = cat;
            n.m_mapItem = it->second;
            KEvent o;
            o.SetData( PI_GS_USER, nullptr,
                       EGS_SELECT_UNIT_INVENTORY_INFO_NOT, n );
            SendEvent( o );
        }
        fprintf( stderr, "[sess %llu] GET_MY_INVENTORY items=%d cats=%d\n",
                 (unsigned long long)m_id, (int)items.size(),
                 (int)byCat.size() );
    }

    KEGS_GET_MY_INVENTORY_ACK ack{};
    ack.m_iOK = 0;
    ack.m_bIsRecommend = false;   // m_kUserRecommendManager.IsRecommend()
    ack.m_bSharingBank = false;   // SERV_SHARING_BANK_QUEST_CASH
    KEvent out;
    out.SetData( PI_GS_USER, nullptr, EGS_GET_MY_INVENTORY_ACK, ack );
    SendEvent( out );
}

// Phase 17 (D8): ERM_GET_ITEM_COMPLETE_NOT -- GSUserRoomCommon.cpp:2808
// (drop insert, guard: room>0 && type != GIT_RESULT_ITEM; our drops are
// always GIT_DROP_ITEM) and :3068 (temp claim, guard: room>0 only).  The
// room side (DungeonRoom.cpp:8597) accepts S_PLAY/S_RESULT, then
// RoomUserManager::AddItem -> KRoomUser::AddItem(itemID, 1) once per map
// key -- the map VALUE is never read, so each distinct item id counts
// exactly +1 per pickup, and unknown templets are dropped.  The tally
// surfaces at settlement through ERM_UPDATE_DUNGEON_UNIT_INFO_NOT.
// .m_mapGetItem -> EGS_UPDATE_UNIT_INFO_NOT.m_mapItemObtained.
void Session::TallyPickedP17(
    const std::vector<KInventoryItemInfo>& touched )
{
    Room* room = GetRoom();
    if( room == nullptr ||
        ( room->State() != RS_PLAY && room->State() != RS_RESULT ) )
        return;
    std::set<int> ids;
    for( const KInventoryItemInfo& info : touched )
    {
        const int id = info.m_kItemInfo.m_iItemID;
        if( Phase9::FindItem( id ) == nullptr )
            continue;                        // RoomUser::AddItem templet gate
        ids.insert( id );
    }
    for( const int id : ids )
        ++m_itemTally[id];
}

// GSUserField.cpp:42 EGS_STATE_CHANGE_FIELD_REQ
void Session::HandleStateChangeField( KEvent& ev )
{
    if( !CheckState( "STATE_CHANGE_FIELD",
                     { GS_S_SERVER_SELECT, GS_S_FIELD_MAP, GS_S_ROOM } ) )
        return;

    KSerializer ks;
    ks.BeginReading( &ev.m_kbuff );
    KEGS_STATE_CHANGE_FIELD_REQ req{};
    if( !ks.Get( req ) )
    {
        ks.EndReading();
        fprintf( stderr, "[sess %llu] STATE_CHANGE_FIELD parse failed\n",
                 (unsigned long long)m_id );
        return;
    }
    ks.EndReading();

    KEGS_STATE_CHANGE_FIELD_ACK ack{};
    ack.m_iOK = 0;
    ack.m_iLimitLevel = 0;
    ack.m_iRequireDungeonID = 0;

    // CheckEnterTheVillage/VerifyMapID run against CXSLMapData (client KOM)
    // -- unavailable server-side here: accept any positive map id
    // (PORTING.md deviation). Client only sends ids from its own map data.
    if( req.m_iMapID <= 0 || m_charUID == 0 )
    {
        ack.m_iOK = ERR_FIELD_00_P3;
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_STATE_CHANGE_FIELD_ACK, ack );
        SendEvent( out );
        return;
    }

    // Phase 4: leaving from the room state tears the in-process room down
    // (the original goes ERM_LEAVE_ROOM first when GS=ROOM -- the client
    // sends LEAVE_ROOM before STATE_CHANGE_FIELD, so this is a safety net)
    if( m_roomUID != 0 )
    {
        Room* room = RoomManager::Get().Find( m_roomUID );
        if( room )
        {
            if( room->Leave( m_id ) )
                RoomManager::Get().Destroy( m_roomUID );
            fprintf( stderr, "[sess %llu] STATE_CHANGE_FIELD tore down room %llu\n",
                     (unsigned long long)m_id,
                     (unsigned long long)m_roomUID );
        }
        m_roomUID = 0;
        m_roomSlot = -1;
    }

    FieldLeave();                           // Phase 6: leaving the old field
    m_mapID = req.m_iMapID;
    KEvent out;
    out.SetData( PI_GS_USER, nullptr, EGS_STATE_CHANGE_FIELD_ACK, ack );
    SendEvent( out );
    fprintf( stderr, "[sess %llu] STATE_CHANGE_FIELD map=%d (loading)\n",
             (unsigned long long)m_id, req.m_iMapID );
}

// ---- Phase 6 (C6): field presence registry -------------------------------
// In-process KFieldUserManager equivalent: mapID -> (unitUID -> session).
// KField::JoinField broadcasts KETR_CHANGE_USER_LIST_IN_SECTOR_NOT in both
// directions (to the joiner: the users already there; to those users: the
// joiner's KFieldUserInfo); LeaveField sends m_vecDelUserList. The TR layer
// routing (m_vecUID) collapses to direct per-session sends here.

KFieldUserInfo Session::MakeFieldUserInfo( const Session* s )
{
    KFieldUserInfo u{};
    u.m_iUnitUID          = s->m_charUID;
    u.m_wstrNickName      = s->m_charName;
    u.m_cUnitClass        = static_cast<char>( s->m_charClass );
    u.m_ucLevel           = static_cast<unsigned char>( s->m_charLevel );
    u.m_cRank             = 0;
    u.m_iTitleID          = 0;
    u.m_vPos.x            = s->m_fieldX;
    u.m_vPos.y            = s->m_fieldY;
    u.m_vPos.z            = 0.0f;
    u.m_iPartyUID         = static_cast<UidType>( s->m_partyUID );
    u.m_wstrGuildName     = L"";
    u.m_iED               = 0;
    u.m_bInvisible        = false;
    u.m_iRidingPetUID     = 0;
    u.m_usRidingPetID     = 0;
    u.m_iLoverUnitUID     = 0;
    u.m_iEventQuestClearCount = 0;
    u.m_iExchangeCount    = 0;
    return u;
}

void Session::FieldJoin()
{
    if( m_charUID == 0 )
        return;

    std::vector<Session*> others;          // peers to notify about us
    KEGS_CHANGE_USER_LIST_IN_SECTOR_NOT toJoiner{};
    {
        std::lock_guard<std::mutex> lock( g_fieldMu );
        auto& users = g_fieldRegistry[ m_mapID ];
        for( const auto& kv : users )
        {
            Session* o = kv.second;
            if( o == this || o->m_closed.load() ||
                o->m_state != GS_S_FIELD_MAP )
                continue;
            toJoiner.m_vecNewUserList.push_back( MakeFieldUserInfo( o ) );
            others.push_back( o );
        }
        users[ m_charUID ] = this;
        m_inField = true;
    }

    // tell the joiner who is already here
    if( !toJoiner.m_vecNewUserList.empty() )
    {
        KEvent out;
        out.SetData( PI_GS_USER, nullptr,
                     EGS_CHANGE_USER_LIST_IN_SECTOR_NOT, toJoiner );
        SendEvent( out );
    }
    // tell everyone here about the joiner
    KEGS_CHANGE_USER_LIST_IN_SECTOR_NOT toOthers{};
    toOthers.m_vecNewUserList.push_back( MakeFieldUserInfo( this ) );
    for( Session* o : others )
    {
        KEvent out;
        out.SetData( PI_GS_USER, nullptr,
                     EGS_CHANGE_USER_LIST_IN_SECTOR_NOT, toOthers );
        o->SendEvent( out );
    }
    fprintf( stderr, "[sess %llu] FIELD join map=%d peers=%zu nick=%ls\n",
             (unsigned long long)m_id, m_mapID, others.size(),
             m_charName.c_str() );
}

void Session::FieldLeave()
{
    if( !m_inField )
        return;

    std::vector<Session*> others;
    {
        std::lock_guard<std::mutex> lock( g_fieldMu );
        auto it = g_fieldRegistry.find( m_mapID );
        if( it != g_fieldRegistry.end() )
        {
            auto& users = it->second;
            auto ui = users.find( m_charUID );
            if( ui != users.end() && ui->second == this )
                users.erase( ui );
            if( users.empty() )
                g_fieldRegistry.erase( it );
        }
        // remaining peers (snapshot; send outside the lock)
        it = g_fieldRegistry.find( m_mapID );
        if( it != g_fieldRegistry.end() )
        {
            for( const auto& kv : it->second )
            {
                Session* o = kv.second;
                if( o != this && !o->m_closed.load() &&
                    o->m_state == GS_S_FIELD_MAP )
                    others.push_back( o );
            }
        }
        m_inField = false;
    }

    if( !others.empty() )
    {
        KEGS_CHANGE_USER_LIST_IN_SECTOR_NOT del{};
        del.m_vecDelUserList.push_back( m_charUID );
        for( Session* o : others )
        {
            KEvent out;
            out.SetData( PI_GS_USER, nullptr,
                         EGS_CHANGE_USER_LIST_IN_SECTOR_NOT, del );
            o->SendEvent( out );
        }
    }
    fprintf( stderr, "[sess %llu] FIELD leave map=%d notified=%zu\n",
             (unsigned long long)m_id, m_mapID, others.size() );
}

void Session::FieldSyncRelay( KEvent& ev )
{
    KSerializer ks;
    ks.BeginReading( &ev.m_kbuff );
    KEGS_FIELD_UNIT_SYNC_DATA_NOT req{};
    if( !ks.Get( req ) )
    {
        ks.EndReading();
        return;
    }
    ks.EndReading();

    m_fieldX     = req.m_vPos.x;
    m_fieldY     = req.m_vPos.y;
    m_fieldRight = req.m_bIsRight;
    if( !m_inField )
        return; // not in the field registry: nothing to relay to

    KEGS_FIELD_UNIT_SYNC_DATA_BROAD_NOT broad{};
    broad.m_UnitUID       = m_charUID;
    broad.m_vPos          = req.m_vPos;
    broad.m_vecFieldFrame = req.m_vecFieldFrame;
    broad.m_bIsRight      = req.m_bIsRight;

    std::vector<Session*> others;
    {
        std::lock_guard<std::mutex> lock( g_fieldMu );
        auto it = g_fieldRegistry.find( m_mapID );
        if( it != g_fieldRegistry.end() )
        {
            for( const auto& kv : it->second )
            {
                Session* o = kv.second;
                if( o != this && !o->m_closed.load() &&
                    o->m_state == GS_S_FIELD_MAP )
                    others.push_back( o );
            }
        }
    }
    for( Session* o : others )
    {
        KEvent out;
        out.SetData( PI_GS_USER, nullptr,
                     EGS_FIELD_UNIT_SYNC_DATA_BROAD_NOT, broad );
        o->SendEvent( out );
    }
}

// GSUserField.cpp:395 EGS_FIELD_LOADING_COMPLETE_REQ -> RoomManager join is
// in-process: acknowledge directly and enter S_FIELD_MAP (the original waits
// for ERM_JOIN_FIELD_ACK from the field thread first -- PORTING.md).
void Session::HandleFieldLoadingComplete( KEvent& ev )
{
    // original gate (GSUserField.cpp:395, both ifdef branches):
    // SERVER_SELECT|FIELD_MAP only -- no S_ROOM; every flow runs
    // STATE_CHANGE_FIELD (-> S_FIELD_MAP) before this packet.
    if( !CheckState( "FIELD_LOADING_COMPLETE",
                     { GS_S_SERVER_SELECT, GS_S_FIELD_MAP } ) )
        return;

    KSerializer ks;
    ks.BeginReading( &ev.m_kbuff );
    KEGS_FIELD_LOADING_COMPLETE_REQ req{};
    if( !ks.Get( req ) )
    {
        ks.EndReading();
        fprintf( stderr, "[sess %llu] FIELD_LOADING_COMPLETE parse failed\n",
                 (unsigned long long)m_id );
        return;
    }
    ks.EndReading();

    KEGS_FIELD_LOADING_COMPLETE_ACK ack{};   // = KPacketOK (GUIDELINE off)
    if( m_charUID == 0 )
    {
        ack.m_iOK = ERR_FIELD_00_P3;
    }
    else
    {
        ack.m_iOK = 0;
        m_state = GS_S_FIELD_MAP;            // I_TO_FIELD_MAP
        // Phase 6 (C6): initial pose + presence exchange with users already
        // in this field (KField::JoinField ERM_JOIN_FIELD_REQ equivalent)
        m_fieldX = req.m_vPos.x;
        m_fieldY = req.m_vPos.y;
        FieldJoin();
        fprintf( stderr, "[sess %llu] FSM -> FIELD_MAP (village entered) map=%d pos=(%.1f,%d,%d)\n",
                 (unsigned long long)m_id, m_mapID,
                 req.m_vPos.x, (int)req.m_ucLastTouchLineIndex,
                 (int)req.m_usLastPosValue );
    }
    KEvent out;
    out.SetData( PI_GS_USER, nullptr, EGS_FIELD_LOADING_COMPLETE_ACK, ack );
    SendEvent( out );
}

// GSUserSession.cpp:3510 EGS_DISCONNECT_FOR_SERVER_SELECT_REQ (noparam)
void Session::HandleDisconnectForServerSelect( KEvent& ev )
{
    (void)ev;
    if( !CheckState( "DISCONNECT_FOR_SERVER_SELECT",
                     { GS_S_SERVER_SELECT, GS_S_FIELD_MAP, GS_S_CHECK_SECOND_PW } ) )
        return;

    if( m_charUID > 0 )
    {
        // OnDeselectUnit: persist last position + drop the selected unit
        // (DB write skipped -- last position is only updated in field sync,
        // which this server does not persist yet; PORTING.md)
        fprintf( stderr, "[sess %llu] deselect unit=%lld\n",
                 (unsigned long long)m_id, (long long)m_charUID );
        UnregisterCharUID();
        m_charUID = 0;
        m_charName.clear();
        m_charClass = 0;
    }
    // no-char path: original hops to LoginServer (double-connect cleanup) --
    // in-process: nothing to do
    KPacketOK ack{};
    ack.m_iOK = 0;
    KEvent out;
    out.SetData( PI_GS_USER, nullptr, EGS_DISCONNECT_FOR_SERVER_SELECT_ACK, ack );
    SendEvent( out );
}

// ===========================================================================
// Phase 4 -- 地牢一局遊 handlers (GSUserRoomCommon / GSUserDungeon subset).
// Room-side logic mirrors the CenterServer ERM_* handlers; relays are
// in-process calls (PORTING.md Phase 4 deviations).
// ===========================================================================

// NetError_def.h verified ordinals used by the room chain
namespace
{
constexpr int P4_NET_OK           = 0;
constexpr int P4_ERR_ROOM_16      = 67;   // room vanished / wrong channel list
constexpr int P4_ERR_ROOM_10      = 61;   // not everyone ready (start gate)
constexpr int P4_ERR_ROOM_30      = 80;   // not a single-play dungeon
constexpr int P4_ERR_ROOM_31      = 81;   // in room without a room uid
constexpr int P4_ERR_ROOM_32      = 82;   // trade in progress (ready gate)
constexpr int P4_ERR_ROOM_00      = 52;   // unsupported room type (switch default)
constexpr int P4_ERR_ROOM_35      = 85;   // room create failed
constexpr int P4_ERR_ROOM_46      = 92;   // CREATE_ROOM with RT_DUNGEON
constexpr int P4_ERR_ROOM_47      = 93;   // CREATE_ROOM unsupported type
constexpr int P4_GS_FIELD_MAP     = 7;
constexpr char P4_GT_DUNGEON      = 2;    // CX2Game::GT_DUNGEON

// Send one packet to every session in the room (BroadCast equivalent).
template <class T>
static void BroadcastToRoom( Room* room, unsigned short eventID, const T& pkt )
{
    for( int64_t sid : room->SessionIDs() )
    {
        Session* peer = Session::FindById( (uint64_t)sid );
        if( peer == nullptr )
            continue;
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, eventID, pkt );
        peer->SendEvent( out );
    }
}

// SendID equivalent (KEvent 3-arg SetData = empty payload).
static void BroadcastIdToRoom( Room* room, unsigned short eventID )
{
    for( int64_t sid : room->SessionIDs() )
    {
        Session* peer = Session::FindById( (uint64_t)sid );
        if( peer == nullptr )
            continue;
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, eventID );
        peer->SendEvent( out );
    }
}
}   // namespace

Room* Session::GetRoom()
{
    if( m_roomUID == 0 )
        return nullptr;
    return RoomManager::Get().Find( m_roomUID );
}

bool Session::RoomGate( const char* what, int roomState )
{
    Room* room = GetRoom();
    if( room == nullptr )
    {
        fprintf( stderr, "[sess %llu] %s: not in a room\n",
                 (unsigned long long)m_id, what );
        return false;
    }
    if( room->State() != roomState )
    {
        fprintf( stderr, "[sess %llu] %s: room state %d != %d\n",
                 (unsigned long long)m_id, what, room->State(), roomState );
        return false;
    }
    return true;
}

void Session::SendToRoomPeers( KEvent& ev, bool includeSelf )
{
    Room* room = GetRoom();
    if( room == nullptr )
        return;
    for( int64_t sid : room->SessionIDs() )
    {
        if( !includeSelf && sid == (int64_t)m_id )
            continue;
        Session* peer = Session::FindById( (uint64_t)sid );
        if( peer != nullptr )
            peer->SendEvent( ev );
    }
}

// GSUserRoomCommon.cpp:51 EGS_CREATE_ROOM_REQ -- the room lobby creates only
// via CREATE_TUTORIAL_ROOM for single-play dungeons; anything else is refused
// exactly like the original (RT_DUNGEON -> ERR_ROOM_46, other types ->
// ERR_ROOM_47; PVP/square/trade rooms are Phase-4 out of scope).
void Session::HandleCreateRoom( KEvent& ev )
{
    // original gate (GSUserRoomCommon.cpp:51): FIELD_MAP only.
    if( !CheckState( "CREATE_ROOM", { GS_S_FIELD_MAP } ) )
        return;

    KSerializer ks;
    ks.BeginReading( &ev.m_kbuff );
    KEGS_CREATE_ROOM_REQ req{};
    if( !ks.Get( req ) )
    {
        ks.EndReading();
        fprintf( stderr, "[sess %llu] CREATE_ROOM parse failed\n",
                 (unsigned long long)m_id );
        return;
    }
    ks.EndReading();

    KEGS_CREATE_ROOM_ACK ack{};

    // source GSUserRoomCommon.cpp: IsSinglePlayDungeon(dungeonID) via
    // CREATE_ROOM -> ERR_ROOM_30 (single play goes via CREATE_TUTORIAL_ROOM
    // or the party game-start open instead).
    {
        const int did = req.m_RoomInfo.m_iDungeonID;
        if( did == 30040 || did == 30041 || did == 30042 ||
            ( did >= 39000 && did <= 39999 ) )
        {
            ack.m_iOK = P4_ERR_ROOM_30;
            KEvent out;
            out.SetData( PI_GS_USER, nullptr, EGS_CREATE_ROOM_ACK, ack );
            SendEvent( out );
            return;
        }
    }

    // source switch on room type (GSUserRoomCommon.cpp): RT_PVP validates
    // below, RT_DUNGEON via this packet -> ERR_ROOM_46, default -> ERR_ROOM_00
    switch( req.m_RoomInfo.m_RoomType )
    {
    case 0:                             // RT_PVP (XSLRoom.h:15)
    {
        // GetPVPChannelClass + PCC_NONE check (ERR_ROOM_30)
        if( req.m_RoomInfo.m_iPVPChannelClass == -1 /* PCC_NONE */ )
        {
            ack.m_iOK = P4_ERR_ROOM_30;
            KEvent out;
            out.SetData( PI_GS_USER, nullptr, EGS_CREATE_ROOM_ACK, ack );
            SendEvent( out );
            fprintf( stderr, "[sess %llu] CREATE_ROOM PVP channel class NONE\n",
                     (unsigned long long)m_id );
            return;
        }
        // GSUserRoomCommon.cpp:136 -- PCC_PLAY skips the win-kill /
        // play-time validation; otherwise CXSLRoom::IsValidWinKillNum
        // (XSLRoom.cpp:11: TEAM kill==0, TEAM_DEATH {4..28 step 4},
        // SURVIVAL {3,6,9,12}; bad type -> false) and IsValidPvpPlayTime
        // (XSLRoom.cpp:72: TEAM {50,200,300,400}, TEAM_DEATH/SURVIVAL
        // {50,200,500,800,1100}).
        if( req.m_RoomInfo.m_iPVPChannelClass != 11 /* PCC_PLAY */ )
        {
            const char gt = req.m_RoomInfo.m_PVPGameType;
            const int kill = req.m_RoomInfo.m_WinKillNum;
            bool okKill = false;
            if( gt == 0 )      okKill = ( kill == 0 );
            else if( gt == 1 ) okKill = ( kill == 4 || kill == 8 ||
                                          kill == 12 || kill == 16 ||
                                          kill == 20 || kill == 24 ||
                                          kill == 28 );
            else if( gt == 2 ) okKill = ( kill == 3 || kill == 6 ||
                                          kill == 9 || kill == 12 );
            if( !okKill )
            {
                ack.m_iOK = P4_ERR_ROOM_47;
                KEvent out;
                out.SetData( PI_GS_USER, nullptr, EGS_CREATE_ROOM_ACK, ack );
                SendEvent( out );
                return;
            }
            const int ptime = static_cast<int>( req.m_RoomInfo.m_fPlayTime );
            bool okTime = false;
            if( gt == 0 )      okTime = ( ptime == 50 || ptime == 200 ||
                                          ptime == 300 || ptime == 400 );
            else if( gt == 1 || gt == 2 )
                okTime = ( ptime == 50 || ptime == 200 || ptime == 500 ||
                           ptime == 800 || ptime == 1100 );
            if( !okTime )
            {
                ack.m_iOK = P4_ERR_ROOM_30;
                KEvent out;
                out.SetData( PI_GS_USER, nullptr, EGS_CREATE_ROOM_ACK, ack );
                SendEvent( out );
                return;
            }
        }
        if( m_roomUID != 0 )
        {
            ack.m_iOK = P4_ERR_ROOM_46;
            KEvent out;
            out.SetData( PI_GS_USER, nullptr, EGS_CREATE_ROOM_ACK, ack );
            SendEvent( out );
            return;
        }

        break;
    }
    case 1: // RT_DUNGEON via CREATE_ROOM (source switch case -> ERR_ROOM_46)
        ack.m_iOK = P4_ERR_ROOM_46;
        {
            KEvent out;
            out.SetData( PI_GS_USER, nullptr, EGS_CREATE_ROOM_ACK, ack );
            SendEvent( out );
        }
        fprintf( stderr, "[sess %llu] CREATE_ROOM RT_DUNGEON refused\n",
                 (unsigned long long)m_id );
        return;
    default:                            // source switch default -> ERR_ROOM_00
        ack.m_iOK = P4_ERR_ROOM_00;
        {
            KEvent out;
            out.SetData( PI_GS_USER, nullptr, EGS_CREATE_ROOM_ACK, ack );
            SendEvent( out );
        }
        fprintf( stderr, "[sess %llu] CREATE_ROOM unsupported type=%d\n",
                 (unsigned long long)m_id, (int)req.m_RoomInfo.m_RoomType );
        return;
    }                                   // switch

    // post-switch create path (source: after the type dispatch) --
    // create failed -> ERR_ROOM_35, enter failed -> ERR_ROOM_46
    KRoomInfo info = req.m_RoomInfo;
    info.m_uiRoomListID = m_roomListID;  // original: GetRoomListID() (GSUserRoomCommon.cpp:70)
    info.m_RoomState = (char)RS_WAIT;
    if( info.m_RoomName.empty() )
        info.m_RoomName = L"pvp";
    if( info.m_MaxSlot <= 0 )
        info.m_MaxSlot = 4;

    const uint64_t roomUID = RoomManager::Get().Create( info );
    Room* room = RoomManager::Get().Find( roomUID );
    if( room == nullptr )           // source: create failed -> ERR_ROOM_35
    {
        ack.m_iOK = P4_ERR_ROOM_35;
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_CREATE_ROOM_ACK, ack );
        SendEvent( out );
        return;
    }

    KRoomUserInfo ui{};
    ui.m_iGSUID = m_id;
    ui.m_iOwnerUserUID = m_accountUid;
    ui.m_sServerGroupID = 0;
    ui.m_cAuthLevel = (char)m_authLevel;
    ui.m_nUnitUID = m_charUID;
    ui.m_cUnitClass = (char)m_charClass;
    ui.m_wstrNickName = m_charName;
    ui.m_wstrIP = PeerIp();
    ui.m_usPort = 0;
    ui.m_ucLevel = (unsigned char)m_charLevel;
    // Phase 11: CalculatePvpUnitStat dispatch (GSUserFunction.cpp:11671).
    FillRoomUserStat( ui.m_kGameStat, 0 /* RT_PVP */,
                      req.m_RoomInfo.m_iPVPChannelClass );

    const int slot = room->Enter( m_id, m_charUID, ui );
    if( slot < 0 )
    {
        RoomManager::Get().Destroy( roomUID );
        ack.m_iOK = P4_ERR_ROOM_46;
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_CREATE_ROOM_ACK, ack );
        SendEvent( out );
        return;
    }
    room->Opened();

    ack.m_iOK = P4_NET_OK;
    ack.m_RoomInfo = room->Info();
    ack.m_vecSlot = room->SlotWireList();
    ack.m_wstrCNIP = L"";
    KEvent out;
    out.SetData( PI_GS_USER, nullptr, EGS_CREATE_ROOM_ACK, ack );
    SendEvent( out );

    m_roomUID = roomUID;
    m_roomSlot = slot;
    FieldLeave();                   // Phase 6: room entry leaves the field
    m_state = GS_S_ROOM;
    fprintf( stderr, "[sess %llu] CREATE_ROOM RT_PVP ok room=%llu slot=%d\n",
             (unsigned long long)m_id, (unsigned long long)roomUID, slot );
    return;
}

// GSUserRoomCommon.cpp:260 EGS_CREATE_TUTORIAL_ROOM_REQ -- the solo-run
// entry (village dungeon UI -> X2StateField.cpp:1643).
void Session::HandleCreateTutorialRoom( KEvent& ev )
{
    if( !CheckState( "CREATE_TUTORIAL_ROOM",
                     { GS_S_SERVER_SELECT, GS_S_FIELD_MAP } ) )
        return;

    KSerializer ks;
    ks.BeginReading( &ev.m_kbuff );
    KEGS_CREATE_TUTORIAL_ROOM_REQ req{};
    if( !ks.Get( req ) )
    {
        ks.EndReading();
        fprintf( stderr, "[sess %llu] CREATE_TUTORIAL_ROOM parse failed\n",
                 (unsigned long long)m_id );
        return;
    }
    ks.EndReading();

    KEGS_CREATE_TUTORIAL_ROOM_ACK ack{};

    // source switch: only RT_DUNGEON is accepted via this packet (default
    // -> ERR_ROOM_00); inside the case IsSinglePlayDungeon(dungeonID)
    // (XSLDungeon.cpp:1164) must hold -> ERR_ROOM_30 (the dungeon entry UI
    // only offers DI_EL_FOREST_GATE_NORMAL (30040) for solo play).
    const int dungeonID = req.m_RoomInfo.m_iDungeonID;
    switch( req.m_RoomInfo.m_RoomType )
    {
    case 1:                             // RT_DUNGEON
    {
        if( dungeonID != 30040 && dungeonID != 30041 && dungeonID != 30042 &&
            ( dungeonID < 39000 || dungeonID > 39999 ) )   // DI_TUTORIAL_*
        {
            ack.m_iOK = P4_ERR_ROOM_30;
            KEvent out;
            out.SetData( PI_GS_USER, nullptr, EGS_CREATE_TUTORIAL_ROOM_ACK, ack );
            SendEvent( out );
            fprintf( stderr, "[sess %llu] CREATE_TUTORIAL_ROOM dungeon=%d -> ERR_ROOM_30\n",
                     (unsigned long long)m_id, dungeonID );
            return;
        }
        break;
    }
    default:
        ack.m_iOK = P4_ERR_ROOM_00;
        {
            KEvent out;
            out.SetData( PI_GS_USER, nullptr, EGS_CREATE_TUTORIAL_ROOM_ACK, ack );
            SendEvent( out );
        }
        fprintf( stderr, "[sess %llu] CREATE_TUTORIAL_ROOM unsupported type=%d\n",
                 (unsigned long long)m_id, (int)req.m_RoomInfo.m_RoomType );
        return;
    }

    if( m_roomUID != 0 )
    {
        // already in a room: refuse (original would leak a slot; we do not)
        ack.m_iOK = P4_ERR_ROOM_46;
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_CREATE_TUTORIAL_ROOM_ACK, ack );
        SendEvent( out );
        return;
    }

    // KERM_OPEN_ROOM_REQ fill (DungeonRoom.cpp:3030 ERM_OPEN_ROOM_REQ):
    // the room owns RoomUID/State, the rest comes from the client's request.
    KRoomInfo info = req.m_RoomInfo;
    info.m_uiRoomListID = m_roomListID;             // original GetRoomListID() (:275)
    info.m_RoomState = (char)RS_WAIT;        // INIT->WAIT after creator enter
    info.m_RoomName = L"solo";               // original keeps the client name
    info.m_MaxSlot = 1;                      // solo run = 1 slot (also the
                                             // MVP full-room gate)

    const uint64_t roomUID = RoomManager::Get().Create( info );
    Room* room = RoomManager::Get().Find( roomUID );

    KRoomUserInfo ui{};
    ui.m_iGSUID = m_id;                      // in-process stand-in
    ui.m_iOwnerUserUID = m_accountUid;
    ui.m_sServerGroupID = 0;
    ui.m_cAuthLevel = (char)m_authLevel;
    ui.m_nUnitUID = m_charUID;
    ui.m_cUnitClass = (char)m_charClass;
    ui.m_wstrNickName = m_charName;
    ui.m_wstrIP = PeerIp();
    ui.m_usPort = 0;
    ui.m_ucLevel = (unsigned char)m_charLevel;
    // Phase 11: GetRoomUserInfo stat fill -- single-open dungeon passes
    // RT_DUNGEON explicitly (GSUserFunction.cpp:2184).
    FillRoomUserStat( ui.m_kGameStat, 1 /* RT_DUNGEON */, 0 );
    // D15-1: AddBonusRate(BT_SOCKET_OPT_EXP/ED_RATE) rides the room
    // user info (GSUserFunction:11724-11731).
    if( m_bonusExpRate > 0.0f )
        ui.m_mapBonusRate[(char)KRoomUserInfo::BT_SOCKET_OPT_EXP_RATE] =
            m_bonusExpRate;
    if( m_bonusEdRate > 0.0f )
        ui.m_mapBonusRate[(char)KRoomUserInfo::BT_SOCKET_OPT_ED_RATE] =
            m_bonusEdRate;

    const int slot = room->Enter( m_id, m_charUID, ui );
    if( slot < 0 )
    {
        // should not happen (MaxSlot=1, fresh room)
        RoomManager::Get().Destroy( roomUID );
        ack.m_iOK = P4_ERR_ROOM_46;
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_CREATE_TUTORIAL_ROOM_ACK, ack );
        SendEvent( out );
        return;
    }
    room->Opened();                          // INIT -> WAIT

    // ERM_OPEN_DUNGEON_ROOM_ACK -> EGS_CREATE_TUTORIAL_ROOM_ACK
    ack.m_iOK = P4_NET_OK;
    ack.m_RoomInfo = room->Info();
    ack.m_vecSlot = room->SlotWireList();
    ack.m_wstrCNIP = L"";                    // GM-only in the original

    KEvent out;
    out.SetData( PI_GS_USER, nullptr, EGS_CREATE_TUTORIAL_ROOM_ACK, ack );
    SendEvent( out );

    m_roomUID = roomUID;
    m_roomSlot = slot;
    FieldLeave();                            // Phase 6: room entry leaves the field
    m_state = GS_S_ROOM;                     // GS I_TO_ROOM
    fprintf( stderr, "[sess %llu] CREATE_TUTORIAL_ROOM ok room=%llu slot=%d dungeon=%d\n",
             (unsigned long long)m_id, (unsigned long long)roomUID, slot,
             dungeonID );
}

// GSUserRoomCommon.cpp:449 EGS_JOIN_ROOM_REQ (second client joining the
// solo room -- kept for the multi-slot test).
void Session::HandleJoinRoom( KEvent& ev )
{
    // original gate (GSUserRoomCommon.cpp:449): FIELD_MAP only.
    if( !CheckState( "JOIN_ROOM", { GS_S_FIELD_MAP } ) )
        return;

    KSerializer ks;
    ks.BeginReading( &ev.m_kbuff );
    KEGS_JOIN_ROOM_REQ req{};
    if( !ks.Get( req ) )
    {
        ks.EndReading();
        fprintf( stderr, "[sess %llu] JOIN_ROOM parse failed\n",
                 (unsigned long long)m_id );
        return;
    }
    ks.EndReading();

    KEGS_JOIN_ROOM_ACK ack{};
    Room* room = RoomManager::Get().Find( (uint64_t)req.m_iRoomUID );
    if( room == nullptr )               // source: !GetRoomInfo -> ERR_ROOM_16
    {
        ack.m_iOK = P4_ERR_ROOM_16;
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_JOIN_ROOM_ACK, ack );
        SendEvent( out );
        return;
    }
    if( m_roomUID != 0 )                // already in a room (ours; mgr-side
    {                                   // check in the original)
        ack.m_iOK = P4_ERR_ROOM_46;
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_JOIN_ROOM_ACK, ack );
        SendEvent( out );
        return;
    }
    // wrong-channel join prevention (GSUserRoomCommon.cpp:477)
    if( room->Info().m_uiRoomListID != m_roomListID )
    {
        ack.m_iOK = P4_ERR_ROOM_16;
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_JOIN_ROOM_ACK, ack );
        SendEvent( out );
        fprintf( stderr, "[sess %llu] JOIN_ROOM rejected: room list=%u viewer list=%u\n",
                 (unsigned long long)m_id,
                 room->Info().m_uiRoomListID, m_roomListID );
        return;
    }
    // source switch: RT_DUNGEON via JOIN_ROOM -> ERR_ROOM_46 (party path)
    if( room->Info().m_RoomType == 1 /* RT_DUNGEON */ )
    {
        ack.m_iOK = P4_ERR_ROOM_46;
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_JOIN_ROOM_ACK, ack );
        SendEvent( out );
        return;
    }

    KRoomUserInfo ui{};
    ui.m_iGSUID = m_id;
    ui.m_iOwnerUserUID = m_accountUid;
    ui.m_cAuthLevel = (char)m_authLevel;
    ui.m_nUnitUID = m_charUID;
    ui.m_cUnitClass = (char)m_charClass;
    ui.m_wstrNickName = m_charName;
    ui.m_wstrIP = PeerIp();
    ui.m_ucLevel = (unsigned char)m_charLevel;
    // Phase 11: GetRoomUserInfo stat fill by the joined room's type.
    FillRoomUserStat( ui.m_kGameStat, room->Info().m_RoomType,
                      room->Info().m_iPVPChannelClass );
    // D15-1: dungeon joins carry the socket/set bonus rates (PVP = 0).
    if( room->Info().m_RoomType == 1 /* RT_DUNGEON */ )
    {
        if( m_bonusExpRate > 0.0f )
            ui.m_mapBonusRate[(char)KRoomUserInfo::BT_SOCKET_OPT_EXP_RATE] =
                m_bonusExpRate;
        if( m_bonusEdRate > 0.0f )
            ui.m_mapBonusRate[(char)KRoomUserInfo::BT_SOCKET_OPT_ED_RATE] =
                m_bonusEdRate;
    }

    const int slot = room->Enter( m_id, m_charUID, ui );
    if( slot < 0 )
    {
        ack.m_iOK = P4_ERR_ROOM_47;          // room full
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_JOIN_ROOM_ACK, ack );
        SendEvent( out );
        return;
    }

    ack.m_iOK = P4_NET_OK;
    ack.m_RoomInfo = room->Info();
    ack.m_vecSlot = room->SlotWireList();
    ack.m_wstrCNIP = L"";
    KEvent out;
    out.SetData( PI_GS_USER, nullptr, EGS_JOIN_ROOM_ACK, ack );
    SendEvent( out );

    m_roomUID = room->UID();
    m_roomSlot = slot;
    FieldLeave();                            // Phase 6: room entry leaves the field
    m_state = GS_S_ROOM;

    // ERM_JOIN_ROOM_NOT -> existing members
    KEGS_JOIN_ROOM_NOT notPkt{};
    for( const KRoomSlotInfo& s : room->SlotWireList() )
        if( s.m_kRoomUserInfo.m_nUnitUID == m_charUID )
            notPkt.m_JoinSlot = s;
    for( int64_t sid : room->SessionIDs() )
    {
        if( sid == (int64_t)m_id )
            continue;
        Session* peer = FindById( (uint64_t)sid );
        if( peer == nullptr )
            continue;
        KEvent nout;
        nout.SetData( PI_GS_USER, nullptr, EGS_JOIN_ROOM_NOT, notPkt );
        peer->SendEvent( nout );
    }
    fprintf( stderr, "[sess %llu] JOIN_ROOM ok room=%llu slot=%d\n",
             (unsigned long long)m_id, (unsigned long long)m_roomUID, slot );
}

// GSUserRoomCommon.cpp:853 EGS_LEAVE_ROOM_REQ (reason 115 = player quit).
void Session::HandleLeaveRoom( KEvent& ev )
{
    if( !CheckState( "LEAVE_ROOM", { GS_S_ROOM } ) )
        return;

    KSerializer ks;
    ks.BeginReading( &ev.m_kbuff );
    KEGS_LEAVE_ROOM_REQ req{};
    if( !ks.Get( req ) )
    {
        ks.EndReading();
        fprintf( stderr, "[sess %llu] LEAVE_ROOM parse failed\n",
                 (unsigned long long)m_id );
        return;
    }
    ks.EndReading();

    Room* room = GetRoom();
    KEGS_LEAVE_ROOM_ACK ack{};
    ack.m_iOK = P4_NET_OK;
    ack.m_iReason = req.m_iReason;

    if( room != nullptr )
    {
        const bool empty = room->Leave( m_id );
        // ERM_LEAVE_ROOM_NOT to the peers still inside
        if( !empty )
        {
            KEGS_LEAVE_ROOM_NOT notPkt{};
            notPkt.m_cRoomState = (char)room->State();
            notPkt.m_iUnitUID = m_charUID;
            notPkt.m_iReason = req.m_iReason;
            notPkt.m_vecSlot = room->SlotWireList();
            for( int64_t sid : room->SessionIDs() )
            {
                Session* peer = FindById( (uint64_t)sid );
                if( peer == nullptr )
                    continue;
                KEvent nout;
                nout.SetData( PI_GS_USER, nullptr, EGS_LEAVE_ROOM_NOT, notPkt );
                peer->SendEvent( nout );
            }
        }
        if( empty )
            RoomManager::Get().Destroy( room->UID() );
    }

    KEvent out;
    out.SetData( PI_GS_USER, nullptr, EGS_LEAVE_ROOM_ACK, ack );
    SendEvent( out );

    m_roomUID = 0;
    m_roomSlot = -1;
    // Phase 16: ClearTempInventory on room exit (GSUserRoomCommon.cpp:2724)
    // -- temp items are dropped with the room.  The D8 picked-item tally
    // lives on the room user (KRoomUser::Reset at RoomUser.cpp:232) and
    // dies with the room the same way.
    m_tempItems.clear();
    m_tempNextUID = 0;
    m_itemTally.clear();
    // original FSM: ERM_LEAVE_ROOM_ACK (GSUserRoomCommon.cpp:907, verified
    // in S_ROOM) runs the leave-success path -> StateTransition
    // I_TO_FIELD_MAP (GSUserField.cpp:681) -- the FIELD_LOADING gate
    // {SERVER_SELECT, FIELD_MAP} rejects S_ROOM, so the session must land
    // in S_FIELD_MAP here (in-process collapse folds the ERM round-trip
    // into this handler).
    m_state = GS_S_FIELD_MAP;
    fprintf( stderr, "[sess %llu] LEAVE_ROOM reason=%d (FSM -> FIELD_MAP)\n",
             (unsigned long long)m_id, req.m_iReason );
}

// EGS_CHANGE_READY_REQ (118): slot ready flip + broadcast. The client has
// no auto-ready, so the testclient sends ready=true before GAME_START.
void Session::HandleChangeReady( KEvent& ev )
{
    // VERIFY_STATE( (n, KGSFSM::S_...) ): wrong-state replies
    // ERR_WRONG_STATE_00 (531) on this req's ACK (support_FSM.h)
    if( !CheckState( "CHANGE_READY", { GS_S_ROOM } ) )
        return;
    if( !RoomGate( "CHANGE_READY", RS_WAIT ) )
        return;

    KSerializer ks;
    ks.BeginReading( &ev.m_kbuff );
    KEGS_CHANGE_READY_REQ req{};
    if( !ks.Get( req ) )
    {
        ks.EndReading();
        fprintf( stderr, "[sess %llu] CHANGE_READY parse failed\n",
                 (unsigned long long)m_id );
        return;
    }
    ks.EndReading();

    if( m_tradeUID != 0 )               // GSUserPvp.cpp: 거래 중 ·레디 변화
    {
        KEGS_CHANGE_READY_ACK ack32{};
        ack32.m_iOK = P4_ERR_ROOM_32;   // ERR_ROOM_32: trade in progress
        KEvent out32;
        out32.SetData( PI_GS_USER, nullptr, EGS_CHANGE_READY_ACK, ack32 );
        SendEvent( out32 );
        return;
    }

    Room* room = GetRoom();
    room->SetReady( m_id, req.m_bReady );

    KEGS_CHANGE_READY_ACK ack{};
    ack.m_iOK = P4_NET_OK;
    KEvent out;
    out.SetData( PI_GS_USER, nullptr, EGS_CHANGE_READY_ACK, ack );
    SendEvent( out );

    KEGS_CHANGE_READY_NOT notPkt{};
    notPkt.m_UnitUID = m_charUID;
    notPkt.m_bReady = req.m_bReady;
    BroadcastToRoom( room, EGS_CHANGE_READY_NOT, notPkt );
    fprintf( stderr, "[sess %llu] CHANGE_READY %d\n",
             (unsigned long long)m_id, (int)req.m_bReady );
}

// GSUserRoomCommon.cpp:1114 ERM_GAME_START_REQ (S_WAIT + host + all ready).
void Session::HandleGameStart( KEvent& ev )
{
    // VERIFY_STATE( (n, KGSFSM::S_...) ): wrong-state replies
    // ERR_WRONG_STATE_00 (531) on this req's ACK (support_FSM.h)
    if( !CheckState( "STATE_CHANGE_GAME_START", { GS_S_ROOM } ) )
        return;
    if( !RoomGate( "GAME_START", RS_WAIT ) )
        return;

    KSerializer ks;
    ks.BeginReading( &ev.m_kbuff );
    KEGS_STATE_CHANGE_GAME_START_REQ req{};
    if( !ks.Get( req ) )
    {
        ks.EndReading();
        fprintf( stderr, "[sess %llu] GAME_START parse failed\n",
                 (unsigned long long)m_id );
        return;
    }
    ks.EndReading();

    Room* room = GetRoom();
    KEGS_STATE_CHANGE_GAME_START_ACK ack{};
    if( !room->IsHost( m_roomSlot ) )
    {
        // VERIFY_HOST fails the packet (no reply in the original -- the
        // client waits ACK; answer with the not-ready code instead so the
        // UI can retry)
        ack.m_iOK = P4_ERR_ROOM_10;
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_STATE_CHANGE_GAME_START_ACK, ack );
        SendEvent( out );
        fprintf( stderr, "[sess %llu] GAME_START from non-host\n",
                 (unsigned long long)m_id );
        return;
    }
    if( !room->StartGame() )                // gate: all occupied ready
    {
        ack.m_iOK = P4_ERR_ROOM_10;
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_STATE_CHANGE_GAME_START_ACK, ack );
        SendEvent( out );
        fprintf( stderr, "[sess %llu] GAME_START not ready\n",
                 (unsigned long long)m_id );
        return;
    }

    ack.m_iOK = P4_NET_OK;
    KEvent out;
    out.SetData( PI_GS_USER, nullptr, EGS_STATE_CHANGE_GAME_START_ACK, ack );
    SendEvent( out );

    // Phase 4b: snapshot every member's pre-run EXP (RoomUser::GetOldEXP,
    // "이전 EXP" shown on the result screen).
    if( m_unitDB )
    {
        for( int64_t sid : room->SessionIDs() )
        {
            Session* s = Session::FindById( (uint64_t)sid );
            if( s == nullptr ) continue;
            UnitDB::UnitRow row;
            if( m_unitDB->GetUnit( s->m_charUID, s->m_loggedInUid, row ) )
                s->m_oldExpAtStart = row.exp;
        }
    }

    // Phase 4c: relative-monster-level base --
    // GetAverageUserLevelAtDungeonStart (DungeonRoom.cpp STAGE_LOAD).
    {
        int sum = 0, n = 0;
        for( int64_t sid : room->SessionIDs() )
        {
            Session* s = Session::FindById( (uint64_t)sid );
            if( s == nullptr ) continue;
            sum += s->m_charLevel;
            ++n;
        }
        room->SetAvgLevel( n > 0 ? sum / n : 1 );
    }

    // ERM_GAME_START_NOT (GSUserRoomCommon.cpp:1258)
    KEGS_STATE_CHANGE_GAME_START_NOT notPkt{};
    notPkt.m_cRoomState = (char)room->State();          // RS_LOAD
    notPkt.m_iGameType = P4_GT_DUNGEON;
    notPkt.m_iSpirit = 0;                               // SetSpirit(0) ok
    notPkt.m_sWorldID = req.m_sWorldID;
    notPkt.m_vecSlot = room->SlotWireList();
    notPkt.m_vecInventorySlotInfo.clear();              // empty inventory (P3)
    BroadcastToRoom( room, EGS_STATE_CHANGE_GAME_START_NOT, notPkt );
    fprintf( stderr, "[sess %llu] GAME_START -> LOAD world=%d\n",
             (unsigned long long)m_id, (int)req.m_sWorldID );
}

// GSUserRoomCommon.cpp:1259 EGS_GAME_LOADING_REQ (S_LOAD/S_PLAY gate).
void Session::HandleGameLoading( KEvent& ev )
{
    // VERIFY_STATE( (n, KGSFSM::S_...) ): wrong-state replies
    // ERR_WRONG_STATE_00 (531) on this req's ACK (support_FSM.h)
    if( !CheckState( "GAME_LOADING", { GS_S_ROOM } ) )
        return;
    Room* room = GetRoom();
    if( room == nullptr ||
        ( room->State() != RS_LOAD && room->State() != RS_PLAY ) )
    {
        fprintf( stderr, "[sess %llu] GAME_LOADING: bad room state\n",
                 (unsigned long long)m_id );
        return;
    }

    KSerializer ks;
    ks.BeginReading( &ev.m_kbuff );
    KEGS_GAME_LOADING_REQ req{};
    if( !ks.Get( req ) )
    {
        ks.EndReading();
        fprintf( stderr, "[sess %llu] GAME_LOADING parse failed\n",
                 (unsigned long long)m_id );
        return;
    }
    ks.EndReading();

    KPacketOK ack{};
    ack.m_iOK = P4_NET_OK;
    KEvent out;
    out.SetData( PI_GS_USER, nullptr, EGS_GAME_LOADING_ACK, ack );
    SendEvent( out );

    if( room->State() == RS_PLAY )
        return;                              // S_PLAY -> ACK only

    const int r = room->SetLoadingProgress( m_roomSlot,
                                            req.m_iLoadingProgress );
    if( r == 0 )
        return;

    KEGS_GAME_LOADING_NOT notPkt{};
    notPkt.m_iUnitUID = m_charUID;
    notPkt.m_iLoadingProgress = req.m_iLoadingProgress;
    BroadcastToRoom( room, EGS_GAME_LOADING_NOT, notPkt );

    if( r == 2 )
    {
        // Room.cpp:613 CheckAllPlayerFinishLoading -> ALL_UNIT_OK + PLAY
        KEGS_GAME_LOADING_ALL_UNIT_OK_NOT allOk{};
        BroadcastToRoom( room, EGS_GAME_LOADING_ALL_UNIT_OK_NOT, allOk );

        KEGS_PLAY_START_NOT playNot{};
        playNot.m_RoomState = (char)room->State();      // RS_PLAY
        playNot.m_vecSlot = room->SlotWireList();
        playNot.m_iDungeonID = room->DungeonIDAndDiff();
        BroadcastToRoom( room, EGS_PLAY_START_NOT, playNot );
        fprintf( stderr, "[sess %llu] loading complete -> PLAY\n",
                 (unsigned long long)m_id );
    }
}

// GSUserRoomCommon.cpp:1787 EGS_MY_USER_UNIT_INFO_TO_SERVER_REQ (rank data
// push -- stored nowhere yet, ACK only).
void Session::HandleMyUserInfoToServer( KEvent& ev )
{
    if( !CheckState( "MY_USER_UNIT_INFO", { GS_S_ROOM } ) )
        return;
    KSerializer ks;
    ks.BeginReading( &ev.m_kbuff );
    KEGS_MY_USER_UNIT_INFO_TO_SERVER_REQ req{};
    if( !ks.Get( req ) )
    {
        ks.EndReading();
        return;
    }
    ks.EndReading();

    // RoomUser::SetDungeonUnitInfo: the client's full play report
    // replaces the struct (X2StateDungeonGame.cpp:2607 sends it from
    // Handler_EGS_END_GAME_NOT -- after the room entered S_RESULT).
    m_playResult = req.m_kMyPlayResult;
    m_playResultSet = true;

    KPacketOK ack{};
    ack.m_iOK = P4_NET_OK;
    KEvent out;
    out.SetData( PI_GS_USER, nullptr, EGS_MY_USER_UNIT_INFO_TO_SERVER_ACK, ack );
    SendEvent( out );

    // CheckDungeonUnitInfoSuccess: once every occupied slot has reported
    // since END_GAME, run Result_DUNGEON and broadcast RESULT_DATA.
    Room* room = GetRoom();
    if( room != nullptr && room->State() == RS_RESULT &&
        !room->Settled() && room->MarkReported( (int64_t)m_id ) )
    {
        RunSettlement( room );
    }
}

// Phase 23: the Phase-5 party helpers are defined further below; declare
// them for the CheckCharLevelUp port inside RunSettlement.
template <typename T>
static void P5Send( Session* s, uint16_t eventID, const T& pkt );
template <typename T>
static void P5BroadcastParty( Party* p, uint16_t eventID, const T& pkt );

// DungeonRoom.cpp:1519 CheckDungeonUnitInfoSuccess -> ResultProcess::
// Result_DUNGEON port. Runs once, from the last MY_USER_UNIT_INFO.
void Session::RunSettlement( Room* room )
{
    room->MarkSettled();   // single-shot (multi-thread reporters)

    const bool win = ( room->WinTeam() == TN_RED_V );
    const int gameMode = room->DungeonIDAndDiff();
    const int difficulty = room->Info().m_DifficultyLevel;
    const int playSec = room->PlaySec();
    const long long monsterWght = room->MonsterWeight();
    const int endMembers = room->Occupied();

    // collect member sessions + their wire slots (baseHP lives in the
    // slot's KRoomUserInfo.m_kGameStat -- GetBaseHP_LUA)
    std::vector<Session*> users;
    std::vector<KRoomSlotInfo> slots = room->SlotWireList();
    std::map<int64_t, int> baseHP;
    for( const KRoomSlotInfo& s : slots )
    {
        if( s.m_kRoomUserInfo.m_nUnitUID <= 0 ) continue;
        Session* u = Session::FindByCharUID( s.m_kRoomUserInfo.m_nUnitUID );
        if( u == nullptr ) continue;
        users.push_back( u );
        baseHP[u->m_charUID] = s.m_kRoomUserInfo.m_kGameStat.m_iBaseHP;
    }
    if( users.empty() )
    {
        fprintf( stderr, "[sess %llu] settlement: no members?!\n",
                 (unsigned long long)m_id );
        return;
    }

    // MVP: only when the room is full (Result_DUNGEON step 1) -- max kill
    // count (GetKillNPC_LUA forces >= 1).
    Session* mvp = nullptr;
    if( endMembers == (int)room->Info().m_MaxSlot )
    {
        int maxKill = 0;
        for( Session* u : users )
        {
            const int k = u->m_killCount < 1 ? 1 : u->m_killCount;
            if( mvp == nullptr || k > maxKill )
            {
                mvp = u;
                maxKill = k;
            }
        }
    }

    KEGS_END_GAME_DUNGEON_RESULT_DATA_NOT dataNot{};
    dataNot.m_nSec = playSec;
    dataNot.m_bIsWin = win;
    dataNot.m_iDungeonID = gameMode;
    dataNot.m_cDifficulty = (char)difficulty;
    dataNot.m_cDungeonMode = 0;

    // per-unit result + EXP apply (ResultProcess.cpp:1494-2180 A1 subset)
    for( Session* u : users )
    {
        KDungeonUnitResultInfo info{};
        info.m_UnitUID = u->m_charUID;
        info.m_bIsDie = u->m_die;
        info.m_nTotalScore = u->m_playResult.m_TotalScore;
        info.m_nComboScore = u->m_playResult.m_ComboScore;
        info.m_nTechnicalScore = u->m_playResult.m_TechScore;
        info.m_nDamaged = u->m_playResult.m_nDamageCount;
        info.m_nOldEXP = u->m_oldExpAtStart;
        info.m_nOldED = 0;
        info.m_nKillNPCNum = u->m_killCount < 1 ? 1 : u->m_killCount;

        int base = u->m_rewardEXP;
        int party = u->m_rewardPartyEXP;
        float bonusRate = 0.0f;
        bool isMVP = ( u == mvp );

        if( u->m_die )
        {
            // dead at the end: every rank RT_F, no clear (ResultProcess
            // die branch); exp components = base+party only.
            info.m_cComboRank = Settle::RT_F;
            info.m_cTechnicalRank = Settle::RT_F;
            info.m_cDamagedRank = Settle::RT_F;
            info.m_cTimeRank = Settle::RT_F;
            info.m_cTotalRank = Settle::RT_F;
            info.m_bIsMVP = false;
        }
        else
        {
            Settle::Ranks r = Settle::ComputeRanks(
                u->m_playResult.m_ComboScore,
                u->m_playResult.m_TechScore,
                u->m_playResult.m_iUsingKindOfSkill,
                u->m_playResult.m_iTotalAttackedDamage,
                u->m_playResult.m_iTotalRecoveryHP,
                baseHP[u->m_charUID],
                playSec, monsterWght, gameMode, endMembers );
            info.m_cComboRank = (char)r.combo;
            info.m_cTechnicalRank = (char)r.tech;
            info.m_cDamagedRank = (char)r.damaged;
            info.m_cTimeRank = (char)r.time;
            info.m_cTotalRank = (char)r.total;
            info.m_bIsMVP = isMVP;
            bonusRate = r.bonusRate;
        }

        Settle::ExpParts parts =
            Settle::ComposeExp( base, party, bonusRate, isMVP && !u->m_die );
        info.m_nEXP = parts.base;
        info.m_nPartyBonusEXP = parts.party;
        info.m_nClearBonusEXP = parts.clearBonus;
        info.m_nRankBonusEXP = parts.rankBonus;
        info.m_nMvpBonusEXP = parts.mvpBonus;
        info.m_nED = 0;   // no server-side ED drops in A1

        dataNot.m_vecDungeonUnitInfo.push_back( info );
        dataNot.m_mapHaveExpInDungeon[u->m_charUID] = u->m_earnedExp;

        // ---- apply bonus EXP (GSUserDungeon.cpp:722 ERM_UPDATE) ---------
        if( m_unitDB )
        {
            UnitDB::UnitRow row;
            if( m_unitDB->GetUnit( u->m_charUID, u->m_loggedInUid, row ) )
            {
                const int curLevel = UnitDB::CheckLevelUp( row.exp );
                int bonus = parts.Bonus();
                if( curLevel >= 70 ) bonus = 0;   // Result ResetEXP cap
                const int newExp = row.exp + bonus;
                if( bonus != 0 )
                {
                    m_unitDB->SetUnitExp( u->m_charUID, u->m_loggedInUid,
                                          newExp );
                    u->m_charLevel = UnitDB::CheckLevelUp( newExp );
                }

                // dungeon_clear upsert (GSUserDungeon.cpp:886): per-user
                // clear = win && alive, GameMode = base + DL_* digit with
                // the lower-difficulty fall-through; tutorial raw id.
                if( win && !u->m_die )
                {
                    const bool tutorial =
                        ( gameMode >= 39000 && gameMode <= 39999 );
                    const int diff = tutorial ? 0 : ( gameMode % 10 );
                    const int baseID = tutorial ? gameMode
                                                : ( gameMode - diff );
                    for( int d = 0; d <= diff; ++d )
                        m_unitDB->RecordDungeonClear(
                            u->m_charUID, baseID + d,
                            info.m_nTotalScore, info.m_cTotalRank );
                }
            }
        }
    }

    // DungeonRoom.cpp:1767 RESULT_DATA first, then per-user unit update
    // (BroadCastUpdateUnitInfoWithPartyCheck -> EGS_UPDATE_UNIT_INFO_NOT).
    BroadcastToRoom( room, EGS_END_GAME_DUNGEON_RESULT_DATA_NOT, dataNot );

    for( Session* u : users )
    {
        if( m_unitDB == nullptr ) break;
        UnitDB::UnitRow row;
        if( !m_unitDB->GetUnit( u->m_charUID, u->m_loggedInUid, row ) )
            continue;

        // Phase 23 (level-up refresh, closes the Phase 11 "level-up
        // refresh NOT" defer): CheckCharLevelUp (GSUserFunction.cpp:7405)
        // runs inside ERM_UPDATE_DUNGEON_UNIT_INFO_NOT (GSUserDungeon:841)
        // BEFORE that handler's own tail (GetUnitInfo + m_bGameEnd=true at
        // :1444-1447), so a level rise emits, in original order:
        //   1. SendUpdatePartyUnitInfo (:7431 -> NewPartyListManager:728
        //      EPM -> NewCnParty:1522 broadcast -> EGS_UPDATE_PARTY_USER_INFO_
        //      NOT to EVERY member incl. the leveler;
        //   2. SERV_CHAR_LEVEL_UP_ITEM (active, active_flags_tw:163) full
        //      refresh (:8363-8369): self only, gameEnd=false, empty
        //      vec/mapItemObtained;
        //   3. room CHAR_LEVEL_UP_NOT (:8388 -> relay, Phase 21);
        //   4. only then the gameEnd=true result update below.
        if( u->m_charLevel > u->m_notifiedLevel )
        {
            if( Party* p = u->GetParty() )
            {
                KEGS_UPDATE_PARTY_USER_INFO_NOT pn{};
                pn.m_iUnitUID   = u->m_charUID;
                pn.m_cUnitClass = (char)u->m_charClass;
                pn.m_ucLevel    = (unsigned char)u->m_charLevel;
                // GetUnitState (GSUserFunction.cpp:8501) + the stateCode
                // rule of NewPartyListManager.cpp:728: field ->
                // CUS_FIELD_MAP + mapID; dungeon room -> CUS_DUNGEON_PLAY
                // (no room-state check); pvp -> WAIT/PLAY by room state,
                // anything else keeps the FIELD_MAP default (original
                // switch has no case). CUS values: X2Lib/X2Unit.h.
                pn.m_cState     = 1;   // CUS_FIELD_MAP
                pn.m_iStateCode = 0;
                if( u->m_state == GS_S_FIELD_MAP )
                    pn.m_iStateCode = u->m_mapID;
                else if( Room* r = u->GetRoom() )
                {
                    if( r->Info().m_RoomType == 1 /* RT_DUNGEON */ )
                        pn.m_cState = 7;              // CUS_DUNGEON_PLAY
                    else if( r->Info().m_RoomType == 0 /* RT_PVP */ )
                    {
                        if( r->State() == RS_WAIT )
                            pn.m_cState = 4;          // CUS_PVP_WAIT
                        else if( r->State() == RS_PLAY )
                            pn.m_cState = 5;          // CUS_PVP_PLAY
                    }
                }
                P5BroadcastParty( p, EGS_UPDATE_PARTY_USER_INFO_NOT, pn );
                fprintf( stderr,
                         "[sess %llu] party level refresh uid=%lld lv=%d\n",
                         (unsigned long long)m_id,
                         (long long)u->m_charUID, u->m_charLevel );
            }

            // SERV_CHAR_LEVEL_UP_ITEM refresh: same BuildUnitInfo fill as
            // the result update, but gameEnd stays false and the two maps
            // stay empty (GSUserFunction:8363 only sets m_kUnitInfo).
            KEGS_UPDATE_UNIT_INFO_NOT upLv{};
            upLv.m_kUnitInfo = u->BuildUnitInfo( row );
            KEvent outLv;
            outLv.SetData( PI_GS_USER, nullptr, EGS_UPDATE_UNIT_INFO_NOT,
                           upLv );
            u->SendEvent( outLv );

            // D11-6 (Phase 21): in-room branch (GSUserFunction:8386-8397
            // -> room relay -> EGS to every member): base stat + game
            // stat. The level-up ITEM (EI_CHAR_LEVEL_UP_ITEM=160267) is a
            // D14-1 event island -- data-dead here (Phase 23 note).
            KEGS_CHAR_LEVEL_UP_NOT notLv{};
            notLv.m_iUnitUID = u->m_charUID;
            notLv.m_ucLevel = (unsigned char)u->m_charLevel;
            UnitDB::StatRow st{};
            if( u->m_unitDB )
                u->m_unitDB->GetUnitStat( u->m_charClass, u->m_charLevel,
                                          st );
            notLv.m_kBaseStat.m_iBaseHP    = st.hp;
            notLv.m_kBaseStat.m_iAtkPhysic = st.atkP;
            notLv.m_kBaseStat.m_iAtkMagic  = st.atkM;
            notLv.m_kBaseStat.m_iDefPhysic = st.defP;
            notLv.m_kBaseStat.m_iDefMagic  = st.defM;
            u->FillRoomUserStat( notLv.m_kGameStat, 1 /* RT_DUNGEON */, 0 );
            BroadcastToRoom( room, EGS_CHAR_LEVEL_UP_NOT, notLv );
            u->m_notifiedLevel = u->m_charLevel;
            fprintf( stderr,
                     "[sess %llu] CHAR_LEVEL_UP_NOT uid=%lld lv=%d\n",
                     (unsigned long long)m_id,
                     (long long)u->m_charUID, u->m_charLevel );
        }

        // Result tail (GSUserDungeon.cpp:1433 ERM_SET_UNIT_INFO_NOT is the
        // internal room-side KRoomUserInfo refresh -- collapsed in the
        // single-process port, room members read live session state).
        KEGS_UPDATE_UNIT_INFO_NOT up{};
        up.m_kUnitInfo = u->BuildUnitInfo( row );
        up.m_bGameEnd = true;
        // Phase 17 (D8): ResultProcess.cpp:1776 GetItemList ->
        // ERM_UPDATE_DUNGEON_UNIT_INFO_NOT.m_mapGetItem ->
        // GSUserDungeon.cpp:1447 m_mapItemObtained (result-screen
        // acquired-items lines).
        up.m_mapItemObtained = u->m_itemTally;
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_UPDATE_UNIT_INFO_NOT, up );
        u->SendEvent( out );
    }

    fprintf( stderr,
             "[sess %llu] settlement: win=%d playSec=%d wght=%lld members=%zu mvp=%s\n",
             (unsigned long long)m_id, (int)win, playSec, monsterWght,
             users.size(), mvp != nullptr ? "yes" : "no" );
}

// GSUserDungeon.cpp:63 EGS_DUNGEON_PLAY_INFO_TO_SERVER_NOT -- no reply.
void Session::HandleDungeonPlayInfoNot( KEvent& ev )
{
    if( !CheckState( "DUNGEON_PLAY_INFO", { GS_S_ROOM } ) )
        return;
    KSerializer ks;
    ks.BeginReading( &ev.m_kbuff );
    KEGS_DUNGEON_PLAY_INFO_TO_SERVER_NOT req{};
    if( ks.Get( req ) )
    {
        // RoomUser::SetDungeonPlayInfo: live overwrite of the subset
        // (the final MY_USER_UNIT_INFO report replaces everything later).
        m_playResult.m_ComboScore = req.m_ComboScore;
        m_playResult.m_TechScore = req.m_TechScore;
        m_playResult.m_nDamageCount = req.m_nDamageCount;
        m_playResult.m_iTotalAttackedDamage = req.m_iTotalAttackedDamage;
        m_playResult.m_iTotalRecoveryHP = req.m_iTotalRecoveryHP;
        m_playResult.m_iUsingKindOfSkill = req.m_iUsingKindOfSkill;
    }
    ks.EndReading();
}

// GSUserDungeon.cpp:70 EGS_DUNGEON_STAGE_LOAD_REQ (S_PLAY) -> ACK +
// STAGE_LOAD_NOT with the real NPC list (Phase 4c, deviation #1): the
// original CenterServer fills m_mapNPCData from the dungeon script via
// CXSLDungeon::GetNPCData -- NPC_GROUP entries, rate roll, random
// START_POS, uid issue + InsertSubStageNpcList (DungeonRoom.cpp:3400+).
void Session::HandleStageLoad( KEvent& ev )
{
    // VERIFY_STATE( (n, KGSFSM::S_...) ): wrong-state replies
    // ERR_WRONG_STATE_00 (531) on this req's ACK (support_FSM.h)
    if( !CheckState( "DUNGEON_STAGE_LOAD", { GS_S_ROOM } ) )
        return;
    if( !RoomGate( "STAGE_LOAD", RS_PLAY ) )
        return;

    KSerializer ks;
    ks.BeginReading( &ev.m_kbuff );
    KEGS_DUNGEON_STAGE_LOAD_REQ req{};
    if( !ks.Get( req ) )
    {
        ks.EndReading();
        fprintf( stderr, "[sess %llu] STAGE_LOAD parse failed\n",
                 (unsigned long long)m_id );
        return;
    }
    ks.EndReading();

    Room* room = GetRoom();
    room->SetStage( req.m_iStageID );
    room->ResetStageLoaded();

    KPacketOK ack{};
    ack.m_iOK = P4_NET_OK;
    KEvent out;
    out.SetData( PI_GS_USER, nullptr, EGS_DUNGEON_STAGE_LOAD_ACK, ack );
    SendEvent( out );

    KEGS_DUNGEON_STAGE_LOAD_NOT notPkt{};
    notPkt.m_iStageID = req.m_iStageID;
    notPkt.m_iNumMember = room->Occupied();
    notPkt.m_mapNPCData.clear();
    notPkt.m_mapAttribNpcInfo.clear();       // no attribute NPCs in 30040
    // D9b (Phase 19): original EGS_DUNGEON_STAGE_LOAD_NOT (DungeonRoom.cpp
    // ~:3940) sets m_fItemDropEventProbRate = REE_DROP_EVENT_PROB_DEFAULT
    // (=1, Room.h:43) whenever CheckItemDropProbEvent finds no active
    // GET_ITEM_DROP event (else-branch). Rate 1 in NpcDropItem's rate loop
    // (KDropTable.cpp:1299-1310) is exactly one lottery roll -- the roll
    // this server already performs. TW ships no GET_ITEM_DROP instances
    // (EventData.lua only defines AddReward templates; instances are
    // admin-DB driven), so 1.f is the ship-state baseline. No pc-bang
    // event either -> false matches the original's reset.
    notPkt.m_fItemDropEventProbRate = 1.f;
    notPkt.m_bWithPlayPcBangEvent = false;

    // Phase 4c: stage NPC list from the dungeon script (stage_npc.h).
    int spawned = 0;
    if( const StageNpc::Dungeon* sd =
            StageNpc::Find( room->DungeonIDAndDiff() ) )
    {
        auto stIt = sd->stages.find( req.m_iStageID );
        if( stIt != sd->stages.end() )
        {
            int base = room->AvgLevel();
            if( base < sd->minLevel ) base = sd->minLevel;
            if( base > sd->maxLevel ) base = sd->maxLevel;
            for( size_t sub = 0; sub < stIt->second.size(); ++sub )
            {
                KNPCList list;
                for( const StageNpc::Entry& e : stIt->second[sub] )
                {
                    // FetchNPCData rate roll (XSLDungeon.cpp:322)
                    if( e.rate < ( rand() % 100 ) )
                        continue;
                    KNPCUnitReq r;          // ctor -> Init()
                    r.m_UID = room->AllocNpcUID();
                    r.m_NPCID = e.npcID;
                    r.m_Level = static_cast<char>(
                        sd->relative ? base + e.level : e.level );
                    r.m_KeyCode = static_cast<char>( e.keyCode );
                    r.m_bFocusCamera = e.focusCamera;
                    r.m_nStartPos = e.starts.empty()
                        ? 0
                        : e.starts[ static_cast<size_t>(
                              rand() % static_cast<int>( e.starts.size() ) ) ];
                    r.m_bActive = e.active;
                    r.m_bShowGage = e.showGage;
                    r.m_AddPos.x = e.addX;
                    r.m_AddPos.y = e.addY;
                    r.m_AddPos.z = e.addZ;
                    r.m_bHasBossGage = e.hasBossGage;
                    r.m_bShowBossName = e.showBossName;
                    r.m_bShowSubBossName = e.showSubBossName;
                    r.m_bSiegeMode = e.siegeMode;
                    r.m_bIsRight = e.isRight;
                    r.m_bNoDrop = e.noDrop;
                    r.m_fUnitScale = e.unitScale;
                    r.m_cMonsterGrade = static_cast<char>( e.grade );
                    r.m_usBossGaugeHPLines =
                        static_cast<u_short>( e.bossGaugeHpLines );
                    r.m_bAllyNpc = e.allyNpc;

                    Room::NpcSpawn sp;
                    sp.npcID  = e.npcID;
                    sp.level  = r.m_Level;
                    sp.grade  = e.grade;
                    sp.attrib = false;
                    sp.active = e.active;
                    sp.noDrop = e.noDrop;
                    room->AddNpc( r.m_UID, sp );
                    room->RegisterSubStageNpc( req.m_iStageID,
                                               static_cast<int>( sub ),
                                               r.m_UID, e.grade, e.active );
                    list.m_NPCList.push_back( r );
                    ++spawned;
                }
                // GetNPCData inserts every substage (even when empty)
                notPkt.m_mapNPCData[ static_cast<int>( sub ) ] = list;
            }
        }
    }
    BroadcastToRoom( room, EGS_DUNGEON_STAGE_LOAD_NOT, notPkt );
    fprintf( stderr, "[sess %llu] STAGE_LOAD stage=%d npc=%d\n",
             (unsigned long long)m_id, req.m_iStageID, spawned );
}

// GSUserDungeon.cpp:107 EGS_DUNGEON_STAGE_LOAD_COMPLETE_REQ -> ACK +
// LOAD_COMPLETE_NOT + STAGE_START_NOT.
void Session::HandleStageLoadComplete( KEvent& ev )
{
    // original _VERIFY_STATE_REPEAT_FILTER (GSUserDungeon.cpp:111): session
    // state S_ROOM answers ERR_WRONG_STATE_00 before the room-state gate.
    if( !CheckState( "STAGE_LOAD_COMPLETE", { GS_S_ROOM } ) )
        return;
    if( !RoomGate( "STAGE_LOAD_COMPLETE", RS_PLAY ) )
        return;

    KSerializer ks;
    ks.BeginReading( &ev.m_kbuff );
    KEGS_DUNGEON_STAGE_LOAD_COMPLETE_REQ req{};
    if( !ks.Get( req ) )
    {
        ks.EndReading();
        fprintf( stderr, "[sess %llu] STAGE_LOAD_COMPLETE parse failed\n",
                 (unsigned long long)m_id );
        return;
    }
    ks.EndReading();

    Room* room = GetRoom();

    KPacketOK ack{};
    ack.m_iOK = P4_NET_OK;
    KEvent out;
    out.SetData( PI_GS_USER, nullptr, EGS_DUNGEON_STAGE_LOAD_COMPLETE_ACK, ack );
    SendEvent( out );

    KEGS_DUNGEON_STAGE_LOAD_COMPLETE_NOT notPkt{};
    notPkt.m_iSlotID = m_roomSlot;
    notPkt.m_iUnitUID = m_charUID;
    BroadcastToRoom( room, EGS_DUNGEON_STAGE_LOAD_COMPLETE_NOT, notPkt );

    KEGS_DUNGEON_STAGE_START_NOT startNot{};
    startNot.m_iStageID = room->Stage();
    BroadcastToRoom( room, EGS_DUNGEON_STAGE_START_NOT, startNot );
}

// GSUserDungeon.cpp:184 EGS_DUNGEON_SUB_STAGE_OPEN_REQ -> ACK + OPEN_NOT.
void Session::HandleSubStageOpen( KEvent& ev )
{
    // VERIFY_STATE( (n, KGSFSM::S_...) ): wrong-state replies
    // ERR_WRONG_STATE_00 (531) on this req's ACK (support_FSM.h)
    if( !CheckState( "DUNGEON_SUB_STAGE_OPEN", { GS_S_ROOM } ) )
        return;
    if( !RoomGate( "SUB_STAGE_OPEN", RS_PLAY ) )
        return;

    KSerializer ks;
    ks.BeginReading( &ev.m_kbuff );
    KEGS_DUNGEON_SUB_STAGE_OPEN_REQ req{};
    if( !ks.Get( req ) )
    {
        ks.EndReading();
        return;
    }
    ks.EndReading();

    Room* room = GetRoom();
    room->SetSubStage( req.m_iSubStageID );

    KPacketOK ack{};
    ack.m_iOK = P4_NET_OK;
    KEvent out;
    out.SetData( PI_GS_USER, nullptr, EGS_DUNGEON_SUB_STAGE_OPEN_ACK, ack );
    SendEvent( out );

    KEGS_DUNGEON_SUB_STAGE_OPEN_NOT notPkt{};
    notPkt.m_iSubStageID = req.m_iSubStageID;
    BroadcastToRoom( room, EGS_DUNGEON_SUB_STAGE_OPEN_NOT, notPkt );
    fprintf( stderr, "[sess %llu] SUB_STAGE_OPEN sub=%d\n",
             (unsigned long long)m_id, (int)req.m_iSubStageID );
}

// GSUserDungeon.cpp:213 EGS_DUNGEON_SUB_STAGE_GO_NEXT_REQ -> ACK +
// GO_NEXT_ALL_NOT.
void Session::HandleSubStageGoNext( KEvent& ev )
{
    // VERIFY_STATE( (n, KGSFSM::S_...) ): wrong-state replies
    // ERR_WRONG_STATE_00 (531) on this req's ACK (support_FSM.h)
    if( !CheckState( "DUNGEON_SUB_STAGE_GO_NEXT", { GS_S_ROOM } ) )
        return;
    if( !RoomGate( "SUB_STAGE_GO_NEXT", RS_PLAY ) )
        return;

    KSerializer ks;
    ks.BeginReading( &ev.m_kbuff );
    KEGS_DUNGEON_SUB_STAGE_GO_NEXT_REQ req{};
    if( !ks.Get( req ) )
    {
        ks.EndReading();
        return;
    }
    ks.EndReading();

    Room* room = GetRoom();
    room->SetSubStage( req.m_iNextStageID );

    KPacketOK ack{};
    ack.m_iOK = P4_NET_OK;
    KEvent out;
    out.SetData( PI_GS_USER, nullptr, EGS_DUNGEON_SUB_STAGE_GO_NEXT_ACK, ack );
    SendEvent( out );

    KEGS_DUNGEON_SUB_STAGE_GO_NEXT_ALL_NOT notPkt{};
    notPkt.m_iBeforeStageID = req.m_iBeforeStageID;
    notPkt.m_iNextStageID = req.m_iNextStageID;
    BroadcastToRoom( room, EGS_DUNGEON_SUB_STAGE_GO_NEXT_ALL_NOT, notPkt );
}

// GSUserDungeon.cpp:242 EGS_DUNGEON_SUB_STAGE_LOAD_COMPLETE_REQ -> ACK;
// when everyone is loaded -> DungeonSubStageStartProcess: RESET + SUB_START_NOT.
void Session::HandleSubStageLoadComplete( KEvent& ev )
{
    // VERIFY_STATE( (n, KGSFSM::S_...) ): wrong-state replies
    // ERR_WRONG_STATE_00 (531) on this req's ACK (support_FSM.h)
    if( !CheckState( "DUNGEON_SUB_STAGE_LOAD_COMPLETE", { GS_S_ROOM } ) )
        return;
    if( !RoomGate( "SUB_STAGE_LOAD_COMPLETE", RS_PLAY ) )
        return;

    KSerializer ks;
    ks.BeginReading( &ev.m_kbuff );
    KEGS_DUNGEON_SUB_STAGE_LOAD_COMPLETE_REQ req{};
    if( !ks.Get( req ) )
    {
        ks.EndReading();
        return;
    }
    ks.EndReading();

    Room* room = GetRoom();

    KPacketOK ack{};
    ack.m_iOK = P4_NET_OK;
    KEvent out;
    out.SetData( PI_GS_USER, nullptr, EGS_DUNGEON_SUB_STAGE_LOAD_COMPLETE_ACK, ack );
    SendEvent( out );

    if( room->AllLoaded( m_roomSlot ) )
    {
        // DungeonRoom.cpp:2146 DungeonSubStageStartProcess
        const char sub = (char)room->SubStage();
        room->ResetStageLoaded();
        KEGS_DUNGEON_SUB_STAGE_START_NOT notPkt{};
        notPkt.m_iSubStageID = sub;
        BroadcastToRoom( room, EGS_DUNGEON_SUB_STAGE_START_NOT, notPkt );
        fprintf( stderr, "[sess %llu] SUB_STAGE_START sub=%d\n",
                 (unsigned long long)m_id, (int)sub );
    }
}

// DungeonRoom.cpp:5470 ERM_DUNGEON_SUB_STAGE_CLEAR_REQ -- progression from
// the real dungeon script table (room.cpp Table()).
void Session::HandleSubStageClear( KEvent& ev )
{
    // VERIFY_STATE( (n, KGSFSM::S_...) ): wrong-state replies
    // ERR_WRONG_STATE_00 (531) on this req's ACK (support_FSM.h)
    if( !CheckState( "DUNGEON_SUB_STAGE_CLEAR", { GS_S_ROOM } ) )
        return;
    if( !RoomGate( "SUB_STAGE_CLEAR", RS_PLAY ) )
        return;

    KSerializer ks;
    ks.BeginReading( &ev.m_kbuff );
    KEGS_DUNGEON_SUB_STAGE_CLEAR_REQ req{};
    if( !ks.Get( req ) )
    {
        ks.EndReading();
        return;
    }
    ks.EndReading();

    Room* room = GetRoom();
    const NextStageEdge edge =
        room->NextStage( room->Stage(), room->SubStage(),
                         req.m_iClearConditionIndex );

    KEGS_DUNGEON_SUB_STAGE_CLEAR_ACK ack{};
    ack.m_iOK = P4_NET_OK;
    ack.m_iClearType = edge.clearType;
    ack.m_iStageIndex = edge.stage;
    ack.m_iSubStageIndex = edge.sub;
    KEvent out;
    out.SetData( PI_GS_USER, nullptr, EGS_DUNGEON_SUB_STAGE_CLEAR_ACK, ack );
    SendEvent( out );
    fprintf( stderr, "[sess %llu] SUB_STAGE_CLEAR stage=%d sub=%d cond=%d -> type=%d next=(%d,%d)\n",
             (unsigned long long)m_id, room->Stage(), room->SubStage(),
             req.m_iClearConditionIndex, edge.clearType, edge.stage,
             edge.sub );
}

// EGS_DUNGEON_KILLALLNPC_CHECK_REQ (SendID; CT_GAME path) -- real check
// now (Phase 4c, deviation #4): DungeonRoom.cpp:9074
// ERM_DUNGEON_KILLALLNPC_CHECK_REQ -- host-only (SERV_FIX_NONE_NPC_...),
// IsAllSubStageNpcDie(stage, sub) against the STAGE_LOAD registry; on
// true the room also gets the id-only KILLALLNPC_CHECK_NOT (GSUserSecurity
// SendID -> client ClearDungeonGame).
void Session::HandleKillAllNpcCheck( KEvent& ev )
{
    // VERIFY_STATE( (n, KGSFSM::S_...) ): wrong-state replies
    // ERR_WRONG_STATE_00 (531) on this req's ACK (support_FSM.h)
    if( !CheckState( "DUNGEON_KILLALLNPC_CHECK", { GS_S_ROOM } ) )
        return;
    (void)ev;
    if( !RoomGate( "KILLALLNPC_CHECK", RS_PLAY ) )
        return;
    Room* room = GetRoom();
    if( !room->IsHost( m_roomSlot ) )
    {
        // original returns without any reply for non-hosts
        fprintf( stderr, "[sess %llu] KILLALLNPC from non-host\n",
                 (unsigned long long)m_id );
        return;
    }
    // Dungeons without stage data (30041/2: no NPC_GROUP script yet) keep
    // the legacy always-true; with data the check is strict.
    bool result = true;
    if( StageNpc::Find( room->DungeonIDAndDiff() ) != nullptr )
        result = room->IsAllSubStageNpcDie( room->Stage(), room->SubStage() );

    KEGS_DUNGEON_KILLALLNPC_CHECK_ACK ack{};
    ack.m_bResult = result;
    KEvent out;
    out.SetData( PI_GS_USER, nullptr, EGS_DUNGEON_KILLALLNPC_CHECK_ACK, ack );
    SendEvent( out );
    if( result )
        BroadcastIdToRoom( room, EGS_DUNGEON_KILLALLNPC_CHECK_NOT );
    fprintf( stderr, "[sess %llu] KILLALLNPC stage=%d sub=%d result=%d\n",
             (unsigned long long)m_id, room->Stage(), room->SubStage(),
             (int)result );
}

// GSUserRoomCommon.cpp:1487 EGS_END_GAME_REQ (S_PLAY + host) -> ACK ->
// EndPlay: PLAY -> RESULT + END_GAME_NOT + RESULT_DATA_NOT.
void Session::HandleEndGame( KEvent& ev )
{
    // original _VERIFY_STATE_REPEAT_FILTER (GSUserRoomCommon): session
    // state S_ROOM answers ERR_WRONG_STATE_00 before the room-state gate.
    if( !CheckState( "END_GAME", { GS_S_ROOM } ) )
        return;
    if( !RoomGate( "END_GAME", RS_PLAY ) )
        return;

    KSerializer ks;
    ks.BeginReading( &ev.m_kbuff );
    KEGS_END_GAME_REQ req{};
    if( !ks.Get( req ) )
    {
        ks.EndReading();
        return;
    }
    ks.EndReading();

    Room* room = GetRoom();
    if( !room->IsHost( m_roomSlot ) )
    {
        fprintf( stderr, "[sess %llu] END_GAME from non-host ignored\n",
                 (unsigned long long)m_id );
        return;
    }

    KPacketOK ack{};
    ack.m_iOK = P4_NET_OK;
    KEvent out;
    out.SetData( PI_GS_USER, nullptr, EGS_END_GAME_ACK, ack );
    SendEvent( out );

    room->EndPlay( req.m_iWinTeam );         // PLAY -> RESULT
    // Phase 4b: settlement (ranks/EXP/dungeon_clear/RESULT_DATA) now runs
    // from RunSettlement once every member's MY_USER_UNIT_INFO arrives --
    // original order: END_GAME_NOT -> client reports -> RESULT_DATA.

    // Room.cpp:683 EndPlay -> ERM_END_GAME_NOT
    KEGS_END_GAME_NOT notPkt{};
    notPkt.m_cRoomState = (char)room->State();
    notPkt.m_iWinTeam = req.m_iWinTeam;
    notPkt.m_vecSlot = room->SlotWireList();
    BroadcastToRoom( room, EGS_END_GAME_NOT, notPkt );
    fprintf( stderr, "[sess %llu] END_GAME winTeam=%d -> RESULT (awaiting reports)\n",
             (unsigned long long)m_id, req.m_iWinTeam );
}

// Room.cpp:1713 ERM_STATE_CHANGE_RESULT_REQ (S_RESULT + host) -> ACK +
// RESULT_NOT.
void Session::HandleStateChangeResult( KEvent& ev )
{
    // VERIFY_STATE( (n, KGSFSM::S_...) ): wrong-state replies
    // ERR_WRONG_STATE_00 (531) on this req's ACK (support_FSM.h)
    if( !CheckState( "STATE_CHANGE_RESULT", { GS_S_ROOM } ) )
        return;
    if( !RoomGate( "STATE_CHANGE_RESULT", RS_RESULT ) )
        return;

    KSerializer ks;
    ks.BeginReading( &ev.m_kbuff );
    KEGS_STATE_CHANGE_RESULT_REQ req{};
    if( !ks.Get( req ) )
    {
        ks.EndReading();
        return;
    }
    ks.EndReading();

    Room* room = GetRoom();
    if( !room->IsHost( m_roomSlot ) )
        return;

    KEGS_STATE_CHANGE_RESULT_ACK ack{};
    ack.m_iOK = P4_NET_OK;
    KEvent out;
    out.SetData( PI_GS_USER, nullptr, EGS_STATE_CHANGE_RESULT_ACK, ack );
    SendEvent( out );

    KEGS_STATE_CHANGE_RESULT_NOT notPkt{};
    notPkt.m_cRoomState = (char)room->State();
    notPkt.m_vecSlot = room->SlotWireList();
    BroadcastToRoom( room, EGS_STATE_CHANGE_RESULT_NOT, notPkt );
    fprintf( stderr, "[sess %llu] STATE_CHANGE_RESULT\n",
             (unsigned long long)m_id );
}

// EGS_RESULT_SUCCESS_REQ (result screen closed) -> ACK; room back to WAIT
// (KRoom::EndGame -> I_TO_WAIT, DungeonRoom.cpp:2898) so a run can repeat.
void Session::HandleResultSuccess( KEvent& ev )
{
    if( !CheckState( "RESULT_SUCCESS", { GS_S_ROOM } ) )
        return;

    KSerializer ks;
    ks.BeginReading( &ev.m_kbuff );
    KEGS_RESULT_SUCCESS_REQ req{};
    if( !ks.Get( req ) )
    {
        ks.EndReading();
        return;
    }
    ks.EndReading();

    Room* room = GetRoom();
    KEGS_RESULT_SUCCESS_ACK ack{};
    ack.m_iOK = P4_NET_OK;
    ack.m_iDungeonID = room ? room->DungeonIDAndDiff() : 0;
    KEvent out;
    out.SetData( PI_GS_USER, nullptr, EGS_RESULT_SUCCESS_ACK, ack );
    SendEvent( out );

    if( room != nullptr && room->State() == RS_RESULT )
    {
        room->EndGameToWait();               // RESULT -> WAIT (next run)
        // slot states back to WAIT for the room UI
        // (Room::EndGameToWait only flips the FSM; wire slots follow on the
        //  next JOIN/START_NOT refresh -- client reloads them from ACKs)
        fprintf( stderr, "[sess %llu] RESULT_SUCCESS -> room WAIT\n",
                 (unsigned long long)m_id );
    }
}

// GSUserRoomCommon.cpp:1826 EGS_NPC_UNIT_CREATE_REQ (S_PLAY/S_RESULT) ->
// ACK (KPacketOK) + CREATE_NOT with server-assigned NPC uids.
void Session::HandleNpcUnitCreate( KEvent& ev )
{
    Room* room = GetRoom();
    if( room == nullptr ||
        ( room->State() != RS_PLAY && room->State() != RS_RESULT ) )
    {
        fprintf( stderr, "[sess %llu] NPC_UNIT_CREATE: bad room state\n",
                 (unsigned long long)m_id );
        return;
    }

    KSerializer ks;
    ks.BeginReading( &ev.m_kbuff );
    KEGS_NPC_UNIT_CREATE_REQ req{};
    if( !ks.Get( req ) )
    {
        ks.EndReading();
        fprintf( stderr, "[sess %llu] NPC_UNIT_CREATE parse failed\n",
                 (unsigned long long)m_id );
        return;
    }
    ks.EndReading();

    KPacketOK ack{};
    ack.m_iOK = P4_NET_OK;
    KEvent out;
    out.SetData( PI_GS_USER, nullptr, EGS_NPC_UNIT_CREATE_ACK, ack );
    SendEvent( out );

    KEGS_NPC_UNIT_CREATE_NOT notPkt{};
    notPkt.m_iBattleFieldID = 0;
    for( KNPCUnitReq& n : req.m_vecNPCUnitReq )
    {
        // DungeonMonsterManager::CreateMonster assigns the uid; level is
        // left as the client requested (single-play script levels).
        n.m_UID = room->AllocNpcUID();
        // Phase 4b: remember the spawn for die-time EXP / rank weight
        // (KNPCUnitReq carries level + monster grade + attrib flag).
        Room::NpcSpawn sp;
        sp.npcID  = n.m_NPCID;
        sp.level  = n.m_Level;
        sp.grade  = n.m_cMonsterGrade;
        sp.attrib = n.m_bAttributeNpc;
        sp.active = n.m_bActive;
        sp.noDrop = n.m_bNoDrop;
        room->AddNpc( n.m_UID, sp );
        KNPCUnitNot one{};
        one.m_kNPCUnitReq = n;
        notPkt.m_vecNPCUnitAck.push_back( one );
    }
    BroadcastToRoom( room, EGS_NPC_UNIT_CREATE_NOT, notPkt );
    fprintf( stderr, "[sess %llu] NPC_UNIT_CREATE count=%zu\n",
             (unsigned long long)m_id, req.m_vecNPCUnitReq.size() );
}

// ---------------------------------------------------------------------------
// Phase 9 -- KLottery port (Common/Lottery.cpp): % probabilities summed to
// ≤100, roulette uniform[0,100] walking cases in ascending-id order
// (std::map iteration), a roll past the total -> CASE_BLANK;
// AddMultiProbRate scales every case but caps the scaled total at 100
// (Lottery.cpp:281). AddCase merges duplicate ids into the first case and
// still adds the probability to the total (Lottery.cpp:64-78) -- LotAdd
// matches. RNG upgraded in Phase 22: the roulette is now the boost-1.55.0
// minstd_rand(42) + uniform_real(0,100) sequence (lottery_rng.h), i.e. the
// original generator() draw-for-draw -- tools/lottery_golden.cpp pins it.
namespace {
struct Lot
{
    std::vector<std::pair<int, double>> c;   // ascending id, merged
    double total = 0.0;
};
inline void LotAdd( Lot& l, int id, double p )
{
    auto it = std::lower_bound(
        l.c.begin(), l.c.end(), id,
        []( const std::pair<int, double>& a, int v ) { return a.first < v; } );
    if( it != l.c.end() && it->first == id ) it->second += p;
    else l.c.insert( it, { id, p } );
    l.total += p;
}
inline void LotRate( Lot& l, double rate )
{
    if( rate <= 0.0 || l.total <= 0.0 ) return;
    if( l.total * rate > 100.0 ) rate = 100.0 / l.total;
    for( auto& cs : l.c ) cs.second *= rate;
    l.total *= rate;
}
inline int LotDecide( const Lot& l )
{
    // Original Decision() has no empty/zero guard: the walk itself yields
    // CASE_BLANK (and a zero-total lot with roulette == 0.0 returns its
    // first case, edge kept).
    const double r = LotteryRng::Uniform0to100();
    double acc = 0.0;
    for( const auto& cs : l.c )
    {
        acc += cs.second;
        if( r <= acc ) return cs.first;
    }
    return -1;   // KLottery::CASE_BLANK
}
} // namespace

// GSUserRoomCommon.cpp:1875 EGS_NPC_UNIT_DIE_REQ -> ACK + DIE_NOT (EXP list
// + Phase 9 ground drops: DungeonRoom.cpp:6560-6881 per-member roll).
void Session::HandleNpcUnitDie( KEvent& ev )
{
    if( !CheckState( "NPC_UNIT_DIE", { GS_S_ROOM } ) )
        return;
    Room* room = GetRoom();
    if( room == nullptr )
        return;

    KSerializer ks;
    ks.BeginReading( &ev.m_kbuff );
    KEGS_NPC_UNIT_DIE_REQ req{};
    if( !ks.Get( req ) )
    {
        ks.EndReading();
        return;
    }
    ks.EndReading();

    if( req.m_nDieNPCUID == -1 )
        return;                              // original returns without reply

    KEGS_NPC_UNIT_DIE_ACK ack{};
    ack.m_iOK = P4_NET_OK;
    KEvent out;
    out.SetData( PI_GS_USER, nullptr, EGS_NPC_UNIT_DIE_ACK, ack );
    SendEvent( out );

    KEGS_NPC_UNIT_DIE_NOT notPkt{};
    notPkt.m_nDieNPCUID = req.m_nDieNPCUID;
    notPkt.m_cAttUnitType = req.m_cAttUnitType;
    notPkt.m_uiAttUnit = req.m_uiAttUnit;

    const Room::NpcSpawn* sp = room->FindNpc( req.m_nDieNPCUID );
    if( sp != nullptr )
        notPkt.m_iNPCID = sp->npcID;

    // Phase 9: per-member drop lists computed while `sp` is still alive,
    // sent AFTER the DIE_NOT broadcast (original order: ACK -> DIE_NOT ->
    // DROP_ITEM_NOT, SendToGSCharacter per member).
    std::map<Session*, std::vector<KDropItemData>> dropSends;

    // DungeonRoom.cpp:6054+ settlement inputs:
    //  bDropDieState = KILL_BY_USER / KILL_SELF / BONUS_DROP
    const char st = req.m_cNpcDieState;
    const bool dropDie = ( st == KEGS_NPC_UNIT_DIE_REQ::NDS_KILL_BY_USER ||
                           st == KEGS_NPC_UNIT_DIE_REQ::NDS_KILL_SELF ||
                           st == KEGS_NPC_UNIT_DIE_REQ::NDS_BONUS_DROP );
    // kill counter: drop-die && not self-kill && killer is a room user
    // (RoomUserManager::AddKillNPC).
    if( dropDie && st != KEGS_NPC_UNIT_DIE_REQ::NDS_KILL_SELF &&
        req.m_uiAttUnit > 0 )
    {
        Session* killer = Session::FindByCharUID( req.m_uiAttUnit );
        if( killer != nullptr && killer->GetRoom() == room )
            ++killer->m_killCount;
    }

    if( sp != nullptr )
    {
        // rank weight: type factor of the died monster
        // (DungeonMonsterManager::IncreaseMonsterDieCount -- drop-die,
        // active, !noDrop only; same gate as the EXP grant below)
        if( !sp->noDrop && dropDie && sp->active )
        {
        const int tf = Settle::TypeFactor( sp->attrib,
                                           room->Info().m_DifficultyLevel,
                                           sp->grade );
        room->AddMonsterWeight( tf );

        // EXP to every LIVE member (DungeonRoom.cpp:6569 loop):
        //   drop-level scale (KDropTable NpcDropItem:1232, unconditional):
        //     iEXP = (int)(NpcExpTable[level] x fContribution x
        //                  fDungeonFactor x fLevelFactor)
        //   party bonus (RoomUserManager AddDungeonRewardEXP:4344):
        //     bonus = (int)(iEXP x partyRate(live) x difficultyRate)
        // fContribution = clamp(sum damage / npcMaxHP, 1, 1.5) / live
        // (DungeonRoom:6272-6291); fDungeonFactor = GetMonsterTypeFactor
        // (the same Settle::TypeFactor `tf` above); fLevelFactor =
        // GetMonsterLevelBalanceRate per member (Settle::LevelBalance).
        // SERV_DUNGEON_NPC_DATA_EXP_RATE (TW flag ON) would then multiply
        // by CXSLDungeon::GetNPCExpRate -- the per-substage NPC_EXP_RATE
        // table exists in no data file in this tree (TW ServerResource
        // has no DungeonData.lua at all; our DungeonData.src.lua has no
        // NPC_EXP_RATE key), so GetNPCExpRate always returns 1.f and the
        // extra step is a verified no-op (data-dead).
        int live = 0;
        for( int64_t sid : room->SessionIDs() )
        {
            Session* s = Session::FindById( (uint64_t)sid );
            if( s != nullptr && !s->m_die ) ++live;
        }
        float totalDmg = 0.0f;
        for( const auto& kv : req.m_mapDamageByUser )
            totalDmg += kv.second;
        float contrib = 1.0f;
        if( req.m_iNpcMaxHP > 0 )
        {
            contrib = totalDmg / static_cast<float>( req.m_iNpcMaxHP );
            if( contrib < 1.0f ) contrib = 1.0f;
            if( contrib > 1.5f ) contrib = 1.5f;
        }
        if( live > 0 )
            contrib /= static_cast<float>( live );
        const float dungeonFactor = static_cast<float>( tf );
        const float partyRate = Settle::PartyBonusRate( live );
        const float diffRate =
            Settle::DifficultyBonusRate( room->Info().m_DifficultyLevel );
        for( int64_t sid : room->SessionIDs() )
        {
            Session* s = Session::FindById( (uint64_t)sid );
            if( s == nullptr || s->m_die ) continue;
            const float lb = Settle::LevelBalance( s->m_charLevel, sp->level );
            const int iEXP = static_cast<int>(
                Settle::NpcExp( sp->level ) * contrib * dungeonFactor * lb );
            if( iEXP <= 0 && lb <= 0.0f )
            {
                KEXPData z{};
                notPkt.m_EXPList[s->m_charUID] = z;
                continue;
            }
            if( iEXP <= 0 ) continue;
            const int bonus = (int)( iEXP * partyRate * diffRate );
            if( lb > 0.0f ) s->m_earnedExp = true;
            KEXPData d{};
            d.m_iEXP = iEXP;
            d.m_iPartyEXP = bonus;
            // D15-1: socket-option EXP rate (AddDungeonRewardEXP:4409-4445):
            // the rate multiplies the base and party parts separately; a
            // positive rate that rounds to 0 floors the socket part at 1
            // when the level factor is alive. Guild rates are a locked
            // island (and the original needs a >=2 all-guild party).
            int sockExp = 0;
            int sockParty = 0;
            const bool optBonus = s->m_bonusExpRate > 0.0f;
            if( optBonus )
            {
                sockExp = static_cast<int>( iEXP * s->m_bonusExpRate );
                sockParty = static_cast<int>( bonus * s->m_bonusExpRate );
            }
            d.m_iSocketOptEXP = sockExp + sockParty;
            if( optBonus && d.m_iSocketOptEXP == 0 && lb > 0.0f )
                d.m_iSocketOptEXP = sockExp = 1;   // min-1 bonus
            s->m_rewardEXP += iEXP + sockExp;
            s->m_rewardPartyEXP += bonus + sockParty;
            notPkt.m_EXPList[s->m_charUID] = d;

            // GSUserRoomCommon.cpp:2014 realtime apply: unit gains
            // base+party at kill time (bonus EXP lands at settlement).
            if( s->m_unitDB )
            {
                UnitDB::UnitRow row;
                if( s->m_unitDB->GetUnit( s->m_charUID, s->m_loggedInUid,
                                          row ) )
                {
                    const int newExp = row.exp + d.SumEXP();
                    s->m_unitDB->SetUnitExp( s->m_charUID, s->m_loggedInUid,
                                             newExp );
                    s->m_charLevel = UnitDB::CheckLevelUp( newExp );
                }
            }
        }
        }

        // ---- Phase 9: ground drops (DungeonRoom.cpp:6560-6881 per-live-
        // member roll). Gate = !noDrop && dropDie (the two `continue`s at
        // 6588/6594 -- NOT active: drops fall for inactive spawns too).
        // Event drops (m_fItemDropEventProbRate / attribute / henir) never
        // fire for 30040: IsItemDropDungeon is source-checked (tutorial /
        // EL_FOREST_GATE) so the event skip `continue`s, and no event data
        // is rolled anyway (PORTING Phase 9 deviations). Quest-item drops
        // are out of scope.
        if( !sp->noDrop && dropDie )
        {
            // fPartyContribution (DungeonRoom.cpp:6272-6291):
            // clamp(sum damage / npcMaxHP, 1, 1.5) / live members.
            float totalDmg = 0.0f;
            for( const auto& kv : req.m_mapDamageByUser )
                totalDmg += kv.second;
            float contrib = 1.0f;
            if( req.m_iNpcMaxHP > 0 )
            {
                contrib = totalDmg / static_cast<float>( req.m_iNpcMaxHP );
                if( contrib < 1.0f ) contrib = 1.0f;
                if( contrib > 1.5f ) contrib = 1.5f;
            }
            int live = 0;
            for( int64_t sid : room->SessionIDs() )
            {
                Session* u = Session::FindById( (uint64_t)sid );
                if( u != nullptr && !u->m_die ) ++live;
            }
            if( live <= 0 ) live = 1;
            contrib /= static_cast<float>( live );

            // GetMonsterTypeFactor = the same table Settle::TypeFactor
            // ports (MONSTER_TYPE_FACTOR).
            const float dungeonFactor = static_cast<float>(
                Settle::TypeFactor( sp->attrib, room->Info().m_DifficultyLevel,
                                    sp->grade ) );
            const float dropRate = 1.0f;   // REE_DROP_EVENT_PROB_DEFAULT
            const Phase9::MonsterDrop* md =
                Phase9::FindMonsterDrop( room->DungeonIDAndDiff(), sp->npcID );
            const Phase9::StaticDrop* sd =
                Phase9::FindStaticDrop( room->DungeonIDAndDiff() );

            for( int64_t sid : room->SessionIDs() )
            {
                Session* s = Session::FindById( (uint64_t)sid );
                if( s == nullptr || s->m_die ) continue;
                auto& out = dropSends[s];
                const float levelFactor =
                    Settle::LevelBalance( s->m_charLevel, sp->level );

                // -- ED coins (NpcDropItem:1230-1260) -------------------
                // levelFactor scales ED only (item lottery is level-free
                // in the original AddMultiProbRate call).
                if( md != nullptr && md->ed > 0 && levelFactor > 0.0f )
                {
                    // NormalNpcDropItem:1615 base = 10 + ED * npcLevel.
                    const int baseED = 10 + md->ed * sp->level;
                    const int totalED = static_cast<int>(
                        baseED * contrib * dungeonFactor * levelFactor *
                        dropRate );
                    if( totalED > 0 &&
                        ( static_cast<float>( rand() ) /
                          static_cast<float>( RAND_MAX ) ) < md->edProperty )
                    {
                        const bool boss = ( sp->grade == 1 ); // MG_BOSS
                        const int gpNum = boss ? ( rand() % 11 + 10 )
                                               : ( rand() % 2 + 2 );
                        const int perCoin = gpNum > 0 ? totalED / gpNum : 0;
                        int gpItem = 0;
                        if( perCoin > 0 )
                        {
                            gpItem = 127000;                    // BRONZE
                            if( perCoin > 50 )  gpItem = 127010; // SILVER
                            if( perCoin > 150 ) gpItem = 127020; // GOLD
                        }
                        for( int i = 0; i < gpNum; ++i )
                        {
                            Room::DropItem d;
                            d.itemID = gpItem;
                            d.isGP = true;
                            d.ed = perCoin;
                            bool bLeft = false; float speed = 0.0f;
                            const int uid = room->CreateDrop( d, bLeft, speed );
                            KDropItemData wd{};
                            wd.m_iItemID = gpItem;
                            wd.m_iDropItemUID = uid;
                            wd.m_bLeft = bLeft;
                            wd.m_fSpeed = speed;
                            wd.m_cEnchantLevel = 0;
                            out.push_back( wd );
                        }
                    }
                }

                // -- monster item lottery (NpcDropItem REFORM: one
                // Decision at fDropRate=1.0, rate = contribution x live,
                // capped by AddMultiProbRate) ---------------------------
                if( md != nullptr && contrib > 0.0f )
                {
                    // D16-4 closed: the original marks each lottery case
                    // with DCP_UNARY_ITEM / DCP_ITEM_GROUP because
                    // AddMonsterDropInfo_LUA reads TWO separate lua
                    // lists (DropItemList -> unary, DropGroupList ->
                    // group; KDropTable.cpp:515/:557). The gen already
                    // preserves that split (md->items vs md->groups), so
                    // record the group cases explicitly instead of the
                    // old id<1000000 guess (which misread 5-digit item
                    // ids as group refs and silently dropped them).
                    Lot lot;
                    std::set<int> groupIds;
                    for( int i = 0; i < md->nItems; ++i )
                        LotAdd( lot, md->items[i].id, md->items[i].weight );
                    for( int i = 0; i < md->nGroups; ++i )
                    {
                        const Phase9::Group* g =
                            Phase9::FindGroup( md->groups[i].id );
                        if( g != nullptr )
                        {
                            LotAdd( lot, g->id, md->groups[i].weight );
                            groupIds.insert( g->id );
                        }
                    }
                    LotRate( lot, contrib * static_cast<double>( live ) );
                    const int cid = LotDecide( lot );
                    if( cid >= 0 )
                    {
                        int itemID = cid;
                        if( groupIds.count( cid ) != 0 )
                        {
                            const Phase9::Group* g = Phase9::FindGroup( cid );
                            Lot g2;
                            if( g != nullptr )
                            {
                                for( int i = 0; i < g->n; ++i )
                                    LotAdd( g2, g->items[i].id,
                                            g->items[i].weight );
                                itemID = LotDecide( g2 );  // group weights
                                // sum to 100 -> always an item
                            }
                            else itemID = -1;
                        }
                        if( itemID > 0 &&
                            Phase9::AllowedItemDrop( itemID,
                                                     room->DungeonIDAndDiff() ) )
                        {
                            Room::DropItem d;
                            d.itemID = itemID;
                            bool bLeft = false; float speed = 0.0f;
                            const int uid = room->CreateDrop( d, bLeft, speed );
                            KDropItemData wd{};
                            wd.m_iItemID = itemID;
                            wd.m_iDropItemUID = uid;
                            wd.m_bLeft = bLeft;
                            wd.m_fSpeed = speed;
                            wd.m_cEnchantLevel = 0;
                            out.push_back( wd );
                        }
                    }
                }

                // -- static drops (StaticDropItem REFORM: rate =
                // contribution only) -------------------------------------
                if( sd != nullptr && sd->n > 0 && contrib > 0.0f )
                {
                    Lot lot;
                    for( int i = 0; i < sd->n; ++i )
                        LotAdd( lot, sd->items[i].id, sd->items[i].weight );
                    LotRate( lot, contrib );
                    const int itemID = LotDecide( lot );
                    if( itemID > 0 &&
                        Phase9::AllowedItemDrop( itemID,
                                                 room->DungeonIDAndDiff() ) )
                    {
                        Room::DropItem d;
                        d.itemID = itemID;
                        bool bLeft = false; float speed = 0.0f;
                        const int uid = room->CreateDrop( d, bLeft, speed );
                        KDropItemData wd{};
                        wd.m_iItemID = itemID;
                        wd.m_iDropItemUID = uid;
                        wd.m_bLeft = bLeft;
                        wd.m_fSpeed = speed;
                        wd.m_cEnchantLevel = 0;
                        out.push_back( wd );
                    }
                }
            }

        }

        // death is recorded for EVERY die state (IsExistMonster die flag);
        // the substage KILLALLNPC check sees the uid as gone.
        room->KillNpc( req.m_nDieNPCUID );
    }

    BroadcastToRoom( room, EGS_NPC_UNIT_DIE_NOT, notPkt );

    // Phase 9: CreateItemProcess pos = the died NPC's position (6806-6820);
    // one DROP_ITEM_NOT per member after the DIE_NOT (SendToGSCharacter).
    for( const auto& kv : dropSends )
    {
        if( kv.second.empty() ) continue;
        KEGS_DROP_ITEM_NOT dropNot{};
        dropNot.m_DropItemDataList = kv.second;
        dropNot.m_CreatePos = req.m_DiePos;
        KEvent oe;
        oe.SetData( PI_GS_USER, nullptr, EGS_DROP_ITEM_NOT, dropNot );
        kv.first->SendEvent( oe );
    }
}

// GSUserRoomCommon.cpp:1675 EGS_USER_UNIT_DIE_REQ -> ACK (rebirth timer
// placeholder 3s) + DIE_NOT to the room.
void Session::HandleUserUnitDie( KEvent& ev )
{
    if( !CheckState( "USER_UNIT_DIE", { GS_S_ROOM } ) )
        return;
    Room* room = GetRoom();
    if( room == nullptr )
        return;

    KSerializer ks;
    ks.BeginReading( &ev.m_kbuff );
    KEGS_USER_UNIT_DIE_REQ req{};
    if( !ks.Get( req ) )
    {
        ks.EndReading();
        return;
    }
    ks.EndReading();

    KEGS_USER_UNIT_DIE_ACK ack{};
    ack.m_iOK = P4_NET_OK;
    ack.m_fReBirthTime = 3.f;                // continue-window placeholder
    ack.m_VP = 0;
    ack.m_EXP = 0;
    KEvent out;
    out.SetData( PI_GS_USER, nullptr, EGS_USER_UNIT_DIE_ACK, ack );
    SendEvent( out );

    KEGS_USER_UNIT_DIE_NOT notPkt{};
    notPkt.m_KillerNPCUID = req.m_KillerNPCUID;
    notPkt.m_KillerUserUnitUID = req.m_KillerUserUnitUID;
    notPkt.m_MaxDamageKillerUserUnitUID = req.m_MaxDamageKillerUserUnitUID;
    notPkt.m_KilledUserUnitUID = m_charUID;
    BroadcastToRoom( room, EGS_USER_UNIT_DIE_NOT, notPkt );
    m_die = true;   // RoomUser::SetDie -> result ranks RT_F (ResultProcess)
    fprintf( stderr, "[sess %llu] USER_UNIT_DIE reason=%d\n",
             (unsigned long long)m_id, (int)req.m_ucDieReason );
}

// GSUserRoomCommon.cpp:2530 EGS_GET_ITEM_REQ -> ACK only (drop/ED grant NOT
// is a later phase; PORTING.md deviation).
// DungeonRoom.cpp:7937 EGS_GET_ITEM_REQ -> full pickup chain:
// state gate (PLAY/RESULT) -> drop lookup (ERR_ITEM_00/05/01) -> templet
// (ERR_ITEM_04) -> ED coins (AddDungeonRewardED -> kNot.m_mapGetED, the GS
// side credits SumED() on the GET_ITEM_NOT relay at GSUserRoomCommon:2579)
// -> item insert (PrepareInsert -> ERM_GET_ITEM_INSERT -> REALTIME_NOT at
// GSUserRoomCommon:2815). IT_OUTLAY items are marked got but never stored
// (DungeonRoom:8095). NetError ordinals: ERR_ITEM_00=94, 01=95, 04=97,
// 05=98 (NetError_def.h flat enum).
void Session::HandleGetItem( KEvent& ev )
{
    if( !CheckState( "GET_ITEM", { GS_S_ROOM } ) )
        return;

    KSerializer ks;
    ks.BeginReading( &ev.m_kbuff );
    KEGS_GET_ITEM_REQ req{};
    if( !ks.Get( req ) )
    {
        ks.EndReading();
        return;
    }
    ks.EndReading();

    Room* room = GetRoom();
    // Original gate: GS side VERIFY_STATE(S_ROOM) (GSUserRoomCommon:2531)
    // + room side VERIFY_ROOM_STATE(S_PLAY, S_RESULT)
    // (DungeonRoom.cpp:7938 ERM_GET_ITEM_REQ) -- both replicated here.
    if( room == nullptr ||
        ( room->State() != RS_PLAY && room->State() != RS_RESULT ) )
        return;

    const Room::DropItem* d = room->FindDrop( req.m_iDropItemUID );
    if( d == nullptr )
    {
        // original: uid==-1 && itemID==-1 accumulation hack -> HCT abuse
        // log + silent drop (DungeonRoom:7963) -- not reachable from the
        // rewrite's flow (uids start at 1).
        KPacketOK ack{};
        ack.m_iOK = 94;   // ERR_ITEM_00 (no such drop)
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_GET_ITEM_ACK, ack );
        SendEvent( out );
        fprintf( stderr, "[sess %llu] GET_ITEM miss uid=%d\n",
                 (unsigned long long)m_id, req.m_iDropItemUID );
        return;
    }
    if( d->itemID != req.m_kItemInfo.m_iItemID )
    {
        KPacketOK ack{};
        ack.m_iOK = 98;   // ERR_ITEM_05 (item id mismatch)
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_GET_ITEM_ACK, ack );
        SendEvent( out );
        return;
    }
    if( d->got )
    {
        KPacketOK ack{};
        ack.m_iOK = 95;   // ERR_ITEM_01 (already picked)
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_GET_ITEM_ACK, ack );
        SendEvent( out );
        return;
    }

    const Phase9::ItemTemplet* templet = Phase9::FindItem( d->itemID );
    if( templet == nullptr )
    {
        KPacketOK ack{};
        ack.m_iOK = 97;   // ERR_ITEM_04 (templet missing)
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_GET_ITEM_ACK, ack );
        SendEvent( out );
        fprintf( stderr, "[sess %llu] GET_ITEM no templet item=%d\n",
                 (unsigned long long)m_id, d->itemID );
        return;
    }

    // flip m_bIsGet BEFORE any reply (DungeonRoom:8036)
    if( !room->MarkDropGot( req.m_iDropItemUID ) )
    {
        KPacketOK ack{};
        ack.m_iOK = 95;   // lost the race
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_GET_ITEM_ACK, ack );
        SendEvent( out );
        return;
    }

    KPacketOK ack{};
    ack.m_iOK = P4_NET_OK;
    KEvent out;
    out.SetData( PI_GS_USER, nullptr, EGS_GET_ITEM_ACK, ack );
    SendEvent( out );

    // ED coin pickup: AddDungeonRewardED fills kNot.m_mapGetED (the room
    // relay credits SumED() on the GS side -- we credit inline, same sum:
    // kRewardED{ED,0} + party bonus ED*partyRate*diffRate, DungeonRoom:
    // 8101-8128 / RoomUserManager:4796).
    KEGS_GET_ITEM_NOT notPkt{};
    notPkt.m_GetUnitUID = m_charUID;
    notPkt.m_iItemID = d->itemID;
    notPkt.m_iDropItemUID = req.m_iDropItemUID;
    if( d->isGP )
    {
        int bonus = 0;
        if( d->ed > 0 )
        {
            int live = 0;
            for( int64_t sid : room->SessionIDs() )
            {
                Session* u = Session::FindById( (uint64_t)sid );
                if( u != nullptr && !u->m_die ) ++live;
            }
            // AddDungeonRewardED party bonus = ED * GetPartyBonusRate(live)
            // * difficultyRate -- solo rate is 0, so the party part is 0
            // (the +1 factor belongs to the drop-ROLL fPartyFactor, not
            // here). D15-1: the socket ED rate comes first
            // (RoomUserManager:4855-4878 -- positive rate rounding to 0
            // floors the socket part at 1), party/difficulty on top.
            const float party = Settle::PartyBonusRate( live );
            const float diff =
                Settle::DifficultyBonusRate( room->Info().m_DifficultyLevel );
            int sock = static_cast<int>( d->ed * m_bonusEdRate );
            if( m_bonusEdRate > 0.0f && sock == 0 )
                sock = 1;
            bonus = sock;
            if( party > 0.0f )
                bonus += static_cast<int>( d->ed * party * diff );
        }
        KDungeonRewardED red{};
        red.m_iED = d->ed;
        red.m_iBonusED = bonus;
        notPkt.m_mapGetED[m_charUID] = red;

        // GS relay equivalent of m_iED += SumED() (GSUserRoomCommon:2579):
        // persist through the unit row (trade path does read-modify-write
        // the same way).
        if( m_unitDB != nullptr )
        {
            UnitDB::UnitRow row;
            if( m_unitDB->GetUnit( m_charUID, m_loggedInUid, row ) )
                m_unitDB->SetUnitED( m_charUID, m_loggedInUid,
                                     row.ed + red.SumED() );
        }
    }
    BroadcastToRoom( room, EGS_GET_ITEM_NOT, notPkt );

    // item insert (skip IT_OUTLAY: DungeonRoom:8095 never stores them)
    if( templet->itemType != 9 /* IT_OUTLAY */ )
    {
        // D16-3 closed: BOTH original GET_ITEM builds hardcode
        // kItemInfo.m_iQuantity = 1 (GSUserRoomCommon:2693 in the
        // non-event branch and :4500 in the EGB_TIME_ENCHANT_EVENT_
        // DROP_NOT continuation -- SERV_TIME_ENCHANT_EVENT is TW-ON so
        // the continuation is the live path). PrepareInsert then
        // merges/inserts that single unit; the templet's max stack
        // only bounds the merge. PT_QUANTITY drops therefore land as
        // 1 unit, not templet.quantity.
        const int quantity = 1;
        std::vector<UnitDB::ItemRow> rows;
        InsertPlanP16 plan;
        const bool planned =
            m_unitDB != nullptr &&
            m_unitDB->GetUnitItems( m_charUID, rows ) &&
            PlanInsertP16( rows, d->itemID, quantity, d->enchant, plan );
        if( !planned )
        {
            // original: insert miss -> AddTempInventoryItem ->
            // EGS_GET_ITEM_TEMP_INVENTORY_NOT (GSUserRoomCommon:2746;
            // drop already marked got, no REALTIME_NOT). Temp rows store
            // quantity 1 and merge same-id units (TempInventory.cpp
            // hardcodes it -- the pickup quantity never enters temp).
            KTempInventoryItemInfo ti{};
            if( !AddTempItemP16( d->itemID, d->enchant, ti ) )
            {
                fprintf( stderr,
                         "[sess %llu] GET_ITEM temp add failed id=%d\n",
                         (unsigned long long)m_id, d->itemID );
                return;
            }
            KEGS_GET_ITEM_TEMP_INVENTORY_NOT tn{};
            tn.m_kTempInvenItem = ti;
            KEvent te;
            te.SetData( PI_GS_USER, nullptr,
                        EGS_GET_ITEM_TEMP_INVENTORY_NOT, tn );
            SendEvent( te );
            fprintf( stderr,
                     "[sess %llu] GET_ITEM full -> temp uid=%d id=%d\n",
                     (unsigned long long)m_id, ti.m_iTempItemUID,
                     ti.m_iItemID );
            return;
        }
        std::vector<KInventoryItemInfo> touched;
        if( ApplyInsertP16( m_unitDB, m_charUID, d->itemID, plan, touched ) )
        {
            KEGS_GET_ITEM_REALTIME_NOT rt{};
            rt.m_vecKInventorySlotInfo = touched;
            KEvent re;
            re.SetData( PI_GS_USER, nullptr, EGS_GET_ITEM_REALTIME_NOT, rt );
            SendEvent( re );
            TallyPickedP17( touched );        // D8: ERM_GET_ITEM_COMPLETE_NOT
            fprintf( stderr, "[sess %llu] GET_ITEM +item id=%d slots=%d\n",
                     (unsigned long long)m_id, d->itemID,
                     (int)touched.size() );
        }
        else
        {
            fprintf( stderr, "[sess %llu] GET_ITEM apply failed id=%d\n",
                     (unsigned long long)m_id, d->itemID );
        }
    }
    // KERM_GET_ITEM_COMPLETE_NOT (GS->CnRoom internal, PORTING D8a): the
    // single-process port collapses it into TallyPickedP17 (Phase 17) --
    // no packet exists between our GS and room layers.
}

// ---------------------------------------------------------------------------
// Phase 16: EGS_GET_TEMP_ITEM_REQ (GSUserRoomCommon.cpp:2971) -- claim a
// parked overflow item. Original async DB split (DBE_GET_TEMP_ITEM ->
// PrepareTempItemToInventory -> DBE_GET_TEMP_ITEM) collapses to one
// synchronous apply: temp miss or templet miss -> ERR_ITEM_11 (104);
// insert with no room -> ERR_ITEM_12 (105) and the temp row is KEPT;
// success -> erase temp, insert, ACK {0, itemID, tempUID, slots} plus a
// REALTIME_NOT when new rows landed (original pushes it after the DB
// round-trip; merge-only claims send none). Inventory-lock gate stays the
// D12-5 defer (m_bInventoryLock is never set); state S_ROOM|S_FIELD_MAP
// (SERV_ENTER_FIELD_QUEST_CLEAR). Claim is all-or-nothing -- the original
// partial-merge path could lose the leftover temp quantity (D16 note).
void Session::HandleGetTempItem( KEvent& ev )
{
    if( !CheckState( "GET_TEMP_ITEM", { GS_S_ROOM, GS_S_FIELD_MAP } ) )
        return;

    KEGS_GET_TEMP_ITEM_REQ req{};
    {
        KSerializer ks;
        ks.BeginReading( &ev.m_kbuff );
        ks.Get( req );
        if( !ks.EndReading() )
            return;
    }

    KEGS_GET_TEMP_ITEM_ACK ack{};
    auto it = m_tempItems.find( req.m_iTempItemUID );
    if( it == m_tempItems.end() )
    {
        ack.m_iOK = 104;   // ERR_ITEM_11 (no such temp item)
        ack.m_iTempItemUID = req.m_iTempItemUID;
        {
            KEvent out;
            out.SetData( PI_GS_USER, nullptr, EGS_GET_TEMP_ITEM_ACK, ack );
            SendEvent( out );
        }
        fprintf( stderr, "[sess %llu] GET_TEMP miss uid=%d\n",
                 (unsigned long long)m_id, req.m_iTempItemUID );
        return;
    }
    const KTempInventoryItemInfo ti = it->second;
    const Phase9::ItemTemplet* t = Phase9::FindItem( ti.m_iItemID );
    if( t == nullptr )
    {
        ack.m_iOK = 104;   // PrepareTempItemToInventory templet miss -> 11
        ack.m_iTempItemUID = req.m_iTempItemUID;
        {
            KEvent out;
            out.SetData( PI_GS_USER, nullptr, EGS_GET_TEMP_ITEM_ACK, ack );
            SendEvent( out );
        }
        return;
    }
    std::vector<UnitDB::ItemRow> rows;
    InsertPlanP16 plan;
    const int quantity = ti.m_iQuantity > 0 ? ti.m_iQuantity : 1;
    const bool planned =
        m_unitDB != nullptr &&
        m_unitDB->GetUnitItems( m_charUID, rows ) &&
        PlanInsertP16( rows, ti.m_iItemID, quantity, ti.m_cEnchantLevel,
                       plan );
    if( !planned )
    {
        ack.m_iOK = 105;   // ERR_ITEM_12 (inventory full; temp kept)
        ack.m_iTempItemUID = req.m_iTempItemUID;
        {
            KEvent out;
            out.SetData( PI_GS_USER, nullptr, EGS_GET_TEMP_ITEM_ACK, ack );
            SendEvent( out );
        }
        fprintf( stderr, "[sess %llu] GET_TEMP full uid=%d\n",
                 (unsigned long long)m_id, req.m_iTempItemUID );
        return;
    }
    std::vector<KInventoryItemInfo> touched;
    if( !ApplyInsertP16( m_unitDB, m_charUID, ti.m_iItemID, plan, touched ) )
    {
        ack.m_iOK = 105;   // apply failure leaves the temp row in place
        ack.m_iTempItemUID = req.m_iTempItemUID;
        {
            KEvent out;
            out.SetData( PI_GS_USER, nullptr, EGS_GET_TEMP_ITEM_ACK, ack );
            SendEvent( out );
        }
        return;
    }
    m_tempItems.erase( it );
    ack.m_iOK = 0;
    ack.m_iItemID = ti.m_iItemID;
    ack.m_iTempItemUID = ti.m_iTempItemUID;
    ack.m_vecInventorySlotInfo = touched;
    {
            KEvent out;
            out.SetData( PI_GS_USER, nullptr, EGS_GET_TEMP_ITEM_ACK, ack );
            SendEvent( out );
        }
    fprintf( stderr, "[sess %llu] GET_TEMP ok uid=%d id=%d slots=%d\n",
             (unsigned long long)m_id, ti.m_iTempItemUID, ti.m_iItemID,
             (int)touched.size() );
    if( !plan.news.empty() )
    {
        KEGS_GET_ITEM_REALTIME_NOT rt{};
        rt.m_vecKInventorySlotInfo = touched;
        KEvent re;
        re.SetData( PI_GS_USER, nullptr, EGS_GET_ITEM_REALTIME_NOT, rt );
        SendEvent( re );
    }
    TallyPickedP17( touched );               // D8: claim-site COMPLETE_NOT
}

// ---------------------------------------------------------------------------
// Phase 16: EGS_DELETE_TEMP_ITEM_REQ (GSUserRoomCommon.cpp:3228) -- drop a
// parked item: delete (a missing uid only warns) -> ACK {NET_OK, uid}.
// State S_ROOM|S_FIELD_MAP (same flag pair as the claim).
void Session::HandleDeleteTempItem( KEvent& ev )
{
    if( !CheckState( "DELETE_TEMP_ITEM", { GS_S_ROOM, GS_S_FIELD_MAP } ) )
        return;

    KEGS_GET_TEMP_ITEM_REQ req{};
    {
        KSerializer ks;
        ks.BeginReading( &ev.m_kbuff );
        ks.Get( req );
        if( !ks.EndReading() )
            return;
    }
    const auto it = m_tempItems.find( req.m_iTempItemUID );
    if( it == m_tempItems.end() )
    {
        fprintf( stderr, "[sess %llu] DELETE_TEMP missing uid=%d (warn only)\n",
                 (unsigned long long)m_id, req.m_iTempItemUID );
    }
    else
    {
        m_tempItems.erase( it );
        fprintf( stderr, "[sess %llu] DELETE_TEMP uid=%d\n",
                 (unsigned long long)m_id, req.m_iTempItemUID );
    }
    KEGS_DELETE_TEMP_ITEM_ACK ack{};
    ack.m_iOK = 0;
    ack.m_iTempItemUID = req.m_iTempItemUID;
    {
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_DELETE_TEMP_ITEM_ACK, ack );
        SendEvent( out );
    }
}

// KTempInventory::AddTempInventoryItem (TempInventory.cpp) under the TW
// flag pair SERV_ENTER_FIELD_QUEST_CLEAR (uids from the session counter)
// + SERV_ENCHANT_ITEM_DROP_EVENT (enchant carried on the row). PT_QUANTITY
// merges into the first non-full temp stack of the same item (++qty);
// otherwise a new row with quantity 1 (hardcoded in the original -- the
// drop's pickup quantity never enters temp; seal byte0, drops are fresh).
bool Session::AddTempItemP16( int itemID, char enchant,
                              KTempInventoryItemInfo& out )
{
    const Phase9::ItemTemplet* t = Phase9::FindItem( itemID );
    if( t == nullptr )
        return false;
    if( t->periodType == 2 /* PT_QUANTITY */ )
    {
        for( auto& kv : m_tempItems )
        {
            if( kv.second.m_iItemID != itemID )
                continue;
            if( kv.second.m_iQuantity >= t->quantity )
                continue;
            ++kv.second.m_iQuantity;
            out = kv.second;
            return true;
        }
    }
    KTempInventoryItemInfo ti{};
    ti.m_iTempItemUID = ++m_tempNextUID;
    ti.m_iItemID = itemID;
    ti.m_iQuantity = 1;
    ti.m_ucSealData = 0;
    ti.m_cEnchantLevel = enchant;
    m_tempItems.emplace( ti.m_iTempItemUID, ti );
    out = ti;
    return true;
}

// ---------------------------------------------------------------------------
// Phase 10: EGS_CHANGE_INVENTORY_SLOT_ITEM_REQ (GSUserInventory.cpp:760 ->
// KInventory::MoveItem, Inventory.cpp:5268/5666). One move per request:
// empty destination -> relocate; occupied -> PT_QUANTITY stack merge when
// both sides are the same item, otherwise swap (occupant must fit the source
// slot; BANK/PET/E_EQUIP destinations relocate the occupant instead) --
// E_EQUIP destinations additionally run the NESI/EP IsSuitableSlot switch +
// IsAbleToEquip (level / class / noEquip gates). ACK carries the changed
// slot infos (default-constructed empty packet on failure, no m_iOK);
// equip changes are rebroadcast as EGS_CHANGE_EQUIPPED_ITEM_IN_{FIELD,ROOM}_NOT
// (SendUpdateChangeEquippedItem, GSUserFunction.cpp:9370).
// Deviations: no inventory lock (never locked), share-bank moves fail at the
// original size-0 check (no share inventory), personal-shop block skipped
// (empty list), quickslot cooltime bookkeeping skipped (that branch has no
// fail path), broken/sealed checks reduce to enchant<0 / seal=0 (our rows
// never carry those states), SQUARE NOT + equipped-title id0 remain the
// D10-2 locked island; equip-stat bonuses are applied at room fill via
// EquippedBonusRates since Phase 11.
namespace {

KInventoryItemInfo InvSlotFromRow( const UnitDB::ItemRow& r )
{
    KInventoryItemInfo info{};
    info.m_iItemUID = r.itemUid;
    info.m_cSlotCategory = (char)r.slotCategory;
    info.m_sSlotID = (short)r.slotId;
    info.m_kItemInfo.m_iItemID = r.itemId;
    info.m_kItemInfo.m_cUsageType = (char)r.periodType;  // orig m_PeriodType
    info.m_kItemInfo.m_iQuantity = r.quantity;
    info.m_kItemInfo.m_sEndurance = (short)r.endurance;
    info.m_kItemInfo.m_ucSealData = (unsigned char)r.sealData;  // P14
    info.m_kItemInfo.m_cEnchantLevel = (char)r.enchant;
    info.m_kItemInfo.m_vecItemSocket = r.sockets;        // Phase 12
    info.m_kItemInfo.m_vecRandomSocket = r.randomSockets; // Phase 14
    info.m_kItemInfo.m_byteExpandedSocketNum =
        (unsigned char)r.expandedSocket;                 // Phase 14
    info.m_kItemInfo.m_sPeriod = 0;   // remaining period: normal items = 0
    info.m_kItemInfo.m_cItemState = DeriveItemState14( r );
    return info;
}

KInventoryItemInfo InvSlotEmpty( int cat, int slot )
{
    // KInventory::GetInventorySlotInfo on an empty slot: uid0 + position
    // only, everything else zeroed (Inventory.cpp:2018).
    KInventoryItemInfo info{};
    info.m_iItemUID = 0;
    info.m_cSlotCategory = (char)cat;
    info.m_sSlotID = (short)slot;
    return info;
}

// ---- Phase 16: space check + merge fill (declared near TryA1StubAck) ----

// KInventory::IsEnoughSpaceExist (Inventory.cpp:1458 -- the ACTIVE TW
// overload; the copy-walk variant at :1355 sits behind the flag-OFF
// SERV_AUTOMATICALLY_REGISTER_FOR_CONSUMABLE_ITEM): pass 1 subtracts
// existing PT_QUANTITY stack room (templet.quantity - row qty) per item,
// pass 2 converts the remainder to slots (QUANTITY: ceil(rem /
// templet.quantity), else one slot per unit) and spends each category's
// free-slot budget (BaseSlotSize - occupied). Suitable category outside
// [ST_EQUIP, ST_AVARTA] fails (original range check, hits ST_NONE and
// ST_PC_BANG alike).
bool IsEnoughSpaceP16( const std::vector<UnitDB::ItemRow>& rows,
                       const std::map<int, int>& need )
{
    std::map<int, int> remain = need;
    std::map<int, int> freeByCat;
    for ( const auto& kv : need )
    {
        const Phase9::ItemTemplet* t = Phase9::FindItem( kv.first );
        if ( t == nullptr )
            return false;
        const int cat = Phase9::SuitableCategory( *t );
        if ( cat < Phase9::ST_EQUIP || cat > Phase9::ST_AVARTA )
            return false;
        if ( freeByCat.count( cat ) == 0 )
        {
            int used = 0;
            for ( const auto& r : rows )
                if ( r.slotCategory == cat )
                    ++used;
            freeByCat[cat] = Phase9::BaseSlotSize( cat ) - used;
        }
        if ( t->periodType == 2 /* PT_QUANTITY */ )
        {
            for ( const auto& r : rows )
            {
                if ( r.itemId != kv.first || r.quantity <= 0 )
                    continue;
                const int room = t->quantity - r.quantity;
                if ( room > 0 )
                    remain[kv.first] -= std::min( remain[kv.first], room );
            }
        }
    }
    for ( const auto& kv : remain )
    {
        if ( kv.second <= 0 )
            continue;
        const Phase9::ItemTemplet* t = Phase9::FindItem( kv.first );
        const int cat = Phase9::SuitableCategory( *t );
        int needSlots;
        if ( t->periodType == 2 )
        {
            if ( t->quantity <= 0 )
                return false;
            needSlots = kv.second / t->quantity;
            if ( kv.second % t->quantity > 0 )
                ++needSlots;
        }
        else
        {
            needSlots = kv.second;
        }
        freeByCat[cat] -= needSlots;
        if ( freeByCat[cat] < 0 )
            return false;
    }
    return true;
}

// PrepareInsert fill semantics (Inventory.cpp:6349 -> FillTheUnFullSlot +
// InsertToEmptySlotForTest, iMaxQuantity = QUANTITY ? templet.quantity :1):
// PT_QUANTITY merges into existing rows of the same item up to
// templet.quantity, remainder -> new rows of min(rem, quantity); other
// period types -> one qty-1 row per unit. All-or-nothing here: returns
// false with `rows` dirty when slots run out (callers discard the copy;
// original partial-fill + continue quirks simplified -- PORTING D16).
bool PlanInsertP16( std::vector<UnitDB::ItemRow>& rows, int itemID, int qty,
                    int enchant, InsertPlanP16& plan )
{
    if ( qty <= 0 )
        return false;
    const Phase9::ItemTemplet* t = Phase9::FindItem( itemID );
    if ( t == nullptr )
        return false;
    const int cat = Phase9::SuitableCategory( *t );
    if ( cat < Phase9::ST_EQUIP || cat > Phase9::ST_AVARTA )
        return false;
    int rem = qty;
    if ( t->periodType == 2 )
    {
        for ( auto& r : rows )
        {
            if ( rem <= 0 )
                break;
            if ( r.itemId != itemID || r.slotCategory != cat )
                continue;
            if ( r.quantity >= t->quantity )
                continue;
            const int take = std::min( rem, t->quantity - r.quantity );
            r.quantity += take;
            plan.merges.push_back( { r.itemUid, cat, r.slotId, r.quantity } );
            rem -= take;
        }
    }
    while ( rem > 0 )
    {
        std::set<int> used;
        for ( const auto& r : rows )
            if ( r.slotCategory == cat )
                used.insert( r.slotId );
        int slot = -1;
        const int cap = Phase9::BaseSlotSize( cat );
        for ( int s = 0; s < cap; ++s )
            if ( used.count( s ) == 0 ) { slot = s; break; }
        if ( slot < 0 )
            return false;
        const int take =
            ( t->periodType == 2 ) ? std::min( rem, t->quantity ) : 1;
        UnitDB::ItemRow nr{};
        nr.itemId      = itemID;
        nr.slotCategory = cat;
        nr.slotId      = slot;
        nr.quantity    = take;
        nr.endurance   = t->endurance;
        nr.enchant     = enchant;
        nr.periodType  = t->periodType;
        nr.usageType   = t->itemType;
        rows.push_back( nr );
        plan.news.push_back( { cat, slot, take } );
        rem -= take;
    }
    plan.enchant = enchant;
    return true;
}

// Persist a plan: quantity updates first, then new rows; `out` carries
// every touched slot (merges + inserts) via InvSlotFromRow.
bool ApplyInsertP16( UnitDB* db, int64_t charUID, int itemID,
                     const InsertPlanP16& plan,
                     std::vector<KInventoryItemInfo>& out )
{
    if ( db == nullptr )
        return false;
    const Phase9::ItemTemplet* t = Phase9::FindItem( itemID );
    if ( t == nullptr )
        return false;
    for ( const auto& m : plan.merges )
        if ( !db->SetItemQuantity( charUID, m.uid, m.qty ) )
            return false;
    std::vector<int64_t> newUids;
    for ( const auto& n : plan.news )
    {
        const int64_t uid = db->AddUnitItem( charUID, itemID, n.cat, n.slot,
                                             n.qty, t->endurance,
                                             t->periodType, t->itemType,
                                             plan.enchant );
        if ( uid <= 0 )
            return false;
        newUids.push_back( uid );
    }
    // Build the ACK/NOT payloads from the persisted rows.
    std::vector<UnitDB::ItemRow> cur;
    if ( !db->GetUnitItems( charUID, cur ) )
        return false;
    auto rowByUid = [&]( int64_t uid ) -> const UnitDB::ItemRow* {
        for ( const auto& r : cur )
            if ( r.itemUid == uid )
                return &r;
        return nullptr;
    };
    for ( const auto& m : plan.merges )
    {
        const UnitDB::ItemRow* r = rowByUid( m.uid );
        if ( r == nullptr )
            return false;
        out.push_back( InvSlotFromRow( *r ) );
    }
    for ( int64_t uid : newUids )
    {
        const UnitDB::ItemRow* r = rowByUid( uid );
        if ( r == nullptr )
            return false;
        out.push_back( InvSlotFromRow( *r ) );
    }
    return true;
}

// IsSuitableSlot (Inventory.cpp:938) -- full TWHK switch incl. the
// PC-BANG_PRE pre-check and the E_EQUIP NESI-slot/EP-position parity.
bool SuitSlotP10( const Phase9::ItemTemplet& t, int cat, int slot )
{
    if ( cat < Phase9::ST_EQUIP || cat >= Phase9::ST_END )
        return false;
    if ( slot < 0 || slot >= Phase9::BaseSlotSize( cat ) )
        return false;
    if ( t.pcBang && cat != Phase9::ST_E_EQUIP &&
         cat != Phase9::ST_PC_BANG )
        return false;
    switch ( cat )
    {
    case Phase9::ST_EQUIP:      // weapon/defence, non-fashion only
        return ( t.itemType == 1 || t.itemType == 2 ) && !t.fashion;
    case Phase9::ST_ACCESSORY:
        return t.itemType == 3 && !t.fashion;
    case Phase9::ST_MATERIAL:   return t.itemType == 6;
    case Phase9::ST_SPECIAL:    return t.itemType == 7 || t.itemType == 11;
    case Phase9::ST_QUEST:      return t.itemType == 8;
    case Phase9::ST_QUICK_SLOT: return t.itemType == 5;
    case Phase9::ST_AVARTA:     return t.fashion;
    case Phase9::ST_BANK:
    case Phase9::ST_SHARE_BANK:
    case Phase9::ST_PET:        return true;
    case Phase9::ST_E_EQUIP:
        switch ( slot )
        {
        case Phase9::NESI_DEFENCE_HAIR_FASHION:
            return t.eqipPosition == Phase9::EP_DEFENCE_HAIR && t.fashion;
        case Phase9::NESI_DEFENCE_BODY:
            return t.eqipPosition == Phase9::EP_DEFENCE_BODY && !t.fashion;
        case Phase9::NESI_DEFENCE_BODY_FASHION:
            return t.eqipPosition == Phase9::EP_DEFENCE_BODY && t.fashion;
        case Phase9::NESI_DEFENCE_LEG:
            return t.eqipPosition == Phase9::EP_DEFENCE_LEG && !t.fashion;
        case Phase9::NESI_DEFENCE_LEG_FASHION:
            return t.eqipPosition == Phase9::EP_DEFENCE_LEG && t.fashion;
        case Phase9::NESI_DEFENCE_HAND:
            return t.eqipPosition == Phase9::EP_DEFENCE_HAND && !t.fashion;
        case Phase9::NESI_DEFENCE_HAND_FASHION:
            return t.eqipPosition == Phase9::EP_DEFENCE_HAND && t.fashion;
        case Phase9::NESI_DEFENCE_FOOT:
            return t.eqipPosition == Phase9::EP_DEFENCE_FOOT && !t.fashion;
        case Phase9::NESI_DEFENCE_FOOT_FASHION:
            return t.eqipPosition == Phase9::EP_DEFENCE_FOOT && t.fashion;
        case Phase9::NESI_WEAPON_HAND:
            return t.eqipPosition == Phase9::EP_WEAPON_HAND && !t.fashion;
        case Phase9::NESI_WEAPON_HAND_FASHION:
            return t.eqipPosition == Phase9::EP_WEAPON_HAND && t.fashion;
        case Phase9::NESI_AC_FACE1:
            return t.eqipPosition == Phase9::EP_AC_FACE1;
        case Phase9::NESI_AC_FACE2:
            return t.eqipPosition == Phase9::EP_AC_FACE2;
        case Phase9::NESI_AC_FACE3:
            return t.eqipPosition == Phase9::EP_AC_FACE3;
        case Phase9::NESI_AC_BODY:
            return t.eqipPosition == Phase9::EP_AC_BODY;
        case Phase9::NESI_AC_LEG:
            return t.eqipPosition == Phase9::EP_AC_LEG;
        case Phase9::NESI_AC_ARM:
            return t.eqipPosition == Phase9::EP_AC_ARM;
        case Phase9::NESI_AC_RING:
            return t.eqipPosition == Phase9::EP_AC_RING;
        case Phase9::NESI_AC_NECKLESS:
            return t.eqipPosition == Phase9::EP_AC_NECKLESS;
        case Phase9::NESI_AC_WEAPON:
            return t.eqipPosition == Phase9::EP_AC_WEAPON;
        case Phase9::NESI_ONEPIECE_FASHION:
            return t.eqipPosition == Phase9::EP_ONEPIECE_FASHION && t.fashion;
        default:
            return false;   // title/hair accessory slots: own REQ path
        }
    case Phase9::ST_E_SKILL:
        return false;
    case Phase9::ST_E_QUICK_SLOT:
        return t.eqipPosition == Phase9::EP_QUICK_SLOT;
    case Phase9::ST_PC_BANG:
        return t.pcBang;
    default:
        return false;       // ST_E_DEFENCE_QUICK_SLOT and unknown cats
    }
}

// CompareUnitClass (Inventory.cpp:9888) -- UseCondition switch over the
// templet's unit type/class vs. this unit's class (type derived through
// UnitClassToUnitType, same as GetUnitType()).
bool CompareUnitClassP10( const Phase9::ItemTemplet& t, int unitClass )
{
    switch ( t.useCondition )
    {
    case Phase9::USECOND_NONE:
    case Phase9::USECOND_ANYONE:
    case Phase9::USECOND_ONE_UNIT:
        switch ( t.unitType )
        {
        case Phase9::UT_NONE:
            if ( t.unitClass == Phase9::UCLASS_NONE )
                return true;
            if ( Phase9::UnitClassToUnitType( t.unitClass ) == Phase9::UT_NONE )
                return false;   // IsValidUnitClass == false
            return unitClass == t.unitClass;
        case Phase9::UT_ELSWORD:
        case Phase9::UT_ARME:
        case Phase9::UT_LIRE:
        case Phase9::UT_RAVEN:
        case Phase9::UT_EVE:
        case Phase9::UT_CHUNG:
        case Phase9::UT_ARA:
        case Phase9::UT_ELESIS:
        case Phase9::UT_ADD:
            return Phase9::UnitClassToUnitType( unitClass ) == t.unitType;
        default:
            return false;
        }
    case Phase9::USECOND_ONE_CLASS:
        return t.unitClass == unitClass ||
               t.unitClass == Phase9::UnitClassDownGrade( unitClass ) ||
               t.unitClass == Phase9::UnitClassBaseGrade( unitClass );
    default:
        return false;
    }
}

// IsAbleToEquip (Inventory.cpp:1311): level gate, class gate, noEquip.
// (templet-missing -> false comes from the caller; CompareLevel uses the
// SELECT-time level like the original GetLevel cache.)
bool AbleToEquipP10( const Phase9::ItemTemplet& t, int level, int unitClass )
{
    if ( t.noEquip )
        return false;
    if ( level < t.useLevel )
        return false;
    return CompareUnitClassP10( t, unitClass );
}

struct MoveOp
{
    int     kind;       // 0 = move slot, 1 = set quantity, 2 = delete row
    int64_t itemUid;
    int     a;          // kind0: category, kind1: quantity
    int     b;          // kind0: slot
};

// KInventory::MoveItem core (Inventory.cpp:5273-5656) over the flat
// unit_items rows. Mutates `rows` on success and records persistence ops;
// vecChanged follows the original push order exactly.
bool TryMoveSlotP10( std::vector<UnitDB::ItemRow>& rows,
                     int fromCat, int fromSlot,
                     int toCat, int toSlot,
                     int level, int unitClass,
                     std::vector<KInventoryItemInfo>& vecChanged,
                     std::vector<MoveOp>& ops )
{
    using Phase9::BaseSlotSize;
    vecChanged.clear();
    ops.clear();

    // VerifyCategorySlotID(to) -- GetFirstCategory() == ST_EQUIP
    if ( toCat < Phase9::ST_EQUIP || toCat >= Phase9::ST_END )
        return false;
    if ( toSlot < 0 || toSlot >= BaseSlotSize( toCat ) )
        return false;

    auto find = [&rows]( int cat, int slot ) -> UnitDB::ItemRow* {
        for ( UnitDB::ItemRow& r : rows )
            if ( r.slotCategory == cat && r.slotId == slot )
                return &r;
        return nullptr;
    };

    UnitDB::ItemRow* src = find( fromCat, fromSlot );
    if ( src == nullptr )                    // step 3-4: no item there
        return false;
    if ( fromCat == toCat && fromSlot == toSlot )
        return true;                         // step 5: same position -> ok

    const Phase9::ItemTemplet* t = Phase9::FindItem( src->itemId );
    if ( t == nullptr )
        return false;                        // step 6-7: templet required
    if ( !SuitSlotP10( *t, toCat, toSlot ) )
        return false;

    if ( toCat == Phase9::ST_E_EQUIP )       // step 8: equip gates
    {
        if ( !AbleToEquipP10( *t, level, unitClass ) )
            return false;
        if ( src->enchant < 0 )              // IsBrokenItem (enchant<0)
            return false;
        // IsSealedItem (seal data >= 100): rows never carry seal data.
    }

    UnitDB::ItemRow* dst = find( toCat, toSlot );
    if ( dst == nullptr )
    {
        // empty destination: relocate, vecChanged = [src emptied, moved]
        ops.push_back( { 0, src->itemUid, toCat, toSlot } );
        const int fc = fromCat, fs = fromSlot;
        src->slotCategory = toCat;
        src->slotId = toSlot;
        vecChanged.push_back( InvSlotEmpty( fc, fs ) );
        vecChanged.push_back( InvSlotFromRow( *src ) );
        return true;
    }

    // destination occupied: stack merge for identical PT_QUANTITY rows
    if ( src->periodType == 2 && dst->periodType == 2 &&
         src->itemId == dst->itemId )
    {
        const int cap = t->quantity;
        int remained = cap - dst->quantity;
        if ( remained < 0 )
            remained = 0;
        const int increased = std::min( remained, src->quantity );
        if ( increased > 0 )
        {
            dst->quantity += increased;
            src->quantity -= increased;
            if ( src->quantity == 0 )
            {
                // DecreaseQuantity to 0 -> row deleted (DR_MOVE_SLOT);
                // the source slot reads back as an empty-slot info.
                ops.push_back( { 2, src->itemUid, 0, 0 } );
                vecChanged.push_back( InvSlotEmpty( fromCat, fromSlot ) );
            }
            else
            {
                ops.push_back( { 1, src->itemUid, src->quantity, 0 } );
                vecChanged.push_back( InvSlotFromRow( *src ) );
            }
            ops.push_back( { 1, dst->itemUid, dst->quantity, 0 } );
            vecChanged.push_back( InvSlotFromRow( *dst ) );
        }
        return true;   // full destination: empty vecChanged, still "ok"
    }

    // occupant must fit into the source slot for a plain swap
    const Phase9::ItemTemplet* td = Phase9::FindItem( dst->itemId );
    if ( td == nullptr )
        return false;
    if ( !SuitSlotP10( *td, fromCat, fromSlot ) )
    {
        if ( toCat == Phase9::ST_BANK || toCat == Phase9::ST_PET ||
             toCat == Phase9::ST_E_EQUIP )
        {
            // GetEmptyCategorySlotForItem (single-category overload):
            // first suitable category, first empty slot there.
            const int rc = Phase9::SuitableCategory( *td );
            if ( rc <= 0 )
                return false;
            int empty = -1;
            for ( int s = 0; s < BaseSlotSize( rc ); ++s )
                if ( find( rc, s ) == nullptr ) { empty = s; break; }
            if ( empty < 0 )
                return false;
            const int fc = fromCat, fs = fromSlot;
            ops.push_back( { 0, dst->itemUid, rc, empty } );
            ops.push_back( { 0, src->itemUid, toCat, toSlot } );
            dst->slotCategory = rc;
            dst->slotId = empty;
            src->slotCategory = toCat;
            src->slotId = toSlot;
            vecChanged.push_back( InvSlotEmpty( fc, fs ) );
            vecChanged.push_back( InvSlotFromRow( *src ) );
            vecChanged.push_back( InvSlotFromRow( *dst ) );
            return true;
        }
        return false;
    }

    // swapping WITH an equipped item: the incoming occupant must be
    // equippable into the E_EQUIP slot it vacates (srcCat == E_EQUIP).
    if ( fromCat == Phase9::ST_E_EQUIP )
    {
        if ( !AbleToEquipP10( *td, level, unitClass ) )
            return false;
        if ( dst->enchant < 0 )
            return false;
    }

    // plain swap: positions exchange, vecChanged = [from-slot (old dst
    // item), to-slot (old src item)] -- original push order.
    ops.push_back( { 0, src->itemUid, toCat, toSlot } );
    ops.push_back( { 0, dst->itemUid, fromCat, fromSlot } );
    std::swap( src->slotCategory, dst->slotCategory );
    std::swap( src->slotId, dst->slotId );
    vecChanged.push_back( InvSlotFromRow( *dst ) );
    vecChanged.push_back( InvSlotFromRow( *src ) );
    return true;
}

}   // namespace

// GSUserInventory.cpp:760 EGS_CHANGE_INVENTORY_SLOT_ITEM_REQ
void Session::HandleChangeInventorySlotItem( KEvent& ev )
{
    if ( !CheckState( "CHANGE_INVENTORY_SLOT_ITEM",
                      { GS_S_FIELD_MAP, GS_S_ROOM } ) )
        return;

    KSerializer ks;
    ks.BeginReading( &ev.m_kbuff );
    KEGS_CHANGE_INVENTORY_SLOT_ITEM_REQ req{};
    if ( !ks.Get( req ) )
    {
        ks.EndReading();
        fprintf( stderr, "[sess %llu] CHANGE_INVENTORY_SLOT parse failed\n",
                 (unsigned long long)m_id );
        return;
    }
    ks.EndReading();

    auto reply = [&]( const std::vector<KInventoryItemInfo>& v ) {
        KEGS_CHANGE_INVENTORY_SLOT_ITEM_ACK ack{};
        ack.m_vecInventorySlotInfo = v;
        KEvent o;
        o.SetData( PI_GS_USER, nullptr,
                   EGS_CHANGE_INVENTORY_SLOT_ITEM_ACK, ack );
        SendEvent( o );
    };

    // SERV_SHARING_BANK_TEST share gate (GSUserInventory.cpp:797): there is
    // no share inventory (share size 0), so every ST_SHARE_BANK move dies
    // at the original UID/size checks -> default-constructed ACK.
    if ( req.m_cFromSlotType == Phase9::ST_SHARE_BANK ||
         req.m_cToSlotType == Phase9::ST_SHARE_BANK )
    {
        fprintf( stderr, "[sess %llu] CHANGE_SLOT share-bank move rejected\n",
                 (unsigned long long)m_id );
        reply( {} );
        return;
    }

    std::vector<UnitDB::ItemRow> rows;
    if ( m_unitDB == nullptr || !m_unitDB->GetUnitItems( m_charUID, rows ) )
    {
        reply( {} );
        return;
    }

    // IsAbleToEquip needs the SELECT-time level + class (original
    // GetLevel()/GetUnitClass() caches).
    std::vector<KInventoryItemInfo> vecChanged;
    std::vector<MoveOp> ops;
    if ( !TryMoveSlotP10( rows, req.m_cFromSlotType, req.m_iFromSlotID,
                          req.m_cToSlotType, req.m_iToSlotID,
                          m_charLevel, m_charClass, vecChanged, ops ) )
    {
        fprintf( stderr, "[sess %llu] CHANGE_SLOT move failed %d:%d -> %d:%d\n",
                 (unsigned long long)m_id, (int)req.m_cFromSlotType,
                 req.m_iFromSlotID, (int)req.m_cToSlotType,
                 req.m_iToSlotID );
        reply( {} );
        return;
    }

    for ( const MoveOp& op : ops )
    {
        bool ok = false;
        if ( op.kind == 0 )
            ok = m_unitDB->MoveItemSlot( m_charUID, op.itemUid, op.a, op.b );
        else if ( op.kind == 1 )
            ok = m_unitDB->SetItemQuantity( m_charUID, op.itemUid, op.a );
        else
            ok = m_unitDB->DeleteUnitItem( m_charUID, op.itemUid );
        if ( !ok )
            fprintf( stderr, "[sess %llu] CHANGE_SLOT db op %d uid=%lld failed\n",
                     (unsigned long long)m_id, op.kind,
                     (long long)op.itemUid );
    }

    reply( vecChanged );
    SendUpdateChangeEquippedItem( vecChanged );

    fprintf( stderr, "[sess %llu] CHANGE_SLOT ok %d:%d -> %d:%d changed=%d\n",
             (unsigned long long)m_id, (int)req.m_cFromSlotType,
             req.m_iFromSlotID, (int)req.m_cToSlotType, req.m_iToSlotID,
             (int)vecChanged.size() );
}

// GSUserFunction.cpp:9370 SendUpdateChangeEquippedItem(vec): rebroadcast
// the E_EQUIP subset -- FIELD NOT to same-map field peers (+ self), ROOM NOT
// to room members (+ self) for pvp/dungeon rooms. m_kGameStat is filled
// through FillRoomUserStat (Phase 11 -- base + equip, as the original
// GetRoomUserInfo path does); title id stays 0 (D10-2/D11-4 locked).
void Session::SendUpdateChangeEquippedItem(
    const std::vector<KInventoryItemInfo>& vec )
{
    std::vector<KInventoryItemInfo> equip;
    for ( const KInventoryItemInfo& info : vec )
        if ( info.m_cSlotCategory == Phase9::ST_E_EQUIP )
            equip.push_back( info );
    if ( equip.empty() )
        return;

    if ( m_state == GS_S_FIELD_MAP )
    {
        KEGS_CHANGE_EQUIPPED_ITEM_IN_FIELD_NOT n{};
        n.m_iUnitUID = m_charUID;
        n.m_vecInventorySlotInfo = equip;
        n.m_iEquippedTitleID = 0;
        std::vector<Session*> targets;
        {
            std::lock_guard<std::mutex> lock( g_fieldMu );
            auto& users = g_fieldRegistry[ m_mapID ];
            for ( const auto& kv : users )
            {
                Session* o = kv.second;
                if ( o == nullptr || o->m_closed.load() ||
                     o->m_state != GS_S_FIELD_MAP )
                    continue;
                targets.push_back( o );
            }
        }
        for ( Session* o : targets )
        {
            KEvent out;
            out.SetData( PI_GS_USER, nullptr,
                         EGS_CHANGE_EQUIPPED_ITEM_IN_FIELD_NOT, n );
            o->SendEvent( out );
        }
        fprintf( stderr, "[sess %llu] EQUIPPED_FIELD_NOT peers=%d\n",
                 (unsigned long long)m_id, (int)targets.size() );
    }
    else if ( m_state == GS_S_ROOM )
    {
        Room* room = GetRoom();
        if ( room == nullptr )
            return;
        const char roomType = room->Info().m_RoomType;
        if ( roomType == 0 /* RT_PVP */ || roomType == 1 /* RT_DUNGEON */ )
        {
            KEGS_CHANGE_EQUIPPED_ITEM_IN_ROOM_NOT n{};
            n.m_cChangeEquippedPacketType =
                KEGS_CHANGE_EQUIPPED_ITEM_IN_ROOM_NOT::CEPT_CHANGE_EQUIP;
            n.m_UnitUID = m_charUID;
            n.m_vecInventorySlotInfo = equip;
            // Phase 11: base + equipped (CalculateDungeon/PvpUnitStat
            // dispatch through FillRoomUserStat).
            FillRoomUserStat( n.m_kGameStat, roomType,
                              room->Info().m_iPVPChannelClass );
            n.m_iEquippedTitleID = 0;
            BroadcastToRoom( room, EGS_CHANGE_EQUIPPED_ITEM_IN_ROOM_NOT, n );
            fprintf( stderr, "[sess %llu] EQUIPPED_ROOM_NOT type=%d\n",
                     (unsigned long long)m_id, (int)roomType );
        }
        // RT_SQUARE / others: original logs "이상한 방 타입" and sends
        // nothing -- no square/trade rooms exist in the rewrite.
    }
}

// ---------------------------------------------------------------------------
// Phase 11: equipped-item stat bonuses -- KInventory::GetEquippedStat
// (Inventory.cpp:2198) + CXSLCharacterStatTable::CalcCommonItemStat
// (XSLCharacterStatTable.cpp:246), consumed through the GetRoomUserInfo
// stat fills (GSUserFunction.cpp:11547 -> CalculatePvp/DungeonUnitStat).
// Deferred with the rewrite (PORTING Phase 11 D-notes): item/random/template
// socket options, set bonuses, enchant-rate table (identity until Phase 20
// closed D11-3 with Phase13::EnchantRateFor), title/pet/skill/guild stat
// (all absent) and the level-up stat-refresh NOT.
namespace {

// XSLCharacterStatTable.cpp:329/:348 -- formula-exact float ports
// (ROUND = floor(x + 0.5)).
int CalcAtkDefStatP11( float fSecondJobStat, float fUnitTypeStat,
                       float fEquipPosStat, float fUseLevel,
                       float fItemAddLv )
{
    float fCal1 = fSecondJobStat +
                  fSecondJobStat * ( fUseLevel + fItemAddLv - 1.f ) * 0.15f;
    float fCal2 = fUnitTypeStat * 0.8f;
    float fCal3 = fUnitTypeStat * ( fUseLevel + fItemAddLv - 1.f ) * 0.0225f;
    float fCal4 = fEquipPosStat * ( fCal1 - fCal2 - fCal3 );
    return static_cast<int>( ::floorf( fCal4 + 0.5f ) );
}

int CalcHPStatP11( float fSecondJobStat, float fUnitTypeStat,
                   float fEquipPosStat, float fUseLevel, float fItemAddLv )
{
    float fCal1 = fSecondJobStat +
                  fSecondJobStat * ( fUseLevel - 1.f ) * 0.15f;
    float fCal2 = fUnitTypeStat;
    float fCal3 = fUnitTypeStat * ( fUseLevel - 1.f ) * 0.15f;
    float fCal4 = ( fItemAddLv / 10.f ) * ( fCal1 - fCal2 - fCal3 );
    float fCal5 = fEquipPosStat * fCal4;
    return static_cast<int>( ::floorf( fCal5 + 0.5f ) );
}

// CXSLCharacterStatTable::CalcCommonItemStat (XSLCharacterStatTable.cpp:246):
// A = 2nd-job class row when the class is in SECOND_CLASS (GetAData ==
// IsSecondChangeJob) else the unit-type row; B = unit-type row; C =
// equip-position row. Phase 12: extraRel = kAddStatRelLevel accumulated
// from the item's socket vectors (instance + random + templet options,
// GetEquippedStat step 5); CalcCommonItemStat adds the templet's own
// m_Stat_Relation_Level bytes on top (:290-295).
bool CalcCommonItemStatP11( const Phase9::ItemTemplet& t, int unitType,
                            int unitClass, UnitDB::StatRow& out,
                            const float* extraRel )
{
    const Phase9::CharStatRow* b = Phase9::FindUnitTypeStat( unitType );
    const Phase9::CharStatRow* a = Phase9::FindClassStat( unitClass );
    if ( a == nullptr )
        a = b;   // first job: GetAData falls back to the type row
    const Phase9::CharStatRow* c = Phase9::FindEqipStat( t.eqipPosition );
    if ( a == nullptr || b == nullptr || c == nullptr )
        return false;   // original LIF-fails + skips; we drop the item
    const float d = static_cast<float>( t.useLevel );
    const float er[5] = {
        extraRel ? extraRel[0] : 0.f, extraRel ? extraRel[1] : 0.f,
        extraRel ? extraRel[2] : 0.f, extraRel ? extraRel[3] : 0.f,
        extraRel ? extraRel[4] : 0.f };
    out.hp   = CalcHPStatP11( a->hp, b->hp, c->hp, d,
                              static_cast<float>( t.relHP ) + er[0] );
    out.atkP = CalcAtkDefStatP11( a->atkP, b->atkP, c->atkP, d,
                                  static_cast<float>( t.relAtkP ) + er[1] );
    out.atkM = CalcAtkDefStatP11( a->atkM, b->atkM, c->atkM, d,
                                  static_cast<float>( t.relAtkM ) + er[2] );
    out.defP = CalcAtkDefStatP11( a->defP, b->defP, c->defP, d,
                                  static_cast<float>( t.relDefP ) + er[3] );
    out.defM = CalcAtkDefStatP11( a->defM, b->defM, c->defM, d,
                                  static_cast<float>( t.relDefM ) + er[4] );
    return true;
}

}   // namespace

// KInventory::GetEquippedStat (Inventory.cpp:2198) -- Phase 12 adds the
// socket segments. Helpers first (XSLSocketItem.cpp ports).
namespace {

// KStatRelationLevel accumulation (GetAndAddStatRelationLevel :2157):
// every non-zero option id folds its m_kStatRelLVData into rel.
void AddSocketRelP12( const std::vector<int>& vec, float rel[5] )
{
    for( int id : vec )
    {
        if( id <= 0 )
            continue;
        const Phase12::SocketDataRow* sd = Phase12::FindSocketData( id );
        if( sd == nullptr )
            continue;
        for( int i = 0; i < 5; ++i )
            rel[i] += sd->rel[i];
    }
}

// Templet m_vecSocketOption as an id vector (ItemTemplet.sockOptOff).
std::vector<int> TempletSocketsP12( const Phase9::ItemTemplet& t )
{
    std::vector<int> v;
    if( t.sockOptOff >= 0 && t.nSockOpt > 0 )
    {
        const int32_t* p = Phase9::kSockOptPool + t.sockOptOff;
        v.assign( p, p + t.nSockOpt );
    }
    return v;
}

// CXSLSocketItem::GetSocketOptionStat (XSLSocketItem.cpp:1362): the
// levelLinked flag selects the subset, DungeonOnly/PVPOnly gate, the
// HP-rate 0.5 cap + flat HP conversion (SERV_USE_PERCENT_IN_OPTION_DATA)
// and the per-stat (int) casts. itemLevel = the original iItemLevel
// (UseLevel<1 -> unit level); uiHP_OnePoint is recomputed from it inside
// exactly like :1377-1383 (UPHP_INIT 100 + 15*(level-1)).
UnitDB::StatRow SocketOptionStatP12( const std::vector<int>& vec,
                                     bool bIsDungeon,
                                     float& fTotalIncHPRate,
                                     int itemLevel, bool levelLinked )
{
    UnitDB::StatRow out{};
    const int uiHP_OnePoint =
        ( itemLevel <= 0 ) ? 0 : 100 + 15 * ( itemLevel - 1 );
    for( int id : vec )
    {
        if( id == 0 )
            continue;
        const Phase12::SocketDataRow* sd = Phase12::FindSocketData( id );
        if( sd == nullptr )
            continue;   // original: bSuccess = false, keeps going
        if( levelLinked != ( sd->levelLinked != 0 ) )
            continue;
        if( sd->dungeonOnly && !bIsDungeon )
            continue;
        if( sd->pvpOnly && bIsDungeon )
            continue;
        float fInc = sd->incHP;
        if( fTotalIncHPRate + fInc > 0.5f )
            fInc = 0.5f - fTotalIncHPRate;
        fTotalIncHPRate += fInc;
        const int iIncRate = static_cast<int>( ( fInc + 0.0005f ) * 100 );
        out.hp += static_cast<int>( iIncRate * uiHP_OnePoint );
        const int mult = sd->levelLinked ? ( itemLevel + sd->addLevel ) : 1;
        out.hp   += static_cast<int>( sd->stat[0] * mult );
        out.atkP += static_cast<int>( sd->stat[1] * mult );
        out.atkM += static_cast<int>( sd->stat[2] * mult );
        out.defP += static_cast<int>( sd->stat[3] * mult );
        out.defM += static_cast<int>( sd->stat[4] * mult );
    }
    return out;
}

// KInventoryItem socket-vector semantics (InventoryItem.cpp:1939/:3807):
// bounds against GetSocketCount(grade,type)+expanded, then lazy-grow with
// zeros up to the index -- GetItemSocketOption itself grows a fresh
// item's empty vector before reading (InventoryItem.cpp:1955-1966).
bool SocketOptionAtP12( std::vector<int>& vec, int idx,
                        int maxCount, int& out )
{
    if( idx < 0 || idx >= maxCount )
        return false;
    while( static_cast<int>( vec.size() ) <= idx )
        vec.push_back( 0 );
    out = vec[idx];
    return true;
}

void SetSocketOptionAtP12( std::vector<int>& vec, int idx, int maxCount,
                           int value )
{
    while( static_cast<int>( vec.size() ) <= idx )
        vec.push_back( 0 );
    vec[idx] = value;
}

int CountAssignedSocketP12( const std::vector<int>& vec )
{
    int n = 0;
    for( int v : vec )
        if( v > 0 )
            ++n;
    return n;
}

// KLottery tables from SocketItemTable (AddSocketRandomData /
// AddSocketGroup): type -> group lottery; group -> (enchant range) ->
// option lottery. Built once (Lot helpers live above, Phase 9).
struct SocketRollTables
{
    std::map<int, Lot> random;
    std::map<int, std::map<std::pair<int, int>, Lot>> group;
};

const SocketRollTables& SocketRollsP12()
{
    static const SocketRollTables tables = [] {
        SocketRollTables t;
        for( const auto& r : Phase12::kSocketRandom )
            LotAdd( t.random[r.type], r.group, r.rate );
        for( const auto& r : Phase12::kSocketGroup )
            LotAdd( t.group[r.group][{ r.beginLv, r.endLv }],
                    r.option, r.rate );
        return t;
    }();
    return tables;
}

// CXSLSocketItem::GetResultItem (XSLSocketItem.cpp:1036): stone ->
// SDT -> group lottery -> enchant range holding iEnchantLevel -> option
// lottery. Fashion pins the range to MAX_ENCHANT_LEVEL (20); PVP_S2_1:
// non-fashion UseLevel==0 items pin to 8. iPeriodType is vestigial in
// the original body (kept for signature parity).
bool GetResultItemP12( int stoneId, int itemType, int periodType,
                       int useLevel, bool fashion, int enchantLevel,
                       int& outOption )
{
    (void)periodType;
    outOption = 0;
    const int sdt = Phase12::GetSocketDataType( stoneId, itemType );
    if( sdt == Phase12::SDT_NONE )
        return false;
    const SocketRollTables& t = SocketRollsP12();
    auto itR = t.random.find( sdt );
    if( itR == t.random.end() )
        return false;
    const int groupId = LotDecide( itR->second );
    if( groupId < 0 )
        return false;
    auto itG = t.group.find( groupId );
    if( itG == t.group.end() )
        return false;
    if( fashion )
        enchantLevel = 20;              // CXSLEnchantItemManager::MAX
    else if( useLevel == 0 )
        enchantLevel = 8;               // SERV_2012_PVP_SEASON2_1
    for( const auto& kv : itG->second )   // ascending (begin,end)
    {
        if( enchantLevel < kv.first.first || enchantLevel > kv.first.second )
            continue;
        outOption = LotDecide( kv.second );
        break;
    }
    return outOption != 0;   // KLotterySameProb::CASE_BLANK == 0
}

// CXSLSocketItem::CalcInsertSocketCost (XSLSocketItem.cpp:1287): grade
// factor from the MAGIC STONE templet; fashion = flat 1000*factor else
// price*0.01*count*factor (count 0 -> 1); occupied slot x3.
bool CalcInsertSocketCostP12( int itemId, int stoneId, int assignedCount,
                              bool emptySlot, int& cost )
{
    cost = 0;
    const Phase9::ItemTemplet* t = Phase9::FindItem( itemId );
    const Phase9::ItemTemplet* stone = Phase9::FindItem( stoneId );
    if( t == nullptr || stone == nullptr )
        return false;
    double factor = 0.0;
    switch( stone->itemGrade )
    {
    case Phase12::IG_UNIQUE: factor = 2.5; break;
    case Phase12::IG_ELITE:  factor = 2.0; break;
    case Phase12::IG_RARE:   factor = 1.5; break;
    case Phase12::IG_NORMAL: factor = 1.0; break;
    default: return false;   // IG_NONE / IG_LOW (original logs + false)
    }
    if( t->fashion )
    {
        cost = static_cast<int>( 1000.0 * factor );
        if( !emptySlot )
            cost *= 3;
        return true;
    }
    if( assignedCount == 0 )
        assignedCount = 1;
    cost = static_cast<int>( ( static_cast<double>( t->price ) * 0.01 ) *
                             assignedCount * factor );
    if( !emptySlot )
        cost *= 3;
    return true;
}

}   // namespace

// KInventory::GetEquippedStat (Inventory.cpp:2198) over this unit's
// ST_E_EQUIP rows: skip rules (endurance / broken / level gate), flat
// m_Stat path vs common-item CalcCommonItemStat path, enchant rate table
// (Phase 13 EnchantRateFor -- Phase 20 closes D11-3), then the Phase 12 socket segments:
// step 5 socket rel + common path, step-NEW templet level-linked options
// into the pre-rate base, step 7 instance sockets, 8a random sockets
// (empty -- appraisal deferred), 8b templet non-linked options,
// step 9 set bonuses (Phase 15 -- closes D11-2/D12-1).
bool Session::GetEquippedAddStat( UnitDB::StatRow& add, bool bIsDungeon )
{
    add = UnitDB::StatRow{};
    if ( m_unitDB == nullptr )
        return false;
    std::vector<UnitDB::ItemRow> rows;
    if ( !m_unitDB->GetUnitItems( m_charUID, rows ) )
        return false;
    const int unitType = Phase9::UnitClassToUnitType( m_charClass );
    // GSUserFunction.cpp:12177/:12230 -- one accumulator per fill.
    float fTotalIncHPRate = 0.0f;
    // Set ids collected from equipped items that clear every skip rule
    // (Inventory.cpp:2293 -- m_SetID > 0 insert after the level gate).
    // A std::set: the original m_kMapSetItemID is a MAP (one entry per
    // set id), so step 9 must run once per set -- a vector would apply
    // the tier once per equipped piece (x5 at full count).
    std::set<int> setIds;
    for ( const UnitDB::ItemRow& row : rows )
    {
        if ( row.slotCategory != Phase9::ST_E_EQUIP )
            continue;
        if ( row.slotId < 0 ||
             row.slotId >= Phase9::BaseSlotSize( Phase9::ST_E_EQUIP ) )
            continue;
        const Phase9::ItemTemplet* t = Phase9::FindItem( row.itemId );
        if ( t == nullptr )
            continue;
        // PT_ENDURANCE rows with no durability give no stat
        // (Inventory.cpp:2241 -- m_cUsageType == PT_ENDURANCE).
        if ( t->periodType == 1 && row.endurance <= 0 )
            continue;
        if ( row.enchant < 0 )             // unusable item
            continue;
        if ( m_charLevel < t->useLevel )   // level gate (:2266)
            continue;
        if ( t->setId > 0 )
            setIds.insert( t->setId );
        // item level for every socket segment: UseLevel<1 -> unit level
        const int itemLevel =
            ( t->useLevel < 1 ) ? m_charLevel : t->useLevel;
        const std::vector<int> templetSockets = TempletSocketsP12( *t );

        UnitDB::StatRow item{};
        if ( t->isCommon )
        {
            // step 5: socket rel from instance + random + templet vectors
            // (Inventory.cpp:2305-2307 -- all three, incl. m_vecRandomSocket)
            float sockRel[5] = { 0.f, 0.f, 0.f, 0.f, 0.f };
            AddSocketRelP12( row.sockets, sockRel );
            AddSocketRelP12( row.randomSockets, sockRel );
            AddSocketRelP12( templetSockets, sockRel );
            if ( !CalcCommonItemStatP11( *t, unitType, m_charClass, item,
                                         sockRel ) )
                continue;
        }
        else
        {
            item.hp   = static_cast<int>( t->statHP );
            item.atkP = static_cast<int>( t->statAtkP );
            item.atkM = static_cast<int>( t->statAtkM );
            item.defP = static_cast<int>( t->statDefP );
            item.defM = static_cast<int>( t->statDefM );
        }
        // step-NEW (SERV_2012_PVP_SEASON2_1): templet level-linked
        // options fold into the pre-rate base stat.
        {
            const UnitDB::StatRow s = SocketOptionStatP12(
                templetSockets, bIsDungeon, fTotalIncHPRate, itemLevel,
                true );
            item.hp += s.hp;   item.atkP += s.atkP; item.atkM += s.atkM;
            item.defP += s.defP; item.defM += s.defM;
        }
        // step 6: enchant rate (XSLEnchantItemManager::GetEnchantRate ->
        // Inventory.cpp:2364): the pre-rate base stat -- flat m_Stat or
        // CalcCommonItemStat output plus the level-linked fold-in --
        // scales by SetEnchantRate[enchant] (EnchantTable.lua, emitted as
        // Phase13::EnchantRateFor; miss -> 1.f = original fallback).
        // Instance / random socket segments (steps 7 / 8a) are NOT
        // rate-scaled in the original.
        const float enchRate = Phase13::EnchantRateFor( row.enchant );
        add.hp   += static_cast<int>( item.hp   * enchRate );
        add.atkP += static_cast<int>( item.atkP * enchRate );
        add.atkM += static_cast<int>( item.atkM * enchRate );
        add.defP += static_cast<int>( item.defP * enchRate );
        add.defM += static_cast<int>( item.defM * enchRate );

        // step 7: instance sockets (level-linked options do not apply)
        {
            const UnitDB::StatRow s = SocketOptionStatP12(
                row.sockets, bIsDungeon, fTotalIncHPRate, itemLevel,
                false );
            add.hp += s.hp;   add.atkP += s.atkP; add.atkM += s.atkM;
            add.defP += s.defP; add.defM += s.defM;
        }
        // step 8a: random sockets (SERV_NEW_ITEM_SYSTEM_2013_05 --
        // flag TW ON:476). The original GetEquippedStat block adds
        // m_vecRandomSocket through GetSocketOptionStat right after the
        // instance sockets (Inventory.cpp:2403-2421, same UseLevel<1 ->
        // uiUnitLevel / else uiItemLevel dispatch and the same default
        // bLevelLinkedStat=false as the instance segment). P14's
        // evaluate flow stores the rolled OPTION ids in
        // unit_items.random_socket (EvaluateItemRandomSocket ->
        // RsgCase.optionID), which is exactly what GetSocketData
        // expects here.
        {
            const UnitDB::StatRow s = SocketOptionStatP12(
                row.randomSockets, bIsDungeon, fTotalIncHPRate, itemLevel,
                false );
            add.hp += s.hp;   add.atkP += s.atkP; add.atkM += s.atkM;
            add.defP += s.defP; add.defM += s.defM;
        }
        // step 8b: templet non-linked options
        {
            const UnitDB::StatRow s = SocketOptionStatP12(
                templetSockets, bIsDungeon, fTotalIncHPRate, itemLevel,
                false );
            add.hp += s.hp;   add.atkP += s.atkP; add.atkM += s.atkM;
            add.defP += s.defP; add.defM += s.defM;
        }
    }

    // step 9: set bonuses (Inventory.cpp:2455, SERV_SET_ITEM_OPTION_ADD).
    // 9-1 GetSetItem null -> continue; 9-2 count = ALL E_EQUIP rows with
    // the set id (GetEquippedSetItemCount has no skip rules); 9-3 tier =
    // highest exact needPartsNum <= count; 9-4 stat via GetSocketOptionStat
    // with bLevelLinkedStat=false (default) and level =
    // GetSetItemMaxLevel < 1 ? unit level : set max UseLevel.
    for ( int setId : setIds )
    {
        int count = 0;
        for ( const UnitDB::ItemRow& r : rows )
        {
            if ( r.slotCategory != Phase9::ST_E_EQUIP )
                continue;
            const Phase9::ItemTemplet* it = Phase9::FindItem( r.itemId );
            if ( it != nullptr && it->setId == setId )
                ++count;
        }
        const Phase15::SetTier* tier = Phase15::FindSetTier( setId, count );
        if ( tier == nullptr )
            continue;
        int level = Phase15::SetMaxLevel( setId );
        if ( level < 1 )
            level = m_charLevel;
        const std::vector<int> opts( tier->opts, tier->opts + 9 );
        const UnitDB::StatRow s = SocketOptionStatP12(
            opts, bIsDungeon, fTotalIncHPRate, level, false );
        add.hp += s.hp;   add.atkP += s.atkP; add.atkM += s.atkM;
        add.defP += s.defP; add.defM += s.defM;
    }
    return true;
}

// D15-1 -- KInventory::GetEquippedItemBonusRate (Inventory.cpp:2852-2990):
// sum m_fIncreaseExpPer / m_fIncreaseEDPer over the equipped items'
// baked (templet slot-4) + filled socket options and the active set
// tier, with the same PT_ENDURANCE / enchant<0 / UseLevel gates and
// dungeonOnly/pvpOnly filters. Title rates (GetEquippedTitleBonusRate)
// stay 0 -- the title manager is a locked island (D11-4) -- and so do
// guild rates (BT_GUILD_BONUS_EXP_RATE; guild island, and the original
// additionally requires a >=2 all-same-guild party).
void Session::EquippedBonusRates( bool bIsDungeon, float& expRate,
                                  float& edRate )
{
    expRate = 0.0f;
    edRate = 0.0f;
    if( m_unitDB == nullptr )
        return;
    std::vector<UnitDB::ItemRow> rows;
    if( !m_unitDB->GetUnitItems( m_charUID, rows ) )
        return;
    auto addOpts = [&]( const std::vector<int>& opts ) {
        for( int id : opts )
        {
            if( id <= 0 )
                continue;
            const Phase12::SocketDataRow* sd = Phase12::FindSocketData( id );
            if( sd == nullptr )
                continue;   // original: logs + continue
            if( sd->dungeonOnly && !bIsDungeon )
                continue;
            if( sd->pvpOnly && bIsDungeon )
                continue;
            if( sd->expPer > 0.0f )
                expRate += sd->expPer;
            if( sd->edPer > 0.0f )
                edRate += sd->edPer;
        }
    };
    std::set<int> setIds;
    for( const UnitDB::ItemRow& r : rows )
    {
        if( r.slotCategory != Phase9::ST_E_EQUIP )
            continue;
        if( r.slotId < 0 ||
            r.slotId >= Phase9::BaseSlotSize( Phase9::ST_E_EQUIP ) )
            continue;
        const Phase9::ItemTemplet* t = Phase9::FindItem( r.itemId );
        if( t == nullptr )
            continue;
        if( t->periodType == 1 && r.endurance <= 0 )
            continue;                      // broken item: no rate
        if( r.enchant < 0 )
            continue;                      // LIF'd item: no rate
        if( m_charLevel < t->useLevel )
            continue;                      // under-leveled: no rate
        addOpts( TempletSocketsP12( *t ) ); // step 4: baked slot-4
        addOpts( r.sockets );              // step 5: filled sockets
        if( t->setId > 0 )
            setIds.insert( t->setId );      // step 9: set tiers
    }
    for( int setId : setIds )
    {
        int count = 0;
        for( const UnitDB::ItemRow& r : rows )
        {
            if( r.slotCategory != Phase9::ST_E_EQUIP )
                continue;
            const Phase9::ItemTemplet* it = Phase9::FindItem( r.itemId );
            if( it != nullptr && it->setId == setId )
                ++count;
        }
        const Phase15::SetTier* tier = Phase15::FindSetTier( setId, count );
        if( tier == nullptr )
            continue;
        addOpts( std::vector<int>( tier->opts, tier->opts + 9 ) );
    }
}

// GetRoomUserInfo stat fill (GSUserFunction.cpp:11547 dispatch):
//  - RT_PVP: CalculatePvpUnitStat (:12033) -- PCC_PLAY/default resizes the
//    level gap x0.1 + equips x0.1 (HP NOT resized, final 2.7/0.6 formula);
//    PCC_FREE/TOURNAMENT send level-1 stats only (HP x4.5, no equip).
//  - everything else: CalculateDungeonUnitStat plain path (:12136) =
//    base(GetUnitStat) + equipped add (skill/guild/title/pet are 0 here).
void Session::FillRoomUserStat( KStat& out, int roomType,
                                int pvpChannelClass )
{
    out.Init();
    if ( m_unitDB == nullptr )
        return;
    UnitDB::StatRow base{};
    m_unitDB->GetUnitStat( m_charClass, m_charLevel, base );

    // D15-1: the dungeon GetRoomUserInfo path computes the socket/set
    // bonus rates alongside the stat (GSUserFunction:11713-11730 ->
    // AddBonusRate); PVP never touches them, so zero here to avoid a
    // stale snapshot from a previous dungeon room.
    if ( roomType == 1 /* RT_DUNGEON */ )
        EquippedBonusRates( true, m_bonusExpRate, m_bonusEdRate );
    else
    {
        m_bonusExpRate = 0.0f;
        m_bonusEdRate = 0.0f;
    }

    if ( roomType == 0 /* RT_PVP */ )
    {
        UnitDB::StatRow lv1{};
        m_unitDB->GetUnitStat( m_charClass, 1, lv1 );
        if ( pvpChannelClass == KPVPChannelInfo::PCC_FREE ||
             pvpChannelClass == KPVPChannelInfo::PCC_TOURNAMENT )
        {
            out.m_iBaseHP    = static_cast<int>(
                static_cast<float>( lv1.hp ) * 4.5f );
            out.m_iAtkPhysic = lv1.atkP;
            out.m_iAtkMagic  = lv1.atkM;
            out.m_iDefPhysic = lv1.defP;
            out.m_iDefMagic  = lv1.defM;
            return;
        }
        UnitDB::StatRow eq{};
        GetEquippedAddStat( eq, false /* PVP: bIsDungeonRoom = false */ );
        // (int)(lv1) + (int)((base - lv1) * 0.1f) per stat -- the
        // original subtracts in int first, then resizes.
        out.m_iAtkPhysic = lv1.atkP + static_cast<int>(
            static_cast<float>( base.atkP - lv1.atkP ) * 0.1f );
        out.m_iAtkMagic  = lv1.atkM + static_cast<int>(
            static_cast<float>( base.atkM - lv1.atkM ) * 0.1f );
        out.m_iDefPhysic = lv1.defP + static_cast<int>(
            static_cast<float>( base.defP - lv1.defP ) * 0.1f );
        out.m_iDefMagic  = lv1.defM + static_cast<int>(
            static_cast<float>( base.defM - lv1.defM ) * 0.1f );
        // skill (0) + guild (0) x0.1 already zero; equips: atk/def x0.1,
        // HP added raw (MultiplyAttPhysic x4 skips HP in the original).
        out.m_iAtkPhysic += static_cast<int>(
            static_cast<float>( eq.atkP ) * 0.1f );
        out.m_iAtkMagic  += static_cast<int>(
            static_cast<float>( eq.atkM ) * 0.1f );
        out.m_iDefPhysic += static_cast<int>(
            static_cast<float>( eq.defP ) * 0.1f );
        out.m_iDefMagic  += static_cast<int>(
            static_cast<float>( eq.defM ) * 0.1f );
        out.m_iBaseHP    += eq.hp;
        // Final HP (GSUserFunction.cpp:12104): the base-HP assignment is
        // commented out in the original, so only equip HP flows in here.
        const int iTotalCalcBaseHP = out.m_iBaseHP + base.hp;
        out.m_iBaseHP = static_cast<int>(
            static_cast<float>( lv1.hp ) * 2.7f ) +
            static_cast<int>(
                ( static_cast<float>( iTotalCalcBaseHP ) -
                  static_cast<float>( lv1.hp ) ) * 0.6f );
        return;
    }

    UnitDB::StatRow eq{};
    // RT_DUNGEON = 1 (every other room type uses the dungeon-style plain
    // fill here, so DungeonOnly options apply like the original rooms).
    GetEquippedAddStat( eq, roomType == 1 );
    out.m_iBaseHP    = base.hp + eq.hp;
    out.m_iAtkPhysic = base.atkP + eq.atkP;
    out.m_iAtkMagic  = base.atkM + eq.atkM;
    out.m_iDefPhysic = base.defP + eq.defP;
    out.m_iDefMagic  = base.defM + eq.defM;
}

// EGS_SOCKET_ITEM_REQ -- GSUserInventory.cpp:3523 IMPL_ON_FUNC + KInventory::
// SocketItem (Inventory.cpp:13743) as one synchronous pass (the original's
// DBE round-trip is in-process here): validate -> roll (GetResultItem) ->
// persist sockets / stone quantity / ED -> ACK. NetError ordinals from
// NetError_def.h (flat enum, 1367 entries: ERR_VERIFY_12=16,
// ERR_UNKNOWN=1, ERR_ITEM_14=652, ERR_RESTORE_ITEM_06=386,
// ERR_SOCKET_ITEM_00..06=392..398, ERR_BANK_01=569).
void Session::HandleSocketItem( KEvent& ev )
{
    if( !CheckState( "SOCKET_ITEM", { GS_S_FIELD_MAP, GS_S_ROOM } ) )
        return;

    KSerializer ks;
    ks.BeginReading( &ev.m_kbuff );
    KEGS_SOCKET_ITEM_REQ req{};
    if( !ks.Get( req ) )
    {
        ks.EndReading();
        fprintf( stderr, "[sess %llu] SOCKET_ITEM parse failed\n",
                 (unsigned long long)m_id );
        return;
    }
    ks.EndReading();

    auto reply = [&]( int ok, int ed ) {
        KEGS_SOCKET_ITEM_ACK ack{};
        ack.m_iOK = ok;
        ack.m_iED = ed;
        ack.m_iItemUID = req.m_iItemUID;   // original leaves it unset on
                                            // error paths (client reads
                                            // m_iOK first) -- we echo it
        KEvent o;
        o.SetData( PI_GS_USER, nullptr, EGS_SOCKET_ITEM_ACK, ack );
        SendEvent( o );
    };

    // :3534 trade / personal-shop gate (no personal shop modelled ->
    // m_tradeUID only) -> ERR_ITEM_14.
    if( m_tradeUID != 0 )
    {
        reply( 652, 0 );
        return;
    }
    // :3544 cheat sockets need UAL_GM; no auth levels are modelled, so
    // the cheat path is always rejected (D-note) -> ERR_VERIFY_12.
    if( req.m_bCheat )
    {
        reply( 16, 0 );
        return;
    }
    // :3560 inventory lock (SERV_INVENTORY_LOCK): lock state unmodelled,
    // the gate passes (D-note).

    std::vector<UnitDB::ItemRow> rows;
    if( m_unitDB == nullptr || !m_unitDB->GetUnitItems( m_charUID, rows ) )
    {
        reply( 1, 0 );
        return;
    }
    auto findRow = [&]( int64_t uid ) -> UnitDB::ItemRow* {
        for( auto& r : rows )
            if( r.itemUid == uid )
                return &r;
        return nullptr;
    };

    // steps 1-6 (Inventory.cpp:13789-13857)
    UnitDB::ItemRow* target = findRow( req.m_iItemUID );
    if( target == nullptr )
    {
        reply( 392, 0 );   // ERR_SOCKET_ITEM_00
        return;
    }
    if( target->slotCategory == Phase9::ST_BANK )
    {
        reply( 569, 0 );   // ERR_BANK_01
        return;
    }
    if( target->enchant < 0 )
    {
        reply( 386, 0 );   // ERR_RESTORE_ITEM_06 (broken item)
        return;
    }
    const Phase9::ItemTemplet* t = Phase9::FindItem( target->itemId );
    if( t == nullptr )
    {
        reply( 393, 0 );   // ERR_SOCKET_ITEM_01
        return;
    }
    if( t->noEquip )
    {
        reply( 398, 0 );   // ERR_SOCKET_ITEM_06
        return;
    }
    const int maxCount =
        Phase12::GetSocketCount( t->itemGrade, t->itemType );
    // SC_NONE = -1: SocketOptionAtP12 rejects every index (original
    // bounds check iSocketIndex >= iMaxSocketCount).

    // steps 7-9: cost pass (Inventory.cpp:13914-13997)
    const int assigned = CountAssignedSocketP12( target->sockets );
    std::map<int64_t, int> require;
    int total = 0;
    for( const auto& kv : req.m_mapSocketInfo )
    {
        ++require[kv.second];
        int stoneId = 0;
        if( const UnitDB::ItemRow* s = findRow( kv.second ) )
            stoneId = s->itemId;   // missing stone -> 0 -> not a stone
        if( !Phase12::IsMagicStoneItemID( stoneId ) )
        {
            reply( 395, 0 );   // ERR_SOCKET_ITEM_03
            return;
        }
        int opt = 0;
        if( !SocketOptionAtP12( target->sockets, kv.first, maxCount, opt ) )
        {
            reply( 392, 0 );   // ERR_SOCKET_ITEM_00 (bad slot index)
            return;
        }
        int cost = 0;
        if( !CalcInsertSocketCostP12( target->itemId, stoneId, assigned,
                                      opt == 0, cost ) )
        {
            reply( 395, 0 );   // ERR_SOCKET_ITEM_03
            return;
        }
        total += cost;
    }
    UnitDB::UnitRow urow{};
    if( !m_unitDB->GetUnit( m_charUID, m_loggedInUid, urow ) )
    {
        reply( 1, 0 );
        return;
    }
    if( urow.ed < total )
    {
        reply( 394, 0 );   // ERR_SOCKET_ITEM_02 (not enough fee)
        return;
    }

    // step 10: stone quantities (Inventory.cpp:14006) -> ERR_SOCKET_ITEM_03
    for( const auto& kv : require )
    {
        const UnitDB::ItemRow* s = findRow( kv.first );
        if( s == nullptr || s->quantity < kv.second )
        {
            reply( 395, 0 );
            return;
        }
    }

    // step 11: roll + install (Inventory.cpp:14026-14075)
    std::vector<int> finalSockets = target->sockets;
    for( const auto& kv : req.m_mapSocketInfo )
    {
        const UnitDB::ItemRow* s = findRow( kv.second );
        int result = 0;
        if( !GetResultItemP12( s->itemId, t->itemType, t->periodType,
                               t->useLevel, t->fashion, target->enchant,
                               result ) )
        {
            reply( 1, 0 );   // ERR_UNKNOWN (original falls through with
                             // its initial SET_ERROR)
            return;
        }
        SetSocketOptionAtP12( finalSockets, kv.first, maxCount, result );
    }
    target->sockets = std::move( finalSockets );

    // step 13: consume the stones (DR_SOCKET_MAGIC_STONE; delete at 0)
    std::vector<UnitDB::ItemRow*> consumed;
    for( const auto& kv : require )
    {
        UnitDB::ItemRow* s = findRow( kv.first );
        s->quantity -= kv.second;
        consumed.push_back( s );
    }

    // handler-side ED fee (GSUserInventory:3620 m_iED -= iED)
    const int64_t newED = urow.ed - total;

    // persist (the original's DBE_SOCKET_ITEM_REQ round-trip)
    bool persist = m_unitDB->SetItemSocket( m_charUID, req.m_iItemUID,
                                            target->sockets );
    for( UnitDB::ItemRow* s : consumed )
    {
        if( s->quantity <= 0 )
            persist = m_unitDB->DeleteUnitItem( m_charUID, s->itemUid ) &&
                      persist;
        else
            persist = m_unitDB->SetItemQuantity( m_charUID, s->itemUid,
                                                 s->quantity ) && persist;
    }
    persist = m_unitDB->SetUnitED( m_charUID, m_loggedInUid, newED ) &&
              persist;
    if( !persist )
    {
        fprintf( stderr, "[sess %llu] SOCKET_ITEM persist failed\n",
                 (unsigned long long)m_id );
        reply( 1, 0 );   // original rolls back qty/ED on DBE failure
        return;
    }

    // ACK (DBE_SOCKET_ITEM_ACK:3697): OK + ED after fee + updated rows
    KEGS_SOCKET_ITEM_ACK ack{};
    ack.m_iOK = 0;
    ack.m_iED = static_cast<int>( newED );
    ack.m_iItemUID = req.m_iItemUID;
    ack.m_vecInventorySlotInfo.push_back( InvSlotFromRow( *target ) );
    for( const auto& kv : require )
    {
        const UnitDB::ItemRow* s = findRow( kv.first );
        if( s->quantity > 0 )
            ack.m_vecInventorySlotInfo.push_back( InvSlotFromRow( *s ) );
        else
            ack.m_vecInventorySlotInfo.push_back(
                InvSlotEmpty( s->slotCategory, s->slotId ) );
    }
    KEvent o;
    o.SetData( PI_GS_USER, nullptr, EGS_SOCKET_ITEM_ACK, ack );
    SendEvent( o );
    fprintf( stderr,
             "[sess %llu] SOCKET_ITEM ok uid=%lld slots=%zu cost=%d"
             " ed=%lld->%lld sock0=%d\n",
             (unsigned long long)m_id, (long long)req.m_iItemUID,
             req.m_mapSocketInfo.size(), total, (long long)urow.ed,
             (long long)newED,
             target->sockets.empty() ? -1 : target->sockets[0] );
}

// ---- Phase 13: item lifecycle (GSUserInventory.cpp / Inventory.cpp) ----

// KInventory::GetInventoryItemInfoContainingThisItem(id, vec, true)
// (Inventory.cpp:11826, SERV_PERIOD_ITEM_MANUFACTURE_EXCHANGE_FIX ON ->
// the 4-arg overload with bOnlyInfinite=false): rows with this itemId in
// the user-inventory categories only (ST_EQUIP..ST_AVARTA; bank /
// E_EQUIP / PC_BANG excluded), uid order; a PT_QUANTITY templet sorts
// the result ascending by stack so the smallest stack burns first.
namespace {

UnitDB::ItemRow* FindConsumableP13( std::vector<UnitDB::ItemRow>& rows,
                                    int itemId )
{
    UnitDB::ItemRow* best = nullptr;
    for( UnitDB::ItemRow& r : rows )
    {
        if( r.itemId != itemId )
            continue;
        if( r.slotCategory < Phase9::ST_EQUIP ||
            r.slotCategory > Phase9::ST_AVARTA )
            continue;
        if( best == nullptr )
        {
            best = &r;
            continue;
        }
        // PT_QUANTITY (uniform per item id) -> smallest stack first,
        // otherwise the first row in uid order.
        if( r.periodType == 2 /* PT_QUANTITY */ &&
            r.quantity < best->quantity )
            best = &r;
    }
    return best;
}

}  // namespace

// GetRepairItemDiscount (Inventory.cpp:8383): sum m_fRepairPriceSale of
// every socket option on equipped items (templet built-ins + instance
// sockets), skip broken (enchant<0) and level-gated items, clamp to 1.
// Title discount (SERV_TITLE_REPAIR_DISCOUNT) is GetRepairTitleDiscount
// of the equipped title id -- titles are unmodelled (0 -> no discount,
// D-note); the global-server / defence-dungeon buff bonuses have no buff
// model either (0, D-note).
double RepairDiscountP13( const std::vector<UnitDB::ItemRow>& rows,
                          int level )
{
    double d = 0.0;
    for( const UnitDB::ItemRow& r : rows )
    {
        if( r.slotCategory != Phase9::ST_E_EQUIP )
            continue;
        if( r.enchant < 0 )          // broken items give no discount
            continue;
        const Phase9::ItemTemplet* t = Phase9::FindItem( r.itemId );
        if( t == nullptr || level < t->useLevel )
            continue;
        auto addOpt = [&]( int optId ) {
            const Phase12::SocketDataRow* sd = Phase12::FindSocketData( optId );
            if( sd != nullptr && sd->repairPriceSale > 0.0f )
                d += sd->repairPriceSale;
        };
        for( int i = 0; i < t->nSockOpt; ++i )
            addOpt( Phase9::kSockOptPool[t->sockOptOff + i] );
        for( int sid : r.sockets )
            if( sid > 0 )
                addOpt( sid );
    }
    if( d > 1.0 )
        d = 1.0;
    return d;
}

// CXSLEnchantItemManager::GetEnchantResult / GetEventEnchantResult
// (XSLEnchantItemManager.cpp:195/1039): table pick is rare > plus >
// normal (event tables only via the IsEnchantEvent time window, which
// the TW GameSysValTable never opens -- event=false, D-note); the
// lottery returns the ERR_ENCHANT_RESULT_00..04 id (387..391) or -1
// (CASE_BLANK / level outside the table). The source clamps a blank
// roll to RESULT_01 (no change); a level outside the table fails the
// whole call with ERR_ENCHANT_ITEM_06 (372) -- e.g. a rare stone above
// target level 9, the rare table only covers levels 1..9.
int EnchantRollP13( int targetLevel, bool rare, bool plus )
{
    const Phase13::ProbRow* tbl = Phase13::kProb;
    int n = 20;
    if( rare )
    {
        tbl = Phase13::kProbRare;
        n = 9;
    }
    else if( plus )
    {
        tbl = Phase13::kProbPlus;
        n = 20;
    }
    if( targetLevel < 1 || targetLevel > n )
        return -2;   // map miss -> ERR_ENCHANT_ITEM_06 upstream
    Lot l;
    for( int i = 0; i < 5; ++i )
        LotAdd( l, 387 + i, tbl[targetLevel].w[i] );  // ascending ids
    const int id = LotDecide( l );
    return id < 0 ? 388 : id;   // CASE_BLANK -> forced RESULT_01
}

// GSUserInventory.cpp:1145 EGS_DELETE_ITEM_REQ -> KInventory::DiscardItem
// (Inventory.cpp:4945). The inventory-lock gate has no lock model
// (D12-5) and passes; bDebug needs UAL_GM and clients never set it, so
// the SPT_NONE/IT_QUEST guard below always applies (SERV_DELETE_PERIOD_
// ITEM OFF -> the IT_QUEST branch; period>0 items have no gate at all).
void Session::HandleDeleteItem( KEvent& ev )
{
    if( !CheckState( "DELETE_ITEM", { GS_S_FIELD_MAP, GS_S_ROOM } ) )
        return;

    KSerializer ks;
    ks.BeginReading( &ev.m_kbuff );
    KEGS_DELETE_ITEM_REQ req{};
    if( !ks.Get( req ) )
    {
        ks.EndReading();
        fprintf( stderr, "[sess %llu] DELETE_ITEM parse failed\n",
                 (unsigned long long)m_id );
        return;
    }
    ks.EndReading();

    auto reply = [&]( int ok, const KInventoryItemInfo& info ) {
        KEGS_DELETE_ITEM_ACK ack{};
        ack.m_iOK = ok;
        ack.m_kInventoryItemInfo = info;
        KEvent o;
        o.SetData( PI_GS_USER, nullptr, EGS_DELETE_ITEM_ACK, ack );
        SendEvent( o );
    };

    std::vector<UnitDB::ItemRow> rows;
    if( m_unitDB == nullptr || !m_unitDB->GetUnitItems( m_charUID, rows ) )
    {
        reply( 1, KInventoryItemInfo{} );
        return;
    }
    UnitDB::ItemRow* target = nullptr;
    for( UnitDB::ItemRow& r : rows )
        if( r.itemUid == req.m_iItemUID )
            target = &r;
    if( target == nullptr )
    {
        reply( 97, KInventoryItemInfo{} );   // ERR_ITEM_04
        return;
    }
    const Phase9::ItemTemplet* t = Phase9::FindItem( target->itemId );
    if( t == nullptr )
    {
        reply( 97, KInventoryItemInfo{} );   // ERR_ITEM_04
        return;
    }
    // :4977 SERV_PC_BANG_PRE IsDBUpdateItem gate -- PC-bang items are
    // unmodelled and always pass (D-note).

    // :4994 bDebug == false path.
    if( t->priceType == 0 /* SPT_NONE */ &&
        t->itemType == Phase12::IT_QUEST )
    {
        reply( 789, KInventoryItemInfo{} );  // ERR_ITEM_17
        return;
    }
    // :5021 m_sPeriod > 0 gate lives under SERV_DELETE_PERIOD_ITEM (OFF)
    // -> skipped, matching the flag truth.

    bool persist = true;
    KInventoryItemInfo info{};
    if( target->periodType == 2 /* PT_QUANTITY */ )
    {
        if( req.m_iQuantity <= 0 )
        {
            reply( 746, KInventoryItemInfo{} );  // ERR_ITEM_15
            return;
        }
        if( req.m_iQuantity > target->quantity )
        {
            reply( 97, KInventoryItemInfo{} );   // ERR_ITEM_04
            return;
        }
        if( req.m_iQuantity == target->quantity )
        {
            persist = m_unitDB->DeleteUnitItem( m_charUID, target->itemUid );
            info = InvSlotEmpty( target->slotCategory, target->slotId );
        }
        else
        {
            target->quantity -= req.m_iQuantity;
            persist = m_unitDB->SetItemQuantity( m_charUID, target->itemUid,
                                                 target->quantity );
            info = InvSlotFromRow( *target );
        }
    }
    else
    {
        if( req.m_iQuantity != 1 )
        {
            reply( 97, KInventoryItemInfo{} );   // ERR_ITEM_04
            return;
        }
        persist = m_unitDB->DeleteUnitItem( m_charUID, target->itemUid );
        info = InvSlotEmpty( target->slotCategory, target->slotId );
    }
    if( !persist )
    {
        fprintf( stderr, "[sess %llu] DELETE_ITEM persist failed\n",
                 (unsigned long long)m_id );
        reply( 1, KInventoryItemInfo{} );
        return;
    }
    reply( 0, info );
    fprintf( stderr, "[sess %llu] DELETE_ITEM ok uid=%lld item=%d qty=%d\n",
             (unsigned long long)m_id, (long long)req.m_iItemUID,
             target->itemId, req.m_iQuantity );
}

// GSUserInventory.cpp:1476 EGS_REPAIR_ITEM_REQ -> GetZeroOfEndurance-
// byEquippedItem (Inventory.cpp:8495, only feeds the room NOT) +
// RepairItem (Inventory.cpp:8347): every uid must be a PT_ENDURANCE
// row, cost = sum (int)(m_RepairED * (templet endurance - current)) *
// (1 - discount), ED checked before any mutation, endurance restored to
// the templet max. The trailing m_iItemUID field is ignored by the
// original handler too. After a successful repair in a PVP/dungeon
// room the original also pushes ERM_SET_UNIT_INFO_NOT to the CN room
// (room relay unmodelled, D-note) and re-sends the repaired rows to
// THIS client as EGS_REPAIR_ITEM_NOT (== KEGS_CHANGE_EQUIPPED_ITEM_
// IN_ROOM_NOT) for the equipped-zero set.
void Session::HandleRepairItem( KEvent& ev )
{
    if( !CheckState( "REPAIR_ITEM", { GS_S_ROOM, GS_S_FIELD_MAP } ) )
        return;

    KSerializer ks;
    ks.BeginReading( &ev.m_kbuff );
    KEGS_REPAIR_ITEM_REQ req{};
    if( !ks.Get( req ) )
    {
        ks.EndReading();
        fprintf( stderr, "[sess %llu] REPAIR_ITEM parse failed\n",
                 (unsigned long long)m_id );
        return;
    }
    ks.EndReading();

    auto reply = [&]( int ok, int ed, int ap,
                      const std::vector<KInventoryItemInfo>& vec ) {
        KEGS_REPAIR_ITEM_ACK ack{};
        ack.m_iOK = ok;
        ack.m_iED = ed;
        ack.m_iAPoint = ap;
        ack.m_vecInventorySlotInfo = vec;
        KEvent o;
        o.SetData( PI_GS_USER, nullptr, EGS_REPAIR_ITEM_ACK, ack );
        SendEvent( o );
    };

    // :1489 inventory-lock gate (unmodelled, D12-5) -> passes.

    std::vector<UnitDB::ItemRow> rows;
    if( m_unitDB == nullptr || !m_unitDB->GetUnitItems( m_charUID, rows ) )
    {
        reply( 1, 0, 0, {} );
        return;
    }
    auto findRow = [&]( int64_t uid ) -> UnitDB::ItemRow* {
        for( UnitDB::ItemRow& r : rows )
            if( r.itemUid == uid )
                return &r;
        return nullptr;
    };

    // GetZeroOfEndurancebyEquippedItem: equipped rows at endurance 0
    // (feeds the NOT only -- not a failure gate).
    std::vector<int64_t> zeroEquipped;
    for( int64_t uid : req.m_vecItemUID )
    {
        UnitDB::ItemRow* r = findRow( uid );
        if( r != nullptr && r->slotCategory == Phase9::ST_E_EQUIP &&
            r->endurance <= 0 )
            zeroEquipped.push_back( uid );
    }

    // RepairItem pass (Inventory.cpp:8347-8470).
    UnitDB::UnitRow urow{};
    if( !m_unitDB->GetUnit( m_charUID, m_loggedInUid, urow ) )
    {
        reply( 1, 0, 0, {} );
        return;
    }
    int totalED = 0;
    for( int64_t uid : req.m_vecItemUID )
    {
        UnitDB::ItemRow* r = findRow( uid );
        if( r == nullptr )
        {
            reply( 100, (int)urow.ed, 0, {} );  // ERR_ITEM_07
            return;
        }
        const Phase9::ItemTemplet* t = Phase9::FindItem( r->itemId );
        if( t == nullptr || t->periodType != 1 /* PT_ENDURANCE */ )
        {
            reply( 100, (int)urow.ed, 0, {} );  // ERR_ITEM_07
            return;
        }
        const int restore = t->endurance - r->endurance;   // >= 0 (clamped)
        totalED += (int)( t->repairED * (restore > 0 ? restore : 0) );
    }
    totalED = (int)( totalED * ( 1.0 - RepairDiscountP13( rows, m_charLevel ) ) );
    if( totalED < 0 )
        totalED = 0;
    if( urow.ed < totalED )
    {
        reply( 100, (int)urow.ed, 0, {} );      // ERR_ITEM_07 (ED check)
        return;
    }

    // Restore every row (IncreaseEndurance loop, Inventory.cpp:8450).
    std::vector<KInventoryItemInfo> updated;
    bool persist = true;
    for( int64_t uid : req.m_vecItemUID )
    {
        UnitDB::ItemRow* r = findRow( uid );
        const Phase9::ItemTemplet* t = Phase9::FindItem( r->itemId );
        const int restore = t->endurance - r->endurance;
        if( restore > 0 )
        {
            r->endurance = t->endurance;
            persist = m_unitDB->SetItemEndurance( m_charUID, r->itemUid,
                                                  r->endurance ) && persist;
            // original IncreaseEndurance loop (Inventory.cpp:8454-8457)
            // `if( iEndurance <= 0 ) continue;` -- only the rows that
            // actually gained endurance land in vecUpdated.
            updated.push_back( InvSlotFromRow( *r ) );
        }
    }
    const int64_t newED = urow.ed - totalED;    // m_iED -= iED (monitor OFF)
    persist = m_unitDB->SetUnitED( m_charUID, m_loggedInUid, newED ) &&
              persist;
    if( !persist )
    {
        fprintf( stderr, "[sess %llu] REPAIR_ITEM persist failed\n",
                 (unsigned long long)m_id );
        reply( 1, (int)urow.ed, 0, {} );
        return;
    }

    reply( 0, (int)newED, 0 /* iVP always 0 -> APoint untouched */, updated );

    // :1565 room NOT: only PVP / dungeon rooms, and only for the rows
    // that were equipped-and-broken (bIsNot && vecZeroItemUID).
    Room* room = GetRoom();
    if( room != nullptr && !zeroEquipped.empty() &&
        ( room->Info().m_RoomType == 0 /* RT_PVP */ ||
          room->Info().m_RoomType == 1 /* RT_DUNGEON */ ) )
    {
        KEGS_CHANGE_EQUIPPED_ITEM_IN_ROOM_NOT kNot{};
        kNot.m_cChangeEquippedPacketType = 0;  // CEPT_NONE (ctor default)
        kNot.m_UnitUID = m_charUID;
        for( int64_t uid : zeroEquipped )
            for( const KInventoryItemInfo& info : updated )
                if( info.m_iItemUID == uid )
                {
                    kNot.m_vecInventorySlotInfo.push_back( info );
                    break;
                }
        // m_kGameStat / m_iEquippedTitleID: GetRoomUserInfo fill is
        // unmodelled for this NOT (zeroed, D-note).
        KEvent o;
        o.SetData( PI_GS_USER, nullptr, EGS_REPAIR_ITEM_NOT, kNot );
        SendEvent( o );
    }
    fprintf( stderr, "[sess %llu] REPAIR_ITEM ok n=%zu cost=%d ed=%lld->%lld\n",
             (unsigned long long)m_id, req.m_vecItemUID.size(), totalED,
             (long long)urow.ed, (long long)newED );
}

// GSUserInventory.cpp:3115 EGS_ENCHANT_ITEM_REQ -> KInventory::
// EnchantItem (Inventory.cpp:12289) + handler ED fee / ACK. Order:
// trade gate -> cheat reject (m_bDebug needs UAL_GM, always rejected
// here, D-note) -> lock (unmodelled) -> row via GetEnchantLevel (a
// missing row fails here with ERR_ENCHANT_ITEM_03, before EnchantItem's
// own ERR_ENCHANT_ITEM_00 check) -> core gates -> ED fee -> stone ->
// roll -> aux consumes (support converts down/init to no-change, guard
// converts break to no-change) -> level apply -> stone consume -> ACK.
// Persistence: the original skips the DBE round-trip when the result is
// NO_CHANGE (the qty changes stay buffered for the next flush); we
// always persist the same final state immediately (D-note).
// Phase 13 (D13-7, Phase 20): sealed check shared by the ENCHANT gate
// below and the Phase 14 SEAL/UNSEAL handlers -- >=100 = sealed (moved
// here from the Phase 14 block so HandleEnchantItem can see it).
inline bool IsSealed14( int sealData ) { return sealData >= 100; }

void Session::HandleEnchantItem( KEvent& ev )
{
    if( !CheckState( "ENCHANT_ITEM", { GS_S_FIELD_MAP, GS_S_ROOM } ) )
        return;

    KSerializer ks;
    ks.BeginReading( &ev.m_kbuff );
    KEGS_ENCHANT_ITEM_REQ req{};
    if( !ks.Get( req ) )
    {
        ks.EndReading();
        fprintf( stderr, "[sess %llu] ENCHANT_ITEM parse failed\n",
                 (unsigned long long)m_id );
        return;
    }
    ks.EndReading();

    auto reply = [&]( int ok, int ed, int result, int64_t uid, int itemId,
                      const std::vector<KInventoryItemInfo>& vec ) {
        KEGS_ENCHANT_ITEM_ACK ack{};
        ack.m_iOK = ok;
        ack.m_iED = ed;
        ack.m_iEnchantResult = result;
        ack.m_iEnchantedItemUID = uid;
        ack.m_iEnchantedItemID = itemId;
        ack.m_vecInventorySlotInfo = vec;
        KEvent o;
        o.SetData( PI_GS_USER, nullptr, EGS_ENCHANT_ITEM_ACK, ack );
        SendEvent( o );
    };

    UnitDB::UnitRow urow{};
    auto replyErr = [&]( int code ) {
        int ed = 0;
        if( m_unitDB != nullptr &&
            m_unitDB->GetUnit( m_charUID, m_loggedInUid, urow ) )
            ed = (int)urow.ed;
        reply( code, ed, 0, req.m_iItemUID, 0, {} );
    };

    // :3121 trade / personal-shop gate -> ERR_ITEM_14.
    if( m_tradeUID != 0 )
    {
        replyErr( 652 );
        return;
    }
    // :3134 m_bDebug needs UAL_GM; no auth levels are modelled, so the
    // cheat path is always rejected (D-note) -> ERR_VERIFY_12.
    if( req.m_bDebug )
    {
        replyErr( 16 );
        return;
    }
    // :3166 inventory-lock gate (unmodelled, D12-5) -> passes.

    // :3177 GetEnchantLevel pre-check: missing row -> ERR_ENCHANT_ITEM_03.
    std::vector<UnitDB::ItemRow> rows;
    if( m_unitDB == nullptr || !m_unitDB->GetUnitItems( m_charUID, rows ) )
    {
        replyErr( 1 );
        return;
    }
    UnitDB::ItemRow* target = nullptr;
    for( UnitDB::ItemRow& r : rows )
        if( r.itemUid == req.m_iItemUID )
            target = &r;
    if( target == nullptr )
    {
        replyErr( 369 );                    // ERR_ENCHANT_ITEM_03
        return;
    }
    if( !m_unitDB->GetUnit( m_charUID, m_loggedInUid, urow ) )
    {
        replyErr( 1 );
        return;
    }
    auto findRow = [&]( int64_t uid ) -> UnitDB::ItemRow* {
        for( UnitDB::ItemRow& r : rows )
            if( r.itemUid == uid )
                return &r;
        return nullptr;
    };
    // Aux consume helper: first user-inventory row of itemId (Contaning-
    // ThisItem semantics), returns nullptr when absent.
    auto consumeAux = [&]( int itemId ) -> UnitDB::ItemRow* {
        UnitDB::ItemRow* s = FindConsumableP13( rows, itemId );
        return s;
    };

    int level = target->enchant;
    const Phase9::ItemTemplet* t = Phase9::FindItem( target->itemId );
    // EnchantItem core gates, original order (Inventory.cpp:12301:
    // lookup -> BANK -> seal -> [pc-bang] -> templet -> canEnchant -> ...).
    if( target->slotCategory == Phase9::ST_BANK )
    {
        replyErr( 570 );                    // ERR_BANK_02
        return;
    }
    // :12341 sealed target -> ERR_ENCHANT_ITEM_14 (NetError_def.h:601,
    // ordinal 596). Seal state is real since Phase 14 (seal_data >= 100).
    if( IsSealed14( target->sealData ) )
    {
        replyErr( 596 );
        return;
    }
    // :12361 pc-bang premium gate -> ERR_PC_BANG_00 (690): fires only for
    // items granted by the pc-bang benefit (NotDBUpdateItem -- never DB
    // persisted). That grant system is an unmodelled island (D14-2), and
    // Item.lua ships zero m_bIsPcBang templets, so no such row can exist
    // here -- the gate is vacuous = original with no pc-bang items online.
    if( t == nullptr )
    {
        replyErr( 367 );                    // ERR_ENCHANT_ITEM_01
        return;
    }
    if( !t->canEnchant )
    {
        replyErr( 369 );                    // ERR_ENCHANT_ITEM_03
        return;
    }
    if( level < 0 )
    {
        replyErr( 378 );                    // ERR_ENCHANT_ITEM_12 (broken)
        return;
    }
    // SERV_ENCHANT_LIMIT OFF -> no hard level cap; IsEnchantEvent is
    // false (GameSysValTable event window commented out) -> normal
    // support limit.
    if( req.m_bIsSupportMaterial && level >= Phase13::kSupportLimit )
    {
        replyErr( 377 );                    // ERR_ENCHANT_ITEM_11
        return;
    }
    if( level < 0 || level >= 20 /* MAX_ENCHANT_LEVEL */ )
    {
        replyErr( 370 );                    // ERR_ENCHANT_ITEM_04
        return;
    }
    // ED fee (Inventory.cpp:12443): weapon 5% of price, defence 1%.
    int cost = 0;
    if( t->itemType == Phase12::IT_WEAPON )
        cost = (int)( t->price * 0.1 * 0.5 );
    else if( t->itemType == Phase12::IT_DEFENCE )
        cost = (int)( t->price * 0.1 * 0.1 );
    else
    {
        replyErr( 368 );                    // ERR_ENCHANT_ITEM_02
        return;
    }
    if( urow.ed < cost )
    {
        replyErr( 373 );                    // ERR_ENCHANT_ITEM_07
        return;
    }

    // Stone resolution (Inventory.cpp:12586-12770).
    int stoneId = 0;
    if( req.m_bIsNewEnchant )
    {
        // Event stone list (AddEventEnchantStoneInfo) is empty in the TW
        // table -> always the level-range stone; id <= 0 -> ERR_06.
        stoneId = Phase13::StoneForLevel( t->useLevel, t->itemType );
        if( stoneId <= 0 )
        {
            replyErr( 372 );                // ERR_ENCHANT_ITEM_06
            return;
        }
    }
    else
    {
        if( t->itemType == Phase12::IT_WEAPON )
            stoneId = req.m_bIsRareEnchantStone
                ? Phase13::kOldRareWeaponStone
                : Phase13::kOldWeaponStone;
        else if( t->itemType == Phase12::IT_DEFENCE )
            stoneId = req.m_bIsRareEnchantStone
                ? Phase13::kOldRareArmorStone
                : Phase13::kOldArmorStone;
        else
        {
            replyErr( 368 );                // ERR_ENCHANT_ITEM_02
            return;
        }
    }
    UnitDB::ItemRow* stone = FindConsumableP13( rows, stoneId );
    if( stone == nullptr )
    {
        replyErr( 371 );                    // ERR_ENCHANT_ITEM_05
        return;
    }
    if( target->slotCategory == Phase9::ST_E_EQUIP )
    {
        replyErr( 374 );                    // ERR_ENCHANT_ITEM_08
        return;
    }

    // Roll (XSLEnchantItemManager::GetEnchantResult, level + 1).
    const int resultRaw = EnchantRollP13( level + 1,
                                          req.m_bIsRareEnchantStone,
                                          req.m_bIsEnchantPlus );
    if( resultRaw == -2 )
    {
        replyErr( 372 );                    // ERR_ENCHANT_ITEM_06
        return;
    }
    int result = resultRaw;                 // 387..391 == RESULT_00..04

    // Aux materials (Inventory.cpp:13006-13210), each consumed first.
    std::vector<KInventoryItemInfo> vecUpdated;
    std::vector<UnitDB::ItemRow*> consumed;
    if( req.m_bIsSupportMaterial )
    {
        // MULTI event stones first (empty in TW), then the normal table.
        int supportId = 0;
        int ids[16];
        const int n = Phase13::CollectLv( Phase13::kSupportEvent,
                                          (int)( sizeof( Phase13::kSupportEvent )
                                                 / sizeof( Phase13::kSupportEvent[0] ) ),
                                          t->useLevel, ids, 16 );
        for( int i = 0; i < n && supportId == 0; ++i )
            if( consumeAux( ids[i] ) != nullptr )
                supportId = ids[i];
        if( supportId == 0 )
            supportId = Phase13::SupportForLevel( t->useLevel );
        if( supportId <= 0 )
        {
            replyErr( 376 );                // ERR_ENCHANT_ITEM_10
            return;
        }
        UnitDB::ItemRow* s = consumeAux( supportId );
        if( s == nullptr )
        {
            replyErr( 375 );                // ERR_ENCHANT_ITEM_09
            return;
        }
        --s->quantity;
        consumed.push_back( s );   // persist partial decrements too
        vecUpdated.push_back( s->quantity > 0
            ? InvSlotFromRow( *s )
            : InvSlotEmpty( s->slotCategory, s->slotId ) );
        // support material converts down/init results to no-change.
        if( result == 389 || result == 390 )   // DOWN1 / DOWN_TO_0
            result = 388;
    }
    if( req.m_bIsEnchantPlus )
    {
        const int plusId = Phase13::FirstInLvRange(
            Phase13::kEnchantPlus,
            (int)( sizeof( Phase13::kEnchantPlus )
                   / sizeof( Phase13::kEnchantPlus[0] ) ),
            t->useLevel );
        if( plusId <= 0 )
        {
            replyErr( 376 );
            return;
        }
        UnitDB::ItemRow* s = consumeAux( plusId );
        if( s == nullptr )
        {
            replyErr( 375 );
            return;
        }
        --s->quantity;
        consumed.push_back( s );   // persist partial decrements too
        vecUpdated.push_back( s->quantity > 0
            ? InvSlotFromRow( *s )
            : InvSlotEmpty( s->slotCategory, s->slotId ) );
    }
    if( req.m_bIsDestroyGuard )
    {
        const int guardId = Phase13::FirstInLvRange(
            Phase13::kDestroyGuard,
            (int)( sizeof( Phase13::kDestroyGuard )
                   / sizeof( Phase13::kDestroyGuard[0] ) ),
            t->useLevel );
        if( guardId <= 0 )
        {
            replyErr( 376 );
            return;
        }
        UnitDB::ItemRow* s = consumeAux( guardId );
        if( s == nullptr )
        {
            replyErr( 375 );
            return;
        }
        --s->quantity;
        consumed.push_back( s );   // persist partial decrements too
        vecUpdated.push_back( s->quantity > 0
            ? InvSlotFromRow( *s )
            : InvSlotEmpty( s->slotCategory, s->slotId ) );
        if( result == 391 )                  // BREAK -> no-change
            result = 388;
    }

    // Apply the result (Inventory.cpp:13224-13281). DecreaseEnchant-
    // Level clamps at -(MAX) via min(MAX + current, requested), so the
    // break case (2x level) lands at -level = a broken item.
    switch( result )
    {
    case 387:                                // success: +1
        target->enchant = level + 1;
        break;
    case 388:                                // no change
        break;
    case 389:                                // down 1
        target->enchant = level - 1;
        break;
    case 390:                                // init to 0
        target->enchant = 0;
        break;
    case 391:                                // break: -2 * level
        target->enchant = level - 2 * level;
        break;
    default:
        replyErr( 1 );
        return;
    }

    // Stone consume (always, Inventory.cpp:13295).
    --stone->quantity;
    consumed.push_back( stone );   // persist partial decrements too
    vecUpdated.push_back( stone->quantity > 0
        ? InvSlotFromRow( *stone )
        : InvSlotEmpty( stone->slotCategory, stone->slotId ) );

    // Persist everything (original DBE_ENCHANT_ITEM_REQ + qty flush).
    bool persist = m_unitDB->SetItemEnchant( m_charUID, target->itemUid,
                                             target->enchant );
    for( UnitDB::ItemRow* s : consumed )
    {
        if( s->quantity <= 0 )
            persist = m_unitDB->DeleteUnitItem( m_charUID, s->itemUid ) &&
                      persist;
        else
            persist = m_unitDB->SetItemQuantity( m_charUID, s->itemUid,
                                                 s->quantity ) && persist;
    }
    const int64_t newED = urow.ed - cost;    // m_iED -= iED (monitor OFF)
    persist = m_unitDB->SetUnitED( m_charUID, m_loggedInUid, newED ) &&
              persist;
    if( !persist )
    {
        fprintf( stderr, "[sess %llu] ENCHANT_ITEM persist failed\n",
                 (unsigned long long)m_id );
        replyErr( 1 );
        return;
    }

    // ACK vec order (EnchantItem): aux rows, target row, stone row.
    // vecUpdated currently holds [aux..., stone] (the target was never
    // pushed) -> splice the target's new slot in before the stone.
    std::vector<KInventoryItemInfo> ackVec;
    const size_t nAux = vecUpdated.size() - 1;
    for( size_t i = 0; i < nAux; ++i )
        ackVec.push_back( vecUpdated[i] );
    ackVec.push_back( InvSlotFromRow( *target ) );
    ackVec.push_back( vecUpdated.back() );   // stone

    reply( 0, (int)newED, result, req.m_iItemUID, target->itemId, ackVec );
    fprintf( stderr,
             "[sess %llu] ENCHANT_ITEM ok uid=%lld item=%d lv=%d->%d"
             " res=%d cost=%d ed=%lld->%lld stone=%d\n",
             (unsigned long long)m_id, (long long)req.m_iItemUID,
             target->itemId, level, target->enchant, result, cost,
             (long long)urow.ed, (long long)newED, stoneId );
}

// ---------------------------------------------------------------------------
// Phase 14 -- item lifecycle II (GSUserInventory.cpp): SEAL/UNSEAL,
// IDENTIFY, ITEM_EVALUATE (D12-2), RESTORE_ITEM (D13-9), RESTORE_ITEM_
// EVALUATE, SOCKET_EXPAND (D12-3), USE_QUICK_SLOT, USE_ITEM_IN_INVENTORY.
// NetError codes = Common/Neterror/NetError_def_TW.h enum ordinals
// (anchors: ERR_ENCHANT_ITEM_00=366 / ERR_ENCHANT_RESULT_00=387 /
// ERR_ITEM_14=652 -- every code below re-verified against the table).
// Inventory-lock / pc-bang / henir / battlefield-summon gates have no
// model (D12-5 + D-notes) and pass; DBE_* round-trips collapse to a
// synchronous persist + ACK (P13 pattern). Post-use islands (guild /
// express / warp / slot-add / title / skill-unseal / item buffs) are
// D-notes: only the default OnUse path is modelled.
namespace {

// Find a unit row by item uid.
UnitDB::ItemRow* FindRow14( std::vector<UnitDB::ItemRow>& rows, int64_t uid )
{
    for( UnitDB::ItemRow& r : rows )
        if( r.itemUid == uid )
            return &r;
    return nullptr;
}


// GetSealCount / IsSealed (CommonPacket.h:564): >=100 = sealed, count
// in the ones place (REMOVE_SEAL_COUNT_DECREASE ON: Seal() adds 100
// when maxSeal==255 else 101; Unseal() subtracts 100 -- u_char wrap
// kept as in the original).
inline int SealCount14( int sealData )
{
    return sealData >= 100 ? sealData - 100 : sealData;
}

// CXSLInventory::IsUserInventoryCategory (XSLInventory.cpp:28).
inline bool UserCat14( int cat )
{
    return cat >= Phase9::ST_EQUIP && cat <= Phase9::ST_AVARTA;
}

// First user-inventory row of an item id (GetInventoryItemInfo-
// ContainingThisItem(bOnlyInventory=true) for scroll/require lookups).
UnitDB::ItemRow* FindByItemId14( std::vector<UnitDB::ItemRow>& rows,
                                 int itemId )
{
    for( UnitDB::ItemRow& r : rows )
        if( r.itemId == itemId && UserCat14( r.slotCategory ) )
            return &r;
    return nullptr;
}

// KInventoryItem::IsBroken (InventoryItem.cpp:500): missing templet ->
// true; !canEnchant -> false; else enchant < 0.
inline bool Broken14( const Phase9::ItemTemplet* t, int enchant )
{
    if( t == nullptr )
        return true;
    if( !t->canEnchant )
        return false;
    return enchant < 0;
}

// CXSLItem::IsGoldTicket (XSLItem.cpp:1366): SealItem type-gate set.
inline bool GoldTicket14( int id )
{
    return id >= 75000700 && id <= 75000705;
}

// GetRestoreItemID (XSLEnchantItemManager.cpp:614): exact (type, lv)
// hit over the ordered map -- first containing range wins.
int RestoreScroll14( int lv, int itype )
{
    for( const Phase13::LvTypeItem& r : Phase13::kRestore )
        if( r.itype == itype && r.lo <= lv && lv <= r.hi )
            return r.id;
    return 0;
}

// IsEnoughSpaceExist (Inventory.cpp:12664) approximation for the
// identify space gates: PT_QUANTITY stacks of the same item absorb
// first, then free slots in the templet's suitable category against
// the BaseSlotSize budget (Phase 16 -- the Phase 9 "slot caps
// deferred" note is stale, the cap is enforced below).
bool HaveSpace14( int itemId, int qty,
                  const std::vector<UnitDB::ItemRow>& rows )
{
    const Phase9::ItemTemplet* t = Phase9::FindItem( itemId );
    if( t == nullptr )
        return false;
    int cat = Phase9::SuitableCategory( *t );
    if( t->pcBang )
        cat = Phase9::ST_PC_BANG;
    else if( t->fashion )
        cat = Phase9::ST_AVARTA;
    if( cat <= 0 )
        return false;
    int free = Phase9::BaseSlotSize( cat );
    if( t->periodType == 2 /* PT_QUANTITY */ )
    {
        for( const UnitDB::ItemRow& r : rows )
        {
            if( r.slotCategory != cat )
                continue;
            if( r.itemId == itemId && r.quantity < t->quantity )
            {
                const int room = t->quantity - r.quantity;
                if( room >= qty )
                    return true;
                qty -= room;
            }
            --free;
        }
        return qty <= free * t->quantity;
    }
    for( const UnitDB::ItemRow& r : rows )
        if( r.slotCategory == cat )
            --free;
    return qty <= free;
}

} // namespace

// EGS_SEAL_ITEM_REQ / EGS_UNSEAL_ITEM_REQ (GSUserInventory.cpp:7103/
// 7198 -> KInventory::SealItem/UnsealItem, Inventory.cpp:16612/17060).
void Session::HandleSealItem( KEvent& ev )
{
    if( !CheckState( "SEAL_ITEM", { GS_S_FIELD_MAP, GS_S_ROOM } ) )
        return;

    KSerializer ks;
    ks.BeginReading( &ev.m_kbuff );
    KEGS_SEAL_ITEM_REQ req{};
    if( !ks.Get( req ) )
    {
        ks.EndReading();
        fprintf( stderr, "[sess %llu] SEAL_ITEM parse failed\n",
                 (unsigned long long)m_id );
        return;
    }
    ks.EndReading();

    auto reply = [&]( int ok, const std::vector<KInventoryItemInfo>& vec ) {
        KEGS_SEAL_ITEM_ACK ack{};
        ack.m_iOK = ok;
        ack.m_vecInventorySlotInfo = vec;
        KEvent o;
        o.SetData( PI_GS_USER, nullptr, EGS_SEAL_ITEM_ACK, ack );
        SendEvent( o );
    };

    if( m_tradeUID != 0 )                    // GSUserInventory.cpp:7111
    {
        reply( 652, {} );                    // ERR_ITEM_14
        return;
    }

    std::vector<UnitDB::ItemRow> rows;
    if( m_unitDB == nullptr || !m_unitDB->GetUnitItems( m_charUID, rows ) )
    {
        reply( 1, {} );
        return;
    }
    UnitDB::ItemRow* dest = FindRow14( rows, req.m_iDestItemUID );
    if( dest == nullptr )
    {
        reply( 579, {} );                    // ERR_SEAL_ITEM_00
        return;
    }
    if( dest->slotCategory == Phase9::ST_BANK )
    {
        reply( 570, {} );                    // ERR_BANK_02
        return;
    }
    // pc-bang premium gate (ERR_PC_BANG_00=690): no model, D12-5 pass.
    const Phase9::ItemTemplet* t = Phase9::FindItem( dest->itemId );
    if( t == nullptr )
    {
        reply( 580, {} );                    // ERR_SEAL_ITEM_01
        return;
    }
    // SealItem:02 -- weapon / defence / accessory / gold ticket /
    // fashion (Inventory.cpp:16663, GOLD_TICKET_SEAL_COUNT ON).
    if( t->itemType != 1 /* IT_WEAPON */ && t->itemType != 2 &&
        t->itemType != 3 /* IT_ACCESSORY */ &&
        !GoldTicket14( dest->itemId ) && !t->fashion )
    {
        reply( 581, {} );                    // ERR_SEAL_ITEM_02
        return;
    }
    if( dest->slotCategory == Phase9::ST_E_EQUIP )
    {
        reply( 582, {} );                    // ERR_SEAL_ITEM_03
        return;
    }
    if( IsSealed14( dest->sealData ) )
    {
        reply( 583, {} );                    // ERR_SEAL_ITEM_04
        return;
    }
    if( t->periodType == 1 /* PT_ENDURANCE */ && dest->endurance < 10000 )
    {
        reply( 584, {} );                    // ERR_SEAL_ITEM_05
        return;
    }
    // :585 (ERR_SEAL_ITEM_06) -- remaining period > 0: flat rows carry
    // no period left, so the gate never fires (D-note).
    if( Broken14( t, dest->enchant ) )
    {
        reply( 586, {} );                    // ERR_SEAL_ITEM_07
        return;
    }
    if( !t->vested )
    {
        reply( 587, {} );                    // ERR_SEAL_ITEM_08
        return;
    }
    if( SealCount14( dest->sealData ) >= t->maxSealCount &&
        t->maxSealCount != 255 /* SEAL_COUNT_MAX (flag ON) */ )
    {
        reply( 588, {} );                    // ERR_SEAL_ITEM_09
        return;
    }

    // Grade -> scroll (CI_SEAL_ITEM_* + COBO/RURIEL/ARIEL event twins;
    // XSLItem.h:261 -- TW: COBO normal=160372 elite=160373 unique=160794
    // (EVENT_SEAL_ITEM_UNIQUE ON), RURIEL=83000290+grade, ARIEL=
    // 82214370+grade; the COBO rare twin is JP-only).
    int scrollId = 0;
    switch( t->itemGrade )
    {
    case 4: scrollId = 214370; break;        // IG_NORMAL
    case 3: scrollId = 214380; break;        // IG_RARE
    case 2: scrollId = 214390; break;        // IG_ELITE
    case 1: scrollId = 214400; break;        // IG_UNIQUE
    default: scrollId = 0; break;            // IG_NONE / IG_LOW
    }
    UnitDB::ItemRow* scroll = FindRow14( rows, req.m_iSealItemUID );
    if( scroll == nullptr )
    {
        reply( 579, {} );                    // ERR_SEAL_ITEM_00
        return;
    }
    if( scroll->slotCategory == Phase9::ST_BANK )
    {
        reply( 570, {} );                    // ERR_BANK_02
        return;
    }
    if( scroll->itemId != scrollId )
    {
        int ev1 = 0, ev2 = 0, ev3 = 0;
        switch( t->itemGrade )
        {
        case 1: ev1 = 160794; ev2 = 83000293; ev3 = 82214400; break;
        case 2: ev1 = 160373; ev2 = 83000292; ev3 = 82214390; break;
        case 3: ev2 = 83000291; ev3 = 82214380; break;   // no TW COBO rare
        case 4: ev1 = 160372; ev2 = 83000290; ev3 = 82214370; break;
        default: break;
        }
        if( !( ev1 != 0 && scroll->itemId == ev1 ) &&
            !( ev2 != 0 && scroll->itemId == ev2 ) &&
            !( ev3 != 0 && scroll->itemId == ev3 ) )
        {
            reply( 589, {} );                // ERR_SEAL_ITEM_10
            return;
        }
    }
    if( scroll->quantity < 1 )
    {
        reply( 591, {} );                    // ERR_SEAL_ITEM_12
        return;
    }

    // Seal() (InventoryItem.cpp:518): count in the ones place, sealed
    // flag at +100 (u_char arithmetic wraps as in the original).
    const int add = t->maxSealCount == 255 ? 100 : 101;
    dest->sealData = (unsigned char)( dest->sealData + add );
    --scroll->quantity;

    bool persist = m_unitDB->SetItemSealData( m_charUID, dest->itemUid,
                                               dest->sealData );
    if( scroll->quantity <= 0 )
        persist = m_unitDB->DeleteUnitItem( m_charUID, scroll->itemUid ) &&
                  persist;
    else
        persist = m_unitDB->SetItemQuantity( m_charUID, scroll->itemUid,
                                             scroll->quantity ) && persist;
    if( !persist )
    {
        fprintf( stderr, "[sess %llu] SEAL_ITEM persist failed\n",
                 (unsigned long long)m_id );
        reply( 1, {} );
        return;
    }

    // ACK vec (SealItem): scroll row first, then the sealed dest.
    std::vector<KInventoryItemInfo> vec;
    vec.push_back( scroll->quantity > 0
        ? InvSlotFromRow( *scroll )
        : InvSlotEmpty( scroll->slotCategory, scroll->slotId ) );
    vec.push_back( InvSlotFromRow( *dest ) );
    reply( 0, vec );
    fprintf( stderr, "[sess %llu] SEAL_ITEM ok dest=%lld id=%d seal=%d"
             " scroll=%d qty=%d\n",
             (unsigned long long)m_id, (long long)dest->itemUid,
             dest->itemId, dest->sealData, scroll->itemId,
             scroll->quantity );
}

void Session::HandleUnsealItem( KEvent& ev )
{
    if( !CheckState( "UNSEAL_ITEM", { GS_S_FIELD_MAP, GS_S_ROOM } ) )
        return;

    KSerializer ks;
    ks.BeginReading( &ev.m_kbuff );
    KEGS_UNSEAL_ITEM_REQ req{};
    if( !ks.Get( req ) )
    {
        ks.EndReading();
        fprintf( stderr, "[sess %llu] UNSEAL_ITEM parse failed\n",
                 (unsigned long long)m_id );
        return;
    }
    ks.EndReading();

    auto reply = [&]( int ok, const std::vector<KInventoryItemInfo>& vec ) {
        KEGS_UNSEAL_ITEM_ACK ack{};
        ack.m_iOK = ok;
        ack.m_vecInventorySlotInfo = vec;
        KEvent o;
        o.SetData( PI_GS_USER, nullptr, EGS_UNSEAL_ITEM_ACK, ack );
        SendEvent( o );
    };

    if( m_tradeUID != 0 )                    // GSUserInventory.cpp:7206
    {
        reply( 652, {} );                    // ERR_ITEM_14
        return;
    }

    std::vector<UnitDB::ItemRow> rows;
    if( m_unitDB == nullptr || !m_unitDB->GetUnitItems( m_charUID, rows ) )
    {
        reply( 1, {} );
        return;
    }
    UnitDB::ItemRow* dest = FindRow14( rows, req.m_iDestItemUID );
    if( dest == nullptr )
    {
        reply( 579, {} );                    // ERR_SEAL_ITEM_00
        return;
    }
    if( dest->slotCategory == Phase9::ST_BANK )
    {
        reply( 570, {} );                    // ERR_BANK_02
        return;
    }
    const Phase9::ItemTemplet* t = Phase9::FindItem( dest->itemId );
    if( t == nullptr )
    {
        reply( 580, {} );                    // ERR_SEAL_ITEM_01
        return;
    }
    // Unseal type gate (Inventory.cpp:17089): weapon / defence /
    // accessory / IT_SPECIAL (SEALED_CASH_PET_ITEM ON) / fashion.
    if( t->itemType != 1 && t->itemType != 2 && t->itemType != 3 &&
        t->itemType != 7 /* IT_SPECIAL */ && !t->fashion )
    {
        reply( 581, {} );                    // ERR_SEAL_ITEM_02
        return;
    }
    if( dest->slotCategory == Phase9::ST_E_EQUIP )
    {
        reply( 592, {} );                    // ERR_SEAL_ITEM_13
        return;
    }
    if( !IsSealed14( dest->sealData ) )
    {
        reply( 593, {} );                    // ERR_SEAL_ITEM_14
        return;
    }

    // Unseal() (InventoryItem.cpp:534): -100; Unseal failure would be
    // ERR_SEAL_ITEM_15 (594) but the gates above make it unreachable.
    dest->sealData = (unsigned char)( dest->sealData - 100 );
    if( !m_unitDB->SetItemSealData( m_charUID, dest->itemUid,
                                    dest->sealData ) )
    {
        fprintf( stderr, "[sess %llu] UNSEAL_ITEM persist failed\n",
                 (unsigned long long)m_id );
        reply( 1, {} );
        return;
    }
    reply( 0, { InvSlotFromRow( *dest ) } );
    fprintf( stderr, "[sess %llu] UNSEAL_ITEM ok dest=%lld id=%d seal=%d\n",
             (unsigned long long)m_id, (long long)dest->itemUid,
             dest->itemId, dest->sealData );
}

// EGS_IDENTIFY_ITEM_REQ (GSUserInventory.cpp:4999 ->
// KInventory::IdentifyItem, Inventory.cpp:14868).
void Session::HandleIdentifyItem( KEvent& ev )
{
    if( !CheckState( "IDENTIFY_ITEM", { GS_S_FIELD_MAP, GS_S_ROOM } ) )
        return;

    KSerializer ks;
    ks.BeginReading( &ev.m_kbuff );
    KEGS_IDENTIFY_ITEM_REQ req{};
    if( !ks.Get( req ) )
    {
        ks.EndReading();
        fprintf( stderr, "[sess %llu] IDENTIFY_ITEM parse failed\n",
                 (unsigned long long)m_id );
        return;
    }
    ks.EndReading();

    auto reply = [&]( int ok, const std::map<int,int>& inserted,
                      const std::vector<KInventoryItemInfo>& vec ) {
        KEGS_IDENTIFY_ITEM_ACK ack{};
        ack.m_iOK = ok;
        ack.m_mapInsertedItem = inserted;
        ack.m_vecKInventorySlotInfo = vec;
        KEvent o;
        o.SetData( PI_GS_USER, nullptr, EGS_IDENTIFY_ITEM_ACK, ack );
        SendEvent( o );
    };

    if( m_tradeUID != 0 )                    // GSUserInventory.cpp:4003
    {
        reply( 652, {}, {} );                // ERR_ITEM_14
        return;
    }

    std::vector<UnitDB::ItemRow> rows;
    if( m_unitDB == nullptr || !m_unitDB->GetUnitItems( m_charUID, rows ) )
    {
        reply( 1, {}, {} );
        return;
    }
    const int qty = req.m_iQuantity;
    UnitDB::ItemRow* src = FindRow14( rows, req.m_iItemUID );
    if( src == nullptr || qty <= 0 || src->quantity < qty )
    {
        reply( 468, {}, {} );                // ERR_IDENTIFY_01
        return;
    }
    const Phase14::IdentifySrc* info =
        Phase14::FindIdentify( src->itemId );
    if( info == nullptr )
    {
        reply( 467, {}, {} );                // ERR_IDENTIFY_00
        return;
    }
    // require item: aggregate across the user inventory only.
    int have = 0;
    for( const UnitDB::ItemRow& r : rows )
        if( r.itemId == info->requireItemID && UserCat14( r.slotCategory ) )
            have += r.quantity;
    if( have < qty )
    {
        reply( 468, {}, {} );                // ERR_IDENTIFY_01
        return;
    }

    // Lottery over the case slice (KLottery::AddCase merges duplicate
    // ids; Decision walks ascending id).
    Lot l;
    for( int i = 0; i < info->caseN; ++i )
    {
        const Phase14::IdentifyCase& c =
            Phase14::kIdentifyCase[info->caseOff + i];
        LotAdd( l, c.resultItemID, c.rate );
    }
    // Per-case space (IDENTIFY_02): every case id must fit qty alone.
    for( const auto& cs : l.c )
        if( !HaveSpace14( cs.first, qty, rows ) )
        {
            reply( 469, {}, {} );            // ERR_IDENTIFY_02
            return;
        }

    // Roll qty independent units (IdentifyItem step 4).
    std::map<int,int> results;
    for( int i = 0; i < qty; ++i )
    {
        const int id = LotDecide( l );
        if( id < 0 || Phase9::FindItem( id ) == nullptr )
        {
            reply( 470, {}, {} );            // ERR_IDENTIFY_03
            return;
        }
        ++results[id];
    }
    // Aggregated result space (IdentifyItem step 5).
    for( const auto& kv : results )
        if( !HaveSpace14( kv.first, kv.second, rows ) )
        {
            reply( 469, {}, {} );            // ERR_IDENTIFY_02
            return;
        }

    // ---- persist: delete source + require, insert results ----
    // Source: DecreaseQuantity by uid (PT_QUANTITY), whole-row delete
    // otherwise.
    std::vector<KInventoryItemInfo> deleted;
    auto consumeRow = [&]( UnitDB::ItemRow& r, int n ) -> bool {
        const int cat = r.slotCategory, slot = r.slotId;
        if( r.periodType == 2 /* PT_QUANTITY */ )
        {
            r.quantity -= n;
            if( r.quantity > 0 )
            {
                if( !m_unitDB->SetItemQuantity( m_charUID, r.itemUid,
                                                r.quantity ) )
                    return false;
                deleted.push_back( InvSlotFromRow( r ) );
                return true;
            }
        }
        else if( n != 1 )
            return false;                    // LIF(quantity == 1)
        if( !m_unitDB->DeleteUnitItem( m_charUID, r.itemUid ) )
            return false;
        deleted.push_back( InvSlotEmpty( cat, slot ) );
        return true;
    };
    if( !consumeRow( *src, qty ) )
    {
        reply( 470, {}, {} );                // ERR_IDENTIFY_03
        return;
    }
    // Require: smallest-stack-first across user-cat rows (DeleteAnd-
    // Insert's PT_QUANTITY ascending sort), push in ascending uid like
    // mapToDeleteTotal.
    std::vector<UnitDB::ItemRow*> reqRows;
    for( UnitDB::ItemRow& r : rows )
        if( r.itemId == info->requireItemID && UserCat14( r.slotCategory ) )
            reqRows.push_back( &r );
    std::sort( reqRows.begin(), reqRows.end(),
               []( const UnitDB::ItemRow* a, const UnitDB::ItemRow* b ) {
                   return a->quantity < b->quantity;
               } );
    int left = qty;
    std::vector<UnitDB::ItemRow*> touched;
    for( UnitDB::ItemRow* r : reqRows )
    {
        if( left <= 0 )
            break;
        const int take = r->quantity < left ? r->quantity : left;
        left -= take;
        touched.push_back( r );
        if( !consumeRow( *r, take ) )
        {
            reply( 470, {}, {} );
            return;
        }
    }
    if( left > 0 )
    {
        reply( 468, {}, {} );                // ERR_IDENTIFY_01
        return;
    }
    // deleted[] currently holds [src..., require...] in consume order;
    // the original pushes ascending uid (std::map<UidType>) -- re-sort
    // the KInventoryItemInfo entries by uid.
    std::sort( deleted.begin(), deleted.end(),
               []( const KInventoryItemInfo& a, const KInventoryItemInfo& b ) {
                   return a.m_iItemUID < b.m_iItemUID;
               } );

    // Insert results: absorb into existing stacks first, then new slots
    // (DeleteAndInsert fill-then-new). ACK order = [deleted (asc uid),
    // merged stacks, new rows] matching [vecUpdated..., inserted...].
    std::vector<KInventoryItemInfo> merged, created;
    auto insertResult = [&]( int resId, int addQty ) -> bool {
        const Phase9::ItemTemplet* rt = Phase9::FindItem( resId );
        if( rt == nullptr )
            return false;
        const int cat = rt->pcBang ? Phase9::ST_PC_BANG
                       : rt->fashion ? Phase9::ST_AVARTA
                                     : Phase9::SuitableCategory( *rt );
        if( cat <= 0 )
            return false;
        if( rt->periodType == 2 /* PT_QUANTITY */ )
        {
            for( UnitDB::ItemRow& r : rows )
            {
                if( addQty <= 0 )
                    break;
                if( r.slotCategory != cat || r.itemId != resId )
                    continue;
                if( r.quantity >= rt->quantity )
                    continue;
                const int room = rt->quantity - r.quantity;
                const int put = room < addQty ? room : addQty;
                r.quantity += put;
                addQty -= put;
                if( !m_unitDB->SetItemQuantity( m_charUID, r.itemUid,
                                                r.quantity ) )
                    return false;
                merged.push_back( InvSlotFromRow( r ) );
            }
        }
        while( addQty > 0 )
        {
            const int slot = m_unitDB->NextFreeSlot( m_charUID, cat );
            if( slot < 0 )
                return false;
            const int put = ( rt->periodType == 2 &&
                              addQty > rt->quantity )
                                ? rt->quantity : 1;
            const int64_t nu = m_unitDB->AddUnitItem(
                m_charUID, resId, cat, slot, put, rt->endurance,
                rt->periodType, rt->itemType, 0 );
            if( nu <= 0 )
                return false;
            UnitDB::ItemRow nr;
            nr.itemUid = nu;
            nr.itemId = resId;
            nr.slotCategory = cat;
            nr.slotId = slot;
            nr.quantity = put;
            nr.endurance = rt->endurance;
            nr.periodType = rt->periodType;
            nr.usageType = rt->itemType;
            rows.push_back( nr );
            created.push_back( InvSlotFromRow( rows.back() ) );
            addQty -= put;
        }
        return true;
    };
    for( const auto& kv : results )
    {
        if( !insertResult( kv.first, kv.second ) )
        {
            fprintf( stderr, "[sess %llu] IDENTIFY insert failed id=%d\n",
                     (unsigned long long)m_id, kv.first );
            reply( 470, {}, {} );            // ERR_IDENTIFY_03
            return;
        }
    }

    std::vector<KInventoryItemInfo> vec = deleted;
    vec.insert( vec.end(), merged.begin(), merged.end() );
    vec.insert( vec.end(), created.begin(), created.end() );
    reply( 0, results, vec );
    fprintf( stderr, "[sess %llu] IDENTIFY ok src=%d qty=%d ->"
             " inserted=%zu vec=%zu\n",
             (unsigned long long)m_id, src->itemId, qty,
             results.size(), vec.size() );
}

// EGS_ITEM_EVALUATE_REQ (GSUserInventory.cpp:8639 ->
// ItemEvaluateCheck/Result, Inventory.cpp:20086/20265; D12-2).
void Session::HandleItemEvaluate( KEvent& ev )
{
    if( !CheckState( "ITEM_EVALUATE", { GS_S_FIELD_MAP, GS_S_ROOM } ) )
        return;

    KSerializer ks;
    ks.BeginReading( &ev.m_kbuff );
    KEGS_ITEM_EVALUATE_REQ req{};
    if( !ks.Get( req ) )
    {
        ks.EndReading();
        fprintf( stderr, "[sess %llu] ITEM_EVALUATE parse failed\n",
                 (unsigned long long)m_id );
        return;
    }
    ks.EndReading();

    auto reply = [&]( int ok, int64_t ed,
                      const std::vector<KInventoryItemInfo>& vec ) {
        KEGS_ITEM_EVALUATE_ACK ack{};
        ack.m_iOK = ok;
        ack.m_iED = (int)ed;
        ack.m_vecInventorySlotInfo = vec;
        KEvent o;
        o.SetData( PI_GS_USER, nullptr, EGS_ITEM_EVALUATE_ACK, ack );
        SendEvent( o );
    };

    if( m_tradeUID != 0 )                    // GSUserInventory.cpp:8647
    {
        reply( 652, 0, {} );                 // ERR_ITEM_14
        return;
    }

    std::vector<UnitDB::ItemRow> rows;
    UnitDB::UnitRow urow;
    if( m_unitDB == nullptr || !m_unitDB->GetUnitItems( m_charUID, rows ) ||
        !m_unitDB->GetUnit( m_charUID, m_loggedInUid, urow ) )
    {
        reply( 1, 0, {} );
        return;
    }
    UnitDB::ItemRow* target = FindRow14( rows, req.m_iItemUID );
    if( target == nullptr )
    {
        reply( 1266, urow.ed, {} );          // ERR_EVALUATE_ITEM_00
        return;
    }
    if( target->slotCategory == Phase9::ST_BANK )
    {
        reply( 569, urow.ed, {} );           // ERR_BANK_01
        return;
    }
    const Phase9::ItemTemplet* t = Phase9::FindItem( target->itemId );
    if( Broken14( t, target->enchant ) )
    {
        reply( 1270, urow.ed, {} );          // ERR_EVALUATE_ITEM_01
        return;
    }
    // pc-bang gate (690): no model, D12-5 pass.
    if( t == nullptr )
    {
        reply( 1266, urow.ed, {} );          // ERR_EVALUATE_ITEM_00
        return;
    }
    if( t->noEquip )
    {
        reply( 1270, urow.ed, {} );          // ERR_EVALUATE_ITEM_01
        return;
    }
    // Evaluate-eligible equip positions (Inventory.cpp:20171): the 14
    // EP_* cases; everything else (titles, hair, temps, skills...) is
    // not socketable.
    switch( t->eqipPosition )
    {
    case 2: case 8: case 9: case 10: case 11:
    case 17: case 18: case 19: case 20: case 21:
    case 22: case 23: case 24: case 25:
        break;
    default:
        reply( 1270, urow.ed, {} );          // ERR_EVALUATE_ITEM_01
        return;
    }
    if( t->rsgOff < 0 || t->nRsg <= 0 )
    {
        reply( 1270, urow.ed, {} );          // ERR_EVALUATE_ITEM_01
        return;
    }
    const int cost = (int)( t->price * 0.05f );
    if( urow.ed < cost )
    {
        reply( 1267, urow.ed, {} );          // ERR_EVALUATE_ITEM_02
        return;
    }
    int assigned = 0;
    for( int s : target->randomSockets )
        if( s > 0 )
            ++assigned;
    if( assigned != 0 )
    {
        reply( 1265, urow.ed, {} );          // ERR_EVALUATE_ITEM_03
        return;
    }

    // EvaluateItemRandomSocket (XSLSocketItem.cpp:2075): one Decision
    // per RANDOM_SOCKET_GROUP_ID, CASE_BLANK -> GetFirstCase (lowest
    // option id); a missing group fails the whole roll.
    std::vector<int> rolled;
    for( int i = 0; i < t->nRsg; ++i )
    {
        const int gid = Phase9::kRsgPool[t->rsgOff + i];
        const Phase14::RsgGroup* grp = Phase14::FindRsgGroup( gid );
        if( grp == nullptr )
        {
            reply( 1268, urow.ed, {} );      // ERR_EVALUATE_ITEM_04
            return;
        }
        Lot gl;
        for( int j = 0; j < grp->caseN; ++j )
        {
            const Phase14::RsgCase& c =
                Phase14::kRsgCase[grp->caseOff + j];
            LotAdd( gl, c.optionID, c.rate );
        }
        int opt = LotDecide( gl );
        if( opt < 0 )                        // KLottery::CASE_BLANK
            opt = gl.c.empty() ? -1 : gl.c.begin()->first;
        if( opt < 0 )
        {
            reply( 1268, urow.ed, {} );      // ERR_EVALUATE_ITEM_04
            return;
        }
        rolled.push_back( opt );
    }

    // DecreaseED(cost) + SetRandomSocketOption + CheckAndUpdateItem-
    // State (random set -> IS_NORMAL).
    const int64_t newED = urow.ed - cost;
    target->randomSockets = rolled;
    target->itemState = 1;                   // IS_NORMAL
    bool persist = m_unitDB->SetUnitED( m_charUID, m_loggedInUid, newED );
    persist = m_unitDB->SetItemRandomSocket( m_charUID, target->itemUid,
                                             target->randomSockets ) &&
              persist;
    persist = m_unitDB->SetItemState( m_charUID, target->itemUid, 1 ) &&
              persist;
    if( !persist )
    {
        fprintf( stderr, "[sess %llu] ITEM_EVALUATE persist failed\n",
                 (unsigned long long)m_id );
        reply( 1, urow.ed, {} );
        return;
    }
    reply( 0, newED, { InvSlotFromRow( *target ) } );
    fprintf( stderr, "[sess %llu] ITEM_EVALUATE ok uid=%lld id=%d"
             " cost=%d ed=%lld->%lld sockets=%zu\n",
             (unsigned long long)m_id, (long long)target->itemUid,
             target->itemId, cost, (long long)urow.ed,
             (long long)newED, target->randomSockets.size() );
}

// EGS_RESTORE_ITEM_REQ (GSUserInventory.cpp:6432 ->
// KInventory::RestoreItem, Inventory.cpp:13378; D13-9).
void Session::HandleRestoreItem( KEvent& ev )
{
    if( !CheckState( "RESTORE_ITEM", { GS_S_FIELD_MAP, GS_S_ROOM } ) )
        return;

    KSerializer ks;
    ks.BeginReading( &ev.m_kbuff );
    KEGS_RESTORE_ITEM_REQ req{};
    if( !ks.Get( req ) )
    {
        ks.EndReading();
        fprintf( stderr, "[sess %llu] RESTORE_ITEM parse failed\n",
                 (unsigned long long)m_id );
        return;
    }
    ks.EndReading();

    auto reply = [&]( int ok, const std::vector<KInventoryItemInfo>& vec ) {
        KEGS_RESTORE_ITEM_ACK ack{};
        ack.m_iOK = ok;
        ack.m_vecKInventorySlotInfo = vec;
        KEvent o;
        o.SetData( PI_GS_USER, nullptr, EGS_RESTORE_ITEM_ACK, ack );
        SendEvent( o );
    };

    if( m_tradeUID != 0 )                    // GSUserInventory.cpp:6440
    {
        reply( 652, {} );                    // ERR_ITEM_14
        return;
    }

    std::vector<UnitDB::ItemRow> rows;
    if( m_unitDB == nullptr || !m_unitDB->GetUnitItems( m_charUID, rows ) )
    {
        reply( 1, {} );
        return;
    }
    UnitDB::ItemRow* target = FindRow14( rows, req.m_iItemUID );
    if( target == nullptr )
    {
        reply( 380, {} );                    // ERR_RESTORE_00 (handler
        return;                              // GetEnchantLevel pre-check)
    }
    if( target->slotCategory == Phase9::ST_BANK )
    {
        reply( 570, {} );                    // ERR_BANK_02
        return;
    }
    const Phase9::ItemTemplet* t = Phase9::FindItem( target->itemId );
    if( t == nullptr )
    {
        reply( 381, {} );                    // ERR_RESTORE_01
        return;
    }
    if( !t->canEnchant || ( t->itemType != 1 && t->itemType != 2 ) )
    {
        reply( 382, {} );                    // ERR_RESTORE_02
        return;
    }
    if( !Broken14( t, target->enchant ) )
    {
        reply( 383, {} );                    // ERR_RESTORE_03
        return;
    }
    if( target->enchant >= 0 || target->enchant < -20 /* MAX */ )
    {
        reply( 382, {} );                    // ERR_RESTORE_02
        return;
    }

    // Scroll resolution (RestoreItem steps 9-11): defence scrolls
    // first, then the COBO_RESTORE_SCROLL_EVENT + MULTI event ids, then
    // the weapon fallback -- each only when the previous id is not in
    // the user inventory.
    const int lv = t->useLevel;
    UnitDB::ItemRow* scrollRow = nullptr;
    if( t->itemType == 2 /* IT_DEFENCE */ )
    {
        const int defId = RestoreScroll14( lv, 2 );
        if( defId <= 0 )
        {
            reply( 381, {} );                // ERR_RESTORE_01
            return;
        }
        scrollRow = FindByItemId14( rows, defId );
    }
    if( scrollRow == nullptr )
    {
        int ids[16];
        const int n = Phase13::CollectLv(
            Phase13::kRestoreEvent,
            (int)( sizeof( Phase13::kRestoreEvent )
                   / sizeof( Phase13::kRestoreEvent[0] ) ),
            lv, ids, 16 );
        for( int i = 0; i < n && scrollRow == nullptr; ++i )
            if( ids[i] > 0 )
                scrollRow = FindByItemId14( rows, ids[i] );
        if( scrollRow == nullptr )
        {
            const int wpId = RestoreScroll14( lv, 0 );
            if( wpId <= 0 )
            {
                reply( 381, {} );            // ERR_RESTORE_01
                return;
            }
            scrollRow = FindByItemId14( rows, wpId );
            if( scrollRow == nullptr )
            {
                reply( 384, {} );            // ERR_RESTORE_04
                return;
            }
        }
    }
    if( target->slotCategory == Phase9::ST_E_EQUIP )
    {
        reply( 385, {} );                    // ERR_RESTORE_05
        return;
    }

    // IncreaseEnchantLevel(abs*2): iIncreased = min(MAX - current,
    // requested); a pre-break -L lands at +L again (D13-9 model).
    const int reqLevels =
        ( target->enchant < 0 ? -target->enchant : target->enchant ) * 2;
    const int room = 20 - target->enchant;
    target->enchant += reqLevels < room ? reqLevels : room;

    // Consume one scroll (DR_RESTORE), push [target, scroll].
    const int scrollCat = scrollRow->slotCategory;
    const int scrollSlot = scrollRow->slotId;
    --scrollRow->quantity;
    bool persist = m_unitDB->SetItemEnchant( m_charUID, target->itemUid,
                                             target->enchant );
    if( scrollRow->quantity <= 0 )
        persist = m_unitDB->DeleteUnitItem( m_charUID, scrollRow->itemUid ) &&
                  persist;
    else
        persist = m_unitDB->SetItemQuantity( m_charUID, scrollRow->itemUid,
                                             scrollRow->quantity ) && persist;
    if( !persist )
    {
        fprintf( stderr, "[sess %llu] RESTORE_ITEM persist failed\n",
                 (unsigned long long)m_id );
        reply( 1, {} );
        return;
    }
    std::vector<KInventoryItemInfo> vec;
    vec.push_back( InvSlotFromRow( *target ) );
    vec.push_back( scrollRow->quantity > 0
        ? InvSlotFromRow( *scrollRow )
        : InvSlotEmpty( scrollCat, scrollSlot ) );
    reply( 0, vec );
    fprintf( stderr, "[sess %llu] RESTORE_ITEM ok uid=%lld id=%d"
             " lv=%d scroll=%d qty=%d\n",
             (unsigned long long)m_id, (long long)target->itemUid,
             target->itemId, target->enchant, scrollRow->itemId,
             scrollRow->quantity );
}

// EGS_RESTORE_ITEM_EVALUATE_REQ (GSUserInventory.cpp:8770 ->
// RestoreItemEvaluateCheck/Result, Inventory.cpp:20372/20557).
void Session::HandleRestoreItemEvaluate( KEvent& ev )
{
    if( !CheckState( "RESTORE_ITEM_EVALUATE",
                     { GS_S_FIELD_MAP, GS_S_ROOM } ) )
        return;

    KSerializer ks;
    ks.BeginReading( &ev.m_kbuff );
    KEGS_RESTORE_ITEM_EVALUATE_REQ req{};
    if( !ks.Get( req ) )
    {
        ks.EndReading();
        fprintf( stderr, "[sess %llu] RESTORE_ITEM_EVALUATE parse failed\n",
                 (unsigned long long)m_id );
        return;
    }
    ks.EndReading();

    auto reply = [&]( int ok, const std::vector<KInventoryItemInfo>& vec ) {
        KEGS_RESTORE_ITEM_EVALUATE_ACK ack{};
        ack.m_iOK = ok;
        ack.m_vecInventorySlotInfo = vec;
        KEvent o;
        o.SetData( PI_GS_USER, nullptr, EGS_RESTORE_ITEM_EVALUATE_ACK, ack );
        SendEvent( o );
    };

    if( m_tradeUID != 0 )                    // GSUserInventory.cpp:8778
    {
        reply( 652, {} );                    // ERR_ITEM_14
        return;
    }

    std::vector<UnitDB::ItemRow> rows;
    if( m_unitDB == nullptr || !m_unitDB->GetUnitItems( m_charUID, rows ) )
    {
        reply( 1, {} );
        return;
    }
    UnitDB::ItemRow* support = FindRow14( rows, req.m_iSupportItemUID );
    UnitDB::ItemRow* target = FindRow14( rows, req.m_iTargetItemUID );
    if( support == nullptr || target == nullptr )
    {
        reply( 1266, {} );                   // ERR_EVALUATE_ITEM_00
        return;
    }
    if( support->slotCategory == Phase9::ST_BANK ||
        target->slotCategory == Phase9::ST_BANK )
    {
        reply( 569, {} );                    // ERR_BANK_01
        return;
    }
    const Phase9::ItemTemplet* tSup =
        Phase9::FindItem( support->itemId );
    const Phase9::ItemTemplet* tTgt =
        Phase9::FindItem( target->itemId );
    if( Broken14( tSup, support->enchant ) ||
        Broken14( tTgt, target->enchant ) )
    {
        reply( 1270, {} );                   // ERR_EVALUATE_ITEM_01
        return;
    }
    // pc-bang gate (690) on both: no model, D12-5 pass.
    int assigned = 0;
    for( int s : target->randomSockets )
        if( s > 0 )
            ++assigned;
    if( assigned <= 0 )
    {
        reply( 1270, {} );                   // ERR_EVALUATE_ITEM_01
        return;
    }
    if( tTgt == nullptr )
    {
        reply( 1266, {} );                   // ERR_EVALUATE_ITEM_00
        return;
    }
    // IsCanUseMiracleCube(support, target useLevel) -- an unknown cube
    // id also fails here (EVALUATE_ITEM_05).
    if( !Phase14::CanUseMiracleCube( support->itemId, tTgt->useLevel ) )
    {
        reply( 1264, {} );                   // ERR_EVALUATE_ITEM_05
        return;
    }
    if( support->quantity < 1 )
    {
        reply( 1269, {} );                   // ERR_EVALUATE_ITEM_06
        return;
    }

    // Consume one cube (DR_SOCKET_MAGIC_STONE), clear the target's
    // random sockets, restore IS_NOT_EVALUATED (CheckAndUpdateItem-
    // State: group present + random empty).
    const int supCat = support->slotCategory, supSlot = support->slotId;
    --support->quantity;
    target->randomSockets.clear();
    target->itemState = 2;                   // IS_NOT_EVALUATED
    bool persist = true;
    if( support->quantity <= 0 )
        persist = m_unitDB->DeleteUnitItem( m_charUID, support->itemUid );
    else
        persist = m_unitDB->SetItemQuantity( m_charUID, support->itemUid,
                                             support->quantity );
    persist = m_unitDB->SetItemRandomSocket( m_charUID, target->itemUid,
                                             {} ) && persist;
    persist = m_unitDB->SetItemState( m_charUID, target->itemUid, 2 ) &&
              persist;
    if( !persist )
    {
        fprintf( stderr, "[sess %llu] RESTORE_ITEM_EVALUATE persist failed\n",
                 (unsigned long long)m_id );
        reply( 1, {} );
        return;
    }
    std::vector<KInventoryItemInfo> vec;
    vec.push_back( support->quantity > 0
        ? InvSlotFromRow( *support )
        : InvSlotEmpty( supCat, supSlot ) );
    vec.push_back( InvSlotFromRow( *target ) );
    reply( 0, vec );
    fprintf( stderr, "[sess %llu] RESTORE_ITEM_EVALUATE ok cube=%d qty=%d"
             " target=%lld sockets cleared\n",
             (unsigned long long)m_id, support->itemId,
             support->quantity, (long long)target->itemUid );
}

// EGS_SOCKET_EXPAND_ITEM_REQ (GSUserInventory.cpp:10922; D12-3).
void Session::HandleSocketExpand( KEvent& ev )
{
    if( !CheckState( "SOCKET_EXPAND_ITEM",
                     { GS_S_FIELD_MAP, GS_S_ROOM } ) )
        return;

    KSerializer ks;
    ks.BeginReading( &ev.m_kbuff );
    KEGS_SOCKET_EXPAND_ITEM_REQ req{};
    if( !ks.Get( req ) )
    {
        ks.EndReading();
        fprintf( stderr, "[sess %llu] SOCKET_EXPAND_ITEM parse failed\n",
                 (unsigned long long)m_id );
        return;
    }
    ks.EndReading();

    auto reply = [&]( int ok,
                      const std::vector<KInventoryItemInfo>& vec ) {
        KEGS_SOCKET_EXPAND_ITEM_ACK ack{};
        ack.m_iOK = ok;
        ack.m_vecUpdatedInventorySlot = vec;
        KEvent o;
        o.SetData( PI_GS_USER, nullptr, EGS_SOCKET_EXPAND_ITEM_ACK, ack );
        SendEvent( o );
    };

    if( m_tradeUID != 0 )                    // GSUserInventory.cpp:10929
    {
        reply( 652, {} );                    // ERR_ITEM_14
        return;
    }

    std::vector<UnitDB::ItemRow> rows;
    if( m_unitDB == nullptr || !m_unitDB->GetUnitItems( m_charUID, rows ) )
    {
        reply( 1, {} );
        return;
    }
    UnitDB::ItemRow* target = FindRow14( rows, req.m_iTargetItemUID );
    if( target == nullptr )
    {
        reply( 1384, {} );                   // ERR_FIELD_BOSS_08
        return;
    }
    if( !UserCat14( target->slotCategory ) )
    {
        reply( 1379, {} );                   // ERR_FIELD_BOSS_09
        return;
    }
    const Phase9::ItemTemplet* t = Phase9::FindItem( target->itemId );
    if( Broken14( t, target->enchant ) )
    {
        reply( 1376, {} );                   // ERR_FIELD_BOSS_10
        return;
    }
    // pc-bang gate (ERR_FIELD_BOSS_11=1381): no model, D12-5 pass.
    // noEquip (1380) + non-weapon/defence (1373) + fashion (1373):
    // the original dereferences a null templet here; a templet-less
    // target falls into the type gate instead (D-note).
    if( t != nullptr && t->noEquip )
    {
        reply( 1380, {} );                   // ERR_FIELD_BOSS_12
        return;
    }
    if( t == nullptr || ( t->itemType != 1 && t->itemType != 2 ) ||
        t->fashion )
    {
        reply( 1373, {} );                   // ERR_FIELD_BOSS_13
        return;
    }
    if( target->expandedSocket >= Phase14::kMaxExpandedSocketCount )
    {
        reply( 1383, {} );                   // ERR_FIELD_BOSS_14
        return;
    }

    UnitDB::ItemRow* material =
        FindRow14( rows, req.m_iMaterialItemUID );
    if( material == nullptr )
    {
        reply( 1378, {} );                   // ERR_FIELD_BOSS_15
        return;
    }
    if( !UserCat14( material->slotCategory ) )
    {
        reply( 1375, {} );                   // ERR_FIELD_BOSS_16
        return;
    }
    // Material id gate keys off the TARGET's type.
    if( t->itemType == 1 &&
        !Phase14::IsSocketExpandMaterial( material->itemId, true ) )
    {
        reply( 1382, {} );                   // ERR_FIELD_BOSS_17
        return;
    }
    if( t->itemType == 2 &&
        !Phase14::IsSocketExpandMaterial( material->itemId, false ) )
    {
        reply( 1377, {} );                   // ERR_FIELD_BOSS_18
        return;
    }

    const int matCat = material->slotCategory;
    const int matSlot = material->slotId;
    if( material->quantity < 1 )             // DecreaseQuantity != 1
    {
        reply( 1374, {} );                   // ERR_FIELD_BOSS_19
        return;
    }
    --material->quantity;
    target->expandedSocket += 1;

    bool persist = true;
    if( material->quantity <= 0 )
        persist = m_unitDB->DeleteUnitItem( m_charUID, material->itemUid );
    else
        persist = m_unitDB->SetItemQuantity( m_charUID, material->itemUid,
                                             material->quantity );
    persist = m_unitDB->SetItemExpandedSocket( m_charUID, target->itemUid,
                                               target->expandedSocket ) &&
              persist;
    if( !persist )
    {
        fprintf( stderr, "[sess %llu] SOCKET_EXPAND persist failed\n",
                 (unsigned long long)m_id );
        reply( 1374, {} );                   // ERR_FIELD_BOSS_19
        return;
    }
    // ACK vec (DBE_SOCKET_EXPAND_ITEM_ACK): material slot after the
    // decrement, then the expanded target.
    std::vector<KInventoryItemInfo> vec;
    vec.push_back( material->quantity > 0
        ? InvSlotFromRow( *material )
        : InvSlotEmpty( matCat, matSlot ) );
    vec.push_back( InvSlotFromRow( *target ) );
    reply( 0, vec );
    fprintf( stderr, "[sess %llu] SOCKET_EXPAND ok target=%lld id=%d"
             " expanded=%d material=%d qty=%d\n",
             (unsigned long long)m_id, (long long)target->itemUid,
             target->itemId, target->expandedSocket, material->itemId,
             material->quantity );
}

// EGS_USE_QUICK_SLOT_REQ (GSUserInventory.cpp:1232 ->
// UseQuickSlotItem, Inventory.cpp:5137). VERIFY_STATE = S_ROOM only.
void Session::HandleUseQuickSlot( KEvent& ev )
{
    if( !CheckState( "USE_QUICK_SLOT", { GS_S_ROOM } ) )
        return;

    KSerializer ks;
    ks.BeginReading( &ev.m_kbuff );
    KEGS_USE_QUICK_SLOT_REQ req{};
    if( !ks.Get( req ) )
    {
        ks.EndReading();
        fprintf( stderr, "[sess %llu] USE_QUICK_SLOT parse failed\n",
                 (unsigned long long)m_id );
        return;
    }
    ks.EndReading();

    auto reply = [&]( int ok, const KInventoryItemInfo& slot, int itemId ) {
        KEGS_USE_QUICK_SLOT_ACK ack{};
        ack.m_iOK = ok;
        ack.m_InventorySlotInfo = slot;
        ack.m_ItemID = itemId;               // ClientPacket.h:2375 name
        KEvent o;
        o.SetData( PI_GS_USER, nullptr, EGS_USE_QUICK_SLOT_ACK, ack );
        SendEvent( o );
    };

    // Henir time (102) / inventory-lock / battlefield SUMMON (1311)
    // gates have no model (D-notes).
    const int slotId = (int)req.m_sSlotID;
    if( slotId < 0 ||
        slotId >= Phase9::BaseSlotSize( Phase9::ST_QUICK_SLOT ) )
    {
        reply( 101, {}, 0 );                 // ERR_ITEM_08
        return;
    }
    std::vector<UnitDB::ItemRow> rows;
    if( m_unitDB == nullptr || !m_unitDB->GetUnitItems( m_charUID, rows ) )
    {
        reply( 1, {}, 0 );
        return;
    }
    UnitDB::ItemRow* q = nullptr;
    for( UnitDB::ItemRow& r : rows )
        if( r.slotCategory == Phase9::ST_QUICK_SLOT && r.slotId == slotId )
        {
            q = &r;
            break;
        }
    const Phase9::ItemTemplet* t =
        q != nullptr ? Phase9::FindItem( q->itemId ) : nullptr;
    if( t == nullptr )
    {
        reply( 101, {}, 0 );                 // ERR_ITEM_08
        return;
    }
    // Cooldown: m_CoolTime seconds since the last use (TimerManager =
    // boost::timer, seconds granularity).
    const auto now = std::chrono::steady_clock::now();
    auto it = m_mapItemCoolTime.find( q->itemUid );
    if( it != m_mapItemCoolTime.end() &&
        std::chrono::duration_cast<std::chrono::seconds>(
            now - it->second ).count() < (long long)t->coolTime )
    {
        reply( 101, {}, 0 );                 // ERR_ITEM_08
        return;
    }
    if( q->quantity < 1 )                    // Decrease(1) != 1
    {
        reply( 101, {}, 0 );                 // ERR_ITEM_08
        return;
    }
    --q->quantity;
    const bool persist = q->quantity > 0
        ? m_unitDB->SetItemQuantity( m_charUID, q->itemUid, q->quantity )
        : m_unitDB->DeleteUnitItem( m_charUID, q->itemUid );
    if( !persist )
    {
        fprintf( stderr, "[sess %llu] USE_QUICK_SLOT persist failed\n",
                 (unsigned long long)m_id );
        reply( 1, {}, 0 );
        return;
    }
    m_mapItemCoolTime[q->itemUid] = now;
    reply( 0, q->quantity > 0
                  ? InvSlotFromRow( *q )
                  : InvSlotEmpty( q->slotCategory, q->slotId ),
           q->itemId );
    fprintf( stderr, "[sess %llu] USE_QUICK_SLOT ok slot=%d id=%d"
             " qty=%d cd=%d\n",
             (unsigned long long)m_id, slotId, q->itemId, q->quantity,
             (int)t->coolTime );
}

// EGS_USE_ITEM_IN_INVENTORY_REQ (GSUserInventory.cpp:4055 ->
// OnUseItemInInventory GSUserFunction.cpp:7279 ->
// UseItemInInventory Inventory.cpp:15438). Lock gate only (no trade);
// the switch islands (guild / express / warp / slot-add / title /
// skill-unseal) are D-notes -- every id takes the default OnUse path.
void Session::HandleUseItemInInventory( KEvent& ev )
{
    if( !CheckState( "USE_ITEM_IN_INVENTORY",
                     { GS_S_FIELD_MAP, GS_S_ROOM } ) )
        return;

    KSerializer ks;
    ks.BeginReading( &ev.m_kbuff );
    KEGS_USE_ITEM_IN_INVENTORY_REQ req{};
    if( !ks.Get( req ) )
    {
        ks.EndReading();
        fprintf( stderr, "[sess %llu] USE_ITEM_IN_INVENTORY parse failed\n",
                 (unsigned long long)m_id );
        return;
    }
    ks.EndReading();

    auto reply = [&]( int ok, int usedId, int warp, int64_t ed,
                      int64_t tempCode,
                      const std::vector<KInventoryItemInfo>& vec ) {
        KEGS_USE_ITEM_IN_INVENTORY_ACK ack{};
        ack.m_iOK = ok;
        ack.m_vecKInventorySlotInfo = vec;
        ack.m_iUsedItemID = usedId;
        ack.m_iWarpPointMapID = warp;
        ack.m_iED = (int)ed;
        ack.m_iTempCode = tempCode;
        KEvent o;
        o.SetData( PI_GS_USER, nullptr, EGS_USE_ITEM_IN_INVENTORY_ACK, ack );
        SendEvent( o );
    };

    std::vector<UnitDB::ItemRow> rows;
    UnitDB::UnitRow urow;
    if( m_unitDB == nullptr || !m_unitDB->GetUnitItems( m_charUID, rows ) ||
        !m_unitDB->GetUnit( m_charUID, m_loggedInUid, urow ) )
    {
        reply( 1, 0, 0, 0, req.m_iTempCode, {} );
        return;
    }
    UnitDB::ItemRow* item = FindRow14( rows, req.m_iItemUID );
    const int usedId = item != nullptr ? item->itemId : 0;
    const Phase9::ItemTemplet* t =
        item != nullptr ? Phase9::FindItem( item->itemId ) : nullptr;
    if( item == nullptr || t == nullptr )
    {
        reply( 501, usedId, 0, urow.ed, req.m_iTempCode, {} );
        return;                              // ERR_USE_ITEM_01
    }
    if( !t->canUseInv )
    {
        reply( 503, usedId, 0, urow.ed, req.m_iTempCode, {} );
        return;                              // ERR_USE_ITEM_03
    }
    const int level = UnitDB::CheckLevelUp( urow.exp );
    if( t->useLevel > level )
    {
        reply( 502, usedId, 0, urow.ed, req.m_iTempCode, {} );
        return;                              // ERR_USE_ITEM_02
    }

    // Consume (bNotDeleteItem=false, warp=0 -- island D-notes).
    const int cat = item->slotCategory, slot = item->slotId;
    std::vector<KInventoryItemInfo> vec;
    if( t->periodType == 2 /* PT_QUANTITY */ )
    {
        --item->quantity;
        if( item->quantity > 0 )
        {
            if( !m_unitDB->SetItemQuantity( m_charUID, item->itemUid,
                                            item->quantity ) )
            {
                reply( 500, usedId, 0, urow.ed, req.m_iTempCode, {} );
                return;                      // ERR_USE_ITEM_00
            }
            vec.push_back( InvSlotFromRow( *item ) );
        }
        else
        {
            if( !m_unitDB->DeleteUnitItem( m_charUID, item->itemUid ) )
            {
                reply( 500, usedId, 0, urow.ed, req.m_iTempCode, {} );
                return;                      // ERR_USE_ITEM_00
            }
            vec.push_back( InvSlotEmpty( cat, slot ) );
        }
    }
    else
    {
        if( !m_unitDB->DeleteUnitItem( m_charUID, item->itemUid ) )
        {
            reply( 500, usedId, 0, urow.ed, req.m_iTempCode, {} );
            return;                          // ERR_USE_ITEM_00
        }
        vec.push_back( InvSlotEmpty( cat, slot ) );
    }

    // ActivateItemBuff (SERVER_BUFF_SYSTEM) has no buff-table model
    // (D-note); m_iED = GetED() is unchanged on the default path.
    reply( 0, usedId, 0, urow.ed, req.m_iTempCode, vec );
    fprintf( stderr, "[sess %llu] USE_ITEM ok uid=%lld id=%d qty=%d"
             " temp=%lld\n",
             (unsigned long long)m_id, (long long)item->itemUid, usedId,
             item->quantity, (long long)req.m_iTempCode );
}

// EGS_CHANGE_DUNGEON_DIFFICULTY_REQ (typedef int, room UI, host only) ->
// update the room's difficulty + NOT(int).
void Session::HandleChangeDungeonDifficulty( KEvent& ev )
{
    if( !RoomGate( "CHANGE_DIFFICULTY", RS_WAIT ) )
        return;

    KSerializer ks;
    ks.BeginReading( &ev.m_kbuff );
    int difficulty = 0;
    if( !ks.Get( difficulty ) )
    {
        ks.EndReading();
        return;
    }
    ks.EndReading();

    Room* room = GetRoom();
    if( !room->IsHost( m_roomSlot ) )
        return;
    room->MutableInfo().m_DifficultyLevel = (char)difficulty;

    KPacketOK ack{};
    ack.m_iOK = P4_NET_OK;
    KEvent out;
    out.SetData( PI_GS_USER, nullptr, EGS_CHANGE_DUNGEON_DIFFICULTY_ACK, ack );
    SendEvent( out );

    // NOT carries the new difficulty (typedef int)
    BroadcastToRoom( room, EGS_CHANGE_DUNGEON_DIFFICULTY_NOT, difficulty );
    fprintf( stderr, "[sess %llu] CHANGE_DIFFICULTY %d\n",
             (unsigned long long)m_id, difficulty );
}

// ===========================================================================
// Phase 5 -- party / trade / pvp-list handlers.  Source mapping:
//   GSUserNewParty.cpp + NewPartyListManager.cpp (GS side), CenterServer/
//   NewCnParty.cpp (opinion/start pipeline), GSUserTrade.cpp, GSUserRoomCommon
//   .cpp:1634 (room list), GSUserPvp.cpp (pvp channel list + invite).
//   All relays are in-process; see PORTING.md Phase 5 for deviations.
// ===========================================================================

// NetError_def.h verified ordinals (enum NetErrorEnum, sequential from 0;
// anchors ROOM_00=52 / ODBC_00=175 / ROOM_46=92 re-checked this phase).
static constexpr int P5_NET_OK             = 0;
static constexpr int P5_ERR_SEARCH_UNIT_04 = 179;  // no such nickname
static constexpr int P5_ERR_ODBC_00        = 175;  // invalid mark in nick
static constexpr int P5_ERR_ROOM_LIST_03   = 51;   // below PVP level (3)
// NetError_def.h enum order (cross-checked: ROOM_LIST_03 = 51 above)
static constexpr int P5_ERR_CHANNEL_00     = 41;   // no PVP channel for level
static constexpr int P5_ERR_CHANNEL_02     = 42;   // current list invalid
static constexpr int P5_ERR_CHANNEL_04     = 43;   // channel move failed
static constexpr int P5_ERR_CHANNEL_09     = 47;   // no tournament running

// RoomListData.lua (TW) -- g_pRoomListManager:AddRoomListTemplet table.
// PVP_EMBLEM (XSLUnit.h:382): RECRUIT=0 GUARDS=1500 MERCENARY=10000
// KNIGHTS=125000 END=100000000; PVP_CHANNEL_CLASS (ClientPacket.h:1315).
// RLT values from KRoomList (RoomList.h:44).
static constexpr int RLT_PVP_T       = 1;
static constexpr int RLT_FREE_PVP_T  = 2;
struct RoomListTempl
{
    unsigned int id;
    int          type;      // KRoomList::ROOM_LIST_TYPE
    int          pvpClass;  // KPVPChannelInfo::PVP_CHANNEL_CLASS
    int          minVS;
    int          maxVS;
};
static const RoomListTempl kRoomListTempls[] = {
    { 3, RLT_FREE_PVP_T,  9 /*PCC_FREE*/,       0, 100000000 },
    { 4, RLT_FREE_PVP_T, 10 /*PCC_TOURNAMENT*/, 0, 100000000 },
    { 5, RLT_FREE_PVP_T, 11 /*PCC_PLAY*/,       0, 100000000 },
    { 6, RLT_PVP_T,       0 /*PCC_RECRUIT*/,    0, 1499      },
    { 7, RLT_PVP_T,       1 /*PCC_E1*/,         0, 9999      },
    { 8, RLT_PVP_T,       2 /*PCC_E2*/,      1500, 124999    },
    { 9, RLT_PVP_T,       3 /*PCC_E3*/,     10000, 99999999  },
    {10, RLT_PVP_T,      12 /*PCC_OFFICIAL*/,   0, 99999999  },
};
static const RoomListTempl* FindRoomListTempl( unsigned int id )
{
    for( const RoomListTempl& t : kRoomListTempls )
        if( t.id == id ) return &t;
    return nullptr;
}
static constexpr int P5_ERR_ROOM_16        = 67;   // room not found
static constexpr int P5_ERR_ROOM_26        = 76;   // self ban (source BAN)
static constexpr int P5_ERR_ROOM_30        = 80;   // bad channel class
static constexpr int P5_ERR_ROOM_43        = 89;   // not a PVP room
static constexpr int P5_ERR_ROOM_46        = 92;   // already in a room
static constexpr int P5_ERR_PARTY_00       = 207;  // not in a party
static constexpr int P5_ERR_PARTY_01       = 208;  // leave failed
static constexpr int P5_ERR_PARTY_03       = 209;  // party uid invalid (settings)
static constexpr int P5_ERR_PARTY_07       = 210;  // invalid invite target
static constexpr int P5_ERR_PARTY_19       = 219;  // invite declined
static constexpr int P5_ERR_PARTY_21       = 221;  // party full
static constexpr int P5_ERR_PARTY_22       = 222;  // invalid dungeon id
static constexpr int P5_ERR_PARTY_23       = 223;  // start condition unmet
static constexpr int P5_ERR_PARTY_26       = 225;  // not the party host
static constexpr int P5_ERR_PARTY_32       = 231;  // host cannot ready up
static constexpr int P5_ERR_PARTY_42       = 769;  // invitee busy
static constexpr int P5_ERR_TRADE_00       = 257;  // cannot create trade
static constexpr int P5_ERR_TRADE_01       = 258;  // not in a trade (break)
static constexpr int P5_ERR_TRADE_02       = 259;  // not in a trade (update)
static constexpr int P5_ERR_TRADE_04       = 261;  // ED over max / negative
static constexpr int P5_ERR_TRADE_06       = 263;  // not enough ED (ours)
static constexpr int P5_ERR_TRADE_13       = 268;  // self trade target
static constexpr int P5_NOT_TRADE_REPLY_01 = 275;  // already trading
static constexpr int P5_NOT_TRADE_REPLY_02 = 276;  // trade declined
static constexpr int P5_ERR_BATTLEFIELD_09 = 1021; // party of 1 cannot start
static constexpr int P5_NOT_GAME_FAILED_00 = 1022; // a member cancelled

template <typename T>
static void P5Send( Session* s, uint16_t eventID, const T& pkt )
{
    if( s == nullptr )
        return;
    KEvent out;
    out.SetData( PI_GS_USER, nullptr, eventID, pkt );
    s->SendEvent( out );
}

// broadcast to every joined member of `p` (candidates are not in Members())
template <typename T>
static void P5BroadcastParty( Party* p, uint16_t eventID, const T& pkt )
{
    for( const auto& m : p->Members() )
        P5Send( Session::FindById( static_cast<uint64_t>( m.sessionID ) ),
                eventID, pkt );
}

static void P5FillPartyUsers( Party* p, std::vector<KPartyUserInfo>& out )
{
    out.clear();
    for( const auto& m : p->Members() )
    {
        KPartyUserInfo u{};
        u.m_iUnitUID   = m.unitUID;
        u.m_wstrNickName = m.nick;
        u.m_cUnitClass = static_cast<char>( m.unitClass );
        u.m_ucLevel    = static_cast<unsigned char>( m.level );
        u.m_bReady     = m.ready;
        u.m_kGamePlayStatus.m_fHpPercent = 1.0f;
        u.m_kGamePlayStatus.m_fMpPercent = 1.0f;
        out.push_back( u );
    }
}

static void P5FillPartyUids( Party* p, std::vector<UidType>& out )
{
    out.clear();
    for( const auto& m : p->Members() )
        out.push_back( m.unitUID );
}

// GSUserNewParty.cpp:59 EGS_INVITE_PARTY_REQ (E_InvitePartyFarFieldCheckHost
// + EPM_PARTY_INVITE_REQ; the candidate becomes a member only on RR_ACCEPT).
void Session::HandleInviteParty( KEvent& ev )
{
    // original gate (GSUserParty.cpp:768 -- the compiled definition;
    // GSUserNewParty.cpp's FIELD_MAP|ROOM is not in the vcxproj).
    if( !CheckState( "INVITE_PARTY", { GS_S_FIELD_MAP } ) )
        return;

    KSerializer ks;
    ks.BeginReading( &ev.m_kbuff );
    KEGS_INVITE_PARTY_REQ req{};
    if( !ks.Get( req ) )
    {
        ks.EndReading();
        fprintf( stderr, "[sess %llu] INVITE_PARTY parse failed\n",
                 (unsigned long long)m_id );
        return;
    }
    ks.EndReading();

    KEGS_INVITE_PARTY_ACK ack{};

    if( ( req.m_iReceiverUID <= 0 && req.m_wstrNickName.empty() ) ||
        IsInvalidMarkIn( req.m_wstrNickName ) )
    {
        ack.m_iOK = P5_ERR_ODBC_00;
        P5Send( this, EGS_INVITE_PARTY_ACK, ack );
        return;
    }

    Session* target = ( req.m_iReceiverUID > 0 )
                          ? FindByCharUID( req.m_iReceiverUID )
                          : nullptr;
    if( target == nullptr && !req.m_wstrNickName.empty() )
    {
        std::lock_guard<std::mutex> lk( s_charRegMutex );
        for( auto& kv : s_byCharUID )
        {
            if( kv.second != nullptr && kv.second->m_charName == req.m_wstrNickName )
            {
                target = kv.second;
                break;
            }
        }
    }
    if( target == nullptr || target == this )
    {
        ack.m_iOK = P5_ERR_PARTY_07;
        P5Send( this, EGS_INVITE_PARTY_ACK, ack );
        fprintf( stderr, "[sess %llu] INVITE_PARTY target not found uid=%lld\n",
                 (unsigned long long)m_id, (long long)req.m_iReceiverUID );
        return;
    }

    auto& pm = PartyManager::Get();
    std::lock_guard<std::recursive_mutex> lk( pm.Mutex() );

    Party* my = GetParty();
    Party* tp = ( target->m_partyUID != 0 )
                    ? pm.Find( target->m_partyUID )
                    : nullptr;
    // EPM: target already in another party (or in this one) -> refuse
    if( ( my != nullptr && tp != nullptr && my != tp ) ||
        ( my != nullptr && tp == my ) ||
        ( my == nullptr && tp != nullptr ) )
    {
        ack.m_iOK = P5_ERR_PARTY_07;
        P5Send( this, EGS_INVITE_PARTY_ACK, ack );
        return;
    }

    if( my == nullptr )
    {
        // first invite creates the party (E_InvitePartyFarFieldCheckHost)
        my = pm.CreateWithHost( static_cast<int64_t>( m_id ), m_charUID,
                               m_charClass, m_charLevel, m_charName,
                               req.m_kCreatePartyInfo );
        m_partyUID = my->UID();
    }
    if( my->JoinedCount() >= my->Info().m_MaxSlot )
    {
        ack.m_iOK = P5_ERR_PARTY_21;
        P5Send( this, EGS_INVITE_PARTY_ACK, ack );
        return;
    }

    PartyMember* host = my->Host();
    my->pendingInviteUID = target->m_charUID;
    my->pendingInviteSID = static_cast<int64_t>( target->m_id );
    target->m_candidatePartyUID = my->UID();

    ack.m_iOK = P5_NET_OK;
    ack.m_iReceiverUID = target->m_charUID;
    ack.m_wstrUDPRelayIP = L"";
    ack.m_usUDPRelayPort = 0;
    P5Send( this, EGS_INVITE_PARTY_ACK, ack );

    KEGS_INVITE_PARTY_NOT notPkt{};
    notPkt.m_iPartyUID      = static_cast<UidType>( my->UID() );
    notPkt.m_iHostUnitUID   = host ? host->unitUID : m_charUID;
    notPkt.m_wstrHostNickName = host ? host->nick : m_charName;
    notPkt.m_cPartyType     = my->Info().m_cPartyType;
    notPkt.m_wstrUDPRelayIP = L"";
    notPkt.m_usUDPRelayPort = 0;
    P5Send( target, EGS_INVITE_PARTY_NOT, notPkt );

    fprintf( stderr, "[sess %llu] INVITE_PARTY -> %lld party=%llu\n",
             (unsigned long long)m_id, (long long)target->m_charUID,
             (unsigned long long)my->UID() );
}

// NewPartyListManager.cpp:814 E_InvitePartyReply (RR_ACCEPT joins the
// candidate; otherwise Center NewCnParty.cpp:1362 answers PARTY_19/42).
void Session::HandleInvitePartyReply( KEvent& ev )
{
    if( !CheckState( "INVITE_PARTY_REPLY", { GS_S_FIELD_MAP, GS_S_ROOM } ) )
        return;

    KSerializer ks;
    ks.BeginReading( &ev.m_kbuff );
    KEGS_INVITE_PARTY_REPLY_NOT req{};
    if( !ks.Get( req ) )
    {
        ks.EndReading();
        fprintf( stderr, "[sess %llu] INVITE_PARTY_REPLY parse failed\n",
                 (unsigned long long)m_id );
        return;
    }
    ks.EndReading();

    auto& pm = PartyManager::Get();
    std::lock_guard<std::recursive_mutex> lk( pm.Mutex() );

    Party* p = ( req.m_iPartyUID > 0 )
                   ? pm.Find( static_cast<uint64_t>( req.m_iPartyUID ) )
                   : nullptr;
    if( p == nullptr || m_candidatePartyUID != p->UID() ||
        p->pendingInviteUID != m_charUID )
    {
        fprintf( stderr, "[sess %llu] INVITE_PARTY_REPLY stale party=%d\n",
                 (unsigned long long)m_id, (int)req.m_iPartyUID );
        m_candidatePartyUID = 0;
        return;
    }
    p->pendingInviteUID = 0;
    p->pendingInviteSID = 0;
    m_candidatePartyUID = 0;

    if( req.m_cReplyReason != KEGS_INVITE_PARTY_REPLY_NOT::RR_ACCEPT )
    {
        KEGS_INVITE_PARTY_DENY_NOT deny{};
        deny.m_iDenyReasonNetError =
            ( req.m_cReplyReason == KEGS_INVITE_PARTY_REPLY_NOT::RR_BUSY )
                ? P5_ERR_PARTY_42
                : P5_ERR_PARTY_19;
        deny.m_iUnitUID = m_charUID;
        // the invitee's own client already closed the popup; the DENY_NOT
        // goes to the INVITER (NewCnParty EPM_INVITE_PARTY_DENY_NOT)
        PartyMember* host = p->Host();
        if( host != nullptr )
            P5Send( Session::FindById( static_cast<uint64_t>( host->sessionID ) ),
                    EGS_INVITE_PARTY_DENY_NOT, deny );
        fprintf( stderr, "[sess %llu] INVITE_PARTY_REPLY deny reason=%d\n",
                 (unsigned long long)m_id, (int)req.m_cReplyReason );
        return;
    }

    if( p->JoinedCount() >= p->Info().m_MaxSlot )
    {
        KEGS_INVITE_PARTY_DENY_NOT deny{};
        deny.m_iDenyReasonNetError = P5_ERR_PARTY_21;
        deny.m_iUnitUID = m_charUID;
        PartyMember* host = p->Host();
        if( host != nullptr )
            P5Send( Session::FindById( static_cast<uint64_t>( host->sessionID ) ),
                    EGS_INVITE_PARTY_DENY_NOT, deny );
        return;
    }

    PartyMember m;
    m.sessionID = static_cast<int64_t>( m_id );
    m.unitUID   = m_charUID;
    m.unitClass = m_charClass;
    m.level     = m_charLevel;
    m.nick      = m_charName;
    m.host      = false;
    m.ready     = false;
    p->Members().push_back( m );
    p->Info().m_JoinSlot = static_cast<char>( p->JoinedCount() );
    m_partyUID = p->UID();

    KEGS_JOIN_PARTY_NOT join{};
    join.m_iOK = P5_NET_OK;
    join.m_vecPartyInfo.push_back( p->Info() );
    P5FillPartyUsers( p, join.m_vecPartyUserInfo );
    P5FillPartyUids( p, join.m_vecCurPartyUnitUIDList );
    join.m_wstrUDPRelayIP = L"";
    join.m_usUDPRelayPort = 0;
    P5BroadcastParty( p, EGS_JOIN_PARTY_NOT, join );

    fprintf( stderr, "[sess %llu] JOIN_PARTY ok party=%llu members=%d\n",
             (unsigned long long)m_id, (unsigned long long)p->UID(),
             p->JoinedCount() );
}

// NewPartyListManager.cpp:243 E_LeavePartyReq -- ACK to the leaver first,
// then LEAVE_PARTY_NOT to the remaining members (host promotes member 0).
void Session::DoLeaveParty( int reason )
{
    auto& pm = PartyManager::Get();
    std::lock_guard<std::recursive_mutex> lk( pm.Mutex() );

    // drop a dangling candidate reference
    if( m_candidatePartyUID != 0 )
    {
        Party* cp = pm.Find( m_candidatePartyUID );
        if( cp != nullptr && cp->pendingInviteSID == static_cast<int64_t>( m_id ) )
        {
            cp->pendingInviteUID = 0;
            cp->pendingInviteSID = 0;
        }
        m_candidatePartyUID = 0;
    }

    if( m_partyUID == 0 )
        return;
    Party* p = pm.Find( m_partyUID );
    m_partyUID = 0;
    if( p == nullptr )
        return;

    const int64_t leaveUID = m_charUID;
    PartyMember* me = p->Find( leaveUID );
    if( me == nullptr )
        return;
    const bool wasHost = me->host;
    auto& vec = p->Members();
    for( size_t i = 0; i < vec.size(); ++i )
    {
        if( vec[i].unitUID == leaveUID )
        {
            vec.erase( vec.begin() + static_cast<long>( i ) );
            break;
        }
    }
    if( vec.empty() )
    {
        pm.Destroy( p->UID() );
        fprintf( stderr, "[sess %llu] PARTY destroyed uid (reason=%d)\n",
                 (unsigned long long)m_id, reason );
        return;
    }
    if( wasHost )
        vec[0].host = true;
    p->Info().m_JoinSlot = static_cast<char>( vec.size() );

    KEGS_LEAVE_PARTY_NOT notPkt{};
    notPkt.m_iLeaveUnitUID = leaveUID;
    notPkt.m_iNewHostUID   = p->Host() != nullptr ? p->Host()->unitUID : vec[0].unitUID;
    notPkt.m_iPartyUID     = static_cast<UidType>( p->UID() );
    P5FillPartyUids( p, notPkt.m_vecPartyUnitUIDList );
    notPkt.m_bExistComeBackUser = false;
    notPkt.m_iReason = reason;
    P5BroadcastParty( p, EGS_LEAVE_PARTY_NOT, notPkt );
    fprintf( stderr, "[sess %llu] LEAVE_PARTY uid=%lld reason=%d rest=%zu\n",
             (unsigned long long)m_id, (long long)leaveUID, reason, vec.size() );
}

void Session::HandleLeaveParty( KEvent& ev )
{
    if( !CheckState( "LEAVE_PARTY", { GS_S_FIELD_MAP, GS_S_ROOM } ) )
        return;

    KSerializer ks;
    ks.BeginReading( &ev.m_kbuff );
    KEGS_LEAVE_PARTY_REQ req{};
    if( !ks.Get( req ) )
    {
        ks.EndReading();
        fprintf( stderr, "[sess %llu] LEAVE_PARTY parse failed\n",
                 (unsigned long long)m_id );
        return;
    }
    ks.EndReading();

    auto& pm = PartyManager::Get();
    std::lock_guard<std::recursive_mutex> lk( pm.Mutex() );

    Party* p = GetParty();
    if( p == nullptr || p->Find( m_charUID ) == nullptr )
    {
        KPacketOK ack{};
        ack.m_iOK = P5_ERR_PARTY_01;
        P5Send( this, EGS_LEAVE_PARTY_ACK, ack );
        return;
    }
    KPacketOK ack{};
    ack.m_iOK = P5_NET_OK;
    P5Send( this, EGS_LEAVE_PARTY_ACK, ack );
    DoLeaveParty( req.m_iReason );
}

// NewPartyListManager.cpp:644 E_ChangeReadyReq (host: ERR_PARTY_32).
void Session::HandleChangePartyReady( KEvent& ev )
{
    if( !CheckState( "PARTY_CHANGE_READY", { GS_S_FIELD_MAP, GS_S_ROOM } ) )
        return;

    KSerializer ks;
    ks.BeginReading( &ev.m_kbuff );
    KEGS_PARTY_CHANGE_READY_REQ req{};
    if( !ks.Get( req ) )
    {
        ks.EndReading();
        return;
    }
    ks.EndReading();

    auto& pm = PartyManager::Get();
    std::lock_guard<std::recursive_mutex> lk( pm.Mutex() );

    Party* p = GetParty();
    PartyMember* me = ( p != nullptr ) ? p->Find( m_charUID ) : nullptr;
    KPacketOK ack{};
    if( me == nullptr )
        ack.m_iOK = P5_ERR_PARTY_03;    // source: GetPartyUID()==0 -> PARTY_03
    else if( me->host )
        ack.m_iOK = P5_ERR_PARTY_32;
    else
    {
        ack.m_iOK = P5_NET_OK;
        me->ready = req.m_bReady;
    }
    P5Send( this, EGS_PARTY_CHANGE_READY_ACK, ack );
    if( ack.m_iOK != P5_NET_OK )
        return;

    KEGS_PARTY_CHANGE_READY_NOT notPkt{};
    notPkt.m_UnitUID = m_charUID;
    notPkt.m_bReady  = req.m_bReady;
    P5BroadcastParty( p, EGS_PARTY_CHANGE_READY_NOT, notPkt );
}

// NewPartyListManager.cpp:735 E_ChangeDungeonReq (bad id: ERR_PARTY_22).
void Session::HandleChangePartyDungeon( KEvent& ev )
{
    if( !CheckState( "PARTY_CHANGE_DUNGEON", { GS_S_FIELD_MAP, GS_S_ROOM } ) )
        return;

    KSerializer ks;
    ks.BeginReading( &ev.m_kbuff );
    KEGS_PARTY_CHANGE_DUNGEON_REQ req{};
    if( !ks.Get( req ) )
    {
        ks.EndReading();
        return;
    }
    ks.EndReading();

    auto& pm = PartyManager::Get();
    std::lock_guard<std::recursive_mutex> lk( pm.Mutex() );

    Party* p = GetParty();
    PartyMember* me = ( p != nullptr ) ? p->Find( m_charUID ) : nullptr;
    KPacketOK ack{};
    if( me == nullptr )
        ack.m_iOK = P5_ERR_PARTY_03;    // source: GetPartyUID()==0 -> PARTY_03
    else if( !me->host )
        ack.m_iOK = P5_ERR_PARTY_26;
    else if( req.m_iDungeonID <= 0 )
        ack.m_iOK = P5_ERR_PARTY_22;
    else
    {
        ack.m_iOK = P5_NET_OK;
        p->Info().m_iDungeonID       = req.m_iDungeonID;
        p->Info().m_DifficultyLevel  = req.m_DifficultyLevel;
        p->Info().m_cDungeonMode     = req.m_cDungeonMode;
    }
    P5Send( this, EGS_PARTY_CHANGE_DUNGEON_ACK, ack );
    if( ack.m_iOK != P5_NET_OK )
        return;

    KEGS_PARTY_CHANGE_DUNGEON_NOT notPkt = req;   // NOT == REQ payload
    P5BroadcastParty( p, EGS_PARTY_CHANGE_DUNGEON_NOT, notPkt );
}

// EGS_QUICK_START_DUNGEON_GAME_REQ (active path, GSUserNewParty.h:57 ->
// E_GameStart -> EPM_PARTY_GAME_START_REQ) and EGS_PARTY_GAME_START_REQ
// (registration commented in the original; same pipeline).  NewCnParty.cpp:
// 1898: host-only (ERR_PARTY_26) + >=2 members (ERR_BATTLEFIELD_09), then
// OPINION_CHECK broadcast; every accept opens the room (below).
void Session::PartyGameStartCommon( KEvent& ev, uint16_t ackID, bool fromQuick )
{
    // original gate (FIELD_MAP|ROOM): host starts from the field or from
    // an open room lobby -- SERVER_SELECT is not accepted.
    if( !CheckState( "PARTY_GAME_START", { GS_S_FIELD_MAP, GS_S_ROOM } ) )
        return;

    KSerializer ks;
    ks.BeginReading( &ev.m_kbuff );
    int   dungeonID = 0;
    char  diff = 0, getItem = 0, mode = 0;
    short worldID = 0;
    if( fromQuick )
    {
        KEGS_QUICK_START_DUNGEON_GAME_REQ req{};
        if( !ks.Get( req ) )
        {
            ks.EndReading();
            fprintf( stderr, "[sess %llu] QUICK_START parse failed\n",
                     (unsigned long long)m_id );
            return;
        }
        ks.EndReading();
        dungeonID = req.m_iDungeonID;
        diff      = req.m_DifficultyLevel;
        getItem   = req.m_cGetItemType;
        mode      = req.m_cDungeonMode;
    }
    else
    {
        KEGS_PARTY_GAME_START_REQ req{};
        if( !ks.Get( req ) )
        {
            ks.EndReading();
            return;
        }
        ks.EndReading();
        worldID = req.m_sWorldID;
    }

    auto& pm = PartyManager::Get();
    std::lock_guard<std::recursive_mutex> lk( pm.Mutex() );

    auto sendAck = [&]( int ok, int64_t failUID, const std::wstring& failNick ) {
        KEvent out;
        if( fromQuick )
        {
            KEGS_QUICK_START_DUNGEON_GAME_ACK a{};
            a.m_iOK             = ok;
            a.m_iFailUnitUID    = failUID;
            a.m_wstrFailUserNickName = failNick;
            out.SetData( PI_GS_USER, nullptr, ackID, a );
        }
        else
        {
            KPacketOK a{};
            a.m_iOK = ok;
            out.SetData( PI_GS_USER, nullptr, ackID, a );
        }
        SendEvent( out );
    };

    Party* p = GetParty();
    if( p == nullptr )
    {
        // source GAME_START: GetPartyUID()==0 -> ERR_PARTY_03 (the quick
        // start path keeps our older PARTY_00 -- no source handler)
        sendAck( fromQuick ? P5_ERR_PARTY_00 : P5_ERR_PARTY_03, 0, L"" );
        return;
    }
    PartyMember* me = p->Find( m_charUID );
    if( me == nullptr || !me->host )
    {
        sendAck( P5_ERR_PARTY_26, 0, L"" );
        return;
    }
    // source: party dungeon id must be set (else branch of the
    // require-dungeon lookup) -> ERR_PARTY_22
    if( !fromQuick && p->Info().m_iDungeonID <= 0 )
    {
        sendAck( P5_ERR_PARTY_22, 0, L"" );
        return;
    }
    if( p->JoinedCount() < 2 )
    {
        sendAck( P5_ERR_BATTLEFIELD_09, 0, L"" );
        return;
    }
    if( p->gsState != Party::GS_IDLE )
    {
        sendAck( P5_ERR_PARTY_23, 0, L"" );
        return;
    }
    if( fromQuick )
    {
        if( dungeonID <= 0 )
        {
            sendAck( P5_ERR_PARTY_22, 0, L"" );
            return;
        }
        p->Info().m_iDungeonID      = dungeonID;
        p->Info().m_DifficultyLevel = diff;
        p->Info().m_cGetItemType    = getItem;
        p->Info().m_cDungeonMode    = mode;
    }
    p->startWorldID = worldID;

    // CheckAllMembersPlayCondition subset: every member in the field
    for( const auto& m : p->Members() )
    {
        Session* s = Session::FindById( static_cast<uint64_t>( m.sessionID ) );
        if( s == nullptr || s->m_state != GS_S_FIELD_MAP )
        {
            sendAck( P5_ERR_PARTY_23, m.unitUID, m.nick );
            return;
        }
    }

    sendAck( P5_NET_OK, 0, L"" );

    p->gsState = Party::GS_OPINION;
    p->opinionReplied.clear();
    p->opinionAccepted.clear();

    KEGS_PARTY_GAME_START_OPINION_CHECK_NOT opinion{};
    opinion.m_iDungeonID        = p->Info().m_iDungeonID;
    opinion.m_cDifficultyLevel  = p->Info().m_DifficultyLevel;
    opinion.m_cDungeonMode      = p->Info().m_cDungeonMode;
    P5BroadcastParty( p, EGS_PARTY_GAME_START_OPINION_CHECK_NOT, opinion );
    fprintf( stderr, "[sess %llu] PARTY_START opinion dungeon=%d members=%d\n",
             (unsigned long long)m_id, opinion.m_iDungeonID, p->JoinedCount() );
}

void Session::HandlePartyQuickStart( KEvent& ev )
{
    PartyGameStartCommon( ev, EGS_QUICK_START_DUNGEON_GAME_ACK, true );
}

void Session::HandlePartyGameStart( KEvent& ev )
{
    PartyGameStartCommon( ev, EGS_PARTY_GAME_START_ACK, false );
}

// NewCnParty CheckAllMembersAcceptForPlay: first decline aborts with
// FAILED_NOT{NOT_PARTY_GAME_START_FAILED_00, decliner}; all-accept opens the
// dungeon room and pushes EGS_PARTY_GAME_START_NOT to every member (the
// client then jumps straight to XS_DUNGEON_GAME -- X2PartyManager.cpp:1404).
void Session::HandlePartyOpinionReply( KEvent& ev )
{
    if( !CheckState( "PARTY_OPINION_REPLY", { GS_S_SERVER_SELECT, GS_S_FIELD_MAP } ) )
        return;

    KSerializer ks;
    ks.BeginReading( &ev.m_kbuff );
    KEGS_PARTY_GAME_START_OPINION_CHECK_REPLY_NOT req{};
    if( !ks.Get( req ) )
    {
        ks.EndReading();
        return;
    }
    ks.EndReading();

    auto& pm = PartyManager::Get();
    std::lock_guard<std::recursive_mutex> lk( pm.Mutex() );

    Party* p = GetParty();
    if( p == nullptr || p->gsState != Party::GS_OPINION ||
        p->Find( m_charUID ) == nullptr )
        return;

    if( !req.m_bAccept )
    {
        p->gsState = Party::GS_IDLE;
        KEGS_PARTY_GAME_START_FAILED_NOT failed{};
        failed.m_iReason     = P5_NOT_GAME_FAILED_00;
        failed.m_iFailUnitUID = m_charUID;
        P5BroadcastParty( p, EGS_PARTY_GAME_START_FAILED_NOT, failed );
        fprintf( stderr, "[sess %llu] PARTY_START declined by %lld\n",
                 (unsigned long long)m_id, (long long)m_charUID );
        return;
    }

    p->opinionReplied.insert( m_charUID );
    p->opinionAccepted.insert( m_charUID );
    if( static_cast<int>( p->opinionReplied.size() ) < p->JoinedCount() )
        return;

    // all members accepted -> open the dungeon room (ERM_PARTY_OPEN_DUNGEON
    // _ROOM / ERM_OPEN_DUNGEON_ROOM equivalent)
    p->gsState = Party::GS_IDLE;

    KRoomInfo info{};
    info.m_RoomType        = 1;                 // RT_DUNGEON
    info.m_RoomName        = L"party";
    info.m_RoomState       = (char)RS_WAIT;
    info.m_bPublic         = true;
    info.m_MaxSlot         = p->Info().m_MaxSlot;
    info.m_JoinSlot        = static_cast<char>( p->JoinedCount() );
    info.m_uiRoomListID    = m_roomListID;   // GetRoomListID() of the starter
    info.m_iDungeonID      = p->Info().m_iDungeonID;
    info.m_DifficultyLevel = p->Info().m_DifficultyLevel;
    info.m_cDungeonMode    = p->Info().m_cDungeonMode;
    info.m_cGetItemType    = p->Info().m_cGetItemType;
    info.m_iPartyUID       = static_cast<UidType>( p->UID() );
    info.m_wstrUDPRelayIP  = L"";
    info.m_usUDPRelayPort  = 0;

    const uint64_t roomUID = RoomManager::Get().Create( info );
    Room* room = RoomManager::Get().Find( roomUID );

    struct Seated { Session* s; int slot; };
    std::vector<Seated> seated;
    auto failOpen = [&]( int64_t failUID ) {
        for( const auto& sd : seated )
        {
            sd.s->m_roomUID  = 0;
            sd.s->m_roomSlot = -1;
            sd.s->m_state    = GS_S_FIELD_MAP;
            sd.s->FieldJoin();          // Phase 6: back to the field on failure
        }
        RoomManager::Get().Destroy( roomUID );
        KEGS_PARTY_GAME_START_FAILED_NOT failed{};
        failed.m_iReason      = P5_NOT_GAME_FAILED_00;
        failed.m_iFailUnitUID = failUID;
        P5BroadcastParty( p, EGS_PARTY_GAME_START_FAILED_NOT, failed );
        fprintf( stderr, "[sess %llu] PARTY_START open failed (uid=%lld)\n",
                 (unsigned long long)m_id, (long long)failUID );
    };

    for( const auto& m : p->Members() )
    {
        Session* s = Session::FindById( static_cast<uint64_t>( m.sessionID ) );
        if( s == nullptr || s->m_state != GS_S_FIELD_MAP || s->m_roomUID != 0 )
        {
            failOpen( m.unitUID );
            return;
        }
        KRoomUserInfo ui{};
        ui.m_iGSUID          = s->m_id;
        ui.m_iOwnerUserUID   = s->m_accountUid;
        ui.m_sServerGroupID  = 0;
        ui.m_cAuthLevel      = (char)s->m_authLevel;
        ui.m_nUnitUID        = s->m_charUID;
        ui.m_cUnitClass      = (char)s->m_charClass;
        ui.m_wstrNickName    = s->m_charName;
        ui.m_wstrIP          = s->PeerIp();
        ui.m_usPort          = 0;
        ui.m_ucLevel         = (unsigned char)s->m_charLevel;
        // Phase 11: party-open dungeon room stat fill (RT_DUNGEON).
        s->FillRoomUserStat( ui.m_kGameStat, 1 /* RT_DUNGEON */, 0 );
        // D15-1: dungeon room user info carries the bonus rates.
        if( s->m_bonusExpRate > 0.0f )
            ui.m_mapBonusRate[(char)KRoomUserInfo::BT_SOCKET_OPT_EXP_RATE] =
                s->m_bonusExpRate;
        if( s->m_bonusEdRate > 0.0f )
            ui.m_mapBonusRate[(char)KRoomUserInfo::BT_SOCKET_OPT_ED_RATE] =
                s->m_bonusEdRate;
        const int slot = room->Enter( s->m_id, s->m_charUID, ui );
        if( slot < 0 )
        {
            failOpen( m.unitUID );
            return;
        }
        // party members enter the dungeon room pre-readied (the original
        // seats EPM ready state; our GAME_START gate then passes)
        room->SetReady( s->m_id, true );
        s->m_roomUID  = roomUID;
        s->m_roomSlot = slot;
        s->FieldLeave();               // Phase 6: room entry leaves the field
        s->m_state    = GS_S_ROOM;
        seated.push_back( { s, slot } );
    }
    room->Opened();

    KEGS_PARTY_GAME_START_NOT notPkt{};
    notPkt.m_sWorldID = p->startWorldID;
    notPkt.m_RoomInfo = room->Info();
    notPkt.m_vecSlot  = room->SlotWireList();
    notPkt.m_vecObserverSlot.clear();
    notPkt.m_wstrCNIP = L"";
    notPkt.m_vecInventorySlotInfo.clear();
    P5BroadcastParty( p, EGS_PARTY_GAME_START_NOT, notPkt );

    fprintf( stderr, "[sess %llu] PARTY_START room=%llu slots=%zu dungeon=%d\n",
             (unsigned long long)m_id, (unsigned long long)roomUID,
             seated.size(), info.m_iDungeonID );
}

// ---- host-only party operations (NewPartyListManager / NewCnParty) --------

void Session::HandleChangePartyHost( KEvent& ev )
{
    if( !CheckState( "PARTY_CHANGE_HOST", { GS_S_FIELD_MAP, GS_S_ROOM } ) )
        return;
    KSerializer ks;
    ks.BeginReading( &ev.m_kbuff );
    UidType targetUID = 0;
    if( !ks.Get( targetUID ) ) { ks.EndReading(); return; }
    ks.EndReading();

    auto& pm = PartyManager::Get();
    std::lock_guard<std::recursive_mutex> lk( pm.Mutex() );

    Party* p = GetParty();
    PartyMember* me = ( p != nullptr ) ? p->Find( m_charUID ) : nullptr;
    KPacketOK ack{};
    PartyMember* t = ( p != nullptr ) ? p->Find( targetUID ) : nullptr;
    if( me == nullptr )
        ack.m_iOK = P5_ERR_PARTY_03;    // source: GetPartyUID()==0 -> PARTY_03
    else if( !me->host )
        ack.m_iOK = P5_ERR_PARTY_26;
    else if( t == nullptr || t == me )
        ack.m_iOK = P5_ERR_PARTY_07;
    else
    {
        ack.m_iOK = P5_NET_OK;
        me->host = false;
        t->host  = true;
    }
    P5Send( this, EGS_PARTY_CHANGE_HOST_ACK, ack );
    if( ack.m_iOK != P5_NET_OK )
        return;

    KEGS_PARTY_CHANGE_HOST_NOT notPkt{};
    notPkt.m_iBeforeUID   = m_charUID;
    notPkt.m_iAfterUID    = targetUID;
    notPkt.m_bRegroupParty = false;
    P5BroadcastParty( p, EGS_PARTY_CHANGE_HOST_NOT, notPkt );
    fprintf( stderr, "[sess %llu] CHANGE_PARTY_HOST %lld -> %lld\n",
             (unsigned long long)m_id, (long long)m_charUID,
             (long long)targetUID );
}

void Session::HandleBanPartyUser( KEvent& ev )
{
    if( !CheckState( "PARTY_BAN_USER", { GS_S_FIELD_MAP, GS_S_ROOM } ) )
        return;
    KSerializer ks;
    ks.BeginReading( &ev.m_kbuff );
    UidType targetUID = 0;
    if( !ks.Get( targetUID ) ) { ks.EndReading(); return; }
    ks.EndReading();

    auto& pm = PartyManager::Get();
    std::lock_guard<std::recursive_mutex> lk( pm.Mutex() );

    Party* p = GetParty();
    PartyMember* me = ( p != nullptr ) ? p->Find( m_charUID ) : nullptr;
    KPacketOK ack{};
    PartyMember* t = ( p != nullptr ) ? p->Find( targetUID ) : nullptr;
    if( me == nullptr )
        ack.m_iOK = P5_ERR_PARTY_03;    // source: GetPartyUID()==0 -> PARTY_03
    else if( !me->host )
        ack.m_iOK = P5_ERR_PARTY_26;
    else if( t == me )
        ack.m_iOK = P5_ERR_ROOM_26;     // source: self ban -> ERR_ROOM_26
    else if( t == nullptr )
        ack.m_iOK = P5_ERR_PARTY_07;    // target lookup: manager layer
    else
        ack.m_iOK = P5_NET_OK;
    P5Send( this, EGS_PARTY_BAN_USER_ACK, ack );
    if( ack.m_iOK != P5_NET_OK )
        return;

    Session* banned = Session::FindById( static_cast<uint64_t>( t->sessionID ) );
    const bool wasHost = t->host;
    auto& vec = p->Members();
    for( size_t i = 0; i < vec.size(); ++i )
    {
        if( vec[i].unitUID == targetUID )
        {
            vec.erase( vec.begin() + static_cast<long>( i ) );
            break;
        }
    }
    if( wasHost && !vec.empty() )
        vec[0].host = true;
    p->Info().m_JoinSlot = static_cast<char>( vec.size() );

    // the banned client clears its party on this noparam NOT
    // (X2PartyManager.cpp:1730 -- no payload)
    if( banned != nullptr )
    {
        KEvent out;
        out.SetData( PI_GS_USER, nullptr, EGS_PARTY_BAN_USER_NOT,
                     KEGS_PARTY_BAN_USER_NOT() );
        banned->SendEvent( out );
        if( banned->m_partyUID == p->UID() )
            banned->m_partyUID = 0;
    }

    if( vec.empty() )
    {
        pm.Destroy( p->UID() );
        return;
    }

    KEGS_LEAVE_PARTY_NOT notPkt{};
    notPkt.m_iLeaveUnitUID = targetUID;
    notPkt.m_iNewHostUID   = p->Host() != nullptr ? p->Host()->unitUID : vec[0].unitUID;
    notPkt.m_iPartyUID     = static_cast<UidType>( p->UID() );
    P5FillPartyUids( p, notPkt.m_vecPartyUnitUIDList );
    notPkt.m_bExistComeBackUser = false;
    notPkt.m_iReason = 0;
    P5BroadcastParty( p, EGS_LEAVE_PARTY_NOT, notPkt );

    fprintf( stderr, "[sess %llu] BAN_PARTY_USER %lld\n",
             (unsigned long long)m_id, (long long)targetUID );
}

void Session::HandleChangePartyGetItemType( KEvent& ev )
{
    if( !CheckState( "PARTY_GET_ITEM_TYPE", { GS_S_FIELD_MAP, GS_S_ROOM } ) )
        return;
    KSerializer ks;
    ks.BeginReading( &ev.m_kbuff );
    char v = 0;
    if( !ks.Get( v ) ) { ks.EndReading(); return; }
    ks.EndReading();

    auto& pm = PartyManager::Get();
    std::lock_guard<std::recursive_mutex> lk( pm.Mutex() );
    Party* p = GetParty();
    PartyMember* me = ( p != nullptr ) ? p->Find( m_charUID ) : nullptr;
    KPacketOK ack{};
    if( me == nullptr )          ack.m_iOK = P5_ERR_PARTY_03; // src uid0->03
    else if( !me->host )         ack.m_iOK = P5_ERR_PARTY_26;
    else { ack.m_iOK = P5_NET_OK; p->Info().m_cGetItemType = v; }
    P5Send( this, EGS_PARTY_CHANGE_GET_ITEM_TYPE_ACK, ack );
    if( ack.m_iOK == P5_NET_OK )
        P5BroadcastParty( p, EGS_PARTY_CHANGE_GET_ITEM_TYPE_NOT, v );
}

void Session::HandleChangePartyNumOfPer( KEvent& ev )
{
    if( !CheckState( "PARTY_NUM_OF_PER", { GS_S_FIELD_MAP, GS_S_ROOM } ) )
        return;
    KSerializer ks;
    ks.BeginReading( &ev.m_kbuff );
    char v = 0;
    if( !ks.Get( v ) ) { ks.EndReading(); return; }
    ks.EndReading();

    auto& pm = PartyManager::Get();
    std::lock_guard<std::recursive_mutex> lk( pm.Mutex() );
    Party* p = GetParty();
    PartyMember* me = ( p != nullptr ) ? p->Find( m_charUID ) : nullptr;
    KPacketOK ack{};
    if( p == nullptr )           ack.m_iOK = P5_ERR_PARTY_03;  // orig
    else if( me == nullptr )     ack.m_iOK = P5_ERR_PARTY_03; // src uid0->03
    else if( !me->host )         ack.m_iOK = P5_ERR_PARTY_26;
    else if( v < 1 || v > 4 )    ack.m_iOK = P5_ERR_PARTY_22;
    else { ack.m_iOK = P5_NET_OK; p->Info().m_MaxSlot = v; }
    P5Send( this, EGS_PARTY_CHANGE_NUM_OF_PER_ACK, ack );
    if( ack.m_iOK == P5_NET_OK )
        P5BroadcastParty( p, EGS_PARTY_CHANGE_NUM_OF_PER_NOT, v );
}

void Session::HandleChangePartyLimitLevel( KEvent& ev )
{
    if( !CheckState( "PARTY_LIMIT_LEVEL", { GS_S_FIELD_MAP, GS_S_ROOM } ) )
        return;
    KSerializer ks;
    ks.BeginReading( &ev.m_kbuff );
    bool v = false;
    if( !ks.Get( v ) ) { ks.EndReading(); return; }
    ks.EndReading();

    auto& pm = PartyManager::Get();
    std::lock_guard<std::recursive_mutex> lk( pm.Mutex() );
    Party* p = GetParty();
    PartyMember* me = ( p != nullptr ) ? p->Find( m_charUID ) : nullptr;
    KPacketOK ack{};
    if( p == nullptr )       ack.m_iOK = P5_ERR_PARTY_03;  // orig
    else if( me == nullptr ) ack.m_iOK = P5_ERR_PARTY_03; // src uid0->03
    else if( !me->host )     ack.m_iOK = P5_ERR_PARTY_26;
    else { ack.m_iOK = P5_NET_OK; p->limitLevel = v; }
    P5Send( this, EGS_PARTY_LIMIT_LEVEL_ACK, ack );
    if( ack.m_iOK == P5_NET_OK )
        P5BroadcastParty( p, EGS_PARTY_LIMIT_LEVEL_NOT, v );
}

void Session::HandleChangePartyCheckMinLevel( KEvent& ev )
{
    if( !CheckState( "PARTY_CHECK_MIN_LEVEL", { GS_S_FIELD_MAP, GS_S_ROOM } ) )
        return;
    KSerializer ks;
    ks.BeginReading( &ev.m_kbuff );
    bool v = false;
    if( !ks.Get( v ) ) { ks.EndReading(); return; }
    ks.EndReading();

    auto& pm = PartyManager::Get();
    std::lock_guard<std::recursive_mutex> lk( pm.Mutex() );
    Party* p = GetParty();
    PartyMember* me = ( p != nullptr ) ? p->Find( m_charUID ) : nullptr;
    KPacketOK ack{};
    if( p == nullptr )       ack.m_iOK = P5_ERR_PARTY_03;  // orig
    else if( me == nullptr ) ack.m_iOK = P5_ERR_PARTY_03; // src uid0->03
    else if( !me->host )     ack.m_iOK = P5_ERR_PARTY_26;
    // deviation: original also runs CheckPartyMinLevel against the dungeon
    // min level (ERR_CHANGE_PARTY_MIN_LEVEL_CHECK_FAILE) -- dungeon data
    // not loaded yet, always pass.
    else { ack.m_iOK = P5_NET_OK; p->checkMinLevel = v; }
    P5Send( this, EGS_PARTY_CHANGE_CHECK_MIN_LEVEL_ACK, ack );
    if( ack.m_iOK == P5_NET_OK )
        P5BroadcastParty( p, EGS_PARTY_CHANGE_CHECK_MIN_LEVEL_NOT, v );
}

void Session::HandleChangePartyType( KEvent& ev )
{
    if( !CheckState( "CHANGE_PARTY_TYPE", { GS_S_FIELD_MAP, GS_S_ROOM } ) )
        return;
    KSerializer ks;
    ks.BeginReading( &ev.m_kbuff );
    KPartyInfo req{};
    if( !ks.Get( req ) ) { ks.EndReading(); return; }
    ks.EndReading();

    auto& pm = PartyManager::Get();
    std::lock_guard<std::recursive_mutex> lk( pm.Mutex() );
    Party* p = GetParty();
    PartyMember* me = ( p != nullptr ) ? p->Find( m_charUID ) : nullptr;
    KPacketOK ack{};
    if( me == nullptr )      ack.m_iOK = P5_ERR_PARTY_00;
    else if( !me->host )     ack.m_iOK = P5_ERR_PARTY_26;
    else
    {
        ack.m_iOK = P5_NET_OK;
        p->Info().m_cPartyType      = req.m_cPartyType;
        p->Info().m_iDungeonID      = req.m_iDungeonID;
        p->Info().m_DifficultyLevel = req.m_DifficultyLevel;
        p->Info().m_cDungeonMode    = req.m_cDungeonMode;
    }
    P5Send( this, EGS_CHANGE_PARTY_TYPE_ACK, ack );
    if( ack.m_iOK != P5_NET_OK )
        return;

    KEGS_CHANGE_PARTY_TYPE_NOT notPkt{};
    notPkt.m_kPartyInfo = p->Info();
    P5BroadcastParty( p, EGS_CHANGE_PARTY_TYPE_NOT, notPkt );
}

// ---- personal trade (GSUserTrade.cpp) -------------------------------------
// Full ED transfer; item offers are accepted + broadcast but change nothing
// (no item DB yet -- PORTING.md Phase 5 deviation).

void Session::HandleRequestTrade( KEvent& ev )
{
    if( !CheckState( "REQUEST_TRADE", { GS_S_FIELD_MAP, GS_S_ROOM } ) )
        return;
    KSerializer ks;
    ks.BeginReading( &ev.m_kbuff );
    KEGS_REQUEST_TRADE_REQ req{};
    if( !ks.Get( req ) ) { ks.EndReading(); return; }
    ks.EndReading();

    KEGS_REQUEST_TRADE_ACK ack{};
    if( m_tradeUID != 0 || req.m_iUnitUID <= 0 )
    {
        ack.m_iOK = P5_ERR_TRADE_00;
        P5Send( this, EGS_REQUEST_TRADE_ACK, ack );
        return;
    }
    if( req.m_iUnitUID == m_charUID )   // source: self target -> ERR_TRADE_13
    {
        ack.m_iOK = P5_ERR_TRADE_13;
        P5Send( this, EGS_REQUEST_TRADE_ACK, ack );
        return;
    }
    Session* target = FindByCharUID( req.m_iUnitUID );
    if( target == nullptr ||
        ( target->m_state != GS_S_FIELD_MAP && target->m_state != GS_S_ROOM ) )
    {
        ack.m_iOK = P5_ERR_TRADE_00;
        P5Send( this, EGS_REQUEST_TRADE_ACK, ack );
        return;
    }
    if( target->m_tradeUID != 0 )
    {
        ack.m_iOK = P5_NOT_TRADE_REPLY_01;
        P5Send( this, EGS_REQUEST_TRADE_ACK, ack );
        return;
    }

    target->m_tradeReqFrom = m_charUID;

    ack.m_iOK          = P5_NET_OK;
    ack.m_iUnitUID     = target->m_charUID;
    ack.m_wstrNickName = target->m_charName;
    P5Send( this, EGS_REQUEST_TRADE_ACK, ack );

    KEGS_REQUEST_TRADE_NOT notPkt{};
    notPkt.m_iSenderUID     = m_charUID;
    notPkt.m_wstrSenderNickName = m_charName;
    P5Send( target, EGS_REQUEST_TRADE_NOT, notPkt );
    fprintf( stderr, "[sess %llu] REQUEST_TRADE -> %lld\n",
             (unsigned long long)m_id, (long long)target->m_charUID );
}

// X2UIPersonalTrade.cpp:1690 -- m_iReceiverUID carries the INVITER's uid.
void Session::HandleTradeReply( KEvent& ev )
{
    if( !CheckState( "TRADE_REPLY", { GS_S_FIELD_MAP, GS_S_ROOM } ) )
        return;
    KSerializer ks;
    ks.BeginReading( &ev.m_kbuff );
    KEGS_REQUEST_TRADE_REPLY_NOT req{};
    if( !ks.Get( req ) ) { ks.EndReading(); return; }
    ks.EndReading();

    // pending request lives on the RECEIVER (set by HandleRequestTrade)
    Session* inviter = FindByCharUID( req.m_iReceiverUID );
    if( inviter == nullptr || m_tradeReqFrom != req.m_iReceiverUID )
    {
        fprintf( stderr, "[sess %llu] TRADE_REPLY stale inviter=%lld (pending=%lld)\n",
                 (unsigned long long)m_id, (long long)req.m_iReceiverUID,
                 (long long)m_tradeReqFrom );
        return;
    }
    m_tradeReqFrom = 0;

    if( !req.m_bAccept )
    {
        KEGS_REQUEST_TRADE_DENY_NOT deny{};
        deny.m_iOK     = P5_NOT_TRADE_REPLY_02;
        deny.m_iUnitUID = m_charUID;
        P5Send( inviter, EGS_REQUEST_TRADE_DENY_NOT, deny );
        fprintf( stderr, "[sess %llu] TRADE_REPLY declined\n",
                 (unsigned long long)m_id );
        return;
    }
    if( inviter->m_tradeUID != 0 || m_tradeUID != 0 ||
        inviter->m_state == GS_S_INIT || m_state == GS_S_INIT )
    {
        KEGS_REQUEST_TRADE_DENY_NOT deny{};
        deny.m_iOK     = P5_NOT_TRADE_REPLY_01;
        deny.m_iUnitUID = m_charUID;
        P5Send( inviter, EGS_REQUEST_TRADE_DENY_NOT, deny );
        return;
    }

    auto& tm = TradeManager::Get();
    std::lock_guard<std::recursive_mutex> lk( tm.Mutex() );

    TradeSide a{};
    a.sessionID  = static_cast<int64_t>( inviter->m_id );
    a.unitUID    = inviter->m_charUID;
    a.accountUID = inviter->m_accountUid;
    a.nick       = inviter->m_charName;
    TradeSide b{};
    b.sessionID  = static_cast<int64_t>( m_id );
    b.unitUID    = m_charUID;
    b.accountUID = m_accountUid;
    b.nick       = m_charName;

    const uint64_t tradeUID = tm.Create( a, b );
    inviter->m_tradeUID = tradeUID;
    m_tradeUID = tradeUID;

    KEGS_CREATE_TRADE_NOT create{};
    create.m_iTradeUID = static_cast<UidType>( tradeUID );
    P5Send( inviter, EGS_CREATE_TRADE_NOT, create );
    P5Send( this, EGS_CREATE_TRADE_NOT, create );

    KEGS_TRADE_USER_INFO_NOT info{};
    {
        KTradeUserInfo ua{};
        ua.m_iGSUID     = static_cast<UidType>( inviter->m_id );
        ua.m_iUserUID   = inviter->m_accountUid;
        ua.m_iUnitUID   = inviter->m_charUID;
        ua.m_wstrNickName = inviter->m_charName;
        ua.m_iED        = 0;
        if( inviter->m_unitDB != nullptr )
        {
            UnitDB::UnitRow row;
            if( inviter->m_unitDB->GetUnit( inviter->m_charUID,
                                            inviter->m_accountUid, row ) )
                ua.m_iED = static_cast<int>( row.ed );
        }
        KTradeUserInfo ub{};
        ub.m_iGSUID     = static_cast<UidType>( m_id );
        ub.m_iUserUID   = m_accountUid;
        ub.m_iUnitUID   = m_charUID;
        ub.m_wstrNickName = m_charName;
        ub.m_iED        = 0;
        if( m_unitDB != nullptr )
        {
            UnitDB::UnitRow row;
            if( m_unitDB->GetUnit( m_charUID, m_accountUid, row ) )
                ub.m_iED = static_cast<int>( row.ed );
        }
        info.m_vecTradeUserInfo.push_back( ua );
        info.m_vecTradeUserInfo.push_back( ub );
    }
    P5Send( inviter, EGS_TRADE_USER_INFO_NOT, info );
    P5Send( this, EGS_TRADE_USER_INFO_NOT, info );
    fprintf( stderr, "[sess %llu] TRADE created uid=%llu\n",
             (unsigned long long)m_id, (unsigned long long)tradeUID );
}

void Session::HandleUpdateTradeItem( KEvent& ev )
{
    if( !CheckState( "UPDATE_TRADE_ITEM", { GS_S_FIELD_MAP, GS_S_ROOM } ) )
        return;
    KSerializer ks;
    ks.BeginReading( &ev.m_kbuff );
    KEGS_UPDATE_TRADE_ITEM_REQ req{};
    if( !ks.Get( req ) ) { ks.EndReading(); return; }
    ks.EndReading();

    auto& tm = TradeManager::Get();
    std::lock_guard<std::recursive_mutex> lk( tm.Mutex() );
    TradeSession* t = ( m_tradeUID != 0 ) ? tm.Find( m_tradeUID ) : nullptr;
    KPacketOK ack{};
    if( t == nullptr || t->BySession( static_cast<int64_t>( m_id ) ) == nullptr )
    {
        // source UPDATE_TRADE_ITEM: GetTradeUID()==0 -> ERR_TRADE_02
        // (the ED variant uses ERR_TRADE_00 for the same condition)
        ack.m_iOK = P5_ERR_TRADE_02;
        P5Send( this, EGS_UPDATE_TRADE_ITEM_ACK, ack );
        return;
    }
    ack.m_iOK = P5_NET_OK;
    P5Send( this, EGS_UPDATE_TRADE_ITEM_ACK, ack );

    TradeSide* side = t->BySession( static_cast<int64_t>( m_id ) );
    t->ResetOffers();
    side->itemOffer = ( req.m_iQuantity > 0 && !req.m_bDelete );

    KEGS_UPDATE_TRADE_ITEM_NOT notPkt{};
    notPkt.m_iUnitUID = m_charUID;
    notPkt.m_iItemUID = req.m_iItemUID;
    notPkt.m_bDelete  = req.m_bDelete;
    notPkt.m_kItemInfo = KItemInfo{};   // deviation: no item DB yet
    notPkt.m_mapOfferState = t->OfferState();
    for( int i = 0; i < 2; ++i )
        P5Send( Session::FindById( static_cast<uint64_t>( t->Side( i ).sessionID ) ),
                EGS_UPDATE_TRADE_ITEM_NOT, notPkt );
}

void Session::HandleUpdateTradeEd( KEvent& ev )
{
    if( !CheckState( "UPDATE_TRADE_ED", { GS_S_FIELD_MAP, GS_S_ROOM } ) )
        return;
    KSerializer ks;
    ks.BeginReading( &ev.m_kbuff );
    KEGS_UPDATE_TRADE_ED_REQ req{};
    if( !ks.Get( req ) ) { ks.EndReading(); return; }
    ks.EndReading();

    auto& tm = TradeManager::Get();
    std::lock_guard<std::recursive_mutex> lk( tm.Mutex() );
    TradeSession* t = ( m_tradeUID != 0 ) ? tm.Find( m_tradeUID ) : nullptr;
    KPacketOK ack{};
    // GSUserTrade.cpp:722 -- offer over UI_MAX_TRADE_ED (700000000, Enum.h:52)
    if( static_cast<int64_t>( req.m_iED ) > 700000000 )
    {
        ack.m_iOK = P5_ERR_TRADE_04;
        P5Send( this, EGS_UPDATE_TRADE_ED_ACK, ack );
        return;
    }
    if( t == nullptr || t->BySession( static_cast<int64_t>( m_id ) ) == nullptr )
    {
        ack.m_iOK = P5_ERR_TRADE_00;
        P5Send( this, EGS_UPDATE_TRADE_ED_ACK, ack );
        return;
    }
    // ED gate (GSUserTrade.cpp:560): 0 <= offer <= own balance -> ERR_TRADE_04
    UnitDB::UnitRow row{};
    if( req.m_iED < 0 || m_unitDB == nullptr ||
        !m_unitDB->GetUnit( m_charUID, m_accountUid, row ) ||
        static_cast<int64_t>( req.m_iED ) > row.ed )
    {
        ack.m_iOK = P5_ERR_TRADE_04;
        P5Send( this, EGS_UPDATE_TRADE_ED_ACK, ack );
        fprintf( stderr, "[sess %llu] UPDATE_TRADE_ED %d > %lld -> ERR_TRADE_04\n",
                 (unsigned long long)m_id, req.m_iED, (long long)row.ed );
        return;
    }
    ack.m_iOK = P5_NET_OK;
    P5Send( this, EGS_UPDATE_TRADE_ED_ACK, ack );

    TradeSide* side = t->BySession( static_cast<int64_t>( m_id ) );
    t->ResetOffers();
    side->edOffer = req.m_iED;

    KEGS_UPDATE_TRADE_ED_NOT notPkt{};
    notPkt.m_iUnitUID = m_charUID;
    notPkt.m_iED      = req.m_iED;
    notPkt.m_mapOfferState = t->OfferState();
    for( int i = 0; i < 2; ++i )
        P5Send( Session::FindById( static_cast<uint64_t>( t->Side( i ).sessionID ) ),
                EGS_UPDATE_TRADE_ED_NOT, notPkt );
}

void Session::HandleOfferTrade( KEvent& ev )
{
    (void)ev;   // IMPL_ON_FUNC_NOPARAM
    if( !CheckState( "OFFER_TRADE", { GS_S_FIELD_MAP, GS_S_ROOM } ) )
        return;
    auto& tm = TradeManager::Get();
    std::lock_guard<std::recursive_mutex> lk( tm.Mutex() );
    TradeSession* t = ( m_tradeUID != 0 ) ? tm.Find( m_tradeUID ) : nullptr;
    KPacketOK ack{};
    if( t == nullptr || t->BySession( static_cast<int64_t>( m_id ) ) == nullptr )
    {
        ack.m_iOK = P5_ERR_TRADE_00;
        P5Send( this, EGS_OFFER_TRADE_ACK, ack );
        return;
    }
    ack.m_iOK = P5_NET_OK;
    P5Send( this, EGS_OFFER_TRADE_ACK, ack );
    t->BySession( static_cast<int64_t>( m_id ) )->offered = true;

    UidType uid = m_charUID;
    for( int i = 0; i < 2; ++i )
        P5Send( Session::FindById( static_cast<uint64_t>( t->Side( i ).sessionID ) ),
                EGS_OFFER_TRADE_NOT, uid );
}

void Session::HandleApproveTrade( KEvent& ev )
{
    (void)ev;   // IMPL_ON_FUNC_NOPARAM
    if( !CheckState( "APPROVE_TRADE", { GS_S_FIELD_MAP, GS_S_ROOM } ) )
        return;
    auto& tm = TradeManager::Get();
    std::lock_guard<std::recursive_mutex> lk( tm.Mutex() );
    TradeSession* t = ( m_tradeUID != 0 ) ? tm.Find( m_tradeUID ) : nullptr;
    KPacketOK ack{};
    if( t == nullptr || t->BySession( static_cast<int64_t>( m_id ) ) == nullptr )
    {
        ack.m_iOK = P5_ERR_TRADE_00;
        P5Send( this, EGS_APPROVE_TRADE_ACK, ack );
        return;
    }
    ack.m_iOK = P5_NET_OK;
    P5Send( this, EGS_APPROVE_TRADE_ACK, ack );
    t->BySession( static_cast<int64_t>( m_id ) )->approved = true;

    UidType uid = m_charUID;
    for( int i = 0; i < 2; ++i )
        P5Send( Session::FindById( static_cast<uint64_t>( t->Side( i ).sessionID ) ),
                EGS_APPROVE_TRADE_NOT, uid );

    TradeSide& A = t->Side( 0 );
    TradeSide& B = t->Side( 1 );
    if( !A.approved || !B.approved )
        return;

    // both approved -> settle (GSUserTrade.cpp:853 EDTemp = ED - out + in)
    UnitDB::UnitRow ra{}, rb{};
    if( A.accountUID == 0 || B.accountUID == 0 || m_unitDB == nullptr ||
        !m_unitDB->GetUnit( A.unitUID, A.accountUID, ra ) ||
        !m_unitDB->GetUnit( B.unitUID, B.accountUID, rb ) )
    {
        A.approved = B.approved = false;
        fprintf( stderr, "[sess %llu] TRADE complete aborted (db read)\n",
                 (unsigned long long)m_id );
        return;
    }
    const int64_t aNew = ra.ed - A.edOffer + B.edOffer;
    const int64_t bNew = rb.ed - B.edOffer + A.edOffer;
    if( aNew < 0 || bNew < 0 )
    {
        A.approved = B.approved = false;
        fprintf( stderr, "[sess %llu] TRADE complete aborted (negative ED)\n",
                 (unsigned long long)m_id );
        return;
    }
    m_unitDB->SetUnitED( A.unitUID, A.accountUID, aNew );
    m_unitDB->SetUnitED( B.unitUID, B.accountUID, bNew );

    KEGS_TRADE_COMPLETE_NOT doneA{};
    doneA.m_vecInventorySlotInfo.clear();   // deviation: no item DB yet
    doneA.m_iED = static_cast<int>( aNew );
    KEGS_TRADE_COMPLETE_NOT doneB{};
    doneB.m_vecInventorySlotInfo.clear();
    doneB.m_iED = static_cast<int>( bNew );
    P5Send( Session::FindById( static_cast<uint64_t>( A.sessionID ) ),
            EGS_TRADE_COMPLETE_NOT, doneA );
    P5Send( Session::FindById( static_cast<uint64_t>( B.sessionID ) ),
            EGS_TRADE_COMPLETE_NOT, doneB );

    Session* sa = Session::FindById( static_cast<uint64_t>( A.sessionID ) );
    Session* sb = Session::FindById( static_cast<uint64_t>( B.sessionID ) );
    if( sa != nullptr ) sa->m_tradeUID = 0;
    if( sb != nullptr ) sb->m_tradeUID = 0;
    const uint64_t tradeUID = m_tradeUID;
    m_tradeUID = 0;
    tm.Destroy( tradeUID );
    fprintf( stderr, "[sess %llu] TRADE complete A=%lld(+%lld-%lld) B=%lld\n",
             (unsigned long long)m_id, (long long)aNew,
             (long long)B.edOffer, (long long)A.edOffer, (long long)bNew );
}

// BREAK_TRADE: ACK to the requester, KPacketReason NOT to the peer; both
// sides drop the trade (Close() uses DoBreakTrade directly).
void Session::DoBreakTrade( int reason, bool notifyPeer )
{
    if( m_tradeUID == 0 )
        return;
    auto& tm = TradeManager::Get();
    std::lock_guard<std::recursive_mutex> lk( tm.Mutex() );
    TradeSession* t = tm.Find( m_tradeUID );
    m_tradeUID = 0;
    if( t == nullptr )
        return;

    TradeSide* side = t->BySession( static_cast<int64_t>( m_id ) );
    TradeSide* peer = ( side != nullptr ) ? t->Other( side ) : &t->Side( 1 );
    Session* peerS = Session::FindById( static_cast<uint64_t>( peer->sessionID ) );
    if( notifyPeer && peerS != nullptr && peerS != this )
    {
        KPacketReason r{};
        r.m_iReason = reason;
        P5Send( peerS, EGS_BREAK_TRADE_NOT, r );
    }
    if( peerS != nullptr )
        peerS->m_tradeUID = 0;
    tm.Destroy( t->UID() );
    fprintf( stderr, "[sess %llu] BREAK_TRADE reason=%d\n",
             (unsigned long long)m_id, reason );
}

void Session::HandleBreakTrade( KEvent& ev )
{
    KSerializer ks;
    ks.BeginReading( &ev.m_kbuff );
    KPacketReason req{};
    if( !ks.Get( req ) ) { ks.EndReading(); return; }
    ks.EndReading();

    KPacketOK ack{};
    if( m_tradeUID == 0 )               // GSUserTrade.cpp: GetTradeUID()==0
    {
        ack.m_iOK = P5_ERR_TRADE_01;    // ERR_TRADE_01: not in a trade
        P5Send( this, EGS_BREAK_TRADE_ACK, ack );
        return;
    }
    ack.m_iOK = P5_NET_OK;
    P5Send( this, EGS_BREAK_TRADE_ACK, ack );
    DoBreakTrade( req.m_iReason, true );
}

// ---- room list / pvp channel list / pvp room invite (GSUserRoomCommon /
// GSUserPvp) ---------------------------------------------------------------

// GSUserRoomCommon.cpp:1634 EGS_ROOM_LIST_REQ -- original pages the user's
// CURRENT channel list (GetRoomListID() > 0, RoomListManager GetRoomInfoPage
// per RLT template from RoomListData.lua); listID 0 = no lobby -> empty ACK
// with zero pages. Per-type filter: PGT_TEAM/DEATH/SURVIVAL (0/1/2) pages
// that bucket, anything else pages all of the list's rooms (PVPList.cpp:322).
// Only RT_PVP rooms are listed (dungeon/party rooms never join a PVP list).
void Session::HandleRoomList( KEvent& ev )
{
    if( !CheckState( "ROOM_LIST", { GS_S_FIELD_MAP } ) )
        return;
    KSerializer ks;
    ks.BeginReading( &ev.m_kbuff );
    KEGS_ROOM_LIST_REQ req{};
    if( !ks.Get( req ) ) { ks.EndReading(); return; }
    ks.EndReading();

    static constexpr unsigned int kPageNum = 12;   // RoomListManager.h:15

    KEGS_ROOM_LIST_ACK ack{};
    ack.m_iOK = P5_NET_OK;

    if( m_roomListID == 0 )
    {
        // source: GetRoomInfoPage(listID==0, ...) == false -> ERR_UNKNOWN
        ack.m_iOK = 1;                  // ERR_UNKNOWN
        P5Send( this, EGS_ROOM_LIST_ACK, ack );
        fprintf( stderr, "[sess %llu] ROOM_LIST: no channel list selected\n",
                 (unsigned long long)m_id );
        return;
    }

    std::vector<KRoomInfo> rooms;
    for( Room* r : RoomManager::Get().Snapshot() )
    {
        const KRoomInfo& info = r->Info();
        if( info.m_RoomType != 0 /* RT_PVP */ ) continue;
        if( info.m_uiRoomListID != m_roomListID ) continue;
        if( req.m_cPVPGameType >= 0 && req.m_cPVPGameType <= 2 &&
            info.m_PVPGameType != req.m_cPVPGameType )
            continue;
        rooms.push_back( info );
    }

    unsigned int total = static_cast<unsigned int>( rooms.size() ) / kPageNum;
    if( total == 0 )
        total = 1;
    if( ( rooms.size() % kPageNum ) > 0 && rooms.size() > kPageNum )
        ++total;
    unsigned int view = req.m_nViewPage;
    if( view < 1 ) view = 1;
    if( view > total ) view = total;

    ack.m_nTotalPage = total;
    ack.m_nViewPage  = view;
    const size_t begin = kPageNum * ( view - 1 );
    for( size_t i = begin; i < begin + kPageNum && i < rooms.size(); ++i )
        ack.m_vRoomInfo.push_back( rooms[i] );
    P5Send( this, EGS_ROOM_LIST_ACK, ack );
    fprintf( stderr, "[sess %llu] ROOM_LIST list=%u type=%d page=%u/%u rooms=%zu\n",
             (unsigned long long)m_id, m_roomListID,
             (int)req.m_cPVPGameType, view, total, rooms.size() );
}

// GSUserPvp.cpp:40 EGS_OPEN_PVP_ROOM_LIST_REQ (noparam). Level gate
// PE_PVP_LIMIT_LEVEL = 3 -> ERR_ROOM_LIST_03 (51). Channel set from
// RoomListData.lua templates (RoomListManager::OpenPVPRoomList:65): the
// loop pushes PCC_PLAY (id5; TOURNAMENT id4 needs the event manager and is
// skipped, RLT_PVP lists are not lobby channels), then the FREE channel
// (id3) is always appended and becomes m_iConnectChannelID + the session's
// current list. Side effects on success: leave field + party (original
// SendLeaveField / SendLeaveParty).
void Session::HandleOpenPvpRoomList( KEvent& ev )
{
    (void)ev;
    if( !CheckState( "OPEN_PVP_ROOM_LIST", { GS_S_FIELD_MAP } ) )
        return;

    if( m_charLevel < 3 )
    {
        KEGS_OPEN_PVP_ROOM_LIST_ACK ack{};
        ack.m_iOK = P5_ERR_ROOM_LIST_03;
        ack.m_iConnectChannelID = 0;
        P5Send( this, EGS_OPEN_PVP_ROOM_LIST_ACK, ack );
        fprintf( stderr, "[sess %llu] OPEN_PVP_ROOM_LIST level %d < 3\n",
                 (unsigned long long)m_id, m_charLevel );
        return;
    }

    KEGS_OPEN_PVP_ROOM_LIST_ACK ack{};
    ack.m_iOK = P5_NET_OK;

    // PLAY channel first (lua id CTI_PVP+2 = 5), then FREE (id CTI_PVP = 3)
    auto push = [&ack]( const RoomListTempl& t ) {
        KPVPChannelInfo ch{};
        ch.m_iChannelID       = (int)t.id;
        ch.m_cPVPChannelClass = (char)t.pvpClass;
        ch.m_iMinRating       = t.minVS;
        ch.m_iMaxRating       = t.maxVS;
        ack.m_vecChannel.push_back( ch );
    };
    if( const RoomListTempl* play = FindRoomListTempl( 5 ) ) push( *play );
    if( const RoomListTempl* freeCh = FindRoomListTempl( 3 ) )
    {
        push( *freeCh );
        ack.m_iConnectChannelID = (unsigned int)freeCh->id;  // 3
        m_roomListID = freeCh->id;                           // SetRoomListID
    }

    // original end_proc side effects (GSUserPvp.cpp:64-70)
    FieldLeave();
    DoLeaveParty( 0 );

    P5Send( this, EGS_OPEN_PVP_ROOM_LIST_ACK, ack );
    fprintf( stderr, "[sess %llu] OPEN_PVP_ROOM_LIST channels=%zu connect=%u listID=%u\n",
             (unsigned long long)m_id, ack.m_vecChannel.size(),
             ack.m_iConnectChannelID, m_roomListID );
}

// GSUserPvp.cpp:85 EGS_CHANGE_PVP_ROOM_LIST_REQ (payload = UINT channel id)
// -> RoomListManager::ChangePVPRoomList:180: target must be an RLT_PVP /
// RLT_FREE_PVP template whose class is FREE/PLAY/TOURNAMENT (else
// ERR_CHANNEL_04=43), the user's CURRENT list must exist (else
// ERR_CHANNEL_02=42), TOURNAMENT needs the event (else ERR_CHANNEL_09=47).
void Session::HandleChangePvpRoomList( KEvent& ev )
{
    if( !CheckState( "CHANGE_PVP_ROOM_LIST", { GS_S_FIELD_MAP } ) )
        return;
    KSerializer ks;
    ks.BeginReading( &ev.m_kbuff );
    unsigned int channelID = 0;
    if( !ks.Get( channelID ) ) { ks.EndReading(); return; }
    ks.EndReading();

    KPacketOK ack{};
    ack.m_iOK = P5_NET_OK;

    const RoomListTempl* target = FindRoomListTempl( channelID );
    if( target == nullptr ||
        ( target->type != RLT_PVP_T && target->type != RLT_FREE_PVP_T ) )
    {
        ack.m_iOK = P5_ERR_CHANNEL_04;
    }
    else if( target->pvpClass != 9  /*PCC_FREE*/ &&
             target->pvpClass != 11 /*PCC_PLAY*/ &&
             target->pvpClass != 10 /*PCC_TOURNAMENT*/ )
    {
        ack.m_iOK = P5_ERR_CHANNEL_04;   // non-lobby channel classes
    }
    else if( FindRoomListTempl( m_roomListID ) == nullptr )
    {
        ack.m_iOK = P5_ERR_CHANNEL_02;   // current list invalid (no OPEN yet)
    }
    else if( target->pvpClass == 10 /*PCC_TOURNAMENT*/ )
    {
        ack.m_iOK = P5_ERR_CHANNEL_09;   // no tournament event manager
    }

    if( ack.m_iOK == P5_NET_OK )
        m_roomListID = channelID;

    P5Send( this, EGS_CHANGE_PVP_ROOM_LIST_ACK, ack );
    fprintf( stderr, "[sess %llu] CHANGE_PVP_ROOM_LIST channel=%u -> iOK=%d listID=%u\n",
             (unsigned long long)m_id, channelID, ack.m_iOK, m_roomListID );
}

// GSUserPvp.cpp:100 EGS_INVITE_PVP_ROOM_REQ -- in-process stand-in for the
// original's LoginServer hop; the target filter (S_FIELD_MAP / S_ROOM)
// replaces CUS_PVP_LOBBY / CUS_PVP_WAIT (unit states not modeled yet).
void Session::HandleInvitePvpRoom( KEvent& ev )
{
    if( !CheckState( "INVITE_PVP_ROOM", { GS_S_ROOM } ) )
        return;

    KEGS_INVITE_PVP_ROOM_ACK ack{};
    Room* room = GetRoom();
    if( room == nullptr || room->Info().m_RoomType != 0 /* RT_PVP */ )
    {
        ack.m_iOK = P5_ERR_ROOM_43;
        P5Send( this, EGS_INVITE_PVP_ROOM_ACK, ack );
        return;
    }

    KSerializer ks;
    ks.BeginReading( &ev.m_kbuff );
    KEGS_INVITE_PVP_ROOM_REQ req{};
    if( !ks.Get( req ) ) { ks.EndReading(); return; }
    ks.EndReading();

    Session* target = FindByCharUID( req.m_iUnitUID );
    if( target == nullptr )
    {
        ack.m_iOK = P5_ERR_SEARCH_UNIT_04;
        ack.m_wstrNickName = L"";
        P5Send( this, EGS_INVITE_PVP_ROOM_ACK, ack );
        return;
    }

    ack.m_iOK = P5_NET_OK;
    ack.m_wstrNickName = target->m_charName;
    P5Send( this, EGS_INVITE_PVP_ROOM_ACK, ack );

    if( target->m_state == GS_S_FIELD_MAP || target->m_state == GS_S_ROOM )
    {
        KEGS_INVITE_PVP_ROOM_NOT notPkt{};
        notPkt.m_wstrNickName = m_charName;
        notPkt.m_kRoomInfo    = room->Info();
        P5Send( target, EGS_INVITE_PVP_ROOM_NOT, notPkt );
    }
    fprintf( stderr, "[sess %llu] INVITE_PVP_ROOM -> %lld\n",
             (unsigned long long)m_id, (long long)req.m_iUnitUID );
}

// ---- registry helpers -----------------------------------------------------

Session* Session::FindByCharUID( int64_t charUID )
{
    if( charUID <= 0 )
        return nullptr;
    std::lock_guard<std::mutex> lk( s_charRegMutex );
    auto it = s_byCharUID.find( charUID );
    return ( it == s_byCharUID.end() ) ? nullptr : it->second;
}

void Session::RegisterCharUID()
{
    if( m_charUID <= 0 )
        return;
    std::lock_guard<std::mutex> lk( s_charRegMutex );
    s_byCharUID[m_charUID] = this;
}

void Session::UnregisterCharUID()
{
    if( m_charUID <= 0 )
        return;
    std::lock_guard<std::mutex> lk( s_charRegMutex );
    auto it = s_byCharUID.find( m_charUID );
    if( it != s_byCharUID.end() && it->second == this )
        s_byCharUID.erase( it );
}

Party* Session::GetParty()
{
    if( m_partyUID == 0 )
        return nullptr;
    return PartyManager::Get().Find( m_partyUID );
}

void Session::SendToPartyPeers( KEvent& ev, bool includeSelf )
{
    Party* p = GetParty();
    if( p == nullptr )
        return;
    for( const auto& m : p->Members() )
    {
        if( !includeSelf && m.sessionID == static_cast<int64_t>( m_id ) )
            continue;
        Session* peer = Session::FindById( static_cast<uint64_t>( m.sessionID ) );
        if( peer != nullptr )
            peer->SendEvent( ev );
    }
}
