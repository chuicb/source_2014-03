# 資產管線 03 — 客戶端資料庫存（已下載部分）

> 資料來源：https://github.com/forfun5134/Els_HK_2014-03-13（HK 2014-03-13，`data/` 下 173 個 .kom）。
> 樹狀清單：session 內 `/tmp/els/client_tree.json`（GitHub git/trees API 回應，取 `tree` 陣列）。
> **注意：`/tmp` 為 session 儲存，重跑請依 `docs/assets/01/02` 的工具重新下載解壓。**
> **173 / 173 個 KOM 全部下載完成**（2.2 GB，manifest 全掃 97,893 檔；
> 全量普查見 [`03-kom-census.tsv`](03-kom-census.tsv)）。
> **窮盡解壓完成：97,893 / 97,893 檔全過 adler32 checksum + 解壓尺寸雙驗，0 失敗**
> （未壓縮 4.94 GB；Pool(4) 實測 24 秒）。lua 反編譯合計
> **4,498 檔（13 個含 lua 的 KOM，100%）**。§1d 主對照表 97 包已逐一與實掃交叉驗證（97/97 吻合）。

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

### 1d. KOM→目錄主對照表與載入機制（★ 本輪新定位）

**主對照表**：`X2KomFileViewer/InitNewFolderPaths.lua`（104 行）—— `CX2KomFileManager:InitNewFolderPaths`
的 `m_strNewFolderPaths` 逐對列出 data001–data097 對應的資料夾（原樣引用）：

```lua
"Event", "data001",
"Model\\Effect", "data002",          "Model\\Etc", "data003",
"Model\\Item", "data004",
"Model\\Unit\\NPC\\01_Ruben", "data005",      "Model\\Unit\\NPC\\02_Elder", "data006",
"Model\\Unit\\NPC\\03_Besma", "data007",      "Model\\Unit\\NPC\\03a_Peita", "data008",
"Model\\Unit\\NPC\\04_Altera", "data009",     "Model\\Unit\\NPC\\04_Altera_01", "data010",
"Model\\Unit\\NPC\\Eve", "data011",            "Model\\Unit\\NPC\\Event", "data012",
"Model\\Unit\\NPC\\VillageNpc", "data013",     "Model\\Unit\\UI_NPC", "data014",
"Model\\Unit\\pc\\Aisha", "data015",           "Model\\Unit\\pc\\Common", "data016",
"Model\\Unit\\pc\\ElSword", "data017",         "Model\\Unit\\pc\\Eve", "data018",
"Model\\Unit\\pc\\Rena", "data019",            "Model\\Unit\\pc\\Raven", "data020",
"Model\\Unit\\pc\\SD", "data021",              "Model\\Unit\\pc\\TitleSymbol", "data022",
"Model\\World\\00_Etc", "data023",              "Model\\World\\01_Ruben", "data024",
"Model\\World\\01_Ruben_01", "data025",         "Model\\World\\02_Elder", "data026",
"Model\\World\\02_Elder_01", "data027",         "Model\\World\\03_Besma", "data028",
"Model\\World\\03_Besma_01", "data029",         "Model\\World\\03a_Peita", "data030",
"Model\\World\\04_Altera", "data031",           "Model\\World\\04_Altera_01", "data032",
"Motion", "data033",
"Script\\Dialog", "data034",          "Script\\Dungeon", "data035",
"Script\\Major", "data036",           "Script\\Npc", "data037",
"Script\\SQUARE_UNIT", "data038",     "Script\\UI_NPC", "data039",
"Script\\World", "data040",
"System\\Fx", "data041",              "System\\Texture", "data042",
"Texture\\Effect\\BossEff", "data043",  "Texture\\Effect\\CutIn", "data044",
"Texture\\Effect\\Etc", "data045",       "Texture\\Effect\\Layer_Image", "data046",
"Texture\\Effect\\MiniMap", "data047",   "Texture\\Effect\\Particle", "data048",
"Texture\\Effect\\PicChar", "data049",   "Texture\\Effect\\Present", "data050",
"Texture\\NewUI\\BackgroundImage", "data051",
"Texture\\NewUI\\DLG_Class_Change", "data052",
"Texture\\NewUI\\DLG_Common_New_Texture", "data053",
"Texture\\NewUI\\DLG_Common_New_Texture_01", "data054",
"Texture\\NewUI\\DLG_Common_Texture", "data055",
"Texture\\NewUI\\DLG_UI_Button", "data056",
"Texture\\NewUI\\DLG_UI_Common_Texture", "data057",
"Texture\\NewUI\\DungeonLoadingScreen\\01_Ruben".."04_Altera", "data058".."data062",
"Texture\\NewUI\\ETC", "data063",    "Texture\\NewUI\\GuideBook", "data064",
"Texture\\NewUI\\LocalMap_Dungeon_PVP", "data065",
"Texture\\NewUI\\WorldMap", "data066",  "Texture\\ShopImage", "data067",
"Texture\\UI", "data068",
"sound\\Character", "data069",         "sound\\Common01", "data070",
"sound\\Dungeon\\{Altera_01,Altera_02,Besma_01,Besma_02,Elder_01,Peita_01,Ruben_01}", "data071".."data077",
"sound\\Etc01", "data078",
"sound\\Tutorial\\{Aisha,Elsword,Etc,Eve,Lena,Raven}", "data079".."data084",
"sound\\UIsound01", "data085",
"sound\\Village\\{Altera_01,Besma_01,Common_01,DungeonGate_01,Elder_01,Ruben_01}", "data086".."data091",
"sound\\Voice\\{Aisha,Elsword,Eve,Lena,NPC,Raven}", "data092".."data097"
```
（`data058–062/071–077/079–084/086–091/092–097` 為同型規律展開，原檔逐行列出。）

