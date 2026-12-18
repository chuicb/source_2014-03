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
- [x] DamageReact 8960–9440 細節 —— 已解，見 §10（critical 分支、HIT_ADD_MP、
      TECH_POINT、傷害數字紅/黃）。×2 = Double Attack 見 §3.2 表。
- [x] DamageReact 9600–9930 收尾 —— 已解，見 §11（受擊音效矩陣、相機 shake、Double Attack 延遲特效、ForceDown、EffectSet 清理、PostProcessEnchantDamage）。
- [x] `CalcHitDodgePercent` 閃避公式 —— 已解，見 §2 末（命中−閃避、反擊窗必中、
      SRO_HIT_DODGE 擲骰、miss → RT_NO_DAMAGE + 逆轉公會技）。
- [x] `UnitToUnit` :1260–1594 完整碰撞迭代 —— 已解，見 §13。
- [x] `CalcLevelFactorForFinalDamage` / `CalcExtraAttackPower` / `GetItemAttackPower` —— 已解，見 §9。
- [x] NPC 端 `CX2GUNPC::DamageReact` 與 user 端差異 —— 已解，見 §12。
- [x] `SetExtraDamageData` 與 ExtraDamagePack —— 已解（§8；含 §8.3 全 51 EDT 行為表）。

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

### 8.3 派發結構與 per-EDT 行為表（原「待逐案」已解）

```
DamageReact_ExtraDamage（X2GUUser.cpp:9972）
  GRAPPLE/THROW → return
  LevelCorrectionExtraDamage ×4 槽：m_ExtraDamage / 攻擊者 m_BufExtraDamage /
    m_SocketExtraDamage / m_MultipleExtraDamage[]（NEW_EXTRA_DAMAGE，:9999-10015）
  一顆 randVal = GetRandomFloat() 供全部槽：
    m_ExtraDamage：rate > randVal → Process_ExtraDamage
    m_BufExtraDamage（取攻擊者 DamageData）：rate > randVal 且
      （非 AT_EFFECT 或 m_bApplyExtraDamage）且 !m_bNoBuff 且非 AT_SPECIAL → Process
    m_SocketExtraDamage：非 AT_SPECIAL 且 rate > randVal → Process
    m_MultipleExtraDamage[i]：逐條同規則 → Process
Process_ExtraDamage（:10215–11232）＝大 switch(m_ExtraDamageType)，51 案：
```

