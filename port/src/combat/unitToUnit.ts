/**
 * UnitToUnit —— 傷害碰撞主迭代（docs/physics/06 §13，X2DamageManager.cpp:1260-1594）
 *
 * 規格與原碼對照：
 * - :1266 attacker = optrAttackerGameUnit，NULL → false
 * - :1277-1307 GRAPPLING_TEST：RT_GRAPPLE 已抓人 → false；RT_THROW →
 *   目標 = GetUnitGrappledByMe → 直接 DamageReact + push hitUnit +
 *   AttackResult → true（不進迴圈）
 * - :1310 迴圈 GetUnitNum()，過濾器依序：
 *   ① :1317 defender NULL → skip
 *   ② :1325 m_bOnlyAttackBasic（lua ONLY_BASIC :366）→ NPC classType ≠
 *      NCT_BASIC（X2UnitManager.h:43）→ skip
 *   ③ :1341 RT_GRAPPLE 且 defender 已被抓（GetUnitGrapplingMe）→ skip
 *   ④ :1349-1377 隊伍三分支（lua ATTACK_OUR_TEAM :336 / ATTACK_ALL_TEAM
 *      :85-89）：ourTeam → 只打同隊（指定 UID 時僅限該 UID）；!allTeam →
 *      只打敵隊（TrappingRanger 同盟隊 skip，骨架未接）；allTeam → 只排除自己
 *   ⑤ :1391 GUSI_DIE → skip
 *   ⑥ :1394-1403 hitUnitList 已含此 defender → firstHit=false → skip
 *      （本路徑 hitUnitList 不遞減；fRemainGap 遞減在 DamageEffect
 *      X2DamageEffect.cpp:2270，生命週期由呼叫端管理）
 *   ⑦ :1407 m_pCollision NULL → skip（CKTDGCollision 全域；port 碰撞恆可用，
 *      以 collisionAvailable 佔位）
 * - :1413 CollisionDataCheckFromUnitToUnit（:3256-3284 三層掃描，見
 *   collision.ts §2.2b）→ 命中：impactPoint/defender 落 DamageData、
 *   :1298 reActResult = reActType、:1442 CT_GUARD → m_bGuard=true
 * - :1446 命中骰 CalcHitDodgePercent（:2688，docs §2）：
 *   :1451 m_bNoMiss → 1.0；:1460 HP/MP 回復型（fHpPercentUp/fMpPercentUp/
 *   fIncreaseMP）→ 永不 miss（不擲）；:1468 擲 SRO_HIT_DODGE > fHitPercent
 *   → miss（必中早退——反擊窗/魔法反射——由呼叫端併入 guaranteed）
 * - :1474-1482 命中 → user 才 AdjustDamageDataBeforeDamageReact（ADD_RENA）
 *   → pDefender->DamageReact（hook 可改寫 reActResult：無敵→NO_DAMAGE…）
 * - :1494 reActResult == RT_NO_DAMAGE → continue（不 push、不算 hit）
 * - :1499-1537 miss → EvasionHit01 粒子 + reActResult=RT_NO_DAMAGE +
 *   GuildSkill(SI_GP_COMMON_CHANCE_TO_REVERSE) 兩側 + firstAttack 標記 +
 *   仍 push hitUnit → continue（retval 不置 true）
 * - :1541-1565 真命中 → retval=true + firstAttack + push hitUnit +
 *   AttackResult + AttackResultByType（user/NPC 分派）+ ProcessVPP
 * - :1573 reActResult == RT_GRAPPLE → return（一次只抓一隻）
 *
 * 骨架偏離點（roadmap 補齊）：
 * - TrappingRanger 同盟隊 skip（:1372-1375）與 ProcessVPP → hook 未接；
 * - firstAttack（Rena 首擊 :1545/:1517）以 onFirstAttack hook 佔位；
 * - GuildSkill 逆轉機會、EvasionHit01 粒子 → onMiss hook 由呼叫端接渲染；
 * - CalcHitDodgePercent 的職業修正（DeadlyChaser 等）由呼叫端併入
 *   accuracyRate/avoidRate。
 */
