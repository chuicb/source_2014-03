# 物理 05 — 碰撞與傷害（Collision & Damage）

> 對應原始碼：`KTDXLIB/KTDXCollision.h`（2154 行）、`X2Lib/X2DamageManager.{h,cpp}`、
> `X2Lib/X2DamageEffect.{h,cpp}`、`X2Lib/X2GameUnit.{h,cpp}`。

## 1. 基礎碰撞原語（KTDXCollision.h）

### 1.1 CollisionData

- 型別：`CT_LINE / CT_SPHERE / CT_GUARD`。
- 綁定 **骨骼幀名**（`LineEnd` 成對）、偏移矩陣、
  `m_fRadius * m_fScaleRadius * 分解後的 scale`
  （一般取 X 分量；**EVE_ELECTRA 取 Y** —— 特例）。
- 矩陣鏈：`offset * transform * base`。

### 1.2 檢查 API

- `CollisionDataCheck` 重載：list×list、list×set、set×set、單體；
  回傳撞擊點（impact point）、先做 guard check。
- 光線：`D3DXIntersect` rays、`RayToPlane`。
- `CheckCollisionGuard`（h:2107）。

## 2. 戰鬥碰撞接線

### 2.1 兩個集合（X2GameUnit.h:3759–3764）

```cpp
m_CollisionListSet   // 受擊盒（hurt boxes）——被別人的 attack 掃
m_AttackListSet      // 攻擊盒（attack boxes）—— weapon 列表在裝備時 insert/erase
m_SubAttackListSet   // 副攻擊盒
```

- 武器盒的增刪：`X2GameUnit.cpp:5172 / 5184`（裝備/卸下武器時）。
- `SetEnableAttackBox(name, bool)`：按名字開關單個攻擊盒（cpp:1329）——
  狀態表的 `ENABLE/DISABLE_ATTACK_BOX` 就是驅動它。

### 2.2 傷害效果側掃描（CX2DamageEffect.cpp OnFrameMove）

| 位置 | 對象 |
|------|------|
| 2783 | 使用者單位 `GetCollisionListSet()` |
| 2844 | NPC |
| 2926 / 3029 | 其他單位型別 |
| 4242 | absorb（吸收判定） |

流程：傷害效果的 `CollisionData` vs 目標單位受擊盒 → 命中即組 `DamageData`
（含撞擊點）→ 進入傷害結算。

## 3. 傷害資料（X2DamageManager.h）

### 3.1 主要枚舉（行號 = h 檔）

- `DAMAGE_TRIGGER_TYPE`（:32）
- `DAMAGE_TYPE`（:58）：`DT_PHYSIC / DT_MAGIC / DT_MIX / DT_WEAPON_* / DT_BUFF`
- `ATTACK_TYPE`（:96）：`AT_NORMAL / AT_SPECIAL`
- `HIT_TYPE`（:114）—— 選音效用
- `HITTED_TYPE`（:137）：含 `GUARD_1 / GUARD_2`
- `REACT_TYPE`（:197）：
  `NO_DAMAGE, SMALL/BIG_DAMAGE, DOWN, UP, FLY, REVENGE, DUMMY, GROGGY, GUARD,
  SENSOR, CREATE_DAMAGE_EFFECT, CREATE_EFFECT_SET, GRAPPLE, THROW, BOUNDING,
  DRAG_UP, REFLECT, FLIP_SAME_DIR, ABSORB_MAGIC, AVOIDANCE, FLIP_DIFF_DIR(_DUMMY)`
- `REACTER_TYPE`（:248）：`AT_UNIT / AT_EFFECT / AT_MESH / AT_MANUAL_COLLISION_DATA`
- `DAMAGE_AREA_TYPE`（:495）
- `EXTRA_DAMAGE_TYPE`（:248 區段）：Poison/Fire/Curse/Slow/Lightning/…

### 3.2 DamageData（h:872–1000）

```
damageType / attackType
optrAttackerGameUnit, hAttackerEffect, pCollisionData
hitType, reActType / reActResult
m_bMeleeAttack, drain flags, fDungeonRate, techPoint, damage
m_vecBuffFactorPtr
4× ExtraDamageData（ExtraDamagePack 同源）
attackerGet, backSpeed, fForceDownValue, fGroggyTime, fHitAddMP
fStopTimeAtt / fStopTimeDef
camera shake, hitUnitList, impactPoint, defenderType
m_bGuard, create-damage-effect 名稱, m_bPenetrate
DamageLineGroup / DamageLineDistance
m_bFlipDirOnHit, m_bNoDamage, drain/critical/no-buff flags
```

- `ExtraDamagePack`（X2GameUnit.h:593）在單位側持有 6+ 個
  `ExtraDamageData`（Poison/Fire/Curse/Slow/Lightning/ReverseLeftRight…），
  計時器在 `CX2GameUnit::OnFrameMove` 處理。

## 4. 防禦與格擋

- `StateParam.fGuardDefence`、guard 前後向預設值（physics/04 §2.1）。
- `CheckCollisionGuard`（KTDXCollision.h:2107）→ `REACT_TYPE.GUARD`、
  `HITTED_TYPE.GUARD_1/2`、`m_bGuard`（DamageData）。

## 5. 待辦（重要）

- [x] ~~`ProcessGroupDamageData` 函式體~~ → 已讀（X2GameUnit.cpp:14643），記錄於 [06-damage-pipeline](06-damage-pipeline.md) §2。
- [x] ~~傷害套用流程~~ → [06-damage-pipeline](06-damage-pipeline.md)（DamageCheck→DamageReact→GetFinalDamage→扣血）。
