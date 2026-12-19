import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DeviceManager,
  EPriority,
  DeviceState,
  DetailLevel,
  downscaleSize,
  bypassDownscale,
  isHighTexWhiteListed,
} from '../src/core/deviceManager.js';

const bytes = (n: number) => new Uint8Array(n);

test('EPriority 枚舉值與非法 priority 拒收（h:37-43 / §7.4）', () => {
  assert.equal(EPriority.PRIORITY_BLOCKING, 0);
  assert.equal(EPriority.PRIORITY_HIGH, 1);
  assert.equal(EPriority.PRIORITY_LOW, 2);
  assert.equal(EPriority.PRIORITY_NUM, 3);
  const dm = new DeviceManager();
  assert.equal(dm.open('X', 99 as EPriority, () => bytes(1)), null); // 非法 → NULL
  assert.equal(dm.open('X', -1 as EPriority, () => bytes(1)), null);
});

test('背景佇列：HIGH→LOW 消化順序（§7.1 RunThread 確認）', () => {
  const dm = new DeviceManager();
  const order: string[] = [];
  const mk = (name: string) => () => {
    order.push(name);
    return bytes(8);
  };
  dm.open('LOW1', EPriority.PRIORITY_LOW, mk('low1'));
  dm.open('HIGH1', EPriority.PRIORITY_HIGH, mk('high1'));
  dm.open('LOW2', EPriority.PRIORITY_LOW, mk('low2'));
  dm.open('HIGH2', EPriority.PRIORITY_HIGH, mk('high2'));
  assert.deepEqual(dm.queueLengths(), [0, 2, 2]);
  const n = dm.pumpBackground();
  assert.equal(n, 4);
  // HIGH 全先、LOW 在後（同階保序）
  assert.deepEqual(order, ['high1', 'high2', 'low1', 'low2']);
  assert.deepEqual(dm.queueLengths(), [0, 0, 0]);
});

test('512KB 片預算：達標即讓位、下幀續（§7.2）', () => {
  const dm = new DeviceManager();
  // 3 片各 300KB：第 2 片累計 600KB ≥512KB → 讓位
  dm.open('A', EPriority.PRIORITY_HIGH, () => bytes(300 * 1024));
  dm.open('B', EPriority.PRIORITY_HIGH, () => bytes(300 * 1024));
  dm.open('C', EPriority.PRIORITY_HIGH, () => bytes(300 * 1024));
  const first = dm.pumpBackground();
  assert.equal(first, 2); // A+B → 600KB 達標讓位（C 留下幀）
  assert.equal(dm.queueLengths()[1], 1);
  const second = dm.pumpBackground();
  assert.equal(second, 1); // C 載入（累計從0 重新算）
  assert.ok(dm.isLoaded('A') && dm.isLoaded('B') && dm.isLoaded('C'));
  // countsTowardSlice=false（DT_XET 型）不累預算
  dm.open('XET', EPriority.PRIORITY_HIGH, () => bytes(600 * 1024), { countsTowardSlice: false });
  dm.open('D', EPriority.PRIORITY_HIGH, () => bytes(600 * 1024));
  dm.pumpBackground(); // 兩片都載（XET 不計）
  assert.ok(dm.isLoaded('XET'));
  assert.ok(dm.isLoaded('D'));
});

test('maxSlices 上限（每幀載入片數限制）', () => {
  const dm = new DeviceManager();
  for (let i = 0; i < 5; i++) dm.open(`T${i}`, EPriority.PRIORITY_HIGH, () => bytes(8));
  assert.equal(dm.pumpBackground(2), 2);
  assert.equal(dm.queueLengths()[1], 3);
  assert.equal(dm.pumpBackground(2), 2);
  assert.equal(dm.pumpBackground(2), 1);
});

