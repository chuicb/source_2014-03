# 06 — 傷害管線 Damage Pipeline（傷害檢查 → 扣血 → 反應狀態）

> 閱讀對象：`X2DamageManager.{h,cpp}`（3696 行）、`X2DamageEffect.cpp`（7345 行）、
> `X2GUUser.cpp` `DamageReact`（7596–9930）、`X2GameUnit::GetFinalDamage`（1987–2923）、
> `X2GameUnit.cpp` `ProcessGroupDamageData`（14643）。行號以 2014-03 快照為準。
> 數據檔：`data036/Script/DamageEffect.lua`（5 MB）、各角色 unit lua 的 `INIT_DAMAGE_EFFECT`、
> `data037` NPC lua（damage 表 → `04-state-machine.md` §6 的 REACT 映射）。

---

## 1. 總流程

```
攻擊源（unit state / DamageEffect OnFrameMove / skill code）
   │  建立 DamageData（SetDamageDataFromLUA ← DamageEffect.lua / unit lua 表）
   ▼
CX2DamageManager::DamageCheck(pDamageData)          [X2DamageManager.cpp:578]
   │  依 attackerType / hitType 分派：
   │    HT_AREA_HIT → AreaHit(:1072)      HT_GROUND_HIT → GroundHit(:845)
   │    AT_UNIT  → UnitToUnit(:1260) + UnitToEffect(:1908)
   │    AT_EFFECT→ EffectToUnit(:1594)
   │    AT_MESH  → MeshToUnit(:2059)
   │    AT_MANUAL_COLLISION_DATA → CollisionDataToUnit(:2286)
   ▼  （命中時）
pDamageData->reActResult = pDamageData->reActType   [UnitToUnit 内 :1298]
defender->DamageReact(pDamageData)                  [X2GUUser.cpp:7596 / NPC 版 X2GUNPC]
   │  1) 早期退出檢查（無敵/商店/…）
   │  2) fFinalDamage = GetFinalDamage(pDamageData)  [X2GameUnit.cpp:1987] ← §4 核心公式
   │  3) 防禦端再修正（parry/reduce%/骨盾/enchant/headshot/critical/drain）
   │  4) UpNowHp(-fFinalDamage) 扣血（X2GUUser.cpp:9485）
   │  5) reActResult → 反應狀態切換（DamageReactStateChange :11233；NPC 用 lua 狀態表）
   ▼
CX2DamageEffect::CEffect 自身特效/粒子/音效/傷害數字（DamageReact 9970+ / DamageEffect.cpp:3345）
```

其他入口：角色技能碼直接呼叫 `DamageCheck`（例 `X2GUArme_VioletMage.cpp:8021` 等 9 處）；
群組傷害檢查由 `CX2DamageEffect::CEffect::OnFrameMove`（`X2DamageEffect.cpp:2301/2309`）每幀驅動。

---

## 2. DamageCheck 分派與命中間隔（Hit Gap）

- **UnitToUnit**（:1260）：attackbox set（`m_CollisionListSet`/`m_AttackListSet`，見 05 §2）逐碰撞資料
  對 defender 的 hurt box 做 `CollisionDataCheckFromUnitToUnit`（:3256）→ 命中則：
  - `reActResult = reActType`（:1298）——`reActResult` 是「實際生效的反應」，`reActType` 是資料宣告的
    預期反應；後續 DamageReact 可改寫它（無敵→RT_NO_DAMAGE、格擋→RT_DOWN…）。
  - `pDefender->DamageReact(pDamageData)`（:1301）。
  - `hitUnit.fRemainGap = pDamageData->fHitGap`（:1303）——**同一攻击者對同一 defender 的
    再命中冷卻**（fHitGap 來自 lua `HIT_GAP`），期間該單位跳過。
- **群組傷害**（`DAMAGE_EFFECT_GROUP_DAMAGE`，同一傷害特效重複命中防禦）：
  - `CheckActiveGroupDamage`（:3377）：defender 身上若有「同攻擊者 UID+類型、同特效名、
    `m_fHitGFap > 0`」的群組記錄 → **跳過本次傷害檢查**。
  - `SetGroupDamage`（:3408）：插入 `DamageEffectGroupData(特效名, 攻擊者UID, 類型, fHitGap)`。
  - `CX2GameUnit::ProcessGroupDamageData`（X2GameUnit.cpp:14643）：每幀對所有群組記錄
    `m_fHitGFap -= dt`，≤0 移除——即群組再命中計時器。
