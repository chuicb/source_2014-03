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
  a1_audit.py --all        (full surface: every struct with a
                            SERIALIZE_DEFINE on our side, auto-discovered)
  a1_audit.py --a1         (A1 login-path structs registered below)
"""
import re
import sys

EXE = '/tmp/a1/x2.exe.c'
OURS = '/home/user/source_2014-03/rewrite/server'
DECLS = [OURS + '/' + f for f in
         ('packets.h', 'event.h', 'wire8.h', 'wire7.h', 'wire6.h',
          'wire5.h', 'wire4.h', 'wire3.h')]
SRCS = [OURS + '/' + f for f in
        ('packets.cpp', 'event.cpp', 'wire8.cpp', 'wire7.cpp', 'wire6.cpp',
         'wire5.cpp', 'wire4.cpp', 'wire3.cpp')]

# full-surface cache: the decompile is ~96 MB, read it (and our headers)
# once per process instead of once per struct.
_CACHE = {}


def discover_all():
    """every struct that has a SERIALIZE_DEFINE on our side, in DECLS
    declaration order (declared == serialized surface, 346 as of C7)."""
    seen, out = set(), []
    for p in SRCS:
        try:
            txt = _read(p)
        except OSError:
            continue
        for m in re.finditer(r'SERIALIZE_DEFINE_(?:PUT|GET)\(\s*(K\w+)\s*,', txt):
            if m.group(1) not in seen:
                seen.add(m.group(1))
                out.append(m.group(1))
    return out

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
    # Phase 12: socket insert (ClientPacket.h:4363/4369, cpp:6247)
    'KEGS_SOCKET_ITEM_REQ', 'KEGS_SOCKET_ITEM_ACK',
    # Phase 13: item lifecycle (ClientPacket.h:4331/2280/3686)
    'KEGS_ENCHANT_ITEM_REQ', 'KEGS_ENCHANT_ITEM_ACK',
    'KEGS_DELETE_ITEM_REQ', 'KEGS_DELETE_ITEM_ACK',
    'KEGS_REPAIR_ITEM_REQ', 'KEGS_REPAIR_ITEM_ACK',
    # Phase 14: item lifecycle II (ClientPacket.h:5592/5604/4999/10273/
    # 5164/10296/10763/2360/5080)
    'KEGS_SEAL_ITEM_REQ', 'KEGS_SEAL_ITEM_ACK',
    'KEGS_UNSEAL_ITEM_REQ', 'KEGS_UNSEAL_ITEM_ACK',
    'KEGS_IDENTIFY_ITEM_REQ', 'KEGS_IDENTIFY_ITEM_ACK',
    'KEGS_ITEM_EVALUATE_REQ', 'KEGS_ITEM_EVALUATE_ACK',
    'KEGS_RESTORE_ITEM_REQ', 'KEGS_RESTORE_ITEM_ACK',
    'KEGS_RESTORE_ITEM_EVALUATE_REQ', 'KEGS_RESTORE_ITEM_EVALUATE_ACK',
    'KEGS_SOCKET_EXPAND_ITEM_REQ', 'KEGS_SOCKET_EXPAND_ITEM_ACK',
    'KEGS_USE_QUICK_SLOT_REQ', 'KEGS_USE_QUICK_SLOT_ACK',
    'KEGS_USE_ITEM_IN_INVENTORY_REQ', 'KEGS_USE_ITEM_IN_INVENTORY_ACK',
    # Phase 16: temp inventory (ClientPacket.h:1851-1876, data :6640)
    'KTempInventoryItemInfo',
    'KEGS_GET_ITEM_TEMP_INVENTORY_NOT',
    'KEGS_GET_TEMP_ITEM_REQ', 'KEGS_GET_TEMP_ITEM_ACK',
    'KEGS_DELETE_TEMP_ITEM_REQ', 'KEGS_DELETE_TEMP_ITEM_ACK',
    # Phase 21: level-up stat refresh NOT (ClientPacket.h:5390, cpp:7896)
    'KEGS_CHAR_LEVEL_UP_NOT',
    # Phase 23: party level refresh NOT (ClientPacket.h decl, cpp:4110)
    'KEGS_UPDATE_PARTY_USER_INFO_NOT',
]

# Manually triaged mismatches (2026-12-11 full-surface run). Every entry
# was verified against the raw decompile + source decl; the "mismatch" is a
# decompiler artifact, not a wire difference:
TRIAGED = {
    # vector-element serializers are INLINED and Hex-Rays PRINTS the element
    # do-while loop at the END of the body -- text order != wire order.
    # Extra exe tokens = the element struct's own fields.
    'KBuffFactor': 'KBuffBehaviorFactor element loop printed at body end',
    'KEGS_NPC_UNIT_CREATE_NOT': 'KNPCUnitNot element inlined after vec',
    'KEGS_OPEN_PVP_ROOM_LIST_ACK': 'KPVPChannelInfo element inlined after vec',
    'KEGS_SELECT_UNIT_3_NOT': 'KTitleInfo element loop at body end',
    'KEGS_SELECT_UNIT_4_NOT': 'KTutorialDBUnitInfo/KConnectTimeEventInfo loops',
    'KEGS_TRADE_USER_INFO_NOT': 'KTradeUserInfo element inlined after vec',
    'KFieldUserInfo': 'KPetInfo element loop at body end',
    'KGamePlayNetworkInfoPackage': 'KGamePlayNetworkInfo element inlined',
    'KMessengerInfo': 'KFriendMessageInfo element loop at body end',
    'KMissionInstance': 'KSubMissionInstance element inlined after vec',
    'KQuestInstance': 'KSubQuestInstance element inlined after vec',
    'KUserPShopAgencyInfo': 'KSellPShopItemBackupData element inlined',
    # C7 full-surface run: same element-inlining artifact (trailing
    # tokens == the element struct's declared fields). The other C7
    # element cases (COMMUNITY_USER_LIST/TUTORIAL_STUDENT_LIST/...) now
    # align automatically under receiver-aware extraction and are OK;
    # they are deliberately NOT listed so a future regression surfaces.
    'KEGS_DROP_ITEM_NOT':
        'KDropItemData element loop after m_DropItemDataList/m_CreatePos',
    # IDB type library is STALE for these (fields exist in code, names do
    # not): serialization ops verified present at shifted offsets.
    'KEGS_SELECT_UNIT_1_NOT':
        'stale IDB type -- slotSize/item/trade-block ops verified in body',
    'KRoomUserInfo':
        'stale IDB type -- 2nd map<int,InvItem> put = m_mapSpecialItem',
}

# No standalone SerializeHelper symbol in the exe, manually verified:
VERIFIED_MISSING = {
    'KEGS_DELETE_TEMP_ITEM_REQ':
        'ClientPacket.h:1869 typedef -> KEGS_GET_TEMP_ITEM_REQ; exe has '
        'no separate PutInto body (shares the GET_TEMP_ITEM_REQ serializer)',
    'KECH_GET_SERVERGROUP_LIST_NOT':
        'GetFrom inlined in Handler_ECH_GET_SERVERGROUP_LIST_NOT; body = '
        '[m_mapServerGroupList] == ours',
    'KEGS_ENTRY_POINT_GET_CHANNEL_LIST_ACK':
        'GetFrom inlined in handler; source ClientPacket.cpp:15062 == our '
        'wire3 (4 channel maps)',
    'KEGS_GAME_LOADING_ALL_UNIT_OK_NOT': 'empty struct -- no fields',
    'KEGS_PARTY_BAN_USER_NOT': 'empty struct -- no fields',
    'KPerformerInfo':
        'inlined in KEvent GetFrom; Event.h registers the same TAG',
    # C7: no standalone SerializeHelper body under the K-prefixed name;
    # handler-level evidence below.
    'KEGS_GET_WISH_LIST_ACK':
        'GetFrom inlined in the cash-shop handler as a raw first-member '
        'cast (std::set<int>*); container proven map<int,int> by the '
        "Left->_Myval.second <= 0 filter loop and pair-typed tree node",
    'KEGS_GET_NEXT_SKILL_PAGE_ED_ACK':
        'CX2SkillTree::Handler_EGS_GET_NEXT_SKILL_PAGE_ED_ACK reads via '
        'inlined GetFrom (IDB types the local KEGS_GET_NEXT_BANK_ED_ACK); '
        'init writes m_iOK=0, m_iED=0 == our 2 fields',
    'KEGS_SUPPORT_MATERIAL_EVENT_TIME_ACK':
        'CX2UIShop::Handler reads a bare bool via KSerializer::Get(&v7, '
        '&kEvent) -- no struct wrapper on the client side; payload = our '
        'single m_bActive',
}

# known typedefs in the original ClientPacket.h / our wire7.h
ALIASES = {'KECH_GET_CHANNEL_LIST_ACK', 'KECH_GET_SERVERGROUP_LIST_ACK',
           'KEGS_GET_CHANNEL_LIST_REQ'}


def _read(path):
    if path not in _CACHE:
        with open(path, encoding='utf-8', errors='replace') as f:
            _CACHE[path] = f.read()
    return _CACHE[path]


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
            body = m.group(1)
            # field names in declaration order: `m_foo;`, `m_foo[ 4 ];`,
            # `m_foo = 0;` (ctor init as last resort) + KServerSetData's
            # lowercase trio. First match = first declared field.
            fields = re.findall(
                r'\b(m_\w+|serverSetID|serverSetName|userCountLevel|unitUID)'
                r'\s*(?:\[\s*\d+\s*\])?\s*[;=]', body)
            if fields:
                return fields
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


def _body_fields(body, struct):
    """ordered exe tokens of one serializer body (shared by the
    SerializeHelper and KSerializer::Put/Get<T> candidate forms)."""
    # drop vector/map-clear preamble lines: Hex-Rays renders element
    # dtors as bogus `::~pair(...(NoticeInfo *)&Myfirst->m_field)` calls
    body = '\n'.join(ln for ln in body.splitlines()
                     if '::~' not in ln and 'NoticeInfo' not in ln)
    fields = []
    # raw/cast first-member idioms: `Get(ks, (unsigned int *)obj)` or
    # `Put(ks, (wstring*)obj)` -- both read/write the FIRST member
    if re.search(r'(?:Get|Put)\(\s*(?:ks|this),\s*\(.*?\)\s*obj\)', body, re.S):
        fields.append('__RAW_FIRST__')
    # alias raw-first: `v2 = obj;` then GetFrom/Put called with the alias
    # cast to a foreign type -- reads the FIRST member through the struct
    # pointer (e.g. KItemQuantityUpdate's map via (Tree_val*)v2).
    m_alias = re.search(r'(\w+)\s*=\s*obj\s*;', body)
    if m_alias:
        alias = m_alias.group(1)
        if re.search(r'(?:SerializeHelper::)?(?:GetFrom|Put|Get)\b[^(]*'
                     r'\(\s*(?:ks|this),\s*\([^)]*\*\)\s*%s\s*\)' % alias,
                     body, re.S):
            fields.append('__RAW_FIRST__')
    # any `->field` chain, receiver-aware: Hex-Rays aliases locals
    # (`v2 = obj;` / `v2 = &obj->parent;` then `v2->m_bar`), which must
    # resolve to `parent.m_bar` -- a bare `m_bar` could otherwise be
    # mistaken for a top-level field (or vice versa). Filtered to
    # plausible struct fields (drop STL internals like _Mypair/_Parent
    # and map-node-cast noise not in our decl).
    ours = set(decl_fields(struct) or [])
    aliases = {}
    for m in re.finditer(
            r'(\w+)\s*=\s*&?\s*obj(?:->(\w+(?:\.\w+)*))?\s*;', body):
        aliases[m.group(1)] = m.group(2) or ''
    for m in re.finditer(r'(\w+)->((?:m_)?\w+(?:\.m_\w+)*)', body):
        recv, field = m.group(1), m.group(2)
        if recv == 'obj':
            tok = field
        elif recv in aliases:
            pre = aliases[recv]
            tok = pre + '.' + field if pre else field
        else:
            tok = field  # unknown receiver: best effort (old behaviour)
        base = tok.split('.')[0]
        if base.startswith('m_') or base in ours:
            if tok not in fields:
                fields.append(tok)
    # IDB-stale struct tails render as `&obj[1]...` offsets: count the
    # trailing Get/Put calls and mark them (names unavailable)
    tail_n = sum(1 for ln in body.splitlines() if 'obj[1]' in ln)
    if tail_n:
        fields.append('__TAIL_%d__' % tail_n)
    seen, seq = set(), []
    for f in fields:
        if f not in seen:
            seen.add(f)
            seq.append(f)
    return seq


def exe_funcs(struct):
    src = _read(EXE)
    out = {}
    decl = set(decl_fields(struct) or [])
    for kind in ('PutInto', 'GetFrom'):
        # candidate bodies: the SerializeHelper free functions (packet
        # structs) and the KSerializer::Put/Get<T> template methods
        # (element/nested data structs use the template form).
        cands = []
        for m in re.finditer(
            r'SerializeHelper::%s\(KSerializer \*ks, (?:const )?%s \*obj\)\s*\{(.*?)\n\}'
            % (kind, struct), src, re.S):
            cands.append(m.group(1))
        tkind = 'Put' if kind == 'PutInto' else 'Get'
        for m in re.finditer(
            r'KSerializer::%s<%s>\(KSerializer \*(?:this|ks),[^)]*\)\s*\{(.*?)\n\}'
            % (tkind, struct), src, re.S):
            cands.append(m.group(1))
        if not cands:
            out[kind] = None
            continue
        # Hex-Rays mislabels some template instantiations (stale IDB type
        # dedup): pick the body whose extracted fields hit our decl most.
        # Ties keep the first candidate (SerializeHelper listed first).
        body = max(cands, key=lambda b: len(
            set(_body_fields(b, struct)) & decl))
        out[kind] = _body_fields(body, struct)
    return out['PutInto'], out['GetFrom']


def our_alias(struct):
    """`using X = Y;` in our headers -> Y (e.g. KPacketOK aliases)"""
    for path in DECLS:
        try:
            txt = _read(path)
        except OSError:
            continue
        m = re.search(r'using\s+%s\s*=\s*(\w+)\s*;' % struct, txt)
        if m:
            return m.group(1)
    return None


def our_funcs(struct):
    alias = our_alias(struct)
    if alias:
        return our_funcs(alias)
    put = gett = None
    for path in SRCS:
        try:
            src = _read(path)
        except OSError:
            continue
        for kind, pat in (
            ('PUT', r'SERIALIZE_DEFINE_PUT\(\s*%s\s*, obj, ks \)\s*\{(.*?)\n\}' % struct),
            ('GET', r'SERIALIZE_DEFINE_GET\(\s*%s\s*, obj, ks \)\s*\{(.*?)\n\}' % struct),
        ):
            m = re.search(pat, src, re.S)
            if m:
                decl = set(decl_fields(struct) or [])
                fields = []
                for tok in re.findall(
                        r'obj\.\s*((?:m_)?\w+(?:\.m_\w+)*)', m.group(1)):
                    base = tok.split('.')[0]
                    if (base.startswith('m_') or base in decl) \
                            and tok not in fields:
                        fields.append(tok)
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
    def cmp_dir(label, exe_seq, our_seq):
        if exe_seq is None or our_seq is None:
            return None
        exe_seq, our_flat = flatten_pair(exe_seq, our_seq)
        # stale-IDB tail: compare prefix, then count-only for the tail
        if exe_seq and isinstance(exe_seq[-1], str) \
                and exe_seq[-1].startswith('__TAIL_'):
            n = int(exe_seq[-1].split('_')[3])
            head = exe_seq[:-1]
            if our_flat[:len(head)] != head:
                return '%s  exe != our (head)\n       exe: %s\n       our: %s' % (
                    label, head, our_flat)
            if len(our_flat) != len(head) + n:
                return '%s  tail count: exe %d vs our %d extra\n'                        '       exe: %s\n       our: %s' % (
                           label, n, len(our_flat) - len(head),
                           exe_seq, our_flat)
            return None
        if exe_seq != (our_flat if label.startswith('REQ')
                       else our_flat[:len(exe_seq)]):
            return '%s  exe != our\n       exe: %s\n       our: %s' % (
                label, exe_seq, our_flat)
        return None

    p1 = cmp_dir('REQ', e_put, o_get)
    p2 = cmp_dir('ACK', e_get, o_put)
    if p1:
        problems.append(p1)
    if p2:
        problems.append(p2)
    if problems:
        return 'MISMATCH', struct, problems
    return 'OK', struct, None


def main():
    args = [a for a in sys.argv[1:] if not a.startswith('--')]
    if not args and '--a1' in sys.argv:
        structs = A1_STRUCTS
    elif not args or args[0] == '--all':
        structs = discover_all()
    else:
        structs = args
    bad = 0
    for s in structs:
        status, name, probs = audit(s)
        if status in ('OK', 'N/A'):
            print('%-8s %s' % (status, name))
        elif status in ('MISSING-IN-EXE', 'MISSING-IN-OURS') \
                and name in VERIFIED_MISSING:
            print('VERIFIED %s' % name)
            print('         (%s)' % VERIFIED_MISSING[name])
        elif status.startswith('MISSING'):
            print('%-8s %s' % (status, name))
        elif name in TRIAGED:
            print('TRIAGED  %s' % name)
            if '--verbose' in sys.argv:
                print('         (%s)' % TRIAGED[name])
                for p in probs:
                    for line in p.splitlines():
                        print('    %s' % line)
            else:
                print('         (%s)' % TRIAGED[name])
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
