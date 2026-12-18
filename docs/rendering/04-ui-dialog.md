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
- [ ] TET 檔案二進位格式（讀 KGCMassFileManager :1285 附近與裝載路徑）。
- [ ] `CKTDGUIControl::OnFrameRender` 與事件 MsgProc 全鏈（hover/按下/焦點）。
- [ ] IMEEditBox 輸入法整合（Win32 IME → 字串）。
- [ ] `CKTDGUIContolList`（技能樹捲動清單）與 Slot 的虛擬化機制。
- [ ] 各 CX2UI* 的 MsgProc eventID 對照表（散在 x2/ 各檔）。
