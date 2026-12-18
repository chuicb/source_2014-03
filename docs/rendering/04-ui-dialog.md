# 渲染深入 04 — UI 對話框（CKTDGUIDialog + DLG_*.lua 版面腳本）

> 對應原始碼：`KTDXLIB/KTDGUIDialog.{h:571, cpp:2743}`、`KTDGUIDialogManager.{h,cpp:1251}`、
> `KTDGUIControl.{h,cpp}` + 各控制項（KTDGUIButton/EditBox/Static/ComboBox…）。
> 資料檔：data034 共 **919 個 DLG_*.lua**（已全部反編譯），datai020 等配對 `*.TET`。

## 1. 架構

```
CKTDGUIDialogManager（每 Stage 一個，CKTDXStage）
  m_listDialog: list<CKTDGUIDialog*>   ← AddDlg/UnmanageDlg/DeleteDlg（h:17-23）
  OnFrameMove → 逐對話框；OnFrameRender(bFront) → 前/後兩組渲染（cpp:891）
  ChangeLayer（:526）、模態查詢 CheckFrontModalDlg / GetFirstFrontModalDlg（h:39-40）
CKTDGUIDialog（一個 DLG_*.lua）
  m_ControlsMap: map<wstring, CKTDGUIControl*>（h:452，以 SetName 為鍵）
  GetControl(name|index)（h:133-134）
  OpenScriptFile（cpp:2300）→ lua_tinker::decl("g_pUIDialog", this) → LoadLuaTinker(檔)
  OnFrameRender → 依序畫控制項；MsgProc → 滑鼠/鍵盤路由
CKTDGUIControl（基類）＋專用控制項
```

- **建立**（遊戲側）：`new CKTDGUIDialog( g_pMain->GetNowState(), L"DLG_xxx.lua",
  fMoveTime=0.07f, iLayer )`（例 X2UIManager.cpp:3709）；用完 DeleteDlg。
  各 `CX2UI*` 類持有對話框指標（X2UIManager.cpp:3460 等）。
- **圖層**：`X2_DIALOG_LAYER`（X2Define.h:1845）：`XDL_NORMAL 0-4、XDL_MESSENGER 100、
  XDL_OPTION 200、XDL_GAME_EDIT 300、XDL_POP_UP 400、XDL_DIRECTING 500`；
  DLG lua 用 `SetLayer(X2_DIALOG_LAYER.XDL_*)`（全庫 446 處）。

## 2. DLG lua 語法（`g_pUIDialog` 程式化版面）

範本（`Class_Change_Guide_Add.lua`，反編譯後）：

```lua
g_pUIDialog:SetName("DLG_Class_Change_Guide")
g_pUIDialog:SetPos(248, 126)
g_pUIDialog:SetModal(false)
g_pUIDialog:SetFront(true)
g_pUIDialog:SetLayer(X2_DIALOG_LAYER.XDL_POP_UP)
g_pUIDialog:SetCloseCustomUIEventID(LV_UP_EVENT_MGR_CUSTOM_UI_MSG.LUEMCUM_CHANGE_CLASS_GUIDE_FIRST)

g_pStatic_... = g_pUIDialog:CreateStatic()
g_pUIDialog:AddControl(g_pStatic_...)
g_pStatic_...:SetName("g_pStatic_...")

g_pPictureWindow1 = g_pUIDialog:CreatePicture()
g_pStatic_...:AddPicture(g_pPictureWindow1)          -- 圖片可嵌進 Static
g_pPictureWindow1:SetTex("DLG_CC_Guide_ADD.tga", "DLG_CC_Guide_ADD")  -- 檔名, TET key
g_pPictureWindow1:SetPoint({ CHANGE_TIME = 0, LEFT_TOP = D3DXVECTOR2(0,0) })

g_pcancel_Button = g_pUIDialog:CreateButton()
g_pUIDialog:AddControl(g_pcancel_Button)
g_pcancel_Button:SetNormalTex("DLG_UI_Button17.tga", "Close_Window")
g_pcancel_Button:SetOverTex ("DLG_UI_Button17.tga", "Close_Window_Over")
g_pcancel_Button:SetDownTex ("DLG_UI_Button17.tga", "Close_Window_Over")
g_pcancel_Button:SetNormalPoint({ CHANGE_TIME=0, LEFT_TOP=D3DXVECTOR2(414,330) })
g_pcancel_Button:SetDownPoint({ ADD_SIZE_X=-2, ADD_SIZE_Y=-2, CHANGE_TIME=0, LEFT_TOP=D3DXVECTOR2(415,331) })
g_pcancel_Button:SetCustomMsgMouseUp(LV_UP_EVENT_MGR_CUSTOM_UI_MSG.LUEMCUM_CHANGE_CLASS_GUIDE_FIRST)
```

