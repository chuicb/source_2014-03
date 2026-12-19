/**
 * WebGPU 入口：整合 demo + 卡通管線（rendering/06 雙 pass）
 * - 地圖線：line-list 綠線
 * - 角色/木樁：cel ramp 卡通（p0）+ 反面外殼黑邊（p1 cull front）
 * 按鍵：←/→ 走路（連按雙擊衝刺）、X 跳、Z 攻擊（連段 Z1→Z2）。
 */

import { FixedTimestepLoop } from './core/loop.js';
import { TrackingCamera, lookAtLH } from './core/camera.js';
import { LineMap, LINE_TYPE } from './game/linemap.js';
import { Player, emptyPlayerInput, ST_ATTACK_Z1, ST_ATTACK_Z2, type PlayerInput } from './game/player.js';
import { USI } from './game/stateMachine.js';
import { Dummy } from './game/dummy.js';
import {
  buildCartoonPipelines, packCartoonUniform, boxMesh,
} from './render/cartoon.js';
import { defaultRenderParam, CTT, type RenderParam } from './render/renderTypes.js';
import { ParticleSystem, makeTemplet, MinMax, MinMaxVec3 } from './render/particle.js';
import { PicChar, picCharDamageTemplet, cellRect, ATLAS } from './render/picchar.js';
import { DeviceManager, EPriority } from './core/deviceManager.js';

const canvas = document.querySelector('canvas') as HTMLCanvasElement;
const statusEl = document.querySelector('#status') as HTMLElement;

// ── 示範 linemap（physics/03） ──
const map = new LineMap();
map.addLine({ startPos: [-400, 0, 0], endPos: [400, 0, 0], lineGroupID: 1 });
map.addLine({ startPos: [-400, 0, 200], endPos: [400, 0, 200], lineGroupID: 1 });
map.addLine({
  startPos: [-100, 200, 100], endPos: [300, 200, 100],
  lineGroupID: 2, lineType: LINE_TYPE.LT_JUMP_UP_ABS,
});

const player = new Player(map);
const dummy = new Dummy(2, { x: 150, y: 0, z: 0 }, 1000);

// ── 粒子：打擊火花（rendering/03 §6 DamageImpact 約定） ──
const particles = new ParticleSystem();
particles.addTemplet(makeTemplet({
  name: 'DamageImpact',
  lifetime: new MinMax(0.35),
  emitRate: new MinMax(80),
  numParticles: 40,
  emitRadius: new MinMaxVec3(new MinMax(-18, 18), new MinMax(-18, 18), new MinMax(-8, 8)),
  gravity: [0, -500, 0],
  layer: 14,
  events: [
    { type: 'ET_COLOR', time: { min: 0, max: 0.35 }, fade: true, final: [1, 0.85, 0.2, 0] },
    { type: 'ET_SIZE', time: { min: 0, max: 0.35 }, fade: true, final: [4, 4, 1] },
  ],
}));
// ── 傷害跳字（rendering/05 PicChar：字元粒子 + 字元碼=textureID，doc05 §2） ──
particles.addTemplet(picCharDamageTemplet());
const dmgChars = new PicChar(particles, 'PicCharDamage');
let prevDummyHits = dummy.hitCount;

// ── 背景載入 demo（rendering/07：EPriority 佇列 + 512KB 片預算 + 狀態機） ──
const devMgr = new DeviceManager();
const fakeLoader = (kb: number) => () => new Uint8Array(kb * 1024);
devMgr.open('BG_STONE_01', EPriority.PRIORITY_HIGH, fakeLoader(300));
devMgr.open('BG_STONE_02', EPriority.PRIORITY_HIGH, fakeLoader(300));
devMgr.open('BG_TREE_01', EPriority.PRIORITY_LOW, fakeLoader(300));
const cam = new TrackingCamera([0, 300, -700], [0, 0, 0]);

// ── 鍵盤（pure/one 邊沿） ──
const keys = new Set<string>();
const oneFrame = new Set<string>();
window.addEventListener('keydown', (e) => {
  if (!keys.has(e.code)) oneFrame.add(e.code);
  keys.add(e.code);
  if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'KeyX', 'KeyZ'].includes(e.code)) e.preventDefault();
});
window.addEventListener('keyup', (e) => keys.delete(e.code));