| EDT（:行） | 首動作摘要 |
|---|---|
| POISON :10224 | socket 免疫檢 → `ExtraDamagePack.m_Poison = data` |
| SLOW :10250 | 免疫檢 → m_Slow；`ApplyEnchantResist(ET_DARK)` 縮時 |
| FIRE :10268 | 免疫檢 → m_Fire（REITERATION：已著火則疊 DamagePerSec） |
| CURSE :10331 / LIGHTNING :10349 / COLD :10367 | 對應 slot + ET_DARK/ET_WIND/ET_WATER 抗性縮時 |
| MANA_DAMAGE :10384 | `fDamageMP = NowMp × m_fDamageRate` → SetNowMp + PicChar |
| FIRE/COLD/EVENT/CAMILLA/EVENT_SMASH_2/3 :10439-10507 | **純視覺**：CreateSequence（Fire/Cold_Smash…、STR_CoupleHell/FightKing/EventSmash2）+ UpDownCrashCamera(30) |
| POISON_CLOUD :10508 / CURSE_CLOUD :10975 | `DamageEffect::CreateInstance(攻者, MAGIC_POWER_RATE)` 召喚雲 |
| DOUBLE_ATTACK :10522 | 非 AT_SPECIAL → `m_bDoubleAttack=true`（§3.2） |
| FROZEN :10535 | 免疫檢 → m_Frozen + ET_WATER 縮時 |
| ENTANGLE :10563 | 免疫檢 → m_Entangled（禁移） |
| TIME_BOMB :10581 | 免疫檢；已有時不覆蓋 → m_TimeBomb |
| DAMAGE_RATE :10604 | `fDamage = NowHp × m_Damage` → UpNowHp(−) + "HP -n" |
| STIGMA_DEBUFF :10625 | m_StigmaDebuff + `PlayEffectSet(EffectSet_Rena_Stigma_User)` |
| LIGHTNING_SMASH :10636 / ICE_STING :10663 / FIRE_BALL :10680 / FLAME_SMASH :11038 / FIRE_WRAITH :11048 / STARLIGHT_SMASH :11105 | `DamageEffect::CreateInstance(攻者, L"…")` 召喚攻擊特效（攻者 powerRate） |
| BLIND :10647 | m_Blind + m_fDamageRate→命中懲罰 |
| WATER_HOLD :10702 | 免疫檢 → m_WaterHold + ET_WATER |
| PANIC :10735 | 免疫檢 → m_Panic + UpDownCrashCamera(20,0.5) |
| PAIN :10750 | Accumulation==0 時收集 debuff factor 反制（見 §8.1） |
| HEAD_SHOT :10794 | `SetHittedExtraDamageHeadShot(true)`（Chung 脈衝） |
| BIGHEAD :10802 | 免疫檢 → **m_Aging** slot（大頭=老化） |
| TRANSIT_DEBUFF :10829 | 攻者 `ProcessTransitDebuff(this→攻者)` |
| ENCHANT_BLAZE/FROZEN/POISON/SHOCK :10839-10913 | 雙免疫（socket+Enchant ET_*）→ m_Enchant* slot + 粒子；bGetExtraDamage |
| WIND_STORM :10914 | EffectSet_EDT_WIND_STORM |
| EARTH_QUAKE :10931 | m_EarthQuake + `SetMoveSpeedFactor(0.5, time)` |
| RUNJUMP_SPEED :10991 | `SetVecMove/JumpSpeedFactor(m_fRunJumpRate, dur, SFI_SPEED_9, SFST_UPDATE)` |
| FLASH_BANG :11002 | m_FlashBang（致盲白屏，CommonFrameMoveStateAbnormalityFlashBang） |
| START_OF_DELAYED_FIRING :11068 | iArrowType=m_iLevel → StartOfDelayedFiringData（Rena 延遲箭） |
| FALLING_ROCK :11117 / SANDSTORM :11130 / WIND_VIBRATION :11142 / BREEZE_ACCEL :11153 | DamageEffect 於 impactPoint（+300 高 / land 高 / 攻者骨） |
| EVIL_SWORD :11163 / SPIRIT_SWORD :11173 / GHOST_SWORD :11183 | PlayEffectSet(EffectSet_EDT_*) |
| ACTIVE_DEBUFF :11196 | clone 攻者 `m_ptrBuffFactor` → 對 defender 套用 |

- 共同模式：`IsImmuneBySocketOption(EDT)`（socket 免疫）→ 填 `m_ExtraDamagePack.<slot>`
  → 屬性抗性 `ApplyEnchantResist(ET_*, fDuration)` 縮時 → `bGetExtraDamage=true`
  （受擊特效/音效旗標）。每幀 tick 與 resist 見 §8.1 管線。
- `m_ExtraDamagePack` 欄位即 §8.2 枚舉對應（X2GameUnit.h ExtraDamagePack）。

## 9. 等級補正與附加攻擊力公式（原 TODO）

（X2GameUnit.cpp；調用點 `GetFinalDamage` :1987 → :2261/:2262）

