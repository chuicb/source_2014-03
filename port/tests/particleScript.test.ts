// particleScript — 真粒子腳本 tokenizer + block 解析測試（偏離①收束）
// 規格：KTDXLIB/KTDGParticleSystem.{h,cpp}（模組頭逐條引）+ docs/rendering/03-particle.md §2/§10.2
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  parseParticleScript,
  tokenizeParticleScript,
} from '../src/render/particleScript.js';
import type { SequenceTemplet } from '../src/render/particle.js';

// data036.kom（5,713,949 B，gitignore local）→ GameMajorParticle.txt 已提取
// （cwd = port/，同 aiNpc REAL_ANU 相對路徑模式）
const REAL_SCRIPT = 'public/data/particle/GameMajorParticle.txt';

// ---------------------------------------------------------------------------
// 詞法
// ---------------------------------------------------------------------------

test('tokenizer：TokenType 分類（h:81 + DetermineTokenType cpp:5840）', () => {
  const toks = tokenizeParticleScript(
    'particlesystem "N" 1.00 { } Lifetime = -2.5 random RGBA Fade PT_2D_PLANE D3DBLEND_ONE',
  );
  assert.deepEqual(
    toks.map((t) => t.type),
    [
      'KeywordParticleSystem', 'Quote', 'RealNumber', 'OpenBrace', 'CloseBrace',
      'SeqNumericProp', 'Equals', 'RealNumber',
      'KeywordRandom', 'KeywordColor', 'KeywordFade',
      'UnknownToken', 'AlphaBlendMode',
    ],
  );
  // 引號保留原文；其餘 token MakeUpperCase（cpp:5840 後段）
  assert.equal(toks[1].value, '"N"');
  assert.equal(toks[5].value, 'LIFETIME');
  assert.equal(toks[7].value, '-2.5');
  assert.equal(toks[9].value, 'RGBA');
  assert.equal(toks[11].value, 'PT_2D_PLANE');
});

test('tokenizer：註解 // 與 -- 至行尾（Tokenize cpp:5704）', () => {
  const toks = tokenizeParticleScript('Layer = 1 -- trail\n// full line\nGravity = 2');
  assert.deepEqual(
    toks.map((t) => `${t.type}:${t.value}`),
    ['SeqNumericProp:LAYER', 'Equals:=', 'RealNumber:1',
      'SeqVectorProp:GRAVITY', 'Equals:=', 'RealNumber:2'],
  );
});

// ---------------------------------------------------------------------------
// 文法（inline 小檔；涵蓋 §2 全事件時間修飾 + 隨機值映射規則）
// ---------------------------------------------------------------------------

const MINI = [
  '-- seq props',
  'particlesystem "TestPS" 1.50',
  '{',
  '\teventsequence "SeqA"',
  '\t{',
  '\t\tparticleType\t\t= PT_2D_PLANE',
  '\t\tSourceBlendMode\t= D3DBLEND_SRCALPHA',
  '\t\tLifetime\t\t\t= random(1.0, 2.0)',
  '\t\tEmitrate\t\t\t= 100',
  '\t\tNumParticles\t\t= 10',
  '\t\tEmitradius\t\t\t= XYZ(100, -50, 0)',
  '\t\tGravity\t\t\t\t= XYZ(0, random(-100, -300), 0)',
  '\t\tLayer\t\t\t\t= 14',
  '\t\tTriggerCount\t\t= 5',
  '\t\tTriggerTime\t\t\t= 3.5',
  '\t\tFinalParticleList\t= "NextSeq"',
  '',
  '\t\tInitial\t\t\t\t\t\tSize = XYZ(32, 32, 1)',
  '\t\tInitial\t\t\t\t\t\tColor = RGBA(1, 0, 0, random(0.2, 0.6))',
  '\t\tat 0.250\t\t\t\t\t\tEventTimer = 0.1',
  '\t\tFade so From 0.100 to 0.500\tVelocity = XYZ(0, random(-10, 10), 0)',
  '\t\tFinal\t\t\t\t\t\tPosition = XYZ(0, 0, 0)',
  '\t\tInitial\t\t\t\t\t\tTexture = "icon.dds"',
  '\t\tInitial\t\t\t\t\t\tCrash = XYZ(1, 2, 3)',
  '\t}',
  '}',
].join('\n');