const STATE_NAME: Record<number, string> = {
  [USI.USI_WAIT]: 'WAIT', [USI.USI_WALK]: 'WALK',
  [USI.USI_JUMP_UP]: 'JUMP_UP', [USI.USI_JUMP_DOWN]: 'JUMP_DOWN',
  [USI.USI_JUMP_LANDING]: 'LANDING', [USI.USI_DASH]: 'DASH',
  [ST_ATTACK_Z1]: 'COMBO_Z1', [ST_ATTACK_Z2]: 'COMBO_Z2',
};

const loop = new FixedTimestepLoop({
  future() {
    const input: PlayerInput = {
      ...emptyPlayerInput(),
      pureLeft: keys.has('ArrowLeft'),
      pureRight: keys.has('ArrowRight'),
      pureBeforeLeft: player.prevPureLeft,
      pureBeforeRight: player.prevPureRight,
      oneJump: oneFrame.has('KeyX'),
      oneAttack: oneFrame.has('KeyZ'),
    };
    player.update(1 / 60, input);
    const dmg = player.tryHit(dummy);
    dummy.update(1 / 60);
    if (dummy.hitCount > prevDummyHits) {
      // 打擊火花（§6：CreateSequence @ impactPoint）
      particles.createSequence('DamageImpact', [dummy.pos.x, dummy.pos.y + 50, dummy.pos.z]);
      if (dmg !== null) {
        // 傷害數字（X2BuffBehaviorTemplet.cpp:465 → DrawText AT_CENTER，doc05 §2.2）
        dmgChars.drawText(Math.round(dmg), [dummy.pos.x, dummy.pos.y + 150, dummy.pos.z], {
          align: 'CENTER',
          charGap: 26,
        });
      }
      prevDummyHits = dummy.hitCount;
    }
    dmgChars.onFrameMove(1 / 60);
    particles.onFrameMove(1 / 60);
    devMgr.pumpBackground(); // §7.1 HIGH→LOW 消化 + 512KB 片預算讓位
    player.prevPureLeft = input.pureLeft;
    player.prevPureRight = input.pureRight;
    oneFrame.clear();
  },
  now() {
    if (loop.frameCount % 120 === 0) {
      cam.setTracking([player.pos.x + Math.sin(loop.frameCount / 120) * 400, 350, -600], [player.pos.x, 50, 0], 2.0);
    }
    cam.update(1 / 60);
  },
  post() {
    const p = player.physic;
    statusEl.textContent =
      `state=${STATE_NAME[player.state] ?? player.state} `
      + `pos=[${player.pos.x.toFixed(0)},${player.pos.y.toFixed(0)},${player.pos.z.toFixed(0)}] `
      + `speed=(${p.nowSpeed.x.toFixed(0)},${p.nowSpeed.y.toFixed(0)}) `
      + `combo=${player.comboHits} line=${player.lineIndex} `
      + `| dummyHP=${dummy.hp.toFixed(0)}/${dummy.maxHp} hits=${dummy.hitCount} lastDmg=${dummy.lastDamage.toFixed(0)} `
      + `foot=${player.bFootOnLine ? 1 : 0} frame=${loop.frameCount} `
      + `| dev L${devMgr.stats().loaded}/P${devMgr.stats().pending}`;
  },
});

// ── 地圖線 WGSL（line-list） ──
const LINE_WGSL = /* wgsl */ `
struct Cam { viewProj : mat4x4f };
@group(0) @binding(0) var<uniform> cam : Cam;
@vertex fn vs(@location(0) p : vec3f) -> @builtin(position) vec4f {
  return cam.viewProj * vec4f(p, 1.0);
}
@fragment fn fs() -> @location(0) vec4f { return vec4f(0.2, 0.9, 0.5, 1.0); }
`;

