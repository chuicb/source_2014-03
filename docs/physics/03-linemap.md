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

## 5. 觸發器（TRIGGER_* 結構，KTDGLineMap.h）

`TRIGGER_*` 結構族（h 檔 776–1086 inline API、1440–2130）：線可掛 `TRIGGER_ID` +
`TRIGGER_ON_LINE`（踩上才觸發）；世界物件（`X2WorldObjectReactMesh`）與
`X2Game::OnFrameMove` 的世界更新驅動其狀態。**尚未逐結構精讀 —— 待辦。**

## 6. 待辦

- [ ] `TRIGGER_*` 結構與觸發流程逐欄位。
- [ ] `LineAnimData / LineGroup` 與 `ReBuildLineGroup()`。
- [x] 水域（UnderWater）套用到 PhysicProcess 浮力的完整公式 —— 已解，見 physics/02 §5.2（UNDERWATER_* 五欄位 + buoyancy×重力/terminal、resistance×水平）。
- [ ] `GetLandPosition` 的 fallback 順序在原始碼逐行核對。
- [ ] 全部 1,123 個 linemap 的欄位使用頻率普查（哪些欄位真的被用到）。
