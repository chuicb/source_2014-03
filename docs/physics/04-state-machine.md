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

- [x] `GUStateCBFunc` 與 `USI_*` 完整枚舉對照表 —— 已解，見 §8。
- [x] `m_StateList` 初始化全貌 —— 已解，見 §8。
- [x] X2ComboManager / X2ComboTree / X2ComboGuide + 連段驅動 —— 已解，見 §9。
- [x] X2Buff 系統掛 StateParam 機制 —— 已解，見 §9（SkillTree 另見 physics/09）。
- [x] X2NPCAI 狀態機（NPC 側）—— 已解，見 §10。

## 8. StateCB 對照表 + USI 枚舉 + m_StateList 初始化全貌（原待辦）

### 8.1 GUStateCBFunc 與 UserUnitStateData（X2GUUser.h）
```
typedef srutil::delegate0<void> GUStateCBFunc;            // X2GUUser.h:3
#define SET_CB_FUNC(classname,funcname)
    GUStateCBFunc::from_method<classname,&classname::funcname>(this)  // X2GameUnit.h:43
UserUnitStateData（h:928-975）欄位：
  stateID, m_SPLevel, m_fPowerRate(NEW_SKILL_TREE), m_eSkillID, m_bHyperState,
  m_ptrComboAndSkillChainInfo
  9 個回呼（依序）：StateInit / StateStartFuture / StateStart /
    OnFrameMoveFuture / OnFrameMove / OnCameraMove / OnEventProcess /
    StateEndFuture / StateEnd   （OnCustomRender 已註解）
  Init()：stateID=GUSI_NONE、各 delegate 清空
m_StateList：UserUnitStateDataMap（map<stateID, UserUnitStateData>，h:3352）

每幀分發（X2GUUser.cpp）：
  遷移時 StateEndFuture :6289 → StateEnd :6335 → 取新 m_NowStateData :6348
    + m_LuaManager.BeginTableByReference(stateID) :6356+ → StateStart :6356-6357
  幀中 OnFrameMoveFuture :6375-6376 → OnFrameMove → OnEventProcess（各 !NULL 才呼叫）
  StateChange 文檔見 §3（:7298-7460）

### 8.2 USI_*（USER_STATE_ID，X2GUUser.h:296-405）
USI_BASE=GUSI_END+1，成員 ~87 個，分組：
  結局：DIE_FRONT/BACK、START、START_INTRUDE、WIN、LOSE
  基礎：WAIT、WALK、JUMP_READY/UP/DOWN/LANDING、DASH、DASH_END、DASH_JUMP、
        DASH_JUMP_LANDING、HYPER_MODE
  受擊：DAMAGE_{GROGGY, SMALL_FRONT/BACK, BIG_FRONT/BACK, DOWN_FRONT/BACK,
        STANDUP_FRONT/BACK, AIR_SMALL, AIR_DOWN, AIR_DOWN_INVINCIBLE,
        AIR_DOWN_LANDING, AIR_FALL, AIR_UP, AIR_FLY_FRONT/BACK, REVENGE,
        GRAPPLED_FRONT}、RIDING_HYPER_MODE
  PEPPER_RUN_{READY,RUN,END,JUMP_UP,JUMP_DOWN}
  技能：SPECIAL_ATTACK_{1..4}、SPECIAL_ATTACK_HYPER_{1..4}、
        SPECIAL_ATTACK_SLOTB_{1..4}、SPECIAL_ATTACK_SLOTB_HYPER_{1..4}
  道具：THROW_ITEM、INSTALL_ITEM
  騎乘：RIDING_{START,ON,OFF,WAIT_HABIT,WAIT,WALK,JUMP_UP,JUMP_DOWN,
        JUMP_LANDING,DASH,DASH_END,DASH_JUMP,JUMP_LANDING,
        DAMAGE_FRONT/BACK,DIE,ATTACK_Z,JUMP_ATTACK_Z,ATTACK_X,
        SPECIAL_ATTACK,SPECIAL_MOVE}
  尾 USI_END；緊鄰 SPECIAL_ATTACK_KEY_PRESSED{SAKP_NONE,A,S,D,C,Q,W,E,R}
  （NEW_SKILL_TREE）、USER_ACTION_ID{UAI_*}
狀態 ↔ lua 表：註冊時 MakeTableReference("ESSI_*", stateID)
（X2GUElsword_SwordMan.cpp:1330 等）→ §8.1 的 BeginTableByReference。

### 8.3 m_StateList 初始化全貌
```
單元建構（X2GUUser.cpp:1510-1516）：
  ParseCommonRandomState() → InitState()
