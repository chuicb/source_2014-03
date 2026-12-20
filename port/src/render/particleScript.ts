// ===========================================================================
// particleScript — 真粒子腳本檔（Game_*Particle.txt）tokenizer 與 block 解析
// （roadmap 偏離①「tokenizer（§2 詞法）」收束；⑩ 起 16 事件全數解析落值；
//  D 類：PT_MESH 粒子渲染接線 main.ts、SPHERICAL_EMIT token 解析）
//
// 對應原始碼：
//   KTDXLIB/KTDGParticleSystem.h:81   enum TokenType（RealNumber…SeqStringProp）
//   KTDXLIB/KTDGParticleSystem.h:105  class CParticleEmitterToken（屬性 Is* 名表 h:124-190）
//   KTDXLIB/KTDGParticleSystem.h:1803 class CParticleEmitterTokenizer
//   KTDXLIB/KTDGParticleSystem.cpp:400  OpenScriptFile（讀檔 → Tokenize:442
//                                       → ProcessParticleSystemBlock:463）
//   KTDXLIB/KTDGParticleSystem.cpp:5704 Tokenize 狀態機（InWhiteSpace/InText/
//                                       InQuote/InComment；`//` 與 `--` 註解）
//   KTDXLIB/KTDGParticleSystem.cpp:5840 DetermineTokenType（數字/標點首字符 →
//                                       MakeUpperCase → 關鍵字與屬性分類表）
//   KTDXLIB/KTDGParticleSystem.cpp:6036 ProcessNumber（RealNumber→min=max；
//                                       random(a,b)→[a,b]）
//   KTDXLIB/KTDGParticleSystem.cpp:6076 ProcessVector（KeywordXYZ + 每分量
//                                       ProcessNumber，分量可 random）
//   KTDXLIB/KTDGParticleSystem.cpp:6129 ProcessColor（RGBA(...)）
//   KTDXLIB/KTDGParticleSystem.cpp:6326 ProcessString（Quote → 內文）
//   KTDXLIB/KTDGParticleSystem.cpp:1256 ProcessParticleSystemBlock（只收
//                                       KeywordEventSequence，餘 throw）
//   KTDXLIB/KTDGParticleSystem.cpp:1303 ProcessEventSequenceBlock（事件行前允許
//                                       序列屬性；事後屬性再現 → throw，docs §10.2）
//   KTDXLIB/KTDGParticleSystem.cpp:1592-1690 事件行派發（StartedProcessingEvents、
//                                       EventFactory:1670）
//   KTDXLIB/KTDGParticleSystem.cpp:6338 ProcessTime（[fade so] From A To B |
//                                       At T | Initial | Final；InitialTime=0、
//                                       FinalTime=lifetime.m_Max，呼叫點 :1607）
//   docs/rendering/03-particle.md §2（文法）+ §10.2（Block 解析）+ §10.1（事件語義）
//
// 真檔：data036.kom → GameMajorParticle.txt（public/data/particle/；
//       data036 另含 GameMajorParticle2..23 / GameMinor / UI*Particle 共24 檔）。
//
// 落值範圍（demo 渲染子集，particle.ts 契約）：
//   • 序列屬性 → SequenceTemplet 欄位；useLand/trace/blackHolePos/landPos/
//     emitRadiusMin/meshName/particleType/sourceBlend/destBlend 已落值；
//     D 類補 SPHERICAL_EMITRADIUS/AZIMUTH/POLAR/ROTATION（cpp:1372-1374/
//     :1420，AZ/POLAR/ROTATION deg×π/180）；Billboard 補 billBoardType
//     （BT_*，cpp:1510/預設 :2697 → render/billboard.ts）；無欄位者（Z* /
//     DrawCount / Screw* / LightPos / AddRotateRel 等）純驗證後丟棄。
//   • 事件 → EventType **16 類全**（⑩：SCALE/DIRSPEED/BLACKHOLETIME/
//     RESETCRASH/CRASH/TEX0UV/1/2UV/STRETCH 入映射）；TEXTURE → ET_TEXTURE
//     name→atlas id 已接（⑫-B opts.textureIds；無 atlas/未知名 → 跳過計數
//     —— atlas 僅 4 cells demo 子集，見 port/README 留待清單 B）。
//   • ROTATE：D 類 XYZ 三分量全存（LOCAL_ROTATE_EFFECT → rotateLocal，
//     docs §10.1；particle.rotate 為 rotate+rotateLocal 合一欄）。
//   • 隨機值：序列屬性 random(a,b) 原生存 MinMax（Emitrate/Lifetime）；事件值
//     random —— 非 fade 且可抽樣型（SIZE/VELOCITY/POSITION/ROTATE 向量、
//     EVENTTIMER 標量）→ MinMax 族 + randomFinal，applyFinal 每次觸發抽樣
//     （docs §10.1：!IsFade → Set(GetRandomNumInRange())）；fade 需定值 tuple 走
//     applyInterp（demo 無 C++ 窗首 SetFinal 快取）→ 分量 (a+b)/2 中點；
//     COLOR 隨機版 applyFinal 為骨架近似 → 恆中點。
// ===========================================================================

