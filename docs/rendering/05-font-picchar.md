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
- [ ] `PC_*.dds` 所在 KOM（repo tree 未見，需在 66 個已解 KOM 內定位）。
- [ ] CUKFont::Load 全流程與字型快取 key（MakeFontID，h:160）。
- [ ] KTDGDeviceFontTH（泰文字型）差異。
- [ ] KTDGFontUtil（字寬/換行計算）API 清單。
- [ ] PicChar 序列（PicCharDamage 等）在 UIMajorParticle.txt 的事件定義摘錄。
