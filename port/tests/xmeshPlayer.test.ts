// xmeshPlayer — XMESHPLAYER/TEMPLET 解析測試（docs03 §7/§10.4；引用行號見模組檔頭）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import {
  X_MESH_EVENT_NAMES,
  X_MESH_LIFE_TYPES,
  X_MESH_PLAY_TYPES,
  X_MESH_RENDER_TYPES,
  makeXMeshTemplet,
  parseXMeshScript,
  tokenizeXMeshScript,
  xMeshBlendFactor,
} from '../src/render/xmeshPlayer.js';

// in-repo 語料（repo 檔恆在，無 skip）
const TEST_FILE = '../X2WorldTool/XMeshPlayer_Test.txt';
// data036.kom → GameMajorXMeshPlayer.txt（gitignore local）
const REAL_FILE = 'public/data/xmesh/GameMajorXMeshPlayer.txt';

// ---------------------------------------------------------------------------
// 詞法
// ---------------------------------------------------------------------------

test('tokenizer：TokenType 分類（DetermineTokenType cpp:4151 對位）', () => {
  const toks = tokenizeXMeshScript(
    'xmeshplayer "X" 1 { TEMPLET "T" { LifeType RenderType RENDER_TYPE AniName '
    + 'Position TEX0UV D3DBLEND_ONE XYZ 0.5 "quoted.txt" } }',
  );
  const types = toks.map((t) => t.type);
  assert.deepEqual(types, [
    'KeywordXMeshPlayer', 'Quote', 'RealNumber', 'OpenBrace',
    'KeywordTemplet', 'Quote', 'OpenBrace',
    'SeqLifeTypeProp', 'SeqRenderTypeProp', 'MeshRenderTypeProp',
    'MeshStringProp', 'MeshVector3Prop', 'MeshVector2Prop',
    'AlphaBlendMode', 'KeywordXYZ', 'RealNumber', 'Quote',
    'CloseBrace', 'CloseBrace',
  ]);
  // 同名變體分野：RENDERTYPE（序列）vs RENDER_TYPE（事件）
  assert.equal(toks[7].value, 'LIFETYPE');
  assert.equal(toks[8].value, 'RENDERTYPE');
  assert.equal(toks[9].value, 'RENDER_TYPE');
  assert.equal(toks[16].value, '"quoted.txt"'); // Quote 保留原文
  // 事件區關鍵字
  const areas = tokenizeXMeshScript('global die anim fade so at from to initial final');
  assert.deepEqual(areas.map((t) => t.type), [
    'KeywordGlobal', 'KeywordDie', 'KeywordAnim',
    'KeywordFade', 'KeywordSo', 'KeywordAt', 'KeywordFrom', 'KeywordTo',
    'KeywordInitial', 'KeywordFinal',
  ]);
});

// ---------------------------------------------------------------------------
// in-repo 真語料（X2WorldTool 測試檔：大小寫混合 + LT_TIME + XAP_LOOP）
// ---------------------------------------------------------------------------

test('XMeshPlayer_Test.txt：Arrow_TEST 完整模板（repo 檔恆在）', () => {
  const r = parseXMeshScript(readFileSync(TEST_FILE, 'utf8'));
  assert.equal(r.name, 'MESHPLAYER_TEST');
  assert.equal(r.version, 1);
  assert.equal(r.templets.length, 1);
  const t = r.templets[0];
  assert.equal(t.name, 'Arrow_TEST');
  assert.equal(t.lifeType, 'LT_TIME');
  assert.equal(t.lifeTime.min, 0.4);
  assert.equal(t.lifeTime.max, 0.4);
  assert.equal(t.meshType, 'X_SKIN_MESH');
  assert.equal(t.meshName, 'Lire_Arrow.X');
  assert.equal(t.renderType, 'RT_REAL_COLOR');
  assert.equal(t.bZEnable, false);
  assert.equal(t.bUseDieEvent, false);
  assert.equal(t.srcBlend, 'D3DBLEND_SRCALPHA');
  assert.equal(t.destBlend, 'D3DBLEND_INVSRCALPHA');
  assert.equal(t.layer, 14);
  // 3 條 global initial 事件
  assert.equal(t.globalEvents.length, 3);
  assert.equal(t.animEvents.length, 0);
  assert.equal(t.dieEvents.length, 0);
  const [ani, vel, size] = t.globalEvents;
  assert.deepEqual(ani, {
    area: 'global', name: 'ANINAME', time: { min: 0, max: 0 },
    fade: false, final: false,
    value: { kind: 'string', value: 'Normal' }, playType: 'XAP_LOOP',
  });
  assert.equal(vel.name, 'VELOCITY');
  assert.deepEqual(
    vel.value, { kind: 'vec3', axes: [
      { min: 2000, max: 2000 }, { min: 0, max: 0 }, { min: 0, max: 0 },
    ] },
  );
  assert.equal(size.name, 'SIZE');
  assert.equal(t.dieEvents.length, 0);
});

