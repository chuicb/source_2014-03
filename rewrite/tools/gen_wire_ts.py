#!/usr/bin/env python3
"""Generate rewrite/client/src/proto/wire.ts from rewrite/server/wire3.h.

wire3.h itself comes from tools/gen_phase3.py (flag-resolved from the
original CommonPacket.h), so this is the second hop of the same provenance
chain. Parses `type name;` field declarations at struct brace-depth 1
(skipping enums/constructors/operators) and emits a TS interface + reader +
writer per struct. Field names are kept verbatim (m_iOK, serverSetID, ...)
so they cross-reference the C++ sources directly.

Type mapping follows rewrite/codec/Serializer semantics (big-endian
numbers, vector/set/map = u32 count + items, wstring = UTF-16LE).
"""
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
# gen_phase3 split the original CommonPacket.h across three wire headers;
# the dungeon/room packets (C3) live in wire4/wire5.
SRCS = [
    ROOT / "server" / "wire3.h",
    ROOT / "server" / "wire4.h",
    ROOT / "server" / "wire5.h",
    ROOT / "server" / "wire6.h",
    ROOT / "server" / "wire7.h",
    ROOT / "server" / "wire8.h",
    # legacy structs embedded by wire8's channel-change packet
    ROOT / "server" / "event.h",
    ROOT / "server" / "packets.h",
]
DST = ROOT / "client" / "src" / "proto" / "wire.ts"

# type -> (ts_type, reader_expr, writer_expr) with {t}=inner type placeholder
SIMPLE = {
    "int": ("number", "r.i32()", "w.i32(v.{f})"),
    "unsigned int": ("number", "r.u32()", "w.u32(v.{f})"),
    "DWORD": ("number", "r.u32()", "w.u32(v.{f})"),
    "uint32_t": ("number", "r.u32()", "w.u32(v.{f})"),
    "uint16_t": ("number", "r.u16()", "w.u16(v.{f})"),
    "uint8_t": ("number", "r.u8()", "w.u8(v.{f})"),
    "long": ("number", "r.i32()", "w.i32(v.{f})"),
    "unsigned long": ("number", "r.u32()", "w.u32(v.{f})"),
    "char": ("number", "r.i8()", "w.i8(v.{f})"),
    "u_char": ("number", "r.u8()", "w.u8(v.{f})"),
    "unsigned char": ("number", "r.u8()", "w.u8(v.{f})"),
    "short": ("number", "r.i16()", "w.i16(v.{f})"),
    "USHORT": ("number", "r.u16()", "w.u16(v.{f})"),
    "unsigned short": ("number", "r.u16()", "w.u16(v.{f})"),
    "u_short": ("number", "r.u16()", "w.u16(v.{f})"),
    "u_int": ("number", "r.u32()", "w.u32(v.{f})"),
    "u_long": ("number", "r.u32()", "w.u32(v.{f})"),
    "int64_t": ("bigint", "r.i64()", "w.i64(v.{f})"),
    "INT64": ("bigint", "r.i64()", "w.i64(v.{f})"),
    "UidType": ("bigint", "r.i64()", "w.i64(v.{f})"),
    "uint64_t": ("bigint", "r.u64()", "w.u64(v.{f})"),
    "UINT64": ("bigint", "r.u64()", "w.u64(v.{f})"),
    "float": ("number", "r.f32()", "w.f32(v.{f})"),
    "double": ("number", "r.f64()", "w.f64(v.{f})"),
    "bool": ("boolean", "r.bool()", "w.bool(v.{f})"),
    "std::wstring": ("string", "r.wstr()", "w.wstr(v.{f})"),
    "std::string": ("string", "r.str()", "w.str(v.{f})"),
    "KSerBuffer": (
        "SerBufferData",
        "getSerBuffer(r)",
        "putSerBuffer(w, v.{f})",
    ),
    "KAccountBlockInfo": (
        "KAccountBlockInfo",
        "readAccountBlockInfo(r)",
        "writeAccountBlockInfo(w, v.{f})",
    ),
}

