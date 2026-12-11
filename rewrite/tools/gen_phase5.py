#!/usr/bin/env python3
"""Generate Phase-5 wire structs + PUT/GET from the original CommonPacket/ClientPacket sources.

Usage: python3 tools/gen_phase4.py
Reads flags from tools/active_flags_tw.txt (g++ -E -dM of ServerDefine.h, TWHK build).
Outputs: server/wire5.h and server/wire5.cpp (ASCII only).
"""
import os, re, sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))  # rewrite/
REPO = os.path.dirname(ROOT)

FLAGS = set()
with open(os.path.join(ROOT, 'tools', 'active_flags_tw.txt')) as f:
    for line in f:
        line = line.strip()
        if line:
            FLAGS.add(line)

def load(rel):
    with open(os.path.join(REPO, rel), 'rb') as f:
        return f.read().decode('euc-kr', errors='replace')

SRC = {
    'h': load('KncWX2Server/Common/CommonPacket.h'),
    'cpp': load('KncWX2Server/Common/CommonPacket.cpp'),
    'ch': load('KncWX2Server/Common/ClientPacket.h'),
    'ccpp': load('KncWX2Server/Common/ClientPacket.cpp'),
}

def strip_block_comments(text):
    return re.sub(r'/\*.*?\*/', '', text, flags=re.S)

def strip_line_comments(text):
    out = []
    for line in text.splitlines():
        # keep URLs etc: simple // strip (no string literals containing // in our targets)
        i = line.find('//')
        if i >= 0:
            line = line[:i]
        out.append(line)
    return '\n'.join(out)

EMIT_DEFINES = {}  # name -> value (numeric #defines encountered inside active regions)

def resolve_ifdefs(text, flags):
    """Resolve #ifdef/#ifndef/#if defined(...) / #else / #endif. Unknown #if forms: drop the directive, keep body."""
    out = []
    # stack of (parent_active, branch_active, seen_else)
    stack = []
    def cur():
        return all(s[1] for s in stack) if stack else True
    for line in text.splitlines():
        s = line.strip()
        m = re.match(r'#\s*ifdef\s+(\w+)', s)
        m2 = re.match(r'#\s*ifndef\s+(\w+)', s)
        m3 = re.match(r'#\s*if\s+(!\s*)?defined\s*\(\s*(\w+)\s*\)', s)
        if m:
            stack.append([cur(), cur() and (m.group(1) in flags), False]); continue
        if m2:
            stack.append([cur(), cur() and (m2.group(1) not in flags), False]); continue
        if m3:
            neg = bool(m3.group(1))
            cond = (m3.group(2) in flags) != neg
            stack.append([cur(), cur() and cond, False]); continue
        if re.match(r'#\s*if\s+defined\s*\(\s*\w+\s*\)\s*&&\s*defined\s*\(\s*\w+\s*\)', s):
            names = re.findall(r'defined\s*\(\s*(\w+)\s*\)', s)
            neg = s.lstrip('#').strip().startswith('if !defined')
            cond = all((n in flags) for n in names)
            if neg: cond = not cond
            stack.append([cur(), cur() and cond, False]); continue
        if re.match(r'#\s*else', s):
            if stack:
                stack[-1][1] = stack[-1][0] and not stack[-1][1]
            continue
        if re.match(r'#\s*endif', s):
            if stack: stack.pop()
            continue
        if re.match(r'#\s*if\b', s):
            # unknown condition: keep both branches (conservative: active)
            stack.append([cur(), cur(), False]); continue
        if re.match(r'#\s*(elif|define|undef|pragma|error|warning|include)\b', s):
            if cur() and re.match(r'#\s*define\b', s):
                mm = re.match(r'#\s*define\s+(\w+)\s+(\d+)', s)
                if mm:
                    flags.add(mm.group(1))
                    EMIT_DEFINES[mm.group(1)] = mm.group(2)
            continue  # drop directives
        if cur():
            out.append(line)
    return '\n'.join(out)

def find_block(text, start_pat):
    """Return (start, end) of a brace-balanced block whose header matches start_pat (comments already stripped)."""
    m = re.search(start_pat, text)
    if not m:
        return None
    i = text.find('{', m.end() - 1)
    if i < 0:
        return None
    depth = 0
    for j in range(i, len(text)):
        if text[j] == '{':
            depth += 1
        elif text[j] == '}':
            depth -= 1
            if depth == 0:
                return (m.start(), j + 1)
    return None