test('前景分幀：每 4 幀消化 1 個（§3 ProcessForegroundQueue）', () => {
  const dm = new DeviceManager();
  dm.open('F1', EPriority.PRIORITY_BLOCKING, () => bytes(4), { syncNow: false });
  dm.open('F2', EPriority.PRIORITY_BLOCKING, () => bytes(4), { syncNow: false });
  dm.open('F3', EPriority.PRIORITY_BLOCKING, () => bytes(4), { syncNow: false });
  assert.deepEqual(dm.queueLengths(), [3, 0, 0]);
  // 幀 1-3：不消化
  assert.equal(dm.processForegroundQueue(), 0);
  assert.equal(dm.processForegroundQueue(), 0);
  assert.equal(dm.processForegroundQueue(), 0);
  // 幀 4：消化 1
  assert.equal(dm.processForegroundQueue(), 1);
  assert.ok(dm.isLoaded('F1'));
  assert.equal(dm.queueLengths()[0], 2);
  // 再 4 幀 → 第 2 個
  for (let i = 0; i < 3; i++) assert.equal(dm.processForegroundQueue(), 0);
  assert.equal(dm.processForegroundQueue(), 1);
  assert.ok(dm.isLoaded('F2'));
});

test('BLOCKING syncNow 直接同步（cpp:908 同步路徑）', () => {
  const dm = new DeviceManager();
  const rec = dm.open('S1', EPriority.PRIORITY_BLOCKING, () => bytes(16), { syncNow: true });
  assert.ok(rec);
  assert.equal(rec!.state, DeviceState.DEVICE_STATE_LOADED);
  assert.equal(rec!.size, 16);
  assert.deepEqual(dm.queueLengths(), [0, 0, 0]);
});

test('裝置狀態機：INIT→LOADING→LOADED / FAILED、withoutFile、重入（§7.3）', () => {
  const dm = new DeviceManager();
  const ok = dm.open('OK', EPriority.PRIORITY_HIGH, () => bytes(8))!;
  assert.equal(ok.state, DeviceState.DEVICE_STATE_INIT);
  dm.pumpBackground();
  assert.equal(ok.state, DeviceState.DEVICE_STATE_LOADED);
  assert.equal(dm.loadDevice(ok), true); // LOADED → true（重入）

  const bad = dm.open('BAD', EPriority.PRIORITY_HIGH, () => {
    throw new Error('io');
  })!;
  dm.pumpBackground();
  assert.equal(bad.state, DeviceState.DEVICE_STATE_FAILED);
  assert.equal(dm.loadDevice(bad), false); // FAILED → false（重入）

  const wf = dm.open('WF', EPriority.PRIORITY_HIGH, () => bytes(0), { withoutFile: true })!;
  dm.pumpBackground();
  assert.equal(wf.state, DeviceState.DEVICE_STATE_LOADED); // withoutFile → LOADED
  assert.equal(wf.size, 0);
  assert.ok(dm.isLoadedOrFailed('WF'));
});

test('ref-count：重開重用、unref 達零 erase、unrefIfOnce（§2/§7.2）', () => {
  const dm = new DeviceManager();
  const a1 = dm.open('TEX_A', EPriority.PRIORITY_HIGH, () => bytes(4))!;
  const a2 = dm.open('tex_a', EPriority.PRIORITY_HIGH, () => bytes(4))!; // 小寫 → 同 key
  assert.equal(a1, a2); // 重用同一 record
  assert.equal(a1.refCount, 2);
  // 佇列只有一次（第二次 open 不重排）
  assert.equal(dm.queueLengths()[1], 1);
  dm.pumpBackground();
  assert.equal(dm.unref('TEX_A'), false); // 2→1 未達零
  assert.ok(dm.get('TEX_A'));
  assert.equal(dm.unref('TEX_A'), true); // 1→0 erase
  assert.equal(dm.get('TEX_A'), undefined);
  // unrefIfOnce：==1 才刪
  dm.open('B', EPriority.PRIORITY_HIGH, () => bytes(1));
  dm.open('B', EPriority.PRIORITY_HIGH, () => bytes(1));
  assert.equal(dm.unrefIfOnce('B'), false); // ref=2
  dm.unref('B');
  assert.equal(dm.unrefIfOnce('B'), true); // ref=1 → 刪
  assert.equal(dm.get('B'), undefined);
});