- 要點：每個控制項 `SetName`（進 `m_ControlsMap`，C++ 端 `GetControl(L"...")` 取回）；
  `SetPoint` 的表單 = `{ CHANGE_TIME, LEFT_TOP = D3DXVECTOR2, ADD_SIZE_X, ADD_SIZE_Y }`
  （按鈕三態各有自己的 Point，可做位移/縮放差異）；
  `SetTex(file, key)` 的第二參數是 **TET key**（§6）。

### 2.1 建構 API 全庫統計（919 檔）

| 方法 | 次數 | | 方法 | 次數 |
|---|---:|---|---|---:|
| CreatePicture | 11,302 | | CreateComboBox | 51 |
| CreateStatic | 4,037 | | CreateListBox | 33 |
| CreateButton | 2,557 | | CreateSlot | 16 |
| CreateRadioButton | 564 | | CreateNavigation / CreateControlList | 8 / 8 |
| CreateIMEEditBox | 107 | | CreateEditBox | 6 |
| CreateCheckBox | 100 | | CreateSlider / CreateMovie | 5 / 2 |

## 3. 控制項類型（`CKTDGUIDialog::Create*`，KTDGUIDialog.h:98-113）

```
CKTDGUIButton / CKTDGUICheckBox / CKTDGUIRadioButton
CKTDGUIEditBox / CKTDGUIIMEEditBox（IME 輸入，連 DLG_ChatBox_EditBox）
CKTDGUIStatic（容器：可 AddPicture 子圖）
CKTDGUIScrollBar / CKTDGUIComboBox / CKTDGUIListBox / CKTDGUISlider / CKTDGUINavigation
CKTDGUIContolList（NEW_SKILL_TREE_UI；類名拼字即如此）/ CKTDGUISlot（NEW_SKILL_TREE_UI）
CKTDGUIItem（道具格）/ CMovie（MOVIE_TEST）
```
- `AddControl` / `AddControl_Front`（h:116-118）；`CPictureData`（h:353，含
  VIBRATE_DATA 震動動畫）；`CMovieData`（h:549）。

## 4. 事件路由

```
控制項 SetCustomMsgMouseUp/Down/Over(int msg)（KTDGUIButton.h:83）
    或對話框 SetCloseCustomUIEventID(int) → SendCloseCustomUIEventID（KTDGUIDialog.cpp:2363）
    → CKTDXApp::KM_UI_CONTROL_CUSTOM_EVENT（KTDXApp.h:22）
    → Stage::MsgProc(KM_UI_CONTROL_CUSTOM_EVENT, eventID, (LPARAM)dialog)
    → 該 CX2UI* 類在 MsgProc 以 eventID switch（lua 產生的 enum，如
      LV_UP_EVENT_MGR_CUSTOM_UI_MSG / X2DIALOG_EVENT_*）
```
- 另有 `SendGameMessage(KM_UI_CONTROL_CUSTOM_EVENT, …)` 定時/跨系統事件
  （X2Main.cpp:2840 timed popup）。
- lua 檔尾常見 `g_pUIDialog:OnLoad`/事件函式註冊（編輯器產出）。

## 5. 動畫與行為

- **對話框移動佇列**：`DialogMoveItem{pos, color, fChangeTime, bIsAutoDelete}`
  （KTDGUIDialog.h:21）——`SetPos/SetColor` 帶時間的補間；`m_fAnimateTime`/
  `m_fChangeTime` 驅動（`GetIsMoving` cpp:2353）。預設 fMoveTime=0.07s。
- **按鈕 Point 補間**：`CHANGE_TIME` + `LEFT_TOP`/`ADD_SIZE_*`（三態各一組）。
- **Picture 震動**：`VIBRATE_DATA`（KTDGUIControl.h:353 起）。
- **模態**：`SetModal` + manager 的前後序檢查（modal dialog 鎖底層輸入）。

