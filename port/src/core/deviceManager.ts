/**
 * rendering/07 — 背景載入（doc07 §1 EPriority / §2 佇列 / §3 分幀 / §4 細節度 / §7 狀態機）
 *
 * 來源行號（本地 KTDXLIB 已 grep 核對於 doc07）：
 * - EPriority：KTDXDeviceManager.h:37-43（BLOCKING=0/HIGH=1/LOW=2/NUM）
 * - 背景 API：h:114-122（OpenTextureInBackground 等，預設 PRIORITY_HIGH）
 * - PendDevice cpp:509 / CreateAndPendDevice :565（map ref-count → INIT →
 *   m_aPendQueue[ePriority] → SetEvent 喚醒背景緒）
 * - 背景緒消化：cpp:1552-1671（§7.1 RunThread：WAIT_OBJECT_0 →
 *   for iPriority = HIGH; != NUM; ++ —— **HIGH→LOW 確認**；每裝置載完查 1s GC）
 * - 512KB 片預算：LoadAndCloseDevice cpp:291-391（§7.2：COOPERATIVE 累加
 *   m_dwBackgroundThreadLoadSize ≥ 512*1024 → 歸零 + Sleep(0) 讓位；
 *   UnrefDevice()==true → erase+delete）
 * - 前景分幀：ProcessForegroundQueue cpp:137（§3：每模擬幀第一幀啟用、
 *   m_iForegroundLoadCounter > 3 —— **每 4 幀消化 1 個**）、
 *   BeginFullSync/EndFullSync :199/:214（切場景排乾）
 * - 裝置狀態機：KTDXDevice.h:34-42 / cpp:6-83（§7.3 INIT→LOADING→LOADED/FAILED、
 *   withoutFile → LOADED、LOADED→true、FAILED→false）
 * - 細節度：KTDXDeviceTexture.h:21（DL_HIGH/MEDIUM/LOW）、KTDGTexture.cpp:91-125
 *   （§4：MEDIUM 邊長÷2（≥128 才縮）、LOW 64-128 ÷2 / ≥128 ÷4、
 *   格式 → DXT1/DXT3）、白名單 AddHighTexName("DLG_"/"HQ_") X2Main.cpp:1359-1360、
 *   bAlwaysHigh 繞過降級（X2GameOption.cpp:104-116 畫質選項）
 * - ref-count 快取：m_DeviceMap 大寫 key（§2 流程）
 * - 音訊同型：OpenSoundInBackground cpp:997-1031（§7.4：EPriority 非法 → NULL、
 *   BLOCKING → 同步、否則 Pend）
 *
 * WebGPU 對應（doc07 §5）：背景緒 → **單緒分幀 pump**（BLOCKING 每 4 幀 1 個
 * 同構、512KB 片預算 = 每幀載入位元組預算）、DETAIL_LEVEL → texture size
 * 降採樣（BC 壓縮由渲染端決定）、白名單與 ref-count 同構保留。
 */

// ---------------------------------------------------------------------------
// §1 EPriority（KTDXDeviceManager.h:37-43）
// ---------------------------------------------------------------------------

export enum EPriority {
  PRIORITY_BLOCKING = 0,
  PRIORITY_HIGH = 1,
  PRIORITY_LOW = 2,
  PRIORITY_NUM = 3,
}

/** §7.3 裝置狀態機（KTDXDevice.h:34-42） */
export enum DeviceState {
  DEVICE_STATE_INIT = 0,
  DEVICE_STATE_LOADING = 1,
  DEVICE_STATE_LOADED = 2,
  DEVICE_STATE_FAILED = 3,
}

/** §4 細節度（KTDXDeviceTexture.h:21） */
export enum DetailLevel {
  DL_HIGH = 0,
  DL_MEDIUM = 1,
  DL_LOW = 2,
}

