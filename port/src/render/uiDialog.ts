/**
 * rendering/04 — UI 對話框（doc04 §1 架構 / §2 lua 版面 / §4 事件 / §5 補間 / §9.2 全鏈）
 *
 * 來源行號（本地 KTDXLIB 已 grep 核對）：
 * - 架構：KTDGUIDialogManager.{h:17-23, cpp:1251}（m_listDialog AddDlg/UnmanageDlg/
 *   DeleteDlg、OnFrameRender bFront 前後兩組 cpp:891、ChangeLayer :526、
 *   CheckFrontModalDlg h:39-40）；KTDGUIDialog.{h:571, cpp:2743}
 *   （m_ControlsMap h:452 SetName 為鍵、GetControl h:133-134、
 *   OpenScriptFile cpp:2300 → lua_tinker decl g_pUIDialog）
 * - 圖層：X2Define.h:1845（XDL_NORMAL 0-4/MESSENGER 100/OPTION 200/
 *   GAME_EDIT 300/POP_UP 400/DIRECTING 500；DLG lua SetLayer 全庫 446 處）
 * - MsgProc 管理端：KTDGUIDialogManager.cpp:1074-1112（**倒序** end→begin、
 *   被吃→bRet=true break；enable&&show&&!modal 未吃→bRet=false break——
 *   已 grep 原碼 :1099/:1102 確認 doc 條件字面）
 * - MsgProc 對話框端：KTDGUIDialog.cpp:630（enable/show false→false、
 *   IME StaticMsgProc 搶先 :656、KEY: KEYUP 時 TAB/RIGHT/DOWN→
 *   GetTabControlName 查 m_ControlsMap→RequestFocus、LEFT/UP→
 *   GetPrevTabControlName :709、焦點 HandleKeyboard、MOUSE:
 *   HandleMouse :1513 —— 焦點控件（UCT_COMBOBOX/UCT_IME_EDITBOX）先吃
 *   → m_ControlsList **倒序** ContainsPoint&&enable&&show&&!outOfList
 *   → pControl->HandleMouse :1585）
 * - Button：KTDGUIButton.h:6-13（BCS_NORMAL/MOUSEOVER/MOUSEDOWN/DISABLE）、
 *   :18-20（BEM_BUTTON_MOUSEOVER/MOUSEDOWN/MOUSEUP）、
 *   HandleMouse cpp:406（DOWN→RequestFocus+ChangeState(MOUSEDOWN)、
 *   LUP→ContainsPoint&&hasFocus→LButtonMouseUp、LUP 恒 return true、
 *   DBLCLK/RIGHTUP custom）、LButtonMouseUp cpp:1205（clearFocus、
 *   custom!=-1→CUSTOM_EVENT else SendGameMessage(EVENT,BEM_MOUSEUP)、
 *   CUSTOM_FUNC、ChangeState(BCS_NORMAL)）、
 *   ChangeState cpp:491（同態&& !force return；改態重置 TexChangeData；
 *   NORMAL: m_bMouseOut→發 CustomMsgMouseOut；MOUSEOVER/MOUSEDOWN:
 *   custom!=-1→CUSTOM else→EVENT BEM、CUSTOM_FUNC 另發；
 *   EndPoint=各態 Point（fallback Normal）、NowPoint.fChangeTime=0 重啟補間）
 * - 動畫：KTDGUIDialog.h:21（DialogMoveItem{pos,color,fChangeTime,
 *   bIsAutoDelete}）、SetPos/SetColor 帶時間補間、GetIsMoving cpp:2353、
 *   預設 fMoveTime=0.07s；按鈕 Point 補間 CHANGE_TIME+LEFT_TOP+ADD_SIZE_*
 * - 事件三通道（§9.2）：KM_UI_CONTROL_CUSTOM_EVENT（wParam=SetCustomMsg* id）/
 *   KM_UI_CONTROL_EVENT（wParam=BEM_*）/ KM_UI_CONTROL_CUSTOM_FUNC（wParam=
 *   函式名）→ Stage::MsgProc（X2State.cpp:1239→1317 UIManager::MsgProc）
 * - ControlList 虛擬化：KTDGUIControlList.cpp:161-203（cell grid、
 *   topIndex/viewSize/scrollOffset、視野外 SetOutOfControlList(true)
 *   **控件不銷毀只標記**、場內 SetOffsetPos+push m_vecNowControls；
 *   Dialog 端 :348/465/476/1578 皆 outOfList==false 才處理）
 * - 焦點：CKTDGUIControl::s_pControlFocus 靜態全域；RequestFocus/
 *   ClearFocus（Button.cpp LButtonMouseUp:1205）
 * - 預設 modal=true（KTDGUIDialog.cpp:25）
 *
 * WebGPU 對應（doc04 §7）：lua 版面 → 程式化 Create*（同構，離線轉譯另計）、
 * 控制項樹保留 + 保留式渲染（本檔 collectDraw → 呼叫端合批）、
 * KM_UI_CONTROL_CUSTOM_EVENT → 內部事件匯流 listener、
 * TET key → UV 矩形（見 tet.ts）。
 */

