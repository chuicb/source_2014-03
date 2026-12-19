/**
 * 反編譯 Lua 資料表解析器 —— KL→Lua 直吃產物（assets/02/05 決策）
 *
 * 規格：docs/assets/02-lua-kl-bytecode.md
 * - §2：KL 0x81 → header 置換 → LJD 反編譯；產出為 stripped LuaJIT 原始碼
 *   （無變數名，locals 呈 slotN 形式；使用者單位檔 0 function，見 §2/§3）
 * - §3：狀態/物理資料 = 純資料表（INIT_PHYSIC/INIT_STATE/ESSI_* 等），
 *   狀態行為在 C++ —— 本模組把這些表安全解析成 JS 物件，**不執行任何程式碼**
 * - §6（docs/README 資產管線）：直吃反編譯產物、不再經 xls（assets/05 決策）
 *
 * 支援範圍（反編譯產物實際會出現的構文）：
 * - top-level `NAME = 表` 賦值（含 `a.b = v` 點路徑）
 * - 表建構式：array 位次元素、`key = v`、`[expr] = v`、巢狀表、`, `;` 分隔
 * - 字面量：數值（hex/小數/指數/負號）、字串（' " 轉義、[[ 長字串]）、
 *   true/false/nil
 * - 註解：`--` 行註解（含 LJD 的 `--- BLOCK #` 標記）、`--[[ ]]` 區塊註解
 * - 常數算術表達式（+ - * / % ^ 與一元負號，遇非常數運算元即報錯）
 * - `function ... end` 定義（頂層與表內值）→ 跳過不求值（NPC lua 含 function；
 *   function 值以 null 落表）
 * - 頂層呼叫語句 `obj:Method({...})` / `obj.Method({...})`（NewSkillTempletVer2/
 *   BattleFieldBuffTemplet 的條目形式）→ 以 Method 為鍵累積成 1-based 陣列表
 * - 值位置的建構子呼叫 `D3DXCOLOR(r,g,b,a)` → 參數落 1-based 表（BattleField
 *   DISPLAYER COLOR key 實見）
 *
 * 錯誤處理：不支援的構文拋 LuaParseError（含行號），fail-fast 供測試捕捉。
 */

export type LuaValue = LuaTable | string | number | boolean | null;

export interface LuaTable {
  [key: string]: LuaValue;
}

export class LuaParseError extends Error {
  constructor(
    message: string,
    readonly line: number,
  ) {
    super(`lua:${line}: ${message}`);
    this.name = 'LuaParseError';
  }
}

// ---------------------------------------------------------------------------
// Lexer
// ---------------------------------------------------------------------------

interface Tok {
  kind: 'name' | 'num' | 'str' | 'op' | 'eof';
  text: string;
  num?: number;
  str?: string;
  line: number;
}

const MULTI_OPS = ['...', '..', '==', '~=', '<=', '>=', '<<', '>>'];
const SINGLE_OPS = '{}[]()=,;+-*/%^#<>.:';

