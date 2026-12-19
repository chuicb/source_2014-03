/**
 * XSkinMesh 動畫播放核心（狀態→動畫綁定 · 雙軌混合 · 播放型 · 速度鏈 · XET）
 *
 * 規格：docs/rendering/02-xskinmesh-anim.md
 * - §1 裝置資源 vs 播放實例（GetCloneAC/BuildCloneFrameStructure、
 *   雙實例 Future/Now、XAS_STOP/PLAYING/WAIT、XAP_LOOP/ONE/ONE_WAIT）
 * - §2 狀態→動畫綁定（X2GUUser.cpp:13374-13447：ANIM_NAME/PLAY_TYPE/
 *   TRANSITION/ANIM_START_TIME/ANIM_SPEED；TRANSITION==false → 硬切）
 * - §3 ChangeAnim 雙軌輪替 + 混合時長規則（KTDGXSkinAnim.cpp:1116-1166、
 *   :1247-1274：0→max/10、否則 max(f, max/20)、無 XET→max/10、下限 0.03s）
 * - §4 OnFrameMove 播放結束（cpp:758：curr > max−trans →
 *   LOOP 重播/ONE 停末幀/ONE_WAIT 凍結）+ UpdateAnimationFrame（h:381）
 * - §4.1 GetNowAnimationTime = m_fAnimCurrTime（事件窗時間基準，physics/07）
 * - §5 播放速度鏈（X2GUUser.cpp:26570→26681，SetPlaySpeed 重鍵軌速）
 * - §6 XET AniData（KTDXDeviceXET.h:73：fTransitionTime 來源 +
 *   GetAniTexture 時刻→貼圖）
 * - §8 WebGPU 對應：2 組 bone matrices + 交叉淡入（w=t/TransT）、
 *   currTime 自管 + keyframe 查找
 *
 * - §7 真檔接線（roadmap 補齊）：makeAnimSetFromKac 把 KAC 通道（_UnpackKeys
 *   已還原，assets/04 §3）轉 JointKey 鍵線（ticks → 秒，÷ticksPerSecond）；
 *   JointKey 擴 scale 欄 s（缺 = [1,1,1]，D3DX 軌道語意）；evaluatePose 輸出
 *   經 animEval.poseToLocals → evaluateWorld → computePalette → skinMesh
 *   （真實蒙皮矩陣）。JIGGLEBONE/MotionOffset 僅留欄位。
 *
 * 骨架偏離點：無（KAC→雙軌→蒙皮已接 —— demo 主角色 data033 Motion_Elsword.x）。
 */

import {
  setDuration, sampleVec3, sampleQuat, matDecomposeTRS,
} from '../anim/animEval.js';
import type { KacAnimationSet, KsmFrame } from '../anim/ksm.js';

// ---------------------------------------------------------------------------
// §1 播放型 / 狀態枚舉
// ---------------------------------------------------------------------------

export const XAP = {
  XAP_LOOP: 0,
  XAP_ONE: 1,
  XAP_ONE_WAIT: 2, // 預設（§2）
} as const;
export type AnimPlayType = (typeof XAP)[keyof typeof XAP];

export const XAS = {
  XAS_STOP: 0,
  XAS_PLAYING: 1,
  XAS_WAIT: 2,
} as const;
export type AnimState = (typeof XAS)[keyof typeof XAS];

// ---------------------------------------------------------------------------
// 鍵線資料（§8：keyframe 二分查找 + CPU 插值）
// ---------------------------------------------------------------------------

export interface JointKey {
  time: number;
  /** 位移（root motion 由此讀，§4.1 m_MotionOffset） */
  t: [number, number, number];
  /** 四元數 (x,y,z,w) */
  q: [number, number, number, number];
  /** 縮放（KAC scales 通道；缺 = [1,1,1] —— D3DX 軌道語意） */
  s?: [number, number, number];
}

export interface AnimSet {
  name: string;
  /** = pAS->GetPeriod() → m_fAnimMaxTime */
  maxTime: number;
  /** joint 名 → 排序鍵線 */
  joints: Map<string, JointKey[]>;
}

export function makeAnimSet(name: string, maxTime: number, joints: Map<string, JointKey[]>): AnimSet {
  for (const keys of joints.values()) keys.sort((a, b) => a.time - b.time);
  return { name, maxTime, joints };
}

/**
 * KAC set → AnimSet（§7 真檔接線）：
 * - 時間單位：key time 為 ticks（實測 ticksPerSecond=4800）→ 秒（÷ tps），
 *   maxTime = setDuration/tps —— 與 SkinAnim 的 dt 秒推進一致
 * - 有軌 frame：三通道 key 時間聯集 → 每時刻 sampleVec3/sampleQuat/scales
 *   （動畫軌覆蓋 rest，D3DX 語意）
 * - 無軌 frame：rest 矩陣分解單鍵（poseToLocals 同名回退 fr.matrix 等價）
 */