// ---------------------------------------------------------------------------
// 文法（inline：事件區/修飾/嚴格錯誤）
// ---------------------------------------------------------------------------

const MINI = [
  'xmeshplayer "Mini" 1.00',
  '{',
  '\tTEMPLET "A"',
  '\t{',
  '\t\tlifeType\t\t= LT_MANUAL',
  '\t\tdieType\t\t\t= LT_TIME',
  '\t\tmeshType\t\t= X_MESH',
  '\t\tplayCount\t\t= random(2, 4)',
  '\t\tdieLifeTime\t\t= 0.25',
  '\t\tgravity\t\t\t= XYZ(0, random(-100, -300), 0)',
  '\t\tusedieevent\t\t= TRUE',
  '\t\trenderType\t\t= RT_CARTOON_FADE',
  '',
  '\t\tGlobal Initial\t\t\t\tColor = RGBA(1, 0, 0, 1)',
  '\t\tGlobal at 0.500\t\t\t\tAniSpeed = 2',
  '\t\tGlobal Fade so From 0.100 to 0.900\tVelocity = XYZ(random(-1, 1), 0, 0)',
  '\t\tAnim Fade so final\t\t\t\tSize = XYZ(2, 2, 1)',
  '\t\tDie Initial\t\t\t\t\t\tSound = "Die.wav"',
  '\t}',
  '}',
].join('\n');

test('parse：序列屬性 → XMeshTemplet（ProcessTempletBlock :753）', () => {
  const r = parseXMeshScript(MINI);
  assert.equal(r.name, 'Mini');
  assert.equal(r.version, 1);
  assert.equal(r.templets.length, 1);
  assert.deepEqual(r.duplicateNames, []);
  const t = r.templets[0];
  assert.equal(t.name, 'A');
  assert.equal(t.lifeType, 'LT_MANUAL');
  assert.equal(t.dieType, 'LT_TIME');
  assert.equal(t.meshType, 'X_MESH');
  assert.deepEqual(t.playCount, { min: 2, max: 4 }); // random → 兩端
  assert.equal(t.dieLifeTime.max, 0.25);
  assert.equal(t.bUseDieEvent, true);
  assert.equal(t.renderType, 'RT_CARTOON_FADE');
  // Gravity random 分量保留範圍（mesh 版為 CMinMax 向量原生）
  assert.equal(t.gravity[1].min, -100);
  assert.equal(t.gravity[1].max, -300);
  // 預設 ctor 值未覆寫者保留（h:828）
  assert.equal(t.cartoonTexType, 'CTT_NORMAL');
  assert.equal(t.drawCount.min, 1);
  assert.equal(t.elasticCoeff.min, 0.5);
  assert.equal(t.billBoardType, 'BT_NONE');
});

