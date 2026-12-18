/**
 * WebGPU 入口：整合 demo —— Player（linemap+physic+stateMachine+combo）
 * 接鍵盤輸入、固定 timestep 幀迴圈、WebGPU 線框渲染 + HUD。
 * 按鍵：←/→ 走路（連按雙擊衝刺）、X 跳、Z 攻擊（連段 Z1→Z2）。
 */

import { FixedTimestepLoop } from './core/loop.js';
import { TrackingCamera, lookAtLH } from './core/camera.js';
import { LineMap, LINE_TYPE } from './game/linemap.js';
import { Player, emptyPlayerInput, ST_ATTACK_Z1, ST_ATTACK_Z2, type PlayerInput } from './game/player.js';
import { USI } from './game/stateMachine.js';
import { Dummy } from './game/dummy.js';

const canvas = document.querySelector('canvas') as HTMLCanvasElement;
const statusEl = document.querySelector('#status') as HTMLElement;

// ── 示範 linemap：地面兩條同組線 + 高台（physics/03） ──
const map = new LineMap();
map.addLine({ startPos: [-400, 0, 0], endPos: [400, 0, 0], lineGroupID: 1 });
map.addLine({ startPos: [-400, 0, 200], endPos: [400, 0, 200], lineGroupID: 1 });
map.addLine({
  startPos: [-100, 200, 100], endPos: [300, 200, 100],
  lineGroupID: 2, lineType: LINE_TYPE.LT_JUMP_UP_ABS,
});

const player = new Player(map);
const dummy = new Dummy(2, { x: 150, y: 0, z: 0 }, 1000);
const cam = new TrackingCamera([0, 300, -700], [0, 0, 0]);

// ── 鍵盤輸入（pure/one 邊沿，physics/04 §2.3 InputData 語意） ──
const keys = new Set<string>();
const oneFrame = new Set<string>(); // 本幀按下瞬間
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
    player.tryHit(dummy); // 攻擊窗掃描（06 管線）
    dummy.update(1 / 60);
    player.prevPureLeft = input.pureLeft;
    player.prevPureRight = input.pureRight;
    oneFrame.clear();
  },
  now() {
    // 相機每 2s 重追蹤（TrackingCamera，physics/10 §5.5）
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
      + `foot=${player.bFootOnLine ? 1 : 0} frame=${loop.frameCount}`;
  },
});

// ── 角色線框（12 邊 ×2 端點） ──
function playerBoxVerts(x: number, y: number, z: number): number[] {
  const hw = 30, h = 90, d = 20; // 半寬/高/半深
  const c = [
    [x - hw, y, z - d], [x + hw, y, z - d], [x + hw, y, z + d], [x - hw, y, z + d],
    [x - hw, y + h, z - d], [x + hw, y + h, z - d], [x + hw, y + h, z + d], [x - hw, y + h, z + d],
  ];
  const e = [
    [0, 1], [1, 2], [2, 3], [3, 0], [4, 5], [5, 6], [6, 7], [7, 4],
    [0, 4], [1, 5], [2, 6], [3, 7],
  ];
  const out: number[] = [];
  for (const [a, b] of e) out.push(...c[a], ...c[b]);
  return out;
}

const WGSL = /* wgsl */ `
struct Cam { viewProj : mat4x4f };
@group(0) @binding(0) var<uniform> cam : Cam;
@vertex fn vs(@location(0) p : vec3f) -> @builtin(position) vec4f {
  return cam.viewProj * vec4f(p, 1.0);
}
@fragment fn fsMap() -> @location(0) vec4f { return vec4f(0.2, 0.9, 0.5, 1.0); }
@fragment fn fsPlayer() -> @location(0) vec4f { return vec4f(1.0, 0.85, 0.2, 1.0); }
@fragment fn fsDummy() -> @location(0) vec4f { return vec4f(1.0, 0.35, 0.3, 1.0); }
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

  const module = device.createShaderModule({ code: WGSL });
  const mkPipe = (fs: string) => device.createRenderPipeline({
    layout: 'auto',
    vertex: { module, entryPoint: 'vs' },
    fragment: { module, entryPoint: fs, targets: [{ format }] },
    primitive: { topology: 'line-list' },
  });
  const pipeMap = mkPipe('fsMap');
  const pipePlayer = mkPipe('fsPlayer');
  const pipeDummy = mkPipe('fsDummy');

  // 地圖線段（靜態）
  const mapVerts: number[] = [];
  for (const l of map.lines) mapVerts.push(...l.startPos, ...l.endPos);
  const mapBuf = device.createBuffer({
    size: mapVerts.length * 4, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
  });
  device.queue.writeBuffer(mapBuf, 0, new Float32Array(mapVerts).buffer as ArrayBuffer);

  // 角色盒（動態）
  const boxVerts = playerBoxVerts(player.pos.x, player.pos.y, player.pos.z);
  const boxBuf = device.createBuffer({
    size: boxVerts.length * 4, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
  });
  const dummyBuf = device.createBuffer({
    size: boxVerts.length * 4, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
  });

  const camBuf = device.createBuffer({ size: 64, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const bind = device.createBindGroup({
    layout: pipeMap.getBindGroupLayout(0),
    entries: [{ binding: 0, resource: { buffer: camBuf } }],
  });

  return () => {
    const view = ctx.getCurrentTexture().createView();
    device.queue.writeBuffer(camBuf, 0, lookAtLH(cam.eye, cam.lookAt).buffer as ArrayBuffer);
    const box = playerBoxVerts(player.pos.x, player.pos.y, player.pos.z);
    device.queue.writeBuffer(boxBuf, 0, new Float32Array(box).buffer as ArrayBuffer);
    const dbox = playerBoxVerts(dummy.pos.x, dummy.pos.y, dummy.pos.z);
    device.queue.writeBuffer(dummyBuf, 0, new Float32Array(dbox).buffer as ArrayBuffer);
    const enc = device.createCommandEncoder();
    const pass = enc.beginRenderPass({
      colorAttachments: [{
        view, clearValue: { r: 0.05, g: 0.07, b: 0.1, a: 1 }, loadOp: 'clear', storeOp: 'store',
      }],
    });
    pass.setBindGroup(0, bind);
    pass.setPipeline(pipeMap);
    pass.setVertexBuffer(0, mapBuf);
    pass.draw(mapVerts.length / 3);
    pass.setPipeline(pipePlayer);
    pass.setVertexBuffer(0, boxBuf);
    pass.draw(box.length / 3);
    pass.setPipeline(pipeDummy);
    pass.setVertexBuffer(0, dummyBuf);
    pass.draw(dbox.length / 3);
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
