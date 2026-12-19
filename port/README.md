# WebGPU 移植專案（port/）

> 目標：以 `docs/` 的精讀文檔為規格，將 Elsword 2014-03 客戶端核心子系統
> 重寫為 TypeScript + WebGPU。**路線圖全數完成**：純邏輯核心跑
> `node --test`（364 用例，含 WGSL 離線解析閘），渲染為完整卡通管線
> （19 techniques / cel+外框雙 pass / 真檔 KOM·KSM·lua 資料背景載入
> ＋粒子貼圖 atlas ＋ PostEffect depth/RT demo 接線
> ＋XMesh mesh 渲染接線）。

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
| rendering/05 §3 粒子貼圖 atlas（⑫-B：KOM→DDS 解 uncompressed/DXT1/DXT5 → 512 band PNG+atlas.json、cellRect id≥256、TEXTURE 事件名→id、atlas 先於粒子腳本 FIFO 載入） | `tools/build_particle_atlas.py` + `src/render/picchar.ts` + `particleScript.ts` | ✅ 四 demo 貼圖（⑫-B） |
| rendering/05 字型+PicChar（字元 atlas/打字機/彈跳序列/FontArticle lite） | `src/render/picchar.ts` | ✅ 跳字 demo |
| rendering/07 背景載入（EPriority 佇列/512KB 片預算/狀態機/細節度） | `src/core/deviceManager.ts` | ✅ 同步核心 + 單緒 pump |
| rendering/04 UI 對話框（Dialog 路由/Button 狀態機/三通道事件/TET/ControlList） | `src/render/uiDialog.ts` + `tet.ts` | ✅ RESET HP 鈕 demo |
| rendering/06 §4 後處理（CKTDGPostEffect 五 technique：透傳/Depth/13-tap 高斯/DOF depth-lerp/Filter01）＋⑬ depth/RT demo 接線（場景 RT=viewport×texScale + depth24plus 前置 → post chain → swapchain；Delete=enable/O=technique 循環；depth 取樣 non-filtering depthSamp） | `src/render/postEffect.ts` + `postEffectShader.ts` + `main.ts` | ✅ 真 fx 權重逐字 + WGSL 閘 + 狀態機 + demo 接線（⑬-C） |
| rendering/03 §7 XMesh mesh 渲染接線（⑭⑮⑯：`xof 0303txt` 文字 .X 解析 Frame 層級/Mesh/AnimationSet + KOG template 跳過、動畫求值 4800 ticks/s·type0 quat (w,x,y,z)·type1 scale·type2 position、首鍵 TRS≡bind FTM 對拍、pipeXMesh fullbright alpha+cull none+depth 場景逐實例繪 M=instance(T·S)×outer(anim\|bind)×inner(FTM)；⑮=腳本 3,339 templet 之 1,264 .X+6 貼圖全萃取 manifest、實例首用懶載入 fetch/parse、白底 fallback、MeshName 即檔名（cpp:1368）；⑯=MeshNormals 面連通展開→世界法線半 Lambert+環境光、D3DX Material 全欄位（diffuse/power/specular/emissive→Blinn-Phong；EffectInstance 真檔 0 使用）、per-templet blend 變體 xMeshBlendFactor、WGSL 反射閘；⑰=bzip 二進位 .X 全通：decompressBzipX 多 member 字典鏈（後續 member 以先前輸出末32KB 為 preset dictionary）+ parseBinaryX token walker（NAME/STRING/GUID/INT_LIST/FLOAT_LIST/0x0a/0x0b/0x1f、template decl 0x28-0x34/0x0e-0x0f/0x14 跳過）、parseXFileBytes 統一入口 sniff bzip/bin/txt → 1,173 bzip 中 1,172 可解析 + 1 純 bin + 8 文字，輸出同構 XFileData） | `tools/extract_xmesh.py` + `src/render/xfile.ts` + `xfileBin.ts` + `xmeshPlayer.ts` + `effectSetSink.ts` + `main.ts` | ✅ 364 tests + FLAME_GEYSER demo（⑭⑮⑯⑰） |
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