def extract_decl(src_key, name):
    text = strip_line_comments(strip_block_comments(SRC[src_key]))
    text = resolve_ifdefs(text, set(FLAGS))
    if name.startswith('KEGS_') or name.startswith('KDBE_') or name.startswith('KELG_') or name.startswith('KERM_'):
        pat = r'DECL_PACKET\(\s*' + name[1:] + r'\s*\)'
    else:
        pat = r'DECL_(?:DATA|PACKET)\(\s*' + re.escape(name) + r'\s*\)'
    span = find_block(text, pat)
    if not span:
        return None
    return text[span[0]:span[1] + 1]  # include trailing ;

def extract_putget(cpp_key, name):
    text = strip_line_comments(strip_block_comments(SRC[cpp_key]))
    text = resolve_ifdefs(text, set(FLAGS))
    res = {}
    for kind in ('PUT', 'GET'):
        pat = r'SERIALIZE_DEFINE_' + kind + r'\(\s*' + re.escape(name) + r'\s*,\s*\w+\s*,\s*\w+\s*\)\s*\{'
        span = find_block(text, pat)
        res[kind] = text[span[0]:span[1]] if span else None
    return res

COPYCON_RE = re.compile(
    r'(?:CON_COPYCON_ASSIGNOP|P2P_CON_COPYCON_ASSIGNOP|P2P_COPYCON_ASSIGNOP)\s*\([^)]*\)\s*\{', re.S)

def strip_copycon(body):
    while True:
        m = COPYCON_RE.search(body)
        if not m:
            return body
        i = body.find('{', m.start())
        depth = 0
        for j in range(i, len(body)):
            if body[j] == '{':
                depth += 1
            elif body[j] == '}':
                depth -= 1
                if depth == 0:
                    body = body[:m.start()] + body[j + 1:]
                    break
        else:
            return body

def strip_methods(body, wire_name):
    """Keep constructors and zero-argument methods (Init/Clear...); strip methods with
    parameters (operators, setters) whose signatures may reference unknown types."""
    # body-style:  <ret> <name>( <params> ) [const] {
    body_re = re.compile(
        r'(^|\n)[ \t]*(?:virtual[ \t]+)?[A-Za-z_][\w:<>]*[ \t*&]+(?:[\w:<>]+[ \t*&]+)*'
        r'(\w+)\s*\([^;{}()\n]*\)\s*(?:const[ \t]*)?\{')
    # decl-style:  <ret> <name>( <params> ) [const] ;
    decl_re = re.compile(
        r'(^|\n)[ \t]*[A-Za-z_][\w:<>]*[ \t*&]+(?:[\w:<>]+[ \t*&]+)*'
        r'(\w+)\s*\([^;{}()\n]*\)\s*(?:const[ \t]*)?;')
    # collect spans to delete (process right-to-left)
    spans = []
    for m in body_re.finditer(body):
        name = m.group(2)
        if name == wire_name:
            continue
        params = re.search(r'\(([^)]*)\)', m.group(0))
        if params and params.group(1).strip() == '':
            continue  # keep zero-arg methods
        # balanced braces from the matched '{'
        i = body.find('{', m.end() - 1)
        depth, j = 0, i
        while j < len(body):
            if body[j] == '{': depth += 1
            elif body[j] == '}':
                depth -= 1
                if depth == 0: break
            j += 1
        spans.append((m.start(), j + 1))
    for m in decl_re.finditer(body):
        name = m.group(2)
        if name == wire_name:
            continue
        params = re.search(r'\(([^)]*)\)', m.group(0))
        if params and params.group(1).strip() == '':
            continue  # keep zero-arg decls
        spans.append((m.start(), m.end()))
    # remove overlapping spans (keep the wider)
    spans.sort()
    merged = []
    for s, e in spans:
        if merged and s <= merged[-1][1]:
            merged[-1] = (merged[-1][0], max(merged[-1][1], e))
        else:
            merged.append((s, e))
    for s, e in reversed(merged):
        body = body[:s] + body[e:]
    return body


