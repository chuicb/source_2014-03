# 07 — 攻擊與連段（State 資料載入 · 攻擊視窗 · Combo 鏈）

> 對應原始碼：`X2GUUser.cpp` `CommonStateStartFuture`（13374–13750）、`CommonStateStart`（13751–14610）、
> `CommonFrameMove_TimedEvent`（17916–18234）、`CommonEventProcess`（19226–19308）、
> `X2GUElsword_SwordMan.cpp` `WaitEventProcess`（5510）、`ComboZ1EventProcess`（7476）、
> 取消巨集 `X2GUUser.h:82–176`；資料檔 = 角色 unit lua（data036）狀態表（例 `ESSI_COMBO_Z1`）。
> 連段 UI 三件套：`X2ComboManager`（881 行，**只算分數**）、`X2ComboTree`/`X2ComboGuide`（顯示）。

---

## 1. 狀態表載入（每個狀態進出時的 lua → C++ 管道）

狀態是 lua 表（`MakeTableReference("ESSI_XXX", stateID)` 綁定，見 04 §4），進狀態時分兩側載入：

### 1.1 `CommonStateStartFuture`（Future 側，X2GUUser.cpp:13374）

| key | 型別/語意 |
|---|---|
| `ANIM_NAME` / `RIDING_ANIM_NAME` | 播放動畫名（坐騎版） |
| `TRANSITION` / `ANIM_START_TIME` | bool 過場；起始動畫時間 |
| `ANIM_SPEED` / `APPLY_ANIM_SPEED_BY_ITEM_ABILITY` | 動畫倍速；是否吃裝備加速 |
| `LAND_CONNECT` | 落地接續 |
| `CAN_PUSH_UNIT` / `CAN_PASS_UNIT` | 預設可推/可穿（時間序列版見下） |
| `CAN_PUSH_UNIT_TIME#` / `CAN_PASS_UNIT_TIME#` | `{time, bool}` 序列——推/穿隨時間開關（與 PhysicProcess 的 pass/push 步呼應，02 §3） |
| `APPLY_ANIM_MOVE` | 動畫位移是否套用（對應 `m_bApplyMotionOffset`，06 §3） |
| `SPEED_TIME#` | `TIME_SPEED` 序列：`{x, y, z(動畫時間), flag}` —— flag1=加成/2=覆蓋/3=改 passiveSpeed（01 §5） |
| `PASSIVE_SPEED_X` / `PASSIVE_SPEED_Y` | 被動速度基準 |
| `DISABLE_GRAVITY_TIME_START/END` | 重力關閉窗（攀爬/飛） |
| `IGNORE_LINE_TIME_START/END` | 無視線窗 |
| `RIGHT_AT_THIS_STATE` | 強制面向 |
| `STOP_ALL_UNIT` / `STOP2_ALL_UNIT` / `STOP_MY_UNIT` / `STOP2_MY_UNIT` | **時間停止窗**（fStopTime/fStop2Time，對象全場或自己；01 §4） |
| `EVENT_PROCESS_TIME#` | 事件處理時間窗 → `m_fEventTime[10]`（X2GUUser.h:3837） |
| `SKILL_CANCEL_AFTER` / `BWALK_CANCEL_AFTER` / `WALK_CANCEL_AFTER` / `DASH_CANCEL_AFTER` / `ATTACK_CANCEL_AFTER` / `ATTACK_CANCEL_AFTER_EX` / `SKILL_CANCEL_AFTER_FLY` | 取消窗門檻（秒，讀入後供巨集比對，§4） |
| `LINK_JUMP_TIME` / `LINK_JUMP_ACCEL_X/Y/Z` | 連接跳（linemap jump） |

### 1.2 `CommonStateStart`（Now 側，:13751）

```
m_DamageData.SimpleInit(); attackerType=AT_UNIT; optrAttackerGameUnit=this   // 攻擊資料重置
SetDamageData("DAMAGE_DATA_MEMO") 或 SetDamageData("DAMAGE_DATA")            // :14239-14246
   → CX2DamageManager::SetDamageDataFromLUA(&m_DamageData, table, GetPowerRate(), memo)  // :31179
若 attackType != AT_SPECIAL: fForceDownValue × 近戰倍率(:14250)
damage.fPhysic/fMagic += m_fDevAddDamage（武器轉換附加）
```
其餘 key（完整）：

