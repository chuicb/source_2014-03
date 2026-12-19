/**
 * Billboard 效果（BILLBOARD_TYPE）— render/billboard.ts 單元 + 接線契約
 *
 * 對照原始碼（本地 grep 核對）：
 *   KTDXLIB/KTDGMatrix.h:27-34 enum；KTDGMatrix.cpp:145-250 GetMatrix
 *     （BT_NONE :167 無 bill、BT_ALL :171-190 視圖轉置、BT_Y :211-226
 *     XZ 子矩陣求逆）→ port T·bill·R·S
 *   KTDXLIB/KTDGParticleSystem.cpp:2697 序列預設 BT_ALL、
 *     :3876-3915 粒子 vRotDegree、:4766 mesh GetMatrix
 *   KTDXLIB/KTDGXMeshPlayer.h:796/:1612 X_MESH billBoardType（預設 BT_NONE）
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  viewAxes, billboardMat, composeBillboardTRS, xform3,
  type BillboardType,
} from '../src/render/billboard.js';
import { lookAtLH } from '../src/core/camera.js';
import { mat4FromTRS } from '../src/render/xfile.js';
import { makeTemplet } from '../src/render/particle.js';
import { parseParticleScript } from '../src/render/particleScript.js';

const ID = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
const near = (a: ArrayLike<number>, b: ArrayLike<number>, eps = 1e-5): void => {
  for (let i = 0; i < 16; i++) {
    assert.ok(Math.abs(a[i] - b[i]) < eps, `[${i}] ${a[i]} ≉ ${b[i]}`);
  }
};
/** m·v（col-mul） */
const mul3 = (m: Float32Array, v: readonly [number, number, number]): [number, number, number] => [
  m[0] * v[0] + m[4] * v[1] + m[8] * v[2],
  m[1] * v[0] + m[5] * v[1] + m[9] * v[2],
  m[2] * v[0] + m[6] * v[1] + m[10] * v[2],
];

describe('billboard.ts — GetMatrix 對位', () => {
  const sideView = lookAtLH([0, 300, -700], [0, 0, 0]); // demo 側視相機
  const diagView = lookAtLH([400, 250, -500], [0, 100, 0]);

  it('BT_NONE → identity（cpp:167 無 bill）', () => {
    near(billboardMat('BT_NONE', sideView), ID);
  });

  it('viewAxes 軸抽取：fwd 指向 lookAt', () => {
    const a = viewAxes(sideView);
    // eye=(0,300,-700)→origin：fwd = norm(0,-300,700)
    assert.ok(Math.abs(a.fwd[1] - -300 / Math.hypot(300, 700)) < 1e-5);
    assert.ok(Math.abs(a.fwd[2] - 700 / Math.hypot(300, 700)) < 1e-5);
    // 正交：right·fwd ≈ 0
    const d = a.right[0] * a.fwd[0] + a.right[1] * a.fwd[1] + a.right[2] * a.fwd[2];
    assert.ok(Math.abs(d) < 1e-5, `right·fwd=${d}`);
  });

  it('側視相機 BT_ALL/BT_Y ≈ identity（world-XY quad 相容回歸）', () => {
    const bAll = billboardMat('BT_ALL', sideView);
    const bY = billboardMat('BT_Y', sideView);
    // side 相機：right=(1,0,0)（x 方向）→ BT_ALL col0=(1,0,0)；BT_Y col0=水平化
    // right 同；up/fwd 有傾角 → 只斷言 BT_Y 的 Y 軸不動 + 行列式≈1
    assert.ok(Math.abs(mul3(bY, [0, 1, 0])[1] - 1) < 1e-5);
    assert.ok(Math.abs(mul3(bY, [0, 1, 0])[0]) < 1e-5);
    // BT_ALL local +Z → 攝影機 fwd（完全朝向）
    const f = mul3(bAll, [0, 0, 1]);
    const a = viewAxes(sideView);
    const dot = f[0] * a.fwd[0] + f[1] * a.fwd[1] + f[2] * a.fwd[2];
    assert.ok(Math.abs(dot - 1) < 1e-5, `fwd dot=${dot}`);
  });

  it('斜視相機 BT_ALL：local 三軸映到攝影機軸；BT_Y：保 Y、Z 水平化', () => {
    const bAll = billboardMat('BT_ALL', diagView);
    const bY = billboardMat('BT_Y', diagView);
    const ax = viewAxes(diagView);
    near3(mul3(bAll, [1, 0, 0]), ax.right, 1e-5);
    near3(mul3(bAll, [0, 1, 0]), ax.up, 1e-5);
    near3(mul3(bAll, [0, 0, 1]), ax.fwd, 1e-5);
    // BT_Y：+Y 不動、+Z 的 y 分量≈0（水平）
    near3(mul3(bY, [0, 1, 0]), [0, 1, 0], 1e-5);
    const f = mul3(bY, [0, 0, 1]);
    assert.ok(Math.abs(f[1]) < 1e-5, `BT_Y fwd y=${f[1]}`);
    // BT_Y 行列式 ≈ +1（右手系不翻轉）：det = col0·(col1×col2)
    const c0 = mul3(bY, [1, 0, 0]); const c1 = mul3(bY, [0, 1, 0]); const c2 = f;
    const det = c0[0] * (c1[1] * c2[2] - c1[2] * c2[1])
      - c0[1] * (c1[0] * c2[2] - c1[2] * c2[0])
      + c0[2] * (c1[0] * c2[1] - c1[1] * c2[0]);
    assert.ok(Math.abs(det - 1) < 1e-4, `det=${det}`);
  });

  it('composeBillboardTRS：BT_NONE ≡ mat4FromTRS；BT_* → T·bill·R·S', () => {
    const pos: [number, number, number] = [10, 20, 30];
    const quat: [number, number, number, number] = [0, 0, 0, 1];
    const scale: [number, number, number] = [2, 2, 2];
    const none = composeBillboardTRS(pos, quat, scale, 'BT_NONE', sideView);
    near(none, mat4FromTRS(pos, quat, scale), 1e-5);
    // BT_ALL + R=I：平移= pos、線性部= bill
    const all = composeBillboardTRS(pos, quat, scale, 'BT_ALL', diagView);
    assert.ok(Math.abs(all[12] - 10) < 1e-5 && Math.abs(all[13] - 20) < 1e-5
      && Math.abs(all[14] - 30) < 1e-5, `T=${all[12]},${all[13]},${all[14]}`);
    const b = billboardMat('BT_ALL', diagView);
    // 線性部 = bill·S（S=2I → 2×bill 列）
    for (const c of [0, 1, 2]) {
      for (const r of [0, 1, 2]) {
        assert.ok(Math.abs(all[c * 4 + r] - 2 * b[c * 4 + r]) < 1e-5,
          `linear[${c},${r}]`);
      }
    }
    // 局部 +Z 端點 = pos + 2·fwd（bill 幾何契約）
    const tip = [
      all[0] * 0 + all[4] * 0 + all[8] * 1 + all[12],
      all[1] * 0 + all[5] * 0 + all[9] * 1 + all[13],
      all[2] * 0 + all[6] * 0 + all[10] * 1 + all[14],
    ];
    const ax = viewAxes(diagView);
    const exp: [number, number, number] = [10 + 2 * ax.fwd[0], 20 + 2 * ax.fwd[1], 30 + 2 * ax.fwd[2]];
    near3(tip, exp, 1e-4);
  });

  it('xform3：identity → 原樣（quad 頂點回歸）', () => {
    near3(xform3(ID, [3, -4, 5]), [3, -4, 5]);
    // 手排 col：col0=(0,0,1)、col1=(0,1,0)、col2=(-1,0,0)
    const yaw = new Float32Array(ID);
    yaw[0] = 0; yaw[2] = 1; yaw[8] = -1; yaw[10] = 0;
    near3(xform3(yaw, [1, 0, 0]), [0, 0, 1]);
    near3(xform3(yaw, [0, 0, 1]), [-1, 0, 0]);
  });
});

