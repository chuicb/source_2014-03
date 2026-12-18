# 渲染深入 06 — 卡通 shader（XRenderer.fx techniques / RenderParam / PostEffect）

> 對應原始碼：`KTDXLIB/KTDGXRenderer.{h,cpp}`、`KTDGPostEffect.{h,cpp:214}`、
> `KTDGGrayScale`（RenderState.fx）。
> FX 檔案：執行期 `XRenderer.fx`（KOM data041，**21 techniques**，repo 副本
> `X2Viewer/dat/System/FX/XRenderer.fx` 563 行、內容不同）、`XSkinRenderer.fx`（946 行，
> viewer 14 techniques）、`GCSkin.fx`（GC_OUTLINE_*）、`XPostEffect.fx`、`RenderState.fx`、
> `data/x2.fx`（工具）。

## 1. RENDER_TYPE ↔ technique（KTDGXRenderer.h:8 / cpp:24-44）

| RENDER_TYPE | technique（XRenderer.fx 行號） | 說明 |
|---|---|---|
| RT_REAL_COLOR | `REAL_COLOR` :919 | 原色 |
| RT_CARTOON_BLACK_EDGE | `CARTOON_BLACK_EDGE` :956 | **單位預設**（X2GameUnit.cpp:108 `m_BasicRenderType`） |
| RT_CARTOON_COLOR_EDGE | `CARTOON_COLOR_EDGE` :1090 | 彩色外框 |
| RT_CARTOON | `CARTOON` :1217 | 卡通無外框（飾品 RT_CARTOON，X2Eqip.cpp:555） |
| RT_ADD_CARTOON_* | `ADD_CARTOON_BLACK/COLOR/EDGE` :1024/:1153/:1254 | 加法混合卡通 |
| RT_BLACK_EDGE / RT_COLOR_EDGE | `BLACK_EDGE` :1291 / `COLOR_EDGE` :1322 | 只畫外框 |
| RT_LIGHT_FLOW_WORLD_{X,Y,Z,POINT} | :1358-1415 | 世界座標流光 |
| RT_LIGHT_FLOW_LOCAL_{X,Y,Z,POINT} | :1435-1492 | 局部流光（附魔 X2Eqip.cpp:419、場景物件 X2WorldObjectLightFlow.cpp:21） |
| RT_CARTOON_FADE / _NONTEX | :1511/:1535 | 淡出（X2GameUnit.cpp:6577 消失時） |

- 名稱表 `s_akTechniqueNames[]`（cpp:24-44，`BOOST_STATIC_ASSERT == RT_END`）；
  `SetTechnique(m_ahTechniques[renderType])`（cpp:233/:322）。

## 2. 卡通著色結構（XRenderer.fx）

- **外框**：`VertCartoon`（viewer fx :87）把頂點沿法線膨脹
  `o.Pos += vNor * g_fOutLineWide`（:120/:133），`o.Diffuse = g_OutLineColor`（:136）
  —— 反面外殼法（back-face hull），雙 pass：先外框 pass 再卡通 pass。
- **參數 uniform**：`g_OutLineColor`、`g_fOutLineWide`（fx :7-8）；
  C++ 端 `RenderParam{ renderType, cartoonTexType, lightPos, fOutLineWide,
  outLineColor, color, fLightFlowWide/Impact, lightFlowPoint, texOffsetStage0-2,
  bAlphaBlend, bZWriteEnable, bZEnable, cullMode, srcBlend, destBlend, bFog…}`
  （KTDGXRenderer.h:94-184）→ `SetFloat(g_fOutLineWide,…)`（cpp:450）、
  `SetVector(g_OutLineColor,…)`（cpp:480）。
- **卡通 ramp 貼圖**：`CARTOON_TEX_TYPE`（h:39）`CTT_NORMAL/RED/GREEN/VIOLET/
  NORMAL_COUNTER/DAMAGE/INVINCIBLE/PETRIFIED…` → `m_pCartoonTexList[type]
  ->SetDeviceTexture(1)`（cpp:452/483/512；載入 `CartoonNormal.bmp` 等 :1226-1230）
  —— 第 1 階段 = 木刻/色階查表（Cel ramp），Buff 狀態換 ramp（BuffDisplayer
  lua `CARTOON_TEX_TYPE`，X2BuffDisplayerTemplet.cpp:142）。
- 常數：`CARTOON_OUTLINE_WIDTH = 1.2f`（X2Define.h:263）；飾品可覆寫 1.5/0
  （X2Eqip.cpp:532-546）。

## 3. 單位/裝備的 renderType 決策