export function makeAnimSetFromKac(set: KacAnimationSet, frames: KsmFrame[]): AnimSet {
  const tps = set.ticksPerSecond > 0 ? set.ticksPerSecond : 4800;
  const byFrame = new Map<number, (typeof set.animations)[number]>();
  for (const a of set.animations) byFrame.set(a.frameIndex, a);
  const joints = new Map<string, JointKey[]>();
  frames.forEach((fr, i) => {
    const name = fr.name ?? `frame${i}`;
    const anim = byFrame.get(i);
    if (!anim) {
      const d = matDecomposeTRS(Float32Array.from(fr.matrix));
      joints.set(name, [{ time: 0, t: d.t, q: d.q, s: d.s }]);
      return;
    }
    const times = new Set<number>();
    for (const arr of [anim.scales, anim.translations, anim.rotations]) {
      for (const k of arr) times.add(k.time);
    }
    const sorted = [...times].sort((a, b) => a - b);
    if (sorted.length === 0) {
      const d = matDecomposeTRS(Float32Array.from(fr.matrix));
      joints.set(name, [{ time: 0, t: d.t, q: d.q, s: d.s }]);
      return;
    }
    joints.set(name, sorted.map((tk) => ({
      time: tk / tps,
      t: sampleVec3(anim.translations, tk, [0, 0, 0]),
      q: sampleQuat(anim.rotations, tk, [0, 0, 0, 1]),
      s: sampleVec3(anim.scales, tk, [1, 1, 1]),
    })));
  });
  return makeAnimSet(set.name ?? 'anim', setDuration(set) / tps, joints);
}

function lerp(a: number, b: number, w: number): number {
  return a + (b - a) * w;
}

function nlerp(
  a: [number, number, number, number],
  b: [number, number, number, number],
  w: number,
): [number, number, number, number] {
  // 最短路徑
  const dot = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
  const s = dot < 0 ? -1 : 1;
  const o: [number, number, number, number] = [
    lerp(a[0], b[0] * s, w), lerp(a[1], b[1] * s, w),
    lerp(a[2], b[2] * s, w), lerp(a[3], b[3] * s, w),
  ];
  const len = Math.hypot(o[0], o[1], o[2], o[3]) || 1;
  return [o[0] / len, o[1] / len, o[2] / len, o[3] / len];
}

/** 單一鍵線在 t 的姿勢（二分查找端點 + 線性/nlerp） */
export function evalJoint(keys: JointKey[], time: number): JointKey {
  if (keys.length === 0) return { time: 0, t: [0, 0, 0], q: [0, 0, 0, 1], s: [1, 1, 1] };
  if (time <= keys[0].time) return keys[0];
  const last = keys[keys.length - 1];
  if (time >= last.time) return last;
  let lo = 0;
  let hi = keys.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (keys[mid].time <= time) lo = mid;
    else hi = mid;
  }
  const a = keys[lo];
  const b = keys[hi];
  const span = b.time - a.time || 1;
  const w = (time - a.time) / span;
  const sa = a.s ?? [1, 1, 1];
  const sb = b.s ?? [1, 1, 1];
  return {
    time,
    t: [lerp(a.t[0], b.t[0], w), lerp(a.t[1], b.t[1], w), lerp(a.t[2], b.t[2], w)],
    q: nlerp(a.q, b.q, w),
    s: [lerp(sa[0], sb[0], w), lerp(sa[1], sb[1], w), lerp(sa[2], sb[2], w)],
  };
}

// ---------------------------------------------------------------------------
// §3 混合時長規則（純函式）
// ---------------------------------------------------------------------------

export function computeTransitionTime(
  maxTime: number,
  xetTransition?: number, // AniData.fTransitionTime；undefined = 無 XET
): number {
  let t: number;
  if (xetTransition === undefined) t = maxTime / 10;
  else if (xetTransition === 0) t = maxTime / 10;
  else t = Math.max(xetTransition, maxTime / 20);
  return Math.max(t, 0.03); // FIX_SKIN_ANIM_ONE_WAIT_BUG 下限
}

// ---------------------------------------------------------------------------
// §6 XET AniData（時刻 → 貼圖）
// ---------------------------------------------------------------------------

export interface TexChangeEvent {
  time: number;
  texName: string;
}

export class AniData {
  aniName: string;
  fTransitionTime: number;
  fAniMaxTime: number;
  private events: TexChangeEvent[] = [];

  constructor(aniName: string, fTransitionTime: number, fAniMaxTime: number) {
    this.aniName = aniName;
    this.fTransitionTime = fTransitionTime;
    this.fAniMaxTime = fAniMaxTime;
  }

