# 渲染深入 07 — 背景載入（EPriority 佇列 / 背景執行緒 / 細節度策略）

> 對應原始碼：`KTDXLIB/KTDXDeviceManager.{h,cpp}`、`KTDXDeviceTexture.{h,cpp}`、
> `KTDXDeviceHolder`、`KTDXThread`。

## 1. EPriority（KTDXDeviceManager.h:37-43）

```
PRIORITY_BLOCKING = 0   // 前景同步/分幀（見 §3）
PRIORITY_HIGH     = 1   // 背景執行緒，高優先（預設）
PRIORITY_LOW      = 2   // 背景執行緒，低優先
PRIORITY_NUM
```

## 2. 背景載入 API 與佇列

```cpp
// KTDXDeviceManager.h:114-122（皆有 EPriority 參數，預設 PRIORITY_HIGH）
OpenTextureInBackground(id, ePriority, fmt, bAlwaysHigh)
OpenXSkinMeshInBackground(id, ePriority, moveBone)
OpenXMeshInBackground(id, ePriority)
OpenXETInBackground(id, ePriority, bWithoutFile)
OpenSoundInBackground(id, ePriority, bufCount, bUse3D)
```

流程（`PendDevice` cpp:509 / `CreateAndPendDevice` :565）：
```
裝置檔 → m_DeviceMap（大寫 key，ref-count）→ 狀態 INIT
  → m_aPendQueue[ePriority] push_back（持 pendQueue 鎖）
  → ePriority != BLOCKING → SetEvent(m_ahThreadEvents[TET_PEND_DEVICE]) 喚醒背景緒
背景執行緒（cpp:1599）：
  WaitForMultipleObjects(TET_MAX, …, KTDXDEVICEMANAGER_GC_INTERVAL_IN_MILISECS)
  WAIT_OBJECT_0 == TET_PEND_DEVICE → 依序消化佇列載入
  每片預算：m_dwBackgroundThreadLoadSize ≥ 512KB 即讓位（cpp:365-369）
```

### 2.1 預載清單（AppendToDeviceList）
- 單位/裝備在載入期收集一籃子裝置：
  `X2GUAdd.cpp:2933+`（DamageImpact* 等粒子序列）、`X2Eqip.cpp:2796`（裝備貼圖/特效）、
  `KTDGParticleSystem.h:2087` / `KTDGXMeshPlayer.h:1780`（預設 `PRIORITY_HIGH`）。
- `CKTDXDeviceHolder`（cpp:91-141）以整數 priority 轉呼叫背景 API（腳本/序列化用）。

## 3. PRIORITY_BLOCKING（前景分幀載入）

- `Open*InBackground(..., PRIORITY_BLOCKING)` 直接走同步路徑（cpp:908/941/972/1008）。
- 或入 `m_aPendQueue[PRIORITY_BLOCKING]`，由 `ProcessForegroundQueue`（cpp:137）
  在**每模擬幀的第一幀**（`X2OPTIMIZE_INFORM_FIRST_FRAME_OF_SIMULATION_LOOP`，:126-133）
  每 4 幀消化 1 個（`m_iForegroundLoadCounter > 3`）—— 載入卡頓攤銷。
- `BeginFullSync/EndFullSync`（:199/:214）：全同步區段（切換場景時排乾佇列）。

## 4. 細節度與 bAlwaysHigh（記憶體策略）

```cpp
DETAIL_LEVEL（KTDXDeviceTexture.h:21）：DL_HIGH / DL_MEDIUM / DL_LOW
OpenTexture(..., bAlwaysHigh=false)；建構子存 m_bAlwaysHigh（h:102/:160）
載入時（KTDGTexture.cpp:91-125，m_bAlwaysHigh=false 才降級）：
  DL_HIGH   → 原尺寸
  DL_MEDIumpy → 邊長 ÷2（≥128 才縮），R8G8B8/R5G6B5 → DXT1
  DL_LOW    → 64-128 ÷2、≥128 ÷4，格式 → DXT1/DXT3
```
- **選項設定**：X2GameOption.cpp:104-116 —— 畫質選項 `DL_HIGH/MEDIUM/LOW`
  （`SetTextureDetailLevel`，h:94）。
- **白名單**：`AddHighTexName(L"DLG_")`、`AddHighTexName(L"HQ_")`（X2Main.cpp:1359-1360）
  —— UI 對話框與 HQ 貼圖永遠全解析。
- **強制**：`bAlwaysHigh=true` 呼叫（關鍵特效/UI）繞過降級。

## 5. WebGPU 移植對應

| 現有 | 對應 |
|------|------|
| EPriority 三階佇列 + 背景緒 | 保持：Web Worker + Transferable；或單緒分幀（BLOCKING 的每4幀1個） |
| 512KB/片預算 | requestIdleCallback / 每幀載入位元組預算 |
| DETAIL_LEVEL 降採樣+壓縮格式 | texture size + BC 壓縮（WebGPU 原生支援 DXT/BC）；或預生成 mip 版本 |
| AddHighTexName 白名單 | 同構保留 |
| ref-count 裝置快取 m_DeviceMap | 保留（handle 化同 doc02） |

## 6. TODO
- [ ] 背景執行緒主迴圈完整碼（cpp:1599-1660 佇列消化順序 HIGH→LOW？）。
- [ ] `LoadAndCloseDevice` / 裝置狀態機（INIT/PENDING/LOADING/LOADED/FAILED）。
- [ ] `KTDXDEVICEMANAGER_GC_INTERVAL_IN_MILISECS` 值與 GC 行為。
- [ ] 音訊背景載入（X2OPTIMIZE_SOUND_BACKGROUND_LOAD）差異。