export interface DeviceRecord {
  /** 大寫 key（§2：m_DeviceMap） */
  id: string;
  state: DeviceState;
  refCount: number;
  /** 載入後位元組（GetDeviceSize；未載 = 0） */
  size: number;
  /** _Load 替身：同步回載入結果；throw = FAILED */
  loader: () => Uint8Array;
  data?: Uint8Array;
  /** withoutFile → 直接 LOADED（§7.3） */
  withoutFile?: boolean;
  /** 非 DT_XET 才計入 512KB 片預算（§7.2） */
  countsTowardSlice?: boolean;
}

export interface OpenOptions {
  withoutFile?: boolean;
  countsTowardSlice?: boolean;
  /** §3 變體：BLOCKING 直接同步走（cpp:908），否則入前景佇列分幀 */
  syncNow?: boolean;
}

// ---------------------------------------------------------------------------
// §4 細節度與白名單（KTDGTexture.cpp:91-125 / X2Main.cpp:1359-1360）
// ---------------------------------------------------------------------------

/** AddHighTexName 白名單：UI 對話框與 HQ 貼圖永遠全解析 */
const HIGH_TEX_PREFIXES = ['DLG_', 'HQ_'];

export function isHighTexWhiteListed(name: string): boolean {
  const up = name.toUpperCase();
  return HIGH_TEX_PREFIXES.some((p) => up.startsWith(p));
}

/** bAlwaysHigh 或白名單 → 繞過降級 */
export function bypassDownscale(name: string, alwaysHigh = false): boolean {
  return alwaysHigh || isHighTexWhiteListed(name);
}

export interface DownscaleResult {
  w: number;
  h: number;
  /** 壓縮格式建議（§4：MEDIUM RGB→DXT1、LOW →DXT1/DXT3） */
  format: 'orig' | 'dxt1' | 'dxt3';
}

/**
 * 細節度降採樣（KTDGTexture.cpp:91-125）：
 * - DL_HIGH / 繞過 → 原尺寸
 * - DL_MEDIUM → 邊長 ÷2（min(w,h) ≥128 才縮）、RGB → DXT1
 * - DL_LOW → 64≤邊<128 ÷2、≥128 ÷4、→ DXT1（無 alpha）/DXT3（有 alpha）
 */
export function downscaleSize(
  w: number,
  h: number,
  detail: DetailLevel,
  opts: { bypass?: boolean; hasAlpha?: boolean } = {},
): DownscaleResult {
  if (opts.bypass || detail === DetailLevel.DL_HIGH) {
    return { w, h, format: 'orig' };
  }
  // §4 判定用長邊（「邊長 ÷2（≥128 才縮）」「64-128 ÷2、≥128 ÷4」）
  const edge = Math.max(w, h);
  if (detail === DetailLevel.DL_MEDIUM) {
    if (edge >= 128) return { w: w >> 1, h: h >> 1, format: 'dxt1' };
    return { w, h, format: 'dxt1' }; // 不縮但格式仍降（RGB→DXT1）
  }
  // DL_LOW
  let div = 1;
  if (edge >= 128) div = 4;
  else if (edge >= 64) div = 2;
  return {
    w: Math.max(1, Math.floor(w / div)),
    h: Math.max(1, Math.floor(h / div)),
    format: opts.hasAlpha ? 'dxt3' : 'dxt1',
  };
}

// ---------------------------------------------------------------------------
// §2/§3/§7 DeviceManager —— 單緒分幀版（doc07 §5：背景緒 → pump）
// ---------------------------------------------------------------------------

export class DeviceManager {
  /** ref-count 裝置快取（大寫 key，§2 m_DeviceMap） */
  private deviceMap = new Map<string, DeviceRecord>();
  /** 三階 pend 佇列（m_aPendQueue[ePriority]） */
  private pendQueues: DeviceRecord[][] = [[], [], []];
  /** §3 前景分幀計數（m_iForegroundLoadCounter） */
  private foregroundCounter = 0;
  /** §3 全同步區段（BeginFullSync → EndFullSync 排乾） */
  private fullSync = false;
  /** §7.2 512KB 片預算累計 */
  private backgroundLoadSize = 0;

