# 物理 04 — 狀態機（State Machine）

> 對應原始碼：`X2Lib/X2GameUnit.{h,cpp}`（StateParam/UnitCondition）、
> `X2Lib/X2GUUser.{h,cpp}`（StateChange/DoState*/CommonFrameMove、InitState）、
> `X2Lib/X2GUElsword_SwordMan.cpp`（各角色 InitState，:918 起）。
> 資料側：單位 lua 的**純資料狀態表**（`docs/assets/02` §3）。

## 1. 三層結構

```
lua 純資料表（ESSI_WALK = {ANIM_NAME, PLAY_TYPE, …}）   ← 資料（無 function）
   │  MakeTableReference("ESSI_WALK", stateData.stateID)  （X2GUElsword_SwordMan.cpp:1368）
   ▼
StateParam（C++，X2GameUnit.h:707）+ SET_CB_FUNC 掛 C++ 回調
   │  m_StateList[stateID] = stateData;                    （:1364）
   ▼
運行時 UnitCondition（X2GameUnit.h:912）＋ 每幀 DoFrameMove*
```

- `UserUnitStateData`（X2GUUser.h:930）：`stateID(UCHAR), m_SPLevel, m_fPowerRate,
  m_eSkillID, m_bHyperState` + 9 個回調欄位：
  `StateInit / StateStartFuture / StateStart / OnFrameMoveFuture / OnFrameMove /
  OnCameraMove / OnEventProcess / StateEndFuture / StateEnd`。
- 回調在 `UserUnitStateDataMap`；`SET_CB_FUNC` 指派（X2GUElsword_SwordMan.cpp:918+）；
  未指派 → `Common*` 預設（X2GUUser）。
- 每次執行都在 `m_LuaManager.BeginTableByReference(stateID)` 作用域內，
  以 `LUA_GET_VALUE(..., "ANIM_NAME", …)` 等讀表（X2GUUser.cpp:13411 起）。

## 2. 資料結構

### 2.1 StateParam（X2GameUnit.h:707）

預設值（`Init()`）：
`bLandConnect/bCanPushUnit=true, bCanPassUnit=false, bInvincible/bSuperArmor=false,
revenge/reflex=-1, bResetCamera/bAllowDirChange/bApplyAnimMove/bFallDown=
guard front+back / bDamageDown=true`。

欄位族：`invincibleTime` vector、`normalCamera/hitCamera`、
`bEventFlagList[EVENT_FLAG_LIST_NUM]`、`fGuardDefence`、`bAttackState`、
`m_DefenceTime`、afterImage、slash-trace map、`bNotUseLandConnect`、
`m_vecSuperArmorTime`（SUPER_ARMOR_TIME）、狀態表讀入的
`SPEED_X/Y(TIME_SPEED)、PASSIVE_SPEED_X/Y、SOUND_PLAYn、CAMERAn、COMBO_GUIDE、
STATE_STRING、TRANSITION、FLIP_DIR_END、ENABLE/DISABLE_ATTACK_BOX…`。

### 2.2 UnitCondition（X2GameUnit.h:912）

`nextState/nextSubState(char)`、`fStateTime/fStateTimeBack`、`bTransitionChange`、
`fUnitWidth/Height`、`dirDegree/dirVector`、`fStopTime/fStop2Time`、`bFootOnLine`、
`landPosition`、`bHit`、`bAttackerFront`、`bFrameBufferPass`、
`stateChangeNum`（union KTWO_PARTS/char）、`bFootOnWall`、`GrapplingState`。

### 2.3 InputData（X2GameUnit.h:170）

18 鍵（Left/Right/Up/Down/Z/X/C/A/S/D/F/Q/W/E/R/LShift/LAlt/Space）×
`pure / one / pureDouble / oneDouble`；dash 判定用 `pureDouble + pure`
配 `m_BeforeInputData`（前幀）比對。

## 3. StateChange（X2GUUser.cpp:7298–7460）

```
僅本地單元可發起；EnchantShock/Frozen 中拒絕
→ 設 next state/substate、bDirectChange、重設隨機種子、stateChangeNum++
→ bDirectChange=true 時：flush m_Receive / m_SendSyncDataList
   —— 對排隊的每一幀，在「新狀態」下重放 DoFrameMoveFuture 並重寫 SyncData
      （播放中強制換狀態時的中間幀快照）
```

`DoStateEndStart / DoStateEndStartFuture`（6278–6430）：
比較 `syncData.stateChangeNum vs unitCondition.stateChangeNum` →
`StateEnd` → 交換 `m_StateList[nowState]` → `StateStart`。

## 4. 每幀狀態執行（見 physics/01 §3）

- `DoFrameMoveFuture` = state `OnFrameMoveFuture` → `OnEventProcess`。
- `DoFrameMove` = state `OnFrameMove` + 武器迴圈。
- `CommonEventProcess`（X2GUUser.cpp:19226）：鏈接 Grappled / Detonation。
- `CommonStateEndFuture` 讀 `TRANSITION / FLIP_DIR_END`；
  `CommonStateEnd` 讀 `TRANSITION`、`ENABLE/DISABLE_ATTACK_BOX` 表、`STATE_STRING`。
- `CommonFrameMoveFuture`（14611–15040）：TIME_SPEED 生效、狀態表讀入的
  速度/被動速度、各類計時器。

## 5. 狀態表資料例（data036/Elsword_SwordMan.lua，反編譯原文）