test('parse：序列屬性 → SequenceTemplet（§10.2 屬性表）', () => {
  const r = parseParticleScript(MINI);
  assert.equal(r.name, 'TestPS');
  assert.equal(r.version, 1.5);
  assert.equal(r.sequences.length, 1);
  const s = r.sequences[0];
  assert.equal(s.name, 'SeqA');
  assert.equal(s.lifetime.min, 1.0);
  assert.equal(s.lifetime.max, 2.0); // random(a,b) 原生 MinMax
  assert.equal(s.emitRate.min, 100);
  assert.equal(s.emitRate.max, 100);
  assert.equal(s.numParticles, 10);
  // Emitradius XYZ → ProcessVector:6076 m_Min=min m_Max=max → 每軸 [min,max]
  // （固定值即定點偏移；⑩ 修正原 [0,comp.max] 誤讀）
  assert.deepEqual(
    [s.emitRadius.x.min, s.emitRadius.x.max, s.emitRadius.y.min, s.emitRadius.y.max,
      s.emitRadius.z.min, s.emitRadius.z.max],
    [100, 100, -50, -50, 0, 0],
  );
  // Gravity random 分量 → 中點（demo 定值向量）
  assert.deepEqual(s.gravity, [0, -200, 0]);
  assert.equal(s.layer, 14);
  assert.equal(s.triggerCount, 5);
  assert.equal(s.triggerTime, 3.5);
  assert.deepEqual(s.finalSeqNameList, ['NextSeq']);
});

test('parse：事件行四種時間修飾（ProcessTime cpp:6338）+ 跳過計數', () => {
  const r = parseParticleScript(MINI);
  const s = r.sequences[0];
  // 事件屬性頻序：Size, Color, EventTimer, Velocity, Position, Crash（⑩ 入列；
  // Texture 跳過）
  assert.equal(s.events.length, 6);
  const [size, color, timer, vel, pos, crash] = s.events;

  // Initial → time [0,0] 非 fade
  assert.deepEqual(size, {
    type: 'ET_SIZE', time: { min: 0, max: 0 }, fade: false,
    final: [32, 32, 1], direct: true,
  });
  // COLOR 隨機 → 分量中點（RGBA(1,0,0,random(0.2,0.6)) → a=0.4）
  assert.deepEqual(color.final, [1, 0, 0, 0.4]);
  assert.equal(color.randomFinal, undefined);
  // at t → {t,t} 非 fade
  assert.deepEqual(timer, {
    type: 'ET_EVENTTIMER', time: { min: 0.25, max: 0.25 }, fade: false,
    final: 0.1, direct: true,
  });
  // fade + random 向量 → 中點定值（demo applyInterp 需 tuple）
  assert.equal(vel.fade, true);
  assert.deepEqual(vel.time, { min: 0.1, max: 0.5 });
  assert.equal(vel.randomFinal, undefined);
  assert.deepEqual(vel.final, [0, 0, 0]);
  // Final → time [0, lifetime.m_Max]（:1607 傳 FinalTime）
  assert.equal(pos.fade, false);
  assert.deepEqual(pos.time, { min: 0, max: 2.0 });
  assert.deepEqual(pos.final, [0, 0, 0]);
  // ⑩ Crash（Initial XYZ 固定值）→ ET_CRASH 落值（閘/窗在 runEvent crashBody）
  assert.equal(crash.type, 'ET_CRASH');
  assert.equal(crash.fade, false);
  assert.deepEqual(crash.final, [1, 2, 3]);
  // TEXTURE（atlas 未接線）仍計數跳過
  assert.equal(r.skippedTextureEvents, 1);
});