// ---------------------------------------------------------------------------
// §9.2 事件三通道 + §1 圖層 + §3 按鈕狀態
// ---------------------------------------------------------------------------

export enum UIChannel {
  /** wParam = SetCustomMsg* 的 id */
  KM_UI_CONTROL_CUSTOM_EVENT = 'custom',
  /** wParam = BEM_* */
  KM_UI_CONTROL_EVENT = 'builtin',
  /** wParam = lua 函式名 */
  KM_UI_CONTROL_CUSTOM_FUNC = 'func',
}

export interface UIEvent {
  channel: UIChannel;
  wParam: number | string;
  source: UIControl;
  dialog: UIDialog;
}
export type UIEventListener = (e: UIEvent) => void;

/** X2_DIALOG_LAYER（X2Define.h:1845） */
export enum DialogLayer {
  XDL_NORMAL_0 = 0,
  XDL_NORMAL_1 = 1,
  XDL_NORMAL_2 = 2,
  XDL_NORMAL_3 = 3,
  XDL_NORMAL_4 = 4,
  XDL_MESSENGER = 100,
  XDL_OPTION = 200,
  XDL_GAME_EDIT = 300,
  XDL_POP_UP = 400,
  XDL_DIRECTING = 500,
}

/** BUTTON_CONTROL_STATE（KTDGUIButton.h:6-13） */
export enum ButtonState {
  BCS_NORMAL = 0,
  BCS_MOUSEOVER = 1,
  BCS_MOUSEDOWN = 2,
  BCS_DISABLE = 3,
  BCS_END = 4,
}

/** BUTTON_EVENT_MSG（KTDGUIButton.h:18-20） */
export enum ButtonEventMsg {
  BEM_BUTTON_MOUSEOVER = 0,
  BEM_BUTTON_MOUSEDOWN = 1,
  BEM_BUTTON_MOUSEUP = 2,
}

// ---------------------------------------------------------------------------
// 訊息（Win32 WM_* 精簡集）與 Point 補間（§2 SetPoint 表單）
// ---------------------------------------------------------------------------

export type UIMouseMsg =
  | 'MOUSEMOVE' | 'LBUTTONDOWN' | 'LBUTTONUP' | 'RBUTTONDOWN' | 'RBUTTONUP'
  | 'DBLCLK' | 'MOUSEWHEEL';

export interface UIMessage {
  kind: 'mouse' | 'key';
  mouse?: UIMouseMsg;
  /** 'TAB'|'LEFT'|'RIGHT'|'UP'|'DOWN'|... */
  key?: string;
  /** UI 虛擬座標（1280×720 空間） */
  x?: number;
  y?: number;
  wheel?: number;
}

/** SetPoint 表單：{ CHANGE_TIME, LEFT_TOP, ADD_SIZE_X, ADD_SIZE_Y }（§2） */
export interface PointData {
  changeTime: number;
  leftTop: [number, number];
  addSizeX?: number;
  addSizeY?: number;
}

// ---------------------------------------------------------------------------
// §3 控制項基類（CKTDGUIControl 精簡）
// ---------------------------------------------------------------------------

/** 保留式渲染命令（doc04 §7：CPU 端合批） */
export interface UIDrawCmd {
  /** dialog 相對座標 */
  x: number;
  y: number;
  w: number;
  h: number;
  color: [number, number, number, number];
  /** 文字（null = 色塊；字元走 atlas） */
  text?: string;
}

