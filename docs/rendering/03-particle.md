# 渲染深入 03 — 粒子系統（ParticleSystem 事件模型 + Game_*Particle.txt 資料格式）

> 對應原始碼：`KTDXLIB/KTDGParticleSystem.{h,cpp}`（h:2,295 / cpp:6,670 行）、
> `KTDXLIB/KTDGXMeshPlayer.{h,cpp}`（1,936/4,952，网格特效姊妹系統）。
> 資料檔（data036，已解壓）：`GameMajorParticle.txt`+`2..23`（**23 檔 7.0MB、8,645 個
> eventsequence**）、`GameMinorParticle.txt`（364）、`UIMajorParticle.txt`（857）、
> `UIMinorParticle.txt`（49）、`GameMajorXMeshPlayer.txt`（2.0MB）等。

## 1. 系統架構與載入

```
CKTDGParticleSystem ×4（X2Data.cpp:1992-2041 Reset* 建構，handle 有效性檢測 id 0-3）
  ├─ m_pUIMajorParticle    ← ResetUIMajorParticle("UIMajorParticle.txt")
  ├─ m_pUIMinorParticle    ← ResetUIMinorParticle("UIMinorParticle.txt")
  ├─ m_pGameMajorParticle  ← ResetGameMajorParticle("GameMajorParticle.txt")
  │     + OpenScriptFile("GameMajorParticle2..23.txt")   ← X2StateStartUp.cpp:129-151
  └─ m_pGameMinorParticle  ← ResetGameMinorParticle("GameMinorParticle.txt")
CKTDGXMeshPlayer ×4（同位址的 mesh 特效系統，Reset*XMeshPlayer，同 :154-160）
  └─ XMESHPLAYER 檔（§7）
CX2EffectSet ×2（UIEffectSet.lua / EffectSet.lua —— 粒子/mesh 的編排層，:163-164）
```

- `CX2Game::GetMajorParticle()` = `g_pData->GetGameMajorParticle()`（X2Game.h:649 旁註）；
  遊戲程式以 `GetMajorParticle()->CreateSequence(Handle)` 產特效
  （例：X2ComboManager.cpp:111、X2GUEL.cpp:6664 用 `GetBonePos("Bip01")` 掛骨頭）。
- `CKTDGParticleSystem::OpenScriptFile`（cpp:400）→ `CParticleEmitterTokenizer::Tokenize`
  → `ProcessParticleSystemBlock`（:1256）→ 每個 `eventsequence` 建**模板**
  存 `m_TempletSequences[name]`。

## 2. 檔案格式（token-stream 文字檔，非 lua）

```
particlesystem "GameMajor" 1.00
{
	eventsequence "GameFight"
	{
		particleType		= PT_2D_PLANE        -- PT_3D_PLANE/2D_PLANE/MESH/SKINMESH（h:73）
		Lifetime			= 1.500
		NumParticles		= 1
		Layer				= 21                 -- 進 CKTDGManager 32 圖層組（rendering/01 §3）
		Emitradius			= XYZ(-300, 400, 0)
		BillBoardType		= BT_ALL             -- NONE/ALL/X/Y/Z（KTDGMatrix.h:27）
		SourceBlendMode		= D3DBLEND_SRCALPHA
		DestBlendMode		= D3DBLEND_INVSRCALPHA
		ResolutionConvert	= TRUE

		Initial						Texture = "HQ_Fight.dds"
		Initial						Size = XYZ(512, 512, 1)
		Initial						Position = XYZ(-300, 400, 0)
		Fade so From 0.000 to 0.300	Position = XYZ(512, 400, 0)
		Fade so From 0.800 to 1.000	Position = XYZ(1600, 400, 0)
	}
	...
}
```

- **詞法**：`CParticleEmitterTokenizer`（h:1803）/`CParticleEmitterToken`（h:105），
  `TokenType`（h:81）：RealNumber/Equals/Comma/Paren/Brace/Quote +
  `KeywordParticleSystem/EventSequence/Random/XYZ/XY/Color/Texture` +
  時間關鍵字 `Fade/So/At/From/To/Initial/Final` +
  屬性分類 `SeqNumericProp|SeqVectorProp|SeqBoolProp|SeqStringProp`、
  `ParticleNumericProp|VectorProp|ColorProp|StringProp`。