def transform_struct(decl, name):
    # DECL_DATA( X ) -> struct X   /  DECL_PACKET( EGS_X ) -> struct KEGS_X
    if name.startswith('K'):
        wire_name = name
    elif re.match(r'^(EGS_|ELG_|DBE_|ERM_|KEP|EPM|E_)', name):
        wire_name = 'K' + name
    else:
        wire_name = name
    decl = re.sub(r'DECL_(?:DATA|PACKET)\s*\(\s*[^)]*\)', 'struct ' + wire_name, decl, count=1)
    decl = strip_copycon(decl)
    decl = re.sub(r'\bIN\s+(?=const|\w)', '', decl)
    decl = re.sub(r'\bOUT\s+(?=const|\w)', '', decl)
    decl = strip_methods(decl, wire_name)
    # type normalization
    decl = re.sub(r'\bunsigned\s+__int64\b', 'uint64_t', decl)
    decl = re.sub(r'\b__int64\b', 'int64_t', decl)
    decl = re.sub(r'\bu_int\b', 'uint32_t', decl)
    decl = re.sub(r'\bUINT\b', 'unsigned int', decl)
    decl = re.sub(r'\bULONG\b', 'unsigned long', decl)
    decl = re.sub(r'\bBYTE\b', 'unsigned char', decl)
    decl = re.sub(r'(?<![\w_])byte(?![\w_])', 'unsigned char', decl)
    decl = re.sub(r'\bWORD\b', 'unsigned short', decl)
    decl = re.sub(r'\bBOOL\b', 'int', decl)
    decl = re.sub(r'\bUCHAR\b', 'unsigned char', decl)
    decl = re.sub(r'\bUSHORT\b', 'unsigned short', decl)
    decl = re.sub(r'\bDWORD\b', 'unsigned int', decl)
    decl = re.sub(r'\bINT64\b', 'int64_t', decl)
    decl = re.sub(r'\bUINT64\b', 'uint64_t', decl)
    # clean leftover empty lines
    decl = re.sub(r'\n{3,}', '\n\n', decl)
    return decl, wire_name

def transform_putget(block, kind):
    # PUT( expr ) -> ks.Put( obj.expr ) ; GET( expr ) -> ks.Get( obj.expr )
    fn = 'Put' if kind == 'PUT' else 'Get'
    block = re.sub(r'\b' + kind + r'\s*\(\s*', 'ks.' + fn + '( obj. ', block)
    # fix: ks.Put( obj. name ) -- the regex above inserts 'obj. ' before expr; expr may itself start with '(' for loops:
    #   PUT( m_arr[i] ) -> ks.Put( obj. m_arr[i] )  fine
    #   BUT PUT( ( char )x ) style unlikely; leave.
    block = re.sub(r'obj\.\s+\(', 'obj.(', block)
    block = re.sub(r'\b__int64\b', 'int64_t', block)
    block = re.sub(r'\bu_int\b', 'uint32_t', block)
    return block

