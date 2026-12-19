/**
 * 碰撞與傷害接線（CollisionData 原語 · 兩個集合 · 掃描 · 格擋）
 *
 * 規格：docs/physics/05-collision-damage.md
 * - §1 KTDXCollision.h：CT_LINE/CT_SPHERE/CT_GUARD（:8-10）、
 *   半徑 = m_fRadius × m_fScaleRadius × 分解 scale（一般 X 分量、
 *   EVE_ELECTRA 取 Y 特例）、矩陣鏈 offset*transform*base（骨架以世界座標近似）、
 *   CollisionDataCheck 回傳撞擊點、CheckCollisionGuard（:2107）
 * - §2.1 兩個集合（X2GameUnit.h:3759-3764：m_CollisionListSet 受擊盒 /
 *   m_AttackListSet 攻擊盒 / m_SubAttackListSet）、武器盒增刪
 *   （X2GameUnit.cpp:5172/5184）、SetEnableAttackBox（cpp:1329，
 *   狀態表 ENABLE/DISABLE_ATTACK_BOX 驅動）
 * - §2.2 傷害效果側掃描（X2DamageEffect.cpp:2783/2844/2926/4242）
 * - §3 枚舉（X2DamageManager.h）：ATTACK_TYPE（:96）、REACTER_TYPE（:248）、
 *   HITTED_TYPE（:174）、REACT_TYPE（:197，見 damage.ts）、
 *   DamageData（:872-1000 骨架欄位）
 * - §4 防禦格擋：fGuardFront/Back（physics/04 §2.1）→ GUARD react +
 *   HTD_GUARD_1/2 + m_bGuard
 *
 * - §2.2b CollisionDataCheckFromUnitToUnit（X2DamageManager.cpp:3256-3284）：
 *   三層 attack set 掃描（AttackList → SubAttackList → 逐對 pair sub set）
 *
 * 骨架偏離點（roadmap 補齊）：
 * - 矩陣鏈/骨骼幀偏移 → 呼叫端先算世界座標再喂入（本模組只做原語幾何）；
 * - GUARD_1=前向 / GUARD_2=後向為骨架假設（原版依 HITTED 條件分支）；
 * - CT_GUARD 盒以球近似（原版 D3DX guard 幾何），collType 回報防守方型別。
 */

// ---------------------------------------------------------------------------
// 枚舉（X2DamageManager.h / KTDXCollision.h）
// ---------------------------------------------------------------------------

export const CT = {
  CT_LINE: 0,
  CT_SPHERE: 1,
  CT_GUARD: 2,
} as const;
export type CollisionType = (typeof CT)[keyof typeof CT];

export const AT = {
  AT_NORMAL: 0,
  AT_SPECIAL: 1,
} as const;
export type AttackType = (typeof AT)[keyof typeof AT];

export const REACTER = {
  AT_UNIT: 0,
  AT_EFFECT: 1,
  AT_MESH: 2,
  AT_MANUAL_COLLISION_DATA: 3,
} as const;
export type ReacterType = (typeof REACTER)[keyof typeof REACTER];

/** HITTED_TYPE 全序（X2DamageManager.h:174-194 1:1，含 NO_SOUND/COUNT） */
export const HTD = {
  HTD_NO_SOUND: -1, // h:176（靜音命中）
  HTD_DEFAULT: 0,
  HTD_MEAT: 1,
  HTD_WOOD: 2,
  HTD_STONE: 3,
  HTD_STONE2: 4,
  HTD_METAL: 5,
  HTD_METAL2: 6,
  HTD_BEEHOUSE: 7,
  HTD_GUARD_1: 8,
  HTD_GUARD_2: 9,
  HITTED_TYPE_COUNT: 10, // h:193 終結子
} as const;
export type HittedType = (typeof HTD)[keyof typeof HTD];

// ---------------------------------------------------------------------------
// §1 CollisionData 原語
// ---------------------------------------------------------------------------

export interface Vec3 { x: number; y: number; z: number }

export interface CollisionData {
  type: CollisionType;
  /** 綁定骨骼幀名（LineEnd 成對；骨架以世界座標近似矩陣鏈） */
  boneFrame: string;
  center: Vec3;
  /** CT_LINE 的另一端（成對 LineEnd） */
  end?: Vec3;
  m_fRadius: number;
  m_fScaleRadius: number;
  /** 分解後的 scale（一般取 X；EVE_ELECTRA 取 Y —— 特例） */
  scale: { x: number; y: number };
  /** EVE_ELECTRA 取 Y 分量特例 */
  scaleYAxis?: boolean;
  enabled: boolean;
}

/** m_fRadius × m_fScaleRadius × scale（X 分量；scaleYAxis → Y） */
export function collisionRadius(c: CollisionData): number {
  const s = c.scaleYAxis ? c.scale.y : c.scale.x;
  return c.m_fRadius * c.m_fScaleRadius * s;
}

export interface HitResult {
  hit: boolean;
  impactPoint?: Vec3;
}

