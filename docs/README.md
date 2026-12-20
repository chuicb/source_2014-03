# Elsword 2014-03 重寫專案 — 文件索引

目標：以 TypeScript 7.1 + Bun 1.4.5 重寫 Client（WebGPU，1:1 還原原版物理/渲染/玩法）與
Server（結構清晰、SQLite 持久化）。**先完整提取並交叉驗證 Physics/Asset，再動工。**

## 資產管線（已完成提取驗證）

| 文件 | 內容 | 狀態 |
|------|------|------|
| [assets/01-kom-format.md](assets/01-kom-format.md) | KOM V.0.3 格式、Algorithm 0/2、XORCRCDecrypt 解密（實測 100%） | ✅ |
| [assets/02-lua-kl-bytecode.md](assets/02-lua-kl-bytecode.md) | KL 0x81 bytecode 反編譯管線（4,498/4,498 全成功 = 100%）、lua 腳本架構 | ✅ |
| [assets/03-data-inventory.md](assets/03-data-inventory.md) | 66/173 KOM 庫存、**★角色/NPC 戰鬥模型 KOM 地圖**（data033/136/140…）、NPC 動作覆蓋 714/723 | ✅ 持續 |
| [assets/04-ksm-motion-format.md](assets/04-ksm-motion-format.md) | `Motion_*.x` = KSM v0x200 + KAC v0x100（frame 樹/FVF 0x112/增量 keyframe、compressed=D3DX blob、sidecar .xET、KSM vs D3DX 分布），`tools/ksm_parse.py` 實測 | ✅ |
| [assets/05-data-table-pipeline.md](assets/05-data-table-pipeline.md) | ★資料表管線：ScriptData 34 檔 xls{,m,x}/mdb 庫存、xls↔lua 1:1 實證（xlrd vs 反編譯）、轉換工具不在 repo 三證據、AnsiToUTF8 header 注入、ServerResource 75+5 區表、localization SQL 管線 | ✅ |
| [assets/06-missing-assets.md](assets/06-missing-assets.md) | A 類缺件全清單（34 .X / 50 貼圖含 6 異擴展可救 / bzip 損 1）、cpp literal 開檔等價證據、外部源 greenjim69420-byte/TikTakT release Helping（220 資產異版 KOM 集）+ 沙箱 release-assets SSL 封鎖實測、kom_extract `Check[Ss]um` 修正 | ✅ |

工具（repo 內，可重跑）：`tools/kom_extract.py`、`tools/kl_decompile.py`。

## 物理 / 玩法（提取與理解中）

| 文件 | 內容 | 狀態 |
|------|------|------|
| [physics/01-frame-loop.md](physics/01-frame-loop.md) | 幀管線：CX2Game → 單位 → Future/Now 相位、同步語義 | ✅ |
| [physics/02-physicprocess.md](physics/02-physicprocess.md) | PhysicProcess 15 步、跳躍/蹦極/傳送、速度取用鏈 | ✅ |
| [physics/03-linemap.md](physics/03-linemap.md) | KTDGLineMap 線型、AddLine_LUA 鍵、查詢語義 | ✅ |
| [physics/04-state-machine.md](physics/04-state-machine.md) | 狀態機、StateParam/UnitCondition、NPC INIT_STATE/AI | ✅ |
| [physics/05-collision-damage.md](physics/05-collision-damage.md) | 碰撞原語、攻擊/受擊盒、DamageData 與枚舉 | ✅ |
| [physics/06-damage-pipeline.md](physics/06-damage-pipeline.md) | ★DamageCheck 分派、HitGap/群組傷害、DamageReact 扣血鏈、**GetFinalDamage 公式**（防禦率 348/62 常數、完整乘算鏈）、SetDamageDataFromLUA 全 key | ✅ 部分 |
| [physics/07-attack-combo.md](physics/07-attack-combo.md) | ★狀態表載入（CommonStateStart/Future 全 key）、ATTACK_TIME 攻擊窗、連段鏈（預輸入+硬編 0.27/0.4 視窗）、取消巨集、DAMAGE_DATA_NEXT、Combo UI 三件套 | ✅ 部分 |
| [physics/08-buff-system.md](physics/08-buff-system.md) | ★Buff 三件套（Behavior/Finalizer/Displayer）、全部枚舉（BBT/BFT/BDT…）、BuffFactor 三進路、與速度/傷害公式掛鉤 | ✅ 部分 |
| [physics/09-skill-tree.md](physics/09-skill-tree.md) | ★SkillTemplet 欄位與 AddSkillTemplet_LUA 全 key、SA_* 能力表、SkillTreeTemplet 樹節點、載入管線（SkillData 先行+Trans 校驗）、與傷害/取消掛鉤 | ✅ 部分 |
| [physics/10-ai-path-camera.md](physics/10-ai-path-camera.md) | **doc10 精讀**：NPC AI（X2NPCAI 基類、GUNPCAI 主 AI 全 lua key 與三分支流程、Ally/BattleField 派生）、X2SimplePathFinder 貪心狀態機（6 入口/MS_* 全行號）、CX2Camera + CKTDGCamera（追蹤公式、WorldCamera 關鍵幀、Shake/Impact） | ✅ |

