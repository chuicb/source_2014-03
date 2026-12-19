// ===========================================================================
// 播放層（docs/rendering/02 §1/§3/§4 + §8 WebGPU 對應）驗證
//   - ANINAME → ChangeAnim(transition=true)+Play（cpp:2931-2942、h:288 預設
//     XAP_LOOP、set 未知不切仍 Play）
//   - 雙軌 TransT 規則（:1269-1274 無 XET → newMax/10、:1278 下限 0.03、
//     h:41 成員初值 0.1）
//   - §4 結束語意：LOOP→自我交叉淡入回捲 / ONE→XAS_STOP（:791 NORENDER :849）
//     / ONE_WAIT→XAS_WAIT（:795 凍結）、IsAnimationEnd 同幀緣（m_bAnimEnd）
//   - xFrameLocalBlend：§8 「2 組 bone matrices + 交叉淡入 w=t/TransT」
// ===========================================================================

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import {
  makeXMeshTemplet, type XMeshEvent, type XMeshTemplet,
} from '../src/render/xmeshPlayer.js';
import { XMeshInstance } from '../src/render/xmeshInstance.js';
import { xFrameLocalBlend, xFrameLocalMatrix } from '../src/render/xfile.js';
import type { XAnimation, XFrameNode } from '../src/render/xfile.js';

function ev(name: string, over: Partial<XMeshEvent> = {}): XMeshEvent {
  return {
    area: 'global',
    name,
    time: { min: 0, max: 0 },
    fade: false,
    final: false,
    value: { kind: 'number', range: { min: 0, max: 0 } },
    playType: undefined,
    ...over,
  };
}

function templetOf(over: Partial<XMeshTemplet>): XMeshTemplet {
  return { ...makeXMeshTemplet('TEST'), ...over };
}

/** X_SKIN + ANINAME（playType）+ LT_PLAY_COUNT=99（不死干擾）的實例 */
function skinInst(playType: 'XAP_LOOP' | 'XAP_ONE' | 'XAP_ONE_WAIT'): XMeshInstance {
  const t = templetOf({
    meshType: 'X_SKIN_MESH',
    lifeType: 'LT_PLAY_COUNT',
    playCount: { min: 99, max: 99 },
    globalEvents: [ev('ANINAME', {
      value: { kind: 'string', value: 'Walk' },
      playType,
    })],
  });
  return new XMeshInstance(t, { rng: () => 0.5 });
}

/** 時長表：Walk=2s、Run=1s（asset.setDurations 對位） */
const DURS = new Map([
  ['Walk', 2],
  ['Run', 1],
]);

/**
 * 兩段 ANINAME 實例：global t0 → Walk；anim 時鐘 {0.5,0.5} → Run
 * （anim 區事件走 aniTime 事件鐘——LT_PLAY_COUNT 讀回 poseTime ✓）
 */
function twoSwitchInst(durs: Map<string, number>, switchAt = 0.5): XMeshInstance {
  const t = templetOf({
    meshType: 'X_SKIN_MESH',
    lifeType: 'LT_PLAY_COUNT',
    playCount: { min: 99, max: 99 },
    globalEvents: [ev('ANINAME', {
      value: { kind: 'string', value: 'Walk' },
      playType: 'XAP_LOOP',
    })],
    animEvents: [ev('ANINAME', {
      area: 'anim',
      time: { min: switchAt, max: switchAt },
      value: { kind: 'string', value: 'Run' },
      playType: 'XAP_LOOP',
    })],
  });
  const inst = new XMeshInstance(t, { rng: () => 0.5 });
  inst.animSetDurations = durs;
  return inst;
}

