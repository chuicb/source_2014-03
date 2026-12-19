import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DialogManager,
  UIDialog,
  UIButton,
  UIStatic,
  UIControlList,
  ButtonState,
  ButtonEventMsg,
  UIChannel,
  DialogLayer,
  getControlFocus,
  setControlFocus,
  type UIEvent,
  type UIDrawCmd,
} from '../src/render/uiDialog.js';
import { parseTET, getTetRect, TET_MAGIC, TET_VERSION } from '../src/render/tet.js';

function makeEnv() {
  const mgr = new DialogManager();
  const events: UIEvent[] = [];
  mgr.addEventListener((e) => events.push(e));
  const dlg = new UIDialog('DLG_Test', 0.07, DialogLayer.XDL_NORMAL_0);
  dlg.setModal(false);
  mgr.addDlg(dlg);
  return { mgr, events, dlg };
}

function makeButton(dlg: UIDialog, over: Partial<UIButton> = {}): UIButton {
  const btn = dlg.createButton();
  btn.name = 'g_pBtn';
  btn.size = [100, 40];
  btn.setNormalPoint({ changeTime: 0, leftTop: [10, 10] });
  Object.assign(btn, over);
  dlg.addControl(btn);
  return btn;
}

test('DialogManager：倒序路由（Z 最上優先）+ 上層吃掉即停', () => {
  const { mgr, events, dlg } = makeEnv();
  const btn = makeButton(dlg);
  btn.setCustomMsgMouseUp(7);
  // 第二個 dialog 後加 → layer 同 → 排在後 → 路由時先遇
  const dlg2 = new UIDialog('DLG_2', 0.07, DialogLayer.XDL_NORMAL_0);
  dlg2.setModal(false);
  const btn2 = dlg2.createButton();
  btn2.name = 'g_pBtn2';
  btn2.size = [100, 40];
  btn2.setNormalPoint({ changeTime: 0, leftTop: [10, 10] });
  btn2.setCustomMsgMouseUp(8);
  dlg2.addControl(btn2);
  mgr.addDlg(dlg2);

  // 兩按鈕同座標 → 倒序先遇 dlg2 → 吃掉 → 不到 dlg
  mgr.msgProc({ kind: 'mouse', mouse: 'LBUTTONDOWN', x: 50, y: 30 });
  mgr.msgProc({ kind: 'mouse', mouse: 'LBUTTONUP', x: 50, y: 30 });
  const customs = events.filter((e) => e.channel === UIChannel.KM_UI_CONTROL_CUSTOM_EVENT);
  assert.deepEqual(customs.map((e) => e.wParam), [8]); // 只有上層的
});

test('非 modal 可見 dialog 未吃 → break false（原碼 :1102 字面）', () => {
  const mgr = new DialogManager();
  const top = new UIDialog('DLG_Top'); // modal=true 預設
  const btnT = top.createButton();
  btnT.name = 'a';
  btnT.size = [50, 50];
  btnT.setNormalPoint({ changeTime: 0, leftTop: [0, 0] });
  btnT.setCustomMsgMouseUp(1);
  top.addControl(btnT);
  mgr.addDlg(top);
  // modal 在上、沒吃（點空處）→ 繼續往下
  assert.equal(mgr.msgProc({ kind: 'mouse', mouse: 'LBUTTONDOWN', x: 500, y: 500 }), false);
  // 底層非 modal 可見未吃 → break false（事件不傳遊戲）
  const bottom = new UIDialog('DLG_Bottom');
  bottom.setModal(false);
  const btnB = bottom.createButton();
  btnB.name = 'b';
  btnB.size = [50, 50];
  btnB.setNormalPoint({ changeTime: 0, leftTop: [0, 0] });
  bottom.addControl(btnB);
  mgr.addDlg(bottom);
  assert.equal(mgr.msgProc({ kind: 'mouse', mouse: 'LBUTTONDOWN', x: 500, y: 500 }), false);
  // 底層吃到 → true
  assert.equal(mgr.msgProc({ kind: 'mouse', mouse: 'LBUTTONDOWN', x: 10, y: 10 }), true);
});