```
X2GameUnit 預設 RT_CARTOON_BLACK_EDGE（:108）
  + lua RENDER_PARAM 覆寫（:724/:3129，單位 lua 檔）
  + Buff → cartoonTexType（受擊 CTT_DAMAGE、無敵 CTT_INVINCIBLE…）
  + 消失 → RT_CARTOON_FADE（:6577）
裝備：RT_CARTOON（飾品）、RT_LIGHT_FLOW_LOCAL_Z（附魔流光 X2Eqip.cpp:419）
場景：OT_LIGHT_FLOW 物件 → RT_LIGHT_FLOW_LOCAL_Y（X2WorldObjectLightFlow.cpp:21）
```

## 4. 後處理（CKTDGPostEffect + XPostEffect.fx）

- `XPostEffect.fx` techniques：`PostEffectTest / PostEffectTestDepth /
  PostEffectTestFilter / PostEffectTestDOF / PostEffectTestFilter01`（:310-381）
  —— 深度模糊/過濾（DOF）實驗性後處理。
- 啟用點：`CX2State::ProcessGameScoreAndPostEffect`（X2State.cpp:11879，
  `ADD_POSTEFFECT` —— DIK_DELETE 切換 UI 顯示時掛 `CreatePostEffect()+SetEnable`）。
- `KTDGGrayScale`（RenderState.fx：techniques `CartoonBlackEdge`/`RenderState`）
  —— 灰階/狀態模擬 pass。

## 5. XSkinRenderer.fx（蒙皮渲染，946 行）

- viewer 版 14 techniques：REAL_COLOR、CARTOON_BLACK/COLOR_EDGE、CARTOON、
  BLACK/COLOR_EDGE、LIGHT_FLOW_WORLD/LOCAL×8 —— 與 XRenderer 同族但**無 ADD/FADE**
  （ADD/FADE 為 2014 執行期新增，data041 版較新）。
- 對應 rendering/02 的 RENDER_HINT_XSKINMESH 出口（蒙皮幾何 → 此 fx）。

## 6. WebGPU 移植對應

| D3D9 fx | 對應 |
|---------|------|
| technique 切換 | Render pipeline 變體（key: renderType + blend + cartoonTexType） |
| 反面外殼外框 | 同法保留（第二 draw，cull front，法線膨脹）——或 SDF 後處理外框 |
| Cartoon ramp 貼圖 | sampler2D 查表（1D ramp），WebGPU 完全等價 |
| LIGHT_FLOW | vertex/fragment shader uniform（flow wide/impact/point） |
| texOffsetStage0-2 | UV 滾動 uniform（流光/燃燒） |
| PostEffect DOF | 全屏 pass（depth texture + blur），WebGPU 預設管線即可 |

## 7. TODO
- [x] XRenderer.fx 各 technique 的 pixel shader —— **結論：0 個 PS**，見 §8.1。
- [x] GCSkin.fx 與 XSkinRenderer.fx 差異 —— 已解，見 §8.2。
- [x] RenderParam 在 BeginRender 的參數套用全表 —— 已解，見 §8.3。
- [x] FOG_WORLD 霧效參數 —— 已解，見 §8.4。
- [x] data041 版 vs viewer 版 XRenderer.fx diff —— 已解，見 §8.5。

## 8. 細讀補完（原待辦）

### 8.1 XRenderer.fx technique/pass 明細（data041 版，1,555 行）—— **無 pixel shader**
`grep -c PixelShader = 0`；像素端全為固定管線 texstage（`ColorOp[` ×33 處）。
19 個 technique（行號取 data041 解壓檔）：

| technique | 行 | pass | VS（`g_iShaderIndex` 索引） |
|---|---|---|---|
| REAL_COLOR | 919 | p0 | vsArrayRealColor11[10] |
| CARTOON_BLACK_EDGE | 956 | **p0 卡通 + p1 黑邊** | vsArrayCartoon11 / vsArrayBlackEdge11 |
| ADD_CARTOON_BLACK_EDGE | 1024 | p0+p1（加法混合版） | 同上 |
| CARTOON_COLOR_EDGE | 1090 | p0+p1（彩邊） | vsArrayCartoon11 / vsArrayColorEdge11 |
| ADD_CARTOON_COLOR_EDGE | 1153 | p0+p1 | 同上 |
| CARTOON / ADD_CARTOON | 1217/1254 | p0 | vsArrayCartoon11 |
| BLACK_EDGE / COLOR_EDGE | 1291/1322 | p0（純描邊） | vsArrayBlackEdge11 / ColorEdge11 |
| LIGHT_FLOW_WORLD_{X,Y,Z,POINT} | 1358-1415 | p0 | vsArray{X,Y,Z,Point}FlowWorld11[5] |
| LIGHT_FLOW_LOCAL_{X,Y,Z,POINT} | 1435-1492 | p0 | vsArray…FlowLocal11[5] |
| CARTOON_FADE / _NONTEX | 1511/1535 | p0 | vsArrayRealColor11（fade 走 real color 路徑） |

