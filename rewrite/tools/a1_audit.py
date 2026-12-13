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

Type layer (A1c): every field WE declare must also exist in the original
source decl (KncWX2Server/Common/*Packet*.h, flag-resolved with the same
pipeline gen_phase3 used) with the SAME normalized type + array size, in
source order.  The exe body proves which fields / what order; the source
decl proves each field's TYPE (width/signedness/container) -- bool vs int
is 1 vs 4 wire bytes behind an identical field name, invisible to the
order audit.

Usage:
  a1_audit.py <struct> [...]
  a1_audit.py --all        (full surface: every struct with a
                            SERIALIZE_DEFINE on our side, auto-discovered;
                            order + type layers)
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
        m = re.search(r'(?:struct|using)\s+%s\b[^;{]*\{' % struct, txt)
        if m:
            # brace-balanced body (the old `(.*?)\n};` regex spanned
            # past single-line `struct X { ... };` decls into the
            # following structs)
            body = _brace_block(txt, m.end() - 1)
            if body:
                body = body[1:]
                # field names in declaration order: `m_foo;`,
                # `m_foo[ 4 ];`, `m_foo = 0;` (ctor init as last resort)
                # + KServerSetData's lowercase trio.
                fields = re.findall(
                    r'\b(m_\w+|serverSetID|serverSetName|userCountLevel'
                    r'|unitUID)\s*(?:\[\s*[^;\]]*\])?\s*[;=]', body)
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


# ---------------------------------------------------------------- type layer
# Field TYPE truth = the original source headers (the same files the
# gen_phase* scripts generated the wire structs from).  Loaded once,
# flag-resolved through gen_phase3's pipeline for byte-identical semantics.

import os

import gen_phase3 as _G3

REPO = os.path.dirname(os.path.dirname(os.path.dirname(
    os.path.abspath(__file__))))
_SRC_FILES = [
    'KncWX2Server/Common/CommonPacket.h',
    'KncWX2Server/Common/ClientPacket.h',
    'KncWX2Server/Common/ServerPacket.h',
    'KncWX2Server/Common/SystemPacket.h',
    'KncWX2Server/Common/OnlyGlobal/Packet/ClientPacket_Global.h',
    'KncWX2Server/Common/OnlyGlobal/Packet/CommonPacket_Global.h',
    'KncWX2Server/Common/OnlyGlobal/Packet/ServerPacket_Global.h',
    'KncWX2Server/Common/OnlyGlobal/Packet/SystemPacket_Global.h',
    'KncWX2Server/Common/Event.h',
]
# framework envelope: class KEvent in Event.h is the transport wrapper
# (event id + payload buffer), not a wire data struct -- audited by its
# own golden/e2e coverage, skipped here.
_SRC_SKIP = {'KEvent'}
# struct decls with no source counterpart that are triaged by hand
# (empty structs / source uses a different decl form).
VERIFIED_SRCMISS = {}

_SRC = None

_TYPE_CANON = [
    # (pattern on whitespace-stripped text, canonical).  Single pass,
    # longest keys first; both sides funnel through here so e.g. our
    # `unsigned char` and the source's `u_char` land on the same token.
    ('unsigned__int64', 'uint64_t'), ('UINT64', 'uint64_t'),
    ('__int64', 'int64_t'), ('INT64', 'int64_t'), ('UidType', 'int64_t'),
    ('UINT32', 'uint32_t'), ('DWORD', 'uint32_t'), ('u_int', 'uint32_t'),
    ('unsignedint', 'uint32_t'), ('UINT', 'uint32_t'),
    ('UINT16', 'uint16_t'), ('USHORT', 'uint16_t'), ('u_short', 'uint16_t'),
    ('WORD', 'uint16_t'), ('unsignedshort', 'uint16_t'),
    ('UINT8', 'uint8_t'), ('UCHAR', 'uint8_t'), ('u_char', 'uint8_t'),
    ('BYTE', 'uint8_t'), ('unsignedchar', 'uint8_t'),
    ('INT32', 'int32_t'), ('int16_t', 'short'), ('int8_t', 'char'),
    ('BOOL', 'int'), ('unsignedlong', 'uint32_t'),
]
_CANON_RE = re.compile(
    r'(?<!\w)(?:%s)(?!\w)'
    % '|'.join(re.escape(k) for k, _ in sorted(_TYPE_CANON,
                                                key=lambda p: -len(p[0]))))
_CANON_MAP = dict(_TYPE_CANON)


def _norm_type(t):
    t = re.sub(r'\s+', '', t)
    return _CANON_RE.sub(lambda m: _CANON_MAP[m.group(0)], t)


def _wire_name(n):
    if n.startswith('K'):
        return n
    if re.match(r'^(EGS_|ELG_|DBE_|ERM_|KEP|EPM|ECH_|ENX_|E_)', n):
        return 'K' + n
    return n


def _brace_block(text, i):
    depth = 0
    for j in range(i, len(text)):
        if text[j] == '{':
            depth += 1
        elif text[j] == '}':
            depth -= 1
            if depth == 0:
                return text[i:j + 1]
    return None


def _load_source():
    """{wire_name: transformed decl text} + {name: typedef target} from the
    original packet headers (first definition wins)."""
    global _SRC
    if _SRC is not None:
        return _SRC
    decls, tdefs = {}, {}
    for rel in _SRC_FILES:
        try:
            with open(os.path.join(REPO, rel), 'rb') as f:
                text = f.read().decode('euc-kr', errors='replace')
        except OSError:
            continue
        text = _G3.strip_line_comments(_G3.strip_block_comments(text))
        text = _G3.resolve_ifdefs(text, set(_G3.FLAGS))
        for m in re.finditer(r'typedef\s+([\w:<> ]+?)\s+(\w+)\s*;', text):
            tdefs.setdefault(m.group(2), m.group(1).strip())
        for m in re.finditer(r'DECL_(?:DATA|PACKET)\s*\(\s*(\w+)\s*\)', text):
            i = text.find('{', m.end())
            if i < 0:
                continue
            blk = _brace_block(text, i)
            if blk is None:
                continue
            d2, _ = _G3.transform_struct(text[m.start():i] + blk, m.group(1))
            decls.setdefault(_wire_name(m.group(1)), d2)
        # plain `class/struct KFoo ... {` decls (Event.h's KPerformerInfo)
        for m in re.finditer(
                r'(?:^|\n)[ \t]*(?:class|struct)[ \t]+(K\w+)\b[^;{]*\{',
                text):
            name = m.group(1)
            if name in _SRC_SKIP or name in decls:
                continue
            blk = _brace_block(text, text.find('{', m.end() - 1))
            if blk is None:
                continue
            d2, _ = _G3.transform_struct(
                'struct ' + name + ' ' + blk, name)
            decls[name] = d2
    _SRC = (decls, tdefs)
    return _SRC


_FIELD_RE = re.compile(
    r'^(.*?)\s*(\w+)\s*(?:\[\s*([^;\]]*)\s*\])?\s*(?:=[^;]+)?;$')
_FIELD_REJECT = ('public', 'private', 'protected', 'friend', 'enum',
                 'typedef', 'using', 'static', 'return', 'struct', 'class',
                 'union', 'namespace', 'template', 'operator', 'if', 'else',
                 'for', 'while', 'switch', 'case', 'do', 'goto', 'throw',
                 'try', 'catch', 'sizeof', 'new', 'delete')


def _consts_of(body):
    """int constants usable as array bounds: `static const int X = N;`
    and enum entries (with implicit sequencing)."""
    out = {}
    for m in re.finditer(
            r'\bstatic\s+const\s+\w+\s+(\w+)\s*=\s*(\d+)', body):
        out[m.group(1)] = int(m.group(2))
    for m in re.finditer(r'#\s*define\s+(\w+)\s+(\d+)', body):
        out[m.group(1)] = int(m.group(2))
    for em in re.finditer(r'enum\s+\w+\s*\{(.*?)\}', body, re.S):
        seq = 0
        for part in em.group(1).split(','):
            part = part.split('//')[0].strip()
            mm = re.match(r'(\w+)\s*(?:=\s*(\d+))?$', part)
            if mm:
                if mm.group(2) is not None:
                    seq = int(mm.group(2))
                out[mm.group(1)] = seq
                seq += 1
    return out


_GLOBAL_CONSTS = None


def _global_consts():
    """#define / static const ints declared outside any single struct
    body (e.g. CommonPacket.h:6387 `#define EQUIPPED_SKILL_SLOT_COUNT 4`)."""
    global _GLOBAL_CONSTS
    if _GLOBAL_CONSTS is None:
        out = {}
        for path in DECLS:
            try:
                txt = _read(path)
            except OSError:
                continue
            for rx in (r'#\s*define\s+(\w+)\s+(\d+)',
                       r'\bstatic\s+const\s+\w+\s+(\w+)\s*=\s*(\d+)'):
                for m in re.finditer(rx, txt):
                    out.setdefault(m.group(1), int(m.group(2)))
        _GLOBAL_CONSTS = out
    return _GLOBAL_CONSTS


def _parse_body_fields(body):
    """ordered (type, name, array_n) of a struct body (opening '{'
    already stripped).  Brace-depth aware (ctor/method bodies and
    nested types are not top-level fields); merges type/name split
    across lines (`KPcBangReward\\n m_kPcBangReward;`); resolves
    identifier array bounds via _consts_of."""
    consts = _consts_of(body)
    fields = []
    depth = 0
    pending = ''

    def emit(seg):
        # a brace-segment may hold several `;`-terminated statements
        for stmt in seg.split(';'):
            stmt = stmt.strip()
            if not stmt or depth != 0 or '(' in stmt or ')' in stmt \
                    or '->' in stmt:
                continue
            first = re.match(r'\w+', stmt)
            if first and first.group(0) in _FIELD_REJECT:
                continue  # word-boundary: 'double' must not match 'do'
            m = _FIELD_RE.match(stmt + ';')
            if not m:
                continue
            arr = m.group(3)
            if arr is not None:
                arr = arr.strip()
                if arr.isdigit():
                    arr = int(arr)
                elif arr in consts:
                    arr = consts[arr]
                elif arr in _global_consts():
                    arr = _global_consts()[arr]
            fields.append((m.group(1).strip(), m.group(2), arr))

    for ln in body.splitlines():
        s = ln.split('//')[0].strip()
        if not s:
            continue
        if s.startswith(('public:', 'private:', 'protected:', 'signals:',
                         'slots:')):
            pending = ''  # access specifier ends any dangling decl
            continue
        pending = (pending + ' ' + s) if pending else s
        if '{' in pending or '}' in pending:
            # fields may share the line with braces (` int m_iOK; }`):
            # split into text/brace segments and parse each text segment
            # at the depth it occurs at
            for tok in re.split(r'([{}])', pending):
                if tok == '{':
                    depth += 1
                elif tok == '}':
                    depth -= 1
                    if depth < 0:
                        depth = 0
                else:
                    emit(tok)
            pending = ''
            continue
        if not pending.endswith(';'):
            continue  # keep merging continuation lines
        line, pending = pending, ''
        emit(line)
    return fields


def _fields_of_decl(decl_text):
    i = decl_text.find('{')
    if i < 0:
        return None
    body = _brace_block(decl_text, i)
    if body is None:
        return None
    return _parse_body_fields(body[1:])  # drop the struct's own '{'


def _source_fields(name, depth=0):
    decls, tdefs = _load_source()
    if name in decls:
        return _fields_of_decl(decls[name])
    if name in tdefs and depth < 4:
        tgt = tdefs[name]
        if re.fullmatch(r'\w+', tgt) and (tgt in decls or tgt in tdefs):
            return _source_fields(tgt, depth + 1)
        return ('PRIM', tgt)  # typedef bool/int/UidType <packet>
    return None


def _our_fields(name, depth=0):
    alias = our_alias(name)
    if alias and depth < 4:
        return _our_fields(alias, depth + 1)
    for path in DECLS:
        try:
            txt = _read(path)
        except OSError:
            continue
        m = re.search(r'(?:struct|using)\s+%s\b[^;{]*\{' % name, txt)
        if not m:
            continue
        body = _brace_block(txt, m.end() - 1)
        if not body:
            continue
        body = body[1:]
        fields = _parse_body_fields(body)
        # parity with the order layer's name extraction (comment-
        # stripped + deduped so ctor-init/comment mentions don't
        # skew the count; catches decls this parser would drop)
        clean = re.sub(r'//.*', '', body)
        expected = []
        for f in re.findall(
                r'\b(m_\w+|serverSetID|serverSetName|userCountLevel'
                r'|unitUID)\s*(?:\[\s*[^;\]]*\])?\s*[;=]', clean):
            if f not in expected:
                expected.append(f)
        got = [f[1] for f in fields]
        if got != expected:
            return ('PARSE-FAIL', got, expected)
        return fields
    return None


def audit_types(struct):
    """compare our declared field types vs the original source decl."""
    if struct in _SRC_SKIP:
        return 'OK', struct, None
    our = _our_fields(struct)
    if our is None:
        return 'PARSE-FAIL', struct, ['our decl not found']
    if isinstance(our, tuple) and our and our[0] == 'PARSE-FAIL':
        return 'PARSE-FAIL', struct, [
            'field parse mismatch: parsed=%s decl_fields=%s' % (our[1],
                                                                our[2])]
    if not our:
        return 'OK', struct, None  # empty struct: nothing to type-check
    src = _source_fields(struct)
    if src is None:
        return 'SRC-MISSING', struct, None
    problems = []
    if isinstance(src, tuple) and src[0] == 'PRIM':
        if len(our) != 1:
            problems.append('source is typedef %s but we declare %d fields'
                            % (src[1], len(our)))
        elif _norm_type(our[0][0]) != _norm_type(src[1]):
            problems.append('field %s: type %r != source typedef %r'
                            % (our[0][1], our[0][0], src[1]))
        return ('TYPE-MISMATCH', struct, problems) if problems \
            else ('OK', struct, None)
    srcmap = {n: (t, a) for t, n, a in src}
    srcreader = [n for _, n, _ in src]
    for t, n, a in our:
        if n not in srcmap:
            problems.append('field %s (%s) not in source decl' % (n, t))
            continue
        st, sa = srcmap[n]
        if _norm_type(t) != _norm_type(st):
            problems.append('field %s: type %r != source %r'
                            % (n, t, st))
        elif a != sa:
            problems.append('field %s: array[%s] != source array[%s]'
                            % (n, a, sa))
    # NOTE: no decl-order check here -- the wire order comes from the
    # original SERIALIZE_DEFINE_PUT/GET bodies (audited by the order
    # layer against the exe), and those legitimately list fields in a
    # different order than the decl (e.g. KEGS_RESET_SKILL_ACK).
    if problems:
        return 'TYPE-MISMATCH', struct, problems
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
    tcounts = {'OK': 0, 'SRC-MISSING': 0, 'TYPE-MISMATCH': 0,
               'PARSE-FAIL': 0}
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
        # type layer (A1c): independent of the order verdict above
        tstatus, _, tprobs = audit_types(s)
        tcounts[tstatus] = tcounts.get(tstatus, 0) + 1
        if tstatus == 'TYPE-MISMATCH':
            bad += 1
            print('TYPEBAD  %s' % name)
            for p in (tprobs or []):
                print('    %s' % p)
        elif tstatus == 'SRC-MISSING':
            if name in VERIFIED_SRCMISS:
                print('SRCSUB   %s' % name)
                print('         (%s)' % VERIFIED_SRCMISS[name])
            else:
                bad += 1
                print('SRCMISS  %s' % name)
        elif tstatus == 'PARSE-FAIL':
            bad += 1
            print('PARSEFAIL %s' % name)
            for p in (tprobs or []):
                print('    %s' % p)
    print('types: OK=%d SRCMISS=%d TYPEBAD=%d PARSEFAIL=%d'
          % (tcounts.get('OK', 0), tcounts.get('SRC-MISSING', 0),
             tcounts.get('TYPE-MISMATCH', 0), tcounts.get('PARSE-FAIL', 0)))
    print('--- %d structs, %d mismatched' % (len(structs), bad))
    return 1 if bad else 0


if __name__ == '__main__':
    sys.exit(main())
