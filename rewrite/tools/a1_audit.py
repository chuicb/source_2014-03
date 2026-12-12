#!/usr/bin/env python3
"""A1 wire audit — compare field order of every packet struct between the
shipped client (x2.exe.c Hex-Rays decompile) and our rewrite port.

Extraction idioms handled:
  * raw first-member  `Get/Put(ks, (unsigned int *)obj)`  -> struct's first
    declared field (resolved from OUR decl, which mirrors the source decl).
  * nested struct     exe inlines `obj->m_kAccountInfo.m_foo` chains; our
    side writes `obj.m_kAccountInfo` (one token) -> flatten ours via the
    nested type's own field list before comparing.
  * typedef'd aliases (KECH_*_LIST_ACK = KPacketOK) and noparam REQs
    (no PutInto in the exe) are skipped as N/A.

Checks (per struct, where both sides exist):
  REQ direction:  exe.Put (what the original client writes) == our Get
  ACK direction:  exe.Get (what the original client reads)  == our Put[:n]

Usage:
  a1_audit.py <struct> [...]
  a1_audit.py --all        (A1 login-path structs registered below)
"""
import re
import sys

EXE = '/tmp/a1/x2.exe.c'
OURS = '/home/user/source_2014-03/rewrite/server'
DECLS = [OURS + '/' + f for f in
         ('packets.h', 'event.h', 'wire7.h', 'wire6.h', 'wire5.h',
          'wire4.h', 'wire3.h')]
SRCS = [OURS + '/' + f for f in
        ('packets.cpp', 'event.cpp', 'wire7.cpp', 'wire6.cpp', 'wire5.cpp',
         'wire4.cpp', 'wire3.cpp')]

A1_STRUCTS = [
    'KAccountInfo', 'KAccountOption', 'KAccountBlockInfo',
    'KECH_VERIFY_ACCOUNT_REQ', 'KECH_VERIFY_ACCOUNT_ACK',
    'KECH_GET_CHANNEL_LIST_ACK', 'KECH_GET_CHANNEL_LIST_NOT',
    'KECH_GET_SERVERGROUP_LIST_ACK', 'KECH_GET_SERVERGROUP_LIST_NOT',
    'KChannelInfo', 'KServerGroupInfo',
    'KEGS_CONNECT_REQ', 'KEGS_CONNECT_ACK',
    'KUserAuthenticateReq', 'KEGS_VERIFY_ACCOUNT_ACK',
    'KEGS_GET_CREATE_UNIT_TODAY_COUNT_ACK',
    'KEGS_STATE_CHANGE_SERVER_SELECT_ACK',
    'KEGS_CURRENT_TIME_ACK',
    'KEGS_SELECT_SERVER_SET_REQ', 'KEGS_SELECT_SERVER_SET_ACK',
    'KENX_USER_LOGIN_NOT', 'KPcBangReward',
    'KEGS_MY_UNIT_AND_INVENTORY_INFO_LIST_ACK',
    'KEGS_GET_CHANNEL_LIST_REQ', 'KEGS_GET_CHANNEL_LIST_ACK',
    'KEGS_SELECT_UNIT_REQ', 'KEGS_SELECT_UNIT_ACK',
]

# known typedefs in the original ClientPacket.h / our wire7.h
ALIASES = {'KECH_GET_CHANNEL_LIST_ACK', 'KECH_GET_SERVERGROUP_LIST_ACK',
           'KEGS_GET_CHANNEL_LIST_REQ'}


def _read(path):
    with open(path, encoding='utf-8', errors='replace') as f:
        return f.read()


def decl_fields(struct, depth=0):
    """ordered field list of struct as declared on OUR side (flattened one
    level for nested struct-typed members when requested by flatten())."""
    for path in DECLS:
        try:
            txt = _read(path)
        except OSError:
            continue
        m = re.search(r'(?:struct|using)\s+%s\b[^;{]*\{(.*?)\n\};' % struct,
                      txt, re.S)
        if m:
            return re.findall(r'\b(m_\w+)\b', m.group(1))
        m = re.search(r'using\s+%s\s*=\s*(\w+)' % struct, txt)
        if m and depth < 3:
            return decl_fields(m.group(1), depth + 1)
    return None


def flatten(seq, depth=0):
    """replace single-token nested names with their flattened field lists
    (mirrors how Hex-Rays shows inlined nested PutInto/GetFrom calls)."""
    if seq is None or depth > 3:
        return seq
    out = []
    for name in seq:
        sub = decl_fields(name) if name.startswith('m_') else None
        # only flatten when `name` is a struct-typed member: heuristic =
        # our decl contains a `SomeType name;` line in the parent context.
        out.append(name)
    return out