- **AreaHit / GroundHit**：範圍/地面判定型（HT_AREA_HIT / HT_GROUND_HIT），先做面積收集
  （`sAreaHitUnit` 以距離排序 :1063/:1067）再逐單位處理。
- **命中率/閃避**（`CalcHitDodgePercent`，X2DamageManager.cpp:2688；呼叫 :1446/:1764/:2156）：
  ```
  必中(=1.0) 早退：attacker/defender 為空；
    defender 處於反擊窗（stateParam.fRevengeStart/EndTime 夾 animTime 且 bAttackerFront）；
    魔法反射窗同理；Ara 魔法反射 buff 非空。
  fAttackerHitRate = 1.0 × GetAccuracyPercent()
                   × GetAttackRateByAbnormalityBlind()   -- EDT_BLIND 減命中
  fDefenderEvadeRate = GetAvoidancePercent() + fExtraEvadeRate − 1.0
                   -- Avoidance 基準 1.0；fExtraEvadeRate = SMA 特定怪的額外閃避
  fHitRate = fAttackerHitRate − fDefenderEvadeRate  （+職業修正，如 DeadlyChaser 精確射擊）
  擲骰：GetRandomFloat(SRO_HIT_DODGE) > fHitRate → miss
  miss 效果：EvasionHit01 粒子（頭頂+70y）→ reActResult=RT_NO_DAMAGE
             + 公會技 SI_GP_COMMON_CHANCE_TO_REVERSE（逆轉的機會）
  例外：m_bNoMiss（UPGRADE_RAVEN）→強制 1.0；DUNGEON_ITEM 的
        HpPercentUp/MpPercentUp 型傷害資料 → 永不 miss（:1451-1465）
  ```

---

## 3. DamageReact（防禦端，X2GUUser.cpp:7596 起）

### 3.1 早期退出
| 條件 | 結果 |
|---|---|
| `stateParam.bInvincible`（且非 RT_THROW、無 HP/MP 百分比效果） | `reActResult = RT_NO_DAMAGE; return`（:7791） |
| `m_bEnterCashShop` | 同上（:7798） |
| 命中判定類閃避 | `RT_AVOIDANCE`（:8180，出自 CalcHitDodgePercent :2688） |

其他前置：`bForceFly` 重置 `m_FlyCount`；`reActResult ∈ {RT_UP, RT_FLY, RT_BOUNDING, RT_DRAG_UP}`
→ `m_FlyCount++`（連續浮空計數）；由 `attackerType` 求 `dirUnitToAttacker`
（UNIT→座標差 / MESH→anim matrix / MANUAL_COLLISION_DATA→線段起點 / EFFECT→mesh instance 座標）；
`RT_GRAPPLE/RT_THROW` 抓投狀態配對（GRAPPLING_TEST）。

### 3.2 傷害計算與減免鏈（在 `GetFinalDamage` 之後）
```
fFinalDamage = GetFinalDamage(pDamageData)                     :8841
×0.25  Raven parry（m_bParryingState）/ Eve maneuver parry       :8853 / :8885
−      GetBasicReducedDamagePercent() + GetReducedDamagePercentByMonsterAttack(npcID)
       （僅 m_bPenetrate == false）                              :8916
−      BoneShield（secret hell 套裝，扣次數）                      :8925
−      ApplyEnchantResist(m_ResistType)                          :8949
−      ApplyHeadShotDamage（爆頭）                                :8975
×      致命一擊 critical（:9046–9070，倍率分支；GetFinalDamage 尾註：
       「critical ×2 的程式碼在本函式之外」）
×1.1   attacker endurance attack（SkillNote）— 在 GetFinalDamage 內
×2     **Double Attack**：`AT_NORMAL` 且 `IsDoubleAttackByBuff()`（:9113–9116，
      隨機 = `m_vecDoubleAttack` 各 buff 的 rate，X2GameUnit.cpp:12410）
      或 ExtraDamage `EDT_DOUBLE_ATTACK`（:10524）→ `m_bDoubleAttack` →
      `fFinalDamage *= 2`（:9123，紅色顯示）。二次顯示 = OnFrameMove 尾部
      `m_fDoubleAttackTime ≥ 0.2s` → `DamageDoubleAttack()`（:6726–6731 → :9926：
      紅字+四顆粒子+鏡頭震動，純顯示；UI 分割點 :9262/:9299/:9320）。
      buff 增刪 `Add/RemoveDoubleAttack`（X2GameUnit.cpp:12388/:12399），
      react 起點 :7610 清旗、:9928 清計時
drain  fDrainDamage = fFinalDamage × m_fDrainHpRate → attacker UpNowHp(+)  :9145
扣血   UpNowHp(-fFinalDamage)                                    :9485
下限   XS_TRAINING_GAME：HP≤0 → SetNowHp(1)                      :9490
保命   SoftBody 技能（SI_P_LCR_SOFTBODY）：死亡瞬間機率 SetNowHp(1) + RT_DOWN :9500+
```