### 9.1 `CalcLevelFactorForFinalDamage`（:1699–1854）
```
豁免 → 1.0：事件/兒童節/樹節/萬聖節/情人節/防禦地城、
  Henir 挑戰模式（NEW_HENIR_DUNGEON 前）、Henir NPC↔NPC（:1714-1797）
等級取值：GT_DUNGEON — user→npc：unit level vs monster HardLevel；
                 npc→npc（召喚獸）：HardLevel vs HardLevel
          GT_PVP — 不補正（levels=0 → 因子 1）
fLvFactor：a==d → 1.0
           a<d（攻擊者等級低）→ 1 − (a−d)×0.127   （>1，增防）
           a>d                  → 1 − (a−d)×0.065   （<1，減防）
           下限 0（:1850）
```
**套用**（`GetFinalDamage`）：僅進**防禦率**（:2500，GT_DUNGEON/GT_BATTLE_FIELD）：
```
fDefencePowerRate = (fDefencePower × fLvFactor) / fFullDefencePowerByAttackerLevel
防禦曲線：MAGIC_DEFENCE_POWER_DELTA = 62/級，LV1 基準 = 410−62 = 348
          fFull = 348 + 62 × attackerLevel（:2425-2436）
GT_PVP（:2505）：fDefencePower / (348 + (fFull−348)×0.1)
技能減防：SI_P_ADM/COMMON_SHADOW_DATH → SA_UNFIXED_DEFENSE_REL（:2455-2479）
```

### 9.2 `CalcExtraAttackPower`（:1860–1982，強擊系列附加）
```
AT_SPECIAL → 0；用攻擊者自己的 DamageData.m_MultipleExtraDamage（非入參）
逐條：GetRandomFloat(SRO_ATTACK_EXTRA_DAMAGE_MULTIPLE+i) ≥ m_fRate → 跳過
  基礎強擊力：user → GetItemAttackPower(武器)；NPC → AtkPhysic+AtkMagic
  屬性抗性：FIRE_SMASH→ApplyEnchantResist(ET_BLAZE)、COLD→ET_WATER、
            EVENT/CAMILLA/EVENT_SMASH_2/3→ET_DARK（:1920-1948）
  係數：FIRE/COLD_SMASH ×0.2；EVENT/CAMILLA/… ×0.4（MAGIC_*_RATE，:1952-1975）
累加 → return（GetFinalDamage :2262；併入 fAttackPower :2356-2400）
```

### 9.3 `GetItemAttackPower`（:1401+）
```
預設武器 = EP_WEAPON_HAND；damageType：DT_PHYSIC/MAGIC/WEAPON_* → 武器 stat
  （SERV_NEW_ITEM_SYSTEM_2013_05 走 ItemStatCalculator.CalculateItemStat）
  MIX → 武器物理+魔法；再 + 使用者 stat（fStatPhysicAtk/fStatMagicAtk）
socket 連動等級（PVP_SEASON2_SOCKET，PVP 狀態）：
  fItemAttackPower = (weaponPhysic+weaponMagic) × (unitLevel + socketAddLevel)（:1566）
地城特例：Henir 挑戰 / 防禦地城 → 只算使用者 stat（fStatPhysic+fStatMagic，:1590-1608）
```

### 9.4 攻擊力合成（GetFinalDamage :2334-2400）
```
DT_PHYSIC：fAttackPower = fPhysicAttack + AddOnStat.m_fAtkPhysic + fExtraAttackPower
DT_MAGIC： fAttackPower = fMagicAttack + AddOnStat.m_fAtkMagic  + fExtraAttackPower
（:2384/:2392 路徑改用 GetItemAttackPower(DT_PHYSIC/DT_MAGIC) + extra）
→ :2631/:2637 fAttackerPowerRateByMotion += fAttackPower × (物理|魔法) 係數
```

## 10. DamageReact 8960–9440：爆擊/背擊/吸血/受擊 MP（原 TODO）

（X2GUUser::DamageReact :7596 起；本節行號 = 8960-9660 區段）

