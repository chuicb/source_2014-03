// Phase 4 -- in-process Room (single dungeon run), mirroring the CenterServer
// KRoom/KDungeonRoom + KRoomFSM subset used by the solo-run chain.  The GS
// side (session.cpp) plays the role of GSUserRoomCommon/GSUserDungeon: every
// EGS_* handler validates against the session FSM, mutates the Room here and
// serializes the reply itself (the original's ERM_* relays are in-process
// calls instead -- PORTING.md Phase 4).
#pragma once

#include <cstdint>
#include <cstdlib>
#include <mutex>
#include <string>
#include <unordered_map>
#include <vector>
#include <chrono>
#include <map>
#include <set>

#include "wire4.h"

// KncWX2Server/Common/Room/RoomFSMState_def.h verified ordinals
enum RoomFsmState : int
{
    RS_ZERO = 0,
    RS_INIT = 1,
    RS_CLOSE = 2,
    RS_WAIT = 3,
    RS_TIME_COUNT = 4,
    RS_LOAD = 5,
    RS_PLAY = 6,
    RS_RESULT = 7,
    RS_RETURN_TO_FIELD = 8,
    RS_WAIT_FOR_DEFENCE = 9,
};

// X2Lib/X2Room.h + Common/X2Data/XSLRoom.h SLOT_STATE (SS_EMPTY = 1 ...)
enum SlotState : int
{
    SS_EMPTY_V = 1,
    SS_CLOSE_V = 2,
    SS_WAIT_V = 3,
    SS_LOADING_V = 4,
    SS_PLAY_V = 5,
};

// CXSLRoom::TEAM_NUM
enum TeamNum : int
{
    TN_NONE_V = -1,
    TN_RED_V = 0,
    TN_BLUE_V = 1,
    TN_MONSTER_V = 2,
};

// CXSLDungeonSubStage::CLEAR_TYPE (server XSLDungeonSubStage.h:15)
enum ClearType : int
{
    CT_SUB_STAGE_V = 0,
    CT_STAGE_V = 1,
    CT_STAGE_FORCE_V = 2,
    CT_GAME_V = 3,
    CT_FAILURE_V = 4,
    CT_STAGE_SECRET_V = 5,
};

struct RoomSlot
{
    KRoomSlotInfo wire{};          // exact wire slot (sent to the client)
    int64_t       sessionID = 0;   // in-process Session* id (0 = free)
    int64_t       charUID = 0;
    int           loadingProgress = 0;
    bool          stageLoaded = false;   // IsAllPlayerStageLoaded tracking
};

// One progression edge from the dungeon script (Dungeon_El_Forest_Gate_Normal):
// CLEAR_COND{i} + (stage, sub) -> NextStageData {clearType, stage, sub, rate}
struct NextStageEdge
{
    int clearType;
    int stage;
    int sub;
    int rate;
};

class Room
{
public:
    static constexpr int kMaxSlots = 4;

    Room( uint64_t uid, KRoomInfo info );

    uint64_t UID() const { return m_uid; }
    int      State() const { return m_state; }
    const KRoomInfo& Info() const { return m_info; }
    KRoomInfo& MutableInfo() { return m_info; }
    int      DungeonIDAndDiff() const;   // m_iDungeonID + m_DifficultyLevel

    // ---- membership -------------------------------------------------------
    // Enter: first occupant becomes host (RoomUserManager.cpp:702).  Returns
    // slot index or -1 when full.  `ui` is the caller-filled KRoomUserInfo.
    int  Enter( int64_t sessionID, int64_t charUID, const KRoomUserInfo& ui );
    // Leave: clears the slot; returns true when the room became empty.
    bool Leave( int64_t sessionID );
    int  SlotOf( int64_t sessionID ) const;
    int  Occupied() const;
    bool IsHost( int slot ) const;
    int  HostSlot() const;
    bool AllOccupiedReady() const;       // IsAllPlayerReady (host exempt)
    void SetReady( int64_t sessionID, bool ready );  // ERM_CHANGE_READY slot flip
    std::vector<KRoomSlotInfo> SlotWireList() const;
    std::vector<int64_t> SessionIDs() const;

