/**
 * rendering/05 — 字型與 PicChar（doc05 §1.1 FontArticle / §2 PicChar / §5.5 序列直譯）
 *
 * 來源行號（本地 X2Lib/KTDXLIB 已 grep 核對於 doc05）：
 * - FontArticle 佇列：KTDGFontManager.h:13-55（結構）、Push2DText :340-351（bSpread
 *   逐字跳出 fSpreadTimeGap/iSpreadCount）、OnFrameMove :725（依 gap 逐字推進）、
 *   FONT_STYLE FS_NONE/FS_SHADOW/FS_SHELL h:8-13、DrawFontStyle :978-987
 *   （SHADOW = 位移黑字、SHELL = 外框）。
 * - PicChar：KTDGPicChar.h:5、建構 X2Data.cpp:1487-1514（L"PC_" + CreateSequence
 *   PicCharDamage/Red/Blue/Green/Yellow）、LoadPicCharGroup KTDGPicChar.cpp:265-303
 *   （i=32..124 → "%s%c.dds"，缺檔 NULL 靜默跳過）、
 *   DrawText h:64-67（str/number、ALINE_TYPE LEFT/RIGHT/CENTER、fGapTime 打字機）、
 *   繪字 cpp:146/187/242（CreateNewParticle(pos) + SetTextureID(ch) 字元碼即貼圖 ID）、
 *   OnFrameMove :101-118（StrData index 逐字重發）、
 *   用途 X2BuffBehaviorTemplet.cpp:465/471/701/707（GetPicChar* → AT_CENTER 數字）。
 * - 字元貼圖：data049.kom PC_*.dds（50 檔 32×32 DXT5；小寫缺檔靜默跳過）。
 * - 序列數值：data036 UIMajorParticle.txt §5.5 摘錄 ——
 *   PicCharDamage :970（lifetime 0.8、size 40、彈跳 Velocity(0,400)→(0,-400)→(0,200)
 *   →(0,-200)→0 at 0.1/0.2/0.25/0.3、0.5 再跳 300；fade size 40→20→40（0.2-0.3）
 *   →0（0.7-0.8）；color 金 RGBA(1,0.8,0,1) fade 0.5-0.8）、
 *   PicCharRed :1001（同彈跳 lifetime 1.5、color (1,0,0,1) fade 1-1.5）。
 *
 * WebGPU 對應（doc05 §3）：FreeType → 預烘焙/動態字型 atlas（本檔 cellRect 提供
 * cell 索引 → UV；rasterize 由渲染端 canvas 執行）；PicChar 字元粒子 = doc03
 * 粒子系統 + per-particle textureID（已於 particle.ts 就位）。
 */

// ---------------------------------------------------------------------------
// §3 字元 atlas — cell 索引 = 字元碼（0..255），cell 0 = 白格（無字型粒子用）
// ---------------------------------------------------------------------------

// 畫布 2048×7680（v3 2026-12-18 全24檔）：左上 512×512 字元格（GRID16×
// CELL32，u 分母=SIZE → 字元只佔左 1/4 條）+ 下半粒子區 2048×7168
//（BAND_Y=512 起；956 cells cap128）。與 tools/build_particle_atlas.py
// WIDTH/MAX_REGION_H 同步 —— 溢出時 assert 並兩處一起調高（GPU 上限8192）。
export const ATLAS = { SIZE: 2048, HEIGHT: 7680, CELL: 32, GRID: 16, BAND_Y: 512 } as const;

