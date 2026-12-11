// Phase 5: in-process personal trade (GSUserTrade.cpp equivalents --
// PORTING.md Phase 5). Real ED transfer; item offers are a no-op deviation
// (no item DB yet).
#pragma once

#include <cstdint>
#include <map>
#include <mutex>
#include <string>

#include "wire5.h"   // KTradeUserInfo

class Session;

struct TradeSide {
    int64_t     sessionID = 0;
    int64_t     unitUID   = 0;
    int64_t     accountUID = 0;
    std::wstring nick;
    int         edOffer   = 0;    // m_kED
    bool        itemOffer = false;
    bool        offered   = false; // m_bOffer
    bool        approved  = false; // m_bApprove
};

class TradeSession {
public:
    TradeSession( uint64_t uid, const TradeSide& a, const TradeSide& b )
        : m_uid( uid ) { m_side[0] = a; m_side[1] = b; }

    uint64_t UID() const { return m_uid; }

    TradeSide&       Side( int i )       { return m_side[i]; }
    const TradeSide& Side( int i ) const { return m_side[i]; }

    TradeSide* ByUnit( int64_t unitUID ) {
        if ( m_side[0].unitUID == unitUID ) return &m_side[0];
        if ( m_side[1].unitUID == unitUID ) return &m_side[1];
        return nullptr;
    }
    TradeSide* BySession( int64_t sessionID ) {
        if ( m_side[0].sessionID == sessionID ) return &m_side[0];
        if ( m_side[1].sessionID == sessionID ) return &m_side[1];
        return nullptr;
    }
    TradeSide* Other( TradeSide* s ) { return ( s == &m_side[0] ) ? &m_side[1] : &m_side[0]; }

    // offer-state map broadcast with every UPDATE_*_NOT
    std::map<UidType, bool> OfferState() const {
        std::map<UidType, bool> m;
        m[m_side[0].unitUID] = m_side[0].offered;
        m[m_side[1].unitUID] = m_side[1].offered;
        return m;
    }
    void ResetOffers() { m_side[0].offered = m_side[1].offered = false;
                         m_side[0].approved = m_side[1].approved = false; }

private:
    uint64_t  m_uid;
    TradeSide m_side[2];
};

class TradeManager {
public:
    static TradeManager& Get();

    std::recursive_mutex& Mutex() { return m_mutex; }

    uint64_t Create( const TradeSide& a, const TradeSide& b );
    TradeSession* Find( uint64_t uid );
    TradeSession* FindByUnit( int64_t unitUID );
    void          Destroy( uint64_t uid );

private:
    TradeManager() = default;
    std::recursive_mutex            m_mutex;
    std::map<uint64_t, TradeSession*> m_sessions;
    uint64_t                        m_nextUID = 1;
};
