// ===========================================================================
// effectSet.test.ts — EffectSet 編排層解析（⑧）驗證
// （對應 effectSet.ts 檔頭引證：X2EffectSet.cpp:2196 AddEffectSetTemplet_LUA
//   權威讀取合約、h:69-80 EFFECT_TYPE、KTDGCamera.h:8 SHAKE_TYPE、
//   X2Define.h:34 IGNORE_DISTANCE、docs/rendering/03 §10.5 規格）
//
// 契約（本階段 = 解析 + 模型 + 驗證語義；播放排程 = 後續）：
//   - 明文 lua（KL → tools/kl_decompile.py 還原）→ templet 模型
//   - set：空 NAME/重名 → 跳過（**先進先贏**，:2213/:2460）
//   - EFFECTn/CAMERA_SHAKEn 順序由0遞增缺號即斷（:2228/:2401）
//   - ET_INVALID/空名 effect、DECT_INVALID shake → 跳過記錄（:2234/:2239/:2406）
//   - 預設值逐欄（applyUnitRotation/applyInstanceScale=true、
//     twoDirTimeGap=0.05、ESTT_ANIM、deleteShakeCount=-1 …）
//   - IGNORE_DISTANCE(-1) → shake limitDistanceSq=-1（:2415-2416）
// ===========================================================================

import { readFileSync, existsSync } from 'node:fs';
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import {
  parseEffectSetScript,
  EFFECT_TYPES,
  EFFECT_SET_TIMER_TYPES,
  SHAKE_TYPES,
  IGNORE_DISTANCE,
  LIMIT_DISTANCE_SQ,
} from '../src/render/effectSet.js';

const REAL_FILE = 'public/data/effectset/EffectSet.decompiled.lua';

const cppLines = readFileSync('../X2Lib/X2EffectSet.cpp', 'utf8').split(/\r?\n/);
const hLines = readFileSync('../X2Lib/X2EffectSet.h', 'utf8').split(/\r?\n/);
const camLines = readFileSync('../KTDXLIB/KTDGCamera.h', 'utf8').split(/\r?\n/);
const defineLines = readFileSync('../X2Lib/X2Define.h', 'utf8').split(/\r?\n/);
const alwaysLines = readFileSync('../KTDXLIB/Always.h', 'utf8').split(/\r?\n/);