  static readonly BG_SLICE_BYTES = 512 * 1024;
  static readonly FG_EVERY_N_FRAMES = 4; // m_iForegroundLoadCounter > 3

  // ── §2 Open*InBackground ──

  /**
   * 裝置檔 → m_DeviceMap（大寫 key、ref-count）→ INIT → pendQueue；
   * BLOCKING（或 fullSync）→ 同步路徑（cpp:908/941；§7.4 EPriority 非法 → NULL）。
   */
  open(
    id: string,
    priority: EPriority = EPriority.PRIORITY_HIGH,
    loader: () => Uint8Array = () => new Uint8Array(0),
    opts: OpenOptions = {},
  ): DeviceRecord | null {
    if (priority < EPriority.PRIORITY_BLOCKING || priority >= EPriority.PRIORITY_NUM) {
      return null; // §7.4：EPriority 非法 → NULL
    }
    const key = id.toUpperCase();
    const found = this.deviceMap.get(key);
    if (found) {
      found.refCount += 1; // ref-count 重用
      return found;
    }
    const rec: DeviceRecord = {
      id: key,
      state: DeviceState.DEVICE_STATE_INIT,
      refCount: 1,
      size: 0,
      loader,
      withoutFile: opts.withoutFile,
      countsTowardSlice: opts.countsTowardSlice !== false,
    };
    this.deviceMap.set(key, rec);

    if (priority === EPriority.PRIORITY_BLOCKING || this.fullSync) {
      // 同步路徑（cpp:908）或全同步區段
      if (opts.syncNow) {
        this.loadDevice(rec);
      } else {
        this.pendQueues[EPriority.PRIORITY_BLOCKING].push(rec); // 前景分幀（§3）
      }
      return rec;
    }
    this.pendQueues[priority].push(rec);
    return rec;
  }

  /** §3 ProcessForegroundQueue（cpp:137）：每 4 幀消化 BLOCKING 佇列 1 個 */
  processForegroundQueue(): number {
    this.foregroundCounter += 1;
    if (this.foregroundCounter <= DeviceManager.FG_EVERY_N_FRAMES - 1) return 0;
    this.foregroundCounter = 0;
    const q = this.pendQueues[EPriority.PRIORITY_BLOCKING];
    if (q.length === 0) return 0;
    const rec = q.shift()!;
    this.loadDevice(rec);
    this.collectIfUnreferenced(rec);
    return 1;
  }

  /**
   * §7.1 背景緒消化：**HIGH → LOW 順序**；§7.2 每片累加 size，
   * ≥512KB → 歒0 + 讓位（Sleep(0) → 單緒即 return，把幀還給主迴圈）。
   * 回傳本幀載入裝置數。
   */
  pumpBackground(maxSlices = Number.POSITIVE_INFINITY): number {
    let loaded = 0;
    for (let prio = EPriority.PRIORITY_HIGH; prio < EPriority.PRIORITY_NUM; prio++) {
      const q = this.pendQueues[prio];
      while (q.length > 0) {
        const rec = q.shift()!;
        this.loadDevice(rec);
        this.collectIfUnreferenced(rec);
        loaded += 1;
        if (rec.countsTowardSlice !== false) {
          this.backgroundLoadSize += rec.size;
        }
        if (rec.countsTowardSlice !== false && this.backgroundLoadSize >= DeviceManager.BG_SLICE_BYTES) {
          this.backgroundLoadSize = 0; // §7.2：歸零 + 讓位
          if (loaded >= maxSlices || q.length > 0) return loaded;
        }
        if (loaded >= maxSlices) return loaded;
      }
    }
    return loaded;
  }

  // ── §3 BeginFullSync / EndFullSync（:199/:214：切場景排乾） ──

  beginFullSync(): void {
    this.fullSync = true;
  }

