# 08 — Buff 系統（Templet 三件套 · Factor · 疊加 · 與傷害/速度的掛鉤）

> 對應原始碼：`X2BuffTemplet.{h,cpp}`（1145/1398 行）、`X2BuffFactor.{h,cpp}`（859/2690）、
> `X2BuffBehaviorTemplet`（1004/…）、`X2BuffFinalizerTemplet`（587/1753）、
> `X2BuffDisplayerTemplet`（478/1143）、`X2BuffTempletManager`（50/193）、`X2PremiumBuffManager`。
> 資料檔：`data036/BuffTemplet.lua`、`data036/BattleFieldBuffTemplet.lua`、`BuffFactor` 相關 lua。

---

## 1. 三層架構

```
BuffTemplet.lua（資料）
   │  CX2BuffTemplet::ParsingScript（X2BuffTemplet.cpp:17）
   ▼
CX2BuffTemplet（藍圖，GetClonePtr 每次套用克隆一份）
   ├─ Behavior[]   — 每幀效果（BBT_*）
   ├─ Finalizer[]  — 結束條件（BFT_*）
   └─ Displayer[]  — 視覺/音效（BDT_*）
   │  SetFactor(buffFactor, unit) / SetFactorFromPacket(KBuffFactor)
   ▼
單位容器（CX2GameUnit.h）
   ├─ m_vecBuffTempletPtr  :3920  — 生效中的 buff（vector：查找是迴圈不是 map find）
   └─ m_vecBuffFactorPtr   :3934  — 常駐因子（裝備/寵物/稱號給的，永遠帶著）
   │  OnFrameMoveBuff（X2GameUnit.cpp:12635，每幀）
   ▼
CX2BuffTemplet::OnFrameMove：Behavior → FinalizerAndCheckFinish → Displayer
   結束 → DoFinishBehavior / DoFinishDisplayer + ReserveToFinish
```

- 藍圖克隆（copy ctor 深拷三條 vector + identity/accumulation），因為**同 id 可多份並存**
  （`m_uiUniqueNum` 區分重複套用）。
- 載入：`BuffTemplet.lua`（`X2StateLoading.cpp:674` 經 `PremiumBuffManager::OpenScriptFile`）、
  `BattleFieldBuffTemplet.lua`（`X2BuffTempletManager.cpp:22`）。

## 2. BuffTemplet.lua 表結構（ParsingScript，:17–98）

```lua
BUFF_TEMPLET_ID   = BUFF_TEMPLET_ID.BTI_xxx   -- 枚舉 → m_BuffIdentity.m_eBuffTempletID
IS_WORLD_BUFF     = false
IS_DEBUF          = false
ACCUMULATION_LIMIT = 0        -- 0=可重複並存, 1=替換, ≥2=可疊 N 層
ACCUMULATION_MULTIPLIER = x   -- 疊層時的倍率（→ UCM_ACCUMULATION_MULTIPLIER）
REGIST_TYPE       = 0         -- 對應 ENCHANT_TYPE 的抗性（UCM_REGIST_TYPE）
BEHAVIOR = { ... }            -- 子表依 BUFF_BEHAVIOR_TYPE 分派（BehaviorTemplet）
FINALIZER = { ... }
DISPLAYER = { ... }
BUFF_ICON_TEXTURE_NAME / BUFF_ICON_TEXTURE_KEY / BUFF_NAME / BUFF_DESC
-- 行為特例 key（X2BuffTemplet.cpp:869+，PhantomSword 等）：
PHANTOM_BLADE_DAMAGE_DATA_NAME / _ATTACK_TIME_INDEX / _BACK_SPEED_X/Y / _REACT_TYPE
BIG_BANG_STREAM = { ... }     -- :1212 自定義行為子表
```

## 3. 枚舉總表（X2BuffFactor.h）