| key | 語意 |
|---|---|
| `CAN_PUSH_UNIT` / `CAN_PASS_UNIT` + `_TIME#` | （同 Future，Now 側再讀一次） |
| `APPLY_ANIM_MOVE` | 同上 |
| `IS_ATTACK_STATE` | → `stateParam.bAttackState`（受擊反應/計分用） |
| `TECH_POINT` | 技術分 |
| `HEAD_IK` | 頭部 IK |
| `SUPER_ARMOR` / `SUPER_ARMOR_NOT_RED` | 無硬直（不顯示紅光） |
| `SUPER_ARMOR_TIME#` | 超甲時間序列 |
| `ANIM_NAME` / `RIDING_ANIM_NAME` / `TRANSITION` / `ANIM_START_TIME` / `ANIM_SPEED` / `APPLY_ANIM_SPEED_BY_ITEM_ABILITY` | 動畫（Now 側） |
| `CUSTOM_STATE_DELETE_EFFECT_SET` | 狀態自定特效清除 |
| `INVINCIBLE#` | 無敵窗序列 → `stateParam.bInvincible`（06 §3.1 判定源） |
| `SLASH_TRACE_TIP_WIDE` | 斬擊尾跡加寬 |
| `SLASH_TRACE#` | `{startTime, length}` 斬擊軌跡窗 |
| `AFTER_IMAGE#` | `{start, end}` 殘像窗（TimedEvent :17925 啟停 Enable/DisableAfterImage） |
| `NORMAL_CAMERA0/1/2_RATE` / `HIT_CAMERA0/1/2_RATE` | 相機震動權重（0/1/2 段機率） |
| `FALL_DOWN` | 倒地 |
| `REVENGE#` | `{start, end}` 復仇窗 → `fRevengeStartTime/EndTime`（:14278） |
| `REFLEX_MAGIC#` | `{start, end}` 魔法反射窗（:14296） |
| `ATTACK_TIME#` | **`{{start, end}, projSeqName}` 攻擊判定窗**（:14317，§2） |
| `SOUND_PLAY#` | `{time, name, rate, onlyIfMyUnit}` 定時音效（:14351） |
| `SOUND_SET0/1/2_RATE` + `SOUND_SET#` + `USE_HYPER_SOUND` / `USE_BERSERK_SOUND` | 語音組隨機抽選（`rand()%100` 累積機率，:14372–14403；Ara 起） |
| `ENABLE_ATTACKBOX#` / `DISABLE_ATTACKBOX#` | 開/關指定骨頭攻擊盒（:14441/:14455 → SetEnableAttackBox，05 §2） |
| `COMBO_GUIDE#` | 連段提示按鍵序列（§5） |
| `EVENT_PROCESS_TIME#` + 取消窗七 key | （同 Future） |
| `IS_NOCHANGE_SPECTRO` | 光譜不變 |
| `DAMAGE_DATA_CHANGE_TIME` | mid-state 傷害資料切換時刻 → `m_fCommonDamageChangeTime`（:14583，§2.3） |
| `CHANGE_WORLD_COLOR` / `SHOW_SKILL_CUT_IN_TIME` | 世界色/技能切鏡頭時間 |

> NPC 版同構：`X2GUNPC.cpp:5503`（state load）/ `:14600`（DAMAGE_DATA）/ `:4339`（REFLECT_DAMAGE_DATA）。

### 1.3 `CommonFrameMove`（:15194–17870，2676 行）
不再直讀 lua——全部操作上面載入的 `stateParam`/清單（buff 計時、invincible 序列推進、
speed factor 套用、SPEED_TIME 推進等）。`CommonEventProcess`（:19226–19308）只有 82 行，
通用輸入處理；連段細節在各狀態自己的 `_EventProcess`。

---

## 2. 攻擊執行

