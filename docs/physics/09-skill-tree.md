# 09 — 技能樹（SkillTemplet · SkillTreeTemplet · UserSkillTree）

> 對應原始碼：`X2SkillTree.{h,cpp}`（2659/… 行）、`X2UserSkillTree.{h,cpp}`、
> `X2StateLoading.cpp`（載入點）。資料檔（data036）：
> **`NewSkillTempletVer2.lua`（2.2 MB 反編譯）**、`SkillData.lua`（9 KB）、
> `NewSkillTempletVer2Trans.lua`（翻譯覆蓋）、`SkillNoteTemplet.lua`、`SkillLevelUpSocketGroup.lua`。

---

## 1. 三個類別的分工

| 類別 | 角色 |
|---|---|
| `CX2SkillTree`（X2SkillTree.h:22） | **資料庫**：所有 SkillTemplet + 每職業樹節點；OpenScriptFile 載入 |
| `SkillTemplet`（:2005–2268） | 單一技能的完整模板（id/類型/每級數值/能力表/buff 因子） |
| `SkillTreeTemplet`（map 值） | 樹節點：`m_iMaxSkillLevel, m_iTier(row), m_iIndexInTier(col), m_iPrecedingSkill`（前置技能） |
| `CX2UserSkillTree`（X2UserSkillTree.h:9） | **玩家進度**：學了哪些、幾級、SP；`GetSkillLevel(id, bBasicLevel, page)`（:212）、`GetSkillLevelAndCSP`（:251，回傳等級+技能點） |

## 2. 載入管線（X2SkillTree.cpp:102 `OpenScriptFile`）

```
1. SkillData.lua 先解析（傷害倍率先到位）        // :107
2. LoadLuaTinker("NewSkillTempletVer2Trans.lua") // :123 翻譯層
3. 主檔（NewSkillTempletVer2.lua）逐條：
   - g_pSkillTree:AddSkillTemplet_LUA({...})     → AddSkillTemplet_LUA :337
   - g_pSkillTree:AddSkillTreeTemplet_LUA({...}) → :248（同檔 :93682 起）
   - g_pSkillTree:AddSealSkillInfo({...})        → :1069（SkillData.lua）
   - g_pSkillTree:AddSkillPowerRate_LUA({...})   → SPRT_* 倍率曲線
4. OpenScriptPostProcess(:152)：Trans 與主檔 ID 交叉校驗（不符記 :1007）
```