### 3.3 後續
- 傷害數字（PicChar，`numPos = Bip01_Head + 70y`）、HIT_ADD_MP（lua 預設 6.0）等資源回饋。
- `DamageReactStateChange`（:11233）：依 `reActResult` 切換受擊狀態（見 04 §2/§3；NPC 端改查
  `INIT_STATE` 的 damage→state map，04 §6）。
- `DamageReact_ExtraDamage`（:9972）：DotT/燃燒/冰凍等 `EXTRA_DAMAGE_TYPE` 的套用
  （`m_ExtraDamagePack`，每幀扣 `DamagePerSec` 並吃抗性 `GetDamageReduceByResistExtraDamage` :8564+）。
- `SetExtraDamageData`（X2DamageManager.cpp:36）：由 lua `EXTRA_DAMAGE_*` 表填充 pack。
- 自定義：`DoCustomFunctionByBuffInDamageReact`（X2GameUnit.cpp:13502）、
  `ApplyBuffToGameUnitInDamageReact`（:13571）、`DeleteEffectSetOnDamageReact`（:5744）。

---

## 4. GetFinalDamage — 核心傷害公式（X2GameUnit.cpp:1987–2923）

> 註解：`_SERVICE_` 下有 Themida 保護（「damage hack 出現時再上 themida」）。
> 回傳前保證 ≥0；**critical ×2 不在此函式**（尾部註解）。

### 4.1 攻防基礎值
```
fPhysicAttack / fMagicAttack   = attacker GetPhysic/MagicAttackValue()
fPhysicDefence / fMagicDefence = defender 對應值
```
前置修飾（全部在公式前疊加）：
- 攻擊者被動技能：`SI_P_RRF_CONFIDENCE_VICTORY`（defender HP≤20% 時 attack×REL，
  `BALANCE_PATCH_20120329` 分支）、`SI_P_ABM_MANAFLOW_OVERDRIVE`（attacker MP% 加成）、
  `SI_P_LTR_SHARPEN_ARROW`（防禦無視率 `fSharpenDamageRate`）。
- 世界 buff：DragonBreath 攻+%、ElBless 防+%（非 PVP，`SERV_INSERT_GLOBAL_SERVER`）。
- 寵物 aura / socket：`m_fIncreaseAtkPhysicRate` 等直接 +x%（Dungeon/Training/BattleField）。
- SkillNote：defender 有防禦備忘錄 → 防×2；attacker 有耐久攻擊 → 攻×1.1。
- `MultiplyStat(GetStatTimesByScaleTransform())`（變身/縮放）＋ AddOnStat ＋ 套裝
  `ProcessStatPercentUpBuffer`。

### 4.2 係數
```
fLvFactor         = CalcLevelFactorForFinalDamage(attacker)   // 等級補正
fExtraAttackPower = CalcExtraAttackPower(damageData, attacker, stat)  // 火焰強擊等附加
fFronzenDebuffDefenceRate = 1 − First/Second/ThirdDefenceDebuffPercent/100   // 冰凍減防（0/1/2 層）
fPiercingDefenceFactor    = (m_bPenetrate || m_bIgnoreDefence) ? 0 : 1
fShockDebuffDefenceRate   = 0.1（ENCHANT_BALANCE，attacker 有衝擊 debuff 時）
```

### 4.3 攻/防 Power（依 damageType）
```
DT_PHYSIC : atk = fPhysicAttack + addon.m_fAtkPhysic + extra ; def = fPhysicDefence + addon.m_fDefPhysic
DT_MAGIC  : 對稱
DT_MIX    : 兩側都算，def = (defP + defM) × 0.5
DT_WEAPON_*: atk 只用 GetItemAttackPower（無 stat）——「只有武器的傷害」
def ×= fPiercingDefenceFactor （DT_MIX 在合併後乘）
```
`ModifyFinalDamageByGameUnitType`（AT_NORMAL 時）可改寫 damage 表的 physic/magic 值。