## 6. 資源：TGA + TET

- 每個 `SetTex(file, key)`：`file` = tga 貼圖，`key` = **TET 內的子矩形名**
  （`SetNormalTex(pFileName, key)` KTDGUIButton.h:46）。
- `.TET` 與其 tga 同名配對（datai020 有 8 個 `*.TET`；KGCMassFileManager 對
  `.TET` 特殊處理，KGCMassFileManager.cpp:899/1285 —— 隨主檔載入）。
- `tools/X2TETXETPreprocessingTool.cpp`：離線 TET/XET 預處理工具（編輯器側）。
- `SetNormalTex` 系列最終設 `CKTDGUIControl` 的 CPictureData 貼圖矩形 → 進
  普通 2D 批次（rendering/01 §4，UI 與遊戲共用 32 圖層組渲染路徑）。

## 7. WebGPU 移植對應

| 現有 | 對應 |
|------|------|
| lua 版面腳本 | **保持 lua**（或離線轉 JSON）——語法極薄（建構器+setter），移植成本低 |
| CKTDGUIControl 樹 | 保留同構樹 + 保留式渲染（UI 數百控制項，直接 CPU 頂點緩衝即可） |
| GetControl by name | map 不變 |
| KM_UI_CONTROL_CUSTOM_EVENT | 直接對應 WebUI 事件匯流（或保持內部匯流） |
| TET key → UV 矩形 | atlas UV 查表（每 tga+key → rect），渲染器不變 |

## 8. TODO
- [x] TET 檔案二進位格式 —— 已解（雙格式：二進位預處理檔 + Lua 源檔），見 §9.1。
- [x] `CKTDGUIControl::OnFrameRender` 與 MsgProc 全鏈 —— 已解，見 §9.2。
- [x] IMEEditBox 輸入法整合 —— 已解，見 §9.3。
- [x] `CKTDGUIContolList` 與 Slot 捲動/可見性機制 —— 已解，見 §9.4。
- [x] 各 CX2UI* eventID 對照 —— 已解（26 個 enum base 掃描），見 §9.5。

## 9. 細讀補完（原待辦）

### 9.1 TET 二進位格式（KTDXDeviceTET_Preprocessing.h/.cpp）
**雙格式**，`OpenFile`（cpp:19-62）先試二進位、失敗回落 Lua：
```
二進位（X2OPTIMIZE_TET_XET_PREPROCESSING，#pragma pack(1)）：
  KTETFormatHeader { DWORD m_dwMagic='TET '(KTET_FORMAT_MAGIC),
                     DWORD m_dwVersion=0x0100,
                     DWORD m_dwNumTextureUV }            (h:10-23)
  之後 numTextureUV 筆，每筆 = DWORD keyOffset + KTETFormatTextureUV {
      D3DXVECTOR2 leftTop, rightBottom, leftBottom(-1,-1), rightTop(-1,-1),
      rectSize }                                          (h:25-40)
  驗證長度 = sizeof(Header) + num×(4+sizeof(UV))；key 字串表經
  GetString(dwOffset)（WORD 長度前綴）查（cpp:57+）
Lua 版（舊 .tet = lua 腳本）：decl m_pTEX=TETProxy → DoMemoryNotEncrypt
  → proxy.AddRect_LUA(key, lt, rt, lb, rb) / RotateRect_LUA(key, deg)
  → PostProcess 匯出二進位 buffer（cpp:40-53, 751, 805）
載入路徑：CKTDXDeviceTexture::_Load 同名 "<deviceID 去尾3字>TET" mass 檔
  → DoMemoryNotEncrypt(proxy) → m_tet.Swap(proxy)（KTDXDeviceTexture.cpp:178-210）
  非優化建置則 swap 進 m_mapTexUVRect（KEY → TEXTURE_UV，rectSize/rotateValue）
```

