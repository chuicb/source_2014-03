// ===========================================================================
// xmeshEventApply.test.ts — ⑦ 事件套用層（20× CXMeshEvent_* → 屬性袋）驗證
// （對應 xmeshInstance.ts 檔頭⑦引證：事件體 cpp:2918-3956、SetFinalTime h:230-233、
//   LOCAL_ROTATE_EFFECT Always.h:3100、集成 :1636/:1656/:1796/:1833、
//   velocity flush h:1291-1313、ctor 預設 :1302-1357）
//
// 契約（本階段）：
//   - 標準 fade 三段（10 類共通，Color :3020-3038 範本）：非fade random 直設；
//     fade → (old≤min 捕 final) → (max≤now 貼) → cur += (final−cur)×ratio
//   - final 事件 effTime=[0, finalTime]（h:230-233；anim→clock.max、global→finalTime）
//   - ROTATE → rotateLocal（LOCAL_ROTATE_EFFECT）；RENDER_TYPE → instance 拷貝；
//     VELOCITY → flush+half-ratio 兩段；POSITION → pos 直設/gap 推進；
//     CRASH → nowResetCrash<resetCrash 冷卻；SOUND → playedSounds 觀察面
//   - ANISPEED 真檔套用後名目時鐘以 speed×dt 推進（SetPlaySpeed 對位）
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

const DATA_FILE = '../X2WorldTool/XMeshPlayer_Test.txt';
const GAME_MAJOR = 'public/data/xmesh/GameMajorXMeshPlayer.txt';

const cppLines = readFileSync('../KTDXLIB/KTDGXMeshPlayer.cpp', 'utf8')
  .split(/\r?\n/);
const hLines = readFileSync('../KTDXLIB/KTDGXMeshPlayer.h', 'utf8').split(/\r?\n/);
const alwaysLines = readFileSync('../KTDXLIB/Always.h', 'utf8').split(/\r?\n/);