  /** 排乾三階佇列（全同步載入）→ 回載入數 */
  endFullSync(): number {
    let n = 0;
    for (let prio = EPriority.PRIORITY_BLOCKING; prio < EPriority.PRIORITY_NUM; prio++) {
      const q = this.pendQueues[prio];
      while (q.length > 0) {
        const rec = q.shift()!;
        this.loadDevice(rec);
        this.collectIfUnreferenced(rec);
        n += 1;
      }
    }
    this.fullSync = false;
    return n;
  }

  // ── §7.3 LoadDevice 狀態機 ──

  /** KTDXDevice::LoadDevice（cpp:6-83）：INIT→LOADING→_Load；LOADED→true、FAILED→false */
  loadDevice(rec: DeviceRecord): boolean {
    switch (rec.state) {
      case DeviceState.DEVICE_STATE_LOADED:
        return true;
      case DeviceState.DEVICE_STATE_FAILED:
        return false;
      case DeviceState.DEVICE_STATE_INIT:
      case DeviceState.DEVICE_STATE_LOADING:
      default:
        break;
    }
    if (rec.withoutFile) {
      rec.state = DeviceState.DEVICE_STATE_LOADED; // withoutFile → LOADED
      rec.size = 0;
      return true;
    }
    rec.state = DeviceState.DEVICE_STATE_LOADING;
    try {
      const data = rec.loader();
      rec.data = data;
      rec.size = data.byteLength;
      rec.state = DeviceState.DEVICE_STATE_LOADED;
      return true;
    } catch {
      rec.state = DeviceState.DEVICE_STATE_FAILED;
      return false;
    }
  }

  // ── §7.2 ref-count ──

  /** UnrefDevice：ref-- → ≤0 時 erase 回 true（先釋放語意由呼叫端保證） */
  unref(id: string): boolean {
    const key = id.toUpperCase();
    const rec = this.deviceMap.get(key);
    if (!rec) return false;
    rec.refCount -= 1;
    if (rec.refCount <= 0) {
      this.deviceMap.delete(key);
      return true;
    }
    return false;
  }

  /** UnrefDeviceIfReferedOnce：refCount==1 才 erase（§7.2 載前查） */
  unrefIfOnce(id: string): boolean {
    const key = id.toUpperCase();
    const rec = this.deviceMap.get(key);
    if (!rec) return false;
    if (rec.refCount === 1) {
      this.deviceMap.delete(key);
      return true;
    }
    return false;
  }

  /** 載完查：等待期間已無引用 → erase（§7.2 UnrefDevice()==true → delete） */
  private collectIfUnreferenced(rec: DeviceRecord): void {
    if (rec.refCount <= 0) this.deviceMap.delete(rec.id);
  }

  // ── 查詢 ──

  get(id: string): DeviceRecord | undefined {
    return this.deviceMap.get(id.toUpperCase());
  }

  isLoaded(id: string): boolean {
    return this.get(id)?.state === DeviceState.DEVICE_STATE_LOADED;
  }

  isLoadedOrFailed(id: string): boolean {
    const s = this.get(id)?.state;
    return s === DeviceState.DEVICE_STATE_LOADED || s === DeviceState.DEVICE_STATE_FAILED;
  }

  /** 統計：{載入完成, 失敗, 排隊中} */
  stats(): { loaded: number; failed: number; pending: number } {
    let loaded = 0;
    let failed = 0;
    for (const rec of this.deviceMap.values()) {
      if (rec.state === DeviceState.DEVICE_STATE_LOADED) loaded += 1;
      else if (rec.state === DeviceState.DEVICE_STATE_FAILED) failed += 1;
    }
    const pending = this.pendQueues.reduce((n, q) => n + q.length, 0);
    return { loaded, failed, pending };
  }

  /** 測試/診斷：佇列長度（三階） */
  queueLengths(): [number, number, number] {
    return [
      this.pendQueues[0].length,
      this.pendQueues[1].length,
      this.pendQueues[2].length,
    ];
  }
}