- **事件行文法**：`<時間修飾> <屬性> = <值>`
  - `Initial` → 時間 [0,0] 的一次性事件；
  - `Fade so From A to B` → **插值事件**（`IsFade=true`，`m_ActualTime=[A,B]`，
    `ProcessTime` 解析 h:1834）；
  - `At`/`Final` 同族。值型別：數字、`XYZ(...)` 向量、`COLOR(...)`、字串。
- 序列屬性（`CParticleEmitterToken::Is*`，h:124-190 全表）：
  `EMITRATE/EMITRADIUS/EMITRADIUSMIN/SPHERICAL_EMIT*, LIFETIME, NUMPARTICLES,
  GRAVITY, SOURCEBLENDMODE/DESTBLENDMODE, CULLMODE, PARTICLETYPE,
  RESOLUTIONCONVERT, LAYER/FORCELAYER, ZWRITEENABLE/ZENABLE, MESH/SKINMESH,
  CHANGETEXXET/MULTITEXXET/ANIXET/ANINAME, MESHRENDERTYPE, LIGHTPOS,
  TRIGGERCOUNT/TRIGGERTIME/DRAWCOUNT, BILLBOARDTYPE, TRACEPARTICLELIST/
  FINALPARTICLELIST, BLACKHOLEPOS, USELAND/LANDPOS, TRACE,
  SCREWVALUE/SCREWROTATESPEED, APPLYUNITSCALE, ALPHATEST`。

## 3. 事件模型（`EVENT_TYPE`，h:694 + `CParticleEvent` 派生類）

| 事件 | 作用 |
|------|------|
| ET_BASIC | 基本屬性（生命期/速度初值等） |
| ET_COLOR | 顏色插值（`CMinMax<D3DXCOLOR>`） |
| ET_SIZE / ET_SCALE | 尺寸/縮放 |
| ET_VELOCITY / ET_POSITION | 速度/位置 |
| ET_TEX0UV/TEX1UV/TEX2UV | 貼圖 UV 座標動畫 |
| ET_ROTATE | 旋轉 |
| ET_DIRSPEED | 方向速度 |
| ET_BLACKHOLE | 黑洞吸附（指向 `m_BlackHolePosition`） |
| ET_CRASH / ET_RESETCRASH | 碰撞反彈 |
| ET_TEXTURE | 換貼圖 |
| ET_EVENTTIMER | 改事件時鐘（粒子生命重置） |
| ET_STRETCH | 拉伸（PARTICLE_STRETCH_TEST） |

每個事件：`m_ActualTime: CMinMax<float>`（生效時間窗）+ `m_bFade`（插值 vs 單發）+
`OnFrameMove(particle, dt)` + `ProcessTokenStream`（檔解析）。

### 3.1 事件觸發語義（`RunEvent`，cpp:5402）

對模板 `m_EventList` 與實例 `m_EventList` 兩組各跑一次：
```
fOld = part.EventTimerOld ; fNew = part.EventTimer     // 每幀 h:315-319：Old=cur; cur+=dt
if (IsFade)   // 插值事件
    SIMULATION 建置：fNew ≥ time.Min && fOld < time.Max  → OnFrameMove（窗內每幀）
    舊建置：        fNew ∈ [Min, Max)                    → OnFrameMove
else          // 單發事件
    (fOld < Min && fNew ≥ Min) || (Min==0 && fOld==0)   → OnFrameMove（跨界一次）
```
- 事件相位錯開：`CParticleEvent_EventTimer::OnFrameMove`（cpp:2600-2606）
  `part.SetEventTimer(m_EventTimer.GetRandomNumInRange())` —— :2605 是**事件處理器**
  本體（m_EventTimer = 該事件的值 MinMax）；出生相位由 `Initial EventTimer`
  事件（min==0 非 fade → CreateNewParticle 初值套用）達成。

## 4. 實例生命週期

### 4.1 `CreateSequence`（cpp:655）
```
m_TempletSequences[name] 找不到 → NULL
GetCloneSequence() 克隆模板（深拷事件列表/屬性）
發 handle（index+stamp 組合；池上限 0x10000 個序列，超出直接 NULL）
覆寫引數：min/maxEmitrate、drawCount、triggerCount、triggerTime、bCullCheck、latency
GIANT_UNIT：來源是 GUUser/GUNPC → SetObjectType(EFFECT_MADE_BY_GAME_UNIT)
            + SetScaleByUnit(單位縮放)（APPLYUNITSCALE 開關）
```
- Handle 型 API：`CreateSequenceHandle`（h:1915）回 `CParticleEventSequenceHandle`，
  用完 `DestroyInstanceHandle`；單位程式大量使用（防指標懸空）。