import {
  CT,
  collisionDataCheckFromUnitToUnit,
  type CollisionData,
  type UnitCollisionSets,
  type Vec3,
} from './collision.js';
import { RT, rollHit, type ReactType } from './damage.js';

// ---------------------------------------------------------------------------
// 資料面（DamageData 子集，05 §3 / SetDamageDataFromLUA）
// ---------------------------------------------------------------------------

/** pDamageData->hitUnitList 一筆（:1303 push；呼叫端持有生命週期） */
export interface HitUnitRecord {
  uid: number;
  fRemainGap: number;
}

/** UnitToUnit 使用的 DamageData 欄位（可變：impact/reActResult/m_bGuard 由迭代寫入） */
export interface UnitToUnitDamageData {
  /** reActType：資料宣告的預期反應（lua REACT_TYPE） */
  reactType: ReactType;
  fHitGap: number; // lua HIT_GAP → hitUnit.fRemainGap（:1303）
  // —— lua 過濾旗標（SetDamageDataFromLUA）——
  attackOurTeam: boolean; // ATTACK_OUR_TEAM（:336）
  attackAllTeam: boolean; // ATTACK_ALL_TEAM（:85-89）
  onlyAttackBasic: boolean; // ONLY_BASIC（:366）
  noMiss: boolean; // m_bNoMiss（UPGRADE_RAVEN，:1451）
  /** fHpPercentUp/fMpPercentUp/fIncreaseMP > 0 → 永不 miss（:1460） */
  recoveryType: boolean;
  // —— 迭代寫入（:1298/:1416/:1442）——
  reActResult: ReactType;
  impactPoint?: Vec3;
  defenderUid?: number;
  m_bGuard: boolean;
}

export function makeUnitToUnitDamageData(
  over: Partial<UnitToUnitDamageData> = {},
): UnitToUnitDamageData {
  const reactType = over.reactType ?? RT.RT_SMALL_DAMAGE;
  return {
    reactType,
    fHitGap: 0,
    attackOurTeam: false,
    attackAllTeam: false,
    onlyAttackBasic: false,
    noMiss: false,
    recoveryType: false,
    reActResult: reactType,
    m_bGuard: false,
    ...over,
  };
}

// ---------------------------------------------------------------------------
// 單位面（CX2GameUnit 子集）
// ---------------------------------------------------------------------------

export interface UnitToUnitAttacker {
  uid: number;
  team: number;
  /** AttackResultByType 分派（user :1561 / NPC :1567） */
  isUser: boolean;
  boxes: UnitCollisionSets;
}

export interface UnitToUnitDefender {
  uid: number;
  team: number;
  dead: boolean; // GUSI_DIE（⑤）
  /** GetUnitGrapplingMe：被誰抓著（③ RT_GRAPPLE 用） */
  grapplingMe: number | null;
  /** GetCollisionListSet：受擊盒 + guard 盒（⑦碰撞面） */
  boxes: readonly CollisionData[];
  /** NPC classType（②；非 NPC → 不受 ONLY_BASIC 篩，undefined） */
  npcClassType?: number;
  // —— CalcHitDodgePercent 輸入（呼叫端由 stateParam 組，docs §2）——
  accuracyRate?: number; // GetAccuracyPercent（含 EDT_BLIND 減命中）
  avoidRate?: number; // GetAvoidancePercent 基準 1.0
  extraEvadeRate?: number; // SMA 額外閃避
  /** 反擊窗/魔法反射窗夾 animTime → CalcHitDodgePercent 必中早退（:2688） */
  guaranteedWindow?: boolean;
}

