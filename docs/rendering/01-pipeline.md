# 渲染 01 — 幹線管線（Frame Render · 圖層 · 批次 · 著色類型）

> 對應原始碼：`KTDXLIB/KTDXApp.cpp`（OnFrameRender :1163）、`KTDGManager.{h,cpp}`、
> `KTDGXRenderer.{h,cpp}`、`KTDGStateManager.{h,cpp}`、`KTDXDeviceManager.{h,cpp}`、
> `X2Lib/X2Game.cpp::OnFrameRender`（:3629）、`X2Define.h::X2_LAYER`（:1807）。
> 引擎為 D3D9（固定管線+Effect），重寫目標 WebGPU —— 本文件記錄**語義等價**所需的全部結構。

---

## 1. 每幀繪製鏈

```
CKTDXApp::OnFrameRender (KTDXApp.cpp:1163)
  ├─ SetTransform(WORLD / VIEW / PROJECTION)          // m_WorldMatrix/m_ViewMatrix/m_ProjectionMatrix
  ├─ DGManager->BeginRender()                         // KTDGManager.cpp:430
  │     m_ClearScreen>0 → 每 0.2s 以 m_ClearScreenColor 清一次（傷害 CLEAR_SCREEN 的落點）
  │     否則 Clear(m_ClearColor)；回 false 則整幀跳過
  ├─ for 每個 SS_ACTIVE stage: stage->OnFrameRender()
  │     └─ CX2Game::OnFrameRender (X2Game.cpp:3629)
  │           m_pWorld->OnFrameRender()               // 天空/世界物件
  │           DGManager->ObjectChainNonAlphaRender()  // ← 真正的 3D 場景
  │           DGManager->ObjectChainAlphaRender()
  │           …gage/talkbox/pet/chatbox/…
  │           DGManager->FrontUIRender()              // :3796 前景 UI
  └─ DGManager->EndRender()
（之後 D3D Present；非遊戲 state 同模式：X2State.cpp:1119/1125、X2SquareGame.cpp:782）
```

## 2. DGManager 內部（KTDGManager.cpp）

### 2.1 三段繪製序
```
ObjectChainNonAlphaRender (:715)
  ├─ BackUIRender (:702)          = InnerUI chain + DialogManager.OnFrameRender(false)（後景 UI）
  └─ m_NonAlphaGroup[0..31] 逐層 → _RenderObjectRenderHintVector(vec, layerExclusive=true)
ObjectChainAlphaRender (:762)
  └─ m_AlphaGroup[0..31] 逐層 → 同上
FrontUIRender (:807)
  ├─ DialogManager.OnFrameRender(true)（前景 UI）
  ├─ fade 覆蓋（m_fFadeAlpha 全屏貼圖，DGManager.OnFrameMove :925 推進）
  └─ OverUIChain + OverUIAlphaChain
```
- **圖層組**：`m_ciNumLayerGroups = 32`（KTDGManager.h:76），`LayerGroup m_AlphaGroup[32] /
  m_NonAlphaGroup[32]`（:394-395）。物件經 `AddObjectChain/RemoveObjectChain`（CONVERSION_VS，
  :992+，雙向掛鏈 + handle 快查）註冊。
- **X2 圖層枚舉**（X2Define.h:1807，值即 group index）：
  `XL_GAME_BASE=1, SKY_DOME_0..2, SKY_WORLD_BASE_0..2, SKY_WORLD_OBJECT_0..2,
  UNIT_0..2, EFFECT_0..2, SKY_WORLD_OBJECT_OVER_EFFECT_0..3,
  EFFECT_OVER_ALL_WORLD_OBJECT_0..2, LENS_FLARE, MINIMAP`
  （精細渲染可用 `NonAlphaLayerRender(XL_*)` 單層呼叫，X2State.cpp:4470）。
- **對話框圖層**：`X2_DIALOG_LAYER`（X2_DIALOG_LAYER XDL_NORMAL=0..3+，另 Dialog 建構參數
  iLayer 可 400 等高值——KTDGUIDialog.cpp:6）。

### 2.2 批次核心 `_RenderObjectRenderHintVector`（:472）
```
foreach 物件 in vector:
    hint = 物件->OnFrameRender_Prepare()        // RENDER_HINT{ category, RENDER_TYPE, bFog, uMaxSkinningVertices }
    與前一物件 hint 同 category？ → 續批
    不同 → 收束批次：
        CKTDGStateManager：物件 GetRenderStateID() != 當前 → Pop/Push states（狀態快取）
        m_pXRenderer->SetRenderPassFogAndMaxSkinningVertices(fog, maxSkin)
        單件 → 直接 OnFrameRender_Draw()
        多件 → m_pXRenderer->BeginRenderGroup(eRenderType) 批次化繪製（:553/:657）
    layerExclusive 模式下換層也強制收束
KD3DBEGIN/KD3DEND 包裹
```
- RENDER_HINT 宏（KTDGXRenderer.h:274）：`RENDER_HINT_XMESH(type, fog)`、
  `RENDER_HINT_XSKINMESH(type, fog, maxSkinning)`；category 比較含 LIGHT_FLOW 區段特判（:350）。