test('ChangeLayer 重排 + getFirstFrontModalDlg', () => {
  const { mgr, dlg } = makeEnv();
  const popup = new UIDialog('DLG_Popup', 0.07, DialogLayer.XDL_NORMAL_0);
  popup.setModal(true);
  mgr.addDlg(popup);
  // 初始 layer 序：dlg(0) 在 popup(0) 前（加入序）
  assert.deepEqual([...mgr.dialogs].map((d) => d.name), ['DLG_Test', 'DLG_Popup']);
  // popup 提到 POP_UP → 排最後（最上）
  mgr.changeLayer(popup, DialogLayer.XDL_POP_UP);
  assert.deepEqual([...mgr.dialogs].map((d) => d.name), ['DLG_Test', 'DLG_Popup']);
  assert.equal(mgr.dialogs[1].layer, DialogLayer.XDL_POP_UP);
  // 首個 front modal = popup
  assert.equal(mgr.getFirstFrontModalDlg(), popup);
  // dialog.setLayer 走 manager：Test→200 < Popup 400 → Test 在前
  dlg.setLayer(DialogLayer.XDL_OPTION);
  assert.deepEqual([...mgr.dialogs].map((d) => d.name), ['DLG_Test', 'DLG_Popup']);
  assert.equal(mgr.dialogs[0], dlg);
});

test('Dialog setPos 補間（DialogMoveItem + fMoveTime=0.07、GetIsMoving）', () => {
  const { mgr, dlg } = makeEnv();
  dlg.setPos(100, 200); // 帶 moveTime 0.07
  assert.equal(dlg.getIsMoving(), true);
  assert.deepEqual(dlg.pos, [0, 0]); // 未推進
  mgr.onFrameMove(0.035);
  assert.ok(dlg.pos[0] > 0 && dlg.pos[0] < 100); // 中點
  mgr.onFrameMove(0.04);
  assert.deepEqual(dlg.pos, [100, 200]);
  assert.equal(dlg.getIsMoving(), false);
  // time=0 即時
  dlg.setPos(5, 6, 0);
  assert.deepEqual(dlg.pos, [5, 6]);
});

test('GetControl(name|index) + AddControl_Front 順序', () => {
  const { dlg } = makeEnv();
  const s1 = dlg.createStatic();
  s1.name = 'g_pStatic_1';
  dlg.addControl(s1);
  const b = makeButton(dlg); // name g_pBtn
  const s2 = dlg.createStatic();
  s2.name = 'g_pStatic_2';
  dlg.addControlFront(s2);
  assert.equal(dlg.getControl('g_pBtn'), b);
  assert.equal(dlg.getControl('g_pStatic_1'), s1);
  assert.equal(dlg.getControl(0), s2); // front 插入最前
  assert.equal(dlg.getControl('nope'), null);
  assert.equal(dlg.getControl(99), null);
});

test('Button 點擊流：DOWN→MOUSEDOWN+focus、UP→CUSTOM id、回 NORMAL（:406/:1205）', () => {
  const { mgr, events, dlg } = makeEnv();
  const btn = makeButton(dlg);
  btn.setCustomMsgMouseUp(1001);
  // DOWN 內 → RequestFocus + MOUSEDOWN
  assert.equal(mgr.msgProc({ kind: 'mouse', mouse: 'LBUTTONDOWN', x: 50, y: 30 }), true);
  assert.equal(btn.state, ButtonState.BCS_MOUSEDOWN);
  assert.equal(getControlFocus(), btn);
  assert.equal(btn.hasFocus, true);
  // DOWN 時 customMouseDown 未設 → 發 BEM_MOUSEDOWN
  const builtins = events.filter((e) => e.channel === UIChannel.KM_UI_CONTROL_EVENT);
  assert.deepEqual(builtins.map((e) => e.wParam), [ButtonEventMsg.BEM_BUTTON_MOUSEDOWN]);
  // UP 內 → LButtonMouseUp：CUSTOM 1001（不發 BEM_MOUSEUP）、clearFocus、NORMAL
  assert.equal(mgr.msgProc({ kind: 'mouse', mouse: 'LBUTTONUP', x: 50, y: 30 }), true);
  const customs = events.filter((e) => e.channel === UIChannel.KM_UI_CONTROL_CUSTOM_EVENT);
  assert.deepEqual(customs.map((e) => e.wParam), [1001]);
  assert.equal(getControlFocus(), null);
  assert.equal(btn.hasFocus, false);
  assert.equal(btn.state, ButtonState.BCS_NORMAL);
  // builtin 只有 MOUSEDOWN（custom 設了 → up 走 custom，互斥）
  const builtins2 = events.filter((e) => e.channel === UIChannel.KM_UI_CONTROL_EVENT);
  assert.equal(builtins2.length, 1);
});

