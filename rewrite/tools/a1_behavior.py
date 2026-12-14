#!/usr/bin/env python3
"""A1 behavior layer — per-REQ error-code parity.

Truth axis:
  * original server handlers: `IMPL_ON_FUNC( EGS_*_REQ )` in
    KncWX2Server/GameServer/*.cpp, flag-resolved with the same TW flag
    set gen_phase3 uses (server build = TW SERVICE flags, so `#ifdef`
    gates that are off in the shipped build vanish before extraction);
  * our rewrite: session.cpp dispatch cases (+ `Handle*` bodies they
    call, + inline `reply(...)`/`iOK` locals).

Per REQ (both sides present, not an A1 stub) it compares the SET of
NetError codes each side can put into the ACK's m_iOK:

  EXTRA    we return a code the original handler can never produce
           -> real divergence, fix our side (source/exe = truth)
  MISSING  the original handler has a direct code we never return
           -> triage (flag-off already resolved; DB-async collapse;
              documented simplification -> TRIAGED with a reason)
  STATE    original is state-gated (VERIFY_STATE* macro ->
           ACK ERR_WRONG_STATE_00 on mismatch, silent drop only for the
           repeat-filter) while we never send that code
  ORDER    shared codes appear in a different first-appearance sequence
           (gate-order smell; secondary warning)
  UNKNOWN  a numeric literal on our side that is not a NetError ordinal
           (typo / invented code)

A1 stubs (TryA1StubAck switch + kStubOk table) are counted as STUB and
skipped: fixed-success replies are the documented Tier A-F decision.

NetError ordinals come from Common/Neterror/NetError_def_TW.h (plain
enum: value = position, NET_OK = 0).

Usage:
  a1_behavior.py            (full report)
  a1_behavior.py EGS_X_REQ  (one handler, verbose)
"""
import glob
import os
import re
import sys

import a1_audit as A1  # import-safe: main() is __main__-guarded

ROOT = A1.REPO
TW_ERR = os.path.join(ROOT, 'KncWX2Server/Common/Neterror/NetError_def_TW.h')
GS_GLOB = os.path.join(ROOT, 'KncWX2Server/GameServer/*.cpp')
OUR_CPP = os.path.join(ROOT, 'rewrite/server/session.cpp')
OUR_GLOB = os.path.join(ROOT, 'rewrite/server/*.cpp')

_G3 = A1._G3

# ---------------------------------------------------------------- triage
# per-(REQ, code) accepted divergences with a written reason.  A code is
# only accepted when the gate is provably unreachable (feature/data not
# loaded in this build) or is a documented substitute for a manager-layer
# path -- never to hide a behavioural difference we could fix.
TRIAGED = {}         # missing side: (req, code) -> reason
TRIAGED_EXTRA = {}   # extra side:   (req, code) -> reason
# NO-SOURCE REQs the original also never answers
NO_SOURCE_OK = {
    'EGS_CHANGE_DUNGEON_DIFFICULTY_REQ':
        'original has no handler either (commented-out case, '
        'GSUserGameCommon.cpp:2724)',
}


def _tri(store, reqs, codes, why):
    for r in reqs:
        for c in codes:
            store[('EGS_%s_REQ' % r, c)] = why


_LOCK = ('inventory-lock feature absent in our build (D12-5): no lock '
         'API call sites anywhere, gate unreachable')
_GUEST = 'guest/admin mode not implemented (locked island)'
_SYSVAL = ('GameSysVal table not loaded -- the TW event table never opens '
           '(session.cpp:7296), IsBlockPersonalTrade unreachable')
_ABUSER = 'KUserAbuserManager trade-block lists not implemented'
_GROUP = 'single server group -- cross-group checks unreachable'
_SPIRIT = 'dungeon spirit (CheckingSpirit) data not loaded'
_REQITEM = 'dungeon require-item table not loaded'
_LIMIT = 'dungeon play-limit table not loaded'
_CLEARCHAIN = 'dungeon require-chain (GetRequireDungeonID) data not loaded'
_MAPGATE = 'CXSLMapData dungeon-gate/map registry not loaded'
_GUESTLOCK = _GUEST

