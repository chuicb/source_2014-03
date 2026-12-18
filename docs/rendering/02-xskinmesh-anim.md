# 渲染深入 02 — XSkinMesh 動畫播放管線（狀態→動畫→混合→幀事件）

> 對應原始碼：`KTDXLIB/KTDGXSkinAnim.{h,cpp}`（h:460 行 / cpp:1550 行）、
> `KTDXDeviceXSkinMesh.{h,cpp}`（KSM 載入見 `docs/assets/04`）、
> `X2Lib/X2GUUser.cpp`（狀態綁定/速度鏈）、`KTDXDeviceXET`（每動畫貼圖事件）。
> 上游格式：`docs/assets/04-ksm-motion-format.md`（KSM/KAC 二進位）。

## 1. 物件架構：裝置資源 vs 播放實例

```
CKTDXDeviceXSkinMesh（裝置資源，1 個 Motion_*.x = 1 份）
  ├─ KSM frame 樹（m_pFrameRoot）+ KSMMeshContainer 網格 + 貼圖
  ├─ LPD3DXANIMATIONCONTROLLER m_pAC（KAC blob 解出，170 個 AnimationSet…）
  └─ GetCloneAC()（KTDXDeviceXSkinMesh.h:282）—— 每播放實例克隆一份 AC
        ▼ SetAnimXSkinMesh（KTDGXSkinAnim.cpp:305）
CKTDGXSkinAnim（播放實例，每單位 2 個：m_pXSkinAnimFuture / m_pXSkinAnim）
  ├─ m_pAC = CloneAC（軌道/時間獨立）
  ├─ BuildCloneFrameStructure（:187）：frame 樹克隆（m_pCloneFrameRoot，
  │    m_mCloneFrameMap[name]——單位程式用 GetCloneFrame("Bip01_Head") 取骨頭）
  ├─ ResetAnimSet（:1308）：m_vAnimSetList（序）+ m_mAnimSetList（名→set）
  ├─ m_pAnimAniXET / m_pModelAniXETList：XET 貼圖動畫側車（§6）
  └─ 狀態：XAS_STOP / XAS_PLAYING / XAS_WAIT；播放型：XAP_LOOP / XAP_ONE / XAP_ONE_WAIT
```

- 雙實例 = 預測（Future）與表現（Now）各自推進，`PopFrameData` 後對齊（見 `physics/01`）。
- 每幀驅動：
  - Future：`CommonFrameMoveFuture`（X2GUUser.cpp:14611）→ `m_pXSkinAnimFuture->OnFrameMove`
    （:14855），閘條件 `syncData.bFrameStop==false && m_StopAdvanceTimeFuture==false`
    （坐騎的 anim 也一併推，:14863）。
  - Now：`CommonFrameMove` 內 :15587 `m_pXSkinAnim->OnFrameMove`（閘 `bFrameStop==false
    && bPopAgain==false`；舊建置乘 `m_AdvanceTimeCount` 追帧）。

## 2. 狀態→動畫綁定（`CommonStateStartFuture`，X2GUUser.cpp:13374；Now 版 :13751）

狀態表 lua key（Elsword_SwordMan.lua 實測 291 處 `ANIM_NAME`）：

| key | 型別/預設 | 作用 |
|-----|----------|------|
| `ANIM_NAME` | wstring, "" | 要播的 KAC set 名（= KSM 內 set 名） |
| `RIDING_ANIM_NAME` | wstring | 騎乘時覆蓋（`GetRidingOn()`） |
| `PLAY_TYPE` | enum, **XAP_ONE_WAIT** | LOOP / ONE / ONE_WAIT |
| `TRANSITION` | bool, **true** | false = 硬切不混合 |
| `ANIM_START_TIME` | float, 0 | `SetTrackPosition` 起始時間 |
| `ANIM_SPEED` | float, 1 | → `m_fAnimSpeed(Future)`（§5 速度鏈） |
| `APPLY_ANIM_SPEED_BY_ITEM_ABILITY` | bool, true | 該狀態是否吃裝備加速 |