describe('effectSet：C++ 引證行號（grep 實測）', () => {
  test('AddEffectSetTemplet_LUA 合約 + 枚舉列 + 常數', () => {
    const cite = (line: number, re: RegExp, src = cppLines) => {
      const l = src[line - 1];
      assert.ok(l !== undefined && re.test(l), `line ${line}: ${l ?? '<none>'}`);
    };
    cite(2196, /CX2EffectSet::AddEffectSetTemplet_LUA/);
    cite(2205, /"NAME"/);
    cite(2208, /m_wstrEffectSetName\.empty\(\)/);
    cite(2213, /GetEffectSetTemplet\( pEffectSetData/);
    cite(2218, /"EVENT_TIMER_TYPE".*ESTT_ANIM/);
    cite(2219, /"AFFECTED_BY_UNIT_SCALE".*true/);
    cite(2222, /"DELETE_SHAKE_COUNT".*-1/);
    cite(2228, /BeginTable\( "EFFECT", iEffectTableIndex \)/);
    cite(2233, /"EFFECT_TYPE".*ET_INVALID/);
    cite(2237, /"NAME".*pEffectData->m_EffectName/);
    cite(2246, /"START_TIME".*m_fStartAnimTime/);
    cite(2257, /"POSITION_OFFSET_X"/);
    cite(2262, /"TRACE_MORE"/);
    cite(2277, /"APPLY_UNIT_ROTATION".*true/);
    cite(2289, /"APPLY_INSTANCE_SCALE".*true/);
    cite(2346, /"LIMIT_DISTANCE".*fLimitDistance/);
    cite(2401, /BeginTable\( "CAMERA_SHAKE"/);
    cite(2405, /"SHAKE_TYPE".*DECT_INVALID/);
    cite(2409, /"START_TIME".*pCameraShakeData/);
    cite(2413, /"LIMIT_DISTANCE".*iLimitDistance/);
    cite(2415, /IGNORE_DISTANCE == iLimitDistance/);
    cite(2424, /"ONE_DIR_SPEED"/);
    cite(2428, /"TWO_DIR_TIME_GAP".*0\.05f/);
    cite(2432, /"EYE_SHAKE_COUNT"/);
    cite(2460, /m_mapEffectSetTemplet\[ pEffectSetData/);
    // header 枚舉
    cite(69, /enum EFFECT_TYPE/, hLines);
    cite(83, /enum EFFECT_SET_TIMER_TYPE/, hLines);
    cite(91, /struct CameraShakeData/, hLines);
    cite(8, /enum SHAKE_TYPE/, camLines);
    cite(31, /#define\s+LIMIT_DISTANCE\s+800/, defineLines);
    cite(32, /#define\s+LIMIT_DISTANCE_SQ\s+LIMIT_DISTANCE \* LIMIT_DISTANCE/, defineLines);
    cite(34, /#define IGNORE_DISTANCE\s+-1/, defineLines);
    assert.match(alwaysLines[1846], /#define RIDING_SYSTEM/, 'Always.h:1847');
    // 枚舉列形（h:69-80 十值 / h:83-86 兩值 / KTDGCamera 十值）
    assert.equal(EFFECT_TYPES.length, 10);
    assert.equal(EFFECT_TYPES[0], 'ET_INVALID');
    assert.deepEqual([...EFFECT_SET_TIMER_TYPES], ['ESTT_ANIM', 'ESTT_CUSTOM']);
    assert.equal(SHAKE_TYPES.length, 10);
    assert.equal(SHAKE_TYPES[0], 'DECT_INVALID');
    assert.equal(IGNORE_DISTANCE, -1);
  });
});

describe('effectSet：文法與模型（內建 fixture）', () => {
  const mini = `
g_pEffectSet:AddEffectSetTemplet_LUA({
	NAME = "EffectSet_TEST",
	EVENT_TIMER_TYPE = EFFECT_SET_TIMER_TYPE.ESTT_CUSTOM,
	AFFECTED_BY_UNIT_SCALE = FALSE,
	DELETE_SHAKE_COUNT = 15,
	EFFECT0 = {
		NAME = "Fx0",
		EFFECT_TYPE = EFFECT_TYPE.ET_PARTICLE_GAME_MAJOR,
		START_TIME = -0.5,
		SCALE_X = 1.25,
		TRACE = TRUE,
		BONE_NAME = "Bip01_L_Foot"
	},
	CAMERA_SHAKE0 = {
		SHAKE_TYPE = DAMAGE_EFFECT_CRASH_TYPE.DECT_UP_DOWN,
		LIMIT_DISTANCE = IGNORE_DISTANCE,
		TWO_DIR_TIME_GAP = 0.1
	}
})
`;

  test('全值型：enum/負浮點/TRUE-FALSE/IGNORE_DISTANCE/字串', () => {
    const r = parseEffectSetScript(mini);
    assert.equal(r.templets.length, 1);
    const t = r.templets[0];
    assert.equal(t.name, 'EffectSet_TEST');
    assert.equal(t.eventTimerType, 'ESTT_CUSTOM');
    assert.equal(t.affectedByUnitScale, false);
    assert.equal(t.deleteShakeCount, 15);

    const e = t.effects[0];
    assert.equal(e.effectType, 'ET_PARTICLE_GAME_MAJOR');
    assert.equal(e.name, 'Fx0');
    assert.equal(e.startTime, -0.5);
    assert.deepEqual(e.scale, [1.25, 0, 0]);
    assert.equal(e.trace, true);
    assert.equal(e.boneName, 'Bip01_L_Foot');
    // 欄位省略 → C++ 預設（:2277/:2289 true；:2346 -1 → sq 0）
    assert.equal(e.applyUnitRotation, true);
    assert.equal(e.applyInstanceScale, true);
    assert.equal(e.limitDistance, -1);
    assert.equal(e.limitDistanceSq, -1, 'EffectData ctor h:322 → spawn 檢查 >0 才擋');
    assert.deepEqual(e.extra, {});

    const s = t.cameraShakes[0];
    assert.equal(s.shakeType, 'DECT_UP_DOWN');
    assert.equal(s.limitDistance, IGNORE_DISTANCE);
    assert.equal(s.limitDistanceSq, IGNORE_DISTANCE, ':2415-2416');
    assert.equal(s.twoDirTimeGap, 0.1, '顯式覆蓋 0.05 預設');
    assert.deepEqual(s.extra, {});
  });

  test('預設值：ESTT_ANIM / affected=true / delete=-1 / twoDirTimeGap=0.05', () => {
    const r = parseEffectSetScript(`
g_pEffectSet:AddEffectSetTemplet_LUA({
	NAME = "EffectSet_D",
	EFFECT0 = { NAME = "x", EFFECT_TYPE = EFFECT_TYPE.ET_DAMAGE_EFFECT },
	CAMERA_SHAKE0 = { SHAKE_TYPE = DAMAGE_EFFECT_CRASH_TYPE.DECT_RANDOM }
})
`);
    const t = r.templets[0];
    assert.equal(t.eventTimerType, 'ESTT_ANIM', ':2218');
    assert.equal(t.affectedByUnitScale, true, ':2219');
    assert.equal(t.deleteShakeCount, -1, ':2222');
    assert.equal(t.cameraShakes[0].twoDirTimeGap, 0.05, ':2428');
    assert.equal(t.cameraShakes[0].startTime, 0, ':2409');
    assert.equal(
      t.cameraShakes[0].limitDistanceSq, LIMIT_DISTANCE_SQ,
      '缺省 → ctor LIMIT_DISTANCE_SQ=640,000（h:149）');
    assert.equal(t.effects[0].startTime, 0, ':2246');
  });
});

describe('effectSet：驗證語義（C++ error-proc 對位）', () => {
  const one = (inner: string) =>
    `g_pEffectSet:AddEffectSetTemplet_LUA({\n${inner}\n})\n`;

  test('重名 → 先進先贏 + duplicateNames（:2213/:2460）', () => {
    const r = parseEffectSetScript(
      one('\tNAME = "DUP",\n\tEFFECT0 = { NAME = "a", EFFECT_TYPE = EFFECT_TYPE.ET_DAMAGE_EFFECT }')
      + one('\tNAME = "DUP",\n\tEFFECT0 = { NAME = "b", EFFECT_TYPE = EFFECT_TYPE.ET_DAMAGE_EFFECT }'),
    );
    assert.equal(r.templets.length, 1);
    assert.equal(r.templets[0].effects[0].name, 'a', '先者保留');
    assert.deepEqual(r.duplicateNames, ['DUP']);
    assert.equal(r.skippedSets.length, 1);
    assert.match(r.skippedSets[0].reason, /duplicate NAME/);
  });

  test('空 NAME set → 跳過（:2208）；ET_INVALID effect → 跳過（:2234）', () => {
    const r = parseEffectSetScript(
      one('\tNAME = "",\n\tEFFECT0 = { NAME = "a", EFFECT_TYPE = EFFECT_TYPE.ET_DAMAGE_EFFECT }')
      + one('\tNAME = "OK",\n'
        + '\tEFFECT0 = { NAME = "bad", EFFECT_TYPE = EFFECT_TYPE.ET_INVALID },\n'
        + '\tEFFECT1 = { NAME = "good", EFFECT_TYPE = EFFECT_TYPE.ET_MESH_PLAYER_GAME_MAJOR }'),
    );
    assert.equal(r.templets.length, 1, '空 NAME set 不入列');
    assert.equal(r.skippedSets[0].reason, 'empty NAME');
    const t = r.templets[0];
    assert.equal(t.effects.length, 1, 'invalid 型別跳過但後續續讀');
    assert.equal(t.effects[0].name, 'good');
    assert.deepEqual(t.skippedEffects, [{ index: 0, reason: 'ET_INVALID' }]);
  });

  test('DECT_INVALID shake → 跳過（:2406）；EFFECT 缺號即斷（:2228）', () => {
    const r = parseEffectSetScript(one(
      '\tNAME = "G",\n'
      + '\tEFFECT0 = { NAME = "e0", EFFECT_TYPE = EFFECT_TYPE.ET_DAMAGE_EFFECT },\n'
      + '\tEFFECT2 = { NAME = "e2", EFFECT_TYPE = EFFECT_TYPE.ET_DAMAGE_EFFECT },\n'
      + '\tCAMERA_SHAKE0 = { SHAKE_TYPE = DAMAGE_EFFECT_CRASH_TYPE.DECT_INVALID },\n'
      + '\tCAMERA_SHAKE1 = { SHAKE_TYPE = DAMAGE_EFFECT_CRASH_TYPE.DECT_UP }',
    ));
    const t = r.templets[0];
    assert.equal(t.effects.length, 1, 'EFFECT1 缺 → 迴圈止，EFFECT2 不讀');
    assert.equal(t.cameraShakes.length, 1, 'invalid 跳過；CAMERA_SHAKE1 讀入（index1）');
    assert.deepEqual(t.skippedCameraShakes, [{ index: 0, reason: 'DECT_INVALID' }]);
  });
});

describe('effectSet：真檔整合（decompiled 3.5MB；skip-if-missing）', () => {
  test(
    '結構普查：2,923 templet / 17,370 effect / 1,328 shake 與獨立 regex 基準相符',
    () => {
      if (!existsSync(REAL_FILE)) return;
      const src = readFileSync(REAL_FILE, 'utf8');
      const r = parseEffectSetScript(src);

      // 獨立 regex 基準（python 普查同法）
      const effBlocks = [...src.matchAll(/EFFECT\d+ = \{[\s\S]*?\n\t\}/g)];
      const shBlocks = [...src.matchAll(/CAMERA_SHAKE\d+ = \{[\s\S]*?\n\t\}/g)];

      assert.equal(r.templets.length, 2923);
      assert.equal(r.duplicateNames.length, 0);
      assert.equal(r.skippedSets.length, 0);
      const effects = r.templets.flatMap((t) => t.effects);
      const shakes = r.templets.flatMap((t) => t.cameraShakes);
      assert.equal(effects.length, effBlocks.length, 'effect 表數與 regex 相等');
      assert.equal(effects.length, 17370);
      assert.equal(shakes.length, shBlocks.length);
      assert.equal(shakes.length, 1328);
      assert.equal(
        r.templets.flatMap((t) => t.skippedEffects).length, 0, '全部有效');
      assert.equal(
        r.templets.flatMap((t) => t.skippedCameraShakes).length, 0);

      // EFFECT_TYPE 分佈（docs §10.5 實測）
      const dist = new Map<string, number>();
      for (const e of effects) {
        dist.set(e.effectType, (dist.get(e.effectType) ?? 0) + 1);
      }
      assert.deepEqual([...dist.entries()].sort(), [
        ['ET_DAMAGE_EFFECT', 2163],
        ['ET_MESH_PLAYER_GAME_MAJOR', 2634],
        ['ET_MESH_PLAYER_GAME_MINOR', 89],
        ['ET_PARTICLE_GAME_MAJOR', 12316],
        ['ET_PARTICLE_GAME_MINOR', 168],
      ]);

      // CAMERA_SHAKEn 頻率：sets with ≥n shakes（無 skip → 連續語義）
      const lens = r.templets.map((t) => t.cameraShakes.length);
      const atLeast = (n: number) => lens.filter((l) => l >= n).length;
      assert.deepEqual(
        [1, 2, 3, 4, 5, 6, 7].map(atLeast),
        [992, 204, 69, 32, 20, 8, 3],
      );
    },
  );

  test('欄位頻率（獨立 regex 基準，docs §10.5 對位）', () => {
    if (!existsSync(REAL_FILE)) return;
    const src = readFileSync(REAL_FILE, 'utf8');
    const effBlocks = [...src.matchAll(/EFFECT\d+ = \{[\s\S]*?\n\t\}/g)];
    const freq = (key: string) =>
      effBlocks.filter((m) => new RegExp(`\\b${key} =`).test(m[0])).length;
    assert.equal(freq('NAME'), 17370);
    assert.equal(freq('EFFECT_TYPE'), 17370);
    assert.equal(freq('START_TIME'), 11666);
    assert.equal(freq('BONE_NAME'), 10264);
    assert.equal(freq('TRACE'), 7458);
    assert.equal(freq('POSITION_OFFSET_X'), 4618);
    assert.equal(freq('SCALE_Y'), 3297);
    assert.equal(freq('TRACE_MORE'), 1081);
    assert.equal(freq('WEAPON_BONE_NAME'), 883);
    assert.equal(freq('TRACE_MATRIX'), 571);
    assert.equal(freq('APPLY_UNIT_ROTATION'), 257);
    assert.equal(freq('RIDING_PET_BONE_NAME'), 421);
    assert.equal(freq('LIMIT_DISTANCE'), 16);
    // set 級
    assert.equal(
      [...src.matchAll(/\tEVENT_TIMER_TYPE = /g)].length, 522);
    assert.equal(
      [...src.matchAll(/\tAFFECTED_BY_UNIT_SCALE = /g)].length, 62);
    assert.equal(
      [...src.matchAll(/\tDELETE_SHAKE_COUNT = /g)].length, 5);
  });

  test('語義值：ESTT_CUSTOM 522 / affected-FALSE 62 / delete 15×5 / IGNORE 12', () => {
    if (!existsSync(REAL_FILE)) return;
    const r = parseEffectSetScript(readFileSync(REAL_FILE, 'utf8'));
    const custom = r.templets.filter(
      (t) => t.eventTimerType === 'ESTT_CUSTOM').length;
    assert.equal(custom, 522, '其餘 2,401 為預設 ESTT_ANIM（檔內 0 顯式）');
    assert.equal(
      r.templets.filter((t) => !t.affectedByUnitScale).length, 62, '全為 FALSE');
    assert.equal(
      r.templets.filter((t) => t.deleteShakeCount === 15).length, 5);

    const shakes = r.templets.flatMap((t) => t.cameraShakes);
    const ign = shakes.filter((s) => s.limitDistance === IGNORE_DISTANCE);
    assert.equal(ign.length, 12, 'IGNORE_DISTANCE 全在 shake（effect 0）');
    for (const s of ign) assert.equal(s.limitDistanceSq, IGNORE_DISTANCE, ':2415');
    const sqExplicit = shakes.filter(
      (s) => s.limitDistance > 0 && s.limitDistanceSq > 0);
    assert.equal(sqExplicit.length, 17, '顯式 d → d²');
    for (const s of sqExplicit) {
      assert.equal(s.limitDistanceSq, s.limitDistance * s.limitDistance);
    }
    assert.equal(
      shakes.filter((s) => s.limitDistanceSq === LIMIT_DISTANCE_SQ).length,
      1328 - 12 - 17,
      '缺省 → 640,000（800² 內才搖）',
    );
  });

  test('extra 欄位：僅 APPLY_UNIT_ROTATION_MIRROR×22（SERV_ 服務端 ifdef）', () => {
    if (!existsSync(REAL_FILE)) return;
    const r = parseEffectSetScript(readFileSync(REAL_FILE, 'utf8'));
    const withExtra = r.templets.flatMap((t) => t.effects)
      .filter((e) => Object.keys(e.extra).length > 0);
    assert.equal(withExtra.length, 22);
    for (const e of withExtra) {
      assert.deepEqual(Object.keys(e.extra), ['APPLY_UNIT_ROTATION_MIRROR']);
    }
    // set/shake 層無 extra（普查：非已知 key = 0）
    for (const t of r.templets) {
      for (const s of t.cameraShakes) {
        assert.equal(Object.keys(s.extra).length, 0);
      }
    }
  });
});