test('parse：非 fade 可抽樣型事件 → MinMax + randomFinal（§10.1 !IsFade 抽樣）', () => {
  const script = [
    'particlesystem "S" 1 { eventsequence "E" {',
    '  Lifetime = 1',
    '  Initial  Size = XYZ(random(10, 20), 5, 5)',
    '  at 0.5  Rotate = XYZ(0, 0, random(0, 360))',
    '} }',
  ].join('\n');
  const s = parseParticleScript(script).sequences[0];
  const size = s.events[0];
  assert.equal(size.randomFinal, true);
  // MinMaxVec3（cast 契約：applyFinal randFinal3 抽樣）
  const mv = size.final as unknown as { x: { min: number; max: number } };
  assert.equal(mv.x.min, 10);
  assert.equal(mv.x.max, 20);
  const rot = s.events[1];
  assert.equal(rot.randomFinal, true);
  // D 類：Rotate XYZ 三分量 → MinMaxVec3（x/y 固定 0、z random(0,360)）
  const rm = rot.final as unknown as {
    x: { min: number; max: number }; z: { min: number; max: number };
  };
  assert.equal(rm.x.min, 0);
  assert.equal(rm.x.max, 0);
  assert.equal(rm.z.min, 0);
  assert.equal(rm.z.max, 360);
});

test('parse：錯誤路徑（C++ throw 對位）', () => {
  // 事件行後序列屬性再現 → throw（docs §10.2）
  assert.throws(
    () => parseParticleScript(
      'particlesystem "S" 1 { eventsequence "E" { Lifetime = 1\n'
      + '  Initial Size = XYZ(1,1,1)\n  Lifetime = 2 } }',
    ),
    /sequence property LIFETIME after event lines/,
  );
  // 時間修飾後非事件屬性 → throw（:1609）
  assert.throws(
    () => parseParticleScript(
      'particlesystem "S" 1 { eventsequence "E" { Lifetime = 1\n'
      + '  Initial Layer = 2 } }',
    ),
    /expecting particle property after time specifier/,
  );
  // fade initial 禁止（cpp:6395）
  assert.throws(
    () => parseParticleScript(
      'particlesystem "S" 1 { eventsequence "E" { Lifetime = 1\n'
      + '  Fade so initial Size = XYZ(1,1,1) } }',
    ),
    /cannot fade initial/,
  );
  // 缺 '='
  assert.throws(
    () => parseParticleScript(
      'particlesystem "S" 1 { eventsequence "E" { Lifetime 1 } }',
    ),
    /expected '='/,
  );
  // 系統塊內非 eventsequence → throw（:1256）
  assert.throws(
    () => parseParticleScript('particlesystem "S" 1 { Lifetime = 1 }'),
    /expected eventsequence/,
  );
});

// ---------------------------------------------------------------------------
// 真檔（data036 → GameMajorParticle.txt；缺檔跳過，同 aiNpc 模式）
// ---------------------------------------------------------------------------

test('真檔 GameMajorParticle.txt：全檔解析 + 事件計數', (t) => {
  if (!existsSync(REAL_SCRIPT)) {
    t.skip('asset 未產出（data036.kom → port/public/data/particle/）');
    return;
  }
  const r = parseParticleScript(readFileSync(REAL_SCRIPT, 'utf8'));
  assert.equal(r.name, 'GameMajor');
  assert.equal(r.version, 1);
  assert.equal(r.sequences.length, 497);

  // 事件屬性計數（獨立 grep 對齊：Color677 Size887 Rotate328 Position67
  // Velocity192 EventTimer5；Texture315；⑩ 特種：BH7 Crash7 ResetCrash2）
  const byType = (ty: string) =>
    r.sequences.reduce((n, s) => n + s.events.filter((e) => e.type === ty).length, 0);
  assert.equal(byType('ET_COLOR'), 677);
  assert.equal(byType('ET_SIZE'), 887);
  assert.equal(byType('ET_ROTATE'), 328);
  assert.equal(byType('ET_POSITION'), 67);
  assert.equal(byType('ET_VELOCITY'), 192);
  assert.equal(byType('ET_EVENTTIMER'), 5);
  assert.equal(r.skippedTextureEvents, 315);
  // ⑩ 特種事件全入列（原 skippedSpecialEvents 16 → 落值）
  assert.equal(byType('ET_BLACKHOLE'), 7);
  assert.equal(byType('ET_CRASH'), 7);
  assert.equal(byType('ET_RESET_CRASH'), 2);
  // 序列屬性落值：UseLand214 Trace64 BlackHolePos1 Mesh196 ParticleType497
  const withProp = (pred: (q: SequenceTemplet) => boolean) =>
    r.sequences.filter(pred).length;
  assert.equal(withProp((q) => q.useLand), 214);
  assert.equal(withProp((q) => q.trace), 64);
  assert.equal(withProp((q) => q.blackHolePos !== null), 1);
  assert.equal(withProp((q) => q.meshName !== ''), 196);
  // particleType 分佈（grep：53 2D / 248 3D / 195 MESH / 1 SKINMESH）
  assert.equal(withProp((q) => q.particleType === 'PT_2D_PLANE'), 53);
  assert.equal(withProp((q) => q.particleType === 'PT_3D_PLANE'), 248);
  assert.equal(withProp((q) => q.particleType === 'PT_MESH'), 195);
  assert.equal(withProp((q) => q.particleType === 'PT_SKINMESH'), 1);
});