export class UIControl {
  name = '';
  dialog: UIDialog | null = null;
  enable = true;
  show = true;
  /** §9.4 視野外標記（GetOutOfControlList）—— 不銷毀只標記 */
  outOfList = false;
  /** dialog 相對座標/尺寸 */
  pos: [number, number] = [0, 0];
  size: [number, number] = [0, 0];
  /** Tab 焦點鏈（GetTabControlName / GetPrevTabControlName，:709） */
  tabIndex = '';
  prevTabIndex = '';
  /** ControlList 場內偏移（SetOffsetPos） */
  offsetPos: [number, number] = [0, 0];
  /** 焦點控件吃滑鼠（原 UCT_COMBOBOX/UCT_IME_EDITBOX 型，:1513） */
  eatsFocusMouse = false;
  hasFocus = false;
  /** 目前 hover 中（MOUSEMOVE 離開判定用——原版由 OnMouseMove 鏈驅動） */
  isMouseOver = false;

  containsPoint(pt: [number, number]): boolean {
    const ax = this.dialog ? this.dialog.pos[0] : 0;
    const ay = this.dialog ? this.dialog.pos[1] : 0;
    const x = ax + this.pos[0] + this.offsetPos[0];
    const y = ay + this.pos[1] + this.offsetPos[1];
    return pt[0] >= x && pt[0] <= x + this.size[0] && pt[1] >= y && pt[1] <= y + this.size[1];
  }

  handleMouse(_m: UIMessage): boolean {
    return false;
  }

  handleKeyboard(_m: UIMessage): boolean {
    return false;
  }

  onFrameMove(_dt: number): void {}

  /** 渲染命令收集（OnFrameRender 遍歷呼叫） */
  collectDraw(_out: UIDrawCmd[]): void {}
}

// ---------------------------------------------------------------------------
// 焦點（s_pControlFocus 靜態全域，原 CKTDGUIControl 靜態成員）
// ---------------------------------------------------------------------------

let controlFocus: UIControl | null = null;

export function getControlFocus(): UIControl | null {
  return controlFocus;
}

export function setControlFocus(c: UIControl | null): void {
  controlFocus = c;
}

// ---------------------------------------------------------------------------
// UIButton（KTDGUIButton 直譯：狀態機 + 三通道事件 + Point 補間）
// ---------------------------------------------------------------------------

export class UIButton extends UIControl {
  state: ButtonState = ButtonState.BCS_NORMAL;
  /** 三態顏色（原 SetNormalTex/Over/Down → CPictureData；demo 以色代貼圖） */
  colors: Record<number, [number, number, number, number]> = {
    [ButtonState.BCS_NORMAL]: [0.22, 0.26, 0.38, 0.92],
    [ButtonState.BCS_MOUSEOVER]: [0.32, 0.42, 0.62, 0.96],
    [ButtonState.BCS_MOUSEDOWN]: [0.12, 0.15, 0.26, 0.96],
    [ButtonState.BCS_DISABLE]: [0.2, 0.2, 0.2, 0.5],
  };
  /** 三態 Point（各態一組，可位移/縮放差異，§2） */
  normalPoint: PointData | null = null;
  mouseOverPoint: PointData | null = null;
  downPoint: PointData | null = null;
  /** 補間現值/目標（NowPoint → EndPoint，CHANGE_TIME 驅動） */
  private nowLeftTop: [number, number] = [0, 0];
  private nowAddSize: [number, number] = [0, 0];
  private fromLeftTop: [number, number] = [0, 0];
  private fromAddSize: [number, number] = [0, 0];
  private endLeftTop: [number, number] = [0, 0];
  private endAddSize: [number, number] = [0, 0];
  private tweenElapsed = 0;
  private tweenDuration = 0;
  /** custom msg id（-1 = 未設，原 m_CustomMsg*） */
  customMsgMouseUp = -1;
  customMsgMouseDown = -1;
  customMsgMouseOver = -1;
  customMsgMouseOut = -1;
  customMsgMouseDblClk = -1;
  customMsgMouseRightUp = -1;
  /** CUSTOM_FUNC（原 m_CustomFunc*） */
  customFuncMouseUp = '';
  customFuncMouseDown = '';
  customFuncMouseOver = '';
  private mouseOut = false; // m_bMouseOut

  /** SetNormalPoint（lua 表單直入） */
  setNormalPoint(p: PointData): void {
    this.normalPoint = p;
    if (this.state === ButtonState.BCS_NORMAL && this.tweenDuration === 0) {
      this.nowLeftTop = [...p.leftTop];
      this.pos = [...p.leftTop];
      this.endLeftTop = [...p.leftTop];
    }
  }

  setMouseOverPoint(p: PointData): void {
    this.mouseOverPoint = p;
  }

  setDownPoint(p: PointData): void {
    this.downPoint = p;
  }