describe('播放層：初態與 ANINAME（ChangeAnim+Play）', () => {
  test('初態 XAS_STOP（ctor h:36；未 Play 不渲染 :849）', () => {
    const inst = skinInst('XAP_LOOP');
    assert.equal(inst.aniAnimState, 'XAS_STOP');
    assert.equal(inst.poseTime, 0);
  });

  test('ANINAME → PLAYING + 雙軌簿記（prev 定格、TransT=max(dur/10,0.03)）', () => {
    const inst = twoSwitchInst(DURS);
    inst.update(0); // initial ANINAME Walk（global {0,0}）
    assert.equal(inst.aniAnimState, 'XAS_PLAYING');
    assert.equal(inst.aniName, 'Walk');
    assert.equal(inst.poseTime, 0);
    assert.equal(inst.aniPrevName, null, '首切（無 prev）→ 硬切');
    assert.equal(inst.aniTransDur, 0.2, '首切也重算：max(2/10, 0.03)（:1269）');
    // anim 事件 {0.5} 跨界 → ANINAME Run（dt=0.5 一幀到位）
    inst.update(0.5);
    assert.equal(inst.aniName, 'Run', 'anim 區 ANINAME 已切');
    assert.equal(inst.aniPrevName, 'Walk');
    assert.equal(inst.aniPrevTime, 0.5, '舊軌定格於切換時刻（KeyTrackSpeed→0 近似）');
    assert.equal(inst.aniTransDur, 0.1, 'max(1/10, 0.03)（Run=1s、無 XET :1269）');
    assert.equal(inst.aniTransElapsed, 0);
    assert.equal(inst.poseTime, 0, 'SetTrackPosition(0) :1230');
    // 混合推進（w=t/TransT）
    inst.update(0.05);
    assert.ok(inst.aniTransElapsed > 0 && inst.aniTransElapsed < inst.aniTransDur);
  });

  test('TransT 下限 0.03（:1278 FIX_SKIN_ANIM_ONE_WAIT_BUG）', () => {
    const inst = twoSwitchInst(new Map([['Walk', 0.1], ['Run', 0.1]]), 0.05);
    inst.update(0); // Walk（0.1s set）→ transDur=0.03
    assert.equal(inst.aniTransDur, 0.03, '0.1/10=0.01 < 0.03 → 鉗 0.03');
    inst.update(0.05); // anim {0.05} 跨界 → Run（界 0.07 前切換）
    assert.equal(inst.aniName, 'Run');
    assert.equal(inst.aniTransDur, 0.03, 'Run 0.1s 同樣鉗 0.03');
  });

  test('set 未知 → 不切（GetAnimSet false :1144），但仍 Play（:2942）', () => {
    const t2 = templetOf({
      meshType: 'X_SKIN_MESH',
      lifeType: 'LT_PLAY_COUNT',
      playCount: { min: 99, max: 99 },
      globalEvents: [ev('ANINAME', {
        value: { kind: 'string', value: 'NoSuchSet' },
        playType: 'XAP_ONE',
      })],
    });
    const i2 = new XMeshInstance(t2, { rng: () => 0.5 });
    i2.animSetDurations = DURS;
    i2.update(0); // NoSuchSet 未知 → aniName 保持 undefined、playType 套用
    assert.equal(i2.aniName, undefined, '未知 set 不切');
    assert.equal(i2.aniPlayType, 'XAP_ONE', 'Play 仍套用（:2942）');
    assert.equal(i2.aniAnimState, 'XAS_PLAYING');
  });
});

