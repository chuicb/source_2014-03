/**
 * damageEffect — ET_DAMAGE_EFFECT 播放（DamageEffect.lua 資料 + CEffect 迴圈）
 *
 * 權威引證（X2Lib/X2DamageEffect.cpp；行號 grep 實測）：
 *   - CreateInstance :845-1022（lua BeginTable 失敗 → NULL :895-901；
 *     handle 池 0x10000 :866-871）
 *   - CEffect::OnFrameMove :1781-（mesh 死 → SetDieDamageEffect + m_bLive=false
 *     :1807-1815；否則 else 內 m_bFirstFrame 一次性：SetStartParticle/
 *     SetPassiveParticle/SetTimeParticle/SetCameraData/SetSoundData/
 *     SetDamageEffect :2355-2363）
 *   - TIME_PARTICLE 觸發：mesh globalTime 過 EVENT_TIME → CreateSequenceHandle
 *     （:1856-1880；bTrace → 逐幀 SetParticleData 骨跟隨 :1846-1851）
 *   - PASSIVE 逐幀 SetParticleData（:1871-1874）；START 建後即清單
 *     （:1665-1673 不跟隨）
 *   - CAMERA 表 → SetCameraData :4952（CRASH_TYPE/GAP/TIME/EVENT_TIME；
 *     本檔資料僅 UP_DOWN×375 / UP_DOWN_NO_RESET×29 / RANDOM×1）
 *   - CREATE/DIE/HIT_DAMAGE_EFFECT 表（Load :5097/:6772；DIE 於死亡時）
 *   - Load*Particle :6620-6700
 *
 * 資料：data036.kom → DamageEffect.lua（KLM bytecode → kl_decompile →
 *   public/data/damageeffect/DamageEffect.decompiled.lua；3,130 defs，
 *   L1: MAIN_EFFECT_NAME 3130 / START 276+220+… / TIME 293+… / PASSIVE 1061+… /
 *   CAMERA0 396 / CREATE_DAMAGE_EFFECT0 …）
 *
 * demo 抽象偏離（⑪ 接線面）：
 *   - 骨跟隨以 effect 定錨點近似（SpawnRequest 已由播放器解析骨位；
 *     C++ SetParticleData 的 owner 骨逐幀搬移留 unit 接線）
 *   - HIT/DIE 粒子與傷害資料（DAMAGE_DATA/REACT/…）留戰鬥接線；
 *     DIE 僅播 DIE_DAMAGE_EFFECT（死亡時）
 *   - main mesh 無 XMeshPlayer 模板 → 首幀即死（C++ :1807 同義）
 *   - **補接（port/README 留待 B，2026-12-18）**：mesh 渲染
 *     （visibleMeshes → main drawXMeshInst 同路）＋ durationProvider
 *     （animSetDurations 餵，同 XMeshSystem 路徑 effectSetSink:111-113）；
 *     scale 仍套粒子 scaleFactor，mesh 渲染 scale = effect scale ×
 *     mesh.size（SetMainEffectScale :4399 直設 mesh scale 的乘法近似）
 */

import {
  ParticleSystem,
  type SequenceHandle,
} from './particle.js';
import {
  XMeshInstance,
  type XMeshInstanceState,
} from './xmeshInstance.js';
import type { XMeshTemplet } from './xmeshPlayer.js';
import type { CameraSink } from './effectSetPlayer.js';

// ---------------------------------------------------------------------------
// 資料形狀
// ---------------------------------------------------------------------------

export interface DamageParticleDef {
  particleName: string;
  boneName: string;
  offset: [number, number, number];
  /** DEPT_*（資料分布：IMPACT_POINT 7,281 / BONE 3,778 / POS 2,993 …） */
  positionType: string;
  /** TIME_PARTICLE 觸發時刻（mesh globalTime）；其餘 0 */
  eventTime: number;
  /** CreateSequenceHandle trigger 參數（缺省 -1 = 不限） */
  triggerCount: number;
  triggerTime: number;
  /** bTrace → 逐幀骨跟隨（demo：定錨近似，見檔頭） */
  trace: boolean;
  /** SCALE_X/Y/Z → 序列 SetScaleFactor（:599 同位） */
  scale: [number, number, number] | null;
  /** ROTATE_X/Y/Z → SetAxisAngle */
  rotate: [number, number, number] | null;
}