test('真檔 GameFight：戰鬥結尾橫幅序列（檔首實際值）', (t) => {
  if (!existsSync(REAL_SCRIPT)) {
    t.skip('asset 未產出（data036.kom → port/public/data/particle/）');
    return;
  }
  const r = parseParticleScript(readFileSync(REAL_SCRIPT, 'utf8'));
  const s = r.sequences.find((q) => q.name === 'GameFight');
  assert.ok(s, 'GameFight sequence exists');
  assert.equal(s.lifetime.min, 1.5);
  assert.equal(s.lifetime.max, 1.5);
  assert.equal(s.numParticles, 1);
  assert.equal(s.layer, 21);
  // Emitradius = XYZ(-300, 400, 0) → 偏移 [0, comp]
  assert.equal(s.emitRadius.x.max, -300);
  assert.equal(s.emitRadius.y.max, 400);
  assert.equal(s.emitRadius.z.max, 0);
  // Initial Size + 3×Position（1 Initial + 2 Fade）；Texture 1 行跳過
  assert.equal(s.events.length, 4);
  assert.equal(s.events.filter((e) => e.type === 'ET_POSITION').length, 3);
  const fades = s.events.filter((e) => e.fade);
  assert.deepEqual(fades[0].time, { min: 0, max: 0.3 });
  assert.deepEqual(fades[1].time, { min: 0.8, max: 1.0 });
  assert.deepEqual(fades[0].final, [512, 400, 0]);
});

test('真檔：DamageImpact random Emitrate / SummonLightVertical FinalParticleList', (t) => {
  if (!existsSync(REAL_SCRIPT)) {
    t.skip('asset 未產出（data036.kom → port/public/data/particle/）');
    return;
  }
  const r = parseParticleScript(readFileSync(REAL_SCRIPT, 'utf8'));
  const dmg = r.sequences.find((q) => q.name === 'DamageImpact');
  assert.ok(dmg, 'DamageImpact exists');
  assert.equal(dmg.emitRate.min, 100);
  assert.equal(dmg.emitRate.max, 200);
  const sum = r.sequences.find((q) => q.name === 'SummonLightVertical');
  assert.ok(sum, 'SummonLightVertical exists');
  assert.deepEqual(sum.finalSeqNameList, ['SummonLightFinal']);
  // Gravity = XYZ(0, random(-2000, -3000), 0) → 中點 -2500 於檔中
  assert.ok(r.sequences.some((q) => q.gravity[1] === -2500));
});

test('⑫=B TEXTURE 事件：textureIds 解析 → ET_TEXTURE 落 id；無 opts → 舊跳過', () => {
  const script = [
    'particlesystem "S" 1.00 {',
    '\teventsequence "TexSeq"',
    '\t{',
    '\t\tLifetime = 1',
    '\t\tInitial\tTexture = "Smoke02.dds"',
    '\t\tat 0.5 Texture = "missing.dds"',
    '\t}',
    '}',
  ].join('\n');
  const ids = new Map([['smoke02.dds', 256]]);
  const r = parseParticleScript(script, { textureIds: ids });
  const tex = r.sequences[0].events.filter((e) => e.type === 'ET_TEXTURE');
  assert.equal(tex.length, 2);
  assert.equal(tex[0].final, 256); // 名小寫查表
  assert.equal(tex[0].direct, true); // initial 非 fade
  assert.deepEqual(tex[0].time, { min: 0, max: 0 });
  assert.equal(tex[1].final, 0); // 未知名 → 白格
  assert.equal(tex[1].time.min, 0.5);
  assert.equal(r.unknownTextureNames, 1);
  assert.equal(r.skippedTextureEvents, 0); // 有 opts 不走跳過

  // 無 opts → 舊語意（跳過 + 計數）
  const r2 = parseParticleScript(script);
  assert.equal(r2.sequences[0].events.filter((e) => e.type === 'ET_TEXTURE').length, 0);
  assert.equal(r2.skippedTextureEvents, 2);
});

