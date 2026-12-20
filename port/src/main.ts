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
import { USI, SCT, runEventProcess, type EventProcessRule } from './game/stateMachine.js';
import { NpcAI, type AiSelf, type TargetCandidate } from './ai/npc.js';
import { loadBuffTempletsFromLua } from './progress/buffData.js';
import { loadSkillTempletsFromLua } from './progress/skillData.js';
import { Dummy } from './game/dummy.js';
import {
  buildCartoonPipelines, packCartoonUniform, boxMesh, CARTOON_UNIFORM_SIZE,
  X_MESH_CARTOON_WGSL, buildCelRampTexture,
} from './render/cartoon.js';
import {
  defaultRenderParam, CTT, RT, TECHNIQUE_NAMES, CARTOON_OUTLINE_WIDTH,
  type RenderParam, type RenderType,
} from './render/renderTypes.js';
import { variantFor } from './render/techniques.js';
import { parseKsm, meshIndices, type KsmFile, type KsmMeshContainer } from './anim/ksm.js';
import {
  skinFrame, setDuration, poseToLocals, evaluateWorld, computePalette,
  skinMesh as ksmSkinMesh, // KSM 玩家蒙皮（≠ render/skinning skinMesh——重名坑：
  // 雙 import 同名 → esbuild 去重留錯版、tsc 全量才見 TS2300，gates 曾漏）
  buildParents,
} from './anim/animEval.js';
import { parseLuaTables, type LuaTable } from './data/luaTable.js';
import { applyInitPhysic } from './game/physic.js';
import { ParticleSystem, makeTemplet, MinMax, MinMaxVec3 } from './render/particle.js';
import { parseParticleScript } from './render/particleScript.js';
import { parseXMeshScript, xMeshBlendFactor } from './render/xmeshPlayer.js';
import {
  mat4Mul, mat4FromTRS, mat4Identity, quatFromYawPitchRoll,
  xFrameLocalMatrix, xFrameLocalBlend,
  X_TICKS_PER_SECOND, X_MESH_WGSL,
  type XFrameNode, type XAnimation, type XMeshData, type XMaterial, type Mat4,
} from './render/xfile.js';
import {
  billboardMat, composeBillboardTRS, xform3, type BillboardType,
} from './render/billboard.js';
import { collectFrameWorlds, skinMesh } from './render/skinning.js';
import { parseXFileBytes } from './render/xfileBin.js';
import { EffectSetPlayer } from './render/effectSetPlayer.js';
import { parseEffectSetScript, type EffectSetTemplet } from './render/effectSet.js';
import { GameEffectSink, XMeshSystem, simpleUnitView } from './render/effectSetSink.js';
import type { XMeshInstance } from './render/xmeshInstance.js';
import { DamageEffectSystem, parseDamageEffectScript } from './render/damageEffect.js';
import {
  PicChar, picCharDamageTemplet, cellRect, ATLAS, FontArticleQueue, setParticleCells,
} from './render/picchar.js';
import { PostEffect, POST_EFFECT_WGSL } from './render/postEffect.js';
import {
  DialogManager, UIDialog, UIChannel, DialogLayer, type UIDrawCmd,
} from './render/uiDialog.js';
import { DeviceManager, EPriority } from './core/deviceManager.js';
import { LoadQueue } from './core/loadQueue.js';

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
// fetch 驅動佇列（§5）：init 不再 await 資料檔，future() 每幀 pump 收割
const loadQueue = new LoadQueue(devMgr);
/** Enum.lua 解析根（Buff/Skill 載入的前置，onReady 鏈式 open） */
let enumsTbl: LuaTable | null = null;
/** progress 統計（Enum→Buff/Skill 依序就緒後組成 status） */
const progParts = { enum: false, buff: 0, skill: 0, trees: 0 };
const fakeLoader = (kb: number) => () => new Uint8Array(kb * 1024);
devMgr.open('BG_STONE_01', EPriority.PRIORITY_HIGH, fakeLoader(300));
devMgr.open('BG_STONE_02', EPriority.PRIORITY_HIGH, fakeLoader(300));
devMgr.open('BG_TREE_01', EPriority.PRIORITY_LOW, fakeLoader(300));

// ── UI demo（rendering/04：Dialog + Button 三通道事件 → 重置 dummy HP） ──
const UI_W = 1280;
const UI_H = 720;
const uiMgr = new DialogManager();
uiMgr.addEventListener((e) => {
  // KM_UI_CONTROL_CUSTOM_EVENT → Stage::MsgProc 對應（doc04 §4/§9.2）
  if (e.channel === UIChannel.KM_UI_CONTROL_CUSTOM_EVENT && e.wParam === 1001) {
    dummy.hp = dummy.maxHp;
  }
});
const uiDlg = new UIDialog('DLG_Demo', 0.07, DialogLayer.XDL_NORMAL_0);
uiDlg.setModal(false);
uiDlg.setFront(true);
const resetBtn = uiDlg.createButton();
resetBtn.name = 'g_pResetButton';
resetBtn.size = [200, 44];
resetBtn.setNormalPoint({ changeTime: 0, leftTop: [1040, 640] });
resetBtn.setCustomMsgMouseUp(1001); // LUEMCUM 型 id（§9.5 千位分段）
uiDlg.addControl(resetBtn);
uiMgr.addDlg(uiDlg);
// 按鈕標籤（rendering/05 FontArticle 隊列 → 合批字形）
const uiTexts = new FontArticleQueue();
uiTexts.push2DText('RESET HP', { pos: [1044, 650, 0], color: [1, 1, 1, 1] });

// ── NPC 蒙皮網格狀態（assets/04 §6：真 KSM → CPU 蒙皮 → 卡通管線） ──
interface NpcSubset {
  start: number;
  count: number;
  color: [number, number, number, number];
}
interface NpcRig {
  ksm: KsmFile;
  setNames: string[];
  setIndex: number;
  ticks: number;
  vBuf: GPUBuffer;
  iBuf: GPUBuffer;
  idxFormat: 'uint16' | 'uint32';
  subsets: NpcSubset[];
  totalVerts: number;
  scale: number;
  offset: [number, number, number];
}
let npc: NpcRig | null = null;
let npcStatus = 'loading';
let luaStatus = 'loading';
let ptStatus = 'loading'; // 真粒子腳本（data036 GameMajorParticle.txt）即時解析
let xmStatus = 'loading'; // 真 XMeshPlayer 腳本（data036 GameMajorXMeshPlayer.txt）
let xmAssetsStatus = 'loading'; // ⑮ manifest 索引（tools/extract_xmesh.py v2）
let xmAssetsLoaded = 0; // ⑮ 已載入實例數（懶載入，HUD 動態）
let esStatus = 'loading'; // ⑪ EffectSet 編排（data036 EffectSet.decompiled.lua）
let deStatus = 'loading'; // ⑪ DamageEffect（data036 DamageEffect.lua KLM→明文）
const cam = new TrackingCamera([0, 300, -700], [0, 0, 0]);

// ── ⑪ EffectSet 接線：EffectSink → 真 ParticleSystem/XMesh 池/DamageEffect
//    + CameraSink（shake 九型 → camera.ts UpdateCameraShake） ──
const xmeshSystem = new XMeshSystem();
// 補接（留待 B）：main mesh 模板共用 XMeshSystem 同一 Map（create 查
// def.mainEffectName；缺模板 → 首幀死同 cpp :1807）
const damageSystem = new DamageEffectSystem({
  particles, camera: cam, xmeshTemplets: xmeshSystem.templetView,
});
const effectSink = new GameEffectSink({ particles, xmesh: xmeshSystem, damage: damageSystem });
const effectPlayer = new EffectSetPlayer([], {
  sink: effectSink,
  camera: cam,
  inGame: true,
  get myUnitPos() { // LIMIT_DISTANCE/shake 距離門（:206/:1683）→ dummy 為我方
    return { x: dummy.pos.x, y: dummy.pos.y, z: dummy.pos.z };
  },
});
/** demo 輪播清單（particle/damage/shake 各型覆蓋） */
/** ⑫=B atlas.json 名（小寫）→ textureID；atlas.json onReady 先於粒子腳本（FIFO） */
let particleTexIds: ReadonlyMap<string, number> | undefined;
let atlasStatus = 'atlas…';
/** ⑬=C PostEffect 狀態機實例（doc06 §4：DIK_DELETE 開關；RT 接線於 initWebGPU） */
const post = new PostEffect({ hasEffect: true, hasRT: true });
/** O 鍵循環手動 technique（[0,1,3,2]；[4] Filter01.tga 缺檔 → renderPost 永不自動選） */
const POST_CYCLE = [0, 1, 3, 2] as const;
let postCycleIdx = 0;
let postForceTech: number | undefined;
const ES_DEMO_LIST = [
  'EffectSet_ELSWORD_WINDMILL', // particle+damage+shake
  'EffectSet_ELSWORD_ROLLING_SMASH', // particle+damage+shake
  'EffectSet_Rena_Wind_Sneaker_Foot', // particle
  'EffectSet_ELSWORD_FLAME_GEYSER', // ⑭ mesh（FlameGeyserLand）+ damage
];
let esDemoIdx = 0;
let esPlayed = 0;
let esTried = 0;
function playNextEffectSet(): void {
  const name = ES_DEMO_LIST[esDemoIdx % ES_DEMO_LIST.length];
  esDemoIdx++;
  esTried++;
  const inst = effectPlayer.play(name, {
    owner: simpleUnitView({
      pos: { x: dummy.pos.x, y: dummy.pos.y, z: dummy.pos.z },
      hp: dummy.hp,
    }),
    powerRate: 1,
  });
  if (inst) esPlayed++;
}

// ── 鍵盤（pure/one 邊沿） ──
const keys = new Set<string>();
const oneFrame = new Set<string>();
/** KeyR 循環 dummy 的 RENDER_TYPE（19 technique 預覽；docs06 §1） */
let dummyRenderType: RenderType = RT.RT_CARTOON_BLACK_EDGE;

window.addEventListener('keydown', (e) => {
  if (!keys.has(e.code)) oneFrame.add(e.code);
  keys.add(e.code);
  // ⑬=C：Delete = PostEffect 開關（doc06 §4 DIK_DELETE）；O = technique 循環
  if (e.code === 'Delete') post.enable = !post.enable;
  if (e.code === 'KeyO') {
    postCycleIdx = (postCycleIdx + 1) % POST_CYCLE.length;
    postForceTech = POST_CYCLE[postCycleIdx];
  }
  if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'KeyX', 'KeyZ'].includes(e.code)) e.preventDefault();
  if (e.code === 'KeyR') dummyRenderType = (((dummyRenderType as number) + 1) % 19) as RenderType;
  // 數字鍵 1-9 切換 NPC 動畫集（ANU.lua WAIT_ANIMATION_SET_NAME 同型）
  if (e.code.startsWith('Digit') && npc) {
    const n = Number(e.code.slice(5)) - 1;
    if (n >= 0 && n < npc.setNames.length) {
      npc.setIndex = n;
      npc.ticks = 0;
    }
  }
});
window.addEventListener('keyup', (e) => keys.delete(e.code));