export interface DamageCameraDef {
  /** CKTDGCamera::SHAKE_TYPE（DECT_*） */
  crashType: string;
  gap: number;
  time: number;
  eventTime: number;
}

export interface DamageCreateDef {
  damageEffectName: string;
  eventTime: number;
  boneName: string;
  offset: [number, number, number];
  positionType: string;
}

export interface DamageEffectDef {
  name: string;
  mainEffectName: string;
  start: DamageParticleDef[];
  time: DamageParticleDef[];
  passive: DamageParticleDef[];
  hit: DamageParticleDef[]; // 存資料；觸發留戰鬥接線
  camera: DamageCameraDef[];
  create: DamageCreateDef[];
  die: DamageCreateDef[];
  hitEffect: DamageCreateDef[];
}

export interface DamageEffectParseResult {
  defs: Map<string, DamageEffectDef>;
  /** 重名（先進先贏，AddEffectSetTemplet 同位） */
  duplicateNames: number;
  skipped: number;
}

// ---------------------------------------------------------------------------
// Parser（decompiled 明文：`NAME = { … }` 陳述；詞法直譯 Lua 語值子集）
// ---------------------------------------------------------------------------

type Tok =
  | { t: 'str'; v: string }
  | { t: 'num'; v: number }
  | { t: 'bool'; v: boolean }
  | { t: 'ident'; v: string } // 含 A.B 點式列舉（存字串）
  | { t: '{' } | { t: '}' } | { t: '=' } | { t: ',' } | { t: 'eof' };

function* lexDamageLua(text: string): Generator<Tok> {
  let i = 0;
  const n = text.length;
  while (i < n) {
    const c = text[i];
    if (c === ' ' || c === '\t' || c === '\r' || c === '\n') { i++; continue; }
    if (c === '-' && text[i + 1] === '-') { // 行註解
      while (i < n && text[i] !== '\n') i++;
      continue;
    }
    if (c === '"') {
      let j = i + 1;
      let s = '';
      while (j < n && text[j] !== '"') {
        if (text[j] === '\\' && j + 1 < n) { s += text[j + 1]; j += 2; continue; }
        s += text[j]; j++;
      }
      yield { t: 'str', v: s };
      i = j + 1;
      continue;
    }
    if (c === '{') { yield { t: '{' }; i++; continue; }
    if (c === '}') { yield { t: '}' }; i++; continue; }
    if (c === '=') { yield { t: '=' }; i++; continue; }
    if (c === ',') { yield { t: ',' }; i++; continue; }
    if ((c >= '0' && c <= '9') || (c === '-' && text[i + 1] >= '0' && text[i + 1] <= '9')
      || (c === '.' && text[i + 1] >= '0' && text[i + 1] <= '9')) {
      let j = i + 1;
      while (j < n && ((text[j] >= '0' && text[j] <= '9') || text[j] === '.'
        || text[j] === 'e' || text[j] === 'E'
        || ((text[j] === '+' || text[j] === '-') && (text[j - 1] === 'e' || text[j - 1] === 'E')))) j++;
      yield { t: 'num', v: parseFloat(text.slice(i, j)) };
      i = j;
      continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      let j = i;
      while (j < n && /[A-Za-z0-9_.]/.test(text[j])) j++;
      const raw = text.slice(i, j);
      const up = raw.toUpperCase();
      if (up === 'TRUE') yield { t: 'bool', v: true };
      else if (up === 'FALSE') yield { t: 'bool', v: false };
      else yield { t: 'ident', v: raw };
      i = j;
      continue;
    }
    i++; // 未知字元略過（防禦）
  }
  yield { t: 'eof' };
}

