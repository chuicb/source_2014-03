// ===========================================================================
// xmeshInstance.test.ts — CXMeshInstance 播放生命週期/事件觸發排程移植驗證
// （對應 xmeshInstance.ts 檔頭引證：KTDXLIB/KTDGXMeshPlayer.cpp OnFrameMove/
//   PlayProcess/RunEvent；build 旗標 KTDX.h:330/:375、Always.h:2645/:2660/:3329）
//
// 契約（本階段）：
//   - update(dt)：delay 守門 → before 記錄（:1607-1608）→ IS_PLAY 生命解析
//     （LT_TIME :2130-2146 先判後加；LT_PLAY_COUNT :2074 X_MESH 內部回捲計次/
//     X_SKIN 外部時鐘；LT_MANUAL final=999999）→ RunEvent 觸發排程
//     （anim :2493-2495 before==0 vs global :2532 now==0 **不對稱照抄**；
//     fade :2477-2478/:2514-2515）→ 積分（:1677→:1683 ½gdt² 積分器）
//     → 着地（:1737/:1757 elastic 反彈）
//   - 狀態：IS_PLAY→PlayEnd(:2384 恆 IS_DIE)；crash → IS_DYING_BY_CRASH
//     （RAVEN Always.h:3329 活路徑）；IS_DIE 冻结生命與事件（狀態閘 :2445）
//   - 動畫時鐘：opts.clock 外部（真蒙皮）/內建名目（aniMax 可調）
//   - 本階段 fired僅「觸發」；20 個 CXMeshEvent_* 套用（第三階段）
// ===========================================================================

import { readFileSync, existsSync } from 'node:fs';
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import {
  parseXMeshScript,
  makeXMeshTemplet,
  type XMeshEvent,
  type XMeshTemplet,
} from '../src/render/xmeshPlayer.js';
import { XMeshInstance } from '../src/render/xmeshInstance.js';

// cwd = port/（npm test 慣例；與 xmeshPlayer.test.ts 同法）
const DATA_FILE = '../X2WorldTool/XMeshPlayer_Test.txt';
const GAME_MAJOR = 'public/data/xmesh/GameMajorXMeshPlayer.txt';

const cppLines = readFileSync('../KTDXLIB/KTDGXMeshPlayer.cpp', 'utf8')
  .split(/\r?\n/);
const hLines = readFileSync('../KTDXLIB/KTDGXMeshPlayer.h', 'utf8').split(/\r?\n/);
const ktdxhLines = readFileSync('../KTDXLIB/KTDX.h', 'utf8').split(/\r?\n/);
const alwaysLines = readFileSync('../KTDXLIB/Always.h', 'utf8').split(/\r?\n/);

function gEvent(
  name: string, min: number, max: number, fade = false,
): XMeshEvent {
  return {
    area: 'global', name, time: { min, max }, fade, final: false,
    value: { kind: 'number', range: { min: 0, max: 0 } }, playType: undefined,
  };
}

function aEvent(
  name: string, min: number, max: number, fade = false,
): XMeshEvent {
  return { ...gEvent(name, min, max, fade), area: 'anim' };
}

function templetOf(over: Partial<XMeshTemplet>): XMeshTemplet {
  return { ...makeXMeshTemplet('TEST'), ...over };
}