- lua 端：`CreateSequence_LUA` / `GameUnitCreateSequence_LUA`（h:1941/1952）。

### 4.2 `CParticleEventSequence::OnFrameMove`（cpp:2938）
```
[X2OPTIMIZE…SIMULATION] 累積 dt，僅在模擬迴圈最後一幀真正模擬
m_LatencyTime>0 → 遞減後直接 return（延遲啟動）
m_Trace → gapPos = m_Position − m_OldPosition（跟隨移動單位的拖尾位移）
m_vVelocity≠0 → 沿 AxisAngleDegree 旋轉後位移序列
TriggerTime ≤ m_Time 或 TriggerCount ≤ m_Count → EmitRate=0；粒子死光且 !TriggerWait → m_bDelete
m_Time += dt
── 粒子迴圈 ──
  pParticle->OnFrameMove == false（死亡）→
      依 m_FinalSeqNameList 在屍體位置 CreateSequence（**特效鏈**）→ 回收
  存活 → trace 補償、m_vGravity 隨機加速度、BlackHole 速度、LookPoint 朝向、
          RunEvent(*pParticle)（§3.1）、UseLand 落地（|vy|≤50 吸附，否則反彈）
  CullingCheck → 累積 boundingRadius
── 發射 ──
  rate = m_EmitRate.GetRandomNumInRange() × dt
  整數部分生成 + m_fNumNewPartsExcess 小數結轉（低幀率不丟粒子）
  上限 m_iMaxParticleNum、TriggerCount 計數 → CreateNewParticle(m_Position)（:5047 new CParticle）
── 渲染鏈 ──
  有可見粒子 → InChain()（進本幀繪製清單）
```

### 4.3 `CParticle`（h:186-688）
核心狀態：`m_vPos/m_vVelocity/m_vVelocityToAccumPos`（模擬積分）、`m_Color`、
尺寸/旋轉/UV、`m_fEventTimer/Old/Velocity`（事件時鐘）、`BlackHoleTime`、
可選 `m_pXSkinAnim`（PT_SKINMESH 粒子）/`m_pXMesh`。死亡條件 = **`m_fAge ≥
m_fLifetime`**（h:337；age 每幀 +dt、死亡幀先判不移動）—— `ET_EVENTTIMER`
只改寫事件時鐘（事件相位），**不延續命**（h:309-341 OnFrameMove 實文）。

## 5. 渲染掛接（rendering/01 §3-§4 呼應）

- `CParticleEventSequence::OnFrameRender_Prepare`（cpp:3267）：
  - PT_MESH → `RENDER_HINT_XMESH(m_MeshRenderType, false)`；
  - PT_SKINMESH → 逐粒子 `pPart->m_pXSkinAnim->OnFrameRender_Prepare()`；
  - 2D/3D plane → `RENDER_HINT_DEFAULT`（進普通批次）。
- 序列屬性 `Layer` 直接決定進 32 圖層組的哪一組；blend mode 每序列自帶
  （StateManager 設定，rendering/01 §4）。
- mesh 粒子繪製：`GetXRenderer()->OnFrameRender(renderParam, matWorld, *m_pXMesh,
  ChangeTexXET, MultiTexXET, AniData, pPart->m_fEventTimer, m_DrawCount)`（:4818）
  —— 粒子的事件時鐘同時驅動 XET 貼圖動畫。

## 6. 與遊戲的對接要點

- 特效命名約定：`CreateSequence(this, L"DamageImpact", impactPoint, …)`
  （06 §3.2 雙擊特效）、`EvasionHit01`（閃避）、`RevengeImpact`…全在 GameMajorParticle*.txt。
- 骨頭掛點：`GetBonePos(L"Bip01")` / `GetHeadBonePos()` → sequence 位置。
- `m_StopTime`（STOP_UNIT_STOP_EFFECT_TEST）：受 fStopTime 停幀影響（physics/01 §4）。
- EffectSet（`EffectSet.lua` 2.2MB）= 編排層：一組 sequence/mesh/xmesh 的腳本化演出
  （`PlayEffectSet`），單位技能與 Buff Displayer 用。

## 7. XMeshPlayer 姊妹系統（`XMESHPLAYER` 檔）