const PARTICLE_KEYS = new Set([
  'PARTICLE_NAME', 'BONE_NAME', 'OFFSET_X', 'OFFSET_Y', 'OFFSET_Z',
  'POSITION_TYPE', 'EVENT_TIME', 'TRIGGER_COUNT', 'TRIGGER_TIME',
  'TRACE', 'SCALE_X', 'SCALE_Y', 'SCALE_Z', 'ROTATE_X', 'ROTATE_Y', 'ROTATE_Z',
]);

function blankParticle(): DamageParticleDef {
  return {
    particleName: '', boneName: '', offset: [0, 0, 0], positionType: 'DEPT_IMPACT_POINT',
    eventTime: 0, triggerCount: -1, triggerTime: -1, trace: false, scale: null, rotate: null,
  };
}

function numVal(v: Tok | undefined, dflt: number): number {
  return v && v.t === 'num' ? v.v : dflt;
}
function strVal(v: Tok | undefined, dflt: string): string {
  if (!v) return dflt;
  if (v.t === 'str' || v.t === 'ident') return v.v;
  if (v.t === 'bool') return v.v ? 'TRUE' : 'FALSE';
  if (v.t === 'num') return String(v.v);
  return dflt;
}
function boolVal(v: Tok | undefined, dflt: boolean): boolean {
  return v && v.t === 'bool' ? v.v : dflt;
}

/**
 * decompiled DamageEffect.lua 解析（頂層 `NAME = { … }` 3,130 筆）。
 * 只落播放用欄位（見 Damage*Def）；戰鬥/聲音/螢幕欄位計 skipped。
 */