_tri(TRIAGED, [
    'DELETE_ITEM', 'ENCHANT_ITEM', 'IDENTIFY_ITEM', 'ITEM_EVALUATE',
    'REPAIR_ITEM', 'RESTORE_ITEM_EVALUATE', 'RESTORE_ITEM', 'SEAL_ITEM',
    'UNSEAL_ITEM', 'SOCKET_ITEM', 'APPROVE_TRADE', 'REQUEST_TRADE',
    'UPDATE_TRADE_ED', 'UPDATE_TRADE_ITEM', 'USE_ITEM_IN_INVENTORY',
    'SOCKET_EXPAND_ITEM', 'USE_QUICK_SLOT',
], ['ERR_INVENTORY_LOCK_00'], _LOCK)

_tri(TRIAGED, [
    'CREATE_ROOM', 'CREATE_TUTORIAL_ROOM', 'JOIN_ROOM',
    'PARTY_CHANGE_READY', 'PARTY_GAME_START',
], ['ERR_GUEST_USER_02'], _GUEST)
_tri(TRIAGED, [
    'PARTY_CHANGE_DUNGEON', 'PARTY_CHANGE_READY', 'PARTY_GAME_START',
    'REQUEST_TRADE', 'USE_ITEM_IN_INVENTORY',
], ['ERR_GUEST_USER_00'], _GUEST)

_tri(TRIAGED, ['REQUEST_TRADE', 'UPDATE_TRADE_ED', 'UPDATE_TRADE_ITEM'],
     ['ERR_BLOCK_TRADE_00'], _SYSVAL)
_tri(TRIAGED, ['REQUEST_TRADE', 'UPDATE_TRADE_ED', 'UPDATE_TRADE_ITEM'],
     ['ERR_BLOCK_TRADE_07', 'ERR_TRADE_BLOCK_UNIT_02'], _ABUSER)
_tri(TRIAGED, ['REQUEST_TRADE'], ['ERR_DIF_SERVER_GROUP_00'], _GROUP)
_tri(TRIAGED, ['ENTRY_POINT_CHECK_NICK_NAME'],
     ['ERR_HERO_PVP_USER_LIST_01'], _GROUP)
_tri(TRIAGED, ['PARTY_CHANGE_CHECK_MIN_LEVEL'],
     ['ERR_CHANGE_PARTY_MIN_LEVEL_CHECK_FAILE'],
     'P5 documented deviation: dungeon min-level table not loaded, '
     'check skipped')
_tri(TRIAGED, ['JOIN_ROOM'], ['ERR_ROOM_53'],
     'no official-PVP room list in our build')
_tri(TRIAGED, ['INVITE_PVP_ROOM'], ['ERR_ROOM_16'],
     'single-process room registry -- room-list info can never desync')
_tri(TRIAGED, ['CHANGE_READY'], ['ERR_ROOM_31'],
     'our state machine ties S_ROOM to an assigned room; the '
     'RoomUID==0 anomaly path is unreachable')
_tri(TRIAGED, ['CREATE_UNIT'], ['ERR_CREATE_UNIT_08'],
     'CXSLStringFilter nickname wordlist data not loaded')
_tri(TRIAGED, ['STATE_CHANGE_SERVER_SELECT'], ['ERR_HACK_USER_02'],
     'GameSysVal IsOnDisagreeHackUserFunc not loaded and the session '
     'does not track m_cHackingUserType')
_tri(TRIAGED, ['SELECT_UNIT'], ['ERR_VERIFY_21'],
     'second-security feature absent (unused TW; flag off -- the gate is '
     'dead in the original build too)')
_tri(TRIAGED, ['SOCKET_EXPAND_ITEM'], ['ERR_FIELD_BOSS_11'],
     'pc-bang gate has no model in our build (D12-5 pass, noted in the '
     'handler)')
_tri(TRIAGED, ['USE_QUICK_SLOT'],
     ['ERR_ITEM_09', 'ERR_USE_ITEM_IN_QUICKSLOT_00'],
     'henir challenge mode absent / item SpecialAbility (summon) data '
     'not loaded')
_tri(TRIAGED, ['USE_ITEM_IN_INVENTORY'],
     ['ERR_USE_ITEM_IN_INVENTORY_05', 'ERR_USE_ITEM_IN_INVENTORY_06',
      'ERR_USE_ITEM_IN_INVENTORY_07', 'ERR_USE_ITEM_IN_INVENTORY_08'],
     'village/cobo/buff feature data not loaded (CheckEnterTheVillage, '
     'COBO ticket cost, KUserBuffManager)')
