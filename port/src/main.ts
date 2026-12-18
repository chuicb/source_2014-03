/**
 * WebGPU 入口：裝置初始化 + 最小渲染（clear + 幀迴圈 + 相機示範）
 * 純邏輯（loop/camera/linemap/pathfinder）見 src/core、src/game。
 */

import { FixedTimestepLoop } from './core/loop.js';
import { TrackingCamera, lookAtLH } from './core/camera.js';
import { LINE_TYPE, LineMap } from './game/linemap.js';
import { followTargetPath, MOVESTATE } from './game/pathfinder.js';

const canvas = document.querySelector('canvas') as HTMLCanvasElement;
const statusEl = document.querySelector('#status') as HTMLElement;

// ── 示範 linemap：兩條同組線 + 一條高台線（規格見 physics/03） ──
const map = new LineMap();
map.addLine({ startPos: [-400, 0, 0], endPos: [400, 0, 0], lineGroupID: 1 });
map.addLine({ startPos: [-400, 0, 120], endPos: [400, 0, 120], lineGroupID: 1 });
map.addLine({ startPos: [-100, 200, 240], endPos: [300, 200, 240], lineGroupID: 2, lineType: LINE_TYPE.LT_JUMP_UP_ABS });

const cam = new TrackingCamera([0, 300, -700], [0, 0, 0]);
const loop = new FixedTimestepLoop({
  now(dt) {
    // AI 決策示範：往 dest 走（pathfinder 決策樹，physics/10 §4）
    const r = followTargetPath({
      currPos: [-200, 0, 60],
      currLineIndex: 1,
      dest: [300, 200, 240],
      destLineIndex: 2,
      lines: map,
      destGap: 50,
      moveGap: 30,
      stayOnCurrLineGroup: false,
    });
    statusEl.textContent =
      `frame=${loop.frameCount} pathfinder=${MOVESTATE[r.state]} sameGroup=${r.sameLineGroup} ` +
      `eye=[${cam.eye.map((v) => v.toFixed(0)).join(',')}]`;
    // 相機慢速環繞目標（TrackingCamera.setTracking 每 2s 重新追蹤 — physics/10 §5.5）
    if (loop.frameCount % 120 === 0) {
      const a = (loop.frameCount / 120) * Math.PI * 0.5;
      cam.setTracking([Math.sin(a) * 700, 350, -Math.cos(a) * 700], [0, 50, 0], 2.0);
    }
    cam.update(dt);
  },
});

async function initWebGPU(): Promise<(() => void) | null> {
  if (!navigator.gpu) {
    statusEl.textContent = 'WebGPU 不可用（此瀏覽器/環境），僅跑純邏輯幀迴圈。';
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

  const pipeline = device.createRenderPipeline({
    layout: 'auto',
    vertex: { module: device.createShaderModule({ code: WGSL }), entryPoint: 'vs' },
    fragment: { module: device.createShaderModule({ code: WGSL }), entryPoint: 'fs', targets: [{ format }] },
    primitive: { topology: 'line-list' },
  });

  // 示範線段 buffer（linemap 兩條線）
  const verts: number[] = [];
  for (const l of map.lines) verts.push(...l.startPos, ...l.endPos);
  const vbuf = device.createBuffer({ size: verts.length * 4, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
  device.queue.writeBuffer(vbuf, 0, new Float32Array(verts).buffer as ArrayBuffer);

  const camBuf = device.createBuffer({ size: 64, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const bind = device.createBindGroup({
    layout: pipeline.getBindGroupLayout(0),
    entries: [{ binding: 0, resource: { buffer: camBuf } }],
  });
  const nVerts = verts.length / 3;

  return () => {
    const view = ctx.getCurrentTexture().createView();
    const viewProj = lookAtLH(cam.eye, cam.lookAt);
    device.queue.writeBuffer(camBuf, 0, viewProj.buffer as ArrayBuffer);
    const enc = device.createCommandEncoder();
    const pass = enc.beginRenderPass({
      colorAttachments: [{ view, clearValue: { r: 0.05, g: 0.07, b: 0.1, a: 1 }, loadOp: 'clear', storeOp: 'store' }],
    });
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, bind);
    pass.setVertexBuffer(0, vbuf);
    pass.draw(nVerts);
    pass.end();
    device.queue.submit([enc.finish()]);
  };
}

const WGSL = /* wgsl */ `
struct Cam { viewProj : mat4x4f };
@group(0) @binding(0) var<uniform> cam : Cam;
@vertex fn vs(@location(0) p : vec3f) -> @builtin(position) vec4f {
  return cam.viewProj * vec4f(p, 1.0);
}
@fragment fn fs() -> @location(0) vec4f { return vec4f(0.2, 0.9, 0.5, 1.0); }
`;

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
