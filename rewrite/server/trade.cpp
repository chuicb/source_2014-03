// Phase 5: in-process personal trade manager -- see trade.h.
#include "trade.h"

TradeManager& TradeManager::Get()
{
    static TradeManager inst;
    return inst;
}

uint64_t TradeManager::Create( const TradeSide& a, const TradeSide& b )
{
    std::lock_guard<std::recursive_mutex> lk( m_mutex );
    uint64_t uid = m_nextUID++;
    m_sessions[uid] = new TradeSession( uid, a, b );
    return uid;
}

TradeSession* TradeManager::Find( uint64_t uid )
{
    std::lock_guard<std::recursive_mutex> lk( m_mutex );
    auto it = m_sessions.find( uid );
    return ( it == m_sessions.end() ) ? nullptr : it->second;
}

TradeSession* TradeManager::FindByUnit( int64_t unitUID )
{
    std::lock_guard<std::recursive_mutex> lk( m_mutex );
    for ( auto& kv : m_sessions ) {
        if ( kv.second->ByUnit( unitUID ) != nullptr )
            return kv.second;
    }
    return nullptr;
}

void TradeManager::Destroy( uint64_t uid )
{
    std::lock_guard<std::recursive_mutex> lk( m_mutex );
    auto it = m_sessions.find( uid );
    if ( it != m_sessions.end() ) {
        delete it->second;
        m_sessions.erase( it );
    }
}
