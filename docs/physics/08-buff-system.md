# 08 — Buff 系統（Templet 三件套 · Factor · 疊加 · 與傷害/速度的掛鉤）

> 對應原始碼：`X2BuffTemplet.{h,cpp}`（1145/1398 行）、`X2BuffFactor.{h,cpp}`（859/2690）、
> `X2BuffBehaviorTemplet`（1004/…）、`X2BuffFinalizerTemplet`（587/1753）、
> `X2BuffDisplayerTemplet`（478/1143）、`X2BuffTempletManager`（50/193）、`X2PremiumBuffManager`。
> 資料檔（data036，已反編譯）：**`BattleFieldBuffTemplet.lua`（323KB，319 條主 templet）**、
> `BattleFieldBuffFactor.lua`（364 條 factor）、`BuffTemplet.lua`（56 條，**PremiumBuff 用**，見 §1）。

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
- **載入鏈（已核對，三檔三管理者）**：
  1. `X2StateStartUp.cpp:181` → `CX2BuffTempletManager::OpenScriptFileForTemplet()`
     （X2BuffTempletManager.cpp:22）→ `BattleFieldBuffTemplet.lua` →
     `g_pBuffTempletManager:AddBuffTemplet_LUA({...})` ×**319** → `ParsingScript` →
     `m_mapBuffTempletPtr`（AddBuffTemplet_LUA :52）。
  2. `X2StateStartUp.cpp:182` → `OpenScriptFileForFactor()` → `BattleFieldBuffFactor.lua` →
     `AddBuffFactor_LUA` ×**364**：`BUFF_FACTOR_ID` 必須 = `m_vecBuffFactorPtr.size()+1`
     （**ID 即 vector 序**，:79 驗證）→ `ParsingBuffFactor` → push_back。
  3. `X2StateLoading.cpp:674` → `PremiumBuffManager::OpenScriptFile("BuffTemplet.lua")`
     （decl 綁 `BuffManager`）→ `BuffManager:AddBuffInfo{...}` ×**56** →
     `AddBuffInfo_LUA`（X2PremiumBuffManager.cpp:976）→ `CX2PremiumBuffTemplet::ParsingScript`
     → `m_mapPremiumBuffTempletMap`。**這是「高級 Buff」（寵物/套裝/稱號的圖示+時長+
     socket option 列表），與主戰鬥 buff templet 是兩套系統**（TODO §6 分工已結）。

## 2. Templet 表結構（`BattleFieldBuffTemplet.lua` → ParsingScript，X2BuffTemplet.cpp:17–98）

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

## 6. 實條目抽樣 + 迭代細節（原 TODO 1/3/4 已結）

### 6.1 條目全文抽樣（BattleFieldBuffTemplet.lua）