import {
  MinMax,
  MinMaxVec3,
  makeTemplet,
  type EventType,
  type ParticleEvent,
  type SequenceTemplet,
} from './particle.js';

// ---------------------------------------------------------------------------
// 詞法：TokenType 對應 h:81（enum 順序與命名直譯；KeywordTexture 在 C++ 分類表
// 未被指派 —— "TEXTURE" 走 ParticleStringProp，此列保留枚舉對位）
// ---------------------------------------------------------------------------

export type ParticleTokenType =
  | 'RealNumber' | 'Equals' | 'Comma' | 'OpenParen' | 'CloseParen'
  | 'OpenBrace' | 'CloseBrace' | 'Quote'
  | 'KeywordParticleSystem' | 'KeywordEventSequence'
  | 'KeywordRandom' | 'KeywordXYZ' | 'KeywordXY' | 'KeywordColor' | 'KeywordTexture'
  | 'AlphaBlendMode' | 'CullMode'
  | 'SeqAlphaBlendModeProp' | 'SeqParticleTypeProp' | 'SeqMeshRenderTypeProp'
  | 'SeqBillboardTypeProp' | 'SeqCullModeProp'
  | 'KeywordFade' | 'KeywordSo' | 'KeywordAt' | 'KeywordFrom' | 'KeywordTo'
  | 'KeywordInitial' | 'KeywordFinal'
  | 'ParticleNumericProp' | 'ParticleVectorProp' | 'ParticleVector2Prop'
  | 'ParticleColorProp' | 'ParticleStringProp'
  | 'SeqNumericProp' | 'SeqVectorProp' | 'SeqBoolProp' | 'SeqStringProp'
  | 'UnknownToken';

export interface ParticleToken {
  readonly type: ParticleTokenType;
  /** 引號 token 保留原文含 `"`；其餘 token 經 MakeUpperCase（cpp:5840 後段） */
  readonly value: string;
}

/** 判定 token 型別（DetermineTokenType 直譯，cpp:5840；比對全大寫） */
function determineTokenType(raw: string): ParticleToken {
  const first = raw[0];
  if (first !== undefined && (first >= '0' && first <= '9' || first === '-')) {
    return { type: 'RealNumber', value: raw };
  }
  switch (first) {
    case '=': return { type: 'Equals', value: raw };
    case ',': return { type: 'Comma', value: raw };
    case '(': return { type: 'OpenParen', value: raw };
    case ')': return { type: 'CloseParen', value: raw };
    case '{': return { type: 'OpenBrace', value: raw };
    case '}': return { type: 'CloseBrace', value: raw };
    case '"': return { type: 'Quote', value: raw };
    default: break;
  }
  const v = raw.toUpperCase();
  if (v === 'PARTICLESYSTEM') return { type: 'KeywordParticleSystem', value: v };
  if (v === 'EVENTSEQUENCE') return { type: 'KeywordEventSequence', value: v };
  if (v === 'RANDOM') return { type: 'KeywordRandom', value: v };
  if (v === 'XYZ') return { type: 'KeywordXYZ', value: v };
  if (v === 'RGBA') return { type: 'KeywordColor', value: v };
  if (v === 'FADE') return { type: 'KeywordFade', value: v };
  if (v === 'INITIAL') return { type: 'KeywordInitial', value: v };
  if (v === 'FINAL') return { type: 'KeywordFinal', value: v };
  if (v === 'FROM') return { type: 'KeywordFrom', value: v };
  if (v === 'XY') return { type: 'KeywordXY', value: v };
  if (v === 'SO') return { type: 'KeywordSo', value: v };
  if (v === 'AT') return { type: 'KeywordAt', value: v };
  if (v === 'TO') return { type: 'KeywordTo', value: v };
  if (v.startsWith('D3DBLEND_')) return { type: 'AlphaBlendMode', value: v };
  if (v === 'SOURCEBLENDMODE' || v === 'DESTBLENDMODE') {
    return { type: 'SeqAlphaBlendModeProp', value: v };
  }
  if (v.startsWith('D3DCULL_')) return { type: 'CullMode', value: v };
  if (v === 'CULLMODE') return { type: 'SeqCullModeProp', value: v };
  if (v === 'PARTICLETYPE') return { type: 'SeqParticleTypeProp', value: v };
  if (v === 'MESHRENDERTYPE') return { type: 'SeqMeshRenderTypeProp', value: v };
  if (v === 'BILLBOARDTYPE') return { type: 'SeqBillboardTypeProp', value: v };
  if (v === 'USELAND' || v === 'TRACE' || v === 'ZWRITEENABLE' || v === 'ZENABLE'
    || v === 'RESOLUTIONCONVERT' || v === 'APPLYUNITSCALE' || v === 'ALPHATEST'
    || v === 'FORCELAYER') {
    return { type: 'SeqBoolProp', value: v };
  }
  if (v === 'MESH' || v === 'SKINMESH' || v === 'CHANGETEXXET' || v === 'MULTITEXXET'
    || v === 'ANIXET' || v === 'TRACEPARTICLELIST' || v === 'FINALPARTICLELIST'
    || v === 'ANINAME') {
    return { type: 'SeqStringProp', value: v };
  }
  if (v === 'LIFETIME' || v === 'EMITRATE' || v === 'NUMPARTICLES'
    || v === 'TRIGGERCOUNT' || v === 'TRIGGERTIME' || v === 'DRAWCOUNT'
    || v === 'LANDPOS' || v === 'LAYER' || v === 'SCREWVALUE'
    || v === 'SCREWROTATESPEED'
    // D 類 SPHERICAL_EMIT 標量（cpp:1372-1374；RADIUS 不轉、AZ/POLAR deg→rad）
    || v === 'SPHERICAL_EMITRADIUS' || v === 'SPHERICAL_EMITAZIMUTH'
    || v === 'SPHERICAL_EMITPOLAR') {
    return { type: 'SeqNumericProp', value: v };
  }
  if (v === 'GRAVITY' || v === 'EMITRADIUS' || v === 'EMITRADIUSMIN'
    || v === 'BLACKHOLEPOS' || v === 'LIGHTPOS' || v === 'ADDROTATEREL'
    || v === 'SPHERICAL_EMITROTATION') { // D 類（cpp:1420 deg→rad）
    return { type: 'SeqVectorProp', value: v };
  }
  if (v === 'DIRSPEED' || v === 'BLACKHOLETIME' || v === 'EVENTTIMER'
    || v === 'RESETCRASH' || v === 'SCALE' || v === 'STRETCH') {
    return { type: 'ParticleNumericProp', value: v };
  }
  if (v === 'TEX0UV' || v === 'TEX1UV' || v === 'TEX2UV') {
    return { type: 'ParticleVector2Prop', value: v };
  }
  if (v === 'VELOCITY' || v === 'POSITION' || v === 'ROTATE' || v === 'SIZE'
    || v === 'CRASH') {
    return { type: 'ParticleVectorProp', value: v };
  }
  if (v === 'COLOR') return { type: 'ParticleColorProp', value: v };
  if (v === 'TEXTURE') return { type: 'ParticleStringProp', value: v };
  return { type: 'UnknownToken', value: v };
}