  setCustomMsgMouseUp(id: number): void {
    this.customMsgMouseUp = id;
  }

  setCustomMsgMouseDown(id: number): void {
    this.customMsgMouseDown = id;
  }

  setCustomMsgMouseOver(id: number): void {
    this.customMsgMouseOver = id;
  }

  setCustomMsgMouseOut(id: number): void {
    this.customMsgMouseOut = id;
  }

  /** ChangeState（KTDGUIButton.cpp:491 直譯） */
  changeState(s: ButtonState, bForce = false): void {
    if (this.state === s && !bForce) return;
    if (this.state !== s && !bForce) {
      // 重置 TexChangeData（m_SequenceID/m_fShowTime/m_bEndTexChange）
      this.tweenElapsed = 0;
    }
    this.state = s;
    const restartTween = (target: PointData | null, fallback: PointData | null): void => {
      const p = target ?? fallback ?? this.normalPoint;
      if (!p) return;
      this.fromLeftTop = [...this.nowLeftTop];
      this.fromAddSize = [...this.nowAddSize];
      this.endLeftTop = [...p.leftTop];
      this.endAddSize = [p.addSizeX ?? 0, p.addSizeY ?? 0];
      this.tweenDuration = p.changeTime;
      this.tweenElapsed = 0;
      if (p.changeTime <= 0) {
        this.nowLeftTop = [...p.leftTop];
        this.nowAddSize = [p.addSizeX ?? 0, p.addSizeY ?? 0];
        this.pos = [...p.leftTop];
      }
    };
    switch (this.state) {
      case ButtonState.BCS_NORMAL: {
        if (this.mouseOut) {
          this.mouseOut = false;
          if (this.customMsgMouseOut !== -1) {
            this.emit(UIChannel.KM_UI_CONTROL_CUSTOM_EVENT, this.customMsgMouseOut);
          }
        }
        restartTween(this.normalPoint, null);
        break;
      }
      case ButtonState.BCS_MOUSEOVER: {
        restartTween(this.mouseOverPoint, this.normalPoint);
        if (this.customMsgMouseOver !== -1) {
          this.emit(UIChannel.KM_UI_CONTROL_CUSTOM_EVENT, this.customMsgMouseOver);
        } else {
          this.emit(UIChannel.KM_UI_CONTROL_EVENT, ButtonEventMsg.BEM_BUTTON_MOUSEOVER);
        }
        if (this.customFuncMouseOver !== '') {
          this.emit(UIChannel.KM_UI_CONTROL_CUSTOM_FUNC, this.customFuncMouseOver);
        }
        break;
      }
      case ButtonState.BCS_MOUSEDOWN: {
        restartTween(this.downPoint, this.normalPoint);
        if (this.customMsgMouseDown !== -1) {
          this.emit(UIChannel.KM_UI_CONTROL_CUSTOM_EVENT, this.customMsgMouseDown);
        } else {
          this.emit(UIChannel.KM_UI_CONTROL_EVENT, ButtonEventMsg.BEM_BUTTON_MOUSEDOWN);
        }
        if (this.customFuncMouseDown !== '') {
          this.emit(UIChannel.KM_UI_CONTROL_CUSTOM_FUNC, this.customFuncMouseDown);
        }
        break;
      }
      case ButtonState.BCS_DISABLE:
      default:
        break;
    }
  }

  /** LButtonMouseUp（cpp:1205 直譯：clearFocus → custom else BEM → func → NORMAL） */
  private lButtonMouseUp(): void {
    this.dialog?.clearFocus();
    if (this.customMsgMouseUp !== -1) {
      this.emit(UIChannel.KM_UI_CONTROL_CUSTOM_EVENT, this.customMsgMouseUp);
    } else {
      this.emit(UIChannel.KM_UI_CONTROL_EVENT, ButtonEventMsg.BEM_BUTTON_MOUSEUP);
    }
    if (this.customFuncMouseUp !== '') {
      this.emit(UIChannel.KM_UI_CONTROL_CUSTOM_FUNC, this.customFuncMouseUp);
    }
    this.changeState(ButtonState.BCS_NORMAL);
  }

  private emit(channel: UIChannel, wParam: number | string): void {
    this.dialog?.manager?.emit({ channel, wParam, source: this, dialog: this.dialog });
  }

