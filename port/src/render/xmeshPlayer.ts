// ===========================================================================
// xmeshPlayer — XMeshPlayer 腳本（XMESHPLAYER/TEMPLET）解析與模板結構
// （docs/rendering/03-particle.md §7 姊妹系統 + §10.4 TEMPLET/LIFE_TYPE）
//
// 對應原始碼：
//   KTDXLIB/KTDGXMeshPlayer.h:52-60   enum MESH_TYPE（X_MESH/X_SKIN_MESH）
//   KTDXLIB/KTDGXMeshPlayer.h:62-68   enum LIFE_TYPE（LT_PLAY_COUNT/LT_TIME/LT_MANUAL）
//   KTDXLIB/KTDGXMeshPlayer.h:70-104  enum EVENT_TYPE（ET_BASIC…ET_POSITION）
//   KTDXLIB/KTDGXMeshPlayer.h:106-124 enum TokenType（RealNumber…UnknownToken）
//   KTDXLIB/KTDGXMeshPlayer.h:757-870 struct XMeshTemplet + 預設 ctor
//                                     （:828 lifeType/dieType=LT_PLAY_COUNT 對位 docs §10.4）
//   KTDXLIB/KTDGXMeshPlayer.cpp:3978  CXMeshPlayerTokenizer::Tokenize
//                                     （InWhiteSpace/InText/InQuote/InComment 同構粒子）
//   KTDXLIB/KTDGXMeshPlayer.cpp:4151-4346 DetermineTokenType 分類表
//   KTDXLIB/KTDGXMeshPlayer.cpp:120-131 載入：首詞 KeywordXMeshPlayer
//                                     → ProcessXMeshPlayerBlock :709
//   KTDXLIB/KTDGXMeshPlayer.cpp:753-1160 ProcessTempletBlock（屬性嚴格：未知名 throw；
//                                     事件行後屬性再現 → throw :795）
//   KTDXLIB/KTDGXMeshPlayer.cpp:1079-1160 事件行：KeywordGlobal/Die/Anim 領隊
//                                     （裸 fade/at 不入列 —— :1080-1083 註解）→
//                                     ProcessTime :1085 → Mesh*Prop 閘 :1087-1094 →
//                                     EventFactory :1100（定義 :1165）→ 三清單分流 :1137-1155
//   KTDXLIB/KTDGXMeshPlayer.cpp:4697-4770 ProcessTime（Final → [0,0]+IsFinal=true :4757；
//                                     與粒子 Final=[0,lifetime] 不同）
//   KTDXLIB/KTDGXMeshPlayer.cpp:4359-4430 ProcessLifeType/ProcessMeshType/ProcessRenderType
//   KTDXLIB/KTDGXMeshPlayer.cpp:2951-2973 ANINAME 事件：Quote + Comma + XAP_LOOP/ONE/ONE_WAIT
//
// 真檔：data036.kom → GameMajorXMeshPlayer.txt（2,020,989 B，3,339 TEMPLET 行，
//       public/data/xmesh/，gitignore local）；in-repo 語料
//       X2WorldTool/XMeshPlayer_Test.txt（20 行，1 TEMPLET，大小寫混合）。
//       EVENT_SCENE（POSITION 事件）：真檔含1行 → 出貨建置有啟用，分類表含之。
//
// 移植範圍（本階段 = 解析 + 模板結構，同偏離①模式）：TEMPLET 屬性嚴格映射、
// 事件三區（global/die/anim）時間修飾 + 值型別結構化；instance 播放生命週期
// （IS_PLAY/LIFE_TYPE 判定/事件 OnFrameMove）與 mesh 渲染接線 = 後續階段。
// ===========================================================================

// ---------------------------------------------------------------------------
// 詞法（TokenType h:106-124 + DetermineTokenType cpp:4151；狀態機 cpp:3978）
// ---------------------------------------------------------------------------