  addTexChange(time: number, texName: string): void {
    this.events.push({ time, texName });
    this.events.sort((a, b) => a.time - b.time);
  }

  /** GetAniTexture：aniTime 前最後一個事件的貼圖；無事件 → null */
  getAniTexture(aniTime: number): string | null {
    let cur: string | null = null;
    for (const e of this.events) {
      if (e.time <= aniTime) cur = e.texName;
      else break;
    }
    return cur;
  }
}

// ---------------------------------------------------------------------------
// §1 播放實例（CKTDGXSkinAnim 骨架：雙軌 + 混合 + 播放型 + 速度）
// ---------------------------------------------------------------------------

export interface Track {
  set: AnimSet | null;
  enabled: boolean;
  /** 軌時間位置（GetTrackDesc.Position） */
  position: number;
  /** KeyTrackSpeed（SetPlaySpeed 重鍵） */
  speed: number;
  weight: number;
}

function emptyTrack(): Track {
  return { set: null, enabled: false, position: 0, speed: 1, weight: 0 };
}

export class SkinAnim {
  /** m_vAnimSetList（序）+ m_mAnimSetList（名→set），ResetAnimSet（:1308） */
  private setList: AnimSet[] = [];
  private setMap = new Map<string, AnimSet>();
  private track0 = emptyTrack();
  private track1 = emptyTrack();
  nowTrack = 0;
  state: AnimState = XAS.XAS_STOP;
  playType: AnimPlayType = XAP.XAP_ONE_WAIT;
  /** m_fAnimMaxTime */
  maxTime = 0;
  /** m_fAnimCurrTime（GetNowAnimationTime，§4.1） */
  currTime = 0;
  beforeTime = 0;
  /** m_fAnimGlobalTime */
  globalTime = 0;
  /** 混合剩餘（>0 時雙軌權重插值） */
  transitionLeft = 0;
  transitionTotal = 0;
  /** m_fPlaySpeed 基準（§5 速度鏈） */
  playSpeed = 1;
  /** NOW play count（XAP_LOOP 重播計數） */
  playCount = 0;
  /** XET 側車（§6）：aniName → AniData */
  private aniDataMap = new Map<string, AniData>();

  get track(): Track {
    return this.nowTrack === 0 ? this.track0 : this.track1;
  }

  private prevTrack(): Track {
    return this.nowTrack === 0 ? this.track1 : this.track0;
  }

  resetAnimSet(sets: AnimSet[]): void {
    this.setList = sets;
    this.setMap = new Map(sets.map((s) => [s.name, s]));
  }

  setAnimXET(list: AniData[]): void {
    this.aniDataMap = new Map(list.map((a) => [a.aniName, a]));
  }

  getAnimSet(name: string): AnimSet | null {
    return this.setMap.get(name) ?? null; // 找不到 → 不切（§3）
  }

  /** ChangeAnim（cpp:1116-1166）：雙軌輪替/硬切/混合時長規則 */
  changeAnim(name: string, transition: boolean, startTime = 0): boolean {
    const set = this.getAnimSet(name);
    if (!set) return false; // 名字錯 → 沿用舊動畫
    const next = this.nowTrack === 0 ? 1 : 0;
    const target = transition ? next : this.nowTrack; // 硬切：同軌替換
    const tgt = target === 0 ? this.track0 : this.track1;
    const old = target === 0 ? this.track1 : this.track0;
    const xet = this.aniDataMap.get(name);
    const transT = transition
      ? computeTransitionTime(set.maxTime, xet?.fTransitionTime)
      : 0.00001; // 硬切：實質瞬間（§3）
    if (transition) {
      old.enabled = true;
      old.speed = 0; // 淡出（KeyTrackSpeed(0)）
      old.weight = 1;
      tgt.speed = this.playSpeed;
      tgt.weight = 1;
    } else {
      old.enabled = false;
      old.weight = 0;
      tgt.speed = this.playSpeed;
      tgt.weight = 1;
    }
    tgt.set = set;
    tgt.enabled = true;
    tgt.position = startTime;
    this.nowTrack = target;
    this.maxTime = set.maxTime;
    this.currTime = startTime;
    this.transitionLeft = transT;
    this.transitionTotal = transT;
    return true;
  }

  /** Play（§2：ChangeAnim 成功後呼叫） */
  play(playType: AnimPlayType): void {
    this.playType = playType;
    this.state = XAS.XAS_PLAYING;
  }

  /** SetPlaySpeed（h:160）：只重鍵當前軌（淡出中的舊軌維持 KeyTrackSpeed(0)） */
  setPlaySpeed(f: number): void {
    this.playSpeed = f;
    this.track.speed = f;
  }