  /** HandleMouse（cpp:406 直譯 + MOUSEMOVE hover 補全） */
  override handleMouse(m: UIMessage): boolean {
    if (!this.enable || !this.show) return false;
    const pt: [number, number] = [m.x ?? 0, m.y ?? 0];
    switch (m.mouse) {
      case 'LBUTTONDOWN':
      case 'RBUTTONDOWN': {
        if (this.containsPoint(pt)) {
          if (!this.hasFocus) {
            // CheckDlg（管理端在冊）→ RequestFocus
            if (this.dialog && this.dialog.manager) this.dialog.requestFocus(this);
          }
          this.changeState(ButtonState.BCS_MOUSEDOWN);
          return true;
        }
        break;
      }
      case 'DBLCLK': {
        if (this.containsPoint(pt)) {
          if (this.customMsgMouseDblClk !== -1) {
            this.emit(UIChannel.KM_UI_CONTROL_CUSTOM_EVENT, this.customMsgMouseDblClk);
          }
          return true;
        }
        break;
      }
      case 'LBUTTONUP': {
        // 原碼：ContainsPoint && hasFocus → LButtonMouseUp；恒 return true
        if (this.containsPoint(pt) && this.hasFocus) this.lButtonMouseUp();
        return true;
      }
      case 'RBUTTONUP': {
        if (this.containsPoint(pt) && this.hasFocus) {
          if (this.customMsgMouseRightUp !== -1) {
            this.emit(UIChannel.KM_UI_CONTROL_CUSTOM_EVENT, this.customMsgMouseRightUp);
          }
          this.changeState(ButtonState.BCS_MOUSEOVER);
          return true;
        }
        break;
      }
      case 'MOUSEMOVE': {
        // hover（原版由 OnMouseMove 鏈驅動，port 直入狀態機）
        if (this.containsPoint(pt)) {
          this.isMouseOver = true;
          if (this.state === ButtonState.BCS_NORMAL) this.changeState(ButtonState.BCS_MOUSEOVER);
        } else {
          this.isMouseOver = false;
          if (this.state === ButtonState.BCS_MOUSEOVER) {
            this.mouseOut = true;
            this.changeState(ButtonState.BCS_NORMAL);
          }
        }
        break;
      }
      default:
        break;
    }
    return false;
  }

  override onFrameMove(dt: number): void {
    if (this.tweenDuration > 0 && this.tweenElapsed < this.tweenDuration) {
      this.tweenElapsed = Math.min(this.tweenDuration, this.tweenElapsed + dt);
      const r = this.tweenDuration > 0 ? this.tweenElapsed / this.tweenDuration : 1;
      this.nowLeftTop = [
        this.fromLeftTop[0] + (this.endLeftTop[0] - this.fromLeftTop[0]) * r,
        this.fromLeftTop[1] + (this.endLeftTop[1] - this.fromLeftTop[1]) * r,
      ];
      this.nowAddSize = [
        this.fromAddSize[0] + (this.endAddSize[0] - this.fromAddSize[0]) * r,
        this.fromAddSize[1] + (this.endAddSize[1] - this.fromAddSize[1]) * r,
      ];
      this.pos = [...this.nowLeftTop];
      if (this.tweenElapsed >= this.tweenDuration) {
        this.nowLeftTop = [...this.endLeftTop];
        this.nowAddSize = [...this.endAddSize];
        this.pos = [...this.endLeftTop];
      }
    }
  }

  override collectDraw(out: UIDrawCmd[]): void {
    if (!this.show) return;
    const dx = this.dialog ? this.dialog.pos[0] : 0;
    const dy = this.dialog ? this.dialog.pos[1] : 0;
    out.push({
      x: dx + this.pos[0] + this.offsetPos[0],
      y: dy + this.pos[1] + this.offsetPos[1],
      w: this.size[0] + this.nowAddSize[0],
      h: this.size[1] + this.nowAddSize[1],
      color: this.colors[this.state] ?? this.colors[ButtonState.BCS_NORMAL],
    });
  }
}

// ---------------------------------------------------------------------------
// UIStatic / UIPicture（§2 CreateStatic/CreatePicture + AddPicture 嵌套）
// ---------------------------------------------------------------------------

export class UIPicture extends UIControl {
  /** SetTex(file, key)：key = TET 子矩形名（§6） */
  texFile = '';
  texKey = '';
  point: PointData | null = null;

  setTex(file: string, key: string): void {
    this.texFile = file;
    this.texKey = key;
  }

  setPoint(p: PointData): void {
    this.point = p;
    this.pos = [...p.leftTop];
  }