流程（:13411–13447）：
```
ANIM_NAME 為空 → ParseAnimNameFromList（加權隨機，見下）
bDirectChange / bTransitionChange==false / TRANSITION==false → ChangeAnim(name, false, t0)
否則 → ChangeAnim(name, true, t0)   // 混合
ChangeAnim 成功 → Play(playType)
```
- `ParseAnimNameFromList`（X2GameUnit.cpp:7199）：lua `ANIM_NAME_LIST = { ANIM_NAME0={名,權重},
  ANIM_NAME1={…} … }` 累加權重配 `GetRandomIntFuture()`——**當前全量 4,498 個 lua 中 0 使用**
  （機制預留）。
- 取消巨集/技能鍵的動畫切換也走同一 ChangeAnim（`physics/07` §2.4）。

## 3. `ChangeAnim` — 雙軌混合（KTDGXSkinAnim.cpp:1116/1138/1166）

```cpp
m_NewTrack = (m_NowTrack == 0 ? 1 : 0);      // 0/1 兩軌輪替
if (!transition) m_NewTrack = m_NowTrack;     // 硬切：同軌直接替換
ResetTime / UnkeyAllTrackEvents(0,1)          // ANIMATIONCONTROLLER_FIX
if (transition) {
  舊軌：KeyTrackEnable(FALSE, t+TransT/speed), KeyTrackSpeed(0), KeyTrackWeight(0)  // 淡出
  新軌：SetTrackAnimationSet(pAS), SetTrackEnable(TRUE),
        KeyTrackSpeed(m_fPlaySpeed), KeyTrackWeight(1)                              // 淡入
} else {
  SetTrackAnimationSet + Speed/Weight 以 0.00001s 過渡（實質瞬間）
}
SetTrackPosition(fStartTime)
m_fAnimMaxTime = pAS->GetPeriod()
```

**混合時長 `m_fTransitionTime`**（:1247–1274）：
- 來源 = XET `AniData.fTransitionTime`（§6）；`0 → maxTime/10`；
  否則 `max(fTransitionTime, maxTime/20)`；無 XET → `maxTime/10`；
  下限 `0.03s`（FIX_SKIN_ANIM_ONE_WAIT_BUG 2013）。
- 預設成員初值 0.1（h:41）。

`GetAnimSet(name)` = `m_mAnimSetList[name]`（h:173-174）；找不到 set → return false
（狀態 lua 名字錯時**不切**，沿用舊動畫）。

## 4. 每幀推進與播放結束（`OnFrameMove`，cpp:758）

```
XAS_PLAYING:
  UpdateAnimationFrameStructure(elapsed)   // §4.1
  switch(m_PlayType) 在 currTime > maxTime − transitionTime 時：
    XAP_LOOP      → m_bAnimEnd=true; ChangeAnim(同 index) 重播; NowPlayCount++
    XAP_ONE       → XAS_STOP（停在末幀）
    XAP_ONE_WAIT  → XAS_WAIT（凍結，之後每幀 UpdateAnimationFrameStructure(0)）
XAS_WAIT: 以 0 時基刷新（保持姿勢）
LightFlow（SKIN_LIGHTFLOW）→ LightFlowFrameMove
```

### 4.1 時間推進 `UpdateAnimationFrameStructure`（h:381，inline）
```
m_fAnimGlobalTime += dt
m_pAC->AdvanceTime(dt, NULL)                 // D3DX 軌道時間/關鍵幀求值
GetTrackDesc(m_NowTrack) → m_fAnimCurrTime = td.Position（m_fAnimBeforeTime 舊值）
UpdateAnimationFrame(srcFrameRoot, baseMatrix, cloneFrameRoot)  // 遞蒙皮姿勢寫入克隆樹
  └ m_bApplyMoveBone：讀 root bone 平移 → m_MotionOffset（root motion 位移量，
    m_bApplyMotionOffset 時把 _41/_43 歸零）——位移給單位/特效用
```
- `GetNowAnimationTime()` = `m_fAnimCurrTime`（h:138）——事件窗/取消巨集的時間基準
  （`physics/07` 的 `animTime` 全部來自它）。
