# WebGPU 移植專案（port/）

> 目標：以 `docs/` 的精讀文檔為規格，將 Elsword 2014-03 客戶端核心子系統
> 重寫為 TypeScript + WebGPU。**路線圖全數完成**：純邏輯核心跑
> `node --test`（406 用例，含 WGSL 離線解析閘），渲染為完整卡通管線
> （19 techniques / cel+外框雙 pass / 真檔 KOM·KSM·lua 資料背景載入
> ＋粒子貼圖 atlas ＋ PostEffect depth/RT demo 接線
> ＋XMesh mesh 渲染接線 ＋XSkin 蒙皮/播放層 ＋Billboard 效果）。
> **明示留待清單見文末**（盤點 2026-12-18；非未竟承諾）。

## docs §6 對應 → 模組路線圖

| docs 章節（各檔 §6 WebGPU 對應） | 模組 | 狀態 |
|---|---|---|
| physics/01 幀管線（Future/Now 相位） | `src/core/loop.ts` | ✅ 骨架 |
| physics/10 §5.5 CKTDGCamera（SetTracking 均速追蹤） | `src/core/camera.ts` | ✅ 骨架 |
| physics/03 KTDGLineMap（線型/線組/查詢） | `src/game/linemap.ts` | ✅ 骨架 |
| physics/10 §4 X2SimplePathFinder（貪心狀態機） | `src/game/pathfinder.ts` | ✅ 地面核心 |
| physics/04 狀態機（StateParam/USI/StateChange/連段鏈） | `src/game/stateMachine.ts` | ✅ 遷移回調 + 真 USI 基數 |
| physics/06 傷害管線（防禦率/乘算鏈/爆擊背擊/HitGap） | `src/combat/damage.ts` | ✅ 公式與計時器核心 |
| physics/07 攻擊與連段（判定窗/EVENT_PROCESS_TIME/Elsword 門檻/技能鍵） | `src/combat/combo.ts` | ✅ 真 ESSI id + ATTACK_TIME0 窗 |
| physics/08 Buff 系統（BBT/BFT 枚舉、疊加語意、每幀迭代） | `src/progress/buff.ts` | ✅ Templet 與容器核心 |
| physics/09 技能樹（ST/ASUT/SA 142 枚舉、UserSkillTree、MP/冷卻/PowerRate） | `src/progress/skillTree.ts` | ✅ 存取與進度核心 |
| physics/02 PhysicProcess（十五步核心/水域/重力旗標/TIME_SPEED/速度鏈） | `src/game/physic.ts` | ✅ 移動物理核心 |
| physics/05 碰撞（CT 原語/兩集合/三層掃描/格擋/DamageData） | `src/combat/collision.ts` | ✅ 幾何與接線核心 |
| **整合 demo**：可玩角色（十模組接線） | `src/game/player.ts` + `src/main.ts` | ✅ 走/跳/衝刺/連段 + 真檔 Elsword 動畫蒙皮 |
| **combat 接 demo**：木樁+攻擊窗+傷害管線 | `src/combat/unitToUnit.ts` + `player.tryHit` | ✅ 打擊扣血可玩 |
| rendering/01+06 卡通管線（RENDER_TYPE/RenderParam/霧/雙 pass cel+外框） | `src/render/*` | ✅ WebGPU cel-shade |
| rendering/02 動畫播放（雙軌混合/播放型/速度鏈/XET/狀態綁定） | `src/render/skinAnim.ts` | ✅ 真檔 KAC 雙軌 + 蒙皮矩陣 |
| rendering/03 粒子（事件模型/發射積分/handle 池/特效鏈/火花 demo + §2 真腳本 tokenizer） | `src/render/particle.ts` + `particleScript.ts` | ✅ CPU 模擬+blend 渲染 + 真 GameMajorParticle 解析 |
| rendering/03 §7 XMeshPlayer 姊妹系統（XMESHPLAYER/TEMPLET、LIFE_TYPE、事件三區 Global/Die/Anim） | `src/render/xmeshPlayer.ts` | ✅ 真檔 3,339 模板 + 16,962 事件解析 |
| rendering/03 §7 XMeshPlayer instance 生命週期（INSTANCE_STATE、PlayProcess 三型生命+crash、RunEvent 觸發排程 anim/global 不對稱條款照抄、½gdt² 積分+着地彈性） | `src/render/xmeshInstance.ts` | ✅ 狀態/動畫時鐘/觸發排程 + 真檔壓力（事件套用=第三階段） |
| rendering/03 §7 XMeshPlayer 事件套用層（20× CXMeshEvent_*→屬性袋：fade 三段/VELOCITY flush+half-ratio/POSITION gap/CRASH 冷卻/final effTime、LOCAL_ROTATE→rotateLocal、dirSpeed+黑洞集成） | `src/render/xmeshInstance.ts` | ✅ 20 類全套用 + 真檔 Aisha/Arrow 整合 |
| rendering/03 §10.5 EffectSet 編排層（AddEffectSetTemplet_LUA 全讀取契約：2,923 templet/17,370 effect/1,328 shake 解析、空名/重名先進先贏、ET/DECT_INVALID 跳過、缺號即斷、C++ 預設欄位、IGNORE_DISTANCE→sq=-1、SERV_ 鍵落 extra；KL bytecode→反編譯明文 3.5MB） | `src/render/effectSet.ts` | ✅ 真檔普查與 regex 基準對拍（播放排程=後續） |
| rendering/03 §10 + X2EffectSet.cpp 播放排程（PlayEffectSet → EffectSetInstance 四相幀迴圈 Create/Delete/Update/CameraShake、ESTT_ANIM/CUSTOM 時間門與 coercion、START_WHEN_TRACE_TARGET_DEAD、LIMIT_DISTANCE、powerRate 決議、位置/縮放/旋轉合成 (GetEffectPosition/Scale/Rotation+offset)、DELETE_SHAKE_COUNT 翻轉計數、lifeTime/存活聚合、shake 9 型派發+距離門(640k/IGNORE)、GetZVector；注入 UnitView/EffectSink/CameraSink） | `src/render/effectSetPlayer.ts` | ✅ 真檔 2,923 set 一幀 17,370 spawn 對拍（排程=⑨） |
| rendering/03 §10.1 特種事件 + runtime 補完（**16 事件全**：EVENT_TYPE_MAP+值分派 9 特類、SCALE 乘/part-final 捕捉、CRASH 閘+事件窗、BLACKHOLE/RESETCRASH 直設、TEXUV XY、STRETCH；**age 死亡** h:337 不再 eventTimer、dirSpeed/blackHoleSpeed 位移、序列 latency/trace gap/seq-velocity 軸旋轉、UseLand 貼地反彈、emitRadius 洞盒；粒子屬性 useLand214/trace64/blackHolePos/mesh/particleType 落值） | `src/render/particle.ts` + `particleScript.ts` | ✅ 331 tests + 真檔 UseLand 序列模擬不穿地 |
| rendering/03 §10.x DamageEffect + EffectSet demo 接線（⑪-A：lexDamageLua/parse 3,117 defs 先進先贏＋匿名裸表/嵌套表跳過、DamageEffectSystem 迴圈 spawn/TIME/CAMERA/CREATE/DIE 遞迴 depth≤3、GameEffectSink 路由 particle index+stamp/mesh/damage、XMeshSystem 池、TrackingCamera shake 9 型、main.ts ES_DEMO_LIST 四件套輪播+HUD） | `src/render/damageEffect.ts` + `effectSetSink.ts` + `core/camera.ts` | ✅（⑪-A） |
| rendering/05 §3 粒子貼圖 atlas（⑫-B：KOM→DDS/TGA 解碼 → PNG+atlas.json、cellRect id≥256、TEXTURE 事件名→id、atlas 先於粒子腳本 FIFO 載入；2026-12-18 v3 全24檔 956 貼圖、寬畫布 2048×5936（粒子區 ≤7168）、cap128 降採樣、TGA RLE/16bpp+DXT3 解碼） | `tools/build_particle_atlas.py` + `tools/extract_particle_scripts.py` + `src/render/picchar.ts` + `particleScript.ts` | ✅ 全24檔貼圖（⑫-B+v3） |
| rendering/05 字型+PicChar（字元 atlas/打字機/彈跳序列/FontArticle lite） | `src/render/picchar.ts` | ✅ 跳字 demo |
| rendering/07 背景載入（EPriority 佇列/512KB 片預算/狀態機/細節度） | `src/core/deviceManager.ts` | ✅ 同步核心 + 單緒 pump |
| rendering/04 UI 對話框（Dialog 路由/Button 狀態機/三通道事件/TET/ControlList） | `src/render/uiDialog.ts` + `tet.ts` | ✅ RESET HP 鈕 demo |
| rendering/06 §4 後處理（CKTDGPostEffect 五 technique：透傳/Depth/13-tap 高斯/DOF depth-lerp/Filter01）＋⑬ depth/RT demo 接線（場景 RT=viewport×texScale + depth24plus 前置 → post chain → swapchain；Delete=enable/O=technique 循環；depth 取樣 non-filtering depthSamp） | `src/render/postEffect.ts` + `postEffectShader.ts` + `main.ts` | ✅ 真 fx 權重逐字 + WGSL 閘 + 狀態機 + demo 接線（⑬-C） |
| rendering/03 §7 XMesh mesh 渲染接線（⑭⑮⑯：`xof 0303txt` 文字 .X 解析 Frame 層級/Mesh/AnimationSet + KOG template 跳過、動畫求值 4800 ticks/s·type0 quat (w,x,y,z)·type1 scale·type2 position、首鍵 TRS≡bind FTM 對拍、pipeXMesh fullbright alpha+cull none+depth 場景逐實例繪 M=instance(T·S)×outer(anim\|bind)×inner(FTM)；⑮=腳本 3,339 templet 之 1,264 .X+6 貼圖全萃取 manifest、實例首用懶載入 fetch/parse、白底 fallback、MeshName 即檔名（cpp:1368）；⑯=MeshNormals 面連通展開→世界法線半 Lambert+環境光、D3DX Material 全欄位（diffuse/power/specular/emissive→Blinn-Phong；EffectInstance 真檔 0 使用）、per-templet blend 變體 xMeshBlendFactor、WGSL 反射閘；⑰=bzip 二進位 .X 全通：decompressBzipX 多 member 字典鏈（後續 member 以先前輸出末32KB 為 preset dictionary）+ parseBinaryX token walker（NAME/STRING/GUID/INT_LIST/FLOAT_LIST/0x0a/0x0b/0x1f、template decl 0x28-0x34/0x0e-0x0f/0x14 跳過）、parseXFileBytes 統一入口 sniff bzip/bin/txt → 1,173 bzip 中 1,172 可解析 + 1 純 bin + 8 文字，輸出同構 XFileData） | `tools/extract_xmesh.py` + `src/render/xfile.ts` + `xfileBin.ts` + `xmeshPlayer.ts` + `effectSetSink.ts` + `main.ts` | ✅ 406 tests + FLAME_GEYSER demo（⑭⑮⑯⑰） |
| D 類效果全套（粒子 velocity/position flush、frameMove 終序、ROTATE 三分量、SPHERICAL 發射、PT_MESH=195 路由、quat M=Ry·Rx·Rz） | `src/render/particle.ts` + `particleScript.ts` + `main.ts` | ✅ `b820117` |
| rendering/02 XSkin 蒙皮+播放層（Part A：combined=worldBone×offset、缺骨 fallback=mesh 節點、權重正規化、skinned draw UBO model=I；Part B：KSM 82 檔→ksmX 橋接、parseXFileBytes 分流 'KSM '；播放層：poseTime/aniTime 雙鐘、ANINAME→ChangeAnim 雙軌 TransT、§4 結束三型（LOOP/ONE/ONE_WAIT）、IsAnimationEnd 同幀緣、初態 XAS_STOP、xFrameLocalBlend affine 交叉淡入、STOP gate、asset.setDurations 經 durationProvider） | `src/render/skinning.ts` + `xmeshInstance.ts` + `xfile.ts` + `anim/ksmX.ts` + `effectSetSink.ts` | ✅ `f9e827c`→`c1e763b`→`e508f7a` |
| rendering Billboard 效果（BILLBOARD_TYPE：GetMatrix 對位 col=T·bill·R·S；BT_ALL=視圖軸/BT_Y=水平化保Y/BT_NONE；接線 XMesh 實例+PT_MESH 粒子+quad 僅 PT_3D_PLANE；particle billBoardType 預設 BT_ALL） | `src/render/billboard.ts` + `particleScript.ts` + `main.ts` | ✅ `254eea6`（真檔分佈 275/199/23） |
| assets/01 KOM V0.3 解析/提取（header/XML/algo0+2 XORCRCDecrypt/adler 驗證） | `src/core/kom.ts` | ✅ 真實檔 89/89 + 2/2 |
| assets/04 KSM/KAC 動作模型（frame 樹/mesh/蒙皮/KAC keyframed unpack） | `src/anim/ksm.ts` | ✅ 真實檔 266 動畫全 unpack |
| assets/04 §6 蒙皮網格 demo（KAC 採樣→層級→palette→CPU 蒙皮→卡通雙 pass） | `src/anim/animEval.ts` + `main.ts` | ✅ 真檔 147 測（palette≈I/bbox） |
| physics/04 狀態機 SCT_AI_* 訊息（enum/雙通道/EventProcess 規則求值/CT 表載入） | `src/game/stateMachine.ts` | ✅ 真檔 ANU 8 規則 |
| physics/05–07 碰撞/傷害/連段（UnitToUnit §13 主迭代整合） | `src/combat/*` | ✅ 三模組 + 主迭代 |
| physics/08–09 Buff/技能樹（Enum.lua 哨兵 + Buff/Skill 真檔載入器） | `src/progress/*` | ✅ 兩模組 + 載入器 |
| physics/10 §3 NPC AI（GUNPCAI 主循環：INIT_AI/targeting/moving/隨機跳） | `src/ai/npc.ts` | ✅ 真檔 ANU + 端到端 |
| rendering/01–06 卡通管線（0 pixel shader、19 techniques） | `src/render/*` | ✅ 五 pipeline 變體 + 雙 pass + ramp |
| rendering/07 §5 fetch 佇列（IO 階→DeviceManager 交棒；init 資料背景化） | `src/core/loadQueue.ts` | ✅ 真檔背景載入 |
| assets/02 KL→Lua（KOM 內 lua 反編譯 → 資料直吃） | `tools/kl_decompile.py`（自動降級梯）+ `src/data/luaTable.ts` | ✅ 真檔 4,498/4,498 + INIT_PHYSIC 覆寫 |
| assets/03 173 包 census | `../../docs/assets/03-kom-census.tsv` | ✅ 資料就緒 |
| ~~assets/04 KSM 動作格式~~ | 已上移至完成列 | ✅ |
| assets/05 xls→lua 資料表 | 不移植；直接吃反編譯 lua（4,498 檔 100%） | ✅ 決策 |