  override collectDraw(out: UIDrawCmd[]): void {
    if (!this.show) return;
    const dx = this.dialog ? this.dialog.pos[0] : 0;
    const dy = this.dialog ? this.dialog.pos[1] : 0;
    out.push({
      x: dx + this.pos[0] + this.offsetPos[0],
      y: dy + this.pos[1] + this.offsetPos[1],
      w: this.size[0],
      h: this.size[1],
      color: [1, 1, 1, 0.6],
    });
  }
}

export class UIStatic extends UIControl {
  /** 容器：可 AddPicture 子圖（§2 範本） */
  pictures: UIPicture[] = [];

  addPicture(p: UIPicture): void {
    p.dialog = this.dialog;
    p.pos = [this.pos[0] + p.pos[0], this.pos[1] + p.pos[1]];
    this.pictures.push(p);
  }

  override onFrameMove(dt: number): void {
    for (const p of this.pictures) p.onFrameMove(dt);
  }

  override collectDraw(out: UIDrawCmd[]): void {
    if (!this.show) return;
    for (const p of this.pictures) p.collectDraw(out);
  }
}

// ---------------------------------------------------------------------------
// UIDialog（KTDGUIDialog：控制項表 + 補間佇列 + MsgProc 路由）
// ---------------------------------------------------------------------------

/** DialogMoveItem（KTDGUIDialog.h:21）：SetPos 帶時間補間 */
interface DialogMoveItem {
  from: [number, number];
  to: [number, number];
  fChangeTime: number;
  elapsed: number;
}

export class UIDialog {
  name = '';
  pos: [number, number] = [0, 0];
  /** 原預設 m_bModal = true（KTDGUIDialog.cpp:25） */
  modal = true;
  front = false;
  layer: DialogLayer = DialogLayer.XDL_NORMAL_0;
  enable = true;
  show = true;
  closeCustomUIEventID = -1;
  /** fMoveTime 預設 0.07s（§5） */
  moveTime: number;
  manager: DialogManager | null = null;
  /** lua 檔名（記錄；script本體離線轉譯，doc04 §7） */
  scriptName: string;

  readonly controlsMap = new Map<string, UIControl>();
  readonly controlsList: UIControl[] = [];
  private moveQueue: DialogMoveItem[] = [];

  constructor(scriptName = '', moveTime = 0.07, layer: DialogLayer = DialogLayer.XDL_NORMAL_0) {
    this.scriptName = scriptName;
    this.name = scriptName; // lua SetName 可再覆寫
    this.moveTime = moveTime;
    this.layer = layer;
  }

  // ── §2/§3 建構 API（lua Create* 同構） ──

  createButton(): UIButton {
    return new UIButton();
  }

  createStatic(): UIStatic {
    return new UIStatic();
  }

  createPicture(): UIPicture {
    return new UIPicture();
  }

  addControl(c: UIControl): void {
    c.dialog = this;
    this.controlsList.push(c);
    if (c.name !== '') this.controlsMap.set(c.name, c);
  }

  addControlFront(c: UIControl): void {
    c.dialog = this;
    this.controlsList.unshift(c);
    if (c.name !== '') this.controlsMap.set(c.name, c);
  }

  /** GetControl(name|index)（h:133-134） */
  getControl(nameOrIndex: string | number): UIControl | null {
    if (typeof nameOrIndex === 'number') {
      return this.controlsList[nameOrIndex] ?? null;
    }
    return this.controlsMap.get(nameOrIndex) ?? null;
  }

  // ── §1 屬性 setter ──

  setName(n: string): void {
    this.name = n;
  }

  /** SetPos 帶時間補間（DialogMoveItem 佇列，§5） */
  setPos(x: number, y: number, fChangeTime?: number): void {
    const t = fChangeTime ?? this.moveTime;
    if (t <= 0) {
      this.pos = [x, y];
      return;
    }
    this.moveQueue.push({ from: [...this.pos], to: [x, y], fChangeTime: t, elapsed: 0 });
  }

  setModal(b: boolean): void {
    this.modal = b;
  }

  setFront(b: boolean): void {
    this.front = b;
  }

  setLayer(l: DialogLayer): void {
    this.manager?.changeLayer(this, l);
    this.layer = l;
  }

  setCloseCustomUIEventID(id: number): void {
    this.closeCustomUIEventID = id;
  }

  /** GetIsMoving（cpp:2353） */
  getIsMoving(): boolean {
    return this.moveQueue.length > 0;
  }

  // ── 焦點 ──