export interface UnitToUnitInput {
  damageData: UnitToUnitDamageData;
  /** optrAttackerGameUnit（NULL → false，:1266） */
  attacker: UnitToUnitAttacker | null;
  /** g_pX2Game->GetUnitNum() 迭代面（① NULL → skip） */
  defenders: (UnitToUnitDefender | null)[];
  /** pDamageData->hitUnitList：呼叫端持有；⑥ dedup + push 都寫這裡 */
  hitUnitList: HitUnitRecord[];
  bAttackOnlyThisUnit?: boolean;
  attackUnitUID?: number;
  /** RT_THROW 目標（GetUnitGrappledByMe，:1281）；RT_GRAPPLE 已抓人判斷同源 */
  grappledTarget?: UnitToUnitDefender | null;
  /** CKTDGCollision 全域（⑦ m_pCollision NULL → skip，:1407） */
  collisionAvailable?: boolean;
  roll: () => number;
  // —— hooks（原版為 C++ 虛呼叫；骨架以函式佔位）——
  /** pDefender->DamageReact（:1482）：可改寫 damageData.reActResult */
  damageReact?: (d: UnitToUnitDefender, dd: UnitToUnitDamageData) => void;
  /** AdjustDamageDataBeforeDamageReact（:1476，僅 attacker.isUser） */
  adjustBeforeReact?: (dd: UnitToUnitDamageData) => void;
  /** pAttacker->AttackResult + AttackResultByType（:1559-1567） */
  attackResult?: (d: UnitToUnitDefender, attacker: UnitToUnitAttacker) => void;
  /** miss 支線：EvasionHit01 粒子 + GuildSkill 逆轉 + firstAttack（:1503-1524） */
  onMiss?: (d: UnitToUnitDefender) => void;
  /** Rena firstAttack 標記（:1517/:1545 hitUnitList 空 + FAC_NOT_CHECK） */
  onFirstAttack?: () => void;
}

export interface UnitToUnitResult {
  /** retval：任一真命中（:1541） */
  hit: boolean;
  /** 真命中 uids（push + AttackResult 路徑） */
  hits: number[];
  /** miss uids（bCheckMiss 支線，:1499） */
  misses: number[];
  /** reActResult==RT_NO_DAMAGE 被 continue 的 uids（:1494，含 DamageReact 改寫） */
  noDamage: number[];
  /** collType==CT_GUARD 命中（:1442 m_bGuard=true） */
  guarded: number[];
}

// ---------------------------------------------------------------------------
// 主迭代
// ---------------------------------------------------------------------------

function pushHit(hitUnitList: HitUnitRecord[], uid: number, fHitGap: number): void {
  hitUnitList.push({ uid, fRemainGap: fHitGap });
}

/**
 * CX2DamageManager::UnitToUnit（:1260-1594）：對每個 defender 走
 * 過濾器 → 三層碰撞 → 命中骰 → DamageReact → push/AttackResult。
 * 回傳 retval 與分類結果；DamageData 可變欄位同步寫入（原版語意）。
 */
