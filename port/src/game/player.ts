/**
 * 整合層：可玩角色（linemap × physic × stateMachine × combo 接線）
 *
 * 把已完成的純邏輯模組接成單一 update：
 * - stateMachine（physics/04）：狀態切換/animTime/fStateTime
 * - physic（physics/02）：步 2/3/4/8 + 輸入→速度（walk/dash 雙幀/跳）
 * - linemap（physics/03）：landPosition 落地吸附、LINE_RADIUS=30
 * - combo（physics/07）：ComboZ1 決策鏈（0.27/0.4 硬編門檻）
 *
 * - 真狀態 id + 攻擊窗（roadmap 補齊）：ST_ATTACK_Z1/Z2 = ESSI_COMBO_Z1/Z2
 *   （X2GUElsword_SwordMan.h:8-24：ESSI_BASE=USI_END+1 哨兵、COMBO_Z1 為
 *   第10個遞增 → USI_END+11/+12 = 99/100）；攻擊判定窗 ATTACK_TIME0 直吃
 *   Elsword_SwordMan.lua（Z1 [0.1,0.2] :3715、Z2 [0.2,0.24] :3752），
 *   main 載入後 setAttackWindows 覆寫。
 *
 * 骨架偏離點：職業變體（ETK/ELK…）與 ESSI 全表未接（demo 僅 Z1/Z2 戰鬥態）；
 * 攻擊不接 DamageCheck（damage.ts 的管線待接進 attack 窗）。
 */

import { LineMap, LINE_RADIUS } from './linemap.js';
import {
  elswordPhysicParam,
  stepHorizontalDecay,
  stepVertical,
  stepHorizontalMove,
  stepVerticalMove,
  stepFootOnLine,
  inputWalk,
  inputDash,
  type PhysicParam,
} from './physic.js';
import { StateMachine, USI, USI_END } from './stateMachine.js';
import {
  evalComboStep, elswordComboRules, activeAttackWindows,
  type ComboChainRules, type AttackTimeWindow,
} from '../combat/combo.js';
import { UnitCollisionSets, CT, type CollisionData } from '../combat/collision.js';
import { HitGapTracker, RT } from '../combat/damage.js';
import { unitToUnit, makeUnitToUnitDamageData, type HitUnitRecord } from '../combat/unitToUnit.js';
import type { Dummy } from './dummy.js';
import { SkinAnim, makeAnimSet, makeAnimSetFromKac, bindStateAnim, XAP, type AnimSet } from '../render/skinAnim.js';
import type { KsmFile } from '../anim/ksm.js';

/**
 * ESSI_* 戰鬥狀態（X2GUElsword_SwordMan.h:8-24 ELSWORD_SWORDMAN_STATE_ID：
 * ESSI_BASE = USI_END+1 為哨兵；其後枚舉遞增，COMBO_Z1 為第10個 →
 * ST_ATTACK_Z1 = USI_END+11、Z2 = USI_END+12（=99/100）
 */
export const ST_ATTACK_Z1 = USI_END + 11;
export const ST_ATTACK_Z2 = USI_END + 12;

export interface PlayerInput {
  pureLeft: boolean;
  pureRight: boolean;
  /** 前幀 pure（dash 雙幀判定用） */
  pureBeforeLeft: boolean;
  pureBeforeRight: boolean;
  /** X：跳 */
  oneJump: boolean;
  /** Z：攻擊（連段 Z1→Z2） */
  oneAttack: boolean;
}

export function emptyPlayerInput(): PlayerInput {
  return {
    pureLeft: false, pureRight: false,
    pureBeforeLeft: false, pureBeforeRight: false,
    oneJump: false, oneAttack: false,
  };
}

