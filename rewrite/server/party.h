// Phase 5: in-process party (GSUserNewParty.cpp / NewPartyListManager.cpp /
// CenterServer NewCnParty.cpp equivalents -- PORTING.md Phase 5).
#pragma once

#include <cstdint>
#include <map>
#include <mutex>
#include <set>
#include <string>
#include <vector>

#include "wire5.h"   // KPartyInfo, KPartyUserInfo, KCreatePartyInfo

class Session;

struct PartyMember {
    int64_t  sessionID = 0;
    int64_t  unitUID   = 0;
    int      unitClass = 0;
    int      level     = 1;
    std::wstring nick;
    bool     host  = false;
    bool     ready = false;
};

class Party {
public:
    explicit Party( uint64_t uid ) : m_uid( uid ) {}

    uint64_t UID() const { return m_uid; }
    KPartyInfo&       Info()       { return m_info; }
    const KPartyInfo& Info() const { return m_info; }

    std::vector<PartyMember>&       Members()       { return m_members; }
    const std::vector<PartyMember>& Members() const { return m_members; }

    PartyMember* Find( int64_t unitUID ) {
        for ( auto& m : m_members )
            if ( m.unitUID == unitUID ) return &m;
        return nullptr;
    }
    PartyMember* FindBySession( int64_t sessionID ) {
        for ( auto& m : m_members )
            if ( m.sessionID == sessionID ) return &m;
        return nullptr;
    }
    int JoinedCount() const {
        int n = 0;
        for ( const auto& m : m_members ) { (void)m; ++n; }
        return n;
    }
    PartyMember* Host() {
        for ( auto& m : m_members )
            if ( m.host ) return &m;
        return m_members.empty() ? nullptr : &m_members[0];
    }

    // game-start opinion state (NewCnParty CheckAllMembersAcceptForPlay)
    enum GsState { GS_IDLE = 0, GS_OPINION };
    GsState             gsState = GS_IDLE;
    std::set<int64_t>   opinionReplied;
    std::set<int64_t>   opinionAccepted;

    // pending invite: candidate (not yet a member)
    int64_t  pendingInviteUID  = 0;   // unitUID being invited
    int64_t  pendingInviteSID  = 0;   // its session id (invitee's session)

    // last game-start request's world id (EGS_PARTY_GAME_START_REQ.m_sWorldID)
    short    startWorldID = 0;

    // party settings without a KPartyInfo wire slot (LIMIT_LEVEL /
    // CHECK_MIN_LEVEL toggles -- original keeps them in KGSParty)
    bool     limitLevel    = false;
    bool     checkMinLevel = false;

private:
    uint64_t  m_uid;
    KPartyInfo m_info;
    std::vector<PartyMember> m_members;
};

class PartyManager {
public:
    static PartyManager& Get();

    // Coarse lock: handlers hold it across read-modify-send (small scale).
    std::recursive_mutex& Mutex() { return m_mutex; }

    uint64_t Create();
    Party*   Find( uint64_t uid );
    Party*   FindByUnit( int64_t unitUID );
    void     Destroy( uint64_t uid );
    // host identity passed by value (Session members are private)
    Party*   CreateWithHost( int64_t sessionID, int64_t unitUID, int unitClass,
                             int level, const std::wstring& nick,
                             const KCreatePartyInfo& info );

private:
    PartyManager() = default;
    std::recursive_mutex        m_mutex;
    std::map<uint64_t, Party*>  m_parties;
    uint64_t                    m_nextUID = 1;
};