test('parse：事件三區 + 四修飾（ProcessTime cpp:4697 / 分流 :1137）', () => {
  const t = parseXMeshScript(MINI).templets[0];
  assert.equal(t.globalEvents.length, 3);
  assert.equal(t.animEvents.length, 1);
  assert.equal(t.dieEvents.length, 1);
  const [color, speed, vel] = t.globalEvents;
  // Initial → [0,0] 非 fade
  assert.deepEqual(color, {
    area: 'global', name: 'COLOR', time: { min: 0, max: 0 },
    fade: false, final: false,
    value: { kind: 'color', rgba: [
      { min: 1, max: 1 }, { min: 0, max: 0 }, { min: 0, max: 0 }, { min: 1, max: 1 },
    ] },
  });
  // at → {t,t}
  assert.deepEqual(speed.time, { min: 0.5, max: 0.5 });
  assert.equal(speed.value.kind, 'number');
  // fade from → [a,b]、random 向量分量範圍保留
  assert.equal(vel.fade, true);
  assert.deepEqual(vel.time, { min: 0.1, max: 0.9 });
  assert.equal(vel.value.kind, 'vec3');
  if (vel.value.kind === 'vec3') {
    assert.deepEqual(vel.value.axes[0], { min: -1, max: 1 });
  }
  // Anim 區 + fade so final → final=true、time=[0,0]（cpp:4754-4758）
  const anim = t.animEvents[0];
  assert.equal(anim.area, 'anim');
  assert.equal(anim.fade, true);
  assert.equal(anim.final, true);
  assert.deepEqual(anim.time, { min: 0, max: 0 });
  // Die 區
  assert.equal(t.dieEvents[0].area, 'die');
  assert.equal(t.dieEvents[0].name, 'SOUND');
});

test('parse：嚴格錯誤路徑（C++ throw 對位）', () => {
  const base = 'xmeshplayer "S" 1 { eventsequence';
  // 未知名序列屬性 → throw（cpp:817/861/886…）
  assert.throws(
    () => parseXMeshScript(
      'xmeshplayer "S" 1 { TEMPLET "T" { Bogus = 5 } }'),
    /unexpected token in templet/,
  );
  // 事件後屬性再現 → throw（cpp:795）
  assert.throws(
    () => parseXMeshScript(
      'xmeshplayer "S" 1 { TEMPLET "T" { Layer = 1\n'
      + '  Global Initial Color = RGBA(1,1,1,1)\n  Layer = 2 } }'),
    /sequence property LAYER after event lines/,
  );
  // 非法 LifeType → throw（cpp:4371）
  assert.throws(
    () => parseXMeshScript(
      'xmeshplayer "S" 1 { TEMPLET "T" { LifeType = LT_ZZZ } }'),
    /invalid life type: LT_ZZZ/,
  );
  // 裸時間修飾（無 Global/Die/Anim 領隊）→ 非法事件頭
  assert.throws(
    () => parseXMeshScript(
      'xmeshplayer "S" 1 { TEMPLET "T" { Layer = 1\n  Initial Color = RGBA(1,1,1,1) } }'),
    /unexpected token in templet/,
  );
  // ANINAME 缺 XAP 尾 → throw（cpp:2964）
  assert.throws(
    () => parseXMeshScript(
      'xmeshplayer "S" 1 { TEMPLET "T" { Layer = 1\n'
      + '  Global Initial AniName = "Run" } }'),
    /expected ','/,
  );
  void base;
});

test('makeXMeshTemplet 預設 = ctor（h:828-870）', () => {
  const t = makeXMeshTemplet('X');
  assert.equal(t.name, 'X');
  assert.equal(t.lifeType, 'LT_PLAY_COUNT');
  assert.equal(t.dieType, 'LT_PLAY_COUNT');
  assert.equal(t.bUseDieEvent, false);
  assert.deepEqual(t.playCount, { min: 0, max: 0 });
  assert.equal(t.meshType, 'X_SKIN_MESH');
  assert.equal(t.renderType, 'RT_REAL_COLOR');
  assert.equal(t.cullMode, 'D3DCULL_NONE');
  assert.equal(t.srcBlend, 'D3DBLEND_SRCALPHA');
  assert.equal(t.destBlend, 'D3DBLEND_INVSRCALPHA');
  assert.equal(t.drawCount.min, 1);
  assert.equal(t.billBoardType, 'BT_NONE');
  assert.equal(t.iSlashTraceType, 0);
  assert.equal(t.slashTraceCurveType, 0);
  assert.deepEqual(t.globalEvents, []);
});

