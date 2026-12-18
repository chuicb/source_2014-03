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
- 粒子出生時 `SetEventTimer(m_EventTimer.GetRandomNumInRange())`（:2605，
  序列的 `EventTimer` MinMax 隨機初值）——錯開同批粒子的事件相位。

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
可選 `m_pXSkinAnim`（PT_SKINMESH 粒子）/`m_pXMesh`。死亡條件 = EventTimer 超
`Lifetime`（ET_EVENTTIMER 可改寫）。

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
- [ ] `CParticleEvent_*` 各子類 `OnFrameMove` 數值語義逐個（Color/Size/Velocity…，
      h:790-1075 派生類區）。
- [ ] `ProcessParticleSystemBlock` / `ProcessEventSequenceBlock` 屬性解析全清單
      （cpp:1256+，與 §2 Is* 對表）。
- [ ] `CreateNewParticle` 初值套用順序（Initial 事件、EmitRadius 分布、Random 關鍵字）。
- [ ] XMeshPlayer TEMPLET 解析與 LifeType 全枚舉。
- [ ] EffectSet.lua 結構（`PlayEffectSet` 編排語言）——獨立文件候選。