/** 粒子貼圖 band cell（⑫=B atlas.json；座標在 band 內，y 向下 → 畫面 BAND_Y+y） */
export interface ParticleCell {
  id: number;
  name: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

let particleCells: readonly ParticleCell[] = [];

/** atlas.json 載入後注入（main.ts onReady；早於粒子腳本解析） */
export function setParticleCells(cells: readonly ParticleCell[]): void {
  particleCells = cells;
}

/**
 * textureID → atlas UV rect。
 * - 0..255：字元格（doc05 §3；cell0 白 → 純色粒子）
 * - ≥256：粒子貼圖 band（⑫=B atlas.json，id=firstId+；未知 id → 白格）
 * v 向下（WebGPU）。
 */
export function cellRect(code: number): { u0: number; v0: number; u1: number; v1: number } {
  if (code >= 256) {
    const c = particleCells.find((k) => k.id === code);
    if (c) {
      const x = c.x / ATLAS.SIZE;
      const y = (ATLAS.BAND_Y + c.y) / ATLAS.HEIGHT;
      return { u0: x, v0: y, u1: (c.x + c.w) / ATLAS.SIZE, v1: (c.y + c.h + ATLAS.BAND_Y) / ATLAS.HEIGHT };
    }
    code = 0; // 未知粒子 id → 白格
  }
  const c = Math.max(0, Math.min(255, code | 0));
  const col = c % ATLAS.GRID;
  const row = (c / ATLAS.GRID) | 0;
  const su = ATLAS.CELL / ATLAS.SIZE;
  const sv = ATLAS.CELL / ATLAS.HEIGHT; // 字元格只佔畫布左上（v 分母=全高）
  return { u0: col * su, v0: row * sv, u1: (col + 1) * su, v1: (row + 1) * sv };
}

// ---------------------------------------------------------------------------
// §2 PicChar — 字串 → 粒子序列（每字元一顆，字元碼 = textureID）
// ---------------------------------------------------------------------------

export type AlignType = 'LEFT' | 'RIGHT' | 'CENTER';

export interface DrawTextOptions {
  /** 字串排版方向（每字元步進向量），預設 (1,0,0) */
  dir?: [number, number, number];
  align?: AlignType;
  /** 逐字間隔（打字機效果；0 = 全部即時） */
  gapTime?: number;
  /** 字元間距（預設 = cell 32） */
  charGap?: number;
}

/** 打字機佇列項（StrData，KTDGPicChar.cpp OnFrameMove :101-118） */
interface StrData {
  str: string;
  index: number;
  remain: number;
  pos: [number, number, number];
  dir: [number, number, number];
  gap: number; // 字元間距（排版步進）
  gapTime: number; // 逐字間隔（打字機）
  align: AlignType;
}

/** 對齊起點：LEFT = pos、CENTER = pos - dir*整串半寬、RIGHT = pos - dir*整串全寬 */
export function alignOrigin(
  n: number,
  gap: number,
  align: AlignType,
  dir: [number, number, number],
  pos: [number, number, number],
): [number, number, number] {
  const span =
    n <= 1 || align === 'LEFT'
      ? 0
      : (align === 'CENTER' ? (n - 1) / 2 : n - 1) * gap;
  return [pos[0] - dir[0] * span, pos[1] - dir[1] * span, pos[2] - dir[2] * span];
}

/**
 * PicChar 繪字器（§2.2）：綁一個常駐粒子序列（manual），DrawText 每字元
 * spawnAt + SetTextureID(字元碼)；gapTime>0 走 StrData 打字機逐字重發。
 */
export class PicChar {
  private handle: { index: number; stamp: number } | null;
  private queue: StrData[] = [];

  constructor(
    private sys: ParticleSystem,
    seqName: string,
  ) {
    // X2Data.cpp:1487+ —— 序列建一次終身使用（manual 常駐，doc05 §2）
    this.handle = sys.createSequence(seqName, [0, 0, 0], { manual: true });
  }

  /** §2.2 DrawText(str|number, pos, dirVec, align, fGapTime) */
  drawText(
    text: string | number,
    pos: [number, number, number],
    opts: DrawTextOptions = {},
  ): number {
    const str = String(text);
    if (str.length === 0) return 0;
    const dir = opts.dir ?? [1, 0, 0];
    const align = opts.align ?? 'LEFT';
    const gap = opts.charGap ?? ATLAS.CELL;
    const gapTime = opts.gapTime ?? 0;
    if (gapTime <= 0) {
      // 即時：全部字元當幀 spawn
      this.spawnLine(str, pos, dir, align, gap);
      return str.length;
    }
    // 打字機：排入佇列，OnFrameMove 逐字推進（cpp:101-118）
    this.queue.push({
      str,
      index: 0,
      remain: gapTime,
      pos: [...pos],
      dir: [...dir],
      gap,
      gapTime,
      align,
    });
    return str.length;
  }

  /** 打字機推進：每 gapTime 淨空 spawn 下一字元 */
  onFrameMove(dt: number): void {
    for (let i = this.queue.length - 1; i >= 0; i--) {
      const s = this.queue[i];
      s.remain -= dt;
      while (s.remain <= 0 && s.index < s.str.length) {
        this.spawnChar(s.str[s.index], s, s.index);
        s.index += 1;
        s.remain += s.gapTime; // 逐字間隔（Push2DText fSpreadTimeGap 同型）
      }
      if (s.index >= s.str.length) this.queue.splice(i, 1);
    }
  }