### 2.1 `AddSkillTemplet_LUA` key 全表（:337–988）
```
IN_HOUSE_TEST_ONLY, m_eType(SKILL_TYPE), m_eID(SKILL_ID)
m_SkillCoolTime[] / m_MPConsumption[] / m_RequireCharacterLevel[]   // 每級向量（2013 制）
m_usCBConsumption（Chung 加農球）, m_usFPGainCount / m_usFPConsumtion（Ara 氣力）
m_wstrName, m_wstrMainDesc, m_EffectiveDesc[]（每級 tooltip）
m_bBornSealed（封印）, m_wstrIconTextureName/PieceName, m_wstrImageTextureName/PieceName
m_ePowerRate（→ m_vecPowerRate 用的 SPRT 類型）, m_eActiveSkillUseCondtion(ASUT_*),
m_bShowSkillLevel, m_iRequireLearnSkillPoint, m_iRequireUpgradeSkillPoint, m_usWOSType（劍之路）
m_bGuildSkill
SA_* 能力表（每級 float 向量 → m_mapSkillAbility）——完整 SA 列表見下
-- 舊制（非 UPGRADE_2013）欄位：m_iSkillLevel, m_fSkillCoolTime, m_fMPConsumption,
   CB_CONSUMPTION, FP_GAIN_COUNT/CONSUME_COUNT, m_Name/m_Desc, m_fPowerRate,
   m_Stat{m_fBaseHP, m_fAtkPhysic, m_fAtkMagic, m_fDefPhysic, m_fDefMagic}
```
**SA_* 能力 key（與 SKILL_ABILITY_TYPE :1546 對應，解析於 :447–661，抽樣）**：
`SA_EFFECTIVE_TIME/COUNT, SA_SKILL_ID, SA_COMBO_ID, SA_EFFECTIVE_RATE,
SA_ATK_REL, SA_ATK_PHYSIC_REL, SA_ATK_MAGIC_REL, SA_DEF_PHYSIC_REL, SA_DEF_MAGIC_REL,
SA_TEAM_*（隊伍）, SA_DAMAGE_REL, SA_DAMAGED_REL, SA_UNFIXED_DEFENSE_REL（防禦無視——
06 §4.4 fSharpenDamageRate/fDefenceRateBySkill 即讀此）, SA_SUMMON_ATK_REL,
SA_MAX_HP/MP_ABS/REL, SA_TELEPORT_RANGE_ABS, SA_CHARGING_TIME, SA_HP_REL_TO_MP_ABS_1/2,
SA_MP_CONSUME_REL, SA_MP_GAIN_ON_HIT_REL, SA_SCOPE_ABS, SA_PROJECTILE_*
（FIRE_COUNT/RANGE_REL/SIZE/PIERCING/CURVE_SPEED_REL）, SA_MOVE_SPEED, SA_JUMP_SPEED,
SA_ATK_PHYSIC_TO_ATK_MAGIC / 反向, SA_READY_TIME_REL, SA_FORCE_DOWN_*（REL/MELEE/RANGE/ABS/
REL_DAMAGE_RATE_BASE）, SA_MP_REGENERATION/INTAKE_ABS, SA_TARGET_ANI/MOVE/JUMP_SPEED, SA_TARGET_ATK_REL,
SA_HP_INTAKE_REL_DAMAGE, SA_ATK/DEF_CRITICAL_DAM/RATE_ABS, SA_BACK_SPEED_X,
SA_MP_GAIN_GET_HIT_REL, SA_SOUL_GAIN_*, SA_HP_GAIN_REL_MAX_HP, SA_ED_GAIN_REL,
SA_EXP_GAIN_REL, SA_DAMAGE_ABSORB_REL_MAX_HP, SA_STRONG_MIND_*, SA_MP_RETAKE_ABS,
SA_RESIST_FIRE/WATER/GREEN/WIND/LIGHT/DARK_ABS, SA_ATK_MAGIC_FIRST/SECOND/THIRD_REL,
SA_REMOTE_SPEED_ABS, SA_DAMAGE_TYPE_CHANGE, SA_DAMAGE_TIME, SA_RECOVER_MP_ABS,
SA_TARGET_MANA(_REL), SA_SIZE_ABS, SA_REFLECT_REL, SA_EL_DEFENCE_ABS, SA_TARGET_HP_REL,
SA_TARGET_HITRATE_REL, SA_CHARGE_CANNONBALL, SA_FIRE/WATER/NATURE/WIND/LIGHT/DARK_DEFENCE_ABS,
SA_EDT_*_RESIST_REL（各異常抗性）, SA_EXPAND_CB, SA_ANI_SPEED, SA_ACCURACY_PERCENT_ABS,
SA_CRITICAL_EVASION_REL, SA_DECREASE_REL, SA_ATK_ADD_DAMAGE_FIRST..FIFTH_ABS,
SA_TELEPORT_SPEED_REL, HP_CONSUME_REL, SA_MP_BURN_ABS,
SA_SKILLDAMAGE_MULTIPLE_01..04(+_RATE), SA_EVASION_REL, SA_REDUCE_EDT_TIME_REL,
SA_OVERHEAT_HP, SA_SCOPE_ABS_HYPER, SA_EFFECTIVE_TIME_HYPER, SA_AIR_MOVE_COUNT,
SA_*_CANNONBALL_REL（Chung）, SA_SIEGE_SHELLING_REL, SA_EFFECTIVE_DAMAGED_ATTACK_BASE,
SA_FIRST/SECOND/THIRD_HYPER_EFFECTIVE, SA_ATK_CRITICAL_RATE_ATK_BASE, SA_DP_GAIN/USE_REL`
（enum 全量以 X2SkillTree.h:1546 起為準；lua 側同名表即 per-level 向量。）

### 2.2 `AddSkillTreeTemplet_LUA` key（:248）
```
m_eUnitClass, m_iSkillID,
m_iMasterLevel → m_iMaxSkillLevel
m_iRowIndex    → m_iTier（樹列）
m_iColumnIndex → m_iIndexInTier
m_iPrecedingSkill（舊制 m_vecPrecedingSkill 字串，TokenizeInt 切）
→ m_mapUnitSkillTreeTemplet[unitClass][skillID]
```
（樹節點條目在 NewSkillTempletVer2.lua :93682 起。）