**載入機制**（`X2Lib/X2Main.cpp:777-801`）：
- `const int KOM_FILE_COUNT = 150;` 迴圈以 `data00%d/data0%d/data%d.kom` 三段格式化
  依序 push 進 `m_KOMList`（data001→data150，**與遠端 150 個 data\*.kom 完全吻合**）。
- `#ifdef ONLY_INT_KOM`：額外先 push `dataINT.kom`（:779-783，國際版單包開關；
  與遠端 `datai001–023` 分包命名不同——**datai 分包的載入點不在 repo**，
  推測由更新器/外部 mapping 驅動）。
- 實際讀檔走 `KGCMassFileManager::CMassFile::LoadMassFile`（KGCMassFileManager.cpp:1696+），
  `AddMappingList_LUA/AddMappingTime_LUA` 綁 lua（KTDXApp.cpp:2372-2374）。

### 1e. data098–150 內容地圖（`tools/kom_manifest.py` 實掃 53/53）

> manifest-only 掃描器 `tools/kom_manifest.py`（只讀檔頭 72+XML，不載 payload；
> 取代 §4 的 6MB head-probe 法）。

| KOM | 檔數 | 內容（掃描實測） |
|-----|-----|------------------|
| data098 | 98 ogg | Peita 野外環境音 |
| data099 | 24 | Imire 世界場景（.y/.dds） |
| data100 | 400 | Boss 動作（GLITER_ALCHEMYST/SANTA_DARKELF/SHINEE…） |
| data101 | 2,181 | Velder 野外場景 mesh |
| data102 | 221 ogg | Velder 環境音 + ALCHEMYST 聲 |
| data103 | 16 tga | Velder 載入圖 |
| data104 | 475 ogg | Boss 語音（Waldo_Trock/Hoakin/Victor…） |
| data105 | 84 ogg | Velder 秘密副本環境音 |
| data106 | 484 | 寵物動作（RAINCOAT_CAT **\_KR** 版） |
| data107 | 2,948 | Chung 現金裝 mesh |
| data108 | 32 ogg | Tuto_Chung 語音 |
| data109 | 181 ogg | Chung 語音 |
| data110 | 2,685 | Hamel 秘密副本場景 |
| data111 | 406 | NPC 動作（NUI_RAN/VICTOR/CORAL_SERPENT…） |
| data112–114 | 4/5/191 ogg | Velder/Hamel/Resiam 環境音 |
| data115 | 33 | Hamel 載入圖 |
| data116–125 | 15–317 | **技能特效包**（PHANTOM_BREATHING、PANDEMONIUM、perfectStorm、NUCLEAR、AIRELINNA、Sprriggan…；data119 含 1 lua） |
| data126 | 28 tga | HQ 載入圖（TRAININGROOM/RUBEN/活動） |
| data127 | 80 ogg | Hamel 野外環境音 |
| data128 | 92 | **PVP HERO 動作**（Q-PROTO/LIME/NOA/APPLE/AMELIA，單檔最大 7.2MB） |
| data129 | 115 ogg | 寵物語音（RAINCOAT_CAT/PANDA） |
| data130 | 7,986 dds | **HQ_Shop_Item 商店圖示包** |
| data131 | 1,874 | Ara 現金裝 mesh |
| data132 | 234 | Ara 技能特效（Thousands_Blossoms/SHADOW_KNOT…） |
| data133–134 | 28/170 ogg | Tuto_Ara/Ran + Ara 語音 |
| data135 | 1,451 | Sander 野外場景 |
| data136 | 486 | NPC 動作（Kelaino_Harpy/Karis_Jin…，補 data037） |
| data137–139 | 16/136 ogg + 14 tga | Sander 環境音 + 載入圖 |
| data140 | 34 | **騎乘寵物動作**（Hameling/Koucika/Nasod_Guardian） |
| data141 | 78 ogg | 騎乘寵物語音 |
| data142 | 203 | 技能特效（SWORD_OF_RELICS/ETERNAL_FIRE…） |
| data143 | 1,458 | Lire/El 現金裝 mesh |
| data144–146 | 20/124/28 ogg | Tuto_Elesis + Elesis 語音 + IRON_ELTRION Boss |
| data147 | 164 | ADD 效果（ADD_CYCLE 符號） |
| data148 | 1,162 | **Add 現金裝 mesh**（Mesh_Add_Cash_*） |
| data149–150 | 19/128 ogg | Tuto_Add + Add 語音 |