export function parseDamageEffectScript(text: string): DamageEffectParseResult {
  const it = lexDamageLua(text);
  let cur: Tok | null = null;
  const peek = (): Tok => cur ?? (cur = it.next().value);
  const next = (): Tok => { const c = peek(); cur = null; return c; };

  const defs = new Map<string, DamageEffectDef>();
  let duplicateNames = 0;
  let skipped = 0;

  const readValue = (): Tok => next(); // 標量值（呼叫端已吃 '='）
  /** 標量讀取 + **dotted 鏈**（`X.Y`：A.B 若只吃 A，B 會被當 key → `,`≠`=` → def 早退，
   *  實檔 def 級 `EFFECT_TYPE = …DEET_BASIC`、CREATE 級 `POSITION_TYPE = …DEPT_BONE` 皆中） */
  const readScalar = (): Tok => next(); // lexer 已把 `A.B` 收成單一 ident（ident pattern 含點）
  /** enum 值正規化：去命名空間前綴（DAMAGE_EFFECT_POSITION_TYPE.DEPT_BONE → DEPT_BONE） */
  const enumVal = (v: Tok, def: string): string => {
    const s = strVal(v, def);
    const i = s.lastIndexOf('.');
    return i >= 0 ? s.slice(i + 1) : s;
  };
  /** 嵌套表整段跳過（子 reader 遇 `key = {…}`：不解析、只保結構平衡，
   *  否則嵌套 `}` 會被誤當 reader 終點 → def 早閉 → 後續表被當頂層 def） */
  const skipNested = (): void => {
    let d = 1;
    while (d > 0) {
      const tt = next();
      if (tt.t === '{') d++;
      else if (tt.t === '}') d--;
      else if (tt.t === 'eof') break;
    }
  };

  const readParticleTable = (base: DamageParticleDef): DamageParticleDef => {
    // 呼叫端已吃 '{'
    const p: DamageParticleDef = { ...base, offset: [...base.offset] as [number, number, number] };
    let scale: number[] | null = null;
    let rot: number[] | null = null;
    for (;;) {
      const t = next();
      if (t.t === '}') break;
      if (t.t === ',') continue;
      if (t.t === '{') { skipNested(); continue; } // 匿名裸表（反編譯產物 `{…}` 無 key：其 `}` 若不吞 → def 早閉 → 後續表被提升成頂層 def）
      if (t.t !== 'ident') continue;
      const key = t.v;
      if (next().t !== '=') break;
      if (peek().t === '{') { next(); skipNested(); continue; } // 嵌套表
      const v = readScalar();
      if (!PARTICLE_KEYS.has(key)) continue;
      switch (key) {
        case 'PARTICLE_NAME': p.particleName = strVal(v, ''); break;
        case 'BONE_NAME': p.boneName = strVal(v, ''); break;
        case 'OFFSET_X': p.offset[0] = numVal(v, 0); break;
        case 'OFFSET_Y': p.offset[1] = numVal(v, 0); break;
        case 'OFFSET_Z': p.offset[2] = numVal(v, 0); break;
        case 'POSITION_TYPE': p.positionType = enumVal(v, p.positionType); break;
        case 'EVENT_TIME': p.eventTime = numVal(v, 0); break;
        case 'TRIGGER_COUNT': p.triggerCount = numVal(v, -1); break;
        case 'TRIGGER_TIME': p.triggerTime = numVal(v, -1); break;
        case 'TRACE': p.trace = boolVal(v, false); break;
        case 'SCALE_X': (scale ??= [1, 1, 1])[0] = numVal(v, 1); break;
        case 'SCALE_Y': (scale ??= [1, 1, 1])[1] = numVal(v, 1); break;
        case 'SCALE_Z': (scale ??= [1, 1, 1])[2] = numVal(v, 1); break;
        case 'ROTATE_X': (rot ??= [0, 0, 0])[0] = numVal(v, 0); break;
        case 'ROTATE_Y': (rot ??= [0, 0, 0])[1] = numVal(v, 0); break;
        case 'ROTATE_Z': (rot ??= [0, 0, 0])[2] = numVal(v, 0); break;
        default: break;
      }
    }
    if (scale) p.scale = [scale[0], scale[1], scale[2]];
    if (rot) p.rotate = [rot[0], rot[1], rot[2]];
    return p;
  };

  const readCreateTable = (): DamageCreateDef => {
    const d: DamageCreateDef = {
      damageEffectName: '', eventTime: 0, boneName: '',
      offset: [0, 0, 0], positionType: 'DEPT_IMPACT_POINT',
    };
    for (;;) {
      const t = next();
      if (t.t === '}') break;
      if (t.t === ',') continue;
      if (t.t === '{') { skipNested(); continue; } // 匿名裸表（反編譯產物 `{…}` 無 key：其 `}` 若不吞 → def 早閉 → 後續表被提升成頂層 def）
      if (t.t !== 'ident') continue;
      const key = t.v;
      if (next().t !== '=') break;
      if (peek().t === '{') { next(); skipNested(); continue; } // 嵌套表
      const v = readScalar();
      switch (key) {
        case 'DAMAGE_EFFECT_NAME': d.damageEffectName = strVal(v, ''); break;
        case 'EVENT_TIME': d.eventTime = numVal(v, 0); break;
        case 'BONE_NAME': d.boneName = strVal(v, ''); break;
        case 'OFFSET_X': d.offset[0] = numVal(v, 0); break;
        case 'OFFSET_Y': d.offset[1] = numVal(v, 0); break;
        case 'OFFSET_Z': d.offset[2] = numVal(v, 0); break;
        case 'POSITION_TYPE': d.positionType = enumVal(v, d.positionType); break;
        default: break;
      }
    }
    return d;
  };

  const readCameraTable = (): DamageCameraDef => {
    const d: DamageCameraDef = { crashType: 'DECT_UP_DOWN', gap: 0, time: 0, eventTime: 0 };
    for (;;) {
      const t = next();
      if (t.t === '}') break;
      if (t.t === ',') continue;
      if (t.t === '{') { skipNested(); continue; } // 匿名裸表（反編譯產物 `{…}` 無 key：其 `}` 若不吞 → def 早閉 → 後續表被提升成頂層 def）
      if (t.t !== 'ident') continue;
      const key = t.v;
      if (next().t !== '=') break;
      if (peek().t === '{') { next(); skipNested(); continue; } // 嵌套表
      const v = readScalar();
      switch (key) {
        case 'CRASH_TYPE': d.crashType = enumVal(v, d.crashType); break;
        case 'GAP': d.gap = numVal(v, 0); break;
        case 'TIME': d.time = numVal(v, 0); break;
        case 'EVENT_TIME': d.eventTime = numVal(v, 0); break;
        default: break; // UNIT_SELECT 純驗證
      }
    }
    return d;
  };

  const readDefTable = (name: string): DamageEffectDef => {
    const def: DamageEffectDef = {
      name, mainEffectName: '',
      start: [], time: [], passive: [], hit: [], camera: [],
      create: [], die: [], hitEffect: [],
    };
    for (;;) {
      const t = next();
      if (t.t === '}') break;
      if (t.t === ',') continue;
      if (t.t === '{') { skipNested(); continue; } // 匿名裸表（反編譯產物 `{…}` 無 key：其 `}` 若不吞 → def 早閉 → 後續表被提升成頂層 def）
      if (t.t !== 'ident') continue;
      const key = t.v;
      if (next().t !== '=') break;
      if (peek().t === '{') {
        next(); // '{'
        // 尾錨 [0-9]*$：CAMERA_SHAKE/DAMAGE_DATA_NEXT 等異名不誤配前綴
        const m = /^(START_PARTICLE|TIME_PARTICLE|PASSIVE_PARTICLE|HIT_PARTICLE|CAMERA|CREATE_DAMAGE_EFFECT|DIE_DAMAGE_EFFECT|HIT_DAMAGE_EFFECT|SCREEN|SOUND|DAMAGE_DATA)[0-9]*$/.exec(key);
        if (!m) {
          // 未知表：跳過其內容
          let depth = 1;
          while (depth > 0) {
            const tt = next();
            if (tt.t === '{') depth++;
            else if (tt.t === '}') depth--;
            else if (tt.t === 'eof') break;
          }
          continue;
        }
        const kind = m[1];
        if (kind === 'CAMERA') def.camera.push(readCameraTable());
        else if (kind === 'CREATE_DAMAGE_EFFECT') def.create.push(readCreateTable());
        else if (kind === 'DIE_DAMAGE_EFFECT') def.die.push(readCreateTable());
        else if (kind === 'HIT_DAMAGE_EFFECT') {
          def.hitEffect.push(readCreateTable()); // 存資料；觸發留戰鬥接線（檔頭偏離）
        } else if (kind === 'START_PARTICLE') def.start.push(readParticleTable(blankParticle()));
        else if (kind === 'TIME_PARTICLE') def.time.push(readParticleTable(blankParticle()));
        else if (kind === 'PASSIVE_PARTICLE') def.passive.push(readParticleTable(blankParticle()));
        else if (kind === 'HIT_PARTICLE') def.hit.push(readParticleTable(blankParticle()));
        else {
          let depth = 1; // SCREEN/SOUND/DAMAGE_DATA → 跳過
          while (depth > 0) {
            const tt = next();
            if (tt.t === '{') depth++;
            else if (tt.t === '}') depth--;
            else if (tt.t === 'eof') break;
          }
        }
        continue;
      }
      // 標量
      const v = readScalar();
      if (key === 'MAIN_EFFECT_NAME') def.mainEffectName = strVal(v, '');
      // 其餘標量（EFFECT_TYPE/DAMAGE_TIME/ATTACKED_*/REFLECT/…）純驗證
    }
    return def;
  };

  for (;;) {
    const t = next();
    if (t.t === 'eof') break;
    if (t.t !== 'ident') continue;
    const name = t.v;
    if (next().t !== '=') continue;
    if (peek().t !== '{') continue;
    next(); // '{'
    const def = readDefTable(name);
    if (defs.has(name)) duplicateNames++;
    else defs.set(name, def);
    skipped++;
  }

  return { defs, duplicateNames, skipped };
}