- VS 陣列（:815-906）：`vsArray*11[10]` = `{ _NONFOG×… , fog×… }`（前半無霧、
  後半 `g_bFog` 霧版）；Flow 系 `[5]`。`g_iShaderIndex`（shader :16）選 variant。
- **描邊輸出 = technique 的第二個 pass p1**（`pass p1//외곽선`）：BlackEdge/ColorEdge
  VS 沿法線外擴，固定管線畫邊 —— 即 §3 所述雙 pass 的落點。
- 卡通色：`m_pCartoonTexList[cartoonTexType]->SetDeviceTexture(1)`（stage1），
  ramp 貼圖 = `CartoonNormal.bmp` 等（CTT_NORMAL=0…CTT_SCARLET，KTDGXRenderer.h:39-51，
  載入 :1226-1230）。
- RenderState.fx（467 行）：technique `CartoonBlackEdge`+`RenderState`，含
  `PS_BW/PS_INVERSE_BW`（ps_1_1）—— 由 KTDGGrayScale.cpp:16 以 DeviceShader 載入
  （灰階後處理），非單位管線。
- XPostEffect.fx（401 行）：`PostEffectTest`（ps_2_0 PS）、`PostEffectTestDepth`
  （DEPTH_PS）、`PostEffectTestFilter`（P0 HGBProcessPS + P1 VGBProcessPS 高斯）、
  `PostEffectTestDOF`（DOF_PS）、`PostEffectTestFilter01`（PS_FILTER01），
  FILTER_PS_ASM = asm 版 —— KTDGPostEffect.cpp:147 載入。

### 8.2 GCSkin.fx（139 行）vs XSkinRenderer.fx（946 行）
```
GCSkin.fx（KOG 工具鏈：KOGSkinMesh/、XFileCompare/，data041 亦收）
  vs_1_1；mBoneList[15] + mInvViewBoneList[15]；BLENDINDICES = int 單骨索引
  GC_SKIN_VS：mul(pos, mBoneList[idx]) → mViewProj；法線點光
    Tex1 = dot(normalize(nor)-0.4, v4LightDir)（暗部）
    Tex2 = dot(nor+0.5, v4LightDir)（亮部）→ 兩段光烘焙進 texcoord
  GC_OUTLINE_VS：pos += 法線×0.005（外擴）
  technique GC_SKIN_TECH：固定管線 3-stage（SelectArg1→AddSigned→Modulate）
  technique GC_OUTLINE_TECH：CullMode=CW，SrcBlend=Zero/DestBlend=Zero
    （背面剪影、不寫顏色）+ IndexedVertexBlendEnable
XSkinRenderer.fx（viewer 版；client runtime 不載，client 載 XRenderer.fx）
  MATRIX_PALETTE_SIZE=26，amPalette[26]（vs_1_1 調色板上限 26 骨）
  vsArray*11[5] = { 非蒙皮, VertSkinning*(1..4) } —— 1..4 骨展開
  technique 集 = viewer XRenderer 的 14 個（REAL_COLOR…LIGHT_FLOW_LOCAL_POINT），
    無 ADD_* / CARTOON_FADE
  差異總結：GCSkin = 單骨 indexed-blend + 兩段光烘焙（KOG 檢視工具）；
    XSkinRenderer = 調色板蒙皮 + 完整卡通/描邊/流光 technique（遊戲 viewer）
```