（其餘 data001–097 依 §1d 對照表定位；已下載的 14 包見 §1a–1c。）

### 1f. datai001–023 —— 國際/地區覆蓋包（全套 manifest 實掃）

23 個全部下載驗證（226 MB）並掃描。特徵：**同名覆寫 + 地區前綴**（`_INT/_JP/_TW/_CN`）：

| KOM | 檔數 | 內容 |
|-----|-----|------|
| datai001–002 | 38/43 | 混合 UI 貼圖/mesh（Pet、HEAVENS_FIST、DungeonGate…） |
| datai003 | 240 | 寵物動作（RAINCOAT_CAT/SONOGONG，50MB 大檔） |
| datai004–012 | 203–783 | **各地區角色現金裝 mesh**：`Mesh_{Arme,Ara,Chung,Common,EL,Elsword,Eve,Raven,Lire}_*_{JP,INT,TW,CN}_*`；含 `.max/.psd` 源檔 |
| datai013 | 221 | **稱號圖示**（TITLE_1000xx.tga + xet） |
| datai014 | 85 lua | DLG UI 覆寫（`DLG_Cash_Shop_Right_Front_TW`、`DLG_Map_House_Week3`…） |
| datai015 | 16 lua + 5 txt | **`_INT` 覆寫核心表**：`SetItemTrans.lua`(744KB)、`DamageEffect_INT`、`EffectSet_INT`、`UIMajorParticle_INT.txt`、`GameMajorParticle_INT.txt` |
| datai016 | 95 lua | 活動單位 lua（CSM_PVP_HERO_*_EVENT…） |
| datai017–018 | 4/44 ogg | 活動/萬聖節 + 寵物語音 |
| datai019 | 19 | **HK 標誌**（`HQ_HongkongIndexLogo.dds`）+ 召喚龍貼圖 |
| datai020–021 | 16/49 | DLG 按鈕/紋理 INT·TW 覆寫（`.tet` 25+8） |
| datai022 | 314 | **字型包**：`msjh.ttf`(21MB)/`msjhbd.ttf`/`gulim.ttc`/`DFT_P7.TTC` + HQ_LoadingOutLine_TW |
| datai023 | 4,105 dds | **HQ_Shop_Item 圖示 INT 版**（與 data130 同型） |

- 覆寫語義：與 data\* 同名檔（SetItemTrans.lua、EffectSet…）由後載者優先——
  **datai 載入順序/機制不在 repo**（X2Main 只迴圈 data001–150；`ONLY_INT_KOM` 用單包 `dataINT.kom`）。
- datai022 字型即 rendering/05 所述 GULIM/微軟正黑體的來源包。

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

## 4. 下載與驗證狀態（全數完成）

- **173 / 173 KOM 全部下載**（2.2 GB；逐檔 gh api + size 驗證，0 失敗）。
- **manifest 全掃**：97,893 個檔案條目 → `docs/assets/03-kom-census.tsv`
  （`kom	條數	副檔名:數量…`；重現：`python3 tools/kom_manifest.py <kom>`）。
- **§1d 主對照表交叉驗證：97/97 吻合** —— 依前綴規則（Script→.lua、
  sound→.ogg、Model/Motion→.x/.y、Texture/System→貼圖系）逐包比對，
  無一例外（data041 `System\Fx`→4×`.fx` 屬正確）。
- 抽樣：data005=281（Ruben NPC）、data017=3,694（Elsword PC mesh）、
  data033=129 全 `.x`、data036=167、data069=889 ogg、data097=140 ogg。
- **窮盡解壓已全數完成**（2026-09-23）：173 包 → 97,893 檔（4.94 GB），
  逐檔 `zlib.adler32 == manifest Checksum` + 解壓後 `len == Size` 雙驗，
  **0 checksum mismatch / 0 size mismatch / 0 解密失敗** ——
  XORCRC（algo2）+ zlib（algo0）管線在全量資料上完整性獲證。
  複現：`kom_extract.extract_all(kom, out, verify_checksum=True)`（Pool(4) 24s）。
- 遠端探測（不整包下載時）：`gh api … | head -c 6000000 > probe.bin` 抓前 6MB 讀 XML。
- 下載方式（raw 主機被沙箱封鎖，用 GitHub API）：
  ```sh
  gh api repos/forfun5134/Els_HK_2014-03-13/contents/data/<name>.kom \
    -H 'Accept: application/vnd.github.raw' > <name>.kom
  # 完整性：比對 remote size；parallel 易截斷，需逐一驗 size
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
| `.max` | 3ds Max 源檔（data124、datai005/007、data124） |
| `.psd` | Photoshop 源檔（datai010） |
| `.ttf/.ttc` | 字型（datai022：msjh/gulim/DFT_P7） |
