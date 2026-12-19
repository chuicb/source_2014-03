/**
 * rendering/07 §5 WebGPU 對應 —— fetch 驅動的背景載入佇列（doc07 §2 流程）
 *
 * 與 DeviceManager 分工（≈ C++ 背景緒的兩段）：
 * - **LoadQueue = 網路 IO 階**（≈ 背景緒磁碟讀）：fetch 排隊/同鍵去重、
 *   HIGH→LOW 發起（§7.1 確認序）、maxInFlight 上限（單緒讓位語意）、
 *   完成後交棒
 * - **DeviceManager = 裝置狀態/512KB 片預算/快取階**（LoadAndCloseDevice
 *   cpp:291-391）：交棒以同步 loader 入 `dm.open`（ref-count m_DeviceMap、
 *   狀態機 INIT→LOADING→LOADED、pumpBackground 的片預算全複用）
 *
 * 對照（doc07 §5 表）：
 * - EPriority 三階佇列 + 背景緒 → 本模組（fetch + maxInFlight；Web Worker
 *   Transferable 留 roadmap）
 * - 512KB/片預算 → DeviceManager.pumpBackground 既有（載完字節累計讓位）
 * - DETAIL_LEVEL / 白名單 → 交棒時隨 opts 保留，解碼/上傳端以
 *   `downscaleSize`/`bypassDownscale` 應用（本模組不解碼）
 * - ref-count m_DeviceMap → dm.open 同鍵 refCount++（同開 N 次 → 交棒 N 次）
 *
 * 骨架偏離點（roadmap 補齊）：
 * - §2.1 AppendToDeviceList / CKTDXDeviceHolder（腳本端整數 priority 轉呼叫）
 *   未接——demo 以直接 open 呼叫；
 * - 解析/上傳（parseLuaTables、createImageBitmap→GPUTexture）在交棒回調
 *   主緒執行（原版 bg 緒載入；Web Worker 留 roadmap）；
 * - 音訊 §7.4（OpenSoundInBackground）未接（demo 無音訊）。
 */
import {
  DeviceManager,
  EPriority,
  DeviceState,
  type DeviceRecord,
} from './deviceManager.js';

/** fetch 抽象（測試注入；環境預設 globalThis.fetch） */
export type FetchLike = (
  url: string,
) => Promise<{ ok: boolean; arrayBuffer(): Promise<ArrayBuffer> }>;

export interface LoadEntryOptions {
  /**
   * 交棒後（dm 狀態 LOADED）回呼一次；FAILED 不回呼。
   * 細節度/alwaysHigh 等解碼參數由呼叫端閉包自持（doc07 §4 應用點在
   * 解碼/上傳端，本模組不解碼）。
   */
  onReady?: (rec: DeviceRecord) => void;
}

interface LoadEntry {
  url: string;
  /** 大寫 key（m_DeviceMap 同型） */
  key: string;
  priority: EPriority;
  /** 開啟次數（ref-count 語意 → 交棒 N 次 dm.open） */
  opens: number;
  /** 已交棒次數 */
  handed: number;
  state: 'queued' | 'inflight' | 'done' | 'failed';
  bytes?: Uint8Array;
  opts: LoadEntryOptions;
  /** onReady 已觸發（每 entry 一次） */
  readyFired: boolean;
}

export interface LoadQueueStats {
  queued: number;
  inFlight: number;
  done: number;
  failed: number;
  /** 已交棒待 LOADED 的裝置數（dm 側 pending 之外的跟蹤） */
  awaitingDevice: number;
}

export class LoadQueue {
  private entries = new Map<string, LoadEntry>();
  private readonly fetcher: FetchLike;
  private readonly maxInFlight: number;

  constructor(
    private readonly dm: DeviceManager,
    opts: { fetcher?: FetchLike; maxInFlight?: number } = {},
  ) {
    this.fetcher =
      opts.fetcher ?? ((url) => globalThis.fetch(url));
    // 單緒讓位：同時在飛 fetch 上限（預設3——瀏覽器管線慣例）
    this.maxInFlight = opts.maxInFlight ?? 3;
  }