async function initWebGPU(): Promise<(() => void) | null> {
  if (!navigator.gpu) {
    statusEl.textContent = 'WebGPU 不可用，僅跑純邏輯幀迴圈。';
    return null;
  }
  const adapter = await navigator.gpu.requestAdapter();
  if (!adapter) {
    statusEl.textContent = 'WebGPU adapter 取得失敗，僅跑純邏輯幀迴圈。';
    return null;
  }
  const device = await adapter.requestDevice();
  const ctx = canvas.getContext('webgpu');
  if (!ctx) return null;
  const format = navigator.gpu.getPreferredCanvasFormat();
  ctx.configure({ device, format, alphaMode: 'premultiplied' });

  // 地圖線管線
  const lineModule = device.createShaderModule({ code: LINE_WGSL });
  const pipeLine = device.createRenderPipeline({
    layout: 'auto',
    vertex: { module: lineModule, entryPoint: 'vs' },
    fragment: { module: lineModule, entryPoint: 'fs', targets: [{ format }] },
    primitive: { topology: 'line-list' },
  });
  const mapVerts: number[] = [];
  for (const l of map.lines) mapVerts.push(...l.startPos, ...l.endPos);
  const mapBuf = device.createBuffer({
    size: Math.max(4, mapVerts.length * 4),
    usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
  });
  device.queue.writeBuffer(mapBuf, 0, new Float32Array(mapVerts).buffer as ArrayBuffer);
  const lineCamBuf = device.createBuffer({ size: 64, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const lineBind = device.createBindGroup({
    layout: pipeLine.getBindGroupLayout(0),
    entries: [{ binding: 0, resource: { buffer: lineCamBuf } }],
  });

  // 卡通管線（rendering/06 雙 pass）
  const cartoon = buildCartoonPipelines(device, format);
  const unitVerts = device.createBuffer({
    size: 24 * 24, // 24 頂點 × (pos3+nor3) f32
    usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
  });
  const unitIdx = device.createBuffer({
    size: 36 * 2,
    usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST,
  });
  const idxSrc = boxMesh(0, 0, 0, 1, 1, 1).indices;
  device.queue.writeBuffer(unitIdx, 0, idxSrc.buffer as ArrayBuffer, idxSrc.byteOffset, idxSrc.byteLength);

  // 字元 atlas（doc05 §3：預烘焙字型 atlas；cell0=白 → 純色粒子不變）
  const atlasCanvas = document.createElement('canvas');
  atlasCanvas.width = ATLAS.SIZE;
  atlasCanvas.height = ATLAS.SIZE;
  {
    const ctx = atlasCanvas.getContext('2d')!;
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, ATLAS.CELL, ATLAS.CELL); // cell0 白格（textureID=0）
    ctx.font = 'bold 26px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#fff';
    for (let code = 32; code < 127; code++) {
      const col = code % ATLAS.GRID;
      const row = (code / ATLAS.GRID) | 0;
      ctx.fillText(String.fromCharCode(code), col * ATLAS.CELL + 16, row * ATLAS.CELL + 17);
    }
  }
  const atlasTex = device.createTexture({
    size: [ATLAS.SIZE, ATLAS.SIZE],
    format: 'rgba8unorm',
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
  });
  device.queue.copyExternalImageToTexture({ source: atlasCanvas }, { texture: atlasTex }, [ATLAS.SIZE, ATLAS.SIZE]);

  // 粒子管線（§8：blend per sequence；逐幀四邊形 + atlas 採樣，doc05 §3）
  const partModule = device.createShaderModule({
    code: /* wgsl */ `
struct VOut { @builtin(position) pos : vec4f, @location(0) color : vec4f, @location(1) uv : vec2f };
@vertex fn vs(@location(0) p : vec3f, @location(1) c : vec4f, @location(2) t : vec2f) -> VOut {
  var o : VOut; o.pos = vec4f(p, 1.0); o.color = c; o.uv = t; return o;
}
@group(0) @binding(0) var samp : sampler;
@group(0) @binding(1) var atlas : texture_2d<f32>;
@fragment fn fs(i : VOut) -> @location(0) vec4f { return textureSample(atlas, samp, i.uv) * i.color; }
`,
  });
  const pipePart = device.createRenderPipeline({
    layout: 'auto',
    vertex: {
      module: partModule, entryPoint: 'vs',
      buffers: [{
        arrayStride: 36, // pos3 + color4 + uv2
        attributes: [
          { shaderLocation: 0, offset: 0, format: 'float32x3' },
          { shaderLocation: 1, offset: 12, format: 'float32x4' },
          { shaderLocation: 2, offset: 28, format: 'float32x2' },
        ],
      }],
    },
    fragment: {
      module: partModule, entryPoint: 'fs',
      targets: [{
        format,
        blend: { // SourceBlendMode=SRCALPHA / Dest=INVSRCALPHA（§2）
          color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
          alpha: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
        },
      }],
    },
    primitive: { topology: 'triangle-list' },
  });
  const MAX_PART_VERTS = 4096 * 6;
  const partBuf = device.createBuffer({
    size: MAX_PART_VERTS * 36,
    usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
  });
  const partBind = device.createBindGroup({
    layout: pipePart.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: device.createSampler({ magFilter: 'linear', minFilter: 'linear' }) },
      { binding: 1, resource: atlasTex.createView() },
    ],
  });

  // 單位 RenderParam（單位預設 RT_CARTOON_BLACK_EDGE；受擊換 CTT_DAMAGE — §3）
  const playerParam: RenderParam = { ...defaultRenderParam(), color: [1.0, 0.85, 0.2, 1] };
  const dummyParam: RenderParam = { ...defaultRenderParam(), color: [0.9, 0.3, 0.28, 1] };

  return () => {
    const viewProj = lookAtLH(cam.eye, cam.lookAt);
    const view = ctx.getCurrentTexture().createView();

    const enc = device.createCommandEncoder();
    const pass = enc.beginRenderPass({
      colorAttachments: [{
        view, clearValue: { r: 0.05, g: 0.07, b: 0.1, a: 1 }, loadOp: 'clear', storeOp: 'store',
      }],
    });

    // ① 地圖線
    device.queue.writeBuffer(lineCamBuf, 0, viewProj.buffer as ArrayBuffer);
    pass.setPipeline(pipeLine);
    pass.setBindGroup(0, lineBind);
    pass.setVertexBuffer(0, mapBuf);
    pass.draw(mapVerts.length / 3);

    // ② 單位卡通（p0 卡通 + p1 反面外殼黑邊，§8.1 雙 pass）
    const drawUnit = (
      x: number, y: number, z: number, param: RenderParam,
      hitFlash: number,
    ): void => {
      const mesh = boxMesh(x, y, z, 30, 90, 20);
      device.queue.writeBuffer(unitVerts, 0, mesh.verts.buffer as ArrayBuffer, mesh.verts.byteOffset, mesh.verts.byteLength);
      const p: RenderParam = hitFlash > 0
        ? { ...param, cartoonTexType: CTT.CTT_DAMAGE, color: [1, 0.4, 0.4, 1] }
        : param;
      const staging = new ArrayBuffer(112);
      packCartoonUniform(staging, viewProj, p);
      device.queue.writeBuffer(cartoon.uniformBuf, 0, staging);
      pass.setBindGroup(0, cartoon.bindGroup);
      pass.setVertexBuffer(0, unitVerts);
      pass.setIndexBuffer(unitIdx, 'uint16');
      // p0 卡通
      pass.setPipeline(cartoon.main);
      pass.drawIndexed(36);
      // p1 黑邊（cull front，法線膨脹）
      pass.setPipeline(cartoon.outline);
      pass.drawIndexed(36);
    };

    // 動畫 root 擺動（rendering/02 MotionOffset 語意，×4 放大可視）
    drawUnit(player.pos.x, player.pos.y + player.animOffsetY * 4, player.pos.z, playerParam, 0);
    drawUnit(dummy.pos.x, dummy.pos.y, dummy.pos.z, dummyParam, dummy.hitFlash);

    // ③ 粒子（側視 XY 平面 quad；textureID → atlas cell UV，doc05 §2.2）
    const pv: number[] = [];
    for (const { p: pt } of particles.visibleParticles()) {
      const sz = Math.max(2, pt.size[0]);
      const [x, y, z] = pt.pos;
      const [r, g, b, a] = pt.color;
      const { u0, v0, u1, v1 } = cellRect(pt.textureID);
      // y− = 貼圖下緣 v1、y+ = 上緣 v0（WebGPU v 向下）
      const quad: [number, number, number, number, number][] = [
        [x - sz, y - sz, z, u0, v1], [x + sz, y - sz, z, u1, v1], [x + sz, y + sz, z, u1, v0],
        [x - sz, y - sz, z, u0, v1], [x + sz, y + sz, z, u1, v0], [x - sz, y + sz, z, u0, v0],
      ];
      for (const v of quad) pv.push(v[0], v[1], v[2], r, g, b, a, v[3], v[4]);
    }
    if (pv.length > 0) {
      const arr = new Float32Array(pv);
      device.queue.writeBuffer(partBuf, 0, arr.buffer as ArrayBuffer, arr.byteOffset, Math.min(arr.byteLength, MAX_PART_VERTS * 36));
      pass.setPipeline(pipePart);
      pass.setBindGroup(0, partBind);
      pass.setVertexBuffer(0, partBuf);
      pass.draw(arr.length / 9);
    }

    pass.end();
    device.queue.submit([enc.finish()]);
  };
}

function resize(): void {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.floor(canvas.clientWidth * dpr);
  canvas.height = Math.floor(canvas.clientHeight * dpr);
}
window.addEventListener('resize', resize);
resize();

initWebGPU().then((draw) => {
  let last = performance.now();
  const frame = (now: number) => {
    loop.tick((now - last) / 1000);
    last = now;
    draw?.();
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
});