STRUCT_RE = re.compile(r"^\s*struct\s+([A-Za-z_]\w*)\s*(?:\{.*)?$")
USING_RE = re.compile(r"^\s*using\s+([A-Za-z_]\w*)\s*=\s*([A-Za-z_]\w*)\s*;")
FIELD_RE = re.compile(r"^\s*(.+?)\s+([A-Za-z_]\w*)\s*;\s*$")
# fixed-size array field: `KSkillData m_aEquippedSkill[ 4 ];`
ARRAY_FIELD_RE = re.compile(r"^\s*(.+?)\s+([A-Za-z_]\w*)\s*\[\s*(\d+)\s*\]\s*;\s*$")
# PUT entry: `ks.Put( obj. m_field )` or `ks.Put( obj. m_arr[0] )`
PUT_FIELD_RE = re.compile(r"ks\.Put\(\s*obj\.\s*(\w+)(?:\s*\[\s*(\d+)\s*\])?\s*\)")


def parse_structs(text: str):
    """Return ordered list of ('struct', name, fields) / ('alias', name, target)."""
    out = []
    lines = text.split("\n")
    i = 0
    while i < len(lines):
        line = lines[i].split("//")[0].rstrip()
        m = USING_RE.match(line)
        if m:
            out.append(("alias", m.group(1), m.group(2)))
            i += 1
            continue
        m = STRUCT_RE.match(line)
        if not m:
            i += 1
            continue
        name = m.group(1)
        # one-liner form: `struct X { int m_iOK; };` (wire8 stub style)
        if "{" in line:
            inner = line[line.index("{") + 1 : line.rindex("}")]
            for piece in inner.split(";"):
                piece = piece.strip()
                if not piece:
                    continue
                piece = piece.split("=")[0].rstrip()
                if not piece.endswith(";"):
                    piece += ";"
                am = ARRAY_FIELD_RE.match(piece)
                if am:
                    fields.append(
                        (f"{am.group(1).strip()}[{am.group(3)}]",
                         am.group(2))
                    )
                    continue
                fm = FIELD_RE.match(piece)
                if fm:
                    fields.append((fm.group(1).strip(), fm.group(2)))
            out.append(("struct", name, fields))
            i += 1
            continue
        # find opening brace (`struct X` alone on the line)
        depth = 0
        fields = []
        started = False
        while i < len(lines):
            raw = lines[i]
            code = raw.split("//")[0]
            # depth BEFORE this line matters for field detection
            at_depth1 = started and depth == 1
            if at_depth1 and "(" not in code and ";" in code:
                # drop in-class default initializers (`= 0`, `= { -1, -1 }`)
                fcode = code.split("=")[0].rstrip()
                if not fcode.endswith(";"):
                    fcode += ";"
                am = ARRAY_FIELD_RE.match(fcode)
                if am:
                    # store as `elem[N]` synthetic type
                    fields.append((f"{am.group(1).strip()}[{am.group(3)}]", am.group(2)))
                else:
                    fm = FIELD_RE.match(fcode)
                    if fm:
                        fields.append((fm.group(1).strip(), fm.group(2)))
            depth += code.count("{") - code.count("}")
            if "{" in code:
                started = True
            if started and depth == 0:
                break
            i += 1
        out.append(("struct", name, fields))
        i += 1
    return out


def split_template(inner: str):
    """Split template args at top-level commas."""
    args, depth, cur = [], 0, ""
    for ch in inner:
        if ch == "<":
            depth += 1
        elif ch == ">":
            depth -= 1
        if ch == "," and depth == 0:
            args.append(cur.strip())
            cur = ""
        else:
            cur += ch
    if cur.strip():
        args.append(cur.strip())
    return args


def classify(ctype: str, known: set):
    """Return ('simple'|'vec'|'set'|'map'|'fixedarr'|'struct', payload...)."""
    t = " ".join(ctype.split())
    if t in SIMPLE:
        return ("simple", t)
    m = re.match(r"^(.+)\[(\d+)\]$", t)
    if m:
        return ("fixedarr", m.group(1).strip(), int(m.group(2)))
    m = re.match(r"^std::vector<\s*(.+)\s*>$", t)
    if m:
        return ("vec", m.group(1).strip())
    m = re.match(r"^std::(?:multi)?set<\s*(.+)\s*>$", t)
    if m:
        return ("set", m.group(1).strip())
    m = re.match(r"^std::map<\s*(.+)\s*>$", t)
    if m:
        args = split_template(m.group(1))
        if len(args) != 2:
            raise ValueError(f"bad map args: {t}")
        return ("map", args[0], args[1])
    if re.match(r"^[A-Za-z_]\w*$", t):
        return ("struct", t)
    raise ValueError(f"unmapped type: {t}")