```
XMESHPLAYER "GameMajor" 1.00
{
	TEMPLET "AishaLightningBolt"
	{
		MeshName		= "Arme_SpecialAttack_LightningBolts2a-0.X"
		LifeType		= LT_PLAY_COUNT      -- LT_PLAY_COUNT / 時間制
		MeshType		= X_SKIN_MESH        -- X_SKIN_MESH / X_MESH
		BillBoardType	= BT_NONE
		SourceBlendMode	= D3DBLEND_SRCALPHA
		DestBlendMode	= D3DBLEND_DESTALPHA
		Layer			= 14
		PlayCount		= 1
		Global Initial					AniSpeed = 0.600
		Global Initial					AniName = "LightningBolts2a-0", XAP_ONE
	}
}
```
- `CKTDGXMeshPlayer`（KTDGXMeshPlayer.h:43）：播放一個 mesh/XSkinMesh 特效模板
  （AniName 直接引用 KSM 動畫集 + XAP_* 播放型 —— 與 rendering/02 同一套）。

## 8. WebGPU 移植對應

| D3DX/KTDX 概念 | 對應 |
|----------------|------|
| 逐粒子 CPU 事件 | 保持 CPU 模擬（粒子數 10^3-10^4 級）；事件表編譯成每序列的 closure/SoA |
| Fade 插值事件 | 每幀 lerp（時間窗內）；單發事件用跨界檢測 |
| 2D plane + blend | instanced quad + per-sequence blend state（render pipeline key） |
| Layer 32 組 | 沿用 rendering/01 的 RENDER_HINT 排序（key 加 particle 序列） |
| PT_SKINMESH 粒子 | 共用蒙皮管線（rendering/02），per-particle joint matrix |
| handle 池 | 保持 index+stamp（防懸空），上限 0x10000 |

## 9. TODO
- [x] `CParticleEvent_*` 各子類 `OnFrameMove` 數值語義 —— 已解（16 類），見 §10.1。
- [x] `ProcessParticleSystemBlock` / `ProcessEventSequenceBlock` 屬性全清單 —— 已解，見 §10.2。
- [x] `CreateNewParticle` 初值套用順序 —— 已解，見 §10.3。
- [x] XMeshPlayer TEMPLET 解析與 LIFE_TYPE —— 已解，見 §10.4。
- [x] EffectSet.lua 結構 —— 已解（data036 反編譯 140,942 行），見 §10.5。

## 10. 細讀補完（原待辦）

### 10.1 16 個 `CParticleEvent_*::OnFrameMove` 數值語義（cpp:1779-2650）
共通模式（`X2OPTIMIZE_PARTICLE_AND_ETC_SIMULATION` 版）：
```
!IsFade()  → Set(GetRandomNumInRange()) 直接設隨機值
IsFade()   → ① fOld ≤ m_ActualTime.m_Min → SetFinal(random)
             ② m_ActualTime.m_Max ≤ fNew → Set(=Final)（到時定值）
             ③ 否則 fRatio = clamp01((fNew−fOld)/(max−fOld))，
                Set(cur + (Final−cur)×fRatio)（線性插值）
非優化版：fRemainTime = max−fEventTimerFix，ratio = dt/fRemainTime
```
| 事件 | token | 目標量 | 特殊 |
|---|---|---|---|
| Color | COLOR | D3DXCOLOR | 標準 fade |
| Size | SIZE | size vec3 | 標準 |
| Scale | SCALE | size ×= random | 非 fade 用乘法 |
| Velocity | VELOCITY | velocity | **加速度積分**：AddVelocityToAccumPos/UpdateVelocityAccumPos；fade 中段 ratio 先 ×0.5 再全量（雙步）；VELOCITY_ACCUM_BUG_FIX 分支 |
| Position | POSITION | pos | fade 用 **PositionGap**（不直接改 pos，:2130+） |
| Tex0/1/2UV | TEX0UV/1/2 | UV vec2 | 標準 |
| Rotate | ROTATE | rotateLocal | LOCAL_ROTATE_EFFECT_P 標準 |
| DirSpeed | DIRSPEED | dirSpeed float | 標準 |
| BlackHole | BLACKHOLETIME | blackHoleTime | 無 fade，直接設 |
| Crash | CRASH | crash vec3 | 視窗內設 random，窗外 0；nowResetCrash<resetCrash 時跳過 |
| ResetCrash | RESETCRASH | resetCrash | 直接設 |
| Texture | TEXTURE | textureID | 直接設（建構時已解析檔名） |
| EventTimer | EVENTTIMER | eventTimer | 直接設（改寫時間軸） |
| Stretch | STRETCH | stretchScale | 標準（PARTICLE_STRETCH_TEST） |