# ---------------------------------------------------------------- target lists
COMMON_TYPES = [
    # Phase 5: party / trade / pvp-list wire (CommonPacket.h DECL_DATA)
    'KPartyInfo',
    'KPartyMemberStatus',
    'KPartyUserInfo',
    'KCreatePartyInfo',
    'KTradeUserInfo',
    'KPacketReason',
    'KPVPChannelInfo',
]
CLIENT_TYPES = [
    # Phase 5: room list + pvp channel list / invite
    'KEGS_ROOM_LIST_REQ',
    'KEGS_ROOM_LIST_ACK',
    'KEGS_OPEN_PVP_ROOM_LIST_ACK',
    'KEGS_CHANGE_PVP_ROOM_LIST_REQ',
    'KEGS_CHANGE_PVP_ROOM_LIST_ACK',
    'KEGS_INVITE_PVP_ROOM_REQ',
    'KEGS_INVITE_PVP_ROOM_ACK',
    'KEGS_INVITE_PVP_ROOM_NOT',
    # party: invite / join / leave
    'KEGS_INVITE_PARTY_REQ',
    'KEGS_INVITE_PARTY_ACK',
    'KEGS_INVITE_PARTY_NOT',
    'KEGS_INVITE_PARTY_REPLY_NOT',
    'KEGS_INVITE_PARTY_DENY_NOT',
    'KEGS_JOIN_PARTY_NOT',
    'KEGS_CLOSE_PARTY_NOT',
    'KEGS_UPDATE_PARTY_USER_INFO_NOT',
    'KEGS_UPDATE_PARTY_UID_NOT',
    'KEGS_LEAVE_PARTY_REQ',
    'KEGS_LEAVE_PARTY_ACK',
    'KEGS_LEAVE_PARTY_NOT',
    # party: ready / dungeon / start
    'KEGS_PARTY_CHANGE_READY_REQ',
    'KEGS_PARTY_CHANGE_READY_ACK',
    'KEGS_PARTY_CHANGE_READY_NOT',
    'KEGS_PARTY_CHANGE_DUNGEON_REQ',
    'KEGS_PARTY_CHANGE_DUNGEON_ACK',
    'KEGS_PARTY_CHANGE_DUNGEON_NOT',
    'KEGS_PARTY_GAME_START_REQ',
    'KEGS_PARTY_GAME_START_ACK',
    'KEGS_PARTY_GAME_START_NOT',
    'KEGS_PARTY_GAME_START_OPINION_CHECK_NOT',
    'KEGS_PARTY_GAME_START_OPINION_CHECK_REPLY_NOT',
    'KEGS_PARTY_GAME_START_FAILED_NOT',
    'KEGS_QUICK_START_DUNGEON_GAME_REQ',
    'KEGS_QUICK_START_DUNGEON_GAME_ACK',
    # party: host ops
    'KEGS_PARTY_CHANGE_HOST_REQ',
    'KEGS_PARTY_CHANGE_HOST_ACK',
    'KEGS_PARTY_CHANGE_HOST_NOT',
    'KEGS_PARTY_BAN_USER_REQ',
    'KEGS_PARTY_BAN_USER_ACK',
    'KEGS_PARTY_BAN_USER_NOT',
    'KEGS_PARTY_CHANGE_GET_ITEM_TYPE_REQ',
    'KEGS_PARTY_CHANGE_GET_ITEM_TYPE_ACK',
    'KEGS_PARTY_CHANGE_GET_ITEM_TYPE_NOT',
    'KEGS_PARTY_CHANGE_NUM_OF_PER_REQ',
    'KEGS_PARTY_CHANGE_NUM_OF_PER_ACK',
    'KEGS_PARTY_CHANGE_NUM_OF_PER_NOT',
    'KEGS_PARTY_LIMIT_LEVEL_REQ',
    'KEGS_PARTY_LIMIT_LEVEL_ACK',
    'KEGS_PARTY_LIMIT_LEVEL_NOT',
    'KEGS_PARTY_CHANGE_CHECK_MIN_LEVEL_REQ',
    'KEGS_PARTY_CHANGE_CHECK_MIN_LEVEL_ACK',
    'KEGS_PARTY_CHANGE_CHECK_MIN_LEVEL_NOT',
    'KEGS_CHANGE_PARTY_TYPE_REQ',
    'KEGS_CHANGE_PARTY_TYPE_ACK',
    'KEGS_CHANGE_PARTY_TYPE_NOT',
    # trade
    'KEGS_REQUEST_TRADE_REQ',
    'KEGS_REQUEST_TRADE_ACK',
    'KEGS_REQUEST_TRADE_NOT',
    'KEGS_REQUEST_TRADE_REPLY_NOT',
    'KEGS_REQUEST_TRADE_DENY_NOT',
    'KEGS_CREATE_TRADE_NOT',
    'KEGS_JOIN_TRADE_NOT',
    'KEGS_TRADE_USER_INFO_NOT',
    'KEGS_UPDATE_TRADE_ITEM_REQ',
    'KEGS_UPDATE_TRADE_ITEM_ACK',
    'KEGS_UPDATE_TRADE_ITEM_NOT',
    'KEGS_UPDATE_TRADE_ED_REQ',
    'KEGS_UPDATE_TRADE_ED_ACK',
    'KEGS_UPDATE_TRADE_ED_NOT',
    'KEGS_OFFER_TRADE_ACK',
    'KEGS_OFFER_TRADE_NOT',
    'KEGS_APPROVE_TRADE_ACK',
    'KEGS_APPROVE_TRADE_NOT',
    'KEGS_TRADE_COMPLETE_NOT',
    'KEGS_BREAK_TRADE_REQ',
    'KEGS_BREAK_TRADE_ACK',
    'KEGS_BREAK_TRADE_NOT',
    'KEGS_CHANGE_TRADE_NOT',
]

