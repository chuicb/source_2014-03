/**
 * 訓練木樁（demo 整合：collision 兩集合 + damage 管線的受方）
 *
 * - hurt box 走 UnitCollisionSets（physics/05 §2.1）
 * - 受擊：HitGapTracker 冷卻（physics/06 §2）→ getFinalDamage（§4）
 *   → damageReactPost（§3.2/§10）→ 扣 HP
 * - 受擊閃爍計時（純 HUD/視覺，無渲染依賴）
 */

import { UnitCollisionSets, type CollisionData } from '../combat/collision.js';
import { CT } from '../combat/collision.js';
import {
  getFinalDamage,
  damageReactPost,
  HitGapTracker,
  DT,
  GT,
} from '../combat/damage.js';

export class Dummy {
  readonly uid: number;
  /** 隊伍（UnitToUnit ④）：demo 受方=0（攻方 player=1 → 敵隊可命中） */
  readonly team = 0;
  readonly boxes = new UnitCollisionSets();
  hp: number;
  maxHp: number;
  pos: { x: number; y: number; z: number };
  /** 受擊閃爍剩餘幀（HUD 用） */
  hitFlash = 0;
  /** 累計受擊次數 */
  hitCount = 0;
  /** 受擊管線回傳的最後一次傷害（HUD 顯示） */
  lastDamage = 0;

  constructor(uid: number, pos: { x: number; y: number; z: number }, hp = 1000) {
    this.uid = uid;
    this.pos = { ...pos };
    this.hp = hp;
    this.maxHp = hp;
    const hurt: CollisionData = {
      type: CT.CT_SPHERE, boneFrame: 'Bip01_Spine',
      center: { ...pos, y: pos.y + 50 },
      m_fRadius: 45, m_fScaleRadius: 1,
      scale: { x: 1, y: 1 }, enabled: true,
    };
    this.boxes.addHurtBox(hurt);
  }

  /** 橫移（demo：AI 驅動）— 同步 hurt box 中心（ctor 只設一次） */
  moveTo(x: number, z: number): void {
    this.pos.x = x;
    this.pos.z = z;
    const hb = this.boxes.hurtBoxes[0];
    if (hb) {
      hb.center.x = x;
      hb.center.z = z;
    }
  }

  update(dt: number): void {
    if (this.hitFlash > 0) this.hitFlash -= dt;
  }

  /** 攻擊方一次命中結算（06 管線骨架：§4 公式 → §3.2 後乘算 → 扣血） */
  applyHit(
    hitGap: HitGapTracker,
    attackerUID: number,
    opts: {
      physicAttack: number;
      powerRate: number;
      attackerLevel: number;
      roll: () => number;
      criticalRate?: number;
    },
  ): number | null {
    if (!hitGap.canHit(attackerUID, this.uid)) return null;
    // 防禦方基礎（demo 常數）
    const dmg = getFinalDamage({
      damageType: DT.DT_PHYSIC,
      gameType: GT.GT_DUNGEON,
      attackerLevel: opts.attackerLevel,
      physicAttack: opts.physicAttack,
      magicAttack: 0,
      physicDefence: 100,
      magicDefence: 0,
      lvFactor: 1,
      powerRate: opts.powerRate,
    });
    const post = damageReactPost({
      finalDamage: dmg,
      criticalRate: opts.criticalRate ?? 0.1,
      criticalValue: 1.5,
      criticalDefence: 1,
      roll: opts.roll,
    });
    hitGap.onHit(attackerUID, this.uid, 0.35); // lua HIT_GAP 近似
    this.hp = Math.max(0, this.hp - post.damage);
    this.hitFlash = 0.15;
    this.hitCount += 1;
    this.lastDamage = post.damage;
    return post.damage;
  }
}
