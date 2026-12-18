# 物理 03 — Linemap（平台碰撞線：KTDGLineMap）

> 對應原始碼：`KTDXLIB/KTDXLineMap.h`（2218 行）/ `KTDGLineMap.cpp`（3404 行）。
> 資料檔：`data040.kom` 的 `*_linemap.lua`（1,123 個，已反編譯，見
> `docs/assets/02/03`）。**TS 重寫的平台判定必須逐函式對齊。**

## 1. 載入路徑

```
世界 lua（data040/<關卡>.lua）
  → CX2World::SetLineMap_LUA（X2World.cpp:880–912）
  → CreateLineMap() + LoadLineMap("<關卡>_linemap.lua")
  → 備援：World_WorldTool_Default_linemap.lua
  → linemap lua 以 g_pLineMap 為全局執行（LoadAndDoMemory，KL bytecode → 見 assets/02）
  → 每條線呼叫 g_pLineMap:AddLine_LUA({…})（KTDGLineMap.cpp:203）
  → 結束後 ReBuildLineGroup()
```

- 世界 lua 另有 `SetBGM_LUA`（存 BGM 名）。
- `AddCameraData_LUA`（cpp:154）單獨註冊攝影機資料。

## 2. 線型與資料結構

### 2.1 LINE_TYPE

`LT_NORMAL / LT_WALL / LT_POTAL / LT_HOLE / LT_JUMP_UP_REL / LT_JUMP_UP_ABS /
LT_BUNGEE / LT_MONSTER_ROAD / LT_UNIT_ROAD / LT_OTHER_ROAD / LT_CLIFF`

- `LT_WALL` 同時存在 `m_WallList` 與 `m_LineList`（受 `FIX_LINE_TYPE_WALL` 影響）。

### 2.2 線動畫 / 灰塵 / 攝影機

- 動畫：`BACK_AND_FORTH / VIKING / CIRCLE / MOVE_IF_STEPPED_ON`
- 灰塵：`DEFAULT / WATER_SPLASH`
- 攝影機：`ABSOLUTE / RELATIVE`

### 2.3 LineData 欄位（MakeLine() 補齊 dirVector/fLength，並更新 m_fXMin/XMax/YMin/YMax 界）

`beforeLine / nextLine`（連接索引，**-2 = 端點**）、`startPos / endPos`、
`dirVector / fLength`、`lineSet`、`fStopFactor`、`bCanDown`、
`m_fSpeed + m_vJumpSpeed`（傳送帶 / 跳板）、`m_iTeleportLineIndex`（蹦極/傳送目標）、
`bMonsterAllowed / bCanPass`、`m_iCameraIndex`、`m_fCliffHeight`、
水下：`m_bUnderWater, m_fWaterHeight/Buoyancy/Resistance/AnimSpeed/VarianceOxyen`、
顏色：`UNIT_COLOR_R/G/B + FORCE_CHANGE_COLOR`、`TEMP_LINE_MAP`、
`LINEMAP_DIRECTION_OPTION`、`JUMP_REL_UP_KEYSTOP_TIME`、動態傳送門欄位
（`CHANGE_*`、`PORTAL_WHEN_ACTIVE_RAID`）、`LINE_DEPTH`（0 除非 LINKED_LINEMAP）、
`LINKED_LINE` 表、`START_POS / END_POS`、`TRIGGER_ID / TRIGGER_ON_LINE`、
`IS_UNDERWATER`、`DUST_TYPE`、`ENABLE`、`POTAL_GROUP`、`CAMERA_INDEX`、
`OTHER_ROAD_UP`、`ENABLE_WALL_JUMP`、`MONSTER_ALLOWED`、`CAN_PASS`、
`CLIFF_HEIGHT`、`IS_UNDERWATER`、`UNIT_COLOR_*`。

## 3. AddLine_LUA 完整鍵清單（實測自反編譯 lua + cpp:203–450）

```
LINE_TYPE, ENABLE, POTAL_GROUP, STOP_FACTOR, DUST_TYPE, BEFORE_LINE, NEXT_LINE,
CAN_DOWN, LINE_SET, SPEED, JUMP_SPEED_X/Y, TELEPORT_LINE, ENABLE_WALL_JUMP,
MONSTER_ALLOWED, CAN_PASS, CLIFF_HEIGHT, CAMERA_INDEX, OTHER_ROAD_UP,
TRIGGER_ID, TRIGGER_ON_LINE, IS_UNDERWATER, UNDERWATER_HEIGHT/BUOYANCY/
RESISTANCE/ANIMSPEED/VARIANCEOXYEN, UNIT_COLOR_R/G/B, FORCE_CHANGE_COLOR,
TEMP_LINE_MAP, LINEMAP_DIRECTION_OPTION, JUMP_REL_UP_KEYSTOP_TIME,
CHANGE_*（動態傳送門）, PORTAL_WHEN_ACTIVE_RAID, LINE_DEPTH（0 unless LINKED_LINEMAP）,
LINKED_LINE 表, START_POS, END_POS
```

