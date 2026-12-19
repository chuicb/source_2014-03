// ===========================================================================
// effectSetPlayer.test.ts — ⑨ PlayEffectSet 播放排程驗證
// （對應 effectSetPlayer.ts 檔頭引證：X2EffectSet.cpp 四相 :65-72、
//   PlayEffectSet :1800、CreateEffect :76、Delete :963、Update :1260、
//   Shake :1585、位置/縮放/旋轉 :2759/:2964/:2999、GetZVector :3236）
//
// 契約：注入 UnitView/EffectSink/CameraSink/EffectSetWorld；
//   ESTT_ANIM 用 owner animClock、!useAnimationTiming → CUSTOM（:131-134）；
//   shake 相**不做** coercion（:1627）；LIMIT/距離門 myUnit null 不生效；
//   GAME 頻道與 shake 需 inGame（g_pX2Game 對位）。
// ===========================================================================

import { readFileSync, existsSync } from 'node:fs';
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import {
  parseEffectSetScript,
  IGNORE_DISTANCE,
  LIMIT_DISTANCE_SQ,
} from '../src/render/effectSet.js';
import type {
  EffectSetEffect, EffectSetCameraShake, EffectSetTemplet,
} from '../src/render/effectSet.js';
import {
  EffectSetPlayer,
  getZVector,
  channelOf,
  v3,
} from '../src/render/effectSetPlayer.js';
import type {
  UnitView, EffectSink, CameraSink, EffectSetWorld,
  SpawnRequest, EffectChannel, Vec3, TargetMeshRef,
} from '../src/render/effectSetPlayer.js';

const REAL_FILE = 'public/data/effectset/EffectSet.decompiled.lua';
const cpp = readFileSync('../X2Lib/X2EffectSet.cpp', 'utf8').split(/\r?\n/);
const h = readFileSync('../X2Lib/X2EffectSet.h', 'utf8').split(/\r?\n/);
const always = readFileSync('../KTDXLIB/Always.h', 'utf8').split(/\r?\n/);

const cite = (line: number, re: RegExp, src = cpp) => {
  const l = src[line - 1];
  assert.ok(l !== undefined && re.test(l), `line ${line}: ${l ?? '<none>'}`);
};