## 明示留待清單（非未竟承諾；2026-12-18 盤點）

> 以下為各階段**有意留下**的項目：語意已記錄於模組檔頭/文檔，未做不影響
> 已交付契約。狀態以本次盤點為準。

### A. 資料缺件（非程式問題；全清單+外部源見 `docs/assets/06-missing-assets.md`）
- **33 真缺件**：1,311 個 .X 引用 = 1,196 xof + 82 KSM + 33 缺（任何本機
  KOM 都沒有；cpp 同開檔失敗）。Part A 普查（`f9e827c`）。
- **34 檔 KOM 本機未裝**：不在 extract manifest → 懶載入 skip，語意同
  cpp 開檔失敗（`main.ts:1323`）。（recon 2026-12-20 定案：即 XMeshPlayer
  1,298 引用中缺的 **34 個 .X**，173 KOM 全掃 0 可救 —— 詳 §1.1。）
- **粒子貼圖缺 50**（956/1,006 命中）：6 異擴展名可救（cpp 亦不解析 →
  維持 skip）、44 全缺 —— 詳 §1.2。
- **外部源已定位但沙箱封鎖**：`greenjim69420-byte/TikTakT` Release
  `Helping` = 異版完整 KOM 集（data001-192 + datai001-027，220 資產；
  manifest = `pftmclub/erusodo-2026` `game_files.txt`）；release 資產
  下載 302 → `release-assets.githubusercontent.com` SSL 被掐（白名單外）→
  取件需非沙箱網路。其他源全排查死路（DMCA/僅 source/無缺件）。
