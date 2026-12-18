# 渲染深入 05 — 字型與 PicChar（FontManager / FreeType / 粒子跳字）

> 對應原始碼：`KTDXLIB/KTDGFontManager.{h:325, cpp:1946}`、`KTDGFreeTypeFont.{h,cpp}`、
> `KTDGDeviceFont(+TH).{h,cpp}`、`KTDGFontUtil`、`KTDGPicChar.{h,cpp}`。
> 資料檔：data/ 根下 ttf（`msjh.ttf`、`msjhbd.ttf`、`2002lkog.ttf`、`h2hdrm.ttf`、
> `dft_p7u.ttf`）打包於 KOM，經 MassFile 以記憶體載入。

## 1. 字型管線（CKTDGFontManager）

```
CKTDGFontManager（g_pKTDXApp->GetDGManager()->GetFontManager()）
  ├─ m_FontList: CKTDGFont*        ← D3DX 路徑（ID3DXFont/ID3DXSprite，D3DXCreateFont :260）
  └─ m_UKFontList: CUKFont*        ← 主路徑（FreeType）
       CUKFont(name, size, outlineSize, bRHW, weight, enlarge)（h:127）
       CreateNewUKFont(...)（h:284）/ DestroyUKFont（h:294）
       Load() → GetFontMemory(fontName)（h:244，MassFile 內的 ttf 位元組）
            → CKTDGFreeTypeFont：FT_New_Memory_Face
               預設字型 FT_DEFAULT_FONTNAME = "GULIM"（Always.h:506，2013.2.7 FreeType 化）
               繁中 fallback "JhengHeiBold"（KTDGFreeTypeFont.cpp:251）
```

### 1.1 文字佇列（FontArticle，h:13-55）
- `Push2DText / Push3DText / PushProjectsText`（h:62-80）→ 建 `FontArticle`（ID、
  strMsg、color、outLineColor、pos/rect、sortFlag=DT_*、fontStyle）回 ID；
- **bSpread 逐字跳出**：`fSpreadTimeGap / iSpreadCount / fNowSpreadTime`
  （Push2DText :340-351；OnFrameMove 依 gap 逐字推進 :725）；
- `FONT_STYLE`：`FS_NONE / FS_SHADOW / FS_SHELL`（h:8-13；DrawFontStyle switch :978-987
  —— SHADOW = 位移黑字，SHELL = 外框）；
- `OnFrameRender`（:76）逐字型 flush；`DrawTextFont/CalcTextRect` 即時路徑（UI 欄位用）。

## 2. PicChar（粒子驅動的點陣字）

`CKTDGPicChar`（KTDGPicChar.h:5）：**把字串畫成粒子序列** —— 每字元一張貼圖 +
一個 `CParticleEventSequence`（doc03 的系統），飛行/停留動畫全由粒子事件決定。

```cpp
// 建構（X2Data.cpp:1487-1514，LoadPicChar1/2/3…）
m_pPicChar        = new CKTDGPicChar( L"PC_", UIMajorParticle->CreateSequence(NULL, L"PicCharDamage",…) );
m_pPicChar->SetWidth(30);
m_pPicCharRed    = new CKTDGPicChar( m_pPicChar, CreateSequence(NULL, L"PicCharRed",…) );   // 共用 PC_ 貼圖
m_pPicCharBlue / Green / Yellow  …（同型，寬 26）
```

### 2.1 字元貼圖載入（`LoadPicCharGroup`，KTDGPicChar.cpp:75）
```
for (i = 32; i < 125; i++)                      // ASCII 可印字元
    file = L"%s%c.dds" (group + 字元)            // 例 PC_65.dds = 'A'
    OpenTexture(file) → pSeq->m_TextureMap[i] + m_PicCharTexList[i]
```
- 序列（PicCharDamage 等）定義在 **UIMajorParticle.txt**（doc03 §2 系統）；
  `m_TextureMap` 是粒子序列的動態貼圖表（doc03 的 CHANGETEXXET/ET_TEXTURE 同源）。

### 2.2 繪字（`DrawText`，h:64-67）
```cpp
DrawText(str, pos, dirVec, ALINE_TYPE(LEFT/RIGHT/CENTER), fGapTime=0)
DrawText(number, …)                              // 整數直出
```
- 內部：逐字元建 `StrData{m_wStr, m_NowIndex, m_fNowRemainTime/Max, m_Pos, m_DirVec}`
  —— `fGapTime` = 逐字間隔（打字機效果）；`OnFrameMove` 推進 index → 換字元貼圖重發粒子。
- **用途**：傷害/減益數字與提示 —— `X2BuffBehaviorTemplet.cpp:465/471/701/707`
  （GetPicCharGreen/Red/Blue → `DrawText(wstrText, numPos, dir, AT_CENTER)`）；
  GameEdit 命令 `g_pData:LoadPicCharAll_LUA()`（GameEditCommandList.lua:402）。
- `MAX_PIC_CHAR_GROUP_NUM 200`；複製建構（共用另一組貼圖 + 自有序列）= 換色不換字。