/**
 * Tokenize 狀態機（cpp:5704 直譯）：空白起詞、空白與 `( ) , " { } /` 終詞、
 * 引號整段收值（含兩端 `"`）、`//` 與 `--` 註解至行尾。
 * 行為對齊原檔含怪癖（如詞尾緊貼引號會黏詞），真檔不受影響。
 */
export function tokenizeParticleScript(text: string): ParticleToken[] {
  const tokens: ParticleToken[] = [];
  let cs: 'ws' | 'text' | 'quote' | 'comment' = 'ws';
  let buf = '';
  // AddToken：非空才入列（cpp:5830；不在此清 buf —— 由狀態轉移點控制，同原檔）
  const add = (): void => {
    if (buf.length > 0) tokens.push(determineTokenType(buf));
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (cs === 'ws') {
      if (!/\s/.test(ch)) {
        buf = ch;
        if (ch === '/' && text[i + 1] === '/') cs = 'comment';
        else if (ch === '-' && text[i + 1] === '-') cs = 'comment';
        else cs = ch === '"' ? 'quote' : 'text';
      }
    } else if (cs === 'text') {
      if (/\s/.test(ch)) {
        add();
        cs = 'ws';
      } else if (ch === '(' || ch === ')' || ch === ',' || ch === '"'
        || ch === '{' || ch === '}' || ch === '/') {
        if (ch === '/' && text[i + 1] === '/') {
          cs = 'comment';
        } else {
          add();
          if (ch === '"') {
            cs = 'quote';
          } else {
            tokens.push(determineTokenType(ch));
            buf = '';
          }
        }
      } else {
        buf += ch;
      }
    } else if (cs === 'quote') {
      buf += ch;
      if (ch === '"') {
        add();
        cs = 'ws';
      }
    } else {
      if (ch === '\n') {
        buf = '';
        cs = 'ws';
      }
    }
  }
  add();
  return tokens;
}

// ---------------------------------------------------------------------------
// Block 解析（ProcessParticleSystemBlock :1256 / ProcessEventSequenceBlock :1303）
// ---------------------------------------------------------------------------