/** 球 × 球：距離 ≤ r1+r2 → 命中，撞擊點 = 兩心連線中點 */
export function checkSphereToSphere(a: CollisionData, b: CollisionData): HitResult {
  if (!a.enabled || !b.enabled) return { hit: false };
  const ra = collisionRadius(a);
  const rb = collisionRadius(b);
  const dx = a.center.x - b.center.x;
  const dy = a.center.y - b.center.y;
  const dz = a.center.z - b.center.z;
  const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
  if (dist > ra + rb) return { hit: false };
  return {
    hit: true,
    impactPoint: {
      x: (a.center.x + b.center.x) / 2,
      y: (a.center.y + b.center.y) / 2,
      z: (a.center.z + b.center.z) / 2,
    },
  };
}

/** 線段 × 球（CT_LINE vs CT_SPHERE）：最近點距離 ≤ 球半徑 */
export function checkLineToSphere(line: CollisionData, sphere: CollisionData): HitResult {
  if (!line.enabled || !sphere.enabled) return { hit: false };
  const p = line.center;
  const q = line.end ?? line.center;
  const s = sphere.center;
  const r = collisionRadius(sphere);
  const pq = { x: q.x - p.x, y: q.y - p.y, z: q.z - p.z };
  const ps = { x: s.x - p.x, y: s.y - p.y, z: s.z - p.z };
  const len2 = pq.x * pq.x + pq.y * pq.y + pq.z * pq.z;
  let t = len2 > 0 ? (ps.x * pq.x + ps.y * pq.y + ps.z * pq.z) / len2 : 0;
  t = Math.max(0, Math.min(1, t));
  const closest = { x: p.x + pq.x * t, y: p.y + pq.y * t, z: p.z + pq.z * t };
  const dx = closest.x - s.x;
  const dy = closest.y - s.y;
  const dz = closest.z - s.z;
  if (Math.sqrt(dx * dx + dy * dy + dz * dz) > r) return { hit: false };
  return { hit: true, impactPoint: closest };
}

/** 通用 CollisionDataCheck（先做 guard check 由呼叫端把關；骨架：型別配對） */
export function collisionDataCheck(a: CollisionData, b: CollisionData): HitResult {
  if (!a.enabled || !b.enabled) return { hit: false };
  if (a.type === CT.CT_SPHERE && b.type === CT.CT_SPHERE) return checkSphereToSphere(a, b);
  if (a.type === CT.CT_LINE && b.type === CT.CT_SPHERE) return checkLineToSphere(a, b);
  if (a.type === CT.CT_SPHERE && b.type === CT.CT_LINE) return checkLineToSphere(b, a);
  if (a.type === CT.CT_LINE && b.type === CT.CT_LINE) {
    // 骨架：a 中點球 × b 線段近似（原版 D3DX 幾何，roadmap 補齊）
    const mid: Vec3 = {
      x: (a.center.x + (a.end?.x ?? a.center.x)) / 2,
      y: (a.center.y + (a.end?.y ?? a.center.y)) / 2,
      z: (a.center.z + (a.end?.z ?? a.center.z)) / 2,
    };
    const sph: CollisionData = {
      type: CT.CT_SPHERE, boneFrame: '', center: mid,
      m_fRadius: collisionRadius(a) + collisionRadius(b),
      m_fScaleRadius: 1, scale: { x: 1, y: 1 }, enabled: true,
    };
    return checkLineToSphere(b, sph);
  }
  return { hit: false };
}

// ---------------------------------------------------------------------------
// §2.1 兩個集合
// ---------------------------------------------------------------------------

export class UnitCollisionSets {
  /** 受擊盒（被別人的 attack 掃） */
  readonly hurtBoxes: CollisionData[] = [];
  /** 攻擊盒（weapon 列表裝備時 insert/erase） */
  readonly attackBoxes = new Map<string, CollisionData>();
  /** 副攻擊盒 */
  readonly subAttackBoxes = new Map<string, CollisionData>();
  /** 成對副攻擊盒集合（GetSubAttackListGetFromPair，:3266 第三層掃描） */
  readonly pairSubAttackLists: CollisionData[][] = [];

  addHurtBox(c: CollisionData): void {
    this.hurtBoxes.push(c);
  }

  /** X2GameUnit.cpp:5172/5184 裝備/卸下武器 */
  equipAttackBox(name: string, c: CollisionData): void {
    this.attackBoxes.set(name, c);
  }

  unequipAttackBox(name: string): void {
    this.attackBoxes.delete(name);
  }

  /** SetEnableAttackBox（cpp:1329；狀態表 ENABLE/DISABLE_ATTACK_BOX） */
  setEnableAttackBox(name: string, enable: boolean): void {
    const c = this.attackBoxes.get(name);
    if (c) c.enabled = enable;
  }
}

// ---------------------------------------------------------------------------
// §2.2 掃描：attack boxes vs defender hurt boxes
// ---------------------------------------------------------------------------

export interface ScanHit {
  attackBoxName: string;
  hurtIndex: number;
  impactPoint: Vec3;
}