## 3. WebGPU 移植對應

| 現有 | 對應 |
|------|------|
| FreeType + ttf（GULIM/JhengHeiBold） | FreeType WASM 或預烘焙字型 atlas（靜態字型集）；SHADOW/SHELL = atlas 預渲染外框或 SDF |
| FontArticle 佇列 + spread | 保留（CPU 排字 → 單批頂點緩衝） |
| PicChar PC_<ascii>.dds + 粒子 | 字元 atlas + doc03 粒子系統的 texture-per-instance；或直接改 SDF 文字 + 動畫參數 |
| ID3DXFont 2D 路徑 | 與普通 2D 批次合併 |

## 4. TODO
- [x] `PC_*.dds` 所在 KOM —— **data049.kom**（實測解壓定位），見 §5.1。
- [x] CUKFont::Load 全流程與字型快取 key —— 已解，見 §5.2。
- [x] KTDGDeviceFontTH（泰文字型）差異 —— 已解，見 §5.3。
- [x] KTDGFontUtil API 清單 —— 已解（實為通用工具庫，見 §5.4）。
- [x] PicChar 序列 UIMajorParticle.txt 摘錄 —— 已解，見 §5.5。

## 5. 細讀補完（原待辦）

### 5.1 `PC_*.dds` 定位 —— **data049.kom**
- `data049.kom` = **119,087 B / 89 檔**（gh api size 核對 + `tools/kom_extract.py`
  89/89 ok）：**50 個 `PC_*.dds` + 39 個 `HQ_*`**（HQ_CPC_0-9、HQ_Combo_0-9+`;`、
  HQ_RankPC_0-9+`-`+`=`、HQ_clear_{a,c,clear,e,l,r} 高解析 Combo/Rank 字）。
- PC_ 字元集（50 檔）：`! # $ % & ( ) + - 0-9 ; = @ A-Z _ ~`
  —— `&` 檔名在 KOM 內字面為 **`PC_&amp;.dds`**（& 被轉義）；小寫字母缺失
  （LoadPicCharGroup 迴圈 i=32..124 對不存在的檔 OpenTexture 回 NULL，
  `if (pTexture != NULL)` 才 insert —— 缺檔靜默跳過，KTDGPicChar.cpp:297-300）。
- 檔規格：`PC_A.dds` = 1,152 B，DDS magic，**32×32，fourcc DXT5**，
  dwMipMapCount=0（無 mip）。
- 同批另有 MiniMap_*.dds/.TET 在 data047；DLG_Common_New_Texture* 在 data053。

### 5.2 CUKFont::Load 與字型快取（KTDGFontManager/DeviceFont）
```
CreateNewUIUKFont_LUA(fontID, name, height, weight, enlarge, outline, bNoRes)
  → CreateNewUKFont(...) → DialogManager::SetUKFont(fontID, pFont)   (cpp:171-186)
  例：X2EventScene.cpp:70-80（XF_*/XUF_* fontID，字型 "2002L_KOG"、"HY…M"）
  MapUIFontToUKFont(fontID, ukFontID)（cpp:206，lua 綁定 KTDXApp.cpp:1728）
CUKFont::Load（cpp:1147）= m_pUKFont->Load() → FreeType 路徑
  （CKTDGFreeTypeFont：GetFontMemory(fontName) 取 mass 內 ttf → FT_New_Memory_Face）
MakeFontID（h:139；cpp:1156）：
  USE_FREE_TYPE 建置 → ""（FreeType 不用字型快取 key）
  否則 CKTDGDeviceFont::MakeFontID（DeviceFont.cpp:431）：
    key = strFontName + iFontSize + "_" + iOutLineSize + "_" + bRHW + "_" + fontWeight
    → strupr 全大寫
字型內容快取（DeviceFont）：
  GetFontCache(wstring) / GetFontCache(WCHAR)（cpp:565/:653）
  m_mapChar（SUPPORT_THAI_FONT → boost::unordered_map<wstring,…>，否則 map<WCHAR,…>，h:874-876）
  LRU：命中 → dwLastUse = m_dwCurrentStamp；滿 m_iTotalCache →
  sort by CKTDGFontCacheScheduler（dwLastUse 最舊）→ 回收該 RECT 重繪（cpp:565-600）
  SGCFontCache{ iLeft/iTop, _Char, dwLastUse, iWidth/iHeight, iPage,
                _texLeft/Right/Top/Bottom }（h:52+）；GDI → CharToSystemTexture
```

### 5.3 KTDGDeviceFontTH 差異（泰文）
- 檔差：TH 583 行 vs 標準 894 行（同型架構、無 SIMULATE_DIRECTX_FONT 包裝）。
- 快取鍵 **一律 `std::wstring`**（`SGCFontCacheTH::_Char` wstring，h:47；
  `m_mapTHChar` unordered_map<wstring,*>，h:563）—— 標準版非 Thai 建置用
  單 `WCHAR`；支援泰文組合字（多 codepoint 串成一鍵）。