### 10.2 Block 解析（cpp:1256-1670）
```
ProcessParticleSystemBlock(:1256)：particlesystem "name" ver { … }
  只接受 KeywordEventSequence → CreateParticleEventSequence →
  ProcessEventSequenceBlock；其他 token → throw
ProcessEventSequenceBlock(:1303)：
  "名稱"（Quote）→ seq.SetName + m_TempletSequences[name]（重複→刪舊）
  { 內、事件前（StartedProcessingEvents 前）允許屬性：
    SeqNumericProp → EMITRATE/LIFETIME/NUMPARTICLES/TRIGGERCOUNT/TRIGGERTIME/
      DRAWCOUNT/LANDPOS/LAYER/SCREWVALUE/SCREWROTATESPEED
      （SPHERICAL_EMITRADIUS/AZIMUTH/POLAR，azimuth/polar 度→弧度）
    SeqVectorProp → EMITRADIUS/EMITRADIUSMIN/GRAVITY/BLACKHOLEPOS/LIGHTPOS/
      ADDROTATEREL（SPHERICAL_EMITROTATION 度→弧度）
    SeqAlphaBlendModeProp → SOURCEBLENDMODE/DESTBLENDMODE
    SeqCullModeProp → CULLMODE
    SeqBoolProp → USELAND/TRACE/ZENABLE/ZWRITEENABLE/RESOLUTIONCONVERT/
      FORCELAYER/APPLYUNITSCALE/ALPHATEST
    SeqStringProp → MESH/SKINMESH/CHANGETEXXET/MULTITEXXET/ANIXET/ANINAME/
      TRACEPARTICLELIST/FINALPARTICLELIST
  出現第一個事件行後 → 屬性再出現即 throw
  KeywordEventSequence（巢狀）→ 事件行由各 CParticleEvent::ProcessTokenStream
事件工廠（:1674-1690）：SIZE/SCALE/EVENTTIMER/COLOR/VELOCITY/POSITION/ROTATE/
  DIRSPEED/BLACKHOLETIME/RESETCRASH/CRASH/TEXTURE/TEX0UV/TEX1UV/TEX2UV(/STRETCH)
  → new CParticleEvent_*；ProcessPropEqualsValue 依型別
  （float/vec3/vec2/color/wstring，:1702-1760）讀 = 值
```

### 10.3 `CreateNewParticle` 初值套用順序（cpp:4995-5290）
```
① handle 池（0x10000 上限，free list 取或 push_back_default；stamp 遞增
   避開 INVALID handle；new 或 Init() 重用）→ m_hHandle
② m_pMasterSeq、ScrewValue/ScrewRotateSpeed、m_fLifetime = Lifetime.random
③ 出生位置（依序）：
   a. SPHERICAL_EMIT（radius≠0）→ 球座標 offset → SphericalEmitRotation
      → AxisAngleDegree 旋轉 → pos = PartSysPos + offset
   b. PARTICLE_EMIT_REGION（EMITRADIUSMIN≠0）→ 每軸 rand%2 選
      [min..minMin] 或 [maxMin..max] 區間 → AxisAngle 旋轉
   c. 預設 → pos = PartSysPos + EMITRADIUS.random；若 EMITRADIUSMIN 為
      「洞」盒 → 各軸把落在洞內的座標推到最近邊
④ SetPosOrg(pos)、SetAxisRotateDegree(AxisAngle)
⑤ **Initial 事件**：m_pTempletSequence->m_EventList 中
   GetActualTime().m_Min == 0 的事件 → OnFrameMove(part, 0)
⑥ UseLookPoint → LookAt 矩陣分解出 euler → SetRotate；
   SetRotate += AddRotate + AddRotateRel
⑦ TRACEPARTICLELIST → CreateSequence 掛 m_TraceSeqList（handle）
⑧ PT_SKINMESH → 建 m_pXSkinAnim（AddModel + ChangeAnim(0) + LOOP）
⑨ m_Count++、（非 handle 版）m_ParticleList.push
（Random/XYZ 等值關鍵字在 tokenizer 層已解析成 CMinMax，見 §2。）
```

