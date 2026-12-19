/**
 * NewSkillTempletVer2.lua → SkillTemplet[] + SkillTreeTemplet[]
 * （docs/physics/09 §2 載入管線、§2.1 AddSkillTemplet_LUA key 全表、
 *   §2.2 AddSkillTreeTemplet_LUA key）
 *
 * - 檔案形式：`g_pSkillTree:AddSkillTemplet_LUA({...})`（544 條）與
 *   `g_pSkillTree:AddSkillTreeTemplet_LUA({...})`（1393 條）呼叫語句
 *   （luaTable 頂層呼叫 → 1-based 陣列）
 * - §2.1 → SkillTemplet：m_eID/m_eType、每級向量 m_SkillCoolTime /
 *   m_MPConsumption / m_RequireCharacterLevel（2013 制，缺 → []）、
 *   `SA_* = { per-level }` → skillAbility Map（鍵以 skillTree SA 表過濾，
 *   142 值外的 SA_* 字串一律忽略）、m_ePowerRate（SPRT 哨兵 → Enum.lua
 *   SKILL_POWER_RATE_TYPE 數值 → powerRateSqrt）、ASUT/SP 常數
 * - §2.2 → SkillTreeTemplet：m_eUnitClass（UNIT_CLASS 哨兵 → Enum.lua）、
 *   m_iSkillID / m_iMasterLevel / m_iRowIndex（tier）/ m_iColumnIndex /
 *   m_iPrecedingSkill（檔內為數值）
 * - **不在本檔**（§2 管線，留待對應檔）：SkillData.lua 的 SPRT 曲線
 *   （AddSkillPowerRate_LUA，本檔 0 次 → powerRate=[]）與 SealSkillInfo、
 *   NewSkillTempletVer2Trans 交叉校驗
 *
 * 骨架偏離點（roadmap 補齊）：
 * - m_EffectiveDesc[]（每級 tooltip）、icon/名稱/描述欄未收（SkillTemplet
 *   骨架欄位之外）；
 * - 舊制欄位（m_Stat 等6 條殘留）依 §2.1 決策不載；
 * - InHouseTestOnly / GuildSkill 等旗標未收。
 */
import {
  parseLuaTables,
  LuaParseError,
  type LuaTable,
} from '../data/luaTable.js';
import {
  SA,
  type SkillType,
  type ActiveSkillUseCondition,
  type SkillTemplet,
  type SkillTreeTemplet,
} from './skillTree.js';
import { arrField, callArray, numField, resolveEnum } from './buffData.js';

export interface LoadedSkillData {
  /** AddSkillTemplet_LUA 條目（真檔544） */
  templts: SkillTemplet[];
  /** AddSkillTreeTemplet_LUA 條目（真檔1393） */
  trees: SkillTreeTemplet[];
}

/**
 * 解析 NewSkillTempletVer2.lua。
 *
 * @param src   NewSkillTempletVer2.lua 原始碼
 * @param enums Enum.lua 解析根（parseLuaTables；UNIT_CLASS/SKILL_POWER_RATE_TYPE 用）
 */
export function loadSkillTempletsFromLua(src: string, enums: LuaTable): LoadedSkillData {
  const root = parseLuaTables(src);
  const templts = callArray(root, 'AddSkillTemplet_LUA').map((e, idx) => {
    const id = numField(e, 'm_eID', -1);
    if (id < 0) throw new LuaParseError(`技能第 ${idx + 1} 條缺 m_eID`, 0);
    // SA_* per-level 向量 → skillAbility（SA 表外的 SA_* 字串忽略）
    const skillAbility = new Map<number, number[]>();
    for (const [k, v] of Object.entries(e)) {
      if (!k.startsWith('SA_')) continue;
      const sa = (SA as Record<string, number | undefined>)[k];
      if (sa === undefined) continue;
      if (v !== null && typeof v === 'object') {
        skillAbility.set(sa, arrField(e, k));
      }
    }
    const powerRateRaw = e.m_ePowerRate;
    return {
      id,
      type: numField(e, 'm_eType', 0) as SkillType,
      skillCoolTime: arrField(e, 'm_SkillCoolTime'),
      mpConsumption: arrField(e, 'm_MPConsumption'),
      requireCharacterLevel: arrField(e, 'm_RequireCharacterLevel'),
      skillAbility,
      powerRate: [], // m_vecPowerRate 在 SkillData.lua AddSkillPowerRate_LUA（本檔 0 次）
      ...(powerRateRaw !== undefined
        ? { powerRateSqrt: resolveEnum(enums, 'SKILL_POWER_RATE_TYPE', powerRateRaw, `技能 ${id}`) }
        : {}),
      activeSkillUseCondition: numField(e, 'm_eActiveSkillUseCondtion', 0) as ActiveSkillUseCondition,
      requireLearnSkillPoint: numField(e, 'm_iRequireLearnSkillPoint', 0),
      requireUpgradeSkillPoint: numField(e, 'm_iRequireUpgradeSkillPoint', 0),
    } satisfies SkillTemplet;
  });

  const trees = callArray(root, 'AddSkillTreeTemplet_LUA').map((e, idx) => {
    const ucRaw = e.m_eUnitClass;
    if (ucRaw === undefined) {
      throw new LuaParseError(`樹節點第 ${idx + 1} 條缺 m_eUnitClass`, 0);
    }
    return {
      unitClass: resolveEnum(enums, 'UNIT_CLASS', ucRaw, `樹節點${idx + 1}`),
      skillId: numField(e, 'm_iSkillID', -1),
      maxSkillLevel: numField(e, 'm_iMasterLevel', 0),
      tier: numField(e, 'm_iRowIndex', 0),
      indexInTier: numField(e, 'm_iColumnIndex', 0),
      precedingSkill: numField(e, 'm_iPrecedingSkill', 0),
    } satisfies SkillTreeTemplet;
  });

  return { templts, trees };
}