export type XMeshTokenType =
  | 'RealNumber' | 'Equals' | 'Comma' | 'OpenParen' | 'CloseParen'
  | 'OpenBrace' | 'CloseBrace' | 'Quote'
  | 'KeywordXMeshPlayer' | 'KeywordTemplet'
  | 'KeywordRandom' | 'KeywordXYZ' | 'KeywordXY' | 'KeywordColor' | 'KeywordTexture'
  | 'AlphaBlendMode'
  | 'SeqAlphaBlendModeProp' | 'SeqLifeTypeProp' | 'SeqMeshTypeProp'
  | 'SeqBillboardTypeProp' | 'SeqRenderTypeProp' | 'SeqCartoonTexTypeProp'
  | 'SeqCullModeProp' | 'SeqBillBoardProblem'
  | 'KeywordGlobal' | 'KeywordDie' | 'KeywordAnim'
  | 'KeywordFade' | 'KeywordSo' | 'KeywordAt' | 'KeywordFrom' | 'KeywordTo'
  | 'KeywordInitial' | 'KeywordFinal'
  | 'MeshNumericProp' | 'MeshVector3Prop' | 'MeshVector2Prop' | 'MeshColorProp'
  | 'MeshStringProp' | 'MeshBoolProp' | 'MeshRenderTypeProp'
  | 'SeqNumericProp' | 'SeqVector3Prop' | 'SeqBoolProp' | 'SeqStringProp'
  | 'UnknownToken';

export interface XMeshToken {
  readonly type: XMeshTokenType;
  /** 引號含 `"` 原文；其餘 token 經 MakeUpperCase（cpp:4151 後段同構） */
  readonly value: string;
}

/** DetermineTokenType 直譯（cpp:4151-4346；比對全大寫） */
function determineXMeshType(raw: string): XMeshToken {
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
  if (v === 'XMESHPLAYER') return { type: 'KeywordXMeshPlayer', value: v };
  if (v === 'TEMPLET') return { type: 'KeywordTemplet', value: v };
  if (v === 'RANDOM') return { type: 'KeywordRandom', value: v };
  if (v === 'XYZ') return { type: 'KeywordXYZ', value: v };
  if (v === 'RGBA') return { type: 'KeywordColor', value: v };
  if (v === 'FADE') return { type: 'KeywordFade', value: v };
  if (v === 'GLOBAL') return { type: 'KeywordGlobal', value: v };
  if (v === 'DIE') return { type: 'KeywordDie', value: v };
  if (v === 'ANIM') return { type: 'KeywordAnim', value: v };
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
  if (v === 'LIFETYPE' || v === 'DIETYPE') return { type: 'SeqLifeTypeProp', value: v };
  if (v === 'USEDIEEVENT' || v === 'ZENABLE' || v === 'ZWRITEENABLE' || v === 'USELAND'
    || v === 'SET_LAND_HEIGHT_ON_START' || v === 'CRASHLAND' || v === 'USESLASHTRACE'
    || v === 'FORCELAYER' || v === 'APPLYUNITSCALE' || v === 'USEMESHBILLBOARD'
    || v === 'ALPHATEST') {
    return { type: 'SeqBoolProp', value: v };
  }
  if (v === 'PLAYCOUNT' || v === 'LIFETIME' || v === 'DIEPLAYCOUNT' || v === 'DIELIFETIME'
    || v === 'OUTLINEWIDE' || v === 'LIGHTFLOWWIDE' || v === 'DRAWCOUNT' || v === 'LANDPOS'
    || v === 'LAYER' || v === 'ELASTICCOEFF' || v === 'ELASTICCOEFF_X'
    || v === 'SLASH_TRACE_TYPE' || v === 'SLASH_TRACE_CURVE_TYPE'
    || v === 'NOT_CHECK_LAND_TIME') {
    return { type: 'SeqNumericProp', value: v };
  }
  if (v === 'MESHTYPE') return { type: 'SeqMeshTypeProp', value: v };
  if (v === 'MESHNAME' || v === 'CHANGETEXXET' || v === 'MULTITEXXET' || v === 'ANIPACKAGE'
    || v === 'SLASH_TRACE_TEXTURE') {
    return { type: 'SeqStringProp', value: v };
  }
  if (v === 'RENDERTYPE') return { type: 'SeqRenderTypeProp', value: v };
  if (v === 'CARTOONTEXTYPE') return { type: 'SeqCartoonTexTypeProp', value: v };
  if (v === 'LIGHTPOS' || v === 'GRAVITY' || v === 'BLACKHOLEPOS') {
    return { type: 'SeqVector3Prop', value: v };
  }
  if (v === 'CULLMODE') return { type: 'SeqCullModeProp', value: v };
  if (v === 'BILLBOARDTYPE') return { type: 'SeqBillboardTypeProp', value: v };
  if (v === 'COLOR' || v === 'OUTLINECOLOR') return { type: 'MeshColorProp', value: v };
  if (v === 'ANINAME' || v === 'TEXTURECHANGE' || v === 'SOUND') {
    return { type: 'MeshStringProp', value: v };
  }
  if (v === 'ANISPEED' || v === 'DIRSPEED' || v === 'BLACKHOLETIME' || v === 'RESETCRASH'
    || v === 'LIGHTFLOWIMPACT') {
    return { type: 'MeshNumericProp', value: v };
  }
  if (v === 'SIZE' || v === 'VELOCITY' || v === 'ROTATE' || v === 'CRASH'
    || v === 'POSITION' /* EVENT_SCENE：真檔含1行 → 出貨啟用 */
    || v === 'LIGHTFLOWPOINT') {
    return { type: 'MeshVector3Prop', value: v };
  }
  if (v === 'TEX0UV' || v === 'TEX1UV' || v === 'TEX2UV') {
    return { type: 'MeshVector2Prop', value: v };
  }
  if (v === 'SLASHTRACE') return { type: 'MeshBoolProp', value: v };
  if (v === 'RENDER_TYPE') return { type: 'MeshRenderTypeProp', value: v };
  return { type: 'UnknownToken', value: v };
}