// ---------------------------------------------------------------------------
// 播放系統（CEffect 迴圈對位）
// ---------------------------------------------------------------------------

export interface DamageSpawnReq {
  name: string;
  pos: [number, number, number];
  rotation: [number, number, number];
  scale: [number, number, number];
  /** 遞迴深度（CREATE_DAMAGE_EFFECT 鏈；預設上限 3） */
  depth?: number;
}

interface FollowSeq {
  handle: SequenceHandle;
  offset: [number, number, number];
  trace: boolean;
}

interface PendingTime {
  def: DamageParticleDef;
  fired: boolean;
}

interface PendingCreate {
  def: DamageCreateDef;
  fired: boolean;
}

interface PendingCamera {
  def: DamageCameraDef;
  fired: boolean;
}

interface LiveEffect {
  def: DamageEffectDef;
  handle: number;
  pos: [number, number, number];
  rotation: [number, number, number];
  scale: [number, number, number];
  depth: number;
  mesh: XMeshInstance | null;
  firstFrame: boolean;
  /** START/PASSIVE 已建序列（骨跟隨/縮放） */
  seqs: FollowSeq[];
  time: PendingTime[];
  create: PendingCreate[];
  camera: PendingCamera[];
  killed: boolean;
}

export interface DamageEffectStats {
  live: number;
  spawnedSeqs: number;
  firedTime: number;
  firedCreate: number;
}