function lex(src: string): Tok[] {
  const toks: Tok[] = [];
  let i = 0;
  let line = 1;
  const n = src.length;
  while (i < n) {
    const c = src[i];
    if (c === '\n') {
      line++;
      i++;
      continue;
    }
    if (c === ' ' || c === '\t' || c === '\r') {
      i++;
      continue;
    }
    // 註解
    if (c === '-' && src[i + 1] === '-') {
      // 長註解 --[[ ... ]]
      if (src[i + 2] === '[' && src[i + 3] === '[') {
        const end = src.indexOf(']]', i + 4);
        if (end < 0) throw new LuaParseError('未閉合長註解', line);
        line += src.slice(i, end).split('\n').length - 1;
        i = end + 2;
        continue;
      }
      const nl = src.indexOf('\n', i);
      i = nl < 0 ? n : nl;
      continue;
    }
    // 長字串 [[ ... ]]
    if (c === '[' && src[i + 1] === '[') {
      const end = src.indexOf(']]', i + 2);
      if (end < 0) throw new LuaParseError('未閉合長字串', line);
      const raw = src.slice(i + 2, end);
      line += raw.split('\n').length - 1;
      toks.push({ kind: 'str', text: '[[..]]', str: raw, line });
      i = end + 2;
      continue;
    }
    // 名字 / 關鍵字
    if (/[A-Za-z_]/.test(c)) {
      let j = i + 1;
      while (j < n && /[A-Za-z0-9_]/.test(src[j])) j++;
      toks.push({ kind: 'name', text: src.slice(i, j), line });
      i = j;
      continue;
    }
    // 數值：0x.. / .5 / 5. / 5e3
    if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(src[i + 1] ?? ''))) {
      let j = i;
      if (c === '0' && (src[i + 1] === 'x' || src[i + 1] === 'X')) {
        j = i + 2;
        while (j < n && /[0-9a-fA-F]/.test(src[j])) j++;
      } else {
        while (j < n && /[0-9]/.test(src[j])) j++;
        if (src[j] === '.') {
          j++;
          while (j < n && /[0-9]/.test(src[j])) j++;
        }
        if (src[j] === 'e' || src[j] === 'E') {
          let k = j + 1;
          if (src[k] === '+' || src[k] === '-') k++;
          if (/[0-9]/.test(src[k] ?? '')) {
            k++;
            while (k < n && /[0-9]/.test(src[k])) k++;
            j = k;
          }
        }
      }
      const text = src.slice(i, j);
      toks.push({ kind: 'num', text, num: Number(text), line });
      i = j;
      continue;
    }
    // 引號字串
    if (c === '"' || c === "'") {
      let j = i + 1;
      let out = '';
      while (j < n && src[j] !== c) {
        if (src[j] === '\n') throw new LuaParseError('字串跨行未轉義', line);
        if (src[j] === '\\') {
          const e = src[j + 1];
          j += 2;
          switch (e) {
            case 'n': out += '\n'; break;
            case 't': out += '\t'; break;
            case 'r': out += '\r'; break;
            case 'a': out += '\x07'; break;
            case 'b': out += '\b'; break;
            case 'f': out += '\f'; break;
            case 'v': out += '\v'; break;
            case '\\': out += '\\'; break;
            case '"': out += '"'; break;
            case "'": out += "'"; break;
            case '\n': line++; break; // 續行
            default: {
              if (e >= '0' && e <= '9') {
                // \ddd 十進位字元碼（最多 3 碼）
                let d = e;
                while (d.length < 3 && src[j] >= '0' && src[j] <= '9') {
                  d += src[j];
                  j++;
                }
                out += String.fromCharCode(Number(d));
              } else {
                out += e ?? '';
              }
            }
          }
          continue;
        }
        out += src[j];
        j++;
      }
      if (j >= n) throw new LuaParseError('字串未閉合', line);
      toks.push({ kind: 'str', text: src.slice(i, j + 1), str: out, line });
      i = j + 1;
      continue;
    }
    // 運算子（多字元優先）
    const three = src.slice(i, i + 3);
    const two = src.slice(i, i + 2);
    if (MULTI_OPS.includes(three)) {
      toks.push({ kind: 'op', text: three, line });
      i += 3;
      continue;
    }
    if (MULTI_OPS.includes(two)) {
      toks.push({ kind: 'op', text: two, line });
      i += 2;
      continue;
    }
    if (SINGLE_OPS.includes(c)) {
      toks.push({ kind: 'op', text: c, line });
      i++;
      continue;
    }
    throw new LuaParseError(`無法識別的字元 ${JSON.stringify(c)}`, line);
  }
  toks.push({ kind: 'eof', text: '<eof>', line });
  return toks;
}

// ---------------------------------------------------------------------------
// Parser
// ---------------------------------------------------------------------------

/** Lua 運算子優先級（低→高；`..`/`^` 右結合） */
const BIN_PRI: Record<string, number> = {
  or: 1, and: 2,
  '<': 3, '>': 3, '<=': 3, '>=': 3, '~=': 3, '==': 3,
  '|': 4, '&': 5, '~': 6, '<<': 7, '>>': 7,
  '..': 8,
  '+': 9, '-': 9,
  '*': 10, '/': 10, '%': 10,
  '^': 12,
};

class Parser {
  private i = 0;
  /** 當前 chunk 的 top-level 表 —— 供 `INIT_PHYSIC.RUN_SPEED` 類自引用解析 */
  private root: LuaTable = {};
  constructor(private toks: Tok[]) {}

  private peek(k = 0): Tok {
    return this.toks[Math.min(this.i + k, this.toks.length - 1)];
  }
  private next(): Tok {
    return this.toks[this.i++];
  }
  private atOp(...texts: string[]): boolean {
    const t = this.peek();
    return t.kind === 'op' && texts.includes(t.text);
  }
  private atName(...names: string[]): boolean {
    const t = this.peek();
    return t.kind === 'name' && names.includes(t.text);
  }
  private expectOp(text: string, what: string): Tok {
    const t = this.next();
    if (t.kind !== 'op' || t.text !== text) {
      throw new LuaParseError(`預期 ${what}，得 ${t.text}`, t.line);
    }
    return t;
  }