test('Button custom 未設 → BEM_MOUSEUP；custom 設 → 不發 BEM（互斥，:1205 else）', () => {
  const { mgr, events, dlg } = makeEnv();
  const btn = makeButton(dlg); // 無 customMsgMouseUp
  mgr.msgProc({ kind: 'mouse', mouse: 'LBUTTONDOWN', x: 50, y: 30 });
  mgr.msgProc({ kind: 'mouse', mouse: 'LBUTTONUP', x: 50, y: 30 });
  const ups = events.filter(
    (e) => e.channel === UIChannel.KM_UI_CONTROL_EVENT && e.wParam === ButtonEventMsg.BEM_BUTTON_MOUSEUP,
  );
  assert.equal(ups.length, 1);
  assert.equal(ups[0].source, btn);
});

test('MOUSEOVER 事件：custom 設→CUSTOM、未設→BEM + CUSTOM_FUNC 另發（ChangeState :491）', () => {
  const { mgr, events, dlg } = makeEnv();
  const a = dlg.createButton();
  a.name = 'A';
  a.size = [40, 40];
  a.setNormalPoint({ changeTime: 0, leftTop: [0, 0] });
  a.setCustomMsgMouseOver(55);
  dlg.addControl(a);
  const b = dlg.createButton();
  b.name = 'B';
  b.size = [40, 40];
  b.setNormalPoint({ changeTime: 0, leftTop: [100, 0] });
  b.customFuncMouseOver = 'OnOverB';
  dlg.addControl(b);

  mgr.msgProc({ kind: 'mouse', mouse: 'MOUSEMOVE', x: 10, y: 10 }); // A 上
  mgr.msgProc({ kind: 'mouse', mouse: 'MOUSEMOVE', x: 110, y: 10 }); // B 上
  const customs = events.filter((e) => e.channel === UIChannel.KM_UI_CONTROL_CUSTOM_EVENT);
  assert.deepEqual(customs.map((e) => e.wParam), [55]); // A custom、B 無 custom
  const builtins = events.filter((e) => e.channel === UIChannel.KM_UI_CONTROL_EVENT);
  assert.deepEqual(builtins.map((e) => e.wParam), [ButtonEventMsg.BEM_BUTTON_MOUSEOVER]); // 只 B
  const funcs = events.filter((e) => e.channel === UIChannel.KM_UI_CONTROL_CUSTOM_FUNC);
  assert.deepEqual(funcs.map((e) => e.wParam), ['OnOverB']);
  // 滑鼠已從 A 移到 B：A 離開（isMouseOver 離開派送）、B 進入
  assert.equal(a.state, ButtonState.BCS_NORMAL);
  assert.equal(b.state, ButtonState.BCS_MOUSEOVER);
});

test('hover 離開 → NORMAL + mouseOut → customMsgMouseOut 發一次（ChangeState NORMAL 分支）', () => {
  const { mgr, events, dlg } = makeEnv();
  const btn = makeButton(dlg);
  btn.setCustomMsgMouseOut(99);
  mgr.msgProc({ kind: 'mouse', mouse: 'MOUSEMOVE', x: 50, y: 30 }); // 進入
  assert.equal(btn.state, ButtonState.BCS_MOUSEOVER);
  mgr.msgProc({ kind: 'mouse', mouse: 'MOUSEMOVE', x: 500, y: 30 }); // 離開
  assert.equal(btn.state, ButtonState.BCS_NORMAL);
  const outs = events.filter(
    (e) => e.channel === UIChannel.KM_UI_CONTROL_CUSTOM_EVENT && e.wParam === 99,
  );
  assert.equal(outs.length, 1);
  // 再進出 → mouseOut 重置後再發
  mgr.msgProc({ kind: 'mouse', mouse: 'MOUSEMOVE', x: 50, y: 30 });
  mgr.msgProc({ kind: 'mouse', mouse: 'MOUSEMOVE', x: 500, y: 30 });
  const outs2 = events.filter(
    (e) => e.channel === UIChannel.KM_UI_CONTROL_CUSTOM_EVENT && e.wParam === 99,
  );
  assert.equal(outs2.length, 2);
});

