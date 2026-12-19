/**
 * 追蹤相機 —— CKTDGCamera 均速追蹤的直譯
 *
 * 規格：docs/physics/10-ai-path-camera.md §5.5
 *   - SetTracking（KTDXLIB/KTDGCamera.cpp:268）：
 *       Time == 0 → 瞬移（snap）；否則 m_Track = (target − eye) / Time（線性速度）
 *   - UpdateCamera（KTDGCamera.cpp:183-267）：
 *       每幀 MoveRel(m_Track × dt)，m_fTrackTime 遞減；追蹤期滿停在目標
 *   - 震動/衝擊（UpdateCameraShake :406 / UpdateCameraImpact :664）與
 *     UpsideDown/D3DXMatrixLookAtLH 由渲染層後續補（roadmap：physics/10 §6）
 *
 * 座標系：與原版一致的左手系（LookAtLH），y-up；單位 = 原版 world 單位。
 *
 * ⑪ shake 補完（roadmap physics/10 §6；KTDGCamera.cpp:327-664 直譯）：
 *   - 一 direction crash：Down/UpCrashCamera(:327/:336) —— gap 遞增 +
 *     speed 遞增 accel、每幀 MoveRel/LookAtRel(gap)、gap 越界歸零（:406-447）
 *   - 雙向：ShakeUpDown/ShakeLeftRight(:346/:387) —— time 遞減、每 timeGap
 *     正負翻轉位移；NoReset 只設 gap+time（timeGap 沿用舊值 → 高頻交替）
 *   - random：ShakeRandom(:627) —— eye/lookCount 各自倒數、每輪取
 *     up×R(-1,1)+right×R(-1,1) 正規化方向 × range 新目標、speed 推進、
 *     count 耗盡 → 位移歸零（自復位）；fixedLook → look 跟 eye
 *   - GetRightVec(h:164)：up(0,1,0) × normalize(lookAt−eye)（不正規化）
 *   - 順序：UpdateCamera 先 track 再 UpdateCameraShake(:183-243) →
 *     本類 update() 同序（tracking 後 applyShake）
 *   - 位移為持久性（MoveRel 直改 eye/lookAt，無基準回復）——遊戲靠
 *     SetTracking/UpdateViewTransform 重新對準；demo 每 2s setTracking 同效
 */

export type Vec3 = readonly [number, number, number];

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const addv = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];

export class TrackingCamera {
  eye: Vec3;
  lookAt: Vec3;
  /** 每秒速度（原版 m_Track / lookAt-track 分開，見 KTDGCamera SetTracking） */
  private eyeVel: Vec3 = [0, 0, 0];
  private lookVel: Vec3 = [0, 0, 0];
  private eyeTime = 0;
  private lookTime = 0;

  // ===== shake 狀態（KTDGCamera.cpp 欄位對位；:13-23 ctor 初始化） =====
  /** crash gap（<=0 條件 + accel≠0 才跑，:409） */
  private downGap = 0; private downSpeed = 0; private downAccel = 0;
  private upGap = 0; private upSpeed = 0; private upAccel = 0;
  private upDownGap = 0; private upDownTime = 0;
  private upDownTimeGap = 0; private upDownTimeGapInit = 0;
  private upDownPositive = false;
  private leftGap = 0; private leftSpeed = 0; private leftAccel = 0;
  private rightGap = 0; private rightSpeed = 0; private rightAccel = 0;
  private leftRightGap = 0; private leftRightTime = 0;
  private leftRightTimeGap = 0; private leftRightTimeGapInit = 0;
  private leftRightPositive = false;
  /** random shake（h:44 RandomCameraShakeData） */
  private rnd = {
    fixedLook: false,
    eyeCount: 0,
    eyeSpeedMin: 0, eyeSpeedMax: 0, eyeRangeMin: 0, eyeRangeMax: 0,
    eyeMove: [0, 0, 0] as [number, number, number],
    eyeDir: [0, 0, 0] as [number, number, number],
    eyeTimeLeft: 0, eyeSpeed: 0,
    lookCount: 0,
    lookSpeedMin: 0, lookSpeedMax: 0, lookRangeMin: 0, lookRangeMax: 0,
    lookMove: [0, 0, 0] as [number, number, number],
    lookDir: [0, 0, 0] as [number, number, number],
    lookTimeLeft: 0, lookSpeed: 0,
  };

  constructor(eye: Vec3 = [0, 0, -500], lookAt: Vec3 = [0, 0, 0]) {
    this.eye = eye;
    this.lookAt = lookAt;
  }

  // ===== shake 觸發（CameraSink 九型；KTDGCamera.cpp:327-404 設定器） =====

