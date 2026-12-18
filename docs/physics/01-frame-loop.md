# 物理 01 — 幀管線（Frame Loop）

> 對應原始碼：`X2Lib/X2Game.cpp`、`X2Lib/X2GameUnit.cpp`、`X2Lib/X2GUUser.cpp`。
> 行號為 CP949 轉 UTF-8 後的對照（`/tmp/els/x2/*.py` 之外，以 repo 內原始檔行為準，誤差 ±數行）。

## 1. 頂層：`CX2Game::OnFrameMove`（X2Game.cpp:2461）

每幀順序（嚴格照抄）：

1. `m_kFrameUDPPack.IncreaseFrameMoveCount()` —— 幀計數先行（同步包用）。
2. **單位迴圈**：`iUnitType 0 → 1`（USER → NPC），逐個 `pCX2GameUnit->OnFrameMove(...)`。
3. `OnFrameMove_PostProcess()` / `BackupPosition()`。
4. 坐騎寵物 + pet manager。
5. `m_pWorld->OnFrameMove()`（世界/linemap 動畫、觸發器）。
6. 掉落物拾取判定。
7. **`m_pDamageEffect->OnFrameMove()` —— 在單位之後跑**（傷害效果碰撞見物理 05）。
8. focus unit 相機 + `m_pCamera->OnFrameMove()`。
9. PicChar UI。

## 2. 單位基類：`CX2GameUnit::OnFrameMove`（X2GameUnit.cpp:1021）

```
m_fElapsedTime 計算
→ OnFrameMoveBuff(...)            // buff 計時/更新/刪除（12635）
→ m_PhysicParam.OnFrameMove(...)  // ★ 本 build 內為空 stub（見物理 02 §1）
→ slash trace 管理器
→ 技能/耐力/socket 計時器
→ gage UI（HP/MP 條）
→ ProcessGroupDamageData(...)     // 群組傷害結算（X2GameUnit.cpp:1143→14643，見物理 06 §2）
→ effect cool-times
```

## 3. 使用者單位：`CX2GUUser::OnFrameMove`（X2GUUser.cpp:6443–6746）

> 相關：`DoStateEndStartFuture` :6278、`DoStateEndStart` :6325、
> `DoFrameMoveFuture` :6368、`DoFrameMove` :6389、`PushFrameData` :21230、`PopFrameData` :21264。

核心是 **Future / Now 兩相位**（本地預測 + 同步回放）：

### 3.1 Future 相位（僅 `IsLocalUnit`）

1. 隨機種子重同步計時器。
2. 若 `!fStopTime && !fStop2Time`：
   - `DoStateEndStartFuture()` —— 若 `syncData.stateChangeNum != unitCondition.stateChangeNum`，
     執行 `StateEnd` → 交換 `m_StateList[nowState]` → `StateStart`（見物理 04 §3）。
   - `DoFrameMoveFuture()` —— 先呼叫 state 的 `OnFrameMoveFuture`，再 `OnEventProcess`
     （輸入→狀態遷移發生在這裡）。
   否則：`bFrameStop` 計數（時間停止演出）。
3. `PhysicProcess_UpdateRelativePos()`。
4. `PushFrameData(host && packet flag)` —— 把 `{StateParam, UnitCondition, SyncData}`
   （= FrameData）壓入本幀記錄。

### 3.2 Now 相位（所有人）

```
do {
    PopFrameData();          // 本地：讀剛壓的隊列；遠端：讀收到的 sync 包（:6690）
    if (!bFrameBufferPass) {
        DoStateEndStart();   // 對應 stateChangeNum 變化的狀態切換（:6712）
        DoFrameMove();       // state OnFrameMove + OnEventProcess（:6713）
    }
    // 武器 OnFrameMove 迴圈（weapon 動畫/碰撞盒）—— 在 do-while 內每輪都跑（:6716）
} while (m_bPopAgain);       // :6722
// 收尾：double attack 計時 ≥0.2s → DamageDoubleAttack()（:6725）
// PVP maxDownForce → AddForceDownGage（:6732）
```

- `FrameData` = `{ StateParam, UnitCondition, SyncData }`（X2GUUser.h:891）。
- `SyncData`（X2GUUser.h:770）關鍵欄位：
  `dwFrameMoveCount, nowState/nowSubState/nowAction, bDirectChange, stateChangeNum,
  position, lastTouchLineIndex, bIsRight, bFrameStop, fNowHP/fNowMP, hyper/cannon counts,
  random index 或 m_RandSeed/2, ucHitCount/ucHittedCount/ucNumOfDeBuff, m_dwRelativePos`；
  `operator<` 以 `dwFrameMoveCount` 排序。
