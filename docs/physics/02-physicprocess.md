# 物理 02 — PhysicProcess（角色移動物理，逐步 1:1）

> 對應原始碼：`X2Lib/X2GameUnit.cpp`（PhysicParam、OnFrameMove）、
> `X2Lib/X2GUUser.cpp:19542 PhysicProcess()` / `20598 _Jumping` / `20690 _Bungee` /
> `20760 _Portal` / `20835 _PortalInBattleField`。
> **本文件是 TS 重寫移動核心的藍本** —— 步驟順序、判定閾值都必須逐條照抄。

## 1. PhysicParam（X2GameUnit.h:1025）

```cpp
struct PhysicParam {
    D3DXVECTOR2 nowSpeed;      // 目前速度 (x=水平, y=垂直)
    D3DXVECTOR2 passiveSpeed;  // 持續修正速度；(-1,-1)=停用（lua: PASSIVE_SPEED_X/Y）
    float fDownAccel;          // 下壓加速度（長按↓的額外重力）
    float fReloadAccel;        // 水平速度衰減率（鬆鍵減速）
    float fGAccel;             // 重力加速度
    float fMaxGSpeed;          // 最大下落速度（負值）
    float fWalkSpeed, fRunSpeed, fJumpSpeed, fDashJumpSpeed;
    void OnFrameMove(double, float) { /* 本 build 全部被註解 —— 空 stub */ }
};
```

- **lua 載入**：`X2GameUnit.cpp:3179` 讀 `RELOAD_ACCEL, G_ACCEL, MAX_G_SPEED, WALK_SPEED,
  RUN_SPEED, JUMP_SPEED, DASH_JUMP_SPEED`；`ResetPhysicParam:3198` 還原
  `m_OrgPhysicParam`（坐騎覆寫、×fScale，其中 `fGAccel/fMaxGSpeed` 再 ×
  `MAGIC_GRAVITY_SCALE`，:3226–3233）。
- 來源表：單位 lua 的 `INIT_PHYSIC`（例 Elsword：`RUN_SPEED=740, WALK_SPEED=500,
  JUMP_SPEED=1500, DASH_JUMP_SPEED=2300, RELOAD_ACCEL=2000, G_ACCEL=4000,
  MAX_G_SPEED=-2000`，data036/Elsword_SwordMan.lua:27–35）。

### 1.1 速度取用鏈（★ 實際生效的 GetWalkSpeed）

`PhysicParam::GetWalkSpeed()` 等在本 build 因倍率程式碼被註解而回傳裸值；
**真正被呼叫的是 CX2GameUnit 層的版本**（X2GameUnit.h:2612–2615）：

```cpp
GetWalkSpeed()     = m_AdditionalWalkSpeed.GetResultValue()  * m_fRunJumpSpeedRate;
GetDashSpeed()     = m_AdditionalDashSpeed.GetResultValue()  * m_fRunJumpSpeedRate;
GetJumpSpeed()     = m_AdditionalJumpPower.GetResultValue();
GetDashJumpSpeed() = m_AdditionalDashJumpPower.GetResultValue();
```

- `m_Additional*` 是 `CX2AdditionalStatByBuff`（X2BuffTemplet.h:761）：
  - `SetBasicStatValue(m_PhysicParam.GetWalkSpeed())`（X2GameUnit.cpp:12582 —— base 來自 lua）
  - buff factor：`CreateAndInsertStatFactor(BCT_SWAP/FIX/RELATION/PERCENT, …)`（11490+）
  - socket 選項 %：`SetOptionValue(m_SocketData.m_fMoveSpeed)`（12428）+
    `CheckAndUpdateResultValueWithOptionData(&GetFinalMoveSpeedPercent, level, 0.5f)`（12067）
  - 結果公式（X2BuffTemplet.h:909）：
    `result = (option + FIX + RELATION)` 依 `func(level)` 轉 %，
    `× (1+PassiveSum) × PassiveMultiple × PERCENT`，PERCENT≥1 時增量部分再 ×fModifier
    （速度類 modifier=0.5，`ADJUST_BUFF_CALCULATE`：debuff 不打 0.5 折）。