describe('xmeshInstance：C++ 引證行號（grep 實測）', () => {
  test('build 旗標：SIMULATION/BUG_FIX/FIX_GRAVITY/EVENT_SCENE/RAVEN 皆定義', () => {
    assert.match(
      ktdxhLines[329],
      /#define\s+X2OPTIMIZE_PARTICLE_AND_ETC_SIMULATION\s*$/,
      'KTDX.h:330 SIMULATION',
    );
    assert.match(
      ktdxhLines[374],
      /#define\s+X2OPTIMIZE_PARTICLE_AND_ETC_SIMULATION_VELOCITY_ACCUM_BUG_FIX/,
      'KTDX.h:375 BUG_FIX',
    );
    assert.match(alwaysLines[2644], /#define FIX_XMESH_PLAYER_GRAVITY_ERROR_TEST/,
      'Always.h:2645');
    assert.match(alwaysLines[2659], /#define EVENT_SCENE/, 'Always.h:2660');
    assert.match(alwaysLines[3328], /#define RAVEN_WEAPON_TAKER/, 'Always.h:3329');
  });

  test('KTDGXMeshPlayer：OnFrameMove/PlayProcess/RunEvent/狀態列', () => {
    const cite = (line: number, re: RegExp, src = cppLines) => {
      const l = src[line - 1];
      assert.ok(l !== undefined && re.test(l), `line ${line}: ${l ?? '<none>'}`);
    };
    cite(1573, /CXMeshInstance::OnFrameMove/);
    cite(1578, /if\( m_fDelayTime > 0\.0f \)/);
    cite(1607, /m_fAniTimeBefore\s*=\s*m_fAniTime/);
    cite(1616, /switch\( m_State \)/);
    cite(1633, /RunEvent\(\);/);
    cite(1677, /0\.5f \* fElapsedTime \* fElapsedTime.*m_Gravity/);
    cite(1683, /m_vPos\s*\+=\s*m_vVelocityToAccumPos/);
    cite(1737, /bUseLand == true &&/);
    cite(1757, /elasticCoeff\.GetRandomNumInRange/);
    cite(1284, /m_MaxPlayCount\s*=\s*m_TempletData\.playCount/);
    cite(1297, /m_Gravity\s*=\s*m_TempletData\.gravity/);
    cite(1299, /m_fLandPosition\s*=\s*m_TempletData\.landPosition/);
    cite(2057, /CXMeshInstance::PlayProcess/);
    cite(2068, /m_fGlobalTime\s*\+=\s*m_fElapsedTime/);
    cite(2074, /case LT_PLAY_COUNT/);
    cite(2130, /case LT_TIME/);
    cite(2132, /m_NowLifeTime >= m_MaxLifeTime/);
    cite(2152, /case LT_MANUAL/);
    cite(2384, /CXMeshInstance::PlayEnd/);
    cite(2390, /m_State = IS_DIE/);
    cite(2443, /CXMeshInstance::RunEvent/);
    cite(2459, /animTimeEventList/);
    cite(2477, /m_fAniTime >= pEvent->GetActualTime/);
    cite(2493, /m_fAniTimeBefore < pEvent->GetActualTime/);
    cite(2514, /m_fGlobalTime >= pEvent->GetActualTime/);
    cite(2530, /m_fGlobalTimeBefore < pEvent->GetActualTime/);
    cite(2532, /m_Min == 0\.0f && m_fGlobalTime == 0\.0f/);
    // header
    cite(1079, /enum INSTANCE_STATE/, hLines);
    cite(1291, /UpdateVelocityAccumPosAndEventTimer/, hLines);
  });
});

describe('xmeshInstance：狀態與生命解析', () => {
  const arrowSrc = readFileSync(DATA_FILE, 'utf8');
  const arrow = parseXMeshScript(arrowSrc).templets[0];

  test('Arrow_TEST（LT_TIME 0.4）：第5次 update(0.1) 死亡，finalTime=0.4', () => {
    const inst = new XMeshInstance(arrow, { rng: () => 0.5 });
    assert.equal(inst.state, 'IS_PLAY');
    for (let i = 0; i < 4; i++) {
      const r = inst.update(0.1);
      assert.equal(r.state, 'IS_PLAY', `frame ${i}`);
      assert.equal(inst.finalTime, 0.4);
      assert.ok(Math.abs(inst.nowLifeTime - 0.1 * (i + 1)) < 1e-6);
    }
    const r5 = inst.update(0.1); // 0.4 ≥ 0.4 → PlayEnd（:2132 先判）
    assert.equal(r5.state, 'IS_DIE');
    assert.equal(inst.nowLifeTime, 0.4, '死亡幀不再累加');
  });

  test('IS_DIE：事件與時間軸凍結（狀態閘），積分仍走（faithful）', () => {
    const inst = new XMeshInstance(arrow, { rng: () => 0.5 });
    for (let i = 0; i < 5; i++) inst.update(0.1);
    assert.equal(inst.state, 'IS_DIE');
    const g = inst.globalTime;
    const r = inst.update(0.1);
    assert.equal(r.fired.length, 0, 'IS_DIE 不觸發事件');
    assert.equal(inst.globalTime, g, 'IS_DIE 不推進生命時鐘');
  });

  test('delay 守門：扣秒期間不推進/不觸發（cpp:1578）', () => {
    const inst = new XMeshInstance(arrow, { rng: () => 0.5, delay: 0.5 });
    const r = inst.update(0.1);
    assert.equal(r.fired.length, 0);
    assert.equal(inst.globalTime, 0);
    assert.ok(Math.abs(inst.delayTime - 0.4) < 1e-6);
    inst.update(0.4); // 剩 0.0（0.4−0.4=0 → 下幀才放行）
    const r3 = inst.update(0.1); // delay 0 → 放行推進
    assert.equal(inst.globalTime, 0.1);
    // Arrow 之 initial 為 global（now==0 條款），此幀 now=0.1 → 不觸發
    assert.equal(r3.fired.length, 0);
  });

  test('LT_PLAY_COUNT（X_MESH 內部時鐘 aniMax=0.5、playCount=2）：回捲計次', () => {
    const t = templetOf({
      meshType: 'X_MESH', lifeType: 'LT_PLAY_COUNT', playCount: { min: 2, max: 2 },
    });
    const inst = new XMeshInstance(t, { rng: () => 0.5, aniMax: 0.5 });
    for (let i = 0; i < 6; i++) inst.update(0.1); // 0.6 > 0.5 → 回捲計1
    assert.equal(inst.nowPlayCount, 1);
    assert.equal(inst.state, 'IS_PLAY');
    assert.equal(inst.aniTime, 0, '過界回捲歸零（:2106 m_fAniTime=0）');
    assert.ok(Math.abs(inst.finalTime - 1.0) < 1e-6, 'aniMax/speed×count');
    for (let i = 0; i < 6; i++) inst.update(0.1); // 第二次回捲 → 死亡
    assert.equal(inst.nowPlayCount, 2);
    assert.equal(inst.state, 'IS_DIE');
  });

  test('LT_MANUAL：永不自動死（final=999999），playEnd() 外部結束', () => {
    const t = templetOf({ lifeType: 'LT_MANUAL' });
    const inst = new XMeshInstance(t, { rng: () => 0.5 });
    for (let i = 0; i < 50; i++) inst.update(0.1);
    assert.equal(inst.state, 'IS_PLAY');
    assert.equal(inst.finalTime, 999999);
    inst.playEnd();
    assert.equal(inst.state, 'IS_DIE');
  });

  test('crash（bCrashLand 且過 notCheckLand 時刻觸地）→ IS_DYING_BY_CRASH', () => {
    const t = templetOf({
      lifeType: 'LT_TIME', lifeTime: { min: 99, max: 99 },
      bCrashLand: true, bUseLand: true, fNotCheckLandTime: 0,
      gravity: [
        { min: 0, max: 0 }, { min: -1000, max: -1000 }, { min: 0, max: 0 },
      ],
    });
    const inst = new XMeshInstance(t, { rng: () => 0.5, pos: [0, 1, 0] });
    let n = 0;
    while (inst.state === 'IS_PLAY' && n < 60) {
      inst.update(0.01);
      n++;
    }
    assert.equal(inst.state, 'IS_DYING_BY_CRASH', 'RAVEN 活路徑（Always.h:3329）');
    assert.equal(inst.nowLifeTime, 99, 'crash 時 nowLife=max（:2140）');
  });
});

describe('xmeshInstance：事件觸發排程（anim/global 不對稱照抄）', () => {
  test('anim initial 以 before==0 觸發；global initial 以 now==0 觸發', () => {
    const t = templetOf({
      lifeType: 'LT_TIME', lifeTime: { min: 99, max: 99 },
      globalEvents: [gEvent('COLOR', 0, 0)],
      animEvents: [aEvent('ANINAME', 0, 0)],
    });
    const inst = new XMeshInstance(t, { rng: () => 0.5 });
    const r1 = inst.update(0.1); // before=0、now=0.1：anim ✓（:2495 before==0）、global ✗（:2532 now==0）
    assert.deepEqual(r1.fired.map((f) => f.area), ['anim']);
    const inst2 = new XMeshInstance(t, { rng: () => 0.5 });
    const r0 = inst2.update(0); // now 仍 0 → global 也觸發
    assert.deepEqual(r0.fired.map((f) => f.area).sort(), ['anim', 'global']);
  });

  test('非 fade 跨界（at 0.5）恰觸發一次', () => {
    const t = templetOf({
      lifeType: 'LT_TIME', lifeTime: { min: 99, max: 99 },
      globalEvents: [gEvent('VELOCITY', 0.5, 0.5)],
    });
    const inst = new XMeshInstance(t, { rng: () => 0.5 });
    let hits = 0;
    for (let i = 0; i < 10; i++) {
      const r = inst.update(0.1);
      for (const f of r.fired) if (f.name === 'VELOCITY') hits++;
    }
    assert.equal(hits, 1);
  });

  test('fade 窗 [0.2,0.5)：now≥min && before<max（:2514-2515）', () => {
    const t = templetOf({
      lifeType: 'LT_TIME', lifeTime: { min: 99, max: 99 },
      globalEvents: [gEvent('COLOR', 0.2, 0.5, true)],
    });
    const inst = new XMeshInstance(t, { rng: () => 0.5 });
    const times: string[] = [];
    for (let i = 0; i < 10; i++) {
      for (const f of inst.update(0.1).fired) {
        if (f.name === 'COLOR') times.push(`${f.tOld.toFixed(1)}→${f.tNew.toFixed(1)}`);
      }
    }
    // dt=0.1：f2(0.1→0.2) 起至 f5(0.4→0.5) 止 → 4 次（before<0.5 之故）
    assert.deepEqual(times, ['0.1→0.2', '0.2→0.3', '0.3→0.4', '0.4→0.5']);
  });

  test('IS_DIE 前後觸發門（狀態閘 :2445）：死亡幀後不再有 fired', () => {
    const t = templetOf({
      lifeType: 'LT_TIME', lifeTime: { min: 0.3, max: 0.3 },
      globalEvents: [gEvent('COLOR', 0, 0)],
      animEvents: [aEvent('ANINAME', 0, 0)],
    });
    const inst = new XMeshInstance(t, { rng: () => 0.5 });
    inst.update(0); // initial 觸發（global now==0）
    inst.update(0.1); // 0 → 0.1
    inst.update(0.1); // 0.1 → 0.2
    inst.update(0.1); // 0.2 → 0.3（先加後判之第4幀，仍 PLAY）
    const r4 = inst.update(0.1); // 0.3 ≥ 0.3 → 死亡（:2132 先判）
    assert.equal(r4.state, 'IS_DIE');
    const r5 = inst.update(0.1);
    assert.equal(r5.fired.length, 0);
  });
});

describe('xmeshInstance：積分與着地（:1677→:1683、:1737/:1757）', () => {
  test('½gdt² 積分器：自由落體 y ≈ ½gt² 族；着地永不穿地且 elastic 反彈', () => {
    const t = templetOf({
      lifeType: 'LT_TIME', lifeTime: { min: 99, max: 99 },
      bUseLand: true, fNotCheckLandTime: 0,
      gravity: [
        { min: 0, max: 0 }, { min: -1000, max: -1000 }, { min: 0, max: 0 },
      ],
      elasticCoeff: { min: 0.5, max: 0.5 },
    });
    const inst = new XMeshInstance(t, { rng: () => 0.5, pos: [0, 10, 0] });
    let bounced = false;
    let minV = 0;
    for (let i = 0; i < 300; i++) {
      inst.update(0.01);
      assert.ok(inst.pos[1] >= 0, `穿地 at frame ${i}: ${inst.pos[1]}`);
      if (inst.velocity[1] > 0 && inst.pos[1] === 0) bounced = true;
      minV = Math.min(minV, inst.velocity[1]);
    }
    assert.ok(minV <= -50, '觸地前 |vy| 已 >50（走反彈而非停住）');
    assert.ok(bounced, 'elasticCoeff 反彈（vy×=−ec，:1757）');
  });

  test('|vy| ≤ 50 著地即停（:1749-1752）', () => {
    const t = templetOf({
      lifeType: 'LT_TIME', lifeTime: { min: 99, max: 99 },
      bUseLand: true, fNotCheckLandTime: 0,
      gravity: [
        { min: 0, max: 0 }, { min: -1000, max: -1000 }, { min: 0, max: 0 },
      ],
      elasticCoeff: { min: 0.5, max: 0.5 },
    });
    const inst = new XMeshInstance(t, { rng: () => 0.5, pos: [0, 0.001, 0] });
    // 落地後 vy 幾乎 0（0.001 高度）→ 停住
    for (let i = 0; i < 20; i++) inst.update(0.001);
    assert.equal(inst.pos[1], 0);
    assert.equal(inst.velocity[1], 0, '|vy|≤50 → 0');
  });
});

describe('xmeshInstance：真檔整合', () => {
  test('Arrow_TEST global initial ×3 以 now==0 觸發（:2532 字面）', () => {
    const arrow = parseXMeshScript(readFileSync(DATA_FILE, 'utf8')).templets[0];
    const inst = new XMeshInstance(arrow, { rng: () => 0.5 });
    const r = inst.update(0);
    assert.deepEqual(
      r.fired.map((f) => f.name).sort(),
      ['ANINAME', 'SIZE', 'VELOCITY'],
    );
  });

  test(
    'AishaLightningBolt：X_SKIN+playCount1 → 名目時鐘回捲後死亡；initial ANINAME/ANISPEED 觸發',
    () => {
      if (!existsSync(GAME_MAJOR)) return; // skip-if-missing（真檔可能未提取）
      const src = readFileSync(GAME_MAJOR, 'utf8');
      const all = parseXMeshScript(src).templets;
      const aisha = all.find((t) => t.name === 'AishaLightningBolt');
      assert.ok(aisha, 'templet AishaLightningBolt');
      assert.equal(aisha.meshType, 'X_SKIN_MESH');
      assert.equal(aisha.lifeType, 'LT_PLAY_COUNT');
      const inst = new XMeshInstance(aisha, { rng: () => 0.5 });
      const r0 = inst.update(0);
      const names = r0.fired.map((f) => f.name);
      assert.ok(names.includes('ANINAME'), 'Global Initial AniName 觸發');
      assert.ok(names.includes('ANISPEED'), 'Global Initial AniSpeed 觸發');
      // ⑦：initial ANISPEED=0.6 已套用 → 播放層 poseTime 以 0.6×dt 推進
      // （docs02 §4；asset 未餵 → transDur fallback 0.1 = h:41 成員初值、
      //  結束界 dur−trans = 0.9；0.06/幀 → ~15-16 幀過界同幀 IsAnimationEnd
      //  → count1===max → 死——cpp m_bAnimEnd 同幀緣，無舊名目時鐘延一幀）
      assert.equal(inst.aniPlaySpeed, 0.6, 'ANISPEED 套用（cpp:2999）');
      for (let i = 0; i < 14; i++) inst.update(0.1); // t≈0.84 < 0.9
      assert.equal(inst.state, 'IS_PLAY', 't≈0.84 未過界');
      inst.update(0.1); // t≈0.90（浮點可能過界）；未過則再一幀 0.96
      if (inst.state === 'IS_PLAY') inst.update(0.1);
      assert.equal(inst.state, 'IS_DIE', '界 0.9 同幀緣死');
      assert.equal(inst.aniAnimState, 'XAS_STOP', 'XAP_ONE → STOP（cpp:791）');
    },
  );

  test('GameMajor 全部 3,339 TEMPLET 建構+單幀無 throw（壓力）', () => {
    if (!existsSync(GAME_MAJOR)) return;
    const all = parseXMeshScript(readFileSync(GAME_MAJOR, 'utf8')).templets;
    assert.equal(all.length, 3339);
    for (const t of all) {
      const inst = new XMeshInstance(t, { rng: () => 0.5 });
      inst.update(0.016);
      inst.update(0.016);
    }
  });
});