export class DamageEffectSystem {
  readonly defs: Map<string, DamageEffectDef>;
  private readonly particles: ParticleSystem;
  private readonly xmeshTemplets: ReadonlyMap<string, XMeshTemplet>;
  private readonly camera: CameraSink | null;
  private readonly instances: LiveEffect[] = [];
  private readonly byHandle = new Map<number, LiveEffect>();
  private nextHandle = 1;
  private spawnedSeqs = 0;
  private firedTime = 0;
  private firedCreate = 0;
  /** 補接（留待 B）：meshName → set 時長表；main 與 XMeshSystem 共用
   *  同一 provider（xMeshAssets.setDurations），frameMove 前餵實例 */
  private durationProvider?: (meshName: string) => Map<string, number> | undefined;

  constructor(opts: {
    parse?: DamageEffectParseResult;
    defs?: Map<string, DamageEffectDef>;
    particles: ParticleSystem;
    xmeshTemplets?: ReadonlyMap<string, XMeshTemplet>;
    camera?: CameraSink | null;
    durationProvider?: (meshName: string) => Map<string, number> | undefined;
  }) {
    this.defs = opts.defs ?? opts.parse?.defs ?? new Map();
    this.particles = opts.particles;
    this.xmeshTemplets = opts.xmeshTemplets ?? new Map();
    this.camera = opts.camera ?? null;
    this.durationProvider = opts.durationProvider;
  }

  /** 同 XMeshSystem.setDurationProvider（effectSetSink:53） */
  setDurationProvider(
    fn: (meshName: string) => Map<string, number> | undefined,
  ): void {
    this.durationProvider = fn;
  }

  /** CreateInstance :845：def 缺 → null（BeginTable 失敗 :895-901） */
  create(req: DamageSpawnReq): number | null {
    const def = this.defs.get(req.name);
    if (!def) return null;
    const handle = this.nextHandle++;
    // main mesh（無模板 → null → 首幀死，:1807 同義）
    let mesh: XMeshInstance | null = null;
    const mt = this.xmeshTemplets.get(def.mainEffectName);
    if (mt) {
      mesh = new XMeshInstance(mt, { pos: [...req.pos] as [number, number, number] });
      mesh.rotate = [...req.rotation] as typeof mesh.rotate;
    }
    const inst: LiveEffect = {
      def, handle,
      pos: [...req.pos], rotation: [...req.rotation], scale: [...req.scale],
      depth: req.depth ?? 0,
      mesh, firstFrame: true, seqs: [],
      time: def.time.map((d) => ({ def: d, fired: false })),
      create: def.create.map((d) => ({ def: d, fired: false })),
      camera: def.camera.map((d) => ({ def: d, fired: false })),
      killed: false,
    };
    this.instances.push(inst);
    this.byHandle.set(handle, inst);
    return handle;
  }

  isLive(handle: number): boolean {
    const inst = this.byHandle.get(handle);
    return inst !== undefined && !inst.killed;
  }