    // ---- FSM transitions (mirror ERM_ handler effects) --------------------
    // ERM_OPEN_DUNGEON_ROOM: INIT -> WAIT after creator enters.
    void Opened() { m_state = RS_WAIT; m_info.m_RoomState = (char)RS_WAIT; }
    // ERM_STATE_CHANGE_GAME_START (S_WAIT + host + all ready): WAIT -> LOAD.
    // Returns false when the gate fails (caller answers ERR_ROOM_10).
    bool StartGame();
    // CheckAllPlayerFinishLoading (Room.cpp:613): LOAD -> PLAY.
    // Returns true when the transition happened.
    bool AllLoaded( int slot );          // mark slot loaded + maybe transition
    bool IsAllStageLoaded() const;
    void ResetStageLoaded();
    // ERM_END_GAME (S_PLAY + host): PLAY -> RESULT (KRoom::EndPlay).
    void EndPlay( int winTeam );
    // KRoom::EndGame: RESULT -> WAIT (used after the result screen).
    void EndGameToWait() { m_state = RS_WAIT; m_info.m_RoomState = (char)RS_WAIT; }

    // ---- loading progress (GSUserRoomCommon SetLoadingProgress) -----------
    // Returns: 0 = still loading, 1 = progress updated (NOT to broadcast),
    //          2 = all loaded -> PLAY transition fired.
    int  SetLoadingProgress( int slot, int progress );

    // ---- dungeon run bookkeeping -----------------------------------------
    void SetStage( int stageID )          { m_stage = stageID; m_subStage = -1; }
    int  Stage() const                    { return m_stage; }
    void SetSubStage( int sub )           { m_subStage = sub; }
    int  SubStage() const                 { return m_subStage; }

    // Progression lookup -- real dungeon-script data for 30040 (tools/data/
    // Dungeon_El_Forest_Gate_Normal.declua); falls back to CT_GAME when the
    // dungeon is unknown (mirrors GetNextStage failure -> dungeon end).
    NextStageEdge NextStage( int stage, int sub, int cond ) const;

    // NPC uid allocator (DungeonMonsterManager::CreateMonster placeholder:
    // per-room counter starting at 1; solo run never collides with the
    // player uid space).
    int AllocNpcUID() { return m_nextNpcUID++; }

    // Result bookkeeping: win team decided by client's END_GAME request
    // (solo: TN_RED on clear, TN_MONSTER on wipe -- DecideWinTeam reads the
    // end-game reason server-side; we echo the request).
    int  WinTeam() const { return m_winTeam; }

    // ---- Phase 4b settlement bookkeeping (ResultProcess/DungeonRoom) -----
    struct NpcSpawn
    {
        int  npcID   = 0;
        int  level   = 0;
        int  grade   = 0;    // CXSLUnitManager::MONSTER_GRADE
        bool attrib  = false; // m_bAttributeNpc
        bool active  = false;
        bool noDrop  = false;
    };
    // NPC_CREATE: remember every spawn (uid -> templet data) for the
    // die-time EXP / monster-weight lookups.
    void AddNpc( int uid, const NpcSpawn& s ) { m_npcs[uid] = s; }
    const NpcSpawn* FindNpc( int uid ) const
    {
        auto it = m_npcs.find( uid );
        return it == m_npcs.end() ? nullptr : &it->second;
    }
    // NPC_DIE bookkeeping (DungeonMonsterManager): forgetting the spawn
    // records the death (absence == dead for the substage check); the
    // rank weight only grows on the drop-die path.
    void KillNpc( int uid )            { m_npcs.erase( uid ); }
    void AddMonsterWeight( long long typeFactor )
    {
        m_monsterWght += typeFactor;
    }
    long long MonsterWeight() const { return m_monsterWght; }

    // ---- Phase 4c: per-substage NPC registry ----------------------------
    // DungeonMonsterManager::InsertSubStageNpcList (DungeonRoom.cpp:4133,
    // called from STAGE_LOAD): boss / middle-boss / active-normal uid sets
    // per (stage, substage). IsAllSubStageNpcDie ports
    // DungeonMonsterManager.cpp:157 -- KILLALLNPC_CHECK validates them.
    struct SubStageNpcSet
    {
        std::set<int> boss;     // MG_BOSS_NPC
        std::set<int> mid;      // MG_MIDDLE_BOSS_NPC (tracked, not checked)
        std::set<int> normal;   // active non-boss NPCs
    };
    void RegisterSubStageNpc( int stage, int sub, int uid, int grade,
                              bool active )
    {
        SubStageNpcSet& s = m_subNpcs[{ stage, sub }];
        if( grade == 1 )         s.boss.insert( uid );    // MG_BOSS_NPC
        else if( grade == 2 )     s.mid.insert( uid );     // MG_MIDDLE_BOSS
        else if( active )         s.normal.insert( uid );
    }
    // true = every NPC the script put in the current substage is dead.
    // No registration -> false (original "hack?" path); dungeons without
    // stage data never register -> caller skips the check (see
    // Session::HandleKillAllNpcCheck).
    bool IsAllSubStageNpcDie( int stage, int sub ) const
    {
        auto it = m_subNpcs.find( { stage, sub } );
        if( it == m_subNpcs.end() )
            return false;
        const SubStageNpcSet& s = it->second;
        const std::set<int>& check = s.boss.empty() ? s.normal : s.boss;
        for( int uid : check )
            if( m_npcs.count( uid ) != 0 )
                return false;    // still alive
        return true;
    }