## 渲染（WebGPU 重寫依據）

| 文件 | 內容 | 狀態 |
|------|------|------|
| [rendering/01-pipeline.md](rendering/01-pipeline.md) | ★幀繪製鏈、32 圖層組、RenderHint 批次、StateManager、RENDER_TYPE 卡通管線、設備資源（Texture+TET/XET/XMesh/XSkinMesh）、子系統全景、投影 1024×768 | ✅ |
| [rendering/02-xskinmesh-anim.md](rendering/02-xskinmesh-anim.md) | 狀態→動畫綁定（ANIM_NAME…）、ChangeAnim 雙軌混合、播放型/速度鏈、XET AniData、RENDER_HINT 掛接 | ✅ |
| [rendering/03-particle.md](rendering/03-particle.md) | 4 粒子系統（UI/Game×Major/Minor）、GameMajorParticle23 檔 8,645 sequences、token 文法、事件 Fade/單發語義、emit/特效鏈、XMeshPlayer | ✅ |
| [rendering/04-ui-dialog.md](rendering/04-ui-dialog.md) | CKTDGUIDialog/Manager、919 個 DLG lua 版面腳本語法、控制項 14 型、KM_UI_CONTROL_CUSTOM_EVENT、X2_DIALOG_LAYER、TGA+TET | ✅ |
| [rendering/05-font-picchar.md](rendering/05-font-picchar.md) | FontManager/CUKFont（FreeType GULIM+JhengHeiBold）、FontArticle 佇列與 spread 跳字、PicChar 點陣字（PC_<ascii>.dds+粒子序列、傷害數字） | ✅ |
| [rendering/06-cartoon-shader.md](rendering/06-cartoon-shader.md) | XRenderer.fx data041 版 19 techniques（0 pixel shader、vsArray*11 變體）、反面外殼外框、Cartoon ramp 貼圖、RenderParam 全表、FOG_WORLD、PostEffect DOF | ✅ |
| [rendering/07-background-loading.md](rendering/07-background-loading.md) | EPriority 三階佇列（BLOCKING/HIGH/LOW）、背景執行緒 512KB 片預算、ProcessForegroundQueue 每4幀1個、DETAIL_LEVEL 降級與 bAlwaysHigh/DLG_/HQ_ 白名單 | ✅ |

### 主要待辦
- **port/ 明示留待清單已盤點收口（2026-12-18）**：WebGPU 移植
  路線圖全數完成（406 用例綠），剩餘項目分五類（資料缺件/渲染留待/
  已知近似/骨架未接/驗證留待）集中登錄於 `port/README.md` 文末
  「明示留待清單」——非未竟承諾。
- **全書 §-級 TODO 歸零（0 項，2026-12-18）**：physics 01-09、rendering 01-07、assets 01-04 全部
  `- [x]`；細讀證據補在各檔尾章（§5-§10「細讀補完（原待辦）」，全 assert-gated 寫入）。
  本段收尾補完重點：rendering/03 十六事件語義 + EffectSet 2,923 templet 普查、
  rendering/04 TET 雙格式 + eventID base 表、rendering/05 **PC_*.dds = data049.kom**、
  rendering/06 XRenderer 19 technique（0 PS）+ FOG_WORLD、assets/04 KAC compressed
  讀寫端 + Load_LuaData=sidecar .xET + FVF 0x112 全抽樣 + KSM/D3DX 分布普查。
- ~~下一階段：**doc10 —— X2NPCAI / X2SimplePathFinder / X2Camera 精讀**（三份合併）~~ **已完成**（2026-09-23，`physics/10-ai-path-camera.md`，行號全 grep 複核）。
- ~~長期項：資料表管線（xls → lua）與 ScriptData/*.xls~~ **已完成**（2026-09-23，
  `assets/05-data-table-pipeline.md`）。
- ~~長期項：KOM 續下~~ **全數完成**（2026-09-23）：173/173 下載（2.2GB，size 全驗）、
  manifest 全掃 97,893 檔（`assets/03-kom-census.tsv`）、`InitNewFolderPaths.lua`
  主對照表 97/97 交叉驗證吻合；見 assets/03 §1d–1f/§4。
- **WebGPU 移植骨架起建**（2026-09-23，`port/`，fa77bdd）：Vite+TS，
  loop/camera/linemap/pathfinder 四純邏輯模組（docs §6 對應）+ 7 單測全綠，
  路線圖見 `port/README.md`。
- **窮盡解壓 + 100% 反編譯里程碑**（2026-09-23）：97,893/97,893 檔
  adler32+size 雙驗 0 失敗（4.94GB，24s）；KL→Lua **4,498/4,498 = 100%**
  （含 3 檔 `--no-unwarp` 降級、20 檔大寫 `.LUA` 補跑）。