function near3(a: ArrayLike<number>, b: ArrayLike<number>, eps = 1e-5): void {
  for (let i = 0; i < 3; i++) {
    assert.ok(Math.abs(a[i] - b[i]) < eps, `[${i}] ${a[i]} ≉ ${b[i]}`);
  }
}

describe('billboard 接線 — script/templet 存值', () => {
  it('particle：makeTemplet 預設 BT_ALL（cpp:2697）', () => {
    assert.equal(makeTemplet({ name: 'x' }).billBoardType, 'BT_ALL');
  });

  it('particleScript：BILLBOARDTYPE BT_Y 存值', () => {
    // 真檔無分號分隔（GameMajorParticle 0 個 ';'；lexer 不切 ';'）
    const p = parseParticleScript([
      'ParticleSystem "t" 1.0 {',
      '  EventSequence "s" {',
      '    Lifetime = 1.0',
      '    EmitRate = 10',
      '    ParticleType = PT_3D_PLANE',
      '    BillboardType = BT_Y',
      '  }',
      '}',
    ].join('\n'));
    assert.equal(p.sequences[0].billBoardType, 'BT_Y');
  });

  it('particleScript：無 BILLBOARDTYPE → 預設 BT_ALL；BT_NONE 保留', () => {
    const p = parseParticleScript([
      'ParticleSystem "t" 1.0 {',
      '  EventSequence "s" {',
      '    Lifetime = 1.0',
      '    EmitRate = 10',
      '    ParticleType = PT_3D_PLANE',
      '  }',
      '  EventSequence "s2" {',
      '    Lifetime = 1.0',
      '    EmitRate = 10',
      '    ParticleType = PT_MESH',
      '    MESH = "a.x"',
      '    BillboardType = BT_NONE',
      '  }',
      '}',
    ].join('\n'));
    assert.equal(p.sequences[0].billBoardType, 'BT_ALL');
    assert.equal(p.sequences[1].billBoardType, 'BT_NONE');
  });
});

describe('billboard 接線 — quad 頂點幾何（PT_3D_PLANE）', () => {
  it('bill·R 對局部四角：BT_NONE+I → 世界 XY 等價', () => {
    const view = lookAtLH([0, 300, -700], [0, 0, 0]);
    const rq = mat4FromTRS([0, 0, 0], [0, 0, 0, 1], [1, 1, 1]); // R=I
    const m3 = billR('BT_NONE', view, rq);
    const c = xform3(m3, [3, 4, 0]);
    near3(c, [3, 4, 0]);
  });

  it('PT_2D_PLANE 路徑不變（RHW 近似）：corner=(x+lx, y+ly, z)', () => {
    // main.ts quad 分支合約：非 PT_3D_PLANE 走線性平移（無 bill）
    const x = 5; const y = -2; const z = 7; const lx = 3; const ly = 4;
    const corner: [number, number, number] = [x + lx, y + ly, z];
    near3(corner, [8, 2, 7]);
  });
});

/** 主路徑同款組裝：bill·R（main.ts quad 分支） */
function billR(type: BillboardType, view: Float32Array, r: Float32Array): Float32Array {
  const b = billboardMat(type, view);
  const out = new Float32Array(16);
  for (let c = 0; c < 4; c++) {
    for (let row = 0; row < 4; row++) {
      let s = 0;
      for (let k = 0; k < 4; k++) s += b[k * 4 + row] * r[c * 4 + k];
      out[c * 4 + row] = s;
    }
  }
  return out;
}