  requestFocus(c: UIControl): void {
    if (controlFocus) controlFocus.hasFocus = false;
    controlFocus = c;
    c.hasFocus = true;
  }

  clearFocus(): void {
    if (controlFocus) controlFocus.hasFocus = false;
    controlFocus = null;
  }

  // ── 幀更新 ──

  onFrameMove(dt: number): void {
    // SetPos 補間佇列（§5：m_fAnimateTime/m_fChangeTime 驅動）
    if (this.moveQueue.length > 0) {
      const head = this.moveQueue[0];
      head.elapsed += dt;
      const r = Math.min(1, head.elapsed / head.fChangeTime);
      this.pos = [
        head.from[0] + (head.to[0] - head.from[0]) * r,
        head.from[1] + (head.to[1] - head.from[1]) * r,
      ];
      if (r >= 1) this.moveQueue.shift();
    }
    for (const c of this.controlsList) c.onFrameMove(dt);
  }

  // ── §9.2 MsgProc（KTDGUIDialog.cpp:630 直譯） ──

  msgProc(m: UIMessage): boolean {
    if (!this.enable || !this.show) return false;

    if (m.kind === 'key') {
      // ② WM_KEY*：KEYUP 時 TAB 鏈切焦點（:709）
      if (m.key === 'TAB' || m.key === 'RIGHT' || m.key === 'DOWN') {
        const target = controlFocus ? this.controlsMap.get(controlFocus.tabIndex) : undefined;
        if (target) {
          this.requestFocus(target);
          return true;
        }
      } else if (m.key === 'LEFT' || m.key === 'UP') {
        const target = controlFocus ? this.controlsMap.get(controlFocus.prevTabIndex) : undefined;
        if (target) {
          this.requestFocus(target);
          return true;
        }
      }
      // 焦點控件 HandleKeyboard
      if (controlFocus && controlFocus.dialog === this && controlFocus.enable && controlFocus.show) {
        if (controlFocus.handleKeyboard(m)) return true;
      }
      return false;
    }

    // ③ WM_MOUSE*（HandleMouse :1513）：焦點控件（editbox 型）先吃
    if (
      controlFocus &&
      controlFocus.dialog === this &&
      controlFocus.enable &&
      controlFocus.show &&
      controlFocus.eatsFocusMouse
    ) {
      if (controlFocus.handleMouse(m)) return true;
    }
    if (this.controlsList.length === 0) return false;
    // m_ControlsList 倒序（Z 最上優先）
    for (let i = this.controlsList.length - 1; i >= 0; i--) {
      const c = this.controlsList[i];
      if (!c) continue;
      const pt: [number, number] = [m.x ?? 0, m.y ?? 0];
      const inHit =
        c.containsPoint(pt) && c.enable && c.show && !c.outOfList; // NEW_SKILL_TREE_UI：視野外不處理
      // hover 中的控件即使滑鼠移出也收 MOUSEMOVE（離開判定；原版 OnMouseMove 鏈）
      if (inHit || (m.mouse === 'MOUSEMOVE' && c.isMouseOver && c.enable && c.show)) {
        if (c.handleMouse(m)) return true;
      }
    }
    return false;
  }

  // ── 渲染（OnFrameRender 遍歷 m_ControlsList，:416/:465） ──

  onFrameRender(sink: (cmd: UIDrawCmd) => void): void {
    if (!this.show) return;
    const cmds: UIDrawCmd[] = [];
    for (const c of this.controlsList) {
      if (c.outOfList) continue; // :465 outOfList==false 才處理
      c.collectDraw(cmds);
    }
    for (const c of cmds) sink(c);
  }
}

// ---------------------------------------------------------------------------
// DialogManager（KTDGUIDialogManager：list + 倒序路由 + 前後渲染 + 圖層）
// ---------------------------------------------------------------------------

export class DialogManager {
  private list: UIDialog[] = [];
  private listeners: UIEventListener[] = [];

  addDlg(d: UIDialog): void {
    d.manager = this;
    this.list.push(d);
    this.sortByLayer();
  }

  /** DeleteDlg：移除（呼叫端負責銷毀） */
  deleteDlg(d: UIDialog): void {
    this.unmanageDlg(d);
    d.manager = null;
  }

  /** UnmanageDlg（h:17-23）：只出 list */
  unmanageDlg(d: UIDialog): void {
    const i = this.list.indexOf(d);
    if (i >= 0) this.list.splice(i, 1);
  }