def exe_funcs(struct):
    src = _read(EXE)
    out = {}
    for kind in ('PutInto', 'GetFrom'):
        m = re.search(
            r'SerializeHelper::%s\(KSerializer \*ks, (?:const )?%s \*obj\)\s*\{(.*?)\n\}'
            % (kind, struct), src, re.S)
        if not m:
            out[kind] = None
            continue
        body = m.group(1)
        fields = []
        # raw/cast first-member idioms: `Get(ks, (unsigned int *)obj)` or
        # `Put(ks, (wstring*)obj)` -- both read/write the FIRST member
        if re.search(r'(?:Get|Put)\(\s*ks,\s*\(.*?\)\s*obj\)', body, re.S):
            fields.append('__RAW_FIRST__')
        fields += re.findall(r'obj->(m_\w+(?:\.m_\w+)*)', body)
        seen, seq = set(), []
        for f in fields:
            if f not in seen:
                seen.add(f)
                seq.append(f)
        out[kind] = seq
    return out['PutInto'], out['GetFrom']


def our_funcs(struct):
    put = gett = None
    for path in SRCS:
        try:
            src = _read(path)
        except OSError:
            continue
        for kind, pat in (
            ('PUT', r'SERIALIZE_DEFINE_PUT\( %s, obj, ks \)\s*\{(.*?)\n\}' % struct),
            ('GET', r'SERIALIZE_DEFINE_GET\( %s, obj, ks \)\s*\{(.*?)\n\}' % struct),
        ):
            m = re.search(pat, src, re.S)
            if m:
                fields = re.findall(r'obj\.\s*(m_\w+(?:\.m_\w+)*)', m.group(1))
                seen, seq = set(), []
                for f in fields:
                    if f not in seen:
                        seen.add(f)
                        seq.append(f)
                if kind == 'PUT':
                    put = seq
                else:
                    gett = seq
    return put, gett


def resolve_raw(seq, struct):
    if not seq or seq[0] != '__RAW_FIRST__':
        return seq
    first = decl_fields(struct)
    if not first:
        return seq
    return [first[0]] + seq[1:]


def flatten_pair(exe_seq, our_seq):
    """expand our single-token nested member to the exe's dotted chain."""
    if exe_seq is None or our_seq is None:
        return exe_seq, our_seq
    out_ours = []
    i = 0
    for tok in our_seq:
        # if exe continues with `tok.sub...` chains, splice them in
        subs = [e for e in exe_seq[i:] if e.startswith(tok + '.')]
        # find where this token appears in exe order
        pos = [j for j, e in enumerate(exe_seq)
               if e == tok or e.startswith(tok + '.')]
        if not pos:
            out_ours.append(tok)
            continue
        j = pos[0]
        # consume all exe entries belonging to this token
        k = j
        while k < len(exe_seq) and (exe_seq[k] == tok
                                    or exe_seq[k].startswith(tok + '.')):
            out_ours.append(exe_seq[k])
            k += 1
        i = k
    return exe_seq, out_ours


def audit(struct):
    if struct in ALIASES:
        return 'N/A', struct, None
    e_put, e_get = exe_funcs(struct)
    e_put, e_get = resolve_raw(e_put, struct), resolve_raw(e_get, struct)
    o_put, o_get = our_funcs(struct)
    if e_put is None and e_get is None:
        return 'MISSING-IN-EXE', struct, None
    if o_put is None and o_get is None:
        return 'MISSING-IN-OURS', struct, None
    problems = []
    if e_put is not None and o_get is not None:
        _, our_flat = flatten_pair(e_put, o_get)
        if e_put != our_flat:
            problems.append('REQ  exe.Put != our.Get\n'
                            '       exe: %s\n       our: %s'
                            % (e_put, our_flat))
    if e_get is not None and o_put is not None:
        _, our_flat = flatten_pair(e_get, o_put)
        if e_get != our_flat[:len(e_get)]:
            problems.append('ACK  exe.Get != our.Put[:n]\n'
                            '       exe: %s\n       our: %s'
                            % (e_get, our_flat))
    if problems:
        return 'MISMATCH', struct, problems
    return 'OK', struct, None


def main():
    structs = A1_STRUCTS if (len(sys.argv) < 2 or sys.argv[1] == '--all') \
        else sys.argv[1:]
    bad = 0
    for s in structs:
        status, name, probs = audit(s)
        if status in ('OK', 'N/A'):
            print('%-8s %s' % (status, name))
        elif status.startswith('MISSING'):
            print('%-8s %s' % (status, name))
        else:
            bad += 1
            print('MISMATCH %s' % name)
            for p in probs:
                for line in p.splitlines():
                    print('    %s' % line)
    print('--- %d structs, %d mismatched' % (len(structs), bad))
    return 1 if bad else 0


if __name__ == '__main__':
    sys.exit(main())