  // -- top-level ----------------------------------------------------------

  parseChunk(): LuaTable {
    const out: LuaTable = {};
    this.root = out;
    while (this.peek().kind !== 'eof') {
      const t = this.peek();
      // function 定義（頂層）→ 整段跳過
      if (this.atName('function')) {
        this.skipBlock();
        continue;
      }
      // 程序區塊（防禦性：if/for/while/do/repeat）→ 跳過
      if (this.atName('if', 'for', 'while', 'do', 'repeat')) {
        this.skipBlock();
        continue;
      }
      if (this.atName('local')) {
        this.next(); // 資料檔頂層極少 local；跟著處理後續賦值
        if (this.atName('function')) {
          this.skipBlock();
          continue;
        }
      }
      if (this.atName('return', 'break', 'goto')) {
        // 非資料語句 → 跳到語句邊界不可靠，直接停止收集（已得部分仍有效）
        break;
      }
      if (t.kind !== 'name') {
        throw new LuaParseError(`top-level 預期賦值，得 ${t.text}`, t.line);
      }
      const path = this.parseNamePath();
      // 呼叫語句：g_pSkillTree:AddSkillTemplet_LUA({...}) / g_pX.Foo({...})
      // （資料檔條目形式；同名呼叫累積成 1-based 陣列 '1','2',…）
      if (this.atOp(':') || this.atOp('(')) {
        if (this.atOp(':')) {
          this.next();
          const m = this.next();
          if (m.kind !== 'name') throw new LuaParseError(`預期方法名，得 ${m.text}`, m.line);
          path.push(m.text);
        }
        this.expectOp('(', '(');
        const arg = this.parseValue();
        this.expectOp(')', ')');
        this.recordCall(out, path[path.length - 1], arg);
        if (this.atOp(',', ';')) this.next();
        continue;
      }
      const eq = this.next();
      if (eq.kind !== 'op' || eq.text !== '=') {
        throw new LuaParseError(`預期 = 或 呼叫（路徑 ${path.join('.')}），得 ${eq.text}`, eq.line);
      }
      const val = this.parseValue();
      this.assign(out, path, val);
      // 容忍語句分隔 `,` `;`（罕見）
      if (this.atOp(',', ';')) this.next();
    }
    return out;
  }

  private parseNamePath(): string[] {
    const path: string[] = [];
    const t = this.next();
    if (t.kind !== 'name') throw new LuaParseError(`預期名字，得 ${t.text}`, t.line);
    path.push(t.text);
    while (this.atOp('.') && this.peek(1).kind === 'name') {
      this.next();
      path.push(this.next().text);
    }
    return path;
  }

  /** 頂層呼叫累積鍵（與一般賦值區分，衝突即報錯） */
  private readonly callKeys = new Set<string>();

  /** 呼叫參數落表：首見 → { '1': arg }；再見 → 追加 '2','3',… */
  private recordCall(root: LuaTable, key: string, arg: LuaValue): void {
    const prev = root[key];
    if (prev === undefined) {
      root[key] = { '1': arg };
      this.callKeys.add(key);
      return;
    }
    if (!this.callKeys.has(key)) {
      throw new LuaParseError(`呼叫鍵 ${key} 與既有賦值衝突`, this.peek().line);
    }
    const arr = prev as LuaTable;
    arr[String(Object.keys(arr).length + 1)] = arg;
  }

  private assign(root: LuaTable, path: string[], v: LuaValue): void {
    let cur = root;
    for (let k = 0; k < path.length - 1; k++) {
      const seg = path[k];
      const nxt = cur[seg];
      if (nxt === undefined || nxt === null || typeof nxt !== 'object') {
        cur[seg] = {};
      }
      cur = cur[seg] as LuaTable;
    }
    cur[path[path.length - 1]] = v;
  }

  // -- values --------------------------------------------------------------

  parseValue(): LuaValue {
    const t = this.peek();
    // 字面量起始 → 走完整表達式（含二元運算子折疊）
    if (t.kind === 'num' || t.kind === 'str') {
      return this.parseExpr(0);
    }
    if (t.kind === 'name') {
      if (t.text === 'nil') {
        this.next();
        return null;
      }
      if (t.text === 'true') {
        this.next();
        return true;
      }
      if (t.text === 'false') {
        this.next();
        return false;
      }
      if (t.text === 'function') {
        this.skipBlock(); // function 值 → 跳過，落 null
        return null;
      }
      return this.parseExpr(0);
    }
    if (this.atOp('-') || this.atOp('#')) {
      return this.parseExpr(0);
    }
    if (this.atOp('{')) {
      return this.parseTable();
    }
    throw new LuaParseError(`不支援的值起始 ${t.text}`, t.line);
  }

