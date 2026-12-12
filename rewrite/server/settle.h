// Phase 4b dungeon settlement -- C++ port of the TW rank/EXP formulas.
// Sources:
// - KncWX2Server/ServerResource/TW/ResultData_new.lua (5 rank functions,
//   WEIGHT_BY_DUNGEONID, party rates) -- the SERV_DUNGEON_RANK_NEW script
//   CnSimLayer.cpp:371 registers for TW.
// - KncWX2Server/CenterServer/ResultProcess.cpp Result_DUNGEON (EXP
//   bonus composition: clear 0.3, rank bonus, MVP 0.1).
// - KncWX2Server/CenterServer/RoomUserManager.cpp (party bonus rate),
//   ResultProcess.cpp:3438 (difficulty bonus rate).
// - CXSLDungeon::GetMonsterLevelBalanceRate (XSLDungeon.cpp:1397).
// - CXSLUnitManager::GetMonsterTypeFactor (XSLUnitManager.cpp:238).
// - KExpTable::CheckLevelUp (ExpTable.cpp:126) over the real TOTAL_EXP
//   table, capped at GameSysVal LimitsMaxLevel = 70.
#pragma once

namespace Settle {

// RANK_TYPE values (ResultData_new.lua RANK_TYPE table).
enum RankType {
    RT_NONE = 0, RT_F = 1, RT_E = 2, RT_D = 3, RT_C = 4,
    RT_B = 5, RT_A = 6, RT_S = 7, RT_SS = 8,
};

struct Ranks {
    int combo, tech, damaged, time, total;
    float bonusRate;   // sum of per-rank SetResultData bonus points
};

// WEIGHT_BY_DUNGEONID (henir space 9.0, secret common 1.5 / hell 3.0,
// everything else 1.0). `dungeonID` includes the difficulty digit like
// the original call site (iDungeonID + cDifficulty).
float WeightByDungeon( int dungeonID );

// DUNGEON_*_RESULT ports. `monsterWght` = sum of type factors of died
// monsters (normal*1 + lowElite*2 + highElite*3 + midBoss*4 + boss*12);
// `baseHP` = stat HP of the unit (KRoomUserInfo.m_kGameStat.m_iBaseHP);
// `endMembers` = room member count at the end.
Ranks ComputeRanks( int comboScore, int techScore, int usedSkills,
                    int attackedDmg, int recoveryHP, int baseHP,
                    int playSec, int monsterWght, int dungeonID,
                    int endMembers );

// MONSTER_GRADE -> MONSTER_TYPE_FACTOR (GetMonsterTypeFactor; attrib npc
// resolves by difficulty: normal/hard -> low elite, expert -> high elite).
int TypeFactor( bool attribNpc, int difficulty, int monsterGrade );

// CXSLDungeon::GetMonsterLevelBalanceRate.
float LevelBalance( int unitLevel, int npcLevel );

// KRoomUserManager::GetPartyBonusRate (1/2/3/4 members -> 0/.5/1/1.5).
float PartyBonusRate( int liveMembers );

// KResultProcess::GetDungeonPartyDifficultyBonusRate (TW
// ResultData_new.lua: AddDungeonPartyDifficultyBonus(1.0, 2.0, 2.25)).
float DifficultyBonusRate( int difficulty );

// KDropTable::GetNpcExp (NpcExpTable.lua; level 0 / unknown -> 0).
int NpcExp( int npcLevel );

// Real ExpTable.lua curve: cumulative exp a level-N unit sits at.
int TotalExpForLevel( int level );

// KExpTable::CheckLevelUp: level never decreases, capped at 70.
int LevelUp( int currentLevel, int totalExp );

// Result_DUNGEON EXP composition (win path, A1: no event/channel/premium
/// pc-bang/socket rates -> those components are 0). Returns the bonus
// EXP the GS applies at result time (base+party were already granted
// per kill).
struct ExpParts {
    int base;          // accumulated per-kill exp (m_nEXP)
    int party;         // accumulated per-kill party bonus
    int clearBonus;    // int((base+party) * 0.3)
    int rankBonus;     // int((base+party) * min(bonusRate, 0.15))
    int mvpBonus;      // int((base+party) * 0.1) when MVP
    int Sum() const { return base + party + clearBonus + rankBonus + mvpBonus; }
    // bonus portion only (kUpdateUnitInfo.m_iEXP = Sum - (base+party))
    int Bonus() const { return clearBonus + rankBonus + mvpBonus; }
};

ExpParts ComposeExp( int base, int party, float bonusRate, bool mvp );

} // namespace Settle
