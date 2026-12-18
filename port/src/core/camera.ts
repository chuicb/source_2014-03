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

  constructor(eye: Vec3 = [0, 0, -500], lookAt: Vec3 = [0, 0, 0]) {
    this.eye = eye;
    this.lookAt = lookAt;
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
