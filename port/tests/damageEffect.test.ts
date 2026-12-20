// damageEffect — 真檔解析 + CEffect 迴圈播放測試（⑪）
// 規格：X2Lib/X2DamageEffect.cpp（檔頭逐條引）+ data036 DamageEffect.lua 明文
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import {
  parseDamageEffectScript,
  DamageEffectSystem,
} from '../src/render/damageEffect.js';
import {
  ParticleSystem,
  makeTemplet,
  MinMax,
} from '../src/render/particle.js';
import { makeXMeshTemplet } from '../src/render/xmeshPlayer.js';
import type { CameraSink } from '../src/render/effectSetPlayer.js';

const REAL = 'public/data/damageeffect/DamageEffect.decompiled.lua';

test('parse：真檔 3,130 defs + 各表 census（grep 對齊）', (t) => {
  if (!existsSync(REAL)) {
    t.skip('asset 未產出（data036.kom → DamageEffect.lua → kl_decompile）');
    return;
  }
  const r = parseDamageEffectScript(readFileSync(REAL, 'utf8'));
  // 3,130 def 行 − 13 重名（C++ insert 先進先贏 → 首見保留）= 3,117
  assert.equal(r.defs.size, 3117);
  assert.equal(r.duplicateNames, 13);
  let start = 0; let time = 0; let passive = 0; let hit = 0;
  let camera = 0; let create = 0; let die = 0; let hitEff = 0;
  for (const d of r.defs.values()) {
    start += d.start.length; time += d.time.length;
    passive += d.passive.length; hit += d.hit.length;
    camera += d.camera.length; create += d.create.length;
    die += d.die.length; hitEff += d.hitEffect.length;
  }
  // 先進先贏 census（行總數846/1698/3217/7153/405/425/610/299 減去 13 個首見副本的表）
  assert.equal(start, 839);
  assert.equal(time, 1698);
  assert.equal(passive, 3208);
  assert.equal(hit, 7124);
  assert.equal(camera, 403);
  assert.equal(create, 425);
  assert.equal(die, 610);
  assert.equal(hitEff, 299);
  // 樣本 def（檔首 ELSWORD_SA_RAGECUTTER_M02）
  const s = r.defs.get('ELSWORD_SA_RAGECUTTER_M02');
  assert.ok(s);
  assert.equal(s.mainEffectName, 'elsword_SA_rageCutter_M02');
  assert.equal(s.start.length, 4);
  assert.equal(s.time.length, 1);
  assert.equal(s.time[0].eventTime, 0.1);
  assert.equal(s.start[0].particleName, 'elsword_SA_rageCutter_swordPoint_P01');
  // CAMERA：UP_DOWN×375 / UP_DOWN_NO_RESET×29 / RANDOM×1（CRASH_TYPE census）
  const types = new Map<string, number>();
  for (const d of r.defs.values()) {
    for (const c of d.camera) types.set(c.crashType, (types.get(c.crashType) ?? 0) + 1);
  }
  assert.equal(types.get('DECT_UP_DOWN'), 373);
  assert.equal(types.get('DECT_UP_DOWN_NO_RESET'), 29);
  assert.equal(types.get('DECT_RANDOM'), 1);
});

function fxParticle(): ParticleSystem {
  const sys = new ParticleSystem();
  sys.addTemplet(makeTemplet({ name: 'FX_P', lifetime: new MinMax(5), emitRate: new MinMax(0) }));
  return sys;
}

test('播放：def 缺 → null；無 mesh 模板 → 首幀亡零 spawn（cpp:895/:1807）', () => {
  const particles = fxParticle();
  const sys = new DamageEffectSystem({ defs: new Map(), particles });
  assert.equal(sys.create({ name: 'NOPE', pos: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] }), null);

  // def 有但無 main mesh 模板 → 首幀死（spawn 前）
  const { defs } = parseDamageEffectScript(
    'E1 = {\n\tMAIN_EFFECT_NAME = "missing_mesh",\n'
    + '\tSTART_PARTICLE0 = {\n\t\tPARTICLE_NAME = "FX_P",\n\t\tPOSITION_TYPE = DEPT_POS\n\t}\n}\n',
  );
  const sys2 = new DamageEffectSystem({ defs, particles: fxParticle() });
  const h = sys2.create({ name: 'E1', pos: [1, 2, 3], rotation: [0, 0, 0], scale: [1, 1, 1] });
  assert.notEqual(h, null);
  assert.equal(sys2.isLive(h!), true);
  sys2.frameMove(1 / 60);
  assert.equal(sys2.isLive(h!), false); // :1807 mesh 死 → die
  assert.equal(sys2.stats().spawnedSeqs, 0);
});