- `GetFontCache(std::wstring)`（TH cpp:531）LRU 與標準版同構（stamp + m_iTotalCache
  淘汰 + SetChange 回收矩形）；`CharToSystemTexture`（h:403）走
  `GetTextExtentPoint32W(m_hDC, cache->_Char.c_str(), size)`（cpp:565+）量寬。
- 配套工具 `KTDGUTIL_STR_THAI`（FontUtil.h:161-169）：`CharNextTh/CharPrevTh`
  （(A) 版）、`IsComposibleA(prev, curr, mode)`（前後字可否組合）、
  `IsIntonation(wchar)`（聲調符號）—— 泰文渲染的字串游標與組合判定。
- 結構差：`struct FontHash{ m_pFontCache, … }`（h:544-561）供 hash 查表。

### 5.4 KTDGFontUtil API 清單（KTDGFontUtil.h，169 行，5 個 namespace）
```
KTDGUTIL_MATH (:6-97)    floatToHalfI/floatToFloat… halfToFloatI/halfToFloat（fp16 轉換）
KTDGUTIL_STR (:101-141)  RTrim/LTrim/Trim、ToUpper/ToLower（string/wstring 各一）
                         GCStrWideToChar/GCStrCharToWide/GCStrToDefined（UNICODE 互轉）
                         GetStringBytes(wstr)、CheckInvalidCharacters(wstr)、KStringSort
KTDGUTIL_GRAPHICS(:143)  SETCOLOR 宏
KTDGUTIL_TIME (:148-159) GetYear/Month/Day/Hour/Minute/Second(time_t)、GetCurTime、
                         IsFuture/IsPast
KTDGUTIL_STR_THAI(:161+) CharNextTh/CharPrevTh/(A)、IsComposibleA、IsIntonation
```
（**無**字寬/換行函式 —— 字寬在 CUKFont::GetWidth/GetHeight、換行在
OutTextMultiline 的 `\n`/`\\n` 處理，h:185。）

### 5.5 PicChar 序列摘錄（data036 `UIMajorParticle.txt`，19,543 行）
| 序列 | 行 | 要點 |
|---|---|---|
| PicCharDamage | 970 | PT_3D_PLANE, L21, numparticles 100, lifetime **0.8**, size 40, 彈跳 Velocity(0,400,0)→(0,-400)→(0,200)→(0,-200)→0（at 0.1/0.2/0.25/0.3），0.5 再跳 300；fade size 40→20→40（0.2-0.3）→0（0.7-0.8）；color 金 RGBA(1,0.8,0,1)→fade 0.5-0.8 →0 |
| PicCharRed | 1001 | 同彈跳，lifetime **1.5**；color (1,0,0,1)→fade 1-1.5；0.8 跳 300；fade size→0 (1.4-1.5) |
| PicCharGreen | 1032 | color (0.3,1,0.3,1)，其餘同 Red |
| PicCharBlue | 1063 | color (0.3,1,1,1)，其餘同 Red |
| PicCharYellow | 1094 | color (1,1,0,1)，其餘同 Red |
| ScoreBonusPicChar | 1125 | （同型變體） |
| GameScorePicChar | 1149 | PT_2D_PLANE, RESOLUTIONCONVERT, numparticles **1**, lifetime 99999, size 100→32（0.1-0.2 fade），Velocity(300,300,0)→0 |
| ComboPicChar | 1166 | numparticles 1, lifetime 2, size 100→0(1.9-2.0), Velocity(2350,0,0)→0(at 0.1), **resetcrash 0.01 + crash random(-5,5)（0.1-0.2）** 閃抖 |
| ComboPicCharBig | 1185 | 同上，size 120×140, Velocity 2300 |
| ResultScore/EXP/BonusEXP、MenuInfo(+Red)、ResultScoreComboAndTech | 25/41/56/88/120/152 | UI 結算/選單提示字變體 |
（`LobbyLevelUp01` :1215 起為鄰接非 PicChar 序列。）

**運行鏈**（實測補正）：X2Data::LoadPicChar1..6（X2Data.cpp:1487+，`L"PC_"` +
CreateSequence(PicCharDamage/Red/Blue/Green/Yellow)）→
`LoadPicCharGroup`（KTDGPicChar.cpp:**265-303**，原 doc 註 :75 為舊值）：
i=32..124 → `StringCchPrintf L"%s%c.dds"` → OpenTexture → 失敗 NULL 跳過，
成功 → `pSeq->m_TextureMap.insert(i, pTexture)` + `m_PicCharTexList[i]`。
繪字：`DrawText` → `CreateNewParticle(pos)` + **`SetTextureID(ch)`**（cpp:146/187/242）
—— 字元碼直接當貼圖 ID；粒子序列的 ET_TEXTURE 事件則以 event 序號 insert
m_TextureMap 並 SetTextureID(i)（ParticleSystem.cpp:604-611）。fGapTime>0 走
StrData 打字機佇列（OnFrameMove :101-118 逐字重發）。