- `bFrameBufferPass`：幀緩衝通過旗標（跳過 DoFrameMove 的幀）。

## 4. 同步語義（改寫時必須 1:1）

- **本地單元**：Future 先跑（預測），Push 後再 Pop 回放同一份資料跑 Now —— 保證
  預測與顯示一致。
- **遠端單元**：只跑 Now，資料來自伺服器 sync 包（FrameUDPPack）。
- `StateChange` 只允許本地單元發起（見物理 04 §3）；`bDirectChange=true` 會
  flush `m_Receive/m_SendSyncDataList` —— 把排隊中的幀在**新狀態**下重放
  `DoFrameMoveFuture` 並重寫 SyncData（播放中的狀態被強制切換時的中間幀快照）。
- 時間停止：`fStopTime / fStop2Time` 期間 Future 相位跳過，改累計 `bFrameStop`。

## 5. 相關結構索引（X2GameUnit.h）

| 結構 | 行 | 用途 |
|------|----|------|
| `InputData` | 170 | 每鍵 pure/one/pureDouble/oneDouble（18 鍵） |
| `TIME_SPEED` | 457 | `vSpeed(x=X,y=Y,z=動畫時間), iFlag(1+=,2==,3=改passiveSpeed)` |
| `TIME_PUSHPASS` | 477 | Raven 二轉用 push/pass 時間窗 |
| `SPEED_FACTOR` | 493 | `{m_fDuration, m_fSpeedRate, m_eId}` 期間速率倍率 |
| `BUFFER_FACTOR` | 526 | `{m_fBufferRate, m_fBufferTime}`（DUNGEON_ITEM） |
| `GrapplingState` | 542 | 抓取雙方 UID/位置/骨骼幀 |
| `ExtraDamagePack` | 593 | Poison/Fire/Curse/Slow/Lightning/… ExtraDamageData |
| `StateParam` | 707 | 狀態資料（見物理 04） |
| `UnitCondition` | 912 | 狀態運行時條件 |
| `PhysicParam` | 1025 | 物理參數（見物理 02） |
| `SoundPlayData` | 1346 | 時間點音效 |
| `LeapData` | 1463 | 長跳 |
| `Weapon` | 1504 | 武器（mesh+碰撞盒集合） |
| `CommonState` | 1852 | 通用狀態 |
| `DamageEffectGroupData` | 2029 | 傷害效果群組 |

## 6. 待辦

- [x] `OnFrameMove_PostProcess / BackupPosition` 內容 —— 已讀：
      - **BackupPosition**（`X2GUUser.h:1556`，`X2OPTIMIZE_NPC_NONHOST_SIMULATION`）：
        備份 **future** syncData 的 `position/lastTouchLineIndex/bFootOnLine` →
        `m_vPositionBackup/m_iPositionBackup_LineIndex/m_bPositionBackup_FootOnLine`，
        `m_bPositionBackup=true`（狀態切換時 :1551/:1738/:2336/:2556 清旗，下次取用時
        `GetPositionBackup()` 懶重建 — X2GameUnit.h:2382）。
      - **OnFrameMove_PostProcess**：user = `{ BackupPosition(); }`（X2GUUser.h:1567）；
        NPC（X2GUNPC.cpp:25046, `X2OPTIMIZE_NPC_ADAPTIVE_FRAME_MOVE`）=
        `m_kNonHostReaction.PhysicProcess_UpdateRelativePos(...)`（非主機端反應預測）
        + BackupPosition。
      - 呼叫點 X2Game.cpp:3127/3129 = 每單位幀移後備份；消費端 = NPC 碰撞/方向判定
        （X2GUNPC.cpp:29460+ 用彼此的 backup 比對）、`X2GUUser.cpp:33621` 攝影/瞄準。
      - **相關：`PhysicProcess_UpdateRelativePos`**（X2GUUser.cpp:36759，my unit 於
        OnFrameMove `PushFrameData` 前呼叫 :6662；`X2OPTIMIZE_USER_USER_PUSH_PASS_SYNC`）：
        以 **future 位置**算與各使用者單位的相對方位（dot(dirVector, 他−我) →
        1/2=左/右、3/4=下/上），比對主機端 `GetRelativePos`，存
        `m_acLocalRelativePos[]`+`m_afLocalRelativePosTimers[]`——**非主機端 unit push/
        穿越（bCanPassUnit）的本地預測**。NPC 端對稱實作
        `KNonHostReaction::PhysicProcess_UpdateRelativePos`（X2GUNPC.cpp:1492，
        local/非 local 兩分支），於 NPC PostProcess 內呼叫。
- [ ] 遠端同步包 `FrameUDPPack` 編解碼（X2ServerPacket）未讀。