def ts_type_for(kind, payload, known):
    if kind == "simple":
        return SIMPLE[payload][0]
    if kind == "vec":
        return f"ReadonlyArray<{inner_ts(payload, known)}>"
    if kind == "set":
        return f"ReadonlyArray<{inner_ts(payload, known)}>"
    if kind == "fixedarr":
        return f"ReadonlyArray<{inner_ts(payload[0], known)}>"
    if kind == "map":
        return f"ReadonlyArray<[{inner_ts(payload[0], known)}, {inner_ts(payload[1], known)}]>"
    if kind == "struct":
        return payload
    raise AssertionError


def inner_ts(ctype: str, known: set) -> str:
    k = classify(ctype, known)
    return ts_type_for(k[0], k[1] if len(k) == 2 else k[1:], known)


def reader_expr(ctype: str, known: set) -> str:
    k = classify(ctype, known)
    if k[0] == "simple":
        return SIMPLE[k[1]][1]
    if k[0] == "struct":
        return f"read{k[1]}(r)"
    if k[0] in ("vec", "set"):
        inner = k[1]
        return f"readArray(r, () => {reader_expr(inner, known)})"
    if k[0] == "fixedarr":
        return f"readFixedArray(r, {k[2]}, () => {reader_expr(k[1], known)})"
    if k[0] == "map":
        return f"readMap(r, () => {reader_expr(k[1], known)}, () => {reader_expr(k[2], known)})"
    raise AssertionError


def default_expr(ctype: str, known: set) -> str:
    """Literal/factory default for a field in default{Struct}()."""
    k = classify(ctype, known)
    if k[0] == "simple":
        ts = SIMPLE[k[1]][0]
        lit = {"number": "0", "bigint": "0n", "string": '""', "boolean": "false"}.get(ts)
        if lit is not None:
            return lit
        # external composite in SIMPLE (ts name may differ from the fn prefix)
        return {
            "KAccountBlockInfo": "defaultAccountBlockInfo()",
        }.get(ts, f"default{ts}()")
    if k[0] == "struct":
        return f"default{k[1]}()"
    return "[]"  # vec / set / map / fixedarr


def writer_stmt(ctype: str, fname: str, known: set) -> str:
    k = classify(ctype, known)
    if k[0] == "simple":
        return SIMPLE[k[1]][2].format(f=fname)
    if k[0] == "struct":
        return f"write{k[1]}(w, v.{fname})"
    if k[0] in ("vec", "set"):
        return f"writeArray(w, v.{fname}, (it) => {writer_inline(k[1], 'it', known)})"
    if k[0] == "fixedarr":
        return f"writeFixedArray(w, v.{fname}, {k[2]}, (it) => {writer_inline(k[1], 'it', known)})"
    if k[0] == "map":
        return (
            f"writeMap(w, v.{fname}, (it) => {writer_inline(k[1], 'it', known)}, "
            f"(it) => {writer_inline(k[2], 'it', known)})"
        )
    raise AssertionError


def writer_inline(ctype: str, expr: str, known: set) -> str:
    k = classify(ctype, known)
    if k[0] == "simple":
        return _simple_writer(k[1], expr)
    if k[0] == "struct":
        return f"write{k[1]}(w, {expr})"
    if k[0] in ("vec", "set"):
        return f"writeArray(w, {expr}, (it) => {writer_inline(k[1], 'it', known)})"
    if k[0] == "fixedarr":
        return f"writeFixedArray(w, {expr}, {k[2]}, (it) => {writer_inline(k[1], 'it', known)})"
    if k[0] == "map":
        return (
            f"writeMap(w, {expr}, (it) => {writer_inline(k[1], 'it', known)}, "
            f"(it) => {writer_inline(k[2], 'it', known)})"
        )
    raise AssertionError


def _simple_writer(stype: str, expr: str) -> str:
    # SIMPLE writers look like "w.i32(v.{f})" — swap the argument.
    tmpl = SIMPLE[stype][2]
    return tmpl.replace("v.{f}", expr)