// ── 滑鼠 → UI 虛擬座標（1280×720）→ DialogManager::MsgProc ──
const clientToUi = (e: MouseEvent): [number, number] => {
  const r = canvas.getBoundingClientRect();
  return [((e.clientX - r.left) / r.width) * UI_W, ((e.clientY - r.top) / r.height) * UI_H];
};
canvas.addEventListener('mousemove', (e) => {
  const [x, y] = clientToUi(e);
  uiMgr.msgProc({ kind: 'mouse', mouse: 'MOUSEMOVE', x, y });
});
canvas.addEventListener('mousedown', (e) => {
  if (e.button !== 0) return;
  const [x, y] = clientToUi(e);
  uiMgr.msgProc({ kind: 'mouse', mouse: 'LBUTTONDOWN', x, y });
});
canvas.addEventListener('mouseup', (e) => {
  if (e.button !== 0) return;
  const [x, y] = clientToUi(e);
  uiMgr.msgProc({ kind: 'mouse', mouse: 'LBUTTONUP', x, y });
});

const STATE_NAME: Record<number, string> = {
  [USI.USI_WAIT]: 'WAIT', [USI.USI_WALK]: 'WALK',
  [USI.USI_JUMP_UP]: 'JUMP_UP', [USI.USI_JUMP_DOWN]: 'JUMP_DOWN',
  [USI.USI_JUMP_LANDING]: 'LANDING', [USI.USI_DASH]: 'DASH',
  [ST_ATTACK_Z1]: 'COMBO_Z1', [ST_ATTACK_Z2]: 'COMBO_Z2',
};

// ── NPC 主 AI producer 端（X2GUNPCAI —— physics/10 §3）──
let aiNpc: NpcAI | null = null;
let aiStatus = '-';
let progStatus = '-';
let aiDemoState = 0;
let aiFaceRight = true;
let aiWalkSpeed = 500; // ANU_WALK.PASSIVE_SPEED_X 缺檔備援
let aiMsgName = 'NONE';
/** SCT 數值 → 名稱（status 列印用） */
const SCT_NAME: Record<number, string> = (() => {
  const m: Record<number, string> = {};
  for (const [k, v] of Object.entries(SCT)) m[v as unknown as number] = k;
  return m;
})();
/** ANU 狀態表 WAIT↔WALK 遷移子集（demo 觀察面；完整表在 ANU_WAIT/ANU_WALK） */
const AI_DEMO_RULES: Record<number, EventProcessRule[]> = {
  0: [{ type: SCT.AI_WALK, nextStateID: 1 }],
  1: [{ type: SCT.AI_WAIT, nextStateID: 0 }],
};

/**
 * 每幀（future 階段）：NpcAI producer → AiChannels → runEventProcess（§6.4）
 * → 消費訊息切 dummy 的 WAIT/WALK 狀態並沿 pathfinder 朝向橫移。
 */