### 2.1 攻擊判定窗（`CommonFrameMove_TimedEvent`，:17916）
```
殘像：AFTER_IMAGE 窗內 EnableAfterImage() 否則 Disable（:17925）
對每個 m_vecAttackTime[i]（= ATTACK_TIME#）：
  if (animTime > start && animTime < end)                       // :17950
     if (DamageManager::DamageCheck(&m_DamageData) == true)     // ★ 走 06 §1 管線
        hit 標誌 bHit = true（Now/Future 同步）
        未命中過且顯示小血條：在 impactPoint 投影處生成 projSeqName 粒子
```
- `m_DamageData` 是**單位級單一槽位**：狀態進出時重載（§1.2），攻擊窗內反覆 `DamageCheck`。
- 連段換段的傷害變化：`DAMAGEDATA_CHANGE_TIME` / `DAMAGEDATA_CHANGE_TIME2`
  （X2GUElsword_SwordMan.cpp:4779 讀入）→ 時刻到了在 FrameMove 中
  `SetDamageData("DAMAGE_DATA_NEXT")`（:36159，memo 版 `DAMAGE_DATA_NEXT_MEMO`）——
  例：`ESSI_EIS_DASH_COMBO_XX` 的 `PHANTOM_BLADE_DAMAGE_DATA_NAME = "DAMAGE_DATA_NEXT"`。
- 命中後的雙重攻擊：`DamageReact` 置 `m_bDoubleAttack` → OnFrameMove 尾段
  `m_fDoubleAttackTime ≥ 0.2` → `DamageDoubleAttack()`（01 §3.2 收尾）。

### 2.2 連段入口（`WaitEventProcess`，X2GUElsword_SwordMan.cpp:5510）
```
grapple/連接跳判定（GRAPPLING_TEST / LINKED_LINEMAP_JUMP）
else if (oneZ && (m_bReAttackZ1Right != bIsRight || m_fReAttackZ1Time <= 0)) → StateChange(ESSI_COMBO_Z1)   // :5541
else if (oneX)                                                                    → StateChange(ESSI_COMBO_X1)  // :5546
else if (SpecialAttackEventProcess())  → 技能
else if (pureDoubleRight/Left)         → StateChangeDashIfPossible()
else if (pureRight/Left)               → 走路…
```
- `m_fReAttackZ1Time`：同方向重擊冷卻（防同向連打重入）。
- `GetComboZStateID()/GetComboXStateID()` 虛擬（X2GUElsword_SwordMan.h:440）給通用程式取首段。
- 冲刺/跳躍連段、職業變體各自有入口狀態（`ESSI_DASH_COMBO_Z2`、`ESSI_KNIGHT_DASH_COMBO_Z2`…，
  註冊於 InitState :1045+，職業版覆蓋同一 stateID 的 table/callback）。

### 2.3 連段鏈（以 `ComboZ1EventProcess`，X2GUElsword_SwordMan.cpp:7476 為例）
```
反向 pure 鍵 → bEventFlagList[0] = false               // 取消預輸入
!IsOnSomethingFuture() → USI_JUMP_DOWN, y -= LINE_RADIUS×1.5   // 踩空即落
SpecialAttackEventProcess()（或巨集 SKILL_CANCEL_AFTER(0.01)）→ 技能取消
oneZ && animTime ≤ 0.27        → bEventFlagList[0] = true        // ① 預輸入緩衝
oneZ && 0.27 < animTime ≤ 0.4  → StateChange(ESSI_COMBO_Z2)      // ② 視窗內直接進段
bEventFlagList[0] && animTime > 0.27 → StateChange(ESSI_COMBO_Z2) // ③ 緩衝釋放
IsAnimationEnd()               → USI_WAIT; m_fCanNotAttackTime = 0.1
CommonEventProcess()
```
- **0.27 / 0.4 是硬編 C++ 常數**（不在 lua！）；Z2→Z3 門檻為 0.366（同函式族）。
- `bEventFlagList[0]` 存在 `stateParam`（隨 FrameData 同步，預測/回放一致）。
- `ComboZ1FrameMoveFuture`：`nowSpeed = (0,0)` 鎖速 + `CommonFrameMoveFuture()`。
- 各段 `_EventProcess` 模式相同，門檻值逐段不同（X 系列、冲刺系、跳躍系、職業系各一套）。

### 2.4 技能鍵管線（`SpecialAttackEventProcess`，原 TODO 已解）