test('播放：mesh 模板存活 → 首幀 spawn START、TIME 到時、CAMERA 派發、DIE 遞迴', () => {
  const particles = fxParticle();
  const xmeshTemplets = new Map([
    ['main_mesh', { ...makeXMeshTemplet('main_mesh'), lifeType: 'LT_TIME' as const, lifeTime: { min: 99, max: 99 } }],
  ]);
  const shakes: string[] = [];
  const camera: CameraSink = {
    upCrash: () => shakes.push('up'),
    downCrash: () => shakes.push('down'),
    upDown: (g, t) => shakes.push(`upDown:${g}:${t}`),
    upDownNoReset: () => shakes.push('upDownNR'),
    leftCrash: () => shakes.push('left'),
    rightCrash: () => shakes.push('right'),
    leftRight: () => shakes.push('lr'),
    leftRightNoReset: () => shakes.push('lrNR'),
    random: () => shakes.push('random'),
  };
  const script = [
    'E2 = {',
    '\tMAIN_EFFECT_NAME = "main_mesh",',
    '\tSTART_PARTICLE0 = {',
    '\t\tPARTICLE_NAME = "FX_P",',
    '\t\tPOSITION_TYPE = DEPT_POS,',
    '\t\tSCALE_X = 2, SCALE_Y = 2, SCALE_Z = 1',
    '\t},',
    '\tTIME_PARTICLE0 = {',
    '\t\tPARTICLE_NAME = "FX_P", EVENT_TIME = 0.2, POSITION_TYPE = DEPT_POS, TRACE = TRUE',
    '\t},',
    '\tCAMERA0 = {',
    '\t\tCRASH_TYPE = DECT_UP_DOWN, GAP = 10, TIME = 0.3, EVENT_TIME = 0.05',
    '\t},',
    '\tCREATE_DAMAGE_EFFECT0 = {',
    '\t\tDAMAGE_EFFECT_NAME = "E3", EVENT_TIME = 0.3, POSITION_TYPE = DEPT_POS',
    '\t},',
    '\tDIE_DAMAGE_EFFECT0 = {',
    '\t\tDAMAGE_EFFECT_NAME = "E3", POSITION_TYPE = DEPT_POS',
    '\t},',
    '}',
    'E3 = {',
    '\tMAIN_EFFECT_NAME = "main_mesh",',
    '}',
  ].join('\n');
  const { defs } = parseDamageEffectScript(script);
  const sys = new DamageEffectSystem({ defs, particles, xmeshTemplets, camera });
  const h = sys.create({ name: 'E2', pos: [10, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] })!;
  assert.notEqual(h, null);

  sys.frameMove(1 / 60); // 首幀：START spawn（scale 套用）+ mesh 進活
  assert.equal(sys.stats().spawnedSeqs, 1);
  const st = sys.stats();
  assert.ok(st.live >= 1);
  // TIME/CAMERA/CREATE 未到時
  sys.frameMove(0.1); // gt≈0.1 → CAMERA(0.05) 觸發、TIME(0.2) 未
  assert.deepEqual(shakes, ['upDown:10:0.3']);
  assert.equal(sys.stats().spawnedSeqs, 1);
  sys.frameMove(0.15); // gt≈0.25 → TIME(0.2) spawn
  assert.equal(sys.stats().spawnedSeqs, 2);
  sys.frameMove(0.1); // gt≈0.35 → CREATE(0.3) → E3（depth1，首幀再 spawn its START? E3 無 START）
  assert.equal(sys.stats().firedCreate, 1);
  // mesh LT_TIME 99s → 仍活
  assert.equal(sys.isLive(h), true);
  // DIE 遞迴：強殺（mesh 死）→ 測 die 效果 —— 用 playEnd 路徑不可達 → 直接推 99s 太貴；
  // 改以 lifeTime 短 mesh 另測
});