_tri(TRIAGED, ['USE_ITEM_IN_INVENTORY'],
     ['ERR_GUILD_19', 'ERR_GUILD_SKILL_15', 'ERR_GUILD_SKILL_17'],
     'guild island lock')
_tri(TRIAGED, ['USE_ITEM_IN_INVENTORY'], ['ERR_SKILL_NOTE_06'],
     'skill-note feature island lock')
_tri(TRIAGED, ['USE_ITEM_IN_INVENTORY'], ['ERR_PERSONAL_SHOP_57'],
     'personal shop island lock')
_tri(TRIAGED, ['USE_ITEM_IN_INVENTORY'],
     ['ERR_BUY_CASH_ITEM_32', 'ERR_BUY_CASH_ITEM_19'],
     'cash shop island lock')
_tri(TRIAGED, ['USE_ITEM_IN_INVENTORY'], ['ERR_TITLE_05'],
     'title island lock (D10-2)')
_tri(TRIAGED, ['QUICK_START_DUNGEON_GAME'],
     ['ERR_MATCH_MAKING_23', 'ERR_AUTO_PARTY_07', 'ERR_AUTO_PARTY_08',
      'ERR_BATTLEFIELD_08'],
     'matchmaking/auto-party/battlefield islands + indirect GetLastError')
_tri(TRIAGED, ['INVITE_PARTY'], ['ERR_PARTY_09'],
     'SiKPartyListManager dynamic host-condition codes '
     '(indirect GetLastError)')
_tri(TRIAGED, ['PARTY_CHANGE_DUNGEON', 'PARTY_CHANGE_READY',
               'PARTY_GAME_START'],
     ['ERR_ROOM_27'], _SPIRIT)
_tri(TRIAGED, ['PARTY_CHANGE_DUNGEON', 'PARTY_CHANGE_READY',
               'PARTY_GAME_START'],
     ['ERR_DUNGEON_REQUIRE_ITEM_00'], _REQITEM)
_tri(TRIAGED, ['PARTY_CHANGE_READY'], ['ERR_DUNGEON_ENTER_LIMIT_00'],
     _LIMIT)
_tri(TRIAGED, ['PARTY_CHANGE_DUNGEON', 'PARTY_GAME_START'],
     ['ERR_ROOM_06'], _CLEARCHAIN)
_tri(TRIAGED, ['PARTY_CHANGE_READY', 'PARTY_GAME_START'],
     ['ERR_PARTY_20', 'ERR_PARTY_29'], _MAPGATE)
_tri(TRIAGED, ['PARTY_GAME_START'], ['ERR_PARTY_46'],
     'dungeon fixed-member table not loaded')
_tri(TRIAGED, ['PARTY_GAME_START'], ['ERR_WORLD_MISSION_02'],
     'world-mission manager absent (island lock)')
_tri(TRIAGED, ['PARTY_CHANGE_DUNGEON'],
     ['ERR_CHANGE_DUNGEON_MAP_FAILE'],
     'P5 documented deviation: dungeon min-level check skipped')

# extra-side substitutes (manager-layer paths our in-process build must
# cover itself)
_tri(TRIAGED_EXTRA, ['APPROVE_TRADE'], ['ERR_TRADE_00'],
     'original forwards to KTradeManager (no ACK without a session); '
     'our in-process trade needs the guard')
_tri(TRIAGED_EXTRA, ['PARTY_LIMIT_LEVEL'], ['ERR_PARTY_26'],
     'CHANNEL_PARTY build compiles out the manager call (log-only '
     'path); our P5 host gate is the substitute')
_tri(TRIAGED_EXTRA, ['SOCKET_EXPAND_ITEM'], ['ERR_UNKNOWN'],
     'our DB-inventory-load failure path; the original inventory is '
     'always resident')


def _read(path, enc='utf-8'):
    with open(path, 'rb') as f:
        return f.read().decode(enc, errors='replace')