export interface ParticleScriptParseResult {
  /** particlesystem "…" 的系統名（真檔 GameMajorParticle.txt → "GameMajor"） */
  name: string;
  version: number;
  sequences: SequenceTemplet[];
  /** TEXTURE 事件跳過行數（**未提供** textureIds 時；⑫=B 提供後走解析） */
  skippedTextureEvents: number;
  /** TEXTURE 名不在 atlas.json → 落白格（id 0）的次數 */
  unknownTextureNames: number;
}

/** EventFactory（cpp:1670）**16 類全**（⑩：特種 9 類入映射，其餘僅 TEXTURE 跳過） */
const EVENT_TYPE_MAP: Record<string, EventType> = {
  SIZE: 'ET_SIZE',
  COLOR: 'ET_COLOR',
  VELOCITY: 'ET_VELOCITY',
  POSITION: 'ET_POSITION',
  ROTATE: 'ET_ROTATE',
  EVENTTIMER: 'ET_EVENTTIMER',
  SCALE: 'ET_SCALE',
  DIRSPEED: 'ET_DIR_SPEED',
  BLACKHOLETIME: 'ET_BLACKHOLE',
  RESETCRASH: 'ET_RESET_CRASH',
  CRASH: 'ET_CRASH',
  TEX0UV: 'ET_TEX0UV',
  TEX1UV: 'ET_TEX1UV',
  TEX2UV: 'ET_TEX2UV',
  STRETCH: 'ET_STRETCH',
};
const EVENT_SKIP_TEXTURE = new Set(['TEXTURE']);

interface NumRange {
  min: number;
  max: number;
}

function unquote(raw: string): string {
  // Quote token 值含兩端 `"`（InQuote 併入），RemoveQuotes 對位
  return raw.startsWith('"') && raw.endsWith('"') && raw.length >= 2
    ? raw.slice(1, -1)
    : raw;
}

/**
 * 解析整個粒子腳本檔。
 * 文法：particlesystem "name" ver { eventsequence "name" { 序列屬性* 事件行* }* }
 * 事件行：[fade so] from a to b | at t | initial | final，接 prop = value。
 * 錯誤即 throw（原檔為 throw 字串，此處 Error）。
 */
export interface ParticleScriptOpts {
  /** ⑫=B：atlas.json 名（小寫）→ textureID（≥256 band）。缺 → TEXTURE 事件照舊跳過 */
  textureIds?: ReadonlyMap<string, number>;
}