```lua
-- 沉默 debuff（簡易型，行為無參數）
g_pBuffTempletManager:AddBuffTemplet_LUA({
	ACCUMULATION_LIMIT = 1,
	BUFF_ICON_TEXTURE_KEY = "Debuff_Icon_SILENCE",
	BUFF_ICON_TEXTURE_NAME = "DLG_UI_Common_Texture_Buff.tga",
	BUFF_TEMPLET_ID = BUFF_TEMPLET_ID.BTI_DEBUFF_SILENCE,
	IS_WORLD_BUFF = FALSE,  IS_DEBUF = TRUE,
	REGIST_TYPE = ENCHANT_TYPE.ET_NONE,
	BEHAVIOR = {
		COMBINATION = { BUFF_BEHAVIOR_TYPE.BBT_ATTACK_IMPOSSIBLE,
		                BUFF_BEHAVIOR_TYPE.BBT_DASH_IMPOSSIBLE },
		BBT_ATTACK_IMPOSSIBLE = {},   -- 無參數行為：空子表即可
		BBT_DASH_IMPOSSIBLE = {}
	},
	FINALIZER = {
		COMBINATION = { BUFF_FINALIZER_TYPE.BFT_TIME },
		BFT_TIME = { BUFF_DURATION_TIME_TYPE = BUFF_DURATION_TIME_TYPE.BDTT_NORMAL_TIME }
	}
})
-- 攻擊增益（帶參數行為；全文照錄）
g_pBuffTempletManager:AddBuffTemplet_LUA({
	ACCUMULATION_LIMIT = 1,
	BUFF_ICON_TEXTURE_KEY = "Buff_Icon_Reversal_Soldier",
	BUFF_ICON_TEXTURE_NAME = "DLG_UI_Common_Texture_Buff.tga",
	BUFF_TEMPLET_ID = BUFF_TEMPLET_ID.BTI_REVERSAL_SOLDIER,
	IS_WORLD_BUFF = FALSE,
	IS_DEBUF = FALSE,
	REGIST_TYPE = ENCHANT_TYPE.ET_NONE,
	BEHAVIOR = {
		COMBINATION = {
			BUFF_BEHAVIOR_TYPE.BBT_CHANGE_PHYSIC_ATTACK,
			BUFF_BEHAVIOR_TYPE.BBT_CHANGE_MAGIC_ATTACK
		},
		BBT_CHANGE_PHYSIC_ATTACK = {
			BUFF_CHANGE_TYPE = BUFF_CHANGE_TYPE.BCT_PERCENT,
			BUFF_RELATION_TYPE = BUFF_RELATION_TYPE.BRT_END   -- 依 END 攻擊力取百分比
		},
		BBT_CHANGE_MAGIC_ATTACK = {
			BUFF_CHANGE_TYPE = BUFF_CHANGE_TYPE.BCT_PERCENT,
			BUFF_RELATION_TYPE = BUFF_RELATION_TYPE.BRT_END
		}
	},
	FINALIZER = {
		COMBINATION = { BUFF_FINALIZER_TYPE.BFT_PASS_HP },
		BFT_PASS_HP = {
			PASS_UP = TRUE,
			BUFF_CHANGE_TYPE = BUFF_CHANGE_TYPE.BCT_PERCENT
		}
	},
	BUFF_NAME = STR_ID_20612,
	BUFF_DESC = STR_ID_20613
})
```

結構定律：`BEHAVIOR/FINALIZER/DISPLAYER` 各含 `COMBINATION = {類型枚舉...}` 列表 +
**與枚舉同名的子表**放參數（`BBT_*`/`BFT_*`/`BDT_*`）；Displayer 可省略（ParsingScript
不對它 else 報錯）。

### 6.2 `OnFrameMoveBuff` 迭代（X2GameUnit.cpp:12635）

```cpp
while (vItr != end) {
    (*vItr)->OnFrameMove(this[, fElapsedTime]);   // Behavior → Finalizer 檢查 → Displayer
    if ((*vItr)->GetDidFinish()) {
        (IsDeBuff() ? SetNumOfDeBuff(n-1) : SetNumOfBuff(n-1));   // 計數器
        UnSetSpecificValueByBuffTempletID(id);                    // 回收 UCM 特值
        DoFinishBehavior(this);  DoFinishDisplayer(this);         // 結束鉤子
        [BUFF_ICON_UI] CX2GageManager::EraseBuff(uid, id, isDeBuff);
        vItr = m_vecBuffTempletPtr.erase(vItr);   // 安全：erase 回傳下一個
    } else ++vItr;
}
```

- `FinishAndClearAllBuff`（:12670+）：my unit 先 `GageManager::GetBuffFactorFromGameUnit`
  快照 → 全部 DoFinish* → `clear()+swap()` 釋放 → `ClearBuffList`。
- 結束來源 = `FinalizerAndCheckFinish`（時間/次數/狀態等，SetDidFinish）或外部
  `ReserveToFinish`；**packet 同步**：套用側把 KBuffFactor 送給非主機端
  `SetFactorFromPacket`（§4），幀內迭代本地執行，不逐幀同步。
- `ApplyRenderParam`（:12714+）：`m_vecRenderParamByBuffPtr.back()` 最後一個
  BDT_RENDER_PARAM 生效（renderType/cartoonTex/outLine/color/flicker）→ 接
  `docs/rendering/01` §5 RENDER_TYPE。

## 7. 剩餘 TODO
- [x] `ParsingCombinationBehavior` + 各 BBT 子表 key —— 已解，見 §8。
- [x] ~~X2SkillTree 獨立文件~~ → `docs/physics/09-skill-tree.md`。

## 8. ParsingCombinationBehavior 與 BBT 子表 key（原待辦）