### 9.2 渲染與事件鏈（KTDGUIControl/Dialog/DialogManager/Button）
```
渲染：CKTDGUIControl::OnFrameRender 基類空實現 return S_OK（Control.cpp:86-91）
  → CKTDGUIDialog::OnFrameRender（Dialog.cpp:416）遍歷 m_ControlsList：
    NEW_SKILL_TREE_UI 下僅 GetOutOfControlList()==false 者調
    pControl->OnFrameRender()（:465）與 OnFrameRenderEnd()（:476）
輸入鏈（上→下）：
  CKTDGUIDialogManager::MsgProc（:1074）：m_listDialog **倒序**（Z 最上優先）
    逐個 pDialog->MsgProc；被吃掉→bRet=true break；碰到
    enable&&show&&!modal 的 dialog 未吃→bRet=false break（modal 攔截）
  CKTDGUIDialog::MsgProc（:630）：
    ① CKTDGUIIMEEditBox::StaticMsgProc 全域搶先（:656）
    ② WM_KEY*：s_pControlFocus->HandleKeyboard（TAB/方向鍵切
       TabControlName 焦點，:709）
    ③ WM_MOUSE*：HandleMouse（:1513）——焦點控件（COMBOBOX/
       IME_EDITBOX）先吃 → 否則 m_ControlsList 倒序 ContainsPoint
       → pControl->HandleMouse（:1585）
  Button 狀態機 BUTTON_CONTROL_STATE：BCS_NORMAL/MOUSEOVER/MOUSEDOWN/
    DISABLE（Button.h enum）+ BUTTON_EVENT_MSG BEM_BUTTON_MOUSEOVER/
    MOUSEDOWN/MOUSEUP；ChangeState 重置 TexChangeData（Button.cpp:173+）
  事件外送三通道（SendInternelEvent → Stage::MsgProc）：
    KM_UI_CONTROL_CUSTOM_EVENT（wParam=SetCustomMsg* 的 id）
    KM_UI_CONTROL_EVENT（wParam=BEM_*）
    KM_UI_CONTROL_CUSTOM_FUNC（wParam=char* lua 函式名）
  Stage 分發：CX2State::MsgProc case KM_UI_CONTROL_CUSTOM_EVENT
    → UIManager::MsgProc（X2State.cpp:1239→1317）；CX2Game →
    UICustomEventProc（X2Game.cpp case KM_UI_CONTROL_CUSTOM_EVENT）
```

### 9.3 IMEEditBox（KTDGUIIMEEditBox.h/.cpp）
```
類別 CKTDGUIIMEEditBox : CKTDGUIControl；事件 IEEM_CHANGE / IEEM_ENTER（h:8-12）
Win32 IME 經**函式指標表**（可 Dummy 換底）：_ImmGetCompositionStringW /
  _ImmGetCandidateListW / _ImmGetContext / _ImmGetOpenStatus / _ImmSetOpenStatus /
  _ImmGetConversionStatus / _ImmGetDefaultIMEWnd / _ImmGetIMEFileNameA /
  _ImmGetVirtualKey / _ImmSetConversionStatus（cpp:38-50 靜態成員預設 Dummy_*）
靜態全域：Initialize/Uninitialize/StaticOnCreateDevice/StaticMsgProc、
  EnableImeSystem；StaticMsgProc 被每個 Dialog::MsgProc 最先調用（:656）
實例：HandleKeyboard/HandleMouse/MsgProc/EBProc、OnFocusIn/Out、IsKorean、
  PumpMessage、RenderCandidateReadingWindow/RenderComposition（繪候選窗/
  組合串，s_ptCompString 每幀更新 :78）
輸入限制 API：SetLengthLimit/SetWidthLimit/SetLineLimit/SetByteLimit、
  SetOneCharMode/SetOnlyNumMode/SetOnlyNumAndEnglishMode、
  SetMultiLineOption(groupID, groupSequence)、SetEnablePaste
自訂訊息：SetCustomMsgChange/Enter/FocusOut(/FocusIn)
IMM 狀態：s_ImeState = IMEUI_STATE_ON/OFF ← ImmGetOpenStatus（:769-779）；
  組合串位置每幀更新；IME 檔案名/虛擬鍵經 _ImmGetIMEFileNameA 等
```