describe('播放層：§4 結束語意（LOOP/ONE/ONE_WAIT）', () => {
  test('XAP_ONE → 同幀 IsAnimationEnd 緣 → STOP + playCount', () => {
    const inst = skinInst('XAP_ONE');
    inst.animSetDurations = DURS; // Walk=2s、TransT=0.2 → 界 1.8
    inst.update(0); // ANINAME → PLAYING（transDur=0.2）
    assert.equal(inst.aniTransDur, 0.2);
    inst.update(0.5); // 0.5
    inst.update(0.5); // 1.0
    inst.update(0.5); // 1.5 ≤ 1.8
    assert.equal(inst.aniAnimState, 'XAS_PLAYING');
    assert.equal(inst.state, 'IS_PLAY');
    inst.update(0.5); // 2.0 > 1.8 → 同幀緣
    assert.equal(inst.aniAnimState, 'XAS_STOP', 'cpp:791');
    assert.equal(inst.nowPlayCount, 1, 'IsAnimationEnd 緣（:2111）');
    assert.equal(inst.poseTime, 1.8, '凍結於 endAt');
    inst.update(0.5); // STOP 不再推進
    assert.equal(inst.poseTime, 1.8, 'XAS_STOP 姿勢不動');
    assert.equal(inst.nowPlayCount, 1, 'STOP 無新緣');
  });

  test('XAP_ONE_WAIT → WAIT 凍結（每幀 refresh 0）', () => {
    const inst = skinInst('XAP_ONE_WAIT');
    inst.animSetDurations = DURS;
    inst.update(0);
    inst.update(0.5);
    inst.update(0.5);
    inst.update(0.5); // 1.5 ≤ 1.8
    assert.equal(inst.aniAnimState, 'XAS_PLAYING');
    inst.update(0.5); // 2.0 > 1.8
    assert.equal(inst.aniAnimState, 'XAS_WAIT', 'cpp:795');
    const frozen = inst.poseTime;
    inst.update(1);
    assert.equal(inst.poseTime, frozen, 'WAIT 時間凍結');
    assert.equal(inst.state, 'IS_PLAY', 'WAIT 不死（生命另計）');
  });

  test('XAP_LOOP → 自我交叉淡入回捲（:773-779 ChangeAnim 同 set）', () => {
    const inst = skinInst('XAP_LOOP');
    inst.animSetDurations = DURS; // Walk=2、TransT=0.2 → 界 1.8
    inst.update(0);
    inst.update(0.5);
    inst.update(0.5);
    inst.update(0.5); // 1.5 ≤ 1.8
    assert.equal(inst.aniAnimState, 'XAS_PLAYING');
    inst.update(0.5); // 2.0 > 1.8 → 回捲
    assert.equal(inst.poseTime, 0, '回捲歸零');
    assert.equal(inst.aniPrevName, 'Walk', '自我交叉淡入（prev=同 set）');
    assert.equal(inst.aniPrevTime, 2, '舊相位定格');
    assert.equal(inst.aniTransElapsed, 0, '混合重啟');
    assert.equal(inst.aniTransDur, 0.2, '自我 ChangeAnim 同樣 max(2/10,0.03)');
    assert.equal(inst.nowPlayCount, 1, '每回捲一緣');
    assert.equal(inst.state, 'IS_PLAY');
    // 混合推進
    inst.update(0.05);
    assert.ok(inst.aniTransElapsed > 0 && inst.aniTransElapsed < inst.aniTransDur);
  });
});

describe('播放層：xFrameLocalBlend（§8 交叉淡入）', () => {
  const node: XFrameNode = { name: 'B', matrix: null, mesh: null, children: [] };
  const animA: XAnimation = {
    frame: 'B',
    pos: { times: [0, 4800], values: [0, 0, 0, 10, 0, 0], nVals: 3 },
  };
  const animB: XAnimation = {
    frame: 'B',
    pos: { times: [0, 4800], values: [20, 0, 0, 20, 0, 0], nVals: 3 },
  };

  test('w=0 → 舊軌、w=1 → 新軌、w=0.5 → 中點（pos 線性）', () => {
    const a = xFrameLocalBlend(node, animA, 0, animB, 0, 0);
    assert.equal(a[12], 0, 'w=0 取 prev');
    const b = xFrameLocalBlend(node, animA, 4800, animB, 4800, 1);
    assert.equal(b[12], 20, 'w=1 取 now');
    const m = xFrameLocalBlend(node, animA, 0, animB, 0, 0.5);
    assert.equal(m[12], 10, 'w=0.5 中點（x@0 = 0/20 平均）');
    // tick=4800 端：A→10、B→20 → 中點 15
    const m2 = xFrameLocalBlend(node, animA, 4800, animB, 4800, 0.5);
    assert.equal(m2[12], 15);
  });

  test('blend 與單軌同參一致（w=1 ≡ xFrameLocalMatrix(now)）', () => {
    const direct = xFrameLocalMatrix(node, animB, 4800);
    const blended = xFrameLocalBlend(node, animA, 0, animB, 4800, 1);
    for (let i = 0; i < 16; i++) assert.equal(blended[i], direct[i], `m[${i}]`);
  });
});