### 8.1 機制（X2BuffBehaviorTemplet.cpp:28-160）
```
CX2BuffTempletManager::GetCombination（X2BuffTempletManager.cpp:126）：
  BeginTable("COMBINATION") → 1-based 數值序列 = behavior type 列表
ParsingCombinationBehavior（cpp:28）：對每個 type switch：
  CASE_BEHAVIOR_TEMPLET(Class, BBT_xxx) 宏（cpp:10-18）：
    new Class → ParsingBehaviorTemplateMethod(lua, STRINGIZE(BBT_xxx))
      （cpp:172-185：BeginTable(子表名) → virtual ParsingBehavior(lua)）
    失敗 → DISPLAY_ERROR
  BBT_EMPTY → return true（停止）；default → "Unknown Behavior Templet Type"
  EXCEPTION_BUFF_FACTOR_VER2：BBT_REFLECT_MAGIC 非 Ara build 跳過
```

### 8.2 BBT → 實作類別（switch 全表，cpp:52-146）
| 類別 | BBT |
|---|---|
| ChangeNowHpPerSecond / ChangeNowMpPerSecond | BBT_CHANGE_NOW_HP/MP_PER_SECOND |
| ReverseLeftRight | BBT_REVERSE_LEFT_RIGHT |
| Identity（共用） | DASH/ATTACK/SUPER_ARMOR/ATTACK_ALL_TEAM/DOWN/SKILL_ATTACK/ZX/Z/X_ATTACK_IMPOSSIBLE |
| ChangeStat（最大宗） | MAX_HP/MAX_MP、PHYSIC/MAGIC_ATTACK、PHYSIC/MAGIC_DEFENCE、ANIM_SPEED、WALK_RUN_SPEED、JUMP_POWER、ACCURACY、AVOIDANCE、CRITICAL_RATE/ATTACK/ANTI_CRITICAL_RATE/DEFENCE、ADDITIONAL_ATTACK/DEFENCE、CHARGE_MP_HIT_MELEE/HIT_RANGE/HITTED、FINAL_DAMAGE_MULTIPLIER_MELEE/RANGE、FINAL_DEFENCE_MULTIPLIER、FORCE_DOWN_MULTIPLIER_MELEE/RANGE、ATTRIBUTE_{BLAZE,WATER,NATURE,WIND,LIGHT,DARK,EVERY}_DEFENCE、DRAIN_HP_NORMAL_ATTACK、HYPER_CHARGE_SPEED |
| CreateBuffFactort / AbsorbEffectAttack / ChangeHyperMode / ResetSkillCoolTime / ChangeUnitScale / CustomFunction / EffectSetWithDamage / Stun / FinishOtherBuffDebuff / Freeze / CanPassUnit / NeverMove / ChangeAttackByType / ChangeEncahntAttackRate / DoubleAttack / ChangeAttackSphereScale / AddSkillLevel / ReflectMagic / ChangeConsumeMpRate | 各自單一 BBT（見 switch 原文） |

### 8.3 各類 ParsingBehavior lua key（18 個定義逐抄）
```
ChangeNowHp/MpPerSecond : BUFF_CHANGE_TYPE(enum), TIME_INTERVAL, DRAW_TEXT
ReverseLeftRight         : TIME_INTERVAL
ChangeStat               : BUFF_CHANGE_TYPE, BUFF_RELATION_TYPE
ResetSkillCoolTime       : BUFF_CHANGE_TYPE, SKILL_TYPE
ChangeUnitScale          : SCALE_X, SCALE_Y, SCALE_Z, USE_TIME_TO_RETURN
Freeze                   : IS_DOWN
CanPassUnit              : CAN_PASS_UNIT
NeverMove                : IS_GRAVITY
ChangeAttackByType / ChangeEncahntAttackRate / DoubleAttack / ReflectMagic /
ChangeConsumeMpRate      : BUFF_CHANGE_TYPE
ChangeAttackSphereScale  : ATTACK_SPHERE_NAME, SCALE
EffectSetWithDamage      : 序列子表（GetValue(i, wstrEffectSetName) 1-based）
FinishOtherBuffDebuff    : 序列子表（GetValue(i, uiBuffTempletID)）
（Identity/Stun/CustomFunction/AddSkillLevel 等以 inline/特殊解析，
  無標準 LUA_GET_VALUE key —— 觀其 ParsingBehavior 原文）
```
