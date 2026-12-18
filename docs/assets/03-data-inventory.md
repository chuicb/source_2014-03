# 資產管線 03 — 客戶端資料庫存（已下載部分）

> 資料來源：https://github.com/forfun5134/Els_HK_2014-03-13（HK 2014-03-13，`data/` 下 173 個 .kom）。
> 樹狀清單：session 內 `/tmp/els/client_tree.json`（409 條目）。
> **注意：`/tmp` 為 session 儲存，重跑請依 `docs/assets/01/02` 的工具重新下載解壓。**
> 已下載 **48 / 173** 個 KOM；解壓後 lua 反編譯合計 **4,477 檔**。

## 1. 下載並解壓完成的 KOM

| KOM | 檔數 | 內容（ext 分佈） | 關鍵檔案 |
|-----|-----|------------------|----------|
| data001 | 8 | lua:4, tet:2, tga:2 | 基礎 lua + TET |
| data003 | 44 | tga:30, x:7, xet:5, y:2 | Square 機關/道具 mesh |
| data004 | 326 | y:168, tga:139 | 掉落物/道具 動畫 mesh(.y) |
| data011 | 16 | tga/x | 少量 mesh |
| data021 | 35 | tga:26, x:9 | 角色 **SD（chibi）** mesh：Mesh_Elsword_Base_SD.x 等 |
| data022 | 496 | tga:264, xet:231 | TITLE_*.tga + 大量 .xet |
| **data034** | 938 | lua:938 | **UI 對話框** DLG_*.lua |
| **data035** | 259 | lua:259 | **Dungeon_*.lua**（副本腳本） |
| **data036** | 167 | lua:132, txt:32 | **★ 核心資料/單位腳本**（見 §2） |
| **data037** | 1777 | lua:1772, xet:5 | **★ NPC/怪物單位腳本**（見 §2b） |
| data038 | 2 | lua:2 | SQUARE_Unit.lua、SQUARE_GM_Ariel.lua（廣場單位，含 INIT_PHYSIC） |
| data039 | 70 | lua:70 | UI_NPC*.lua |
| **data040** | 1123 | lua:1123 | **世界/關卡 + linemap**（見 §3） |
| data041 | 4 | fx:4 | GCSkin/RenderState/XPostEffect/XRenderer .fx shader |
| data042 | 11 | bmp:10 | 小圖 |
| data045 | 36 | dds/tga | 貼圖 |
| data049 | 89 | dds:89 | 貼圖 |
| data080/081/083/086/087/090/091/112/149 | 106 | ogg | 音效/BGM |
| data099 | 24 | y:12, dds:8, x:4 | 動畫 mesh |
| data122/124 | 67 | x, tga, y, max:3 | mesh（124 含 .max 源檔） |
| datai001/002/019 | 100 | dds/tga/x/y/xet | UI 貼圖/mesh |
| datai014 | 85 | lua:85 | 商城/活動 UI lua |
| **datai015** | 21 | lua:16, txt:5 | **Config_*.lua、DamageEffect_INT.lua、EffectSet_INT.lua、GameMajorParticle_INT.txt、GameMajorXMeshPlayer_INT.txt** |
| datai016 | 95 | lua:95 | 活動/事件單位 lua（含 INIT_PHYSIC 範例） |
| datai020 | 16 | tet:8 | DLG_*.TET（UI 紋理特效腳本，配對 DLG_*.lua） |

## 2. data036.kom —— 核心資料包（167 檔）

- **單位狀態腳本**（lua 純資料表，見 `02-lua-kl-bytecode.md` §3）：
  `Elsword_SwordMan.lua`(16,054 行)、`RAVEN_FIGHTER.lua`、`ELESIS_KNIGHT.lua`、
  `Arme_VioletMage.lua`、`Lire_ElvenRanger.lua`、`Eve_Nasod.lua`、
  `Chung_Iron_Cannon.lua`、`Ara_Martial_Artist.lua`、`Add_NasodRuler.lua`
- **系統/設定**：`Config.lua / Config_S*.lua / Enum.lua / EnumString.lua / StringTable.lua /
  StringID_def.lua / MassFileMappingList*.lua / CheckSumFileList.lua / LocaleInfo.lua / GameOption.txt`
- **遊戲資料表**：`UnitTemplet.lua、SkillData.lua、NewSkillTempletVer2.lua(1.7MB)、
  BuffTemplet.lua、ComboTree.lua、DamageEffect.lua(2.8MB→反編譯19萬行)、EffectSet.lua(2.2MB)、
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
- 命名規律：普通怪 `<Name>.lua`、Boss `<Name>_BOSS.lua`、活動版 `CSM_<Name>.lua`、
  變體 `<Name>_FD/_SUMMON.lua`。

## 3. data040.kom —— 世界與 linemap（1,123 lua）

- `<關卡>_linemap.lua`：`g_pLineMap:AddLine_LUA({…})` + `SetLandHeight` +
  `SetTeamStartPos/AddStartPos` —— 平台動作的**碰撞線資料**（欄位清單見
  `X2Lib/X2GameUnit.cpp` 對應之 `KTDGLineMap.cpp:203 AddLine_LUA`）。
- `<關卡>.lua`：世界腳本（`SetLineMap_LUA`、`SetBGM_LUA`…，見 `X2World.cpp:880`）。
- 其他：`World_*.lua`、`World_WorldTool_Default_linemap.lua`（備援）、`MonsterTestWorld.lua`、
  `Square_LineMap.lua`。

## 4. 還沒下載的部分（TODO）

- 尚有 **125 個 KOM** 未下載（最大的：data033=102MB、data128=92MB、datai022=67MB、
  data052=64MB、data012=60MB、data106=57MB、data057=57MB…全量約 1.5–2.8GB）。
- 已下載但僅掃過 manifest、尚未解壓的：data005/006（角色貼圖+少量 x）、
  data043/044/046/047/048/050/053（dds/tga/tet 貼圖）、data072/079/089（ogg）。
- 仍**未找到**的關鍵內容：
  - 角色**戰鬥模型** mesh（data005/006 只有貼圖+少量 x；SD 模型在 data021；
    候選：data012/015/017–020 等 50MB 級貼圖包內的 .x/.y）。
  - 使用者單位的「技能/連段驅動」腳本若不在 data036，可能在 datai* 或大包裡
    （ComboTree.lua 已在 data036，先驗證夠不夠）。
- 下載方式（raw 主機被沙箱封鎖，用 GitHub API）：
  ```sh
  gh api repos/forfun5134/Els_HK_2014-03-13/contents/data/<name>.kom \
    -H 'Accept: application/vnd.github.raw' > <name>.kom
  ```

## 5. 檔式速查

| 副檔名 | 意義 |
|--------|------|
| `.kom` | KOM V.0.3 封裝（見 01） |
| `.lua` | KL 0x81 bytecode（見 02） |
| `.xet` | Lua 定義的紋理切換/多層紋理/動畫紋理事件（+碰撞資料），預處理成二進位（`KTDXDeviceXET.h`、X2TETXETPreprocessingTool） |
| `.tet` | UI 紋理特效腳本，與 DLG_*.lua 配對（X2TETXETPreprocessingTool） |
| `.x` | DirectX .X mesh（部分為 KOG 自定 skin/anim 格式） |
| `.y` | KOG 動畫 mesh 格式 |
| `.fx` | D3D9 shader（data041） |
| `.kim` | KOG 圖集/圖形格式（`item.kim` 在 data036） |
| `.dds/.tga/.bmp` | 貼圖 |
| `.ogg` | 音頻 |
