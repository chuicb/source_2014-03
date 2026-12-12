#include "room.h"

#include <cstdio>

// ---------------------------------------------------------------------------
// Progression data -- extracted from the shipped client dungeon script
// (data035.kom -> Dungeon_El_Forest_Gate_Normal.lua, decompiled copy in
// rewrite/tools/data/Dungeon_El_Forest_Gate_Normal.declua):
//
//   STAGE0/SUB_STAGE0: CC_KILL_ALL_ACTIVE_NPC -> NEXT {CT_SUB_STAGE, 0, 1, 100}
//   STAGE0/SUB_STAGE1: CC_KILL_NPC_TYPE(SMALLGATE_BOSS_RED)
//                                          -> NEXT {CT_STAGE,     1, 0, 100}
//   STAGE1/SUB_STAGE0: CC_KILL_NPC_TYPE(MUSHROOM_KING)
//                                          -> NEXT {CT_GAME,      0, 0, 100}
//
// The client only ever sends clearConditionIndex for CLEAR_COND<i> (solo run:
// every sub-stage has exactly one condition, index 0).
// ---------------------------------------------------------------------------
namespace
{
struct ProgressionKey
{
    int dungeonID;
    int stage;
    int sub;
    int cond;
    bool operator==( const ProgressionKey& o ) const
    {
        return dungeonID == o.dungeonID && stage == o.stage &&
               sub == o.sub && cond == o.cond;
    }
};

struct ProgressionKeyHash
{
    size_t operator()( const ProgressionKey& k ) const
    {
        return static_cast<size_t>( k.dungeonID ) * 73856093u ^
               static_cast<size_t>( k.stage ) * 19349663u ^
               static_cast<size_t>( k.sub ) * 83492791u ^
               static_cast<size_t>( k.cond );
    }
};

const std::unordered_map<ProgressionKey, NextStageEdge, ProgressionKeyHash>&
Table()
{
    static const std::unordered_map<ProgressionKey, NextStageEdge,
                                    ProgressionKeyHash> table = {
        // DI_EL_FOREST_GATE_NORMAL = 30040 (DungeonEnum.h:38)
        { { 30040, 0, 0, 0 }, { CT_SUB_STAGE_V, 0, 1, 100 } },
        { { 30040, 0, 1, 0 }, { CT_STAGE_V,     1, 0, 100 } },
        { { 30040, 1, 0, 0 }, { CT_GAME_V,      0, 0, 100 } },
        // DI_EL_FOREST_GATE_HARD (30041) / EXPERT (30042): same layout as
        // NORMAL for the progression table (stage structure is shared by the
        // difficulty variants; NPC levels come from DungeonData).
        { { 30041, 0, 0, 0 }, { CT_SUB_STAGE_V, 0, 1, 100 } },
        { { 30041, 0, 1, 0 }, { CT_STAGE_V,     1, 0, 100 } },
        { { 30041, 1, 0, 0 }, { CT_GAME_V,      0, 0, 100 } },
        { { 30042, 0, 0, 0 }, { CT_SUB_STAGE_V, 0, 1, 100 } },
        { { 30042, 0, 1, 0 }, { CT_STAGE_V,     1, 0, 100 } },
        { { 30042, 1, 0, 0 }, { CT_GAME_V,      0, 0, 100 } },
    };
    return table;
}
}   // namespace

// ---------------------------------------------------------------------------
Room::Room( uint64_t uid, KRoomInfo info )
    : m_uid( uid ), m_info( std::move( info ) )
{
    m_info.m_RoomUID = static_cast<int>( uid );  // KRoomInfo.m_RoomUID is int
    m_info.m_RoomState = static_cast<char>( m_state );
    for( int i = 0; i < kMaxSlots; ++i )
    {
        m_slots[i].wire.m_Index = static_cast<char>( i );
        m_slots[i].wire.m_SlotState = static_cast<char>( SS_EMPTY_V );
        m_slots[i].wire.m_bHost = false;
        m_slots[i].wire.m_bReady = false;
        m_slots[i].wire.m_bPitIn = false;
        m_slots[i].wire.m_bTrade = false;
        m_slots[i].wire.m_TeamNum = TN_NONE_V;
    }
}

int Room::DungeonIDAndDiff() const
{
    return m_info.m_iDungeonID + static_cast<int>( m_info.m_DifficultyLevel );
}

int Room::Enter( int64_t sessionID, int64_t charUID, const KRoomUserInfo& ui )
{
    for( int i = 0; i < kMaxSlots; ++i )
    {
        if( m_slots[i].sessionID != 0 )
            continue;
        RoomSlot& s = m_slots[i];
        s.sessionID = sessionID;
        s.charUID = charUID;
        s.loadingProgress = 0;
        s.stageLoaded = false;
        s.wire.m_SlotState = static_cast<char>( SS_WAIT_V );
        s.wire.m_kRoomUserInfo = ui;
        s.wire.m_kRoomUserInfo.m_nUnitUID = charUID;
        // host = first occupant (RoomUserManager.cpp:702)
        if( HostSlot() < 0 )
            s.wire.m_bHost = true;
        return i;
    }
    return -1;
}

