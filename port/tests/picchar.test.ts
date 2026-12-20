import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  setParticleCells,
  ATLAS,
  cellRect,
  alignOrigin,
  PicChar,
  FontArticleQueue,
  picCharDamageTemplet,
  picCharRedTemplet,
  picCharBounceEvents,
} from '../src/render/picchar.js';
import {
  ParticleSystem,
  makeParticle,
  runEvent,
} from '../src/render/particle.js';

const seq = (vals: number[]) => {
  let i = 0;
  return () => vals[Math.min(i++, vals.length - 1)];
};

test('cellRect：字元碼 → atlas cell UV（doc05 §2.1 字元即索引）', () => {
  const white = cellRect(0); // 白格（無字型粒子）
  assert.deepEqual(white, { u0: 0, v0: 0, u1: 32 / ATLAS.SIZE, v1: 32 / ATLAS.HEIGHT });
  const A = cellRect(65); // col=1, row=4
  assert.equal(A.u0, 32 / ATLAS.SIZE);
  assert.equal(A.v0, (4 * 32) / ATLAS.HEIGHT); // v 除畫布全高
  assert.equal(A.u1, (2 * 32) / ATLAS.SIZE);
  assert.equal(A.v1, (5 * 32) / ATLAS.HEIGHT);
  // 負值夾 0；≥256 走 band（未注入 → 白格 cell0）
  assert.deepEqual(cellRect(-5), cellRect(0));
  assert.deepEqual(cellRect(999), cellRect(0));
  // 字元區 = 左上 16×32 格（v3 畫布 2048 寬 → 字元只佔左 1/4 條）
  assert.equal(ATLAS.GRID * ATLAS.CELL, 512);
  assert.ok(ATLAS.GRID * ATLAS.CELL <= ATLAS.SIZE);
});

test('cellRect：粒子 band（⑫=B atlas.json id≥256）+ 未知 id → 白格', () => {
  setParticleCells([
    { id: 256, name: 'smoke02.dds', x: 0, y: 0, w: 64, h: 64 },
    { id: 259, name: 'GroundShockWave02.dds', x: 0, y: 256, w: 256, h: 256 },
  ]);
  // smoke02：band (0,0,64,64) → 畫布 y=512..576
  const r = cellRect(256);
  assert.equal(r.u0, 0);
  assert.equal(r.v0, ATLAS.BAND_Y / ATLAS.HEIGHT);
  assert.equal(r.u1, 64 / ATLAS.SIZE);
  assert.equal(r.v1, (ATLAS.BAND_Y + 64) / ATLAS.HEIGHT);
  // GroundShockWave：band y=256..512 → 畫布 (BAND_Y+256)..(BAND_Y+512)
  const g = cellRect(259);
  assert.equal(g.v0, (ATLAS.BAND_Y + 256) / ATLAS.HEIGHT);
  assert.equal(g.v1, (ATLAS.BAND_Y + 512) / ATLAS.HEIGHT);
  // 未知 band id → 白格（不炸）
  assert.deepEqual(cellRect(300), cellRect(0));
  // 字元格不受 band 注入影響
  assert.equal(cellRect(65).v0, (4 * 32) / ATLAS.HEIGHT);
  setParticleCells([]); // 還原（測試序獨立）
});

test('alignOrigin：LEFT/CENTER/RIGHT 排版（doc05 §2.2 ALINE_TYPE）', () => {
  const dir: [number, number, number] = [1, 0, 0];
  const pos: [number, number, number] = [100, 0, 0];
  // LEFT：起點 = pos
  assert.deepEqual(alignOrigin(3, 32, 'LEFT', dir, pos), [100, 0, 0]);
  // CENTER：3 字元 → 起點退 2*32/2=32
  assert.deepEqual(alignOrigin(3, 32, 'CENTER', dir, pos), [68, 0, 0]);
  // RIGHT：退 (n-1)*gap = 64
  assert.deepEqual(alignOrigin(3, 32, 'RIGHT', dir, pos), [36, 0, 0]);
  // 單字元不退
  assert.deepEqual(alignOrigin(1, 32, 'CENTER', dir, pos), [100, 0, 0]);
});