  /** §4 OnFrameMove（frameStop 閘由呼叫端把關） */
  onFrameMove(dt: number): void {
    if (this.state === XAS.XAS_STOP) return;
    if (this.state === XAS.XAS_WAIT) {
      // 凍結姿勢：0 時基刷新（§4）
      return;
    }
    // PLAYING：時間推進（§4.1 UpdateAnimationFrameStructure）
    const step = dt * this.track.speed;
    this.beforeTime = this.currTime;
    this.globalTime += dt;
    this.currTime += step;
    this.track.position = this.currTime;
    if (this.transitionLeft > 0) {
      this.transitionLeft = Math.max(0, this.transitionLeft - dt);
      const w = this.transitionTotal > 0 ? 1 - this.transitionLeft / this.transitionTotal : 1;
      // 交叉淡入：新軌 w、舊軌 1−w（§8）
      this.track.weight = w;
      this.prevTrack().weight = 1 - w;
      this.prevTrack().position += dt * this.prevTrack().speed;
    }
    // 播放結束（§4：curr > max − transition）
    const transT = this.transitionTotal;
    if (this.currTime > this.maxTime - transT) {
      switch (this.playType) {
        case XAP.XAP_LOOP: {
          const name = this.track.set?.name;
          this.playCount += 1;
          if (name) this.changeAnim(name, false, 0); // 同 set 重播
          this.state = XAS.XAS_PLAYING;
          break;
        }
        case XAP.XAP_ONE:
          this.state = XAS.XAS_STOP; // 停在末幀
          this.currTime = this.maxTime;
          break;
        case XAP.XAP_ONE_WAIT:
          this.state = XAS.XAS_WAIT; // 凍結
          this.currTime = this.maxTime;
          break;
        default:
          break;
      }
    }
  }

  /** IsAnimationEnd（h:188-225：curr + speed×dt > max − trans） */
  isAnimationEnd(dt: number): boolean {
    return this.currTime + dt * this.playSpeed > this.maxTime - this.transitionTotal;
  }

  getNowAnimationTime(): number {
    return this.currTime;
  }

  /** XET GetAniTexture（§6，ChangeAnim 尾段查側車） */
  getAniTexture(): string | null {
    const name = this.track.set?.name;
    if (!name) return null;
    return this.aniDataMap.get(name)?.getAniTexture(this.currTime) ?? null;
  }

  /** §8 姿勢求值：雙軌權重混合 → joint 名 → 姿勢 */
  evaluatePose(): Map<string, JointKey> {
    const out = new Map<string, JointKey>();
    const a = this.track;
    const b = this.prevTrack();
    const blend = this.transitionLeft > 0 && b.enabled && b.set;
    if (a.set) {
      for (const [j, keys] of a.set.joints) {
        const pa = evalJoint(keys, a.position);
        if (blend && b.set) {
          const pb = evalJoint(b.set.joints.get(j) ?? keys, b.position);
          const w = a.weight;
          const sa = pa.s ?? [1, 1, 1];
          const sb = pb.s ?? [1, 1, 1];
          out.set(j, {
            time: pa.time,
            t: [
              lerp(pb.t[0], pa.t[0], w), lerp(pb.t[1], pa.t[1], w), lerp(pb.t[2], pa.t[2], w),
            ],
            q: nlerp(pb.q, pa.q, w),
            s: [lerp(sb[0], sa[0], w), lerp(sb[1], sa[1], w), lerp(sb[2], sa[2], w)],
          });
        } else {
          out.set(j, pa);
        }
      }
    }
    return out;
  }
}

// ---------------------------------------------------------------------------
// §2 狀態→動畫綁定（CommonStateStartFuture :13411-13447 骨架）
// ---------------------------------------------------------------------------

export interface StateAnimBinding {
  animName: string;
  playType?: AnimPlayType; // 預設 XAP_ONE_WAIT
  transition?: boolean; // 預設 true
  startTime?: number;
  animSpeed?: number;
}

/**
 * 狀態表 ANIM_NAME 流程：TRANSITION==false / direct → 硬切；否則混合；
 * 成功 → Play(playType)
 */
export function bindStateAnim(
  anim: SkinAnim,
  binding: StateAnimBinding | null,
  opts: { directChange?: boolean; transitionChange?: boolean } = {},
): boolean {
  if (!binding) return false;
  const useTransition = (opts.transitionChange ?? true)
    && (binding.transition ?? true)
    && !opts.directChange;
  const ok = anim.changeAnim(binding.animName, useTransition, binding.startTime ?? 0);
  if (ok) {
    anim.play(binding.playType ?? XAP.XAP_ONE_WAIT);
    if (binding.animSpeed !== undefined) anim.setPlaySpeed(binding.animSpeed);
  }
  return ok;
}