export class Player {
  readonly map: LineMap;
  readonly physic: PhysicParam;
  readonly sm: StateMachine;
  readonly comboRules: ComboChainRules;
  pos = { x: -200, y: 0, z: 0 };
  isRight = true;
  bLandConnect = true;
  bFootOnLine = false;
  lineIndex = 0;
  /** 緩衝旗標（stateParam.bEventFlagList[0] 近似） */
  bufferFlag = false;
  /** 連段命中計數（demo HUD） */
  comboHits = 0;
  /** 前幀 pure 方向（dash 雙幀判定，呼叫端每幀回寫） */
  prevPureLeft = false;
  prevPureRight = false;
  /** 攻擊盒集合（physics/05 §2.1）+ HitGap 冷卻（06 §2） */
  readonly boxes = new UnitCollisionSets();
  readonly hitGap = new HitGapTracker();
  readonly attackerUID = 1;
  /** 隊伍（UnitToUnit ④ 隊伍過濾，06 §13）：demo 攻方=1、木樁=0 */
  readonly team = 1;
  /** 本次 DamageData 實例的 hitUnitList（⑥ dedup；窗口外清空 = 新實例） */
  private readonly hitList: HitUnitRecord[] = [];
  /** 攻擊窗（physics/07 §2.1：animTime 開區間） */
  /**
   * 攻擊判定窗（state → ATTACK_TIME0；預設 = lua 實測值，
   * main 的 Elsword_SwordMan.lua onReady 以 setAttackWindows 覆寫）
   */
  private attackWindows = new Map<number, AttackTimeWindow>([
    [ST_ATTACK_Z1, { start: 0.1, end: 0.2 }], // ESSI_COMBO_Z1.ATTACK_TIME0（lua:3715）
    [ST_ATTACK_Z2, { start: 0.2, end: 0.24 }], // ESSI_COMBO_Z2.ATTACK_TIME0（lua:3752）
  ]);

  /** lua ESSI_COMBO_*.ATTACK_TIME0 覆寫（真檔載入時呼叫） */
  setAttackWindows(wins: { state: number; window: AttackTimeWindow }[]): void {
    for (const w of wins) this.attackWindows.set(w.state, w.window);
  }
  /** 動畫播放實例（rendering/02，狀態→動畫綁定） */
  readonly anim = new SkinAnim();

  constructor(map: LineMap) {
    this.map = map;
    this.physic = elswordPhysicParam();
    this.sm = new StateMachine(USI.USI_WAIT);
    this.comboRules = elswordComboRules({
      Z2: ST_ATTACK_Z2, Z3: 0, Z4: 0, X2: 0, X3: 0, WAIT: USI.USI_WAIT,
    });
    this.anim.resetAnimSet(Player.buildAnimSets());
    this.bindAnimForState(USI.USI_WAIT);
  }

  /**
   * 狀態 → KAC set 名（真值表：Elsword_SwordMan.lua ESSI_* 實測 ——
   * WALK=Walk、JUMP_UP=JumpUp(LOOP)、JUMP_DOWN=JumpDown(LOOP)、
   * DASH=Dash(LOOP)、COMBO_Z1/Z2=ComboZ1/Z2(ONE_WAIT+TRANSITION=FALSE)；
   * ESSI_WAIT 無 ANIM_NAME 欄（lua :2944）→ 取 Wait_W0（武器待機1.67s LOOP）
   * 為視覺等價）。預設 = demo 合成名（真檔載入前）。
   */
  private animNames = {
    idle: 'Idle', walk: 'Walk', dash: 'Walk',
    jumpUp: 'Jump', jumpDown: 'Jump', atk1: 'Attack', atk2: 'Attack',
  };

  /**
   * 真檔動畫接線（rendering/02 §7）：7 態 → data033 Motion_Elsword.x KAC sets
   * → makeAnimSetFromKac（ticks→秒）。缺任一名 → 整批不用（留 demo 集）。
   */
  loadRealAnim(ksm: KsmFile): boolean {
    const want: [keyof Player['animNames'], string][] = [
      ['idle', 'Wait_W0'], ['walk', 'Walk'], ['dash', 'Dash'],
      ['jumpUp', 'JumpUp'], ['jumpDown', 'JumpDown'],
      ['atk1', 'ComboZ1'], ['atk2', 'ComboZ2'],
    ];
    const ac = ksm.ac;
    if (!ac) return false;
    const names = { ...this.animNames };
    const sets: AnimSet[] = [];
    for (const [slot, real] of want) {
      const found = ac.sets.find((s) => s.name === real);
      if (!found) return false;
      sets.push(makeAnimSetFromKac(found, ksm.frames));
      names[slot] = real;
    }
    this.animNames = names;
    this.anim.resetAnimSet(sets);
    this.bindAnimForState(this.state); // 重綁當前狀態（真名）
    return true;
  }