test('PicCharDamage 序列直譯（UIMajorParticle.txt :970 via doc05 §5.5）', () => {
  const t = picCharDamageTemplet();
  assert.equal(t.name, 'PicCharDamage');
  assert.equal(t.lifetime.min, 0.8);
  assert.equal(t.lifetime.max, 0.8);
  assert.equal(t.layer, 21); // L21
  assert.equal(t.emitRate.max, 0); // 手動發射
  // 彈跳鍵 6 顆
  const vel = t.events.filter((e) => e.type === 'ET_VELOCITY');
  assert.equal(vel.length, 6);
  assert.deepEqual((vel[0].final as number[]), [0, 400, 0]);
  assert.equal(vel[1].time.min, 0.1);
  assert.deepEqual(vel[1].final as number[], [0, -400, 0]);
  assert.equal(vel[2].time.min, 0.2);
  assert.equal(vel[3].time.min, 0.25);
  assert.equal(vel[4].time.min, 0.3);
  assert.equal(vel[5].time.min, 0.5);
  assert.deepEqual(vel[5].final as number[], [0, 300, 0]);
  // size fade 3 段 + color fade 金
  const size = t.events.filter((e) => e.type === 'ET_SIZE');
  assert.equal(size.length, 3);
  assert.equal(size[0].time.min, 0.2);
  assert.equal(size[0].time.max, 0.3);
  assert.deepEqual(size[0].final as number[], [20, 20, 1]);
  assert.equal(size[2].time.min, 0.7);
  assert.equal(size[2].time.max, 0.8);
  const color = t.events.find((e) => e.type === 'ET_COLOR')!;
  assert.deepEqual(color.final as number[], [1, 0.8, 0, 0]);
  // Red 變體 lifetime 1.5 + 紅 fade
  const r = picCharRedTemplet();
  assert.equal(r.lifetime.min, 1.5);
  const rc = r.events.find((e) => e.type === 'ET_COLOR')!;
  assert.deepEqual(rc.final as number[], [1, 0, 0, 0]);
});

test('彈跳事件在粒子上直譯：0.1 跨界 SET vy=-400（§3.1 單發）', () => {
  const evs = picCharBounceEvents();
  const p = makeParticle([0, 0, 0], 0.8, 0);
  // Initial（min==0）：起跳 vy=400
  for (const e of evs) if (e.time.min === 0 && !e.fade) runEvent(e, p, 0, () => 0);
  assert.deepEqual(p.velocity, [0, 400, 0]);
  // t=0.083→0.1 跨界：vy=-400
  p.eventTimerOld = 0.083;
  p.eventTimer = 0.1;
  const e1 = evs[1];
  assert.equal(runEvent(e1, p, 1 / 60, () => 0), true);
  assert.deepEqual(p.velocity, [0, -400, 0]);
  // 已過界不再觸發
  p.eventTimerOld = 0.2;
  p.eventTimer = 0.3;
  assert.equal(runEvent(e1, p, 1 / 60, () => 0), false);
});

test('PicChar drawText：即時 spawn 每字元 + 字元碼 = textureID（cpp:146 SetTextureID）', () => {
  const sys = new ParticleSystem(seq([0]));
  sys.addTemplet(picCharDamageTemplet());
  const pc = new PicChar(sys, 'PicCharDamage');
  const n = pc.drawText('229', [10, 20, 0], { align: 'CENTER', charGap: 32 });
  assert.equal(n, 3);
  let count = 0;
  const texIds: number[] = [];
  const positions: [number, number, number][] = [];
  for (const { p } of sys.visibleParticles()) {
    count++;
    texIds.push(p.textureID);
    positions.push([...p.pos] as [number, number, number]);
  }
  assert.equal(count, 3);
  // '2'=50 '2'=50 '9'=57
  assert.deepEqual(texIds, [50, 50, 57]);
  // CENTER 起點 = 10 - 32 = -22，字元 x = -22, 10, 42
  assert.deepEqual(
    positions.map((q) => q[0]),
    [-22, 10, 42],
  );
  assert.deepEqual(
    positions.map((q) => q[1]),
    [20, 20, 20],
  );
});

