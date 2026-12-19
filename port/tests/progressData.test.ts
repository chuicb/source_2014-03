/**
 * progressData —— 真檔資料載入（physics/08–09 → src/progress/*）
 *
 * - Enum.lua（data036 反編譯）：C++ 註冊全域 enum 表（300 表）——
 *   BUFF_TEMPLET_ID/ENCHANT_TYPE/UNIT_CLASS/BBT/BFT/BCT/RRT/BDTT/SPRT…
 * - BattleFieldBuffTemplet.lua → loadBuffTempletsFromLua（319 條）
 * - NewSkillTempletVer2.lua → loadSkillTempletsFromLua（544 技能 +1393 樹節點）
 * 缺檔（未跑 kl_decompile）→ skip，與其他真檔測試同型。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { parseLuaTables, type LuaTable } from '../src/data/luaTable.js';
import { loadBuffTempletsFromLua } from '../src/progress/buffData.js';
import { loadSkillTempletsFromLua } from '../src/progress/skillData.js';
import { SA } from '../src/progress/skillTree.js';
import { BBT, BFT } from '../src/progress/buff.js';

const ENUM_LUA = 'public/data/Enum.lua';
const BUFF_LUA = 'public/data/BattleFieldBuffTemplet.lua';
const SKILL_LUA = 'public/data/NewSkillTempletVer2.lua';

function loadEnums(): LuaTable {
  return parseLuaTables(readFileSync(ENUM_LUA, 'utf8'));
}

test('Enum.lua：全域 enum 表（哨兵解析的權威來源）', (t) => {
  if (!existsSync(ENUM_LUA)) {
    t.skip('asset 未產出（kl_decompile → port/public/data/）');
    return;
  }
  const enums = loadEnums();
  // BUFF_TEMPLET_ID：318+ 值（X2Lib header 僅114，不可為憑 → 以本檔為準）
  const bti = enums.BUFF_TEMPLET_ID as LuaTable;
  assert.ok(Object.keys(bti).length >= 300, `BTI ≥ 300（得 ${Object.keys(bti).length}）`);
  assert.equal(bti.BTI_DEBUFF_SILENCE, 1);
  // UNIT_CLASS：X2Unit.h 對照（UC_ELSWORD_SWORDMAN=1）
  const uc = enums.UNIT_CLASS as LuaTable;
  assert.equal(uc.UC_ELSWORD_SWORDMAN, 1);
  assert.equal(uc.UC_NONE, 0);
  // SKILL_POWER_RATE_TYPE / BUFF_* 表齊備
  assert.equal(typeof (enums.SKILL_POWER_RATE_TYPE as LuaTable).SPRT_FIRST_CLASS, 'number');
  for (const k of ['BUFF_BEHAVIOR_TYPE', 'BUFF_FINALIZER_TYPE', 'BUFF_CHANGE_TYPE',
    'BUFF_RELATION_TYPE', 'BUFF_DURATION_TIME_TYPE', 'ENCHANT_TYPE']) {
    assert.ok(enums[k] !== undefined && typeof enums[k] === 'object', `Enum 有 ${k}`);
  }
  // BBT/BFT 枚舉值與 buff.ts 記錄同源核對（抽查）
  const bbt = enums.BUFF_BEHAVIOR_TYPE as LuaTable;
  assert.equal(bbt.BBT_STUN, BBT.BBT_STUN);
  const bft = enums.BUFF_FINALIZER_TYPE as LuaTable;
  assert.equal(bft.BFT_TIME, BFT.BFT_TIME);
});

test('真檔 BattleFieldBuffTemplet.lua → BuffTemplet[]（319 條全解析）', (t) => {
  if (!existsSync(ENUM_LUA) || !existsSync(BUFF_LUA)) {
    t.skip('asset 未產出（kl_decompile → port/public/data/）');
    return;
  }
  const enums = loadEnums();
  const templts = loadBuffTempletsFromLua(readFileSync(BUFF_LUA, 'utf8'), enums);
  assert.equal(templts.length, 319, 'AddBuffTemplet_LUA 條目數');
  // 首條：沉默 debuff（docs08 §6.1 全文抽樣）
  const silence = templts.find((b) => b.buffTempletId === (enums.BUFF_TEMPLET_ID as LuaTable).BTI_DEBUFF_SILENCE);
  assert.ok(silence, 'BTI_DEBUFF_SILENCE 存在');
  assert.equal(silence.isDebuff, true);
  assert.equal(silence.accumulationLimit, 1);
  assert.equal(silence.behaviors.length, 2); // ATTACK_IMPOSSIBLE + DASH_IMPOSSIBLE
  assert.deepEqual(
    silence.behaviors.map((b) => b.type),
    [BBT.BBT_ATTACK_IMPOSSIBLE, BBT.BBT_DASH_IMPOSSIBLE],
  );
  assert.equal(silence.behaviors[0].flag, true); // 無參數 → Identity flag 近似
  assert.equal(silence.finalizers.length, 1);
  assert.equal(silence.finalizers[0].type, BFT.BFT_TIME);
  assert.equal(silence.finalizers[0].durationTimeType, 1); // BDTT_NORMAL_TIME
  // 攻擊增益（§6.1 第二抽樣）：BCT_PERCENT × BRT_END + BFT_PASS_HP
  const rev = templts.find((b) => b.buffTempletId === (enums.BUFF_TEMPLET_ID as LuaTable).BTI_REVERSAL_SOLDIER);
  assert.ok(rev, 'BTI_REVERSAL_SOLDIER 存在');
  assert.equal(rev.isDebuff, false);
  assert.equal(rev.behaviors.length, 2);
  assert.equal(
    rev.behaviors[0].changeType,
    (enums.BUFF_CHANGE_TYPE as LuaTable).BCT_PERCENT,
  );
  assert.equal(rev.behaviors[0].relationType, (enums.BUFF_RELATION_TYPE as LuaTable).BRT_END);
  assert.equal(rev.finalizers[0].type, BFT.BFT_PASS_HP);
  // 全域統計：行為/結束器總數（COMBINATION 實測824 / 341）
  const behTotal = templts.reduce((n, b) => n + b.behaviors.length, 0);
  const finTotal = templts.reduce((n, b) => n + b.finalizers.length, 0);
  assert.equal(behTotal, 634, 'BUFF_BEHAVIOR_TYPE COMBINATION 實測634');
  assert.equal(finTotal, 341, 'BUFF_FINALIZER_TYPE COMBINATION 實測341');
  // 每條 id 都解析成數值（enum 哨兵零漏）
  assert.ok(templts.every((b) => Number.isInteger(b.buffTempletId) && b.buffTempletId >= 0));
});

test('真檔 NewSkillTempletVer2.lua → 544 技能 + 1393 樹節點', (t) => {
  if (!existsSync(ENUM_LUA) || !existsSync(SKILL_LUA)) {
    t.skip('asset 未產出（kl_decompile → port/public/data/）');
    return;
  }
  const enums = loadEnums();
  const { templts, trees } = loadSkillTempletsFromLua(readFileSync(SKILL_LUA, 'utf8'), enums);
  assert.equal(templts.length, 544, 'AddSkillTemplet_LUA 條目數');
  assert.equal(trees.length, 1393, 'AddSkillTreeTemplet_LUA 條目數');
  // id 唯一
  assert.equal(new Set(templts.map((s) => s.id)).size, 544);
  // 首條技能100 初級腕力修練（docs09 §2.1 key 全表抽樣）
  const s100 = templts.find((s) => s.id === 100);
  assert.ok(s100, '技能 100 存在');
  assert.equal(s100.type, 1); // m_eType
  assert.equal(s100.requireLearnSkillPoint, 3);
  assert.equal(s100.requireUpgradeSkillPoint, 3);
  assert.equal(s100.activeSkillUseCondition, 0);
  // 舊制條目（m_Stat、無 SA）—— §2.1 決策不載舊制欄位
  assert.equal(s100.skillAbility.size, 0);
  // SA_* per-level 向量 → skillAbility（首個含 SA_ATK_PHYSIC_REL 的技能，實測 0.925 起）
  const withAtk = templts.find((x) => x.skillAbility.has(SA.SA_ATK_PHYSIC_REL));
  assert.ok(withAtk, '存在 SA_ATK_PHYSIC_REL 技能');
  const atkRel = withAtk!.skillAbility.get(SA.SA_ATK_PHYSIC_REL)!;
  assert.ok(atkRel.length >= 10, `SA_ATK_PHYSIC_REL ≥10 級（得 ${atkRel.length}）`);
  assert.ok(Math.abs(atkRel[0] - 0.925) < 1e-9, `首級 0.925（得 ${atkRel[0]}）`);
  // 有能力的技能（實測228/544 條含 SA_*）
  const withSa = templts.filter((x) => x.skillAbility.size > 0).length;
  assert.ok(withSa > 200, `有 SA 的技能 > 200（得 ${withSa}）`);
  // m_ePowerRate → SPRT 哨兵解析
  const withSqrt = templts.filter((s) => s.powerRateSqrt !== undefined);
  assert.ok(withSqrt.length > 400, `m_ePowerRate 條目 > 400（得 ${withSqrt.length}）`);
  assert.equal(
    withSqrt[0].powerRateSqrt,
    (enums.SKILL_POWER_RATE_TYPE as LuaTable).SPRT_FIRST_CLASS,
  );
  // 每級向量：m_RequireCharacterLevel 528 條
  const withReq = templts.filter((s) => s.requireCharacterLevel.length > 0).length;
  assert.ok(withReq > 500, `requireCharacterLevel > 500（得 ${withReq}）`);
  // 樹節點：UC 哨兵解析 + 欄位
  const t1001 = trees.find((x) => x.skillId === 1001);
  assert.ok(t1001, '樹節點 skillId=1001');
  assert.equal(t1001.unitClass, (enums.UNIT_CLASS as LuaTable).UC_ELSWORD_SWORDMAN);
  assert.equal(t1001.maxSkillLevel, 20);
  assert.equal(t1001.tier, 0);
  assert.ok(trees.every((x) => Number.isInteger(x.unitClass) && x.skillId > 0));
  // 樹涵蓋的技能 ⊆ 技能表（ID 交叉）
  const ids = new Set(templts.map((s) => s.id));
  const orphan = trees.filter((x) => !ids.has(x.skillId)).length;
  assert.ok(orphan < 20, `孤兒樹節點 < 20（得 ${orphan}）`);
});