  /** 程序化示範動畫集（真檔載入前的 fallback — loadRealAnim 覆蓋） */
  private static buildAnimSets(): AnimSet[] {
    const q: [number, number, number, number] = [0, 0, 0, 1];
    const idle = makeAnimSet('Idle', 1.0, new Map([['root', [
      { time: 0, t: [0, 0, 0], q },
      { time: 0.5, t: [0, 1.5, 0], q },
      { time: 1.0, t: [0, 0, 0], q },
    ]]]));
    const walk = makeAnimSet('Walk', 0.5, new Map([['root', [
      { time: 0, t: [0, 0, 0], q },
      { time: 0.25, t: [0, 3, 0], q },
      { time: 0.5, t: [0, 0, 0], q },
    ]]]));
    const jump = makeAnimSet('Jump', 0.6, new Map([['root', [
      { time: 0, t: [0, 0, 0], q },
      { time: 0.3, t: [0, 4, 0], q },
      { time: 0.6, t: [0, 0, 0], q },
    ]]]));
    const attack = makeAnimSet('Attack', 0.45, new Map([['root', [
      { time: 0, t: [0, 0, 0], q },
      { time: 0.15, t: [6, 0, 0], q },
      { time: 0.45, t: [0, 0, 0], q },
    ]]]));
    return [idle, walk, jump, attack];
  }

  /**
   * 狀態→動畫綁定（rendering/02 §2 ANIM_NAME 流程；playType/TRANSITION =
   * Elsword_SwordMan.lua ESSI_* 真值 —— JUMP=LOOP、COMBO_Z=ONE_WAIT+硬切）
   */
  private bindAnimForState(state: number): void {
    switch (state) {
      case USI.USI_WAIT:
        bindStateAnim(this.anim, { animName: this.animNames.idle, playType: XAP.XAP_LOOP, transition: false });
        break;
      case USI.USI_WALK:
        bindStateAnim(this.anim, { animName: this.animNames.walk, playType: XAP.XAP_LOOP });
        break;
      case USI.USI_DASH:
        bindStateAnim(this.anim, { animName: this.animNames.dash, playType: XAP.XAP_LOOP });
        break;
      case USI.USI_JUMP_UP:
        bindStateAnim(this.anim, { animName: this.animNames.jumpUp, playType: XAP.XAP_LOOP });
        break;
      case USI.USI_JUMP_DOWN:
        bindStateAnim(this.anim, { animName: this.animNames.jumpDown, playType: XAP.XAP_LOOP });
        break;
      case ST_ATTACK_Z1:
        // ESSI_COMBO_Z1：XAP_ONE_WAIT + TRANSITION=FALSE（硬切）
        bindStateAnim(this.anim, { animName: this.animNames.atk1, playType: XAP.XAP_ONE_WAIT, transition: false });
        break;
      case ST_ATTACK_Z2:
        bindStateAnim(this.anim, { animName: this.animNames.atk2, playType: XAP.XAP_ONE_WAIT, transition: false });
        break;
      default:
        bindStateAnim(this.anim, { animName: this.animNames.idle, playType: XAP.XAP_LOOP, transition: false });
        break;
    }
  }

  get state(): number {
    return this.sm.currentState;
  }

  get animTime(): number {
    return this.sm.condition.fStateTime;
  }

  /** 零延遲本地切換（骨架：原版經 syncData 往返） */
  private changeState(target: number): void {
    if (target === this.sm.currentState) return;
    this.sm.stateChange(target);
    this.sm.doStateEndStart(this.sm.condition.stateChangeNum - 1);
    this.bindAnimForState(target);
  }

  private grounded(): boolean {
    return this.bLandConnect || this.bFootOnLine;
  }