test('全同步：beginFullSync 期間新開同步入列、endFullSync 排乾（§3）', () => {
  const dm = new DeviceManager();
  dm.open('H', EPriority.PRIORITY_HIGH, () => bytes(2)); // 普通背景
  dm.beginFullSync();
  // fullSync 期間 BLOCKING 開啟 → 入佇列（非同步）
  dm.open('N', EPriority.PRIORITY_BLOCKING, () => bytes(2), { syncNow: false });
  // fullSync 期間背景開啓也入前景佇列（同步區段語意）
  const n = dm.endFullSync();
  assert.equal(n, 2); // H + N 都排乾
  assert.ok(dm.isLoaded('H') && dm.isLoaded('N'));
  assert.deepEqual(dm.queueLengths(), [0, 0, 0]);
  // fullSync 結束後回背景路徑
  dm.open('P', EPriority.PRIORITY_LOW, () => bytes(1));
  assert.equal(dm.queueLengths()[2], 1);
});

test('細節度降採樣：MEDIUM÷2(≥128)、LOW÷2/÷4、白名單繞過（§4）', () => {
  // HIGH / 繞過 → 原尺寸
  assert.deepEqual(downscaleSize(256, 256, DetailLevel.DL_HIGH), { w: 256, h: 256, format: 'orig' });
  assert.deepEqual(downscaleSize(256, 256, DetailLevel.DL_LOW, { bypass: true }), {
    w: 256, h: 256, format: 'orig',
  });
  // MEDIUM：≥128 ÷2 + DXT1；<128 不縮
  assert.deepEqual(downscaleSize(256, 128, DetailLevel.DL_MEDIUM), { w: 128, h: 64, format: 'dxt1' });
  assert.deepEqual(downscaleSize(64, 64, DetailLevel.DL_MEDIUM), { w: 64, h: 64, format: 'dxt1' });
  // LOW：≥128 ÷4、64-128 ÷2、<64 不縮；alpha → DXT3
  assert.deepEqual(downscaleSize(256, 256, DetailLevel.DL_LOW), { w: 64, h: 64, format: 'dxt1' });
  assert.deepEqual(downscaleSize(128, 96, DetailLevel.DL_LOW), { w: 32, h: 24, format: 'dxt1' });
  assert.deepEqual(downscaleSize(96, 64, DetailLevel.DL_LOW, { hasAlpha: true }), {
    w: 48, h: 32, format: 'dxt3',
  });
  assert.deepEqual(downscaleSize(32, 32, DetailLevel.DL_LOW), { w: 32, h: 32, format: 'dxt1' });
  // 白名單：DLG_/HQ_ 永遠全解析（X2Main.cpp:1359-1360）
  assert.ok(isHighTexWhiteListed('DLG_Common_New_Texture'));
  assert.ok(isHighTexWhiteListed('hq_cpc_0'));
  assert.ok(!isHighTexWhiteListed('PC_A'));
  assert.ok(bypassDownscale('DLG_X', false));
  assert.ok(bypassDownscale('anything', true)); // bAlwaysHigh
});

test('stats/佇列統計', () => {
  const dm = new DeviceManager();
  dm.open('L1', EPriority.PRIORITY_HIGH, () => bytes(1));
  dm.open('L2', EPriority.PRIORITY_HIGH, () => bytes(1));
  dm.open('F1', EPriority.PRIORITY_LOW, () => bytes(1));
  dm.pumpBackground(1); // 只載 1
  const s = dm.stats();
  assert.equal(s.loaded, 1);
  assert.equal(s.pending, 2);
  dm.pumpBackground();
  assert.deepEqual(dm.stats(), { loaded: 3, failed: 0, pending: 0 });
});