test('播放：mesh 壽命盡 → DIE_DAMAGE_EFFECT 遞迴 + 回收', () => {
  const particles = fxParticle();
  const xmeshTemplets = new Map([
    ['short_mesh', { ...makeXMeshTemplet('short_mesh'), lifeType: 'LT_TIME' as const, lifeTime: { min: 0.05, max: 0.05 } }],
  ]);
  const script = [
    'EA = {',
    '\tMAIN_EFFECT_NAME = "short_mesh",',
    '\tDIE_DAMAGE_EFFECT0 = { DAMAGE_EFFECT_NAME = "EB", POSITION_TYPE = DEPT_POS },',
    '}',
    'EB = {',
    '\tMAIN_EFFECT_NAME = "short_mesh",',
    '\tSTART_PARTICLE0 = { PARTICLE_NAME = "FX_P", POSITION_TYPE = DEPT_POS },',
    '}',
  ].join('\n');
  const { defs } = parseDamageEffectScript(script);
  const sys = new DamageEffectSystem({ defs, particles, xmeshTemplets });
  const h = sys.create({ name: 'EA', pos: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] })!;
  sys.frameMove(0.1); // :2130 先判 >= 再累加 → 本幀僅累加
  sys.frameMove(0.01); // 0.1 ≥ 0.05 → playEnd → IS_DIE → kill → DIE → EB（depth1）
  assert.equal(sys.isLive(h), false);
  // EB 有 mesh 模板 → 活 + 下幀 spawn START
  sys.frameMove(1 / 60);
  assert.equal(sys.stats().spawnedSeqs, 1);
  assert.equal(sys.stats().firedCreate, 1);
});

test('補接（留待 B）：visibleMeshes 迭代 + durationProvider 餵 set 時長', () => {
  const particles = fxParticle();
  const xmeshTemplets = new Map([
    ['dm', {
      ...makeXMeshTemplet('dm'),
      meshName: 'dm.x',
      lifeType: 'LT_TIME' as const,
      lifeTime: { min: 99, max: 99 },
    }],
  ]);
  const script = ['DA = {', '\tMAIN_EFFECT_NAME = "dm",', '}'].join('\n');
  const { defs } = parseDamageEffectScript(script);
  const sys = new DamageEffectSystem({ defs, particles, xmeshTemplets });
  const h = sys.create({
    name: 'DA', pos: [1, 2, 3], rotation: [0, 0, 0], scale: [2, 3, 4],
  })!;
  assert.notEqual(h, null);
  // mesh 已建 → visibleMeshes 即 yield（scale = effect × mesh.size(1,1,1)）
  const vis = [...sys.visibleMeshes()];
  assert.equal(vis.length, 1);
  assert.deepEqual(vis[0].scale, [2, 3, 4]);
  assert.deepEqual(vis[0].inst.pos, [1, 2, 3]);
  // durationProvider（main 與 XMeshSystem 共用同 closure 的契約）
  const durs = new Map([['setA', 2.5]]);
  sys.setDurationProvider((f) => (f === 'dm.x' ? durs : undefined));
  sys.frameMove(1 / 60);
  const after = [...sys.visibleMeshes()];
  assert.equal(after.length, 1);
  assert.equal(after[0].inst.animSetDurations, durs); // frameMove 前餵（引用同）
  // 殺死（LT_TIME 0.05 兩幀）→ 不再 yield
  const short = new Map([
    ['ds', {
      ...makeXMeshTemplet('ds'),
      meshName: 'ds.x',
      lifeType: 'LT_TIME' as const,
      lifeTime: { min: 0.05, max: 0.05 },
    }],
  ]);
  const script2 = ['DB = {', '\tMAIN_EFFECT_NAME = "ds",', '}'].join('\n');
  const { defs: defs2 } = parseDamageEffectScript(script2);
  const s2 = new DamageEffectSystem({ defs: defs2, particles, xmeshTemplets: short });
  s2.create({ name: 'DB', pos: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] });
  s2.frameMove(0.1);
  s2.frameMove(0.01);
  assert.equal([...s2.visibleMeshes()].length, 0);
});