bool Room::Leave( int64_t sessionID )
{
    bool empty = true;
    int oldHost = HostSlot();
    for( int i = 0; i < kMaxSlots; ++i )
    {
        if( m_slots[i].sessionID != sessionID )
        {
            if( m_slots[i].sessionID != 0 )
                empty = false;
            continue;
        }
        m_slots[i] = RoomSlot{};
        m_slots[i].wire.m_Index = static_cast<char>( i );
        m_slots[i].wire.m_SlotState = static_cast<char>( SS_EMPTY_V );
        m_slots[i].wire.m_TeamNum = TN_NONE_V;
    }
    if( empty )
        return true;
    // if the host left, promote the lowest occupied slot (solo: none left)
    if( oldHost >= 0 && m_slots[oldHost].sessionID == 0 )
    {
        for( int i = 0; i < kMaxSlots; ++i )
        {
            if( m_slots[i].sessionID != 0 )
            {
                m_slots[i].wire.m_bHost = true;
                break;
            }
        }
    }
    return false;
}

int Room::SlotOf( int64_t sessionID ) const
{
    for( int i = 0; i < kMaxSlots; ++i )
        if( m_slots[i].sessionID == sessionID )
            return i;
    return -1;
}

int Room::Occupied() const
{
    int n = 0;
    for( int i = 0; i < kMaxSlots; ++i )
        if( m_slots[i].sessionID != 0 )
            ++n;
    return n;
}

std::vector<int64_t> Room::SessionIDs() const
{
    std::vector<int64_t> out;
    for( int i = 0; i < kMaxSlots; ++i )
        if( m_slots[i].sessionID != 0 )
            out.push_back( m_slots[i].sessionID );
    return out;
}

bool Room::IsHost( int slot ) const
{
    return slot >= 0 && slot < kMaxSlots && m_slots[slot].wire.m_bHost;
}

int Room::HostSlot() const
{
    for( int i = 0; i < kMaxSlots; ++i )
        if( m_slots[i].sessionID != 0 && m_slots[i].wire.m_bHost )
            return i;
    return -1;
}

bool Room::AllOccupiedReady() const
{
    for( int i = 0; i < kMaxSlots; ++i )
    {
        if( m_slots[i].sessionID == 0 )
            continue;
        if( m_slots[i].wire.m_bHost )
            continue;   // host does not ready up (client never sends it)
        if( !m_slots[i].wire.m_bReady )
            return false;
    }
    return true;
}

void Room::SetReady( int64_t sessionID, bool ready )
{
    const int slot = SlotOf( sessionID );
    if( slot >= 0 )
        m_slots[slot].wire.m_bReady = ready;
}

std::vector<KRoomSlotInfo> Room::SlotWireList() const
{
    std::vector<KRoomSlotInfo> out;
    for( int i = 0; i < kMaxSlots; ++i )
        if( m_slots[i].sessionID != 0 )
            out.push_back( m_slots[i].wire );
    return out;
}

bool Room::StartGame()
{
    if( m_state != RS_WAIT )
        return false;
    int host = HostSlot();
    if( host < 0 || !AllOccupiedReady() )
        return false;
    m_state = RS_LOAD;
    m_info.m_RoomState = static_cast<char>( m_state );
    for( int i = 0; i < kMaxSlots; ++i )
    {
        if( m_slots[i].sessionID == 0 )
            continue;
        m_slots[i].wire.m_SlotState = static_cast<char>( SS_LOADING_V );
        m_slots[i].loadingProgress = 0;
        m_slots[i].stageLoaded = false;
    }
    // Phase 4b: fresh run -> fresh settlement state (original resets the
    // monster manager / dungeon-unit-info per game).
    m_npcs.clear();
    m_monsterWght = 0;
    m_playSec = 0;
    m_playRunning = false;
    m_reported.clear();
    m_settled = false;
    m_subNpcs.clear();      // Phase 4c: per-run substage registry
    m_avgLevel = 0;
    ClearDrops();           // Phase 9: fresh run -> empty ground (KDungeonRoom
                            // clears m_mapDropItem per game too)
    return true;
}