  /** 補接（留待 B）：main mesh 渲染迭代（killed/無 mesh 跳過）。
   *  scale = effect scale × mesh.size（:4399 SetMainEffectScale 直設 mesh
   *  scale 的乘法近似；mesh.size 由 SIZE 事件推進） */
  *visibleMeshes(): Iterable<{ inst: XMeshInstance; scale: [number, number, number] }> {
    for (const e of this.instances) {
      if (e.killed || !e.mesh) continue;
      yield {
        inst: e.mesh,
        scale: [
          e.scale[0] * e.mesh.size[0],
          e.scale[1] * e.mesh.size[1],
          e.scale[2] * e.mesh.size[2],
        ],
      };
    }
  }

  /** effectSet UpdateEffect：trace 類 setPosition（定錨搬移） */
  setPosition(handle: number, pos: [number, number, number]): void {
    const inst = this.byHandle.get(handle);
    if (!inst) return;
    inst.pos = [...pos];
    if (inst.mesh) inst.mesh.pos = [...pos];
  }

  /** SetScale（:335 等位）：套到已建/後續粒子序列 scaleFactor；
   *  mesh 渲染 scale 經 visibleMeshes 的 e.scale 即時生效（補接） */
  setScale(handle: number, scale: [number, number, number]): void {
    const inst = this.byHandle.get(handle);
    if (!inst) return;
    inst.scale = [...scale];
    for (const s of inst.seqs) {
      const seq = this.particles.get(s.handle);
      if (seq) seq.scaleFactor = [...scale];
    }
  }

  stats(): DamageEffectStats {
    let live = 0;
    for (const i of this.instances) if (!i.killed) live++;
    return {
      live, spawnedSeqs: this.spawnedSeqs,
      firedTime: this.firedTime, firedCreate: this.firedCreate,
    };
  }

  private spawnParticle(
    inst: LiveEffect, p: DamageParticleDef, at: [number, number, number],
  ): SequenceHandle | null {
    if (p.particleName === '') return null;
    const h = this.particles.createSequence(p.particleName, at, {
      ...(p.triggerCount >= 0 ? { triggerCount: p.triggerCount } : {}),
      ...(p.triggerTime >= 0 ? { triggerTime: p.triggerTime } : {}),
    });
    if (!h) return null;
    const seq = this.particles.get(h);
    if (seq) {
      if (p.scale) seq.scaleFactor = [...p.scale];
      if (p.rotate) seq.axisAngle = [...p.rotate];
      seq.scaleFactor = [
        seq.scaleFactor[0] * inst.scale[0],
        seq.scaleFactor[1] * inst.scale[1],
        seq.scaleFactor[2] * inst.scale[2],
      ];
    }
    this.spawnedSeqs++;
    inst.seqs.push({ handle: h, offset: [...p.offset], trace: p.trace });
    return h;
  }

  private offsetPos(
    inst: LiveEffect, off: [number, number, number],
  ): [number, number, number] {
    return [inst.pos[0] + off[0], inst.pos[1] + off[1], inst.pos[2] + off[2]];
  }

  private fireCreate(inst: LiveEffect, def: DamageCreateDef): void {
    if (inst.depth >= 3) return; // 遞迴上限（防環）
    if (def.damageEffectName === '') return;
    this.create({
      name: def.damageEffectName,
      pos: this.offsetPos(inst, def.offset),
      rotation: [...inst.rotation],
      scale: [...inst.scale],
      depth: inst.depth + 1,
    });
    this.firedCreate++;
  }