- **bzip .X 已知損壞 1 檔**：1,173 → 1,172 可解（`xfileBin.ts:10`）。
- 附帶修正：`tools/kom_extract.py` `Check[Ss]um` 正則（異版 KOM 用
  `CheckSum=`，不修 parse 直接 assert 炸）。

### B. 渲染留待
- ~~damageEffect main-mesh~~ **已補接（2026-12-18）**：`xmeshSystem.templetView`
  共用模板 + `damageSystem.setDurationProvider` 同 closure + main
  `drawXMeshInst` 共用繪製（scale = effect × mesh.size；見
  `damageEffect.ts` 檔頭「補接」段與測試）。
- ~~RT_CARTOON 描邊粒子~~ **已接（2026-12-18）**：粒子 `meshRenderType`
  存值（四型，預設 RT_REAL_COLOR）+ XMesh templet `renderType` 同路 →
  `xMeshCartoonPlan`（variantFor 決策）→ `X_MESH_CARTOON_WGSL` cel +
  反面外殼雙 pass（描邊寬 = cpp:4888 距離規則；COLOR_EDGE 彩邊）。
  **仍未接**：LIGHT_FLOW / ADD_*（資料 0 實例）→ 標準管線、CTT_RED ramp
  （粒子固定 CTT_NORMAL :4884）、粒子卡通無霧（xMesh 路徑本無）。