### 8.3 BeginRender 參數套用全表（KTDGXRenderer.cpp:304-817）
```
① eRenderType=renderType → SetTechnique(m_ahTechniques[RT])（組內不重設）
② FOG 塊（見 §8.4）
③ switch(renderType)（:418-610）：
   RT_REAL_COLOR/FADE(_NONTEX)：SetColor(color)；g_TexOffSet01=(stage0.xy,stage1.xy)、
     g_fTexOffSet2X/Y=stage2
   RT_*CARTOON_BLACK_EDGE(+ADD)：color、g_LightPos=normalize(lightPos,w=1)、
     g_fOutLineWide、卡通 ramp → stage1、texOffset 三段
   RT_*CARTOON_COLOR_EDGE(+ADD)：上 + g_OutLineColor
   RT_CARTOON(+ADD)：color、g_LightPos、ramp stage1、texOffset
   RT_BLACK_EDGE：僅 g_fOutLineWide
   RT_COLOR_EDGE：g_OutLineColor + g_fOutLineWide
   RT_LIGHT_FLOW_{WORLD,LOCAL}_{X,Y,Z}：color、g_fLightFlowImpact、g_fLightFlowWide
   RT_LIGHT_FLOW_*_POINT：上 + g_LightFlowPoint=(pt,w=1)
④ 矩陣：g_mViewProj=ViewProjection；pdxInWorldMatrix_≠NULL →
   g_amWorldPalette[0]=world、g_mWorldViewProj=world×viewProj（skin/mesh 判別 :387 註）
⑤ PushRenderState：ALPHATESTENABLE(+ALPHAREF=0x88+ALPHAFUNC GREATER,
   ADD_ALPHATESTENABLE)、ALPHABLENDENABLE、ZENABLE、ZWRITEENABLE、CULLMODE、
   SRCBLEND、DESTBLEND（皆取自 RenderParam，h:94-184）
⑥ effect Begin(3×DONOTSAVE…) → BeginPass(0)（組內路徑 _CommitChanges → BeginPass(m_uCurPass)）
```
（RenderParam 欄位：renderType、cartoonTexType、lightPos、fOutLineWide、outLineColor、
color、fLightFlowWide/Impact、lightFlowPoint、texOffsetStage0/1/2、bAlphaBlend、
bZWriteEnable、bZEnable、cullMode、srcBlend、destBlend、FOG 欄、bAlphaTestEnable。）

### 8.4 FOG_WORLD（Always.h:3093 `#define FOG_WORLD` 開啟）
```
RenderParam（h:122-133）：bFog、bFogShow、fogColor、fogNearX/fogFarX、
  fogNearY/fogFarY、fogDensity
BeginRender（cpp:348-410，bFogShow&&bFog 才設）：
  g_bFog=true
  g_fFog = ( xFar/(xFar-xNear), -1/(xFar-xNear),
             yFar/(yFar-yNear), 1/(yFar-yNear) )  —— 軸向線性霧斜率/截距；
             y 分量當 pdxInWorldMatrix_==NULL（skin）時 w 取反（:385-389 註）
  g_fEye = 攝影機 eye；g_fColor = fogColor；g_fDensity = fogDensity
  否則 g_bFog=false
XRenderer.fx VS_Fog（:192-198）：
  xpos = wPos - g_fEye
  xfog = g_fFog.x + length(xpos)*g_fFog.y      // 距離霧
  yfog = g_fFog.z + wPos.y * g_fFog.w          // 高度霧
  return max(xfog, yfog) - g_fDensity          // 兩者取大（遠/高先霧）
效果參數 handle：EP_g_bFog/g_fFog/g_fEye/g_fColor/g_fDensity（h:74-87，
  名稱表 cpp:86-93）；頂點語意 `: FOG`（fx:66-109 輸入結構）
關聯：CKTDGSkyDome::SetFog 綁 lua（KTDXApp.cpp:1676）、SkyDome.h:82、
  X2GUNPC.cpp:4153（NPC 個別霧參數）
```

### 8.5 data041 版 vs viewer 版 XRenderer.fx
```
                data041（runtime，10,321B KOM 內）   X2Viewer/dat/System/FX
行數            1,555                                563
technique       19                                   14（REAL_COLOR…LIGHT_FLOW_LOCAL_POINT）
diff            全檔重寫（diff 2,120 行 ≈ 1,1555c1,563）
新增（data041） ADD_CARTOON_{BLACK,COLOR}_EDGE、ADD_CARTOON、
                CARTOON_FADE、CARTOON_FADE_NONTEX（5 個）
VS 選擇        vsArray*11[g_iShaderIndex]（fog/nonfog 共 10 變體；
                Flow 系 5 變體）                     單一 compile vs_1_1 Vert*()（無陣列）
霧              g_bFog/g_fFog/g_fEye/g_fColor/g_fDensity + VS_Fog   無（g_fFog 0 命中）
g_iShaderIndex :16 全檔統一索引                      無
pixel shader    0（固定管線 ColorOp）                 0（同）
結論：viewer 版 = 早期無霧基線；data041 = 出貨版（霧 + ADD/FADE technique +
shader 變體陣列）。X2FileCompare 目錄另存同套 viewer fx（XFileCompare/Resource/System/FX）。
```