### 4.4 防禦率（唯一常數組）
```
MAGIC_DEFENCE_POWER_DELTA = 62
MAGIC_DEFENCE_POWER_LV1   = 410 − 62 = 348      // 等級 1 的 100% 防禦力
fFullDefencePowerByAttackerLevel = 348 + 62 × attackerLevel

GT_DUNGEON / GT_BATTLE_FIELD:
   fDefencePowerRate = (fDefencePower × fLvFactor) / fFullDefencePowerByAttackerLevel
GT_PVP:
   fDefencePowerRate = fDefencePower / (348 + (fFullDefencePowerByAttackerLevel − 348) × 0.1)
                       // 即 PVP 只取攻擊者等級防禦增量的 10%
```
（`m_bLvDamage` 的 Arme「等級傷害」走獨立 early-return 分支：`fFinalDamage =
(pow(fLvDamageFactor,2) × 35 × fLvCorrection × fGameRate + fFixDamage) × fEnergySpurtPowerRate`，
其中 `fFixDamage = atkMagic × 7.68`（20131107 後改 `atkPhysic × 6.16`）、PVP `fGameRate = PvpRate`、
地城 defender−attacker >5 每級 −10% 補正。）

### 4.5 最終乘算鏈（依序）
```
fDamageRateByDefencePowerRate = 1 − fDefencePowerRate × fFronzenDebuffDefenceRate
                                 × fDefenceRateBySkill − fShockDebuffDefenceRate   （下限 0）
   // fDefenceRateBySkill：attacker 被動 SI_P_ADM_SHADOW_DATH 的 SA_UNFIXED_DEFENSE_REL

fAttackerPowerRateByMotion = atkPower × damage表powerRate（PHYSIC/MAGIC）；
                             MIX = 0.5 × (atkP×dmgP + atkM×dmgM)

fFinalDamage  = fAttackerPowerRateByMotion × fDamageRateByDefencePowerRate   // ① 基礎
              → GetFinalDamageToBeChangedByActiveSkill（LordKnight 強烈一擊 hook）
② × m_fDungeonRate（GT_DUNGEON/BATTLE_FIELD）或 × m_fPvpRate（GT_PVP）
③ × GetFinalDamage_WayOfSword(m_WayofSwordType)（各角色 override，預設 1）
④ + defender GetAdditionalFinalDefenceMultiplier−1 倍率（減傷，通常為負貢獻）
   + attacker melee/range GetAdditionalFinalDamageMultiplier−1 倍率
⑤ 減傷%：m_DamageReducePercent + (m_bGuard ? m_DamageGuardPercent : 0)
   → fReduceRate = (100 − rate)/100（rate 上限 100）；penetrate 時跳過
⑥ NPC 倒地狀態 ×(GetDamageUpByAMADS()+1)（且不會超過④前的值）
⑦ 特定 NPC 針對性 +x%（GetDamageUpPercentBySMA）
⑧ PVP 團隊平衡（非 PVP_SEASON2）：kill差 clamp[−5,10] × 0.1 加成
⑨ penetrate：+0.3×武器攻（ENCHANT_BALANCE 後 0.4）；NPC 用 (fP+fM)×0.3
⑩ socket SuperArmor → ×0.7；Stigma debuff ×m_Damage；AtomicShield ×rate
   （地城/戰場 rate−(1−rate)×0.5 或 ×0.2）；Henir buff ×0.5/×1.1
⑪ × GetAdditionalAttackPowerRateByType（AT_SPECIAL/AT_NORMAL）
⑫ pDefender->GetFinalDamageToBeChangedBySkill（defender hook）
⑬ × attacker GetChangeDamageRateByAttackerSkill（9 角 hook）
clamp ≥ 0 → return
```
虛擬 hook 一覽（重寫時要保留可插拔）：`GetFinalDamage_WayOfSword`（X2GameUnit.h:2131 預設 1）、
`GetFinalDamageToBeChangedBySkill`（:2214）、`GetFinalDamageToBeChangedByActiveSkill`（:2216）。

### 4.6 回到 DamageReact 的後乘算
見 §3.2：parry ×0.25 → reduce% → 骨盾 → enchant resist → headshot → **critical（函式外，×2 系）**
→ drain → 扣血。傷害數字顯示也在這段（`numPos` Bip01_Head+70）。

