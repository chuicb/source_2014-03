# 資產管線 03 — 客戶端資料庫存（已下載部分）

> 資料來源：https://github.com/forfun5134/Els_HK_2014-03-13（HK 2014-03-13，`data/` 下 173 個 .kom）。
> 樹狀清單：session 內 `/tmp/els/client_tree.json`（GitHub git/trees API 回應，取 `tree` 陣列）。
> **注意：`/tmp` 為 session 儲存，重跑請依 `docs/assets/01/02` 的工具重新下載解壓。**
> 已下載 **66 / 173** 個 KOM（833 MB，解壓 10,794 檔）；lua 反編譯合計 **4,477 檔**。

## 1. 下載並解壓完成的 KOM（按用途分組）

### 1a. 腳本/資料核心
| KOM | 檔數 | 內容 | 關鍵檔案 |
|-----|-----|------|----------|
| data001 | 8 | lua:4, tet:2 | 基礎 lua + TET |
| **data034** | 938 | lua:938 | **UI 對話框** DLG_*.lua |
| **data035** | 259 | lua:259 | **Dungeon_*.lua** |
| **data036** | 167 | lua:132, txt:32 | **★ 核心資料/單位腳本**（見 §2） |
| **data037** | 1,777 | lua:1,772 | **★ NPC/怪物單位腳本**（見 §2b） |
| data038 | 2 | lua | SQUARE_Unit.lua（廣場單位） |
| data039 | 70 | lua | UI_NPC*.lua |
| **data040** | 1,123 | lua | **世界/關卡 + linemap**（見 §3） |
| datai014 | 85 | lua | 商城/活動 UI lua |
| **datai015** | 21 | lua:16, txt:5 | Config_*、DamageEffect_INT、EffectSet_INT、Particle_INT txt |
| datai016 | 95 | lua | 活動/事件單位 lua |

### 1b. 角色/NPC 戰鬥模型（★ 本輪新定位）
| KOM | 檔數 | 內容 |
|-----|------|------|
| **data033**（102MB） | 129（全 .x，178MB 解壓） | **★ 使用者角色動作模型包**：`Motion_Elsword_Common/Field/Emotion/Lobby.x`、職業版 `Motion_Elsword_{LK,RS,SK,TK,IS,MK}.x`、`Motion_Elsword_SwordMan.x`、`Motion_Arme*/Arme_*/Ara_*/Add_*/Chung_*/Eve_*/Rena_*/Raven_*`（Common/Field/Emotion/LD/LH/SD/YR/BM/DM…全職業）。對應 `CX2Data::LoadUserUnitMotion1/2`（X2Data.cpp:1301+）與各 unit lua `MOTION_FILE_NAME` |
| **data136**（47MB） | 486 | **NPC 動作包 A**：`Motion_Anu.x / Motion_Anu_Boss.x` + ANGER_SIRAPE/BOMBER_Red/BOMB_TROCK_BOSS…（87 個 data037 需求命中） |
| **data100**（37MB） | 400 | NPC 動作包 B：BARRICADE_DEMON、BLOODY_GLITER_*、Dummy01_Cameras01、Mast…（69 命中） |
| **data106**（57MB） | 484 | 活動/節慶怪物：Bboru_christmas、Crystal_of_Life、PANDA_STICK…（57 命中） |
| **data111**（56MB） | 406 | HAMEL 秘密副本怪 + `Motion_{ARME,ARA,ADD,CHUNG,EVE}_SUMMON_DUMMY.x` + APINK_ANGEL_*（91 命中） |
| **data128**（92MB） | 92 | PVP 英雄 NPC：`Motion_PVP_HERO_{AMELIA,APPLE,BALAK,EDAN,LIME,LOW…}.x`（41 命中） |
| data013 | 249 | 城鎮/野外 NPC：`Motion_NPC_*`（ALTERA_AIDA/WilliamBBoru、ECHO、ANGEL…，42 命中） |
| data007 | 279 | Besma/野外怪+機關：Armadillo、Cactus、Besma_*_Gate…（50 命中） |
| data008 | 183 | Boss 怪：DULLAHAN、Golem_Boss、GLITER_ARCHER_BOSS…（41 命中） |
| data009 | 229 | Altera/空中要塞：AirShip_Soldier_*、Altera_Mine、Parasite…（54 命中） |
| data010 | 37 | Nasod：Nasod_King、Nui_Raven_Clone、Raven_Boss…（7 命中） |
| **data140**（4.9MB） | 34 | **★ 騎乘+Hameling 全包**：`Motion_{Dark,Ice,Red}_Hameling.x`、`Motion_Riding_{Koucika,Ancient_Pporu,Nasod_Guardian,Nasod_Mobi,Nasod_Scooter650}.x`、`Motion_NaverAncient_Pporu.X` + 對應貼圖/xet |
| data119 | 317 | `Motion_Guardian_Eve.x` 等 |
| data125 | 141 | `Motion_Black_Flower_Trap.x` 等 |
| data005 / data006 | 190+ | 早期怪：Bee/Benders/Bat/BeeHouse、Henir 門（已解壓 manifest 掃描） |
| data011 | 16 | `Motion_EEP_FERDINAND.x`、`Motion_Wally9th_Eve.x` |
| data012（60MB） | 691 | 活動/防禦戰模型：God_*×58、PPORU、DEFENCE_*、DEVELOPER_*、Buff_NPC×6 |
| data021 | 35 | 角色 **SD（chibi）** mesh：`Mesh_{Elsword,Ara,Arme,CHUNG,…}_Base_SD.x` |

