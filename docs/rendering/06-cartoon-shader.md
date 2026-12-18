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
- [ ] XRenderer.fx 各 technique 的 pixel shader 逐個（本體只讀到 VS 與參數）。
- [ ] 蒙皮路徑 GCSkin.fx（KOG 工具）與 XSkinRenderer.fx 差異。
- [ ] RenderParam 在 BeginRender 的參數套用全表（cpp:198+）。
- [ ] FOG_WORLD 霧效參數。
- [ ] data041 版 vs viewer 版 XRenderer.fx 的 diff 明細。