function runNpcAI(dt: number): void {
  if (!aiNpc) return;
  const land = map.landPosition([dummy.pos.x, dummy.pos.y, dummy.pos.z]);
  const self: AiSelf = {
    pos: [dummy.pos.x, dummy.pos.y, dummy.pos.z],
    lineIndex: land?.lineIndex ?? 0,
    footOnLine: true,
    isRight: aiFaceRight,
    hpRatio: (dummy.hp / dummy.maxHp) * 100,
  };
  const candidates: TargetCandidate[] = [
    { uid: 1, pos: [player.pos.x, player.pos.y, player.pos.z], hp: 100, level: 1 },
  ];
  const msg = aiNpc.onFrameMove(dt, self, candidates, map, () => Math.random());
  aiMsgName = SCT_NAME[msg as unknown as number] ?? String(msg);
  runEventProcess(AI_DEMO_RULES[aiDemoState] ?? [], aiNpc.channels, {
    pendingStateChange: () => false,
    waitCooling: () => false,
    nowState: aiDemoState,
    isRight: aiFaceRight,
    allowDirChange: true,
    isAnimEnd: () => false,
    isOnSomething: () => true,
    nowSpeedY: 0,
    canDown: () => false,
    dropDown: () => {},
    setRight: (v) => { aiFaceRight = v; },
    stateChange: (n) => { aiDemoState = n; },
  });
  // WALK 狀態：沿 pathfinder 朝向（channels.aiIsRight）以步速移動（demo 無動畫狀態機）
  if (aiDemoState === 1) {
    const dir = aiNpc.channels.aiIsRight ? 1 : -1;
    dummy.moveTo(dummy.pos.x + dir * aiWalkSpeed * dt, dummy.pos.z);
  }
}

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
    runNpcAI(1 / 60); // §3 AI：targeting → moving → EventProcess → 橫移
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
      playNextEffectSet(); // ⑪ 打擊 → 輪播真 EffectSet（排程=⑨）
    }
    dmgChars.onFrameMove(1 / 60);
    effectPlayer.frameMove(1 / 60); // ⑨ 四相（Create→Delete→Update→Shake）
    effectSink.frameMove(1 / 60); // ⑪ damage/xmesh 系統逐幀
    particles.onFrameMove(1 / 60);
    loadQueue.pump(); // §5 fetch 佇列：發起/交棒/onReady
    devMgr.pumpBackground(); // §7.1 HIGH→LOW 消化 + 512KB 片預算讓位
    uiMgr.onFrameMove(1 / 60); // SetPos 補間 + 控制項（含按鈕 Point 補間）
    uiTexts.onFrameMove(1 / 60);
    if (npc && npc.ksm.ac && npc.ksm.ac.sets.length > 0) {
      const set = npc.ksm.ac.sets[npc.setIndex];
      const dur = setDuration(set);
      // LOOP（playback=0）：ticks 依 tps 推進取模
      npc.ticks = dur > 0 ? (npc.ticks + set.ticksPerSecond / 60) % dur : 0;
    }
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
      + `| dev L${devMgr.stats().loaded}/P${devMgr.stats().pending} `
      + `q${loadQueue.stats().queued}/${loadQueue.stats().inFlight}f${loadQueue.stats().failed} `
      + `| npc=${npcStatus} lua=${luaStatus} pt=${ptStatus} xm=${xmStatus}/${xmAssetsStatus}+${xmAssetsLoaded} `
      + `| es=${esStatus} play=${esPlayed}/${esTried} live=${effectPlayer.liveInstances.length} `
      + `| ${atlasStatus} `
      + `de=${deStatus} dmgLive=${damageSystem.stats().live} xmLive=${xmeshSystem.stats().live} `
      + `| RT ${TECHNIQUE_NAMES[dummyRenderType]}[R] `
      + `| ani ${player.anim.track.set?.name ?? '-'} `
      + `| ai=${aiMsgName}#${aiDemoState} ${aiStatus} `
      + `| ${progStatus}`
      + (npc && npc.ksm.ac
        ? ` ${npc.setNames[npc.setIndex]}@${Math.floor(npc.ticks)}`
        : '');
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

  // 地圖線管線（vertex buffers 必須帶 location0 —— 缺 → chromium 拒管線
  // 「attribute slot 0 not present in VertexState」，實機驗證抓）
  const lineModule = device.createShaderModule({ code: LINE_WGSL });
  const pipeLine = device.createRenderPipeline({
    layout: 'auto',
    vertex: {
      module: lineModule, entryPoint: 'vs',
      buffers: [{
        arrayStride: 12,
        attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }],
      }],
    },
    fragment: { module: lineModule, entryPoint: 'fs', targets: [{ format }] },
    primitive: { topology: 'line-list' },
    // ⑬=C depth 前置（PostEffect DepthTex；doc06 §4）
    depthStencil: {
      format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less',
    },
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

  // ── NPC 蒙皮網格（assets/04 §6：fetch 真 KSM → FVF 頂點 + attribute 分組） ──
  try {
    const res = await fetch('motion/Motion_NPC_RUBEN_ANNE.x');
    if (res.ok) {
      const ksm = parseKsm(new Uint8Array(await res.arrayBuffer()));
      const sets = ksm.ac?.sets ?? [];
      if (sets.length > 0) {
        const setNames = sets.map((x) => x.name ?? '?');
        // 每 mesh × attribute（material index）配色（doc §5：Body/HairHand/face 分區）
        const meshColors: [number, number, number, number][][] = [
          [[0.30, 0.42, 0.72, 1], [0.55, 0.40, 0.30, 1], [0.92, 0.76, 0.64, 1]],
          [[0.78, 0.80, 0.88, 1]], // Ann_Weapon
          [[0.18, 0.18, 0.22, 1]], // AttackBox dummy
        ];
        let totalVerts = 0;
        for (const m of ksm.meshes) totalVerts += m.numVertices;
        const idx: number[] = [];
        const subsets: NpcSubset[] = [];
        let vertBase = 0;
        ksm.meshes.forEach((m, mi) => {
          const indices = meshIndices(m);
          const attrs = m.attributes;
          const colorOf = (a: number): [number, number, number, number] => {
            const list = meshColors[mi] ?? [[0.6, 0.6, 0.6, 1]];
            return list[Math.min(a, list.length - 1)];
          };
          let runStart = -1;
          let runAttr = -1;
          const flush = (endEl: number): void => {
            if (runStart >= 0) {
              subsets.push({ start: runStart, count: endEl - runStart, color: colorOf(runAttr) });
            }
          };
          for (let f = 0; f < m.numFaces; f++) {
            const a = attrs && f < attrs.length ? attrs[f] : 0;
            if (a !== runAttr) {
              flush(idx.length);
              runStart = idx.length;
              runAttr = a;
            }
            for (let k = 0; k < 3; k++) idx.push(indices[f * 3 + k] + vertBase);
          }
          flush(idx.length);
          vertBase += m.numVertices;
        });
        const idx32 = ksm.meshes.some((m) => m.indexIs32);
        const vBuf = device.createBuffer({
          size: Math.max(24, totalVerts * 6 * 4),
          usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
        });
        const iBuf = device.createBuffer({
          size: Math.max(6, idx.length * (idx32 ? 4 : 2)),
          usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST,
        });
        const idxArr = idx32 ? Uint32Array.from(idx) : Uint16Array.from(idx);
        device.queue.writeBuffer(iBuf, 0, idxArr.buffer as ArrayBuffer);
        npc = {
          ksm,
          setNames,
          setIndex: 0,
          ticks: 0,
          vBuf,
          iBuf,
          idxFormat: idx32 ? 'uint32' : 'uint16',
          subsets,
          totalVerts,
          scale: 0.55,
          offset: [-250, 0, 60],
        };
        npcStatus = `${totalVerts}v/${subsets.length}sub/${setNames.length}sets`;
      } else {
        npcStatus = 'no sets';
      }
    } else {
      npcStatus = 'missing';
    }
  } catch {
    npcStatus = 'missing';
  }

  // ── Player 真檔動畫 + 蒙皮（data033 Motion_Elsword.x：7 態 KAC → SkinAnim 雙軌；
  //    0-bone dummy mesh（m6-m11）不入 buffer；缺檔 → demo box fallback） ──
  let playerSkin: {
    ksm: KsmFile;
    meshes: KsmMeshContainer[];
    parents: number[];
    combined: Float32Array;
    vBuf: GPUBuffer;
    iBuf: GPUBuffer;
    idxFormat: GPUIndexFormat;
    subsets: NpcSubset[];
  } | null = null;
  try {
    const pres = await fetch('motion/Motion_Elsword.x');
    if (pres.ok) {
      const pksm = parseKsm(new Uint8Array(await pres.arrayBuffer()));
      if (player.loadRealAnim(pksm)) {
        const meshes = pksm.meshes.filter((m) => m.bones.length > 0);
        const totalVerts = meshes.reduce((s, m) => s + m.numVertices, 0);
        // mesh → index range（per-mesh 單色 subset；vertBase 只數入選 mesh）
        const idx: number[] = [];
        const subsets: NpcSubset[] = [];
        const colors: [number, number, number, number][] = [
          [0.92, 0.76, 0.64, 1], // face/skin
          [0.82, 0.84, 0.90, 1], // armor plate
          [0.55, 0.35, 0.25, 1], // hair
          [0.70, 0.74, 0.84, 1], // cloth
          [0.85, 0.87, 0.92, 1], // trim
          [0.35, 0.38, 0.45, 1], // dark
        ];
        let vertBase = 0;
        meshes.forEach((m, mi) => {
          const start = idx.length;
          const indices = meshIndices(m);
          for (let f = 0; f < m.numFaces; f++) {
            for (let k = 0; k < 3; k++) idx.push(indices[f * 3 + k] + vertBase);
          }
          subsets.push({ start, count: idx.length - start, color: colors[mi % colors.length] });
          vertBase += m.numVertices;
        });
        const idx32 = meshes.some((m) => m.indexIs32);
        const vBuf = device.createBuffer({
          size: Math.max(24, totalVerts * 6 * 4),
          usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
        });
        const iBuf = device.createBuffer({
          size: Math.max(6, idx.length * (idx32 ? 4 : 2)),
          usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST,
        });
        const idxArr = idx32 ? Uint32Array.from(idx) : Uint16Array.from(idx);
        device.queue.writeBuffer(iBuf, 0, idxArr.buffer as ArrayBuffer);
        playerSkin = {
          ksm: pksm,
          meshes,
          parents: buildParents(pksm.frames),
          combined: new Float32Array(totalVerts * 6),
          vBuf,
          iBuf,
          idxFormat: idx32 ? 'uint32' : 'uint16',
          subsets,
        };
      }
    }
  } catch { /* 真檔缺 → demo box fallback */ }

  // ── 背景載入資料檔（rendering/07 §5：LoadQueue fetch → dm 狀態/預算） ──
  // init 不 await —— 未來幀 loadQueue.pump() 收割交棒；onReady 在 LOADED 後執行
  const decode = (rec: { data?: Uint8Array }): string =>
    new TextDecoder().decode(rec.data ?? new Uint8Array());

  loadQueue.open('data/Elsword_SwordMan.lua', EPriority.PRIORITY_HIGH, {
    onReady: (rec) => {
      try {
        const tbl = parseLuaTables(decode(rec));
        const ip = tbl.INIT_PHYSIC;
        if (ip && typeof ip === 'object' && !Array.isArray(ip)) {
          applyInitPhysic(player.physic, ip as LuaTable);
          luaStatus =
            `OK RUN=${player.physic.fRunSpeed} WALK=${player.physic.fWalkSpeed}`
            + ` JUMP=${player.physic.fJumpSpeed} DJ=${player.physic.fDashJumpSpeed}`;
        } else {
          luaStatus = 'no INIT_PHYSIC';
        }
        // ESSI_COMBO_Z1/Z2.ATTACK_TIME0 → 真攻擊判定窗（physics/07 §2.1 直吃 lua）
        const wins: { state: number; window: { start: number; end: number } }[] = [];
        const readWin = (name: string, state: number): void => {
          const entry = tbl[name];
          if (!entry || typeof entry !== 'object') return;
          const at = (entry as LuaTable).ATTACK_TIME0;
          if (!at || typeof at !== 'object') return;
          const s = (at as LuaTable)['1'];
          const e = (at as LuaTable)['2'];
          if (typeof s === 'number' && typeof e === 'number') {
            wins.push({ state, window: { start: s, end: e } });
          }
        };
        readWin('ESSI_COMBO_Z1', ST_ATTACK_Z1);
        readWin('ESSI_COMBO_Z2', ST_ATTACK_Z2);
        if (wins.length === 2) player.setAttackWindows(wins);
      } catch {
        luaStatus = 'parse-err';
      }
    },
  });

  // ⑫=B 粒子貼圖 atlas（v3 寬畫布2048×5936 全24檔956格 + 名→id 表；
  // 須早於粒子腳本 → 同優先 FIFO）
  loadQueue.open('data/particle/atlas.json', EPriority.PRIORITY_HIGH, {
    onReady: (rec) => {
      try {
        const j = JSON.parse(decode(rec)) as {
          cells: { id: number; name: string; x: number; y: number; w: number; h: number }[];
        };
        const m = new Map<string, number>();
        for (const c of j.cells) m.set(c.name.toLowerCase(), c.id);
        particleTexIds = m;
        setParticleCells(j.cells);
        atlasStatus = `atlas ${j.cells.length}`;
      } catch {
        atlasStatus = 'atlas-err';
      }
    },
  });
  loadQueue.open('data/particle/atlas.png', EPriority.PRIORITY_HIGH, {
    onReady: (rec) => {
      void createImageBitmap(new Blob([rec.data as BlobPart])).then((bm) => {
        const ctx = atlasCanvas.getContext('2d')!;
        ctx.drawImage(bm, 0, ATLAS.BAND_Y); // 粒子區 → 畫布下半（BAND_Y 起，全寬）
        // CPU 上傳路徑（實機驗證 E：copyExternalImageToTexture 於 swiftshader
        // headless 報 extraction 失敗/early-return — 見 doc05 留待）→
        // getImageData（非 premultiplied ✓）→ writeTexture（bytesPerRow=8192 ✓ 對齊）
        try {
          const px = ctx.getImageData(0, 0, ATLAS.SIZE, ATLAS.HEIGHT);
          device.queue.writeTexture(
            { texture: atlasTex }, px.data,
            { bytesPerRow: ATLAS.SIZE * 4 }, [ATLAS.SIZE, ATLAS.HEIGHT],
          );
          atlasStatus += ' +png';
        } catch (e) {
          console.error('atlas png upload failed', String(e),
            JSON.stringify({ canvas: [atlasCanvas.width, atlasCanvas.height],
              atlas: [ATLAS.SIZE, ATLAS.HEIGHT],
              tex: [atlasTex.width, atlasTex.height] }));
          atlasStatus += ' png-err';
        }
      }).catch((e: unknown) => {
        console.error('atlas png decode failed', String(e));
        atlasStatus += ' png-err';
      });
    },
  });

  // 真粒子腳本（rendering/03 §2 token-stream；data036 → 24 檔全載）：
  // cpp X2Game.cpp:1579-1625 順序 GameMajorParticle→2..23→GameMinor
  //（_INT 在 INT_RESOURCE_DEVIDE、UI*.txt 屬 UI 系統 → 不載）；
  // addTemplet = Map 後檔覆蓋先檔（cpp AddTempletSequence :1230-1241
  // 刪舊插新同語意）；tools/extract_particle_scripts.py 產出本機檔。
  const PARTICLE_SCRIPTS = [
    'GameMajorParticle.txt',
    ...Array.from({ length: 22 }, (_, i) => `GameMajorParticle${i + 2}.txt`),
    'GameMinorParticle.txt',
  ];
  let ptLoaded = 0;
  let ptSeqs = 0;
  for (const file of PARTICLE_SCRIPTS) {
    loadQueue.open(`data/particle/${file}`, EPriority.PRIORITY_HIGH, {
      onReady: (rec) => {
        try {
          const parsed = parseParticleScript(decode(rec), { textureIds: particleTexIds });
          for (const sq of parsed.sequences) particles.addTemplet(sq); // 真序列入池
          ptLoaded += 1;
          ptSeqs += parsed.sequences.length;
          ptStatus = `OK ${ptSeqs}seq/${ptLoaded}f`;
        } catch {
          ptStatus = `parse-err(${file})`;
        }
      },
    });
  }

  // 真 XMeshPlayer 腳本（rendering/03 §7 姊妹系統；data036 → GameMajorXMeshPlayer.txt）
  loadQueue.open('data/xmesh/GameMajorXMeshPlayer.txt', EPriority.PRIORITY_HIGH, {
    onReady: (rec) => {
      try {
        const parsed = parseXMeshScript(decode(rec));
        xmeshSystem.addTemplets(parsed.templets); // ⑪ main mesh 池
        xmStatus = `OK ${parsed.templets.length}t`;
      } catch {
        xmStatus = 'parse-err';
      }
    },
  });


  // ⑪ EffectSet 編排明文（data036 EffectSet.lua KLM → kl_decompile → 140,942 行）
  loadQueue.open('data/effectset/EffectSet.decompiled.lua', EPriority.PRIORITY_HIGH, {
    onReady: (rec) => {
      try {
        const parsed = parseEffectSetScript(decode(rec));
        for (const t of parsed.templets) effectPlayer.addTemplet(t);
        esStatus = `OK ${parsed.templets.length}t`;
      } catch {
        esStatus = 'parse-err';
      }
    },
  });

  // ⑪ DamageEffect 明文（data036 DamageEffect.lua KLM → 3,130 defs）
  loadQueue.open('data/damageeffect/DamageEffect.decompiled.lua', EPriority.PRIORITY_HIGH, {
    onReady: (rec) => {
      try {
        const parsed = parseDamageEffectScript(decode(rec));
        damageSystem.defs.forEach((_, k) => damageSystem.defs.delete(k));
        for (const [k, v] of parsed.defs) damageSystem.defs.set(k, v);
        deStatus = `OK ${parsed.defs.size}def`;
      } catch {
        deStatus = 'parse-err';
      }
    },
  });

  // ANU 主 AI producer 端（X2GUNPCAI —— physics/10 §3 demo 觀察面）
  loadQueue.open('data/ANU.lua', EPriority.PRIORITY_HIGH, {
    onReady: (rec) => {
      try {
        const tbl = parseLuaTables(decode(rec));
        aiNpc = new NpcAI(tbl.INIT_AI as LuaTable);
        const w = (tbl.ANU_WALK as LuaTable | undefined)?.PASSIVE_SPEED_X;
        if (typeof w === 'number') aiWalkSpeed = w; // INIT_PHYSIC.PASSIVE_SPEED_X
        aiStatus = `ok@walk${aiWalkSpeed}`;
      } catch {
        aiStatus = 'err';
      }
    },
  });

  // progress 資料（physics/08–09）：Enum 先行 → 依賴的 Buff/Skill 才 open（§2 載入序）
  const refreshProg = (): void => {
    progStatus = progParts.enum
      ? `buff=${progParts.buff} skill=${progParts.skill}/${progParts.trees}`
      : progStatus;
  };
  loadQueue.open('data/Enum.lua', EPriority.PRIORITY_LOW, {
    onReady: (rec) => {
      try {
        enumsTbl = parseLuaTables(decode(rec));
        progParts.enum = true;
        progStatus = 'enum…';
        loadQueue.open('data/BattleFieldBuffTemplet.lua', EPriority.PRIORITY_LOW, {
          onReady: (r2) => {
            try {
              const buffs = loadBuffTempletsFromLua(decode(r2), enumsTbl!);
              progParts.buff = buffs.length;
              refreshProg();
            } catch {
              progStatus = 'buff-err';
            }
          },
        });
        loadQueue.open('data/NewSkillTempletVer2.lua', EPriority.PRIORITY_LOW, {
          onReady: (r2) => {
            try {
              const { templts, trees } = loadSkillTempletsFromLua(decode(r2), enumsTbl!);
              progParts.skill = templts.length;
              progParts.trees = trees.length;
              refreshProg();
            } catch {
              progStatus = 'skill-err';
            }
          },
        });
      } catch {
        progStatus = 'enum-err';
      }
    },
  });

  // 字元 atlas（doc05 §3：預烘焙字型 atlas；cell0=白 → 純色粒子不變）
  const atlasCanvas = document.createElement('canvas');
  atlasCanvas.width = ATLAS.SIZE;
  atlasCanvas.height = ATLAS.HEIGHT; // 左上字元格 + 下半粒子區（v3 2048×7680）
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
    size: [ATLAS.SIZE, ATLAS.HEIGHT],
    format: 'rgba8unorm',
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
  });
  // glyph 上傳：CPU readback 路徑（同 png — copyExternalImageToTexture 對
  // 大 2D canvas 於實機環境不穩，doc05 E 驗證抓）
  {
    const px = atlasCanvas.getContext('2d')!
      .getImageData(0, 0, ATLAS.SIZE, ATLAS.HEIGHT);
    device.queue.writeTexture(
      { texture: atlasTex }, px.data,
      { bytesPerRow: ATLAS.SIZE * 4 }, [ATLAS.SIZE, ATLAS.HEIGHT],
    );
  }
  console.log('[atlas] glyph upload ok', ATLAS.SIZE, ATLAS.HEIGHT);

  // 粒子管線（§8：blend per sequence；逐幀四邊形 + atlas 採樣，doc05 §3）
  // TEX0UV 套用（cpp:3981-4007 角點+offset；atlas 等價 = cell 內 per-pixel
  // 包裹 —— off=0 走原路徑零回歸；真檔值為整數捲動 ±1..±15）
  const partModule = device.createShaderModule({
    code: /* wgsl */ `
struct Cam { viewProj : mat4x4f };
struct VOut {
  @builtin(position) pos : vec4f,
  @location(0) color : vec4f,
  @location(1) uv : vec2f,
  @location(2) off : vec2f,
  @location(3) cell : vec4f,
};
@group(0) @binding(0) var samp : sampler;
@group(0) @binding(1) var atlas : texture_2d<f32>;
@group(0) @binding(2) var<uniform> cam : Cam; // 缺 <uniform> → chromium158 拒（實機驗證抓）
@vertex fn vs(
  @location(0) p : vec3f, @location(1) c : vec4f, @location(2) t : vec2f,
  @location(3) o : vec2f, @location(4) cl : vec4f,
) -> VOut {
  var r : VOut; r.pos = cam.viewProj * vec4f(p, 1.0); r.color = c;
  r.uv = t; r.off = o; r.cell = cl; return r;
}
@fragment fn fs(i : VOut) -> @location(0) vec4f {
  var a : vec2f = i.uv;
  if (i.off.x != 0.0 || i.off.y != 0.0) {
    // cell 內單位角點 + 偏移 → fract 包裹（sampler wrap 對位）；
    // 整數偏移時邊緣角點保持 1.0（= offset0 同圖樣）
    let mn : vec2f = i.cell.xy;
    let sz : vec2f = i.cell.zw;
    let corner : vec2f = (i.uv - mn) / sz;
    let x : vec2f = corner + i.off;
    var wx : f32 = x.x - floor(x.x);
    var wy : f32 = x.y - floor(x.y);
    if (wx == 0.0 && corner.x >= 1.0) { wx = 1.0; }
    if (wy == 0.0 && corner.y >= 1.0) { wy = 1.0; }
    a = mn + vec2f(wx, wy) * sz;
  }
  return textureSample(atlas, samp, a) * i.color;
}
`,
  });
  // ⑬=C 顯式共用 layout（世界管線帶 depth、UI 管線不帶 —— swapchain pass 無 depth attach）
  const partBGL = device.createBindGroupLayout({
    entries: [
      { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
        sampler: { type: 'filtering' } },
      { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
      { binding: 2, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform' } },
    ],
  });
  const partPL = device.createPipelineLayout({ bindGroupLayouts: [partBGL] });
  const partVertex: GPUVertexState = {
    module: partModule, entryPoint: 'vs',
    buffers: [{
      arrayStride: 60, // pos3 + color4 + uv2 + texOff2 + cell4（TEX0UV 包裹）
      attributes: [
        { shaderLocation: 0, offset: 0, format: 'float32x3' },
        { shaderLocation: 1, offset: 12, format: 'float32x4' },
        { shaderLocation: 2, offset: 28, format: 'float32x2' },
        { shaderLocation: 3, offset: 36, format: 'float32x2' },
        { shaderLocation: 4, offset: 44, format: 'float32x4' },
      ],
    }],
  };
  const partFragment: GPUFragmentState = {
    module: partModule, entryPoint: 'fs',
    targets: [{
      format,
      blend: { // SourceBlendMode=SRCALPHA / Dest=INVSRCALPHA（§2）
        color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
        alpha: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
      },
    }],
  };
  const pipePart = device.createRenderPipeline({
    layout: partPL,
    vertex: partVertex,
    fragment: partFragment,
    primitive: { topology: 'triangle-list' },
    // 世界粒子：寫深度（DOF DepthTex 前置）；透明序 = 現行繪序
    depthStencil: {
      format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less',
    },
  });
  /** UI 粒子：無 depth（swapchain post pass 無 depth attach；同 shader/layout） */
  const pipePartUI = device.createRenderPipeline({
    layout: partPL,
    vertex: partVertex,
    fragment: partFragment,
    primitive: { topology: 'triangle-list' },
  });
  const MAX_PART_VERTS = 4096 * 6;
  const partBuf = device.createBuffer({
    size: MAX_PART_VERTS * 60,
    usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
  });
  // 兩個 bind group 同構：世界（viewProj）/ UI（identity → NDC 直通）
  const partCamBuf = device.createBuffer({
    size: 64, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });
  const uiCamBuf = device.createBuffer({
    size: 64, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });
  device.queue.writeBuffer(
    uiCamBuf, 0,
    new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]).buffer as ArrayBuffer,
  );
  const partLayout = partBGL;
  const mkPartBind = (camBuf: GPUBuffer): GPUBindGroup =>
    device.createBindGroup({
      layout: partLayout,
      entries: [
        { binding: 0, resource: device.createSampler({ magFilter: 'linear', minFilter: 'linear' }) },
        { binding: 1, resource: atlasTex.createView() },
        { binding: 2, resource: { buffer: camBuf } },
      ],
    });
  const partBind = mkPartBind(partCamBuf); // 世界粒子
  const partBindUI = mkPartBind(uiCamBuf); // UI（screen space）

  // ── ⑯ XMesh mesh 渲染管線（⑭⑮ 基礎上深化）：半 Lambert + Blinn-Phong +
  //    emissive（D3DX Material：diffuse/power/specular/emissive；EffectInstance
  //    真檔 0 使用）、cull none（D3DCULL_NONE）、depth24plus 寫入、
  //    per-templet blend 變體（xMeshBlendFactor；無映射回退 alpha）。
  //    法線 null（多數檔無 MeshNormals）→ fullbright。──
  const xMeshModule = device.createShaderModule({ code: X_MESH_WGSL });
  const xMeshBGL = device.createBindGroupLayout({
    entries: [
      { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
        buffer: { type: 'uniform' } },
      { binding: 1, visibility: GPUShaderStage.FRAGMENT,
        texture: { sampleType: 'float' } },
      { binding: 2, visibility: GPUShaderStage.FRAGMENT,
        sampler: { type: 'filtering' } },
    ],
  });
  /** ⑯-C blend 變體：per (src,dest) 建管線、快取；未映射 → alpha 回退 */
  const xMeshPipes = new Map<string, GPURenderPipeline>();
  const xMeshPipeFor = (src: string, dst: string): GPURenderPipeline => {
    const key = `${src}|${dst}`;
    let pipe = xMeshPipes.get(key);
    if (!pipe) {
      const sf = xMeshBlendFactor(src) ?? 'src-alpha';
      const df = xMeshBlendFactor(dst) ?? 'one-minus-src-alpha';
      pipe = device.createRenderPipeline({
        layout: device.createPipelineLayout({ bindGroupLayouts: [xMeshBGL] }),
        vertex: {
          module: xMeshModule, entryPoint: 'vs',
          buffers: [{
            arrayStride: 32, // pos3 + normal3 + uv2
            attributes: [
              { shaderLocation: 0, offset: 0, format: 'float32x3' },
              { shaderLocation: 1, offset: 12, format: 'float32x3' },
              { shaderLocation: 2, offset: 24, format: 'float32x2' },
            ],
          }],
        },
        fragment: {
          module: xMeshModule, entryPoint: 'fs',
          targets: [{
            format,
            blend: {
              color: { srcFactor: sf, dstFactor: df, operation: 'add' },
              alpha: { srcFactor: sf, dstFactor: df, operation: 'add' },
            },
          }],
        },
        primitive: { topology: 'triangle-list', cullMode: 'none' },
        depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' },
      });
      xMeshPipes.set(key, pipe);
    }
    return pipe;
  };
  // ── X_MESH 卡通變體（RT_CARTOON* 描邊；cartoon.ts X_MESH_CARTOON_WGSL）
  //    UBO 約定：mvp=viewProj、model=世界（見 WGSL 檔頭）；ramp=CTT_NORMAL
  //    （粒子 cpp:4884 固定；XMesh templet cartoonTexType demo 僅 CTT_NORMAL/
  //    CTT_RED —— RED 留待，0 實例外的值走 NORMAL）。──
  const xMeshCartoonModule = device.createShaderModule({ code: X_MESH_CARTOON_WGSL });
  const xMeshCartoonBGL = device.createBindGroupLayout({
    entries: [
      { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
      { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
      { binding: 2, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
    ],
  });
  const xMeshCartoonPipes = new Map<'cel' | 'outline', GPURenderPipeline>();
  const xMeshCartoonPipe = (kind: 'cel' | 'outline'): GPURenderPipeline => {
    let p = xMeshCartoonPipes.get(kind);
    if (!p) {
      p = device.createRenderPipeline({
        layout: device.createPipelineLayout({ bindGroupLayouts: [xMeshCartoonBGL] }),
        vertex: {
          module: xMeshCartoonModule,
          entryPoint: kind === 'cel' ? 'vs' : 'vsOutline',
          buffers: [{
            arrayStride: 32, // pos3 + normal3 + uv2（uv 不讀）
            attributes: [
              { shaderLocation: 0, offset: 0, format: 'float32x3' },
              { shaderLocation: 1, offset: 12, format: 'float32x3' },
            ],
          }],
        },
        fragment: {
          module: xMeshCartoonModule,
          entryPoint: kind === 'cel' ? 'fsCartoonX' : 'fsEdgeX',
          targets: [{
            format,
            blend: {
              color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
              alpha: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
            },
          }],
        },
        primitive: {
          topology: 'triangle-list',
          cullMode: kind === 'cel' ? 'none' : 'front', // outline = 反面外殼
        },
        depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' },
      });
      xMeshCartoonPipes.set(kind, p);
    }
    return p;
  };
  // 綁定：xMeshUBO + ramp(CTT_NORMAL) + sampler（粒子 mesh 固定 CTT_NORMAL）
  // —— xMeshUBO 於下方宣告後建立（TDZ）
  let xMeshCartoonBind: GPUBindGroup | null = null;
  /** RT 名 → 卡通描邊繪製計畫（null → 標準 xMesh 管線）。
   *  語意：variantFor（techniques 19 變體表）shading=cartoon 才走本管線；
   *  REAL/FADE（資料共8+實例）/LIGHT_FLOW/ADD_* → 標準（檔頭未接清單）。
   *  描邊寬 = cpp :4888-4891（距離>700 → dist/1000，否則預設 1.2）。 */
  const xMeshCartoonPlan = (
    rtName: string,
    color: readonly [number, number, number, number],
    pos: readonly [number, number, number],
  ): {
    cel: GPURenderPipeline; outline: GPURenderPipeline | null;
    edgeOnly: boolean;
    outlineColor: [number, number, number, number];
    outlineWidth: number;
  } | null => {
    const rt = (RT as Record<string, number | undefined>)[rtName];
    if (rt === undefined) return null;
    const variant = variantFor(rt);
    // cartoon 染色（cel/雙 pass）或 edgeOnly 單 pass 外框才走本管線；
    // REAL/FADE/FLOW/ADD_* → 標準（檔頭未接清單）
    if (variant.additive) return null;
    if (variant.shading !== 'cartoon' && !variant.edgeOnly) return null;
    const d = Math.hypot(pos[0] - cam.eye[0], pos[1] - cam.eye[1], pos[2] - cam.eye[2]);
    return {
      cel: xMeshCartoonPipe('cel'),
      outline: variant.outlinePass || variant.edgeOnly ? xMeshCartoonPipe('outline') : null,
      edgeOnly: variant.edgeOnly,
      outlineColor: rtName === 'RT_CARTOON_COLOR_EDGE' || rtName === 'RT_COLOR_EDGE'
        ? [color[0], color[1], color[2], color[3]] : [0, 0, 0, 1],
      outlineWidth: d > 700 ? d / 1000 : CARTOON_OUTLINE_WIDTH,
    };
  };
  const xMeshSampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });
  /** ⑯ UBO：mvp16+model16+color4+light4+emissive4+specular4+eye4+texOffset8 = 224B */
  const xMeshUBO = device.createBuffer({ size: 224, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }); // 208B + texOffset8 → 224
  xMeshCartoonBind = device.createBindGroup({
    layout: xMeshCartoonBGL,
    entries: [
      { binding: 0, resource: { buffer: xMeshUBO } },
      { binding: 1, resource: buildCelRampTexture(device, CTT.CTT_NORMAL).createView() },
      { binding: 2, resource: device.createSampler({ magFilter: 'linear', minFilter: 'linear' }) },
    ],
  });
  // ⑯ 光照：卡通同向 lightPos [0.5,1,-0.3]（renderTypes.ts:115 預設）+ 環境光 0.4
  const _ml = Math.hypot(0.5, 1, -0.3);
  const MESH_LIGHT: [number, number, number, number] = [0.5 / _ml, 1 / _ml, -0.3 / _ml, 0.4];
  interface XMeshGpuMesh { vbo: GPUBuffer; ibo: GPUBuffer; count: number }
  interface XMeshAsset {
    roots: XFrameNode[];
    animSets: Map<string, XAnimation[]>;
    /** set 名 → 時長（sec）；播放層 §3 TransT / §4 結束界（docs02） */
    setDurations: Map<string, number>;
    materials: Map<string, XMaterial>;
    bind: GPUBindGroup | null;
    meshes: Map<XMeshData, XMeshGpuMesh>;
    /** D 類：任一 mesh 有 SkinWeights → 蒙皮路徑（收集骨世界表） */
    hasSkin: boolean;
  }
  const xMeshAssets = new Map<string, XMeshAsset>();
  // 播放層（docs02 §3）：實例 frameMove 前取 set 時長表
  const durationProvider = (f: string): Map<string, number> | undefined =>
    xMeshAssets.get(f)?.setDurations;
  xmeshSystem.setDurationProvider(durationProvider);
  damageSystem.setDurationProvider(durationProvider); // 補接（留待 B）同路
  /** XMeshData → interleave VBO(pos3+normal3+uv2) + Uint32 IBO（面 fan 拆三角） */
  const buildXMeshGpu = (mesh: XMeshData, asset: XMeshAsset): void => {
    const nV = mesh.positions.length / 3;
    const vert = new Float32Array(nV * 8);
    for (let v = 0; v < nV; v++) {
      vert[v * 8] = mesh.positions[v * 3];
      vert[v * 8 + 1] = mesh.positions[v * 3 + 1];
      vert[v * 8 + 2] = mesh.positions[v * 3 + 2];
      vert[v * 8 + 3] = mesh.normals ? mesh.normals[v * 3] : 0;
      vert[v * 8 + 4] = mesh.normals ? mesh.normals[v * 3 + 1] : 0;
      vert[v * 8 + 5] = mesh.normals ? mesh.normals[v * 3 + 2] : 0;
      vert[v * 8 + 6] = mesh.uvs ? mesh.uvs[v * 2] : 0;
      vert[v * 8 + 7] = mesh.uvs ? mesh.uvs[v * 2 + 1] : 0;
    }
    const idx: number[] = [];
    for (const f of mesh.faces) {
      for (let k = 1; k + 1 < f.length; k++) idx.push(f[1], f[k], f[k + 1]); // fan
    }
    const vbo = device.createBuffer({ size: vert.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(vbo, 0, vert.buffer as ArrayBuffer);
    const ibo = device.createBuffer({ size: idx.length * 4, usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(ibo, 0, new Uint32Array(idx).buffer as ArrayBuffer);
    asset.meshes.set(mesh, { vbo, ibo, count: idx.length });
  };
  // ── D 類 XSkinMesh CPU 蒙皮：可成長 scratch VBO（stride32 同 buildXMeshGpu）
  let skinVbo: GPUBuffer | null = null;
  let skinVboSize = 0;
  const skinScratch = (mesh: XMeshData, pos: Float32Array, nrm: Float32Array | null): GPUBuffer => {
    const nV = pos.length / 3;
    const data = new Float32Array(nV * 8);
    for (let v = 0; v < nV; v++) {
      data[v * 8] = pos[v * 3];
      data[v * 8 + 1] = pos[v * 3 + 1];
      data[v * 8 + 2] = pos[v * 3 + 2];
      data[v * 8 + 3] = nrm ? nrm[v * 3] : 0;
      data[v * 8 + 4] = nrm ? nrm[v * 3 + 1] : 0;
      data[v * 8 + 5] = nrm ? nrm[v * 3 + 2] : 0;
      data[v * 8 + 6] = mesh.uvs ? mesh.uvs[v * 2] : 0;
      data[v * 8 + 7] = mesh.uvs ? mesh.uvs[v * 2 + 1] : 0;
    }
    const need = data.byteLength;
    if (skinVbo === null || skinVboSize < need) {
      skinVbo?.destroy();
      skinVboSize = Math.max(need, 16384);
      skinVbo = device.createBuffer({
        size: skinVboSize,
        usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
      });
    }
    device.queue.writeBuffer(skinVbo, 0, data.buffer as ArrayBuffer);
    return skinVbo;
  };

  // ── ⑮ 全 .X 資產（extract_xmesh.py v2：1,264 筆 manifest）：
  //    manifest 先載；個別 .X/PNG 實例首用才 fetch/parse（懶載入）。
  //    kom 不在本機的 34 檔不在 manifest → 像 cpp 開檔失敗一樣 skip。──
  const xMeshManifest = new Map<string, { texture: string | null }>();
  const xMeshPending = new Set<string>();
  const xMeshFailed = new Set<string>();
  const mkXMeshBind = (view: GPUTextureView): GPUBindGroup =>
    device.createBindGroup({
      layout: xMeshBGL,
      entries: [
        { binding: 0, resource: { buffer: xMeshUBO } },
        { binding: 1, resource: view },
        { binding: 2, resource: xMeshSampler },
      ],
    });
  /** 無貼圖 .X（多數）→ 白底 fallback（材質色由 color uniform 近似） */
  const xMeshWhiteTex = device.createTexture({
    size: [1, 1], format: 'rgba8unorm',
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  });
  device.queue.writeTexture(
    { texture: xMeshWhiteTex },
    new Uint8Array([255, 255, 255, 255]), { bytesPerRow: 4 }, [1, 1],
  );
  const xMeshWhiteBind = mkXMeshBind(xMeshWhiteTex.createView());
  /** texture png → bind（Promise 快取：並發首用只 fetch 一次） */
  const xMeshTexBinds = new Map<string, Promise<GPUBindGroup>>();
  const ensureTexBind = (png: string): Promise<GPUBindGroup> => {
    let pr = xMeshTexBinds.get(png);
    if (!pr) {
      pr = (async (): Promise<GPUBindGroup> => {
        const img = await createImageBitmap(await (await fetch(`data/xmesh/${png}`)).blob());
        const tex = device.createTexture({
          size: [img.width, img.height], format: 'rgba8unorm',
          usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST
            | GPUTextureUsage.RENDER_ATTACHMENT,
        });
        // CPU 上傳（實機驗證 E：copyExternalImageToTexture 對 canvas/bitmap
        // 源在 swiftshader headless 靜默 early-return「fails extracting」→ 白貼圖）
        const cv = new OffscreenCanvas(img.width, img.height);
        const cx = cv.getContext('2d')!;
        cx.drawImage(img, 0, 0);
        const px = cx.getImageData(0, 0, img.width, img.height);
        const rowB = img.width * 4;
        const aligned = (rowB + 255) & ~255; // writeTexture 要求 256 對齊
        if (aligned === rowB) {
          device.queue.writeTexture(
            { texture: tex }, px.data, { bytesPerRow: aligned }, [img.width, img.height],
          );
        } else {
          const padded = new Uint8Array(aligned * img.height);
          for (let y = 0; y < img.height; y++) {
            padded.set(px.data.subarray(y * rowB, (y + 1) * rowB), y * aligned);
          }
          device.queue.writeTexture(
            { texture: tex }, padded, { bytesPerRow: aligned }, [img.width, img.height],
          );
        }
        return mkXMeshBind(tex.createView());
      })();
      xMeshTexBinds.set(png, pr);
    }
    return pr;
  };
  const ensureXMesh = async (file: string): Promise<void> => {
    try {
      const entry = xMeshManifest.get(file);
      if (!entry) { xMeshFailed.add(file); return; }
      // ⑰ 任意格式：文字（xof 0303txt）與 bzip 二進位（1,061 檔）統一入口
      const bytes = new Uint8Array(await (await fetch(`data/xmesh/${file}`)).arrayBuffer());
      const xf = parseXFileBytes(bytes);
      const bind = entry.texture ? await ensureTexBind(entry.texture) : xMeshWhiteBind;
      // 播放層（docs02 §3/§4）：set 時長表（tick → 秒；空軌 set = 0）
      const setDurations = new Map<string, number>();
      for (const [name, tracks] of xf.animSets) {
        let maxTick = 0;
        for (const a of tracks) {
          for (const tr of [a.rot, a.pos, a.scale]) {
            if (tr && tr.times.length > 0) {
              maxTick = Math.max(maxTick, tr.times[tr.times.length - 1]);
            }
          }
        }
        setDurations.set(name, maxTick / X_TICKS_PER_SECOND);
      }
      const asset: XMeshAsset = {
        roots: xf.frames, animSets: xf.animSets, setDurations,
        materials: xf.materials, bind,
        meshes: new Map(), hasSkin: false,
      };
      const build = (node: XFrameNode): void => {
        if (node.mesh) {
          buildXMeshGpu(node.mesh, asset);
          if (node.mesh.skins.length > 0) asset.hasSkin = true; // D 類蒙皮
        }
        for (const c of node.children) build(c);
      };
      for (const r of xf.frames) build(r);
      xMeshAssets.set(file, asset);
      xmAssetsLoaded = xMeshAssets.size;
    } catch {
      xMeshFailed.add(file); // 壞檔/404 → 不重試
    } finally {
      xMeshPending.delete(file);
    }
  };
  const triggerXMesh = (file: string): void => {
    if (xMeshAssets.has(file) || xMeshPending.has(file) || xMeshFailed.has(file)) return;
    if (!xMeshManifest.has(file)) { xMeshFailed.add(file); return; }
    xMeshPending.add(file);
    void ensureXMesh(file);
  };
  void (async (): Promise<void> => {
    try {
      const man = await (await fetch('data/xmesh/meshes.json')).json() as {
        meshes: { file: string; texture: string | null }[];
      };
      for (const e of man.meshes) xMeshManifest.set(e.file, { texture: e.texture });
      xmAssetsStatus = `idx${xMeshManifest.size}`;
    } catch {
      xmAssetsStatus = 'err';
    }
  })();

  // ── ⑬=C PostEffect RT/depth 接線（KTDGPostEffect.cpp:45 m_fTexScale=2、
  //    :135 RT=viewport×texScale、:172 DepthTex handle；doc06 §4 DIK_DELETE）
  //    post/POST_CYCLE/postForceTech 為模組域（keydown 在模組層）──
  const postTexSize = device.createBuffer({
    size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });
  // 全屏 quad（clip space；v0=上 → RT row0 與螢幕同向）
  const postQuad = device.createBuffer({
    size: 6 * 16, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
  });
  device.queue.writeBuffer(postQuad, 0, new Float32Array([
    -1, 1, 0, 0, 1, 1, 1, 0, 1, -1, 1, 1,
    -1, 1, 0, 0, 1, -1, 1, 1, -1, -1, 0, 1,
  ]).buffer as ArrayBuffer);
  const postBGL = device.createBindGroupLayout({
    entries: [
      { binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
      // depth24plus 只支援 unfilterable-float（spec：depth 格式無 float sample type）
      { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'unfilterable-float' } },
      { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
      { binding: 3, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
      { binding: 4, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
      { binding: 5, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'non-filtering' } },
    ],
  });
  const postPL = device.createPipelineLayout({ bindGroupLayouts: [postBGL] });
  const postModule = device.createShaderModule({ code: POST_EFFECT_WGSL });
  const mkPostPipe = (fs: string): GPURenderPipeline => device.createRenderPipeline({
    layout: postPL,
    vertex: {
      module: postModule, entryPoint: 'vsPassthrough',
      buffers: [{
        arrayStride: 16,
        attributes: [
          { shaderLocation: 0, offset: 0, format: 'float32x2' },
          { shaderLocation: 1, offset: 8, format: 'float32x2' },
        ],
      }],
    },
    fragment: { module: postModule, entryPoint: fs, targets: [{ format }] },
    primitive: { topology: 'triangle-list' },
  });
  const postPipes = {
    passthrough: mkPostPipe('psPassthrough'), // [0] + 關閉時 blit
    depth: mkPostPipe('psDepth'),             // [1] DepthTex 視圖
    blurH: mkPostPipe('psBlurH'),             // [2]/[3] H pass
    blurV: mkPostPipe('psBlurV'),             // [2]/[3] V pass
    dof: mkPostPipe('psDof'),                 // [3] DOF（fx:247-299）
    filter01: mkPostPipe('psFilter01'),       // [4] 無資產 → 不入手動循環
  };
  const postSamp = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });
  const postDepthSamp = device.createSampler(); // nearest（depth unfilterable → non-filtering）
  interface SceneRT {
    color: GPUTexture; depth: GPUTexture; blurA: GPUTexture; blurB: GPUTexture;
    /** tex0=scene、depth=DepthTex、filter=blurB（passthrough/depth/dof/filter01 共用） */
    bindScene: GPUBindGroup;
    /** V pass：tex0=blurA（filter 綁 blurA 避免與 attachment 同紋理） */
    bindV: GPUBindGroup;
    w: number; h: number;
  }
  let sceneRT: SceneRT | null = null;
  let directDepth: GPUTexture | null = null; // post 關閉路徑的 depth（canvas 尺寸）
  const mkRT = (w: number, h: number): SceneRT => {
    const mk = (f: GPUTextureFormat, usage: GPUTextureUsageFlags): GPUTexture =>
      device.createTexture({ size: [w, h], format: f, usage });
    const tu = GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT;
    const color = mk('rgba8unorm', tu);
    const depth = mk('depth24plus', tu);
    const blurA = mk('rgba8unorm', tu);
    const blurB = mk('rgba8unorm', tu);
    device.queue.writeBuffer(postTexSize, 0, new Float32Array([w, h]).buffer as ArrayBuffer);
    const mkBind = (t0: GPUTexture, fl: GPUTexture): GPUBindGroup =>
      device.createBindGroup({
        layout: postBGL,
        entries: [
          { binding: 0, resource: t0.createView() },
          { binding: 1, resource: depth.createView() },
          { binding: 2, resource: fl.createView() },
          { binding: 3, resource: postSamp },
          { binding: 4, resource: { buffer: postTexSize } },
          { binding: 5, resource: postDepthSamp },
        ],
      });
    return {
      color, depth, blurA, blurB,
      bindScene: mkBind(color, blurB),
      bindV: mkBind(blurA, blurA),
      w, h,
    };
  };
  /** 每幀尺寸檢查：canvas 變動 → 重建 RT（cpp:135 viewport×texScale，上限 maxDim 夾） */
  const ensureRT = (): void => {
    const w = Math.max(1, canvas.width);
    const h = Math.max(1, canvas.height);
    if (!sceneRT || sceneRT.w !== w || sceneRT.h !== h) {
      sceneRT?.color.destroy();
      sceneRT?.depth.destroy();
      sceneRT?.blurA.destroy();
      sceneRT?.blurB.destroy();
      const maxDim = device.limits.maxTextureDimension2D;
      let scale = post.texScale;
      if (Math.max(w, h) * scale > maxDim) scale = maxDim / Math.max(w, h);
      sceneRT = mkRT(Math.max(1, Math.floor(w * scale)), Math.max(1, Math.floor(h * scale)));
    }
    if (!directDepth || directDepth.width !== w || directDepth.height !== h) {
      directDepth?.destroy();
      directDepth = device.createTexture({
        size: [w, h], format: 'depth24plus', usage: GPUTextureUsage.RENDER_ATTACHMENT,
      });
    }
  };

  // 單位 RenderParam（單位預設 RT_CARTOON_BLACK_EDGE；受擊換 CTT_DAMAGE — §3）
  const playerParam: RenderParam = { ...defaultRenderParam(), color: [1.0, 0.85, 0.2, 1] };
  const dummyParam: RenderParam = { ...defaultRenderParam(), color: [0.9, 0.3, 0.28, 1] };

  let drawN = 0; // 實機驗證：幀診斷（前3幀 postOn/submit）
  return () => {
    const viewProj = lookAtLH(cam.eye, cam.lookAt);
    // Billboard 用（render/billboard.ts）：lookAtLH 回的即 view（flat col-major）
    const view = viewProj;
    const swapView = ctx.getCurrentTexture().createView();
    ensureRT();

    const enc = device.createCommandEncoder();
    // ⑬=C 場景 pass：post 開 → RT(texScale×)+depth；關 → swapchain+directDepth
    const postOn = post.enable && post.beginRender();
    const pass = enc.beginRenderPass({
      colorAttachments: [{
        view: postOn ? sceneRT!.color.createView() : swapView,
        clearValue: { r: 0.05, g: 0.07, b: 0.1, a: 1 }, loadOp: 'clear', storeOp: 'store',
      }],
      depthStencilAttachment: {
        view: (postOn ? sceneRT!.depth : directDepth!).createView(),
        depthClearValue: 1,
        depthLoadOp: 'clear',
        depthStoreOp: 'store',
      },
    });

    // ① 地圖線
    device.queue.writeBuffer(lineCamBuf, 0, viewProj.buffer as ArrayBuffer);
    device.queue.writeBuffer(partCamBuf, 0, viewProj.buffer as ArrayBuffer);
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
      // §8.1/techniques：renderType → pipeline 變體 + 條件外框 + CTT ramp
      const uv = variantFor(p.renderType);
      const staging = new ArrayBuffer(CARTOON_UNIFORM_SIZE);
      packCartoonUniform(staging, viewProj, p, cam.eye);
      device.queue.writeBuffer(cartoon.uniformBuf, 0, staging);
      pass.setBindGroup(0, cartoon.rampGroups[p.cartoonTexType]);
      pass.setVertexBuffer(0, unitVerts);
      pass.setIndexBuffer(unitIdx, 'uint16');
      pass.setPipeline(cartoon.pipelines[uv.pipeline]);
      pass.drawIndexed(36);
      if (uv.outlinePass) { // p1 黑邊（cull front 法線膨脹；RT 1–4 才有）
        pass.setPipeline(cartoon.pipelines.outline);
        pass.drawIndexed(36);
      }
    };

    // KeyR 循環 dummy technique（§1）；flow 型：wide>0 + impact 隨時間驅動
    dummyParam.renderType = dummyRenderType;
    if (variantFor(dummyRenderType).shading === 'flow') {
      dummyParam.fLightFlowWide = 0.6;
      dummyParam.fLightFlowImpact = performance.now() / 400;
    }
    // ②a Player 蒙皮（rendering/02 §7：evaluatePose 雙軌 → poseToLocals →
    //     world → palette → CPU 蒙皮；頂點加 player.pos；缺真檔 → demo box）
    if (playerSkin) {
      const pose = player.anim.evaluatePose();
      const locals = poseToLocals(pose, playerSkin.ksm.frames);
      const world = evaluateWorld(locals, playerSkin.parents);
      let base = 0;
      for (const m of playerSkin.meshes) {
        const sm = ksmSkinMesh(m, computePalette(m, world)); // animEval 版（KSM）
        for (let v = 0; v < sm.numVerts; v++) {
          const d = (base + v) * 6;
          playerSkin.combined[d] = sm.verts[v * 6] + player.pos.x;
          playerSkin.combined[d + 1] = sm.verts[v * 6 + 1] + player.pos.y;
          playerSkin.combined[d + 2] = sm.verts[v * 6 + 2] + player.pos.z;
          playerSkin.combined[d + 3] = sm.verts[v * 6 + 3];
          playerSkin.combined[d + 4] = sm.verts[v * 6 + 4];
          playerSkin.combined[d + 5] = sm.verts[v * 6 + 5];
        }
        base += sm.numVerts;
      }
      device.queue.writeBuffer(playerSkin.vBuf, 0, playerSkin.combined.buffer as ArrayBuffer);
      pass.setVertexBuffer(0, playerSkin.vBuf);
      pass.setIndexBuffer(playerSkin.iBuf, playerSkin.idxFormat);
      const pStaging = new ArrayBuffer(CARTOON_UNIFORM_SIZE);
      const pvv = variantFor(defaultRenderParam().renderType);
      for (const sub of playerSkin.subsets) {
        const pp: RenderParam = { ...defaultRenderParam(), color: sub.color };
        packCartoonUniform(pStaging, viewProj, pp, cam.eye);
        device.queue.writeBuffer(cartoon.uniformBuf, 0, pStaging);
        pass.setBindGroup(0, cartoon.rampGroups[pp.cartoonTexType]);
        pass.setPipeline(cartoon.pipelines[pvv.pipeline]);
        pass.drawIndexed(sub.count, sub.start);
        if (pvv.outlinePass) {
          pass.setPipeline(cartoon.pipelines.outline);
          pass.drawIndexed(sub.count, sub.start);
        }
      }
    } else {
      // 動畫 root 擺動（rendering/02 MotionOffset 語意，×4 放大可視）
      drawUnit(player.pos.x, player.pos.y + player.animOffsetY * 4, player.pos.z, playerParam, 0);
    }
    drawUnit(dummy.pos.x, dummy.pos.y, dummy.pos.z, dummyParam, dummy.hitFlash);

    // ②b NPC 蒙皮網格（assets/04 §6：KAC 採樣 → palette → CPU 蒙皮 → 卡通雙 pass）
    if (npc && npc.ksm.ac && npc.ksm.ac.sets.length > 0) {
      const set = npc.ksm.ac.sets[npc.setIndex];
      const skinned = skinFrame(npc.ksm, set, npc.ticks);
      const combined = new Float32Array(npc.totalVerts * 6);
      let base = 0;
      for (const mm of skinned.meshes) {
        for (let v = 0; v < mm.numVerts; v++) {
          const d = (base + v) * 6;
          combined[d] = mm.verts[v * 6] * npc.scale + npc.offset[0];
          combined[d + 1] = mm.verts[v * 6 + 1] * npc.scale + npc.offset[1];
          combined[d + 2] = mm.verts[v * 6 + 2] * npc.scale + npc.offset[2];
          combined[d + 3] = mm.verts[v * 6 + 3];
          combined[d + 4] = mm.verts[v * 6 + 4];
          combined[d + 5] = mm.verts[v * 6 + 5];
        }
        base += mm.numVerts;
      }
      device.queue.writeBuffer(npc.vBuf, 0, combined.buffer as ArrayBuffer);
      pass.setVertexBuffer(0, npc.vBuf);
      pass.setIndexBuffer(npc.iBuf, npc.idxFormat);
      const npcStaging = new ArrayBuffer(CARTOON_UNIFORM_SIZE);
      for (const sub of npc.subsets) {
        const p: RenderParam = { ...defaultRenderParam(), color: sub.color };
        const nv = variantFor(p.renderType);
        packCartoonUniform(npcStaging, viewProj, p, cam.eye);
        device.queue.writeBuffer(cartoon.uniformBuf, 0, npcStaging);
        pass.setBindGroup(0, cartoon.rampGroups[p.cartoonTexType]);
        pass.setPipeline(cartoon.pipelines[nv.pipeline]);
        pass.drawIndexed(sub.count, sub.start);
        if (nv.outlinePass) { // p1 黑邊（反面外殼）
          pass.setPipeline(cartoon.pipelines.outline);
          pass.drawIndexed(sub.count, sub.start);
        }
      }
    }

    // ②c XMesh mesh 實例（⑭ XMesh mesh 渲染接線：fullbright alpha + depth；
    //    tick = aniTime 秒 × 4800 ticks/s（cpp fAniMaxTime 慣例）；層級合成
    //    M = instance(T·S) × outer(anim TRS|bind) × inner(FTM)，見 xfile.ts 檔頭）
    //    D 類：drawTree 提升作用域 —— 粒子 PT_MESH 分支（③）亦共用）
    const IDENT = mat4Identity();
    /** X_MESH 卡通描邊繪製（xMeshCartoonPlan + bind 合成；drawTree 消費） */
    interface XMeshCartoonDraw {
      cel: GPURenderPipeline;
      outline: GPURenderPipeline | null;
      edgeOnly: boolean;
      outlineColor: [number, number, number, number];
      outlineWidth: number;
      bind: GPUBindGroup;
    }
    const drawTree = (
        asset: XMeshAsset, nodes: readonly XFrameNode[], parent: Mat4,
        anims: XAnimation[] | undefined, tick: number,
        color: readonly [number, number, number, number],
        pipe: GPURenderPipeline,
        /** D 類：骨名→世界矩陣（hasSkin 資產才傳；null = 剛體） */
        bones: Map<string, Mat4> | null = null,
        /** 播放層雙軌（docs02 §3/§8）：舊軌 + 時間 + 混合權重 w（0=單軌） */
        prevAnims: XAnimation[] | undefined = undefined,
        prevTick = 0,
        blendW = 0,
        /** X_MESH 卡通描邊（xMeshCartoonPlan；null = 標準管線） */
        cartoon: XMeshCartoonDraw | null = null,
        /** PT_MESH/PT_SKINMESH TEX0UV 位移（粒子 texUV0；0=直通；cpp
         *  renderParam.texOffsetStage0 → g_TexOffSet01 → fs uv+offset） */
        texOffset: readonly [number, number] = [0, 0],
      ): void => {
        for (const node of nodes) {
          const anim = node.name && anims ? anims.find((a) => a.frame === node.name) : undefined;
          const prev = node.name && prevAnims
            ? prevAnims.find((a) => a.frame === node.name)
            : undefined;
          const world = mat4Mul(parent, blendW > 0
            ? xFrameLocalBlend(node, prev, prevTick, anim, tick, blendW)
            : xFrameLocalMatrix(node, anim, tick));
          const g = node.mesh ? asset.meshes.get(node.mesh) : undefined;
          if (g && asset.bind && node.mesh) {
            // ⑯ 材質：首面 materialIdx → D3DX Material（缺省白/無 specular）
            const ref = node.mesh.materialRefs[node.mesh.faceMats[0] ?? 0]
              ?? node.mesh.materialRefs[0];
            const mat = ref !== undefined ? asset.materials.get(ref) : undefined;
            // D 類 XSkinMesh：SkinWeights → CPU 蒙皮（頂點入世界空間）
            const skinned = bones !== null && node.mesh.skins.length > 0
              ? skinMesh(node.mesh, bones, world)
              : null;
            const u = new Float32Array(56); // 224B（+texOffset@52）
            if (skinned !== null) {
              u.set(viewProj, 0); // 頂點已含 instance+骨階層
              u.set(IDENT, 16); // model = I（法線已蒙皮）
            } else if (cartoon !== null) {
              // cartoon 約定（X_MESH_CARTOON_WGSL 檔頭）：mvp=viewProj、
              // model=世界 → vs 端合成（蒙皮分支已涵蓋頂點世界情形）
              u.set(viewProj, 0);
              u.set(world, 16);
            } else {
              u.set(mat4Mul(viewProj, world), 0);
              u.set(world, 16);
            }
            u.set([
              color[0] * (mat?.diffuse[0] ?? 1),
              color[1] * (mat?.diffuse[1] ?? 1),
              color[2] * (mat?.diffuse[2] ?? 1),
              color[3] * (mat?.diffuse[3] ?? 1),
            ], 32);
            u.set(MESH_LIGHT, 36);
            u.set([
              mat?.emissive[0] ?? 0, mat?.emissive[1] ?? 0, mat?.emissive[2] ?? 0, 0,
            ], 40);
            u.set([
              mat?.specular[0] ?? 0, mat?.specular[1] ?? 0, mat?.specular[2] ?? 0,
              mat?.power ?? 0,
            ], 44);
            u.set([cam.eye[0], cam.eye[1], cam.eye[2], 0], 48);
            u.set([texOffset[0], texOffset[1]], 52); // TEX0UV（卡通未用→0）
            if (cartoon !== null) {
              u[43] = cartoon.outlineWidth; // emissive.w = 描邊寬（vsOutline）
              u.set(cartoon.outlineColor, 44); // specular.rgb = 描邊色（fsEdgeX）
            }
            device.queue.writeBuffer(xMeshUBO, 0, u);
            pass.setVertexBuffer(0, skinned !== null
              ? skinScratch(node.mesh, skinned.positions, skinned.normals)
              : g.vbo);
            pass.setIndexBuffer(g.ibo, 'uint32');
            pass.setBindGroup(0, cartoon !== null ? cartoon.bind : asset.bind);
            // edgeOnly（RT_BLACK_EDGE/COLOR_EDGE）→ 單 pass 外框；否則 cel 主 pass
            pass.setPipeline(cartoon !== null && cartoon.edgeOnly && cartoon.outline !== null
              ? cartoon.outline : pipe);
            pass.drawIndexed(g.count);
            // p1 反面外殼（techniques outlinePass；cel 後同綁定重畫）
            if (cartoon !== null && cartoon.outline !== null && !cartoon.edgeOnly) {
              pass.setPipeline(cartoon.outline);
              pass.drawIndexed(g.count);
            }
          }
          drawTree(asset, node.children, world, anims, tick, color, pipe,
            bones, prevAnims, prevTick, blendW, cartoon, texOffset);
        }
      };
      // XMesh 實例繪製（XMeshSystem 池與 damageEffect main-mesh 共用；
      // 後者 = 補接 port/README 留待 B）
      const drawXMeshInst = (
        inst: XMeshInstance,
        scale: readonly [number, number, number],
      ): void => {
        // templet MeshName 即 .X 檔名（KTDGXMeshPlayer.cpp:1368 OpenXMesh(meshName)）
        const file = inst.templetData.meshName;
        if (!xMeshAssets.has(file)) { triggerXMesh(file); return; } // ⑮ 懶載入首用
        const asset = xMeshAssets.get(file)!;
        if (!asset.bind) return;
        // 播放層（docs02 §7；cpp:849 XAS_STOP → NORENDER）
        if (inst.templetData.meshType === 'X_SKIN_MESH'
          && inst.aniAnimState === 'XAS_STOP') return;
        let setKey: string | undefined;
        if (inst.aniName && asset.animSets.has(inst.aniName)) setKey = inst.aniName;
        else { const k = asset.animSets.keys().next(); setKey = k.done ? undefined : k.value; }
        const anims = setKey !== undefined ? asset.animSets.get(setKey) : undefined;
        // X_SKIN：姿勢時鐘 poseTime（LT_TIME 事件鐘 aniTime cpp 不讀回）；
        // X_MESH：aniTime 自推（cpp:2078）
        const tick = (inst.templetData.meshType === 'X_SKIN_MESH'
          ? inst.poseTime : inst.aniTime) * X_TICKS_PER_SECOND;
        // 雙軌交叉淡入（§3 ChangeAnim、§8 w=t/TransT）
        const blendOn = inst.aniPrevName !== null
          && inst.aniTransElapsed < inst.aniTransDur;
        const prevAnims = blendOn && inst.aniPrevName !== null
          ? asset.animSets.get(inst.aniPrevName) : undefined;
        const blendW = blendOn && prevAnims !== undefined
          ? Math.min(inst.aniTransElapsed / Math.max(inst.aniTransDur, 1e-9), 1)
          : 0;
        const prevTick = blendW > 0 ? inst.aniPrevTime * X_TICKS_PER_SECOND : 0;
        // D 類：實例矩陣 = T(pos)·R(rotate+rotateLocal)·S(scale)
        // （cpp:1842-1844 GetMatrix().Rotate(vRot deg) → .Move → .Scale）
        const rd = inst.rotate;
        const rl = inst.rotateLocal;
        const quat = quatFromYawPitchRoll(
          rd[0] + rl[0], rd[1] + rl[1], rd[2] + rl[2],
        );
        // ── Billboard（render/billboard.ts：cpp GetMatrix 對位 T·bill·R·S；
        //    X_MESH templet billBoardType 預設 BT_NONE 同原始碼 :1612）──
        const td = inst.templetData;
        const mi = composeBillboardTRS(
          [inst.pos[0], inst.pos[1], inst.pos[2]],
          quat,
          [scale[0], scale[1], scale[2]],
          td.billBoardType as BillboardType,
          view,
        );
        // RT_* 卡通描邊（templet RenderType；null → ⑯-C blend 標準變體）
        const plan = xMeshCartoonPlan(td.renderType, inst.color, inst.pos);
        const pipe = plan !== null
          ? plan.cel : xMeshPipeFor(td.srcBlend, td.destBlend);
        // D 類蒙皮：hasSkin 資產收集骨世界表（合成式同 drawTree）
        const bones = asset.hasSkin
          ? collectFrameWorlds(asset.roots, mi, anims, tick,
            undefined, prevAnims, prevTick, blendW)
          : null;
        drawTree(asset, asset.roots, mi, anims, tick, inst.color, pipe, bones,
          prevAnims, prevTick, blendW,
          plan !== null ? { ...plan, bind: xMeshCartoonBind! } : null);
      };
      if (xMeshAssets.size > 0) {
        for (const { inst, scale } of xmeshSystem.visible()) {
          drawXMeshInst(inst, scale);
        }
        // 補接（留待 B）：damageEffect main-mesh 同路渲染
        for (const { inst, scale } of damageSystem.visibleMeshes()) {
          drawXMeshInst(inst, scale);
        }
      }

    // ③ 粒子（PT_3D_PLANE：bill·R 世界 quad；PT_2D_PLANE：RHW 近似維持
    //    世界 XY；textureID → atlas cell UV，doc05 §2.2）
    const pv: number[] = [];
    for (const { p: pt, scale, templet } of particles.visibleParticles()) {
      // D 類 PT_MESH/PT_SKINMESH：per-particle mesh 繪製（cpp:3433-3437 分派
      // → OnFrameRenderMesh_Draw cpp:4709+：矩陣 Move(posCrash)→
      // RotateDegree(rotate+rotateLocal)→Scale(size×scaleFactor)、
      // color=part.color；SKINMESH/XSkinMesh 已走蒙皮路徑（skinMesh）、
      // 粒子無動畫 → bind pose；MeshRenderType RT_* → 卡通描邊已接
      //（xMeshCartoonPlan，cel+反面外殼雙 pass））
      if (templet.particleType === 'PT_MESH'
        || templet.particleType === 'PT_SKINMESH') {
        const file = templet.meshName;
        if (file !== '') {
          if (!xMeshAssets.has(file)) triggerXMesh(file); // ⑮ 懶載入首用
          else {
            const asset = xMeshAssets.get(file)!;
            if (asset.bind) {
              const quat = quatFromYawPitchRoll(
                pt.rotate[0], pt.rotate[1], pt.rotate[2],
              );
              // Billboard：mesh 粒子 GetMatrix(m_BillBoardType)（cpp:4766）
              const mi = composeBillboardTRS(
                [pt.pos[0], pt.pos[1], pt.pos[2]],
                quat,
                [pt.size[0] * scale[0], pt.size[1] * scale[1], pt.size[2] * scale[2]],
                templet.billBoardType as BillboardType,
                view,
              );
              // RT_* 卡通描邊（粒子 MeshRenderType；null → 標準 blend 變體）
              const plan = xMeshCartoonPlan(
                templet.meshRenderType, pt.color, pt.pos,
              );
              const pipe = plan !== null
                ? plan.cel : xMeshPipeFor(templet.sourceBlend, templet.destBlend);
              // D 類蒙皮：PT_MESH 粒子 mesh 若帶 SkinWeights 同走蒙皮
              //（無動畫 → bind pose 骨世界；.Y 粒子多為剛體 → null 等價）
              const bones = asset.hasSkin
                ? collectFrameWorlds(asset.roots, mi, undefined, 0)
                : null;
              drawTree(asset, asset.roots, mi, undefined, 0, pt.color, pipe, bones,
                undefined, 0, 0,
                plan !== null ? { ...plan, bind: xMeshCartoonBind! } : null,
                pt.texUV0); // PT_MESH TEX0UV（粒子深化；卡通 cel 未取樣→無視）
            }
          }
        }
        continue; // cpp m_pXMesh null → return（不畫 quad）
      }
      const sx = Math.max(2, pt.size[0]) * scale[0]; // ⑪ SetScaleFactor（h:1431）
      const sy = Math.max(2, pt.size[0]) * scale[1];
      const [x, y, z] = pt.pos;
      const [r, g, b, a] = pt.color;
      const { u0, v0, u1, v1 } = cellRect(pt.textureID);
      // ── Billboard（render/billboard.ts；cpp quad 分支 :3361→:3930
      //    GetMatrix(m_BillBoardType)）：PT_3D_PLANE → bill·R（R=pt.rotate
      //    合一欄近似，檔頭註記）後作用在世界 XY 四角；PT_2D_PLANE 走
      //    cpp RHWRenderState（螢幕空間，cpp:637/:3405）→ 維持現狀世界
      //    quad（side-view 相機近似）；PT_SKINMESH 1 序列留現狀。──
      let corner: (lx: number, ly: number) => [number, number, number];
      if (templet.particleType === 'PT_3D_PLANE') {
        const rq = quatFromYawPitchRoll(pt.rotate[0], pt.rotate[1], pt.rotate[2]);
        const m3 = mat4Mul(
          billboardMat(templet.billBoardType as BillboardType, view),
          mat4FromTRS([0, 0, 0], rq, [1, 1, 1]),
        );
        corner = (lx, ly) => {
          const w = xform3(m3, [lx, ly, 0]);
          return [x + w[0], y + w[1], z + w[2]];
        };
      } else {
        corner = (lx, ly) => [x + lx, y + ly, z];
      }
      // y− = 貼圖下緣 v1、y+ = 上緣 v0（WebGPU v 向下）
      const bl = corner(-sx, -sy);
      const br = corner(sx, -sy);
      const tr = corner(sx, sy);
      const tl = corner(-sx, sy);
      const quad: [number, number, number, number, number][] = [
        [bl[0], bl[1], bl[2], u0, v1], [br[0], br[1], br[2], u1, v1], [tr[0], tr[1], tr[2], u1, v0],
        [bl[0], bl[1], bl[2], u0, v1], [tr[0], tr[1], tr[2], u1, v0], [tl[0], tl[1], tl[2], u0, v0],
      ];
      // +TEX0UV 偏移 + cell 邊界（fs cell 內包裹；off=0 → 原路徑）
      for (const v of quad) {
        pv.push(
          v[0], v[1], v[2], r, g, b, a, v[3], v[4],
          pt.texUV0[0], pt.texUV0[1], u0, v0, u1 - u0, v1 - v0,
        );
      }
    }
    // ④ UI 批次（doc04 §7 保留式合批：Dialog 色塊 + FontArticle 字形 → NDC）
    const ui: number[] = [];
    const uiCmds: UIDrawCmd[] = [];
    uiMgr.onFrameRender(false, (c) => uiCmds.push(c));
    uiMgr.onFrameRender(true, (c) => uiCmds.push(c));
    const uiToNdc = (x: number, y: number): [number, number] => [
      (x / UI_W) * 2 - 1, 1 - (y / UI_H) * 2,
    ];
    const pushQuad = (
      x0n: number, y0n: number, x1n: number, y1n: number,
      col: [number, number, number, number],
      u0: number, v0: number, u1: number, v1: number,
    ): void => {
      const [r, g, b, a] = col;
      const quad = [
        [x0n, y0n, u0, v1], [x1n, y0n, u1, v1], [x1n, y1n, u1, v0],
        [x0n, y0n, u0, v1], [x1n, y1n, u1, v0], [x0n, y1n, u0, v0],
      ];
      // UI無 TEX0UV（off=0 → fs 原路徑；cell 為佔位）
      for (const v of quad) {
        ui.push(v[0], v[1], 0, r, g, b, a, v[2], v[3], 0, 0, 0, 0, 1, 1);
      }
    };
    const white = cellRect(0);
    for (const c of uiCmds) {
      const [ax, ay] = uiToNdc(c.x, c.y);
      const [bx, by] = uiToNdc(c.x + c.w, c.y + c.h);
      pushQuad(ax, ay, bx, by, c.color, white.u0, white.v0, white.u1, white.v1);
    }
    for (const g of uiTexts.getDrawList()) {
      const code = g.ch.charCodeAt(0);
      const cell = cellRect(code <= 255 ? code : 0);
      const [ax, ay] = uiToNdc(g.x, g.y);
      const [bx, by] = uiToNdc(g.x + 24, g.y + 24);
      pushQuad(ax, ay, bx, by, g.color, cell.u0, cell.v0, cell.u1, cell.v1);
      if (g.overlay) {
        const [ox, oy] = uiToNdc(g.x + g.overlay.dx, g.y + g.overlay.dy);
        const [ox1, oy1] = uiToNdc(g.x + 24 + g.overlay.dx, g.y + 24 + g.overlay.dy);
        pushQuad(ox, oy, ox1, oy1, g.overlay.color, cell.u0, cell.v0, cell.u1, cell.v1);
      }
    }

    // 合批：世界粒子在前、UI 在後（單 buffer、雙 draw + 不同 bind group）
    const worldArr = new Float32Array(pv);
    const uiArr = new Float32Array(ui);
    if (worldArr.length > 0 || uiArr.length > 0) {
      const total = new Float32Array(worldArr.length + uiArr.length);
      total.set(worldArr, 0);
      total.set(uiArr, worldArr.length);
      device.queue.writeBuffer(
        partBuf, 0, total.buffer as ArrayBuffer, total.byteOffset,
        Math.min(total.byteLength, MAX_PART_VERTS * 60),
      );
      pass.setPipeline(pipePart);
      pass.setVertexBuffer(0, partBuf);
      if (worldArr.length > 0) {
        pass.setBindGroup(0, partBind); // 世界 viewProj
        pass.draw(worldArr.length / 15, 0);
      }
      // post 關：UI 直接畫在場景 pass（pipePartUI 無 depth → pass 有 depth attach 允許）
      if (uiArr.length > 0 && !postOn) {
        pass.setPipeline(pipePartUI);
        pass.setBindGroup(0, partBindUI); // identity → screen space
        pass.draw(uiArr.length / 15, worldArr.length / 15);
      }
    }

    pass.end();

    // ⑬=C post chain → swapchain（cpp:85-125 RenderPost；demo統一 blit 收尾）
    if (postOn) {
      const rt = sceneRT!;
      const tech = post.renderPost(postForceTech) ?? 0;
      const quad = (rp: GPURenderPipeline, bind: GPUBindGroup, target: GPUTextureView): void => {
        const p = enc.beginRenderPass({
          colorAttachments: [{
            view: target,
            clearValue: { r: 0, g: 0, b: 0, a: 1 }, loadOp: 'clear', storeOp: 'store',
          }],
        });
        p.setPipeline(rp);
        p.setBindGroup(0, bind);
        p.setVertexBuffer(0, postQuad);
        p.draw(6);
        p.end();
      };
      if (tech === 2 || tech === 3) quad(postPipes.blurH, rt.bindScene, rt.blurA.createView());
      if (tech === 3) quad(postPipes.blurV, rt.bindV, rt.blurB.createView());
      // 終 pass：post quad + UI 同 pass（UI 後畫覆上）
      const finalRp = tech === 1 ? postPipes.depth
        : tech === 2 ? postPipes.blurV
          : tech === 3 ? postPipes.dof
            : postPipes.passthrough;
      const finalBind = tech === 2 ? rt.bindV : rt.bindScene;
      const p = enc.beginRenderPass({
        colorAttachments: [{
          view: swapView, clearValue: { r: 0, g: 0, b: 0, a: 1 },
          loadOp: 'clear', storeOp: 'store',
        }],
      });
      p.setPipeline(finalRp);
      p.setBindGroup(0, finalBind);
      p.setVertexBuffer(0, postQuad);
      p.draw(6);
      if (uiArr.length > 0) { // UI 疊在 post 結果上（pipePartUI 無 depth）
        p.setPipeline(pipePartUI);
        p.setVertexBuffer(0, partBuf);
        p.setBindGroup(0, partBindUI);
        p.draw(uiArr.length / 15, worldArr.length / 15);
      }
      p.end();
      post.endRender();
    }

    device.queue.submit([enc.finish()]);
    if (drawN++ < 3) console.log('[draw]', drawN, 'postOn=', postOn);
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
  console.log('[init] resolved, draw=', typeof draw);
  let last = performance.now();
  const frame = (now: number) => {
    loop.tick((now - last) / 1000);
    last = now;
    draw?.();
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
});