test('焦點外放開：對話框端不派送（ContainsPoint 前置 :1578）→ 無事件、狀態留 MOUSEDOWN', () => {
  const { mgr, events, dlg } = makeEnv();
  const btn = makeButton(dlg);
  btn.setCustomMsgMouseUp(1001);
  mgr.msgProc({ kind: 'mouse', mouse: 'LBUTTONDOWN', x: 50, y: 30 }); // 按下取得焦點
  // 對話框只對 ContainsPoint 控件派送 → 無人吃 → 非 modal 可見未吃 → false
  assert.equal(mgr.msgProc({ kind: 'mouse', mouse: 'LBUTTONUP', x: 900, y: 600 }), false);
  const customs = events.filter((e) => e.channel === UIChannel.KM_UI_CONTROL_CUSTOM_EVENT);
  assert.equal(customs.length, 0); // 無 LButtonMouseUp
  assert.equal(btn.state, ButtonState.BCS_MOUSEDOWN); // 狀態未回（原碼行為）
  // 回到鈕上放開 → 正常點擊
  mgr.msgProc({ kind: 'mouse', mouse: 'LBUTTONUP', x: 50, y: 30 });
  assert.equal(events.filter((e) => e.channel === UIChannel.KM_UI_CONTROL_CUSTOM_EVENT).length, 1);
});

test('TAB 焦點鏈：KEYUP TAB → GetTabControlName 查表 RequestFocus（:709）', () => {
  const { mgr, dlg } = makeEnv();
  const b1 = makeButton(dlg); // g_pBtn
  const b2 = dlg.createButton();
  b2.name = 'g_pBtn2';
  b2.size = [40, 40];
  b2.setNormalPoint({ changeTime: 0, leftTop: [200, 10] });
  dlg.addControl(b2);
  b1.tabIndex = 'g_pBtn2'; // TAB → 下一個
  b2.prevTabIndex = 'g_pBtn'; // SHIFT 意向（LEFT/UP）
  // 先有焦點（原碼 KEYUP 分支要求 s_pControlFocus != NULL）
  dlg.requestFocus(b1);
  assert.equal(mgr.msgProc({ kind: 'key', key: 'TAB' }), true);
  assert.equal(getControlFocus(), b2);
  assert.equal(mgr.msgProc({ kind: 'key', key: 'LEFT' }), true);
  assert.equal(getControlFocus(), b1);
});

test('倒序 ContainsPoint + outOfList 不收滑鼠（Dialog :1585 / §9.4）', () => {
  const { mgr, dlg } = makeEnv();
  const under = makeButton(dlg); // 先加 → 倒序在後
  under.name = 'under';
  const over = dlg.createButton();
  over.name = 'over';
  over.size = [100, 40];
  over.setNormalPoint({ changeTime: 0, leftTop: [10, 10] });
  dlg.addControl(over); // 後加 → 先吃
  assert.equal(mgr.msgProc({ kind: 'mouse', mouse: 'LBUTTONDOWN', x: 50, y: 30 }), true);
  assert.equal(over.state, ButtonState.BCS_MOUSEDOWN);
  assert.equal(under.state, ButtonState.BCS_NORMAL);
  // over 標記視野外 → 同點落到 under
  over.outOfList = true;
  assert.equal(mgr.msgProc({ kind: 'mouse', mouse: 'LBUTTONDOWN', x: 50, y: 30 }), true);
  assert.equal(under.state, ButtonState.BCS_MOUSEDOWN);
  assert.equal(over.state, ButtonState.BCS_MOUSEDOWN); // 未再吃到（狀態不變）
});