```
狀態 EventProcess（或取消巨集 SKILL_CANCEL_AFTER）
└─ SpecialAttackEventProcess(eActiveSkillUseCondition=ASUT_*)
   （virtual 各職業實作：Elsword = X2GUElsword_SwordMan.cpp:4965）
   ├─ CommonSpecialAttackEventProcess（X2GUUser.cpp:20904）—— 按鍵→slot：
   │    佇列閘：黑洞傷害特效中 / m_bSpecialAttackEventProcessedAtThisFrame（每幀一次，
   │            :15025 清）/ IsCanNotIntput
   │    oneA/oneS/oneD/oneC → GetSkillSlot(0..3, B=false) → index 0..3
   │    展開槽（UISkillTree::IsExpandSkillSlot）：
   │    oneQ/oneW/oneE/oneR → GetSkillSlot(0..3, B=true)  → index 4..7
   │    （GetSkillSlot = UserSkillTree 快捷鍵配置，EGS_CHANGE_SKILL_SLOT 可改）
   ├─ GetEquippedActiveSkillTemplet(slot.m_eID) → SkillTemplet（09 §3）
   ├─ CheckSkillUseCondition(呼叫點 ASUT × templet ASUT)  // 地面/空中/線上限制
   ├─ CheckSkillUsePVPOfficial(id)                        // 公式賽白名單
   ├─ MP = GetActualMPConsume(id, level)（:5001；劍之道 VIGOR×0.7、無限劍減免）
   ├─ 檢查：冷卻 m_fCoolTimeLeft>0 → 提示字並 fail；MP 不足 → 提示字並 fail
   │        hyper active 需 HyperSkillStone；SI_A_ES_ROLLING 需 HP 夠（HP_CONSUME_REL）
   ├─ 成功：CountUsedSkill → UpNowMp(-MP) → SetSkillCoolTimeLeft（memo 可減5s）
   │        → `if (false == SpecialAttackNoStageChange(id))`（:5207，硬編例外
   │           如 SI_A_ES_ENDURANCE 走 UAI_ENDURANCE 不切狀態，:5255）否則：
   │           `GetRemainHyperModeTime()<=0` → 普通陣列；**覺醒中** → hyper 陣列：
   │           槽0-3 → USI_SPECIAL_ATTACK_1..4 / HYPER_1..4
   │           槽4-7 → USI_SPECIAL_ATTACK_SLOTB_1..4 / SLOTB_HYPER_1..4
   │           （陣列定義 X2GUUser.h:4196-4199；EQUIPPED_SKILL_SLOT_COUNT=4；
   │            選普通/覺醒看**當前是否在覺醒**，非技能類型）
   │        → m_iNowSpecialAttack = idx+1；m_bSpecialAttackEventProcessedAtThisFrame=true
   │        → Send_SKILL_USE_REQ(id)（子任務協定）
   └─ return true（呼叫方以空 {} 接住——狀態切換已發生）
特例：`SpecialAttackNoStageChange`（:5255，於 :5207 分派）= 無狀態切換的硬編技能
     （如 SI_A_ES_ENDURANCE → nowAction=UAI_ENDURANCE；true=已處理，跳過 StateChange）
```

- 取消巨集內的技能鍵即 `SKILL_CANCEL_AFTER(t)`（X2GUUser.h:100-111）：`animTime>t`
  且 `SpecialAttackEventProcess()==true` → `{}`（吃掉）。
- NPC 無此管線（NPC 技能在狀態 lua 的 ATTACK_* 裡硬觸發）。

---

## 3. 取消系統（Cancel Macros，X2GUUser.h:82–176）

| 巨集 | 行為 |
|---|---|
| `WALK_CANCEL_AFTER(t)` | `animTime > t` 且純方向鍵 → 走路（:82） |
| `WALK_CANCEL_AFTER_CANNOT_ATTACKTIME(t, cat)` | 同上＋進攻禁窗 |
| `SKILL_CANCEL_AFTER(t)` | `animTime > t && SpecialAttackEventProcess()` → 技能（:100/:123 兩版）；含 hyper 鍵 `oneLCtr` 檢查 |
| `SKILL_CANCEL_AFTER_FLY` | 浮空技能取消（:144） |
| `DASH_CANCEL_AFTER` / `ATTACK_CANCEL_AFTER(_EX)` / `BWALK_CANCEL_AFTER` | 對應狀態取消 |
| `RIDING_SKILL_CANCEL_AFTER` | 坐騎版（:176） |