function ev(
  name: string,
  over: Partial<XMeshEvent> = {},
): XMeshEvent {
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

describe('xmeshEventApply：C++ 引證行號（grep 實測）', () => {
  test('20 類事件體位置 + SetFinalTime + LOCAL_ROTATE_EFFECT', () => {
    const cite = (line: number, re: RegExp, src = cppLines) => {
      const l = src[line - 1];
      assert.ok(l !== undefined && re.test(l), `line ${line}: ${l ?? '<none>'}`);
    };
    const bodies: Array<[number, string]> = [
      [2918, 'AniName'], [2977, 'SlashTrace'], [2997, 'AniSpeed'],
      [3015, 'Color'], [3077, 'OutLineColor'], [3148, 'Position'],
      [3219, 'Size'], [3281, 'Velocity'], [3387, 'Tex0UV'],
      [3449, 'Tex1UV'], [3511, 'Tex2UV'], [3573, 'Rotate'],
      [3672, 'DirSpeed'], [3735, 'BlackHoleTime'], [3753, 'Crash'],
      [3787, 'ResetCrash'], [3805, 'LightFlowImpact'], [3868, 'LightFlowPoint'],
      [3928, 'Sound'], [3953, 'RenderType'],
    ];
    for (const [line, cls] of bodies) cite(line, new RegExp(`CXMeshEvent_${cls}`));
    cite(230, /SetFinalTime/, hLines);
    cite(233, /m_ActualTime\.m_Max = fFinalTime/, hLines);
    cite(1280, /GetAniTimeVelocity/, hLines);
    cite(1291, /UpdateVelocityAccumPosAndEventTimer/, hLines);
    assert.match(alwaysLines[3099], /#define LOCAL_ROTATE_EFFECT/,
      'Always.h:3100');
    // ctor 預設
    cite(1302, /m_Color\s*=\s*D3DXCOLOR\(1\.0f/);
    cite(1308, /INIT_VECTOR3\( m_vSize, 1\.0f, 1\.0f, 1\.0f \)/);
    cite(1350, /m_fResetCrash\s*=\s*0\.01f/);
    cite(1357, /m_bSlashTrace\s*=\s*false/);
    cite(1298, /m_BlackHolePosition\s*=\s*m_TempletData\.blackHolePosition/);
    // 集成
    cite(1636, /m_vPos \+= m_vPositionGap/);
    cite(1656, /m_vBlackHoleSpeed = \(m_BlackHolePosition - m_vPos\)/);
    cite(1796, /if\( m_fDirSpeed != 0\.0f \)/);
    cite(1827, /m_ManualDirDegree = m_vPos - m_vPosBefore/);
    cite(1833, /m_vPos\s*\+= m_vBlackHoleSpeed/);
    cite(3004, /m_fAniPlaySpeed = m_AniSpeed\.GetRandomNumInRange/);
    cite(3962, /GetTempletData\(\)->renderType = m_RenderType/);
  });
});

describe('xmeshEventApply：直設類（AniSpeed/AniName/SlashTrace/BlackHole/ResetCrash）', () => {
  test('ANISPEED 直設（:2999）：initial 觸發 → aniPlaySpeed=抽樣值', () => {
    const t = templetOf({
      lifeType: 'LT_TIME', lifeTime: { min: 99, max: 99 },
      globalEvents: [ev('ANISPEED', {
        value: { kind: 'number', range: { min: 0.6, max: 0.6 } },
      })],
    });
    const inst = new XMeshInstance(t, { rng: () => 0.5 });
    inst.update(0); // global initial（now==0 條款）
    assert.equal(inst.aniPlaySpeed, 0.6);
  });

  test('ANINAME：名目時鐘歸零 → initial 每幀重觸（字面行為，:2931-2942）', () => {
    const t = templetOf({
      lifeType: 'LT_PLAY_COUNT', playCount: { min: 5, max: 5 },
      meshType: 'X_SKIN_MESH',
      animEvents: [ev('ANINAME', {
        area: 'anim',
        value: { kind: 'string', value: 'Walk' },
        playType: 'XAP_LOOP',
      })],
    });
    const inst = new XMeshInstance(t, { rng: () => 0.5 });
    for (let i = 0; i < 3; i++) {
      const r = inst.update(0.1);
      assert.equal(r.fired.filter((f) => f.name === 'ANINAME').length, 1,
        `frame ${i} 應觸發（aniTime 歸零 → before==0 條款常真）`);
    }
    assert.equal(inst.aniName, 'Walk');
    assert.equal(inst.aniPlayType, 'XAP_LOOP');
    assert.equal(inst.aniTime, 0, 'apply 後歸零');
  });

  test('SLASHTRACE bool 直設（:2979）；BLACKHOLETIME 直設 → bhSpeed+位移（:3737/:1656/:1833）', () => {
    const t = templetOf({
      lifeType: 'LT_TIME', lifeTime: { min: 99, max: 99 },
      blackHolePosition: [
        { min: 5, max: 5 }, { min: 0, max: 0 }, { min: 0, max: 0 },
      ],
      globalEvents: [
        ev('SLASHTRACE', { value: { kind: 'bool', value: true } }),
        ev('BLACKHOLETIME', {
          value: { kind: 'number', range: { min: 2, max: 2 } },
        }),
      ],
    });
    const inst = new XMeshInstance(t, { rng: () => 0.5 });
    inst.update(0);
    assert.equal(inst.slashTrace, true);
    assert.equal(inst.blackHoleTime, 2);
    // bhSpeed = (5,0,0)/2 = (2.5,0,0)；dt=0 當幀不位移
    assert.deepEqual(inst.blackHoleSpeed, [2.5, 0, 0]);
    inst.update(0.1);
    assert.ok(Math.abs(inst.pos[0] - 0.25) < 1e-9, 'pos += bhSpeed×dt');
  });
});

describe('xmeshEventApply：標準 fade 三段（Color/Size 精確數值）', () => {
  test('COLOR fade [0.2,0.5]：捕 final → ratio 推進 → 貼齊（:3020-3038）', () => {
    const t = templetOf({
      lifeType: 'LT_TIME', lifeTime: { min: 99, max: 99 },
      globalEvents: [ev('COLOR', {
        fade: true,
        time: { min: 0.2, max: 0.5 },
        value: {
          kind: 'color',
          rgba: [
            { min: 0, max: 0 }, { min: 0, max: 0 },
            { min: 0, max: 0 }, { min: 1, max: 1 },
          ],
        },
      })],
    });
    const inst = new XMeshInstance(t, { rng: () => 0.5 });
    inst.update(0.1); // f1：now=0.1 < 0.2 → 不觸發
    assert.deepEqual(inst.color, [1, 1, 1, 1]);
    inst.update(0.1); // f2：0.1→0.2 進窗；r=0 → 不動（final 已捕=[0,0,0,1]）
    assert.deepEqual(inst.colorFinal, [0, 0, 0, 1]);
    assert.deepEqual(inst.color, [1, 1, 1, 1]);
    inst.update(0.1); // f3：r=(0.3−0.2)/0.3=1/3 → 1−1/3=2/3
    assert.ok(Math.abs(inst.color[0] - 2 / 3) < 1e-9, `got ${inst.color[0]}`);
    inst.update(0.1); // f4：o=max(0.3,0.2)=0.3 → r=(0.4−0.3)/(0.5−0.3)=0.5
    // cur=2/3+(0−2/3)×0.5=1/3
    assert.ok(Math.abs(inst.color[0] - 1 / 3) < 1e-9, `got ${inst.color[0]}`);
    inst.update(0.1); // f5：max≤now → 貼 final
    assert.deepEqual(inst.color, [0, 0, 0, 1]);
    inst.update(0.1); // f6：出窗（before=0.5 < 0.5 假）→ 不再觸發
    assert.deepEqual(inst.color, [0, 0, 0, 1]);
  });

  test('SIZE fade 出窗後貼齊 final（:3228-3244 同型）', () => {
    const t = templetOf({
      lifeType: 'LT_TIME', lifeTime: { min: 99, max: 99 },
      globalEvents: [ev('SIZE', {
        fade: true,
        time: { min: 0, max: 0.2 },
        value: {
          kind: 'vec3',
          axes: [
            { min: 3, max: 3 }, { min: 3, max: 3 }, { min: 3, max: 3 },
          ],
        },
      })],
    });
    const inst = new XMeshInstance(t, { rng: () => 0.5 });
    inst.update(0.1); // 進窗+推進（r=(0.1−0)/0.2=0.5 → 1+2×0.5=2）
    assert.ok(Math.abs(inst.size[0] - 2) < 1e-9, `got ${inst.size[0]}`);
    inst.update(0.1); // 0.2≤0.2 → 貼 [3,3,3]
    assert.deepEqual(inst.size, [3, 3, 3]);
    inst.update(0.1); // 出窗
    assert.deepEqual(inst.size, [3, 3, 3]);
  });

  test('ROTATE → rotateLocal 非 rotate（LOCAL_ROTATE_EFFECT Always.h:3100）', () => {
    const t = templetOf({
      lifeType: 'LT_TIME', lifeTime: { min: 99, max: 99 },
      globalEvents: [ev('ROTATE', {
        value: {
          kind: 'vec3',
          axes: [
            { min: 45, max: 45 }, { min: 90, max: 90 }, { min: 0, max: 0 },
          ],
        },
      })],
    });
    const inst = new XMeshInstance(t, { rng: () => 0.5 });
    inst.update(0);
    assert.deepEqual(inst.rotateLocal, [45, 90, 0]);
    assert.deepEqual(inst.rotate, [0, 0, 0], 'm_vRotate 不受事件影響');
  });
});

describe('xmeshEventApply：Velocity/Position 特例', () => {
  test('VELOCITY 非fade：flush(min)→設值（:3301-3305）；後續幀 accum 驅動位移', () => {
    const t = templetOf({
      lifeType: 'LT_TIME', lifeTime: { min: 99, max: 99 },
      globalEvents: [ev('VELOCITY', {
        value: {
          kind: 'vec3',
          axes: [
            { min: 100, max: 100 }, { min: 0, max: 0 }, { min: 0, max: 0 },
          ],
        },
      })],
    });
    const inst = new XMeshInstance(t, { rng: () => 0.5 });
    inst.update(0); // initial → flush(0) 無效 + 設值
    assert.deepEqual(inst.velocity, [100, 0, 0]);
    assert.equal(inst.pos[0], 0, 'dt=0 當幀不位移');
    inst.update(0.1); // runEvent-end flush：accum += 100×0.1 → pos.x=10
    assert.ok(Math.abs(inst.pos[0] - 10) < 1e-9, `got ${inst.pos[0]}`);
  });

  test('VELOCITY fade [0,1]：half-ratio 兩段 + 出窗貼 final（:3310-3348）', () => {
    const t = templetOf({
      lifeType: 'LT_TIME', lifeTime: { min: 99, max: 99 },
      globalEvents: [ev('VELOCITY', {
        fade: true,
        time: { min: 0, max: 1 },
        value: {
          kind: 'vec3',
          axes: [
            { min: 100, max: 100 }, { min: 0, max: 0 }, { min: 0, max: 0 },
          ],
        },
      })],
    });
    const inst = new XMeshInstance(t, { rng: () => 0.5 });
    // dt=0.125（二進位精確；0.1 累加誤差會使 before<max 於出窗後仍真）
    inst.update(0.125);
    // f1：old2=0,now2=0.125,r=0.125 → vOld+remain×0.125=[12.5,0,0]
    assert.ok(Math.abs(inst.velocity[0] - 12.5) < 1e-9, `got ${inst.velocity[0]}`);
    assert.deepEqual(inst.velocityFinal, [100, 0, 0]);
    for (let i = 0; i < 7; i++) inst.update(0.125); // 至 t=1.0（8×0.125 精確）
    assert.ok(Math.abs(inst.velocity[0] - 100) < 1e-9, '出窗貼 final');
    const r = inst.update(0.125); // t=1.125：before=1.0 不<1 → 出窗不觸發
    assert.equal(r.fired.filter((f) => f.name === 'VELOCITY').length, 0);
    assert.ok(Math.abs(inst.velocity[0] - 100) < 1e-9);
  });

  test('POSITION 非fade at 0.5：跨界直設 pos + gap=0（:3158-3161）', () => {
    const t = templetOf({
      lifeType: 'LT_TIME', lifeTime: { min: 99, max: 99 },
      globalEvents: [ev('POSITION', {
        time: { min: 0.5, max: 0.5 },
        value: {
          kind: 'vec3',
          axes: [
            { min: 7, max: 7 }, { min: 7, max: 7 }, { min: 7, max: 7 },
          ],
        },
      })],
    });
    const inst = new XMeshInstance(t, { rng: () => 0.5, pos: [0, 0, 0] });
    for (let i = 0; i < 4; i++) {
      inst.update(0.1);
      assert.deepEqual(inst.pos, [0, 0, 0], `frame ${i} 未跨界`);
    }
    inst.update(0.1); // before0.4→now0.5 跨界
    assert.deepEqual(inst.pos, [7, 7, 7]);
    assert.deepEqual(inst.positionGap, [0, 0, 0]);
  });

  test('POSITION fade：gap=remain×ratio 每幀推進（:3175-3181 + :1636）', () => {
    const t = templetOf({
      lifeType: 'LT_TIME', lifeTime: { min: 99, max: 99 },
      globalEvents: [ev('POSITION', {
        fade: true,
        time: { min: 0.2, max: 0.5 },
        value: {
          kind: 'vec3',
          axes: [
            { min: 7, max: 7 }, { min: 7, max: 7 }, { min: 7, max: 7 },
          ],
        },
      })],
    });
    const inst = new XMeshInstance(t, { rng: () => 0.5, pos: [0, 0, 0] });
    inst.update(0.1); // 未進窗
    assert.deepEqual(inst.pos, [0, 0, 0]);
    inst.update(0.1); // 進窗 r=0 → gap=0
    assert.deepEqual(inst.positionFinal, [7, 7, 7]);
    assert.deepEqual(inst.pos, [0, 0, 0]);
    inst.update(0.1); // r=1/3 → gap=7/3 → pos=7/3
    assert.ok(Math.abs(inst.pos[0] - 7 / 3) < 1e-9, `got ${inst.pos[0]}`);
    inst.update(0.1); // o=0.3 → r=(0.4−0.3)/(0.5−0.3)=0.5 → gap=(7−7/3)×0.5=7/3
    // pos=7/3+7/3=14/3
    assert.ok(Math.abs(inst.pos[0] - 14 / 3) < 1e-9, `got ${inst.pos[0]}`);
    inst.update(0.1); // max≤now → pos=7, gap=0
    assert.deepEqual(inst.pos, [7, 7, 7]);
    assert.deepEqual(inst.positionGap, [0, 0, 0]);
  });
});

describe('xmeshEventApply：DirSpeed/Crash/RenderType/Sound/final', () => {
  test('DIRSPEED initial → 沿 +X 移動（:1796-1815，rotate=0 → dir=(1,0,0)）', () => {
    const t = templetOf({
      lifeType: 'LT_TIME', lifeTime: { min: 99, max: 99 },
      globalEvents: [ev('DIRSPEED', {
        value: { kind: 'number', range: { min: 100, max: 100 } },
      })],
    });
    const inst = new XMeshInstance(t, { rng: () => 0.5, pos: [0, 0, 0] });
    inst.update(0); // initial 套用（dt=0 不位移）
    assert.equal(inst.dirSpeed, 100);
    inst.update(0.1);
    assert.ok(Math.abs(inst.pos[0] - 10) < 1e-9, `got ${inst.pos[0]}`);
  });

  test('CRASH 冷卻：nowResetCrash<resetCrash(0.01) → return（:3762-3764）', () => {
    const t = templetOf({
      lifeType: 'LT_TIME', lifeTime: { min: 99, max: 99 },
      globalEvents: [
        // 窗型時標（min<max）：跨界時 now<max → 走 random 條（:3768-3769；
        // [t,t] at 型跨界必 max≤now → 恆設0，字面行為見 :3766）
        ev('CRASH', {
          time: { min: 0.01, max: 0.05 },
          value: {
            kind: 'vec3',
            axes: [
              { min: 9, max: 9 }, { min: 9, max: 9 }, { min: 9, max: 9 },
            ],
          },
        }),
        ev('CRASH', {
          time: { min: 0.015, max: 0.06 },
          value: {
            kind: 'vec3',
            axes: [
              { min: 1, max: 1 }, { min: 1, max: 1 }, { min: 1, max: 1 },
            ],
          },
        }),
      ],
    });
    const inst = new XMeshInstance(t, { rng: () => 0.5 });
    inst.update(0.005); // t=0.005
    inst.update(0.005); // t=0.010：crash1 跨界（min）；nowResetCrash=0.010
    // 不<0.01 → 套用+歸零；max=0.05>now → random 條 → [9,9,9]
    assert.deepEqual(inst.crash, [9, 9, 9]);
    inst.update(0.005); // t=0.015：crash2 跨界；nowResetCrash=0.005<0.01 → 冷卻擋
    assert.deepEqual(inst.crash, [9, 9, 9], '第二發被冷卻擋下（維持9）');
  });

  test('RENDER_TYPE → instance templet 拷貝；原模板不變（:3954 + h:1418 拷貝）', () => {
    const t = templetOf({
      lifeType: 'LT_TIME', lifeTime: { min: 99, max: 99 },
      renderType: 'RT_REAL_COLOR',
      globalEvents: [ev('RENDER_TYPE', {
        value: { kind: 'string', value: 'RT_CARTOON' },
      })],
    });
    const inst = new XMeshInstance(t, { rng: () => 0.5 });
    inst.update(0);
    assert.equal(inst.templetData.renderType, 'RT_CARTOON');
    assert.equal(t.renderType, 'RT_REAL_COLOR', '原模板未被污染（per-instance 拷貝）');
  });

  test('SOUND → playedSounds 觀察面（:3936-3944 m_SoundMap→port）', () => {
    const t = templetOf({
      lifeType: 'LT_TIME', lifeTime: { min: 99, max: 99 },
      globalEvents: [ev('SOUND', {
        value: { kind: 'string', value: 'SE_Test' },
      })],
    });
    const inst = new XMeshInstance(t, { rng: () => 0.5 });
    inst.update(0);
    assert.deepEqual(inst.playedSounds, ['SE_Test']);
  });

  test('final 事件 effTime=[0, finalTime]（h:230-233；:2508 每幀 SetFinalTime）', () => {
    const t = templetOf({
      lifeType: 'LT_TIME', lifeTime: { min: 1, max: 1 },
      globalEvents: [ev('COLOR', {
        fade: true,
        final: true,
        value: {
          kind: 'color',
          rgba: [
            { min: 0, max: 0 }, { min: 0, max: 0 },
            { min: 0, max: 0 }, { min: 1, max: 1 },
          ],
        },
      })],
    });
    const inst = new XMeshInstance(t, { rng: () => 0.5 });
    const r = inst.update(0.1);
    assert.equal(r.fired.length, 1);
    const f = r.fired[0];
    assert.equal(f.final, true);
    assert.deepEqual(f.time, { min: 0, max: 1 }, 'effTime = [0, finalTime]');
    // r=(0.1−0)/(1−0)=0.1 → color = 1 + (0−1)×0.1 = 0.9
    assert.ok(Math.abs(inst.color[0] - 0.9) < 1e-9, `got ${inst.color[0]}`);
  });
});

describe('xmeshEventApply：真檔整合', () => {
  test('Arrow_TEST update(0)：VELOCITY 2000 / SIZE 1.5 / ANINAME Normal 全套用', () => {
    const arrow = parseXMeshScript(readFileSync(DATA_FILE, 'utf8')).templets[0];
    const inst = new XMeshInstance(arrow, { rng: () => 0.5 });
    inst.update(0);
    assert.deepEqual(inst.velocity, [2000, 0, 0], 'VELOCITY XYZ(2000,0,0)');
    assert.deepEqual(inst.size, [1.5, 1.5, 1.5], 'SIZE XYZ(1.5,1.5,1.5)');
    assert.equal(inst.aniName, 'Normal', 'ANINAME "Normal"');
  });

  test(
    'AishaLightningBolt：ANISPEED 0.6 套用 → 名目時鐘 0.6×dt（真檔）',
    () => {
      if (!existsSync(GAME_MAJOR)) return;
      const all = parseXMeshScript(readFileSync(GAME_MAJOR, 'utf8')).templets;
      const aisha = all.find((t) => t.name === 'AishaLightningBolt');
      assert.ok(aisha);
      const inst = new XMeshInstance(aisha, { rng: () => 0.5 });
      inst.update(0);
      assert.equal(inst.aniPlaySpeed, 0.6, 'Global Initial AniSpeed=0.6');
      assert.equal(inst.aniName, 'LightningBolts2a-0',
        'Global Initial AniName（真檔字串）');
    },
  );

  test('GameMajor 3,339 模板 ×2 幀含套用無 throw（壓力）', () => {
    if (!existsSync(GAME_MAJOR)) return;
    const all = parseXMeshScript(readFileSync(GAME_MAJOR, 'utf8')).templets;
    assert.equal(all.length, 3339);
    for (const t of all) {
      const inst = new XMeshInstance(t, { rng: () => 0.5 });
      inst.update(0); // initial 觸發+套用
      inst.update(0.016);
    }
  });
});