  private parseTable(): LuaTable {
    const open = this.next(); // {
    const out: LuaTable = {};
    let arrayIdx = 1;
    for (;;) {
      const t = this.peek();
      if (t.kind === 'eof') throw new LuaParseError('表未閉合', open.line);
      if (this.atOp('}')) {
        this.next();
        return out;
      }
      // [key] = v
      if (this.atOp('[')) {
        this.next();
        const key = this.parseValue();
        this.expectOp(']', ']');
        this.expectOp('=', '=');
        const v = this.parseValue();
        out[this.keyStr(key)] = v;
      } else if (t.kind === 'name' && this.peek(1).kind === 'op' && this.peek(1).text === '=') {
        // name = v
        const key = this.next().text;
        this.next(); // =
        out[key] = this.parseValue();
      } else {
        // 位次元素
        out[String(arrayIdx++)] = this.parseValue();
      }
      // 分隔
      if (this.atOp(',', ';')) this.next();
      else if (this.atOp('}')) {
        this.next();
        return out;
      } else {
        const g = this.peek();
        throw new LuaParseError(`表元素間預期 , 或 }，得 ${g.text}`, g.line);
      }
    }
  }

  private keyStr(k: LuaValue): string {
    if (typeof k === 'string') return k;
    if (typeof k === 'number') return String(k);
    throw new LuaParseError(`不支援的表鍵 ${String(k)}`, this.peek().line);
  }

  // -- expressions（常數折疊）----------------------------------------------

  private parseExpr(minPri: number): LuaValue {
    let left = this.parseUnary();
    for (;;) {
      const t = this.peek();
      let op: string | null = null;
      if (t.kind === 'name' && (t.text === 'and' || t.text === 'or')) op = t.text;
      else if (t.kind === 'op' && t.text in BIN_PRI) op = t.text;
      if (op === null) break;
      const pri = BIN_PRI[op];
      if (pri < minPri) break;
      this.next();
      // `..`/`^` 右結合 → 下層 pri；其餘左結合 → pri+1
      const right = this.parseExpr(op === '..' || op === '^' ? pri : pri + 1);
      left = this.binop(op, left, right, t.line);
    }
    return left;
  }

  private parseUnary(): LuaValue {
    if (this.atOp('-')) {
      this.next();
      const v = this.parseExpr(11); // 一元優先高於 *、低於 ^
      if (typeof v !== 'number') throw new LuaParseError('一元 - 需數值', this.peek().line);
      return -v;
    }
    if (this.atOp('#')) {
      this.next();
      const v = this.parseExpr(11);
      if (v !== null && typeof v === 'object') {
        // 表長度：位次 1..n 連續
        let n2 = 0;
        while ((v as LuaTable)[String(n2 + 1)] !== undefined) n2++;
        return n2;
      }
      if (typeof v === 'string') return v.length;
      throw new LuaParseError('# 需表或字串', this.peek().line);
    }
    if (this.atOp('not')) {
      this.next();
      const v = this.parseExpr(11);
      return v === null || v === false;
    }
    return this.parsePrimary();
  }

  private parsePrimary(): LuaValue {
    const t = this.peek();
    if (t.kind === 'num') {
      this.next();
      return t.num as number;
    }
    if (t.kind === 'str') {
      this.next();
      return t.str as string;
    }
    if (this.atName('nil')) {
      this.next();
      return null;
    }
    if (this.atName('true')) {
      this.next();
      return true;
    }
    if (this.atName('false')) {
      this.next();
      return false;
    }
    if (this.atOp('{')) {
      return this.parseTable();
    }
    if (this.atOp('(')) {
      this.next();
      const v = this.parseExpr(0);
      this.expectOp(')', ')');
      return v;
    }
    if (t.kind === 'name') {
      const v = this.parseNameRef();
      // 建構子/函式呼叫值（D3DXCOLOR(1, 0.157, 0, 1) 等）→ 參數 1-based 表
      if (this.atOp('(')) {
        this.next();
        const args: LuaTable = {};
        let i = 1;
        if (!this.atOp(')')) {
          for (;;) {
            args[String(i++)] = this.parseValue();
            if (this.atOp(',')) this.next();
            else break;
          }
        }
        this.expectOp(')', ')');
        return args;
      }
      return v;
    }
    throw new LuaParseError(`不支援的值 ${t.text}`, t.line);
  }