```lua
ESSI_WALK = {
    ANIM_NAME = "Walk",
    PLAY_TYPE = XSKIN_ANIM_PLAYTYPE.XAP_LOOP,
    HEAD_IK = TRUE
}
ESSI_JUMP_UP = {
    ANIM_NAME = "JumpUp", PLAY_TYPE = XAP_LOOP, LAND_CONNECT = FALSE,
    COMBO_GUIDE = {"J","J"}, HEAD_IK = TRUE
}
ESSI_HYPER_MODE = {
    SPEED_X = 0, SPEED_Y = 0, CAN_PUSH_UNIT = FALSE, CAN_PASS_UNIT = FALSE,
    INVINCIBLE = {0,100}, AFTER_IMAGE = {0.1,100}, STOP_OTHER_UNIT0 = {0.03,1.3},
    SOUND_PLAY0 = {0.01,"Energy.ogg"}, CAMERA0 = {{ANGLEDEGREE=0, …}},
    ...
}
```

- `INIT_COMMON_RANDOM_STATE`：勝/敗/開始演出狀態隨機表（weight 配對）。
- 全檔 **0 個 function** —— 邏輯全在 C++ 對應回調（例：
  `stateData.StateStart = SET_CB_FUNC(CX2GUElsword_SwordMan, WalkStart)`）。

## 6. NPC 側（X2GUNPC，data037/1,772 個腳本）

與使用者單位**不同的關鍵架構**：

1. **狀態清單與傷害路由 = `INIT_STATE` 表**（例 data037/ANU.lua:61）：
   ```lua
   INIT_STATE = {
     { STATE_NAME = "ANU_WALK", LUA_STATE_END_FUNC = "STEP_SMOKE_STATE_END" },
     { STATE_NAME = "ANU_ATTACK_A", STATE_COOL_TIME = 5 },
     { STATE_NAME = "ANU_ATTACK_A_COMBO", LUA_FRAME_MOVE_FUNC = "ANU_ATTACK_A_COMBO_FRAME_MOVE" },
     ... 30+ 狀態
     -- ★ 傷害類型 → 狀態的路由表：
     START_STATE = "ANU_START", WAIT_STATE = "ANU_WAIT",
     SMALL_DAMAGE_LAND_FRONT = "ANU_DAMAGE_FRONT",
     BIG_DAMAGE_LAND_BACK    = "ANU_DAMAGE_BACK",
     FLY_DAMAGE_FRONT/BACK   = "ANU_DAMAGE_FLY_*",
     DYING_SKY/LAND_FRONT/LAND_BACK = "ANU_DYING_*",
     UP_DAMAGE = "ANU_DAMAGE_AIR_UP", DAMAGE_REVENGE = "...",
     DAMAGE_EXTRA_STATES = { "ANU_DAMAGE_AIR_DOWN", "ANU_STAND_UP_*", ... }
   }
   ```
   → 這就是 `REACT_TYPE`（物理 05 §3.1）到實際狀態的映射表。
2. **狀態回調可以是 lua 函式（按名呼叫）**：
   `LUA_STATE_START_FUNC / LUA_FRAME_MOVE_FUNC / LUA_STATE_END_FUNC`
   → `X2GUNPC.cpp:4523–4529` 讀入 `stateData.m_strLua_*`；執行期按名呼叫
   （未定義時 log「not defined」，:4786/4796/4828）。
   函式定義**就在同一個單位 lua 內**（1,634/1,772 檔有 function），簽名因
   stripped 顯示為 `(slot0, slot1, slot2)`（實參語意需對 C++ 呼叫點確認）。
   例：`STEP_SMOKE_STATE_END` → `slot1:GetMinorParticle():
   GameUnitCreateSequence_LUA(slot2, "StepSmoke", slot2:GetLandPosition_LUA(), …)`。
3. **AI 參數 = `INIT_AI` 表**（ANU.lua:192）：
   `TARGET{TARGET_NEAR_RANGE=800, TARGET_LOST_RANGE=1100, TARGET_RANGE,
   TARGET_INTERVAL, TARGET_PRIORITY=TP_LOW_HP_FIRST, …}`、
   `CHASE_MOVE{MOVE_GAP=600, DEST_GAP=500, WALK/JUMP/DIR_CHANGE_INTERVAL,
   NEAR/FAR_WALK_RATE, UP/DOWN_JUMP_RATE, …}`、
   `PATROL_MOVE{PATROL_RANGE, PATROL_COOL_TIME, ONLY_THIS_LINE_GROUP}`、
   `ESCAPE_MOVE{…}` —— 由 `CX2GUNPCAI::LoadAIDataFromLUA`（X2GUNPCAI.cpp:133–271）
   讀取；基類 `CX2NPCAI::LoadAIDataFromLUA`（X2NPCAI.cpp:35）只讀 `NO_BRAIN`。
4. 狀態表本體同使用者單位（`ANU_WAIT/WALK/JUMP_*/DAMAGE_*` 純資料）；
   AI 透過 `STATE_CHANGE_TYPE.SCT_AI_WALK/JUMP/DOWN…` 驅動遷移。
5. `INIT_SYSTEM` 有 `UNIT_SCALE`（NPC 有縮放；使用者 lua 無此欄）。

## 7. 已讀 vs 待辦

已讀：StateChange 全文、DoStateEndStart*、CommonFrameMoveFuture、
CommonEventProcess、Walk/Jump/Dash/Damage handlers（25420–25700）、
Elsword InitState 節選（918–990）。

- [ ] `GUStateCBFunc` 931–964 與 `USI_*` 完整枚舉對照表。
- [ ] `m_StateList` 初始化全貌（X2GUUser InitStateCommonRandom:28741）。
- [ ] X2ComboManager / X2ComboTree / X2ComboGuide（連段驅動）。
- [ ] X2SkillTree、X2Buff 系統（buff 如何掛到 StateParam/PhysicParam）。
- [ ] X2NPCAI 狀態機（NPC 側）。