  /** DECT_DOWN（X2EffectSet :1703 派發） */
  downCrash(speed: number, accel: number): void {
    this.downGap = 0; this.downSpeed = speed; this.downAccel = accel; // :327
  }
  /** DECT_UP（:1697） */
  upCrash(speed: number, accel: number): void {
    this.upGap = 0; this.upSpeed = speed; this.upAccel = accel; // :336
  }
  /** DECT_UP_DOWN → ShakeUpDown(gap, time, 0.05)（:1708、:346） */
  upDown(gap: number, time: number, timeGap: number): void {
    this.upDownGap = gap; this.upDownTime = time;
    this.upDownTimeGap = timeGap; this.upDownTimeGapInit = timeGap;
    this.upDownPositive = false;
  }
  /** DECT_UP_DOWN_NO_RESET（:1713、:364：timeGap 不設 → 沿用舊值/0） */
  upDownNoReset(gap: number, time: number): void {
    this.upDownGap = gap; this.upDownTime = time;
  }
  /** DECT_LEFT（:1718） */
  leftCrash(speed: number, accel: number): void {
    this.leftGap = 0; this.leftSpeed = speed; this.leftAccel = accel; // :375
  }
  /** DECT_RIGHT（:1723） */
  rightCrash(speed: number, accel: number): void {
    this.rightGap = 0; this.rightSpeed = speed; this.rightAccel = accel; // :386
  }
  /** DECT_LEFT_RIGHT → ShakeLeftRight(gap, time, 0.05)（:1728、:387） */
  leftRight(gap: number, time: number, timeGap: number): void {
    this.leftRightGap = gap; this.leftRightTime = time;
    this.leftRightTimeGapInit = timeGap; this.leftRightTimeGap = timeGap;
    this.leftRightPositive = false;
  }
  /** DECT_LEFT_RIGHT_NO_RESET（:1733、:405） */
  leftRightNoReset(gap: number, time: number): void {
    this.leftRightGap = gap; this.leftRightTime = time;
  }
  /** DECT_RANDOM → ShakeRandom（:1738、:627-663） */
  random(
    eyeCount: number, eyeSpeedMin: number, eyeSpeedMax: number,
    eyeRangeMin: number, eyeRangeMax: number,
    lookCount: number, lookSpeedMin: number, lookSpeedMax: number,
    lookRangeMin: number, lookRangeMax: number,
    fixedLook: boolean,
  ): void {
    const r = this.rnd;
    r.fixedLook = fixedLook;
    r.eyeCount = eyeCount;
    r.eyeSpeedMin = eyeSpeedMin; r.eyeSpeedMax = eyeSpeedMax;
    r.eyeRangeMin = eyeRangeMin; r.eyeRangeMax = eyeRangeMax;
    r.eyeMove = [0, 0, 0]; r.eyeDir = [0, 0, 0];
    r.eyeTimeLeft = 0; r.eyeSpeed = 0;
    r.lookCount = lookCount;
    r.lookSpeedMin = lookSpeedMin; r.lookSpeedMax = lookSpeedMax;
    r.lookRangeMin = lookRangeMin; r.lookRangeMax = lookRangeMax;
    r.lookMove = [0, 0, 0]; r.lookDir = [0, 0, 0];
    r.lookTimeLeft = 0; r.lookSpeed = 0;
  }

  // ===== shake 逐幀（UpdateCameraShake :406-624；update() 尾段呼叫） =====

  private shakeRand(min: number, max: number): number {
    return min + (max - min) * Math.random(); // RandomFloat 對位
  }

  /** GetRightVec h:164：up × normalize(lookAt−eye)（C++ 不正規化 right） */
  private rightVec(): [number, number, number] {
    const look = norm(sub(this.lookAt, this.eye));
    const r = cross([0, 1, 0], look);
    return [r[0], r[1], r[2]];
  }