  update(dt: number, input: PlayerInput): void {
    // RE_ATTACK：fHitGap/hitUnit 冷卻每幀遞減（X2GUUser.cpp:17293-17311）
    this.hitGap.tick(dt);
    const p = this.physic;
    const st = this.sm.currentState;

    // ── 戰鬥：連段鏈（physics/07 §2.3 決策鏈順序） ──
    if (st === ST_ATTACK_Z2) {
      // Z2 收尾（§8.1：animEnd → WAIT；本骨架無 Z3 進段）
      const d2 = evalComboStep(
        this.comboRules.z2, this.animTime,
        { oneZ: input.oneAttack, oneX: false, isAnimationEnd: this.animTime > 0.45 },
        false, { attack: 'oneZ' },
      );
      if (d2.stateChange !== undefined) this.changeState(d2.stateChange);
    } else if (st === ST_ATTACK_Z1) {
      const d = evalComboStep(
        this.comboRules.z1, this.animTime,
        { oneZ: input.oneAttack, oneX: false, isAnimationEnd: this.animTime > 0.45 },
        this.bufferFlag, { attack: 'oneZ' },
      );
      if (d.setBufferFlag) this.bufferFlag = true;
      if (d.clearBufferFlag) this.bufferFlag = false;
      if (d.stateChange !== undefined) {
        if (d.stateChange === ST_ATTACK_Z2) this.comboHits += 1;
        this.changeState(d.stateChange);
      }
    } else if (
      (st === USI.USI_WAIT || st === USI.USI_WALK || st === USI.USI_DASH)
      && input.oneAttack
    ) {
      this.bufferFlag = false;
      this.changeState(ST_ATTACK_Z1);
    }

    const inAttack = this.state === ST_ATTACK_Z1 || this.state === ST_ATTACK_Z2;

    // ── 移動狀態機（physics/03 §3 入口語意，簡化） ──
    if (!inAttack) {
      if (this.grounded()) {
        if (input.oneJump) {
          p.nowSpeed.y = p.fJumpSpeed;
          this.bLandConnect = false;
          this.bFootOnLine = false;
          this.changeState(USI.USI_JUMP_UP);
        } else if (
          inputDash(p, p.fRunSpeed, input.pureRight, input.pureBeforeRight)
          || inputDash(p, p.fRunSpeed, input.pureLeft, input.pureBeforeLeft)
        ) {
          this.isRight = input.pureRight;
          this.changeState(USI.USI_DASH);
        } else if (input.pureRight || input.pureLeft) {
          this.isRight = input.pureRight;
          inputWalk(p, p.fWalkSpeed);
          this.changeState(USI.USI_WALK);
        } else if (this.state === USI.USI_WALK || this.state === USI.USI_DASH) {
          this.changeState(USI.USI_WAIT);
        }
      } else {
        // 空中：無水平輸入維持；下降轉 JUMP_DOWN（physics/10 §4 語意）
        if (p.nowSpeed.y <= 0 && this.state === USI.USI_JUMP_UP) {
          this.changeState(USI.USI_JUMP_DOWN);
        }
      }
    } else {
      // 攻擊鎖定：水平衰減
      stepHorizontalDecay(p, dt);
    }

    // ── PhysicProcess 核心步驟（physics/02 §2） ──
    const wasWalk = this.state === USI.USI_WALK || this.state === USI.USI_DASH;
    if (!wasWalk) stepHorizontalDecay(p, dt);
    if (this.grounded()) p.nowSpeed.y = 0;
    stepVertical(p, {
      pos: this.pos, physic: p, water: { bUnderWater: false, m_fWaterHeight: -1e9, m_fBuoyancy: 0.6, m_fResistance: 0.8 },
      gravity: {
        bLandConnect: this.bLandConnect, m_bDisableGravity: false,
        m_bDisableGravityInScript: false, m_bRidingMachine: false,
      },
      dirVector: { x: this.isRight ? 1 : -1, y: 0, z: 0 },
      bIsRight: this.isRight, fSlowFactor: 1,
      bFootOnLine: this.bFootOnLine, landY: 0,
    }, dt);
    // 水平位移（dir = isRight）
    this.pos.x += (this.isRight ? 1 : -1) * p.nowSpeed.x * dt;
    // 垂直位移（上升被擋：頭頂平台 — 骨架以 landPosition 線下吸附代替）
    stepVerticalMove({
      pos: this.pos, physic: p, water: { bUnderWater: false, m_fWaterHeight: -1e9, m_fBuoyancy: 0.6, m_fResistance: 0.8 },
      gravity: {
        bLandConnect: this.bLandConnect, m_bDisableGravity: false,
        m_bDisableGravityInScript: false, m_bRidingMachine: false,
      },
      dirVector: { x: this.isRight ? 1 : -1, y: 0, z: 0 },
      bIsRight: this.isRight, fSlowFactor: 1,
      bFootOnLine: this.bFootOnLine, landY: 0,
    }, dt, true);

    // ── 落地判定（步 11 簡化：landPosition 半徑內 + 下落） ──
    const land = this.map.landPosition([this.pos.x, this.pos.y, this.pos.z]);
    const landY = land ? land.pos[1] : 0;
    if (land && p.nowSpeed.y <= 0 && this.pos.y - landY <= LINE_RADIUS) {
      const wasAir = !this.bLandConnect;
      this.pos.y = landY;
      p.nowSpeed.y = 0;
      p.fDownAccel = 0;
      this.bLandConnect = true;
      this.lineIndex = land.lineIndex;
      if (wasAir && !inAttack) this.changeState(USI.USI_JUMP_LANDING);
    }
    if (!this.bLandConnect && this.map.landPosition([this.pos.x, this.pos.y, this.pos.z]) === null) {
      this.bLandConnect = false;
    }

    // 步 14 腳踏線
    const footState = {
      pos: this.pos, physic: p,
      water: { bUnderWater: false, m_fWaterHeight: -1e9, m_fBuoyancy: 0.6, m_fResistance: 0.8 },
      gravity: { bLandConnect: this.bLandConnect, m_bDisableGravity: false, m_bDisableGravityInScript: false, m_bRidingMachine: false },
      dirVector: { x: 1, y: 0, z: 0 }, bIsRight: this.isRight, fSlowFactor: 1,
      bFootOnLine: this.bFootOnLine, landY: land ? land.pos[1] : this.pos.y,
    };
    this.bFootOnLine = stepFootOnLine(footState);
    if (this.bFootOnLine) this.bLandConnect = true;

    // 著地後回到 WAIT（JUMP_LANDING 短暫）
    if (
      this.grounded() && p.nowSpeed.y === 0
      && (this.state === USI.USI_JUMP_LANDING || this.state === USI.USI_JUMP_DOWN)
      && this.animTime > 0.15
    ) {
      this.changeState(USI.USI_WAIT);
    }

    // ── 狀態幀推進（physics/04 §4：OnFrameMoveFuture → OnEventProcess） ──
    this.sm.doFrameMoveFuture(dt);
    // ── 動畫推進（rendering/02 §1 雙實例的 Now 側近似） ──
    this.anim.onFrameMove(dt);
  }