/** 對每個啟用中的 attack box × defender 受擊盒 → 首個命中（含撞擊點） */
export function scanAttackOnDefender(
  attacker: UnitCollisionSets,
  defender: UnitCollisionSets,
): ScanHit | null {
  for (const [name, box] of attacker.attackBoxes) {
    if (!box.enabled) continue;
    for (let i = 0; i < defender.hurtBoxes.length; i++) {
      const r = collisionDataCheck(box, defender.hurtBoxes[i]);
      if (r.hit && r.impactPoint) {
        return { attackBoxName: name, hurtIndex: i, impactPoint: r.impactPoint };
      }
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// §2.2b CollisionDataCheckFromUnitToUnit（X2DamageManager.cpp:3256-3284）
// ---------------------------------------------------------------------------

export interface UnitScanResult {
  /** collType：命中方盒型別（CT_GUARD → 呼叫端 m_bGuard=true，:1442） */
  collType: CollisionType;
  impactPoint: Vec3;
}

/** 一層 attack set × defender set：首個命中（含撞擊點與 collType） */
function scanSet(
  attackSet: Iterable<CollisionData>,
  defenderSet: readonly CollisionData[],
): UnitScanResult | null {
  for (const box of attackSet) {
    if (!box.enabled) continue;
    for (const b of defenderSet) {
      // guard 盒以球近似（原版 CT_GUARD 幾何；collType 回報防守方型別）
      const probe: CollisionData =
        b.type === CT.CT_GUARD ? { ...b, type: CT.CT_SPHERE } : b;
      const r = collisionDataCheck(box, probe);
      if (r.hit && r.impactPoint) {
        return { collType: b.type, impactPoint: r.impactPoint };
      }
    }
  }
  return null;
}

/**
 * 三層 attack set 掃描（:3256-3284）：
 * ① GetAttackListSet vs defender set → ② GetSubAttackListSet →
 * ③ 逐個成對 sub-attack set；全空 → null。
 * defender set = GetCollisionListSet（受擊盒 + guard 盒）。
 */
export function collisionDataCheckFromUnitToUnit(
  attacker: UnitCollisionSets,
  defenderSet: readonly CollisionData[],
): UnitScanResult | null {
  const layer1 = scanSet(attacker.attackBoxes.values(), defenderSet);
  if (layer1) return layer1;
  const layer2 = scanSet(attacker.subAttackBoxes.values(), defenderSet);
  if (layer2) return layer2;
  for (const pairSet of attacker.pairSubAttackLists) {
    const layer3 = scanSet(pairSet, defenderSet);
    if (layer3) return layer3;
  }
  return null;
}

// ---------------------------------------------------------------------------
// §4 格擋
// ---------------------------------------------------------------------------

export interface GuardResult {
  guarded: boolean;
  hittedType?: HittedType;
  /** RT_GUARD（damage.ts RT） */
  react?: number;
  m_bGuard?: boolean;
}

/**
 * CheckCollisionGuard（KTDXCollision.h:2107）：guard 盒 vs 攻擊 →
 * GUARD react + HTD_GUARD_1/2（骨架假設：前向=GUARD_1、後向=GUARD_2）
 */
export function checkCollisionGuard(
  guardBox: CollisionData,
  attackData: CollisionData,
  attackerIsFront: boolean,
  rtGuard: number,
): GuardResult {
  if (!guardBox.enabled || guardBox.type !== CT.CT_GUARD) return { guarded: false };
  const r = collisionDataCheck(
    { ...guardBox, type: CT.CT_SPHERE },
    attackData,
  );
  if (!r.hit) return { guarded: false };
  return {
    guarded: true,
    hittedType: attackerIsFront ? HTD.HTD_GUARD_1 : HTD.HTD_GUARD_2,
    react: rtGuard,
    m_bGuard: true,
  };
}

// ---------------------------------------------------------------------------
// §3.2 DamageData（骨架欄位）
// ---------------------------------------------------------------------------

export interface DamageData {
  damageType: number;
  attackType: AttackType;
  hitType: number;
  reActType: number;
  /** 實際生效的反應（UnitToUnit :1298 先 = reActType，DamageReact 可改寫） */
  reActResult: number;
  m_bMeleeAttack: boolean;
  fDungeonRate: number;
  techPoint: number;
  damage: number;
  fHitAddMP: number;
  impactPoint: Vec3;
  m_bGuard: boolean;
  m_bPenetrate: boolean;
  m_bNoDamage: boolean;
  /** 同攻擊者對同 defender 再命中冷卻（lua HIT_GAP） */
  fHitGap: number;
  reacterType: ReacterType;
}

export function makeDamageData(over: Partial<DamageData> = {}): DamageData {
  return {
    damageType: 0,
    attackType: AT.AT_NORMAL,
    hitType: 0,
    reActType: 0,
    reActResult: 0,
    m_bMeleeAttack: true,
    fDungeonRate: 1,
    techPoint: 0,
    damage: 0,
    fHitAddMP: 6.0, // lua 預設（06 §10.4）
    impactPoint: { x: 0, y: 0, z: 0 },
    m_bGuard: false,
    m_bPenetrate: false,
    m_bNoDamage: false,
    fHitGap: 0,
    reacterType: REACTER.AT_UNIT,
    ...over,
  };
}
