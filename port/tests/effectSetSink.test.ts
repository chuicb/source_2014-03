// effectSetSink — GameEffectSink 路由 + EffectSetPlayer 全鏈接線測試（⑪）
// 規格：X2Lib/X2EffectSet.cpp 各分支 sink 呼叫（effectSetSink.ts 檔頭引證）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ParticleSystem,
  makeTemplet,
  MinMax,
} from '../src/render/particle.js';
import { XMeshSystem, GameEffectSink, simpleUnitView } from '../src/render/effectSetSink.js';
import { DamageEffectSystem } from '../src/render/damageEffect.js';
import { EffectSetPlayer } from '../src/render/effectSetPlayer.js';
import { makeXMeshTemplet } from '../src/render/xmeshPlayer.js';
import type { EffectSetTemplet } from '../src/render/effectSet.js';

function build(): {
  particles: ParticleSystem;
  xmesh: XMeshSystem;
  damage: DamageEffectSystem;
  sink: GameEffectSink;
} {
  const particles = new ParticleSystem();
  particles.addTemplet(makeTemplet({ name: 'SEQ_A', lifetime: new MinMax(5), emitRate: new MinMax(0) }));
  const xmesh = new XMeshSystem();
  xmesh.addTemplet({
    ...makeXMeshTemplet('MESH_A'),
    lifeType: 'LT_TIME', lifeTime: { min: 99, max: 99 },
  });
  const damage = new DamageEffectSystem({ defs: new Map(), particles });
  const sink = new GameEffectSink({ particles, xmesh, damage });
  return { particles, xmesh, damage, sink };
}

test('particle 通道：建立/輪詢/回收 stamp 防懸空 + setPosition/Scale/Rotate', () => {
  const { particles, sink } = build();
  const h = sink.createParticleSequence('PARTICLE_GAME_MAJOR', {
    name: 'SEQ_A', pos: { x: 1, y: 2, z: 3 },
    rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 },
  });
  assert.notEqual(h, null);
  assert.equal(sink.isLive('PARTICLE_GAME_MAJOR', h!), true);

  sink.setPosition('PARTICLE_GAME_MAJOR', h!, { x: 9, y: 9, z: 9 }, true);
  sink.setScale('PARTICLE_GAME_MAJOR', h!, { x: 2, y: 3, z: 1 });
  sink.setParticleRotation(h!, { x: 0, y: 0, z: 45 });
  const sh = [...(sink as unknown as { seqByHandle: Map<number, unknown> }).seqByHandle.values()][0];
  const seq = particles.get(sh as never)!;
  assert.deepEqual(seq.pos, [9, 9, 9]);
  assert.deepEqual(seq.scaleFactor, [2, 3, 1]);
  assert.deepEqual(seq.axisAngle, [0, 0, 45]);

  // 名缺 → null + nullSpawns
  const miss = sink.createParticleSequence('PARTICLE_GAME_MAJOR', {
    name: 'NOPE', pos: { x: 0, y: 0, z: 0 },
    rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 },
  });
  assert.equal(miss, null);
  assert.equal(sink.stats.nullSpawns, 1);
  assert.equal(sink.stats.particleSpawns, 1);
});

test('mesh 通道：模板建/缺模板 null + 壽命盡 isLive false（⑦ 狀態機）', () => {
  const { xmesh, sink } = build();
  const h = sink.createMeshPlayer('MESH_GAME_MAJOR', {
    name: 'MESH_A', pos: { x: 0, y: 0, z: 0 },
    rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 },
  });
  assert.notEqual(h, null);
  assert.equal(sink.isLive('MESH_GAME_MAJOR', h!), true);
  sink.setScale('MESH_GAME_MAJOR', h!, { x: 2, y: 2, z: 2 });
  assert.deepEqual(xmesh.getScale(h!)!, { x: 2, y: 2, z: 2 });
  const miss = sink.createMeshPlayer('MESH_GAME_MAJOR', {
    name: 'NOPE', pos: { x: 0, y: 0, z: 0 },
    rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 },
  });
  assert.equal(miss, null);
  // LT_TIME 99 → 仍活
  sink.frameMove(1);
  assert.equal(sink.isLive('MESH_GAME_MAJOR', h!), true);
  assert.equal(xmesh.stats().created, 1);
});