test('ControlList 虛擬化：視野外只標記、場內 offset + nowControls、SetIndex 捲動', () => {
  const { dlg } = makeEnv();
  const list = new UIControlList();
  list.name = 'SkillTreeControlList';
  list.viewSizeX = 2;
  list.viewSizeY = 2;
  list.scrollOffsetX = 64;
  list.scrollOffsetY = 64;
  dlg.addControl(list);
  const mk = (n: string) => {
    const s = dlg.createStatic();
    s.name = n;
    s.size = [64, 64];
    return s;
  };
  const cells: [number, number, ReturnType<typeof mk>][] = [
    [0, 0, mk('c00')],
    [0, 1, mk('c01')],
    [1, 0, mk('c10')],
    [1, 1, mk('c11')],
    [2, 2, mk('c22')],
    [3, 3, mk('c33')],
  ];
  for (const [r, c, s] of cells) list.insertItem(s, r, c);
  list.setIndex(0, 0);
  // 可見：(0,0)(0,1)(1,0)(1,1)；(2,2)(3,3) 視野外
  assert.equal(list.nowControls.length, 4);
  assert.equal(cells[0][2].outOfList, false);
  assert.equal(cells[4][2].outOfList, true);
  assert.equal(cells[5][2].outOfList, true);
  assert.deepEqual(cells[1][2].offsetPos, [64, 0]); // col1 → x 步長
  assert.deepEqual(cells[2][2].offsetPos, [0, 64]);
  // 捲動到 (1,1)：可見 (1,1)(1,2?)(2,1)(2,2)
  list.setIndex(1, 1);
  assert.equal(cells[0][2].outOfList, true); // (0,0) 出野
  assert.equal(cells[4][2].outOfList, false); // (2,2) 入野
  assert.equal(cells[4][2].offsetPos[0], (2 - 1) * 64);
  // 控件不銷毀：捲回 (0,0) → (2,2) 出野但再捲入仍可見（cells 保留）
  list.setIndex(0, 0);
  assert.equal(cells[4][2].outOfList, true);
  list.setIndex(2, 2);
  assert.equal(cells[4][2].outOfList, false); // 還在，且入野
  // view 2×2：col∈[2,4), row∈[2,4) → 只有 (2,2)(3,3) 兩格有控件
  assert.equal(list.nowControls.length, 2);
});

test('渲染收集：front 兩組 + Button 態色 + Static 容器子圖', () => {
  const { mgr, dlg } = makeEnv();
  dlg.setFront(true);
  const btn = makeButton(dlg);
  btn.size = [120, 50];
  const st = dlg.createStatic();
  st.name = 'g_pStatic';
  st.pos = [0, 0];
  st.size = [10, 10];
  const pic = dlg.createPicture();
  pic.setTex('DLG_X.tga', 'KEY');
  pic.pos = [5, 5];
  pic.size = [20, 20];
  st.addPicture(pic);
  dlg.addControl(st);
  // front 組可收、back 組空
  const frontCmds: UIDrawCmd[] = [];
  mgr.onFrameRender(true, (c) => frontCmds.push(c));
  const backCmds: UIDrawCmd[] = [];
  mgr.onFrameRender(false, (c) => backCmds.push(c));
  assert.equal(backCmds.length, 0);
  // button 色塊 + static 的 picture 色塊
  assert.equal(frontCmds.length, 2);
  assert.deepEqual(frontCmds[0], {
    x: 10, y: 10, w: 120, h: 50,
    color: btn.colors[ButtonState.BCS_NORMAL],
  });
  // 態切換 → 色變
  btn.changeState(ButtonState.BCS_MOUSEOVER);
  const frontCmds2: UIDrawCmd[] = [];
  mgr.onFrameRender(true, (c) => frontCmds2.push(c));
  assert.deepEqual(frontCmds2[0].color, btn.colors[ButtonState.BCS_MOUSEOVER]);
});