### 10.1 爆擊判定與倍率
```
fCriticalRate = attacker.GetCriticalPercent(damageType, DamageData.m_fCriticalRate)   :8979
  = GetCriticalRate()（= m_AdditionalCriticalRate.GetResultValue()，CX2AdditionalStatByBuff
    buff/選項聚合，X2GameUnit.h:4485/:2619）+ fExtraCritical
    + Raven 被動 m_fPassiveCriticalRate + 寵物應援 m_petCheer.m_fCriticalRate
    + 魔法系傷害：GetAddMagicAttackCriticalRate + m_fShadowOfDisasterRate（:22866-22907）
修正：WayOfSword SetCriticalPercent_WayOfSword（:8982）；背擊 ×1.5（ADD_BACKATTACK :8987）；
  防禦方 m_fAntiCriticalRate 扣減下限 0（Chung :8993）
擲骰：GetRandomFloat(SRO_ATTACK_CRITICAL) <= fCriticalRate
  （Chung 現金技路徑：防禦方擲值 GetCriticalValueFromDefender() ≤ rate —— :10491，
    其值 = rand − Panic.m_fCriticalRateToDefender − GetAntiCritialRate()）
```
**中爆後**（:9015-9077）：
```
bShowRedPicture = true
fDefenderCriticalValue：Rena Stigma debuff → m_DamagePerSec（:9022）
魔法系（EL）：rate = attacker.GetCriticalValue(def) + AddMagicAttackCriticalDamageRate
              + m_fApplyCriticalDamage(memo)；× defender.GetCriticalDefence()；fFinalDamage *= rate
  （GetCriticalValue 預設 = GetCriticalAttack() = m_AdditionalCriticalAttack.GetResultValue()；
    Chung 另覆寫 :6973）
物理系：fCritical = GetCriticalValue × GetCriticalDefence；**僅 fCritical ≥ 1.0 才乘**（:9068-9071）
特效：粒子 CriticalHit01（位置 +20）、相機 ImpactForward(25,150,15,0.6,1)
      （無背擊時 UpDownCrash(40,0.3)）、音效 Critical_Hit.wav、bCriticalHit
```

### 10.2 背擊（非爆擊時，ADD_BACKATTACK :9080-9091）
`fFinalDamage × 1.1`、相機 UpDownCrash(50,0.3)、音效 HitKingNasod.wav、
粒子 damage_backAttack_P01（頭骨 +110）。

### 10.3 Double Attack 與吸血（:9093-9150）
```
AT_NORMAL && IsDoubleAttackByBuff → m_bDoubleAttack
fFinalDamage × 2（紅字）；UI 顯示 ×0.5 再畫兩次（SetDoubleAttack，§3.2）
吸血：m_fDrainHpRate > 0 && !AT_SPECIAL → drain = fFinal×rate；
  PicCharGreen "HP+ n" + attacker.UpNowMp…（UpNowHp）（:9130-9146）
  Battle Magician MP 吸取：m_fDrainMpByReact × rate，雙方 PicChar 綠/紅（:9150+）
```

### 10.4 受擊 MP（HIT_ADD_MP）與 TECH_POINT
```
HIT_ADD_MP：X2DamageManager.cpp:277 lua 表 → DamageData.fHitAddMP（預設 6.0）
受擊 MP 結算（:9546-9660，m_bUpMPThisFrame 每幀一次）：
  fIncreaseMpRate 初值 1.0
    × CalcVigorMpUpOnDamageReact(WayOfSword)（Elsword 剑勢）
    × 公會技 SA_MP_GAIN_GET_HIT_REL（精神集中）；fIncreaseSoulRate += SA_SOUL_GAIN_GET_HIT_REL（憤怒）
    × SpiritualizedFury（:9602）；隊伍人數優勢 teamAdv、現金道具 m_fUpMPAtAttackOrDamage
  GT_PVP：SetBasicStatValueChargeMpHitted((3.0 + 2×teamAdv) × fIncreaseMpRate)（:9657）
TECH_POINT：DamageData.techPoint > 0 → g_pX2Game->AddTechPoint（:12483）；
  另狀態 lua "TECH_POINT"（:13874-13878，Eve 召喚必殺）
```