### 2.3 SkillData.lua
- `CalcLevelUpIncreaseSkillPoint(slot) = slot/10 + 4`（每級 SP）。
- `AddSealSkillInfo({m_iItemID, m_eUnitClassType, m_SkillID={...}})`——封印解鎖道具 → 技能清單
  （UCT_FIRST_CLASS / UCT_SECOND_CLASS 分組；含 EX 技能 1600/2600… 組）。
- `AddSkillPowerRate_LUA({m_eID=SPRT_*, m_Value={1, 1.0225, 1.045, …}})`——技能傷害倍率每級曲線
  （`m_ePowerRate` 引用此）。

## 3. SKILL_TYPE / 使用條件（X2SkillTree.h:26+）

```
ST_NONE, ST_PASSIVE_PHYSIC_ATTACK / MAGIC_ATTACK / MAGIC_DEFENCE / PHYSIC_DEFENCE（改 stat 的被動）,
ST_BUFF, ST_ACTIVE（無時停必殺）, ST_SPECIAL_ACTIVE（有時停必殺）, ST_PASSIVE（其他被動）,
ST_GUILD_PASSIVE_* ×3, ST_RELATIONSHIP_SKILL, ST_HYPER_ACTIVE_SKILL（覺醒必殺）

ACTIVE_SKILL_USE_CONDITION: ASUT_GROUND / ASUT_AIR / ASUT_ANYTIME /
   ASUT_AIR_ONLY / ASUT_ANYTIME_EXCEPT_AIR（受擊中也能用）
SKILL_SLOT_ENCHANT: SSE_NONE / OVERFLOWING_MANA / STRONG_POWER
SKILL_ID: SI_NONE 起的巨型枚舉（X2SkillTree.h :80–1545 附近，數百個；
   例 06/07 用到的 SI_P_RRF_CONFIDENCE_VICTORY, SI_P_ADM_SHADOW_DATH,
   SI_P_LCR_SOFTBODY, SI_P_ABM_MANAFLOW_OVERDRIVE, SI_P_LTR_SHARPEN_ARROW）
```

## 4. 與戰鬥的掛鉤（已在其他文檔，此處索引）

- **傷害公式**（06 §4.1/4.4）：`GetSkillTemplet(id)->GetSkillAbilityValue(SA_*, level)` 直接
  乘進攻/防——ConfidenceVictory(SA_ATK_REL)、SharpenArrow(SA_UNFIXED_DEFENSE_REL)、
  ShadowDath(同)、ManaFlowOverdrive(SA_ATK_PHYSIC_REL)。
- **技能取消/使用**（07 §4）：`SpecialAttackEventProcess()` → 讀 UserSkillTree 等級 +
  SkillTemplet 冷卻/MP（`m_vecSkillCoolTime[level-1]` / `m_vecMPConsumption[level-1]`）。
- **PowerRate**：技能狀態的傷害 = `m_DamageData.damage` × `GetPowerRate()`（SkillTemplet
  `m_vecPowerRate[level-1]` × SPRT 曲線），06 §5 SetDamageDataFromLUA 的 fPowerRate 參數來源。
- **Buff 因子**：SkillTemplet `m_vecBuffFactorPtr/ID`（:2029 附近）→ 08 §4 進路 2。
- **每級 stat**：`m_vecStat[level-1]`（buff 必殺的 stat 增加）→ GetSkillStatValue。

## 5. TODO
- [ ] `SKILL_ID` 枚舉完整清單（~700 值）——重寫時由 NewSkillTempletVer2.lua m_eID 反向生成即可。
- [ ] `SKILL_ABILITY_TYPE` enum 全量抄錄（對照 lua SA_* 表）。
- [x] 技能狀態如何被 `SpecialAttackEventProcess` 挑選 —— 已解，全文見
      `docs/physics/07` §2.4（oneA/S/D/C + 展開 Q/W/E/R → GetSkillSlot →
      SkillTemplet 檢查 → `USI_SPECIAL_ATTACK_1..4/SLOTB/HYPER` 狀態陣列
      X2GUUser.h:4196）。
- [ ] SkillNoteTemplet.lua / SkillLevelUpSocketGroup.lua。