全部是 `else if` 鏈巨集——插在各 `_EventProcess` 的判斷鏈中；門檻值來自狀態表 §1.1/§1.2 的
`*_CANCEL_AFTER` key。`SpecialAttackEventProcess()` 統一判斷技能鍵+CD+MP（讀 SkillTemplet）。

---

## 4. 連段 UI 三件套（與機制無關，僅顯示）

- **`CX2ComboManager`**（X2ComboManager.cpp，881 行）：`OnFrameMove` 計連擊分
  （`AddCombo`/`SubCombo`、`MultiplyWeights`、Good/Perfect 粒子序列、SubStage 分數切換）。
  純記分，不影響判定。
- **`CX2ComboTree`**（COMBO_TREE_UI_TEST）：技能樹頁的連段圖示樹；資料 = `data036/ComboTree.lua`
  （`ELSWORD_SWORDMAN.NORMAL_COMBO/DASH_COMBO/JUMP_COMBO/DASH_JUMP_COMBO` = 三元組
  `{x, y, COMBO_TREE_ICON}` 序列；icon 枚舉含 `CTI_Z_BLUE/X_RED/LINE_*/UP_DECISION/DOWN_DECISION`，
  X2ComboTree.h:14+）。
- **`CX2ComboGuide`**（X2ComboGuide.cpp）：遊戲中按鍵提示條。資料 = 狀態表 `COMBO_GUIDE#`
  （如 `{"Z","Z"}`）；`CommonStateStart` :14510–14529 讀取 → `ShowComboCommand(comboId, command)`；
  UI 檔 `DLG_Combo_Guide.lua`（data034）；`InitComboGuide(class)`（X2GUUser.cpp:4187）。

---

## 5. 關鍵事實（重寫 checklist）

1. **攻擊判定只有一個單位槽 `m_DamageData`**，狀態進出重載（`DAMAGE_DATA` 表 → SetDamageDataFromLUA），
   攻擊窗（`ATTACK_TIME#`，animTime 嚴格開區間）每幀嘗試 `DamageCheck`。
2. **連段輸入視窗硬編在 C++**（0.27/0.4/0.366…），lua 只給動畫/傷害/音效/提示；
   預輸入用 `stateParam.bEventFlagList[0]` 跨幀保留。
3. `DAMAGE_DATA_NEXT` + `DAMAGEDATA_CHANGE_TIME` 讓同一狀態中途換傷害資料。
4. 取消 = `*_CANCEL_AFTER`（lua 門檻）× 巨集 `else if` 鏈（C++ 結構）×
   `SpecialAttackEventProcess()`（技能合法性）。
5. 時間停止窗（`STOP_ALL/STOP2_ALL/MY_UNIT`）設 `fStopTime/fStop2Time` → Future 相位停擺（01 §4）。
6. 職業/形態變體透過**同 stateID 覆蓋 table 引用與 callback**（InitState 內按 class 分支重註冊）。

## 6. TODO
- [x] `CommonFrameMove`（15194–17870）逐段 —— 已解，見 §7（SPEED_TIME 推進、
      invincible 序列、SPEED_FACTOR 為註解掉的舊系統）。
- [x] `SpecialAttackEventProcess` 全文 —— 已解，見 §2.4（按鍵→slot→條件/CD/MP→
      `USI_SPECIAL_ATTACK_*` 狀態）。
- [x] X 系列/冲刺/跳躍連段各段 EventProcess 門檻值總表 —— 已解，見 §8。
- [x] `DamageDoubleAttack` 與 `m_bDoubleAttack` 觸發條件 —— 已解（06 §3.2 Double Attack 表）：
      觸發 = buff `m_vecDoubleAttack` 概率（DamageReact :9113）或 `EDT_DOUBLE_ATTACK`
      extra damage（:10524）；OnFrameMove 尾 `≥0.2s` → `DamageDoubleAttack()`（:9926）
      顯示第二段紅字（傷害本體已於 :9123 ×2）。
- [x] `EVENT_PROCESS_TIME` → `m_fEventTime[10]` 消費點 —— 已解，見 §7.3（宏 IF/ELSE_IF_STATE_CHANGE_ON_EX_STRUCT）。


## 7. CommonFrameMove 逐段（X2GUUser.cpp:15194–17870，原 TODO）