def main():
    # iterative: generate, then discover referenced-but-missing K-types from emitted headers
    known = set()
    already_defined = {  # lives in packets.h (Phase 2)
        'KAccountBlockInfo', 'KAccountOption', 'KAccountInfo',
        'KUserAuthenticateReq', 'KEGS_VERIFY_ACCOUNT_ACK',
    }
    # wire3.h (Phase 3) + wire4 deps that collide: read struct names from wire3.h
    for wf in ('wire3.h', 'wire4.h'):
        try:
            with open(os.path.join(ROOT, 'server', wf)) as f:
                already_defined |= set(re.findall(r'^struct\s+(\w+)', f.read(), re.M))
                already_defined |= set(re.findall(r'^using\s+(\w+)', f.read(), re.M))
        except OSError:
            pass
    emitted = []          # (name, wire_name, decl, putget)
    queue = [('h', n) for n in COMMON_TYPES] + [('ch', n) for n in CLIENT_TYPES]
    # send-id-only ACKs (ClientPacket.h comments "-> KPacketOK"): emit aliases
    ALIASES = {
        'KEGS_PARTY_BAN_USER_NOT': 'EMPTY',  # noparam: client clears party on id
        'KEGS_GAME_LOADING_ALL_UNIT_OK_NOT': 'EMPTY',  # empty packet (SendID only)
        'KEGS_MY_USER_UNIT_INFO_TO_SERVER_ACK': 'KPacketOK',
        'KEGS_DUNGEON_STAGE_LOAD_COMPLETE_ACK': 'KPacketOK',
        'KEGS_DUNGEON_KILLALLNPC_CHECK_REQ': 'KPacketOK',
        'KEGS_STATE_CHANGE_GAME_START_ACK': 'KPacketOK',
        'KEGS_END_GAME_ACK': 'KPacketOK',
        'KEGS_GAME_LOADING_ACK': 'KPacketOK',
        'KEGS_NPC_UNIT_CREATE_ACK': 'KPacketOK',
        'KEGS_DUNGEON_STAGE_LOAD_COMPLETE_REQ_ACK': 'KPacketOK',
    }
    seen = set()
    while queue:
        src_key, name = queue.pop(0)
        if name in seen or name in already_defined:
            continue
        seen.add(name)
        if name in ALIASES:
            tgt = ALIASES[name]
            if tgt == 'EMPTY':
                emitted.append((name, name, f'struct {name}\n{{\n}};', {'PUT': '', 'GET': ''}))
            else:
                emitted.append((name, name, f'using {name} = {tgt};', {'PUT': None, 'GET': None}))
            known.add(name)
            continue
        cpp_key = 'cpp' if src_key == 'h' else 'ccpp'
        decl = extract_decl(src_key, name)
        if decl is None:
            other = 'ch' if src_key == 'h' else 'h'
            decl = extract_decl(other, name)
            if decl is not None:
                src_key = other
        cpp_key = 'cpp' if src_key == 'h' else 'ccpp'
        if decl is None:
            # typedef alias (e.g. typedef KPacketOK KEGS_..._ACK)?
            ttext = strip_line_comments(strip_block_comments(SRC['ch'] + '\n' + SRC['h']))
            tm = re.search(r'typedef\s+(\w+)\s+' + re.escape(name) + r'\s*;', ttext)
            if tm:
                emitted.append((name, name, f'using {name} = {tm.group(1)};', {'PUT': None, 'GET': None}))
                known.add(name)
                if tm.group(1).startswith('K') and tm.group(1) not in seen and tm.group(1) not in already_defined:
                    queue.append(('h', tm.group(1)))
                continue
            print(f'!! decl not found: {name}', file=sys.stderr)
            continue
        pg = extract_putget(cpp_key, name)
        struct_body, wire_name = transform_struct(decl, name)
        pg_t = {}
        for k in ('PUT', 'GET'):
            pg_t[k] = transform_putget(pg[k], k) if pg.get(k) else None
        emitted.append((name, wire_name, struct_body, pg_t))
        known.add(wire_name)
        # discover referenced K-types in decl
        for ref in re.findall(r'\b(K[A-Z]\w+|KEGS_\w+|KDBE_\w+|KELG_\w+)\b', struct_body):
            if ref in known or ref in seen:
                continue
            if ref in ('KEGS_SELECT_UNIT_REQ',):  # self
                continue
            queue.append(('h', ref))  # try CommonPacket first, fallback ClientPacket in loop

    # second pass fallback for refs only in ClientPacket
    fixed = []
    for name, wire_name, body, pg in emitted:
        fixed.append((name, wire_name, body, pg))
    emitted = fixed

    # substitute numeric #defines collected during extraction (avoids macro collisions)
    def subst_defines(t):
        for dn, dv in EMIT_DEFINES.items():
            t = re.sub(r'(?<!static const int )(?<![\w_])' + re.escape(dn) + r'(?![\w_])', dv, t)
        return t
    emitted = [(n, w, subst_defines(b),
                {k: (subst_defines(v) if v else v) for k, v in pg.items()})
               for n, w, b, pg in emitted]

    # topological sort: emit a type only after every referenced emitted type
    by_name = {w: (n, w, b, pg) for n, w, b, pg in emitted}
    deps = {}
    for n, w, b, pg in emitted:
        refs = set(re.findall(r'\b(K[A-Z]\w+|KEGS_\w+)\b', b)) & set(by_name)
        refs.discard(w)
        deps[w] = refs
    ordered = []
    temp = set()
    def visit(w):
        if w in temp:
            return
        temp.add(w)
        for d in sorted(deps.get(w, ())):
            if d in by_name:
                visit(d)
        ordered.append(by_name[w])
    for n, w, b, pg in emitted:
        visit(w)
    emitted = ordered

    # normalize primitive typedef targets (typedef UINT X -> using X = unsigned int)
    PRIM = {'UINT': 'unsigned int', 'ULONG': 'unsigned long', 'BYTE': 'unsigned char',
            'WORD': 'unsigned short', 'DWORD': 'unsigned int', 'BOOL': 'int',
            'USHORT': 'unsigned short', 'UCHAR': 'unsigned char', 'INT64': 'int64_t',
            'UINT64': 'uint64_t', 'u_int': 'uint32_t'}
    fixed = []
    for n, w, b, pg in emitted:
        mm = re.match(r'using\s+(\w+)\s*=\s*([\w:]+)\s*;', b)
        if mm and mm.group(2) in PRIM:
            b = f'using {mm.group(1)} = {PRIM[mm.group(2)]};'
        fixed.append((n, w, b, pg))
    emitted = fixed

    # emit header
    hdr = []
    hdr.append('// Phase-5 wire structs -- GENERATED by tools/gen_phase5.py from')
    hdr.append('// KncWX2Server/Common/{CommonPacket,ClientPacket}.{h,cpp} with TWHK flags')
    hdr.append('// (tools/active_flags_tw.txt, g++ -E -dM). Do not edit by hand.')
    hdr.append('#pragma once')
    hdr.append('')
    hdr.append('#include <cstdint>')
    hdr.append('#include <string>')
    hdr.append('#include <vector>')
    hdr.append('#include <map>')
    hdr.append('#include <set>')
    hdr.append('')
    hdr.append('#include "Serializer/Serializer.h"')
    hdr.append('#include "Serializer/SerBuffer.h"')
    hdr.append('#include "Serializer/SerializeMacro.h"')
    hdr.append('#include "packets.h"   // UidType, KAccountBlockInfo, ...')
    hdr.append('#include "wire3.h"    // Phase-3 types (KStat, KInventoryItemInfo, ...)')
    hdr.append('#include "wire4.h"    // Phase-4 types (KRoomInfo, KRoomSlotInfo, ...)')
    hdr.append('')
    # forward decls impossible for by-value members; order emitted already topological from queue
    for name, wire_name, body, pg in emitted:
        hdr.append(body)
        hdr.append('')
        if not body.startswith('using '):
            hdr.append(f'SERIALIZE_DEFINE_TAG( {wire_name}, eTAG_USERCLASS );')
        hdr.append('')
    with open(os.path.join(ROOT, 'server', 'wire5.h'), 'w') as f:
        f.write('\n'.join(hdr) + '\n')

    # emit cpp
    cpp = []
    cpp.append('// Phase-5 serialization -- GENERATED by tools/gen_phase5.py. Do not edit.')
    cpp.append('#include "wire5.h"')
    cpp.append('')
    for name, wire_name, body, pg in emitted:
        if body.startswith('using '):
            continue
        if pg['PUT'] == '':
            cpp.append(f'SERIALIZE_DEFINE_PUT( {wire_name}, obj, ks )')
            cpp.append('{')
            cpp.append('    (void)obj; (void)ks;')
            cpp.append('    return true;')
            cpp.append('}')
            cpp.append(f'SERIALIZE_DEFINE_GET( {wire_name}, obj, ks )')
            cpp.append('{')
            cpp.append('    (void)obj; (void)ks;')
            cpp.append('    return true;')
            cpp.append('}')
        elif pg['PUT']:
            cpp.append(pg['PUT'])
        else:
            print(f'!! no PUT for {name}', file=sys.stderr)
        if pg['GET']:
            cpp.append(pg['GET'])
        cpp.append('')
    with open(os.path.join(ROOT, 'server', 'wire5.cpp'), 'w') as f:
        f.write('\n'.join(cpp) + '\n')

    print(f'emitted {len(emitted)} types: ' + ', '.join(w for _, w, _, _ in emitted))

if __name__ == '__main__':
    main()