- `m_fRunJumpSpeedRate`：武器屬性 enchant freeze 臨時倍率，預設 1.0（X2GameUnit.cpp:184）。
- **改寫對應**：`base(lua) → buff 加/乘 → socket% → rate` 四層，缺一不可。

### 1.2 TIME_SPEED（狀態表動畫時間點改速）

- `m_vecSpeedFactor`（X2GameUnit.h:4294，僅使用者單位）：狀態 lua 表中
  `SPEED_X/Y = {時間, dx, dy, flag}` → 讀入 `TIME_SPEED{vSpeed, iFlag}`（X2GUUser.cpp:13544–13549）。
- 執行於 `CommonFrameMoveFuture`（14694–14711）：動畫時間越過 `vSpeed.z` 時
  `iFlag=1` → `nowSpeed += vSpeed.xy`；`iFlag=2` → `=`；`iFlag=3` → 設 `passiveSpeed`。
- `passiveSpeed` 重置點：X2GameUnit.cpp:4360/6050、X2GUUser.cpp:10553/10722/11717。

## 2. PhysicProcess() 十五步（X2GUUser.cpp:19542，逐步照抄）

每幀（Future 相位後、DoFrameMove 前）執行。`pos` = 單位位置，`dt = fElapsedTime`。

1. **依上次接觸線還原**：用 `lastTouchLineIndex` 取線；線被停用/不存在 →
   `GetNearestLine` + 傳送到線上 + 速度清零。
2. **水平衰減**：`nowSpeed.x` 依 `fReloadAccel*dt` 向 0 衰減。
3. **垂直**：`pos.y ≤ m_fWaterHeight` → 浮力模式；否則重力（除非
   `bLandConnect` 或 `bDisableGravity(bInScript)`）：
   `nowSpeed.y -= fGAccel*dt*buoy`，夾到 `≥ fMaxGSpeed*buoy`；再
   `nowSpeed.y -= fDownAccel*dt` 同樣夾（fDownAccel=長按下壓）。
4. **水平位移**：方向向量 `dirVector`（離地時 y=0）；
   `pos ±= dirVector * nowSpeed.x * fSlowFactor * dt`
   （`fSlowFactor` = 水中阻力；方向由 `bIsRight` 決定正負）。
5. **傳送帶**：`bFootOnLine && 線有 m_fSpeed` → `pos += dirVector * m_fSpeed * dt`。
6. **動畫位移**：`bApplyAnimMove && m_bApplyMotionOffset` →
   `pos += GetDirVector()*offset.x + GetZVector()*offset.z`（y=0；朝左取負）。
7. **推擠/穿越**：`bCanPassUnit=false` → `ProcessCanPushUnit / CheckPassUnit`；
   發生碰撞 → 位置回滾到 `positionOrg`、`nowSpeed.x=0`。
8. **垂直位移**：上升中且 `!CanPassUp` → 夾住 y、垂直速度=0；否則
   `pos.y += nowSpeed.y*dt`；之後加上並清空 `m_vDisplaceUnitPosition`。
9. **穿牆檢查**：`CrossedWall(...)` 成立 → x,z 回滾 `positionOrg`。
10. **LINEMAP_RECT**（區域限制矩形）：在內 → 推到邊或回滾，清上升速度。
11. **落地判定**（最複雜）：
    - `bTouch = IsOnLine(pos, LINE_RADIUS=30)`（Eve Seraph dash 例外 51）；
    - 上升中 → 只同步 x,z；下落/靜止 → 完整吸附、`nowSpeed.y=0`、`fDownAccel=0`；
    - 不在線上 → `bLandConnect && IsOnLineConnect` 再吸附；
    - 端點特例：`landPos` 距線起/終點在半徑內且 `beforeLine/nextLine==-2`
      → 夾 y + 重新 `GetLandPosition`；`CanDown==true` → 吸附 x,z + 夾 y；
      `false` → x,z 回滾（**穿過平台的下落**）；
    - `LT_WALL / LT_MONSTER_ROAD` 跳過端點特例。