### 10.5 傷害數字（:9310-9338）
```
fFinalDamageToShow = fFinalDamage（Double Attack ×0.5 分兩次顯示）
紅字 PicCharRed：爆擊 bShowRedPicture / 背擊 / Double Attack
黃字 PicChar（m_pPicChar）：一般傷害
（數字渲染 = rendering/05 PicChar 粒子字）
```
其它同段：Quicken Guard（Ara）×0（:9190）、Elesis GM 挑釁反擊 → RT_SMALL_DAMAGE + 傷害0
（:9215-9245）、`GetAdditionalDefence` 減免 / `GetAdditionalAttackDamage` 加成
（Double Attack 加兩次，:9260-9290）、死亡技能 SoftBody/Resurrection 檢查（:9370+）、
`UpNowHp(-fFinalDamage)`（:9488）。


## 11. DamageReact 9600–9930 收尾（原 TODO）

### 11.1 受擊音效與相機（:8186-8260）
```
GetDamageSound(hitType, hittedType)（X2DamageManager.cpp:2649）：
  m_DamageSoundName[hitType][hittedType] → [hitType][HTD_DEFAULT] → [HT_DEFAULT][HTD_DEFAULT] → NULL
  （HT_NO_SOUND / HTD_NO_SOUND 直接無聲）
RT_NO_DAMAGE / RT_SENSOR 不播；RT_REVENGE 亦不播（:8187）
播出後存 wstrHitSound（Double Attack 延遲用）
相機：FocusUnit 才抖 —— m_eCameraShakeType（DECT_UP_DOWN→UpDownCrashCamera、
  DECT_LEFT_RIGHT→ShakeLeftRight、*_NO_RESET 變體，:8214+；間隔/時間 = fCameraCrashGap/Time）
```

### 11.2 Double Attack 延遲演出（SetDoubleAttack :5387 / DamageDoubleAttack :9926）
```
DamageReact 中：SetDoubleAttack(wstrHitSound, fFinalDamageToShow, impactPoint)
  （存 m_wstrHitSound/m_fFinalDamage/m_vImpactPoint，m_fDoubleAttackTime=0）
OnFrameMove：m_fDoubleAttackTime += dt；≥0.2s && m_bDoubleAttack → DamageDoubleAttack()（X2GUUser.cpp:6727-6730）
DamageDoubleAttack：
  播 wstrHitSound；頭骨 +70 畫紅字（m_fFinalDamage 整數）
  impactPoint 加 ±10 隨機抖動 → 4 粒子：RevengeImpact / DamageImpact / DamageImpactCore /
    DamageImpactSlash（各 SetScaleFactor 1.5）；UpDownCrashCamera(20)
```

### 11.3 MP/覺醒結算尾（:9645-9700）
```
PVP：(3+2×teamAdv)×fIncreaseMpRate；地城/戰場：×0.8（SetBasicStatValueChargeMpHitted
  → CheckAndUpdateAdditionalChargeMpHitted → UpNowMp(GetChargeMpHitted())）
覺醒：HyperModeCount<3 且非 HpPercentUp → UpNowSoul((2×(1+HyperChargeSpeed)+2×teamAdv)×fIncreaseSoulRate)
m_bUpMPThisFrame=true；寵物 pPet->DamageReact(fMpPet)
```

### 11.4 攻擊者記錄與 ForceDown（:9703-9830）
```
AddToDamagedMap + SetGameUnitWhoAttackedMe：user 直接記；召喚獸（NAT_ALLY）記主人；
  PvPBot/ally team 記 owner（:9707-9775）
ForceDown：fForceDownValue − m_fDecreaseForceDown；penetrate → −10（:9790-9800）；
  Elesis 上級騎士熟練 ×SA_FORCE_DOWN_REL；AddForceDownDelay；
  自身 UI：CrashMyStateGageUI（紅閃）
```