**NPC 動作覆蓋率**：以 data037 的 `MOTION_FILE_NAME` 去重 723 個需求 →
**714/723 已在已下載 KOM 內**；殘缺9個全是效果/dummy（`rena_a_evoke_dummy.x`、
`si_a_*_effect*.x`、`atomic_shield_barrier.x`、`cdc_as_rockon_dummy.x`、
`avp_hell_drop_body.x`、`em_stone_wall_effect.x`、`p_sbh_fire_blossoms_all.x`、
`aisha_a_distortion_dummy.x`）——屬技能特效零件，可後補。

### 1c. 部件/貼圖/音訊（manifest 掃描或已解壓）
| KOM | 內容 |
|-----|------|
| data002 | 1,171 檔：497 個 `.x` **部件網格**（MESH_* 頭/衣/武器）+ `Motion_Stone.x` |
| data015 / data016–020 | 服裝/現金裝部件網格：`Hyper_Mesh_*`、`MESH_*_CASH_*_Sorted.X`（每檔 ~1,000 x，共 ~5,600 個） |
| data003 / data004 / data099 | 機關/掉落物 `.y` 動畫 mesh、道具 |
| data041 | 4 個 `.fx` shader（GCSkin/RenderState/XPostEffect/XRenderer） |
| data043/044/045/046/047/048/049/050/053 | dds/tga/tet 貼圖（manifest 掃描） |
| data072/079/089 + data080/081/083/086/087/090/091/112/149 | ogg 音效/BGM |
| data122 / data124 | 效果 mesh（124 含 .max 源檔） |
| datai001/002/019/020 | UI 貼圖/mesh/TET |

## 2. data036.kom —— 核心資料包（167 檔）

- **單位狀態腳本**（lua 純資料表，見 `02-lua-kl-bytecode.md` §3）：
  `Elsword_SwordMan.lua`(16,054 行)、`RAVEN_FIGHTER.lua`、`ELESIS_KNIGHT.lua`、
  `Arme_VioletMage.lua`、`Lire_ElvenRanger.lua`、`Eve_Nasod.lua`、
  `Chung_Iron_Cannon.lua`、`Ara_Martial_Artist.lua`、`Add_NasodRuler.lua`
- **系統/設定**：`Config.lua / Config_S*.lua / Enum.lua / EnumString.lua / StringTable.lua /
  StringID_def.lua / MassFileMappingList*.lua / CheckSumFileList.lua / LocaleInfo.lua / GameOption.txt`
- **遊戲資料表**：`UnitTemplet.lua、SkillData.lua、NewSkillTempletVer2.lua(2.2MB 反編譯)、
  BuffTemplet.lua、ComboTree.lua、DamageEffect.lua(5MB→反編譯19萬行)、EffectSet.lua(2.2MB)、
  CharacterStatTable.lua、ExpTable.lua、Quest.lua、DropItemManager.lua、ShopItem.lua …`
- **粒子/模型清單 txt**：`GameMajorParticle*.txt(23個)、GameMajorXMeshPlayer.txt、
  GameMinorParticle/XMeshPlayer.txt、UIMajor*.txt`