### 7.1 分段地圖（行號錨點）
```
:15194 起 —— DoDelegateProcessInCommonFrameMove、騎乘習慣動作、
  DIALOG 開關（HeadMarker/Emblem 粒子顯示）、技能冷卻（SkillTree.OnFrameMove）、
  SuperArmorByItem 計時、Drain 粒子黑洞、寵物應援 m_petCheer 回血
:15349-15353 CommonFrameMove_EffectSet(nowAnimTime)（騎乘用坐騎動畫時間）
:15361+ 裝備/縮放/strip；:15784+ 舊式 Blaze 與 EDT 表情/疊層表情
:16068 CommonFrameMove_Particle()
:16149-16628 附魔 Frozen（Emoticon_Second 粒子、疊層 0/1/2、m_fTime 遞減、
  m_bFrozenSlowApplied 慢速套用）與舊 Blaze 每幀 tick
:17066 Rena 延遲信號彈 EDT 表情；:17106 移動速度變化套用；
  :17185-17191 動畫速度比率（SkillNote）；:17204 AddOn 狀態套用
:17248 CommonFrameMove_Invincible()
:17386 AfterImage.OnFrameMove
:17486 閘：bInvincible ∥ IsSuperArmor（其後段落僅在非無敵時跑）
:17675 CommonFrameMove_TimedEvent()（§2.1 攻擊判定窗）
:17859 ChangeWorldColorByHyperMode
尾 —— DamageDataChangeProcess、DamageReact_ExtraDamage 相關收尾
```
（Future 側：`CommonFrameMoveFuture` :14611 —— ExtraDamage :15034、TimedEvent :15109、
SPEED_TIME 推進 :14690。）

### 7.2 SPEED_TIME 推進（Future :14690-14720）
```
lua "SPEED_TIME" 表（CommonStateStart :13542）→ m_vecSpeedFactor: TIME_SPEED
  [1]=vSpeed.x [2]=vSpeed.y [3]=套用動畫時刻 vSpeed.z [4]=iFlag
每幀（Future）：若 iFlag>0 且 0 ≤ vSpeed.z ≤ fNowAnimTime：
  iFlag 1 → nowSpeed.x/y += vSpeed；2 → nowSpeed = vSpeed；
  3 → passiveSpeed = vSpeed（Ara）
  套用後 erase（一次性）
```
- **SPEED_FACTOR 系統已廢**：`CommonFrameMoveAnimSpeedFactor/MoveSpeedFactor/
  JumpSpeedFactor`（X2GameUnit.cpp:6906/7463/7552）**整函式被註解**；
  `SPEED_FACTOR_ID`（SFI_SPEED_1 綁圈減速…）與 SetVecJumpSpeedFactor 亦全註解 ——
  移植時忽略，只實作 SPEED_TIME。
- 同段 lua 另有 `SPEED_X/Y`（進即設 nowSpeed）、`PASSIVE_SPEED_X/Y`、
  `DISABLE_GRAVITY_TIME_START/END`（重力關窗）、`IGNORE_LINE_TIME_*`（Aisha）。

### 7.3 EVENT_PROCESS_TIME 消費點
```
解析：CommonStateStart :13702 / Future :14551 —— while BeginTable("EVENT_PROCESS_TIME", index)
  → m_fEventTime[index]{keyInputStart=0, keyInputEnd=9999, stateChange=9999}
  （h:3837 EventProcessTime；上限 10 組 h:3837 `m_fEventTime[10]`）
消費：宏（X2GUUser.h:245-253，NEW_CHARACTER_EL 版）：
  IF_STATE_CHANGE_ON_EX_STRUCT(iEventFlagIndex, iEventTImeIndex, bCondition, iStateID)
    if (bEventFlagList[i] && nowAnimTime > m_fEventTime[t].stateChange)
        → StateChange(iStateID)；flag = false
    else if (bCondition && keyInputStart ≤ nowAnimTime < keyInputEnd)
        → bEventFlagList[i] = true
  ELSE_IF_* 同型（else 鏈）；舊版 IF_STATE_CHANGE_ON_EX_ 帶顯式三時刻
  全庫使用：IF_STRUCT 78 處、ELSE_IF_STRUCT 77 處（X2GUEL 連段 :5408+ 即其例）
```
- 語義：**輸入窗 [start,end) 內按鍵 → 立 flag；flag + 動畫過 stateChange → 換狀態**
  —— 連段取消窗與自動接續的統一機制（§2.2/§2.3 的門檻即此三時刻）。