### 11.5 其它收尾
```
公會技 無盡體力：受擊時計數回血 + InfiniteStrengthLight 粒子（:9820-9850）
統計：m_fRealDamage、m_iTotalAttackedDamage（地城 Rank）
Raven 怒氣：fFinalDamage/MaxHp×500 → AddRageGuage（Hyper 中）；Eve 同型 AddManuverGauge（:9870-9895）
EffectSet 清理：非超甲/非無敵/非 dummy → DeleteEffectSetOnDamageReact
  （X2GameUnit.cpp:5744：StopEffectSet(m_vecEffectSetToDeleteOnDamageReact)；
   開關 = 狀態 lua DELETE_EFFECT_SET_ON_DAMAGE_REACT :5714）
PVP_ZOOM_CAMERA SetSubZoomCameraTimer；laughter damage 表情
PostProcessEnchantDamage（X2GameUnit.cpp:14983）＝僅 m_bPenetrate=false（連擊穿透修正）
```


## 12. NPC 端 DamageReact 差異（CX2GUNPC.cpp:8399–10025，原 TODO）

| 面相 | user（§3/§10/§11） | NPC |
|------|---------------------|-----|
| 網路模擬 | 本機直接執行 | **非本機網關**（X2OPTIMIZE_NPC_NONHOST_SIM Simulation）：`bLocalUnit ∥ bDamageReactStateChange` 才做擊退/狀態（:8547/:9049）；受非本機攻擊時以攻擊者 `AvgPingTime(+Std)` 做 lag 補償（`X2GUNPC_NONHOST_SIM_MINIMUM_DELAY`，:8486-8510）；狀態切換失敗回滾 `nowSpeed.x`（:9275）；`KNonHostReaction` 分析回報（:1314/:9266） |
| 擊退速度 | 同 reActType switch | 同 + `bArrangedFly` 分視角方向、`RT_THROW` 抓取專案（:9055-9105）；前置條件：非超甲/非 guard/非冰結 |
| Guard | （使用者技能） | **NPC 格擋**：`m_bUseGuardCollisionBox` + `DamageGuardPercent` + `bGuardFront`（:8979-9015）→ `m_bGuard` 擋掉音效/extra damage（m_bDrainMana 例外） |
| 受擊音效 | GetDamageSound 矩陣 | 同 + guard 時不播（:9135）；SHOW_ONLY_MY_DAMAGE 選項可關（:9115-9128） |
| 爆擊 | §10.1 全套 | **同公式**（:9392-9458：GetCriticalPercent、WayOfSword、背擊×1.5、anti-crit、Stigma、魔法/物理倍率分支） |
| 受擊 MP/TECH_POINT | §10.4 | **無**（NPC 無 MP/覺醒/tech） |
| Double Attack | §3.2/§11.2 | `m_eDoubleAttack=DOUBLE_ATTACK_NONE` 重置（:8418）；NPC 版 DamageDoubleAttack :10025 |
| ExtraDamage | §8 管線 | + `EDT_DULL` 對非 NCT_BASIC 豁免（:9210）；`ProcessEnchant` 用2顆 RNG（SRO_ATTACK_EXTRA_DAMAGE_ENCHANT+0/1，:9217）；`LevelCorrectionExtraDamage`（:10269，以怪物等級補正）；`bApplyExtraDamageOfAttacker=true` + bAttackedByMe 顯示旗標 |
| Buff 代理 | 同 | `DoCustomFunctionByBuffInDamageReact` → `ApplyBuffToGameUnitInDamageReact` → `PlayEffectSetHittedByBuff` → `DoDelegateProcess*`（:9226-9232） |
| StopTime/受擊光 | （見04） | `SetStopTime(fStopTimeDef)+SetStop2Time(0)+m_fCoolTime=0`（非超甲/非 dummy/非 NO_DAMAGE，:9240）；`m_DamageLightTime=0.2` |
| 死亡飛出 | — | `DIE_FLY`：RT_UP/FLY/DRAG_UP → m_bDieFly（:9152） |
| 獨有 | SkillNote/骨盾/WayOfSword 消耗/選項數值化/公會技/怒氣槽/挑釁反擊（§10.5） | `DamageReact_HitCount`（:11369 連擊計數）、`DamageReact_Rage`（:11461）、`Process_ReflectDamage`（:10414 反傷）、`DamageReactStateChange_CheckOnly`（:12357）、BBT_STUN 受擊解除（:9180） |
| 收尾 | PostProcessEnchantDamage（§11.5） | 同（:10018） |

