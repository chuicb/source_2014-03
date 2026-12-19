# 資產管線 02 — Lua：KL bytecode（1B 4B 4C 81）與反編譯

> 已驗證：173 個 KOM 中含 lua 的 **13 個包、manifest 共 4,498 個 .lua 全部為
> `1B 4B 4C 81`**（KL magic + 版本 0x81），經 header 置換 + LJD 反編譯
> **4,498/4,498 = 100% 成功**（4,478 標準跑 + 7 個降級恢復 + 20 個大寫 `.LUA` 補跑）。
> 工具：`tools/kl_decompile.py`（本 repo）。

## 1. 事實總覽

| 項目 | 值 |
|------|-----|
| magic | `1B 4B 4C 81`（"ESC K L" + 0x81），非標準 LuaJIT 的 `1B 4C 4A` |
| 本質 | **stripped LuaJIT 2.0 dump**（flags ULEB = 0x02 → strip；無 debug 名稱） |
| 編譯器 | KOG 定版 luajit（客戶端 `X2OPTIMIZE_AVOID_LUA_RUNTIME_INTERPRETING`：linemap/dialog 等不走 runtime 解釋，連同 `LuaCompileTool/luac.exe` 預編譯） |
| 版本 0x81 vs 0x82 | 0x81 = March 2014 客戶端；0x82 = June 2017（**opcode 順序不同**，需 ljconv 轉碼）。RaGEZONE 亦有玩家註記「X81 與 X82 差在 opcode 順序（20140326→20140416 變更）」 |
| 2014-01 客戶端 | 當時仍是 algo0 + 一般 luac（Lua 5.1），不適用本文 |

## 2. 反編譯流程（已驗證）

```python
data = open('X.lua','rb').read()          # 1B 4B 4C 81 ...
stock = b'\x1bLJ\x01' + data[4:]          # ★ 只換前 4 bytes：magic LJ + version 0x01
# → 交給 LuaJIT 2.0 的 rawdump 反編譯器（LJD）
```

- 這正是 forfun5134/els0114 `tools/luasrc.py decompile_bc()` 對 March 檔的做法
  （原文：「March 0x81: the header is swapped to stock 1B 4C 4A 01」）。
- **opcode 表 = 標準 LuaJIT 2.0**，不需任何 opcode 重映射（0x81 只是 KOG 自訂 header）。
- 反編譯器：els0114 的 `elstools/vendor/ljd`（vendored LJD，含 slotworks 修正）。

### 取得 LJD（session 內）

```sh
git clone --filter=blob:none --sparse --depth 1 https://github.com/forfun5134/els0114.git
cd els0114 && git sparse-checkout set elstools/vendor/ljd
# 設 LJD_ROOT 指向 els0114/elstools/vendor/ljd
```

### 批次反編譯

```sh
LJD_ROOT=/path/to/els0114/elstools/vendor/ljd \
  python3 tools/kl_decompile.py <解壓後目錄> <輸出目錄>
```

- 8 佇列實測：2,572 檔 ≈ 400 秒、0 失敗；data036 的 132 檔（含 2.8 MB 巨型表）全數成功
  （巨型表單檔可達 ~150–300 秒，逾時可調）；data037 的 1,772 檔亦 100% 成功。
- **全量終跑（2026-09-23，13 包 4,498 檔）**：Pool(8) 主跑 19m26s → 4,471 ok / 7 fail；
  失敗全部恢復 —— 4 檔提高 recursionlimit（含 data036/ManufactureItem.lua 124s，
  歷史頑敵）、3 檔 `--no-unwarp`（`Spriggan_Small` 等，unwarper deepcopy 在
  極深 AST 上無限膨脹→OOM，輸出帶 `--- BLOCK #` 標記仍可讀）、
  20 檔副檔名為大寫 `.LUA`（原 filter `endswith('.lua')` 漏抓，已修為 `.lower()`）。
  最終 **4,498/4,498**，輸出 125 MB。
- **失敗降級法**（data037 實測，3 種症狀）：
  | 症狀 | 解法 |
  |------|------|
  | `RecursionError`（rc=1） | 提高 recursion limit（`sys.setrecursionlimit(50000)` 包一層再跑 main.py） |
  | `rc=137`（被 SIGKILL，記憶體爆量） | 加 `--no-unwarp`（跳過 unwarper pass）重跑 |
  | timeout | 調大逾時；巨型資料表檔 150–300s 屬正常 |