  /** demo：動畫 root 位移 → 盒位移 offset（rendering/02 §4.1 MotionOffset 語意） */
  get animOffsetY(): number {
    const pose = this.anim.evaluatePose().get('root');
    return pose ? pose.t[1] : 0;
  }

  /** 攻擊窗內掃描 dummy 受擊盒 → 命中結算（06 管線；每幀呼叫） */
  tryHit(dummy: Dummy): number | null {
    const st = this.state;
    if (st !== ST_ATTACK_Z1 && st !== ST_ATTACK_Z2) {
      this.hitList.length = 0; // 攻擊狀態進出 = 新 DamageData 實例
      return null;
    }
    const w = this.attackWindows.get(st);
    const wins = w ? activeAttackWindows([w], this.animTime) : [];
    if (wins.length === 0) {
      this.hitList.length = 0;
      return null;
    }
    // 同步攻擊盒到角色前方（骨架：矩陣鏈由呼叫端算世界座標）
    const front = this.isRight ? 45 : -45;
    const box: CollisionData = {
      type: CT.CT_SPHERE, boneFrame: 'weapon',
      center: { x: this.pos.x + front, y: this.pos.y + 50, z: this.pos.z },
      m_fRadius: 35, m_fScaleRadius: 1,
      scale: { x: 1, y: 1 }, enabled: true,
    };
    this.boxes.attackBoxes.set('z', box);
    // RE_ATTACK 語意（X2GUUser.cpp:17293-17311）：fHitGap 冷卻過 →
    // hitUnitList 該筆 erase → 可再擊（demo 的 hitUnit 與 HitGap 同源 0.35）
    if (this.hitGap.canHit(this.attackerUID, dummy.uid)) {
      const i = this.hitList.findIndex((h) => h.uid === dummy.uid);
      if (i >= 0) this.hitList.splice(i, 1);
    }
    // UnitToUnit 主迭代（06 §13：過濾器 → 三層掃描 → 命中骰 → DamageReact）
    const dd = makeUnitToUnitDamageData({
      reactType: RT.RT_SMALL_DAMAGE,
      fHitGap: 0.35, // lua HIT_GAP 近似（與 hitGap.onHit 同值）
    });
    const applied: { dmg: number | null } = { dmg: null };
    const res = unitToUnit({
      damageData: dd,
      attacker: {
        uid: this.attackerUID,
        team: this.team,
        isUser: true,
        boxes: this.boxes,
      },
      defenders: [{
        uid: dummy.uid,
        team: dummy.team,
        dead: dummy.hp <= 0,
        grapplingMe: null,
        boxes: dummy.boxes.hurtBoxes,
      }],
      hitUnitList: this.hitList,
      roll: Math.random,
      damageReact: () => {
        // pDefender->DamageReact（:1482）：demo 以 applyHit 落扣血/爆擊後乘算
        applied.dmg = dummy.applyHit(this.hitGap, this.attackerUID, {
          physicAttack: 300,
          powerRate: 1.0,
          attackerLevel: 30,
          roll: Math.random,
          criticalRate: 0.1,
        });
      },
    });
    if (!res.hit) return null;
    return applied.dmg;
  }
}