  private spawnLine(
    str: string,
    pos: [number, number, number],
    dir: [number, number, number],
    align: AlignType,
    gap: number,
  ): void {
    const origin = alignOrigin(str.length, gap, align, dir, pos);
    const line: StrData = {
      str,
      index: str.length,
      remain: 0,
      pos: origin,
      dir,
      gap,
      gapTime: 0,
      align,
    };
    for (let i = 0; i < str.length; i++) this.spawnChar(str[i], line, i);
  }

  private spawnChar(ch: string, line: StrData, i: number): void {
    if (!this.handle) return;
    const code = ch.charCodeAt(0);
    // 字元碼直接當貼圖 ID（cpp:146/187/242）；>255 → 0（白格，缺字）
    const texId = code <= 255 ? code : 0;
    this.sys.emitParticle(
      this.handle,
      [
        line.pos[0] + line.dir[0] * line.gap * i,
        line.pos[1] + line.dir[1] * line.gap * i,
        line.pos[2] + line.dir[2] * line.gap * i,
      ],
      { textureID: texId },
    );
  }

  get pendingTypewriter(): number {
    return this.queue.length;
  }
}

// ---------------------------------------------------------------------------
// §5.5 PicCharDamage 序列直譯（UIMajorParticle.txt :970，經 doc05 摘錄）
// ---------------------------------------------------------------------------

import type { SequenceTemplet, ParticleEvent, ParticleSystem } from './particle.js';
import { makeTemplet, MinMax, MinMaxVec3 } from './particle.js';

/** AT_TIME 單發 SET 事件 */
function setAt(type: ParticleEvent['type'], time: number, final: unknown): ParticleEvent {
  return { type, time: { min: time, max: time }, fade: false, final } as ParticleEvent;
}

/**
 * 彈跳速度鍵（:970 實測摘錄）：起始 (0,400,0)、at0.1→(0,-400)、at0.2→(0,200)、
 * at0.25→(0,-200)、at0.3→0、at0.5→(0,300,0)（「0.5 再跳 300」）。
 */
export function picCharBounceEvents(): ParticleEvent[] {
  return [
    setAt('ET_VELOCITY', 0, [0, 400, 0]),
    setAt('ET_VELOCITY', 0.1, [0, -400, 0]),
    setAt('ET_VELOCITY', 0.2, [0, 200, 0]),
    setAt('ET_VELOCITY', 0.25, [0, -200, 0]),
    setAt('ET_VELOCITY', 0.3, [0, 0, 0]),
    setAt('ET_VELOCITY', 0.5, [0, 300, 0]),
  ];
}

/** 金色傷害字：lifetime 0.8、size 40、彈跳、fade size 40→20→40（0.2-0.3）→0（0.7-0.8）、color fade 0.5-0.8 */
export function picCharDamageTemplet(): SequenceTemplet {
  return makeTemplet({
    name: 'PicCharDamage',
    lifetime: new MinMax(0.8, 0.8),
    emitRate: new MinMax(0), // 手動（DrawText）發射
    numParticles: 100,
    layer: 21, // L21（:970）
    gravity: [0, 0, 0],
    emitRadius: new MinMaxVec3(new MinMax(0), new MinMax(0), new MinMax(0)),
    events: [
      ...picCharBounceEvents(),
      // fade size 40→20（0.2-0.3）、20→40（0.3-0.5，doc「40→20→40」的線性近似）、
      // 40→0（0.7-0.8）
      { type: 'ET_SIZE', time: { min: 0.2, max: 0.3 }, fade: true, final: [20, 20, 1] } as ParticleEvent,
      { type: 'ET_SIZE', time: { min: 0.3, max: 0.5 }, fade: true, final: [40, 40, 1] } as ParticleEvent,
      { type: 'ET_SIZE', time: { min: 0.7, max: 0.8 }, fade: true, final: [0, 0, 1] } as ParticleEvent,
      // color 金 RGBA(1,0.8,0,1) → fade 0.5-0.8 → alpha 0（:970）
      {
        type: 'ET_COLOR',
        time: { min: 0.5, max: 0.8 },
        fade: true,
        final: [1, 0.8, 0, 0],
      } as ParticleEvent,
    ],
  });
}

/** 紅字（減益/受擊，PicCharRed :1001：lifetime 1.5、color (1,0,0,1) fade 1-1.5、同彈跳） */
export function picCharRedTemplet(): SequenceTemplet {
  return makeTemplet({
    name: 'PicCharRed',
    lifetime: new MinMax(1.5, 1.5),
    emitRate: new MinMax(0),
    numParticles: 100,
    layer: 21,
    gravity: [0, 0, 0],
    emitRadius: new MinMaxVec3(new MinMax(0), new MinMax(0), new MinMax(0)),
    events: [
      ...picCharBounceEvents(),
      { type: 'ET_SIZE', time: { min: 1.4, max: 1.5 }, fade: true, final: [0, 0, 1] } as ParticleEvent,
      {
        type: 'ET_COLOR',
        time: { min: 1.0, max: 1.5 },
        fade: true,
        final: [1, 0, 0, 0],
      } as ParticleEvent,
    ],
  });
}

// ---------------------------------------------------------------------------
// §1.1 FontArticle 文字佇列（lite：spread 逐字跳出 + SHADOW/SHELL 樣式）
// ---------------------------------------------------------------------------

export type FontStyle = 'FS_NONE' | 'FS_SHADOW' | 'FS_SHELL';

export interface FontArticle {
  id: number;
  msg: string;
  color: [number, number, number, number];
  outColor: [number, number, number, number];
  pos: [number, number, number];
  style: FontStyle;
  /** bSpread 逐字跳出（h:340-351：fSpreadTimeGap / iSpreadCount） */
  spreadGap: number; // 0 = 不逐字
  spreadCount: number; // 已推進字數
  spreadTimer: number;
}

export interface DrawGlyph {
  ch: string;
  x: number;
  y: number;
  color: [number, number, number, number];
  /** SHADOW/SHELL 補繪（DrawFontStyle :978-987） */
  overlay?: { dx: number; dy: number; color: [number, number, number, number] };
  /** SHELL 外框四向 */
  shell?: { color: [number, number, number, number] };
}

/**
 * FontArticle 佇列 lite（doc05 §1.1）：Push2DText 建文章回 ID、OnFrameMove
 * spread 逐字推進、getDrawList 依樣式展開字形（SHADOW 位移黑字 / SHELL 外框）。
 * 渲染端（atlas quad 批次）由呼叫端接。
 */
export class FontArticleQueue {
  private list: FontArticle[] = [];
  private nextId = 1;