實際 linemap 節錄（data040/Altera_Battle_Air_Ship_s1_linemap.lua，反編譯原文）：

```lua
g_pLineMap:SetLandHeight(-50)
g_pLineMap:SetTeamStartPos(true, D3DXVECTOR3(-276.066, 240, -3808.94), true, 3)
g_pLineMap:AddStartPos(1, D3DXVECTOR3(750.49, 241, -3611.04), false, 1)
g_pLineMap:AddLine_LUA({
    STOP_FACTOR = 1,
    FOOT_DUST_NAME = "",
    NEXT_LINE = -1,
    ...
})
```

## 4. 查詢語義（★ 必須 1:1 複刻）

| 函式 | 語義 |
|------|------|
| `IsOnLine` | `GetNearestWithBound`：AABB 快速拒絕 + 夾住的 dot 投影，半徑內命中 |
| `IsOnLineConnect` | 沿 `beforeLine/nextLine` 連接追蹤（半徑 1.0，含線型過濾） |
| `GetLandPosition` | 垂直射線 `pos → (x,0,z)` 對所有線 `LineToLine(radius)`；取最高命中；否則最近線端點 → 全體最近線 |
| `CanDown` | `pos.y −= (radius+1)`；拒絕條件：`!bCanDown` / 線型過濾 / 連接修正；`pos.y<0` → false |
| `CanPassUp` | 射線 `+50y`；只有 `!m_bCanPass` 的線擋（命中 y>pos.y 且 dist²<2500） |
| `CrossedWall` | 線段 vs 牆線 半徑 1（+wall-jump 旗標） |
| `VerifyLine` | 排除停用線、`WALL`、道路線型不符 |
| `GetLengthToLine` | 投影夾到 `[0, fLength]` |

- `LINE_RADIUS = 30.0f`（X2GameUnit.h:6）—— IsOnLine 預設半徑。
- `MAGIC_LINE_TOUCH_BOUND = 1.0` —— PhysicProcess 步 14 腳踏判定。

## 5. 觸發器（TRIGGER_* 全結構 + 流程，原待辦已解）

### 5.1 結構（KTDGLineMap.h:89-234）
```
enum TRIGGER_MESH_ACTION_TYPE : TAT_MESH_NONE / CHANGE_ANIM / CHANGE_SPEED
enum TRIGGER_LINE_ACTION_TYPE : NONE / CHANGE_ENABLE / CHANGE_SPEED / CHANGE_JUMPSPEED /
                                CHANGE_CAMERA / CHANGE_CANPASS / CHANGE_TELEPORT
enum TRIGGER_ETC_ACTION_TYPE  : NONE / PLAY_SOUND / DURATION_TIME / CAMERA /
                                CAMERA_SHAKE / ACTIVE_LAYER
TRIGGER_DATA_MESH { action, m_wstrMeshName, m_fTriggerTime(DELAY_TIME), m_wstrName,
                    m_iPlayType, m_fAnimSpeed, m_bDone }
TRIGGER_DATA_LINE { action, m_iTriggerLineIndex(LINE_ID), m_fTriggerTime, m_bEnable,
                    m_fSpeed, m_vJumpSpeed, m_iCamera, m_bDone }
TRIGGER_DATA_ETC  { action, m_wstrActionName, m_fTriggerTime, m_iDummyValue01,
                    m_fDummyValue01, m_bDone }
TRIGGER_DATA      { m_fElapsedTime, vec[MESH/LINE/ETC] }        ← 一階段
TRIGGER_SEGMENT   { m_iTriggerId, m_iTriggerDataIndex(進行中階段), m_bLoop,
                    vec<TRIGGER_DATA> }                          ← 一觸發器
LINEMAP_TRIGGER   { m_vecNowTrigger(進行中 id), m_vecTriggerSeg }（sort by TriggerLess）
```

### 5.2 載入（`AddTrigger_LUA`，KTDGLineMap.cpp:2611-2766）
```
TRIGGER_ID（<0 拒收 :2624）→ while BeginTable("TRIGGER_DATA", i)：
  TRIGGER_DATA_MESH：TRIGGER_ACTION(ENUM) + DELAY_TIME
  TRIGGER_DATA_LINE：TRIGGER_ACTION + DELAY_TIME + LINE_ID，
      switch(action) 另讀 SPEED/JUMPSPEED/CAMERA/CANPASS/TELEPORT 等（:2660+）
  TRIGGER_DATA_ETC：TRIGGER_ACTION + DELAY_TIME，
      PLAY_SOUND→LINE_SOUND；CAMERA→CAMERA_INDEX/CAMERA_DURATION；
      CAMERA_SHAKE→CAMERA_SHAKE_GAP/DURATION；ACTIVE_LAYER→ACTIVE_LAYER_ID/FADE_TIME（:2708-2750）
→ m_vecTriggerSeg.push_back（載入後 >2 筆排序 :144）
線端：AddLine_LUA 讀 TRIGGER_ID → pLineData->m_iTriggerId（:266）
```