  private fireCamera(def: DamageCameraDef): void {
    const cam = this.camera;
    if (!cam) return;
    // 資料分布：UP_DOWN×375 / UP_DOWN_NO_RESET×29 / RANDOM×1（census）
    if (def.crashType === 'DECT_UP_DOWN') cam.upDown(def.gap, def.time, 0.05); // ShakeUpDown 預設 timeGap
    else if (def.crashType === 'DECT_UP_DOWN_NO_RESET') cam.upDownNoReset(def.gap, def.time);
    else if (def.crashType === 'DECT_RANDOM') {
      cam.random(3, 80, 160, 6, 14, 2, 80, 160, 4, 10, false); // 參數近似（無 GAP/TIME 表）
    } else if (def.crashType === 'DECT_UP') cam.upCrash(100, -1500); // h:190 預設
    else if (def.crashType === 'DECT_DOWN') cam.downCrash(-100, 1500);
    else if (def.crashType === 'DECT_LEFT') cam.leftCrash(100, -1500);
    else if (def.crashType === 'DECT_RIGHT') cam.rightCrash(-100, 1500);
    else if (def.crashType === 'DECT_LEFT_RIGHT') cam.leftRight(def.gap, def.time, 0.05);
    else if (def.crashType === 'DECT_LEFT_RIGHT_NO_RESET') cam.leftRightNoReset(def.gap, def.time);
  }

  /**
   * CEffect::OnFrameMove :1781 迴圈（mesh 生死 → first-frame spawns →
   * TIME/CAMERA/CREATE 到時觸發 → 死亡 DIE 效果）。
   */
  frameMove(dt: number): void {
    for (const inst of [...this.instances]) {
      if (inst.killed) continue;
      // ① mesh 生死（:1807-1815）
      if (inst.mesh) {
        // 補接（留待 B）：update 前餵 set 時長表（同 effectSetSink.frameMove）
        if (this.durationProvider !== undefined) {
          const d = this.durationProvider(inst.mesh.templetData.meshName);
          if (d !== undefined) inst.mesh.animSetDurations = d;
        }
        const r = inst.mesh.update(dt);
        inst.pos = [...inst.mesh.pos]; // :1817-1819 effect 跟 mesh
        if (r.state === 'IS_DIE' as XMeshInstanceState) {
          this.kill(inst);
          continue;
        }
      } else {
        // 無 main mesh → 首幀死（:1807 同義 —— spawn 前即亡）
        this.kill(inst);
        continue;
      }
      // ② m_bFirstFrame 一次性 spawns（:2355-2363）
      if (inst.firstFrame) {
        inst.firstFrame = false;
        for (const p of inst.def.start) {
          this.spawnParticle(inst, p, this.offsetPos(inst, p.offset));
        }
        for (const p of inst.def.passive) {
          this.spawnParticle(inst, p, this.offsetPos(inst, p.offset));
        }
      }
      const gt = inst.mesh ? inst.mesh.globalTime : 0;
      // ③ TIME_PARTICLE（:1856-1880 globalTime 過 EVENT_TIME）
      for (const t of inst.time) {
        if (t.fired) continue;
        if (gt >= t.def.eventTime) {
          t.fired = true;
          this.spawnParticle(inst, t.def, this.offsetPos(inst, t.def.offset));
          this.firedTime++;
        }
      }
      // ④ CAMERA（SetCameraData 清單 → 到時派發）
      for (const c of inst.camera) {
        if (c.fired) continue;
        if (gt >= c.def.eventTime) {
          c.fired = true;
          this.fireCamera(c.def);
        }
      }
      // ⑤ CREATE_DAMAGE_EFFECT（到時遞迴）
      for (const c of inst.create) {
        if (c.fired) continue;
        if (gt >= c.def.eventTime) {
          c.fired = true;
          this.fireCreate(inst, c.def);
        }
      }
      // ⑥ PASSIVE/TIME(trace) 骨跟隨（SetParticleData :1871/:1846；定錨近似）
      for (const s of inst.seqs) {
        if (!s.trace) continue;
        const seq = this.particles.get(s.handle);
        if (!seq) continue;
        seq.pos = this.offsetPos(inst, s.offset);
      }
    }
    // 回收
    for (let i = this.instances.length - 1; i >= 0; i--) {
      if (this.instances[i].killed) {
        this.byHandle.delete(this.instances[i].handle);
        this.instances.splice(i, 1);
      }
    }
  }

  /** SetDieDamageEffect :4876（die 效果 + 清理；FORCE_DIE 粒子停播留後） */
  private kill(inst: LiveEffect): void {
    if (inst.killed) return;
    inst.killed = true;
    for (const d of inst.def.die) this.fireCreate(inst, d);
  }
}