describe('effectSetPlayer：C++ 引證行號', () => {
  test('四相序 / PlayEffectSet / ctor / 各相關鍵行', () => {
    cite(65, /CX2EffectSet::OnFrameMove\( double fTime, float fElapsedTime \)/);
    cite(69, /OnFrameMove_CreateEffect\(fTime, fElapsedTime\)/);
    cite(70, /OnFrameMove_DeleteEffect\(\)/);
    cite(71, /OnFrameMove_UpdateEffect\(\)/);
    cite(72, /OnFrameMove_StartCameraShake\(\)/);
    cite(76, /OnFrameMove_CreateEffect\( double fTime, float fElapsedTime \)/);
    cite(98, /pEffectSetInstance->OnFrameMove\( fTime, fElapsedTime \)/);
    cite(113, /false == bTraceTargetDead &&/);
    cite(119, /bTraceTargetDead = true;/);
    cite(131, /eTimingType = ESTT_CUSTOM;/);
    cite(179, /m_fElapsedTime < pEffectData->m_fStartAnimTime/);
    cite(187, /m_vecEffectInstanceCreated\[i\] = true;/);
    cite(189, /true == bTraceTargetDead &&/);
    cite(197, /m_fLimitDistanceSq > 0\.f/);
    cite(208, /GetDistance3Sq\( vMyUserPos, pEffectSetInstance->m_vPosition \)/);
    cite(217, /vEffectPos = pEffectSetInstance->GetEffectPosition/);
    cite(234, /float fPowerRate = pEffectSetInstance->m_fPowerRate;/);
    cite(271, /fPowerRate \*= pEffectSetInstance->m_fPowerRateScale;/);
    cite(830, /m_hTargetMesh = pEffect->GetMainEffectHandle\(\)/);
    cite(904, /m_hTargetMesh = pMeshInstance->GetHandle\(\)/);
    cite(963, /CX2EffectSet::OnFrameMove_DeleteEffect\(\)/);
    cite(1061, /m_iCurrDeleteShakeCount >= pEffectSetInstance/);
    cite(1112, /m_fLifeTime > 0\.f/);
    cite(1128, /bool bEffectSetInstanceAlive = false;/);
    cite(1243, /false == bEffectSetInstanceAlive \)/);
    cite(1260, /CX2EffectSet::OnFrameMove_UpdateEffect\(\)/);
    cite(1287, /false == pEffectData->m_bTrace/);
    cite(1299, /vEffectPos = pEffectSetInstance->GetEffectPosition/);
    cite(1585, /CX2EffectSet::OnFrameMove_StartCameraShake\(\)/);
    cite(1613, /m_vecCameraShakeDone\[i\] \)/);
    cite(1627, /switch\( pEffectSetInstance->m_pEffectSetData->m_eEventTimerType \)/);
    cite(1671, /m_fElapsedTime < pCameraShakeData/);
    cite(1681, /m_vecCameraShakeDone\[i\] = true;/);
    cite(1683, /IGNORE_DISTANCE == pCameraShakeData->m_iLimitDistanceSq/);
    cite(1696, /UpCrashCamera\(/);
    cite(1734, /ShakeRandom\(/);
    cite(1800, /CX2EffectSet::PlayEffectSet\( const wstring& wstrEffectSetName, CX2GameUnit\* pGameUnit, CX2GameUnit\* pTraceTargetGameUnit \/\*= NULL\*\/,/);
    cite(1866, /m_bHyper = bHyper;/);
    cite(1867, /m_fPowerRate = fPowerRate;/);
    cite(1868, /m_fLifeTime = fLifeTime;/);
    cite(1869, /m_vScale = vScale;/);
    cite(1901, /GetZVector\( vDirVector \)/);
    cite(1904, /m_vPosition = pGameUnit->GetPos\(\)/);
    cite(2759, /EffectSetInstance::GetEffectPosition\( EffectData\* pEffectData \)/);
    cite(2780, /true == m_bCustomPosition/);
    cite(2964, /EffectSetInstance::GetEffectScale\( EffectData\* pEffectData \)/);
    cite(2970, /0\.f != pEffectData->m_vScale\.x/);
    cite(2977, /0\.f != pEffectData->m_vScaleOnLeft\.x/);
    cite(2999, /EffectSetInstance::GetEffectRotation\( EffectData\* pEffectData \)/);
    cite(3003, /vEffectRotation = pEffectData->m_vRotateRel/);
    cite(3022, /vEffectRotation \+= GetUnitRotation/);
    cite(3055, /vEffectRotation \+= m_vLocalRotateDegree/);
    cite(3138, /EffectSetInstance::IsUnitRight\(\)/);
    cite(3236, /GetZVector\( const D3DXVECTOR3& vDirVector \)/);
    cite(3592, /0\.f != vOffsetPos_\.x/);
    cite(3614, /0\.f != vOffsetPos_\.z/);
    cite(149, /m_iLimitDistanceSq\( LIMIT_DISTANCE_SQ \)/, h);
    cite(322, /m_fLimitDistanceSq\( -1\.f \)/, h);
    cite(564, /m_fPrevElapsedTime = m_fElapsedTime/, h);
    cite(1847, /#define RIDING_SYSTEM/, always);
    cite(1652, /#define TRACE_UNIT_DIE_DELETE_EFFECTSET/, always);
    cite(1189, /#define EFFECTSET_CAMERASHAKE_DISTANCE_IGNORE/, always);
    cite(1263, /#define MODIFY_CREATE_EFFECT_SET_LIMIT_DISTANCE/, always);
  });
});

// ===== fakes =====

class FakeUnit implements UnitView {
  pos = v3(0, 0, 0);
  landPos = v3(0, -2, 0);
  rotateDegree = v3(0, 45, 0);
  dirVector = v3(1, 0, 0);
  zVector = v3(0, 0, 1);
  isRight = true;
  isRightBefore = true;
  hp = 100;
  animTime = 0;
  alive = true;
  powerRate = 1.5;
  scaleByUnit = v3(1, 1, 1);
  bones: Record<string, Vec3> = {};
  head = v3(0, 10, 0);
  weapon = v3(5, 1, 0);
  ridingOn = false;
  ridingPetAnimTime?: number;

  bonePos(name: string): Vec3 | null {
    return this.bones[name] ?? null;
  }
  headBonePos(): Vec3 {
    return this.head;
  }
  weaponBonePos(): Vec3 {
    return this.weapon;
  }
}

interface CreateRec {
  channel: EffectChannel;
  req: SpawnRequest;
  handle: number;
}

class FakeSink implements EffectSink {
  creates: CreateRec[] = [];
  positions: Array<{ channel: EffectChannel; handle: number; pos: Vec3; traceMore: boolean }> = [];
  scales: Array<{ channel: EffectChannel; handle: number; scale: Vec3 }> = [];
  particleRots: Array<{ handle: number; rot: Vec3 }> = [];
  matrices: Array<{ channel: EffectChannel; handle: number; m: number[] }> = [];
  private readonly live = new Set<string>();
  private readonly dead = new Set<string>();
  private next = 1;
  targetMeshPos: Vec3 | null = null;
  targetMeshRotate: Vec3 | null = null;
  targetMeshMatrix: number[] | null = null;

  private key(c: EffectChannel, h: number): string {
    return `${c}:${h}`;
  }
  private mk(channel: EffectChannel, req: SpawnRequest): number {
    const handle = this.next++;
    this.creates.push({ channel, req, handle });
    this.live.add(this.key(channel, handle));
    return handle;
  }
  createDamageEffect(req: SpawnRequest): number {
    return this.mk('DAMAGE', req);
  }
  createMeshPlayer(channel: EffectChannel, req: SpawnRequest): number {
    return this.mk(channel, req);
  }
  createParticleSequence(channel: EffectChannel, req: SpawnRequest): number {
    return this.mk(channel, req);
  }
  setScale(channel: EffectChannel, handle: number, scale: Vec3): void {
    this.scales.push({ channel, handle, scale: { ...scale } });
  }
  setParticleRotation(handle: number, rot: Vec3): void {
    this.particleRots.push({ handle, rot: { ...rot } });
  }
  isLive(channel: EffectChannel, handle: number): boolean {
    const k = this.key(channel, handle);
    return this.live.has(k) && !this.dead.has(k);
  }
  kill(channel: EffectChannel, handle: number): void {
    this.dead.add(this.key(channel, handle));
  }
  setPosition(channel: EffectChannel, handle: number, pos: Vec3, traceMore: boolean): void {
    this.positions.push({ channel, handle, pos: { ...pos }, traceMore });
  }
  getTargetMeshMatrix(_t: TargetMeshRef): number[] | null {
    return this.targetMeshMatrix;
  }
  setEffectMatrix(channel: EffectChannel, handle: number, m: number[]): void {
    this.matrices.push({ channel, handle, m });
  }
  getTargetMeshEffectPos(_t: TargetMeshRef, _d: EffectSetEffect): Vec3 | null {
    return this.targetMeshPos;
  }
  getTargetMeshRotate(_t: TargetMeshRef): Vec3 | null {
    return this.targetMeshRotate;
  }
}

type ShakeArg = number | boolean;
interface ShakeCall {
  type: string;
  args: ShakeArg[];
}
class FakeCamera implements CameraSink {
  calls: ShakeCall[] = [];
  upCrash(s: number, a: number): void { this.calls.push({ type: 'upCrash', args: [s, a] }); }
  downCrash(s: number, a: number): void { this.calls.push({ type: 'downCrash', args: [s, a] }); }
  upDown(g: number, t: number, tg: number): void { this.calls.push({ type: 'upDown', args: [g, t, tg] }); }
  upDownNoReset(g: number, t: number): void { this.calls.push({ type: 'upDownNoReset', args: [g, t] }); }
  leftCrash(s: number, a: number): void { this.calls.push({ type: 'leftCrash', args: [s, a] }); }
  rightCrash(s: number, a: number): void { this.calls.push({ type: 'rightCrash', args: [s, a] }); }
  leftRight(g: number, t: number, tg: number): void { this.calls.push({ type: 'leftRight', args: [g, t, tg] }); }
  leftRightNoReset(g: number, t: number): void { this.calls.push({ type: 'leftRightNoReset', args: [g, t] }); }
  random(...a: ShakeArg[]): void { this.calls.push({ type: 'random', args: a }); }
}

// ===== fixtures（與 parser 預設一致） =====

function eff(p: Partial<EffectSetEffect> = {}): EffectSetEffect {
  return {
    effectType: 'ET_DAMAGE_EFFECT',
    name: 'fx',
    hyperName: '',
    startTime: 0,
    boneName: '',
    weaponBoneName: '',
    weaponBoneWeaponIndex: 0,
    weaponBoneModelIndex: 0,
    ridingPetBoneName: '',
    positionOffset: [0, 0, 0],
    trace: false,
    traceMore: false,
    traceMatrix: false,
    reverseY: false,
    useLandPosition: false,
    rotate: [0, 0, 0],
    applyUnitRotation: true,
    applyInstanceScale: true,
    scale: [0, 0, 0],
    scaleOnLeft: [0, 0, 0],
    startWhenTraceTargetDead: false,
    passiveEffect: false,
    useSubAttackListSet: false,
    setOverUI: false,
    boneTraceTargetMesh: false,
    traceUserTargetForce: false,
    limitDistance: -1,
    limitDistanceSq: -1,
    extra: {},
    ...p,
  };
}

function sk(p: Partial<EffectSetCameraShake> = {}): EffectSetCameraShake {
  return {
    shakeType: 'DECT_UP',
    startTime: 0,
    limitDistance: 0,
    limitDistanceSq: LIMIT_DISTANCE_SQ,
    oneDirSpeed: 0,
    oneDirAccel: 0,
    twoDirGap: 0,
    twoDirTime: 0,
    twoDirTimeGap: 0.05,
    fixedLookVec: false,
    eyeShakeCount: 0,
    eyeMoveSpeed: [0, 0],
    eyeMoveRange: [0, 0],
    lookAtShakeCount: 0,
    lookAtMoveSpeed: [0, 0],
    lookAtMoveRange: [0, 0],
    extra: {},
    ...p,
  };
}

function tpl(p: Partial<EffectSetTemplet> = {}): EffectSetTemplet {
  return {
    name: 'SET',
    eventTimerType: 'ESTT_CUSTOM',
    affectedByUnitScale: true,
    deleteShakeCount: -1,
    effects: [],
    cameraShakes: [],
    skippedEffects: [],
    skippedCameraShakes: [],
    ...p,
  };
}

function setup(t: EffectSetTemplet, world: Partial<EffectSetWorld> = {}) {
  const sink = (world.sink as FakeSink | undefined) ?? new FakeSink();
  const camera: CameraSink | null | undefined =
    'camera' in world ? world.camera : new FakeCamera();
  const w: EffectSetWorld = {
    inGame: true,
    myUnitPos: v3(0, 0, 0),
    ...world,
    sink,
    camera,
  };
  const player = new EffectSetPlayer([t], w);
  return { player, sink, camera: camera as FakeCamera | null, world: w };
}

// ===== tests =====

describe('effectSetPlayer：play 契約', () => {
  test('templet 缺 / owner 缺 → null；handle 遞增；非 custom pos 凍結', () => {
    const { player } = setup(tpl());
    const owner = new FakeUnit();
    owner.pos = v3(3, 4, 5);
    assert.equal(player.play('NOPE', { owner }), null); // :1810-1811
    assert.equal(
      player.play('SET', { owner: undefined as unknown as UnitView }), null); // :1813
    const a = player.play('SET', { owner });
    const b = player.play('SET', { owner });
    assert.ok(a && b);
    assert.equal(a!.handle, 1);
    assert.equal(b!.handle, 2);
    assert.deepEqual(a!.position, v3(3, 4, 5), ':1904 凍結');
    owner.pos = v3(9, 9, 9);
    assert.deepEqual(a!.position, v3(3, 4, 5), '不跟隨 owner');
  });

  test('custom position → dir → GetZVector（:1900-1901）', () => {
    const { player } = setup(tpl());
    const inst = player.play('SET', {
      owner: new FakeUnit(),
      customPosition: true,
      position: v3(1, 2, 3),
      rotationDegree: v3(10, 20, 30),
      dirVector: v3(3, 0, 4),
    })!;
    assert.deepEqual(inst.position, v3(1, 2, 3));
    assert.deepEqual(inst.rotationDegree, v3(10, 20, 30));
    assert.deepEqual(inst.zVector, getZVector(v3(3, 0, 4)));
    // GetZVector：(x,y,z)→(-z,0,x)；y≠0 才 normalize（:3236-3258）
    assert.deepEqual(getZVector(v3(1, 0, 0)), v3(0, 0, 1));
    assert.deepEqual(getZVector(v3(3, 0, 4)), v3(-4, 0, 3));
    const n = getZVector(v3(3, 1, 4));
    assert.ok(Math.abs(n.x - -0.8) < 1e-9 && Math.abs(n.z - 0.6) < 1e-9);
  });
});

describe('effectSetPlayer：建構排程（CreateEffect 相）', () => {
  test('ESTT_CUSTOM：start=0 立即、start=1 需 elapsed≥1（:179）', () => {
    const t = tpl({ effects: [eff({ startTime: 0 }), eff({ name: 'late', startTime: 1 })] });
    const { player, sink } = setup(t);
    const inst = player.play('SET', { owner: new FakeUnit() })!;
    player.frameMove(0.5);
    assert.equal(sink.creates.length, 1, 'start0 立即（due==0 跳過門）');
    assert.equal(inst.created[0], true);
    assert.equal(inst.created[1], false, 'elapsed 0.5 < 1');
    player.frameMove(0.5);
    assert.equal(sink.creates.length, 2, 'elapsed 1.0 ≥ 1');
    player.frameMove(1);
    assert.equal(sink.creates.length, 2, 'created 只生一次');
  });

  test('ESTT_ANIM：owner animTime 門；!useAnimationTiming → CUSTOM 決議（:131-134）', () => {
    const owner = new FakeUnit();
    owner.animTime = 0.2;
    const t = tpl({ eventTimerType: 'ESTT_ANIM', effects: [eff({ startTime: 0.5 })] });
    const { player, sink } = setup(t);
    player.play('SET', { owner });
    player.frameMove(10); // elapsed 遠大於 due
    assert.equal(sink.creates.length, 0, 'animTime 0.2 < 0.5 → 等');
    owner.animTime = 0.6;
    player.frameMove(10);
    assert.equal(sink.creates.length, 1, 'animTime 達陣');

    // coercion：useAnimationTiming=false → 用 elapsed（:131-134）
    const owner2 = new FakeUnit();
    owner2.animTime = 0; // 永遠不過 anim 門
    const t2 = tpl({ eventTimerType: 'ESTT_ANIM', effects: [eff({ startTime: 0.5 })] });
    const s2 = setup(t2);
    const inst2 = s2.player.play('SET', { owner: owner2, useAnimationTiming: false })!;
    s2.player.frameMove(1);
    assert.equal(s2.sink.creates.length, 1, 'coercion → elapsed 門');
    assert.equal(inst2.useAnimationTiming, false);
  });

  test('START_WHEN_TRACE_TARGET_DEAD：僅旗標效果生，其餘標記不生（:113-193）', () => {
    const owner = new FakeUnit();
    const trace = new FakeUnit();
    const mkSet = () => tpl({
      effects: [
        eff({ name: 'before', startTime: 100 }), // 無旗標、晚發
        eff({ name: 'flagged', startWhenTraceTargetDead: true }),
        eff({ name: 'after', startTime: 0 }), // 無旗標、早發
      ],
    });
    // 目標活著：flagged/after 依一般排程立即、before 等
    const { player, sink } = setup(mkSet());
    const inst = player.play('SET', { owner, traceTarget: trace })!;
    player.frameMove(1);
    assert.deepEqual(sink.creates.map((c) => c.req.name), ['flagged', 'after']);
    assert.equal(inst.created[0], false);

    // 目標死：flagged 立即生（翻轉 bTTD）；before/after 標記後永不生
    const s2 = setup(mkSet());
    const dead = new FakeUnit();
    dead.hp = 0;
    const inst2 = s2.player.play('SET', { owner, traceTarget: dead })!;
    s2.player.frameMove(1);
    // before 先讀（bTTD 仍 false → due=100 未達 → 等）、flagged 翻轉+生、after 標記跳
    assert.deepEqual(s2.sink.creates.map((c) => c.req.name), ['flagged']);
    s2.player.frameMove(200);
    // bTTD 是**每幀本地**（:110）：frame2 迴圈先讀 before → bTTD 仍 false →
    // due 達陣即生（C++ 同序）；after 已在 frame1 標記 → 永不生
    assert.deepEqual(s2.sink.creates.map((c) => c.req.name), ['flagged', 'before']);
    assert.equal(inst2.created[0], true);
    assert.equal(inst2.created[2], true);
  });

  test('LIMIT_DISTANCE：sq>0 + myUnit 過遠 → 標記不生；近/缺省 → 生（:197-215）', () => {
    const far = eff({ startTime: 0, limitDistance: 10, limitDistanceSq: 100 });
    const near = eff({ name: 'near', startTime: 0, limitDistance: 10, limitDistanceSq: 100 });
    const none = eff({ name: 'none', startTime: 0, limitDistanceSq: -1 });
    const t = tpl({ effects: [far, near, none] });
    // instance position = owner pos (0,0,0)；myUnit 在 (1000,0,0) → d²=1e6 > 100
    const { player, sink } = setup(t, { myUnitPos: v3(1000, 0, 0) });
    const inst = player.play('SET', { owner: new FakeUnit() })!;
    player.frameMove(0.1);
    assert.deepEqual(sink.creates.map((c) => c.req.name), ['none'], '過遠擋、sq=-1 不擋');
    assert.equal(inst.created[0], true, '過遠也標記 created');
    assert.equal(inst.created[1], true);

    // myUnit null（GetMyUnit null）→ 門不生效
    const s2 = setup(tpl({ effects: [far] }), { myUnitPos: null });
    s2.player.play('SET', { owner: new FakeUnit() });
    s2.player.frameMove(0.1);
    assert.equal(s2.sink.creates.length, 1, 'myUnit null → 不擋');
  });

  test('hyper 換名 / powerRate 決議（:234-271）/ inGame 門 / channelOf', () => {
    const t = tpl({
      effects: [
        eff({ name: 'plain', hyperName: 'hyper_fx' }),
        eff({ name: 'p', effectType: 'ET_PARTICLE_GAME_MAJOR' }),
        eff({ name: 'ui', effectType: 'ET_PARTICLE_UI_MAJOR' }),
      ],
    });
    const owner = new FakeUnit();
    owner.powerRate = 1.5;
    const { player, sink } = setup(t);
    player.play('SET', { owner, hyper: true });
    player.frameMove(0.1);
    assert.equal(sink.creates[0].req.name, 'hyper_fx', 'hyper 且 HYPER_NAME 非空 → 換名');
    assert.equal(sink.creates[0].req.powerRate, 1.5, 'powerRate=-1 → owner.GetPowerRate ×scale1');
    assert.equal(sink.creates.length, 3, 'inGame=true → damage+game+ui 全生');
    // powerRate 顯式 + powerRateScale
    const s2 = setup(tpl({ effects: [eff()] }));
    const i2 = s2.player.play('SET', { owner, powerRate: 2, hyper: false })!;
    i2.powerRateScale = 0.5;
    s2.player.frameMove(0.1);
    assert.equal(s2.sink.creates[0].req.powerRate, 1, '2 × 0.5（:271）');
    // inGame=false → GAME 頻道全擋（g_pX2Game null）
    const s3 = setup(tpl({ effects: [eff({ effectType: 'ET_MESH_PLAYER_GAME_MAJOR' })] }), { inGame: false });
    s3.player.play('SET', { owner });
    s3.player.frameMove(0.1);
    assert.equal(s3.sink.creates.length, 0);
    // channelOf 10 型
    assert.equal(channelOf('ET_INVALID'), null);
    assert.equal(channelOf('ET_DAMAGE_EFFECT'), 'DAMAGE');
    assert.equal(channelOf('ET_MESH_PLAYER_GAME_MINOR'), 'MESH_GAME_MINOR');
    assert.equal(channelOf('ET_PARTICLE_UI_MINOR'), 'PARTICLE_UI_MINOR');
  });

  test('scale 合成（:2970-2994）：instance scale、DAMAGE 例外、scaleOnLeft、traceMatrix 除法', () => {
    const t = tpl({
      effects: [
        eff({ effectType: 'ET_PARTICLE_GAME_MAJOR', scale: [1, 1, 1] }),
        eff({ name: 'dmg', effectType: 'ET_DAMAGE_EFFECT', scale: [1, 1, 1] }),
        eff({ name: 'left', effectType: 'ET_PARTICLE_GAME_MAJOR', scale: [1, 1, 1], scaleOnLeft: [2, 3, 4] }),
      ],
    });
    const owner = new FakeUnit();
    owner.isRight = false; // scaleOnLeft 生效
    const { player, sink } = setup(t);
    player.play('SET', { owner, scale: v3(2, 2, 2) });
    player.frameMove(0.1);
    assert.deepEqual(sink.scales[0].scale, v3(2, 2, 2), 'particle × instance scale');
    assert.deepEqual(sink.scales[1].scale, v3(1, 1, 1), 'DAMAGE 不乘 instance（:2991）');
    assert.deepEqual(sink.scales[2].scale, v3(4, 6, 8), 'scaleOnLeft × instance');

    // traceMatrix → ÷ owner.scaleByUnit ÷ boneTraceScale（FIX_EFFECT_SCALE）
    const s2 = setup(tpl({
      effects: [eff({ effectType: 'ET_PARTICLE_GAME_MAJOR', scale: [1, 1, 1], traceMatrix: true })],
    }));
    const o2 = new FakeUnit();
    o2.scaleByUnit = v3(2, 4, 8);
    const i2 = s2.player.play('SET', { owner: o2 })!;
    i2.boneTraceTargetMeshScale = v3(1, 2, 1);
    s2.player.frameMove(0.1);
    assert.deepEqual(s2.sink.scales[0].scale, v3(0.5, 0.125, 0.125), '÷(2,4,8)÷(1,2,1)');
  });

  test('position：bone/head 回退/weapon/land/offset/custom（:2759-2947 + :3563+）', () => {
    const owner = new FakeUnit();
    owner.pos = v3(10, 0, 0);
    owner.landPos = v3(10, -5, 0);
    owner.bones = { Bip01: v3(7, 7, 7) };
    const t = tpl({
      effects: [
        eff({ name: 'a', boneName: 'Bip01' }),
        eff({ name: 'b', boneName: 'Missing' }), // owner 分支 → head 回退
        eff({ name: 'c', boneName: '_HEAD_BONE' }),
        eff({ name: 'd', weaponBoneName: 'Wp' }),
        eff({ name: 'e', useLandPosition: true }),
        eff({ name: 'f' }), // pos
        eff({ name: 'g', positionOffset: [5, 2, 3], applyUnitRotation: false }),
      ],
    });
    const { player, sink } = setup(t);
    player.play('SET', { owner });
    player.frameMove(0.1);
    const at = (n: string) => sink.creates.find((c) => c.req.name === n)!.req.pos;
    assert.deepEqual(at('a'), v3(7, 7, 7));
    assert.deepEqual(at('b'), owner.head, 'MODIFY_GET_BONE_POS 回退（:2854-2856）');
    assert.deepEqual(at('c'), owner.head);
    assert.deepEqual(at('d'), owner.weapon);
    assert.deepEqual(at('e'), v3(10, -5, 0), 'land');
    assert.deepEqual(at('f'), v3(10, 0, 0), 'pos');
    // offset：X → dirXZ 正規化 ×±isRight、Y 平移、Z → zVector×z（:3592-3617）
    assert.deepEqual(at('g'), v3(15, 2, 3), 'isRight=true → +dir.x·5；zVector(0,0,1)·3');
    const ownerL = new FakeUnit();
    ownerL.isRight = false;
    const s2 = setup(tpl({ effects: [eff({ positionOffset: [5, 0, 0], applyUnitRotation: false })] }));
    s2.player.play('SET', { owner: ownerL });
    s2.player.frameMove(0.1);
    assert.deepEqual(s2.sink.creates[0].req.pos, v3(-5, 0, 0), 'isRight=false → 反向');

    // custom position（:2780-2787）
    const s3 = setup(tpl({ effects: [eff({ positionOffset: [1, 0, 0], applyUnitRotation: false })] }));
    s3.player.play('SET', { owner: new FakeUnit(), customPosition: true, position: v3(100, 0, 0) });
    s3.player.frameMove(0.1);
    assert.deepEqual(s3.sink.creates[0].req.pos, v3(101, 0, 0));

    // traceTarget bone 無 head 回退（:2812-2816 → (0,0,0)）
    const trace = new FakeUnit(); // bones 空 → null → v3()
    const s4 = setup(tpl({ effects: [eff({ boneName: 'Ghost' })] }));
    s4.player.play('SET', { owner: new FakeUnit(), traceTarget: trace });
    s4.player.frameMove(0.1);
    assert.deepEqual(s4.sink.creates[0].req.pos, v3(0, 0, 0));
  });

  test('rotation：unitRot 加成 / 關閉 / localRotateDegree（:3003-3055）', () => {
    const owner = new FakeUnit();
    owner.rotateDegree = v3(10, 20, 30);
    const t = tpl({
      effects: [
        eff({ rotate: [1, 2, 3] }),
        eff({ name: 'no', rotate: [1, 2, 3], applyUnitRotation: false }),
      ],
    });
    const { player, sink } = setup(t);
    const inst = player.play('SET', { owner })!;
    inst.localRotateDegree = v3(100, 0, 0);
    player.frameMove(0.1);
    assert.deepEqual(sink.creates[0].req.rotation, v3(111, 22, 33), 'rel+unit+local');
    assert.deepEqual(sink.creates[1].req.rotation, v3(101, 2, 3), 'apply=false → rel+local（local 恆加 :3055）');
  });

  test('particle rot≠0 → setParticleRotation（:571-576）；rot=0 不叫', () => {
    const t = tpl({
      effects: [
        eff({ effectType: 'ET_PARTICLE_GAME_MAJOR', rotate: [0, 0, 0], applyUnitRotation: false }),
        eff({ name: 'r', effectType: 'ET_PARTICLE_GAME_MAJOR', rotate: [0, 90, 0], applyUnitRotation: false }),
      ],
    });
    const { player, sink } = setup(t);
    player.play('SET', { owner: new FakeUnit() });
    player.frameMove(0.1);
    assert.equal(sink.particleRots.length, 1);
    assert.deepEqual(sink.particleRots[0].rot, v3(0, 90, 0));
  });
});

describe('effectSetPlayer：刪除與更新（Delete/Update 相）', () => {
  test('lifeTime 到期 → 實例死（:1112-1114）；未到期保留', () => {
    const t = tpl({ effects: [eff({ startTime: 0 })] });
    const { player, sink } = setup(t);
    const inst = player.play('SET', { owner: new FakeUnit(), lifeTime: 0.5 })!;
    player.frameMove(0.4);
    assert.equal(player.liveInstances.length, 1);
    player.frameMove(0.2); // elapsed 0.6 > 0.5
    assert.equal(player.liveInstances.length, 0);
    assert.equal(inst.alive, false);
    assert.equal(sink.creates.length, 1, '生過不回收（effect 歸 sink）');
  });

  test('DELETE_SHAKE_COUNT：traceTarget isRight 翻轉累計 → 達數殺（:1059-1091）', () => {
    const t = tpl({ deleteShakeCount: 2, effects: [eff()] });
    const { player } = setup(t);
    const trace = new FakeUnit();
    const inst = player.play('SET', { owner: new FakeUnit(), traceTarget: trace })!;
    player.frameMove(0.1);
    assert.equal(player.liveInstances.length, 1);
    trace.isRightBefore = trace.isRight; // 不翻轉
    player.frameMove(0.1);
    assert.equal(inst.currDeleteShakeCount, 0);
    // 翻轉 1：right=true, before=false
    trace.isRight = true;
    trace.isRightBefore = false;
    player.frameMove(0.1);
    assert.equal(inst.currDeleteShakeCount, 1);
    // 翻轉 2：right=false, before=true
    trace.isRight = false;
    trace.isRightBefore = true;
    player.frameMove(0.1);
    assert.equal(inst.currDeleteShakeCount, 2, 'check 先於 ++（:1061 在 :1068 前）→ 本幀不殺');
    assert.equal(player.liveInstances.length, 1);
    player.frameMove(0.1); // 下幀 check：2 >= 2 → 殺
    assert.equal(player.liveInstances.length, 0, 'curr(2) >= count(2) → 殺 :1061-1063');
  });

  test('存活聚合：全建+全死→殺；未建效果保留；PASSIVE 不續命（:1128-1243）', () => {
    const t = tpl({ effects: [eff({ startTime: 0 }), eff({ name: 'later', startTime: 5 })] });
    const { player, sink } = setup(t);
    const inst = player.play('SET', { owner: new FakeUnit() })!;
    player.frameMove(1);
    assert.equal(player.liveInstances.length, 1, 'later 未建 → keepAlive');
    player.frameMove(5);
    assert.equal(sink.creates.length, 2);
    for (const c of sink.creates) sink.kill(c.channel, c.handle);
    player.frameMove(0.1);
    assert.equal(player.liveInstances.length, 0);
    assert.equal(inst.alive, false);

    // PASSIVE 不續命（:1232-1236：alive && !passive 才 keepAlive）
    const s2 = setup(tpl({ effects: [eff({ passiveEffect: true })] }));
    const i2 = s2.player.play('SET', { owner: new FakeUnit() })!;
    s2.player.frameMove(0.1);
    assert.equal(s2.player.liveInstances.length, 0, '僅 passive 且全建 → 立死');
    assert.equal(i2.alive, false);
    // 非 passive alive 才續命
    const s3 = setup(tpl({ effects: [eff()] }));
    s3.player.play('SET', { owner: new FakeUnit() });
    s3.player.frameMove(0.1);
    assert.equal(s3.player.liveInstances.length, 1, 'non-passive alive → 續命');
    const c3 = s3.sink.creates[0];
    s3.sink.kill(c3.channel, c3.handle);
    s3.player.frameMove(0.1);
    assert.equal(s3.player.liveInstances.length, 0);
  });

  test('owner 失效 → 殺（:1032-1044）；targetMesh 死 → 殺（:992-1004）', () => {
    const t = tpl({ effects: [eff({ boneTraceTargetMesh: true })] });
    const { player } = setup(t);
    const owner = new FakeUnit();
    const inst = player.play('SET', { owner })!;
    player.frameMove(0.1);
    assert.ok(inst.targetMesh, 'BONE_TRACE_TARGET_MESH 註冊（:830）');
    owner.alive = false;
    player.frameMove(0.1);
    assert.equal(player.liveInstances.length, 0);

    // targetMesh 死
    const s2 = setup(tpl({ effects: [eff({ boneTraceTargetMesh: true })] }));
    const i2 = s2.player.play('SET', { owner: new FakeUnit() })!;
    s2.player.frameMove(0.1);
    assert.ok(i2.targetMesh);
    s2.sink.kill(i2.targetMesh!.channel, i2.targetMesh!.handle);
    s2.player.frameMove(0.1);
    assert.equal(s2.player.liveInstances.length, 0);
  });

  test('Update 相：trace 逐幀 setPosition、非 trace 不叫、traceMore 旗', () => {
    const owner = new FakeUnit();
    owner.bones = { B: v3(0, 0, 0) };
    const t = tpl({
      effects: [
        eff({ effectType: 'ET_PARTICLE_GAME_MAJOR', trace: true, boneName: 'B' }),
        eff({ name: 'stat', effectType: 'ET_PARTICLE_GAME_MAJOR' }),
      ],
    });
    const { player, sink } = setup(t);
    player.play('SET', { owner });
    player.frameMove(0.1);
    owner.bones.B = v3(5, 5, 5);
    player.frameMove(0.1);
    const posCalls = sink.positions.filter((p) => p.channel === 'PARTICLE_GAME_MAJOR');
    assert.equal(posCalls.length, 2, '只有 trace 效果每幀更新');
    assert.deepEqual(posCalls[1].pos, v3(5, 5, 5), '跟骨頭');
    assert.equal(posCalls[0].traceMore, false);

    // traceMore → flag 傳遞
    const s2 = setup(tpl({ effects: [eff({ effectType: 'ET_PARTICLE_GAME_MAJOR', traceMore: true })] }));
    s2.player.play('SET', { owner: new FakeUnit() });
    s2.player.frameMove(0.1);
    assert.equal(s2.sink.positions[0].traceMore, true);

    // targetMesh 死 → delete 相先殺 → update 不跑
    // targetMesh 只由 damage/mesh 註冊（particle 分支無 :828-918）→ t1 用 MESH
    const s3 = setup(tpl({
      effects: [
        eff({ name: 't1', effectType: 'ET_MESH_PLAYER_GAME_MAJOR', trace: true, boneTraceTargetMesh: true }),
        eff({ name: 't2', effectType: 'ET_PARTICLE_GAME_MAJOR', trace: true }),
      ],
    }));
    const i3 = s3.player.play('SET', { owner: new FakeUnit() })!;
    s3.player.frameMove(0.1);
    const before = s3.sink.positions.length;
    s3.sink.kill(i3.targetMesh!.channel, i3.targetMesh!.handle);
    s3.player.frameMove(0.1);
    assert.equal(s3.player.liveInstances.length, 0, 'targetMesh 死 → delete 殺（:992-1004）');
    assert.equal(s3.sink.positions.length, before, '本幀不再 setPosition');
  });

  test('四相序：同幀 delete 殺 → update/shake 不再跑（:65-72）', () => {
    const t = tpl({ effects: [eff()], cameraShakes: [sk({ startTime: 0 })] });
    const { player, sink, camera } = setup(t);
    player.play('SET', { owner: new FakeUnit(), lifeTime: 0.01 });
    player.frameMove(0.1); // 建 → 殺（elapsed 0.1>0.01）→ update/shake 跳
    assert.equal(player.liveInstances.length, 0);
    assert.equal(sink.creates.length, 1, 'create 相已生');
    assert.equal(camera!.calls.length, 0, 'shake 相不再跑');
    assert.equal(sink.positions.length, 0, 'update 相不再跑');
  });
});

describe('effectSetPlayer：camera shake（StartCameraShake 相）', () => {
  test('時間門/done 一次/距離門 640k/IGNORE/inGame 門（:1613-1688）', () => {
    const t = tpl({
      // 無 effect 的 set 会在 Delete 相立即死（:1128-1243）→ 留 pending 效果續命
      effects: [eff({ startTime: 1e9 })],
      cameraShakes: [
        sk({ startTime: 1, shakeType: 'DECT_UP', oneDirSpeed: 7, oneDirAccel: 3 }),
        sk({ startTime: 0, shakeType: 'DECT_DOWN', limitDistance: 10, limitDistanceSq: 100 }),
      ],
    });
    const { player, camera } = setup(t, { myUnitPos: v3(0, 0, 0) });
    const inst = player.play('SET', { owner: new FakeUnit() })!;
    player.frameMove(0.5);
    assert.equal(camera!.calls.length, 1, 'start1 未到；start0 立即');
    assert.equal(camera!.calls[0].type, 'downCrash');
    player.frameMove(1);
    assert.equal(camera!.calls.length, 2, 'start1 到 + down done 不重發');
    assert.deepEqual(camera!.calls[1], { type: 'upCrash', args: [7, 3] });
    assert.deepEqual([...inst.shakeDone], [true, true]);

    // 距離：myUnit 遠 → 擋（d² > sq）
    const s2 = setup(tpl({ effects: [eff({ startTime: 1e9 })], cameraShakes: [sk({ limitDistance: 10, limitDistanceSq: 100 })] }), { myUnitPos: v3(1000, 0, 0) });
    s2.player.play('SET', { owner: new FakeUnit() });
    s2.player.frameMove(0.1);
    assert.equal(s2.camera!.calls.length, 0, '過遠不搖（:1683）');

    // IGNORE → 永遠搖
    const s3 = setup(tpl({
      effects: [eff({ startTime: 1e9 })],
      cameraShakes: [sk({ limitDistance: IGNORE_DISTANCE, limitDistanceSq: IGNORE_DISTANCE })],
    }), { myUnitPos: v3(1000, 0, 0) });
    s3.player.play('SET', { owner: new FakeUnit() });
    s3.player.frameMove(0.1);
    assert.equal(s3.camera!.calls.length, 1, 'IGNORE（:1683 || 分支）');

    // myUnit null → 不搖（FIX_OBSERVER_MODE_CRASH）
    const s4 = setup(tpl({ effects: [eff({ startTime: 1e9 })], cameraShakes: [sk()] }), { myUnitPos: null });
    s4.player.play('SET', { owner: new FakeUnit() });
    s4.player.frameMove(0.1);
    assert.equal(s4.camera!.calls.length, 0);

    // inGame=false（field）→ 整相 return（:1588-1589）
    const s5 = setup(tpl({ cameraShakes: [sk()] }), { inGame: false });
    s5.player.play('SET', { owner: new FakeUnit() });
    s5.player.frameMove(0.1);
    assert.equal(s5.camera!.calls.length, 0);

    // camera 缺 → return
    const s6 = setup(tpl({ cameraShakes: [sk()] }), { camera: null });
    s6.player.play('SET', { owner: new FakeUnit() });
    s6.player.frameMove(0.1);
    assert.equal(s6.camera, null);
  });

  test('9 型派發參數（:1694-1741）；ESTT_ANIM shake 無 coercion（:1627）', () => {
    const t = tpl({
      effects: [eff({ startTime: 1e9 })], // 續命（見上）
      cameraShakes: [
        sk({ shakeType: 'DECT_UP_DOWN', twoDirGap: 1, twoDirTime: 2, twoDirTimeGap: 0.1 }),
        sk({ shakeType: 'DECT_LEFT_RIGHT_NO_RESET', twoDirGap: 3, twoDirTime: 4 }),
        sk({
          shakeType: 'DECT_RANDOM',
          eyeShakeCount: 5, eyeMoveSpeed: [1, 2], eyeMoveRange: [3, 4],
          lookAtShakeCount: 6, lookAtMoveSpeed: [7, 8], lookAtMoveRange: [9, 10],
          fixedLookVec: true,
        }),
      ],
    });
    const { player, camera } = setup(t);
    player.play('SET', { owner: new FakeUnit() });
    player.frameMove(0.1);
    assert.deepEqual(camera!.calls[0], { type: 'upDown', args: [1, 2, 0.1] });
    assert.deepEqual(camera!.calls[1], { type: 'leftRightNoReset', args: [3, 4] });
    assert.deepEqual(camera!.calls[2], {
      type: 'random', args: [5, 1, 2, 3, 4, 6, 7, 8, 9, 10, true],
    });

    // shake 相用 templet type 直取 —— useAnimationTiming=false 仍走 ANIM 門
    const owner = new FakeUnit();
    owner.animTime = 0;
    const s2 = setup(tpl({
      eventTimerType: 'ESTT_ANIM',
      effects: [eff({ startTime: 1e9 })],
      cameraShakes: [sk({ startTime: 1 })],
    }));
    s2.player.play('SET', { owner, useAnimationTiming: false });
    s2.player.frameMove(10); // elapsed 10 ≥ 1 但 animTime 0 < 1
    assert.equal(s2.camera!.calls.length, 0, 'shake 不做 coercion（:1627→:1636 動畫門）');
    owner.animTime = 2;
    s2.player.frameMove(1);
    assert.equal(s2.camera!.calls.length, 1);
  });
});

describe('effectSetPlayer：真檔整合（2,923 set → 17,370 spawn）', () => {
  test('全 templet 播放一幀 → 逐頻道數與普查相符；全死 → 實例清空', () => {
    if (!existsSync(REAL_FILE)) return;
    const parsed = parseEffectSetScript(readFileSync(REAL_FILE, 'utf8'));
    const sink = new FakeSink();
    const camera = new FakeCamera();
    const world: EffectSetWorld = { sink, camera, inGame: true, myUnitPos: v3(0, 0, 0) };
    const player = new EffectSetPlayer(parsed.templets, world);
    const owner = new FakeUnit();
    owner.animTime = 1e9; // ESTT_ANIM 全過
    owner.pos = v3(0, 0, 0);
    for (const t of parsed.templets) {
      assert.ok(player.play(t.name, { owner }), t.name);
    }
    assert.equal(player.liveInstances.length, 2923);
    player.frameMove(1e6); // elapsed 遠大於任何 START_TIME

    const by = (ch: EffectChannel) => sink.creates.filter((c) => c.channel === ch).length;
    const damage = by('DAMAGE');
    const mesh = by('MESH_UI_MAJOR') + by('MESH_UI_MINOR') + by('MESH_GAME_MAJOR') + by('MESH_GAME_MINOR');
    const particle = by('PARTICLE_UI_MAJOR') + by('PARTICLE_UI_MINOR')
      + by('PARTICLE_GAME_MAJOR') + by('PARTICLE_GAME_MINOR');
    assert.equal(sink.creates.length, 17370, '全部 effect 各生一次');
    assert.equal(damage, 2163, 'ET_DAMAGE_EFFECT 普查');
    assert.equal(mesh, 2634 + 89, 'ET_MESH_PLAYER_* 普查');
    assert.equal(particle, 12316 + 168, 'ET_PARTICLE_* 普查');
    assert.ok(camera.calls.length > 0, 'shake 相有觸發（myUnit 同位）');

    // 全 effect 死 → 下幀實例清空（:1128-1243）
    for (const c of sink.creates) sink.kill(c.channel, c.handle);
    player.frameMove(0.1);
    assert.equal(player.liveInstances.length, 0, '無 pending + 無 alive → 全殺');
  });
});
