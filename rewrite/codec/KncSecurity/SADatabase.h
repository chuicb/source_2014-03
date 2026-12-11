#pragma once

#include <map>
#include <mutex>
#include "SecurityAssociation.h"
// PORT: std::recursive_mutex replaces Windows CRITICAL_SECTION (which is
// re-entrant: Insert() holds the lock and calls Find() which locks again).
namespace KncSecurity { struct KLocker { std::recursive_mutex& m_; explicit KLocker(std::recursive_mutex& m) : m_(m) { m_.lock(); } ~KLocker() { m_.unlock(); } }; }

NAMESPACE_BEGIN( KncSecurity )

// 2009-10-16 육사 comment
// KSADatabase는 singleton으로 관리됩니다.
// 생성되는 Session마다 SPIndex가 모두 달라야 함

class KSADatabase
{
public:
    KSADatabase( const KSADatabase& ) = delete;
    KSADatabase& operator=( const KSADatabase& ) = delete;
    KSADatabase();
    virtual ~KSADatabase();

    void Insert( OUT SpiType& nSPIndex, IN const KSecurityAssociation& sa );
    void Delete( SpiType nSPIndex );
    bool Find( SpiType nSPIndex ) const;
    KSecurityAssociation& GetSA( SpiType nSPIndex );
    const KSecurityAssociation& GetSA( SpiType nSPIndex ) const;

    const KSecurityAssociation* CreateNewSA( OUT SpiType& nSPIndex );

protected:
    mutable std::recursive_mutex               m_csSaList;  // PORT: was CRITICAL_SECTION (recursive)
    std::map<SpiType, KSecurityAssociation>     m_mapSaList;
};

NAMESPACE_END