- 越界判定輔助（h:188–225）：`IsAnimationEnd()`（含 transition 估算
  `curr + speed×dt > max−trans`）、`CheckNowAnimTime` 系列（一次性 timer 跨越某時刻）——
  `CommonFrameMove_TimedEvent` 的 `ATTACK_TIME#`/`SOUND_PLAY#` 窗（07 §2.1）靠它們。

## 5. 播放速度鏈（`ResetAnimSpeed`，X2GUUser.cpp:26570 → SetPlaySpeed :26681/:26688）

```
每幀合成（CommonFrameMove 區，:16942/:17187）：
  fAnimSpeedRate = 1
    × m_ExtraDamagePack.m_Aging.m_fAnimSpeedRate      // 老化 debuff
    × m_fAnimSpeedRateByNpc                            // NPC 壓速（h:2438）
    × …其他速率源（最低鉗 0.1，:26656）
ResetAnimSpeed(基準, bSpeedUpByItem, bFuture, extra)：
  基準來自狀態 ANIM_SPEED（m_fAnimSpeed(Future)）
  + 被動技能 SA_ANI_SPEED（IntenseShowTime / AgileMovement…，:26630+）
  + 裝備加速 GetAddAnimSpeedFactor()（狀態讀 APPLY_ANIM_SPEED_BY_ITEM_ABILITY 決定）
  × DEEP_WATER 世界 GetUnitAnimSpeedRate()
  → m_pXSkinAnim(Future)->SetPlaySpeed(f)
```
- `SetPlaySpeed` 內部重鍵當前軌 `KeyTrackSpeed`（h:160），影響 `AdvanceTime` 步長。
- 與 `physics/01` 的 `TIME_SPEED`（fStopTime/fStop2Time 停幀）不同層：停幀走
  `bFrameStop`/`m_StopAdvanceTime` 閘，直接不呼叫 OnFrameMove。

## 6. XET 每動畫側車（`CKTDXDeviceXET::AniData`，KTDXDeviceXET.h:73）

```cpp
struct AniData {
  wstring aniName;              // ← 對上 KAC set 名（ChangeAnim 後查 :1237）
  float fTransitionTime;        // §3 混合時長來源
  float fAniMaxTime;
  multimap<wstring, AniEventTexChange*> m_TexChangeEventlist;  // 時刻→換貼圖事件
  GetAniTexture(fAniTime, pTexName) —— 依當前動畫時間回傳應顯示的貼圖
};
```
- `ChangeAnim` 尾段（:1236-1245）：對每個 model XET + anim XET `GetAniData(m_NowAnimName)`
  → 存 `m_pModelAniDataList[i]`；渲染時 `GetAniTexture` 讓同一 UV 在動畫途中切換貼圖
  （渲染/01 §5 的 XET 幀序列動畫）。
- `SetAnimXET`（:295）/`ReplaceAniXET`（:444）：換裝/替換模型時同步換側車。

## 7. 渲染掛接（渲染/01 §4 呼應）

`OnFrameRender_Prepare`（cpp:884+）→ `RENDER_HINT_XSKINMESH(renderType,
m_RenderParam.bFog && bFogShow, uSkinningVerts)`：
- `renderType` = `m_RenderParam`（cartoon/outline/alpha…，Buff 的 BDT_RENDER_PARAM 經
  `ApplyRenderParam` 改寫——08 §6.2）。
- `uSkinningVerts` = 各 model `GetMaxSkinningVertices()` 最大值 → 批次按蒙皮頂點數分桶。
- `XAS_STOP` 或無 model → `RENDER_HINT_NORENDER`。

## 8. WebGPU 移植對應