12. **強制位移覆寫**：never-move / grab 指針直接覆蓋 pos；糾纏（entangle）強制
    `m_vEntangledPosition`。
13. **還原接觸線**：`lastTouchLineIndex` 無效 → `GetNearestLine`；刷新線資料；
    `dirDegree = 線方向角`（朝左 +180°）。
14. **腳踏線**：`bFootOnLine = |pos.y − landPos.y| < 1.0 && nowSpeed.y ≤ 0`。
15. **分支**：`PhysicProcess_Jumping / _Bungee / _Portal`（見 §3）。

### 2.1 分支細節

- **_Jumping（20598）**：踩到 `LT_JUMP_UP_REL/ABS`（非倒地/墜落中）→ 播 HighJump.ogg、
  `m_bSteppedJumpLinemap=true`、`m_vAddJumpSpeed = 線的 JumpSpeed`
  （ABS：x 依 `bIsRight` 鏡像；REL：強制 `bIsRight` = 線方向 + `SetCanNotInputTime_LUA(m_fKeyStopTime)`）；
  純下鍵且 `CanDown` → 直接下穿（`pos.y -= LINE_RADIUS*1.1`）。
  `CommonEventProcess` 處理 `m_bSteppedJumpLinemap`：
  `StateChange(USI_JUMP_UP[+坐騎/pepper變體])`、`pos.y += LINE_RADIUS`、
  `nowSpeed.x += m_vAddJumpSpeed.x`、`nowSpeed.y = m_vAddJumpSpeed.y`。
- **_Bungee（20690）**：2 秒等待 + 鎖輸入 → `USI_DAMAGE_AIR_DOWN`、扣 15% 最大 HP、
  `InitPosByLineData(m_iTeleportLineIndex)`。
- **_Portal（20760）**：`LT停留 0.7s` → 傳送；BattleField 為 2.3s 且不換狀態。

## 3. 輸入 → 速度（State FrameMoveFuture，X2GUUser.cpp:25420–25560）

| 狀態 | 行為 |
|------|------|
| Walk（25420） | `bIsRight` 定方向；`nowSpeed.x = GetWalkSpeed()` |
| Jump 空中（25443） | 空中操縱 = 走速；純下非上 → 再 `- fGAccel*dt` |
| Dash（25511） | **本幀與前幀都按住**才成立（用 `m_BeforeInputData` pureDouble 判定）；`nowSpeed.x = GetDashSpeed()` |
| DashStartFuture | `nowSpeed.x = 0` |
| DashJumpLandingStartFuture | `nowSpeed.x *= 0.5` |
| DamageAirSmallStartFuture | `nowSpeed.y += 700`；`nowSpeed.x ∓= GetWalkSpeed()*0.33`（依 `bAttackerFront`） |
| 全部結尾 | `CommonFrameMoveFuture()` |

- 受傷位移常數：`DECREASE_WALK_SPEED_FACTOR = 0.33`（25566）。
- 其他常數：`MAGIC_SPEED_BOUND=800`、`MAGIC_MAX_UNIT_DISPLACE=25`、
  `MAGIC_DEFAULT_UNIT_DISPLACE=15`、`MAGIC_DEFAULT_UNIT_WIDTH=100`（X2GUNPC.h:18–21）、
  `MAGIC_LINE_TOUCH_BOUND=1.0`（PhysicProcess 步 14）。

## 4. 待辦

- [x] `ProcessCanPushUnit / CheckPassUnit` 函式體 —— 已解，見 §5.1。
- [x] 水中參數（buoyancy/resistance）公式與 `m_fWaterHeight` 來源 —— 已解，見 §5.2。
- [x] `bDisableGravity` 的 script 觸發點 —— 已解，見 §5.3。
- [x] NPC 側 PhysicProcess 細讀 —— 已解，見 §6。

## 5. 推擠/穿越、水域、重力開關（原待辦）