test('枚舉表：EventFactory / LifeType / RenderType / XAP（cpp:1165/4359/4399/:2959）', () => {
  assert.equal(X_MESH_EVENT_NAMES.length, 20);
  assert.ok(X_MESH_EVENT_NAMES.includes('ANINAME'));
  assert.ok(X_MESH_EVENT_NAMES.includes('RENDER_TYPE'));
  assert.deepEqual([...X_MESH_LIFE_TYPES], ['LT_PLAY_COUNT', 'LT_TIME', 'LT_MANUAL']);
  assert.equal(X_MESH_RENDER_TYPES.length, 16);
  assert.ok(X_MESH_RENDER_TYPES.includes('RT_REAL_COLOR'));
  assert.deepEqual([...X_MESH_PLAY_TYPES], ['XAP_LOOP', 'XAP_ONE', 'XAP_ONE_WAIT']);
});

// ---------------------------------------------------------------------------
// 真檔（data036 → GameMajorXMeshPlayer.txt；缺檔跳過）
// ---------------------------------------------------------------------------

test('真檔 GameMajorXMeshPlayer.txt：3,339 模板 + 16,962 事件全解析', (t) => {
  if (!existsSync(REAL_FILE)) {
    t.skip('asset 未產出（data036.kom → port/public/data/xmesh/）');
    return;
  }
  const r = parseXMeshScript(readFileSync(REAL_FILE, 'utf8'));
  assert.equal(r.name, 'GameMajor');
  assert.equal(r.version, 1);
  assert.equal(r.templets.length, 3339);
  assert.deepEqual(r.duplicateNames, []);

  // 事件三區（python 普查獨立基準）
  const area = (k: 'globalEvents' | 'animEvents' | 'dieEvents') =>
    r.templets.reduce((n, q) => n + q[k].length, 0);
  assert.equal(area('globalEvents'), 16913);
  assert.equal(area('animEvents'), 49);
  assert.equal(area('dieEvents'), 0);

  // 事件名分佈（普查：color6080/size3710/aniname3431/velocity1555/rotate1083/…）
  const nameC = new Map<string, number>();
  for (const q of r.templets) {
    for (const e of [...q.globalEvents, ...q.animEvents, ...q.dieEvents]) {
      nameC.set(e.name, (nameC.get(e.name) ?? 0) + 1);
    }
  }
  assert.equal(nameC.get('COLOR'), 6080);
  assert.equal(nameC.get('SIZE'), 3710);
  assert.equal(nameC.get('ANINAME'), 3431);
  assert.equal(nameC.get('VELOCITY'), 1555);
  assert.equal(nameC.get('ROTATE'), 1083);
  assert.equal(nameC.get('SLASHTRACE'), 320);
  assert.equal(nameC.get('DIRSPEED'), 312);
  assert.equal(nameC.get('ANISPEED'), 274);
  assert.equal(nameC.get('RENDER_TYPE'), 140);
  assert.equal(nameC.get('TEX0UV'), 43);
  assert.equal(nameC.get('TEX1UV'), 11);
  assert.equal(nameC.get('POSITION'), 1); // EVENT_SCENE：出貨啟用證據
  assert.equal(nameC.get('OUTLINECOLOR'), 1);
  assert.equal(nameC.get('LIGHTFLOWIMPACT'), 1);

  // 時間修飾（at 0.000 檔內0行 → 判定式無歧義）
  let nInitial = 0, nFade = 0, nAt = 0, nFinal = 0;
  for (const q of r.templets) {
    for (const e of [...q.globalEvents, ...q.animEvents, ...q.dieEvents]) {
      if (e.final) nFinal++;
      else if (e.fade) nFade++;
      else if (e.time.min === 0 && e.time.max === 0) nInitial++;
      else nAt++;
    }
  }
  assert.equal(nInitial, 11883);
  assert.equal(nFade, 4237);
  assert.equal(nAt, 819);
  assert.equal(nFinal, 23); // fade so final（Anim 等）
});