test('⑫=B atlas.json：格式 + 全24檔貼圖 id 覆蓋（v3 寬畫布；asset skip 規則同上）', (t) => {
  const path = 'public/data/particle/atlas.json';
  if (!existsSync(path)) {
    t.skip('asset 未產出（tools/build_particle_atlas.py）');
    return;
  }
  const j = JSON.parse(readFileSync(path, 'utf8')) as {
    w: number; h: number; firstId: number;
    cells: { id: number; name: string; x: number; y: number; w: number; h: number }[];
  };
  // v3（2026-12-18 粒子深化）：寬畫布 2048、粒子區 h ≤ 7168（HEIGHT7680−BAND_Y）
  assert.equal(j.w, 2048);
  assert.equal(j.firstId, 256);
  assert.ok(j.h > 0 && j.h <= 7168, `h=${j.h}`);
  // 全24檔 Texture 收集（1006 名 → 解出956；50 真缺件 KOM 不在）
  assert.ok(j.cells.length >= 940, `cells=${j.cells.length}`);
  const names = new Set(j.cells.map((c) => c.name.toLowerCase()));
  for (const want of ['smoke02.dds', 'colorballgray.dds']) {
    assert.ok(names.has(want), want);
  }
  // 矩形唯一且不重疊、皆在粒子區內、id 連續 256 起
  const ids = j.cells.map((c) => c.id).sort((a, b) => a - b);
  assert.deepEqual(ids, Array.from({ length: j.cells.length }, (_, i) => 256 + i));
  for (const c of j.cells) {
    assert.ok(c.x >= 0 && c.y >= 0 && c.x + c.w <= j.w && c.y + c.h <= j.h, c.name);
    for (const d of j.cells) {
      if (d === c) continue;
      const overlap = c.x < d.x + d.w && d.x < c.x + c.w
        && c.y < d.y + d.h && d.y < c.y + c.h;
      assert.ok(!overlap, `${c.name} ∩ ${d.name}`);
    }
  }
  // atlas.png 存在且為 PNG 魔數
  const png = readFileSync('public/data/particle/atlas.png');
  assert.deepEqual([...png.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47]);
});

// ---------------------------------------------------------------------------
// 粒子深化：24 檔全載（cpp X2Game.cpp:1579-1625 順序；tools/extract_particle_scripts.py）
// ---------------------------------------------------------------------------

test('全24檔粒子腳本：解析總數 + 後檔覆蓋合併（粒子深化）', (t) => {
  const dir = 'public/data/particle';
  const files = [
    'GameMajorParticle.txt',
    ...Array.from({ length: 22 }, (_, i) => `GameMajorParticle${i + 2}.txt`),
    'GameMinorParticle.txt',
  ];
  const present = files.filter((f) => existsSync(join(dir, f)));
  if (present.length === 0) {
    t.skip('asset 未產出（tools/extract_particle_scripts.py）');
    return;
  }
  let sum = 0;
  const merged = new Map<string, SequenceTemplet>();
  for (const f of present) {
    const r = parseParticleScript(readFileSync(join(dir, f), 'utf8'));
    sum += r.sequences.length;
    for (const s of r.sequences) merged.set(s.name, s); // addTemplet 後檔覆蓋
  }
  if (present.length === files.length) {
    // 獨立 grep 基準（24 檔）：sum 9009；14 個跨檔重名 → 合併 8995
    assert.equal(sum, 9009);
    assert.equal(merged.size, 8995);
  } else {
    assert.ok(sum > 0, `partial ${present.length}/24`);
  }
});