  /**
   * 排入背景載入（§2 流程）：同鍵 → opens++（ref-count 語意）；
   * 已交棒者於下次 pump 補交棒（dm.open 同鍵 refCount++）。
   */
  open(
    url: string,
    priority: EPriority = EPriority.PRIORITY_HIGH,
    opts: LoadEntryOptions = {},
  ): void {
    if (priority < EPriority.PRIORITY_BLOCKING || priority >= EPriority.PRIORITY_NUM) {
      return; // §7.4：EPriority 非法 → 拒收（dm.open 同則）
    }
    const key = url.toUpperCase();
    const found = this.entries.get(key);
    if (found) {
      found.opens += 1;
      return;
    }
    this.entries.set(key, {
      url,
      key,
      priority,
      opens: 1,
      handed: 0,
      state: 'queued',
      opts,
      readyFired: false,
    });
  }

  /**
   * 每幀 pump（呼叫端 future 階，接在 dm.pumpBackground 前）：
   * ① 已完成 fetch → 交棒 dm.open（同步 loader 回傳快取 bytes）；
   * ② 交棒件 LOADED → onReady 觸發一次；
   * ③ HIGH→LOW 發起新 fetch（maxInFlight 上限內）。
   * 回傳本幀交棒數。
   */
  pump(): number {
    let handed = 0;
    // ①/② 收割與交棒
    for (const e of this.entries.values()) {
      if (e.state === 'done' && e.handed < e.opens) {
        const bytes = e.bytes!;
        for (; e.handed < e.opens; e.handed++) {
          // 同步 loader（LoadDevice _Load 替身）；ref-count/狀態機/預算屬 dm
          this.dm.open(e.url, e.priority, () => bytes);
        }
        handed += 1;
      }
      if (
        !e.readyFired
        && e.handed >= e.opens
        && e.state === 'done'
      ) {
        const rec = this.dm.get(e.key);
        if (rec && rec.state === DeviceState.DEVICE_STATE_LOADED) {
          e.readyFired = true;
          e.opts.onReady?.(rec);
        }
      }
    }
    // ③ 發起：BLOCKING→HIGH→LOW、同階 FIFO、maxInFlight 上限。
    //    （§7.1 的 HIGH→LOW 是背景緒消化序；BLOCKING 在 C++ 走同步路徑
    //     cpp:908 —— web 無同步 fetch，仍 async 取 bytes 後交棒前景分幀佇列）
    let inflight = this.countState('inflight');
    for (
      let prio = EPriority.PRIORITY_BLOCKING;
      prio < EPriority.PRIORITY_NUM && inflight < this.maxInFlight;
      prio++
    ) {
      for (const e of this.entries.values()) {
        if (inflight >= this.maxInFlight) break;
        if (e.priority !== prio || e.state !== 'queued') continue;
        e.state = 'inflight';
        inflight += 1;
        void this.fetcher(e.url)
          .then((res) => {
            if (!res.ok) {
              e.state = 'failed';
              return;
            }
            return res.arrayBuffer().then((ab) => {
              e.bytes = new Uint8Array(ab);
              e.state = 'done';
            });
          })
          .catch(() => {
            e.state = 'failed';
          });
      }
    }
    return handed;
  }

  private countState(s: LoadEntry['state']): number {
    let n = 0;
    for (const e of this.entries.values()) if (e.state === s) n += 1;
    return n;
  }

  /** 同鍵 fetch 是否已（或曾）在飛/完成 */
  isRequested(url: string): boolean {
    return this.entries.has(url.toUpperCase());
  }

  stats(): LoadQueueStats {
    let awaitingDevice = 0;
    for (const e of this.entries.values()) {
      if (e.state === 'done' && !e.readyFired) {
        const rec = this.dm.get(e.key);
        if (rec && rec.state !== DeviceState.DEVICE_STATE_LOADED) awaitingDevice += 1;
      }
    }
    return {
      queued: this.countState('queued'),
      inFlight: this.countState('inflight'),
      done: this.countState('done'),
      failed: this.countState('failed'),
      awaitingDevice,
    };
  }
}