狀態切換：`DamageReactStateChange(pDamageData, iAttackerUnitIndex)`（:11547，帶攻擊者 index
供 NPC AI 朝向/仇恨）；user 端為 `DamageReactStateChange`（X2GUUser.cpp:11233，帶 iRevengeAttack）。


## 13. UnitToUnit 碰撞迭代（X2DamageManager.cpp:1260–1594，原 TODO）

```
UnitToUnit(pDamageData, bAttackOnlyThisUnit, attackUnitUID)
  attacker = optrAttackerGameUnit；NULL → false
  [GRAPPLING] RT_THROW → 目標 = 被抓單位（GetUnitGrappledByMe），直接 DamageReact
      + hitUnit{fHitGap} push + AttackResult，return true（不走迴圈）
  迴圈 i = 0..GetUnitNum()：
    過濾器（依序）：
      ① defender NULL → skip
      ② m_bOnlyAttackBasic → 只打 NCT_BASIC（UPGRADE_RAVEN）
      ③ RT_GRAPPLE → 已被抓者不可再抓（GetUnitGrapplingMe）
      ④ 隊伍：m_bAttackOurTeam（地城道具）→ 同隊才打 / 指定 UID；
 !m_bAttackAllTeam → 敵隊才打（bAttackOnlyThisUnit 時僅限 attackUnitUID）；
         TrappingRanger 同盟隊 skip；m_bAttackAllTeam → 只排除自己
      ⑤ GUSI_DIE → skip
      ⑥ hitUnitList 已含此 defender → skip（firstHit=false；fHitGap 由外部遞減允許再擊）
      ⑦ m_pCollision NULL → skip
    碰撞：CollisionDataCheckFromUnitToUnit（:3256）：
      attacker.GetAttackListSet() vs defender set → 否則 SubAttackListSet →
      否則逐個 pair sub-attack set；命中 → collType（CT_GUARD → m_bGuard=true）
    命中骰：fHitPercent = CalcHitDodgePercent（§2）；m_bNoMiss → 1.0；
      HP/MP 回復型（m_fHpPercentUp/m_fMpPercentUp/m_fIncreaseMP）→ 永不 miss；
      擲 SRO_HIT_DODGE > fHitPercent → miss
    命中：[ADD_RENA_SYSTEM] attacker 為 user → AdjustDamageDataBeforeDamageReact；
      defender->DamageReact（§3）
    miss：頭骨+70 粒子 EvasionHit01 → reActResult = RT_NO_DAMAGE；
      兩側 GuildSkillProcess(SI_GP_COMMON_CHANCE_TO_REVERSE)（逆轉機會）；
      m_eFirstAttack = FAC_FIRST_ATTACK（Rena 首擊判定）；仍 push hitUnit（記 gap）
    hit 成立：retval=true；push hitUnit{fRemainGap=fHitGap}；
      attacker->AttackResult()；AttackResultByType（user/NPC）；TrappingRanger ProcessVPP
    RT_GRAPPLE → 一次只抓一隻，直接 return
  return retval
```
- `hitUnitList` = 本次傷害已命中名單（防同幀重複 + 提供 fHitGap 再擊間隔，
  與 §2 Hit Gap 配對）；`reActResult` 每目標由 `reActType` 重設（:1440）。
- `CollisionDataCheckFromUnitToUnit`（:3256-3284）＝三層 attack set 掃描；
  防禦方用 `GetCollisionListSet()`（碰撞資料定義見 physics/03 linemap/碰撞資料）。