角色 InitState（例 X2GUElsword_SwordMan.cpp:866）：
  先註冊角色專屬狀態（skill/combo states：
    stateData.Init(); stateData.stateID=USI_xxx;
    m_LuaManager.MakeTableReference("ESSI_*", stateData.stateID);
    State*/OnFrameMove*/OnEventProcess = SET_CB_FUNC(子類, XxxHandler);
    m_StateList[stateData.stateID]=stateData;）
  → CX2GUUser::InitStateCommon()（:1322）→ 子類 InitStateCommon()（:1325）
    以同模式註冊全部 USI_* 基礎狀態（可共用 CX2GUUser 的 handler，如 WALK 的
    OnFrameMoveFuture=WalkFrameMoveFuture）
  → CX2GUUser::InitState()（:5347）：遍歷 m_StateList，逐一呼叫 StateInit()
InitStateCommonRandom（X2GUUser.cpp:28741-28782）：
  對 Start/Win/Lose 三張表各做 rand()%100 累加百分比選一
  （m_vecRandomStartState/Win/LoseState，來自 ParseCommonRandomState，
   CommonRandomState{m_StateName,m_iPercent}）→ 動態決定進場/勝/敗動畫表
  （ASSERT 非空）
```

## 9. 連段驅動三件套 + Buff 掛 StateParam（原待辦）

### 9.1 連段驅動（輸入鏈 → 狀態遷移）
```
載入：CX2GUUser 建構 :2308 m_ComboAndSkillChainSystem.CreateComboAndSkillChain(m_LuaManager)
  解析角色 lua 連段表（X2ComboAndSkillChainSystem.cpp:15-70）：
    每筆 {StateID(iStateIdChained), SkillID, COMBO_AND_SKILL_CHAIN_TYPE}
    → InfoTemplet{iStateIdChained, m_iSkillID, m_iStateIdMatchedToChain,
                   m_iHyperStateIdMatchedToChain}，ConnectNextChainInfo 串成鏈
    + ParsingSecretSkillStateId / TriggerStateIdToSecretSkill / TriggerTimeToSecretSkill
技能鍵 → 狀態：GetPressedSkillState（X2GUUser.cpp:33862-33880）
    非 hyper：slot0-3 → m_StateList[aNormalSkillStateID[i]]，
              slot4-7 → aNormalSkillStateIDSlotB[i-4]
    hyper 時 → aHyperSkillStateID / SlotB（:5919-5924 同源常數表）
    按下時 :5956-5960 ptrInfo->SetStateIdMatchedToChain(normalStateID)
狀態啟動時：ResetStateIdMatchedToChain / ResetChaining / InitSkillStateChained（:5552-5554）
遷移決策（例 X2GUAra.cpp:3935-3998）：
    StateChange( matched != 0 ? GetStateIdMatchedToChain()
                              : GetStateIdChained() )  ← 有命中接續用接續 state，否則回起手

CX2ComboManager（X2ComboManager.h）：連段計分/顯示（非輸入驅動）
    AddCombo() 於受擊事件呼叫：X2DamageEffect.cpp:3718/3739、
    X2GUNPC.cpp:9901/9949/12817、X2GUUser.cpp:12528
    m_ComboNum（KProtectedType）、m_fComboIntervalTime 衰減、
    AddMyComboDamage 累計、MultiplyWeights 分數加權
CX2ComboTree（COMBO_TREE_UI_TEST）：CTI_* 圖示枚舉（方向鍵/連線/武器 icon）
    的純 UI 樹狀顯示（X2ComboTree.h:10+）
CX2ComboGuide：ComboCommand{m_cCommandKey, m_offsetX/Y, m_wstrFullCommand}
    per ComboId 的指令序列 guide UI（X2ComboGuide.h:8-46）