int Room::SetLoadingProgress( int slot, int progress )
{
    if( slot < 0 || slot >= kMaxSlots || m_slots[slot].sessionID == 0 )
        return 0;
    if( m_state != RS_LOAD )
        return 0;   // S_PLAY -> ACK only (GSUserRoomCommon GAME_LOADING gate)
    m_slots[slot].loadingProgress = progress;
    for( int i = 0; i < kMaxSlots; ++i )
    {
        if( m_slots[i].sessionID == 0 )
            continue;
        if( m_slots[i].loadingProgress < 100 )
            return 1;   // progress not finished -> LOADING_NOT only
    }
    // all loaded -> StartPlay (Room.cpp:613 CheckAllPlayerFinishLoading)
    m_state = RS_PLAY;
    m_info.m_RoomState = static_cast<char>( m_state );
    MarkPlayStart();
    for( int i = 0; i < kMaxSlots; ++i )
        if( m_slots[i].sessionID != 0 )
            m_slots[i].wire.m_SlotState = static_cast<char>( SS_PLAY_V );
    return 2;
}

bool Room::AllLoaded( int slot )
{
    if( slot < 0 || slot >= kMaxSlots )
        return false;
    m_slots[slot].stageLoaded = true;
    return IsAllStageLoaded();
}

bool Room::IsAllStageLoaded() const
{
    for( int i = 0; i < kMaxSlots; ++i )
    {
        if( m_slots[i].sessionID == 0 )
            continue;
        if( !m_slots[i].stageLoaded )
            return false;
    }
    return Occupied() > 0;
}

void Room::ResetStageLoaded()
{
    for( int i = 0; i < kMaxSlots; ++i )
        m_slots[i].stageLoaded = false;
}

void Room::EndPlay( int winTeam )
{
    m_winTeam = winTeam;
    m_state = RS_RESULT;
    m_info.m_RoomState = static_cast<char>( m_state );
    // RoomUserManager::EndPlay leaves slots in SS_PLAY on the wire -- the
    // original does not rewrite slot states here (Room.cpp:683 EndPlay
    // broadcasts the state change inside ERM_END_GAME_NOT).
    MarkPlayEnd();
    // RESULT_DATA waits for every MY_USER_UNIT_INFO (Room gate = S_RESULT,
    // client sends it from Handler_EGS_END_GAME_NOT).
    BeginSettlement();
}

void Room::MarkPlayStart()
{
    m_playStart = std::chrono::steady_clock::now();
    m_playRunning = true;
}

void Room::MarkPlayEnd()
{
    if( m_playRunning )
    {
        const auto ms = std::chrono::duration_cast<std::chrono::milliseconds>(
            std::chrono::steady_clock::now() - m_playStart ).count();
        m_playSec = static_cast<int>( ms / 1000 );
        m_playRunning = false;
    }
}

NextStageEdge Room::NextStage( int stage, int sub, int cond ) const
{
    auto& t = Table();
    auto it = t.find( { DungeonIDAndDiff(), stage, sub, cond } );
    if( it != t.end() )
        return it->second;
    // The table is keyed by cond=0; the real client sends the actual
    // clear-condition index (KILL_ALL_ACTIVE, boss kill, ...) -- retry
    // with the canonical key before falling back.
    if( cond != 0 )
    {
        it = t.find( { DungeonIDAndDiff(), stage, sub, 0 } );
        if( it != t.end() )
            return it->second;
    }
    // GetNextStage failure path (DungeonRoom.cpp:5478): treated as dungeon
    // end -- but the original answers ERR_ROOM_51 instead.  We mirror the
    // CT_GAME fallback the room pre-computes on failure (the caller sends
    // the ACK with iOK=0 and CT_GAME so the run can finish).
    return NextStageEdge{ CT_GAME_V, -1, -1, 100 };
}

// ---------------------------------------------------------------------------
RoomManager& RoomManager::Get()
{
    static RoomManager inst;
    return inst;
}

uint64_t RoomManager::Create( const KRoomInfo& info )
{
    std::lock_guard<std::mutex> lock( m_mutex );
    uint64_t uid = m_nextUID++;
    m_rooms[uid] = new Room( uid, info );
    return uid;
}

Room* RoomManager::Find( uint64_t uid )
{
    std::lock_guard<std::mutex> lock( m_mutex );
    auto it = m_rooms.find( uid );
    return it == m_rooms.end() ? nullptr : it->second;
}

void RoomManager::Destroy( uint64_t uid )
{
    std::lock_guard<std::mutex> lock( m_mutex );
    auto it = m_rooms.find( uid );
    if( it != m_rooms.end() )
    {
        delete it->second;
        m_rooms.erase( it );
    }
}

size_t RoomManager::Count()
{
    std::lock_guard<std::mutex> lock( m_mutex );
    return m_rooms.size();
}

std::vector<Room*> RoomManager::Snapshot()
{
    std::lock_guard<std::mutex> lock( m_mutex );
    std::vector<Room*> out;
    out.reserve( m_rooms.size() );
    for( auto& kv : m_rooms )
        out.push_back( kv.second );
    return out;
}