test('XMeshSystem.visible(): 活實例列舉 + scale tuple 統一（⑭ 渲染接線）', () => {
  const { xmesh, sink } = build();
  const h = sink.createMeshPlayer('MESH_GAME_MAJOR', {
    name: 'MESH_A', pos: { x: 1, y: 2, z: 3 },
    rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 },
  })!;
  assert.notEqual(h, null);
  // setScale 前 → inst.size 預設 [1,1,1]
  let vis = [...xmesh.visible()];
  assert.equal(vis.length, 1);
  assert.equal(vis[0].handle, h);
  assert.deepEqual(vis[0].scale, [1, 1, 1]);
  // setScale 記帳（Vec3 物件）→ tuple 統一
  xmesh.setScale(h, { x: 2, y: 3, z: 4 });
  vis = [...xmesh.visible()];
  assert.deepEqual(vis[0].scale, [2, 3, 4]);
  assert.equal(vis[0].inst.pos[0], 1);
  // 壽命盡 → frameMove 移除 → 不列舉（LT_TIME 先判≥再累加：第1幀累加、第2幀 playEnd）
  sink.frameMove(200);
  assert.equal([...xmesh.visible()].length, 1); // 第1幀：nowLifeTime 0→200
  sink.frameMove(1);
  assert.equal([...xmesh.visible()].length, 0); // 第2幀：200≥99 → IS_DIE → 移除
});

test('damage 通道：def 缺 → null；targetMesh 系 → null 回退', () => {
  const { sink } = build();
  const h = sink.createDamageEffect({
    name: 'NO_DEF', pos: { x: 0, y: 0, z: 0 },
    rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 },
  });
  assert.equal(h, null);
  assert.equal(sink.getTargetMeshMatrix({ channel: 'DAMAGE', handle: 1 }), null);
  assert.equal(sink.getTargetMeshRotate({ channel: 'DAMAGE', handle: 1 }), null);
  assert.equal(
    sink.getTargetMeshEffectPos({ channel: 'DAMAGE', handle: 1 }, {} as never), null,
  );
});

test('全鏈：EffectSetPlayer + GameEffectSink → 真 ParticleSystem spawn', () => {
  const { particles, sink } = build();
  const templet: EffectSetTemplet = {
    name: 'ES_TEST',
    eventTimerType: 'ESTT_CUSTOM',
    effects: [{
      name: 'SEQ_A',
      effectType: 'ET_PARTICLE_GAME_MAJOR',
      startTime: 0,
      delayTime: 0,
      scale: [1, 1, 1],
      scaleOnLeft: [0, 0, 0],
      positionOffset: [0, 0, 0],
      rotate: [0, 0, 0],
      applyUnitRotation: true,
      applyInstanceScale: true,
      passiveEffect: false,
      limitDistanceSq: -1,
      trace: false, traceMore: false, traceMatrix: false,
      startWhenTraceTargetDead: false,
      boneTraceTargetMesh: false,
      hyperName: '',
      setOverUI: false,
      useAnimationTiming: true,
    } as never],
    cameraShakes: [],
    eventTimerTypeRaw: 'ESTT_CUSTOM',
  } as unknown as EffectSetTemplet;
  const player = new EffectSetPlayer([templet], {
    sink, inGame: true, myUnitPos: null,
  });
  const inst = player.play('ES_TEST', {
    owner: simpleUnitView({ pos: { x: 5, y: 0, z: 0 } }),
  });
  assert.notEqual(inst, null);
  player.frameMove(1 / 60);
  // Create 相 → sink → ParticleSystem 有序列存活
  assert.equal(sink.stats.particleSpawns, 1);
  assert.equal(sink.isLive('PARTICLE_GAME_MAJOR', 1), true);
  // 粒子死（lifetime5 未到）→ 實例存活聚合仍 true
  player.frameMove(1 / 60);
  assert.equal(player.liveInstances.length, 1);
});