test('D 類 SPHERICAL_EMIT token 解析（cpp:1372-1376/:1420 度→弧度）', () => {
  const script = [
    'particlesystem "S" 1 { eventsequence "E" {',
    '  Lifetime = 1',
    '  SPHERICAL_EMITRADIUS = random(50, 100)',
    '  SPHERICAL_EMITAZIMUTH = random(0, 360)',
    '  SPHERICAL_EMITPOLAR = random(-90, 90)',
    '  SPHERICAL_EMITROTATION = XYZ(10, 20, 30)',
    '  Initial  Size = XYZ(1, 1, 1)',
    '} }',
  ].join('\n');
  const s = parseParticleScript(script).sequences[0];
  assert.ok(s.sphericalEmitRadius !== undefined);
  assert.equal(s.sphericalEmitRadius.min, 50); // RADIUS 不轉
  assert.equal(s.sphericalEmitRadius.max, 100);
  assert.ok(s.sphericalEmitAzimuth !== undefined);
  assert.ok(Math.abs(s.sphericalEmitAzimuth.max - 2 * Math.PI) < 1e-9); // 360°
  assert.ok(s.sphericalEmitPolar !== undefined);
  assert.ok(Math.abs(s.sphericalEmitPolar.min - -Math.PI / 2) < 1e-9); // −90°
  const rot = s.sphericalEmitRotation!;
  assert.ok(Math.abs(rot[0] - 10 * Math.PI / 180) < 1e-9);
  assert.ok(Math.abs(rot[1] - 20 * Math.PI / 180) < 1e-9);
  assert.ok(Math.abs(rot[2] - 30 * Math.PI / 180) < 1e-9);
});

test('D 類 SOURCEBLENDMODE/DESTBLENDMODE 落值（PT_MESH 管線變體）', () => {
  const script = [
    'particlesystem "S" 1 { eventsequence "E" {',
    '  Lifetime = 1',
    '  SourceBlendMode = D3DBLEND_ONE',
    '  DestBlendMode = D3DBLEND_ONE',
    '  ParticleType = PT_MESH',
    '  Mesh = "Head_MarkerR2.y"',
    '  Initial  Size = XYZ(1, 1, 1)',
    '} }',
  ].join('\n');
  const s = parseParticleScript(script).sequences[0];
  assert.equal(s.sourceBlend, 'D3DBLEND_ONE');
  assert.equal(s.destBlend, 'D3DBLEND_ONE');
  assert.equal(s.particleType, 'PT_MESH');
  assert.equal(s.meshName, 'Head_MarkerR2.y');
});

test('MeshRenderType 存值四型 + 預設 RT_REAL_COLOR（cpp:6240/:2727）', () => {
  const mk = (mrt: string): SequenceTemplet => parseParticleScript([
    'ParticleSystem "t" 1.0 {',
    '  EventSequence "s" {',
    '    Lifetime = 1.0',
    '    EmitRate = 10',
    '    ParticleType = PT_MESH',
    '    MESH = "a.y"',
    `    MeshRenderType = ${mrt}`,
    '  }',
    '}',
  ].join('\n')).sequences[0];
  assert.equal(mk('RT_CARTOON_BLACK_EDGE').meshRenderType, 'RT_CARTOON_BLACK_EDGE');
  assert.equal(mk('RT_CARTOON_COLOR_EDGE').meshRenderType, 'RT_CARTOON_COLOR_EDGE');
  assert.equal(mk('RT_CARTOON').meshRenderType, 'RT_CARTOON');
  assert.equal(mk('RT_REAL_COLOR').meshRenderType, 'RT_REAL_COLOR');
  // 無 token → 預設（cpp:2727 m_MeshRenderType = RT_REAL_COLOR）
  const d = parseParticleScript([
    'ParticleSystem "t" 1.0 {',
    '  EventSequence "s" {',
    '    Lifetime = 1.0',
    '    EmitRate = 10',
    '    ParticleType = PT_MESH',
    '  }',
    '}',
  ].join('\n')).sequences[0];
  assert.equal(d.meshRenderType, 'RT_REAL_COLOR');
});