- 反編譯：132/132 全部成功（巨型表單檔需 150–300s）。

### 2b. data037.kom —— NPC/怪物單位腳本包（1,777 檔）

- **1,772 個 lua**（反編譯 100% 成功，降級法見 `docs/assets/02`），5 個 .xet。
- 每檔 = 一個 NPC/怪物單位：`INIT_SYSTEM/DEVICE/MOTION/PHYSIC/COMPONENT/STATE/AI`
  + 30–40 個狀態資料表（`ANU_WAIT/WALK/JUMP_*/DAMAGE_*/ATTACK_*…`）。
- **1,634 檔含 lua function**（狀態回調 `LUA_*_FUNC` 按名呼叫）——
  與使用者單位（0 function、全 C++ 回調）架構不同，詳見 `docs/physics/04` §6。
- `INIT_AI`：TARGET / CHASE_MOVE / PATROL_MOVE / ESCAPE_MOVE 參數
  （`CX2GUNPCAI::LoadAIDataFromLUA` 讀取）。
- `INIT_MOTION.MOTION_FILE_NAME` → `Motion_*.x`（模型包地圖見 §1b）。
- 命名規律：普通怪 `<Name>.lua`、Boss `<Name>_BOSS.lua`、活動版 `CSM_<Name>.lua`、
  變體 `<Name>_FD/_SUMMON.lua`。

## 3. data040.kom —— 世界與 linemap（1,123 lua）

- `<關卡>_linemap.lua`：`g_pLineMap:AddLine_LUA({…})` + `SetLandHeight` +
  `SetTeamStartPos/AddStartPos` —— 平台動作的**碰撞線資料**（欄位清單見
  `KTDGLineMap.cpp:203 AddLine_LUA`，語義見 `docs/physics/03`）。
- `<關卡>.lua`：世界腳本（`SetLineMap_LUA`、`SetBGM_LUA`…，見 `X2World.cpp:880`）。
- 其他：`World_*.lua`、`World_WorldTool_Default_linemap.lua`、`MonsterTestWorld.lua`、
  `Square_LineMap.lua`。

## 4. 還沒下載的部分（TODO）

- 尚有 **107 個 KOM** 未下載（最大：data128 已下、餘 datai022=67MB、data052=64MB、
  data057=57MB、data111 已下、data014=44MB、data138=49MB、data107=44MB…；
  以貼圖包為主，全部約 1.2–2.4GB）。
- **未解壓**（manifest 已掃、檔在 /tmp/els/data）：data043/044/046/047/048/050/053（貼圖）、
  data072/079/089（ogg）。
- 探測法：KOM 的 XML manifest 在檔頭（offset 72），可用
  `gh api … | head -c 6000000 > probe.bin` 只抓前 6MB 即可列檔名（本輪用此法定位
  data033/136/140 等）。
- 下載方式（raw 主機被沙箱封鎖，用 GitHub API）：
  ```sh
  gh api repos/forfun5134/Els_HK_2014-03-13/contents/data/<name>.kom \
    -H 'Accept: application/vnd.github.raw' > <name>.kom
  # 完整性：比對 client_tree.json 的 size；parallel 下載易截斷，需逐一驗 size
  ```

## 5. 檔式速查

| 副檔名 | 意義 |
|--------|------|
| `.kom` | KOM V.0.3 封裝（見 01） |
| `.lua` | KL 0x81 bytecode（見 02） |
| `.xet` | 紋理切換/多層紋理/動畫紋理事件（`KTDXDeviceXET`；預處理工具 X2TETXETPreprocessingTool） |
| `.tet` | 貼圖 UV rect 表（與同名圖片配對載入，`KTDXDeviceTexture.cpp:45`；UI 用配 DLG_*.lua） |
| `.x` | DirectX .X mesh（KOG 擴展 skin/anim；`Motion_*.x` = 角色/NPC 模型+動畫合一） |
| `.y` | KOG 動畫 mesh 格式 |
| `.fx` | D3D9 shader（data041） |
| `.kim` | KOG 圖集/圖形格式（`item.kim` 在 data036） |
| `.dds/.tga/.bmp` | 貼圖 |
| `.ogg` | 音頻 |
| `.max` | 3ds Max 源檔（data124） |