/**
 * Tokenize 狀態機（cpp:3978 直譯；同構粒子版）：空白起詞、空白與
 * `( ) , " { } /` 終詞、引號整段含 `"`、`//` 與 `--` 註解至行尾。
 */
export function tokenizeXMeshScript(text: string): XMeshToken[] {
  const tokens: XMeshToken[] = [];
  let cs: 'ws' | 'text' | 'quote' | 'comment' = 'ws';
  let buf = '';
  const add = (): void => {
    if (buf.length > 0) tokens.push(determineXMeshType(buf));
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
            tokens.push(determineXMeshType(ch));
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
// 枚舉值集（Process* 直譯；存字串 + 驗證，便於與 renderTypes/RT 對接）
// ---------------------------------------------------------------------------

export const X_MESH_LIFE_TYPES = ['LT_PLAY_COUNT', 'LT_TIME', 'LT_MANUAL'] as const;
export const X_MESH_TYPES = ['X_MESH', 'X_SKIN_MESH'] as const;
export const X_MESH_RENDER_TYPES = [
  'RT_REAL_COLOR', 'RT_CARTOON_BLACK_EDGE', 'RT_CARTOON_COLOR_EDGE', 'RT_CARTOON',
  'RT_LIGHT_FLOW_WORLD_X', 'RT_LIGHT_FLOW_WORLD_Y', 'RT_LIGHT_FLOW_WORLD_Z',
  'RT_LIGHT_FLOW_WORLD_POINT', 'RT_LIGHT_FLOW_LOCAL_X', 'RT_LIGHT_FLOW_LOCAL_Y',
  'RT_LIGHT_FLOW_LOCAL_Z', 'RT_LIGHT_FLOW_LOCAL_POINT',
  'RT_CARTOON_FADE', 'RT_CARTOON_FADE_NONTEX',
  'RT_BLACK_EDGE', 'RT_COLOR_EDGE', // ARA_CHARACTER_BASE / 額外分支（cpp:4399+ 表）
] as const;
export const X_MESH_CARTOON_TEX_TYPES = ['CTT_NORMAL', 'CTT_RED'] as const;
export const X_MESH_CULL_MODES = ['D3DCULL_NONE', 'D3DCULL_CW', 'D3DCULL_CCW'] as const;
export const X_MESH_BILLBOARD_TYPES = ['BT_NONE', 'BT_X', 'BT_Y', 'BT_Z', 'BT_ALL'] as const;
export const X_MESH_BLEND_MODES = [
  'D3DBLEND_ZERO', 'D3DBLEND_ONE', 'D3DBLEND_SRCCOLOR', 'D3DBLEND_INVSRCCOLOR',
  'D3DBLEND_SRCALPHA', 'D3DBLEND_INVSRCALPHA', 'D3DBLEND_DESTALPHA',
  'D3DBLEND_INVDESTALPHA', 'D3DBLEND_DESTCOLOR', 'D3DBLEND_INVDESTCOLOR',
  'D3DBLEND_SRCALPHASAT', 'D3DBLEND_BOTHSRCALPHA', 'D3DBLEND_BOTHINVSRCALPHA',
  'D3DBLEND_BLENDFACTOR', 'D3DBLEND_INVBLENDFACTOR',
] as const; // m_BlendingModes[15]（cpp:4348-4356）

/** D3DBLEND_* → GPUBlendFactor（⑯-C blend 變體；BLENDFACTOR 需 blend constant、
 *  BOTHSRCALPHA/BOTHINVSRCALPHA 用 dst=src 對應近似 → null=回退 alpha 管線） */
export function xMeshBlendFactor(d3d: string): GPUBlendFactor | null {
  switch (d3d) {
    case 'D3DBLEND_ZERO': return 'zero';
    case 'D3DBLEND_ONE': return 'one';
    case 'D3DBLEND_SRCCOLOR': return 'src';
    case 'D3DBLEND_INVSRCCOLOR': return 'one-minus-src';
    case 'D3DBLEND_SRCALPHA': return 'src-alpha';
    case 'D3DBLEND_INVSRCALPHA': return 'one-minus-src-alpha';
    case 'D3DBLEND_DESTALPHA': return 'dst-alpha';
    case 'D3DBLEND_INVDESTALPHA': return 'one-minus-dst-alpha';
    case 'D3DBLEND_DESTCOLOR': return 'dst';
    case 'D3DBLEND_INVDESTCOLOR': return 'one-minus-dst';
    case 'D3DBLEND_SRCALPHASAT': return 'src-alpha-saturated';
    case 'D3DBLEND_BOTHSRCALPHA': return 'src-alpha';
    case 'D3DBLEND_BOTHINVSRCALPHA': return 'one-minus-src-alpha';
    default: return null; // BLENDFACTOR/INVBLENDFACTOR/未識別
  }
}
export const X_MESH_PLAY_TYPES = ['XAP_LOOP', 'XAP_ONE', 'XAP_ONE_WAIT'] as const; // :2959-2963

/** EventFactory（cpp:1165-1195）名單 */
export const X_MESH_EVENT_NAMES = [
  'ANINAME', 'ANISPEED', 'SLASHTRACE', 'COLOR', 'OUTLINECOLOR', 'SIZE', 'POSITION',
  'VELOCITY', 'TEX0UV', 'TEX1UV', 'TEX2UV', 'ROTATE', 'DIRSPEED', 'BLACKHOLETIME',
  'CRASH', 'RESETCRASH', 'LIGHTFLOWIMPACT', 'LIGHTFLOWPOINT', 'SOUND', 'RENDER_TYPE',
] as const;

function assertEnum<T extends string>(sets: readonly T[], v: string, what: string): T {
  if (!(sets as readonly string[]).includes(v)) {
    throw new Error(`xmeshPlayer: invalid ${what}: ${v}`);
  }
  return v as T;
}

function unquote(raw: string): string {
  return raw.startsWith('"') && raw.endsWith('"') && raw.length >= 2
    ? raw.slice(1, -1)
    : raw;
}

// ---------------------------------------------------------------------------
// 模板結構（XMeshTemplet h:757 + 預設 ctor h:828 直譯）
// ---------------------------------------------------------------------------

export interface XMeshNumRange {
  min: number;
  max: number;
}

export type XMeshEventValue =
  | { kind: 'number'; range: XMeshNumRange }
  | { kind: 'vec3'; axes: [XMeshNumRange, XMeshNumRange, XMeshNumRange] }
  | { kind: 'vec2'; axes: [XMeshNumRange, XMeshNumRange] }
  | { kind: 'color'; rgba: [XMeshNumRange, XMeshNumRange, XMeshNumRange, XMeshNumRange] }
  | { kind: 'bool'; value: boolean }
  | { kind: 'string'; value: string };

export type XMeshEventArea = 'global' | 'die' | 'anim';

export interface XMeshEvent {
  area: XMeshEventArea;
  /** EventFactory 名（X_MESH_EVENT_NAMES） */
  name: string;
  time: { min: number; max: number };
  fade: boolean;
  /** ProcessTime IsFinal（Final 修飾 → true，cpp:4757） */
  final: boolean;
  value: XMeshEventValue;
  /** ANINAME 的 `, XAP_*` 尾（:2951-2973） */
  playType?: (typeof X_MESH_PLAY_TYPES)[number];
}

export interface XMeshTemplet {
  name: string;
  meshName: string;
  lifeType: (typeof X_MESH_LIFE_TYPES)[number];
  dieType: (typeof X_MESH_LIFE_TYPES)[number];
  playCount: XMeshNumRange;
  lifeTime: XMeshNumRange;
  diePlayCount: XMeshNumRange;
  dieLifeTime: XMeshNumRange;
  meshType: (typeof X_MESH_TYPES)[number];
  renderType: (typeof X_MESH_RENDER_TYPES)[number];
  cartoonTexType: (typeof X_MESH_CARTOON_TEX_TYPES)[number];
  cullMode: (typeof X_MESH_CULL_MODES)[number];
  srcBlend: (typeof X_MESH_BLEND_MODES)[number];
  destBlend: (typeof X_MESH_BLEND_MODES)[number];
  billBoardType: (typeof X_MESH_BILLBOARD_TYPES)[number];
  layer: number;
  bForceLayer: boolean;
  bUseDieEvent: boolean;
  bZEnable: boolean;
  bZWriteEnable: boolean;
  bUseLand: boolean;
  bSetLandHeightOnStart: boolean;
  bCrashLand: boolean;
  bUseSlashTrace: boolean;
  drawCount: XMeshNumRange;
  outLineWide: XMeshNumRange;
  lightFlowWide: XMeshNumRange;
  landPosition: XMeshNumRange;
  elasticCoeff: XMeshNumRange;
  elasticCoeffX: XMeshNumRange;
  fNotCheckLandTime: number;
  gravity: [XMeshNumRange, XMeshNumRange, XMeshNumRange];
  lightPos: [XMeshNumRange, XMeshNumRange, XMeshNumRange];
  blackHolePosition: [XMeshNumRange, XMeshNumRange, XMeshNumRange];
  changeTexXETName: string;
  multiTexXETName: string;
  aniXETName: string;
  slashTraceTextureName: string;
  iSlashTraceType: number;
  /** CKTDGSlashTrace::CURVE_TYPE（ctor 預設 CT_SMOOTH_CURVE=0） */
  slashTraceCurveType: number;
  globalEvents: XMeshEvent[];
  animEvents: XMeshEvent[];
  dieEvents: XMeshEvent[];
}

const zero3 = (): [XMeshNumRange, XMeshNumRange, XMeshNumRange] => [
  { min: 0, max: 0 }, { min: 0, max: 0 }, { min: 0, max: 0 },
];

/** XMeshTemplet 預設 ctor（h:828-870）直譯 */
export function makeXMeshTemplet(name: string): XMeshTemplet {
  return {
    name,
    meshName: '',
    lifeType: 'LT_PLAY_COUNT',
    dieType: 'LT_PLAY_COUNT',
    playCount: { min: 0, max: 0 },
    lifeTime: { min: 0, max: 0 },
    diePlayCount: { min: 0, max: 0 },
    dieLifeTime: { min: 0, max: 0 },
    meshType: 'X_SKIN_MESH',
    renderType: 'RT_REAL_COLOR',
    cartoonTexType: 'CTT_NORMAL',
    cullMode: 'D3DCULL_NONE',
    srcBlend: 'D3DBLEND_SRCALPHA',
    destBlend: 'D3DBLEND_INVSRCALPHA',
    billBoardType: 'BT_NONE',
    layer: 0,
    bForceLayer: false,
    bUseDieEvent: false,
    bZEnable: false,
    bZWriteEnable: false,
    bUseLand: false,
    bSetLandHeightOnStart: false,
    bCrashLand: false,
    bUseSlashTrace: false,
    drawCount: { min: 1, max: 1 },
    outLineWide: { min: 0, max: 0 },
    lightFlowWide: { min: 0, max: 0 },
    landPosition: { min: 0, max: 0 },
    elasticCoeff: { min: 0.5, max: 0.5 },
    elasticCoeffX: { min: 0, max: 0 },
    fNotCheckLandTime: 0,
    gravity: zero3(),
    lightPos: zero3(),
    blackHolePosition: zero3(),
    changeTexXETName: '',
    multiTexXETName: '',
    aniXETName: '',
    slashTraceTextureName: '',
    iSlashTraceType: 0,
    slashTraceCurveType: 0,
    globalEvents: [],
    animEvents: [],
    dieEvents: [],
  };
}

// ---------------------------------------------------------------------------
// Block 解析（ProcessXMeshPlayerBlock :709 / ProcessTempletBlock :753）
// ---------------------------------------------------------------------------

export interface XMeshScriptParseResult {
  name: string;
  version: number;
  /** 檔內 TEMPLET 全數（文件序；C++ 以 map 存，重名 → 後者蓋前者） */
  templets: XMeshTemplet[];
  /** 重名（map 語義下後者勝） */
  duplicateNames: string[];
}

export function parseXMeshScript(text: string): XMeshScriptParseResult {
  const tokens = tokenizeXMeshScript(text);
  let i = 0;

  const peek = (): XMeshToken | undefined => tokens[i];
  const next = (): XMeshToken => {
    const t = tokens[i];
    if (t === undefined) throw new Error('xmeshPlayer: unexpected end of file');
    i++;
    return t;
  };
  const expect = (type: XMeshTokenType, what: string): XMeshToken => {
    const t = next();
    if (t.type !== type) {
      throw new Error(`xmeshPlayer: expected ${what}, got ${t.type}(${t.value})`);
    }
    return t;
  };
  const expectEquals = (): void => {
    expect('Equals', "'='");
  };

  /** ProcessNumber 同構（RealNumber→[v,v]；random(a,b)→[a,b]） */
  const readNumber = (): XMeshNumRange => {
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
    throw new Error(`xmeshPlayer: expected number, got ${t.type}(${t.value})`);
  };

  const readVec3 = (): [XMeshNumRange, XMeshNumRange, XMeshNumRange] => {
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

  const readVec2 = (): [XMeshNumRange, XMeshNumRange] => {
    expect('KeywordXY', 'XY(...)');
    expect('OpenParen', "'(' after XY");
    const x = readNumber();
    expect('Comma', 'vector component separator');
    const y = readNumber();
    expect('CloseParen', "')' closing XY");
    return [x, y];
  };

  const readColor = (): [XMeshNumRange, XMeshNumRange, XMeshNumRange, XMeshNumRange] => {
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

  const readBool = (): boolean => {
    const t = next();
    if (t.type !== 'UnknownToken' || (t.value !== 'TRUE' && t.value !== 'FALSE')) {
      throw new Error(`xmeshPlayer: expected TRUE/FALSE, got ${t.type}(${t.value})`);
    }
    return t.value === 'TRUE';
  };

  const readString = (): string => unquote(expect('Quote', 'quoted string').value);

  /** 時間修飾（ProcessTime cpp:4697；InitialTime=0 於 :1085 呼叫） */
  const readEventTime = (): { time: XMeshNumRange; fade: boolean; final: boolean } => {
    let fade = false;
    if (peek()?.type === 'KeywordFade') {
      next();
      expect('KeywordSo', "'so' after fade");
      fade = true;
    }
    const head = peek();
    if (head === undefined) throw new Error('xmeshPlayer: missing event time');
    if (head.type === 'KeywordFrom') {
      next();
      const a = readNumber();
      expect('KeywordTo', "'to' after from");
      const b = readNumber();
      return { time: { min: a.min, max: b.max }, fade, final: false };
    }
    if (head.type === 'KeywordAt') {
      next();
      return { time: readNumber(), fade, final: false };
    }
    if (head.type === 'KeywordInitial') {
      next();
      if (fade) throw new Error('xmeshPlayer: cannot fade initial');
      return { time: { min: 0, max: 0 }, fade, final: false };
    }
    if (head.type === 'KeywordFinal') {
      next();
      // cpp:4754-4758：[InitialTime, InitialTime] + IsFinal=true（InitialTime=0）
      return { time: { min: 0, max: 0 }, fade, final: true };
    }
    throw new Error(
      `xmeshPlayer: expected time specifier, got ${head.type}(${head.value})`,
    );
  };

  /** 事件值（依 Mesh*Prop 型別，cpp:1087-1140）；ANINAME 帶 XAP 尾 */
  const readEventValue = (
    prop: XMeshToken,
  ): { value: XMeshEventValue; playType?: XMeshEvent['playType'] } => {
    expectEquals();
    switch (prop.type) {
      case 'MeshNumericProp':
        return { value: { kind: 'number', range: readNumber() } };
      case 'MeshVector3Prop':
        return { value: { kind: 'vec3', axes: readVec3() } };
      case 'MeshVector2Prop':
        return { value: { kind: 'vec2', axes: readVec2() } };
      case 'MeshColorProp':
        return { value: { kind: 'color', rgba: readColor() } };
      case 'MeshBoolProp':
        return { value: { kind: 'bool', value: readBool() } };
      case 'MeshRenderTypeProp': {
        const t = expect('UnknownToken', 'render type value');
        return {
          value: {
            kind: 'string',
            value: assertEnum(X_MESH_RENDER_TYPES, t.value, 'RENDER_TYPE event value'),
          },
        };
      }
      case 'MeshStringProp': {
        const s = readString();
        if (prop.value === 'ANINAME') {
          // :2964-2971 Quote 之後必接 Comma + XAP_*
          expect('Comma', "',' before XAP play type");
          const xap = expect('UnknownToken', 'XAP play type');
          const playType = assertEnum(X_MESH_PLAY_TYPES, xap.value, 'play type');
          return { value: { kind: 'string', value: s }, playType };
        }
        return { value: { kind: 'string', value: s } };
      }
      default:
        throw new Error(`xmeshPlayer: not a mesh event property: ${prop.value}`);
    }
  };

  const isEventHead = (t: XMeshToken | undefined): boolean =>
    t !== undefined && (t.type === 'KeywordGlobal' || t.type === 'KeywordDie'
      || t.type === 'KeywordAnim');

  const result: XMeshScriptParseResult = {
    name: '',
    version: 0,
    templets: [],
    duplicateNames: [],
  };
  const seen = new Set<string>();

  // XMESHPLAYER "name" ver { … }（cpp:120 首詞閘）
  expect('KeywordXMeshPlayer', 'xmeshplayer');
  result.name = readString();
  result.version = parseFloat(expect('RealNumber', 'version').value);
  expect('OpenBrace', "'{' opening xmeshplayer block");

  while (peek()?.type !== 'CloseBrace') {
    expect('KeywordTemplet', 'templet');
    const name = readString();
    expect('OpenBrace', "'{' opening templet block");
    if (seen.has(name)) result.duplicateNames.push(name);
    seen.add(name);

    const templet = makeXMeshTemplet(name);
    let startedEvents = false;

    while (peek()?.type !== 'CloseBrace') {
      const t = peek();
      if (t === undefined) throw new Error('xmeshPlayer: unexpected end of file');

      if (isEventHead(t)) {
        startedEvents = true;
        const area: XMeshEventArea =
          t.type === 'KeywordGlobal' ? 'global' : t.type === 'KeywordDie' ? 'die' : 'anim';
        next();
        const { time, fade, final } = readEventTime();
        const prop = next();
        const meshProps: XMeshTokenType[] = [
          'MeshNumericProp', 'MeshVector3Prop', 'MeshVector2Prop', 'MeshColorProp',
          'MeshBoolProp', 'MeshStringProp', 'MeshRenderTypeProp',
        ];
        if (!meshProps.includes(prop.type)) {
          throw new Error(
            `xmeshPlayer: expecting meshPlayer property after time specifier, `
            + `got ${prop.type}(${prop.value})`,
          );
        }
        if (!(X_MESH_EVENT_NAMES as readonly string[]).includes(prop.value)) {
          throw new Error(`xmeshPlayer: unknown event type ${prop.value}`);
        }
        const { value, playType } = readEventValue(prop);
        const ev: XMeshEvent = { area, name: prop.value, time, fade, final, value };
        if (playType !== undefined) ev.playType = playType;
        if (area === 'global') templet.globalEvents.push(ev);
        else if (area === 'die') templet.dieEvents.push(ev);
        else templet.animEvents.push(ev);
        continue;
      }

      // 序列屬性（cpp:795：事件後屬性再現 → throw；未知名 → throw）
      if (startedEvents) {
        throw new Error(
          `xmeshPlayer: sequence property ${t.value} after event lines`,
        );
      }
      next();
      switch (t.type) {
        case 'SeqLifeTypeProp': {
          expectEquals();
          const lt = assertEnum(X_MESH_LIFE_TYPES, next().value, 'life type');
          if (t.value === 'LIFETYPE') templet.lifeType = lt;
          else templet.dieType = lt;
          break;
        }
        case 'SeqMeshTypeProp': {
          expectEquals();
          templet.meshType = assertEnum(X_MESH_TYPES, next().value, 'mesh type');
          break;
        }
        case 'SeqRenderTypeProp': {
          expectEquals();
          templet.renderType = assertEnum(X_MESH_RENDER_TYPES, next().value, 'render type');
          break;
        }
        case 'SeqCartoonTexTypeProp': {
          expectEquals();
          templet.cartoonTexType = assertEnum(
            X_MESH_CARTOON_TEX_TYPES, next().value, 'cartoon tex type');
          break;
        }
        case 'SeqCullModeProp': {
          expectEquals();
          templet.cullMode = assertEnum(X_MESH_CULL_MODES, next().value, 'cull mode');
          break;
        }
        case 'SeqAlphaBlendModeProp': {
          expectEquals();
          const bm = assertEnum(X_MESH_BLEND_MODES, next().value, 'blend mode');
          if (t.value === 'SOURCEBLENDMODE') templet.srcBlend = bm;
          else templet.destBlend = bm;
          break;
        }
        case 'SeqBillboardTypeProp': {
          expectEquals();
          templet.billBoardType = assertEnum(
            X_MESH_BILLBOARD_TYPES, next().value, 'billboard type');
          break;
        }
        case 'SeqNumericProp': {
          expectEquals();
          const n = readNumber();
          const v = { min: Math.round(n.min), max: Math.round(n.max) };
          switch (t.value) {
            case 'PLAYCOUNT': templet.playCount = v; break;
            case 'LIFETIME': templet.lifeTime = n; break;
            case 'DIEPLAYCOUNT': templet.diePlayCount = v; break;
            case 'DIELIFETIME': templet.dieLifeTime = n; break;
            case 'OUTLINEWIDE': templet.outLineWide = n; break;
            case 'LIGHTFLOWWIDE': templet.lightFlowWide = n; break;
            case 'DRAWCOUNT': templet.drawCount = v; break;
            case 'LANDPOS': templet.landPosition = n; break;
            case 'LAYER': templet.layer = Math.round(n.max); break;
            case 'ELASTICCOEFF': templet.elasticCoeff = n; break;
            case 'ELASTICCOEFF_X': templet.elasticCoeffX = n; break;
            case 'SLASH_TRACE_TYPE': templet.iSlashTraceType = Math.round(n.max); break;
            case 'NOT_CHECK_LAND_TIME': templet.fNotCheckLandTime = n.max; break;
            case 'SLASH_TRACE_CURVE_TYPE': templet.slashTraceCurveType = Math.round(n.max); break;
            default:
              throw new Error(`xmeshPlayer: unknown numeric property ${t.value}`);
          }
          break;
        }
        case 'SeqVector3Prop': {
          expectEquals();
          const v = readVec3();
          if (t.value === 'GRAVITY') templet.gravity = v;
          else if (t.value === 'LIGHTPOS') templet.lightPos = v;
          else templet.blackHolePosition = v;
          break;
        }
        case 'SeqBoolProp': {
          expectEquals();
          const b = readBool();
          switch (t.value) {
            case 'USEDIEEVENT': templet.bUseDieEvent = b; break;
            case 'ZENABLE': templet.bZEnable = b; break;
            case 'ZWRITEENABLE': templet.bZWriteEnable = b; break;
            case 'USELAND': templet.bUseLand = b; break;
            case 'SET_LAND_HEIGHT_ON_START': templet.bSetLandHeightOnStart = b; break;
            case 'CRASHLAND': templet.bCrashLand = b; break;
            case 'USESLASHTRACE': templet.bUseSlashTrace = b; break;
            case 'FORCELAYER': templet.bForceLayer = b; break;
            case 'APPLYUNITSCALE': case 'USEMESHBILLBOARD': case 'ALPHATEST':
              break; // ifdef 欄位：port 無對應 → 純驗證
            default:
              throw new Error(`xmeshPlayer: unknown bool property ${t.value}`);
          }
          break;
        }
        case 'SeqStringProp': {
          expectEquals();
          const s = readString();
          switch (t.value) {
            case 'MESHNAME': templet.meshName = s; break;
            case 'CHANGETEXXET': templet.changeTexXETName = s; break;
            case 'MULTITEXXET': templet.multiTexXETName = s; break;
            case 'ANIPACKAGE': templet.aniXETName = s; break;
            case 'SLASH_TRACE_TEXTURE': templet.slashTraceTextureName = s; break;
            default:
              throw new Error(`xmeshPlayer: unknown string property ${t.value}`);
          }
          break;
        }
        default:
          throw new Error(
            `xmeshPlayer: unexpected token in templet "${name}": ${t.type}(${t.value})`,
          );
      }
    }
    next(); // templet '}'
    result.templets.push(templet);
  }
  next(); // system '}'
  return result;
}