### 9.4 CKTDGUIContolList 捲動/可見性（KTDGUIControlList.h/.cpp）
```
資料：ControlVectorMap = map<pair<row,col>, vector<ControlInfo>>，
  ControlInfo{pControl, bUseAbsolutePos}；InsertItem(control,row,col)
檢視：m_iTopIndexX/Y（左上角 cell）、m_iViewSizeX/Y（可視 cell 數）、
  m_iScrollOffsetX/Y（cell 像素步長）、內建 m_pScrollBarX/Y
UpdateRenderControlList（cpp:161-203）：遍歷所有 cell，
  [topIndex, top+viewSize) 內 → SetOffsetPos(相對座標) +
  SetOutOfControlList(false) + push m_vecNowControls；
  視野外 → SetOutOfControlList(true) —— **控件不銷毀，只標記**
（KTDGUIControl.h:837-838 Get/SetOutOfControlList → m_bOutofList）
Dialog 端：OnFrameRender/End、HandleMouse、ContainsPoint、焦點檢查
  皆 `GetOutOfControlList()==false` 才處理（Dialog.cpp:348/465/476/1578/
  1871/1909/1953）→ 視野外控件不繪不響應 = 軟式虛擬化
捲動：SetIndex(topX,topY) / SetScrollOffset / OnFrameMove 同步捲軸；
  SetCustomMsgScroll → KM_UI_CONTROL_CUSTOM_EVENT；MsgProc 直接 return false
  （:389，捲動事件由 scroll bar 與外部 wheel 處理）
技能樹用法：X2UISkillTree.cpp 取 L"SkillTreeControlList"（:886/:1150/:1822/
  :2494），InsertItem 把 Slot/Static/Button 等 8-10 控件塞進 cell（:1871-1884），
  OnMouseWheel → GetYScroolBar()->Scroll（:886+），Navigation 拖曳 →
  SetIndex(0, y)（:1150-1170）
```

### 9.5 CX2UI* eventID 對照（enum base 掃描，X2Lib/X2UI*.h）
模式：每 UI 一個 `*_CUSTOM_MSG` enum（base=千位分段），控制項
`SetCustomMsgMouseUp/Down/Over/Out/DblClk/RightUp`（Button）、
`SetCustomMsgChange/Enter`（EditBox）綁 id → KM_UI_CONTROL_CUSTOM_EVENT →
Stage → UIManager::MsgProc 依序呼叫各 UI 的 MsgProc → `case <ID>:`（X2UIManager.cpp:458+，內建依序：GuildSkillTree :499、HeroMatch :508、QuickSlot :515、Messenger :533、PostBox :543、SecurityPad :553…）。
| 檔 | enum | base | ~ids |
|---|---|---|---|
| X2UIInventory | UIM_* | 11000 | 120（MsgProc case 119，X2UIInventory.cpp:1170） |
| X2UIWatch | UWCM | 13000 | 1 |
| X2UIPersonalShop | UPSCM | 16000 | 25 |
| X2UIPersonalTrade | UPTCM | 19000 | 14 |
| X2UIShop | USCM | 20000 | 45 |
| X2UIManufacture | UMCM | 21000 | 23 |
| X2UIQuestReceive | UQRCM | 24000 | 21 |
| X2UIQuest | QUCM | 25000 | 16 |
| X2UISkillTree(New) | STUCM | 29000 | 43/68 |
| X2UITempInventory | UTICM | 30000 | 5 |
| X2UIRankingInfo | URICM | 31000 | 16 |
| X2UIItemExchangeShop | IESCM | 33000 | 10 |
| X2UIPrivateBank | UPBCM | 34000 | 15 |
| X2UIComboTree | CTUCM | 35300 | 12 |
| X2UIGuildSkillTree(Info) | GSTUCM/GSTICM | 36000/37100 | 33/33 |
| X2UIGuildBoard | UGBCM | 37000 | 28 |
| X2UIPersonalShopBoard | UPSBCM | 38000 | 39 |
| X2UISocketItem | USICM | 40000 | 6 |
| X2UIQuestNew | UQNCM | 41000 | 40 |
| X2UIPetInfo | PLUCM | 44001 | 31 |
| X2UIPetInventory | PIUCM | 45000 | 4 |
| X2UIResolveItem / Synthesis | URICM/USICM | 49100/49200 | 5/4 |
| X2UIBingo / RecordVideo | UBCM/URVCM | 52000 | 8/6 |
（SetCustomMsg 呼叫共 57 處 / 11 檔有實際綁定；其餘 enum 供 Dialog lua
 SetEventID 引用。X2UIInventory UIM_EXIT=11000 起見 X2UIInventory.h:40。）
