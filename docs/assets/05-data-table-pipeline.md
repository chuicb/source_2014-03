# 資產 05 — 資料表管線：ScriptData/*.xls → lua（client KOM / server ServerResource）

> README 長期項「資料表管線（xls → lua）與 ScriptData/*.xls」。
> 全部 xls 內容以 `xlrd`（BIFF）實讀、lua 以 `tools/kl_decompile.py` 反編譯後對照。

## 1. 管線總覽

```
策划源表 ScriptData/*.xls{,m,x} / *.mdb / *.accdb   （repo 內，34 檔）
   │
   ├─〔轉換工具 — 不在 repo，見 §4 證據〕
   │
   ├─→ client lua（UTF-8 → KL 0x81 編譯 → KOM data036…）
   │      載入：X2Data.cpp OpenScriptFile / LoadLuaTinker（見 §3 表）
   │
   ├─→ server lua（明碼 + UTF-8 BOM + `-- lua header` 行）
   │      位置：KncWX2Server/ServerResource/*.lua（根目錄 75 檔）+ 5 區域子目錄（各 ~77 檔）
   │      載入：GSSimLayer.cpp:782（StatTable.lua 等）/ XSLCharacterStatTable.cpp:76
   │
   └─→ localization：xls → SQL Server `ScriptData_Tw`（Localization/DBManager/DBManager.cs:91）
編碼後段：AnsiToUTF8/ExcelStringExporter（CP949→UTF-8 + header 注入，§5）
```

## 2. ScriptData/ 庫存（34 檔）

| 群 | 檔案 | 格式/備註 |
|---|---|---|
| 核心表 | ItemTemplet.xls (8.9MB) + .xlsm/.xlsx/.mdb/.accdb 四版本 | **xlsx 64 sheets**：Ver./ItemConfig/SpecialAbility/Item/SocketItem/SetItem/RandomBoxTable… |
| | ExpTable.xls + ExpTable.mdb | 3 sheets：Sheet1 / **Lua생성** / Sheet3 |
| | QuestTable.xls (4.5MB) + QuestTable2.xlsx | 4 sheets：메뉴/Quest/SubQuest/링크 데이터 테이블；xlsx 版 154 sheets |
| | StatTable.xls + StatTable.mdb | **26 sheets**：Lua생성 + 25 職業分頁（엘소드…엠프레스） |
| | NPCStat.xls + NpcStat.mdb | 6 sheets：NPC Enum 1,393 列（NPCName/NPCID） |
| | DropTable2.xls (7.5MB) / DropTable3.xlsm | 5 sheets；DropGroup 5,306 列（GroupID/GroupName/ItemID/ItemName/Ratio%） |
| | TitleTable.xls | 7 sheets |
| | StringFilter.xls | 2 sheets：NickName 267 列 / Word 1,391 列 |
| | CashItemInfo.xls | 3 sheets：상품정보 17×37 |
| | PVPResultTable.xls + .mdb | 每職業一分頁（ELSWORD_SWORDMAN…）+ LEVEL_DIFFERENCE |
| | ArcadeResult.xls / HenirResult.xlsm / AttribNpcTable.xls (10 sh) / NPC_Group.xlsx (7 sh) / NewSkillTreeTable.xlsm / StringTableGeneral.xlsm / ComboTree.xlsm | 其餘策划表 |
| 說明 | `StatTable_xls+t+d¦µ¦².txt`（CP949，檔名亂碼） | §4 的關鍵註解 |

## 3. xls ↔ lua 1:1 實證（xlrd 讀表 vs 反編譯 lua）

| xls | sheet 結構（xlrd 實讀） | 對應 lua | 載入點 |
|---|---|---|---|
| ExpTable.xls | Sheet1 81×3，hdr `레벨/필요EXP/총경험치` | `ExpTable.lua`：`g_pkExpTable:AddExpTable_LUA({TOTAL_EXP,LEVEL,NEED_EXP})` ×80（xls 81 列 = 表頭 + 80 等級） | X2Data.cpp:1591 → X2EXPTable.cpp:20 |
| StatTable.xls | 26 sheets；`엘소드` 81×6，hdr `LV/물리공격/마법공격/물리방어력/마법방어력/HP` | **ServerResource/StatTable.lua:69** `StatTable:SetUnitStat(1,1,{AtkPhysic=360,AtkMagic=296,DefPhysic=80,DefMagic=66,HP=11250})` — **與 xls 第 1 資料列逐值相同** | GSSimLayer.cpp:782-791 |
| QuestTable.xls | 4 sheets：메뉴/Quest(546×80)/SubQuest/링크 | `Quest.lua` 1,261×AddQuestTemplet_LUA、`SubQuest.lua` 2,040×AddSubQuestTemplet_LUA | X2Data.cpp:1842-1864 |
| StringFilter.xls | NickName/Word 267 列 | `StringFilter.lua`：`StringFilter:AddNickNameWordFilter/AddWordFilter 共 1,163 筆` | X2StringFilter.cpp:19 |
| PVPResultTable.xls | 每職業分頁，hdr `LV/팀매치 승리 VP…` | `PVPResultTable.lua`：`KPVPResultTable:SetTeamMatchWin_LUA(PVP_CHANNEL_CLASS.PCC_RECRUIT,50,250)…` | X2Data.cpp:1602 |
| DropTable2.xls | DropGroup 5,306 列 | `DropItemManager.lua` | X2StateLoading.cpp:984 |
| CashItemInfo.xls | 상품정보 17×37 | `CashShopItemList.lua` | X2ItemManager.cpp:1923/2486 |
| ItemTemplet.xlsx | 64 sheets（Item/SetItem/SocketItem…） | `Item.lua`/`SetItem.lua`/`ItemTrans.lua`（**lua 未在已下載 KOM**，107 個 KOM 未下） | X2Data.cpp:1644/1690-1701 |
| —（client 統計） | — | `CharacterStatTable.lua`（公式+裝備位表） | X2ItemStatCalculator.cpp:20；server 版 XSLCharacterStatTable.cpp:76 |

其餘 data036 表 lua（NewSkillTempletVer2/SkillData、ManufactureItem、ItemExchange…）同型：
**策划表 → 生成 lua → `X2Data.cpp` 系列 OpenScriptFile 逐檔掛載**（X2Data.cpp 共 40 處 lua 載入）。

## 4. 轉換工具不在 repo —— 三條證據

1. **`Lua생성`（Lua 生成）工作表**：ExpTable.xls 與 StatTable.xls 的首/次分頁即此名
   （ExpTable 版現為空表 0 列）——策划表內建生成分頁，但生成器本身未入庫。
2. **`ScriptData/StatTable_xls+t+d¦µ¦².txt`**（CP949 譯文）：
   > 「StatTable.xls 目前沒在用於腳本提取，僅為將來需要而保留。
   > 工具中的 statable 提取功能目前也未使用。
   > **目前程式組直接以複製貼上方式修改 stattable.lua。**」
   ——即 xls→lua 工具鏈部分退役、lua 有手改維護。
3. **BasicExcel 只做除錯匯出**：X2Lib 六處 `Print*__ToExcel()`（X2PetManager.cpp:1724、
   X2QuestManager.cpp:5193、X2SkillTree.cpp:1478、X2SocketItem.cpp:817、
   X2TitleManager.cpp:1886、X2UnitManager.cpp:917）全在 `#ifdef PRINT_INGAMEINFO_TO_EXCEL`
   下 `e.New()` 開新表——是把記憶體資料倒出成 xls，不是讀表。

## 5. AnsiToUTF8 / ExcelStringExporter（編碼後段）

- 位置：`AnsiToUTF8/ExcelStringExporter/`（C# WinForms；CLI：`-f <file>` 單檔、
  `-d *.ext <dir>` 批次，Program.cs:16-30）。
- 行為：偵測 BOM（`AnsiToUTF8.cs:75`），CP949/ANSI → UTF-8，並注入首行
  `-- lua header. UTF-8 인코딩 인식을 위해 이 줄은 지우지 마세요.`
  （「為 UTF-8 編碼識別，請勿刪除此行」，AnsiToUTF8.cs:87/122/167）。
- 實存證據：
  - `KncWX2Server/ServerResource/StatTable.lua:1` = BOM + 該 header 行（明碼韓文註解
    與 `SetUnitStat` 資料共存）；ServerResource 根目錄 75 lua 多數帶此行。
  - repo 伺服器設定 lua（KncWX2Server/*/config/*、KncTools/KEsdServerMornitoringTool/Config.lua）同型。
  - client 端 `data036/GameOption.txt`、`GameOptionPreset.txt` 亦帶 header。
- **client 與 server 走不同後段**：data036 全 132 檔 lua 均為 KL bytecode（`` 開頭，
  0 明碼）→ client lua 經 KL 0x81 編譯（见 assets/02）；明碼+header 是 server 管線。
  （對照：`-- lua header` 在 repo 明碼 lua 命中 KncWX2Server/KncTools 共 5+ 檔群。）

## 6. ServerResource 與 localization

- `KncWX2Server/ServerResource/`：根目錄 75 張表 lua（StatTable/DropTable/EnchantTable/
  ClassChange*/Henir*/PetData…）+ 區域子目錄 `CN/EU/JP/TW/US` 各一套本地化變體
  （如 PvpNpcData.lua / PvpNpcData_EN.lua）。