| D3DX 概念 | 對應 |
|-----------|------|
| `ID3DXAnimationController` 雙軌 KeyTrack* | 自管 2 組 bone matrices + 交叉淡入（`w = t/TransT`），CPU 端插值即可 |
| `AdvanceTime` + `GetTrackDesc.Position` | 自管 `currTime += dt×speed`，keyframe 二分查找（KAC packed keys 還原，assets/04 §3） |
| `UpdateAnimationFrame`（姿勢→克隆樹） | joint hierarchy evaluate → skinning matrices（boneOffset×frameMatrix） |
| `GetCloneFrame(name)` 掛點 | 同名 joint world matrix 查表（AttackBox/Bip01_Head 等） |
| XET `GetAniTexture` | texture array/variant 按 `aniTime` 選層 |
| MotionOffset（root motion） | 單位位移源（`m_bApplyMoveBone` 狀態表開關） |

## 9. TODO
- [x] `AddModelXSkinMesh` / `AddAnimXSkinMesh` 多模型拼裝 —— 已解，見 §10.1。
- [x] `MixAnim`（SEPARATION_MOTION）—— 已解，見 §10.2。
- [x] `m_MotionOffset` 消費點 —— 已解（僅單位位移），見 §10.3。
- [x] JIGGLEBONE_TEST 骨頭彈性 —— 已解，見 §10.4。
- [x] `OnFrameRender_Draw` 逐 frame 繪製 —— 已解，見 §10.5。

## 10. 補充細讀（原待辦；KTDGXSkinAnim.cpp 行號）

### 10.1 `AddModelXSkinMesh`（:510-601）/ `AddAnimXSkinMesh`（:604-650）
```
AddModelXSkinMesh(pModel, pAniXET, pMultiTexXET, pTexChangeXET,
                  bCloseDeviceAtDestructor=false, bAddCollisionData=true)：
  bCloseDeviceAtDestructor → m_vecAddedSkinMesh.push（dtor SAFE_CLOSE）
  五平行 list 各 push：m_pModelXSkinMeshList / AniXETList / AniDataList(NULL) /
    MultiTexXETList / TexChangeXETList
  bAddCollisionData → 深拷貝 model 的 CollisionDataList/AttackDataList
    （new + *dst=*src）→ LinkCollisionDataFrame 綁 frame 名
    （false → ErrorLog KEM_ERROR432，2013-09-13 註：不 return 以避免連結失效）
呼叫者：換裝 X2Eqip.cpp:1846/1875/1974/2000（hyper/normal costume）、
  AfterImage（KTDGXSkinAfterImage.cpp:76/204/211 含髮）、
  粒子/XMeshPlayer 掛模（KTDGParticleSystem.cpp:5271、KTDGXMeshPlayer.cpp:1393/2664）
AddAnimXSkinMesh：只 push model（四 XET list 全 NULL）+ 同樣 collision 深拷貝
  —— 純動畫層（無貼圖側車）。
```

### 10.2 `MixAnim`（:357-430，SEPARATION_MOTION 分離動作檔混合）
```
GetIsOnlyModelData → false；m_pAC==NULL → false
pAnimMixerNew = pAnimXSkinMesh->GetCloneAC()（分離檔的 controller）
CloneAnimationController(MaxOutputs, MaxNumAnimationSets + cAnimSets, MaxTracks, MaxEvents)
→ SAFE_RELEASE(m_pAC) 換新 → 逐 set RegisterAnimationSet
→ 清 m_vAnimSetList/m_mAnimSetList → ResetAnimSet()
→ m_pCloneFrameRoot==NULL → BuildCloneFrameStructure
→ !bSimple → UpdateAnimationFrameStructure(0)（ADAPTIVE；防隔離骨架錯位，dmlee 2008-05-30）
呼叫者：X2GUUser.cpp:4541/4542（Future+Now 雙軌）、:26822、
  X2SquareUnit.cpp:3661、X2UnitViewerUI.cpp:2124/6306 —— pMixMotion 為
  SEPARATION_MOTION 的分離 .x，合入同一 AC 後可用同名 set 播放。
```