### 5.3 觸發與每幀推進
```
踩線（X2GUUser.cpp:17275-17285）：line 的 m_iTriggerId ≥0、
  （!m_bFootOnLine 或腳在線上）→ SERV_WORLD_TRIGGER_RELOCATION：
    Handler_EGS_WORLD_TRIGGER_RELOCATION_REQ(id)（伺服器 :15203 → EGS 回包再 ActiveTrigger）
  否則本地 GetWorld()->ActiveTrigger(id)
ActiveTrigger（X2World.h:1084）：CanActiveTrigger（:1063，m_vecNowTrigger 未含）→ push id
CX2World::OnFrameMove → DoTriggerFrameMove（X2World.cpp:1709，呼叫點 :192）：
  對每個 now id：取 segment → TRIGGER_DATA[m_iTriggerDataIndex]，m_fElapsedTime += dt
  三迴圈（MESH/LINE/ETC）：!m_bDone && elapsed ≥ DELAY_TIME && action > NONE
    → DoTriggerMesh/DoTriggerLine/DoTriggerEtc（:1570/:1597/:1645）
  全 done → InitTriggerDone(:1790)、移出 NowTrigger、
    stage 未盡 → ++m_iTriggerDataIndex；否則 m_bLoop → 重置回0（:1781）／結束
```

## 6. 待辦

- [x] `TRIGGER_*` 結構與觸發流程逐欄位 —— 已解，見 §5。
- [x] `LineAnimData / LineGroup` 與 `ReBuildLineGroup()` —— 已解，見 §7。
- [x] 水域（UnderWater）套用到 PhysicProcess 浮力的完整公式 —— 已解，見 physics/02 §5.2（UNDERWATER_* 五欄位 + buoyancy×重力/terminal、resistance×水平）。
- [x] `GetLandPosition` 的 fallback 順序逐行核對 —— 已解，見 §8。
- [x] linemap 欄位使用頻率普查 —— 已解（515 檔 / 17,776 線），見 §9。

## 7. LineGroup 與線動畫（原待辦）

### 7.1 `ReBuildLineGroup()`（KTDGLineMap.cpp:1735，X2OPTIMIZE_LINEMAP_LINEGROUP 版）
```
alloca 兩陣列（members/bDone）；每條線 m_lineGroupID.Init()
對每條 enable 且未處理的線 i：
  沿 nextLine 鏈走（要求 next 的 beforeLine == 当前，環/分叉即 break；enable 檢查）
  沿 beforeLine 鏈走（對稱）
  期間收集 members、id = {m_iStartLineIndex, m_iEndLineIndex}
  → 所有 members 設同 id（連續線段分組）
呼叫點：載入後 :140/:1504/:1516/:1713/:1729（line 啟用狀態改變即重建）
LineGroupID（h:240-276）：{start,end} 索引對，operator< 供 map（行走/跳躍相鄰判定）
另一版 ReBuildLineGroup :1844（#else 非優化版）
```

### 7.2 `LineAnimData`（h:533+，實作 cpp:2774+）
```
LINE_ANIM_TYPE（h:69）：LAT_NONE / BACK_AND_FORTH / VIKING / CIRCLE / MOVE_IF_STEPPED_ON
LineAnimData { m_iLineAnimIndex, m_bEnabled, m_eAnimType, m_bMoveIfSteppedOn,
  m_vPivotPosition, m_vChildPivotPosition(+Displace), m_pLineData,
  vecForward/BackwardStepOnLineIndex（踩上連動的其他 animdata）,
  vecpChildAnimData, m_iParentAnimDataIndex } + virtual OnFrameMove
子類：LineAnimBackAndForth（dir/speed/range/current，:2808）、
  LineAnimViking（rotationAxis/equilibrium，:2921）、LineAnimCircle（:2971）、
  MOVE_IF_STEPPED_ON（:2846）；LineData.m_pLineAnimData（h:322）掛接；
  世界側 m_RootLineAnimData（:6 樹根）
```

## 8. `GetLandPosition` fallback 順序（KTDGLineMap.cpp:998-1093，原待辦）