### 5.1 `ProcessCanPushUnit` / `CheckPassUnit`（X2GUUser.cpp:33347/:33540/:33602）
```
ProcessCanPushUnit(other, vMyUnitMinMaxY={yMin,yMax}, OUT vMyPos, iDirection)：
  ① Y 重疊：other 的 [y, y+height] 與我的 [Min,Max] 有交集
  ② 水平接近：dist²(把 other 拉到我的 Y 平面) < ((w1+w2)/2)²
  ③ 推開：iDirection==1/2 沿 dirVector 推 —— 間隙 = min(halfSumWidth−dist, fMarginMax)
     快速攻擊例外（nowSpeed/passiveSpeed.x > MAGIC_SPEED_BOUND=800）：
       fMarginMax = MAGIC_DEFALUT_UNIT_DISPLACE(15) × (myWidth/MAGIC_DEFAULT_UNIT_WIDTH=100)
       上限 MAGIC_MAX_UNIT_DISPLACE=25（X2GUNPC.h:18-19；Raven Power Assault 推太遠修正）
CheckPassUnit(other, IN/OUT vPos)（防穿越）：
  若 other 仍在移動方向前方（dot < 0）且我移動投影距離 ≥ 到 other 的投影距離、
  且碰撞 Y 範圍重疊 → 擋下：vPos = 原位、nowSpeed.x = 0（:20118-20122）
  （非本機建置 return true 由呼叫端回滾；舊名 ProcessCanPassUnit）
NPC 版：CX2GUNPC::ProcessCanPushUnit（X2GUNPC.cpp:30038，僅 3 參）
呼叫點：PhysicProcess 單位互動步（user :20068-20139、NPC :24407）
```

### 5.2 水域公式（linemap → PhysicProcess）
```
LineData 欄位（KTDGLineMap.h:354-356，linemap lua 解析 KTDGLineMap.cpp:270-275）：
  IS_UNDERWATER → m_bUnderWater（預設 false）
  UNDERWATER_HEIGHT → m_fWaterHeight（世界絕對 Y，預設 0）
  UNDERWATER_BUOYANCY → m_fBuoyancy（預設 0.6）
  UNDERWATER_RESISTANCE → m_fResistance（預設 0.8）
  UNDERWATER_ANIMSPEED → m_fAnimSpeed（0.9）、UNDERWATER_VARIANCEOXYEN → 氧氣（−1）
套用（X2GUUser::PhysicProcess :19848-19930；NPC 同型 X2GUNPC:24093-24160）：
  條件：m_bUnderWater && GetPos().y ≤ m_fWaterHeight
  重力（Y）：fBuoyancy = m_fBuoyancy（否則 1.0）
    nowSpeed.y −= fGAccel × dt × fBuoyancy；鉗制到 fMaxGSpeed × fBuoyancy
    再 −= fDownAccel × dt（此項不乘浮力）；同鉗制
  水平（X）：fSlowFactor ×= m_fResistance → position += dir × nowSpeed.x × fSlowFactor × dt
  水面判定另見 :17113（頭頂過水面 → 水下狀態/特效 EffectSet_UnderWater_Change :1123）
```

### 5.3 重力開關（雙旗標）
```
m_bDisableGravity      —— C++ 硬編碼，技能狀態進出時 set（X2GUAdd.cpp:3911、
                          X2GUAra.cpp:6678/7085/7819…、X2GUArme_VioletMage.cpp:5905…）
m_bDisableGravityInScript —— lua 窗口：CommonStateStartFuture 解析
  DISABLE_GRAVITY_TIME_START/END（:13562-13564 → m_vDisableGravityInScriptTime）
  Future 每幀：animTime ∈ [start, end) → true 否則 false（:14736-14743）
套用（PhysicProcess :19862-19896）：
  !bLandConnect && !m_bDisableGravity && !m_bDisableGravityInScript && !m_bRidingMachine
    → 套重力；else → nowSpeed.y = 0（懸停）
```

## 6. NPC 側 PhysicProcess 細讀（原待辦）