## 8. Elsword 連段門檻總表（原 TODO）

兩套門檻來源：**C++ 事件函式內硬編碼**（輸入窗/自動接續）＋ **狀態 lua
`EVENT_PROCESS_TIME{n} = {keyInputStart, keyInputEnd, stateChange}`**（§7.3 宏）。

### 8.1 C++ 硬編碼（X2GUElsword_SwordMan.cpp EventProcess）
| 狀態（函式 :行） | 輸入窗 | 自動接續 | 收尾 |
|---|---|---|---|
| ComboZ1（:7476） | oneZ ≤ **0.27** → flag；0.27–**0.4** 直接接 | flag && >0.27 → Z2 | 動畫盡 → USI_WAIT + CanNotAttack 0.1 |
| ComboZ2（:7537） | oneZ ≤ **0.366** → flag | >0.366 → Z3（ETK 系 → ESSI_ETK_COMBO_ZZZ） | IsAnimationEnd → WAIT |
| ComboZ3（:7608） | — | >**0.333** → Z4 | 動畫盡 → WAIT |
| ComboZ4（:7682） | — | — | >**0.7** → WAIT |
| ComboX1（:7758） | — | >**0.43** → X2 | >**0.6** → WAIT |
| ComboX2（:7830） | oneX ≤**0.5**→flag0；oneZ ≤**0.5**→flag1 | >0.5→X3；flag0>0.5→**ESSI_ELK_XXX**；flag1>0.5→**X3a** | >**0.7** → WAIT |
| ComboX3（:7935） | — | — | >0.7 → WAIT |
| DashComboZ1（:7996） | oneZ ≤ **0.36** → flag | flag>0.36 → **DASH_COMBO_Z2**（ETK：>0.3666 → ETK_DASH_COMBO_ZZ） | >**0.9** → WAIT |
| DashComboZ2（:8069） | — | IsAnimationEnd → WAIT/JUMP_DOWN | |
| DashJumpComboZ1/Z2（:8540/:8577） | oneZ → flag | IsAnimationEnd → **DJ_COMBO_Z2/Z3**；離地 → DASH_JUMP_LANDING | |
| DashJumpComboX1（:8723） | oneX/oneZ/… → flag0/1/2 | IsAnimationEnd → **DJ_COMBO_X2**（分支 X2a / ERS_DASH_JUMP_XZ） | |
| DashEventProcess（:5854） | 鍵序：Z→DASH_COMBO_Z1、X→DASH_ATTACK_X、前+Z→GRAB/THROW、跳→DASH_JUMP… | | 無力 → DASH_END（4 變體） |
| DashJumpEventProcess（:6073） | Z→**DJ_COMBO_Z1**、X→**DJ_COMBO_X1**、著地/爬牆/牆落分支 | | |

### 8.2 狀態 lua EVENT_PROCESS_TIME（data036/Elsword_SwordMan.lua）
| 狀態 | {start, end, stateChange} |
|---|---|
| ESSI_COMBO_Z2 | {0, 0.366, 0.366} |
| ESSI_COMBO_Z3 | {0.2, 0.5, 0.33}（組0/組1 同值） |
| ESSI_COMBO_X1 | {0, 0.3666, 0.3666} |
| ESSI_COMBO_X2 | {0.4, 0.8, 0.5}（×3 組） |
| ESSI_ETK_COMBO_ZZZ | {0.266, 0.6, 0.6} |
| ESSI_ETK_COMBO_ZZZZ | {0.266, 0.533, 0.533} |
| ESSI_ETK_COMBO_XX | {0, 0.666, 0.666}（×2） |
| ESSI_ETK_COMBO_XXX_LOOP | {0, 0.433, 0.433}（×2） |
| ESSI_EIS_DASH_COMBO_XX | {0, 0.86, 0.86} |

（其餘職業 lua：data036 13 檔含 EVENT_PROCESS_TIME —— Chung_Iron_Cannon/
Eve_Nasod/Ara_Martial_Artist/Lire_ElvenRanger/ELESIS_KNIGHT/Add_NasodRuler +
data037 NPC 3 檔。）