test('PicChar 打字機：gapTime 逐字 spawn（OnFrameMove cpp:101-118）', () => {
  const sys = new ParticleSystem(seq([0]));
  sys.addTemplet(picCharDamageTemplet());
  const pc = new PicChar(sys, 'PicCharDamage');
  pc.drawText('12', [0, 0, 0], { gapTime: 0.1 });
  const alive = () => {
    let c = 0;
    for (const _ of sys.visibleParticles()) c++;
    return c;
  };
  assert.equal(alive(), 0); // 未推進
  pc.onFrameMove(0.05);
  assert.equal(alive(), 0); // 0.05 < 0.1
  pc.onFrameMove(0.06); // 淨空第一字
  assert.equal(alive(), 1);
  assert.equal(pc.pendingTypewriter, 1); // 還剩一字
  pc.onFrameMove(0.11);
  assert.equal(alive(), 2);
  assert.equal(pc.pendingTypewriter, 0);
});

test('manual 常駐序列：空不自刪（doc05 §2 X2Data 終身序列）', () => {
  const sys = new ParticleSystem(seq([0]));
  sys.addTemplet(picCharDamageTemplet());
  const pc = new PicChar(sys, 'PicCharDamage');
  pc.drawText('A', [0, 0, 0]);
  // 粒子全死後序列仍活（manual）
  for (let i = 0; i < 70; i++) sys.onFrameMove(1 / 60); // > lifetime 0.8
  let alive = 0;
  for (const _ of sys.visibleParticles()) alive++;
  assert.equal(alive, 0);
  // 序列還能再發（handle 有效）
  const n2 = pc.drawText('B', [0, 0, 0]);
  assert.equal(n2, 1);
  alive = 0;
  for (const _ of sys.visibleParticles()) alive++;
  assert.equal(alive, 1);
});

test('FontArticleQueue：push/spread 逐字推進 + SHADOW/SHELL 樣式（§1.1）', () => {
  const q = new FontArticleQueue();
  const id = q.push2DText('Hi', { pos: [5, 7, 0], spreadGap: 0.2, style: 'FS_SHADOW' });
  assert.ok(id > 0);
  // spread 未推進 → 無字
  assert.equal([...q.getDrawList()].length, 0);
  q.onFrameMove(0.21);
  let glyphs = [...q.getDrawList()];
  assert.equal(glyphs.length, 1); // 第一字
  assert.equal(glyphs[0].ch, 'H');
  assert.equal(glyphs[0].x, 5);
  assert.ok(glyphs[0].overlay); // SHADOW 補繪
  assert.deepEqual(glyphs[0].overlay!.color, [0, 0, 0, 1]);
  q.onFrameMove(0.21);
  glyphs = [...q.getDrawList()];
  assert.equal(glyphs.length, 2);
  assert.equal(glyphs[1].x, 5 + 24); // 等寬步進
  // SHELL 樣式
  q.push2DText('X', { style: 'FS_SHELL' });
  const shellGlyph = [...q.getDrawList()].find((g) => g.ch === 'X')!;
  assert.ok(shellGlyph.shell);
  assert.equal([...q.getDrawList()].length, 3);
  q.remove(id);
  assert.equal([...q.getDrawList()].length, 1);
});

test('emitParticle 走 handle 池驗證：懸空 handle 拒發', () => {
  const sys = new ParticleSystem(seq([0]));
  sys.addTemplet(picCharDamageTemplet());
  const h = sys.createSequence('PicCharDamage', [0, 0, 0], { manual: true })!;
  const p = sys.emitParticle(h, [1, 2, 3], { textureID: 65 });
  assert.ok(p);
  assert.equal(p!.textureID, 65);
  sys.destroy(h);
  assert.equal(sys.emitParticle(h, [0, 0, 0]), null); // 懸空
});