export function parseParticleScript(
  text: string,
  opts?: ParticleScriptOpts,
): ParticleScriptParseResult {
  const tokens = tokenizeParticleScript(text);
  let i = 0;

  const peek = (): ParticleToken | undefined => tokens[i];
  const next = (): ParticleToken => {
    const t = tokens[i];
    if (t === undefined) throw new Error('particleScript: unexpected end of file');
    i++;
    return t;
  };
  const expect = (type: ParticleTokenType, what: string): ParticleToken => {
    const t = next();
    if (t.type !== type) {
      throw new Error(`particleScript: expected ${what}, got ${t.type}(${t.value})`);
    }
    return t;
  };
  const expectEquals = (): void => {
    expect('Equals', "'='");
  };

  /** ProcessNumber（cpp:6036）：RealNumber → [v,v]；random(a,b) → [a,b] */
  const readNumber = (): NumRange => {
    const t = next();
    if (t.type === 'RealNumber') {
      const v = parseFloat(t.value);
      return { min: v, max: v };
    }
    if (t.type === 'KeywordRandom') {
      expect('OpenParen', "'(' after random");
      const a = expect('RealNumber', 'random first number');
      expect('Comma', "',' inside random(...)");
      const b = expect('RealNumber', 'random second number');
      expect('CloseParen', "')' closing random");
      return { min: parseFloat(a.value), max: parseFloat(b.value) };
    }
    throw new Error(`particleScript: expected number, got ${t.type}(${t.value})`);
  };

  /** ProcessVector（cpp:6076）：XYZ(n, n, n)，分量可 random */
  const readVec3 = (): [NumRange, NumRange, NumRange] => {
    expect('KeywordXYZ', 'XYZ(...)');
    expect('OpenParen', "'(' after XYZ");
    const x = readNumber();
    expect('Comma', 'vector component separator');
    const y = readNumber();
    expect('Comma', 'vector component separator');
    const z = readNumber();
    expect('CloseParen', "')' closing XYZ");
    return [x, y, z];
  };

  /** XY 分量（Tex*UV，ParticleVector2Prop 對位） */
  const readVec2 = (): [NumRange, NumRange] => {
    expect('KeywordXY', 'XY(...)');
    expect('OpenParen', "'(' after XY");
    const x = readNumber();
    expect('Comma', 'vector component separator');
    const y = readNumber();
    expect('CloseParen', "')' closing XY");
    return [x, y];
  };

  /** ProcessColor（cpp:6129）：RGBA(r, g, b, a) */
  const readColor = (): [NumRange, NumRange, NumRange, NumRange] => {
    expect('KeywordColor', 'RGBA(...)');
    expect('OpenParen', "'(' after RGBA");
    const r = readNumber();
    expect('Comma', 'color component separator');
    const g = readNumber();
    expect('Comma', 'color component separator');
    const b = readNumber();
    expect('Comma', 'color component separator');
    const a = readNumber();
    expect('CloseParen', "')' closing RGBA");
    return [r, g, b, a];
  };

  /** ProcessString（cpp:6326）：Quote → 內文 */
  const readString = (): string => unquote(expect('Quote', 'quoted string').value);

  const isEventHead = (t: ParticleToken | undefined): boolean =>
    t !== undefined && (
      t.type === 'KeywordFade' || t.type === 'KeywordAt'
      || t.type === 'KeywordFrom' || t.type === 'KeywordTo'
      || t.type === 'KeywordInitial' || t.type === 'KeywordFinal'
    );

  const isSeqProp = (t: ParticleToken | undefined): boolean =>
    t !== undefined && (
      t.type === 'SeqNumericProp' || t.type === 'SeqVectorProp'
      || t.type === 'SeqBoolProp' || t.type === 'SeqStringProp'
      || t.type === 'SeqAlphaBlendModeProp' || t.type === 'SeqCullModeProp'
      || t.type === 'SeqParticleTypeProp' || t.type === 'SeqMeshRenderTypeProp'
      || t.type === 'SeqBillboardTypeProp'
    );

  const isParticleProp = (t: ParticleToken | undefined): boolean =>
    t !== undefined && (
      t.type === 'ParticleNumericProp' || t.type === 'ParticleVectorProp'
      || t.type === 'ParticleVector2Prop' || t.type === 'ParticleColorProp'
      || t.type === 'ParticleStringProp'
    );

  /** 依 prop 型別讀事件值（對位各 CParticleEvent::ProcessTokenStream） */
  const readEventValue = (
    prop: ParticleToken,
  ): NumRange | [NumRange, NumRange, NumRange]
    | [NumRange, NumRange]
    | [NumRange, NumRange, NumRange, NumRange]
    | string => {
    expectEquals();
    switch (prop.type) {
      case 'ParticleNumericProp': return readNumber();
      case 'ParticleVectorProp': return readVec3();
      case 'ParticleVector2Prop': return readVec2();
      case 'ParticleColorProp': return readColor();
      case 'ParticleStringProp': return readString();
      default:
        throw new Error(`particleScript: not a particle property: ${prop.value}`);
    }
  };

  /** 標量事件值 → ParticleEvent.final（見檔頭隨機值規則） */
  const SCALAR_SAMPLE: ReadonlySet<EventType> = new Set([
    'ET_ROTATE', 'ET_EVENTTIMER', 'ET_SCALE', 'ET_DIR_SPEED',
    'ET_BLACKHOLE', 'ET_RESET_CRASH', 'ET_STRETCH',
  ]);
  const scalarFinal = (
    n: NumRange,
    mapped: EventType,
    isFade: boolean,
  ): { final: number; randomFinal: boolean } => {
    if (n.min === n.max) return { final: n.min, randomFinal: false };
    if (!isFade && SCALAR_SAMPLE.has(mapped)) {
      // 非 fade：docs §10.1 !IsFade → Set(GetRandomNumInRange()) 每次觸發抽樣
      return { final: new MinMax(n.min, n.max) as unknown as number, randomFinal: true };
    }
    return { final: (n.min + n.max) / 2, randomFinal: false };
  };

  /** 向量事件值 → ParticleEvent.final */
  const vecFinal = (
    v: [NumRange, NumRange, NumRange],
    mapped: EventType,
    isFade: boolean,
  ): { final: [number, number, number]; randomFinal: boolean } => {
    const fixed = v.every((c) => c.min === c.max);
    if (fixed) {
      return { final: [v[0].min, v[1].min, v[2].min], randomFinal: false };
    }
    if (!isFade && (mapped === 'ET_SIZE' || mapped === 'ET_VELOCITY'
      || mapped === 'ET_POSITION' || mapped === 'ET_CRASH')) {
      return {
        final: new MinMaxVec3(
          new MinMax(v[0].min, v[0].max),
          new MinMax(v[1].min, v[1].max),
          new MinMax(v[2].min, v[2].max),
        ) as unknown as [number, number, number],
        randomFinal: true,
      };
    }
    // fade 走 applyInterp（需定值 tuple；demo 無窗首 SetFinal 快取）→ 中點
    return {
      final: [
        (v[0].min + v[0].max) / 2,
        (v[1].min + v[1].max) / 2,
        (v[2].min + v[2].max) / 2,
      ],
      randomFinal: false,
    };
  };

  const result: ParticleScriptParseResult = {
    name: '',
    version: 0,
    sequences: [],
    skippedTextureEvents: 0,
    unknownTextureNames: 0,
  };

  // particlesystem "name" ver { … }
  expect('KeywordParticleSystem', 'particlesystem');
  result.name = readString();
  const ver = expect('RealNumber', 'system version');
  result.version = parseFloat(ver.value);
  expect('OpenBrace', "'{' opening particlesystem block");

  while (peek()?.type !== 'CloseBrace') {
    // ProcessParticleSystemBlock：只收 KeywordEventSequence，餘 throw（:1256）
    expect('KeywordEventSequence', 'eventsequence');
    const seqName = readString();
    expect('OpenBrace', "'{' opening eventsequence block");

    const templet = makeTemplet({ name: seqName, events: [] });
    let startedEvents = false; // ProcessEventSequenceBlock（:1303）

    while (peek()?.type !== 'CloseBrace') {
      const t = peek();
      if (t === undefined) throw new Error('particleScript: unexpected end of file');

      if (isEventHead(t)) {
        startedEvents = true;
        // ProcessTime（cpp:6338；頭詞留給各 case 消費 —— 僅 fade so 前置）
        // InitialTime=0、FinalTime=lifetime.m_Max（呼叫點 :1607）
        let isFade = false;
        if (t.type === 'KeywordFade') {
          next();
          expect('KeywordSo', "'so' after fade");
          isFade = true;
        }

        let time: NumRange;
        const head = peek();
        if (head === undefined) throw new Error('particleScript: missing event time');
        if (head.type === 'KeywordFrom') {
          next();
          const a = readNumber();
          expect('KeywordTo', "'to' after from");
          const b = readNumber();
          time = { min: a.min, max: b.max };
        } else if (head.type === 'KeywordAt') {
          next();
          time = readNumber();
        } else if (head.type === 'KeywordInitial') {
          next();
          if (isFade) throw new Error('particleScript: cannot fade initial');
          time = { min: 0, max: 0 };
        } else if (head.type === 'KeywordFinal') {
          next();
          time = { min: 0, max: templet.lifetime.max };
        } else if (head.type === 'KeywordTo') {
          // ProcessTime default：To 獨出於行首即 throw
          throw new Error('particleScript: expected time specifier');
        } else {
          throw new Error(
            `particleScript: expected time specifier, got ${head.type}(${head.value})`,
          );
        }

        // 事件屬性（:1609 型別閘 + EventFactory :1670）
        const prop = next();
        if (!isParticleProp(prop)) {
          throw new Error(
            `particleScript: expecting particle property after time specifier, `
            + `got ${prop.type}(${prop.value})`,
          );
        }
        const propValue = readEventValue(prop);

        // ⑫=B：TEXTURE → ET_TEXTURE（name→atlas id；Initial Texture / at t Texture 同路）
        if (prop.value === 'TEXTURE') {
          if (!opts?.textureIds) {
            result.skippedTextureEvents++; // 無 atlas 圖 → 舊跳過語意
            continue;
          }
          if (typeof propValue !== 'string') {
            throw new Error('particleScript: Texture expects quoted name');
          }
          const id = opts.textureIds.get(propValue.toLowerCase()) ?? 0;
          if (id === 0) result.unknownTextureNames++;
          templet.events.push({
            type: 'ET_TEXTURE',
            time: { min: time.min, max: time.max },
            fade: isFade,
            final: id,
            direct: !isFade,
          });
          continue;
        }
        const mapped = EVENT_TYPE_MAP[prop.value];
        if (mapped === undefined) {
          if (EVENT_SKIP_TEXTURE.has(prop.value)) {
            result.skippedTextureEvents++; // 無 opts 時已於上方處理；此處防 EVENT_TYPE_MAP 變更
          } else {
            // EventFactory 未識別 → 原檔 throw；真檔不至此
            throw new Error(`particleScript: unknown event type ${prop.value}`);
          }
          continue;
        }

        const ev: ParticleEvent = {
          type: mapped,
          time: { min: time.min, max: time.max },
          fade: isFade,
          final: 0,
          direct: !isFade,
        };

        if ((mapped === 'ET_EVENTTIMER' || mapped === 'ET_SCALE'
          || mapped === 'ET_DIR_SPEED' || mapped === 'ET_BLACKHOLE'
          || mapped === 'ET_RESET_CRASH' || mapped === 'ET_STRETCH')
          && typeof propValue !== 'string' && !Array.isArray(propValue)) {
          const s = scalarFinal(propValue, mapped, isFade);
          ev.final = s.final;
          if (s.randomFinal) ev.randomFinal = true;
        } else if (mapped === 'ET_TEX0UV' || mapped === 'ET_TEX1UV'
          || mapped === 'ET_TEX2UV') {
          // XY(u,v) → [u,v]：fade 需定值 → 分量中點（真檔無實例 → 中點近似）
          if (!Array.isArray(propValue) || typeof propValue === 'string'
            || propValue.length !== 2) {
            throw new Error(`particleScript: ${prop.value} expects XY(...)`);
          }
          ev.final = [
            (propValue[0].min + propValue[0].max) / 2,
            (propValue[1].min + propValue[1].max) / 2,
          ];
        } else if (mapped === 'ET_ROTATE') {
          // D 類：rotateLocal XYZ 三分量全存（docs §10.1；LOCAL_ROTATE_EFFECT）
          if (!Array.isArray(propValue) || typeof propValue === 'string'
            || propValue.length !== 3) {
            throw new Error('particleScript: Rotate expects XYZ(...)');
          }
          const fixed = propValue.every((c) => c.min === c.max);
          if (fixed) {
            ev.final = [propValue[0].min, propValue[1].min, propValue[2].min];
          } else if (!isFade) {
            // 非 fade 隨機 → MinMaxVec3 + randomFinal（§10.1 !IsFade 抽樣，
            // applyFinal randFinal3 每次觸發抽樣——同 SIZE/VELOCITY/POSITION）
            ev.final = new MinMaxVec3(
              new MinMax(propValue[0].min, propValue[0].max),
              new MinMax(propValue[1].min, propValue[1].max),
              new MinMax(propValue[2].min, propValue[2].max),
            ) as unknown as [number, number, number];
            ev.randomFinal = true;
          } else {
            // fade 隨機 → 分量中點定值（applyInterp 需 tuple）
            ev.final = [
              (propValue[0].min + propValue[0].max) / 2,
              (propValue[1].min + propValue[1].max) / 2,
              (propValue[2].min + propValue[2].max) / 2,
            ];
          }
        } else if (mapped === 'ET_COLOR') {
          if (!Array.isArray(propValue) || typeof propValue === 'string'
            || propValue.length !== 4) {
            throw new Error('particleScript: Color expects RGBA(...)');
          }
          // COLOR 隨機版 applyFinal 為骨架近似 → 分量中點（randomFinal 恆 false）
          ev.final = [
            (propValue[0].min + propValue[0].max) / 2,
            (propValue[1].min + propValue[1].max) / 2,
            (propValue[2].min + propValue[2].max) / 2,
            (propValue[3].min + propValue[3].max) / 2,
          ];
        } else {
          // ET_SIZE / ET_VELOCITY / ET_POSITION — ParticleVectorProp → XYZ
          if (!Array.isArray(propValue) || typeof propValue === 'string'
            || propValue.length !== 3) {
            throw new Error(
              `particleScript: ${prop.value} expects XYZ(...), `
              + `got ${typeof propValue}`,
            );
          }
          const v = vecFinal(propValue, mapped, isFade);
          ev.final = v.final;
          if (v.randomFinal) ev.randomFinal = true;
        }
        templet.events.push(ev);
        continue;
      }

      if (isSeqProp(t)) {
        if (startedEvents) {
          // docs §10.2：事件行之後屬性再現 → throw
          throw new Error(
            `particleScript: sequence property ${t.value} after event lines`,
          );
        }
        next();
        switch (t.type) {
          case 'SeqNumericProp': {
            expectEquals();
            const n = readNumber();
            const mid = (n.min + n.max) / 2;
            switch (t.value) {
              case 'LIFETIME': templet.lifetime = new MinMax(n.min, n.max); break;
              case 'EMITRATE': templet.emitRate = new MinMax(n.min, n.max); break;
              case 'NUMPARTICLES': templet.numParticles = Math.round(mid); break;
              case 'TRIGGERCOUNT': templet.triggerCount = Math.round(mid); break;
              case 'TRIGGERTIME': templet.triggerTime = mid; break;
              case 'LAYER': templet.layer = Math.round(mid); break;
              case 'LANDPOS': templet.landPos = mid; break; // cpp:1401 SetLandPosition
              // D 類 SPHERICAL_EMIT（cpp:1372-1374：RADIUS 原值、
              // AZIMUTH/POLAR deg×π/180 —— 發射時已是弧度）
              case 'SPHERICAL_EMITRADIUS':
                templet.sphericalEmitRadius = new MinMax(n.min, n.max);
                break;
              case 'SPHERICAL_EMITAZIMUTH':
                templet.sphericalEmitAzimuth =
                  new MinMax(n.min * Math.PI / 180, n.max * Math.PI / 180);
                break;
              case 'SPHERICAL_EMITPOLAR':
                templet.sphericalEmitPolar =
                  new MinMax(n.min * Math.PI / 180, n.max * Math.PI / 180);
                break;
              default: break; // DRAWCOUNT/SCREW* 無 templet 欄位 → 純驗證
            }
            break;
          }
          case 'SeqVectorProp': {
            expectEquals();
            const v = readVec3();
            if (t.value === 'EMITRADIUS') {
              // cpp:1402 SetEmitRadius(XYZ) → ProcessVector:6076 m_Min=(a.min,…)
              // m_Max=(a.max,…) → GetRandomNumInRange 每軸 [min,max]（固定值即定點）
              templet.emitRadius = new MinMaxVec3(
                new MinMax(v[0].min, v[0].max),
                new MinMax(v[1].min, v[1].max),
                new MinMax(v[2].min, v[2].max),
              );
            } else if (t.value === 'EMITRADIUSMIN') {
              // cpp:1403 SetEmitRadiusMin → 洞盒發射（:5095-5130）
              templet.emitRadiusMin = new MinMaxVec3(
                new MinMax(v[0].min, v[0].max),
                new MinMax(v[1].min, v[1].max),
                new MinMax(v[2].min, v[2].max),
              );
            } else if (t.value === 'GRAVITY') {
              // demo gravity 為定值向量 → random 分量取中點
              templet.gravity = [
                (v[0].min + v[0].max) / 2,
                (v[1].min + v[1].max) / 2,
                (v[2].min + v[2].max) / 2,
              ];
            } else if (t.value === 'BLACKHOLEPOS') {
              // cpp:1406 SetBlackHolePosition(v.GetRandomNumInRange())
              templet.blackHolePos = [
                (v[0].min + v[0].max) / 2,
                (v[1].min + v[1].max) / 2,
                (v[2].min + v[2].max) / 2,
              ];
            } else if (t.value === 'SPHERICAL_EMITROTATION') {
              // D 類（cpp:1420：random 分量 ×π/180 → 弧度）
              templet.sphericalEmitRotation = [
                ((v[0].min + v[0].max) / 2) * Math.PI / 180,
                ((v[1].min + v[1].max) / 2) * Math.PI / 180,
                ((v[2].min + v[2].max) / 2) * Math.PI / 180,
              ];
            }
            // LIGHTPOS/ADDROTATEREL → 純驗證
            break;
          }
          case 'SeqBoolProp': {
            expectEquals();
            const b = next(); // TRUE/FALSE → UnknownToken
            if (t.value === 'USELAND') templet.useLand = b.value === 'TRUE';
            else if (t.value === 'TRACE') templet.trace = b.value === 'TRUE';
            // ZWRITEENABLE/ZENABLE/RESOLUTIONCONVERT/APPLYUNITSCALE/… → 純驗證
            break;
          }
          case 'SeqStringProp': {
            expectEquals();
            const s = readString();
            if (t.value === 'FINALPARTICLELIST') templet.finalSeqNameList.push(s);
            else if (t.value === 'MESH') templet.meshName = s; // D 類 PT_MESH 渲染
            // SKINMESH/CHANGETEXXET/… → 純驗證
            break;
          }
          default: {
            // SeqAlphaBlendMode / SeqCullMode / SeqParticleType / SeqMeshRenderType /
            // SeqBillboardType：值為 D3DBLEND_*/D3DCULL_*/PT_*/BT_*
            expectEquals();
            const v = next();
            if (t.type === 'SeqParticleTypeProp') templet.particleType = v.value;
            else if (t.type === 'SeqAlphaBlendModeProp') {
              // D 類：blend 存值（PT_MESH 管線變體 xMeshPipeFor 用；cpp:1346-1348）
              if (t.value === 'SOURCEBLENDMODE') templet.sourceBlend = v.value;
              else if (t.value === 'DESTBLENDMODE') templet.destBlend = v.value;
            } else if (t.type === 'SeqBillboardTypeProp') {
              // Billboard：BT_* 存值（cpp:1510 seq.SetBillBoardType；
              // 預設 BT_ALL = :2697）→ render/billboard.ts 消費
              if (v.value === 'BT_NONE' || v.value === 'BT_X' || v.value === 'BT_Y'
                || v.value === 'BT_Z' || v.value === 'BT_ALL') {
                templet.billBoardType = v.value;
              }
            } else if (t.type === 'SeqMeshRenderTypeProp') {
              // MeshRenderType：四值存值（ProcessMeshRenderType cpp:6240-6265
              // 非法 throw；預設 RT_REAL_COLOR = :2727）→ PT_MESH 卡通描邊
              if (v.value === 'RT_REAL_COLOR' || v.value === 'RT_CARTOON'
                || v.value === 'RT_CARTOON_BLACK_EDGE'
                || v.value === 'RT_CARTOON_COLOR_EDGE') {
                templet.meshRenderType = v.value;
              }
            }
            // CullMode → 純驗證
            break;
          }
        }
        continue;
      }

      throw new Error(
        `particleScript: unexpected token in eventsequence "${seqName}": `
        + `${t?.type ?? 'EOF'}(${t?.value ?? ''})`,
      );
    }
    next(); // 收事件序列的 '}'
    result.sequences.push(templet);
  }
  next(); // 收系統的 '}'
  return result;
}