- server 載入：`GSSimLayer.cpp:782` `LoadingTimer(L"StatTable.lua")`，
  失敗進 `AddFailScriptFileName`（:791）。
- localization 管線：`Localization/DBManager/DBManager.cs:91` 連
  `ScriptData_Tw` SQL Server（xls 先入庫再由 C# DBManager 產出在地化檔）；
  ContentSelector 的 `ScriptTreeManager.cs:445` 以 `##ScriptData##` 標記區段。

## 7. 已知缺口

- `ManufactureItem.lua`（data036，client 載入點 X2Data.cpp:1613）ljd 反編譯三度
  timeout（300s/檔上限）——132 檔中唯一失敗，其餘 131 成功。
- `Item.lua` 等 ItemTemplet 生成物在未下載的 107 個 KOM 中（manifest 探測法 assets/03 §4）。
- xls→lua 生成器本體（工具）未入庫，僅餘 `Lua생성` 分頁與 txt 註解佐證。

## 8. WebGPU / TS 移植對應

| 現有 | 對應 |
|------|------|
| 策划 xls（多版本並存） | 不移植；直接以反編譯/抽取的 lua 為資料源（data036 等已 100% 反編譯） |
| client lua（KL bytecode） | 已有 decompile 產物；runtime 用標準 lua 載明碼即可 |
| server ServerResource 明碼 lua | 直接可用（UTF-8 + BOM + header 首行，header 可忽略） |
| OpenScriptFile 40 處掛載 | 對應 TS 的 table registry：同名 lua → 同一 parser（Add*_LUA 签名已知） |
| StatTable:SetUnitStat / ReserveMemory | 直譯為 typed array（classID×80 level 網格） |