def load_neterrors():
    """TW NetError enum -> (sym->val, val->sym). Plain enum: position."""
    txt = _read(TW_ERR, 'latin1')
    i, j = txt.find('{'), txt.find('}', txt.find('{'))
    body = txt[i + 1:j]
    sym2val, val = {}, 0
    for line in body.splitlines():
        line = line.split('//')[0].strip()
        m = re.match(r'(\w+)\s*(?:=\s*(\d+))?\s*,?$', line)
        if not m:
            continue
        if m.group(2) is not None:
            val = int(m.group(2))
        sym2val.setdefault(m.group(1), val)
        val += 1
    return sym2val, {v: k for k, v in sym2val.items()}


# ---------------------------------------------------------------- source

_OUR_CONSTS = None


def _our_consts():
    """named iOK constants on our side (P4_ERR_ROOM_46 = 46,
    ERR_CREATE_UNIT_03_P3 = 28, ...): uppercase enum entries (line-
    anchored so expressions like `ack.m_iOK = 1;` never match), plus
    #define / constexpr."""
    global _OUR_CONSTS
    if _OUR_CONSTS is None:
        out = {}
        for pattern in (os.path.join(ROOT, 'rewrite/server/*.h'),
                        os.path.join(ROOT, 'rewrite/server/*.cpp')):
            for path in sorted(glob.glob(pattern)):
                txt = _read(path)
                for rx in (r'#\s*define\s+([A-Z][A-Z0-9_]+)\s+(\d+)\b',
                           r'constexpr\s+\w+\s+([A-Z][A-Z0-9_]+)\s*=\s*(\d+)',
                           r'^\s*([A-Z][A-Z0-9_]{2,})\s*=\s*(\d+)\s*,?\s*(?://.*)?$'):
                    for m in re.finditer(rx, txt, re.M):
                        out.setdefault(m.group(1), int(m.group(2)))
        _OUR_CONSTS = out
    return _OUR_CONSTS


def source_handlers():
    """EGS_*_REQ -> dict(direct=[sym...ordered], indirect=bool,
    seterr=[sym...], state=bool, relay=bool, file=...) from the original
    GS code."""
    out = {}
    for path in sorted(glob.glob(GS_GLOB)):
        raw = _read(path, 'latin1')
        txt = _G3.strip_line_comments(_G3.strip_block_comments(raw))
        txt = _G3.resolve_ifdefs(txt, set(_G3.FLAGS))
        # IMPL_ON_FUNC( EGS_X_REQ ), IMPL_ON_FUNC_NOPARAM( ... ), and
        # two-arg _IMPL_ON_FUNC( EGS_X_REQ, KEGS_X_REQ ) alias form
        for m in re.finditer(
                r'IMPL_ON_FUNC(?:_NOPARAM)?\(\s*(EGS_\w+_REQ)\s*'
                r'(?:,[^)]*)?\)', txt):
            req = m.group(1)
            i = txt.find('{', m.end())
            if i < 0:
                continue
            body = A1._brace_block(txt, i)
            if body is None:
                continue
            direct = []
            for sm in re.finditer(r'm_iOK\s*=\s*NetError::(\w+)', body):
                if sm.group(1) == 'GetLastError':
                    continue  # indirect: handled via rec['indirect']
                if sm.group(1) not in direct:
                    direct.append(sm.group(1))
            seterr = []
            for sm in re.finditer(
                    r'SET_ERROR\(\s*(?:NetError::)?(\w+)\s*\)', body):
                if sm.group(1) not in seterr:
                    seterr.append(sm.group(1))
            # every VERIFY_STATE* gate form: bare VERIFY_STATE(...),
            # VERIFY_STATE_{REPEAT,WARN}[_WARN]_FILTER, VERIFY_STATE_ACK
            # (the GSUserField #else branch), and the leading-underscore
            # _VERIFY_STATE_REPEAT_FILTER(cerr, ...) variant (15 sites in
            # Dungeon/Guild/RoomCommon).  The lookbehind rejects the
            # guild-only REMOVE_VERIFY_STATE* gate-removal macro.
            st_re = re.compile(r'(?<![A-Za-z0-9_])_?VERIFY_STATE\w*')
            states = None
            for sm in st_re.finditer(body):
                g = re.search(r'\(\s*\d+\s*,([^)]*)\)',
                              body[sm.end():sm.end() + 300])
                if not g:
                    continue
                toks = set()
                for t in g.group(1).split(','):
                    t = t.strip().split('::')[-1]
                    t = re.sub(r'^S_', '', t)
                    if t:
                        toks.add(t)
                if toks:
                    states = (states or set()) | toks
            rec = {
                'direct': direct,
                'indirect': 'NetError::GetLastError' in body,
                'seterr': seterr,
                'state': bool(st_re.search(body)),
                # session-state set the original gate accepts (normalized:
                # no S_ prefix).  Duplicate guarded definitions: last wins
                # -- vcxproj compile truth (e.g. INVITE_PARTY lives in
                # GSUserParty.cpp only; GSUserNewParty.cpp is not built).
                'states': frozenset(states) if states else None,
                # pure forwarder: real gates live in the room-side ERM
                # handler (single-process collapse puts them in ours)
                'relay': (not direct and 'SendToCnRoom' in body),
                # any delegation: GetLastError callees, room/center
                # forwards -- codes we return may come from the callee
                # source the handler body does not name
                'delegates': ('NetError::GetLastError' in body
                              or 'SendToCnRoom' in body
                              or 'SendToCenter' in body
                              or 'SendToGlobal' in body
                              # On* helpers (OnConnectReq, ...) fill the
                              # ACK inside the callee
                              or re.search(r'\bOn[A-Z]\w+\s*\(', body)
                              is not None
                              # manager singletons (party etc.) send the
                              # ACK from inside the called method
                              or re.search(r'\bSiK\w+\(', body) is not None),
                'file': os.path.basename(path),
            }
            if req in out:  # duplicate guarded definitions: union
                old = out[req]
                rec['direct'] = list(dict.fromkeys(old['direct'] +
                                                   rec['direct']))
                rec['seterr'] = list(dict.fromkeys(old['seterr'] +
                                                   rec['seterr']))
                rec['indirect'] = old['indirect'] or rec['indirect']
                rec['state'] = old['state'] or rec['state']
                rec['relay'] = old['relay'] or rec['relay']
            out[req] = rec
    return out