- **per-face 多材質子集繪製**（`xfile.ts:33`；EffectInstance 真檔
  1,264 中 0 使用 → 影響面小）。
- ~~TEXTURE atlas 部分接線~~ **已擴充 v3（2026-12-18 粒子深化）**：tool 改
  本地收集**全24檔** Texture（1,006 名 → 解出956格，50 真缺件 KOM 不在）；
  解碼補 TGA RLE(type10)/16bpp、DXT3；>128² box 降採樣（cap128）；
  寬畫布 shelf **2048×5936**（單欄512 寬裝不下 ≈12M px → v3 寬版，
  粒子區 ≤7168）；`ATLAS` = SIZE2048/HEIGHT7680/BAND_Y512（字元格仍左上
  512×512）；cells id 256..1211；仍未知名 → `unknownTextureNames` 計數
  （`particleScript.ts:545-552`）。
- ~~TEX0UV render 未套用~~ **已接（2026-12-18）**：fade 三段式（CAPTURE
  捕/lerp/窗尾，cpp:2185-2200）+ quad 頂點帶 off/cell → fs cell 內
  per-pixel 包裹（off=0 零回歸；真檔 84 筆 TEX0UV 整數捲動）。
  **TEX1UV/TEX2UV 存值 = cpp 等價（粒子深化結案）**：全24檔 TEX1UV **0 筆**、
  TEX2UV 4 筆（全 PT_MESH），但 `MultiTexXET` 屬性 **0 處** → stage1/2
  貼圖在 cpp 從未綁定（billboard 頂點路徑只讀 stage0，cpp:3981+；mesh
  renderParam 有值但 sampler 無貼圖 = 視覺 no-op）→ port 存值即正解。
  **PT_MESH/PT_SKINMESH TEX0UV 已接（64 序列）**：`X_MESH_WGSL` U 加
  `texOffset@208`（UBO 208→224B）→ fs `i.uv + u.texOffset`；main drawTree
  收 `pt.texUV0`（cpp OnFrameRenderMesh_Draw :4811 renderParam.texOffsetStage0
  → KTDGXRenderer g_TexOffSet01 對位；卡通 cel 無材質取樣 → 未用）。