test('真檔：LifeType/MeshType 分布 + AishaLightningBolt（docs §7 範例）', (t) => {
  if (!existsSync(REAL_FILE)) {
    t.skip('asset 未產出（data036.kom → port/public/data/xmesh/）');
    return;
  }
  const r = parseXMeshScript(readFileSync(REAL_FILE, 'utf8'));
  const lt = new Map<string, number>();
  let xMesh = 0;
  for (const q of r.templets) {
    lt.set(q.lifeType, (lt.get(q.lifeType) ?? 0) + 1);
    if (q.meshType === 'X_MESH') xMesh++;
  }
  assert.deepEqual(Object.fromEntries(lt), { LT_TIME: 1871, LT_PLAY_COUNT: 1464, LT_MANUAL: 4 });
  assert.equal(xMesh, 1);

  const a = r.templets.find((q) => q.name === 'AishaLightningBolt');
  assert.ok(a, 'AishaLightningBolt exists');
  assert.equal(a.meshName, 'Arme_SpecialAttack_LightningBolts2a-0.X');
  assert.equal(a.lifeType, 'LT_PLAY_COUNT');
  assert.equal(a.meshType, 'X_SKIN_MESH');
  assert.equal(a.billBoardType, 'BT_NONE');
  assert.equal(a.srcBlend, 'D3DBLEND_SRCALPHA');
  assert.equal(a.destBlend, 'D3DBLEND_DESTALPHA');
  assert.equal(a.layer, 14);
  assert.deepEqual(a.playCount, { min: 1, max: 1 });
  const ani = a.globalEvents.find((e) => e.name === 'ANINAME');
  assert.ok(ani);
  assert.equal(ani.value.kind === 'string' ? ani.value.value : '', 'LightningBolts2a-0');
  assert.equal(ani.playType, 'XAP_ONE');
  const speed = a.globalEvents.find((e) => e.name === 'ANISPEED');
  assert.ok(speed && speed.value.kind === 'number');
  assert.equal(speed.value.kind === 'number' ? speed.value.range.max : 0, 0.6);
});

// ---------------------------------------------------------------------------
// C++ 引證（repo 檔恆在）
// ---------------------------------------------------------------------------

test('KTDGXMeshPlayer.{h,cpp} 引證行號', () => {
  const h = readFileSync('../KTDXLIB/KTDGXMeshPlayer.h', 'utf8');
  const cpp = readFileSync('../KTDXLIB/KTDGXMeshPlayer.cpp', 'utf8');
  const line = (text: string, n: number): string => text.split(/\r?\n/)[n - 1] ?? '';
  assert.match(line(h, 55), /enum MESH_TYPE/);
  assert.match(line(h, 62), /enum LIFE_TYPE/);
  assert.match(line(h, 757), /struct XMeshTemplet/);
  assert.match(line(cpp, 709), /ProcessXMeshPlayerBlock/);
  assert.match(line(cpp, 753), /ProcessTempletBlock/);
  assert.match(line(cpp, 1165), /EventFactory/);
  assert.match(line(cpp, 4151), /DetermineTokenType/);
  assert.match(line(cpp, 4697), /ProcessTime/);
  assert.match(line(cpp, 4359), /ProcessLifeType/);
});

// ---------------------------------------------------------------------------
test('xMeshBlendFactor：D3DBLEND_* → GPUBlendFactor（⑯-C blend 變體）', () => {
  assert.equal(xMeshBlendFactor('D3DBLEND_SRCALPHA'), 'src-alpha');
  assert.equal(xMeshBlendFactor('D3DBLEND_INVSRCALPHA'), 'one-minus-src-alpha');
  assert.equal(xMeshBlendFactor('D3DBLEND_DESTALPHA'), 'dst-alpha');
  assert.equal(xMeshBlendFactor('D3DBLEND_INVDESTALPHA'), 'one-minus-dst-alpha');
  assert.equal(xMeshBlendFactor('D3DBLEND_ZERO'), 'zero');
  assert.equal(xMeshBlendFactor('D3DBLEND_ONE'), 'one');
  assert.equal(xMeshBlendFactor('D3DBLEND_DESTCOLOR'), 'dst');
  assert.equal(xMeshBlendFactor('D3DBLEND_SRCCOLOR'), 'src');
  assert.equal(xMeshBlendFactor('D3DBLEND_SRCALPHASAT'), 'src-alpha-saturated');
  assert.equal(xMeshBlendFactor('D3DBLEND_BOTHSRCALPHA'), 'src-alpha');
  // 需 blend constant / 未識別 → null（回退 alpha 管線）
  assert.equal(xMeshBlendFactor('D3DBLEND_BLENDFACTOR'), null);
  assert.equal(xMeshBlendFactor('D3DBLEND_INVBLENDFACTOR'), null);
  assert.equal(xMeshBlendFactor('NOPE'), null);
});