```
輸入 pos、fRadius、可選 pLineIndex（in/out 線索）；retVal 初值 (0,−1,0)、lineIndex=−1
① 主掃描（全部 m_LineList）：
   跳過：!bEnable；LT_WALL（FIX_LINE_TYPE_WALL）；
         pos.y+fRadius 低於兩端點；
         AABB 早退（x 在線段外 且 y 在外 且 z 在外）
   LineToLine(pos → (pos.x, 0, pos.z) 垂線, 線段, fRadius) → pointL2；
   取 pointL2.y 最高者 → lineIndex/retVal
② fallback-1（仍 −1）：用呼叫端 *pLineIndex 找線 → retVal = 距離較近的端點
   （start/end 二選一）
③ fallback-2（仍 −1，通常 pLineIndex==NULL）：全掃最近端點距離 → 只更新 lineIndex；
   **retVal 保持 (0,−1,0)**（代價：回傳 y=−1 哨兵，只有 index 有意義）
ASSERT(lineIndex != -1)；*pLineIndex = lineIndex；return retVal
```
- 相關：`CanDown`（:1096 起，bOnLine→本線 bCanDown 檢查→垂線找落點）、
  `GetLandPosition_LUA`（h:1032，radius=30）。

## 9. 欄位使用頻率普查（原待辦；data040 反編譯 515 個 `*_[Ll]ine[Mm]ap.lua` 全掃）

### 9.1 API 呼叫（全檔彙總）
```
g_pLineMap:SetLandHeight        515 檔（全）
g_pLineMap:AddLine_LUA          515 檔，17,776 次
g_pLineMap:SetTeamStartPos      505 檔，2,348 次
g_pLineMap:AddStartPos          493 檔，37,116 次
g_pLineMap:AddCameraData_LUA    161 檔，473 次
g_pLineMap:AddTrigger_LUA        11 檔，13 次
（另有 world 物件層：g_pWorld:CreateObjectMesh ×18,799 等，屬渲染/世界檔）
```

### 9.2 AddLine_LUA 條目 key 頻率（分母 17,776）
| key | 次數 | 占比 |
|---|---|---|
| END_POS / NEXT_LINE / LINE_TYPE / LINE_NUM / START_POS / BEFORE_LINE | 各 17,776 | 100% |
| POTAL_GROUP | 17,775 | ~100% |
| LINE_SET | 17,653 | 99.3% |
| STOP_FACTOR / FOOT_DUST_NAME | 各 9,046 | 50.9% |
| ENABLE | 8,908 | 50.1% |
| SPEED | 3,228 | 18.2% |
| JUMP_REL_UP_KEYSTOP_TIME | 1,416 | 8.0% |
| LINEMAP_DIRECTION_OPTION | 1,395 | 7.8% |
| CAMERA_INDEX | 1,279 | 7.2% |
| CAN_DOWN 192、DUST_TYPE 186、TELEPORT_LINE 185 | | |
| IS_UNDERWATER + UNDERWATER_{HEIGHT,BUOYANCY,RESISTANCE,ANIMSPEED,VARIANCEOXYEN} + UNIT_COLOR_{R,G,B} | 各 168 | 0.9% |
| JUMP_SPEED_Y 74、JUMP_SPEED_X 45、CHANGE_AFTER_CLEAR_{SUB_}STAGE 34、CHANGE_LINE_TYPE_AFTER_CLEAR_STAGE 34 | | |
| LINKED_LINE 27、CAN_PASS 26、TRIGGER_ID 20、TRIGGER_ON_LINE 10、PORTAL_WHEN_ACTIVE_RAID 8、LINE_DEPTH 6、CLIFF_HEIGHT 1、OTHER_ROAD_UP 1 | | |
（doc03 §3 AddLine key 全表對照：核心 7 key 必填，其餘皆稀疏。）

### 9.3 LINE_TYPE 分佈（17,776 條）
```
LT_NORMAL 17,229 (97.6%)、LT_MONSTER_ROAD 218、LT_POTAL 117、LT_BUNGEE 86、
LT_JUMP_UP_REL 58、LT_WALL 36、LT_UNIT_ROAD 27、LT_OTHER_ROAD 3、
LT_JUMP_UP_ABS 1、LT_CLIFF 1
```

### 9.4 TRIGGER 實測
- 含 TRIGGER 的 linemap 僅 **11 檔**（全為 Hamel_* 系：Frozen_Water_Hall/Stage2-5、
  Cave_Of_Magmanta_Stage3…），AddTrigger_LUA 13 次。
- 觸發器 key 頻率：TRIGGER_ACTION 70、TRIGGER_ID 33、TRIGGER_LOOP 13、
  TRIGGER_DATA0 13、TRIGGER_DATA_MESH0 12、TRIGGER_DATA_ETC0/1 12/7、
  TRIGGER_DATA_LINE0/1 7/4、ANIM_NAME 12、MESH_NAME、PLAY_TYPE、DELAY_TIME、
  LINE_SOUND 10；線級 TRIGGER_ID 20、TRIGGER_ON_LINE 10。
- 結論：TRIGGER 系統在 2014-03 內容極少（<1% 關卡），重寫可後置。