# ----------------------------------------------------------------- ours

def _case_bodies(txt, start, end):
    """{req: body} for `case EGS_*_REQ:` labels in [start, end).
    Each region runs to the next depth-0 `case`/`default:` label or the
    block's own closing brace; a region with no statement (fallthrough
    labels like `case A:` immediately followed by `case B:`) extends
    into the following regions so shared handler bodies are captured
    for every label."""
    labels = []
    for m in re.finditer(r'case\s+(EGS_\w+_REQ)\s*:', txt[start:end]):
        pos = start + m.end()
        depth, opened, j = 0, False, pos
        while j < end:
            if depth == 0 and (txt.startswith('case ', j)
                               or txt.startswith('default:', j)):
                break
            c = txt[j]
            if c == '{':
                depth += 1
                opened = True
            elif c == '}':
                depth -= 1
                if depth == 0 and opened:
                    break
                if depth < 0:
                    break
            j += 1
        labels.append((m.group(1), pos, j))

    def has_stmt(region):
        region = re.sub(r'/\*.*?\*/', ' ', region, flags=re.S)
        region = re.sub(r'//[^\n]*', ' ', region)
        return ';' in region

    out = {}
    for i, (req, pos, stop) in enumerate(labels):
        body_end = stop
        while not has_stmt(txt[pos:body_end]) and i + 1 < len(labels):
            i += 1
            body_end = labels[i][2]
        out[req] = txt[pos:body_end]
    return out