def parse_put_orders(cpp_text: str) -> dict:
    """SERIALIZE_DEFINE_PUT(Name, obj, ks) { ... ks.Put(obj. FIELD) ... }
    — the PUT body order is the wire truth (struct decls can contain fields
    the serialization skips, e.g. KBuffFactor's m_uidMesGameUnit).
    Array-indexed puts (`m_aSkill[0]`) come back as (name, index)."""
    orders = {}
    for m in re.finditer(
        r"SERIALIZE_DEFINE_PUT\(\s*(\w+)\s*,\s*obj\s*,\s*ks\s*\)\s*\{(.*?)\n\}", cpp_text, re.S
    ):
        name, body = m.group(1), m.group(2)
        orders[name] = [
            (fm.group(1), int(fm.group(2)) if fm.group(2) is not None else None)
            for fm in PUT_FIELD_RE.finditer(body)
        ]
    return orders


def main() -> int:
    put_orders: dict = {}
    decls: dict = {}
    aliases: list = []
    for src in SRCS:
        text = src.read_text(encoding="utf-8", errors="replace")
        cpp_path = src.with_suffix(".cpp")
        for name, pfields in parse_put_orders(
            cpp_path.read_text(encoding="utf-8", errors="replace")
        ).items():
            if name in put_orders:
                print(f"ERROR duplicate PUT {name} in {cpp_path.name}", file=sys.stderr)
                return 1
            put_orders[name] = pfields
        for k, n, f in parse_structs(text):
            if k == "struct":
                if n in decls:
                    print(f"ERROR duplicate struct {n} in {src.name}", file=sys.stderr)
                    return 1
                decls[n] = f
            else:
                aliases.append((n, f))

    # reorder/trim each struct's fields to the PUT order; type still from decl
    structs = []
    for name, pfields in put_orders.items():
        if name not in decls:
            print(f"ERROR PUT {name}: no struct decl", file=sys.stderr)
            return 1
        decl_map = {f: t for t, f in decls[name]}  # field -> type
        ordered = []
        i = 0
        while i < len(pfields):
            f, idx = pfields[i]
            if idx is None:
                if f not in decl_map:
                    print(f"ERROR {name}: PUT field {f} not in decl", file=sys.stderr)
                    return 1
                ordered.append((decl_map[f], f))
                i += 1
            else:
                # collect the maximal run name[0..N-1]
                if idx != 0:
                    print(f"ERROR {name}: PUT {f}[{idx}] does not start at 0", file=sys.stderr)
                    return 1
                n = 1
                while i + n < len(pfields) and pfields[i + n] == (f, n):
                    n += 1
                if f not in decl_map:
                    print(f"ERROR {name}: PUT array {f} not in decl", file=sys.stderr)
                    return 1
                # decl type should be `elem[n]`
                if not decl_map[f].endswith(f"[{n}]"):
                    print(f"ERROR {name}: {f} decl type {decl_map[f]} != [{n}]", file=sys.stderr)
                    return 1
                ordered.append((decl_map[f], f))
                i += n
        structs.append((name, ordered))
    # keep decl order of structs for stable output; include PUT-less structs
    # only if referenced — all wire3 structs have PUTs (verified: 72/72)
    decl_only = [n for n in decls if n not in put_orders]
    if decl_only:
        print(f"note: {len(decl_only)} structs without PUT (skipped): {decl_only}")

    known = {n for n, _ in structs} | {n for n, _ in aliases}
    print(f"parsed {len(structs)} structs (PUT order), {len(aliases)} aliases from {[s.name for s in SRCS]}")

    # external types we provide manually in packets.ts
    external = {"KAccountBlockInfo"}

    out = [
        "// AUTO-GENERATED by rewrite/tools/gen_wire_ts.py from",
        "// rewrite/server/wire{3,4,5}.h (generated by gen_phase3.py from the",
        "// original CommonPacket.h, flags resolved) — do not edit.",
        "// Field names are verbatim from the C++ sources.",
        'import { Reader, Writer } from "./serializer.js";',
        'import { KAccountBlockInfo, defaultAccountBlockInfo, readAccountBlockInfo, writeAccountBlockInfo } from "./packets.js";',
        'import { SerBufferData, defaultSerBufferData, getSerBuffer, putSerBuffer } from "./serbuffer.js";',
        "",
        "// ---- helpers (u32 count + items; maps keep wire order on read) ----",
        "export function readArray<T>(r: Reader, item: () => T): T[] {",
        "  const n = r.u32();",
        "  const out: T[] = [];",
        "  for (let i = 0; i < n; i++) out.push(item());",
        "  return out;",
        "}",
        "",
        "export function writeArray<T>(w: Writer, arr: ReadonlyArray<T>, item: (it: T) => void): void {",
        "  w.u32(arr.length);",
        "  for (const it of arr) item(it);",
        "}",
        "",
        "export function readFixedArray<T>(r: Reader, n: number, item: () => T): T[] {",
        "  const out: T[] = [];",
        "  for (let i = 0; i < n; i++) out.push(item());",
        "  return out;",
        "}",
        "",
        "export function writeFixedArray<T>(w: Writer, arr: ReadonlyArray<T>, n: number, item: (it: T) => void): void {",
        "  for (let i = 0; i < n; i++) item(arr[i]);",
        "}",
        "",
        "export function readMap<K, V>(r: Reader, key: () => K, val: () => V): [K, V][] {",
        "  const n = r.u32();",
        "  const out: [K, V][] = [];",
        "  for (let i = 0; i < n; i++) out.push([key(), val()]);",
        "  return out;",
        "}",
        "",
        "export function writeMap<K, V>(w: Writer, arr: ReadonlyArray<[K, V]>, key: (it: K) => void, val: (it: V) => void): void {",
        "  w.u32(arr.length);",
        "  for (const [k, v] of arr) { key(k); val(v); }",
        "}",
        "",
    ]

    errors = []
    emitted_structs = set()
    for name, fields in structs:
        if name in external:
            continue   # provided manually in packets.ts
        emitted_structs.add(name)
        # validate field types
        for ctype, fname in fields:
            try:
                classify(ctype, known)
            except ValueError as e:
                errors.append(f"{name}.{fname}: {e}")
        if errors:
            continue

        # interface
        out.append(f"export interface {name} {{")
        for ctype, fname in fields:
            try:
                ts = _ts(ctype, known)
            except ValueError as e:
                errors.append(f"{name}.{fname}: {e}")
                ts = "unknown"
            out.append(f"  {fname}: {ts};")
        out.append("}")
        out.append("")
        # reader
        out.append(f"export function read{name}(r: Reader): {name} {{")
        out.append("  return {")
        for ctype, fname in fields:
            try:
                out.append(f"    {fname}: {reader_expr(ctype, known)},")
            except ValueError:
                pass
        out.append("  };")
        out.append("}")
        out.append("")
        # writer
        out.append(f"export function write{name}(w: Writer, v: {name}): void {{")
        for ctype, fname in fields:
            try:
                out.append(f"  {writer_stmt(ctype, fname, known)};")
            except ValueError:
                pass
        out.append("}")
        out.append("")
        # default factory (zero-filled payload for requests the original
        # client memset()s, e.g. CREATE_TUTORIAL_ROOM's KRoomInfo)
        out.append(f"export function default{name}(): {name} {{")
        out.append("  return {")
        for ctype, fname in fields:
            try:
                out.append(f"    {fname}: {default_expr(ctype, known)},")
            except ValueError:
                out.append(f"    {fname}: undefined as never,")
        out.append("  };")
        out.append("}")
        out.append("")

    seen_alias = set()
    for name, target in aliases:
        if name in seen_alias or name in emitted_structs:
            continue   # duplicate `using` across headers (legal in C++)
        seen_alias.add(name)
        k = classify(target, known)
        if k[0] == "struct":
            # target is a struct (or another alias) — re-export its codec
            out.append(f"export type {name} = {target};")
            out.append(f"export const read{name} = read{target};")
            out.append(f"export const write{name} = write{target};")
        else:
            # alias to a simple/container type — expand to the real TS type
            ts = ts_type_for(k[0], k[1] if len(k) == 2 else k[1:], known)
            rexpr = reader_expr(target, known)
            wstmt = writer_stmt(target, "X", known).replace("v.X", "v")
            out.append(f"export type {name} = {ts};")
            out.append(f"export const read{name} = (r: Reader): {ts} => {rexpr};")
            out.append(f"export const write{name} = (w: Writer, v: {ts}): void => {{ {wstmt}; }};")
        out.append("")

    if errors:
        for e in errors:
            print(f"ERROR {e}", file=sys.stderr)
        return 1

    DST.write_text("\n".join(out) + "\n", encoding="utf-8")
    print(f"wrote {DST} ({len(structs)} structs, {len(aliases)} aliases)")
    return 0


def _ts(ctype: str, known: set) -> str:
    k = classify(ctype, known)
    return ts_type_for(k[0], k[1] if len(k) == 2 else k[1:], known)


if __name__ == "__main__":
    sys.exit(main())
