#include "settle.h"
#include "settle_data.h"

#include <cmath>

namespace Settle {

float WeightByDungeon( int dungeonID )
{
    // ResultData_new.lua WEIGHT_BY_DUNGEONID: the DUNGEON_ID names in the
    // lua resolve to DungeonEnum.h values (henir space 38100 +, secrets
    // 33030/33031/33040/33041/33050/33051). The 2014 TW script only
    // special-cases those; everything else (incl. 30040) is 1.0.
    switch( dungeonID )
    {
    case 38100: case 38110: case 38120: case 38130: case 38140: case 38150:
        return 9.0f;   // *_HENIR_SPACE
    case 33030: case 33040: case 33050:
        return 1.5f;   // secret common
    case 33031: case 33041: case 33051:
        return 3.0f;   // secret hell
    default:
        return 1.0f;
    }
}

Ranks ComputeRanks( int comboScore, int techScore, int usedSkills,
                    int attackedDmg, int recoveryHP, int baseHP,
                    int playSec, int monsterWght, int dungeonID,
                    int endMembers )
{
    Ranks r{};
    const float w = WeightByDungeon( dungeonID );
    const double members = endMembers > 0 ? endMembers : 1;
    const double sqrtMembers = std::sqrt( members );
    const double weight = monsterWght > 0 ? (double)monsterWght : 1.0;

    // ---- COMBO (DUNGEON_COMBO_RESULT) ------------------------------------
    // ArdentIndexC is computed in the lua but commented out of the final
    // expression ("오류로 인해서") -- not part of the result.
    {
        const double v = ( comboScore / ( weight * w ) ) * sqrtMembers;
        if( v > 65 )            r.combo = RT_SS;
        else if( v >= 45 )      r.combo = RT_S;
        else if( v >= 30 )      r.combo = RT_A;
        else if( v >= 15 )      r.combo = RT_B;
        else if( v >= 2 )       r.combo = RT_C;
        else                    r.combo = RT_F;
        if( r.combo == RT_SS )      r.bonusRate += 0.05f;
        else if( r.combo == RT_S )  r.bonusRate += 0.03f;
        else if( r.combo == RT_A )  r.bonusRate += 0.01f;
    }

    // ---- TECHNICAL (DUNGEON_TECHNICAL_RESULT) ----------------------------
    {
        double skillBonus = 1.0;
        if( usedSkills > 7 )       skillBonus = 1.21;
        else if( usedSkills == 7 ) skillBonus = 1.18;
        else if( usedSkills == 6 ) skillBonus = 1.15;
        else if( usedSkills == 5 ) skillBonus = 1.12;
        else if( usedSkills == 4 ) skillBonus = 1.07;
        else if( usedSkills == 3 ) skillBonus = 1.04;
        else if( usedSkills == 2 ) skillBonus = 1.02;

        const double v = ( techScore * skillBonus / ( weight * w ) ) * sqrtMembers;
        if( v > 750 )           r.tech = RT_SS;
        else if( v >= 500 )     r.tech = RT_S;
        else if( v >= 350 )     r.tech = RT_A;
        else if( v >= 250 )     r.tech = RT_B;
        else if( v >= 50 )      r.tech = RT_C;
        else                    r.tech = RT_F;
        if( r.tech == RT_SS )       r.bonusRate += 0.05f;
        else if( r.tech == RT_S )   r.bonusRate += 0.03f;
        else if( r.tech == RT_A )   r.bonusRate += 0.01f;
    }

    // ---- DAMAGE (DUNGEON_DAMAGE_RESULT) ----------------------------------
    // monsterWght is computed in the lua but unused by the thresholds.
    {
        const double base = baseHP > 0 ? baseHP : 1;
        const double v = ( attackedDmg - recoveryHP * 0.5 ) / base * 100.0;
        if( v <= 20 )           r.damaged = RT_SS;
        else if( v <= 50 )      r.damaged = RT_S;
        else if( v <= 90 )      r.damaged = RT_A;
        else if( v <= 150 )     r.damaged = RT_B;
        else if( v <= 900 )     r.damaged = RT_C;
        else                    r.damaged = RT_F;
        if( r.damaged == RT_SS )    r.bonusRate += 0.03f;
        else if( r.damaged == RT_S) r.bonusRate += 0.02f;
        else if( r.damaged == RT_A) r.bonusRate += 0.01f;
    }

    // ---- TIME (DUNGEON_TIME_RESULT) --------------------------------------
    {
        const double v = playSec / ( w * weight );
        if( v <= 3.5 )          r.time = RT_SS;
        else if( v <= 4.2 )     r.time = RT_S;
        else if( v <= 5.0 )     r.time = RT_A;
        else if( v <= 6.0 )     r.time = RT_B;
        else if( v <= 10.0 )    r.time = RT_C;
        else                    r.time = RT_F;
        if( r.time == RT_SS )       r.bonusRate += 0.03f;
        else if( r.time == RT_S )   r.bonusRate += 0.02f;
        else if( r.time == RT_A )   r.bonusRate += 0.01f;
    }

    // ---- TOTAL (DUNGEON_TOTAL_RANK_RESULT: sum thresholds) ---------------
    const int sum = r.combo + r.tech + r.damaged + r.time;
    if( sum >= 29 )         r.total = RT_SS;
    else if( sum >= 27 )    r.total = RT_S;
    else if( sum >= 20 )    r.total = RT_A;
    else if( sum >= 14 )    r.total = RT_B;
    else if( sum >= 10 )    r.total = RT_C;
    else if( sum >= 4 )     r.total = RT_D;
    else                    r.total = RT_F;

    return r;
}

int TypeFactor( bool attribNpc, int difficulty, int monsterGrade )
{
    // CXSLUnitManager::GetMonsterTypeFactor: MG_MIDDLE_BOSS_NPC=2 -> 4,
    // MG_BOSS_NPC=1 -> 12, attrib npc by difficulty (DL_NORMAL=0,
    // DL_HARD=1 -> low elite 2; DL_EXPERT=2 -> high elite 3), else 1.
    if( attribNpc )
        return difficulty == 2 ? 3 : 2;
    if( monsterGrade == 2 ) return 4;   // MG_MIDDLE_BOSS_NPC
    if( monsterGrade == 1 ) return 12;  // MG_BOSS_NPC
    return 1;                           // MG_NORMAL_NPC / event boss
}

float LevelBalance( int unitLevel, int npcLevel )
{
    const int n = npcLevel > unitLevel ? npcLevel - unitLevel
                                       : unitLevel - npcLevel;
    if( n <= 3 ) return 1.0f;
    const float f = ( 10 - n ) / 10.0f;
    return f < 0.0f ? 0.0f : f;
}

float PartyBonusRate( int liveMembers )
{
    switch( liveMembers )
    {
    case 1:  return 0.0f;
    case 2:  return 0.5f;
    case 3:  return 1.0f;
    case 4:  return 1.5f;
    default: return 0.0f;
    }
}

float DifficultyBonusRate( int difficulty )
{
    switch( difficulty )
    {
    case 0:  return 1.0f;    // DL_NORMAL
    case 1:  return 2.0f;    // DL_HARD
    case 2:  return 2.25f;   // DL_EXPERT
    default: return 1.0f;
    }
}

int NpcExp( int npcLevel )
{
    if( npcLevel <= 0 || npcLevel > SettleData::kNpcExpMaxLevel )
        return 0;   // GetNpcExp warn+0 for unregistered levels
    return SettleData::kNpcExpByLevel[npcLevel];
}

int TotalExpForLevel( int level )
{
    if( level <= 1 ) return 0;
    if( level > SettleData::kExpMaxLevel )
        return SettleData::kTotalExpByLevel[SettleData::kExpMaxLevel - 1];
    return SettleData::kTotalExpByLevel[level - 1];
}

int LevelUp( int currentLevel, int totalExp )
{
    // KExpTable::CheckLevelUp walk: from the current level, first table
    // entry whose TOTAL_EXP exceeds exp -> stay (same level) or entry-1;
    // past the end -> last level; cap at LimitsMaxLevel (70).
    if( currentLevel < 1 ) currentLevel = 1;
    if( totalExp < 0 ) totalExp = 0;
    int level = currentLevel;
    for( ; level <= SettleData::kExpMaxLevel; ++level )
    {
        if( totalExp < TotalExpForLevel( level ) )
        {
            // `level` here is the entry examined; original returns
            // entry-1 unless the entry IS the current level.
            const int result = ( level == currentLevel ) ? currentLevel
                                                         : level - 1;
            return result > SettleData::kExpLimitLevel
                       ? SettleData::kExpLimitLevel : result;
        }
    }
    return SettleData::kExpLimitLevel;
}

ExpParts ComposeExp( int base, int party, float bonusRate, bool mvp )
{
    ExpParts p{};
    p.base = base;
    p.party = party;
    const int sum = base + party;
    p.clearBonus = (int)( sum * 0.3f );
    float rate = bonusRate;
    if( rate > 0.15f ) rate = 0.15f;   // Result_DUNGEON clamp
    p.rankBonus = (int)( sum * rate );
    p.mvpBonus = mvp ? (int)( sum * 0.1f ) : 0;
    return p;
}

} // namespace Settle