- **WebGPU 對應**：RenderHint 批次 = pipeline+bindgroup 分組；StateManager = render pipeline
  緩存；maxSkinningVertices = 骨骼蒙皮 uniform 限制分批。

## 3. 狀態管理 `CKTDGStateManager`（KTDGStateManager.h）

- `KState` = 單一 D3D 渲染狀態鍵值；`KStateID`（:202）= 陣列指標+長度（同指標即同狀態組）。
- 全域狀態棧：`PushStates/SetStates/PopStates/GetStackTop`（:541-565），繪製前後成對維護；
  `SetState`（:495）只在值變更時下發 D3D call。
- 專用狀態組：`GetRSICKTDGUIDialog()`（KTDGUIDialog.cpp:459）等預設組。
- `KTDGEffectStateManager`（KTDGManager.h:3 include）——粒子特效狀態另冊。

## 4. 着色類型 `CKTDGXRenderer::RENDER_TYPE`（KTDGXRenderer.h:8）

```
RT_REAL_COLOR            // 原色
RT_CARTOON_BLACK_EDGE    // 卡通+黑描邊（主著色）
RT_CARTOON_COLOR_EDGE    // 卡通+異色描邊
RT_CARTOON / RT_ADD_CARTOON(_BLACK/COLOR)_EDGE  // 加法混合變體
RT_BLACK_EDGE / RT_COLOR_EDGE                  // 純描邊 pass
RT_LIGHT_FLOW_{WORLD,LOCAL}_{X,Y,Z,POINT}      // 流光（沿軸/點）
RT_CARTOON_FADE / RT_CARTOON_FADE_NONTEX
RT_END
```
- `CARTOON_TEX_TYPE`：normal/fire/green/violet/normalCounter/damage/invincible/petrified/
  skyblue/scarlet → 卡通 ramp 貼圖（CartoonNormal.bmp 等）。
- **Effect 參數**（`EFFECT_PARAMETER`）：`g_mViewProj, g_mWorldViewProj, g_Color, g_TexOffSet01,
  g_LightPos, g_OutLineColor, g_LightFlowPoint, g_fTexOffSet2X/Y, g_fOutLineWide,
  g_fLightFlowImpact, g_fLightFlowWide, FOG_*（g_bFog…）` —— 卡通/描邊/流光/霧的全部 uniform。
- 卡通 = ramp 查表 + 描邊 pass（法線外擴或後緣），WebGPU 用 two-pass 或 inverted hull。

## 5. 設備資源 `CKTDXDeviceManager`（KTDXDeviceManager.h:26，兼 stage+背景線程）

| Open* | 資源 | 備註 |
|---|---|---|
| `OpenTexture(deviceID, texFormat, bAlwaysHigh)` (:637) | `CKTDXDeviceTexture` | 從 KOM 讀圖（D3DXGetImageInfoFromFileInMemory）；**同名 `.TET` 存在則一併載入 UV rect 表** `m_mapTexUVRect`（KTDXDeviceTexture.cpp:45-54，TET=命名 UV 子圖集，粒子/UI 切圖用） |
| `OpenXSkinMesh(deviceID, moveBoneName)` (:688) | `CKTDXDeviceXSkinMesh` | 角色蒙皮網格（.x 蒙皮） |
| `OpenXMesh(deviceID)` (:730) | `CKTDXDeviceXMesh` | 靜態網格 |
| `OpenXET(deviceID)` (:859) | `CKTDXDeviceXET` | **特效動畫貼圖序列**：`MultiTexureData{pTexture, colorOP}` 多重貼圖階段 + `AniData{fTransitionTime, fAniMaxTime, GetAniTexture(animTime)}`（KTDXDeviceXET.h:10-45）；XET 預處理版 `X2OPTIMIZE_TET_XET_PREPROCESSING` |
| `Open*InBackground(id, EPriority)` (:901+) | 同上 | 背景線程載入（DeviceManager 兼 KJohnThread；TET_PEND/KILL thread events :240） |
| `CKTDXDeviceRenderTargetTexture` | RT | 離屏渲染 |
- 基類 `CKTDXDevice`（KTDXDevice.h:13，引用計數+DeviceID 索引）；`CKTDXDeviceHolder` 弱持有。
- **KOM 依賴**：全部資源經 `KGCMassFileManager::LoadDataFile/LoadTwoDataFiles`（.tet/.xet 缺檔
  不記 log，KGCMassFileManager.cpp:1275）。