### 6.1 分派（X2GUNPC.cpp:18176-18214，單位幀內）
```
state == m_CommonState.m_LinkJumpState → LinkJumpPhysicProcess(:23175)
  （m_fLinkJumpTime>0：speed += accel*dt、pos += speed*dt、time 歸零清向量；
    LinkJumpStart(:23205+)：當前線 GetRandomLinkedLineIndex → 目標線上最近點）
MARIO_LIKE_BLOCK：m_bNeverMove ∧ NCT_THING_WORLD_BLOCK → NeverMovingPhysicProcess(:23673)
  （只做 anim-move 位移 + dirDegree 朝向，不做落地/推擠）
GRAPPLING_TEST：IsGrappled → GrappledPhysicProcess(:23624)
  （position = grappler 的 GrapplingPosition + 本體偏移；同步 line/dir/land）
else → PhysicProcess()（:23787，主體）
尾：PhysicProcess_Bungee(pLineMap)（:25034→:25107）
```

### 6.2 主體 `CX2GUNPC::PhysicProcess`（:23787-25042，~1250 行）
```
① 起點：position = m_NPCFrameData.syncData.position；lineMap NULL → return
   RIDING_MONSTER RT_RIDER：lastTouchLineIndex/landPosition 跟乘載 NPC
   LineData NULL → InitPosition(false,0) 重取
   X2OPTIMIZE_NPC_NONHOST_SIMULATION：positionOrg=GetPositionBackup()、
     pLineDataOrg（備份線）/ pLineDataReserved（收包保留線）三線並行
② X 速度：fReloadAccel 迴歸 0（EnchantShock 關 ∧ passiveSpeed.x≠-1 → 迴歸
   passiveSpeed.x）；ADAPTIVE_FRAME_MOVE 用 m_iFrameAccumCounter ×
   m_fOneShotElapsedTime 子步快進（:23880+，公式與 user 同）
③ Frozen ∧ AI_FLY：nowSpeed/passive 全 0（FIX_FROZEN01 備份-還原）
④ Y：REVERSE_GRAVITY_TEST 分支（±200 門檻、±2000 夾、踩線 → y+=LINE_RADIUS×1.5
   + StateChange(m_UpDamage)）；否則重力（m_bDisableGravity /
   m_bDisableGravityInScript 同 user §5.3，:23970+ 註解 DMLEE_NOTE）
   水域同型（24093-24160，見 §5.2）
⑤ 動畫位移：bApplyAnimMove → position 沿 dirVector × MotionOffset.x（±）
⑥ 單位互動：ProcessCanPushUnit（:24407 呼叫，函式體同 §5.1）
⑦ physic_RECT_collision：矩形碰撞失敗 → position.z = positionOrg.z（:24540+）
⑧ 落地：GetLandPosition / CanDown / bFootOnLine 三分支（同 §2 步13-14；
   :24580-24860 多處 position.z = landPosition.z、bCanDown 否 → 還原 z）
⑨ dirDegree：bIsRight ? dir : dir+180（ROBUST_NPC_ROTATION）
⑩ 寫回：m_NPCFrameData.syncData.position = position
   （X2OPTIMIZE_ROBUST_NPC_FINAL_STATE：m_bClientHoldPosition 且 local → 跳過）
   position.y==landPosition.y → bFootOnLine=true
尾：PhysicProcess_Bungee +（非 ADAPTIVE）NonHost PhysicProcess_UpdateRelativePos
```

### 6.3 與 user 版差異（改寫對照）
| 面 | user（§2 十五步） | NPC |
|---|---|---|
| 資料 | FrameDataFuture/Now 雙軌 | m�_NPCFrameData 單軌（nonhost 另有 backup/reserved） |
| 輸入 | 鍵盤 → nowSpeed（§3） | AI/state 設 passiveSpeed → fReloadAccel 迴歸 |
| 子步 | 無 | ADAPTIVE_FRAME_MOVE 累加器快進 |
| 分派 | 尾步 _Jumping/_Bungee/_Portal | 前置 LinkJump/Grappled/NeverMoving + 尾 Bungee |
| 騎乘 | RIDING_SYSTEM | RIDING_MONSTER（跟乘載線） |
| 相同 | 推擠/穿越、水域、重力開關、GetLandPosition、矩形碰撞 | 同左（函式體共用或同型複製） |