### 3.1 `BUFF_BEHAVIOR_TYPE`（:10，約 70 值）— 每幀效果
| 類別 | 值 |
|---|---|
| 資源/秒 | `BBT_CHANGE_NOW_HP_PER_SECOND` / `NOW_MP_PER_SECOND` |
| 屬性改變 | `CHANGE_MAX_HP/MP`、`PHYSIC/MAGIC_ATTACK/DEFENCE`、`ANIM_SPEED`、`WALK_RUN_SPEED`、`JUMP_POWER`、`ACCURACY`、`AVOIDANCE`、`CRITICAL_RATE/ATTACK`、`ANTI_CRITICAL_RATE`、`CRITICAL_DEFENCE`、`ADDITIONAL_ATTACK/DEFENCE` |
| **傷害倍率** | `CHANGE_FINAL_DAMAGE_MULTIPLIER_MELEE/RANGE_ATTACK`（→ 06 §4.5 ④ 的 `GetAdditionalFinalDamageMultiplier*`）、`CHANGE_FINAL_DEFENCE_MULTIPLIER`（→ 同 ④ defender 側）、`CHANGE_FORCE_DOWN_MULTIPLIER_MELEE/RANGE` |
| 行動限制 | `DASH/ATTACK/SKILL_ATTACK/ZX/Z/X_ATTACK_IMPOSSIBLE`、`DOWN_IMPOSSIBLE`、`NEVER_MOVE`、`STUN`、`FROZEN`、`CAN_PASS_UNIT`、`ATTACK_ALL_TEAM` |
| 戰鬥資源 | `CHARGE_MP_HIT_MELEE/RANGE_ATTACK`、`CHARGE_MP_HITTED`、`ABSORB_EFFECT_ATTACK`、`DRAIN_HP_NORMAL_ATTACK`、`DOUBLE_ATTACK`、`RESET_SKILL_COOL_TIME`、`ADD_SKILL_LEVEL`、`CONSUME_MP_RATE` |
| 覺醒/超甲 | `CHANGE_HYPER_MODE`、`SUPER_ARMOR`、`CHANGE_HYPER_CHARGE_SPEED` |
| 屬性抗/攻 | `CHANGE_ATTRIBUTE_{BLAZE,WATER,NATURE,WIND,LIGHT,DARK}_DEFENCE`、`EVERY_ATTRIBUTE_DEFENCE`、各 `_ATTACK_RATE`、`CHANGE_ENCHANT_ATTACK_RATE` |
| 結構性 | `CREATE_BUFF_FACTOR`（期間掛因子）、`EFFECT_SET_WITH_DAMAGE`（同步 PowerRate 的傷害 EffectSet）、`FINISH_OTHER_BUFF_DEBUFF`、`REFLECT_MAGIC`、`CHANGE_UNIT_SCALE`、`CHANGE_ATTACK_BY_TYPE`、`CHANGE_ATTACK_SPHERE_SCALE`、`CUSTOM_FUNCTION`（C++ 硬編鉤子，在 CommonStateStart/FrameMove/StateEnd 跑）、`EMPTY` |

### 3.2 其餘枚舉
- `BUFF_DURATION_TIME_TYPE`（:110）：`NORMAL_TIME / RANDOM_TIME / RELATION_HYPER_MODE_COUNT`
- `BUFF_USE_COUNT_TYPE`（:118）：以自身/敵方 buff/debuff 數量作倍率
- `BUFF_FINALIZER_TYPE`（:127）：`TIME / HIT_COUNT / HITTED_COUNT / STATE_CHANGE / DAMAGE_VALUE /
  PASS_HP / PASS_MP / IMMEDIATE（1 幀後）/ DUNGEON_STAGE_CHANGE / LIVE_CREATOR（施放者死→結）/
  FINISH_HYPER / RIDING_ON_OR_NOT / X2STATE_CHANGE`