### 10.3 `m_MotionOffset` 消費點（root motion）
```
產生（KTDGXSkinAnim.h:448-458）：m_MotionOffset = m_MotionMoveNow − m_MotionMoveBack；
  m_bApplyMotionOffset=false 時 x/z 歸零；GetMotionOffset（h:178）
開關：state lua APPLY_MOVEBONE → SetApplyMoveBone（X2GUNPC.cpp:13996-13999；
  user 側 m_bApplyMoveBone 預設 true，ctor :119）
消費（全 repo grep = 4 檔，皆單位位移，無特效消費）：
  X2GUUser.cpp:19999-20000   PhysicProcess 動畫位移（dirVector×offset.x/z）
  X2GUNPC.cpp:18765/23727-23733/24256-24262  同型（主體 + NeverMoving）
  X2SquareUnit.cpp:2625-2630 廣場單位走位
  X2UIUnit.cpp（UI 預覽）
→ 結論：root motion 只餵單位位置（bApplyAnimMove/bApplyMoveBone 狀態旗），特效走
  自己的 motion。
```

### 10.4 JIGGLEBONE_TEST（Always.h:3102 啟用；h:59/341/497/530/824）
```
成員（h:497-503）：m_bJiggleMesh、m_fTension(-1=預設)、m_iExpand、m_pUnitXSkinAnim
SetJiggleMesh(bool, fTension, iExpand)（h:62-66）
建 clone 樹時（BuildCloneFrame，cpp:243+）：bone 名含 "Jiggle_Bone_"（非 Root）
  → m_bJiggleFrame=true、m_iJiggleLevel = boneName[12]-'0'（名第13字元=層號）
UpdateAnimationFrameStructure（h:497+）：m_bJiggleMesh ∧ m_bJiggleFrame 的
  child/sibling 改走重載 UpdateAnimationFrame(..., bGravity=false)
Jiggle 重載（h:530+）：iLevel/fTension(m_fTension)/fGravity=0.5/fDistance
  —— 依層號+張力+重力的彈簧偏移（布娃娃/頭髮抖動），再乘回 combineMatrix
```

### 10.5 `OnFrameRender_Draw`（:884-1057）
```
FIX_MESH_RENDER_BEFORE_INITINALIZE：未 FrameMove → return
CopyModelFrameStructure()；清 m_vecAlphaSkinMesh（reserve 32）、
  （ARA）m_vecRenderParamSkinMesh
主 pass：for hr = m_pRenderer->BeginRender(m_RenderParam); SUCCEEDED; NextRender()
  × model × GetDrawFrameNum：
    FACE_OFF 隱藏 NoRenderable；SKIN_LIGHTFLOW 跳過 lightflow frame（記 modelIndex）
    （ARA 三分流）不透明 → DrawFrame；GetAlphaRender → push alpha 清單；
      GetUseRenderParam → push renderParam 清單
    （非 ARA）不透明 → DrawFrame；alpha → push
LIGHTFLOW pass：renderParam 改 bAlphaBlend、renderType=m_lightFlowType、
  color×m_coColor、fLightFlowImpact=m_fNowPoint、fLightFlowWide=m_fWide
  → BeginRender 循環 DrawFrame(m_pLightFlow, modelIndex)
ALPHA pass（:1011-1029）：renderParam.bAlphaBlend=true → BeginRender 循環
  逐 alpha mesh × DrawFrame（原序，無排序）
（ARA）RENDERPARAM pass（:1031-1054）：RT_REAL_COLOR + alphaBlend +
  ZEnable/ZWrite + CCW + SRCALPHA/DESTALPHA → 逐 mesh DrawFrame
DrawFrame（:1061-1071）→ m_pRenderer->DrawFrame(mesh, frame, texChangeXET,
  multiTexXET, aniData, animTime, m_ModelDetailPercent, m_bUseTex, animAniXET, animName)
```