---

## 5. DamageData 的 lua 來源（SetDamageDataFromLUA，X2DamageManager.cpp:67）

`DamageEffect.lua` / unit lua 的傷害表 → `CX2DamageManager::DamageData`（struct :872–1000）。
**完整 key 清單（全部經 `LUA_GET_VALUE`）**：

```
DAMAGE_TYPE / ATTACK_TYPE / HIT_TYPE / REACT_TYPE        // → enum 轉換表
MELEE_ATTACK / DRAIN / DRAIN_MANA / ATTACK_ALL_TEAM      // bool
DUNGEON_RATE                                             // float → m_fDungeonRate
CREATE_DAMAGE_EFFECT_NAME (+CREATE_DAMAGE_EFFECT_RATE)   // 命中再生傷害特效
CREATE_EFFECT_SET_NAME (+CREATE_EFFECT_SET_TRACE_UNIT)
WAY_OF_SWORD_TYPE / DYNAMO_PARTICLE_RATE_TYPE / NATURAL_FORCE_TYPE
DAMAGE { PHYSIC, MAGIC }                                 // → damage.fPhysic/fMagic（power rate）
ATTACKER_GET { HP, MP }
BuffFactor 解析（pBuffFactorId，见 X2DamageManager::ParsingBuffFactor :3308）
PVP_RATE                                                 // → m_fPvpRate
EXTRA_DAMAGE { TYPE, RATE, TIME, DAMAGE_PER_SEC, DAMAGE, LEVEL, ADD_LEVEL,
               IGNORE_RESIST, DAMAGE_RATE, RUNJUMP_SPEED_RATE, ANIMSPEED_RATE,
               FIXED_DAMAGE, JUMP_SPEED_RATE }
ENABLE_ATTACKBOX[] / DISABLE_ATTACKBOX[]                // → SetEnableAttackBox
CUSTOM_HIT_PARTICLE[]
TECH_POINT
BACK_SPEED { W, X, Y }                                  // → backSpeed（擊退）
FORCE_DOWN / GROGGY_TIME / HIT_ADD_MP(預設 6.0)
STOP_TIME_ATT / STOP_TIME_DEF
CAMERA_SHAKE_TYPE / CAMERA_CRASH_*
CLEAR_SCREEN (+CLEAR_SCREEN_COLOR)
FLIP_DIR
DAMAGE_LINEGROUP / DAMAGE_DISTANCE
NO_DAMAGE / DRAIN_HP_RATE
RESIST_TYPE / ATTACK_OUR_TEAM / HP_PERCENT_UP / MP_PERCENT_UP
CRITICAL_RATE
NO_BUFF / IGNORE_DEFENCE / ATTACK_TRIGGER_TYPE / NO_MISS
APPLY_BACKATTACK
HIT_ADD_HP_PERCENT
```
尾段：ForceDown（近戰/遠程倍率差異）→ `SetDamageExceptionProcess`。
群組傷害相關：`CheckActiveGroupDamage/SetGroupDamage` 依 `CREATE_DAMAGE_EFFECT_NAME` + `fHitGap`。

---

## 6. reActResult / reActType 關係（與 04 §6 呼應）

- `reActType`：資料宣告的預期反應（lua `REACT_TYPE`）。
- `reActResult`：實際生效值；預設 = reActType（UnitToUnit :1298、EffectToUnit :2150），
  但可被改寫：無敵→RT_NO_DAMAGE、閃避→RT_AVOIDANCE、格擋狀態→RT_DOWN（:9374/:9514）、
  傷害量分級（SMALL :9224）、RT_CREATE_DAMAGE_EFFECT/EFFECT_SET（只放特效不切狀態，
  DamageReact switch 首兩案 :7810+）、NPC 依 `INIT_STATE` 表映射（04 §6）。
- `AttackResultByType`（:12815）、`DamageReactStateChange`（:11233）負責分類與狀態落地；
  `SetHoldStateByReactType`（:31066）按反應類型保持狀態。

---

## 7. TODO（本節未完）
- [ ] DamageReact 8960–9440 細節：critical 倍率分支全文、HIT_ADD_MP/TECH_POINT、
      傷害數字種類（一般/爆擊/反擊）。（×2 條件已解 = Double Attack，見 §3.2 表）
