// ===========================================================================
// billboard — BILLBOARD_TYPE 朝向（XMesh/粒子 quad/mesh 共用）
//
// 對應原始碼（本地 grep 核對）：
//   KTDXLIB/KTDGMatrix.h:27-34 enum BILLBOARD_TYPE（BT_NONE/BT_ALL/BT_X/
//     BT_Y/BT_Z）、:50 UpdateWorldMatrix、:84 GetMatrix
//   KTDXLIB/KTDGMatrix.cpp:145-250 GetMatrix(billboardType)：
//     - 通用組裝（row-vector）：Final = S * R * [bill] * T（:167 BT_NONE
//       無 bill；其餘 bill 插在 R 與 T 之間）→ col-vector 對位
//       **T · bill · R · S**（port mat4FromTRS = T·R·S，中插 bill）
//     - BT_ALL（:171-190）：bill3x3 = 視圖 3x3 轉置（軸正交 → 轉置=逆）
//       → col：col0=right、col1=up、col2=fwd（完全朝向攝影機）
//     - BT_Y（:211-226）：取視圖 XZ 子矩陣 + _22=1 再求逆（正交 → 轉置）
//       → col：col0=水平化 right、col1=(0,1,0)、col2=水平化 fwd（僅 yaw）
//     - BT_X（:186-210）/BT_Z（:236-248）：同型（排除軸保持單位）——
//       資料普查 BT_X/BT_Z=0 實例，仍實作（enum 完整）
//   KTDXLIB/KTDGParticleSystem.cpp:2697 序列預設 m_BillBoardType=BT_ALL、
//     :1510 seq.SetBillBoardType（token BILLBOARDTYPE）、:3876-3915 粒子
//     vRotDegree 依類型取 rotate/rotateLocal 分量、:4766 mesh 同 GetMatrix
//   KTDXLIB/KTDGXSkinAnim.h:426 XSkinMesh 渲染 GetMatrix(m_BillBoardType)
//   KTDXLIB/KTDGXMeshPlayer.h:796 templet.billBoardType（:1612 token 解析）
//
// 視圖來源：port lookAtLH（core/camera.ts:341，left-handed、y-up）——
//   flat[col-major] 軸抽取：right=[v0,v4,v8]、up=[v1,v5,v9]、fwd=[v2,v6,v10]。
// 粒子 R 分量：port particle.rotate 為 rotate+rotateLocal **合一欄**
//   （D 類契約，particle.ts:80）——cpp 依 billboard 型別分量取用的拆分
//   無法復原，一律以合一欄當 R（近似；BT_NONE 完全等價）。
// ===========================================================================

import { mat4FromTRS, mat4Mul, type Mat4 } from './xfile.js';

export type BillboardType =
  | 'BT_NONE' | 'BT_ALL' | 'BT_X' | 'BT_Y' | 'BT_Z';

export interface ViewAxes {
  right: [number, number, number];
  up: [number, number, number];
  fwd: [number, number, number];
}

/** lookAtLH flat → 世界系攝影機軸 */
export function viewAxes(view: Float32Array): ViewAxes {
  return {
    right: [view[0], view[4], view[8]],
    up: [view[1], view[5], view[9]],
    fwd: [view[2], view[6], view[10]],
  };
}

const h2 = (a: [number, number, number], drop: 0 | 1 | 2): [number, number, number] => {
  const v: [number, number, number] = [a[0], a[1], a[2]];
  v[drop] = 0;
  const l = Math.hypot(v[0], v[1], v[2]);
  return l > 1e-8 ? [v[0] / l, v[1] / l, v[2] / l] : [0, 0, 0];
};

/**
 * billboard 旋轉矩陣（col-vector；BT_NONE → identity）。
 * 幾何契約：BT_ALL 把 local +Z 轉到攝影機 fwd（side-view 相機 ≈ I，
 * 與既有 world-XY quad 相容）；BT_Y 保持 local +Y=(0,1,0)。
 */
export function billboardMat(type: BillboardType, view: Float32Array): Mat4 {
  const m = new Float32Array([
    1, 0, 0, 0,
    0, 1, 0, 0,
    0, 0, 1, 0,
    0, 0, 0, 1,
  ]);
  if (type === 'BT_NONE') return m;
  const { right, up, fwd } = viewAxes(view);
  let c0 = right;
  let c1 = up;
  let c2 = fwd;
  if (type === 'BT_Y') {
    c0 = h2(right, 1); c1 = [0, 1, 0]; c2 = h2(fwd, 1);
  } else if (type === 'BT_X') {
    c0 = [1, 0, 0]; c1 = h2(up, 0); c2 = h2(fwd, 0);
  } else if (type === 'BT_Z') {
    c0 = h2(right, 2); c1 = h2(up, 2); c2 = [0, 0, 1];
  }
  // col0=c0、col1=c1、col2=c2（flat[col*4+row]）
  m[0] = c0[0]; m[1] = c0[1]; m[2] = c0[2];
  m[4] = c1[0]; m[5] = c1[1]; m[6] = c1[2];
  m[8] = c2[0]; m[9] = c2[1]; m[10] = c2[2];
  return m;
}

/**
 * 實例世界矩陣：**T · bill · R · S**（cpp row Final=S*R*bill*T 對位；
 * BT_NONE ≡ mat4FromTRS）。pos/quat/scale 同 drawTree 實例參數。
 */
export function composeBillboardTRS(
  pos: readonly [number, number, number],
  quat: readonly [number, number, number, number],
  scale: readonly [number, number, number],
  type: BillboardType,
  view: Float32Array,
): Mat4 {
  const rs = mat4FromTRS([0, 0, 0], quat, scale); // R·S
  if (type === 'BT_NONE') return mat4FromTRS(pos, quat, scale);
  const t = mat4FromTRS(pos, [0, 0, 0, 1], [1, 1, 1]);
  return mat4Mul(t, mat4Mul(billboardMat(type, view), rs));
}

/** 應用3x3（mat 前12 欄）到方向向量（col-mult；quad 頂點旋轉用） */
export function xform3(
  m: Float32Array, v: readonly [number, number, number],
): [number, number, number] {
  return [
    m[0] * v[0] + m[4] * v[1] + m[8] * v[2],
    m[1] * v[0] + m[5] * v[1] + m[9] * v[2],
    m[2] * v[0] + m[6] * v[1] + m[10] * v[2],
  ];
}