def our_handlers():
    """REQ -> dict(codes=[int...ordered], state=bool, stub=bool,
    via=[Handle names]) from session.cpp."""
    txt = _read(OUR_CPP)
    tstart = txt.find('bool Session::TryA1StubAck')
    dstart = txt.find('void Session::Dispatch')
    if tstart < 0 or dstart < 0:
        raise SystemExit('session.cpp anchors not found')

    stubbed = set(_case_bodies(txt, tstart, dstart))
    for m in re.finditer(r'\{\s*(EGS_\w+_REQ)\s*,', txt[tstart:dstart]):
        stubbed.add(m.group(1))

    # Handle* function bodies (may live in any rewrite/server/*.cpp),
    # plus non-Handle helpers (PartyGameStartCommon(ev, ...) etc.) keyed
    # by their full name
    handles = {}
    for path in sorted(glob.glob(OUR_GLOB)):
        htxt = _read(path)
        for m in re.finditer(
                r'(?:void|bool)\s+Session::Handle(\w+)\s*\([^)]*\)\s*\{',
                htxt):
            body = A1._brace_block(htxt, m.end() - 1)
            if body:
                handles.setdefault(m.group(1), body)
        for m in re.finditer(
                r'(?:void|bool)\s+Session::(?!Handle)(\w+)\s*\([^)]*\)\s*\{',
                htxt):
            body = A1._brace_block(htxt, m.end() - 1)
            if body:
                handles.setdefault(m.group(1), body)

    # scan only the Dispatch switch: WrongStateAckFor() (after CheckState)
    # also has `case EGS_*_REQ:` labels and must not overwrite the bodies
    wstart = txt.find('static unsigned short WrongStateAckFor')
    cases = _case_bodies(txt, dstart, wstart if wstart > 0 else len(txt))
    out = {}
    for req, body in cases.items():
        via = re.findall(r'Handle(\w+)\s*\(\s*ev\s*\)', body)
        # state/room gates: called as CheckState("X", {…}) / RoomGate(…)
        via += re.findall(r'(?:CheckState|RoomGate)(?=\s*\()', body)
        # follow nested helpers transitively (HandleX -> …Common(ev, …))
        full = body
        seen, queue, followed = set(), list(via), []
        while queue:
            h = queue.pop(0)
            if h in seen:
                continue
            seen.add(h)
            b = handles.get(h)
            if b is None:
                continue
            full += '\n' + b
            for c in re.findall(
                    r'(?<![\w:.])([A-Za-z_]\w*)\s*\(\s*ev\s*[,)]', b):
                key = c[6:] if c.startswith('Handle') else c
                if key not in seen:
                    queue.append(key)
                    if not c.startswith('Handle'):
                        followed.append(key)
            for c in re.findall(r'(?:CheckState|RoomGate)(?=\s*\()', b):
                if c not in seen:
                    queue.append(c)
                    followed.append(c)
        via = list(dict.fromkeys(via + followed))
        codes, seen = [], set()

        def take(n):
            n = int(n)
            if n not in seen:
                seen.add(n)
                codes.append(n)

        consts = _our_consts()
        full = re.sub(r'/\*.*?\*/', ' ', full, flags=re.S)  # keep // lines

        def rhs_codes(rhs):
            """literal/const/ternary-branch codes of an iOK RHS."""
            rhs = rhs.strip()
            if re.fullmatch(r'\d+', rhs):
                take(rhs)
                return
            if re.fullmatch(r'\w+', rhs):
                if rhs in consts:
                    take(consts[rhs])
                else:                   # local variable: resolve below
                    varnames.add(rhs)
                return
            if '?' in rhs:
                after = rhs.split('?', 1)[1]
                # drop comparison operands (`err == 26`) so only branch
                # results remain
                after = re.sub(r'(==|!=|<=|>=|<|>)\s*\w+', ' ', after)
                for tok in re.findall(r'\b\w+\b', after):
                    if re.fullmatch(r'\d+', tok):
                        take(tok)
                    elif tok in consts:
                        take(consts[tok])
                    else:
                        varnames.add(tok)

        varnames = set()
        for sm in re.finditer(r'm_iOK\s*=\s*([^;]+);', full):
            rhs_codes(sm.group(1))
        # resolve tracked variables to their literal assignments
        for var in sorted(varnames):
            for am in re.finditer(
                    r'(?<![\w.])%s\s*=\s*(\d+)\b' % re.escape(var), full):
                take(am.group(1))
                break
        for sm in re.finditer(r'\b(?:reply\w*|sendAck)\s*\(\s*([^,)]*)',
                              full):
            arg = sm.group(1).strip()
            if re.fullmatch(r'\d+', arg):
                take(arg)
            elif '?' in arg:
                after = arg.split('?', 1)[1]
                for tok in re.findall(r'\b\w+\b', after):
                    if re.fullmatch(r'\d+', tok):
                        take(tok)
                    elif tok in consts:
                        take(consts[tok])
            elif re.fullmatch(r'\w+', arg) and arg in consts:
                take(consts[arg])
        for sm in re.finditer(r'(?<!m_)\biOK\s*=\s*(\d+)', full):
            take(sm.group(1))
        # gate-set axis (STATE v2): the session-state set(s) our
        # CheckState calls accept (normalized, no GS_S_ prefix).  A
        # CheckState guarded by `ev.m_usEventID == EGS_OTHER_REQ &&`
        # (HandleChannelList's entry-point split) does not apply to this
        # req and is skipped.
        our_sets = set()
        for sm in re.finditer(r'CheckState\(\s*"[^"]+"\s*,\s*\{([^}]*)\}',
                              full):
            pre = full[max(0, sm.start() - 160):sm.start()]
            gm = re.search(r'm_usEventID\s*==\s*(EGS_\w+)', pre)
            if gm and gm.group(1) != req:
                continue
            toks = set()
            for t in sm.group(1).split(','):
                t = re.sub(r'^GS_S_', '', t.strip())
                if t:
                    toks.add(t)
            if toks:
                our_sets |= toks
        out[req] = {
            'codes': codes,
            'state': bool(re.search(
                r'\bm_state\s*!=|requireState|CheckState\s*\(|RoomGate\s*\(',
                full)),
            'states': frozenset(our_sets) if our_sets else None,
            'via': via,
        }
    for req in stubbed:
        out.setdefault(req, {'codes': [0], 'state': False, 'via': [],
                             'states': None, 'stub': True})
        out[req]['stub'] = True
    return out