  /** ChangeLayer（:526）：改層 + 重排 */
  changeLayer(d: UIDialog, layer: DialogLayer): void {
    d.layer = layer;
    this.sortByLayer();
  }

  private sortByLayer(): void {
    this.list = [...this.list].sort((a, b) => a.layer - b.layer); // 穩定：同層保持加入序
  }

  /** §9.2 Stage::MsgProc 對應：事件匯流 */
  addEventListener(l: UIEventListener): void {
    this.listeners.push(l);
  }

  emit(e: UIEvent): void {
    for (const l of this.listeners) l(e);
  }

  onFrameMove(dt: number): void {
    for (const d of this.list) d.onFrameMove(dt);
  }

  /** OnFrameRender(bFront)：前/後兩組（cpp:891） */
  onFrameRender(bFront: boolean, sink: (cmd: UIDrawCmd) => void): void {
    for (const d of this.list) {
      if (d.front !== bFront) continue;
      if (!d.show || !d.enable) continue;
      d.onFrameRender(sink);
    }
  }

  /**
   * MsgProc（KTDGUIDialogManager.cpp:1074 直譯，已 grep :1099/:1102）：
   * 倒序（end→begin）→ 被吃 true break；enable&&show&&!modal 未吃 false break。
   */
  msgProc(m: UIMessage): boolean {
    if (this.list.length === 0) return false;
    for (let i = this.list.length - 1; i >= 0; i--) {
      const d = this.list[i];
      if (d.msgProc(m)) return true;
      if (d.enable && d.show && !d.modal) return false; // modal 攔截條件（原碼字面）
    }
    return false;
  }

  /** CheckFrontModalDlg / GetFirstFrontModalDlg（h:39-40） */
  getFirstFrontModalDlg(): UIDialog | null {
    for (let i = this.list.length - 1; i >= 0; i--) {
      const d = this.list[i];
      if (d.modal && d.show && d.enable) return d;
    }
    return null;
  }

  /** 診斷：list 順序（layer 升冪） */
  get dialogs(): readonly UIDialog[] {
    return this.list;
  }
}

// ---------------------------------------------------------------------------
// §9.4 CKTDGUIControlList —— cell 網格虛擬化（視野外只標記不銷毀）
// ---------------------------------------------------------------------------

export class UIControlList extends UIControl {
  private cells = new Map<string, { row: number; col: number; controls: UIControl[] }>();
  topIndexX = 0;
  topIndexY = 0;
  viewSizeX = 3;
  viewSizeY = 3;
  /** cell 像素步長（m_iScrollOffsetX/Y） */
  scrollOffsetX = 64;
  scrollOffsetY = 64;
  /** 場內可見控件（m_vecNowControls） */
  nowControls: UIControl[] = [];

  insertItem(control: UIControl, row: number, col: number): void {
    const key = `${row},${col}`;
    let cell = this.cells.get(key);
    if (!cell) {
      cell = { row, col, controls: [] };
      this.cells.set(key, cell);
    }
    cell.controls.push(control);
    control.dialog = this.dialog;
  }

  /** SetIndex(topX, topY) 捲動（技能樹 SetIndex(0, y) 同型） */
  setIndex(topX: number, topY: number): void {
    this.topIndexX = topX;
    this.topIndexY = topY;
    this.updateRenderControlList();
  }

  /**
   * UpdateRenderControlList（cpp:161-203）：
   * [top, top+view) 內 → SetOffsetPos + outOfList=false + push nowControls；
   * 視野外 → outOfList=true（**不銷毀只標記**）。
   */
  updateRenderControlList(): void {
    this.nowControls = [];
    for (const cell of this.cells.values()) {
      const visible =
        cell.col >= this.topIndexX &&
        cell.col < this.topIndexX + this.viewSizeX &&
        cell.row >= this.topIndexY &&
        cell.row < this.topIndexY + this.viewSizeY;
      for (const c of cell.controls) {
        if (visible) {
          c.offsetPos = [
            (cell.col - this.topIndexX) * this.scrollOffsetX,
            (cell.row - this.topIndexY) * this.scrollOffsetY,
          ];
          c.outOfList = false;
          this.nowControls.push(c);
        } else {
          c.outOfList = true; // 視野外：只標記
        }
      }
    }
  }

  override onFrameMove(dt: number): void {
    for (const c of this.nowControls) c.onFrameMove(dt);
  }

  override collectDraw(out: UIDrawCmd[]): void {
    for (const c of this.nowControls) c.collectDraw(out);
  }
}