  push2DText(
    msg: string,
    opts: {
      pos?: [number, number, number];
      color?: [number, number, number, number];
      outColor?: [number, number, number, number];
      style?: FontStyle;
      spreadGap?: number;
    } = {},
  ): number {
    const a: FontArticle = {
      id: this.nextId++,
      msg,
      color: opts.color ?? [1, 1, 1, 1],
      outColor: opts.outColor ?? [0, 0, 0, 1],
      pos: opts.pos ?? [0, 0, 0],
      style: opts.style ?? 'FS_NONE',
      spreadGap: opts.spreadGap ?? 0,
      spreadCount: opts.spreadGap && opts.spreadGap > 0 ? 0 : msg.length,
      spreadTimer: 0,
    };
    this.list.push(a);
    return a.id;
  }

  remove(id: number): void {
    this.list = this.list.filter((a) => a.id !== id);
  }

  /** spread 逐字推進（OnFrameMove :725 —— 依 gap 推進已顯示字數） */
  onFrameMove(dt: number): void {
    for (const a of this.list) {
      if (a.spreadGap <= 0 || a.spreadCount >= a.msg.length) continue;
      a.spreadTimer += dt;
      while (a.spreadTimer >= a.spreadGap && a.spreadCount < a.msg.length) {
        a.spreadTimer -= a.spreadGap;
        a.spreadCount += 1;
      }
    }
  }

  /** 展開字形命令（FS_SHADOW = 位移黑字、FS_SHELL = 外框，:978-987） */
  *getDrawList(): Generator<DrawGlyph> {
    for (const a of this.list) {
      const shown = a.msg.slice(0, a.spreadCount);
      for (let i = 0; i < shown.length; i++) {
        const g: DrawGlyph = {
          ch: shown[i],
          x: a.pos[0] + i * 24, // 簡化：等寬 24（渲染端可換 atlas 實寬）
          y: a.pos[1],
          color: a.color,
        };
        if (a.style === 'FS_SHADOW') {
          g.overlay = { dx: 1, dy: 1, color: a.outColor };
        } else if (a.style === 'FS_SHELL') {
          g.shell = { color: a.outColor };
        }
        yield g;
      }
    }
  }

  get size(): number {
    return this.list.length;
  }
}