# ---------------------------------------------------------------- report

def main():
    sym2val, val2sym = load_neterrors()
    src = source_handlers()
    ours = our_handlers()

    counts = {'OK': 0, 'EXTRA': 0, 'MISSING': 0, 'ORDER': 0, 'STATE': 0,
              'SET': 0, 'STUB': 0, 'NO-SOURCE': 0, 'NO-OURS': 0,
              'UNKNOWN': 0}
    problems = []

    def sym(n):
        return val2sym.get(n, None)

    for req in sorted(set(src) | set(ours)):
        s, o = src.get(req), ours.get(req)
        if o is None:
            counts['NO-OURS'] += 1
            continue
        if o.get('stub'):
            counts['STUB'] += 1
            continue
        if s is None:
            if req in NO_SOURCE_OK:
                print('OK   %s: NO-SOURCE(expected: %s)'
                      % (req, NO_SOURCE_OK[req]))
                counts['OK'] += 1
                continue
            counts['NO-SOURCE'] += 1
            problems.append('NO-SOURCE  %s (our codes=%r)'
                            % (req, o['codes']))
            continue

        # our numeric codes -> symbols
        our_syms, unknown = [], []
        for n in o['codes']:
            if n == 0:
                continue
            sm = sym(n)
            if sm is None:
                unknown.append(n)
            elif sm not in our_syms:
                our_syms.append(sm)

        # original possible codes (direct, +seterr when GetLastError used,
        # +state gate code)
        src_syms = [x for x in s['direct'] if x != 'NET_OK']
        if s['indirect']:
            for x in s['seterr']:
                if x not in src_syms:
                    src_syms.append(x)
        state_gate = s['state']
        if state_gate and 'ERR_WRONG_STATE_00' not in src_syms:
            src_syms.append('ERR_WRONG_STATE_00')

        extra = [x for x in our_syms
                 if x not in s['direct'] and x not in s['seterr']
                 and not (x == 'ERR_WRONG_STATE_00' and state_gate)]
        if s.get('delegates'):
            extra_strict = []
        else:
            extra_strict = [x for x in extra
                            if (req, x) not in TRIAGED_EXTRA]
        missing_all = [x for x in src_syms if x not in our_syms
                       and x != 'ERR_WRONG_STATE_00']
        missing = [x for x in missing_all if (req, x) not in TRIAGED]
        missing_tri = [x for x in missing_all if (req, x) in TRIAGED]
        extra_tri = [x for x in extra
                     if (req, x) in TRIAGED_EXTRA]
        state_miss = state_gate and 'ERR_WRONG_STATE_00' not in our_syms

        # gate-set axis (STATE v2): both sides gate -> the accepted
        # state sets must match the original exactly; we gate where the
        # source has no gate -> unsourced 531s.  Source-gates-but-we-
        # don't is owned by the STATE axis above (no 531 in our codes).
        set_bad = None
        sst, ost = s.get('states'), o.get('states')
        if ost and sst is None:
            set_bad = ('SET extra gate ours=%s src=none'
                       % sorted(ost))
        elif sst and ost and sst != ost:
            set_bad = 'SET mismatch src=%s ours=%s' % (
                sorted(sst), sorted(ost))

        # gate-order smell: first-appearance sequence of shared codes
        # (the framework's wrong-state reply is positionless: our CheckState
        # body is appended after the handler, so exclude it from ordering)
        shared = [x for x in our_syms if x in src_syms
                  and x != 'ERR_WRONG_STATE_00']
        our_seq = [x for x in our_syms if x in shared]
        src_seq = [x for x in src_syms if x in shared]
        order_bad = our_seq != src_seq and len(shared) >= 2

        notes = []
        if unknown:
            counts['UNKNOWN'] += 1
            notes.append('UNKNOWN-CODE %r (not a NetError ordinal)' %
                         unknown)
        if extra_strict:
            counts['EXTRA'] += 1
            notes.append('EXTRA %s' % extra_strict)
        elif extra_tri:
            notes.append('EXTRA(triaged: %s) %s' %
                         ('; '.join(sorted({TRIAGED_EXTRA[(req, x)]
                                            for x in extra_tri})),
                          extra_tri))
        elif extra:
            notes.append('EXTRA(delegated-src: %s)' % extra)
        if missing:
            counts['MISSING'] += 1
            notes.append('MISSING %s%s' %
                         (missing,
                          ' [indirect GetLastError]' if s['indirect']
                          else ''))
        if missing_tri:
            notes.append('MISSING(triaged: %s) %s' %
                         ('; '.join(sorted({TRIAGED[(req, x)]
                                            for x in missing_tri})),
                          missing_tri))
        if state_miss:
            counts['STATE'] += 1
            notes.append('STATE no ERR_WRONG_STATE_00 ack'
                         ' (original VERIFY_STATE* sends it; ours: %s)' %
                         ('state-check' if o['state'] else 'no check'))
        if set_bad:
            counts['SET'] += 1
            notes.append(set_bad)
        if order_bad:
            counts['ORDER'] += 1
            notes.append('ORDER ours=%s src=%s' % (our_seq, src_seq))

        serious = (bool(unknown) or bool(extra_strict) or bool(missing)
                   or state_miss or order_bad or bool(set_bad))
        soft_pref = ('EXTRA(triaged', 'EXTRA(delegated', 'EXTRA(unknown',
                     'MISSING(triaged', 'NO-SOURCE', 'STUB', 'note:')
        if notes:
            for n in notes:
                soft = n.startswith(soft_pref)
                print('%-6s %s: %s' %
                      ('OK  ' if soft else ('BAD' if serious else 'OK  '),
                       req, n))
        if not serious:
            counts['OK'] += 1

    for p in problems:
        print(p)
    print('behavior: OK=%(OK)d EXTRA=%(EXTRA)d MISSING=%(MISSING)d '
          'ORDER=%(ORDER)d STATE=%(STATE)d SET=%(SET)d STUB=%(STUB)d '
          'NO-SOURCE=%(NO-SOURCE)d NO-OURS=%(NO-OURS)d '
          'UNKNOWN=%(UNKNOWN)d' % counts)
    bad = (counts['EXTRA'] + counts['MISSING'] + counts['UNKNOWN'] +
           counts['ORDER'] + counts['STATE'] + counts['SET'] +
           counts['NO-SOURCE'])
    print('--- %d source handlers, %d our handlers, %d bad'
          % (len(src), len([v for v in ours.values() if not v.get('stub')]),
             bad))
    return 1 if bad else 0


if __name__ == '__main__':
    if len(sys.argv) > 1:
        # per-REQ verbose mode
        sym2val, val2sym = load_neterrors()
        src, ours = source_handlers(), our_handlers()
        for req in sys.argv[1:]:
            print('==', req)
            print('  src :', src.get(req))
            print('  ours:', ours.get(req))
        sys.exit(0)
    sys.exit(main())