  private applyShake(dt: number): void {
    const relY = (dy: number): void => {
      this.eye = [this.eye[0], this.eye[1] + dy, this.eye[2]];
      this.lookAt = [this.lookAt[0], this.lookAt[1] + dy, this.lookAt[2]];
    };
    const relV = (v: [number, number, number]): void => {
      this.eye = [this.eye[0] + v[0], this.eye[1] + v[1], this.eye[2] + v[2]];
      this.lookAt = [this.lookAt[0] + v[0], this.lookAt[1] + v[1], this.lookAt[2] + v[2]];
    };
    // Down crash（:409-421：gap<=0 && accel≠0 才跑，否則三欄歸零）
    if (this.downGap <= 0 && this.downAccel !== 0) {
      this.downGap += this.downSpeed * dt;
      this.downSpeed += this.downAccel * dt;
      relY(this.downGap);
    } else {
      this.downGap = 0; this.downSpeed = 0; this.downAccel = 0;
    }
    // Up crash（:423-435）
    if (this.upGap >= 0 && this.upAccel !== 0) {
      this.upGap += this.upSpeed * dt;
      this.upSpeed += this.upAccel * dt;
      relY(this.upGap);
    } else {
      this.upGap = 0; this.upSpeed = 0; this.upAccel = 0;
    }
    // UpDown toggle（:437-465）
    if (this.upDownTime > 0) {
      this.upDownTime -= dt;
      this.upDownTimeGap -= dt;
      if (this.upDownTimeGap <= 0) {
        this.upDownTimeGap = this.upDownTimeGapInit;
        if (this.upDownPositive) {
          this.upDownPositive = false;
          relY(this.upDownGap);
        } else {
          this.upDownPositive = true;
          relY(-this.upDownGap);
        }
      }
    } else {
      this.upDownTime = 0; this.upDownTimeGap = 0;
    }
    // Left crash（:469-481）
    if (this.leftGap >= 0 && this.leftAccel !== 0) {
      const rv = this.rightVec();
      this.leftGap += this.leftSpeed * dt;
      this.leftSpeed += this.leftAccel * dt;
      relV([-rv[0] * this.leftGap, -rv[1] * this.leftGap, -rv[2] * this.leftGap]);
    } else {
      this.leftGap = 0; this.leftSpeed = 0; this.leftAccel = 0;
    }
    // Right crash（:483-495）
    if (this.rightGap <= 0 && this.rightAccel !== 0) {
      const rv = this.rightVec();
      this.rightGap += this.rightSpeed * dt;
      this.rightSpeed += this.rightAccel * dt;
      relV([rv[0] * this.rightGap, rv[1] * this.rightGap, rv[2] * this.rightGap]);
    } else {
      this.rightGap = 0; this.rightSpeed = 0; this.rightAccel = 0;
    }
    // LeftRight toggle（:497-525）
    if (this.leftRightTime > 0) {
      this.leftRightTime -= dt;
      this.leftRightTimeGap -= dt;
      if (this.leftRightTimeGap <= 0) {
        const rv = this.rightVec();
        this.leftRightTimeGap = this.leftRightTimeGapInit;
        if (this.leftRightPositive) {
          this.leftRightPositive = false;
          relV([-rv[0] * this.leftRightGap, -rv[1] * this.leftRightGap,
            -rv[2] * this.leftRightGap]);
        } else {
          this.leftRightPositive = true;
          relV([rv[0] * this.leftRightGap, rv[1] * this.leftRightGap,
            rv[2] * this.leftRightGap]);
        }
      }
    } else {
      this.leftRightTime = 0; this.leftRightTimeGap = 0;
    }
    // Random（:527-624）
    const r = this.rnd;
    if (r.eyeCount > 0 || r.lookCount > 0) {
      if (r.eyeTimeLeft >= 0) {
        r.eyeTimeLeft -= dt;
        if (r.eyeTimeLeft < 0) {
          r.eyeCount -= 1;
          const rv = this.rightVec();
          let d: [number, number, number] = [
            0 * this.shakeRand(-1, 1) + rv[0] * this.shakeRand(-1, 1),
            1 * this.shakeRand(-1, 1) + rv[1] * this.shakeRand(-1, 1),
            0 * this.shakeRand(-1, 1) + rv[2] * this.shakeRand(-1, 1),
          ];
          const dl = Math.hypot(d[0], d[1], d[2]);
          if (dl !== 0) d = [d[0] / dl, d[1] / dl, d[2] / dl];
          const target = this.shakeRand(r.eyeRangeMin, r.eyeRangeMax);
          const t: [number, number, number] = [d[0] * target, d[1] * target, d[2] * target];
          r.eyeDir = [t[0] - r.eyeMove[0], t[1] - r.eyeMove[1], t[2] - r.eyeMove[2]];
          const dist = Math.hypot(r.eyeDir[0], r.eyeDir[1], r.eyeDir[2]);
          if (dist !== 0) r.eyeDir = [r.eyeDir[0] / dist, r.eyeDir[1] / dist, r.eyeDir[2] / dist];
          r.eyeSpeed = this.shakeRand(r.eyeSpeedMin, r.eyeSpeedMax);
          r.eyeTimeLeft = r.eyeSpeed !== 0 ? dist / r.eyeSpeed : 0;
        }
        const step = r.eyeSpeed * dt;
        r.eyeMove = [r.eyeMove[0] + r.eyeDir[0] * step,
          r.eyeMove[1] + r.eyeDir[1] * step, r.eyeMove[2] + r.eyeDir[2] * step];
      }
      if (r.fixedLook) {
        r.lookCount = 0;
        r.lookMove = [...r.eyeMove];
      } else if (r.lookTimeLeft >= 0) {
        r.lookTimeLeft -= dt;
        if (r.lookTimeLeft < 0) {
          r.lookCount -= 1;
          const rv = this.rightVec();
          let d: [number, number, number] = [
            rv[0] * this.shakeRand(-1, 1),
            1 * this.shakeRand(-1, 1),
            rv[2] * this.shakeRand(-1, 1),
          ];
          const dl = Math.hypot(d[0], d[1], d[2]);
          if (dl !== 0) d = [d[0] / dl, d[1] / dl, d[2] / dl];
          const target = this.shakeRand(r.lookRangeMin, r.lookRangeMax);
          const t: [number, number, number] = [d[0] * target, d[1] * target, d[2] * target];
          r.lookDir = [t[0] - r.lookMove[0], t[1] - r.lookMove[1], t[2] - r.lookMove[2]];
          const dist = Math.hypot(r.lookDir[0], r.lookDir[1], r.lookDir[2]);
          if (dist !== 0) r.lookDir = [r.lookDir[0] / dist, r.lookDir[1] / dist, r.lookDir[2] / dist];
          r.lookSpeed = this.shakeRand(r.lookSpeedMin, r.lookSpeedMax);
          r.lookTimeLeft = r.lookSpeed !== 0 ? dist / r.lookSpeed : 0;
        }
        const step = r.lookSpeed * dt;
        r.lookMove = [r.lookMove[0] + r.lookDir[0] * step,
          r.lookMove[1] + r.lookDir[1] * step, r.lookMove[2] + r.lookDir[2] * step];
      }
      if (r.eyeCount <= 0 && r.lookCount <= 0) {
        r.eyeMove = [0, 0, 0];
        r.lookMove = [0, 0, 0];
      }
      // C++：MoveRel(eyeMove) 只動 eye、LookAtRel(lookMove) 只動 lookAt（:617-618）
      this.eye = [this.eye[0] + r.eyeMove[0], this.eye[1] + r.eyeMove[1],
        this.eye[2] + r.eyeMove[2]];
      this.lookAt = [this.lookAt[0] + r.lookMove[0], this.lookAt[1] + r.lookMove[1],
        this.lookAt[2] + r.lookMove[2]];
    }
  }

