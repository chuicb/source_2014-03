// Phase 5: in-process party manager -- see party.h for source mapping.
#include "party.h"

#include <cstdio>

#include "session.h"

PartyManager& PartyManager::Get()
{
    static PartyManager inst;
    return inst;
}

uint64_t PartyManager::Create()
{
    std::lock_guard<std::recursive_mutex> lk( m_mutex );
    return m_nextUID++;
}

Party* PartyManager::Find( uint64_t uid )
{
    std::lock_guard<std::recursive_mutex> lk( m_mutex );
    auto it = m_parties.find( uid );
    return ( it == m_parties.end() ) ? nullptr : it->second;
}

Party* PartyManager::FindByUnit( int64_t unitUID )
{
    std::lock_guard<std::recursive_mutex> lk( m_mutex );
    for ( auto& kv : m_parties ) {
        if ( kv.second->Find( unitUID ) != nullptr )
            return kv.second;
    }
    return nullptr;
}

void PartyManager::Destroy( uint64_t uid )
{
    std::lock_guard<std::recursive_mutex> lk( m_mutex );
    auto it = m_parties.find( uid );
    if ( it != m_parties.end() ) {
        delete it->second;
        m_parties.erase( it );
    }
}

// Inviter already has a party OR creates one from the invite packet.
// Original: E_InvitePartyFarFieldCheckHost (GSUserNewParty.cpp:59) creates
// the party on the first invite; members are added when the candidate accepts.
Party* PartyManager::CreateWithHost( int64_t sessionID, int64_t unitUID,
                                     int unitClass, int level,
                                     const std::wstring& nick,
                                     const KCreatePartyInfo& info )
{
    std::lock_guard<std::recursive_mutex> lk( m_mutex );
    uint64_t uid = m_nextUID++;
    Party* p = new Party( uid );
    p->Info().m_iPartyUID = static_cast<UidType>( uid );
    p->Info().m_cPartyType = info.m_cPartyType;
    p->Info().m_iDungeonID = info.m_iDungeonID;
    p->Info().m_DifficultyLevel = info.m_DifficultyLevel;
    p->Info().m_cDungeonMode = info.m_cDungeonMode;
    p->Info().m_cGetItemType = info.m_cGetItemType;
    p->Info().m_bCheckLowLevel = info.m_bCheckLowLevel;
    p->Info().m_cPVPGameType = info.m_cPVPGameType;
    // party size cap: PVP party = 3, dungeon party = 4 (X2PartyManager checks)
    p->Info().m_MaxSlot =
        ( info.m_cPartyType == KPartyInfo::PT_PVP_PARTY ) ? 3 : 4;
    p->Info().m_JoinSlot = 1;

    PartyMember m;
    m.sessionID = sessionID;
    m.unitUID   = unitUID;
    m.unitClass = unitClass;
    m.level     = level;
    m.nick      = nick;
    m.host      = true;
    p->Members().push_back( m );

    m_parties[uid] = p;
    return p;
}