    // relative-monster-level base: GetAverageUserLevelAtDungeonStart
    // (DungeonRoom STAGE_LOAD) -- snapshot at GAME_START.
    void SetAvgLevel( int lv )   { m_avgLevel = lv; }
    int  AvgLevel() const        { return m_avgLevel; }

    // Play clock: PLAY transition -> END_GAME (nTotalPlayTime seconds).
    void MarkPlayStart();
    void MarkPlayEnd();               // called from EndPlay
    int  PlaySec() const { return m_playSec; }

    // ---- Phase 9: ground drops (KDungeonRoom m_mapDropItem + ------------
    // CreateItemProcess; uid allocator m_nDropItemUID starts at 1)
    struct DropItem
    {
        int  itemID = 0;
        bool isGP   = false;    // ED-coin drop (CreateItemProcess bIsGP)
        int  ed     = 0;        // per-coin ED when isGP
        bool got    = false;    // ITEM_DATA.m_bIsGet
        char enchant = 0;       // SERV_ENCHANT_ITEM_DROP_EVENT
    };
    // Allocate the next drop uid, register it, and fill the KDropItemData
    // scatter fields exactly like CreateItemProcess (rand left/speed).
    int CreateDrop( const DropItem& d, bool& bLeft, float& speed )
    {
        const int uid = m_nextDropUID++;
        m_drops[uid] = d;
        bLeft = ( rand() % 2 ) == 1;
        speed = (float)( rand() % 800 ) + 1.0f;
        return uid;
    }
    const DropItem* FindDrop( int uid ) const
    {
        auto it = m_drops.find( uid );
        return it == m_drops.end() ? nullptr : &it->second;
    }
    // ITEM_DATA.m_bIsGet flip; false when missing or already picked.
    bool MarkDropGot( int uid )
    {
        auto it = m_drops.find( uid );
        if( it == m_drops.end() || it->second.got ) return false;
        it->second.got = true;
        return true;
    }
    void ClearDrops() { m_drops.clear(); m_nextDropUID = 1; }

    // Settlement handshake: END_GAME clears every report flag; each
    // MY_USER_UNIT_INFO marks its sender; when all occupied slots have
    // reported, the caller runs Result_DUNGEON + RESULT_DATA.
    void BeginSettlement()
    {
        m_reported.clear();
        m_settled = false;
    }
    bool MarkReported( int64_t sessionID )
    {
        m_reported.insert( sessionID );
        for( int i = 0; i < kMaxSlots; ++i )
            if( m_slots[i].sessionID != 0 &&
                m_reported.count( m_slots[i].sessionID ) == 0 )
                return false;
        return Occupied() > 0;
    }
    bool Settled() const { return m_settled; }
    void MarkSettled() { m_settled = true; }

private:
    uint64_t  m_uid;
    KRoomInfo m_info;
    int       m_state = RS_INIT;
    RoomSlot  m_slots[kMaxSlots];
    int       m_stage = 0;
    int       m_subStage = -1;
    int       m_nextNpcUID = 1;
    int       m_winTeam = TN_RED_V;

    // Phase 4b
    std::map<int, NpcSpawn> m_npcs;
    long long m_monsterWght = 0;
    // Phase 9: ground drops (uid starts at 1, cleared per run)
    std::map<int, DropItem> m_drops;
    int m_nextDropUID = 1;
    // Phase 4c
    std::map<std::pair<int, int>, SubStageNpcSet> m_subNpcs;
    int        m_avgLevel = 0;
    std::chrono::steady_clock::time_point m_playStart{};
    bool       m_playRunning = false;
    int        m_playSec = 0;
    std::set<int64_t> m_reported;
    bool       m_settled = false;
};

// Process-wide room registry (replaces the CenterServer RoomManager for the
// in-process server; single mutex, rooms are tiny).
class RoomManager
{
public:
    static RoomManager& Get();

    uint64_t Create( const KRoomInfo& info );          // returns room uid
    Room*    Find( uint64_t uid );
    void     Destroy( uint64_t uid );
    size_t   Count();
    // Phase 5: EGS_ROOM_LIST_REQ paging (KRoomListManager snapshot).
    std::vector<Room*> Snapshot();

private:
    RoomManager() = default;
    std::mutex                          m_mutex;
    std::unordered_map<uint64_t, Room*> m_rooms;
    uint64_t                            m_nextUID = 1000;
};