  /**
   * CKTDGCamera::SetTracking (KTDGCamera.cpp:268)
   * eye 與 lookAt 各自以 trackingTime / trackingAtTime 追到目標。
   */
  setTracking(eye: Vec3, lookAt: Vec3, trackingTime: number, trackingAtTime = trackingTime): void {
    if (trackingTime <= 0) {
      this.eye = eye; // snap（Time=0 即瞬移）
      this.eyeVel = [0, 0, 0];
      this.eyeTime = 0;
    } else {
      this.eyeVel = scale(sub(eye, this.eye), 1 / trackingTime);
      this.eyeTime = trackingTime;
    }
    if (trackingAtTime <= 0) {
      this.lookAt = lookAt;
      this.lookVel = [0, 0, 0];
      this.lookTime = 0;
    } else {
      this.lookVel = scale(sub(lookAt, this.lookAt), 1 / trackingAtTime);
      this.lookTime = trackingAtTime;
    }
  }

  /** CKTDGCamera::UpdateCamera 追蹤段（KTDGCamera.cpp:183 起，MoveRel over m_fTrackTime） */
  update(dt: number): void {
    if (this.eyeTime > 0) {
      const step = Math.min(dt, this.eyeTime);
      this.eye = addv(this.eye, scale(this.eyeVel, step));
      this.eyeTime -= step;
      if (this.eyeTime <= 0) this.eyeVel = [0, 0, 0];
    }
    if (this.lookTime > 0) {
      const step = Math.min(dt, this.lookTime);
      this.lookAt = addv(this.lookAt, scale(this.lookVel, step));
      this.lookTime -= step;
      if (this.lookTime <= 0) this.lookVel = [0, 0, 0];
    }
    this.applyShake(dt); // UpdateCamera：track 後 UpdateCameraShake（cpp:183-243）
  }

  get isTracking(): boolean {
    return this.eyeTime > 0 || this.lookTime > 0;
  }
}

/** D3DXMatrixLookAtLH 的 4×4 直譯（KTDGCamera UpdateCamera 尾段 → SetViewTransform） */
export function lookAtLH(eye: Vec3, at: Vec3, up: Vec3 = [0, 1, 0]): Float32Array {
  const zaxis = norm(sub(at, eye));
  const xaxis = norm(cross(up, zaxis));
  const yaxis = cross(zaxis, xaxis);
  return new Float32Array([
    xaxis[0], yaxis[0], zaxis[0], 0,
    xaxis[1], yaxis[1], zaxis[1], 0,
    xaxis[2], yaxis[2], zaxis[2], 0,
    -dot(xaxis, eye), -dot(yaxis, eye), -dot(zaxis, eye), 1,
  ]);
}

const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
function norm(a: Vec3): Vec3 {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
}
