/**
 * loadQueue —— rendering/07 §5 fetch 驅動背景載入佇列
 *
 * 覆蓋：HIGH→LOW 發起序（§7.1）、maxInFlight 單緒讓位、交棒 DeviceManager
 * （ref-count 同開 N 次 → dm.open N 次）、LOADED → onReady 一次、
 * 失敗不交棒、BLOCKING → 前景分幀佇列（§3）、非法 priority 拒收（§7.4）。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  LoadQueue,
  type FetchLike,
} from '../src/core/loadQueue.js';
import {
  DeviceManager,
  EPriority,
  DeviceState,
} from '../src/core/deviceManager.js';

const tick = () => new Promise<void>((r) => setTimeout(r, 0));

interface Script {
  ok?: boolean;
  fail?: boolean;
  bytes?: Uint8Array;
}

/** 可控 fake fetch：呼叫記錄 + 手動放行 */
function makeFetch(script: Record<string, Script> = {}) {
  const calls: string[] = [];
  const pending: Array<() => void> = [];
  const fetcher: FetchLike = (url) => {
    calls.push(url);
    return new Promise((resolve, reject) => {
      pending.push(() => {
        const s = script[url] ?? {};
        if (s.fail) {
          reject(new Error(`net:${url}`));
          return;
        }
        const bytes = s.bytes ?? new Uint8Array([1, 2, 3]);
        const buf = bytes.buffer as ArrayBuffer;
        resolve({
          ok: s.ok ?? true,
          arrayBuffer: async () =>
            buf.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
        });
      });
    });
  };
  return {
    fetcher,
    calls,
    release: () => {
      pending.splice(0).forEach((fn) => fn());
    },
  };
}

test('HIGH→LOW 發起序（§7.1）+ maxInFlight 單緒讓位上限', async () => {
  const dm = new DeviceManager();
  const fx = makeFetch();
  const q = new LoadQueue(dm, { fetcher: fx.fetcher, maxInFlight: 1 });
  q.open('low/a.lua', EPriority.PRIORITY_LOW);
  q.open('high/b.lua', EPriority.PRIORITY_HIGH);
  q.open('high/c.lua', EPriority.PRIORITY_HIGH);
  q.pump();
  // maxInFlight=1 → 只發 HIGH 第一個（LOW 不得先跑）
  assert.deepEqual(fx.calls, ['high/b.lua']);
  assert.equal(q.stats().inFlight, 1);
  assert.equal(q.stats().queued, 2);
  fx.release();
  await tick();
  q.pump(); // 收割交棒 + 發下一個
  assert.deepEqual(fx.calls, ['high/b.lua', 'high/c.lua']); // HIGH 同階 FIFO
  fx.release();
  await tick();
  q.pump();
  assert.deepEqual(fx.calls, ['high/b.lua', 'high/c.lua', 'low/a.lua']); // LOW 最後
});

test('交棒 → dm 狀態機 LOADED → onReady 一次（§2 流程 + §7.3）', async () => {
  const dm = new DeviceManager();
  const fx = makeFetch({ 'data/x.lua': { bytes: new Uint8Array(64) } });
  let ready: string[] = [];
  const q = new LoadQueue(dm, { fetcher: fx.fetcher });
  q.open('data/x.lua', EPriority.PRIORITY_HIGH, {
    onReady: (rec) => { ready.push(rec.id); },
  });
  q.pump();
  fx.release();
  await tick();
  q.pump(); // done → 交棒（dm.open 入 HIGH 佇列）
  assert.equal(q.stats().done, 1);
  assert.equal(dm.stats().pending, 1);
  assert.equal(ready.length, 0); // 尚未 LOADED
  dm.pumpBackground(); // §7.1 消化 → LOADED
  assert.equal(dm.get('DATA/X.LUA')?.state, DeviceState.DEVICE_STATE_LOADED);
  assert.equal(dm.get('DATA/X.LUA')?.size, 64);
  q.pump(); // LOADED → onReady
  assert.deepEqual(ready, ['DATA/X.LUA']);
  q.pump();
  assert.equal(ready.length, 1); // 不重複觸發
});

test('同鍵去重：開3 次 → 1 個 fetch、交棒 3 次（m_DeviceMap ref-count）', async () => {
  const dm = new DeviceManager();
  const fx = makeFetch();
  const q = new LoadQueue(dm, { fetcher: fx.fetcher });
  q.open('shared.png', EPriority.PRIORITY_HIGH);
  q.open('SHARED.PNG', EPriority.PRIORITY_HIGH); // 大寫同鍵
  q.open('shared.png', EPriority.PRIORITY_LOW);
  q.pump();
  assert.equal(fx.calls.length, 1); // 只 fetch 一次
  fx.release();
  await tick();
  q.pump(); // handed: opens=3 → dm.open ×3 → refCount=3
  assert.equal(dm.get('SHARED.PNG')?.refCount, 3);
  dm.pumpBackground();
  q.pump();
  assert.equal(dm.stats().loaded, 1);
});

test('fetch 失敗 → failed、不交棒、onReady 不觸發', async () => {
  const dm = new DeviceManager();
  const fx = makeFetch({ 'bad.lua': { fail: true } });
  let fired = 0;
  const q = new LoadQueue(dm, { fetcher: fx.fetcher });
  q.open('bad.lua', EPriority.PRIORITY_HIGH, { onReady: () => { fired += 1; } });
  q.pump();
  fx.release();
  await tick();
  q.pump();
  assert.equal(q.stats().failed, 1);
  assert.equal(dm.stats().pending, 0);
  dm.pumpBackground();
  q.pump();
  assert.equal(fired, 0);
});

test('BLOCKING → 前景分幀佇列（§3 ProcessForegroundQueue 每4幀1個）', async () => {
  const dm = new DeviceManager();
  const fx = makeFetch();
  const q = new LoadQueue(dm, { fetcher: fx.fetcher });
  q.open('blocking.bin', EPriority.PRIORITY_BLOCKING);
  q.pump();
  fx.release();
  await tick();
  q.pump(); // 交棒 → BLOCKING 佇列（非背景）
  assert.equal(dm.queueLengths()[0], 1);
  assert.equal(dm.stats().pending, 1);
  let n = 0;
  for (let i = 0; i < 4; i++) n += dm.processForegroundQueue();
  assert.equal(n, 1);
  assert.ok(dm.isLoaded('BLOCKING.BIN'));
});

test('非法 EPriority 拒收（§7.4）+ open後 isRequested', () => {
  const dm = new DeviceManager();
  const fx = makeFetch();
  const q = new LoadQueue(dm, { fetcher: fx.fetcher });
  q.open('x', 99 as EPriority);
  q.open('y', -1 as EPriority);
  q.pump();
  assert.equal(fx.calls.length, 0);
  assert.equal(q.stats().queued, 0);
  q.open('z.lua');
  assert.ok(q.isRequested('Z.LUA'));
  assert.ok(!q.isRequested('nope.lua'));
});