  /**
   * 名字/點路徑引用（真檔實見三型）：
   * - TRUE/FALSE（KOG 慣用大寫布林）→ true/false
   * - `INIT_PHYSIC.RUN_SPEED`（已解析的 top-level 自引用）→ 逐段查 root
   * - `X2_LAYER.XL_UNIT_0`（C++ 註冊全域 enum，檔內無定義）→ 點路徑字串哨兵
   */
  private parseNameRef(): LuaValue {
    const path = this.parseNamePath();
    if (path.length === 1) {
      const k = path[0];
      if (k === 'TRUE') return true;
      if (k === 'FALSE') return false;
      if (k === 'nil') return null;
      if (k === 'true') return true;
      if (k === 'false') return false;
    }
    // 逐段解析（root 或已建子表）
    let cur: LuaValue | undefined = this.root;
    for (const seg of path) {
      if (cur !== null && cur !== undefined && typeof cur === 'object' && seg in (cur as LuaTable)) {
        cur = (cur as LuaTable)[seg];
      } else {
        cur = undefined;
        break;
      }
    }
    if (cur !== undefined) return cur;
    return path.join('.'); // 未解析全域引用 → 哨兵字串
  }

  private binop(op: string, a: LuaValue, b: LuaValue, line: number): LuaValue {
    if (op === 'and') return a !== null && a !== false ? b : a;
    if (op === 'or') return a !== null && a !== false ? a : b;
    if (op === '..') {
      if (typeof a === 'string' && typeof b === 'string') return a + b;
      throw new LuaParseError('.. 需兩字串常數', line);
    }
    if (op === '==') return a === b;
    if (op === '~=') return a !== b;
    if (typeof a !== 'number' || typeof b !== 'number') {
      throw new LuaParseError(`運算子 ${op} 需數值常數`, line);
    }
    switch (op) {
      case '+': return a + b;
      case '-': return a - b;
      case '*': return a * b;
      case '/': return a / b;
      case '%': return a - Math.floor(a / b) * b;
      case '^': return a ** b;
      case '<': return a < b;
      case '>': return a > b;
      case '<=': return a <= b;
      case '>=': return a >= b;
      default:
        throw new LuaParseError(`不支援的運算子 ${op}`, line);
    }
  }

  // -- 區塊跳過（function/控制流）------------------------------------------

  /**
   * 自當前關鍵字（function/if/for/while/do/repeat）起跳到區塊結束。
   * 計數規則：function/if/for/while/repeat 開啟；standalone do 開啟；
   * for/while 的 do、if 的 then 為其區塊體（不重複計數）；
   * end 收 function/if/do/for/while，until 收 repeat。
   */
  private skipBlock(): void {
    const stack: string[] = [];
    const bodyPending = new Set<string>(); // 標記 for/while/if 尚未進體
    for (;;) {
      const t = this.next();
      if (t.kind === 'eof') throw new LuaParseError('區塊未閉合（缺 end）', t.line);
      if (t.kind !== 'name') continue;
      switch (t.text) {
        case 'function':
          stack.push('function');
          break;
        case 'if':
          stack.push('if');
          break;
        case 'for':
          stack.push('for');
          break;
        case 'while':
          stack.push('while');
          break;
        case 'repeat':
          stack.push('repeat');
          break;
        case 'do': {
          const top = stack[stack.length - 1];
          if ((top === 'for' || top === 'while') && bodyPending.has(top)) {
            // 已進過體的 do（不應發生）→ 視為新區塊
            stack.push('do');
          } else if (top === 'for' || top === 'while') {
            bodyPending.add(top);
          } else {
            stack.push('do');
          }
          break;
        }
        case 'then': {
          const top = stack[stack.length - 1];
          if (top === 'if') bodyPending.add('if');
          break;
        }
        case 'end': {
          const top = stack.pop();
          if (top === undefined) return; // 外層區塊結束
          bodyPending.delete(top);
          if (stack.length === 0) return; // 起始關鍵字的區塊已閉 → 結束
          break;
        }
        case 'until': {
          const top = stack.pop();
          if (top === undefined) return;
          if (top !== 'repeat') throw new LuaParseError('until 非對 repeat', t.line);
          bodyPending.delete(top);
          if (stack.length === 0) return;
          break;
        }
        default:
          break;
      }
    }
  }
}

/**
 * 解析反編譯 lua 的 top-level 資料賦值，回傳合併後的表。
 *
 * @example
 * const t = parseLuaTables('INIT_PHYSIC = { RUN_SPEED = 740 }');
 * t.INIT_PHYSIC → { RUN_SPEED: 740 }
 */
export function parseLuaTables(src: string): LuaTable {
  return new Parser(lex(src)).parseChunk();
}