- [ ] DamageReact 9600–9930 收尾：受擊特效/音效/extra damage 套用順序。
- [x] `CalcHitDodgePercent` 閃避公式 —— 已解，見 §2 末（命中−閃避、反擊窗必中、
      SRO_HIT_DODGE 擲骰、miss → RT_NO_DAMAGE + 逆轉公會技）。
- [ ] `UnitToUnit` :1260–1594 完整碰撞迭代（含 `CollisionDataCheckFromUnitToUnit` :3256）。
- [ ] `CalcLevelFactorForFinalDamage` / `CalcExtraAttackPower` / `GetItemAttackPower`。
- [ ] NPC 端 `CX2GUNPC::DamageReact` 與 user 端差異（NPC 無 SkillNote/骨盾等）。
- [x] `SetExtraDamageData` 與 ExtraDamagePack —— 主體已解（下 §8）；剩各 EDT 型別的
      per-frame 行為細節表。

## 8. ExtraDamage 附錄（原 TODO 7）

### 8.1 管線
```
lua EXTRA_DAMAGE_* 表 → SetDamageDataFromLUA 填 pDamageData->m_BufExtraDamage
SetExtraDamageData(...)（X2DamageManager.cpp:36，參數：type/rate/time/
  DamagePerSec/Damage/level/bIgnoreResist/DamageRate/RunJumpRate/AnimSpeedRate）
→ DamageReact_ExtraDamage（X2GUUser.cpp:9972）：switch(EXTRA_DAMAGE_TYPE) 落地
  （如 EDT_POISON_CLOUD :10505 產 DamageEffect、EDT_DOUBLE_ATTACK :10524 置旗）
→ 套入 m_ExtraDamagePack.<slot>（X2GameUnit.h:593 ExtraDamagePack，欄位=EDT 對應）
→ 每幀 tick：m_DamagePerSec 扣血，扣前過
  `GetDamageReduceByResistExtraDamage`（X2GUUser.cpp:23517，socket 的
  ResistExtraDamageType 命中則減傷；呼叫 :8567 Fire / :8571 Lightning）
  m_fElapsedTimeToEffectDamage 控制特效間隔；m_Accumulation 疊層
```
`ExtraDamageData`（X2DamageManager.h:553）欄位：`m_ExtraDamageType, m_fTime,
m_DamagePerSec, m_Accumulation, m_fElapsedTimeToEffectDamage, m_fRate(發動率),
m_Damage, m_iLevel/m_iAddLevel, m_bIgnoreResist`（KProtectedType 包裝防竄改）。

### 8.2 `EXTRA_DAMAGE_TYPE` 枚舉（X2DamageManager.h:248–375，60+ 值）
| 組 | 值 |
|----|-----|
| 基礎 | NONE, POISON, SLOW, FIRE, CURSE, SILENCE, LIGHTNING, REVERSE_LEFT_RIGHT, COLD, Y_PRESSED |
| 強擊系列 | FIRE_SMASH, COLD_SMASH, EVENT_SMASH, LIGHTNING_SMASH, FLAME_SMASH, STARLIGHT_SMASH, CAMILLA_SMASH |
| 狀態 | FROZEN, STUN, ENTANGLE, DULL, AGING, BLIND, PANIC, PAIN, LEG_WOUND, LEG_SHOT, WEAPON_BREAK, ARMOR_BREAK, TIME_BOMB, WATER_HOLD, BIGHEAD, Y_PRESSED |
| 資源/規則 | MANA_DAMAGE, DAMAGE_RATE, DOUBLE_ATTACK, MAGIC_DEFENCE_DEBUFF, STIGMA_DEBUFF, ATTACK_ALL_TEAM, RUNJUMP_SPEED, SCALE_CRITICAL_BUFF, BERSERKER_BUFF, MANA_BUFF |
| 召喚/環境 | POISON_CLOUD, DRYAD, ICE_STING, FIRE_BALL, CURSE_CLOUD, WIND_STORM, EARTH_QUAKE, FALLING_ROCK, SANDSTORM, WIND_VIBRATION, BREEZE_ACCEL, EVIL_SWORD, FIRE_WRAITH |
| 職業特化 | SMOKE_BLIND(Raven), FLASH_BANG(Eve), MARK_OF_COMMANDER(Chung), HEAD_SHOT, TRANSIT_DEBUFF, BLEEDING, START_OF_DELAYED_FIRING(Rena), … |

（完整行為表 = `DamageReact_ExtraDamage` switch 逐案，:9972–11200 —— 待逐案。）