test('Button Point 補間：CHANGE_TIME>0 → onFrameMove 推進（§2/§5）', () => {
  const { mgr, dlg } = makeEnv();
  const btn = dlg.createButton();
  btn.name = 'b';
  btn.size = [50, 20];
  btn.setNormalPoint({ changeTime: 0, leftTop: [0, 0] });
  btn.setDownPoint({ changeTime: 0.1, leftTop: [2, 2], addSizeX: -2, addSizeY: -2 });
  dlg.addControl(btn);
  btn.changeState(ButtonState.BCS_MOUSEDOWN); // → EndPoint = downPoint
  mgr.onFrameMove(0.05); // 半程
  assert.ok(btn.pos[0] > 0 && btn.pos[0] < 2);
  mgr.onFrameMove(0.06);
  assert.deepEqual(btn.pos, [2, 2]);
});

test('TET 二進位解析：magic/version/keyOffset/WORD 前綴 key（§9.1）', () => {
  // 構造：header(12) + 2×record(44) + 字串表
  const str0 = 'AB'; // WORD len=2 + 2B = 4
  const str1 = 'Close_Window'; // WORD + 12B = 14
  const strTab = 12 + 2 * 44; // 100
  const buf = new Uint8Array(strTab + 4 + 14);
  const dv = new DataView(buf.buffer);
  // header
  buf[0] = 0x54; buf[1] = 0x45; buf[2] = 0x54; buf[3] = 0x20; // 'TET '
  dv.setUint32(4, TET_VERSION, true);
  dv.setUint32(8, 2, true);
  // rec0：keyOffset、UV（lt(0,0) rb(0.5,0.25) lb(-1,-1) rt(-1,-1) size(64,32)）
  dv.setUint32(12, strTab, true);
  const uv0 = [0, 0, 0.5, 0.25, -1, -1, -1, -1, 64, 32];
  uv0.forEach((v, i) => dv.setFloat32(16 + i * 4, v, true));
  // rec1
  dv.setUint32(12 + 44, strTab + 4, true);
  const uv1 = [0.1, 0.2, 0.3, 0.4, -1, -1, -1, -1, 10, 20];
  uv1.forEach((v, i) => dv.setFloat32(12 + 44 + 4 + i * 4, v, true));
  // 字串表
  buf[strTab] = 2; buf[strTab + 1] = 0;
  buf[strTab + 2] = 0x41; buf[strTab + 3] = 0x42; // 'A','B'
  const o2 = strTab + 4;
  buf[o2] = 12; buf[o2 + 1] = 0;
  for (let i = 0; i < 12; i++) buf[o2 + 2 + i] = 'Close_Window'.charCodeAt(i);

  const table = parseTET(buf);
  assert.equal(table.size, 2);
  assert.ok(getTetRect(table, 'AB'));
  assert.deepEqual(getTetRect(table, 'AB')!.leftTop, [0, 0]);
  const rb = getTetRect(table, 'AB')!.rightBottom;
  assert.ok(Math.abs(rb[0] - 0.5) < 1e-6 && Math.abs(rb[1] - 0.25) < 1e-6); // f32 容差
  assert.deepEqual(getTetRect(table, 'AB')!.rectSize, [64, 32]);
  const lw = getTetRect(table, 'Close_Window')!.leftTop;
  assert.ok(Math.abs(lw[0] - 0.1) < 1e-6 && Math.abs(lw[1] - 0.2) < 1e-6); // f32 容差
  assert.equal(getTetRect(table, 'missing'), null);
  // 壞 magic / 截斷 → throw
  const bad = new Uint8Array(buf);
  bad[0] = 0x58;
  assert.throws(() => parseTET(bad), /magic/);
  assert.throws(() => parseTET(buf.slice(0, 20)), /truncated|magic/);
  assert.equal(TET_MAGIC, 'TET ');
});

test('UIStatic AddPicture 嵌套（§2 範本：圖片可嵌進 Static）', () => {
  const { dlg } = makeEnv();
  const st = dlg.createStatic();
  st.name = 'host';
  st.pos = [100, 50];
  st.size = [200, 100];
  dlg.addControl(st);
  const pic = dlg.createPicture();
  pic.pos = [10, 10]; //相對 static
  pic.size = [30, 30];
  st.addPicture(pic);
  // 嵌套後 picture 絕對化（dialog 相對）
  assert.deepEqual(pic.pos, [110, 60]);
  const cmds: UIDrawCmd[] = [];
  st.collectDraw(cmds);
  assert.equal(cmds.length, 1);
  assert.equal(cmds[0].x, 110);
});
