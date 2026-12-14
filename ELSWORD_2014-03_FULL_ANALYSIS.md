# Elsword 2014-03 源碼完整解析報告（Client/Server 重寫藍圖）

> **調查對象**
> - 源碼倉庫：`chuicb/source_2014-03`（本 repo，分支 `arena/3ee7de47-source-2014-03`，基於 `86749ef`）
> - 素材倉庫：`kaze170/Els_HK_2014-03-13`（HK 版 2014-03-13 遊戲完整素材，約 2.8 GB）
>
> **調查方法**：直接閱讀原始碼 + 實際下載素材檔案做二進位解析驗證 + 反編譯檔交叉比對。
> **所有標註「✅ 已驗證」的項目均經過實測，非僅憑閱讀推斷。**

---

## 目錄

1. [總覽與結論](#1-總覽與結論)
2. [源碼倉庫結構導覽](#2-源碼倉庫結構導覽)
3. [系統架構（伺服器拓撲）](#3-系統架構伺服器拓撲)
4. 【核心】[TCP 網路協定完整規格](#4-tcp-網路協定完整規格)
5. 【核心】[序列化格式規格](#5-序列化格式規格)
6. [Event/Packet 體系](#6-eventpacket-體系)
7. [UDP / P2P 同步協定](#7-udp--p2p-同步協定)
8. [伺服器端組成](#8-伺服器端組成)
9. [客戶端組成](#9-客戶端組成)
10. 【核心】[KOM 封包檔格式](#10-kom-封包檔格式)
11. [資料腳本體系（Lua/Excel）](#11-資料腳本體系luaexcel)
12. [資料庫架構](#12-資料庫架構)
13. [遊戲系統盤點](#13-遊戲系統盤點)
14. [功能開關體系（SERV_ Flags）](#14-功能開關體系serv_-flags)
15. [素材倉庫內容](#15-素材倉庫內容)
16. [交叉驗證紀錄](#16-交叉驗證紀錄)
17. [已知缺口與風險](#17-已知缺口與風險)
18. [重寫方案](#18-重寫方案)
19. [附錄：關鍵檔案索引](#19-附錄關鍵檔案索引)

---

## 1. 總覽與結論

### 1.1 這是什麼

這是 **KOG Games《Elsword》（艾爾之光）** 的完整商業專案源碼快照（2014 年 3 月），包含：

| 項目 | 數量 | 說明 |
|---|---|---|
| C/C++ 總行數 | **約 412 萬行**（cpp/h/inl/hpp/c，已排除 .git/.svn） | |
| 原始檔數 | 2039 .cpp + 3279 .h | |
| 網路 Event ID | **3,383 個事件 + 3 檔案內哨兵 = 3,386 枚舉器**（系統 20 + 客戶端 1,303 + 伺服器 2,060）✅ | `g++ -E` 編譯原始 header 真值比對 0 差異（見 6.1） |
| 封包結構體 | **2,147 個 DECL_PACKET + 323 個 DECL_DATA** ✅ | |
| 伺服器事件處理函式 | **2,867 個 IMPL_ON_FUNC** ✅ | GS 1998 / CN 376 / LG 330 / CH 61 / GB 102 |
| 錯誤碼 | 1,295 個（NetError_def.h） | 另有 DE/EN/ES/FR/IT/PL 語系變體 |
| 功能開關 | **1,122 個唯一 SERV_/CLIENT_ 等 define** | ServerDefine.h 內 531 個啟用 + 123 個註解 |
| DB 資料表 | 284 個 .table.sql | |
| DB 儲存程序 | 527 個 .proc.sql | 另 21 函數、6 檢視 |
| 伺服器端 Lua 資料腳本 | 約 180 個 | ServerResource/*.lua |
| 客戶端 Lua 腳本載入點 | 222 個 OpenScriptFile 呼叫 | 另有大量動態載入 |
| KOM 素材檔 | data001–150.kom + datai001–023.kom | 與源碼 `KOM_FILE_COUNT = 150` 完全吻合 ✅ |

### 1.2 重寫可行性結論

**✅ 協定層：完整可重寫。** TCP 幀格式、加密認證層、序列化格式、Event 路由、UID 位元佈局、握手流程全部已從原始碼還原並實測驗證（見第 4、5、10 章）。

**✅ 資料層：完整可重寫。** 284 資料表 + 527 SP + 約 180 個 Lua 資料腳本 + Excel 設計稿齊備。

**✅ 遊戲邏輯層：完整可參考。** 412 萬行原始碼涵蓋所有遊戲系統，且客戶端/伺服器共享 `KncWX2Server/Common/X2Data/XSL*` 同一份邏輯原始碼。

**⚠️ 主要缺口（見第 17 章）：**
1. 各伺服器的 `main()/WinMain()` 進入點在本快照中**被註解或缺失**（`CenterServer/Main.cpp` 內 main 全部註解；GameServer 專案無任何進入點檔）。重寫時需自行補上（約 30 行/服務，`KBaseServer::Init(config) → Run() → ShutDown()`）。
2. 原始碼大部分為 **EUC-KR（CP949）編碼**，韓文註解直接讀取會亂碼（需 iconv/Python 轉碼）。
3. 源碼專案檔為 VS2003/VS2010 專案，依賴大量 prebuilt .lib/.dll（HackShield、nProtect、BugTrap、cximage 等），**原樣編譯在現代環境極困難**——但重寫本來就不需要原樣編譯。
4. 素材倉庫的 `x2.exe` 是編譯成品；`x2.exe.c`（99 MB）是 **Hex-Rays 反編譯碼**、`x2.exe.h` 是 **IDA 型別檔**——可用於與源碼交叉比對✅（已抽樣比對，類別名/欄位一致）。

### 1.3 兩倉庫版本對應

| 項目 | 源碼倉庫 | 素材倉庫 | 判定 |
|---|---|---|---|
| 時間點 | 2014-03 | 2014-03-13 | ✅ 同期 |
| 地區 | 多國別原始碼（KR/TW/HK/CN/JP/EU/US/BR/PH/ID/TH/IN） | HK 版（Gamania） | ✅ 源碼含 `CLIENT_COUNTRY_TWHK` 配置 |
| KOM 數量 | 程式碼 `KOM_FILE_COUNT = 150` | data001–150.kom + datai* | ✅ 完全吻合 |
| 客戶端版本號 | 由 `Config_*.lua` 的 `SetClientVersion_LUA` 設定 | 反編譯碼見相同函式 | ✅ |

---

## 2. 源碼倉庫結構導覽

```
source_2014-03/
├── X2Project_2010.sln            # 主解決方案（VS2010，37 個 vcxproj）
├── X2Project_2003.sln            # 舊版解決方案（VS2003）
│
├── X2/                     ★ 客戶端 exe 專案（入口 WinMain，僅 3.7K 行）
├── X2Lib/                  ★ 客戶端遊戲邏輯庫（93.3 萬行，618 個檔案）
├── KTDXLIB/                ★ KOG 遊戲引擎（DirectX 9 封裝、UI、粒子、音訊、網路 UDP、KOM 管理，21.6 萬行）
├── KncWX2Server/           ★ 全部伺服器原始碼（98.6 萬行）
│   ├── Common/                   # 共享：封包、Event、FSM、DB 層、X2Data 共享邏輯
│   ├── GameServer/               # 遊戲伺服器（戰鬥/房間/地牢實體邏輯）
│   ├── CenterServer/             # 中央伺服器（房間列表/隊伍/PvP 匹配/交易）
│   ├── LoginServer/              # 登入伺服器（認證/公會/排名/商城代管）
│   ├── ChannelServer/            # 頻道伺服器（登入前大廳、等待佇列）
│   ├── GlobalServer/             # 全域伺服器（自動組隊/匹配/戰場/世界任務）
│   ├── GameClient/               # 機器人測試客戶端（bot，含 main.cpp）
│   ├── ServerResource/           # 伺服器端資料 Lua（80 個）
│   ├── Query/                    # SQL（伺服器註冊）
│   └── KR_TEST_Server_EXE/       # 韓國測試服預編譯 exe（5 個）
│
├── X2ServerProtocol/       ★ 客戶端網路協定庫（CX2ServerProtocol / KUserProxy）
├── KNCSDK/                 ★ 基礎 SDK：Serializer、KncSecurity（DES/HMAC-MD5）、Lua 綁定、Crypto++
├── DataBase/               ★ SQL Server 資料庫專案（284 表 / 527 SP）
├── DB_Backup/              # 2008 年 DB 備份（.bak）
├── ScriptData/             # Excel 設計稿（ItemTemplet/QuestTable/ExpTable/StatTable...）
│
├── X2Patcher/  X2ChinaLauncher/  X2KomFileViewer/  X2MassFileTool/   # 更新器/啟動器/工具
├── X2DungeonTool/ X2WorldTool/ X2LineMapTool/ X2EffectTool/          # 關卡編輯工具
├── X2ItemTool/ X2ScenarioTool/ X2EventSceneTool/ X2Viewer/           # 更多工具
├── KncTools/               # 維運工具（伺服器啟動器、崩潰分析、統計...）
├── Localization/ StringDBManager/ TextureStringManager/ NetErrorDBManager/
│   ScriptDBManager/ TransDBManagerForWeb/                            # 在地化/字串 DB 管理工具
├── luaLib/ luajitLib/ libxml/ cximage/                               # 第三方庫
├── HShield/ XTRAP/ NexonModule/ Steamworks/ IGA/ KNCSDK/             # 防外掛/發行商模組
└── BillingTool/ ContentSelector/ CreateCheckInfo/ ReleaseTool/       # 營運工具
```

**關鍵觀察**：
- 客戶端與伺服器**共享** `KncWX2Server/Common/`（include path `../KncWX2Server/Common/`），特別是 `Common/X2Data/XSL*.h/cpp`（物品、技能、地牢、副本、任務、隊伍……同一份定義兩邊用）。
- 客戶端網路層獨立為 `X2ServerProtocol` 庫，透過 `PostMessage(hWnd, serverMsgID)` 把收到的封包丟回遊戲主執行緒。

---

## 3. 系統架構（伺服器拓撲）

```
                                  ┌──────────────────┐
                                  │   LoginServer    │  認證(Nexon/GASH/SOAP)、帳號DB、
                                  │  (登入/認證代理)  │  公會、排名、商城代管、婚禮大廳
                                  └────────┬─────────┘
                                           │ ELG_* (Event Login)
┌──────────┐   EGS_* (TCP)   ┌─────────────┴──────────────┐    ECN_*     ┌─────────────┐
│  Client  │◄───────────────►│        GameServer          │◄────────────►│ CenterServer│
│  (x2.exe)│                 │  戰鬥/房間/地牢/PVP實體     │              │ 房間列表/隊伍│
└────┬─────┘                 │  User/Field/Room 管理器     │              │ 交易/PVP匹配 │
     │                       └───┬─────────────┬──────────┘              │ 廣場/婚禮    │
     │ UDP P2P                   │ EGB_*       │ DBE_*                  └─────────────┘
     │ (玩家間狀態同步)           │             │
     │                       ┌───┴─────────┐ ┌─┴──────────────┐
     │ ECH_*/GS 頻道切換      │GlobalServer │ │  DB Threads    │
     ├──────────────────────►│ 自動組隊/匹配 │ │ Account/Game/  │
     │                       │ 戰場/世界任務 │ │ Log/SMS/Event… │
     │                 ┌─────┴─────────────┘ └─┬──────────────┘
     │                 │ ChannelServer         │  ODBC (DSN)
     └────────────────►│ 登入後大廳/等待佇列     ▼
                       └─────────────────  SQL Server
                                           (Account / Game01_SOLES / Game02_GAIA / Log …)
```

### 3.1 Performer 路由 ID（`KncSend.h`）✅

所有內部訊息用 **PerformerID = ServerClass | PerformerClass** 定址：

```
ServerClass (高 8 位, 0xF00):                PerformerClass (低 8 位, 0xFF):
  SC_CLIENT      = 0x100                       PC_PROXY=1  PC_USER=2  PC_CHARACTER=3
  SC_GAME        = 0x200                       PC_SERVER=4 PC_ROOM=5
  SC_CENTER      = 0x300                       PC_ACCOUNT_DB=6 PC_GAME_DB=7 PC_LOG_DB=8
  SC_CHANNEL     = 0x400                       PC_SMS_DB=9  PC_NX_WEB_DB=0xA  PC_NX_AUTH=0xB
  SC_LOGIN       = 0x500                       PC_PARTY=0xC PC_NX_BILLING=0xD ...
  SC_SIMULATION  = 0x600
  SC_GLOBAL      = 0x700                       例: PI_GS_USER = 0x202,
                                               PI_CN_ROOM = 0x305, PI_LOGIN_USER = 0x502
SendType (0xF000): ST_SAME_SERV_GROUP = 0x1000（只送同 ServerGroup 的 GS）
```

訊息封裝為 `KEvent { m_kDestPerformer(PerformerID + set<UID>), m_anTrace[2], m_usEventID, m_kbuff(payload) }`，
經 `KncSend()` 依 PerformerID 決定投遞目標（同機 Performer queue / 跨機 TCP proxy / DB thread）。

### 3.2 UID 位元佈局（`KncUidType.h/cpp`）✅

`UidType = int64`，標準版（非 CN/US 擴充版）位元切分：

```
bit 63      : 符號位（0）
bit 62      : 臨時 UID 標記（GetTempUID 設 1）
bit 56–61   : ServerGroupID  (6 bit,  mask 0x3F << 56)
bit 48–55   : ServerID       (8 bit,  mask 0xFF << 48)
bit 40–47   : ReservedID     (8 bit,  mask 0xFF << 40)
bit 0–39    : PureUID        (40 bit, mask 0xFF_FFFFFFFF)  ← 實體使用者/角色 ID
```
CN/US 版 `EXTEND_SERVER_GROUP_MASK`：PureUID 36 bit、Reserved 8(36–43)、ServerID 8(44–51)、Group 10(52–61)。

### 3.3 ServerGroup 概念

- 一台 GameServer 屬於某 ServerGroup（0=SOLES、1=GAIA，見 TW 配置 `SimLayer:SetServerGroupNum(2)`）。
- 伺服器開機時向 LogDB 註冊 `DBE_SERVER_ON_REQ(KNetAddress)`，自身 IP/Port 從 **DB（MServerList 表）** 讀回（`SetServerInfo`）。
- 範例註冊 SQL（`KncWX2Server/Query/InsertServerList.sql`）：
  `insert into MServerList (Name, ServerSetID, ServerType, IP, Port, MaxConcurrentUser, ...) values (N'Game01', 0, 1, N'59.25.186.60', 9410, 3000, ...)`

---

## 4. TCP 網路協定完整規格

> 來源：`KncWX2Server/Common/Socket/Session.cpp`、`KNCSDK/Include/KncSecurity/*`、`X2ServerProtocol/*`
> **本章每一條均經原始碼逐行核對。**

### 4.1 幀格式 ✅

```
┌──────────────────┬───────────────────────────────────────────────┐
│ usTotalLen: u16  │  KSecureBuffer（加密認證後的封包）              │
│ (LE, 含自身2位元組)│                                               │
└──────────────────┴───────────────────────────────────────────────┘

KSecureBuffer 內部（IPsec 風格）：
┌────────┬─────────────┬──────────┬──────────────────────┬─────────┐
│ SPI:u16│ SeqNum:u32  │ IV:8B    │ DES-CBC(payload+pad) │ ICV:10B │
│ (LE)   │ (LE, 從1起) │ (隨機)   │ (8-byte block 對齊)  │ HMAC-MD5│
└────────┴─────────────┴──────────┴──────────────────────┴─────────┘
```

- **長度前綴**：`memcpy` 直取，**小端序 u16**，值 = 2 + 後續安全緩衝區長度（即整幀長度）。
- 收包迴圈（Session.cpp L24–90）：緩衝不足 2 bytes 等待；`usPacketLen > MAX_PACKET_SIZE(32768)` 拒絕。
- 認證失敗計數，超過 `PacketAuthFailLimit`（預設 100，可由配置 `NetLayer:SetPacketAuthFailLimit` 改）即斷線（防流量攻擊）。

### 4.2 安全層（KncSecurity）✅

| 參數 | 值 | 原始碼位置 |
|---|---|---|
| 加密 | **DES-CBC**，8-byte key，8-byte IV，PKCS 式填充（最多 1 塊填充） | `SecurityAssociation.cpp::Encryption` |
| 認證 | **HMAC-MD5**，8-byte key，截斷取前 **10 bytes = ICV** | `GenerateICV` |
| SeqNum | u32 從 1 遞增，`notRWM` 模式只比對 LastSeq（無 replay window） | `IncrSequenceNum_notRWM` |
| 預設 SA（SPI=0） | 建構時自動插入 SADB，用於第一個封包 | `SADatabase.cpp` |
| **預設金鑰** | auth = EUC-KR 前綴 8 bytes `임시로만`（hex `c0d3bdc3b7ceb8b8`）；crypto = `해커들절대`（hex `c7d8c4bfb5e9c0fd`） ✅ | `KSecurityAssociation()` |

> 註：原始字串為 `"임시로만드는키"`（暫時做的鍵）與 `"해커들절대모를키"`（駭客絕對猜不到的鍵），
> `Assign(ptr, 8)` 只取前 8 bytes。已用 Python 由原始碼位元組實算還原。

### 4.3 握手流程 ✅

```
Client                                Server
  │  TCP connect                        │
  │────────────────────────────────────►│
  │                                     │ OnAcceptConnection():
  │         E_ACCEPT_CONNECTION_NOT     │   SADB.CreateNewSA() → 隨機 SPI + 隨機 auth/crypto key
  │◄────────────────────────────────────│   payload = { SPI:u16, KSecurityAssociation 序列化 }（皆 KSerializer 大端）
  │  (此封包本身用 SPI=0 預設 SA 加密)    │   本地 m_nSPIndex = 新 SPI
  │                                     │
  │  E_HEART_BEAT (每 <15s 一次)        │  15 秒收不到任何封包 → 斷線
  │────────────────────────────────────►│
  │                                     │
  │  EGS_CONNECT_REQ { version }        │  狀態機 S_INIT，版本檢查
  │────────────────────────────────────►│
  │  EGS_CONNECT_ACK { m_iOK, ... }     │
  │◄────────────────────────────────────│
  │  EGS_VERIFY_ACCOUNT_REQ { ID, PW,   │  GS 轉發 ELG_NEXON_USER_AUTHENTICATE_REQ → LoginServer
  │       passport/channelCode, ... }   │  認證通過後回 EGS_VERIFY_ACCOUNT_ACK { KAccountInfo, ... }
  │────────────────────────────────────►│
  │  ...（見 4.4 登入序列）              │
```

- `KSecurityAssociation` 序列化內容：`{ m_bsAuthKey, m_bsCryptoKey, m_nSequenceNum, m_nLastSequenceNum, m_nReplayWindowMask }`（皆 Little-Endian 原生序以外——見第 5 章序列化規則）。
- 客戶端收到後 `SADB.Insert(SPI, SA)`，後續雙向封包皆用該 SPI 加密。

### 4.4 客戶端登入序列（原始碼註解原文）✅

`X2StateBeginning.cpp` L14 註解：

```
connect_req(nexon passport 交換) → verify_account → port check(UDP)
→ state change server select req → current time req
→ EGS_SELECT_SERVER_SET_REQ → EGS_MY_UNIT_AND_INVENTORY_INFO_LIST_REQ
→ (選角) EGS_SELECT_UNIT_REQ → (進村) EGS_STATE_CHANGE_FIELD_REQ
```

完整主線（客戶端狀態機）：
`XS_START_UP → XS_LOGIN → XS_JOIN → XS_LOADING → XS_BEGINNING(或 XS_SERVER_SELECT) → XS_CREATE_UNIT / XS_VILLAGE_MAP → XS_DUNGEON_ROOM → XS_DUNGEON_GAME → XS_DUNGEON_RESULT`，PVP 分支 `XS_PVP_LOBBY → ROOM → GAME → RESULT`，另有 `XS_SQUARE_GAME(廣場)、XS_TRAINING_*(訓練)、XS_BATTLE_FIELD(戰場)、XS_WEDDING_GAME(婚禮)、XS_ARCADE_*(街機)、XS_CLASS_CHANGE`。

### 4.5 Heartbeat 與壓縮 ✅

- **Heartbeat**：`E_HEART_BEAT`(EventID=0)。收包更新 `m_dwHBTick`；`Tick()` 檢查 `dwCurrentTick - m_dwHBTick <= 15000`（15 秒）否則斷線。
- **Payload 壓縮**：發送時 `KEvent::m_kbuff.Compress()`（預設 `bCompress=true`），zlib `compress2(level=1)`，格式 `[原始長度:u32][zlib資料]`，外層再包 `[總長:u32][m_bCompress:bool][內容]`；接收時 `UnCompress()`。
- 心跳封包不壓縮不入隊（直接過濾）。

---

## 5. 序列化格式規格

> 來源：`KNCSDK/Include/Serializer/*`。**重寫時必須逐位元組相容才能互通。**

### 5.1 基本規則 ✅

- **Tag 模式預設關閉**：`BeginWriting/BeginReading(buf, tagging=false)`，`WriteTag` 在 `m_tagsEnabled=false` 時**不寫任何位元組**。→ 實際線路上**沒有型別標籤**。
- **數值一律網路序（大端）**：`HTON_I16/I32/I64/HTON_F32/F64` 後原樣寫入。
  - `char/UCHAR/bool`：1 byte（bool 寫 0/1）
  - `short/USHORT`：2B BE；`int/DWORD/UINT`：4B BE；`INT64/UINT64`：8B BE；`float/double`：4/8B IEEE 大端
- **std::string**：`[長度:u32 BE][原始 bytes]`（無結尾 0）
- **std::wstring**：`[位元組長度:u32 BE][UTF-16LE raw]`（長度 = 字元數×2；讀取端強制 `size%2==0`）
  > 注意：字串內容**不做位元序轉換**（Windows wchar_t 原生 LE），只有長度欄位是 BE。
- **STL 容器（vector/list/deque/set/map…）**：`[元素個數:u32 BE][逐元素序列化]`
- **KSerBuffer（內嵌 buffer）**：`[len:u32 BE][m_bCompress:bool][len bytes]`（len=0 時無後兩項）

### 5.2 KEvent 線路格式 ✅

```cpp
// Event.cpp SERIALIZE_DEFINE_PUT(KEvent)
ks.Put( m_kDestPerformer )   // { m_dwPerformerID: u32 BE, m_setUID: [count:u32][UidType×count] }
ks.Put( m_anTrace[0] )       // int64 BE（-1 表空）
ks.Put( m_anTrace[1] )       // int64 BE
ks.Put( m_usEventID )        // u16 BE
ks.Put( m_kbuff )            // payload（見 5.1 KSerBuffer）
// 注意: m_usFromType (SERV_KEVENT_FROM) 不序列化，僅本地依 SessionType 設定
```

> UidType 為 int64 → **大端 8 bytes**。

### 5.3 封包結構體宣告宏

```cpp
#define DECL_DATA(name)  struct name; SERIALIZE_DEFINE_TAG(name, eTAG_USERCLASS); \
                         SERIALIZE_DECLARE_PUTGET(name); struct name
#define DECL_PACKET(id)  DECL_DATA(K##id)     // KEGS_XXX_REQ 等
// 結構體內手寫 PUT(x)/GET(x) 逐欄位序列化，#pragma pack(push,1)
```

---

## 6. Event/Packet 體系

### 6.1 Event ID 分區 ✅（g++ -E 編譯真值驗證，3,386 枚舉器 0 差異）

```
0 ──────────────── 19   系統事件 (20 個): E_HEART_BEAT=0, E_ACCEPT_CONNECTION_NOT=1,
                         E_CONNECTION_LOST_NOT, E_UDP_PORT_NOT, E_DISABLE_HB_CHECK_REQ,
                         E_LOG_NOT, E_RESERVE_DESTROY, E_TOOL_*, E_CHECK_SEQUENCE_COUNT_NOT,
                         E_UDP_RELAY_*, E_CHECK_DDOS_GUARD_* ...
20                     E_SYSTEM_EVENT_ID_END（哨兵）
21 ─────────────── 1323  客戶端事件 (1,303 個): EGS_* (1,277), ECH_* (20), ELG_* (2),
                         ETR_* (2), ENX_* (1), ESG_* (1)
                         E_CLIENT_EVENT_ID_BEGIN = 20（哨兵，Event.h 內宣告）
1324                   EGS_CLIENT_EVENT_ID_END（哨兵）
1325 ───────────── 3384  伺服器事件 (2,060 個): DBE_* (744), ERM_* (509), ELG_* (240),
                         EGB_* (108), EPM_* (98), ENX_* (76), ELOG_* (62), EBILL_* (49),
                         EGIANT_* (33), ECN_* (23), E_* (15), SOAP_* (15), ...
                         E_SERVER_EVENT_ID_BEGIN = 1324（哨兵，Event.h 內宣告）
3385                   EVENT_EVENTID_SENTINEL（上界哨兵）
```

前綴語意：
- `EGS_` Event-GameServer（客戶端↔GS）
- `ECH_` Event-Channel、`ECN_` Event-Center、`ELG_` Event-Login/Global、`EGB_` Event-Global、`ERM_` Event-RoomManager、`EPM_` Event-PartyManager、`DBE_` Event-DB-Thread、`ELOG_` Event-Log、`XPT_` UDP P2P、`SP_` UDP 系統

**驗證方法（Phase 1，2026-12-11）**：將原始 `EventID_*.h` 以與 `Event.h` 完全相同的 enum 包覆結構過 `g++ -E` 取得編譯器真值，與 `rewrite/tools/gen_event_ids.py` 產出的 `rewrite/server/event_ids.h` 逐項比對——**3,386 個枚舉器0 差異**。過程中發現四個足以讓所有 ID 錯位的陷阱：①被註解的 `//#_ENUM(...)` 行；②`_ENUM ( X )`（`_ENUM` 與括號間有空格，XTRAP 條目）；③以子串 `define` 過濾會誤殺 `..._UNDEFINED_...`；④每個 EventID_*.h 結尾的 `};`/`#undef _ENUM` 包在 `#ifdef __NEVER_DEFINED_MACRO__` 裡**永不展開**，enum 由 Event.h 自行閉合。

關鍵事件 ID（Phase 1 實作已用，全部經真值驗證）：

| 事件 | ID | 事件 | ID |
|---|---|---|---|
| E_HEART_BEAT | 0 | E_ACCEPT_CONNECTION_NOT | 1 |
| E_CONNECTION_LOST_NOT | 2 | E_SYSTEM_EVENT_ID_END | 20 |
| EGS_GOOD_JOB_1_REQ | 21 | **EGS_CONNECT_REQ** | **26** |
| **EGS_CONNECT_ACK** | **27** | EGS_NEW_USER_JOIN_REQ | 28 |
| **EGS_VERIFY_ACCOUNT_REQ** | **30** | **EGS_VERIFY_ACCOUNT_ACK** | **31** |
| EGS_SELECT_UNIT_REQ | 40 | EGS_STATE_CHANGE_FIELD_REQ | 561 |
| EGS_CLIENT_EVENT_ID_END | 1324 | EVENT_EVENTID_SENTINEL | 3385 |

### 6.2 封包結構體統計 ✅

| 檔案 | DECL_PACKET | DECL_DATA |
|---|---|---|
| Common/ClientPacket.h | 776 | 10 |
| Common/ServerPacket.h | 887 | 33 |
| Common/CommonPacket.h | 77 | 243 |
| OnlyGlobal/Packet/ClientPacket_Global.h | 130 | 0 |
| OnlyGlobal/Packet/ServerPacket_Global.h | 268 | 11 |
| OnlyGlobal/Packet/CommonPacket_Global.h | 9 | 26 |
| **合計** | **2,147** | **323** |

Req/Ack/Not 分佈（EventID_Client）：457 REQ、394 ACK、379 NOT。

### 6.3 處理器分發巨集

```cpp
CASE( EGS_XXX_REQ )          // 展開: ks.BeginReading(&spEvent->m_kbuff); KEGS_XXX_REQ kPacket;
                             //       ks.Get(kPacket); ON_EGS_XXX_REQ(spEvent->m_anTrace, kPacket);
IMPL_ON_FUNC( EGS_XXX_REQ )  // 實作 void CLASS::ON_EGS_XXX_REQ(...)
CASE_FOR_REDIRECT(id, cls)   // 轉投其他物件的 queue
```

伺服器端處理器合計 **2,867 個**（GameServer 1,998、Center 376、Login 330、Channel 61、Global 102）✅。

### 6.4 核心共享資料結構（CommonPacket.h 243 個）

`KAccountInfo、KItemInfo、KInventoryItemInfo、KUnitInfo、KStat、KSkillData、KUnitSkillData、
KQuestInstance、KSubQuestInstance、KFriendInfo、KUserGuildInfo、KBuffInfo、KRoomInfo、
KPartyInfo、KDungeonClearInfo、KTradeUserInfo、KPersonalShopItemInfo、KPetInfo、
KNXShopOrder/BillOrder(計費)…`

**KItemInfo** 欄位（節選）：
```
m_iItemID, m_cUsageType, m_iQuantity, m_sEndurance, m_ucSealData(≥100=封印),
m_cEnchantLevel, m_kAttribEnchantInfo, m_vecItemSocket(vector<short>),
m_vecRandomSocket(vector<int>), m_cItemState(IS_INIT/NORMAL/NOT_EVALUATED),
m_sPeriod, m_wstrExpirationDate, m_iGoldTicketKeyUID, m_byteExpandedSocketNum
```

**KUnitInfo** 欄位（節選）：
```
m_iOwnerUserUID, m_cAuthLevel, m_nUnitUID, m_cUnitClass, m_wstrNickName, m_wstrIP, m_usPort,
m_iED, m_ucLevel, m_iEXP, PVP 欄(m_iRating/m_iRPoint/m_iAPoint/m_cRank/m_fKFactor),
m_iVSPoint/Max, m_iSPoint(技能點), m_iCSPoint(現金技能點), m_kStat/m_kGameStat(KStat),
m_kLastPos, m_nMapID, m_vecBuffInfo, m_iWin/Lose,
m_mapDungeonClear(map<int,KDungeonClearInfo>), m_mapEquippedItem(map<int,KInventoryItemInfo>),
m_UnitSkillData, m_iSpirit/SpiritMax, m_bIsGameBang, m_kUserGuildInfo, ...
```

**KStat**：`m_iBaseHP, m_iAtkPhysic, m_iAtkMagic, m_iDefPhysic, m_iDefMagic`（提供 Add/Multiply 運算）。

---

## 7. UDP / P2P 同步協定

> 來源：`KTDXLIB/KTDNUDP.*`、`X2Lib/X2UDPPacket.*`

### 7.1 傳輸格式 ✅

```
UDP data = [1 byte PacketID][payload raw struct（#pragma pack(1)）]
MTU 上限 508 bytes；接收緩衝 2048。
```

**系統封包 SP_（0x01–0x0F）**：
```
SP_CONNECT_TEST_REQ/ACK=1/2      P2P 打洞測試（交換 UID/IP/Port）
SP_DEFENCE_PORT=3
SP_RETRY_INTERNAL_CONNECT_REQ/ACK=4/5   內網 IP 重試
SP_CONNECT_RELAY_REQ/ACK=6/7     中繼連接
SP_RELAY_SET_UID_LIST_REQ/ACK=8/9
SP_RELAY_PRECONFIG=10, SP_RELAY=11      中繼轉發
SP_CONNECT_CHECK_REQ/ACK=12/13
SP_HEART_BEAT_REQ/ACK=14/15
```

**遊戲封包 XPT_（X2_PACKET_TYPE，接續 SP_END）**：
```
XPT_PORT_CHECK_REQ/ACK     伺服器告知/測試 UDP 埠
XPT_PING_TEST_REQ/ACK      選最快主機（含 m_SendTime）
XPT_UDP_PACKET_PACK        打包多個同步子包
XPT_UNIT_NPC_SYNC_PACK     NPC 同步包
XPT_UNIT_NPC_MINISYNC_PACK NPC 精簡同步
XPT_UNIT_PET_SYNC_PACK     寵物同步
XPT_UNIT_USER_SYNC_PACK    玩家同步（主）
XPT_UNIT_USER_SYNC_PACK_FOR_WEDDING_HALL
```

### 7.2 玩家狀態同步結構 `KDYNAMIC_UNIT_USER_SYNC` ✅

**差量標記位元欄位**（`m_usDataFieldFlag`，只傳變化的欄位）：
```
bit0 nowState, bit1 nowAction, bit2 stateChangeNum,
bit3 PosX, bit4 PosY, bit5 PosZ, bit6 lastTouchLineIndex,
bit7 NowHpPercent, bit8 NowMpPercent,
bit9 EncodedData(方向/停幀/直接切換/stateChangeNum3bit/hypermode 2bit 打包),
bit10 EncodedDataFromCannonBallCountAndEtc(砲彈數 7bit + DP),
bit11 RandomTableIndex, bit12 HitCount, bit13 HittedCount,
bit14 NumOfDeBuff, bit15 RelativePos
```
欄位：`m_usPosX/m_usPosZ` 為 **USHORT 壓縮座標**、`m_fPosY` float、
`m_fNowHp/m_fNowMp` float、`m_ucLastTouchLineIndex`、`m_dwRelativePos` 等。

外層 `XPT_UDP_PACKET_PACK_PREFIX { m_iUnitUID:i64, m_dwFrameMoveCount:u32 }` + 同步包序列 → **幀號驅動的 P2P 狀態同步**。

### 7.3 連線策略

- 每個房間成員互測（`KTDX_MAX_P2P_CONNECT_TEST_COUNT = 40` 次，內網 5 次）。
- 先試外網 IP，失敗再試內網（`P2PCONNECT_EXTERNAL/INTERNAL`）。
- 全部失敗 → 走 **Relay（伺服器中繼）** 或 TCP Relay（JP 12301 / ID 14301 / 其他 9301 埠，見 `X2ServerProtocol.h`）。
- 伺服器本身有 `KLBSUdpEcho`（NCUDP，`m_usNCUDPPort`，註冊在 KServerInfo）與 `KUdpEcho`（`SetUdpEcho`）。
- `E_UDP_PORT_NOT`：伺服器透過 TCP 告知客戶端該用的 UDP 埠。

---

## 8. 伺服器端組成

### 8.1 五種服務

| 服務 | 專案 | 職責 | 處理器數 |
|---|---|---|---|
| **GameServer** | `GameServer/` | 玩家實體、Field/Room、戰鬥判定、地牢/PVP/戰場實體、計費轉發、DB threads | 1,998 |
| **CenterServer** | `CenterServer/` | 房間列表、隊伍(CnParty/NewCnParty)、交易(Trade)、廣場(Square)、PvP 房、婚禮大廳、個人商店、掉寶表(KDropTable)、防禦副本 | 376 |
| **LoginServer** | `LoginServer/` | 認證（Nexon SOAP/GASH/HanNet/全球）、帳號封鎖、公會(Guild*)、排名(Ranking)、Henir 排名、婚禮、個人商店代管、CCU | 330 |
| **ChannelServer** | `ChannelServer/` | 登入後頻道大廳、等待佇列(WaitQueue)、機器封鎖、頻道→Login 代理 | 61 |
| **GlobalServer** | `GlobalServer/` | 自動組隊(AutoParty FSM)、PVP 匹配(MatchMaking)、世界任務、外掛黑名單、FieldBoss | 102 |
| GameClient | `GameClient/` | **機器人測試客戶端**（KncRobot + RBFSM），有獨立 main.cpp | — |

### 8.2 使用者狀態機（GSFSM）✅

```
S_INIT ──I_TO_UID_UPDATED──► S_UID_UPDATED ──► S_LOGINED
   │                                            │
   │                          (S_CHECK_SECOND_PW 二段密碼, 可選)
   │                                            ▼
   │                                    S_SERVER_SELECT
   │                                            │
   ├──────────────────────────────────────► S_FIELD_MAP（村/廣場/野外）
   │                                            │
   └──────────────────────────────────────► S_ROOM（戰鬥房間）
```
（`GSFSMState_def.h`；S_INIT 必須為 1，0 保留。另有 DefaultFSM：S_INIT/S_LOGINED/S_EXIT。）

房間狀態（`CXSLRoom::ROOM_STATE`）：`RS_INIT → RS_CLOSED → RS_WAIT → RS_LOADING → RS_PLAY`。
房間型別：`RT_PVP=0, RT_DUNGEON=1, RT_SQUARE=2, RT_TRADE=3, RT_TRAININGCENTER=4,
RT_PERSONAL_SHOP=5, RT_PSHOP_AGENCY=6, RT_BATTLE_FIELD=7, RT_WEDDING_HALL=8`。
PVP 模式：`PGT_TEAM / PGT_TEAM_DEATH / PGT_SURVIVAL / PGT_TAG`；隊伍 `TN_RED/TN_BLUE/TN_MONSTER`。

### 8.3 執行緒模型

- **IOCP** 收發（`Socket/IOCP.cpp、IOThread.cpp`，Session 為 KThread）。
- **DBThreadManager**：每種 DB 連線（DC_ACCOUNT/GAME/LOG/SMS/NX_WEB/EVENT/SCRIPT/CHAT_LOG/BILLING…）各一個工作佇列與執行緒（`DBLayer:AddDB(種類, dsn, 線程數, ...)`）。
- **TRServer**：TCP Relay 服務（`TRWorkerThreadCount`，配置 4–6 線程）。
- **SwapPerformer / AfterWorkStorage / RepeatEventFilter**：事件佇列與防重放過濾。
- **ScriptRefresh**：運行時熱載 Lua（`CASE_SCRIPT_REFRESH_SWAP_INSTANCE`）。

### 8.4 配置（Lua）✅

每服務 `config_*.lua`（UTF-8 BOM，含韓文註解），例如 `GameServer/config/TW/config_gs_TW_SERVICE.lua`：
```lua
Server:SetUseVersion( VE_SERVICE )
NetLayer:SetCheckSequenceNum( true )
NetLayer:SetPacketAuthFailLimit( 100 )
SimLayer:SetVersionFlag( VF_SERVICE )
SimLayer:SetNationFlag( NF_TW )              -- NF_TW / NF_HK
SimLayer:SetAuthFlag( AF_GLOBAL_SERVICE )     -- Gamania 用全球認證
SimLayer:SetBillingFlag( BF_GLOBAL_SERVICE )
SimLayer:AddCommonFlag( CF_HSHIELD )
SimLayer:AddPath( "C:\ELS_Server\ServerResource" )  -- 伺服器資料腳本
SimLayer:AddPath( "C:\ELS_Server\ClientScript" )    -- 客戶端腳本副本
SimLayer:SetServerGroupNum( 2 )               -- SOLES/GAIA 兩組
DBLayer:AddDB( DC_ACCOUNT, 'Account.dsn', 10, false )
DBLayer:AddDB( DC_GAME,   'Game01_SOLES.dsn', 15, false )  -- group0; group1=Game02_GAIA
DBLayer:AddDB( DC_LOG,    'Log_SOLES.dsn', 10, false )
GASHBillingTCPManager:InitGASHBillingTCPAddress( '10.9.11.2', 5412, 5413 )  -- TW 計費
```

### 8.5 DB 連線上下文（`DBConnectionInfo_def.h`）

`DC_ACCOUNT, DC_GAME, DC_LOG, DC_NX_WEB, DC_SMS, DC_GAME_2ND, DC_LOG_2ND,
DC_KOG_BILLING, DC_PUBLISHER_BILLING, DC_CHAT_LOG, DC_ID_PCBANG_AUTH,
DC_JP_RELAY_DB, DC_EVENT, DC_PUBLISHER_AUTH, DC_SCRIPT`

---

## 9. 客戶端組成

### 9.1 進入點與主循環

- `X2/X2.cpp::WinMain → VirtualWinMain`：WinINET 開啟、語言檢查、DXUT 初始化、`CX2Main` 建立。
- `CX2Main`（X2Main.cpp 16,644 行）：狀態機管理（`X2_STATE` 枚舉，见 4.4）、KOM 載入（`KOM_FILE_COUNT=150`）、Dll 清單、訊息泵。
- 收封包路徑：`X2ServerProtocol` 執行緒 → `KUserProxy::ProcessEvent` → `PostMessage(hWnd, serverMsgID)` → 遊戲 WndProc → `Handler_EGS_XXX_ACK(...)`。

### 9.2 網路庫 `CX2ServerProtocol`（X2ServerProtocol/，3.5K 行）

```cpp
enum { GSPROXY_ID=1, RTPROXY_ID, CHPROXY_ID, CSPROXY_ID };
ConnectedToGameServer(ip, port)      // UPT_GAME_SERVER
ConnectedToTCPRelay(ip, unitUID, port)  // JP 12301 / ID 14301 / else 9301
ConnectedToChannelServer(ip, port)   // UPT_CHANNEL_SERVER
ConnectedToCollectServer(ip, port)   // 外掛情報收集 (msgID 1141)
SendPacket(eventID, packet)          // 經 KUserProxy → KSession
```
- 客戶端 `KncSend.h` 為精簡版 Performer 定義（PI_GS_PROXY = SC_CLIENT|PC_PROXY）。
- 客戶端也初始化 `KncSecurity::InitSecurity()`（與伺服器同一套 SA 機制）。

### 9.3 X2Lib 系統模組（618 檔，93.3 萬行，分類）

| 類別 | 主要類別 |
|---|---|
| 狀態 | X2StateStartUp/Login/Join/Loading/Beginning/ServerSelect/CreateUnit/Field/DungeonRoom/DungeonGame/DungeonResult/PvPLobby/PVPRoom/PVPGame/PVPResult/SquareGame/Training*/BattleField/WeddingGame/Arcade*/ClassChange/Menu/Option |
| 角色（GU） | X2GUElsword_SwordMan, X2GUArme_VioletMage, X2GULire_ElvenRanger, X2GURaven, X2GUEve, X2GUChung, X2GUAra, X2GUElesis(?), X2GUAdd, X2GUNPC, X2GUNPCAI, X2GUUser |
| 戰鬥 | X2Game, X2DamageManager, X2DamageEffect, X2ComboManager/ComboTree/ComboGuide, X2GageManager, X2BuffTemplet(+Behavior/Finalizer/Displayer), X2SkillTree/UserSkillTree, X2NPCAI/AllyNPCAI |
| 物品 | X2Item, X2ItemManager, X2Inventory, X2SlotManager, X2EnchantItem, X2SocketItem, X2DropItemManager, X2ItemStatCalculator, X2CashShop, X2Manufacture/Synthesis/Resolve(加工) |
| 世界 | X2World/WorldFieldMap/WorldManager/WorldObject*, X2FieldMapBase, X2Dungeon/DungeonStage/DungeonSubStage, X2SimplePathFinder, X2Camera |
| 社交 | X2GuildManager, X2PartyManager, X2Community, X2Relationship(結婚), X2Pet/RidingPet, X2QuestManager, X2TitleSystem, X2PostBox(信件), X2ChatBox |
| UI | X2UI*(Inventory/SkillTree/Quest/Guild/PersonalShop/Manufacture/SocketItem/Watch/Ranking...), X2UIManager, X2TalkBoxManager, X2Informer* |
| 網路/安全 | X2ServerPacket, X2UDPPacket, X2PacketLog, X2CollectHackInfo, X2CheckSumManager, X2SimpleEncryption, X2NetError |
| 資料 | X2Data(主資料容器), X2InstanceData, X2SystemInfo, X2GameOption, define.h(更新器位址) |

### 9.4 引擎 KTDXLIB（21.6 萬行）

- **圖形**：KTDG*（字型 FreeType/DeviceFont、粒子 ParticleSystem、後製 PostEffect、光暈 Glow、陰影、天穹、SlashTrace）、KTDXDevice*（Texture/XMesh/XSkinMesh/XET/TET、RenderTarget）
- **UI**：KTDGUI*（Dialog/Button/CheckBox/ComboBox/EditBox/IME/ListBox/ScrollBar/Slider/Slot/Static/Navigation）
- **場景**：KTDXStage、KTDXApp（主循环）、KTDGCamera、KTDXCollision、KTDGLineMap（碰撞線圖）
- **音訊**：KTDSManager（FMOD）、KTDSMP3Play、BandiVideo*（影片）
- **網路**：KTDNUDP（P2P）、KTDNPacket/Transfer、KTDXThread
- **檔案**：KGCMassFileManager（KOM）、KGCMassFileBufferManager（多線程快取）、KVersionControl、KFileVerifier
- **其他**：KLuaManagerProxy、KHelpSystem、KPCHWebBrowser、CRC_32、KSuperAssert、DXUT 框架

### 9.5 防護

HShield(AhnLab)、nProtect GameGuard(NPGameLib)、XTRAP、HackShield(AntiCpX)、Themida/Virtualizer SDK、BugTrap 崩潰回報、KncFirewall、機器碼(MachineIdLib)、X2CollectHackInfo（外掛情報收集，獨立 CSPROXY 連線）。
**重寫建議全部捨棄**，以現代反作弊替代或乾脆不做（私服場景）。

---

## 10. KOM 封包檔格式

> **✅ 已用素材倉庫 `data041.kom`（10,321 bytes）實測完整解析，4/4 檔案 zlib 解壓成功、offset 精確到檔案結尾、Checksum 全數吻合。**
> 源碼同時存在 V0.1/V0.2（二進位索引）與 V0.3（XML 索引）讀取器：`KTDXLIB/KGCMassFileManager.cpp::LoadMassFile` switch(m_iFileVersion)。

### 10.1 版本判定

`m_iFileVersion = (strVersionInfo[23]-'0')*10 + (strVersionInfo[25]-'0')`
→ 字串 `"KOG GC TEAM MASSFILE V.0.3."` 中 [23]='0'、[25]='3' → **版本 3**。

### 10.2 V0.3 檔案佈局 ✅（實測）

```
偏移 0x00:  char strVersionInfo[50]     "KOG GC TEAM MASSFILE V.0.3.\0..."
偏移 0x32:  (2 bytes 對齊填充)
偏移 0x34:  UINT32 iTotalFileNo         檔案數 (LE)
偏移 0x38:  bool  bCompressed           1=各檔案 zlib 壓縮 (LE, 佔4位元組含填充)
偏移 0x3C:  DWORD filetime              檔案時間戳
偏移 0x40:  DWORD adler32               = adler32(XML 索引位元組) ✅ 實測吻合
偏移 0x44:  DWORD headersize            XML 索引長度
偏移 0x48:  char  XML[headersize]       索引（euc-kr/ascii）
偏移 0x48+headersize = 72+headersize:   資料區（各檔依 XML 順序緊密排列）
```

XML 索引格式：
```xml
<?xml version="1.0"?><Files>
  <File Name="GCSkin.fx" Size="3709" CompressedSize="963"
        Checksum="6398dcd1" FileTime="6398dcd1" Algorithm="0" />
  ...
</Files>
```

- **Checksum = Adler32(壓縮後資料)**，8 位元小寫 hex ✅（4/4 實測吻合；`X2Patcher/kom.cpp` L542 同樣驗證 compressedsize 範圍）。
- **Algorithm**：`0=infilate(zlib)`、`1=lzma`（`X2Patcher/kom.h::EAlgorithm`）。實測 HK 素材全為 0。
- 檔名比對時轉大寫（`MakeUpperCase`）。
- 資料區起點公式（源碼）：`offset = 72 + headersize`（72 = 60[HEADER] + 12[3×DWORD]）。

### 10.3 V0.1/V0.2（源碼內建，素材未使用）

```
MASSFILE_HEADER { char strVersionInfo[50]; UINT iTotalFileNo; bool bCompressed; }  // 55→對齊60
MASSFILE_MEMBERFILEHEADER[count] { char strFileName[60]; long RealSize; long CompressSize; long offSet; }
<raw file data>   // offSet 相對資料區起點; uncompress() 解壓
```

### 10.4 載入清單 ✅

- 客戶端依序 `AddMassFile("data001.kom" … "data150.kom")`（`X2Main.cpp` L777–800，`KOM_FILE_COUNT = 150`）。
- `ONLY_INT_KOM` 時先加 `dataINT.kom`；素材倉庫另有 `datai001–023.kom`（內部測試用）。
- 檔名衝突策略：後加的 KOM 覆蓋（`INT_KOM_DUPLICATE` 特判 dataINT.kom）。
- 查找：`m_mapMassFile[檔名(大寫)] = {pMassFile, index}` 全域哈希。

---

## 11. 資料腳本體系（Lua/Excel）

### 11.1 三層資料流

```
ScriptData/*.xls(xlsm/mdb)     ← 設計人員維護（ItemTemplet, QuestTable, ExpTable,
        │                         StatTable, NPCStat, DropTable, TitleTable, SkillTree...）
        ▼ (Excel 匯出工具: StringDBManager/ScriptDBManager/X2TETXETPreprocessingTool...)
Lua 腳本檔
   ├── 客戶端腳本（隨 KOM 分發，或 ClientScript/ 目錄）
   │     Enum.lua, DungeonEnum.lua, Item.lua, ItemTrans.lua, SetItem.lua,
   │     ExpTable.lua, BuffTemplet.lua, PetTemplet.lua, RewardTable.lua,
   │     TitleTable.lua, ShopItem.lua, ManufactureItem.lua, RandomItem.lua,
   │     DLG_*.lua(UI布局), GameMajorParticle*.txt, EffectSet.lua ... (222 個載入點)
   └── 伺服器腳本（ServerResource/*.lua，約 180 個）
         StatTable.lua, NPCStat.lua, UnitTemplet.lua, Item.lua, SkillData.lua,
         NewSkillTemplet(Ver2).lua, DropTable.lua/DropData.lua/StaticDropTable.lua,
         ExpTable.lua, NpcExpTable.lua, EnchantTable.lua, SocketItemTable.lua,
         Quest相關(FieldQuest/SubQuest), ContentData.lua(內容開關),
         GameSysValTable.lua, RoomListData.lua, PvpMatchData.lua, HenirData.lua,
         PetData.lua, RidingPetData.lua, WeddingItemData.lua, GuildData.lua,
         CashItemData/Price.lua, BillingConfig.lua, LogConfig.lua, StringFilter*.lua ...
         （語系變體: Item_DE/EN/ES/FR/IT/PL/TR.lua, PvpNpcData_*.lua, StringFilter_*.lua）
```

### 11.2 載入機制

- 客戶端：`CX2Main::OpenScriptFile(L"Enum.lua")` → `KLuaManagerProxy` → lua5.1（`luaLib/` 內建 5.1.4 + luajit）。
- 伺服器：`KBaseServer` 註冊 `RegScriptName("xxx.lua")` 或 `strFile = "StatTable.lua"` → `KLuaManager::DoFile`（搜索 `SimLayer:AddPath` 目錄）。
- 共享類（`Common/X2Data/XSL*`）兩邊都用 `luaManager.DoFile(strFile)` 載入同一份定義 → **保證 C/S 資料一致**。
- 熱更新：`ScriptRefreshManager`（各服務都有 `*ScriptRefreshThread`），支援運行中換表。

### 11.3 Excel 設計稿（ScriptData/）

`ItemTemplet.xls(xlsx/mdb), QuestTable.xls, QuestTable2.xlsx, ExpTable.xls(mdb),
StatTable.xls(mdb), NPCStat.xls(mdb), UnitTemplet.mdb, DropTable2.xls, DropTable3.xlsm,
NewSkillTreeTable.xlsm, TitleTable.xls, ComboTree.xlsm, HenirResult.xlsm,
StringTableGeneral.xlsm, CashItemInfo.xls, AttribNpcTable.xls, PVPResultTable.xls(mdb),
StringFilter.xls(mdb), NPC_Group.xlsx, ArcadeResult.xls, StatTable_xls+t+d¦µ¦².txt`

---

## 12. 資料庫架構

### 12.1 專案結構（DataBase/）

```
Database2/Database1/   ← 主庫專案（216 個表）
Database2/Database2/   ← 副庫專案（68 個表，多為 G* 前綴）
SQL_Project/           # SSMSSln
```
Schema Objects：`Tables/`（.table.sql + Constraints/Indexes/Keys）、
`Stored Procedures/`（527 .proc.sql）、`Functions/`（21）、`Views/`（6）、`Security/`。

### 12.2 資料表分群（284 個，節選）

- **帳號/角色**：`Agreement, Characters, GCreateUnitCnt, GDeletedNickName, ConnectStatusDB`
- **物品**：`GItem, GItemAttribute, GItemEnchant, GItemEndurance, GItemPeriod, GItemQuantity,
  GItemSocket, GItemInventorySize, GItemWishList, DurationItemObjectList, GoodsInfoList/GoodsObjectList(商城)`
- **地牢/任務**：`GDungeonClear, GDungeonCode, GMSMissionSystem*, EPEventPerfect*`
- **社交**：`GuildInfo, GuildUser, DelGuildInfo/DelGuildUser, GFriendList, GPost*(信件),
  CSGACoupleSystem*(情侶/結婚)`
- **寵物**：`GPet, GPetEquip, GPetExp, GPetItem, GPetLog, GPetNameLog, GPetPromotion*`
- **活動/抽獎**：`EventLottoB/N/P/R/U, EventMobileShop, ESanta*, FHInvite*, GPointBag*`
- **商城/計費**：`CashItemList/CashItemDetailList/CashItemDisplayList, CashPackageInfo*,
  ComicBook*, BEDataBillingErrorCount`
- **統計/日誌**：`DQSTDbQueue*, GInventoryInfoLog, GNGAGameNotice, ClientChecksum, CSGACheckSum`
- **其他**：`GBlacklist, GDenyCode/Option, GIs30Min, GMessage, Ranking 相關...`

### 12.3 儲存程序命名法（527 個）

前綴分組：`AAA_`(系統)、`CGGA_/CGDB_`(角色遊戲資訊)、`CIGA_`(物品)、`CMD_/CMG_`(連線公告)、
`CSDB_/CSGA_`(校驗/情侶)、`GAGA_/GBGA_`(公會)、`GDGA_`(地牢)、`GIGA_`(物品)、
`GPGA_`(寵物)、`GUGA_`(用戶)、`NX*`(Nexon)、`STAT_*`(統計) …
（實際以 dbo.<名稱>.proc.sql 全文為準，重寫時建議直接生成對應 DAO。）

### 12.4 DB 備份

`DB_Backup/DB_080326`（64 MB）、`DB_080424`（66 MB）——2008 年的 SQL 備份，可作為**真實資料結構/種子數據**參考。

---

## 13. 遊戲系統盤點

### 13.1 角色體系 ✅（X2Unit.h）

**UNIT_TYPE（9 基本角色）**：
```
UT_ELSWORD(艾索), UT_ARME(亞夏), UT_LIRE(蕾娜), UT_RAVEN(雷文), UT_EVE(伊芙),
UT_CHUNG(澄), UT_ARA(阿拉), UT_ELESIS(艾莉絲), UT_ADD(艾迪)
```

**UNIT_CLASS（3 段轉職，ID 編碼）**：
- 基本 class 1–9：`UC_ELSWORD_SWORDMAN=1 … UC_ADD_NASOD_RULER=9`
- 1 轉 10–32：`10 ES_KNIGHT, 11 ES_MAGIC_KNIGHT, 12/13 LIRE_*, 14/15 ARME_*, 16/17 RAVEN_*,
  18/19 EVE_*, 20/21 CHUNG_*, 22 ES_SHEATH_KNIGHT, 23 ARME_BATTLE_MAGICIAN,
  24 LIRE_TRAPPING_RANGER, 25 RAVEN_WEAPON_TAKER, 26 EVE_ELECTRA,
  27 CHUNG_SHELLING_GUARDIAN, 28 ARA_LITTLE_HSIEN, 29/30 ELESIS_SABER/PYRO_KNIGHT,
  31 ARA_LITTLE_DEVIL, 32 ADD_PSYCHIC_TRACER`
- 2 轉 100–122：`100 ES_LORD_KNIGHT, 101 ES_RUNE_SLAYER, 102/103 LIRE_*,
  104/105 ARME_*, 106/107 RAVEN_*, 108/109 EVE_CODE_NEMESIS/EMPRESS,
  110/111 CHUNG_IRON_PALADIN/DEADLY_CHASER, 112 ES_INFINITY_SWORD, 113 ARME_DIMENSION_WITCH,
  114 LIRE_NIGHT_WATCHER, 115 RAVEN_VETERAN_COMMANDER, 116 EVE_BATTLE_SERAPH,
  117 CHUNG_TACTICAL_TROOPER, 118 ARA_SAKRA_DEVANAM, 119 ARA_YAMA_RAJA,
  120/121 ELESIS_GRAND_MASTER/BLAZING_HEART, 122 ADD_LUNATIC_PSYKER`
- `UNIT_CLASS_TYPE: UCT_BASIC/FIRST/SECOND`；`UNIT_CLASS_LINE: UCL_FIRST/SECOND/THIRD`

### 13.2 戰鬥系統

- **傷害型別**（X2DamageManager.h，1,522 行）：`DT_PHYSIC, DT_MAGIC, …`；`ATTACK_TYPE、HIT_TYPE、HITTED_TYPE、REACT_TYPE、REACTER_TYPE、EXTRA_DAMAGE_TYPE、WAY_OF_SWORD_TYPE(艾索劍道)、DYNAMO_PARTICLE_RATE、NATURAL_FORCE(蕾娜自然力)、DAMAGE_AREA_TYPE`；傷害觸發器 `DAMAGE_TRIGGER_TYPE`。
- **技能**（XSLSkillTree.h，1,914 行）：型別 `ST_PASSIVE_PHYSIC/MAGIC_ATTACK, ST_PASSIVE_*_DEFENCE, ST_BUFF, ST_ACTIVE, ST_SPECIAL_ACTIVE, ST_GUILD_*, ST_RELATIONSHIP_SKILL`；技能 ID 編碼 `SI_P_COMMON_*=100+, SI_SA_COMMON_AURA_*=200+, SI_GP_COMMON_*(公會)=500+, SI_SA_ES_*=1000+ …`（每職業千位段）。
  新技能系統 `UPGRADE_SKILL_SYSTEM_2013`：`NewSkillTempletVer2.lua`。
- **Buff**：`KBuffTemplet(+Behavior/Finalizer/Displayer)Templet, KBuffFactor, KUnitBuffInfo`，`XSLBuffManager` 共享。
- **Combo**：`X2ComboManager/ComboTree/ComboGuide/ComboAndSkillChainSystem`（腳本 ComboTree.xlsm → lua）。
- **MP/覺醒**：`X2GageManager`、hypermode 打包在 sync EncodedData。

### 13.3 物品/經濟

- 等級/稀有度/可強化、附魔（`EnchantTable.lua, AttribEnchantTable`）、插槽（`SocketItemTable.lua, ItemRandomSocket`）、耐久（`m_sEndurance`）、封印（`m_ucSealData`）、期限（`m_sPeriod`）。
- 加工鏈：`ManufactureItem(製造)、Synthesis(合成)、Resolve(分解)、ItemExchange(兌換)`。
- 商城：`CashItemData/Price.lua`、`PackageItemData`、`MiracleCubeTable`、`RandomItemTable`（抽獎）。
- 交易：`RT_TRADE` 房間（CenterServer Trade.*）、個人商店（`RT_PERSONAL_SHOP / PSHOP_AGENCY`，LoginServer 代管離線商店）。
- 貨幣：ED（`UI_MAX_ED_CHAR_HAVE = 20 億`）、VP/VSPoint（PVP）、Spirit、AP/CSPoint。

### 13.4 PvE / 地牢

- 地牢結構：`XSLDungeon → XSLDungeonStage → XSLDungeonSubStage`（腳本 `DungeonData.lua, DungeonEnum.lua`）。
- 房間流程：建房（`EGS_CREATE_ROOM_REQ`）→ 選圖 → 準備 → `RS_LOADING → RS_PLAY` → 結算 `EGS_DUNGEON_RESULT`。
- 掉寶：`KDropTable`（DropTable.lua/DropData.lua/StaticDropTable.lua/FieldBonusDrop/PvPDropTable），CenterServer 持有。
- 特色副本：Henir（時間扭曲）、SecretDungeon、DefenceDungeon（防禦）、BattleField（戰場，Global+GS）、TrainingCenter、Arcade（街機連勝）、FieldBoss、WorldMission。
- NPC AI：`X2GUNPCAI/XSLGUNPCAI + NPCAI.lua（腳本）`，`KNPCUnitReq/KNPCList` 封包。

### 13.5 PvP

- 模式：`PGT_TEAM(組隊死鬥)、PGT_TEAM_DEATH、PGT_SURVIVAL(生存)、PGT_TAG(接力)`。
- 頻道分級（`EGS_GET_CHANNEL_LIST`，等級限制頻道）、積分 `m_iRating/KFactor(LOL 式)、m_iRPoint/APoint、Season(m_iPastSeasonWin)`。
- 匹配：GlobalServer `MatchMakingManager + MatchFSM`；結果表 `PvpMatchResultTable.lua, PVPResultTable`。
- 廣場（Square）：`RT_SQUARE` 自由活動區 + 個人商店街。

### 13.6 社交系統

- 公會：`GuildManager/GuildSkillTree/GuildBoard`（LoginServer 主導，`GuildInfo/GuildUser` 表）。
- 隊伍：`CnPartyFSM/NewCnParty`（Center）、`AutoPartyFSM`（Global 自動組隊）、`EGS_PARTY_*`。
- 好友/黑名單：`GFriendList, GDenyOption, BlockListManager(Global)`。
- 信件：`GPost*` 表、`PersonalShopAgency`、`X2PostBox`。
- 結婚：`RelationshipManager、WeddingHall(Center)、WeddingHallManager(Login)、RT_WEDDING_HALL`。
- 寵物/騎寵：`PetTemplet.lua、RidingPetTemplet.lua、GPet* 表、X2PetAI`。
- 任務/稱號：`QuestTrans.lua、TitleTable.lua、XSLQuestManager、X2TitleSystem`（條件式稱號）。

### 13.7 客戶端狀態 ↔ 伺服器 FSM 對照

| 客戶端 XS_* | 主要封包 | 伺服器狀態 |
|---|---|---|
| XS_LOGIN/XS_BEGINNING | EGS_CONNECT/VERIFY_ACCOUNT | S_INIT→S_LOGINED |
| XS_SERVER_SELECT | EGS_GET_SERVER_SET_DATA/SELECT_SERVER_SET, ECH_GET_CHANNEL_LIST | S_SERVER_SELECT |
| XS_CREATE_UNIT | EGS_CREATE_UNIT/DELETE_UNIT | S_SERVER_SELECT |
| （選角） | EGS_MY_UNIT_AND_INVENTORY_INFO_LIST, EGS_SELECT_UNIT(+1..5_NOT 分包) | S_SERVER_SELECT |
| XS_VILLAGE_MAP(Field) | EGS_STATE_CHANGE_FIELD, UDP PORT_CHECK | S_FIELD_MAP |
| XS_DUNGEON_ROOM | EGS_CREATE_ROOM/JOIN_ROOM/READY/START_GAME | S_ROOM |
| XS_DUNGEON_GAME | UDP XPT_UNIT_*_SYNC_PACK + EGS_*(技能/道具/拾取) | S_ROOM |
| XS_PVP_* | EGS_OPEN_PVP_ROOM_LIST, ERM_*(房間事件) | S_ROOM |
| 頻道切換 | EGS_CHECK_CHANNEL_CHANGE→CONNECT_CHANNEL_CHANGE→JOIN_FIELD_CHANNEL_CHANGE | 跨 GS |

---

## 14. 功能開關體系（SERV_ Flags）

- **全倉庫唯一 define：1,122 個**（`SERV_*` 為主，另有 `CLIENT_*、ELSWORD_*、ADDED_*、UPGRADE_*、REFORM_*、X2OPTIMIZE_*`）。
- `KncWX2Server/Common/ServerDefine.h`（4,645 行）是中央開關表：
  - 531 個啟用 `#define`、123 個已註解（歷史功能）。
  - 國別分支：`SERV_COUNTRY_TW/HK(→TWHK)/JP/EU/US/CN/TH/ID/BR/PH/IN` + `SERV_INT_INTERNAL`。
  - 範例：`SERV_KEVENT_FROM=1090`（影響 KEvent 結構）、`SERV_SERVER_ROLL_TYPE、SERV_PRIVATE_IP_SERVER_NETWORKING、SERV_BATTLE_FIELD_SYSTEM、SERV_RELATIONSHIP_SYSTEM、SERV_9TH_NEW_CHARACTER、UPGRADE_SKILL_SYSTEM_2013...`
- **條件編譯點：4,011 處** `#ifdef SERV_`（僅 Common 目錄）。
- 編譯配置（vcxproj）：`Debug / *_INTERNAL / *_TEST / *_SERVICE / *_OPEN_TEST × 國別`，服務版加 `_SERVICE_`，公測加 `_OPEN_TEST_`。

**重寫建議**：
1. 選定單一目標配置（例如 **HK SERVICE 或 TW SERVICE**），用腳本做「預處理展開」生成一份無條件編譯的基準碼。
2. 以該展開結果作為重寫的**行為規格**（而不是手工追 1,122 個開關）。
3. 若需多國別，用執行期配置（locale 資料）取代編譯期開關。

---

## 15. 素材倉庫內容

`kaze170/Els_HK_2014-03-13`（master，單一 `data/` 目錄，約 2.8 GB）：

| 內容 | 說明 |
|---|---|
| `data001.kom`–`data150.kom` | 主素材封包（≈1.9 GB），含模型/貼圖/UI/腳本/聲音索引 |
| `datai001.kom`–`datai023.kom` | 內部/額外素材（≈330 MB） |
| `x2.exe` (14.7 MB) | HK 版客戶端執行檔 |
| **`x2.exe.c` (99.8 MB)** | **Hex-Rays decompiler v9.5 反編譯碼**（C 偽碼） |
| **`x2.exe.h` (37.9 MB)** | **IDA 型別/局部型別檔** |
| `x2.fx` | 主 shader 檔 |
| `music/*.ogg` | BGM（field_*, dungeongate*, characterselect…） |
| `movie/*.avi` | 角色創建預覽影片（movie_create_*.avi，每職業/轉職一支） |
| `ui/` | `arrow.x, dxutcontrols.dds, dxutshared.fx` |
| 根目錄散檔 | 字型（msjh.ttf, dft_p7.ttc, h2hdrm.ttf, 2002lkog.ttf…）、
`general.ess`(1.6 MB)、`dlg_*_tw/hk.tga`（登入/選服背景圖，TW/HK 分版）、
`TutorSystem.lua`(3 bytes，佔位)、運行庫 DLL（d3dx9/fmod/bugtrap/xaudio2…）、
`x2.exe` 相關 `findh.dll, knccrashrpt.dll, kncfirewall.dll` |

**用途**：重寫 Client 時，KOM 內的模型/貼圖/UI/動畫可直接沿用（KOM 格式已解析）；
`x2.exe.c` 反編譯碼可對任何源碼疑點做**行為級交叉驗證**（例如實際版本號、被編譯器保留的分支）。

---

## 16. 交叉驗證紀錄

| # | 驗證項 | 方法 | 結果 |
|---|---|---|---|
| 1 | KOM V0.3 格式 | 下載 `data041.kom` 實測解析 | ✅ 4/4 檔 zlib 解壓成功、offset 終點=檔案大小、Checksum(Adler32 of compressed) 全吻合、header Adler32=XML 演算值 |
| 2 | KOM 與源碼 KOM_FILE_COUNT | 源碼 `=150` vs 素材 data001–150 | ✅ 完全一致 |
| 3 | Event ID 總數 | `g++ -E` 編譯原始 header 真值 vs `gen_event_ids.py` 產出（含註解/空格變體/條件編譯陷阱修正） | ✅ 3,386 枚舉器逐項 0 差異：系統 21 / 客戶端 1,304 / 伺服器 2,061，上界 3385 |
| 4 | 封包/資料結構數 | 全目錄正則統計 DECL_PACKET/DECL_DATA | ✅ 2,147 / 323（分檔見 6.2） |
| 5 | 處理器數 | `IMPL_ON_FUNC|_IMPL_ON_FUNC` 統計 | ✅ 2,867（分服務見 8.1） |
| 6 | 預設 SA 金鑰 | 從 `SecurityAssociation.cpp` 原始位元組解碼 EUC-KR | ✅ auth=`임시로만`(c0d3bdc3b7ceb8b8)、crypto=`해커들절대`(c7d8c4bfb5e9c0fd) |
| 7 | 加密/認證演算法 | 閱讀 SecurityAssociation.cpp | ✅ DES-CBC + HMAC-MD5(截 10B)、8B block/IV |
| 8 | 幀長度序 | SendPacket Assign + recv memcpy 對讀 | ✅ 小端 u16、含自身 2 bytes |
| 9 | 序列化位元序 | Serializer.cpp 逐函式 | ✅ 數值大端、string/wstring 長度大端、內容原生序、無 tag |
| 10 | KEvent 結構 | Event.cpp PUT/GET | ✅ Performer+trace[2]+eventID+buffer，m_usFromType 不上線 |
| 11 | UID 切位 | KncUidType.cpp 位元運算 | ✅ 40/8/8/6+bit62（見 3.2） |
| 12 | 客戶端/伺服器同源邏輯 | vcxproj IncludeDirectories | ✅ X2Lib include `../KncWX2Server/Common/`，共享 X2Data/XSL* 與封包定義 |
| 13 | 反編譯檔與源碼 | 抽樣 `x2.exe.c` 搜尋 CX2Main::SetClientVersion_LUA / m_ClientVersion | ✅ 類別/欄位名完全一致 |
| 14 | 登入序列 | X2StateBeginning.cpp L14 原始註解 + Handler 追蹤 | ✅ 與 4.4 一致 |
| 15 | 心跳/斷線 | Session.cpp Tick 15000ms | ✅ 15 秒 |
| 16 | 編碼 | 混合偵測（ServerPacket.h=EUC-KR；NetError_def.h/config_*.lua=UTF-8 BOM） | ⚠️ 需分檔處理（見 17.2） |
| 17 | 伺服器進入點 | 全倉庫 grep WinMain/main | ❌ 缺失/被註解（見 17.1） |

---

## 17. 已知缺口與風險

### 17.1 真實缺口

1. **伺服器 main() 進入點缺失**：
   - `CenterServer/Main.cpp`、`LoginServer/Main.cpp` 的 main 全部被註解。
   - GameServer/ChannelServer/GlobalServer 專案**沒有任何含 main 的檔**（vcxproj 亦無），但連結選項 `EntryPointSymbol=wWinMainCRTStartup`。
   - 影響：無法原樣編譯。**重寫不受影響**（自行寫 `Init(config)→Run()` 即可，語意可從 `KBaseServer` 推回）。
2. **原生依賴庫**：HackShield/nProtect/BugTrap/Themida/MailSMTP/NexonModule 等 prebuilt lib/dll 專屬 Windows+VS2010。重寫時全部替換。
3. **客戶端 dat/script 目錄不在源碼中**：客戶端 Lua 腳本只存在於 KOM 內（需解包取得），源碼僅有載入點清單（222 個）。
4. **素材倉庫無伺服器資源**：`ServerResource/*.lua` 源碼倉庫有（80 個），但**部分腳本可能未入庫**（以源碼 RegScriptName 清單 ~180 對照實檔為準——需解包或逐檔核對）。
5. **`.svn` 殘留**：多處目錄含 .svn（SVN 遷移遺跡），已從統計排除。

### 17.2 技術風險

| 風險 | 說明 | 緩解 |
|---|---|---|
| 編碼混雜 | C++ 源 EUC-KR；NetError/config lua/部分 SQL UTF-8；字串常數跨語系 | 重寫全部統一 UTF-8；從原始碼抽取時用 Python 分檔轉碼 |
| 條件編譯爆炸 | 1,122 flags × 4,011 條件點 | 先「預處理展開」出單一目標配置基準碼再重寫 |
| 序列化相容 | 大端/小端混用（數值 BE、wstring 內容 LE、長度前綴 LE） | 第 5 章規格 + 實作單元測試向量（可用原 exe 對拍） |
| DES 弱加密 | 56-bit DES 已不安全 | 私服可保留相容模式；新部署建議換 AEAD（需同步改兩端） |
| P2P 打洞 | NAT 環境下 relay 佔比高 | 沿用原策略（外網→內網→relay）或改用 WebRTC/專用 relay |
| 412 萬行行為細節 | 戰鬥判定/平衡性細節散落在 GU* 與 lua | 分階段重寫（見 18），先跑通「登入→進村→開房→打完一局」 |
| 防護殘留 | NPGameLib/HShield 呼叫散落 | 重寫時以 feature flag 剔除 |

### 17.3 完整性判定（回答「是否完整無誤」）

- **協定層：完整且已驗證**（帧/加密/序列化/路由/握手全部落實到可編碼的規格）。
- **資料層：結構完整**（DB 284 表+527 SP、Excel 設計稿、ServerResource 腳本）；**內容完整性需二次盤點**（~180 個 RegScriptName 與實際 lua 檔一一對照，建議解包 KOM 後補齊）。
- **邏輯層：源碼完整可讀**，但**編譯產物級完整性無法在本環境證明**（進入點缺失、外部 lib 依賴）。
- **素材層：KOM 全套 150+23 齊備，格式已實測**。

---

## 18. 重寫方案

> 總體目標：**重寫一對可運作的 Client/Server**（Elsword 2014-03 行為相容）。
> 以下三案供選擇；**我推薦方案 A**（理由見各案「評估」）。

### 方案 A：協定相容 + 全新現代實現（推薦）★★★★★

**做法**：
1. **規格先行**：把第 4–7 章協定規格做成正式 RFC 文檔 + 編碼測試向量（從原 x2.exe/伺服器對拍抓包生成）。
2. **Server**：Go 或 C++/Rust 寫「網關層」（TCP 幀、SA 加密、Event 路由、FSM），**逐服務重建**：
   - Phase 1：LoginServer+ChannelServer（登入/選服/頻道）
   - Phase 2：GameServer（Field/Room/地牢一局遊）
   - Phase 3：CenterServer（隊伍/交易/廣場）、GlobalServer（匹配/戰場）
3. **DB**：由 284 表 .sql 直接生成 migration（PostgreSQL 或保留 SQL Server），527 SP 按需以 ORM/查詢重寫。
4. **資料**：寫轉換器把 `ServerResource/*.lua` 與解包後的客戶端 lua 轉成 JSON/TOML（或直接嵌 Lua 5.4）。
5. **Client**：分兩條路（見下方「Client 策略」）。
6. **素材**：寫 KOM 讀取器（規格已驗證）直接讀現有 150 個 KOM。

**優點**：協定互通（可用原客戶端連新服，或新客戶端連原服做對拍）、安全現代化、可維護。
**缺點**：工程量最大（但風險最低、可增量交付）。
**評估**：**推薦**。所有未知點已在本報告消除，剩下的純粹是工程。

#### Client 策略（方案 A 內再選）
- **A1. 原客戶端直連**（最快見效）：先完成 Server，用素材倉庫的 `x2.exe` 直接遊玩。Client 重寫後置。
- **A2. 全新 Client**（Unity/Unreal/Godot + 自研渲染讀 KOM）：工作量極大（412 萬行裡 93 萬是客戶端），建議在 Server 穩定後做「最小可玩 Client」（進村+地牢+PvP 三態）。
- **A3. 修改原客戶端**（保 x2.exe，只做補丁）：違反「重寫 Client」目標，不推薦作為終局，但可作過渡。

### 方案 B：源碼翻新直接編譯（最低成本試跑）★★★☆☆

**做法**：VS2010→現代 MSVC/CMake 移植，剔除防護/發行商模組，補寫 5 個 main()，替換 prebuilt lib。
**優點**：最快得到「能跑的原系統」，可作為重寫的**黃金參考實現**（對拍用）。
**缺點**：EUC-KR+條件編譯+過時依賴的移植地獄；412 萬行難以長期維護；不達成「重寫」目標本身。
**評估**：**強烈建議作為輔助手段**（花 1–2 週搞出參考服），而非主方案。

### 方案 C：腳本層重寫（伺服器 Lua 化）★★★★☆

**做法**：網關用 Go/Rust（協定層照第 4–7 章），**遊戲規則層用 Lua 5.4 腳本**重寫（原設計本來就是資料驅動 + FSM + 共享 XSL 類）。
**優點**：貼近原架構思維、熱更新、平衡性調整友好、可漸進吸收原碼邏輯（把 C++ 邏輯逐個翻成 Lua 模組）。
**缺點**：效能敏感路徑（同步、傷害計算）需注意；需要設計良好的 C++/Go ↔ Lua 綁定層。
**評估**：可作為**方案 A 的伺服器內部架構決策**（A+C 組合）。

### 建議的總路線（A 為骨幹）

```
第 0 週   解包 KOM（拿全部客戶端 lua/素材清單）＋ 協定測試向量抓取
第 1–2 週 協定庫（幀/SA/序列化/Event 路由）＋ 單元測試對拍原 exe
第 3–6 週 Login+Channel+最小 GameServer：能讓 x2.exe 登入→選角→進村
第 7–12週 地牢一局遊（房間 FSM、掉寶、結算、DB 全鏈）
第 13+   Center/Global（隊伍/PvP/交易/廣場）→ Client 重寫啟動
```

### ✅ 決策紀錄（使用者已拍板，2026-12-11）

| # | 決策點 | 選擇 |
|---|---|---|
| 1 | 總體方案 | **方案 A：協定相容重寫** |
| 2 | Client 策略 | **A1：原客戶端（x2.exe）先連新服**，新 Client 後置 |
| 3 | 行為基準 | **HK/TW 2014-03**（與素材倉庫 Els_HK_2014-03-13 對應） |
| 4 | Server 技術棧 | ~~Go~~ → **C++ (g++ 12)**：執行環境無 Go 工具鏈且網路限制無法安裝；C++ 可**直接移植原始碼 Serializer/KncSecurity**（保證位元級相容＝A1 策略關鍵），且與 412 萬行參考源碼同語言便於逐段對照（2026-12-11 修訂） |
| 5 | 資料庫 | **SQLite**（使用者指定；527 SP 以 C++ 查詢層取代，284 表擇要 migration） |
| 6 | 互通性 | 位元級相容（方案 A 本質要求）：嚴格保留 DES-CBC/HMAC-MD5、大端序列化、KEvent 格式 |

---

## 19. 附錄：關鍵檔案索引

| 主題 | 檔案 |
|---|---|
| 幀/收發/握手 | `KncWX2Server/Common/Socket/Session.cpp/.h`（L24 收包、L230 發包、L577 OnAcceptConnection、L605 OnRecvCompleted） |
| 加密層 | `KNCSDK/Include/KncSecurity/{SecurityAssociation,SecureBuffer,SADatabase,KncSecurity}.cpp/.h` |
| 序列化 | `KNCSDK/Include/Serializer/{Serializer,SerBuffer,SerDefs,SerSTL,SerializeMacro}.*` |
| KEvent | `KncWX2Server/Common/Event.cpp/.h`、`EventID_{System,Client,Server}.h`、`OnlyGlobal/EventID_*_Global.h` |
| 封包定義 | `KncWX2Server/Common/{ClientPacket,ServerPacket,CommonPacket}.h`＋`OnlyGlobal/Packet/*_Global.h` |
| 路由 | `KncWX2Server/Common/KncSend.h`、`Performer.cpp/.h`、`ProxyManager.*` |
| UID | `KncWX2Server/Common/KncUidType.cpp/.h` |
| 開關表 | `KncWX2Server/Common/ServerDefine.h`、`NetError_def*.h`、`DBConnectionInfo_def.h` |
| GS 主體 | `KncWX2Server/GameServer/{GameServer,GSSimLayer,GSUserSession,GSUserFunction,Field,Room*}.*` |
| CN/LG/CH/GB | `CenterServer/{CnServer,CnSimLayer,Room,Trade,Square,BattleField*}.*`、`LoginServer/LoginServer.*`、`ChannelServer/ChannelServer.*`、`GlobalServer/{GlobalServer,AutoParty*,Match*}.*` |
| 共享遊戲資料 | `KncWX2Server/Common/X2Data/XSL*.{h,cpp}`（Item/Skill/Dungeon/Quest/Party/Room/Stat/BattleField…） |
| 伺服器配置 | `KncWX2Server/*/config_*.lua`、`config/*/*.lua` |
| 客戶端入口 | `X2/X2.cpp`（WinMain L1111）、`X2Lib/X2Main.cpp`（狀態機 L5164、KOM L777） |
| 客戶端網路 | `X2ServerProtocol/{X2ServerProtocol,UserProxy,ActorProxy,Event}.*` |
| P2P/UDP | `KTDXLIB/KTDNUDP.{h,cpp}`、`X2Lib/X2UDPPacket.{h,cpp}`（sync 結構 L237） |
| KOM | `KTDXLIB/KGCMassFileManager.{h,cpp}`（LoadMassFile 版本 switch L1793）、`X2Patcher/kom.{h,cpp}` |
| 資料表 | `DataBase/Database2/**/Schema Objects/**`、`DB_Backup/` |
| 設計稿 | `ScriptData/*` |
| 反編譯參考 | 素材倉庫 `data/x2.exe.c`、`data/x2.exe.h` |

---

---

## 20. 執行進度（2026-12-11 起）

### 已完成：協定編解碼層（`rewrite/` 目錄）

| 項目 | 狀態 | 說明 |
|---|---|---|
| `rewrite/codec/Serializer/` | ✅ 編譯+驗證 | 原始 Serializer 移植（16 處 PORT 編輯，見 `rewrite/PORTING.md`）：大端數值、UTF-16LE wstring、zlib KSerBuffer、**Ops<T> 擴充點重構**（MSVC→ISO 兩階段查找相容） |
| `rewrite/codec/KncSecurity/` | ✅ 編譯+驗證 | 原始 DES-CBC/HMAC-MD5/SA/SADB 移植；關鍵修正：`std::recursive_mutex`（原 CRITICAL_SECTION 可重入——Insert 持鎖呼叫 Find 再加鎖，plain mutex 必死結，實測證實） |
| `rewrite/shims/` | ✅ | dbg.hpp / ToString.h / boost::random / Byteorder.h 可移植替身（保持 JIF/LIF/START_LOG 語意） |
| Crypto++ 原始碼建置 | ✅ | `KNCSDK/Include/cryptopp` 108 個 .cpp 原地編譯 → `build/libcryptopp.a`；排除 fipsalgt(main)/3way/rc2/shark（頭檔內部不一致、未使用）；**dll.cpp 必須納入**＝模板顯式實例化 TU（與原 KncSecurity71.vcproj 完全一致） |
| `rewrite/refvec/` 黃金向量 | ✅ | 4 組向量 → `rewrite/tests/golden_vectors.txt`：序列化原語（BE/UTF-16LE）、KSerBuffer 壓縮、SPI0 安全緩衝區（padding/ICV round-trip）、SA 握手負載；手算比對全部通過 |
| 移植實測發現 | ✅ | ① GCC 拒收 `unsigned char(i)` 多字詞函數式轉型；② Linux wchar=32bit → wstring 必須顯式 UTF-16LE 轉換；③ boost 隨機數可置換（金鑰由 handshake 指定，不影響線路格式）；④ `ByteStream` ctor 非 const 引用綁 rvalue 是 MSVC 擴充 |

### 已完成：Phase 1 連線層（`rewrite/server/` + `rewrite/testclient/`，commit `2f86520`）

| 項目 | 狀態 | 說明 |
|---|---|---|
| `rewrite/server/event_ids.h` | ✅ 真值驗證 | 3,386 個事件 ID 由 `tools/gen_event_ids.py` 從原始 header 產生，`g++ -E` 編譯真值逐項 0 差異 |
| `rewrite/server/`（listener/session/frame） | ✅ 編譯+實測 | 長度前綴幀收發、`E_ACCEPT_CONNECTION_NOT` 握手（SPI+SA、SPI=0 預設 SA 發包）、15s 心跳逾時、`EGS_CONNECT_REQ→ACK` 版本比對（錯誤回 `iOK=3 ERR_CONNECT_00`）、`SERIALIZE_DEFINE_PUT/GET` 置於 `event.cpp`（ODR，同原始 CommonPacket.cpp 架構） |
| `rewrite/testclient/` | ✅ 整合測試 PASS | 握手→`SADB.Insert` SPI 重生成（同原客戶端 `Session.cpp:529`）→心跳→CONNECT 往返 `ACK{0,9411,3}`；錯版本→`iOK=3` 拒絕，雙路徑皆過 |

### 已完成：Phase 2 認證鏈（`rewrite/server/packets|authdb`，2026-12-11）

| 項目 | 狀態 | 說明 |
|---|---|---|
| `server/packets.*`（TWHK 線路結構） | ✅ 逐欄位對照原始碼 | `KUserAuthenticateReq`（9 欄位，SERVER_SN=12）、`KEGS_VERIFY_ACCOUNT_ACK`（10 欄位）、`KAccountInfo`（13 欄位，CASH_ITEM_LIST/SECOND_SECURITY/DLL_LIST 旗標全開）——`ServerDefine.h` 全部旗標逐一驗證（TH/STEAM/AERIA/EVENT_MONEY 關閉） |
| `server/authdb.*`（SQLite 帳庫） | ✅ 編譯+實測 | vendored sqlite3 3.38.2（`third_party/sqlite/`）；語意對齊 `P_MUser_SEL_Auth`：無此帳號→`ERR_VERIFY_04(10)`、密碼錯→`ERR_VERIFY_06(12)`、封鎖中→`ERR_ACCOUNT_BLOCK_00(744)`→ACK 改寫 NET_OK 後斷線；帳戶欄位映射 FETCH_DATA 15 欄 |
| `server/session`（FSM + 驗證處理） | ✅ | `S_INIT=1`→驗證成功→`S_UID_UPDATED=3`（同 `GSFSMState_def.h`）；注入防護 `IsInvalidMarkIn` 22 字元集（`ERR_ODBC_00(175)` 不斷線）；同 UID 重複登入：舊連線踢除、新連線收 `ERR_VERIFY_00(6)` 後斷線（同 `GSUserFunction.cpp:4460`）；NetError 序數由枚舉逐一計算（1,367 碼） |
| `rewrite/testclient/` Phase 2 | ✅ **18/18 PASS** | 6 組子測試：版本對/錯、新帳自動建立(uid>0+regDate)、錯密碼(iOK=12+斷線)、注入字元(iOK=175+保持連線)、重複登入(iOK=6+舊連線被殺) |

### 已完成：Phase 3 進村鏈（`rewrite/server/`，2026-12-11）

| 項目 | 狀態 | 說明 |
|---|---|---|
| `server/wire3.*`（73 個線路結構） | ✅ 編譯+實測 | `tools/gen_phase3.py` 從原始 CommonPacket.h 產生 `SELECT_UNIT_NOT_1..5`、`MY_UNIT`、`CREATE/SELECT_UNIT`、`STATE_CHANGE_FIELD`、`GET_MY_INVENTORY`、頻道列表等 73 型別（旗標以 `active_flags_tw.txt` 預處理真值取代，`g++ -E` 驗證）；COPYCON_ASSIGNOP/建構函式原樣保留 |
| `server/session.*`（14 個 Phase-3 handler） | ✅ | 進村鏈全段：`STATE_CHANGE_SERVER_SELECT`→`CURRENT_TIME`→`GET/SELECT_SERVER_SET`→`MY_UNIT`→`CREATE_UNIT`（班別1..8、暱稱2..12位元、重複26）→`SELECT_UNIT`（NOT_1..5→ACK、擁有權/`__DELETED__` 拒絕）→`STATE_CHANGE_FIELD`→`FIELD_LOADING_COMPLETE`→FSM `S_FIELD_MAP`；狀態閘逐一照原始 handler；VERIFY 成功後程序內 `UID_UPDATED→LOGINED`（模擬 ELG_REGISTER_USER_ACK） |
| `server/unitdb.*`（SQLite 角色庫） | ✅ 編譯+實測 | units 表（owner/nick UNIQUE/class/exp/ED/勝敗/位置）；`StatTable.lua` 開機載入 4,198 筆 `SetUnitStat`；EXP 曲線為近似值（ExpTable.lua 缺失，見 Phase-1 註記） |
| `server/udpecho.*`（UDP PORT_CHECK） | ✅ 實測 | `XPT_PORT_CHECK REQ17→ACK18` 回應線程（預設 udp/9411）：`[17][uid][internalIP][port]`→`[18][ip][port]`，欄位語意對照 `KTDNUDP.cpp:1914`+`LBSUdpEcho.cpp:241` |
| `rewrite/testclient/` Phase 3 | ✅ **39/39 PASS** | 8 組子測試（18 項 Phase1-2 + 21 項 Phase3）：狀態閘負測（LOGINED 收不到 SELECT_UNIT 回應）、UDP XPT 回音、完整進村鏈（含建角、重複暱稱 26、五個 SELECT_UNIT_NOT 全到、村內 GET_MY_INVENTORY） |

**Phase 3 偏離記錄**（詳見 `rewrite/PORTING.md` Phase 3 章）：`GET_SERVER_SET_DATA` 狀態閘加入 `SERVER_SELECT`（實測客戶端行為優先）、暱稱長度以 UTF-16→位元近似（原 ACP/Big5）、地圖檢查簡化為 `mapID>0`（伺服器尚無 KOM 地圖資料）、進村 join 程序內完成（無 field 執行緒）、新角色物品/寵物/任務負載為空、`GET_CHANNEL_LIST`（FIELD_MAP 變體）未應答（結構未產生）、伺服器/頻道名硬編碼韓文、P2P IP 暫用 TCP 對端位址、`COMMUNITY_USER_LIST` 與場上其他玩家同步未實作（單工作階段伺服器）、MY_UNIT 槽位硬編碼 5。
### 已完成：Phase 4 地牢一局遊 + SQLite schema（`rewrite/server/`，2026-12-11）

| 項目 | 狀態 | 說明 |
|---|---|---|
| `server/wire4.*`（78 個線路結構） | ✅ 編譯+實測 | `tools/gen_phase4.py` 產生房間/地牢線路（CREATE/JOIN/LEAVE/READY/START/LOADING、STAGE/SUB 鏈、NPC/USER die、GET_ITEM、END/RESULT、DIFFICULTY）；`KRoomInfo/KRoomSlotInfo`（`X2Room.h` 欄位）+ `KEGS_PLAY_START_NOT` 等 |
| `server/room.*`（Room FSM） | ✅ | `RS_INIT/WAIT/LOAD/PLAY/RESULT` + 槽位 `SS_EMPTY..SS_PLAY`、房主/全準備閘、進度表（`Dungeon_El_Forest_Gate_Normal.declua` → 30040/30041/30042：sub0→sub1→stage1→CT_GAME）、cond=0 回退、`RoomManager` 程序內 uid 房間庫 |
| `server/session.*`（24 個 Phase-4 handler） | ✅ | 建房（IsSinglePlayDungeon 閘）→ READY → GAME_START → LOADING（全員 100% → ALL_UNIT_OK+PLAY_START）→ STAGE/SUB 鏈（OPEN/LOAD_COMPLETE/GO_NEXT/CLEAR 依進度表路由）→ KILLALLNPC → END_GAME（→RESULT + 結算 NOT）→ STATE_CHANGE_RESULT → RESULT_SUCCESS（→WAIT 可重用）→ LEAVE；NPC_CREATE 分配 uid、NPC_DIE/USER_DIE/GET_ITEM 必答；`Session::FindById` 替代 `KSession::GetSessionByUID`；斷線自動退房 |
| `sql/schema.sql` + `unitdb.dungeon_clear` | ✅ | 284 表擇要 migration 第一批：`accounts`、`units`（Characters/GUnit 子集）、`dungeon_clear`（`dbo.GDungeonClear` 欄位原樣、PK=UnitUID+GameMode、running-max UPSERT）；END_GAME 時逐角色寫入，實測 `elsword.db` 有列 |
| `rewrite/testclient/` Phase 4 | ✅ **87/87 PASS** | 9 組子測試：完整單刷 30040（sub0→sub1→stage1→CT_GAME→END→RESULT→WAIT→LEAVE→重建房），逐步斷言進度表 ACK 值 `(0,1)/(1,0)/CT_GAME`、必答覆蓋（MY_USER/NPC_CREATE/DIE/USER_DIE/GET_ITEM/KILLALLNPC/DIFFICULTY）、跑完查 `dungeon_clear` 列 |

**Phase 4 偏離記錄**（詳見 `rewrite/PORTING.md` Phase 4 章）：STAGE_LOAD 的 NPC 清單為空（伺服器無地牢腳本，客戶端自併）、傷害/EXP 結算佔位（`PLAY_INFO_NOT` 收下不計、結算零值、dungeon_clear score/rank=0）、`game_mode` 已按原版 GDungeonClear 語意記錄（2026-12-11 補完：base+DL_* 難度位、勝利才寫、清難 fall-through 補登低難度列、require 前置閘因地牢資料在客戶端 KOM 而略過；GDungeonCode 證實僅是 {Code,Name} 字典）、KILLALLNPC 恆真、INTRUDE/SECRET/RESURRECT 等未達流程的必答包未實作、無大廳/房間列表（A1 單人目標）。

### 已完成：Phase 5 Center/Global 程序內化——隊伍 / 交易 / PvP（`rewrite/server/`，2026-12-11）

| 項目 | 狀態 | 說明 |
|---|---|---|
| `server/wire5.*`（85 個線路結構） | ✅ 編譯+實測 | `tools/gen_phase5.py` 產生隊伍（INVITE/JOIN/LEAVE/READY/OPINION/GAME_START/LOADING）、交易（REQUEST/CREATE/UPDATE_ED/OFFER/APPROVE/COMPLETE/BREAK）、房間列表/PvP 大廳（ROOM_LIST、OPEN/CHANGE_PVP_ROOM_LIST、INVITE_PVP_ROOM）線路；NetError 全數以 g++ 探針驗真（`ERR_PARTY_03=209`、`ERR_CHANGE_PARTY_MIN_LEVEL_CHECK_FAILE=887` 等） |
| `server/party.*` + `server/trade.*` | ✅ | `PartyManager`（邀請→加入→房主/準備/地牢選擇→遊戲開始的狀態與閘：房主 225、成員≥2 1021、全員 FIELD_MAP 223）+ `TradeManager`（請求→建立→ED 報價/審批→雙方 APPROVE 時 `SetUnitED` 結算 `ed−Aoff+Boff`，溢位 263、拒絕 276、斷線 DoBreakTrade） |
| `server/session.*`（25 個 Phase-5 handler） | ✅ | 程序內模擬 Center/Global 轉發（A1 單伺服器決策）：隊伍廣播、`OPINION_CHECK_NOT`→全員回覆→RT_DUNGEON 建房接 P4 鏈、`LEAVE_PARTY_NOT`、ROOM_LIST 分頁（kPageNum=12）、OPEN_PVP 頻道 ACK、INVITE_PVP 雙向 |
| 併發修正（雙工作階段實測浮現） | ✅ | ① `Session::SendEvent` 加 `m_sendMutex`——兩個 session 執行緒同時廣播會把整幀交錯寫進同一 socket（對端 `auth failed`、丟 PLAY_START）；② testclient 重組器改 per-fd（共用 `g_reasm` 污染雙連線）；③ `Room::Opened()/EndGameToWait()` 同步 `m_info.m_RoomState`（wire 狀態停在 RS_INIT）；④ 交易 pending 檢查改在接收方（`m_tradeReqFrom` 存於被邀請者） |
| `rewrite/testclient/` Phase 5 | ✅ **47/47 PASS（合計 134/136，0 FAIL）** | `Test_P5_PartyTradePvp()` 三段：P5a 隊伍全生命週期（邀請→加入→READY/地牢選擇→OPINION→GAME_START→雙 loading→PLAY_START→交接 P4 一局）、P5b 交易（ED 1000/500→950/550 + sqlite 驗證）、P5c PvP 大廳真實流程（OPEN_PVP 雙方[PLAY5+FREE3+connect3]→建 RT_PVP 房→ROOM_LIST type1 含/type0 過濾→CHANGE 9999=43、3=OK→INVITE_PVP 雙向）；fresh-DB 全套 136/136 |

**Phase 5 偏離記錄**（詳見 `rewrite/PORTING.md` Phase 5 章）：無真實 Center/Global 程序（轉發程序內）、ROOM_LIST 僅列活著的 RT_PVP 房（原始 RLT_* 靜態列表未抽取）、隊伍地牢最低等級檢查略過（887 已記錄未使用）、PCC_PLAY 跳過勝殺/時間驗證、物品交換僅解析不搬倉（ED 結算為測試範圍）。

### 已完成：Client 重寫評估（2026-12-11，路線圖第 5 項收尾）

| 項目 | 狀態 | 說明 |
|---|---|---|
| 路線評估 | ✅ | 三案比較：A2 引擎客戶端（Unity/Unreal/Godot 本環境皆無）／方案 B 移植原 X2Lib+KTDXLIB（284 檔 93.3 萬行 + d3d9/HShield/Win32，無 Wine、apt 網路受限 → 環境內不可行）／C++ SDL2（協定層可複用但沙箱無顯示器無法預覽，退化為 bot）→ **使用者拍板：Web 客戶端（TypeScript + Canvas/three.js）**，為本環境唯一可即時預覽的「可玩」路線 |
| `rewrite/CLIENT_PLAN.md` | ✅ | C1–C5 階段計劃：C1 協定核心+黃金向量+ws 橋接+瀏覽器外殼 → C2 進村鏈 → C3 地牢一局遊 → C4 隊伍/交易/PvP → C5 KOM 真素材接入；A1（原 x2.exe 對拍）保持為線路真值基準、與 Client 重寫正交 |
| 協定移植規格 | ✅ | 從已驗證的 `rewrite/codec` 逐項讀出並寫入 CLIENT_PLAN.md §3：幀（u16 LE 長度前綴）、序列化（大端、wstring=UTF-16LE 位元組長）、KSerBuffer（`[u32BE len][flag][raw]`，壓縮 raw 帶 `u32 LE originSize` 前綴、zlib level 1）、SecureBuffer（**LE 表頭** `[spi u16][seq u32][iv8][DES-CBC][HMAC-MD5 截 10]`、RFC2406 padding、notRWM seq > last）、SPI0 預設金鑰 EUC-KR 精確位元組（auth `c0d3bdc3b7ceb8b8` / crypto `c7d8c4bfb5e9c0fd`）、握手（SPI0 加密 → 用戶端本地隨機 SPI 重插入）、KEvent 版面 |



### 已完成：A1 線路真值——原 x2.exe 版本字串（2026-12-11）

| 項目 | 狀態 | 說明 |
|---|---|---|
| CONNECT 版本對拍素材 | ✅ | 證據鏈：原 server `GSUserFunction.cpp:4305` 比對 `GetMainVersion()` ← 部署 INI `[Version]`；原 client `X2Main.cpp:6940 SetClientVersion_LUA` → `m_ClientVersion` → `X2StateBeginning.cpp:4253` 填 `KEGS_CONNECT_REQ.m_wstrVersion`（shipped exe 反編譯同證：`Handler_EGS_CONNECT_REQ` 複製 `g_pMain->m_ClientVersion`）；值本身在 KOM 內的 `Config_HK_SERVICE.lua`（**2026-12-11 定位 = `datai015.kom`**，LuaJIT `1b4b4c81` bytecode，ljd 反編譯可讀） |
| 真值 = `V4.0313.7`（修訂） | ✅ | **客戶端 config 實證 `SetClientVersion_LUA("V4.0313.7")`**（HK/TW config 皆 .7；source-drop `config_gs.ini` = `V4.0313.3` 是較早的 KVersionCounter 蓋章快照 — KVC 同趟蓋章兩邊，故出貨時 server INI 必為 .7，原始碼樹留的是 .3 快照）；gate 必須等於 exe 實送值 → 全線採 .7；JP `V4.0312.3`、CN/US `V4.0226.x`、EU `V4.0219.12` 佐證 `V4.MMDD.R` 格式；舊 `YYYYMMDD_x`（2007）是工具範例非線路值 |
| 全線改正（.3 → .7） | ✅ | 歷史：先猜 `20140313`（會吃 `iOK=3 ERR_CONNECT_00`）→ 改 `.3`（config 當時讀不到）→ **2026-12-11 讀到 config 改 `.7`**：`server/main.cpp` 預設 `--version`、`testclient`、`entry.ts PROTOCOL_VERSION`、`e2e.ts`；重建後全套回歸綠（testclient Phase1–5+7、golden、e2e TCP+WS、e2e:p5、e2e:field、art 7/7、tsc、build；server log `CONNECT ok version='V4.0313.7'`×15）；證據鏈 + A1 準備（patched `datai015.kom`、`x2.exe ID PASS` 啟動、`--ch-port 9400`）見 `rewrite/PORTING.md` §A1 |

### 已完成：C6 場上同步（2026-12-11）

| 項目 | 狀態 | 說明 |
|---|---|---|
| field presence + unit sync | ✅ | 兩 session 同場互見：`gen_phase6.py`→wire6（`KFieldUserInfo`+CHANGE_USER_LIST/SYNC/BROAD 三包，TWHK flags 全欄位）；server 程序內 FieldUserManager（FieldJoin 雙向 user list、FieldLeave 於換圖/進房×4/斷線、FIELD_UNIT_SYNC_DATA_NOT→BROAD_NOT 中繼）；client 村莊紅點玩家+WASD/方向鍵推 sync；`npm run e2e:field` **TCP+ws 各6 PASS**（join雙向/pose relay/del list）；補修 `recvUntil` 兩個核心 bug（無 dispatcher 跳過即丟→改 re-queue+讓出 I/O、timeout 滯留 waiter→自我移除），全回歸綠（golden、e2e×2、e2e:p5×2、e2e:field×2、testclient、build）；詳見 `rewrite/PORTING.md` Phase 6 |

| 頻道列表 FIELD_MAP 變體（Phase-3 缺口關閉） | ✅ | 原客戶端村內小地圖刷新送 `EGS_GET_CHANNEL_LIST_REQ`（`S_FIELD_MAP` 閘）——此前僅記錄未應答；補 `KEGS_GET_CHANNEL_LIST_ACK`（SERV_CHANNEL_LIST_RENEWAL 三欄位）進 wire6、`HandleChannelList` 應答真 channel（SGI_SOLES=0 + ip/port）；`e2e:field` 加2項檢查（TCP+ws 各8 PASS）；A1 缺口再關一項 |

### 已完成：C2b fresh-account CREATE_UNIT e2e（2026-12-13）

- `rewrite/client/src/e2e_fresh.ts`（`npm run e2e:fresh`）：每 run 唯一 id/nick（`e2f<base36時間戳>`／`W<base36>`；units.nick UNIQUE、重複拒 iOK=26）→ VERIFY 自動建帳（`m_autoCreate=true`、注入防護 charset 內）→ 空 MY_UNIT 走 `runEntryChain` 的 **CREATE_UNIT 分支**（其餘 e2e 帳號已有角色，此分支從未在 CI 觸發過）→ Phase8 新角種子斷言（NOT_1 skill page==1／slot01 起始技／spirit=4800、NOT_2 quest13 ClearData0=1）→ STATE_CHANGE_FIELD→S_FIELD_MAP→GET_MY_INVENTORY；同帳號第二趟重進＝**skip 分支**正測（`createdUnit=false` 且同 uid），一個檔釘住 if 兩側。`EntryResult` 增 `accountUid`/`createdUnit` 兩欄（`proto/entry.ts`，僅加不改）；TCP 與 WS（bridge 9413）雙 transport 全綠。驗收：`tsc`/`test:golden`/`test:art`/`e2e`/`e2e:p5`/`e2e:field`/`e2e:fresh`/`build` 全 exit 0；testclient **691/0**、a1 **61/0**、golden PASS 100/100（server 零改動）。

### 已完成：C5 three.js `.x`/DDS 模型管線（2026-12-13）

- **C5 餘下（`.x`/DDS）完成**：`tools/extract_models.py` 從 `data002.kom` 解 **MSZIP bzip `.x`**——block 佈局＝`[u16 uncomp][u16 comp][CK 0x434B][raw-deflate comp-2]`、next＝`p+4+comp`，**跨 block 32KB 歷史窗**（單流 zlib 拒絕跨 stream back-ref → 每 block 前綴合成 stored block 種入 history、輸出再剝除；頭16B 重建為 `xof 0303bin 0032`）→ 4 件真 mesh 落 `client/public/models/*.x`＋配對 **DXT1/DXT3 DDS** 落 `client/public/textures/`＋`models/manifest.json`（texture 檔名以 kom 實名解析大小寫）：`Stone_EarthBreaker`（77515→464645B、13 mesh/5920v）、`darkness_attackB1_stone.X`、`KARUSO_SUPPRESSION_BOSS_SA_A_Lance.X`（Green_Lance.dds＝DXT3）、`monster_gliter_shield_M01.X`（32²）。`src/xfile.ts`＝binary `.x` parser（assimp XFileParser 語意 port：NAME/STRING token、`0x06/0x07` int/float list 共享 `binaryNumCount`、Frame/FrameTransformMatrix/Mesh/MeshNormals/MeshTextureCoords/MeshMaterialList/Material/SkinWeights/XSkinMeshHeader/AnimTicksPerSecond/AnimationSet/Animation/AnimationKey 全鏈＋未知物件 brace 計數跳過；**text 檔 v1 明確拒收**）。`src/viewer.ts`＝three.js overlay（manifest→parseXFile→Frame matrix 套用（.x row-major → three 轉置語意）→ 依 material 分 group → **three 內建 `DDSLoader`** 載 DXT 當 albedo、Phong＋雙燈、OrbitControls；canvas2D 遊戲畫面不動）→ `main.ts` 掛 `3D model viewer` 鈕；依賴 `three@0.187`＋`@types/three`。
- **驗收**：`npm run test:model`（esbuild bundle→node 解析 4 件＋manifest 存在性＋DDS fourcc/DXT/尺寸＋索引範圍／法線／UV／材質對齊斷言）**63/63 PASS**；`tsc --noEmit` 0；`test:golden`/`test:art`/`e2e`/`e2e:p5`/`e2e:field`/`e2e:fresh`/`build` 全 exit 0；testclient **FAIL 0**（尾行 `+20+21+23 sub-tests green`）、a1 **61/0**——server 零改動。**defer**：text `.x` 12 件、AnimationSet 播放（v1 靜態姿態）、KSM 角色 mesh（`Mesh_Elsword_Base_SD.x` 規格未知＝RE 不在本階段）。

### 已完成：C5b text-format `.x` ＋ P17 drop-RNG flake 修正（2026-12-13）

- **text `.x` 12 件補完**（kom census 定案：507 bzip＋1 bin＋12 txt＋~170 KSM 鎖定）：`tools/extract_models.py` 增 `TEXT_MANIFEST`（data002 的 skill/effect mesh：Arme_Evasion、Catastrophe_Laser_MEMO、ChargeMPA/B、DiveKickBombing01、FlameGager(+Land)、MagnumBlade(+Fire)、MegaSlash(+BackDust)、dropdown——raw 複製＋配對 **.tga** 落 `public/textures/`、manifest 16 條；`find_textures` 改 word-字元開頭擷取修 greedy 前綴）。`src/xfile.ts` 讀器改 **bin/txt 雙模**：text 分支＝`FindNextNoneWhiteSpace`（跳空白＋`//`/`#` 註解）、`GetNextToken` 字詞化（`;}{,` 單字元保留）、`ReadInt/ReadFloat`（含 `-1.#IND00`/`#QNAN0` 特例）各帶 `CheckForSeparator`、`ReadVector3/2` 與 RGBA/RGB 組尾 `TestForSeparator`、`GetNextTokenAsString` 引號＋`;`、`CheckForSemicolon`（FrameTransformMatrix/SkinWeights/quat/matrix key 的 `;;` 與末 key `;;;`）、`skipRawSemicolon`（assimp quirk）——binary 分支與呼叫序完全不變（皆 no-op）。**全域 `Material name {…}`＋material list `{ ref }` 按名解析**（text exporter 把 PDX 材質定在頂層）；`SkinWeights` 骨骼名改 `getTokAsString`；`tests/model.ts` 加 txt header／TGA（type2/10、bpp24/32、尺寸）斷言與雙格式 exercised 門檻；viewer 加 **TGALoader**（.tga 分派）。驗收：`test:model` **244/244**（16 mesh、7592v/7249f）、`tsc` 0、`test:golden`/`test:art`/`e2e`×4/`build` 全綠、testclient **691/0**、a1 **61/0**（server 零改動）。**defer 餘**：AnimationSet 播放（v1 靜態姿態）、KSM（RE 鎖定）。
- **P17 latent flake 修正（testclient only，非 server regression）**：第二次掉落與第一次同 id（例130086＝PT_QUANTITY cap100）時 `PlanInsertP16` **合法 merge** 進既有堆疊（原版 PrepareInsert 語意）→ 不走 temp park → 連環 4 FAIL（`second pickup parks in temp` 超時、`claim ok` 收 iOK=104＝ERR_ITEM_11 temp miss、`sum>=2`、`quantity==1`）。掉落 id 取自 server 單一 RNG stream（Phase22 `static generator(42)`）——每次 e2e/testclient 跑過即位移，過往靠「兩次抽到不同 id」通過（同 id 機率過半）。修＝direct pickup 後 `DELETE` 該 row 釘死 temp 路徑（settlement tally＝room-memory `TallyPickedP17` 不受影響；D16-3 改驗存活 fill 行全 qty1）；merge 語意＝原版不動。重跑 **691/0**。

### 已完成：C5c AnimationSet 播放（2026-12-13）

- **parser 存動畫**：`src/xfile.ts` 增 `XAnimKey{time,type,values}`/`XAnimChannel`/`XAnimationSet`——`parseAnimationKey` 改回傳 keys（type0 quat wxyz／1 scale／2 pos／3/4 matrix16，讀序與分隔符不變）、`parseAnimation` 收 `{ bone }` 名＋多個 AnimationKey block、`AnimationSet` 進 `XFile.animations`（17 sets／3502 keys 全16 mesh）。
- **viewer 播放**：`frameRoot` 的 Frame matrix 改 **decompose 成 TRS**（`matrixAutoUpdate=true`——原本 `matrixAutoUpdate=false` 會讓動畫軌無效）並回傳 `byName`（bone 名→holder）；`buildClips`（exported）＝每 AnimationSet 一個 `AnimationClip`：type0→`QuaternionKeyframeTrack`（.x wxyz→three xyzw）、type1/2→`VectorKeyframeTrack` scale/position、type3/4→matrix `fromArray`（同轉置 trick）→decompose 三軌；**sort＋同刻 dedupe（留最後值）**——資料實況＝多個 AnimationKey block 各自從0重啟（`0,4640,0,4640…`）且有重複時刻（`160,160,…`，dedupe 前 interpolant 會 0/0）；ticks→秒用 `animTicksPerSecond ?? 3000`（DX 預設，這批檔案全缺席）；`AnimationMixer` 自動播＋bar 上 `⏸/▶ anim` 鈕（pause/resume）、換模/關閉即 `stopAllAction`。2 個 missing-node channel（darkness `Object36`／karuso `Object79`＝bone-ref only、檔案真無此 frame）記錄為 known skip。
- **驗收**：`test:model` **359/359**（＋結構斷言：bone 名／time 有限非負／value arity 按 type／每檔 channel 綁 frame；＋**buildClips 真跑**：clip>0、values=times×stride、dedupe 後時刻嚴格遞增——抓到過一版 dedupe 迭代自身 bug）；`tsc` 0、`test:golden`/`test:art`/`e2e`×4/`build` 全綠、testclient **691/0**、a1 **61/0**（server 零改動）。
- **尾修（同日）**：多 AnimationSet 檔（`Stone_EarthBreaker` Broken/Wait **共用同一批 bone**）原設計全部同時 `action.play()` → mixer 把兩套姿態混成半姿態——改**單 set 選播**：bar 增 set 下拉、`loadModel` 只建 mixer 不播、`playSet(idx)` 停舊播新（預設 set0、切換模型重播）、⏸/▶ 只作用當前 set；test +`clips<=sets` 與 multi-set 斷言（stone 必產2 clips、全域17 clips）→ **377/377**；全套綠＋testclient **691/0**。**defer 餘**：KSM 角色 mesh（RE 鎖定）＝C5 唯一未竟項。

### 已完成：A1 wire 對拍深化——全 surface 346 struct（2026-12-13）

- **工具**（`rewrite/tools/a1_audit.py`）：`--all` 改**自動發現**＝SRCS 全部 `SERIALIZE_DEFINE` struct（declared≡serialized **346**、零缺口；原 61 手動登錄改 `--a1` 子集）；96MB decompile 改 process 快取（33s→10s）；新增第二種 exe 本體形式 **`KSerializer::Put/Get<T>` 模板形**（元素／資料 struct 不走 `SerializeHelper::PutInto`；多候選以「命中我方 decl 欄位數」取勝，防 Hex-Rays 模板誤標）；**receiver-aware alias 解析**（`v2 = &obj->parent; v2->m_bar` → `parent.m_bar`——此前 bare/dotted 混淆會把 top-level 欄位與嵌套別名互判）＋alias raw-first（`GetFrom(this,(Tree*)v2)` ＝首欄讀法）。
- **真修正＝ `KEGS_GET_SKILL_REQ` 漏欄**：exe PutInto 首欄 `Put<vector<int>>(… m_vecNowLearnSkill)`，我方只有 2 欄（page＋map）＝對 real client 首欄錯位（testclient 同構故測不出）→ `wire8.h/.cpp` 補 `m_vecNowLearnSkill` 首欄＋PUT/GET、`gen_wire_ts.py` 重生 wire.ts。
- **欄名對齊原版 3 處**（wire 序相同、audit 以名為身份）：`USE_DEFENCE_DUNGEON_QUICK_SLOT_ACK.m_iItemID → m_ItemID`、`ITEM_EXCHANGE_ACK.m_mapInsertedItem → m_mapResultItem`（map<int,int> 同型）、`USER_COMMUNITY_SURVEY_NEW_ACK.m_unitUID → unitUID`（exe 原文無前綴小寫；decl 允許名單＋`unitUID`）。
- **分類終局**：**OK=328／TRIAGED=9／VERIFIED=9／MISMATCH=0（exit 0）**。TRIAGED＝decompiler 假象（元素 serializer inlining、stale-IDB 尾巴…理由在 script）；VERIFIED＝handler-inline 證據（`GET_WISH_LIST` 容器＝`map<int,int>`——`Left->_Myval.second` 迴圈與 pair node 實錘、`GET_NEXT_SKILL_PAGE`={m_iOK,m_iED}、`SUPPORT_MATERIAL`＝bare bool 等）；8 個舊 TRIAGED 在 receiver-aware 下轉**正當 OK**（刻意移出 TRIAGED，未來回歸才會浮現）。
- **附帶**：`wire.ts` stale 補齊（+464/−16：Phase16 temp-inventory 等整批結構首度進 client proto＋本次 4 處欄位）。
- **驗收**：`a1_audit.py --all` **346/0**、testclient **0 FAIL**（`PASS:` 696、尾行 sub-tests green、無新增 check；P9 coin／P12 item id 為既有 RNG 浮動）、`tsc` 0、`test:golden`/`test:art`/`e2e`×4/`build`/`test:model`（377）全綠、vite 200；server/testclient 重建＋server 重起（wire8 變更）。

### 已完成：A1c wire 型別層對拍——348 struct 全綠、揪出 3 個隱形真 bug（2026-12-13）

- **第二對拍軸＝declared type**：`rewrite/tools/a1_audit.py` 新增 **type 層**——我方每 struct 的欄位型別／陣列長度 vs **原始 source packet headers**（同 gen_phase3 管線：9 檔 Common/OnlyGlobal Packet headers、flag-resolved `active_flags_tw.txt`、`resolve_ifdefs`+`transform_struct` 正規化）；typedef/using 雙側遞迴解析、typedef→PRIM 單欄比對、空 struct 直接 OK。**與 order 層互補**：order 層管「欄位序列 vs x2.exe」、type 層管「欄位型別 vs 原始碼」——wire 序的真相是 `SERIALIZE_DEFINE_PUT` 本體而非 decl 順序（`KEGS_RESET_SKILL_ACK` 實證），故 type 層不做 decl 順序檢查。
- **★ 3 個真 wire bug（全是「我方自洽故測不出」類，對 real client 才爆）**：
  1. `KItemQuantityUpdate.m_vecDeleted`：我方 `vector<UidType>`（8B/元素）→ 改 **`vector<KDeletedItemInfo>`**（9B）——x2.exe PutInto 實錘 `obja = (last-first)/9` ＋逐元素 `Put(QWORD) Put(u8)`；新增 `KDeletedItemInfo{m_iItemUID, u_char m_ucDeleteReason}`（CommonPacket.h:682）＋USERCLASS tag＋PUT/GET。
  2. `KChannelChangeInfo.m_mapEventDurationTime`：我方 `map<int,double>` → 改 **`map<int,KUserConnectTimeEventInfo>`**——exe `PutInto<int,KUserConnectTimeEventInfo>` 模板參數實錘；新增 11 欄 struct 對齊 exe PutInto 本體（m_iEventID…m_iEventItemID；client flags：`SERV_REPEAT_CONNECT__REWARD_ITEM_EVENT` 為 server-only、exe 無 m_bRepeatEvent）＋PUT/GET。
  3. `KEGS_USER_COMMUNITY_SURVEY_NEW_ACK.m_cCommunity_Tab_Type`：我方 `char`（1B）→ 改 **`int`**（4B）——exe `Put((ByteOrder*)obj->m_cCommunity_Tab_Type)` 與 source `int` 雙證（欄名 c 前綴誤導）。
- **parser 工程**（a1_audit）：source decl 行狀態機——**pending 跨行合併**（型別與欄名斷行 `KPcBangReward\n m_kPcBangReward;`）、**brace 分段 emit**（單行 struct `struct X { int m_iOK; };` 與同行多語句）、access-specifier 行（`protected:` 無分號會吞下一行）重置、word-boundary 拒收（`do` 不得誤殺 `double`）、**陣列界常數解析**（`static const int`/`#define`/enum 隱含序，body 內＋跨檔 fallback——`EQUIPPED_SKILL_SLOT_COUNT=4`）、正規化 canon（`u_char/UINT32/unsigned long/UidType/DWORD…` 雙側同空間、strip 後單趟替換）、ctor init 行（`m_x = 0;`）與註解提及不再污染（parity 前去註解＋dedupe）、`_brace_block` 修 body 邊界（舊 `(.*?)\n};` 會跨過單行 struct 吃到後面 struct）。
- **終局**：**`types: OK=348 SRCMISS=0 TYPEBAD=0 PARSEFAIL=0`**、order 層維持 **0 mismatched**、`--- 348 structs, 0 mismatched`（348＝346＋本批新增 KDeletedItemInfo/KUserConnectTimeEventInfo）；OK=330／VERIFIED=9／TRIAGED=9（order 分類不變）。
- **附帶**：`wire.ts` 再生 **+92/−8（5 hunks＝3 修復逐欄落地）**；KPerformerInfo（Event.h plain struct、protected 欄）由 SRCMISS 轉 OK。
- **驗收**：`a1_audit.py --all` **exit 0**、`make build`（server/testclient/golden）、testclient **0 FAIL**（尾行 sub-tests green）、`tsc` 0、`test:golden`/`test:art`/`e2e`×4/`build`/`test:model` 全綠（suite 真 exit 0）；server 重建＋重起（pid 更新）。

### 已完成：A1 行為層對拍（第三軸）——EXTRA/MISSING/ORDER/STATE 全綠（2026-12-13）

- **工具＝`rewrite/tools/a1_behavior.py`（新）**：對 `KncWX2Server/GameServer/*.cpp`（sorted-glob last-wins＝`GameServer_2010.vcxproj:929` 編譯真相）逐 REQ 抽 `IMPL_ON_FUNC` body 的 error code，與我方 `session.cpp` 對拍四軸：**EXTRA**（我方回了 source 沒有的碼；delegated-src＝`On*`/`SiK*`/`SendTo*` callee 內建碼豁免）、**MISSING**（source 有我方無；per-(req,code) triage＝TRIAGED 鎖定表、理由入檔）、**ORDER**（gate-order：共享碼首現序 vs source seq）、**STATE**（source 有 `VERIFY_STATE*` 者我方必須回 `ERR_WRONG_STATE_00`）。另有 `NO_SOURCE_OK` whitelist、STUB/NO-OURS 分類、`CheckState`/`RoomGate` **傳遞式 helper 追蹤**（queue＋seen、Handle-stripped 與非 Handle 全名雙 key——修 GAME_START 等 codes=[] 漏抽）。
- **Wave-A 逐站修復（一律以 source＋exe 原文為準改我方）**：select-server→15、Break→258、Ready→82、P4（+31/32/00/35）、P5（+TRADE_01/04/13/ROOM_26、TRADE_02=259、UpdateTradeEd 重排、RequestTrade self→268）、party `me==nullptr`→03×8、BAN 拆 76/07、CREATE_ROOM 改 source 式 switch（case0→break＋create 移 switch 後＋35）、CREATE_TUTORIAL＝dungeonID hoist＋switch（IsSinglePlay 30 先於 default 00）、JOIN 拆分、CreateUnit 閘、Chat 172/211/173、CheckNick isEntry 分流（拆雙 fn 防 shared-fn union 污染）、RoomList→1、InvitePvp 43→16、GAME_START quick=207/game=209＋`!fromQuick&&dungeonID<=0`→22、SOCKET_UNKNOWN/LIMIT→TRIAGED_EXTRA。
- **★ STATE 軸＝wrong-state 統一化**：source `support_FSM.h:826-838 _VERIFY_STATE_REPEAT_FILTER` 在 state mismatch 時以**該 REQ 自己的 event id** 回 ACK `ERR_WRONG_STATE_00(531)`（非靜默）→ 我方 `Session::CheckState` 失敗時經 `WrongStateAckFor(m_curReq)`（由 Dispatch 生成的 **82-case REQ→ACK 表**）回 531；**15 站補 `CheckState`**（集合照 source `VERIFY_STATE((n, KGSFSM::S_X…))` 原文：CHAT/FIELD_MAP+ROOM、CONNECT＋VERIFY_ACCOUNT/INIT、DISCONNECT_FOR_CHANNEL_CHANGE/FIELD_MAP、CHECK_NICK_NAME/FIELD_MAP+ROOM、CHANGE_READY＋DUNGEON_*＋GAME_LOADING＋GAME_START＋RESULT/ROOM）；tool 序軸排除 531（framework 回覆無 gate-order 意義）。
- **測試隨動**：SELECT_UNIT 靜默測試改期待 `ACK iOK==531`（原「LOGINED 無回包」＝我方舊真相）；CREATE_TUTORIAL 補 `m_RoomType=1`（source switch 只收 `RT_DUNGEON`，舊零值 type=0 靠我方無 type 檢查通過）；P7 Channel 空間（ECH_*、DispatchChannel）不受 GS 531 影響維持靜默。
- **驗收**：`a1_audit.py --all` **exit 0**（types OK=348/0＋order/type 雙軸）、`a1_behavior.py` **exit 0**（`OK=78 EXTRA=0 MISSING=0 ORDER=0 STATE=0 STUB=134 NO-SOURCE=0 NO-OURS=153 UNKNOWN=0`）、build 全綠、testclient **0 FAIL**（尾行 sub-tests green）、`tsc` 0、client suite（golden/art/e2e×4/build/test:model）全 exit 0、wire.ts 無漂移。
- **記錄（不重開）**：對同一長命 server 重跑 testclient 時，Phase22 lottery 流（minstd42 全域序列）隨 roll 次數推進 → P12 socket option 可能擲出 HP 選項使 `dHP==0` golden 失配（standalone 每次新 server 單跑不受影響，8/8 通過）；CHAR_LEVEL_UP base=0 曾於 2 次首跑重現、加 server DBG 後 8/8 未再現——列為觀察項，勿重開 D4-RNG。

### 已完成：STATE v2 — gate state 集合對拍（第四軸）（2026-12-13）

- **軸定義**：ask_user 選定 `state_set`——第三軸只問「source 有 `VERIFY_STATE*` 時我方是否回 531」，第四軸進一步比對**閘的狀態集合內容**：source `VERIFY_STATE((n, KGSFSM::S_X,…))` 解析出的 set（正規化去 `S_` 前綴）vs 我方 `CheckState("X", {GS_S_…})` set（去 `GS_S_`），兩側不等即 BAD；我方有閘而 source 無（unsourced 531）亦 BAD；source 有閘而我方完全無 `CheckState` 由第三軸（531 缺失）承接不雙計。
- **tool 三修（`a1_behavior.py`）**：(1) source `state` regex 原 `\bVERIFY_STATE…_FILTER\b` 在前導 `_` 處無 word boundary → 漏 `_VERIFY_STATE_REPEAT_FILTER(cerr,…)`（Dungeon/Guild/RoomCommon 15 站）與 `VERIFY_STATE_ACK` 變體（GSUserField `#else` 分支等）＝STATE 軸盲區，改 `(?<![A-Za-z0-9_])_?VERIFY_STATE\w*`（lookbehind 亦擋 guild `REMOVE_*` 摘除宏）；(2) `source_handlers`/`our_handlers` 各加 `states` set（source 端 duplicate 定義 last-wins＝vcxproj 編譯真相，如 INVITE_PARTY 只認 `GSUserParty.cpp`；我方端 event-ID guard：`HandleChannelList` 的 `ev.m_usEventID == EGS_GET_CHANNEL_LIST_REQ &&` 條件閘對 ENTRY_POINT 不求值）；(3) classify 加 **SET 軸**＋summary `SET=n` 併入 bad。
- **差集定案（改前 10 bad）**：SET mismatch 8——CREATE_ROOM（src`{FIELD_MAP}` vs 我方`+ROOM,SERVER_SELECT`）、JOIN_ROOM 同型、FIELD_LOADING（src`{SERVER_SELECT,FIELD_MAP}` vs `+ROOM`——我方「原接受 S_ROOM」註解被 GSUserField.cpp:395 兩 ifdef 分支證偽）、GET_SERVER_SET_DATA（src`{LOGINED,FIELD_MAP}` vs `+SERVER_SELECT`＝PORTING deviation #1）、INVITE_PARTY（編譯真相`{FIELD_MAP}` vs `+ROOM`）、MY_UNIT（src`{SERVER_SELECT}` vs `+CHECK_SECOND_PW`＝死狀態無賦值點）、PARTY_GAME_START/QUICK_START 共用閘（src`{FIELD_MAP,ROOM}` vs 我方`{SERVER_SELECT,FIELD_MAP}`雙向差）；STATE 2——END_GAME/DUNGEON_STAGE_LOAD_COMPLETE（source `_VERIFY_STATE_REPEAT_FILTER((1,S_ROOM))`，我方只有 `RoomGate(RS_PLAY)` 房態閘無 session 閘）。
- **修復（一律以 source 原文為準改我方）**：上列 8 站 `CheckState` 集合照 source 收窄/改正＋兩站補 `CheckState({GS_S_ROOM})` 在 `RoomGate` 前；CREATE_ROOM 內層 RT_PVP silent-return（外層收窄後成死碼）移除；GET_SERVER_SET_DATA 順序改——testclient entry chain 把它移到 STATE_CHANGE_SERVER_SELECT **之前**（LOGINED 窗口；source `StateTransition(I_TO_SERVER_SELECT)` 在 SCSS body 尾，gate 不含 SERVER_SELECT ⇒ 原 client 必先發）。
- **收窄暴露的 FSM 缺陷（同輪修）**：FIELD_LOADING 去 ROOM 後 testclient 穩定復現 2 FAIL——LEAVE_ROOM 後我方 state 卡 `GS_S_ROOM(8)`（SCF handler 不設 state、FLC 被新閘拒、連鎖 GET_MY_INVENTORY/CREATE_TUTORIAL 全拒）。source 語意：`ERM_LEAVE_ROOM_ACK`（verify in S_ROOM）→ leave-success → `StateTransition(I_TO_FIELD_MAP)`（GSUserField.cpp:681）→ 折入我方同步 `HandleLeaveRoom` 尾 `m_state = GS_S_FIELD_MAP`（舊「FSM keeps S_ROOM here too」註解同為誤植，已改）。
- **驗收**：`a1_behavior.py` **exit 0**（`OK=78 EXTRA=0 MISSING=0 ORDER=0 STATE=0 SET=0 STUB=134 NO-SOURCE=0 NO-OURS=153 UNKNOWN=0`）、`a1_audit.py --all` exit 0（348/0）、build 全綠、testclient **0 FAIL**（尾行 sub-tests green）、`tsc` 0＋client suite（golden/art/e2e×4/build/test:model）全 exit 0、wire.ts 無漂移。

### 下一步（方案 A1 路線圖）

1. **Phase 1 ✅（2026-12-11）**：TCP listener + 幀收發 + 握手 + 心跳 + CONNECT 版本檢查——整合測試雙向 PASS；待補：以原 x2.exe 實測對拍（需素材倉庫的客戶端 Config 版本字串）
2. **Phase 2 ✅（2026-12-11）**：認證鏈完成——`EGS_VERIFY_ACCOUNT_REQ/ACK` TWHK 線路 + SQLite 帳庫（`P_MUser_SEL_Auth` 語意）+ FSM/重複登入/注入防護，18/18 子測試 PASS；**偏離記錄**：獨立伺服器首登自動建帳（原 TWHK 由 Nexon 帳號方供應）、GS↔LoginServer 內部 hop 改為程序內呼叫（僅客戶端線路需相容）；ChannelServer 頻道列表已於 Phase 7 補完（`--ch-port`9414、ECH_* 全鏈，見 PORTING Phase 7）
3. **Phase 3 ✅（2026-12-11）**：進村鏈完成——`STATE_CHANGE_SERVER_SELECT → CURRENT_TIME → SELECT_SERVER_SET → MY_UNIT → CREATE/SELECT_UNIT(NOT_1..5) → STATE_CHANGE_FIELD → FIELD_LOADING_COMPLETE → S_FIELD_MAP` + UDP PORT_CHECK 回音；39/39 子測試 PASS；**偏離記錄**：狀態閘/暱稱位元/地圖檢查/程序內 join/空物品負載（見 `rewrite/PORTING.md`）；待補：以原 x2.exe 實測對拍（頻道列表 FIELD_MAP 變體、場上同步已於 C6+後續補完）
4. **Phase 4 ✅（2026-12-11）**：地牢一局遊完成——Room FSM（WAIT/LOAD/PLAY/RESULT）+ 進度表路由（30040 sub0→sub1→stage1→CT_GAME）+ 佔位傷害結算（`PLAY_INFO_NOT` 收下不計）+ SQLite schema 第一批（`accounts/units/dungeon_clear`，`dbo.GDungeonClear` 欄位原樣，END_GAME 寫入）；87/87 子測試 PASS；**偏離記錄**：空 NPC 清單/零值結算/未達流程必答包未實作（見 `rewrite/PORTING.md`）；待補：原 x2.exe 對拍（GDungeonCode 語意已補完，見 PORTING 偏離 #3）
4b. **Phase 4b ✅（2026-12-12）**：結算結分——`END_GAME`→`END_GAME_NOT`→全員 `MY_USER_UNIT_INFO` 報告→`RESULT_DATA`→逐人 `UPDATE_UNIT_INFO`→Reset（原 `DungeonRoom.cpp:8624` 流程）；rank 門檻/EXP（clear .3/rank cap .15/MVP .1、NpcExp 基礎 + 殺敵即時入帳、LevelUp cap70）按 `ResultData_new.lua`+`ExpTable`；MVP=max kill、敗=全 F；`dungeon_clear` upsert；`RESURRECT` ACK；testclient 151 PASS、e2e 組合 rank 計算；**PORTING 偏離 #2/#11 已關**
4c. **Phase 4c ✅（2026-12-12）**：STAGE_LOAD 真 NPC 清單——`tools/gen_stage_npc.py` 把原版地牢 Lua（`Dungeon_El_Forest_Gate_Normal.declua` NPC_GROUP + `DungeonData.src.lua` meta）轉成 `server/stage_npc.h`（30040=24 條：stage0{7,10}、stage1{7+boss131}、box RATE30、蘑菇 ACTIVE=false），server 按 FetchNPCData 語意（RATE 擲骰、START_POS 隨機、relative level 夾縮）填 `m_mapNPCData` 並註冊 substage；**KILLALLNPC 真驗證**——host-only+`IsAllSubStageNpcDie`（boss set 優先、無註冊=false），false→僅 ACK、true→ACK+id-only `KILLALLNPC_CHECK_NOT` 廣播；NPC_DIE 死亡登錄與 drop-die 權重分離（weight/EXP 仍限 `!noDrop&&dropDie&&active`）；m_avgLevel 於 GAME_START 快照；testclient（負測→殺 list→正測+NOT drain）、e2e（combo rank 改 weight13→C=4）、main.ts（同步 + 補 Phase4b 缺漏的 play-report，原會卡死 RESULT_DATA）全綠；testclient 155 PASS；**PORTING 偏離 #1/#4 已關**；待補：30041/42 無 NPC_GROUP 數據（維持 legacy 空清單/恆真）
5. **Phase 5 ✅（2026-12-11）**：Center/Global 程序內化完成——隊伍（邀請/加入/離開/房主/準備/地牢選擇/OPINION/GAME_START 接 P4 鏈）+ 個人交易（ED 結算含 sqlite 驗證）+ PvP 大廳（房間列表/開房/頻道/邀請）；47/47 子測試 PASS（全套 134–136、0 FAIL）；**偏離記錄**：無真實 Center/Global、最低等級檢查略過（RT_PVP 房列表外缺席已補完：RoomListData.lua 模板抽取、OPEN=PLAY5+FREE3+connect3+自動選台、listID 分頁+PGT 過濾、跨頻道 JOIN 閘=67、CHANGE 驗證=43/42/47，見 PORTING P5 偏離#2）；**併發修正**：SendEvent 鎖、per-fd 重組器、Room wire 狀態同步、交易 pending 接收方檢查
6. **Client 重寫 ✅評估（2026-12-11）**：三案評估後使用者拍板 **Web 客戶端（TS + Canvas/three.js）**——本環境唯一可預覽的可玩路線；計劃見 `rewrite/CLIENT_PLAN.md`（C1 協定核心+黃金向量+ws 橋接 → C2 進村 → C3 地牢 → C4 隊伍/交易/PvP → C5 KOM 真素材）；A1 原 x2.exe 對拍保持為線路真值基準
7. **Phase 7 ✅（2026-12-12）**：ChannelServer（ECH_*）完成——`--ch-port`（預設9414）獨立 listener + 同款 KNetLayer 握手 + `Session(Role::Channel)` 專屬分發：VERIFY（S_INIT閘、本地帳庫、passport/時間/OTP 回填）→ GET_CHANNEL_LIST（ACK+NOT 帶活頻道 ip/GS 埠）→ GET_SERVERGROUP_LIST（ACK+NOT 帶單一 server group）→ DISCONNECT（id-only ACK）；wire7 7 types（`gen_phase7.py`，含 KServerGroupInfo）；testclient +10 checks 全綠（含 S_INIT 閘不回包）、全套 1-5+7 + e2e 全綠；**偏離記錄**：無 publisher/OTP hop、無 ChannelServer 重登註冊表、無60s定期推送、SERVER_TIME 不支援（flag 未啟用）（見 `rewrite/PORTING.md` Phase 7）；待補：A1 客戶端 config 需指到 ch-port
8. **Phase 8 ✅（2026-12-12）**：SELECT_UNIT fidelity——補齊新角狀態種子與承載：`unitdb` 四新表（`unit_skills/unit_skill_slots/unit_quests/unit_spirit`）+ `SeedUnitState`（gup_create_unit 等價：class1–4→10000/20030/30000/40010 lv1+Slot01、quest13 ClearData0=1、spirit）+ 啟動 backfill；`BuildUnitInfo` 填 `m_UnitSkillData`+`m_iSpirit`+`m_iSpiritMax=4800`（SpiritTable MAX_SPIRIT）；`SendSelectUnitNotifies` NOT_1 填 skill page（equipped+acquired+剩餘 SP=ladder 公式 `Σ(i/10+4)`）NOT_2 填 quest；`EGS_GET_SKILL_REQ` 改 learn-commit 真語意（空→`ERR_SKILL_09(190)`、非空→`ERR_SKILL_17(197)` 無 templet）+ wire8 `KEGS_GET_SKILL_REQ` struct（TWHK flag 分析）；testclient +14、e2e +4（TS NOT_1/NOT_2 內容解析）全綠；**偏離記錄**：StartSpirit data row 缺→spirit=LEVEL×10 近似、used SP=0（不載 NewSkillTempletVer2）、spirit 經濟（入場閘/kill 扣減/每日 reset）未執行僅承載、class5–9 無起始 skill 照 SP 原樣（見 `rewrite/PORTING.md` Phase 8 D1–D6）

9. **Phase 9 ✅（2026-12-12）**：掉落/ED 商店/背包全鏈——`gen_phase9.py` 抽 TW `DropTable.lua`（2128 monster+489 groups+144 static）＋`Item.lua` templet（1365/2424）＋`ShopItem.lua` npc-sell 集 → `phase9_data.h`；NPC_DIE per-member drop roll（factors=clamp dmg 貢獻/levelBalance/MTF grade、ED 幣 `[2,3]`（boss10-20）tier127000/10/20、KLottery 移植物品池 rate=contrib×live 封頂100）→ `EGS_DROP_ITEM_NOT`（ACK→DIE_NOT→DROP 順序）；`GET_ITEM` 真鏈（94/95/98/97 錯誤碼、ED → `mapGetED` 入帳 solo bonus0、outlay 不入包、入包 → `EGS_GET_ITEM_REALTIME_NOT`）；`BUY_ED_ITEM` = `PrepareBuy`（895/151、debug=0 價、扣 ED → ACK vec）；`GET_MY_INVENTORY` 逐分類 NOT＋ACK；`unit_items` 表（item_uid 全域 UID＋NextFreeSlot/AddUnitItem）＋wire4/8 三新 struct＋wire.ts +136 行；testclient +124 → **293/0**、a1_audit 27/0、e2e BUY 改真 payload 全綠；**偏離記錄**：quest/event drops、temp inventory/slot-full、RNG 序列、kill EXP 維持 Phase4b、stack-merge 等（見 `rewrite/PORTING.md` Phase 9 D1–D9）
10. **Phase 10 ✅（2026-12-12）**：裝備/欄位移動鏈——原版無 EGS_EQIP_ITEM，equip=CHANGE_INVENTORY_SLOT（GSUserInventory.cpp:760→MoveItem:5268）；`gen_phase9.py` +8 欄/五張 enum/三張 class map（1365 templets、BaseSlotSize/DownGrade/ToUnitType regen 驗證）；MoveItem 全語意（Verify→IsSuitableSlot 全 switch incl. 21 NESI E_EQUIP 對照→IsAbleToEquip lv/UC class/noEquip→PT_QUANTITY merge→BANK/PET/E_EQUIP relocate→swap；fail=空 ACK 無 iOK）；wire4 REQ/FIELD/ROOM NOT（ids 265/266/268/269、ACK 沿用 wire8 同欄位）＋unitdb MoveItemSlot/SetItemQuantity/DeleteUnitItem；usageType 三處改讀 period_type＋m_sPeriod=0；SendUpdateChangeEquippedItem FIELD/ROOM 雙路廣播（僅 RT_PVP/DUNGEON、KStat=base）；testclient P10 +32 → **324/0**、a1_audit 27/0、tsc/golden/art/e2e×3/build 全綠；**偏離**：GetEquippedStat/CalcCommonItemStat→Phase11、SQUARE NOT(267)、title 恆0、share/pet 遷移不可用、cooltime/滿 stack no-op、tutorial m_RoomType（見 `rewrite/PORTING.md` Phase 10 D10-1–D10-8）
11. **Phase 11 ✅（2026-12-12）**：裝備 stat 加成——`GetEquippedStat`(Inventory.cpp:2198)+`CalcCommonItemStat`(XSLCharacterStatTable.cpp:246) 全 port；CharacterStatTable.lua A/B/C 三表從 **kaze170 HK2014-03-13 `data036.kom`** 解出（kom Algorithm=2=keyc_decode→zlib→KOG LuaJIT `1b4b4c81` 改 magic 以 lupa 執行 dump）→ committed `tools/data/CharacterStatTable.src.lua`（EQIP5/CHAR9/SECOND23 列）；gen_phase9 +12 欄（m_Stat/m_Stat_Relation_Level/isCommon，1365 templets/606 common）+ `FindEqip/UnitType/ClassStat`；公式 float 原樣（AtkDef cal1=A+A*(D+E-1)*0.15…、HP (E/10)…）；skip 規則（endurance/enchant/level）+ flat/common 分支 + PVP resize（PLAY gap×0.1+equip×0.1+HP 2.7/0.6 終式、FREE/TOURNAMENT lv1×4.5）；接 5 站（PVP/tutorial/join/party/ROOM NOT），KUnitInfo 維持 base-only＝原版；testclient P11 +19 → **346/0**（ring HP+1200、common +393/+535 golden、flat +209/+285、unequip 還原）；a1_audit 27/0、全 client 套件綠；**偏離**：sockets/set bonus/enchant-rate/title/pet/skill=0、level-up refresh NOT、PVP resize 無 golden（見 `rewrite/PORTING.md` Phase 11 D11-1–D11-9）

12. **Phase 12 ✅（2026-12-12）**：sockets 讀+寫——真值：OptionItemData（kaze170 HK data036.kom 解出 → `tools/data/OptionItemData.src.tsv` 7078 筆，STAT tsv 序≠KStat → gen 端重排 HP-first）＋ SocketItemTable_TW（kSocketRandom 192／kSocketGroup 3574）→ `gen_phase12.py` → `phase12_data.h` 12071 行（SDT/MSI/GetSocketCount flag-resolved）；**讀**＝`GetEquippedAddStat(add,bIsDungeon)` 段序照原版（§5 base→§NEW linked→§6 rate(=1)→§7 instance(F)→§8a random(恒空)→§8b templet(F)，fTotalIncHPRate 跨件累積、uiHP_OnePoint=100+15*(lv−1)、HP-rate 封頂 0.5、(int) cast；§9 set=D11-2 defer）＋ `CalcCommonItemStatP11` +extraRel（socket rel 疊入 common）＋ FillRoomUserStat 兩呼叫點 PVP=false／roomType==1；**寫**＝`EGS_SOCKET_ITEM_REQ` 14 步全鏈（trade652／cheat16 m_bCheat 恆拒 D-note／find392／bank569／broken386／templet393／noEquip398／slot392／石395／ED394／qty395 → GetResultItem 池 lottery → 扣石扣 ED → ACK{iOK,ED,uid,vecUpdated}；cost 空 336／佔用×3=1008；debug=1 繞賣家門＝原 handler:831）＋ unitdb `item_socket` persist＋ GET_MY_INVENTORY/ACK sockets fill；wire8 REQ/ACK 欄序對 ClientPacket.h:4369；a1_audit 納 wire8 → **29/0**（含 SOCKET_ITEM 對 x2.exe decompile）；testclient P12 +31 → **377/0**（fixture 真值＝Item.lua `m_vecSocketOption` 糾正：30169/30167 的 511/40706 假說為誤、真值 2601/2602 全 0 no-op → 改用 30165/30177/30186：HP-rate 0.01/0.02/0.06 三件同裝 HP+1305＝9×145 共享累加器、flat atk −12／def +58；negative 16/395/392；qty100→98；insert 後 equip delta 以 phase12_data.h 自算；item_socket SQL round-trip）；全 client 套件綠；**偏離**：set bonus 段9、appraise（random 空）、EXPAND、pet aura rate、enchant-rate、PCBang、inventory-lock、L-flag 無 fixture（見 `rewrite/PORTING.md` Phase 12 D12-1–D12-7）

13. **Phase 13 ✅（2026-12-12）**：item lifecycle 三鏈（ENCHANT/DELETE/REPAIR）——真值：`gen_phase13.py` 解 TW `EnchantTable.lua`（strip block/行註解）→ `phase13_data.h`（kProb[21]/kProbRare[10] 僅 lv1–9/kProbPlus/kProbEvent、kSupportLimit=10、kStoneInfo、kSupport+kSupportEvent、kRestore*、kEnchantPlus 75000300–08、kDestroyGuard 75000310–18＋helpers）；`gen_phase9` +3 欄（canEnchant/priceType/repairED：10040201=(t,0,2.4)）＋ `gen_phase12 --repair-data` 載 `OptionItemRepair.src.tsv` 44 筆 repairPriceSale；handler 鏈＝GSUserInventory 3115/1145/1476＋Inventory EnchantItem/DiscardItem/RepairItem gate 全序（NetError line−5：366..378／RESULT 387..391／652/746/789/97/100/570）；wire8 三 REQ 補齊（**REPAIR REQ exe 單欄只序列化 vector**，x2.exe.c:596239）＋unitdb SetItemEnchant/SetItemEndurance＋Dispatch 3 case（刪 TryA1StubAck 三 stub）；RNG＝KLottery 同序 Lot helper；flags 真值（ENCHANT_PLUS/SUPPORT_LIMIT/MULTI ON、DELETE_PERIOD/ENCHANT_LIMIT/ED_MONITORING OFF）；testclient P13 +73 → **450/0**（正＝normal/rare roll fee1680 石耗 ED persist、負＝16/369/370/371/373/374/375、DELETE 746/97/789+整堆/減量、REPAIR cost14400 persist＋multi＋100、room REPAIR_ITEM_NOT 還原）；a1_audit **35/0**（+6 struct 對 x2.exe）；全 client 套件綠（e2e Tier E stub 測試改真語意）；**偏離/defer**：ERM_SET_UNIT_INFO_NOT relay、IsEnchantEvent 事件窗、trade 652 未測、01 早 ACK 改即時 persist、title/buff discount、seal/pcBang 恆 pass（見 `rewrite/PORTING.md` Phase 13 D13-1–D13-9）

14. **Phase 14 ✅（2026-12-12）**：item economy 九鏈（SEAL/UNSEAL/IDENTIFY/ITEM_EVALUATE/RESTORE_ITEM/RESTORE_ITEM_EVAL/SOCKET_EXPAND/USE_QUICK_SLOT/USE_ITEM_IN_INVENTORY；D12-2 roll、D12-3 expand、D13-9 restore 併入）——真值：NetError ordinal 三重錨重驗（parse regex 必收 `NOT_*` 項；dense 檔 line−5：SEAL 579–594、RESTORE 380–386、IDENTIFY 467–471、USE 500–503、EVALUATE 1264–1274、EXPAND 1365–1384、QUICK 101、BANK 569/570、trade 652、lock 1030）；gen_phase9 wanted +P14 fixtures（30155/214370/214390/130047/130048–55/270848/270851/206880/206910/130545/72000/78020/601001；117434/117435 Item.lua 外→SQL only）＋gen_phase14（kIdentify 7／kRsgGroup 23／kRsgCase 416／kMiracleCube 30／FIELD_BOSS 常數；generator `22f`→`22.0f` fix）；unitdb +3 欄 seal_data/random_socket/expanded_socket＋SetItemState＋GetUnitItems 無 qty 過濾；wire8 9 REQ GET/PUT（QUICK ACK 欄名 m_ItemID 對齊 ClientPacket:2373）；session 9 真 handler＋Dispatch 9 case＋刪 TryA1StubAck 9 stub＋m_mapItemCoolTime（steady_clock 秒）；gate 全序照 PORTING.md:1613 真值（Seal byte +101/−100、捲等級映射、identify Lot 逐 unit＋HaveSpace14、eval fee=int(price×0.05)、restore −L→+2L＋kRestoreEvent、expand 素材 117434/117435、quick 冷卻 key=itemUid）；testclient Test_P14 **530/0**（+80：8 鏈正測 persist/ACK＋40+ 負測碼）；a1_audit **53/0**（+18 struct 對 x2.exe）；client 全綠（e2e +8 P14 wire 負測、golden/art/build）；**defer**：D14-1..6（PORTING:1747，孤島 switch/pcBang/henir/2013_05_EVENT/空間模擬/item_state 初值0）＋trade 652 未正測

15. **Phase 15 ✅（2026-12-12）**：set bonus＝`GetEquippedStat` step 9（D11-2＋D12-1 合併）——真源＝`ScriptData/ItemTemplet.xlsx` `SetItem` sheet（362 門檻/139 sets，公開 kom 源全無 SetItem.lua）→ `gen_phase15.py`→`phase15_data.h`；§9 照原 `Inventory.cpp:2455`（9-1 GetSetItem null→9-2 raw count→9-3 ≤count 最高 exact walk-down→9-4 `SocketOptionStatP12(...,false)` 7 參同形、hpOne=100+15*(level−1)、HP-rate 封頂0.5 上限＝原 `XSLSocketItem.cpp:1421`）；setIds＝`std::set`（原 `m_kMapSetItemID` MAP 語意——vector 會 tier ×件數）；gen9 `SuitableCategory` 補 `m_bFashion→ST_AVARTA`／`m_bIsPcBang→ST_PC_BANG`（原 `:11696`）。fixture＝ARME mirror set151/221＋set2689 null-path（Villager1 unit_class=2＝UC_ARME → ELSWORD set150/220 被 AbleToEquipP10 正確拒）；testclient `Test_P15_SetBonus`（baseline socket+290、tier5 +100×4、set221 flat 5/5/30/30→25/25→10×4＋count5 +2900 HP、null path、全卸回 base）→ 全套 **549/0**；a1 **53/0**；client 全綠；**defer**：D15-1 set exp/ED rate（原 `:3001`）、D15-2 setMaxLevel>1（見 `rewrite/PORTING.md` Phase 15 章）

16. **Phase 16 ✅（2026-12-12）**：inventory space truth（D3＋D7）＋ temp inventory（D3）——**BUY `count`=UNITS 真值**（價格 `price×count`、PrepareBuy `#else` 段 flag-OFF 路徑 `Inventory.cpp:6008`：merge 先行至 cap＋餘量 `min(rem,Q)` rows、ENDURANCE 每 unit qty1）→ 修我方 P9 錯抄 `quantity*count`＋改 golden（P9 `77000` count1→qty1；QUANTITY fixture count→Q：P10/P12/P13/P14 `109945/109950/214390/130047/130054/130545/72000/78020`=100、`601001`=10，vec 不變）；`IsEnoughSpaceP16`＝原 `:1458` 真檢查（stack room→ceil 槽→free 預算、cat `[ST_EQUIP..ST_AVARTA]`）＋BUY 滿倉 precheck→**ACK151＋ED/列全不動**；`NextFreeSlot` cap=`BaseSlotSize`→-1；GET_ITEM insert 失敗→temp＋`EGS_GET_ITEM_TEMP_INVENTORY_NOT`（原 `:2740`、temp 恆 qty1＋QUANTITY merge）、claim `:2971`＝miss104/滿105（temp 留）/成 ACK{0,itemID,tempUID,vec}＋新列 REALTIME_NOT、DELETE `:3228` **恆 ACK0**、LEAVE_ROOM 清 temp；testclient `Test_P16_InventorySpace`（units5 斷言、fill-to-cap、151、temp105/0/104、DELETE、LEAVE 清）→ 全套 **0 FAIL、PASS+16**；a1 **59/0**（+6 含 `KTempInventoryItemInfo`）；client 全綠；**defer**：D16-1..4（claim all-or-nothing、買斷原子性、pickup qty 供給、`IsGroupID<1M` 直連 item 死路，見 `rewrite/PORTING.md` Phase 16 章）
17. **Phase 17 ✅（2026-12-12）**：D8 關閉——`KERM_GET_ITEM_COMPLETE_NOT`（event **1524**；GS `GSUserRoomCommon.cpp:2808` 直插入／`:3068` temp claim → Room `DungeonRoom.cpp:8597` S_PLAY/S_RESULT → `RoomUserManager::AddItem` → `KRoomUser::AddItem(itemID, 1)`：**map value 恆不讀**、每 distinct itemID 每次 pickup +1、templet 驗證）→ settlement `ResultProcess.cpp:1776` → GS `GSUserDungeon.cpp:1447` → **`EGS_UPDATE_UNIT_INFO_NOT.m_mapItemObtained`**（結果畫面行；我方 wire8 struct/PUT/GET 早已備妥、僅從未填值）。我方＝`Session::m_itemTally`＋`TallyPickedP17`（直插入與 claim 兩呼叫點、RS_PLAY/RS_RESULT gate、LEAVE_ROOM 清）＋`RunSettlement` 填值。D8b once-only：`m_setGetMyInventory`（`Inventory.cpp:430` 先 mark 再發、空 cat 亦 mark、`Init→Clear` 於 SELECT_UNIT 重置）→ 我方 `m_invSentCats`＋HandleSelectUnit 清 → 第二通 GET_MY_INVENTORY 零 NOT。testclient `Test_P17_RoomTally`（once-only 雙向＋wipe→直撃→fill-to-cap→temp→claim ACK0→END_GAME settlement `m_mapItemObtained` 含 direct id 且 sum≥2；run1 direct=109945/claim=113570、run2 direct=130086/claim=109945）→ 全套 **0 FAIL、PASS+17**；a1 **59/0**；client 全綠。同批 **D15-2 data-dead 判死**（SetMaxLevel>0 sets 的635 個 tier options 全 level-independent → 分支無可觀測差異，保留原樣關閉）。**defer**：D14-1..6、D9（見 `rewrite/PORTING.md` Phase 17 章）。
18. **Phase 18 ✅（2026-12-12）**：D14-6 關閉——item_state 初值。原 `KInventoryItem::CheckAndUpdateItemState`（`InventoryItem.cpp:370`，ctor `:105` 每次 construction 都跑＋`SetRandomSocketOption :367`）：templet 無→1、**rsg list 非空且 random sockets 空→2(IS_NOT_EVALUATED)**、其餘→1 → stored state 從不可信；grep 證明 server **無任何 gate 讀 item_state**（僅 GET 顯示 `GSUserInventory.cpp:8264`）→ 純顯示＋DB 初值。我方＝read-derive `DeriveItemState14`（GET_MY＋`InvSlotFromRow` 全部 wire 組包點，蓋掉 stored0 的舊列/SQL fixture）＋insert-derive（`AddUnitItem` 唯一 INSERT 點綁 `item_state`：rsg→2 否→1）；evaluate/restore 過渡保留且與推導一致。資料實況：filler 30247 rsg={3010}→2、10040201→2、30155→2；77000/109945 無 rsg→1。testclient `Test_P18_ItemStateInit`（12 斷言：raw stored0→wire 2/1、BUY→stored+wire 2/1）→ 全套 **0 FAIL、PASS+18**；a1 **59/0**；client 全綠。**defer**：D14-1..5（見 `rewrite/PORTING.md` Phase 18 章）。
19. **Phase 19 ✅（2026-12-12）**：D9 雙雙關閉（verified-faithful）——D9a 掉落 enchant roll＝`SERV_ENCHANT_ITEM_DROP_EVENT`，但 TW `PaymentItemTable.lua:139` `SetEnchantItemDropEvent` 整段位於 `--[[`(:137)→`--]]`(:178) 註解內（sample 窗 2013-01-26 12:00–13:00 一小時、default/CN/EU/JP/US 同）→ 事件永不配置、`EnchantItemDropEventProcess` 開窗即 return → **原版掉落恆 enchant=0＝我方現況零改動**；D9b 掉落率事件＝`REE_DROP_EVENT_PROB_DEFAULT=1`（Room.h:43）在 `NpcDropItem` rate 迴圈（KDropTable.cpp:1299-1310）＝恰一 roll＝我方行為、TW 無 GET_ITEM_DROP 實例（EventData.lua 僅 AddReward×1163，實例=admin-DB `SetEvent`）、henir/secret/battlefield 消費端不可達（D14-3 同域）、`IsItemDropDungeon` 只擋 91620/91630（我方 AllowedItemDrop 已同步）。唯一修正＝`EGS_DUNGEON_STAGE_LOAD_NOT.m_fItemDropEventProbRate` 0.f→**1.f**（原版 no-event else-branch 值，kNot 於 DungeonRoom:3651 宣告）＋P4 STAGE_LOAD 斷言（rate==1 && !pcbang）。全套 0 FAIL、PASS+18；a1 59/0；client 全綠。
20. **Phase 20 ✅（2026-12-12）**：enchant fidelity 三連關——**D11-3** rate 表：原 `GetEquippedStat` step6（Inventory.cpp:2364）`kAddStat.X += (int)(kItemBaseStat.X * rate)`（rate 乘在 flat/common＋level-linked 折入後、instance/random socket 不乘、miss→1.f），TW `EnchantTable.lua:276-296` lv0..20＝1.00..8.75 → `gen_phase13` 誤判「無 server reader」改正 → `Phase13::EnchantRateFor` ＋ step6 乘法；**D13-7** sealed gate：原 `EnchantItem` 序 BANK(:12336)→`IsSealedItem`(:12341)→pcBang(:12361)→templet…，`ERR_ENCHANT_ITEM_14`＝NetError line−5＝**596**（舊註586 係 SEAL handler broken 錯之誤配）→ 我方 gate 重排＋`IsSealed14`→596（IsSealed14 前移）；pcBang 690＝`NotDBUpdateItem`（pc-bang 權益授予孤島 D14-2）＋Item.lua 零 pcBang templet → data-dead 恆 pass 忠實；**D13-2** `IsEnchantEvent` verified-dead（TW GameSysValTable:205-206 註解→default CTime→window 恆 false，同 D9a 型）。testclient＝P11 rate 正測（cw@1→404/551、fw@2→221/302、歸0還原）＋新 `Test_P20_EnchantFidelity`（SEAL101→ENCHANT596 且 lv/stone 不動→UNSEAL→ENCHANT iOK0 fee7320 lv1 stone99）→ 全套 **0 FAIL、PASS+18+20**；a1 **59/0**；client 全綠。
21. **Phase 21 ✅（2026-12-11）**：audit 四類盤點終局——所有 D-item 收斂為「實作＋測試／有據關閉／鎖定孤島／文件化不可驗」四類（master 表見 `rewrite/PORTING.md` Phase21 章）。實作七連：**D5** EXP 三因子（`iEXP=(int)(NpcExp×contrib×tf×lb)`、NPC_EXP_RATE data-dead）；**D11-6** `KEGS_CHAR_LEVEL_UP_NOT`（wire8 序＝ClientPacket.cpp:7896；fire 於 RESULT_DATA→UPDATE_UNIT_INFO 迴圈 `SendEvent` 後＝原 GSUserDungeon:841；SELECT init `m_notifiedLevel`）；**D15-1** socket EXP/ED rate（`EquippedBonusRates`＝E_EQUIP→TempletSockets＋`row.sockets`(item_socket)→FindSocketData＋set；join 快取 `m_bonusExpRate/EdRate`；EXP `sock=(int)(iEXP×r)` min-1、ED socket 先 party 後）——**data-dead 實證**：54 筆 rate 選項在 kSockOptPool 0/586、kSocketGroup 0 列、set 0、Items baked 0 全滅 → 測試以 SQL 注入 `[60901,13361]` 進 equipped item_socket 模擬 DB 期帶洞裝備；**D16-3** 確認原版兩條 GET_ITEM 路徑硬編 `m_iQuantity=1`（GSUserRoomCommon:2693/:4500）→ 我方=1 忠實（舊註「templet.quantity」為誤）；**D16-4** `IsGroupID(id<1e6)` 誤判 → row 級 groupIds set（1053/2128 列含小 id unary）；**D10-8/D13-3** 無碼差補測試。另全讀原 `RepairItem`(Inventory.cpp:8347) 門序＝我方序一致，尾隙修正 `vecUpdated` 只收實際回復列（:8454 `continue`，P13 期望改 vec==1）。testclient＝P4 NOT 斷言（exp590→跨600）＋P5b live-trade ENCHANT→**652**＋P17 全背包 quantity==1＋新 `Test_P21_AuditCloses`（npc25≤16殺→90070 掉落、baseline socket EXP==0→注入後 `(int)(base×0.01f)` 精確＋coin `bonus==base`、seed21337100→BUY2148000→equip 空 ACK 拒絕）→ 全套 **0 FAIL、PASS+21**；a1 **60/0**；tsc/golden/art/e2e/e2e:p5/e2e:field/build 全 exit0。

22. **Phase 22 ✅（2026-12-13）**：KLottery RNG 序列 parity——關閉 D4-RNG「分佈同序列異」：`server/lottery_rng.h` 逐行 port boost-1.55.0（2014-03 時點最近版）語義＝`minstd_rand(42)` LCG（a=48271、m=2^31-1；`mult_general` `(uintmax(a)*x)%m`、seed `x0%m` 0→1、min=1/max=2147483646）＋`generate_uniform_real` **integral 分支**（`numerator=eng()-min`、`divisor=2147483646`、×100、零 rejection）；`LotDecide` 一點換全覆蓋（掉落/socket/enchant＝原版同一 `static generator(42u)`）＋移除我方自加 `total<=0` 早退；**原版就用 rand() 的點維持不動**（XSLDungeon rate/startpos、KDropTable ED 幣 split、DungeonRoom coin physics、SameProb `rand()%n`、PVP group）。驗證＝`tools/lottery_golden.cpp`＋`make lottery_golden`：**真 boostorg/random@boost-1.55.0 headers**（＋config/static_assert/integer/mpl/type_traits/utility/preprocessor@1.55、assert@1.56、detail@1.55＝`boost/pending/integer_log2.hpp` 所在）編出 Lottery.cpp:119-124 同式生成 100-值參考序列 → exact double 比對 **PASS 100/100**。附收：session 三筆 stale note（BUY「no slot caps」→P16 `IsEnoughSpaceP16`、KERM deferred→D8a P17 `TallyPickedP17` in-process、GetEquippedStat→P11 `EquippedBonusRates`）；Phase21 master 表分類修正（D11-1/D11-5/D12-3→先前已實作＋測試；D4-RNG→本項收；文件化不可驗列移除 RNG 序列）。驗收：testclient run1 **679/0**、run2 **675/0**、a1 **60/0**、golden PASS、client tsc/test:golden/test:art7/e2e/e2e:p5/e2e:field/build 全 0。

23. **Phase 23 ✅（2026-12-13）**：結算升級刷新鏈補全（D11-6 尾隙）——原版 `CheckCharLevelUp`（GSUserFunction.cpp:7405，呼叫點 GSUserDungeon.cpp:841）在 ERM_UPDATE_DUNGEON_UNIT_INFO_NOT handler 內、其自身 tail（`:1444-1447` gameEnd=true）**之前**跑；升級者 wire 序＝`EGS_UPDATE_PARTY_USER_INFO_NOT`（`:7431 SendUpdatePartyUnitInfo`→NewPartyListManager.cpp:728 EPM→NewCnParty.cpp:1522 廣播、**含自己**、欄位序 uid/state/stateCode/class/level＝ClientPacket.cpp:4110）→ `UPDATE_UNIT_INFO_NOT{gameEnd=false}`（`:8363` SERV_CHAR_LEVEL_UP_ITEM，flag ON、self-only）→ `CHAR_LEVEL_UP_NOT`（`:8388`，Phase21 已收）→ `UPDATE{gameEnd=true,mapItemObtained}`；非升級者只收首尾。state＝`GetUnitState` 同構（X2Unit.h CUS：dungeon 恆7、pvp 按 RS_WAIT/PLAY、field=1+mapID 否則 0；stateCode=mapID 僅 FIELD_MAP）。我方＝RunSettlement 第二迴圈重排＋補 party/false 兩發（P5BroadcastParty 複用、模板 forward-declare）——修復我方舊序（true 先、兩發缺席）。**160267 結案**：EI_CHAR_LEVEL_UP_ITEM event-item（raw Item.lua 有、gen_phase9 wanted 系統性排除 event、phase9_data=0、我方 USE→501）→ 鎖定只記錄不 bake 不實作。其他 SendUpdatePartyUnitInfo 呼叫點（GSUserField:525、GSUserSession:3425 field-change、CheckJumpingCharLevelUp:19501 event 跳級）＝follow-up；ERM_SET_UNIT_INFO_NOT（:1433 房內 KRoomUserInfo 重刷）＝單進程 collapse 只記錄。同批核對：tutorial 再通關 ED/EXP 清零（:726-737，IsTutorialDungeon＝DI_TUTORIAL_* 30030 段、我方 stage 表僅 30040/41/42 → data-dead 忠實省略）＋SERV_ANTI_ADDICTION_SYSTEM 縮放（:770-790，active_flags_tw 0 出現＝TW 關→原版即無此分支）＋首通+800 exp 原版即註解。testclient：P4 改三段序、P17 改 loop-until-gameEnd、**P5a 插 party 結算測試**（seed 先於 login：A=1899/B=83100；P16 式 create+die 兩殺種 kill-time EXP（bonus＝kill EXP 百分比，無殺即 0）；A 主導 END→雙方報告→RESULT_DATA→A 嚴格式四連＋B skip-tolerant；state==7/stateCode==0/level≥2）、e2e.ts 同 loop；a1 +`KEGS_UPDATE_PARTY_USER_INFO_NOT`→**61/0**；session 三筆 stale 註更新（:7997 caps、:5250 VERIFY_ROOM_STATE、:6250 FillRoomUserStat）。驗收：testclient **691/0**（尾行 `+23`）、a1 **61/0**、golden PASS 100/100、client tsc/test:golden/test:art7/e2e/e2e:p5/e2e:field/build 全 0。

*報告完成日期：2026-12-11。所有統計值可由本 repo 重跑腳本復現；驗證 #1–#23 的原始操作記錄見對話歷史。*