- ~~粒子腳本僅 1/24 檔~~ **已載全（2026-12-18）**：main 載入鏈迴圈
  GameMajorParticle→2..23→GameMinor（cpp X2Game.cpp:1579-1625；`_INT`/
  UI*.txt 不載）；解析 sum 9,009 → 合併 **8,995 unique**（14 跨檔重名 =
  cpp AddTempletSequence :1230-1241 後檔覆蓋同語意）；檔由
  `tools/extract_particle_scripts.py` 產出（gitignore local）。
- **rotate=GetDirVecToDegree manual 方向未接**（`xmeshInstance.ts:892`）。

### C. 已知近似（照舊）
- **⑪⑫⑬ 階段近似**：DamageEffect 排程/深度 RT demo 狀態機等，各檔頭註記。
- **粒子 rotate=rotateLocal 合一欄**（D 類 merge）→ billboard vRotDegree
  分量拆分不可得：BT_NONE 完全等價、BT_ALL/BT_Y 以合一欄近似。
- **PT_2D_PLANE（53 序列）**：cpp 為 RHW 螢幕空間（:637/:3405）→ port
  近似為世界 XY quad（不 billboard）。
- **COLOR 隨機版 applyFinal → 恆中點**（`particleScript.ts` 檔頭）。
- **蒙皮缺骨 fallback = mesh 節點 world**；NPC animEval / xmeshSystem
  render/skinning / 玩家 skinAnim **三套並存**（雙軌契約，勿混）。