- `BUFF_CHANGE_TYPE`（:147）：`SWAP_VALUE（覆蓋）/ FIX_VALUE（固定）/ RELATION_VALUE（聯動）/ PERCENT`
- `BUFF_RELATION_TYPE`（:156）：聯動來源 `MAX_HP / PHYSIC/MAGIC/MIX_ATTACK / PHYSIC/MAGIC/MIX_DEFENCE`
- `BUFF_DISPLAYER_TYPE`（:168）：`RENDER_PARAM(_BY_UNIT_TYPE) / EFFECT_SET / UNIT_SLASH_TRACE /
  EFFECT_SET_MELEE_IMPACT_POINT / EFFECT_SET_HITTED / WEAPON_PARTICLE / AFTER_IMAGE / SOUND /
  WEAPON_AFTER_IMAGE / EFFECT_SET_CREATE_GAP / EFFECT_SET_NORMAL_ATTACK / EFFECT_SET_ONLY_MY_CLASS`
- `BUFF_ENCHANT_ATTRIBUTE_TYPE`（:194）：全/火/冰/毒/穿/震/偷 屬性發動率強化
- `BUFF_TEMPLET_ID`（:205）：**0–1320**（稀疏；`BTI_HYPER_MODE=5`、`BTI_DEBUFF_FIRE=37`、
  `BTI_DEBUFF_STUN=52`…）
- `BUFF_FACTOR_ID`（:364）：**0 起**（`BFI_HYPER_MODE=1`…）

## 4. CX2BuffFactor（套用參數）

class（:571）核心欄位：`m_fRate`（掛上機率）、`m_bIgnoreRegistForRate`（是否受抗性折減）、
目標/來源 identity。三條進路：
1. **常駐**：裝備/寵物/稱號 → `m_vecBuffFactorPtr`（:3934）。
2. **觸發**：傷害資料 `BuffFactor` key（06 §5，`ParsingBuffFactor` X2DamageManager.cpp:3308）、
   技能程式 `SetBuffFactorToGameUnitByBuffFactorID(id, level)`（X2GameUnit.cpp:11056，
   先查 `g_pData->GetBuffFactor(id)` 克隆再套用；packet 版 `SetFactorFromPacket(KBuffFactor)`）。
3. **反應中**：`ApplyBuffToGameUnitInDamageReact`（X2GameUnit.cpp:13571）、
   `DoCustomFunctionByBuffInDamageReact`（:13502，BBT_CUSTOM_FUNCTION 的受擊分身）。

## 5. 與既有文檔的掛鉤（重寫 1:1 要點）

- **速度鏈**（02）：`m_AdditionalWalkSpeed` 等 = `CX2AdditionalStatByBuff`（X2BuffTemplet.h:761）
  —— `BBT_CHANGE_WALK_RUN_SPEED` 等行為的落點；公式 `base(lua) → buff 因子 → socket %`。
- **傷害公式**（06 §4.5 ④）：`GetAdditionalFinalDamageMultiplierMelee/RangeAttack` 與
  `GetAdditionalFinalDefenceMultiplier` 就是 `BBT_CHANGE_FINAL_*_MULTIPLIER` 的讀取器。
- **狀態機**（04）：`BBT_STUN/BBT_FROZEN` = 「鎖在當前狀態」的行為模板；
  `BFT_STATE_CHANGE` 結束器 = 狀態一換 buff 就掉。
- **時間停止**（01 §4）：與 buff 的 `fStopTime` 互動（狀態表 STOP_* 窗，非 buff；勿混）。
- **抗性**：`REGIST_TYPE`（UCM）+ `m_bIgnoreRegistForRate` → 對 enchant resist 管線
  （06 §3.2 `ApplyEnchantResist`）。

## 6. TODO
- [ ] `BuffTemplet.lua` 實際條目抽樣（1–2 個 buff 的 BEHAVIOR/FINALIZER/DISPLAYER 子表全文）。
- [ ] `CX2BuffBehaviorTemplet::ParsingScript` 各 BBT 子表 key 全表。
- [ ] `OnFrameMoveBuff` 迭代細節（erase 時機、uniqueNum 查找、packet 同步）。
- [ ] `CX2PremiumBuffManager` 與主 BuffTemplet 載入的確切分工。
- [ ] X2SkillTree / X2UserSkillTree（技能樹資料與 SkillTemplet 欄位）——獨立文件。