- **工具自動化（2026-12-19 全量重跑）**：`kl_decompile.py` 已內建降級梯
  （plain → recursionlimit(50000) → `--no-unwarp`，timeout 600→1200s），
  13 包一輪 **4,498/4,498**：6 檔自動恢復（rlim×4、nounwarp×5，含複合）、
  18 檔 18B 空 chunk → 空輸出屬正確、20 檔大寫副檔名（19×`.LUA`+1×`.Lua`）
  由 `.lower()` 過濾一輪抓齊；產出 125 MB 與首跑一致。
  `Elsword_SwordMan.lua` 16,054 行（§3 同值）→ port 直吃：
  `port/src/data/luaTable.ts` 解析（TRUE/FALSE、enum 點路徑哨兵、
  `INIT_PHYSIC.RUN_SPEED` 自引用）+ `applyInitPhysic` 覆寫 PhysicParam，
  真檔測試斷言 7 key 與手移常數逐一相等。
- **使用者單位 lua 0 function；NPC lua（data037）1,634/1,772 檔含 function**
  （狀態回調按名呼叫，見 `docs/physics/04` §6）。
- 反編譯品質：控制流、表構造、數值常量完整；**stripped 無變數名**（locals 會顯示為
  slot/暫存器形式，els0114 稱之為「ljd prints locals as slotN globals」）。

## 3. 腳本的架構意義（對改寫至關重要）

以 `data036/Elsword_SwordMan.lua`（16,054 行）為例：

1. **lua 全檔 0 個 function** —— 是純資料表：
   - `INIT_SYSTEM / INIT_DEVICE / INIT_MOTION / INIT_PHYSIC / INIT_COMPONENT / INIT_COMMON_RANDOM_STATE`
   - 每個狀態一個表：`ESSI_WAIT / ESSI_WALK / ESSI_JUMP_UP / ESSI_DASH / ESSI_DASH_JUMP / …`
     欄位如 `ANIM_NAME, PLAY_TYPE, LAND_CONNECT, SPEED_X/Y, INVINCIBLE, CAN_PUSH_UNIT,
     CAN_PASS_UNIT, SOUND_PLAYn, CAMERAn, COMBO_GUIDE, STATE_STRING…`
2. **狀態邏輯在 C++**：`X2GUElsword_SwordMan.cpp InitState()` 用
   ```cpp
   stateData.stateID = USI_WALK;
   m_LuaManager.MakeTableReference("ESSI_WALK", stateData.stateID);  // 綁 lua 表
   stateData.StateStart = SET_CB_FUNC(CX2GUElsword_SwordMan, WalkStart); // 掛 C++ 回調
   m_StateList[stateData.stateID] = stateData;
   ```
   執行期在 `m_LuaManager.BeginTableByReference(stateID)` 作用域內以
   `LUA_GET_VALUE(..., "ANIM_NAME", …)` 等讀取欄位（X2GUUser.cpp:13411 起）。
3. 物理參數（`INIT_PHYSIC`，Elsword 範例）：
   ```
   RUN_SPEED=740, WALK_SPEED=500, JUMP_SPEED=1500, DASH_JUMP_SPEED=2300,
   RELOAD_ACCEL=2000, G_ACCEL=4000, MAX_G_SPEED=-2000
   ```
   由 `CX2GameUnit` 讀入 `PhysicParam`（見 `X2GameUnit.cpp:3179` Lua 載入、
   `ResetPhysicParam:3198` + `MAGIC_GRAVITY_SCALE`）。

→ 改寫結論：**「狀態資料 = lua 表、狀態行為 = C++ 回調」**；TS 重寫時對應成
「資料驅動的狀態機 + 每狀態 callback 物件」，lua 表可直接轉 JSON/TS 資料。

## 4. 與其他工具的關係（備查）

- `els0114/tools/luasrc.py`：完整的 T0/T1 證級證明體系（T0 = 重新編譯 byte-identical、
  T1 = 每個 prototype 等價）。本專案若日後要「改寫 lua 再打包」可參考其
  `compile_text`（需要能產出 mar-2014 header 的 luajit）。
- Grand Chase 的 KL（magic `1B 4B 4C 84`）**不是**同一套 opcode ——
  AngelsOnlineDev/grandchase-kom-extractor 的 `_KL_REMAP` 不適用於 0x81（實測會把
  jump 目標解成負數垃圾值）。
- 2014-01 之前的 client data（一般 luac 5.1）可用 unluac/luadec，與本文無關。
