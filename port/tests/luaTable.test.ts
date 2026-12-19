/**
 * luaTable —— 反編譯 Lua 資料表解析（assets/02/05 直吃產物）
 *
 * 合成用例覆蓋構文面；真檔用例讀 public/data/Elsword_SwordMan.lua
 * （kl_decompile.py 產物，缺席時跳過）：
 * - INIT_PHYSIC 7 key 與手移值逐一比對（= elswordPhysicParam 預設）
 *   → 證明 port 硬編常數與真實反編譯資料一致
 * - §3 狀態表結構（ESSI_* / INIT_STATE）
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { parseLuaTables, LuaParseError, type LuaTable } from '../src/data/luaTable.js';
import { elswordPhysicParam, applyInitPhysic } from '../src/game/physic.js';

const REAL_LUA = 'public/data/Elsword_SwordMan.lua';

test('INIT_PHYSIC：數值/巢狀/陣列基本解析', () => {
  const t = parseLuaTables(`
    INIT_PHYSIC = {
      RUN_SPEED = 740,
      WALK_SPEED = 500,
      JUMP_SPEED = 1500,
      DASH_JUMP_SPEED = 2300,
      RELOAD_ACCEL = 2000,
      G_ACCEL = 4000,
      MAX_G_SPEED = -2000
    }
  `);
  const ip = t.INIT_PHYSIC as LuaTable;
  assert.equal(ip.RUN_SPEED, 740);
  assert.equal(ip.MAX_G_SPEED, -2000);
  assert.equal(ip.DASH_JUMP_SPEED, 2300);
});

test('表構文：位次陣列 / [鍵] / 分隔 ; / 尾逗號', () => {
  const t = parseLuaTables(`
    S = { "WAIT", "WALK"; "JUMP", }
    H = { ["x-1"] = 9, plain = 3, [2] = "two" }
  `);
  const s = t.S as LuaTable;
  assert.equal(s['1'], 'WAIT');
  assert.equal(s['2'], 'WALK');
  assert.equal(s['3'], 'JUMP');
  const h = t.H as LuaTable;
  assert.equal(h['x-1'], 9);
  assert.equal(h.plain, 3);
  assert.equal(h['2'], 'two');
});

test('字面量：hex/指數/長字串/轉義/布林/nil', () => {
  const t = parseLuaTables(`
    A = { 0x10, 1e3, .5, 5., -0x2 }
    B = { str = "a\\nb\\"q", raw = [[line1
line2]], t = true, f = false, n = nil }
  `);
  const a = t.A as LuaTable;
  assert.equal(a['1'], 16);
  assert.equal(a['2'], 1000);
  assert.equal(a['3'], 0.5);
  assert.equal(a['4'], 5);
  assert.equal(a['5'], -2);
  const b = t.B as LuaTable;
  assert.equal(b.str, 'a\nb"q');
  assert.equal(b.raw, 'line1\nline2');
  assert.equal(b.t, true);
  assert.equal(b.f, false);
  assert.equal(b.n, null);
});

test('註解：-- 行 / --- BLOCK 標記 / --[[ ]] 區塊', () => {
  const t = parseLuaTables(`
    -- header comment
    --- BLOCK #1
    A = 1 -- trailing
    --[[ block
        spanning lines ]]
    B = 2
  `);
  assert.equal(t.A, 1);
  assert.equal(t.B, 2);
});

test('常數算術表達式折疊', () => {
  const t = parseLuaTables(`
    V = { hp = 100 * 1.5 + 20, spd = -500 / 2, p = 2 ^ 3, neg = -(10 + 5) }
  `);
  const v = t.V as LuaTable;
  assert.equal(v.hp, 170);
  assert.equal(v.spd, -250);
  assert.equal(v.p, 8);
  assert.equal(v.neg, -15);
});

test('function 跳過：頂層定義與表內 function 值（NPC lua 型）', () => {
  const t = parseLuaTables(`
    function OnHit(a, b)
      if a > b then
        for i = 1, 10 do
          do
            print(i)
          end
        end
      end
      return a
    end
    local function helper() end
    HANDLER = {
      onEvent = function(x)
        while x do x = x - 1 end
        return x
      end,
      KEY = "kept"
    }
    AFTER = 42
  `);
  assert.equal(t.AFTER, 42);
  const h = t.HANDLER as LuaTable;
  assert.equal(h.KEY, 'kept');
  assert.equal(h.onEvent, null);
});

test('a.b.c 點路徑賦值', () => {
  const t = parseLuaTables(`
    cfg.a.b = 7
    cfg.a.c = "x"
  `);
  const cfg = t.cfg as LuaTable;
  const a = cfg.a as LuaTable;
  assert.equal(a.b, 7);
  assert.equal(a.c, 'x');
});

test('不支援構文 → LuaParseError（fail-fast）', () => {
  assert.throws(() => parseLuaTables('A = 1 + foo'), LuaParseError); // 運算子需數值常數
  assert.throws(() => parseLuaTables('A = { 1, 2'), LuaParseError);
});

// ---------------------------------------------------------------------------
// 真實檔（kl_decompile.py 產物；缺席跳過）
// ---------------------------------------------------------------------------

test('真檔：INIT_PHYSIC 與手移 PhysicParam 常數逐一相等', (t) => {
  if (!existsSync(REAL_LUA)) {
    t.skip('asset 未產出（kl_decompile → port/public/data/）');
    return;
  }
  const tbl = parseLuaTables(readFileSync(REAL_LUA, 'utf8'));
  const ip = tbl.INIT_PHYSIC;
  assert.ok(ip && typeof ip === 'object' && !Array.isArray(ip), 'INIT_PHYSIC 表存在');
  const p = elswordPhysicParam();
  applyInitPhysic(p, ip as LuaTable);
  const ref = elswordPhysicParam();
  // 7 個 INIT_PHYSIC key 覆寫後仍與 doc §3 手移值完全一致
  assert.equal(p.fRunSpeed, ref.fRunSpeed);
  assert.equal(p.fWalkSpeed, ref.fWalkSpeed);
  assert.equal(p.fJumpSpeed, ref.fJumpSpeed);
  assert.equal(p.fDashJumpSpeed, ref.fDashJumpSpeed);
  assert.equal(p.fReloadAccel, ref.fReloadAccel);
  assert.equal(p.fGAccel, ref.fGAccel);
  assert.equal(p.fMaxGSpeed, ref.fMaxGSpeed);
  // doc §3 引值（X2GameUnit.cpp:3179 載入的同一份資料）
  assert.equal(ref.fRunSpeed, 740);
  assert.equal(ref.fWalkSpeed, 500);
  assert.equal(ref.fJumpSpeed, 1500);
  assert.equal(ref.fDashJumpSpeed, 2300);
});

test('真檔：狀態表結構（ESSI_* / INIT_* / 引用解析）', (t) => {
  if (!existsSync(REAL_LUA)) {
    t.skip('asset 未產出（kl_decompile → port/public/data/）');
    return;
  }
  const src = readFileSync(REAL_LUA, 'utf8');
  const tbl = parseLuaTables(src);
  // doc §2/§3：16,054 行、使用者單位 0 function
  assert.ok(src.split('\n').length > 15000, '行數 > 15000');
  // §3：每態一表 —— ESSI_* ≥ 150（實測 215）
  const essiKeys = Object.keys(tbl).filter((k) => k.startsWith('ESSI_'));
  assert.ok(essiKeys.length >= 150, `ESSI_* ≥ 150（得 ${essiKeys.length}）`);
  // 態表欄位（真檔實見三型引用）
  const walk = tbl.ESSI_WALK as LuaTable;
  assert.equal(walk.ANIM_NAME, 'Walk');
  // 未解析全域 enum → 點路徑字串哨兵
  assert.equal(walk.PLAY_TYPE, 'XSKIN_ANIM_PLAYTYPE.XAP_LOOP');
  const wait = tbl.ESSI_WAIT as LuaTable;
  assert.equal(wait.HEAD_IK, true); // KOG 大寫 TRUE
  assert.equal(wait.APPLY_ANIM_SPEED_BY_ITEM_ABILITY, false); // FALSE
  // INIT_SYSTEM：X2_LAYER enum 哨兵 + 字串陣列位次元素
  const sys = tbl.INIT_SYSTEM as LuaTable;
  assert.equal(sys.UNIT_LAYER, 'X2_LAYER.XL_UNIT_0');
  const speech = sys.DUNGEON_SPEECH as LuaTable;
  assert.equal(speech['1'], 'STR_ID_4016');
  assert.equal(sys.UNIT_HEIGHT, 150);
});

test('頂層呼叫語句：obj:Method({...}) 同名累積1-based 陣列（skill/buff 條目形式）', () => {
  const t = parseLuaTables(`
    g_pSkillTree:AddSkillTemplet_LUA({
      m_eID = 100,
      m_wstrName = "初級腕力修練"
    })
    g_pSkillTree:AddSkillTemplet_LUA({ m_eID = 101 })
    g_pBuffTempletManager:AddBuffTemplet_LUA({
      IS_DEBUF = TRUE,
      BUFF_TEMPLET_ID = BUFF_TEMPLET_ID.BTI_DEBUFF_SILENCE
    })
    g_pX.Foo({ 1, 2 })
  `);
  const skills = t.AddSkillTemplet_LUA as LuaTable;
  assert.equal(Object.keys(skills).length, 2);
  assert.equal((skills['1'] as LuaTable).m_eID, 100);
  assert.equal((skills['1'] as LuaTable).m_wstrName, '初級腕力修練');
  assert.equal((skills['2'] as LuaTable).m_eID, 101);
  const buffs = t.AddBuffTemplet_LUA as LuaTable;
  assert.equal((buffs['1'] as LuaTable).IS_DEBUF, true); // TRUE 大寫
  assert.equal(
    (buffs['1'] as LuaTable).BUFF_TEMPLET_ID,
    'BUFF_TEMPLET_ID.BTI_DEBUFF_SILENCE', // 未解析全域 → 點路徑哨兵
  );
  // 點呼叫 g_pX.Foo({...}) 同型
  const foo = t.Foo as LuaTable;
  assert.equal((foo['1'] as LuaTable)['1'], 1);
  // 呼叫鍵與既有賦值衝突 → 報錯
  assert.throws(
    () => parseLuaTables('AddBuffTemplet_LUA = {}\nX:AddBuffTemplet_LUA({})'),
    LuaParseError,
  );
});