export function unitToUnit(input: UnitToUnitInput): UnitToUnitResult {
  const dd = input.damageData;
  const out: UnitToUnitResult = {
    hit: false,
    hits: [],
    misses: [],
    noDamage: [],
    guarded: [],
  };
  const attacker = input.attacker;
  if (attacker === null) return out; // :1266

  // —— GRAPPLING 前置（:1277-1307，#ifdef GRAPPLING_TEST）——
  if (dd.reactType === RT.RT_GRAPPLE && input.grappledTarget != null) {
    return out; // 已抓著別人 → 不可再抓（:1283 return false）
  }
  if (dd.reactType === RT.RT_THROW) {
    const target = input.grappledTarget;
    if (target == null) return out; // :1289
    dd.impactPoint = undefined; // GetPos 語意由呼叫端在 hook 補
    dd.defenderUid = target.uid;
    dd.reActResult = dd.reactType; // :1292
    input.damageReact?.(target, dd);
    pushHit(input.hitUnitList, target.uid, dd.fHitGap); // :1303
    input.attackResult?.(target, attacker); // :1306
    out.hit = true;
    out.hits.push(target.uid);
    return out;
  }

  const onlyThis = input.bAttackOnlyThisUnit ?? false;
  const attackUnitUID = input.attackUnitUID ?? -1;
  const collisionAvailable = input.collisionAvailable ?? true;

  for (const d of input.defenders) {
    // ① NULL → skip（:1317）
    if (d == null) continue;
    // ② ONLY_BASIC → NPC 非 NCT_BASIC → skip（:1325-1333，NCT_BASIC=0）
    if (
      dd.onlyAttackBasic
      && d.npcClassType !== undefined
      && d.npcClassType !== 0
    ) {
      continue;
    }
    // ③ RT_GRAPPLE 已被抓 → skip（:1341-1347）
    if (dd.reactType === RT.RT_GRAPPLE && d.grapplingMe != null) continue;
    // ④ 隊伍三分支（:1349-1377）
    if (dd.attackOurTeam) {
      if (attacker.team !== d.team && !onlyThis) continue;
      if (onlyThis && d.uid !== attackUnitUID) continue;
    } else if (!dd.attackAllTeam) {
      if (attacker.team === d.team && !onlyThis) continue;
      if (onlyThis && d.uid !== attackUnitUID) continue;
      // TrappingRanger 同盟隊 skip（:1372-1375）→ 骨架未接（見 header）
    } else {
      if (d.uid === attacker.uid) continue; // :1376 只排除自己
    }
    // ⑤ GUSI_DIE → skip（:1391）
    if (d.dead) continue;
    // ⑥ hitUnitList 已含 → skip（:1394-1403 firstHit=false）
    if (input.hitUnitList.some((h) => h.uid === d.uid)) continue;
    // ⑦ m_pCollision NULL → skip（:1407）
    if (!collisionAvailable) continue;

    // 碰撞：三層 attack set 掃描（:1413 → :3256-3284）
    const coll = collisionDataCheckFromUnitToUnit(attacker.boxes, d.boxes);
    if (!coll) continue;
    dd.impactPoint = coll.impactPoint; // :1416
    dd.defenderUid = d.uid;
    dd.reActResult = dd.reactType; // :1298（每目標重設）
    if (coll.collType === CT.CT_GUARD) dd.m_bGuard = true; // :1442
    if (coll.collType === CT.CT_GUARD) out.guarded.push(d.uid);

    // 命中骰（:1446-1471，docs §2 CalcHitDodgePercent）
    const guaranteed
      = dd.noMiss
        || dd.recoveryType
        || (d.guaranteedWindow ?? false);
    const miss = !rollHit({
      guaranteed,
      accuracyRate: d.accuracyRate,
      avoidRate: d.avoidRate,
      extraEvadeRate: d.extraEvadeRate,
      roll: input.roll,
    });

    if (!miss) {
      // :1474-1482：user 才 adjust → DamageReact（hook 可改寫 reActResult）
      if (attacker.isUser) input.adjustBeforeReact?.(dd);
      input.damageReact?.(d, dd);
    }

    // :1494：NO_DAMAGE（原生或 DamageReact 改寫）→ 不 push、不算 hit
    if (dd.reActResult === RT.RT_NO_DAMAGE) {
      out.noDamage.push(d.uid);
      continue;
    }

    if (miss) {
      // :1499-1537：EvasionHit01 + reActResult=NO_DAMAGE + GuildSkill +
      // firstAttack + 仍 push → continue（retval 不置 true）
      input.onMiss?.(d);
      dd.reActResult = RT.RT_NO_DAMAGE;
      if (
        input.hitUnitList.length === 0
        && input.onFirstAttack
      ) {
        input.onFirstAttack(); // :1517（FAC_NOT_CHECK 前提由呼叫端自判）
      }
      pushHit(input.hitUnitList, d.uid, dd.fHitGap); // :1534
      out.misses.push(d.uid);
      continue;
    }

    // :1541-1567：真命中
    out.hit = true;
    if (input.hitUnitList.length === 0 && input.onFirstAttack) {
      input.onFirstAttack(); // :1545
    }
    pushHit(input.hitUnitList, d.uid, dd.fHitGap); // :1552
    out.hits.push(d.uid);
    input.attackResult?.(d, attacker);

    // :1573：RT_GRAPPLE 一次只抓一隻 → return
    if (dd.reActResult === RT.RT_GRAPPLE) return out;
  }
  return out;
}