- **Aisha/播放層時序**：契約化同幀緣（`xmeshInstance.test.ts`）。

### D. 骨架未接（roadmap 級）
- 職業變體（ETK/ELK…）與 ESSI 全表（`player.ts:16`；demo 僅 Z1/Z2）。
- TrappingRanger 同盟 skip / ProcessVPP hook（`unitToUnit.ts:41`）。
- loadQueue：§2.1 AppendToDeviceList、Web Worker 解析/上傳、音訊 §7.4
  （`loadQueue.ts:22-25`）。
- skillTree 資料驅動載入器（`skillTree.ts:17`）；SkillData SPRT 曲線
  （`skillData.ts:17`）。
- linemap GetLandPosition 等價子集（`linemap.ts:101`）。

### E. 驗證留待
- **瀏覽器實機渲染驗證 ✅（2026-12-18 E 選項）**：headless Chromium 158 +
  swiftshader WebGPU 載入 demo — STATUS 全綠（pt=OK 9009seq/24f、xm=OK
  3339t、es=OK 2923t、atlas 956 +png、frame 迴圈跑、`__errs:[]`）。
  修 5 組真機 bug：雙 import skinMesh（frame 崩）、粒子 WGSL 缺
  `var<uniform>`、gate 不含 main.ts（tsconfig.test include）、main:1677
  null 縮窄、LINE 管線缺 vertex buffers。atlas/xMesh 上傳改 CPU 路徑
  （`getImageData → writeTexture`）：`copyExternalImageToTexture` 於
  swiftshader headless 對大 2D canvas 靜默 early-return（console
  「fails extracting valid resource」）。
  **環境限制（非 app bug）**：headless 快照對 WebGPU canvas 恆為零
  （純紅 clear 測試亦然）→ 目視需真瀏覽器（Arena 預覽）；GPU 管線本身
  經 `copyTextureToBuffer + mapAsync` readback 驗證可渲染（紅三角 = [255,0,0,255]）。

## 開發

```sh
cd port
npm install
npm test        # tsc 編譯測試 + node --test（純邏輯，無瀏覽器）
npm run build   # tsc --noEmit + vite build
npm run dev     # vite dev server（0.0.0.0，供 Arena 預覽）
```

## 設計原則

1. **文檔即規格**：每個模組頭部註解引用 docs 的 file:line 級 citations；
   行為分歧以原碼為準（必要時回 `X2Lib/`、`KTDXLIB/` grep 驗證）。
2. **純邏輯先行**：linemap/pathfinder/camera/loop 不依賴 DOM/WebGPU，
   用 `node --test` 驗證決策樹，渲染層只做視覺化。
3. **資料直吃反編譯產物**：lua 表（assets/02 的 4,498 檔）與
   KOM census（assets/03）為資料源，不再經過策划 xls（assets/05 決策）。