```

### 9.2 Buff 掛 StateParam/PhysicParam 的機制
```
StateParam 實體 = FrameData 內嵌（X2GameUnit.h:707-763；讀取：
  X2GameUnit.h:2367 純虛 → X2GUUser.h:1514 GetFrameData(bFuture).stateParam、
  X2GUNPC.h:1877 NPCFrameData.stateParam）
  欄位：bLandConnect, bCanPushUnit, bCanPassUnit, invincibleTime, bInvincible,
  bSuperArmor, fRevengeStart/EndTime, normalCamera/hitCamera/bResetCamera,
  bEventFlagList[], bSuperArmorNotRed, fGuardDefence, bAttackState,
  fReflexMagicStart/EndTime, m_vecSuperArmorTime, bCanPassAllyUnit,
  bAllowDirChange, m_DefenceTime, afterImage, m_mapAddSlashTrace,
  fApplyAnimMove, fFallDown, bGuardFront/Back, bDamageDown, m_vReflectMagic,
  m_vInvisibleTime …（KProtectedType 供同步校驗）

buff 生命週期：OnFrameMoveBuff（X2GameUnit.cpp:12639-12676）遍歷
  m_vecBuffTempletPtr → BuffTemplet->OnFrameMove(this) →
  各 BehaviorTemplet::OnFrameMove（X2BuffBehaviorTemplet.h:32/112/167…）
  完成 → UnSetSpecificValueByBuffTempletID + DoFinishBehavior/DoFinishDisplayer + erase

掛 StateParam 的實際路徑（例）：
  CX2BuffCanPassUnitBehaviorTemplet::OnFrameMove（cpp:2296-2300）：
    DidStart() → pGameUnit_->SetCanPassUnit(m_bCanPassUnit)
    （lua key CAN_PASS_UNIT :2308）
    → CX2GUUser::SetCanPassUnit（X2GUUser.h:3285）→
      m_FrameDataFuture/Now.stateParam.bCanPassUnit = flag（cpp:13493/13797）
  Stun/Freeze behavior 直接 StateChange（cpp:2220-2223 USI_RIDING_DAMAGE_FRONT /
    USI_DAMAGE_DOWN_FRONT）；ChangeStat behavior 走數值（非 StateParam）；
  canPassUnitTime 時間窗還原（cpp:14681/15478）
  → 結論：StateParam 由「狀態 lua（每幀鋪）+ buff behavior（經 Set* setter）」
    雙寫；PhysicParam 同 FrameData 機制（見 physics/02）。
BehaviorTemplet 清單（X2BuffBehaviorTemplet.h）：ChangeNowHp/MpPerSecond、
  ReverseLeftRight、Identity、ChangeStat、CreateBuffFactory、AbsorbEffectAttack、
  ChangeHyperMode、ResetSkillCoolTime、ChangeUnitScale、CustomFunction、
  EffectSetWithDamage、Stun、FinishOtherBuffDebuff、Freeze、CanPassUnit、
  NeverMove、ChangeAttackByType…
```

## 10. X2NPCAI 狀態機（NPC 側，原待辦）

```
階層：CX2NPCAI（X2NPCAI.h:21，NPC_AI_TYPE：NAT_NORMAL/ALLY/NO_BRAIN/FIELD…）
      └ CX2GUNPCAI（X2GUNPCAI.h:4）← X2GUNPC 擁有
基類：LoadAIDataFromLUA（X2NPCAI.cpp:35）只讀 NO_BRAIN；
      子類 LoadAIDataFromLUA（X2GUNPCAI.cpp:120+）讀全套 AI data
      （target/move/patrol/escape 見 §6.3-4）
每幀 CX2GUNPCAI::OnFrameMove（X2GUNPCAI.cpp:54-118）：
  m_bNoBrain / m_bEnabled 閘 → SetMasterUnitData()
  目標三選一：
    A. lua targeting（m_bEnableLuaTargetingFunc）：每 targetInterval
       lua_tinker::call(NPC 自己的 lua state, m_strLuaTargetingFunc, …)
       → TargetUpdate()
    B. GroupAI（GetGroupAICommand_LUA ≠ GAI_CMD_OFF）：
       GAI_CMD_HOLD → GetNearestUserUnitInSpecificRange(pos, 0)；其他 → 群組目標
       → TargetUpdate()
    C. 普通：targetData.targetNPC ? TargetingNPC(fElapsed) : Targeting(fElapsed)
  → Moving(fElapsedTime)（移動/攻擊決策 → StateChange，遷移表同 §5/§6.4）
```