### 10.4 XMeshPlayer TEMPLET 與 LIFE_TYPE（KTDGXMeshPlayer.h/.cpp）
```
LIFE_TYPE（h:62-68）：LT_PLAY_COUNT（播放次數）/ LT_TIME（時間）/ LT_MANUAL（手動）
  → sequence 物件 lifeType 與 dieType 兩欄（h:765-766，預設皆 LT_PLAY_COUNT :838-839）
解析：Load → KeywordXMeshPlayer（:4169）→ ProcessXMeshPlayerBlock（:709）
  屬性序：MESH_TYPE / LIFE_TYPE / EVENT_TYPE / TokenType（h:33 註）
  ProcessLifeType（tokenizer :4359，使用點 :809）
EVENT_TYPE（h:70+）：ET_BASIC / ET_ANISPEED / ET_ANINAME / ET_COLOR /
  ET_OUTLINECOLOR / ET_SIZE / ET_VELOCITY / ET_TEX0UV / ET_TEX1UV / …
  （與粒子事件同名對應，驅動 mesh player 的逐幀屬性）
```

### 10.5 EffectSet.lua 結構（data036 反編譯 140,942 行，2,923 筆 templet）
```lua
g_pEffectSet:AddEffectSetTemplet_LUA({
  NAME = "EffectSet_XXX",            -- 必填，查重（X2EffectSet.cpp:2196+）
  EVENT_TIMER_TYPE = ESTT_ANIM,      -- ESTT_ANIM / ESTT_CUSTOM（h:83-86，預設 ANIM）
  AFFECTED_BY_UNIT_SCALE = true, DELETE_SHAKE_COUNT = -1,
  EFFECT0 = { EFFECT_TYPE = EFFECT_TYPE.ET_…, NAME = "…",
              HYPER_NAME?, START_TIME?, BONE_NAME?, WEAPON_BONE_NAME?,
              WEAPON_BONE_WEAPON_INDEX/MODEL_INDEX?, RIDING_PET_BONE_NAME?,
              POSITION_OFFSET_X/Y/Z?, TRACE?, TRACE_MORE?, TRACE_MATRIX?,
              REVERSE_Y?, USE_LAND_POSITION?, ROTATE_X/Y/Z?,
              APPLY_UNIT_ROTATION?, APPLY_UNIT_ROTATION_MIRROR?,
              APPLY_INSTANCE_SCALE?, SCALE_X/Y/Z?, SCALE_X/Y/Z_ON_LEFT?,
              START_WHEN_TRACE_TARGET_DEAD?, PASSIVE_EFFECT?,
              USE_SUB_ATTACK_LIST_SET?, BONE_TRACE_TARGET_MESH?,
              TRACE_USER_TARGET_FORCE?, LIMIT_DISTANCE? … },  -- EFFECT1…N
  CAMERA_SHAKE0 = { SHAKE_TYPE, TWO_DIR_GAP/TIME/TIME_GAP, … },  -- :2401-2428
})
```
- **統計**（反編譯實測）：templet 2,923（`NAME="EffectSet_"` 3,908 檔名含變體）；
  EFFECT0..20+，最深 EFFECT20=114；EFFECTn key 頻率：NAME/EFFECT_TYPE 各 17,370、
  START_TIME 11,666、BONE_NAME 10,264、TRACE 7,458、POSITION_OFFSET_X 4,618、
  SCALE_Y 3,297、TRACE_MORE 1,081、WEAPON_BONE_NAME 883、TRACE_MATRIX 571…
- EFFECT_TYPE 分佈：ET_PARTICLE_GAME_MAJOR 12,316、ET_MESH_PLAYER_GAME_MAJOR 2,634、
  ET_DAMAGE_EFFECT 2,163、ET_PARTICLE_GAME_MINOR 168、ET_MESH_PLAYER_GAME_MINOR 89
  （enum：X2EffectSet.h:69-80，另有 UI_MAJOR/MINOR）
- set 級：CAMERA_SHAKE0/1（992/204）、TWO_DIR_GAP/TIME（1,328）、EVENT_TIMER_TYPE 522
- 播放：`PlayEffectSet(name, pGameUnit, pTraceTarget, …)`（X2EffectSet.cpp:1800）
  → 依 START_TIME（以 ESTT_ANIM 的動畫時間為鐘）排程、依 EFFECT_TYPE 建
  DamageEffect/MeshPlayer/Particle、TRACE→掛 bone；square 版 :1913。