## 6. 子系統清單（檔頭 include 即全景，KTDGManager.h:3-36）

| 子系統 | 檔（行數） | 一句話 |
|---|---|---|
| `CKTDGParticleSystem` | KTDGParticleSystem.cpp（223k） | 粒子：`CParticleEventSequence`（序列）→ `CParticle`（實例）→ `CParticleEvent_*`（關鍵幀事件：Color/…）；資料 = `Game_*Particle*.txt`（data036） |
| `CKTDGXMeshPlayer` | 168k | XMesh 播放器（飛行道具/場景物件動畫） |
| `CKTDGXSkinAnim` | 43k | 動畫播放器：`SetAnimXSkinMesh+SetAnimXET`、`Play(XAP_ONE_WAIT…)`、KeyTrackSpeed/transition、play count（lua `PLAY_TYPE/ANIM_SPEED` 的落點） |
| `CKTDGDeviceFont` / `KTDGFreeTypeFont` / `CKTDGFontManager` | 43k+55k | 字型（USE_FREE_TYPE 切換）；`CKTDGPicChar` 場內跳字 |
| `CKTDGUIDialog(+Manager)` | 70k+34k | UI：`CKTDGUIDialog(stage, "DLG_xxx.lua", moveTime, layer)` → `OpenScriptFile`（:2300）解析版面；controls：Static/Button/CheckBox/EditBox/IMEEditBox/Item/ScrollBar/ComboBox/ListBox/ListControl/RadioButton/Slider/Navigation/Slot/ControlList |
| `CKTDGLineMap` | 93k | 線圖（物理 03 已析，這裡是它的渲染面） |
| `CKTDGSlashTrace` / `XSkinAfterImage` | — | 斷擊尾跡/殘像（狀態表 SLASH_TRACE#/AFTER_IMAGE# 落點） |
| `CKTDGPlanShadow` / `CKTDGSkyDome` / `CKTDGGlow` / `CKTDGMotionBlur` / `CKTDGLensFlare` | — | 平面陰影/天空球/輝光/運動模糊/鏡頭光暈（Glow/MotionBlur 在 Begin/EndRender 已註解停用） |
| `CKTDGDynamicVBManager` | 80k | 動態頂點緩衝（粒子/UI 共用） |
| `CKTDGCamera` / `CKTDGFrustum` / `CKTDGMatrix` | — | 相機/視錐/矩陣（01 物理的 m_pCamera 關聯） |

## 7. 投影（KTDGManager.cpp:1029 `SetProjection`）

```
perspective: D3DXMatrixPerspectiveFovLH(fov = π/4 或 π/PerspectiveValue(MODIFY_FRUSTUM), w/h, Near, Far)
ortho:       D3DXMatrixOrthoLH(1024, 768, Near, Far)   // BUBBLE_BOBBLE_TEST: 1024*scale × 768*scale
視窗尺寸取 BackBuffer 或 GetClientRect（fallback 1024×768）
→ g_pKTDXApp->SetProjectionTransform
```
UI 設計解析度固定 **1024×768**（ortho）；3D FOV 90°。

## 8. TODO（渲染深入篇）— 02–07 全數完成（02 XSkinAnim / 03 粒子 / 04 UI DLG / 05 字型 / 06 卡通 shader / 07 背景載入）
- [x] `02-xskinmesh-anim.md`：**已完成** — 狀態 lua key 綁定（ANIM_NAME/PLAY_TYPE/TRANSITION）、ChangeAnim 雙軌混合、OnFrameMove 播放型、速度鏈、XET AniData、RENDER_HINT 掛接（KSM 二進位見 assets/04）。
- [x] `03-particle.md`：**已完成** — 4 系統載入、token-stream 檔式（Fade so From…語法）、EVENT_TYPE/RunEvent 觸發語義、CreateSequence/emit/特效鏈、XMeshPlayer。
- [x] `04-ui-dialog.md`：**已完成** — Dialog/Manager 樹、919 DLG lua 語法+Create* 統計、控制項 14 型、KM_UI_CONTROL_CUSTOM_EVENT 路由、X2_DIALOG_LAYER、TGA/TET key。
- [x] `05-font-picchar.md`：**已完成** — FreeType/FontArticle 佇列（SHADOW/SHELL/spread）、PicChar PC_<ascii>.dds+粒子序列、傷害數字用法。
- [x] `06-cartoon-shader.md`：**已完成** — XRenderer.fx 21 techniques（卡通/外框/流光/ADD/FADE）、RenderParam 參數表、Cartoon ramp 貼圖、單位 renderType 決策、PostEffect DOF。
- [x] 背景載入線程優先序（EPriority）與記憶體策略（bAlwaysHigh）→ **已完成**，見 `07-background-loading.md`（三階佇列、512KB 片預算、DETAIL_LEVEL 降級與 DLG_/HQ_ 白名單）。
