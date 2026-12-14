# Codec porting notes — original KNCSDK → Linux/g++

Source of truth (untouched): `../KNCSDK/Include/Serializer/`, `../KNCSDK/Include/KncSecurity/`
(vs `Include_2010/` where noted — the 2010 headers are what built the 2014 client).

Ported copies live in `codec/Serializer/` and `codec/KncSecurity/`.

## Deviations (all marked `// PORT:` in the sources)

| # | File(s) | Change | Reason |
|---|---------|--------|--------|
| 1 | `Serializer/BaseTypes.h` | fixed-width typedefs (`DWORD`→`uint32_t`, `INT64`→`int64_t`, …) | Windows LLP64 `unsigned long`=32b; Linux LP64=64b — wire sizes would break |
| 2 | `Serializer/Serializer.cpp` | removed `Put(UINT)/Get(UINT&)` overloads | DWORD==UINT after fix #1 (was distinct types on Windows) |
| 3 | `Serializer/Serializer.cpp` | `wchar_t` put/get = 2-byte UTF-16 unit (was `sizeof(wchar_t)`) | Linux wchar_t=32b; wire = 16b (Windows layout) |
| 4 | `Serializer/Serializer.cpp` | wstring put/get convert UTF-16LE ⇄ wstring (surrogate-aware) | raw copy would emit UTF-32 on Linux; wire = Windows UTF-16LE raw |
| 5 | `Serializer/Serializer.cpp` | `#include <cstring>` for `strlen` | MSVC headers pulled it transitively |
| 6 | `Serializer/SerBuffer.cpp` | `GetReadLenth` → `GetReadLength` (matches `Include_2010`) | typo in old `Include/`; VS2010 tree fixed it |
| 7 | `Serializer/SerBuffer.cpp` | zlib `uLongf` temp for `compress2/uncompress` sizes | `uLong` is 64-bit on Linux; DWORD stays 32-bit on the wire |
| 8 | `Serializer/SerDefs.h` | **customization point rewritten**: `SerializeHelper::Ops<T>` class template; `SERIALIZE_DEFINE_TAG` emits explicit specialization; `SERIALIZE_DECLARE_PUTGET` no-op; `DEFINE_PUT/GET` define `Ops<T>::` members | ISO two-phase lookup: GCC/Clang cannot see free-function overloads declared *after* the `KSerializer` templates (original relied on MSVC instantiation-time lookup). Class-template members resolve at instantiation — standard-conforming, same wire behavior |
| 9 | `Serializer/Serializer.h` | `Put/Get` call `Ops<T>::ComputeTag/PutInto/GetFrom` | part of #8 |
| 10 | `SerVector/SerList/SerDeque/SerPair/SerSet/SerMap.h` | free functions → `Ops<std::…>` partial specializations | part of #8 |
| 11 | `Serializer/SerSet.h` | `#include <iterator>` (matches `Include_2010`) | `std::inserter` |
| 12 | `KncSecurity/SADatabase.h` | `windows.h`/`Thread/Locker.h` → `std::recursive_mutex` + local `KLocker`; `boost::noncopyable` → deleted copy ops | **`recursive` is load-bearing**: original `Insert()` holds the lock and calls `Find()` which locks again — Windows `CRITICAL_SECTION` is re-entrant; plain `std::mutex` dead-locks (verified empirically) |
| 13 | `KncSecurity/ByteStream.h` | `KByteStream(basic_string<byte>&)` → `const&` param | MSVC extension allowed binding rvalues to non-const refs |
| 14 | `KncSecurity/SecureBuffer.cpp` | `unsigned char(i)` functional casts → `(unsigned char)(i)` | GCC rejects multi-word functional casts (MSVC accepts) — same padding bytes on the wire |
| 15 | whole tree | `Byteorder.h` case shim, `ToString.h`/`dbg.hpp`/`boost/random.hpp` shims in `shims/` | Windows/boost dependencies; shims keep macro semantics (`JIF/LIF/START_LOG`) |
| 16 | `Makefile` | cryptopp exclusion list | `fipsalgt.cpp` has `main()`; `3way/rc2/shark` fail on intra-tree header inconsistency (unused ciphers); **`dll.cpp` is REQUIRED** — it defines `CRYPTOPP_MANUALLY_INSTANTIATE_TEMPLATES` and is the explicit-instantiation TU (`iterhash` etc.), matching the original `KncSecurity71.vcproj` (which also compiles dll.cpp) |

## Verified (refvec golden output, 2026-12-11)

- Serializer primitives: BE numbers, `[u32 len][bytes]` strings, wstring = `[u32 BE byteLen][UTF-16LE]`
- KSerBuffer compress: `[u32 BE len][flag][u32 LE originLen][zlib-1]`
- SecureBuffer SPI0: `[SPI u16 LE][Seq u32 LE][IV 8][DES-CBC(payload+RFC2406 pad+padlen)][ICV 10]`, round-trip OK
- SA handshake payload: `[SPI u16 BE][authKey u32len+bytes][cryptoKey u32len+bytes][seq BE][last BE][mask BE]`
- Dead-lock fix #12 verified: `CreateNewSA` completes.

## Build

```
make            # builds libcryptopp.a (original sources in-place), codec, refvec
./build/refvec  # stdout = golden vectors; stderr = STEP trace
```

## Phase 1 — server/testclient (2026-12-11)

New targets: `make server testclient` → `build/rewrite_server`, `build/rewrite_testclient`.

### Event-ID extraction (`tools/gen_event_ids.py` → `server/event_ids.h`)

The `EventID_*.h` files are macro lists expanded inside `enum {…}` wrappers in
`Event.h` (`#define _ENUM(id) id,`). Traps that silently corrupt the IDs:

- **Commented-out `_ENUM` lines** (`//#ifdef … / //#_ENUM(…)`) must be stripped —
  the compiler ignores them; a naive regex counts them and shifts every later ID.
- **Spaced invocation** `_ENUM ( NAME )` (XTRAP entries in `OnlyGlobal/EventID_Client_Global.h`).
- **Substring false-positive**: filtering `#define _ENUM` lines by the substring
  `define` also kills `E_LOCAL_LOG_…_UNDEFINED_…`.
- Each file ends with its END sentinel as a real `_ENUM` entry, then a
  `#ifdef __NEVER_DEFINED_MACRO__ }` block — the `};`/`#undef` are **never
  expanded**; `Event.h` closes each enum itself. The global `OnlyGlobal/*_global.h`
  include sits inside the parent enum (lowercase `global.h` on disk = `*_Global.h`).

**Ground-truth verification**: compiling the original headers through `g++ -E` and
a value-dump TU (exact `Event.h` layout) yields **0 value diffs** vs
`event_ids.h` (3386 enumerators). Key IDs: `E_HEART_BEAT=0`,
`E_ACCEPT_CONNECTION_NOT=1`, `E_SYSTEM_EVENT_ID_END=20`,
`EGS_CONNECT_REQ=26`, `EGS_CONNECT_ACK=27`, `EGS_VERIFY_ACCOUNT_REQ=30`,
`EGS_VERIFY_ACCOUNT_ACK=31`, `EGS_STATE_CHANGE_FIELD_REQ=561`,
`EGS_CLIENT_EVENT_ID_END=1324`, `EVENT_EVENTID_SENTINEL=3385`.

### ODR rule

`SERIALIZE_DEFINE_PUT/GET` **define** symbols — they must live in exactly one
`.cpp` per program (original: `CommonPacket.cpp`/`Event.cpp`). Struct headers may
only carry `SERIALIZE_DEFINE_TAG` (declarations). Our `server/event.cpp` follows
this; a header-only definition breaks the multi-TU link.

### Integration test (both green)

1. `build/rewrite_server --port 9410 --version V4.0313.7 --udp-port 9411 --channel 3`
   (version default in `main.cpp` is the A1 wire truth — the value the
   original x2.exe sends from `Config_HK_SERVICE.lua`, see §A1)
2. `build/rewrite_testclient` → handshake (SPI + SA), client `Insert` regenerates
   its SPI (keys shared — mirrors `X2ServerProtocol/Socket/Session.cpp:523`), server
   decrypts by session SPI (embedded SPI ignored, as `Session.cpp:347` does),
   `E_HEART_BEAT`, `EGS_CONNECT_REQ` → `EGS_CONNECT_ACK {0, 9411, 3}` — **PASS**.
3. Wrong version → `EGS_CONNECT_ACK.iOK = 3` (`ERR_CONNECT_00`) + server logs
   mismatch — **PASS** (client exits non-zero).

## Phase 2 — authentication chain (2026-12-11)

New sources: `server/packets.*` (TWHK wire structs), `server/authdb.*`
(SQLite), `testclient` extended to 6 sub-tests. Vendored SQLite amalgamation
3.38.2 in `third_party/sqlite/` (system has runtime lib only, no headers).

### Wire facts verified against source (all TWHK build flags resolved)

- `KEGS_VERIFY_ACCOUNT_REQ` = `typedef KUserAuthenticateReq` (CommonPacket.h:6593).
  TWHK field order: `bool debugAuth, wstring id, wstring pw, wstring hwid,
  string machineID, int channelRandomKey, char serverSN[12], int channelingCode,
  bool manualLogin` (`SERV_CHECK_MACHINE_LOCALTIME`/`SERV_COUNTRY_TH`/`STEAM`/
  `AERIA` inactive; `SERV_KOG_OTP_VERIFY` active via `SERV_GLOBAL_COMMON`).
- `KEGS_VERIFY_ACCOUNT_ACK` order: `int iOK, KAccountInfo, char hackingUserType,
  wstring adURL, bool sex, u32 age, u32 nexonSN, wstring clientIP,
  u8 channelCode, wstring channelUserID` (`SERV_EVENT_MONEY` off).
- `KAccountInfo`: `i64 uid, wstring id, wstring name, int authLevel,
  bool internalUser, {bool playGuide}, {wstring endTime, wstring blockReason},
  bool recommend, bool guest, wstring otp, wstring regDate, wstring lastLogin,
  int channelRandomKey` (last three behind `SERV_CASH_ITEM_LIST`/
  `SERV_SECOND_SECURITY`/`SERV_DLL_LIST_CHECK_BEFOR_LOADING`, all ON).
- NetError ordinals (computed from NetError_def.h enum): `NET_OK=0`,
  `ERR_VERIFY_00=6` (dup login), `ERR_VERIFY_04=10` (no such user),
  `ERR_VERIFY_05=11` (deleted), `ERR_VERIFY_06=12` (password differs),
  `ERR_ODBC_00=175` (invalid mark), `ERR_ODBC_01=555`, `ERR_ACCOUNT_BLOCK_00=744`.
- `P_MUser_SEL_Auth` status mapping (LoginAccountDBThread.cpp:345): SP returns
  `-1/-2/-3` → `ERR_VERIFY_04/05/06`; `0` → row fetched into KAccountInfo.
- Injection guard `KODBC::IsInvalidMarkIn` (Odbc.cpp:1132): `' " ; -- space
  U+3000 tab , ` ^ & * + = | { } : ? < > U+266A` — rejects with
  `ERR_ODBC_00` and does **not** disconnect (auth failure does).
- Success ACK fill (GSUserSession.cpp:866-907 + GSUserFunction.cpp:4576+):
  `iOK=NET_OK, AccountInfo (+guest=IsGuestUser()), HUT_NORMAL, adURL,
  sex/age/nexonSN from NexonAccountInfo, clientIP, channelCode/channelUserID`.
- FSM: both CONNECT and VERIFY run in `S_INIT=1`; success →
  `StateTransition(I_TO_UID_UPDATED=3)`; states from GSFSMState_def.h.
- Duplicate login (same UID, same server): old session destroyed, new gets
  `ERR_VERIFY_00` and is destroyed after the ACK (GSUserFunction.cpp:4460).

### Deviations (standalone-server substitutions)

1. **Auto-create on first login** — original TWHK expects accounts to pre-exist
   (Nexon provider); overseas `default:` branch refuses to create. Our server
   registers unknown IDs (`--no-auto-create` disables). Password stored
   plaintext, matching the original SP's plaintext compare.
2. **Auth is in-process** — original GS→LoginServer `ELG_NEXON_USER_AUTHENTICATE`
   hop is a local `AuthDB::Authenticate()` call; only the client wire is
   compatibility-critical for A1.
3. MachineID/ServerSN/ChannelRandomKey anti-cheat checks skipped (all gated by
   runtime config `SiKGameSysVal()` flags; wire fields still parsed/preserved).
4. Account-block path implemented (block_end_time > now → ACK iOK rewritten to
   NET_OK + disconnect, reason in AccountInfo) — matches SERV_ACCOUNT_BLOCK flow.

### Phase 2 test results (all green)

`./build/rewrite_testclient` → 18 checks / 6 sub-tests PASS:
version ok(0)/reject(3); verify auto-create(uid>0, regDate set, iOK=0);
wrong password(iOK=12 + server disconnect); injection(iOK=175 + connection
stays); duplicate login(new iOK=6 + old session killed by server).

---

## Phase 3 — 進村鏈 (GameServer village-entry chain)

Scope: everything between `VERIFY` success and standing in the village, plus
the UDP port-check echo. Sources: `X2Lib/X2StateServerSelect.cpp`,
`X2StateFieldLoading.cpp`, `X2StateVillage.cpp` (client FSM), server handlers
in `GSUserSession.cpp` / `GSUserGameCommon.cpp` / `GSUserField.cpp` /
`GSUserFunction.cpp`, `LBSUdpEcho.cpp:241`, `KTDNUDP.cpp:1914`.

### Implemented chain (testclient `[P3]` proves each step)

```
connect → verify → (FSM auto-hops UID_UPDATED→LOGINED in-process)
→ [UDP XPT echo: REQ17/ACK18 on --udp-port]
→ GET_SERVER_SET_DATA (gate LOGINED|FIELD_MAP — sent while still LOGINED,
  before server-select; 1 group, id=1, "솔레스", UCL_FREE)
→ STATE_CHANGE_SERVER_SELECT (gate LOGINED|FIELD_MAP|ROOM) → FSM SERVER_SELECT
→ CURRENT_TIME (no gate)                      [format "%Y-%m-%d %H:%M:%S"]
→ SELECT_SERVER_SET (gate SERVER_SELECT)      [blocked authLevel -2..-9 → 1365]
→ MY_UNIT (slot=5, DB rows, gate SERVER_SELECT)
→ CREATE_UNIT (gate SERVER_SELECT; class 1..8; nick 2..12 ACP-bytes)
→ SELECT_UNIT (gate SERVER_SELECT) → NOT_1..NOT_5 → ACK
→ STATE_CHANGE_FIELD (gate SERVER_SELECT|FIELD_MAP|ROOM) [mapID>0 accepted]
→ FIELD_LOADING_COMPLETE (gate SERVER_SELECT|FIELD_MAP) → FSM→FIELD_MAP
→ GET_MY_INVENTORY (gate FIELD_MAP)           [empty categories, ACK {0,false}]
```

FSM states mirror `GSFSMState_def.h` (ZERO..ROOM); transitions implemented:
`INIT→UID_UPDATED` (VERIFY ok, in-process ELG_REGISTER_USER_ACK), auto
`UID_UPDATED→LOGINED`, `SERVER_SELECT→FIELD_MAP` (loading complete),
`→SERVER_SELECT` (state-change-from-field), `ROOM→FIELD_MAP` (leave-room
success: the original runs it on `ERM_LEAVE_ROOM_ACK`, GSUserField.cpp:681
— folded into our synchronous LEAVE_ROOM handler), deselect on
`DISCONNECT_FOR_SERVER_SELECT`.

UDP echo (`server/udpecho.*`): `[17][int64 uid][u32 internalIP][u16 port]` →
`[18][u32 ip = sender/source as-is][int32 port = host order]`, echoing to the
sender — matches `KTDNUDP.cpp:1914` + `LBSUdpEcho.cpp:241` field semantics.

### Deviations

1. **GET_SERVER_SET_DATA gate is exactly `LOGINED|FIELD_MAP`**
   (GSUserSession.cpp:2086) — superseded 2026-12-13 by the STATE-v2 axis:
   the original client sends the packet *before*
   `STATE_CHANGE_SERVER_SELECT` (while still LOGINED), so our entry chain
   was reordered (testclient: GET_SERVER_SET_DATA now precedes the
   state-change) instead of widening the gate with `SERVER_SELECT`.
2. **Nick length is UTF-16→ACP byte approximation** (ASCII=1, else 2) — the
   original uses `WideCharToMultiByte(CP_ACP)` with the TW codepage (Big5);
   no CP_ACP on Linux. Invalid-mark check uses the same approximation.
3. **`STATE_CHANGE_FIELD` map validation** is `mapID > 0` — the original
   verifies against `CXSLMapData` (client KOM) via `CheckEnterTheVillage` /
   `VerifyMapID`. Server cannot load KOMs yet; the client only ever requests
   ids from its own map data, so this is a safety net, not a gameplay gate.
4. **Field loading join is in-process** — original waits for
   `ERM_JOIN_FIELD_ACK` from the field thread before ACKing and setting
   `S_FIELD_MAP`; we ACK and transition immediately (single-process server).
5. **Inventory/pet/quest/title payloads are empty** for new units: no item
   tables (`SELECT_UNIT_NOT_1..3` maps/vectors cleared; `GET_MY_INVENTORY`
   sends no per-category NOTs). Character stats come from `StatTable.lua`
   (4198 `SetUnitStat` entries parsed at boot).
6. ~~**`GET_CHANNEL_LIST_REQ` (the `S_FIELD_MAP` variant) is logged, not
   answered**~~ — **closed 2026-12-11 (C6 follow-up)**: the
   `SERV_CHANNEL_LIST_RENEWAL` struct `KEGS_GET_CHANNEL_LIST_ACK`
   (`iServerGroupID` + `vecChannelInfo` + bonus map) is generated into
   `wire6.h` and `HandleChannelList` answers it with the live channel
   (group SGI_SOLES=0, ip/port from the running server). This is the
   in-field minimap refresh the original client sends
   (`X2MiniMapUI.cpp:412` → `EGS_GET_CHANNEL_LIST_REQ`, gated
   `S_FIELD_MAP` at `GSUserSession.cpp:3464`) — required for A1. Covered by
   `npm run e2e:field` (2 checks, TCP+ws). The `EGS_ENTRY_POINT_*` variant
   (server-select screen) was already answered.
7. **Names hardcoded**: server-set name `솔레스` and channel name `채널1`
   (ASCII byte-escapes via `Utf8ToW`) — no config source in the TWHK config
   lua (channel names come from Center in the original).
8. **P2P endpoint**: `KUnitInfo.m_wstrIP` = TCP peer address, port 0 until
   the UDP XPT exchange provides the real P2P pair (echo replies with
   `--server-addr` as the visible IP).
9. **`COMMUNITY_USER_LIST`, in-field `FIELD_UNIT_SYNC_DATA_NOT` from other
   players, and `UPDATE_PLAY_STATUS_NOT` side-effects** are not implemented
   (single-session server; UPDATE is ignored by the client anyway).
10. **MY_UNIT slot count hardcoded to 5** (TWHK value observed at
    GSGameDBThread:8918; original reads it from a server-DB SP).
11. **EXP curve — REAL since Phase 4b (2026-12-12)**: the Phase 1/2
    approximation is replaced by the shipped table
    (`kNpcExpByLevel[81]`/`kTotalExpForLevel[80]` generated by
    `tools/gen_settle.py` from the HK/TW 2014-03 exp table; level cap
    70 via `GameSysValTable AddLimitsMaxLevel`). `ExpTable.lua` itself
    remains absent — the data comes from the client table dump.
12. **`DISCONNECT_FOR_SERVER_SELECT`** ACKs and deselects but does not
    persist last-position (no field-sync writes yet) and does not hop to a
    LoginServer process (none exists).

### Phase 3 test results (all green)

`./build/rewrite_testclient` → 39 checks / 8 sub-tests PASS (18 from
Phases 1-2 + 21 new): state-gate negative (no reply in LOGINED), UDP XPT
echo (9-byte ACK, id 17→18), full entry chain to `S_FIELD_MAP` including
CREATE_UNIT (uid>0) + duplicate-nick reject(26) + all five
`SELECT_UNIT_NOT`s + in-field `GET_MY_INVENTORY`.

## Phase 4 — 地牢一局遊 (Room FSM + dungeon run) + SQLite schema

Scope: a full solo dungeon run from room creation to the result screen and
back to the room lobby, plus the first selective SQLite migration of the
284-table SQL Server design. Sources: `GSUserRoomCommon.cpp` (room CRUD,
ready, start, loading, die/get-item, end-game), `GSUserDungeon.cpp`
(stage/sub-stage chain), `KncWX2Server/CenterServer/DungeonRoom.cpp`
(progression + sub-stage start + result), `XSLDungeon{,Manager}.cpp`
(`IsSinglePlayDungeon`, `GetNextStage`), `X2Lib/X2Room.h` (slot/team enums),
dungeon script `Dungeon_El_Forest_Gate_Normal.lua` (progression table),
`DataBase/**/dbo.GDungeonClear.table.sql`.

### Implemented chain (testclient `[P4]` proves every step)

```
… village (P3 preamble) …
→ CREATE_TUTORIAL_ROOM {dungeon=30040}      [gate SERVER_SELECT|FIELD_MAP;
     IsSinglePlayDungeon → else ERR_ROOM_30=80]  room INIT→WAIT, slot 0
→ MY_USER_UNIT_INFO_TO_SERVER (rank push, struct payload)
→ CHANGE_DIFFICULTY (typedef int, WAIT + host)   → ACK + NOT(int)
→ CHANGE_READY {true}                        [gate WAIT] → ACK + NOT
→ STATE_CHANGE_GAME_START {world=63}         [gate WAIT + host + all ready;
     else ERR_ROOM_10=61] → ACK + NOT{LOAD, GT_DUNGEON=2, slots}
→ GAME_LOADING {100}                         [gate LOAD|PLAY] → ACK +
     LOADING_NOT + ALL_UNIT_OK_NOT + PLAY_START_NOT{dungeon=30040} (LOAD→PLAY)
→ NPC_CREATE → ACK + NOT (server assigns uids via AllocNpcUID)
→ NPC_DIE / USER_DIE / GET_ITEM              [MUST-reply; uid==-1 drops]
→ STAGE_LOAD {stage} → ACK + STAGE_LOAD_NOT (NPC maps EMPTY, see dev. 3)
→ STAGE_LOAD_COMPLETE → ACK + LOAD_COMPLETE_NOT + STAGE_START_NOT
→ SUB_STAGE_OPEN {sub} → ACK + OPEN_NOT      [room sub-index updated]
→ SUB_STAGE_LOAD_COMPLETE → ACK; all loaded → SUB_START_NOT (DungeonRoom:2146)
→ SUB_STAGE_CLEAR {cond} → ACK{clearType, stage, sub}   [progression table]
     (repeat per table edge: sub0→sub1→stage1→CT_GAME)
→ KILLALLNPC_CHECK → ACK{bResult=true}       [CT_GAME path]
→ END_GAME {winTeam} [gate PLAY + host] → ACK + END_GAME_NOT{RESULT} +
     END_GAME_DUNGEON_RESULT_DATA_NOT{dungeon, 1 unit}  [PLAY→RESULT;
     also INSERTs dungeon_clear per unit — SQLite schema, see below]
→ STATE_CHANGE_RESULT → ACK + RESULT_NOT{state=RESULT}
→ RESULT_SUCCESS → ACK [RESULT→WAIT, room reusable]
→ LEAVE_ROOM → ACK (+NOT to peers)           [host leave → room destroyed]
→ STATE_CHANGE_FIELD + FIELD_LOADING_COMPLETE → back to field (state gate
     accepts S_ROOM here — deviation 7) → CREATE again proves reuse
```

Room FSM (`server/room.h/.cpp`): `RS_INIT/WAIT/TIME_COUNT/LOAD/PLAY/RESULT`
(`RoomFSM_def.h`), slot states `SS_EMPTY..SS_PLAY` (`X2Room.h:105`), team
`TN_NONE/RED/BLUE/MONSTER`. Progression table hard-coded from
`Dungeon_El_Forest_Gate_Normal.declua` for 30040/30041/30042:
`S0SUB0 --KILL_ALL--> {CT_SUB,0,1}; S0SUB1 --KILL--> {CT_STAGE,1,0};
S1SUB0 --KILL--> {CT_GAME,0,0}`; lookup falls back to cond=0 then CT_GAME
(`GetNextStage` failure semantics; ERR_ROOM_51=1325 never sent).

Session-side registry: `Session::FindById` (uid→session map, registered in
the ctor, erased in `Close()`) replaces `KSession::GetSessionByUID` for
in-process room broadcasts; `Close()` also leaves/destroys the room
(`KRoomUserManager::OnSessionDestroy` equivalent).

### SQLite schema (Phase 4 "擇要 migration")

`rewrite/sql/schema.sql` is the canonical idempotent DDL (server executes
the same statements at boot). Migrated so far, each traced to the original:

| SQLite | Original | Notes |
|---|---|---|
| `accounts` | (Nexon login side) | P_MUser_SEL_Auth semantics |
| `units` | `dbo.Characters` / `dbo.GUnit` | KUnitInfo column subset |
| `dungeon_clear` | `dbo.GDungeonClear` | columns verbatim (UnitUID, GameMode, MaxScore, MaxTotalRank, RegDate); PK (unit_uid, game_mode); written at END_GAME with running-max UPSERT |

Remaining 281 tables are out of Phase-4 scope (items/quests/guild/pets/
ranking …) — migrate per phase as their handlers land.

### Deviations

1. **Stage-load NPC lists — IMPLEMENTED (Phase 4c,
   2026-12-12, was empty)**: `STAGE_LOAD_NOT.m_mapNPCData` now carries the
   real NPC_GROUP list: `tools/gen_stage_npc.py` converts the original
   dungeon Lua (`Dungeon_El_Forest_Gate_Normal.declua` NPC_GROUP tables,
   `DungeonData.src.lua` meta) into `server/stage_npc.h` (30040: stage0
   {sub0=7, sub1=10}, stage1 {sub0=7 incl. grade-1 boss 131 NUI_MUSHROOM_
   KING}; inactive entries ACTIVE=false, box RATE=30). The server applies
   FetchNPCData semantics (rate roll, one random START_POS, uid issue,
   InsertSubStageNpcList registration); `m_mapAttribNpcInfo` stays empty
   (no attribute NPCs in the script). Clients spawn from the packet
   (original SetStageStaticNPC path). 30041/30042 have no NPC_GROUP data
   in the extracted set -> empty list there (documented, not a regression).
2. **Server-side damage/EXP scoring — IMPLEMENTED (Phase 4b,
   2026-12-12, was placeholder)**: `END_GAME` no longer emits
   `RESULT_DATA` directly; the flow matches the original
   (`DungeonRoom.cpp:8624`): `END_GAME` → ACK + `END_GAME_NOT` + Room→
   RESULT → BeginSettlement (clears the reported flags) → the client
   re-sends `MY_USER_UNIT_INFO` per member → last one triggers
   `RunSettlement` → `RESULT_DATA` (real scores/ranks/EXP) → per-user
   `UPDATE_UNIT_INFO_NOT`. Kills/weight/EXP accumulate live from
   `NPC_DIE` (Settle::TypeFactor + NpcExpTable + party/difficulty
   rates, level-balance vs the NPC level, immediate SetUnitExp + real
   level-up), ranks/EXP parts/bonuses come from `server/settle.cpp`
   (ResultData_new.lua rank thresholds verbatim, 5-rank composition,
   MVP = full room, clear bonus = win && alive, cap level 70),
   dungeon_clear upsert now stores real score/rank (fall-through per
   difficulty, tutorial raw id). ED stays 0 (no server-side drops).
   Deviations kept: score/rank fields are client-reported (no server
   damage sim), `m_mapOngoingQuest` empty.
3. **`game_mode` follows original `GDungeonClear.GameMode` semantics**
   (recon 2026-12-11): base dungeon id + DL_* digit (`id % 10`,
   DL_NORMAL=0/DL_HARD=1/DL_EXPERT=2, `X2Dungeon.h:26`); a WIN records
   every difficulty ≤ the cleared one as its own row (the deliberate
   fall-through switch in `GSUserDungeon.cpp:933/966/996`), tutorial
   ids (39000-39999) record raw. `dbo.GDungeonCode` turned out to be
   only a `{Code, Name}` dictionary — no mapping needed. The
   `GetRequireDungeonID` predecessor gate is **not** enforced (dungeon
   data lives in client KOMs; deviation from `GSUserDungeon.cpp:901`).
   Score/rank are populated by the Phase 4b settlement (deviation #2).
4. **KILLALLNPC validation — IMPLEMENTED (Phase 4c,
   2026-12-12, was a tautology)**: host-only + S_PLAY gate, then
   `IsAllSubStageNpcDie(stage, sub)` against the STAGE_LOAD registry
   (`DungeonMonsterManager::InsertSubStageNpcList` / `IsAllSubStageNpcDie`
   semantics: MG_BOSS set wins when non-empty, else active normals; no
   registration -> false). false -> ACK only; true -> ACK + id-only
   `EGS_DUNGEON_KILLALLNPC_CHECK_NOT` broadcast (original GSUserSecurity
   `SendID`, no payload struct in ClientPacket.h; our KEvent 3-arg
   SetData). Dungeons without stage data (30041/42) keep legacy true.
5. **CREATE_TUTORIAL accepts only IsSinglePlayDungeon ids** (30040/30041/
   30042 + 39000-39999 tutorial range); party dungeons (CREATE_ROOM) exist
   in `wire4.h` but the multi-slot JOIN path is only smoke-tested.
6. **RESULT_SUCCESS does not rewrite wire slot states** — matches
   `Room.cpp:683 EndPlay` (slots stay `SS_PLAY` on the wire until the next
   JOIN/START refresh), but the room UI may show stale states until then.
7. **`FIELD_LOADING_COMPLETE` gate accepts `S_ROOM`** — after LEAVE_ROOM
   the GS keeps `S_ROOM` (original also transitions only via the field
   chain); without this the post-leave field re-entry deadlocks.
8. **Intrude/secret/defence/resurrect/continuation packets are accepted
   silently** (SECRET/UDP_KICK/BAD_ATTITUDE/DEFENCE_WAVE pushes) —
   INTRUDE_START, USE_FINALITY_SKILL, STOP_DUNGEON_CONTINUE,
   RESURRECT_TO_CONTINUE, ADMIN_NPC_CREATE are MUST-reply in the original
   and still unimplemented (client only sends them in flows we don't reach
   yet).
9. **Room list / lobby absent** — `m_uiRoomListID=0`, no EGS_ROOM_LIST;
   rooms are created directly by id (A1 single-client target).

### Phase 4b — settlement scoring (2026-12-12)

Implements PORTING deviation #2 (and #11). Sources: `DungeonRoom.cpp`
(:8624 result gate, :1519 CheckDungeonUnitInfoSuccess, :1767
RESULT_DATA→UPDATE), `ResultProcess.cpp` (rank thresholds :1930, EXP
:2045-2200, party :3438), `GSUserRoomCommon.cpp` (:1983-2035 live EXP),
`GSUserDungeon.cpp` (:886 dungeon_clear), `ExpTable.cpp`, NpcExpTable /
ResultData_new.lua / GameSysValTable (TW 2014-03).

- `server/settle.{h,cpp}` + generated `settle_data.h` — rank
  thresholds (WEIGHT_BY_DUNGEONID / TypeFactor / LevelBalance),
  party+difficulty rates, NpcExp/TotalExpForLevel/LevelUp (cap 70,
  never demotes), ComposeExp (base/party/clear/rank/mvp parts).
- `Room` bookkeeping: NpcSpawn registry (uid→req), MonsterWeight
  (!noDrop && dropDie && active), play clock (PLAY→EndPlay),
  BeginSettlement/MarkReported/Settled single-shot.
- `Session`: live NPC_DIE accounting (kill counter = dropDie &&
  !KILL_SELF && attacker is a member; EXP granted immediately to alive
  members incl. level-ups; EXPList back-fill), USER_DIE/RESURRECT die
  state, GameStart old-EXP snapshot, END_GAME report gate, RunSettlement.
- testclient P4 + e2e updated to the original order: END_GAME_NOT →
  MY_USER_UNIT_INFO (report) → ACK → RESULT_DATA → UPDATE_UNIT_INFO;
  assertions cover score echo, kill>=1, rank computation, MVP, EXP>0,
  mapHaveExpInDungeon. `e2e` additionally resurrects after USER_DIE to
  exercise the alive-rank path (testclient keeps the die→RT_F path).

### Phase 4c — stage NPC list + KILLALLNPC validation (2026-12-12)

Implements PORTING deviation #1 (and #4). Sources:
`XSLDungeon.cpp` GetNPCData (:294, rate roll + START_POS + relative
level), `XSLDungeonSubStage.cpp` FetchNPCData (:137),
`DungeonRoom.cpp` STAGE_LOAD (:3400, InsertSubStageNpcList :4133,
KILLALLNPC_CHECK :9074, drop-die gate :6244),
`DungeonMonsterManager.cpp` (:157 IsAllSubStageNpcDie),
`GSUserSecurity.cpp` (:1705 SendID NOT), `XSLUnitManager.h`
MONSTER_GRADE/NPC_UNIT_ID, original `DungeonData.src.lua` +
`Dungeon_El_Forest_Gate_Normal.declua`.

- `tools/gen_stage_npc.py` → generated `server/stage_npc.h` (table of
  Dungeon→stages→substages→NPC_GROUP entries; Lua parser handles the
  literal tables incl. TRUE/FALSE/START_POS/ADD_POS). Entry fields =
  FetchNPCData output (Level, KEY_CODE, RATE, ACTIVE, MONSTER_GRADE,
  focusCamera/hasBossGage/showBossName/siegeMode/unitScale/…).
- `Room`: substage registry (RegisterSubStageNpc / IsAllSubStageNpcDie),
  KillNpc (always erase on NPC_DIE) separated from AddMonsterWeight
  (drop-die/active/!noDrop only, :6244), m_avgLevel snapshot
  (GetAverageUserLevelAtDungeonStart) — all reset in StartGame.
- `Session::HandleStageLoad` fills m_mapNPCData per substage (rate roll,
  random START_POS, relative level clamp, uid issue, AddNpc+Register);
  `HandleKillAllNpcCheck` = host-only + real registry check + id-only NOT
  on true; `HandleNpcUnitDie` records every death but keeps the weight/EXP
  gate; GAME_START computes the avg level for future relative scripts.
- Clients: testclient P4 negative→kill-list→positive KILLALLNPC with NOT
  drain + stage-list assertions (count-agnostic); e2e/main.ts mirror it
  (main.ts also gained the missing Phase 4b play-report after
  END_GAME_NOT, which previously would stall RESULT_DATA); e2e rank
  assertion recomputed for weight 13 (combo rank C=4).

### Phase 4 test results (all green)

`./build/rewrite_testclient` → 155 checks PASS / 0 FAIL: full solo run
of 30040 (Phase 4b adds RESULT kill/score-echo + UPDATE_UNIT_INFO
assertions after the END_GAME re-report; Phase 4c adds STAGE_LOAD list +
KILLALLNPC negative/positive/NOT) (sub0 → sub1 → stage1 →
CT_GAME → END → re-report → RESULT → WAIT → LEAVE → re-create), progression ACK
values asserted per edge `(0,1) / (1,0) / CT_GAME`, MUST-reply coverage
(MY_USER, NPC_CREATE/DIE, USER_DIE, GET_ITEM, KILLALLNPC, DIFFICULTY),
`dungeon_clear` row verified in `elsword.db` after the run.

## Phase 5 — Center/Global in-process：隊伍 / 交易 / PvP（2026-12-11）

Research sources: `GameServer/{GSUserNewParty.*,NewPartyListManager.cpp,
GSUserTrade.cpp,GSUserRoomCommon.cpp,GSUserPvp.cpp,RoomListManager.cpp,PVPList.cpp}`,
`CenterServer/NewCnParty.cpp`, `Common/Neterror/NetError_def_TW.h`,
`Common/X2Data/X2SLRoom.h`, `ServerResource/TW/RoomListData.lua`,
`X2Lib/X2PartyManager.cpp`.

### Wire (`wire5.h/.cpp`, 85 types via `tools/gen_phase5.py`)

Party invite/join/leave/host/ready/dungeon-select/start (`KEGS_INVITE_PARTY_*`,
`JOIN_PARTY_NOT`, `LEAVE_PARTY_NOT`, `PARTY_GAME_START_NOT`, `OPINION_CHECK_*`,
`GAME_LOADING_*`, `PLAY_START_NOT`…), trade (`REQUEST/CREATE/UPDATE/UPDATE_ED/
OFFER/APPROVE/COMPLETE/BREAK/DENY_TRADE_*`), room list / PvP lobby
(`ROOM_LIST_ACK`, `OPEN/CHANGE_PVP_ROOM_LIST`, `INVITE_PVP_ROOM_*`).
NetError codes g++-probe verified: `ERR_PARTY_03=209`,
`ERR_CHANGE_PARTY_MIN_LEVEL_CHECK_FAILE=887`, plus all prior anchors
(PARTY 207/208/210/211/219/221/222/223/225/231, TRADE 257/263,
ODBC 175, ROOM_LIST_03 51, ROOM_16/30/43/46 67/80/89/92, SEARCH_UNIT_04 179).

### Semantics (see session.cpp handlers for the exact packet shapes)

- **Invite**: first invite creates the party (`CreateWithHost`, inviter =
  host; maxSlot = PT_PVP_PARTY ? 3 : 4); ACK{OK,receiverUID,relay} +
  NOT{partyUID,hostUID,hostNick,partyType,relay} → receiver
  (`m_candidatePartyUID`); ACCEPT → `JOIN_PARTY_NOT{vecPartyInfo,
  vecPartyUserInfo,vecCurPartyUnitUIDList}` → ALL; DENY →
  `DENY_NOT{RR_BUSY ? 769 : 219, m_charUID}` → inviter.
- **Game start**: host(225) + ≥2 members(1021) + all IDLE + all FIELD_MAP(223)
  → ACK → gsState=OPINION → `OPINION_CHECK_NOT{dungeonID,diff,mode}` → ALL;
  decline → `FAILED_NOT{1022,failUID}`; all reply → RT_DUNGEON room
  (m_iPartyUID, worldID from `startWorldID`, 0 for quick), seat each,
  `room->Opened()`, `GAME_START_NOT` → ALL; then the P4 STATE_CHANGE /
  GAME_LOADING chain drives LOAD → PLAY.
- **Trade**: REQUEST → ACK{OK,uid,nick} + NOT{senderUID,senderNick} → target
  (pending flag `m_tradeReqFrom` stored **on the receiver**); REPLY accept →
  CREATE + TRADE_USER_INFO → BOTH; ED offers validated `0 ≤ offer ≤ row.ed`
  (else 263); both APPROVE → `SetUnitED` (`aNew = ed − Aoff + Boff`,
  negative → approvals reset) → `TRADE_COMPLETE_NOT{vec={},m_iED}` per side;
  BREAK → ACK self + NOT peer; disconnect → DoBreakTrade.
- **Party ops**: LEAVE → ACK + `LEAVE_PARTY_NOT` to remaining; host-only
  gates (CHANGE_HOST/BAN/GET_ITEM_TYPE/GET_NUM_OF_PER clamp 1..4 else 222,
  LIMIT_LEVEL/CHECK_MIN_LEVEL bool + NOT stored on Party);
  READY: host → 231, else `CHANGE_READY_NOT` broadcast.
- **Room/PvP**: ROOM_LIST (FIELD_MAP gate) → live RT_PVP rooms, kPageNum=12,
  page math `ceil(min1, +1 if rem && size>12)`; OPEN_PVP (level ≥ 3 else 51)
  → ACK with one channel `{id=3,PCC_FREE=9,min0,max9999}` + DoLeaveParty;
  CHANGE_PVP → KPacketOK; INVITE_PVP (S_ROOM + RT_PVP, else 89/179) →
  ACK{OK,targetNick} + NOT → target iff {FIELD_MAP,ROOM}.

### Deviations

1. **No real Center/Global processes** — all relays are in-process
   (A1 single-server decision, same as P3/P4 GS-internal hops).
2. **Room lists follow the original RLT_* template flow** (closed
   2026-12-12): `RoomListData.lua` (TW) templates extracted into
   `kRoomListTempls` — ids 3-10 (FREE / TOURNAMENT / PLAY +
   RECRUIT / E1-E3 / OFFICIAL with PVP_EMBLEM VP ranges). OPEN_PVP
   returns [PLAY id5, FREE id3] with `m_iConnectChannelID=3` and
   auto-selects the session's current list (SetRoomListID); the
   TOURNAMENT channel is skipped (no event manager). CHANGE_PVP
   validates template type / class / current list
   (ERR_CHANNEL_04/02/09 = 43/42/47). CREATE_ROOM stamps
   `GetRoomListID()` onto the room (GSUserRoomCommon.cpp:70). ROOM_LIST
   pages only that list with the PGT_TEAM/DEATH/SURVIVAL bucket filter
   (listID 0 → empty zero-page ACK; only RT_PVP rooms), and JOIN_ROOM
   rejects cross-channel joins (ERR_ROOM_16 = 67, :477). OPEN_PVP also
   performs the original SendLeaveField + SendLeaveParty side effects.
   Remaining gaps: the RLT_SQUARE (id1) square-list packet
   (`EGS_SQUARE_LIST_*`) is unimplemented, the official-channel join
   block (`SERV_FIX_JOIN_OFFICIAL_PVP_ROOM`) is not enforced, and the
   tournament event is modeled only as ERR_CHANNEL_09.
3. **Dungeon min-level check on PARTY_START is skipped**
   (`ERR_CHANGE_PARTY_MIN_LEVEL_CHECK_FAILE`=887 recorded, unused);
   LIMIT_LEVEL/CHECK_MIN_LEVEL flags are stored but not enforced.
4. **HandleCreateRoom skips win-kill/time validation when PCC==PLAY** and
   accepts only RT_PVP create (RT_DUNGEON → 92, other → 93, PCC_NONE → 80).
5. Item-offer trade (ITEM_UPDATE) parses but does not move inventory —
   only ED transfer is settled (matches the P5 test scope).

### Concurrency fixes (surfaced by the two-session tests)

- **`Session::SendEvent` now takes `m_sendMutex`** — two session threads
  broadcasting (P5 party/trade) interleaved whole frames on one socket;
  the peer saw mid-frame garbage → `auth failed (spi=…)` → lost PLAY_START.
- **testclient reassembler is per-fd** (`g_reasmByFd`) — a single shared
  `frame::Reassembler` mixed the two concurrent connections.
- **`Room::Opened()`/`EndGameToWait()` sync `m_info.m_RoomState`** — the
  ctor writes `m_info.m_RoomState = m_state`, but the inline transitions
  only set `m_state`, so GAME_START_NOT carried stale RS_INIT(1).
- **Trade pending check is receiver-side** — `m_tradeReqFrom` is stored on
  the invitee; `HandleTradeReply` compares against `req.m_iReceiverUID`.
- testclient CREATE_UNIT widens the nick byte-by-byte: plain
  `wstring = const char*` compiles to garbage under `-fpermissive`
  (unit2 nick bug — repaired in `elsword.db`).

### Phase 5 test results (all green)

`./build/rewrite_testclient` → **47 new P5 checks, total 134 PASS (repeat
DB) / 136 PASS (fresh DB), 0 FAIL** — three sub-tests in
`Test_P5_PartyTradePvp()`:

- **P5a party**: both sessions to field → invite → JOIN (2 users both sides)
  → host-gate 231 / guest 225 → READY NOT both → CHANGE_DUNGEON ACK+NOT →
  GET_ITEM_TYPE ACK+NOT → QUICK_START ACK → OPINION_CHECK_NOT(30040) →
  GAME_START_NOT (2 slots, state WAIT=3) → STATE_CHANGE GAME_START →
  2× GAME_LOADING → PLAY_START both sessions → handoff into the P4 run.
- **P5b trade**: REQUEST → CREATE + USER_INFO both → ED offer/overflow 263 →
  OFFER/APPROVE both → ED moves 1000/500 → 950/550, verified in
  `elsword.db` via sqlite; seeds `units.ed` (1000/500) at sub-test start.
- **P5c PvP** (lobby flow, seeds `units.exp=1900` for the level ≥ 3
  gate): OPEN_PVP both sessions (asserts [PLAY5, FREE3] + connect=3) →
  CREATE_ROOM RT_PVP (PGT_TEAM_DEATH=1, stamped listID=3) →
  ROOM_LIST type=1 contains it / type=0 filters it out →
  CHANGE_PVP unknown id → 43, id 3 → OK → INVITE_PVP ACK + NOT.

Run recipe: server from **repo root**
`./rewrite/build/rewrite_server --db rewrite/elsword.db --udp-port 9411`
(the echo test hardcodes UDP 9411), testclient from `rewrite/`
`./build/rewrite_testclient` (EXIT 0 = all green).

## A1 wire truth — original x2.exe version string (2026-12-11, revised)

The CONNECT gate compares `KEGS_CONNECT_REQ.m_wstrVersion` against the
server's main version (`GSUserFunction.cpp:4305` → `KBaseServer::GetMainVersion()`,
which under `SERV_GAME_SERVER_VERSION_DETAIL` reads the deployment INI
`[Version] Internal/OpenTest/Service Version`, keys in
`BaseServer.cpp:598-600`). The client side sends whatever
`g_pMain:SetClientVersion_LUA(...)` put in `m_ClientVersion`
(`X2Lib/X2Main.cpp:6940`; `X2StateBeginning.cpp:4253` copies it into the
REQ — the shipped exe does the same: decompile of
`CX2StateServerSelect::Handler_EGS_CONNECT_REQ` copies
`g_pMain->m_WstrVersion ← m_ClientVersion`), loaded from
`Config_HK_SERVICE.lua` (`GetWstrBasicConfigFile` →
`KGCMassFileManager::LoadDataFile`).

### Config located — `datai015.kom` (2026-12-11)

`Config_HK_SERVICE.lua` lives inside the material repo's
`data/datai015.kom` (107 KB, 21 entries) — not a loose file, not in the
exe (`MASS_FILE_FIRST` + `_SERVICE_` compile flags: service builds have
**no** loose-file fallback in `KGCMassFileManager::LoadDataFile`, KOM
only — hence A1 patches the KOM instead of dropping a loose override).
The lua is LuaJIT bytecode (KOG magic `1b4b4c81`; standard `\x1bLJ\x01`
header + ljd decompiles it). Full content:

```lua
g_pMain:SetClientVersion_LUA("V4.0313.7")   -- ← the wire value
g_pMain:SetSubClientVersion_LUA("3")
g_pMain:SetNationFlag(NF_HK)
g_pMain:AddChannelServerIP_LUA("202.80.109.178", 9400)
g_pMain:SetDefaultChannelServerIPIndex(0)
g_pMain:SetChannelServerPort(9400)
g_pMain:SetServerTimeOut(20)
g_pMain:SetAutoLoginUnitIndex(0)
g_pMain:SetSafetyKey("")
g_pMain:SetSquareMaxUserNum(100)
g_pMain:DeleteFile("ErrorLog.txt" / "DialogLog.txt" / "P2PLog.txt" / "State.log")
g_pMain:InstallFont(...)  -- JhengHei/msjh + DFPPOP1W7U-B5
g_pFontManager:CreateNewUI(UK)Font(...) x9, MapUIFontToUKFont(...) x2
```

(`Config_TW_SERVICE.lua` = same but `NF_TW`, Sub `"4"`, IPs
`112.121.93.10` + `112.121.93.30`, same port 9400. INTERNAL/JP configs
set no version at all.)

### Correction: wire truth is `V4.0313.7`, not `V4.0313.3`

The previous §A1 conclusion (`V4.0313.3`, from the source-drop
`KncWX2Server/GameServer/config/TW/config_gs.ini`, HK uses the TW
folder) was an inference — the config lua could not be read yet. Now it
can, and the shipped client sends **`V4.0313.7`**. The KVersionCounter
lockstep argument (KVC_Imp.cpp:157 stamps `g_pMain:SetClientVersion_LUA(`
and `Main Version =` in one pass) actually predicts this: the client
config shipped with THIS snapshot says `.7`, so the server INI at ship
time was `.7` too — the source tree just carries an earlier `.3`
snapshot (same `V4.MMDD` date, later `.R` revision). The gate must
match what the exe sends, so the whole stack flipped to `V4.0313.7`:
`server/main.cpp` default `--version`, `testclient.cpp` `VERSION`,
client `proto/entry.ts` `PROTOCOL_VERSION`, `e2e.ts` `VERSION`. Full
battery green on the new value (testclient Phase1–5+7, golden, e2e
TCP+WS, e2e:p5, e2e:field, art 7/7, tsc, build); server log shows
`CONNECT ok version='V4.0313.7'`.

Region INI reference (source-drop, older stamp — server-side fact only):

| region ini (`KncWX2Server/GameServer/config/*/config_gs.ini`) | Service Version |
|---|---|
| TW (HK) | `V4.0313.3` ← source snapshot; shipped client config = `V4.0313.7` |
| JP | `V4.0312.3` |
| CN / US | `V4.0226.4` / `V4.0226.5` |
| EU | `V4.0219.12` |

Before the earlier correction the stack guessed `20140313` (snapshot
date) — rejected with `iOK=3 ERR_CONNECT_00`. The old `YYYYMMDD_x`
format in `KncTools/KVersionCounter/Config.lua` is the 2007-era example
shipped with the tool, not a wire value.

### A1 client prep (produced 2026-12-11)

1. **Patched KOM** — `rewrite/a1/datai015.kom` (107,257 B): only
   `Config_HK_SERVICE.lua` differs from the material repo original —
   `AddChannelServerIP_LUA("202.80.109.178", 9400)` →
   `AddChannelServerIP_LUA("127.0.0.1", 9400)` via a same-length
   bytecode patch (14-byte string constant NUL-padded to
   `127.0.0.1\0\0\0\0\0`; C-side `gethostbyname`/`ConvertUtf8ToWCHAR`
   see the NUL-terminated `127.0.0.1`). All other 20 entries are
   byte-identical; XML/header adler recomputed. Regenerate/retarget with
   `rewrite/tools/kom_write.py` (`KomWriter.replace(name, plain)` +
   `python3 kom_write.py selftest` → 4/4 green: plain round-trip,
   unchanged entries byte-identical, xml well-formed, keyc round-trip).
   Client-side load path: `TryVerifyAccount` → `ConnectedToChannelServer(
   GetPickedChannelServer().m_kServerIP, m_usMasterPort)` →
   `ECH_VERIFY_ACCOUNT_REQ` (the exe has `SERVER_GROUP_UI_ADVANCED`:
   `SetChannelServerPort` writes `m_DefaultChannelServerInfo.m_usMasterPort`,
   decompile :578689; fresh runs have no server-group map entry, so the
   config default is used).
2. **Launch** — the exe is `XP_GAMANIA_HK` (=2, publisher switch case 1,
   decompile :528454): `x2.exe <ID> <PASS>` is **required** (argv[1]=ID,
   argv[2]=PW, auto-login; otherwise it opens
   `elsonline.com.hk/news/guide_130425.asp` and `_exit(0)`). ID/PASS go
   straight into `m_wstrID/m_wstrPass` and must exist in the authdb
   (server auto-creates on VERIFY anyway).
3. **Server flags for A1** — defaults now carry `V4.0313.7`; run CH on
   **9400** (`--ch-port 9400`, the config's port) — GS address/port come
   from the CHANNEL_LIST ACK (`ip=--server-addr`, `port=--port`).
4. **Expected flow** — CH `ECH_VERIFY_ACCOUNT` → `ECH_GET_CHANNEL_LIST`
   (+ `SERVERGROUP`) → GS `EGS_CONNECT_REQ` (version gate `.7`) →
   `EGS_VERIFY_ACCOUNT_REQ` → **`ENX_USER_LOGIN_NOT`** → UDP port-check →
   `EGS_STATE_CHANGE_SERVER_SELECT` → unit/field chain as in the TS e2e
   (full chain below, §A1 execution hardening).

### A1 execution hardening (2026-12-11)

Sequence recon against the shipped exe (`X2StateServerSelect.cpp:44`
comment + decompile) confirmed the official login chain and exposed the
one fatal gap plus two wire-layout bugs; all fixed, full battery green.

**Official chain (exe):** CH `ECH_VERIFY_ACCOUNT` (Login:1143) → Loading
直連 → ServerSelect 重發 CH verify (:9168) → ACK (:9199) →
`ECH_GET_SERVERGROUP_LIST` + `ECH_GET_CHANNEL_LIST` → `EGS_CONNECT`
(:7638, version gate) → `EGS_VERIFY_ACCOUNT` (:7833, 60 s AddServerPacket)
→ **`ENX_USER_LOGIN_NOT` 解 port-check 閘** → UDP `XPT_PORT_CHECK`
(0.5 s ×10; after 10 failures the client forges its own ACK — :1216) →
`EGS_STATE_CHANGE_SERVER_SELECT` → `EGS_CURRENT_TIME` →
`EGS_SELECT_SERVER_SET` (:5654) → `EGS_MY_UNIT_AND_INVENTORY_INFO_LIST`
(:5810). The port-check gate (:1116) = `m_bENX_USER_LOGIN_NOT &&
m_bEGS_VERIFY_ACCOUNT_ACK && GetMyUser()!=NULL`.

1. **Missing `ENX_USER_LOGIN_NOT` (event 419)** — the original GS sends it
   on every `ELG_REGISTER*_ACK` success path (GSUserSession.cpp:1101 /
   :1268 / :1470 / :1653); we never did, so the shipped client would
   stall after VERIFY forever (our TS client never noticed — it does not
   gate on 419). Now sent immediately after the success VERIFY ACK in
   `HandleVerifyAccountReq` (in-process ELG_REGISTER point), payload
   `[bool m_bIsGameBang=false][KPcBangReward ctor defaults]` — wire order
   matches exe `PutInto/GetFrom(KENX_USER_LOGIN_NOT)` incl. the
   `eTAG_USERCLASS` the template wrapper writes around the nested
   `KPcBangReward` (10 fields, `CommonPacket_Global.cpp:299`).
   `testclient::DoVerify` now asserts the ENX after every iOK==0 VERIFY;
   `entry.ts` consumes + checks it right after VERIFY (otherwise it leaks
   into the strict SELECT_UNIT recvAny loop and throws).
2. **`KUserAuthenticateReq` 9 → 7 fields** — our Get read
   `m_kChannelRandomKey` + `m_charServerSN[12]` (both under flags that are
   OFF in the shipped build: `SERV_DLL_LIST_CHECK_BEFOR_LOADING` /
   `SERV_SERIAL_NUMBER_AVAILABILITY_CHECK` — neither in
   `active_flags_tw.txt`, neither anywhere in x2.exe). The exe's
   `PutInto(KUserAuthenticateReq)` is exactly
   `[bDebugAuth, UserID, Passwd, HWID, MachineID, ChannelingCode,
   ManualLogin]` — the extra 12+4 bytes made our Get over-read and the
   A1 client's VERIFY would never parse. Fixed in `packets.h/.cpp` +
   `client/src/proto/packets.ts` (`verifyReq`). Phase-2 testclient was
   self-consistent (same wrong layout both sides), which is why the
   battery never caught it.
3. **`KAccountInfo` − `m_iChannelRandomKey`** — same flag; exe
   `GetFrom(KAccountInfo)` ends at `m_wstrLastLogin`. Removed from
   `packets.h/.cpp`, `authdb.cpp` (col11 unread), `packets.ts`
   (interface + `readAccountInfo`). Everything else in AccountInfo
   (incl. `m_kAccountBlockInfo`) matches the exe verbatim.

**Audit tool** — `rewrite/tools/a1_audit.py [--all] [struct...]` diffs
field order between the Hex-Rays decompile (`x2.exe.c`) and our
`packets/event/wire*` sources. Handles: the `(unsigned int *)obj` /
`(wstring*)obj` first-member idioms, Hex-Rays alias locals (`v2 = obj`),
stale-IDB `&obj[1]` offset tails (count-only compare), inlined nested
structs (flattened via our decl), vector-element serializers printed out
of order, lowercase fields (`KServerSetData`), `using X = Y` aliases,
space-tolerant `SERIALIZE_DEFINE_PUT( X , obj, ks )`.

**Full-surface run (2026-12-11): all 217 serialized structs —
OK=198, TRIAGED=14, VERIFIED=5, BAD=0.** The triage buckets (reasons
inlined in the script's `TRIAGED` / `VERIFIED_MISSING` maps):
- *element-loop text order* (12): Hex-Rays prints inlined vector-element
  `do-while` puts at the END of the body — e.g. `KBuffFactor`'s extra
  `m_uiType/m_vecValues` are `KBuffBehaviorFactor`'s fields, not ours.
- *stale IDB type* (2): `KEGS_SELECT_UNIT_1_NOT` and `KRoomUserInfo` —
  the IDB's struct type lacks fields the CODE writes (renders them at
  shifted offsets like `&obj[1].m_iOwnerUserUID`); op sequence verified
  to equal our layout (incl. `m_mapInventorySlotSize`, `m_mapItem`,
  `m_bIsNewUnitTradeBlock`, `m_mapSpecialItem`).
- *missing symbol* (5): inlined into handlers (`KECH_GET_SERVERGROUP_LIST_NOT`,
  `KEGS_ENTRY_POINT_GET_CHANNEL_LIST_ACK`, `KPerformerInfo`) or empty
  structs (`GAME_LOADING_ALL_UNIT_OK_NOT`, `PARTY_BAN_USER_NOT`).

**Wire bug found by the full-surface run (fixed):**
`KItemInfo` had an extra `m_iGoldTicketKeyUID` (`SERV_GOLD_TICKET` is in
`active_flags_tw.txt` — that list is the **server's** `ServerDefine.h`
preprocessor dump, not the client's!). x2.exe's
`PutInto/GetFrom(KItemInfo)` is a clean 13-field chain
`… wstrExpirationDate → byteExpandedSocketNum` and the field name has
**0 hits in the whole decompile** — every inventory read on the A1
client would have shifted by 8 bytes. Removed from `wire3.h/.cpp`
(decl/ctor/copycon/Put/Get) + `wire.ts` regenerated. Lesson recorded:
`active_flags_tw.txt` ≠ client flags; the exe body is the only client
truth — always run `a1_audit.py` after touching wire structs.

**Dispatch-gap run (2026-12-11, second half):** the exe registers
`AddServerPacket(<ACK>, timeout)` for **278** distinct ACKs; after REQ↔ACK
name mapping, **222 REQs** have no handler in our GS/CH switches (the
client would wait until timeout on those flows). Triaged into:
- **Tier A — 51 stubs shipped** (`wire8.h`): source
  `typedef KPacketOK <ACK>` (+ `NPC_UNIT_CREATE_ACK` which is
  `// -> KPacketOK` at ClientPacket.h:1460). `Session::TryA1StubAck`
  (called from `Dispatch` default) replies `{m_iOK = 0}`.
- **Tier B — 10 stubs shipped** with **exe-verified PutInto layouts**
  (flag truth): RECOMMEND_USER, UPDATE_QUEST, CHANGE_MAP, EQUIP_TITLE,
  NEW_USER_JOIN, WARP_BY_BUTTON, SORT_CATEGORY_ITEM,
  CHANGE_INVENTORY_SLOT_ITEM (vec-only, no iOK), USE_ITEM_IN_INVENTORY,
  USE_QUICK_SLOT. Plus `EGS_CHECK_NICK_NAME_REQ` (plain `[wstr]` variant)
  routed into `HandleCheckNickName` with dual-layout parse.
- **Remaining** need real payload decls or game semantics
  (TALK_WITH_NPC/KQuestAck, QUEST_COMPLETE nested KCompleteQuestInfo,
  GET_SKILL/KGetSkillInfo, SEARCH/WATCH_UNIT/KConnectionUnitInfo,
  CONNECT_CHANNEL_CHANGE, CHARACTER_LIST, guild/cash/post/…): out of
  A1's normal flow — each replaces a stub when its feature lands.
Stubs are success-empty **unblocking** replies with no state effects;
`e2e` smoke-tests one Tier A + one Tier B ACK (iOK==0).

**Tier C (2026-12-11, second dispatch pass) — real-payload A1-flow
stubs, all chains verified against x2.exe PutInto:**
- `TALK_WITH_NPC` = `KQuestAck` (SERV_QUEST_CLEAR_EXPAND on: iOK, questID,
  4 reward containers -- empty), `QUEST_COMPLETE` =
  `[iOK][KCompleteQuestInfo][EGS_UPDATE_UNIT_INFO_NOT{KUnitInfo, vec,
  mapItemObtained, bGameEnd}]` (SERV_DAILY_QUEST branch on),
  `GET_SKILL` `[iOK][page][map<int,KGetSkillInfo>][SP][CSP]` (empty map),
  `INIT_SKILL_TREE`, `CHANGE_SKILL_SLOT`.
- `SEARCH_UNIT` / `WATCH_UNIT` / `GET_CONNECTION_UNIT_INFO` (typedefs) =
  `[iOK][KConnectionUnitInfo]` -- 21 fields, PVP_NEW+SEASON2+GUILD_TEST
  on, LOCAL_RANKING off (0 exe hits).
- `CHANGE_NICK_NAME` (+ ENTRY_POINT variant, echoes uid/nick/checkOnly),
  `DELETE_UNIT` (+ ENTRY_POINT, echoes uid -- **row NOT deleted**, UnitDB
  has no delete yet), `CHARACTER_LIST` with **real data** (unit rows via
  BuildUnitInfo, slot map `{SGI_SOLES: 5}`, `m_strUserID = m_accountName`
  -- ServerSelect sends this before unit select).

**Tier D (2026-12-11, third dispatch pass) — dungeon-death / shop /
item-system ACKs (chains verified vs x2.exe), `wire8.h`:**
`RESURRECT_TO_CONTINUE_DUNGEON` (AP_RESTONE on), `USER_UNIT_RE_BIRTH_POS`
(no source struct -- replies KPacketOK, safest for id-only readers),
`STOP_DUNGEON_CONTINUE_TIME`, `DUNGEON_SECRET_STAGE_ENTER_CHECK`
(honestly `bCanEnterSecretStage=false`), `USE_DEFENCE_DUNGEON_QUICK_SLOT`,
`USE_FINALITY_SKILL`, `START_CHECK_POWER` + `2014_EVENT_MISSION_COMPLETE`
(KPacketOK typedefs found only in `Common/OnlyGlobal/Packet/*.h` -- the
first audit glob missed that dir), `CHECK_EXIST_MONSTER_UID`,
`INTRUDE_START`/`QUICK_JOIN` (**iOK=1 fail-fast** -- a phantom room would
desync the room FSM), `BUY_ED_ITEM`/`SELL_ED_ITEM`/`CHECK_BALANCE`
(KGlobalCashInfo = 4x u32; balance 0 makes the shop honestly refuse),
`CHECK_SUM`, `OPEN_RANDOM_ITEM`, `REPAIR_ITEM`, `DELETE_ITEM`,
`GET_TEMP_ITEM`/`DELETE_TEMP_ITEM`, `2013_EVENT_MISSION_COMPLETE`.
Convention: iOK=0 success-empty (single-player tolerates the missing
server mutation until the next inventory sync).

**Tier E (2026-12-11, fourth dispatch pass) — 39 more flows:** room
lobby (CHANGE_TEAM/PVP_REMATCH/CHANGE_SLOT_OPEN,
CHANGE_PVP_ROOM_NAME = `[wstr][iOK]` and CHANGE_PVP_ROOM_PUBLIC =
`[bPublic][iOK]` — both field-reversed vs our habit, CREATE_TC_ROOM
**fail-fast iOK=1** + END_TC_GAME), social (REQUEST/ACCEPT/DELETE/DENY
_FRIEND, USE_MEGAPHONE, UPDATE_COMMUNITY_OPTION with the 6-char
KDenyOptions, COMMUNITY_USER_LIST with 8-field KCommunityUserInfo
incl. ED_MONITORING, TUTORIAL_STUDENT_LIST with wire3's
KTutorialUnitInfo), skill pages (RESET_SKILL, EXPAND_SKILL_PAGE,
DECIDE_TO_USE_THIS_SKILL_PAGE nesting wire3's KUserSkillPageData,
GET_NEXT_SKILL_PAGE_ED = `{iOK,iED}` via the GET_NEXT_BANK_ED typedef,
REG_SKILL_NOTE_MEMO), crafting (ENCHANT/SOCKET/IDENTIFY/SEAL+UNSEAL
typedef/RESOLVE/EVALUATE/RESTORE/EXTRACT[v before map]/MANUFACTURE
[map,iED,vec]/CONVERT/ATTRIB_ENCHANT/ATTRIB_ATTACH/ENCHANT_ATTACH/
SOCKET_EXPAND), wish list (GET = map only, no iOK), ranking
(GET_RANKING_INFO: no iOK, 6 empty vecs; wire3's KHenirRankingInfo is
the exe-correct 8-field version — HENIR_RENEWAL_2013 off).
Reused wire3's existing KDenyOptions/KTutorialUnitInfo/
KHenirRankingInfo instead of redefining (build caught the dupes).

**EGS_CHAT_REQ relay (real feature, not a stub):** `HandleChat` parses
`[cChatType][cRoomChatType][ToUID][recvNick][msg]`, broadcasts
`EGS_CHAT_NOT` (7-field layout from ClientPacket.h:709): CPT_TOTAL ->
field registry peers, CPT_PARTY -> `GetParty()` members, CPT_WHISPER ->
target session lookup (+sender echo), other channels -> sender only;
replies `CHAT_ACK` (KPacketOK) like the original server. e2e smoke:
field chat round-trips `e2e-hello`.

**Tier F (2026-12-12, fifth dispatch pass) — A1-flow closure:** 13
more ACKs with exe-verified chains — `CONNECT_CHANNEL_CHANGE_ACK`
(`[iOK][KConnectAck{0,m_udpPort,m_channelID}][KVerifyAccountAck with
Session-cached KAccountInfo][KChannelChangeInfo{empty duration map,
title 0, not pcBang, nUnitSlot=5}]` — real-ish fill, not zeros; the
cache is written in HandleVerifyAccountReq), `ITEM_EXCHANGE [iOK,vec,
map,count]`, `AGREE_HACK_USER [iOK,HUT_NORMAL]`, `FORCED_EXIT_VOTE
[uid,iOK]` (uid first), `BAN_USER` = KPacketOK, `SELECT_REWARD_BOX
[iOK]`, `START_REWARD_BOX_SELECT` -> KPacketOK (no source struct --
same ruling as USER_UNIT_RE_BIRTH_POS), `AUTO_PARTY_DUNGEON [iOK,
wstr]`, `USER_COMMUNITY_SURVEY_NEW [uid,tab,iOK]`,
`CHECK_TIME_EVENT_COMPLETE [iOK,count,vec]`,
`SUPPORT_MATERIAL_EVENT_TIME` -> struct{bool} (source typedef bool;
1-byte wire identical), `GET_ADVERTISEMENT_EVENT [vec<wstr>]` (no
iOK), `ALL_COMPLETED_QUEST_COMPLETE [iOK, vec<KEGS_QUEST_COMPLETE_ACK>]`.

**Dispatch surface, final state (2026-12-12):** the exe registers
282 distinct ACKs -> 282 REQs; 201 are handled (Dispatch cases +
TryA1StubAck kStubOk/kDupTable rows), 4 ECH handled by
DispatchChannel, **77 remaining = out-of-scope islands only**
(admin 13, guild ~15, cash/bill ~7, post/letter ~8, personal-shop
~8, riding-pet 4, wedding/couple ~7, square/battlefield 3,
friend-group/blacklist ~7, misc) per the standing scope decision
(A1 normal flow does not touch them). Measurement method: extract
`AddServerPacket(g_pMain, <ACK>)` from x2.exe.c, map ACK->REQ, minus
session.cpp `case` labels + kStubOk + kDupTable rows.
Note: /tmp/blocking.txt got clobbered mid-run (now an ACK-frequency
table) -- re-derive from the exe rather than trusting the scratch file.

**Battery (all green):** testclient P1–P5+P7 (ENX asserted), golden,
e2e, e2e:p5, e2e:field, art 7/7, tsc, build; server log shows
`V4.0313.7` and `ENX_USER_LOGIN_NOT sent` lines.

## Phase 6 — field presence + unit sync（場上同步，2026-12-11）

Two sessions in the same field now see each other: join/leave user lists
and live pose relay. This closes the Phase-3 deviation
「COMMUNITY_USER_LIST 與場上其他玩家同步未實作」.

- **wire** — `tools/gen_phase6.py` → `server/wire6.{h,cpp}` (7 types):
  `KFieldUserInfo` (CommonPacket.h:6031, TWHK flags incl. GUILD/PET/RANK
  `m_cRank`, no `SERV_4TH_ANNIVERSARY_EVENT`), `KInventoryItemSimpleInfo`,
  `KFieldPetInfo`, `KFieldFrameInfo`,
  `KEGS_CHANGE_USER_LIST_IN_SECTOR_NOT {vecNewUserList, vecDelUserList}`,
  `KEGS_FIELD_UNIT_SYNC_DATA_NOT {pos, frames, isRight, touchLine, posValue}`,
  `KEGS_FIELD_UNIT_SYNC_DATA_BROAD_NOT {uid, pos, frames, isRight}`.
  Event IDs already pinned: 566 / 567 / 570. Client `wire.ts` regenerated
  (200 structs total).
- **server** (`session.cpp`) — in-process `KFieldUserManager` equivalent:
  `g_fieldRegistry: mapID → (unitUID → Session*)` + `Session::FieldJoin /
  FieldLeave / FieldSyncRelay`. Join = both directions of
  `KField::JoinField` (to-joiner gets the users already there, existing
  users get the joiner's `KFieldUserInfo`); leave (map change, room entry
  ×4 sites incl. the party open-seating loop, disconnect `Close()`) sends
  `m_vecDelUserList`; `EGS_FIELD_UNIT_SYNC_DATA_NOT` updates the session
  pose and relays `BROAD_NOT` to peers in the same map. Poses seeded from
  the `FIELD_LOADING_COMPLETE_REQ.m_vPos`.
- **client** (`main.ts`) — `fieldOthers` map drives village rendering
  (red markers + nick/level); arrow keys / WASD move the own marker and
  push throttled `FIELD_UNIT_SYNC_DATA_NOT`s; `onUnmatched` dispatches the
  two NOTs (`dispatchField`).
- **e2e** — `npm run e2e:field` (`src/e2e_field.ts`), green on TCP and
  ws-bridge: B's CHANGE contains A's `KFieldUserInfo` (nick+level), A's
  CHANGE contains B, B's pose lands as `BROAD_NOT` (uid/pos/frames), B's
  disconnect puts its uid in `m_vecDelUserList` (6 checks).

**Client `recvUntil` fixes uncovered by C6** (both in `proto/client.ts`):
1. a skipped packet with no `onUnmatched` dispatcher was **dropped** —
   now re-queued to the tail (the CHANGE can overtake
   `GET_MY_INVENTORY_ACK` inside the entry chain), with a `setTimeout(0)`
   yield per skip so the re-queued packets cannot starve the I/O that
   carries the target (microtask spin would burn the 32-packet cap);
2. a timed-out `recvEvent` left its waiter registered — the stale waiter
   then swallowed the next arrival for a caller that had already given up;
   the timeout now removes itself.

---

## Phase 7 — ChannelServer（ECH_*，2026-12-12）

The original deployment runs `KncWX2Server/ChannelServer/` as a separate
listener; the client build carries that flow compiled in (`x2.exe`
strings `SetChannelServerPort` / `AddChannelServerIP_LUA`; active flags
`SERVER_GROUP_UI_ADVANCED`, `SERV_CHANNEL_LIST_RENEWAL`,
`SERV_GLOBAL_AUTH`, `SERV_WAIT_QUEUE_SYSTEM`). Our single
`rewrite_server` now also listens on `--ch-port` (default **9414**) and
spawns `Session(Role::Channel)` per connection — identical KNetLayer
handshake/framing, separate `ECH_*` dispatch (no GS FSM involvement).

### Wire (`wire7.h/.cpp`, 7 types via `tools/gen_phase7.py`)

| Type | Original decl | Notes |
|---|---|---|
| `KECH_VERIFY_ACCOUNT_REQ` | ClientPacket.h:5612 | TWHK-active fields: bLogin, id, password, channelingCode, machineID, bIDVerified (PASSWORD_TOKEN / DLL_LIST / SERVER_SN inactive) |
| `KECH_VERIFY_ACCOUNT_ACK` | ClientPacket.h:5716 | iOK, uid, passport, channelingCode, currentTime (MASSFILE), userID (KOG_OTP), purchaseTok (PURCHASE_TOKEN) |
| `KECH_GET_CHANNEL_LIST_ACK` | typedef KPacketOK (ClientPacket.h:274) | |
| `KECH_GET_CHANNEL_LIST_NOT` | ClientPacket.h:276 | group + `map<int,KChannelInfo>` + bonus map (RENEWAL active) |
| `KECH_GET_SERVERGROUP_LIST_ACK/NOT` | ClientPacket_Global.h:378/380 | `map<int,KServerGroupInfo>` (SERVER_GROUP_UI_ADVANCED) |
| `KServerGroupInfo` | CommonPacket_Global.h:261 | order / uid / name / ip / masterPort / ncUDPPort / enable |

Event IDs (event_ids.h): VERIFY 639/640, CHANNEL_LIST 62/63/64,
DISCONNECT 579/580, SERVERGROUP 1218/1219/1220, HACKING_TOOL 866/867.

### Semantics (session.cpp `DispatchChannel`, mirrors ChannelUser.cpp)

- `ECH_VERIFY_ACCOUNT_REQ` — `VERIFY_STATE(S_INIT)`; local `AuthDB`
  authenticate (same autoCreate + injection guard as EGS_VERIFY) → ACK
  {iOK, uid, passport, channelingCode=0, time `%Y-%m-%d %H:%M:%S`, OTP
  id} → `I_TO_AUTHENTICATED` (S_LOGINED).
- `ECH_GET_CHANNEL_LIST_REQ` (noparam) — S_LOGINED gate → ACK{0} + NOT
  with the live channel (`MakeChannelInfo()`: group 0, this process's
  ip / GS port / UDP port — same values as the EGS channel-list ACKs).
  Wait-queue (`SERV_WAIT_QUEUE_SYSTEM`) collapsed to its WQ_NONE
  pass-through.
- `ECH_GET_SERVERGROUP_LIST_REQ` (noparam) — S_LOGINED gate → ACK{0} +
  NOT with one enabled group ("솔레스", ip=server-addr, ports = GS TCP/UDP).
- `ECH_DISCONNECT_REQ` (noparam) → id-only ACK.
- `ECH_HACKING_TOOL_LIST_ACK` accepted + ignored (server-initiated scan;
  we never send the REQ).
- GS side: `EGS_DISCONNECT_FOR_CHANNEL_CHANGE_REQ` (id-only — no
  DECL_PACKET anywhere in ClientPacket.h, same family as
  DISCONNECT_FOR_SERVER_SELECT) → id-only ACK.

### Deviations

1. No publisher / OTP / MachineID / ServerSN hops — local accounts only
   (same decision as EGS_VERIFY, Phase 2).
2. No ChannelServer dup-login registry (original `KChannelUser` keeps
   its own; the GS registry still covers game sessions).
3. No 60s periodic `ECH_GET_CHANNEL_LIST_NOT` push (ChannelUser Tick
   `TM_CHANNEL_LIST`) — the list rides on the client's REQ, which is
   what the UI flow sends.
4. `ECH_GET_SERVER_TIME_REQ` unsupported — `SERV_SERVER_TIME_GET` is
   not in `active_flags_tw.txt` (its ACK decl lives behind that flag).
5. `CheckIP` allowlist and the wait-queue admission system are skipped.
6. For the A1 run the client config must point `SetChannelServerPort`
   at `--ch-port`. The config lua is inside `datai015.kom` (found
   2026-12-11 — see §A1); the patched A1 copy ships as
   `rewrite/a1/datai015.kom` with `AddChannelServerIP_LUA("127.0.0.1",
   9400)` + `SetChannelServerPort(9400)`, so A1 runs with
   `--ch-port 9400` (GS address rides on the CHANNEL_LIST ACK).

### Phase 7 test results (all green)

`./build/rewrite_testclient` → +10 checks (`[P7]`): handshake, VERIFY
(iOK / uid / passport / time / OTP id), GET_CHANNEL_LIST ACK + NOT
(live channel ip + GS port), SERVERGROUP ACK + NOT (enabled group),
DISCONNECT ACK, and the S_INIT state gate (GET_CHANNEL_LIST before
VERIFY gets no reply). Full suite green (Phases 1-5 + 7); e2e /
e2e:field (TCP+WS) / e2e:p5 / golden / art green against the restarted
server (9410 GS + 9414 CH).

## Phase 8 — SELECT_UNIT fidelity：skills / quest / spirit 種子與承載（2026-12-12）

原版新角狀態由 `dbo.gup_create_unit` 一發寫入（無道具——SP 無 item
INSERT），`DBE_GAME_SELECT_UNIT` 回填 `SELECT_UNIT_1_NOT`（skill pages +
`KUnitInfo.m_UnitSkillData` + spirit）與 `SELECT_UNIT_2_NOT`（quest）。
Phase 8 補齊這條真值鏈（此前 NOT_1/NOT_2 相關欄位全清空 = 偏離）。

### 種子真值（`DataBase/.../dbo.gup_create_unit.proc.sql`）

| 表 | 種子 | 來源行 |
|---|---|---|
| GSkill | class1→`10000`、2→`20030`、3→`30000`、4→`40010`，全 lv1、無 CS | SP `IF @iClass` 區塊（1–4；SP 無 5–9 block） |
| GSkillSlot | page1 `Slot01`=class skill（Slot02–04 未 INSERT） | 同 SP（INSERT 3 個欄位） |
| GQuests | quest `13`，`ClearData0=1` | SP `INSERT dbo.GQuests` |
| GSpirit | `@iStartSpirit` ← `GResurrectionStoneCnt.StartSpirit` | **data row 不在源 repo** → 偏離 D1 |

### 回填真值（`GSGameDBThread.cpp` SELECT_UNIT + 計算）

- skill pages ← `P_GSkill_New_SEL`（page 分頁）；GSkillSlot → `m_aEquippedSkill[0..3]`；
  無 slot 行 → `KUnitSkillData` ctor 預設 `pagesAvailable=1/active=1`。
- quest ← `P_GQuests_SEL`：`FETCH(kQuest.m_iID >> 5×ClearData)` →
  `KQuestInstance{ID, owner, 5×KSubQuestInstance}`。
- spirit：unit row `m_iSpirit`；`m_iSpiritMax = SiKSpiritTable()->GetMaxSpirit()`
  （`GSUserFunction.cpp:4750`）= SpiritTable.lua `MAX_SPIRIT=4800`。
- 剩餘 SP = `max(0, Σ_{i=2..L} (i/10+4) − used)`：公式 =
  `SkillData.lua CalcLevelUpIncreaseSkillPoint`（lua float→int 截斷；
  `XSLSkillTree.cpp:821` 呼叫）；used = `UserSkillTree.cpp:101
  InitEverySkillPage`（`CalcUsedSPointAndCSPoint` 逐 skill 查 templet，
  **查不到就 skip**）。
- `EGS_GET_SKILL_REQ` = learn-commit（`GSUserGameCommon.cpp:4339`）：
  閘 `S_FIELD_MAP/S_ROOM`；空變更表 → `ERR_SKILL_09(190)`；非空 →
  `CheckGetNewSkill`（需 NewSkillTempletVer2）。

### 實作

- `unitdb.*`：`unit_skills / unit_skill_slots / unit_quests / unit_spirit`
  四表（`sql/schema.sql` 同步）；`SeedUnitState`（create 後 insert-if-missing）
  + `BackfillUnitState`（server 啟動補種 Phase 8 之前的單位）；四個 getter。
- `session.cpp`：`TotalSkillPoint()`（ladder 公式）；`HandleCreateUnit` 接種子；
  `BuildUnitInfo` 填 `m_UnitSkillData`（slot 行）+ `m_iSpirit` +
  `m_iSpiritMax=4800`；`SendSelectUnitNotifies` NOT_1 填 page（equipped +
  acquired + remaining SP）、NOT_2 填 quest 13；`GET_SKILL` 案例改真語意
  （190/197，見上）。
- `wire8.*`：`KEGS_GET_SKILL_REQ`（TWHK flag 分析：`UPGRADE_SKILL_SYSTEM_2013`
  + `SKILL_PAGE_SYSTEM` 開、`SUB_QUEST_LEARN_NEW_SKILL` 關 →
  `{m_iActiveSkillPageNumber, m_mapSkillList}`，ClientPacket.h:2508）。
- 測試：testclient +14 checks（NOT_1 page/equipped/spirit/spiritMax、
  NOT_2 quest13 ClearData0、GET_SKILL 190/197）；e2e entry chain +4 checks
  （TS `readKEGS_SELECT_UNIT_1/2_NOT` 內容解析）。

### 偏離記錄

- **D1 StartSpirit 近似**：`GResurrectionStoneCnt` data row 不在源 repo →
  種子 spirit = SpiritTable `LEVEL×10`（lv1=10）；原版真值未知。
- **D2 used SP = 0**：rewrite 不載入 `NewSkillTempletVer2` → skill cost 未知
  → 剩餘 SP = 全額 ladder。原版對未知 templet skill 也 skip（同 code path），
  但若 2014 templet 含 skill10000 則其 cost 會被扣（差一筆）；skill10000 於
  erusodo-2026 版 Ver2 零命中（2026 renumber 未證 2014 值）。
- **D3 spirit 經濟未執行**：無入場 `CheckingSpirit` 閘、無 kill `DecreaseSpirit`、
  無每日 06:00 reset（gup_select_unit）——僅 wire 承載；tutorial/event/ship/
  henir 地牢本來就免 spirit（`UserSpiritManager.cpp:69`）。
- **D4 class 5–9 無起始 skill**：gup SP 無該區塊（原樣照抄，未補）。
- **D5 非空 GET_SKILL → ERR_SKILL_17(197)**：learn 路徑需 templet（未實作）；
  17 為該 handler 終端碼之一（SP 不足——最接近的 terminal）。
- **D6** `m_vecPassiveSkill / m_vecSkillUnsealed / SkillNote` 仍空（需 templet
  分類 / unseal 資料）；`m_iNumResurrectionStone` 仍 0（StartCnt data 未抽取）。

### Phase 8 test results (all green)

`./build/rewrite_testclient` → +14 checks 全 PASS（0 FAIL 全套）；`npx tsc
--noEmit` 0；golden / art / e2e（含 +4 NOT 斷言）/ e2e:p5 / e2e:field /
build 全綠。

## Phase 9 — 掉落生成 → 拾取 → ED 商店 → 背包（2026-12-12）

原版鏈：`EGS_NPC_UNIT_DIE_REQ`（per-live-member roll：ED 幣 + 物品
lottery）→ `EGS_DROP_ITEM_NOT`（逐人）→ `EGS_GET_ITEM_REQ`（驗證 +
`AddDungeonRewardED` + `PrepareInsert`）→ `EGS_GET_ITEM_NOT` /
`EGS_GET_ITEM_REALTIME_NOT` → `EGS_BUY_ED_ITEM_REQ`（`PrepareBuy`）
→ `EGS_GET_MY_INVENTORY_REQ`（逐分類 NOT + ACK）。本 phase 把四段全部
從 stub 改為真語意，並落地掉落/背包持久化。

### 數據真值（`tools/gen_phase9.py` → `server/phase9_data.h`，header-only）

- 輸入：`ServerResource/TW/DropTable.lua`（2128 `AddMonsterDropInfo` +
  1594 `AddToGroup` → 489 groups）、`StaticDropTable.lua`（144，
  `Enable=false` skip）、client `Item.lua`（46MB templet 子集）、
  `ShopItem.lua`（npc-sell 集 = `SALE_ITEM` ∪ `ITEM_LIST`；
  `AddShopItemGroup_LUA` 伺服器端 no-op）。
- keying：`GetDungeonIDAndDif = dungeonID+difficulty`；查找序
  `(dungeon+diff, npc)` → `(0, npc)` fallback（TW 全表用 DungeonID=0）。
  **StaticDropTable 無 30040 → 測試副本無 static drop = faithful**。
- `IsItemDropDungeon` 僅擋 91620/91630（tutorial/EL_FOREST_GATE 源檢查）
  → 30040 恆不擋。
- Templet：`{id, price, quantity, endurance, PT, IT}` + `SuitableCategory`
  （`KInventory::GetSuitableCategory` 單值重載；IT 真值
  NONE0/WEAPON1/DEFENCE2/ACCESSORY3/SKILL4/QICK5/MATERIAL6/SPECIAL7/
  QUEST8/OUTLAY9/ETC10/MEMO11/PET12/RIDING13；SKILL_NOTE 已 define）。
- 產物：1365/2424 templet（缺 1059 = Item.lua 真無此 ID，原版同 log）、
  1463 shop items。

### Roll / 拾取 / 購買真值（recon 結論）

- **factors**：contrib = `clamp(Σm_mapDamageByUser/m_iNpcMaxHP,1,1.5)/live`
  （空 map 或 HP≤0 → guard 1.0）；`fLevelFactor = LevelBalance(uLv,nLv)`
  （|Δ|≤3→1 否則 max(0,(10−Δ)/10)）；`fDungeonFactor = TypeFactor(attrib,
  diff, grade)`（MTF NORMAL1/LOW2/HIGH3/MID4/BOSS12）；ED 尚乘
  `dropRate = REE_DROP_EVENT_PROB_DEFAULT = 1`。
- **ED（NpcDropItem :1230）**：lookup 無 → 不掉；`totalED = (10+ED×npcLv)
  ×contrib×grade×levelFactor×dropRate`；gate `rand/RAND_MAX < EDProperty`；
  GPNum = boss[10,20] 否則 [2,3]；per coin = totalED/GPNum；tier
  `>0 BRONZE(127000) / >50 SILVER(127010) / >150 GOLD(127020)`。
- **物品 lottery（KLottery 移植）**：unary+group 同表（id 升序 walk、
  roulette [0,100]、超總和 = BLANK、重複 id 疊加）；`AddMultiProbRate`
  = 全案例 ×rate 且總和封頂 100；rate = `contrib × live`（fDropRate=1 →
  單次 Decision）；group 池權重各自100 → 必中。
- **拾取（DungeonRoom :7937）**：state PLAY/RESULT；uid 缺 →
  `ERR_ITEM_00(94)`；itemID 錯 → `(95? no) ERR_ITEM_05(98)`；已撿 →
  `(95)`；templet 缺 → `(97)`；`m_bIsGet` 先翻再回包；ED →
  `kNot.m_mapGetED = {ED, bonus=ED×PartyBonusRate(live)×diffRate}`
  （solo rate 0 → bonus 0）+ GS 端 `m_iED += SumED()`；物品
  `IT_OUTLAY(9)` 不入包；入包 → `EGS_GET_ITEM_REALTIME_NOT{vec}`。
- **buy（GSUserInventory :91 → Inventory.cpp :5750 PrepareBuy）**：
  templet 缺 → `(151) ERR_BUY_ED_ITEM_05`；非 debug 需
  `IsNpcSellEDItem` → `(895) _06`；price<0 → 151；`total = bDebug ? 0 :
  price×qty`（原樣尊重 debug 旗標）；ED 不足/負 → 151；空間 → 151；
  扣 ED → ACK{iOK0, ED, vec}。
- **GET_MY_INVENTORY（GSUserGameCommon :1158）**：`ST_EQUIP..ST_END`
  排除 `ST_BANK(8)/ST_E_EQUIP(9)`，非空分類各一發
  `KEGS_SELECT_UNIT_INVENTORY_INFO_NOT{cat, map<uid,slot>}` → ACK。

### 實作

- `tools/gen_phase9.py`（新）→ `server/phase9_data.h`（stage_npc.h 同
  ODR 模式，session.cpp only）。
- `room.h/.cpp`：`m_mapDropItem` + `m_nDropItemUID`（CreateDrop 回填
  bLeft/speed rand）、`MarkDropGot`、`ClearDrops`（StartGame 清空）。
- `session.cpp`：`Lot` helper（KLottery 移植）；NPC_DIE drop 區塊
  （gate = `!noDrop && dropDie`，**不含 active**——原樣）、per-member
  rolls、`ACK → DIE_NOT → DROP_ITEM_NOT` 順序；`HandleGetItem` 全鏈；
  `BUY_ED_ITEM`；`HandleGetMyInventory`。
- `unitdb.*` + `sql/schema.sql`：`unit_items`（item_uid 全域 UID 空間）+
  `GetUnitItems/NextFreeSlot/AddUnitItem`。
- wire：`wire4` `KDropItemData`/`KEGS_DROP_ITEM_NOT`/`KEGS_GET_ITEM_
  REALTIME_NOT`；`wire8` `KEGS_BUY_ED_ITEM_REQ`；`gen_wire_ts` 重跑
  （wire.ts +136 行）。
- 測試：testclient +124 checks（5 殺 npc21 → DROP 列表組成、ED 幣
  拾取入帳、94/95/98 錯誤路徑、outlay 不入包、off-sale 895、買77000
  扣價、GET_MY_INVENTORY 分類回填）；client e2e BUY 改送真 payload
  （空 map = 合法 no-op）。

### 偏離記錄

- **D1 quest drops 不做**（`SERV_QUEST_ITEM_DROP_EVENT` 開，但
  `OnNpcUnitDieForQuest`/quest dropItemIDs 鏈未實作）。
- **D2 event drops 不做**：attribute/henir/event lottery 未 roll；對
  30040 是 faithful（`IsItemDropDungeon` 源檢查使其原版也不 roll），但
  其他副本若有 event 資料會缺。
- **D3 temp inventory / slot-full 未做**（→ **Phase 16 補齊**：見下
  Phase 16 章——`IsEnoughSpaceP16` 真檢查、`NextFreeSlot` cap、
  `EGS_GET/DELETE_TEMP` 全鏈）。
- **D4 RNG**：`rand()` vs 原版 boost `minstd(42)`（KLottery 全域種子）；
  分佈相同序列不同。
- **D5 kill-time EXP 維持 Phase4b 公式**（partyRate×diffRate）；原版
  realtime EXP 另乘 DropTable contrib×grade×levelFactor——未重開既有
  已測行為（已知分歧）。
- **D6 fashion/PC房分類旗標未解析**（`m_bFashion→ST_AVARTA`、
  `m_bIsPcBang→ST_PC_BANG` 分支缺）→ **Phase 15 補齊**（gen9
  `SuitableCategory` 改吃 templet、兩分支照原 :11696）。
- **D7 buy 簡化**（→ **Phase 16 補齊 stack-merge＋space 閘**：
  `PricePvPPoint` 閘維持未做——templet 未抽該欄）。
- **D8** `KERM_GET_ITEM_COMPLETE_NOT`（結果畫面行）未發；
  `m_setGetMyInventory` once-only 閘未做（每次全量重發）。
  （→ **Phase 17 補齊**：room tally→`m_mapItemObtained`、once-only＋SELECT_UNIT 清）
- **D9** 掉落無 `SERV_ITEM_DROP_EVENT` 概率事件、無 enchant roll
  （`m_cEnchantLevel` 恆0）→ **Phase 19 關閉（verified-faithful）**：
  D9a＝TW `PaymentItemTable.lua:139` 事件整段 `--[[:137→--]]:178` 註解
  （sample 窗 2013-01-26 一小時）→ 原版永不配置、掉落恆0＝我方現況；
  D9b＝default rate `REE_DROP_EVENT_PROB_DEFAULT=1`（rate 迴圈恰一 roll
  ＝我方行為）、TW 無 GET_ITEM_DROP 實例、henir/secret/battlefield 消費端
  不可達；修正 `STAGE_LOAD_NOT` rate 欄 0→1.f＋P4 斷言（見下 Phase 19 章）。

### Phase 9 test results (all green)

`./build/rewrite_testclient` → **293 PASS / 0 FAIL**；`a1_audit` 27/0；
`npx tsc --noEmit` 0；golden / art7/7 / e2e（含新 BUY payload）/
e2e:p5 / e2e:field / build 全綠。

## Phase 10 — 裝備 / 欄位移動鏈（EGS_CHANGE_INVENTORY_SLOT_ITEM，2026-12-12）

原版**沒有** EGS_EQIP_ITEM——equip 就是 CHANGE_INVENTORY_SLOT
（`GSUserInventory.cpp:760` → `KInventory::MoveItem`，`Inventory.cpp:5268`）。
本章 port MoveItem 全語意 + equip 雙路廣播 + usageType 對齊 m_PeriodType。

### 真值（recon）

- **wire**（`ClientPacket.h:2195+`）：REQ{char fromCat, int fromSlot, char toCat,
  int toSlot, `m_iShareUnitUID`＝SHARING flag}；ACK{`vec<KInventoryItemInfo>`}
  **無 iOK**——fail 一律回預設構造空封包（=原版 `SendPacket(ACK, kPacket)`）；
  FIELD NOT{UidType, vec, int titleID}；ROOM NOT{char CEPT_CHANGE_EQUIP=1, UidType,
  vec, KStat, int title}＋ctor(CEPT_NONE, uid0)。ids 265/266/268/269
  （**267 SQUARE defer**）。ACK struct 早已存在（wire8.h Tier-F stub、欄位相同
  → 沿用，不重複宣告）。
- **MoveItem 順序**（Inventory.cpp:5273-5656）：Verify(to cat + slot<size) →
  item 存在 → src 定位 → 同位=true 空vec → IsSuitableSlot(to) →
  to=E_EQUIP: IsAbleToEquip+!broken+!sealed → to 空: setPos、vec=[src{uid0}, to] →
  to 佔用 & 雙 PT_QUANTITY 同 id: merge（inc=min(to 剩餘, srcQty)、容量=templet
  quantity；src 減到 0 → 刪行；inc=0 → 空vec no-op）→ toItem 放不進 src 位且
  toCat∈{BANK,PET,E_EQUIP}: single-cat first-empty 重置 3-vec 否則 fail →
  src=E_EQUIP 同檢查 occupant → swap、vec=[fromSlot→dst item, toSlot→src item]。
  cooltime else-if 原無 fail（no-op）；personal-shop 分支=空vec 等價。
- **IsSuitableSlot**（:938）：EQUIP→(WEAPON||DEFENCE)&&!fashion；ACCS→
  IT_ACCESSORY&&!fashion；MATERIAL/QUEST/QUICK 同類型；SPECIAL→SPECIAL||SKILL_MEMO；
  AVARTA→fashion；BANK/PET/SHARE→true；E_EQUIP→21 條 NESI 對照（fashion 配對、
  AC_* 只查 EP、title/hair 槽→default false）；E_SKILL→false；E_QUICK→
  EP_QUICK_SLOT；PC_BANG→IsPcBang；default false。pre-check：pcBang item 只能去
  E_EQUIP/PC_BANG。**IsAbleToEquip**（:1311）=templet + CompareLevel（level≥
  UseLevel）+ CompareUnitClass + !NoEquip；**CompareUnitClass**（:9888）：
  UC_NONE/ANYONE/ONE_UNIT→UT switch（UT_NONE→templet class==0 即 true、
  IsValid=ToUnitType≠UT_NONE 否則 userClass==templet；UT_ELSWORD..UT_ADD→
  userType==templet）；UC_ONE_CLASS→∈{c, DownGrade, BaseGrade}。
  IsBroken=enchant<0（永false）、IsSealed=seal≥100（永false）。
- **gen_phase9 擴充**：parse_item_templets +8 欄（useLevel/useCond/unitType/
  unitClass/eqipPos/fashion/noEquip/pcBang）；main() 以 flag-aware parse_enum 解析
  EP/NESI/UT/UC/USE_CONDITION 五張 enum + parse_class_maps 三張表；emit
  `ST_*`/`EP_*`/`NESI_*`/`UT_*`/`UCLASS_*`/`USECOND_*`、`BaseSlotSize`（TWHK）、
  `UnitClassDownGrade/BaseGrade/ToUnitType`（數值 case＋原名註解、尾
  `return 0`＝原版 `return UC_NONE`）；Items[] 14 欄（symbol 未知名即
  sys.exit）→ regen ✓ 1365 templets（抽驗 NESI_END=21、EP_WEAPON_HAND=2、
  DownGrade(100)→10/10→1、ToType(100)→1、BaseGrade 55 pairs 全對）。
- **廣播**：FIELD=`g_fieldRegistry[m_mapID]`（chat pattern，含 self）；
  ROOM=`BroadcastToRoom`（僅 RT_PVP=0/RT_DUNGEON=1；stat=GetUnitStat 填 KStat
  =GetRoomUserInfo fill pattern）。
- **unitdb**：+`MoveItemSlot`（unit+item 雙條件 UPDATE slot）/`SetItemQuantity`/
  `DeleteUnitItem`（Exec() pattern，AddUnitItem 之後）。

### 實作

- wire4.h/cpp：REQ/FIELD NOT/ROOM NOT ＋ TAG/PUT/GET（欄序=ClientPacket.h:2195+；
  ACK 沿用 wire8.h）；`gen_wire_ts` regen → wire.ts（329 structs）。
- session.h/.cpp：dispatch case 265（GET_MY_INVENTORY case 後）、
  `HandleChangeInventorySlotItem`、`SendUpdateChangeEquippedItem`；helpers
  InvSlotFromRow/InvSlotEmpty/SuitSlotP10/CompareUnitClassP10/AbleToEquipP10/
  TryMoveSlotP10（+MoveOp ops → unitdb 落庫 → reply → 廣播；merge 不 erase 行
  只記 op 防指標失效）。
- **usageType 三處改讀 period_type**（BUY / GET_MY_INVENTORY / GET_ITEM；原版
  `m_cUsageType = m_PeriodType`）＋ `m_sPeriod=0`（剩餘期間；normal=0）。
- testclient **P10**（32 checks）：exp=3900→lv4 前置（SELECT 前）＋ unit_items
  清場（elsword.db 跨 run 累積）＋ debug-buy（bDebug=原版 GM cheat：0 價＋跳
  seller 閘）5 物：equip ring→ACK2+FIELD NOT、GET 排除 E_EQUIP＋usageType、
  unequip、lv6 拒/ lv4 武器過（UseLevel/ONE_UNIT class gate）、wrong-slot 空
  ACK、swap ring/neck、partial-stack merge（sqlite 50/1 → 51 刪行）、
  tutorial room（m_RoomType=1）equip→ROOM NOT（CEPT/stat/title0）→unequip→
  LEAVE。

### 偏離記錄（Phase 10 D）

- **D10-1** `GetEquippedStat`/`CalcCommonItemStat`（XSLCharacterStatTable.cpp:246
  裝備加成）→ **Phase 11**；ROOM NOT 的 KStat 只填 base（GetUnitStat）。
- **D10-2** SQUARE NOT（267）不做（無 square 房）；titleID 恆 0（title manager
  未做）。
- **D10-3** pet/share-bank 遷移不可用：share size=0 → 原版 size-0 檢查即拒
  （空 ACK faithful）；FROM-share 以空 ACK 代替原 async DB round-trip；
  personal-shop 分支跳過（空列表等價）。
- **D10-4** 無 inventory lock（原版 never locked）；cooltime bookkeeping 略
  （該分支原無 fail 路徑）；滿 stack merge = no-op（原樣 inc=0 空vec）。
- **D10-5** broken/sealed 檢查退化為 enchant<0 / seal≥100（列永不帶此狀態）；
  `usage_type` 欄仍寫 IT_*、**讀改 period_type**（欄位讀寫分離）。
- **D10-6** GetEmptyCategorySlotForItem 用 single-cat overload（原 multi-cat
  loop 只在 toCat∈{BANK,PET,E_EQUIP} 觸發，語意等價）。
- **D10-7** 我方 P4 client 的 CREATE_TUTORIAL `m_RoomType=-1`（KRoomInfo ctor
  預設）——P10 測試改送 RT_DUNGEON=1 才過廣播閘；原版 x2.exe 實送值未驗。
- **D10-8** UC_ONE_CLASS equippable（二轉武器 lv48）在測試不可達（lv4 單元）
  ——只驗了 ONE_UNIT/UT 路徑。

### Phase 10 test results (all green)

`./build/rewrite_testclient` → **324 PASS / 0 FAIL**（P10 段 32 checks）；
`a1_audit` 27/0；`npx tsc --noEmit` 0；golden / art7/7 / e2e / e2e:p5 /
e2e:field / build 全綠。

## Phase 11 — 裝備 stat 加成（GetEquippedStat / CalcCommonItemStat，2026-12-12）

原版 stat鏈：`GetRoomUserInfo`（GSUserFunction.cpp:11547）依房型分派
`CalculatePvpUnitStat`(:12033) / `CalculateDungeonUnitStat`(:12136) → 內部呼叫
`m_kInventory.GetEquippedStat`（Inventory.cpp:2198）→ 每件 E_EQUIP 裝備走
`CXSLCharacterStatTable::CalcCommonItemStat`（XSLCharacterStatTable.cpp:246，
A/B/C 三表公式）或 flat `m_Stat` 路徑。本章 port 此核心並接到所有 KStat 填充點。

### 真值（recon）

- **CharacterStatTable.lua**（A/B/C 三表）：從 **kaze170/Els_HK_2014-03-13
  `data/data036.kom`** 抓出（`gh api contents` + `kom.py` 解 Algorithm=2：
  `keyc_decode`（XORCRC，seed=檔名）→ zlib → 內層為 KOG patched LuaJIT bytecode
  magic `1b4b4c81`，改 `1b4c4a01` 後以 lupa/luajit20 執行 dump）→ 明文重建為
  **`rewrite/tools/data/CharacterStatTable.src.lua`**（committed，gen 輸入）。
  列結構 = TDT 序（TDT_TYPE=1..TDT_HP=6）：`{enum, atkP, defP, atkM, defM, hp}`。
  EQIP 5 列（WEAPON_HAND/BODY/LEG/HAND/FOOT）、CHARACTER 9 UT、SECOND_CLASS
  23 二轉（= 全部二轉，故「class 在表中」⇔ IsSecondChangeJob）。
- **公式**（XSLCharacterStatTable.cpp:329/:348，float 原樣、ROUND=floor(x+0.5)）：
  `CalcAtkDefStat(A,B,C,D=UseLevel,E=RelLV)`：cal1=A+A*(D+E-1)*0.15；cal2=B*0.8；
  cal3=B*(D+E-1)*0.0225；result=floor(C*(cal1-cal2-cal3)+0.5)。
  `CalcHPStat`：cal1=A+A*(D-1)*0.15；cal2=B；cal3=B*(D-1)*0.15；
  cal4=(E/10)*(cal1-cal2-cal3)；result=floor(C*cal4+0.5)。
  A=GetAData（二轉 class 表否則 type 表）、B=type 表、C=EP 表；RelLV =
  sockets(0, defer) + templet `m_Stat_Relation_Level` bytes。
- **GetEquippedStat 順序**（Inventory.cpp:2215-2460）：E_EQUIP 0..20 迴圈 →
  skips：PT_ENDURANCE&&endurance<=0、enchant<0、templet null、level<UseLevel →
  setID 收集（defer）→ IsCommonItem（= rel 任一非0，XSLItemManager.cpp:322）？
  CalcCommonItemStat（+sockets rel defer）: flat `m_Stat` int 截斷 →
  template socket option（defer）→ enchant rate（enchant恒0→1）→ item/random
  socket options（defer）→ set bonus（defer）。
- **Item.lua** 新欄位：`m_Stat = {partial floats}`（37311 件）與
  `m_Stat_Relation_Level = {partial bytes}`（單行/多行兩格式）→ gen 抽取。
- **PVP resize**（CalculatePvpUnitStat）：PCC_PLAY+default：每 stats =
  `(int)lv1 + (int)((base-lv1)*0.1f)`；equip atk/def ×0.1（HP 不縮）、skill/guild
  ×0.1（=0）；HP 終式 = `(int)(lv1.hp*2.7f) + (int)((equipHP+base.hp-lv1.hp)*0.6f)`
  （base HP 賦值行在原版被註解掉）。PCC_FREE/TOURNAMENT：只 lv1（HP ×4.5、
  無 equip）。PCC_NONE：僅 log。
- **填充點（原版）**：KUnitInfo.m_kStat（SELECT_UNIT :4742）＝**僅 base**
  （不加 equip，本實作維持不變）；KRoomUserInfo 全站 = GetRoomUserInfo 分派。

### 實作

- **gen_phase9**：`--char-stat-lua` 解析三表（enum 值走既有 flag-resolved
  ep/ut/uc enum）→ emit `CharStatRow` + `StatTableRow_{eqip,character,second}[]`
  + `FindEqipStat/FindUnitTypeStat/FindClassStat`；ItemTemplet +12 欄
  （statHP/AtkP/AtkM/DefP/DefM、rel×5、isCommon）→ Items[] 26 欄；wanted 加
  10040201（P11 golden）。regen ✓ 1365 templets（606 common）。
- **session**：`CalcAtkDefStatP11/CalcHPStatP11/CalcCommonItemStatP11`
  （anon ns，公式 float 原樣）；`Session::GetEquippedAddStat`（E_EQUIP 列 +
  skip 規則 + flat/common 分支）；`Session::FillRoomUserStat(out, roomType,
  channelClass)`（PVP resize / dungeon plain 分派）→ 接5 站：PVP create
  （RT_PVP+req channel）、tutorial create（RT_DUNGEON，原 :2184 明示）、
  JOIN_ROOM（依 room type）、party-open（RT_DUNGEON）、ROOM NOT（Phase10
  站，依 room type+channel）。
- testclient **P11**（19 checks）：wipe+exp3900→lv4、debug-buy 63000/10040201/
  2004000、tutorial room、以「equip NOT − unequip NOT」全量 delta 斷言：
  ring HP+1200（flat）、common weapon **AtkP+393 / AtkM+535**（CalcAtkDefStat
  golden，A==B 首轉 → HP delta 0）、flat weapon AtkP+209/AtkM+285、
  unequip 還原 base。

### 偏離記錄（Phase 11 D）

- **D11-1** sockets 全套（item/random/template `GetSocketOptionStat`、%
  option 系統、`kAddStatRelLevel`）＝0 傳入（templet 自帶 RelLV 仍套用）。
- **D11-2** set bonus（m_SetID → GetSetItem/GetEquippedSetItemCount）→
  **Phase 15 done**（m_SetID 已解析、§9 已 port，見章尾）。
- **D11-3** enchant-rate 表（GetEnchantRate）未搬：enchant 恆0→rate=1
  （identity）；非0 enchant 不可達 → **Phase 20 關閉**（P13 後 enchant>0
  可達 → `SetEnchantRate` 表經 gen_phase13 → `Phase13::EnchantRateFor`
  接上 GetEquippedStat step6；見 Phase 20 章）。
- **D11-4** title / pet / skill / guild stat 貢獻＝0（各系統未實作）；
  dungeon path = base + equip only。
- **D11-5** PVP resize 已實作（PLAY/default、FREE/TOURNAMENT lv1-only）但
  **無 golden 測試**（P5c 只覆蓋 fill 不斷言值）；dungeon path 有 golden。
  Multiply* 原始 header 不在樹內 → 以 `(int)((float)v*f)` trunc 假設（D11-5b）。
- **D11-6** `CHAR_LEVEL_UP` stat refresh NOT（:8393）未發；等級變更於下次
  fill 生效。
- **D11-7** `GetEquippedStatOnlyGMWeapon`（GM weapon）、Valentine ring 的
  dungeon-ID gate、bIsDungeon socket 區分（sockets defer 連帶）未做。
- **D11-8** CharacterStatTable = **HK 2014-03-13** client（kaze data036）；
  TW 同期值假設一致（未驗）。KUnitInfo（SELECT_UNIT）維持 base-only＝原版。
- **D11-9** original LIF/CHECK 失敗路徑（A/B/C 表缺列）→ 我們跳過該件裝備
  （log-free continue）。

### Phase 11 test results (all green)

`./build/rewrite_testclient` → **346 PASS / 0 FAIL**（P10 32 + P11 19）；
`a1_audit` 27/0；`npx tsc --noEmit` 0；golden / art7/7 / e2e / e2e:p5 /
e2e:field / build 全綠。

## Phase 12 — sockets：裝備 stat socket 段（讀）＋ EGS_SOCKET_ITEM 插入（寫），2026-12-12

原版 socket 鏈分兩側：**讀**＝`GetEquippedStat`（Inventory.cpp:2198）每件
裝備的 socket 段（step-NEW level-linked 併入預速率 base → rate →
instance(F) → random(F) → templet(F)；HP-rate 經 `fTotalIncHPRate`
跨件累積、`uiHP_OnePoint=100+15*(iItemLevel-1)`）＋ common 物品的 socket
rel 疊進 `CalcCommonItemStat`；**寫**＝`EGS_SOCKET_ITEM_REQ`
（ClientPacket.h:4363/4369、PUT ClientPacket.cpp:6247）→
GSUserInventory.cpp:3523 gate 鏈 → Inventory.cpp:13743 `SocketItem`
（14 步）→ `GetResultItem`（XSLSocketItem.cpp:1036 池 lottery）→
`Get/SetItemSocketOption`（lazy-grow）→ persist → ACK。

### 真值（recon）

- **OptionItemData**（socket 選項表）：kaze170 HK2014-03-13 `data036.kom`
  → `OptionItemData.lua`（kom.py 同 CharacterStatTable 解法）→ pipe tsv
  **`rewrite/tools/data/OptionItemData.src.tsv`**（7078 筆；STAT 序 =
  AtkP,AtkM,DefP,DefM,HP ≠ KStat 序、REL 同序、F flags = D/P/O/L、
  HP:x = rate）。**OVER_LAP(O)** 原版 `m_bOverlap` 僅 parse 從未 read
  → 我們同為不 gate。
- **SocketItemTable_TW.lua**（UTF-8 BOM）：kSocketRandom（type→group
  lottery）192 筆＋kSocketGroup（enchant 範圍→option lottery）3574 筆。
- **`gen_phase12.py` → `server/phase12_data.h`（12071 行）**：7078
  SocketDataRow（stat/REL 生成端**重排 KStat HP-first** `[v4,v0,v1,
  v2,v3]`）＋ `FindSocketData`（lower_bound）＋ SDT/MSI enum＋
  GetSocketDataType/IsMagicStoneItemID/GetSocketCount（TWHK flag
  resolved）。runtime 驗：511=defP+20、40706=HP rate0.03、109945→SDT1、
  count NORMAL-w1/RARE-w2/ELITE-d2/IG_NONE→-1。
- **GetSocketOptionStat**（XSLSocketItem.cpp:1362）：levelLinked subset
  不符 skip、D/P gate、HP-rate 累積封頂 0.5、flat HP =
  `(int)((rate+0.0005)*100) * uiHP_OnePoint`、stat flat =
  `(int)(m_fX * (linked ? level+addLevel : 1))`。
- **SocketItem 14 步**（Inventory.cpp:13743–14160／handler3523–3700）：
  trade652→cheat16→find392→bank569→broken386→templet393→noEquip398→
  slot bounds392→IsMagicStone395→ED394→qty395→GetResultItem roll
  （fail=1）→扣石→SetItemSocket／SetItemQuantity／DeleteUnitItem／
  SetUnitED→ACK{iOK,ED,itemUID,vecUpdated}。debug=1 繞過賣家門
  （handler:831）。
- **CalcInsertSocketCost**（:1287）：grade factor UNIQUE2.5/ELITE2.0/
  RARE1.5/NORMAL1.0、fashion=1000×f、空 slot=(int)(price×0.01×1×f)、
  佔用×3。
- **GetResultItem**（:1036）：SDT→kSocketRandom group lottery→
  kSocketGroup→fashion?20:(useLevel==0→8)→enchant range walk→option
  Decision；result==0(BLANK)→fail。

### 實作（本 Phase）

- **wire8**：`KEGS_SOCKET_ITEM_REQ{m_iItemUID, m_mapSocketInfo, m_bCheat}`
  ＋ `KEGS_SOCKET_ITEM_ACK{m_iOK, m_iED, m_iItemUID,
  vector<KInventoryItemInfo>}`（欄序 = ClientPacket.h:4369 驗）。
- **unitdb**：`item_socket` 表（item_uid → socket int array）＋開機
  PRAGMA/ALTER、`ItemRow.sockets`、digit-run 解析、`SetItemSocket`。
- **session.cpp**：anon-ns Phase12 helpers＝`AddSocketRelP12`／
  `TempletSocketsP12`（kSockOptPool slice）／`SocketOptionStatP12`
  （上列語意）／`SocketOptionAtP12`（**非 const lazy-grow**，bounds
  idx∈[0,maxCount)）／`SetSocketOptionAtP12`／`CountAssignedSocketP12`／
  `SocketRollsP12`（kSocketRandom/kSocketGroup→KLottery 一次建）／
  `GetResultItemP12`／`CalcInsertSocketCostP12`；**`CalcCommonItemStatP11`
  +`extraRel` 參數**（instance+templet rel 疊入 common）；
  **`GetEquippedAddStat(add, bIsDungeon)`** 段序 = 原版（skip
  end≤0/enchant<0/templet null/level gate → §5 base common/flat →
  §NEW linked 預速率 → §6 rate（enchant0→1）→ §7 instance(F) → §8a
  random(F，恒空) → §8b templet(F)；§9 set → Phase 15 port）；
  `FillRoomUserStat` 兩呼叫點 PVP→`false`、else→`roomType==1`。
- **`HandleSocketItem`** 全鏈＋dispatch case（CHANGE_INVENTORY_SLOT
  case 後）＋`session.h` decl。**cheat gate**＝原 UAL_GM → 我方
  `m_bCheat` 一律拒（ERR 16，D-note），正測走正常 RNG。
- **socket fill**：`InvSlotFromRow`＋GET_MY_INVENTORY
  `m_vecItemSocket=r.sockets`；ACK vec 走 InvSlotFromRow（含 sockets）。

### Phase 12 defer（D12）

- **D12-1** set bonus 段⑨ → **Phase 15 done**（SetItem 真源＝
  `ScriptData/ItemTemplet.xlsx` `SetItem` sheet，公開 kom 源皆無）。
- **D12-2** appraise/identify 鏈 → `m_vecRandomSocket` 恆空、§8a no-op；
  cash-avatar `ItemTypeSocketList`。
- **D12-3** EXPAND（EGS_SOCKET_EXPAND_ITEM；material 段 11050+ 未讀）
  → **Phase 14 done**（HandleSocketExpand 全門鏈 BOSS_08..19、material
  id gate＝FieldBossData 117434/117435、max expanded=1；P14 測試覆蓋）。
- **D12-4** pet aura／KStatIncreaseRate（`GetSocketOptionIncreaseRate`
  僅 UserPet.cpp:205 呼叫；rate 欄原版只在 pet 路被消費）。
- **D12-5** enchant-rate（enchant 恆 0 → rate=1）、PCBang 檢查、
  inventory-lock guard。
- **D12-6** level-linked（L flag）選項在 equippable 池**無 fixture**
  （資料面 0 筆）→ 段⑦⑧b code 照 port、無 golden；OVER_LAP 原版
  parse-only → 不 gate。
- **D12-7** UAL_GM cheat 正測不可達 → 全部正測走正常 RNG 路徑。

### Phase 12 test results (all green)

`./build/rewrite_testclient` → **377 PASS / 0 FAIL**（P12 +31）。
fixture 真值（**Item.lua `m_vecSocketOption` 糾正**：舊掃描聲稱
30169→511／30167→40706 是錯的，Item.lua 真值 = 2601/2602 全 0
no-op）→ 改用 **30165**（FACE3 ep19→slot13、flat def 30/30、opt2301
HP-rate0.01）／**30177**（BODY ep20→slot14、flat atk3/3 def18/18、
2302 rate0.02）／**30186**（ARM ep22→slot16、flat atk -15/-15
def10/10、2306 rate0.06）：三件同裝 → HP+1305（=9×145，**共享
fTotalIncHPRate**）、atkP/atkM −12、defP/defM +58；武器 10040201
（RARE→2 socket、common393/535 delta 回歸）＋石 109945（qty100→98）；
negative = 16／395／392；cost 空 slot 336、reroll ×3 = 1008；
insert 後 equip delta 以 `phase12_data.h` 自算（rolled opt）；
`item_socket` SQL round-trip。`a1_audit` **29/0**（wire8 納入 DECLS、
+KEGS_SOCKET_ITEM_REQ/ACK 對 x2.exe decompile）；`tsc --noEmit` 0、
golden、art 7/7、e2e、e2e:p5、e2e:field、build 全綠。



## Phase 13 — item lifecycle：EGS_ENCHANT / EGS_DELETE / EGS_REPAIR（寫），2026-12-12

原版三鏈分佈：**ENCHANT**＝GSUserInventory.cpp:3115 handler（gate、ED 扣、
ACK）→ Inventory.cpp:12289 `EnchantItem`（gate→ED→石→roll→aux→apply→
石耗）；**DELETE**＝GSUserInventory.cpp:1145 → Inventory.cpp:4945
`DiscardItem`；**REPAIR**＝GSUserInventory.cpp:1476 → Inventory.cpp:8347
`RepairItem`＋`GetRepairItemDiscount`＋`GetZeroOfEndurancebyEquippedItem`
（僅餵 NOT）。三支原為 TryA1StubAck 空 ACK stub（Phase 13 起改 Dispatch
真 handler，stub 已刪）。

### 真值（recon）

- **EnchantTable.lua**（KncWX2Server/ServerResource/TW，strip `--[[..]]`
  ＋行註解）→ **`tools/gen_phase13.py` → `server/phase13_data.h`**：
  `kProb[21]`（normal 權重 5 維）、`kProbRare[10]`（rare 表僅 lv1–9）、
  `kProbPlus[21]`、`kProbEvent[21]`、`kSupportLimit=10`、`kStoneInfo[18]`
  （useLevel 區間→石 id）、`kSupport[9]`/`kSupportEvent[50]`、
  `kRestore[17]`/`kRestoreEvent[40]`、`kEnchantPlus[9]`（75000300–08）、
  `kDestroyGuard[9]`（75000310–18）＋ helpers
  `StoneForLevel/FirstInLvRange/SupportForLevel/CollectLv`。
- **XSLEnchantItemManager**（:195/:1039）：table pick＝rare>plus>normal；
  lottery＝`KLottery::Decision` 升冪 case 序（我方 `Lot/LotAdd/LotDecide`
  同序）→ 回傳 `ERR_ENCHANT_RESULT_00..04`＝NetError **387–391**；
  level 不在表 → `map.find` fail → 整 call false → **ERR_ENCHANT_ITEM_06
  (372)**（rare 石 target lv≥10 必 372）；Decision blank → clamp **01**。
  `IsEnchantEvent`＝GameSysValTable 事件列被註解 → 恆 false →
  `kProbEvent` runtime 不走（event 恆 0）。
- **EnchantItem gate 序**（Inventory.cpp:12334–12473＋handler:3115）：
  trade/pshop **652** → m_bDebug&&!GM **16** → lock（D12-5 pass）→
  `GetEnchantLevel` 前置（row 缺→**369**，先於 EnchantItem 的 366）→
  templet 缺 **367** → bank **570** → sealed **586**(pass) → pcBang
  **690**(pass) → canEnchant=false **369** → enchant<0 **378** →
  support limit＝IsEnchantEvent?event:normal → 超 `kSupportLimit` **377**
  → lv<0||≥20 **370** → ED＝weapon `(int)(price*.1*.5)`／defence
  `(int)(price*.1*.1)`、他類 **368**、不足 **373** → 石（MULTI ON：
  `kSupportEvent` 向量按 useLevel 庫存優先→否則 `StoneForLevel`、≤0
  **372**；else bIsRare?Rare:Normal 四石）→ 缺石 **371** → E_EQUIP
  **374** → roll(level+1) → aux（support/plus/guard 各查
  `FirstInLvRange`/`CollectLv`＋庫存：≤0→**376**、缺→**375**、各耗1）
  → apply（00→+1、01→不動、02→−1、03→0、04→`−2*level` clamp 可負
  =破損）→ 石恒耗1 → ED 扣（monitor OFF：`m_iED-=iED`）→
  `result==01` 早 ACK（不落 DBE，qty 留 buffer＝D13-5）否則 persist
  → ACK{iOK=0, ED, result, uid, itemID, vec}。**ACK vec 順序＝
  [support?][plus?][guard?][target][stone]**。support 可把 02/03 轉 01；
  guard 可把 04 轉 01。
- **DiscardItem**（:4945）：row/templet 缺→**97**；pcBang pass；bDebug
  拒；`priceType==SPT_NONE && IT_QUEST`→**789**（DELETE_PERIOD_ITEM
  OFF → IT_QUEST 分支；period>0 無 gate）；PT_QUANTITY：qty≤0→**746**、
  >持有→**97**、==持有→刪 row（info＝空槽）否則減量（info＝新 row）；
  非堆疊 qty≠1→**97**、==1→刪 row。handler＝state＋lock(D)，**無 trade
  gate**。
- **RepairItem**（:8347）：state(ROOM,FIELD_MAP)+lock(D)；
  `GetZeroOfEndurancebyEquippedItem`（E_EQUIP 且 end≤0）只餵 NOT 不擋
  流程；fail（templet 缺/非 PT_ENDURANCE/ED 不足）→**100**；cost＝
  Σ`(int)(repairED×(10000−end))`、discount＝掃 E_EQUIP 的 templet
  socket options＋instance sockets `repairPriceSale` 疊加、clamp≤1、
  `level<useLevel` 跳過（**title discount**＝GetRepairTitleDiscount
  title id、**buff 加成**＝無 buff model → 恆 0，D13-6）；ED_MONITORING
  OFF→`m_iED−=iED`→SetUnitED；iVP=0→ACK{iOK,ED,APoint=0,vec}。NOT：
  roomUID≠0 && type∈{PVP,DUNGEON} && 非空 → `ERM_SET_UNIT_INFO_NOT`
  （**未模擬→D13-1**）＋ **REPAIR_ITEM_NOT 只發自己**（filter
  zeroEndurance 對應列；struct＝wire4 `KEGS_CHANGE_EQUIPPED_ITEM_IN_ROOM_NOT`
  ctor CEPT_NONE）。
- **NetError（line−5 驗）**：0、16、97、100、652、746、789、ENCHANT
  00..12＝**366..378**（05=371,06=372,10=376,11=377,12=378）、RESULT
  00..04＝**387..391**、BANK_02=570、PC_BANG_00=690。
- **flags（active_flags_tw.txt）**：ON＝ENCHANT_PLUS、
  SUPPORT_MATERIAL_LIMIT、SUPPORT_MATERIAL_ENCHANT_EVENT、
  EVENT_ENCHANT_STONE_MULTI、EVENT_SUPPORT_MATERIAL_MULTI、
  DESTROY_GUARD_ITEM、TITLE_REPAIR_DISCOUNT、INVENTORY_LOCK、PC_BANG_PRE、
  PVP_NEW_SYSTEM；OFF＝DELETE_PERIOD_ITEM、ENCHANT_LIMIT、
  ENCHANT_PLUS_EVENT、MULTIPLE_BLESSED、EVENT_RESTORE_*、ED_MONITORING、
  ENCHANT_ABUSER_LOG。
- **數據 sidecar**：`tools/data/OptionItemRepair.src.tsv`（44 筆
  repairPriceSale＝0.005/0.05/0.1/0.2）→ gen_phase12 `--repair-data` →
  `phase12_data.h`；`gen_phase9` +3 欄（canEnchant/priceType/repairED，
  10040201=(t,0,2.4)、30165=(f,0,0)、SPT_NONE=0/CASH=1）。

### 實作（本 Phase）

- **wire8**：三 REQ 補齊＋GET/PUT（`ENCHANT{uid,rare,new,support,plus,
  guard,debug}`、`DELETE{uid,qty}`、`REPAIR{vector<uid>,uid}`）。
  **exe 真值：REPAIR REQ 序列化僅 `m_vecItemUID`**（x2.exe.c:596239/
  596245 單欄 PutInto/GetFrom；decl 尾端 m_iItemUID 不上線、handler
  亦不讀）。三 ACK（Phase 12 已在）維持。
- **unitdb**：`SetItemEnchant`／`SetItemEndurance`（UPDATE
  unit_items.enchant_level / endurance）。
- **session.cpp**：Dispatch +3 case（SOCKET_ITEM 後）＋刪 TryA1StubAck
  三 stub；anon-ns helpers＝`FindConsumableP13`（ContainingThisItem：
  user-inv cat 1–7、PT_QUANTITY 取最小堆疊、uid 序）、
  `RepairDiscountP13`（E_EQUIP＋socket repairPriceSale 疊加、clamp1）、
  `EnchantRollP13`（table pick＋`LotDecide`→387..391／-2→372／blank→
  388）；三 handler＝`HandleEnchantItem`/`HandleDeleteItem`/
  `HandleRepairItem`（＋session.h decl）。ED 每請求讀 DB（無 memory
  cache）、SQL 中途可見（handlers re-query）。
- **persist**：Enchant＝SetItemEnchant＋扣過的 aux/stone 列
  （`quantity<=0`→DeleteUnitItem 否則 SetItemQuantity，**含部分扣減**
  ——首版只 persist 歸零列、部分扣減掉 DB，已修）＋SetUnitED；
  Delete＝DeleteUnitItem/SetItemQuantity；Repair＝SetItemEndurance×n＋
  SetUnitED。

### Phase 13 defer（D13）

- **D13-1** REPAIR 的 `ERM_SET_UNIT_INFO_NOT` room→CN relay 未模擬
  （我方 REPAIR_ITEM_NOT 的 m_kGameStat/m_iEquippedTitleID 亦零值
  填充）。
- **D13-2** `IsEnchantEvent` 事件窗（GameSysValTable 事件列註解）→
  `kProbEvent` runtime 恆不走；事件窗若開需重接
  → **Phase 20 關閉（verified-dead）**：TW `GameSysValTable.lua:205-206`
  `SetEnchantEventStart/EndTime` 整行註解 → default CTime（1970）→
  `m_tEventEnchantEnd <= tNow` 恆 false → `IsEnchantEvent()` 恆 false
  ＝我方恒不走（與 D9a 同型；handler 註解已載）。
- **D13-3** trade/pshop gate **652** 有碼未測（需活躍 trade session）。
- **D13-4** IsEnchantAbuser／abuser log NOT／ENCHANT_ABUSER_LOG（flag
  OFF）。
- **D13-5** result==01 原版跳過 DBE（qty 留 inventory buffer 由下次
  flush 帶出）→ 我方一律立即 persist 同最終狀態（偏離，狀態等價）。
- **D13-6** title repair discount（title 未 model）＋ global/defence
  dungeon buff 加成（無 buff model）→ discount 僅 socket 面。
- **D13-7** sealed（IsSealedItem→586）／pcBang（→690） gate 恆 pass
  （對應 Phase 14 SEAL/UNSEAL 與 pcBang 島）
  → **Phase 20 關閉**：sealed 半＝**596**（`ERR_ENCHANT_ITEM_14`＝
  NetError_def.h:601 line−5；原註586 是 SEAL handler 的 broken 錯——
  ordinals 重算修正）已實作＋正測；pcBang 半＝690（`IsDBUpdateItem`
  false＝pc-bang 權益授予品 `NotDBUpdateItem`）資料死：授予系統＝
  D14-2 孤島、Item.lua 零 `m_bIsPcBang` templet → 恆 pass 忠實。
- **D13-8** UAL_GM cheat 正測不可達（m_bDebug 恆拒 16）；
  inventory-lock guard（D12-5 維持）pass。
- **D13-9** restore scroll（kRestore/kRestoreEvent、RESTORE_SCROLL_*
  flags）→ Phase 14 RESTORE_EVALUATE 一併。

### Phase 13 test results (all green)

`./build/rewrite_testclient` → **450 PASS / 0 FAIL**（P13 +73）。
`Test_P13_Lifecycle`：正＝10040201 lv0 normal roll（fee 1680＝
`(int)(33600*.1*.5)`、石 100→99、result 分支 lv1/lv0、ED/SQL persist）
＋ lv2 rare roll（SQL 插 152000121、fee 同、石 10→9、lv 3/2 分支）；
negative＝16／369(canEnchant)／370(SQL lv20)／373(SQL ed=100)／
371(刪石)／374(SQL E_EQUIP 列)／375(support 缺，且 ED/lv/石全不變)；
DELETE＝整堆 100→刪列、partial 50−20=30、0→746、31>30→97、非堆疊
2→97、缺 uid→97、quest 90070→789；REPAIR＝end4000→cost14400＝
`(int)(2.4*6000)`（無 socket option→discount 0）、endurance persist
10000、multi-uid vec==2（已滿列 cost0）、缺 uid→100、量列→100；
tutorial room 內 E_EQUIP end0 修復 → ACK＋**REPAIR_ITEM_NOT** 列還原
10000。`a1_audit --all` **35/0**（+ENCHANT/DELETE/REPAIR REQ/ACK 對
x2.exe；REPAIR REQ 依 exe 單欄）。client：`tsc --noEmit` 0、golden、
art 7/7、e2e（Tier E stub 測試改真語意：ENCHANT uid0→369、
DELETE uid0→97、REPAIR 空列→0）、e2e:p5、e2e:field、build 全綠。

## Phase 14 — item economy：SEAL/UNSEAL、IDENTIFY、EVALUATE、RESTORE、SOCKET_EXPAND、USE_ITEM（寫），2026-12-12

原版八鏈分佈（GSUserInventory.cpp handler → Inventory.cpp core）：
**SEAL**＝:7103→SealItem:16612；**UNSEAL**＝:7198→UnsealItem:17060；
**IDENTIFY**＝:3932→IdentifyItem:14868；**ITEM_EVALUATE**＝:8639→
ItemEvaluateCheck:20086＋ItemEvaluateResult:20265；**RESTORE_ITEM_EVAL**
＝:8770→RestoreItemEvaluateCheck:20372＋RestoreItemEvaluateResult:20557；
**RESTORE_ITEM**＝:6432→RestoreItem:13378（D13-9 併入）；
**SOCKET_EXPAND**＝:10922→UpdateExpandedSocketNum（D12-3）；
**USE_QUICK_SLOT**＝:1232→UseQuickSlotItem:5137（VERIFY_STATE 僅
S_ROOM）；**USE_ITEM_IN_INVENTORY**＝:4055→OnUseItemInInventory
（GSUserFunction.cpp:7279）→UseItemInInventory:15438。九支原為
TryA1StubAck 空 ACK stub → Phase 14 起改 Dispatch 真 handler。

### 真值（recon）

- **SEAL gate 序**（SealItem＋handler:7103）：trade/pshop **652** →
  lock **1030** → dest 存在 **579** → bank **570** → templet **580** →
  type∈{weapon,defence,accessory,goldticket,fashion} **581** →
  E_EQUIP **582** → 已 sealed **583** → endurance 滿（PT_ENDURANCE
  且 end<10000）**584** → period>0 **585** → broken **586** →
  `!m_bVested` **587** → count≥max（**255 例外**）**588** → grade→
  scroll（CI_SEAL_ITEM_NORMAL214370/RARE214380/ELITE214390/
  UNIQUE214400）不 match 且 event 變體（COBO160372/160373/160794、
  RURIEL83000290-93、ARIEL82214370-80，三 flag ON）依序不中
  **589** → scroll qty≥1 **591** → `Seal()` **590** → 扣捲 1 →
  ACK vec＝[scroll,dest]。**Seal byte**：`Seal()`=+101（max==255→
  +100）、`Unseal()`=−100、GetSealCount=`v≥100?v−100:v`、IsSealed=
  `v≥100`；unseal gate＝E_EQUIP **592**／未 sealed **593**／
  `Unseal()` **594**、ACK vec＝[dest]。
- **IDENTIFY**（IdentifyItem 7 步）：qty 預檢（源不足→**468**）→
  `GetIdentifyInfo(itemID)`（AttribEnchantTable 12 筆：ATI_UNKNOWN
  130047＋require IDENTIFY_STONE130054→RED22/BLUE15/WIND22/
  GREEN15/DARK13/LIGHT13；反向 ATI_*→UNKNOWN_STONE130055→
  UNKNOWN100）無 info→**467** → require 缺→**468** → 逐 case
  `IsEnoughSpaceExist` 無空間→**469** → lottery（KLottery Decision
  升冪、總率 100 恆中）逐張：templet 缺→**470**、space 再查 →
  `DeleteAndInsert(DR_IDENTIFY)` 源−qty、require−qty、結果+1×n →
  ACK{iOK=0, mapInserted, vec}。空 vec 即時 ACK。
- **EVALUATE 12 步**（ItemEvaluateCheck）：dest 存在 **1266** →
  bank **570** → broken **1270** → pcBang **690** → templet **1266**
  → noEquip **1270** → EqipPos∉{WEAPON_HAND,DEFENCE_BODY/LEG/
  HAND/FOOT,AC_FACE1-3/BODY/LEG/ARM/RING/NECKLESS,WEAPON}→
  **1270** → GroupID 空 **1270** → cost=`(int)(price×0.05f)` ED
  不足 **1267** → 已 assigned>0 **1265** → 逐 group `Decision()`，
  CASE_BLANK→`GetFirstCase`→push **1268** → DecreaseED → iCost。
  handler：trade **652**＋lock→直接 persist→ItemEvaluateResult
  （SetRandomSocketOption＋item_state→IS_NORMAL）。DBE 失敗路徑
  `m_iED+=cost` 回滾（我方 persist fail→replyErr(1) 同義）。
- **RESTORE_EVAL 10 步**：dest/support 存在 **579** → bank →
  broken **386** → pcBang → support assigned≤0 **1266** →
  `IsCanUseMiracleCube(cubeID, targetUseLevel)`（MiracleCubeTable
  30 筆 id→[min,max]，如 270848=[1,20]）不中 **1270** → qty<1
  **1269** → 扣 support 1（DR_SOCKET_MAGIC_STONE）→ clear target
  random sockets（item_state→IS_NOT_EVALUATED if GroupID 非空）→
  ACK vec。**NEW_ITEM_SYSTEM_2013_05_EVENT OFF → post 過滲跳過**。
- **RESTORE_ITEM**（kRestore/kRestoreEvent 已在
  phase13_data.h:204/223）：exist **380** → bank → templet **381**
  → canEnchant **383** → type∈{weapon,defence} **382** → broken
  （enchant≥0 或 ≤−MAX）**386** → DEFENCE：`GetRestoreItemID(lv,
  IT_DEFENCE)`（kRestore itype2 精確 (type,lv) 首中）≤0→**381**、
  庫存無→event 路徑；event MULTI ON：`kRestoreEvent` 向量按序查
  庫存 → fallback `GetRestoreItemID(lv, IT_NONE)`（itype0 武器捲）
  ≤0→**381**、庫存無 **384** → E_EQUIP **385** → work＝f(enchant)
  → IncreaseEnchantLevel 回正 → push target → 扣捲 1（DR_RESTORE）
  → push scroll → ACK{iOK=0, vec}。handler：lock→DBE 鏈
  （m_iLevelAfterEnchant＋vecUpdated＋qty）＋ELOG before/after。
- **SOCKET_EXPAND**（ERR_FIELD_BOSS，NetError TW 1365..1384 區段
  碼值非序）：trade **652** → lock **1030** → target 存在 **1384**
  → user-cat **1379** → broken **1376** → pcBang **1381** →
  templet/noEquip **1380** → type∉{weapon,defence} 或 fashion
  **1373**×2 → count≥`MaximumExpandedSocketCount`（FieldBossData
  =1）**1383** → material 存在 **1378** → user-cat **1375** →
  weapon≠IsSocketExpandItemForWeapon(**117434**) **1382**／
  defence≠ForDefence(**117435**) **1377** → 扣 1 失敗 **1374** →
  expanded+1 persist → ACK vec＝[material,target]。DBE_ACK 原
  RollBack→UpdateExpandedSocketNum。
- **USE_QUICK_SLOT**：VERIFY_STATE **僅 S_ROOM** → Henir/event
  dungeon **102**（無 henir→pass）→ lock **1030** → battle-field
  summon **1311**（RT_BATTLE_FIELD→pass）→ UseQuickSlotItem：
  slot 範圍／非空／`GetItemID(ST_E_QUICK_SLOT)`／cooltime
  （session `m_mapItemCoolTime` in-memory，`elapsed()<m_CoolTime`
  秒→**101**）→ DecreaseQuantity(1, DR_USE_QUICK_SLOT) → restart
  timer → ACK{iOK=0, slotInfo, itemID}。
- **USE_ITEM_IN_INVENTORY**：state(FIELD_MAP|ROOM) → lock →
  `switch(itemID)`（guild/express/tour/halloween/expand/warp/skill
  note/level-up/skill-point/buff/pet/char-slot/inv-expand/title/
  unseal-skill＝**孤島 D14-*，default 路徑走真語意**）→ default：
  IsUnsealItemID→**561**、title→**1109** → OnUse →
  UseItemInInventory 七步：row **501** → itemID≤0 **501** →
  templet **501** → `!m_bCanUseInventory` **503** → useLevel>
  level **502** → GetCategorySlot → PT_QUANTITY：qty≤0→**501**、
  >持有→**501**、==持有→Delete 否則減量 → ACK{iOK=0, vec,
  usedItemID, warp=0, ED, tempCode}。
- **NetError（TW def 解析驗）**：ITEM_08=101、ITEM_09=102、
  ITEM_14=652、INVENTORY_LOCK=1030、RESTORE 00..06=380..386、
  IDENTIFY 00..04=467..471、USE_ITEM 01/02/03=501/502/503、
  04=561、SEAL 00..16=579..595、EVALUATE 03/00/02/04/06/01=
  1265/1266/1267/1268/1269/1270、BANK_02=570、PC_BANG=690、
  FIELD_BOSS（TW def only）08=1384、09=1379、10=1376、11=1381、
  12=1380、13=1373、14=1383、15=1378、16=1375、17=1382、18=1377、
  19=1374。
- **flags 終查（全 ON 除非註明）**：INVENTORY_LOCK、
  EVENT_SEAL_ITEM_UNIQUE、REMOVE_SEAL_COUNT_DECREASE、
  SEALED_CASH_PET_ITEM、PC_BANG_PRE、GOLD_TICKET(_SEAL_COUNT)、
  RURIEL/ARIEL/COBO_SEAL、BATTLE_FIELD_BOSS、NEW_ITEM_SYSTEM_2013_05、
  EXPAND_SLOT_ID_DATA_SIZE、COBO_RESTORE_SCROLL_EVENT、
  EVENT_RESTORE_SCROLL_MULTI、USE_ITEM_DB_UPDATE_FIX；OFF＝
  NEW_ITEM_SYSTEM_2013_05_EVENT、EVENT_RESTORE_ITEM_MULTI、
  COUNTRY_JP（無）。
- **數據 sidecar**：gen_phase9 +5 欄（m_ucMaxSealCount、m_bVested、
  m_CoolTime、m_bCanUseInventory、RANDOM_SOCKET_GROUP_ID→pool 同
  sockOpt）；`tools/gen_phase14.py → server/phase14_data.h`＝
  kIdentify（12）、kRandomSocket（ItemRandomSocket TW 416 筆
  group→lottery）、kMiracleCube（30）、kFieldBoss（max=1、
  117434/117435）。restore 表沿用 phase13_data.h。

### 實作（本 Phase）

- **wire8**：九 REQ 補齊＋GET/PUT（SEAL{dest,seal}、UNSEAL{dest}、
  IDENTIFY{uid,qty}、EVALUATE{uid}、RESTORE{uid}、RESTORE_EVAL{
  support,target}、SOCKET_EXPAND{material,target}、QUICK{short
  slotID}、USE_ITEM{uid,int64 tempCode}）；九 ACK 已在。
- **unitdb**：+3 欄 `seal_data`/`random_socket`/`expanded_socket`
  （PRAGMA+ALTER 模式）＋ItemRow＋read＋setter。
- **session.cpp**：九 Dispatch case 改真 handler（＋session.h decl）
  ＋刪 TryA1StubAck 九 stub；InvSlotFromRow 讀 seal_data/
  random_socket/expanded_socket/item_state（前窗補欄後）；
  session `m_mapItemCoolTime`（steady_clock 秒制）。
- **persist**：Seal＝seal_data、Identify＝qty×3、Evaluate＝
  random_socket＋ED、RestoreEval＝qty＋clear sockets、Restore＝
  enchant＋qty、SocketExpand＝expanded_socket＋qty、QuickSlot＝
  qty＋cooltime、UseItem＝qty/row 刪。

### Phase 14 defer（D14）

- **D14-1** USE_ITEM switch 孤島（guild/express/tour/halloween/
  expand/warp/skill-note/level-up/skill-point/buff/pet/char-slot/
  inv-expand/title/unseal-skill）→ default 路徑真語意、孤島 itemID
  不測。
- **D14-2** pcBang 島（ST_PC_BANG 專用鏈）gate 恆 pass。
- **D14-3** battle-field summon 拒（1311）／henir 拒（102）正測
  不可達（無對應 room 型別）。
- **D14-4** RESTORE_EVAL 的 NEW_ITEM_SYSTEM_2013_05_EVENT post
  （flag OFF → 跳過）。
- **D14-5** identify `IsEnoughSpaceExist` 原版逐 case 複製庫存
  模擬 → 我方簡化等價（同類堆疊＋空位檢查）。
- **D14-6** item_state 初值：原 ctor `CheckAndUpdateItemState` →
  rsg item=2(IS_NOT_EVALUATED)/其他=1(IS_NORMAL)；我方 INSERT 預設
  0(IS_INIT)，僅 evaluate 成功→1、restore-eval→2 過渡時寫（GET
  初值顯示差）。（→ **Phase 18 補齊**：insert/read 雙路 derive＋Test_P18）

### Phase 14 test results

- **build**：`make build/rewrite_server build/rewrite_testclient` 綠。
  途中修：gen_phase14 float 字面量 `22f`→`22.0f`（C++ 無 f 後綴）；
  gen_phase9 wanted +P14 fixtures（270851/206910 lv50 捲/_CUBE、
  identify 結果 130049–53 —— 缺 templet 會讓 HaveSpace14/IsBroken
  提前 469/1270）。
- **testclient Test_P14**：全套 **530/0**（P13 的 450 → +80 P14
  assert）。正測（8 鏈 persist＋ACK 斷言）：SEAL +101 byte、扣捲
  100→99；UNSEAL −100 且 count 保留（101→1）；IDENTIFY qty3 →
  mapInserted 合計 3、src/require 100→97；EVALUATE fee7320 →
  iED=992680、random=[1]、state=1；RESTORE_EVAL 扣 cube 2→1、
  sockets 清空、state=2、vec=[cube,target]；RESTORE enchant −3 →
  +6 → 3、捲 1→0 刪列、vec=[target,empty-slot]；SOCKET_EXPAND
  expanded 0→1、素材 2→1、vec=[material,target]；USE_ITEM qty
  100→99＋tempCode echo、ED 不變；USE_QUICK（CREATE_ROOM 進
  S_ROOM）qty 100→99、60s cooldown 二用拒。負測碼：seal
  579/589/583/593、identify 468/467、evaluate 1266/1270/1265/
  1267、restore-eval 1266/1270/1264/1269、restore 380/383/384、
  expand 1384/1382/1378/1383、use 501/503/502、quick 101×3。
- **a1_audit --all**：**53/0**（+18 P14 struct 對 x2.exe；QUICK ACK
  欄名對齊 ClientPacket `m_ItemID`；UNSEAL ACK＝SEAL typedef →
  MISSING-IN-EXE 屬預期）。
- **client**：`tsc --noEmit` 0／golden ✓／art 7/7 ✓／**e2e ✓**（+8
  P14 wire 負測：579/579/468/1266/380/1266/1384/501＋temp echo 7）／
  e2e:p5 ✓／e2e:field ✓／build ✓。
- **fixture**：debug BUY 8 id（30155×4＋214390＋130047＋130054＋
  130545＋72000＋78020＋601001＝11 rows）＋SQL 3 row（206910/
  270851/117434 —— phase9 外 id）；exp=1900（lv3，喂 useLv5 閘）／
  ed=1000000。


## Phase 15 — set bonus：GetEquippedStat step 9（D11-2 + D12-1 合併），2026-12-12

- **原鏈**：`Inventory.cpp` §9 `:2455-2517`（SERV_SET_ITEM_OPTION_ADD）
  —— 9-1 `GetSetItem(setID)` null → continue；9-2
  `GetEquippedSetItemCount`（raw E_EQUIP 計數、無 skip、fashion 計入）；
  9-3 walk-down `for (iCnt=count; iCnt>0; --iCnt) find(iCnt)` ＝ **≤count
  的最高 exact needPartsNum**；9-4 `GetSocketOptionStat(mit->second,
  bIsDungeon, kBaseStat, fTotalIncHPRate, kSocketOptionStat, uiHP_OnePoint,
  level)`（`bLevelLinkedStat` 缺省 false、只吃非 level-linked SocketData）
  → `kAddStat.AddStat`。setID 收集＝原 `:2293`（`m_SetID>0` 且過
  skip 後 insert 到 **`m_kMapSetItemID`（MAP setID→件數，去重）**）。
  level＝`GetSetItemMaxLevel(setID)<1 ? uiUnitLevel : setMax`；hpOnePoint
  ＝`UPHP_INIT(100)+UPHP_INCREASE_ONE_POINT(15)*(level-1)`；HP-rate 封頂
  ＝`XSLSocketItem.cpp:1421`（2008.11.20「HP옵션 50% 상한」）：累積
  `fTotalIncHPRate + fInc > 0.5f → fInc = 0.5f - total`（**上限0.5、非下限**）。
- **SetItem 真源**：公開 kom 源（kaze170 hk409 路徑、rage123450、
  176696990/402204328 全 tree）皆無 SetItem.lua → 真源＝
  `ScriptData/ItemTemplet.xlsx` `SetItem` sheet：362 門檻 / 139 sets，
  KStat＋OptionID1..3/4..6/7..9 展開。`gen_phase15.py` →
  `server/phase15_data.h`（`SetTier{setId,need,kStat,opts[9]}`、
  `FindSetTier` walk-down、`SetMaxLevel`）。
- **實作**：`session.cpp GetEquippedStat` §9（9-1 null→continue、
  9-2 re-count E_EQUIP rows、9-3 walk-down、9-4
  `SocketOptionStatP12(opts, bIsDungeon, fTotalIncHPRate, level, false)`
  ＝7 參同形）。**關鍵**：setIds 用 `std::set`——原 `m_kMapSetItemID`
  是 MAP，tier 每 set 只能套一次；vector 會每件重複（5 件全開＝×5，
  首跑實證：tier5 atk +500 而非 +100、HP rate 經0.5 封頂後 +7250
  而非 +2900）。
- **fixture（ARME mirror）**：Villager1 `unit_class=2`＝
  UC_ARME_VIOLET_MAGE → ELSWORD set150/220 被 `AbleToEquipP10`
  （USECOND_ONE_UNIT→`UnitClassToUnitType==UT_ELSWORD`）正確拒＝原語意
  （勿改 handler）。改用 **set151**（130235..39：tiers 2/4/5
  ＝2802 / +5640 / +314,414,520,620；socket 2302,2302,4601,2702+2902,
  2402；無 flat）與 **set221**（130560..64：tiers 2/4/5 ＝4504 /
  +5640 / +4504,5640,2320；socket 全1401；flat 5/5/30/30 ×2、
  25/25 ×2、10/10/10/10）；**set2689**（30247/30248 有 m_SetID 但
  SetItem 無 row → GetSetItem null path）。fashion 配件 slot0/2/4/6/8
  （NESI HAIR_FASHION/BODY_FASHION/LEG_FASHION/HAND_FASHION/FOOT_FASHION）。
- **首跑修二 bug（非 handler）**：① gen9 `SuitableCategory` 缺
  `m_bFashion→ST_AVARTA(7)`／`m_bIsPcBang→ST_PC_BANG(12)` 分支（原
  `:11696` 真值）→ fashion piece 插 cat1、unequip 回程被 `SuitSlotP10`
  ST_EQUIP `!fashion` 拒 → 無 NOT → roomStat timeout 連環；② setIds
  重複 → tier ×件數（見上）。
- **testclient `Test_P15_SetBonus`**：debug BUY 12 id（set151 五件＋
  set221 五件＋30247/48）→ sql 比對 cat/slot → CREATE_TUTORIAL →
  逐步 changeSlot＋roomStat delta。golden：baseline＝單件 socket
  +290 HP（0.02×2×145，unit lv4／exp3900）；set151 count2/+0、
  count5 tier5 +100×4、卸回 −100×4；set221 flat 逐件
  (0,5,5,30,30)/(0,5,5,30,30)/(0,25,25,0,0)/(0,25,25,0,0)、
  count5 +2900 HP（rate0.2→20×145，封頂0.5 內）+10×4；全卸回 base。
  isD 失敗時印 (got,want) 五元組。
- **結果**：build 綠；testclient 全套 **549/0**（P15 ＝ 上列子測）；
  a1 **53/0**；client tsc/golden/art/e2e×3/build 全綠。
- **defer**：
  - **D15-1** set exp/ED rate（原 `Inventory.cpp:3001`
    `GetEquippedItemBonusRate`，包 `GetEquippedSetItemBonusRate`）——
    我方無對應 rate 套用（roomStat 不含 EXP/ED rate 欄）。
  - **D15-2** `GetSetItemMaxLevel>1` 路徑未驗（fixture 全 max0 →
    恆走 uiUnitLevel 分支）。→ **Phase 17 判死（data-dead）**：掃
    `phase15_data.h` 全部 SetMaxLevel>0 sets（10–144 等）的 tier
    options 共 **635 個、0 個 level-sensitive**（`phase12_data.h`
    全列比對：incHP=0 且 levelLinked=0；level 只經 `hpOne` 與
    levelLinked 兩條路進公式）→ 分支即使取 setMax 亦無任何可觀測
    差異，無真實資料可做 fixture；分支保留（`session.cpp:6527` 與
    原 `Inventory.cpp:2489-2497` 逐位一致），defer 關閉。


## Phase 16 — inventory space truth（D3 + D7）＋ temp inventory（D3），2026-12-12

關閉 Phase 9 的 D3（slot-full / temp 背包）與 D7（buy stack-merge）。
核心真值：**原 BUY `count` = UNITS**（不是 stacks）——價格 `price×count`、
insert 走 PrepareBuy 的 `#else` 段（`SERV_AUTOMATICALLY_REGISTER_FOR_
CONSUMABLE_ITEM` flag OFF＝實際路徑，`Inventory.cpp:6008`）：merge 先行
（同 itemID 同 cat `IncreaseQuantity` 至 templet cap），餘量 rows =
`min(rem, QUANTITY ? Q :1)`；ENDURANCE 每 unit 一 row qty1。Phase 9 我方
`quantity=t->quantity*count` 是錯抄（P9 golden qty100 釘死）→ 修碼＋改
golden（P9 `77000` count=1 → qty1；QUANTITY fixture count1→Q：P10/P12/
P13/P14 的 `109945/109950/214390/130047/130054/130545/72000/78020`=100、
`601001`=10，vec 數不變）。

### 真值（recon 錨）

- **space 閘**＝`IsEnoughSpaceExist`（`Inventory.cpp:1458`，flag-OFF
  overload；:1355 copy-walk 版在 `#ifdef` 內）：pass1 stack room
  （`GetRemainedQuantityCapacity` = QUANTITY 才有）、pass2 餘量換槽
  （QUANTITY `ceil(rem/Q)`、其他每 unit 一槽）走 free-slot 預算
  （`GetSlotSize − used`），cat 需在 `[ST_EQUIP, ST_AVARTA]`（range
  檢查會拒 ST_NONE/ST_PC_BANG）。PrepareBuy call（:5916）在 ifdef 外
  ＝恆執行；滿倉 → `ERR_BUY_ED_ITEM_05`(151)，**任何 mutate 前**。
- **GET_ITEM**（`GSUserRoomCommon.cpp:2530`）：ACK 先行 → insert
  失敗 → `AddTempInventoryItem` + `EGS_GET_ITEM_TEMP_INVENTORY_NOT`
  （:2740 分支）；原 temp **硬編碼 quantity=1**（QUANTITY 併入既有
  temp row ++，cap=Q）。
- **claim**（:2971）：miss → `ERR_ITEM_11`(104)、insert 滿 →
  `ERR_ITEM_12`(105)（**temp 保留**）、成功 → ACK{0,itemID,tempUID,
  vec}＋（有新 row 才）REALTIME_NOT；`EGS_DELETE_TEMP_ITEM_REQ`
  （:3228）＝**恆 ACK{NET_OK,uid}**（miss 只 warn）；state gate
  `S_FIELD_MAP|S_ROOM`；**LEAVE_ROOM → ClearTempInventory**（:2724）。
- **DungeonRoom CreateItemProcess**：drop 不帶 quantity（`ITEM_DATA`
  無該欄）→ insert 量由 client KItemInfo 供給（原只驗 itemID）。

### 我方實作

- `wire4.h`：`KTempInventoryItemInfo`（ClientPacket.h:6640 五欄序）、
  `KEGS_GET_ITEM_TEMP_INVENTORY_NOT`、`KEGS_GET/DELETE_TEMP_ITEM_REQ`
  （兩個 ACK 早在 wire8.h，A1 即審）；`wire4.cpp` PUT/GET。
- `unitdb`：`NextFreeSlot(unit,cat,maxSlots=-1)` cap＝`BaseSlotSize(cat)`
  → -1（flat table 無限掃的行為收斂）。
- `session.cpp`：`IsEnoughSpaceP16` / `PlanInsertP16` / `ApplyInsertP16`
  （plan 先行、全有或全無；原 partial-fill + `continue` 簡化）＋
  BUY precheck＋units insert、GET_ITEM plan/apply→temp fallback、
  `HandleGetTempItem` / `HandleDeleteTempItem` / `AddTempItemP16`
  （session 計數 uid、PT_QUANTITY merge、qty1）、LEAVE 清 temp
  （`m_tempItems` / `m_tempNextUID`）。
- a1：+6（`KTempInventoryItemInfo`、5 packets；`DELETE_TEMP_ITEM_REQ`
  ＝typedef 進 VERIFIED_MISSING）→ **59 structs /0 mismatched**。

### 偏離記錄

- **D16-1 claim all-or-nothing**：原 DBE 拆分下 partial-merge 可能
  損餘量 temp 列；我方 plan 先行失敗即留 temp（較安全）。
- **D16-2 買斷原子性**：原 PrepareBuy 在扣費前 mutate（失敗路徑可能
  已 merge）；我方 plan/apply 全有或全無，扣費在 apply 後（DB 失敗
  極罕見時可能白給）。
- **D16-3 pickup quantity**：原 endurance 量＝client KItemInfo
  （PrepareInsert `_JIF(>0)` 隱含 ≥1）；我方 GET_ITEM 硬編碼 QUANTITY
  → templet.quantity、其他 → 1（client 不供量）。temp 則照原恆1。
- **D16-4 drop 直連 item 死路**：`IsGroupID(id)=id<1000000` 讓
  `kM*I` 的5位 item id 全被當 group ref（FindGroup miss → 不掉）；
  只有 group 路徑會掉物品（Phase9 既存事實，測試用 npc26 group4012
  → 109945）。修 IsGroupID 判別需原版 DCP 標記真值＝defer。

### Phase 16 test results (all green)

`./build/rewrite_testclient` → **0 FAIL**、PASS 尾行含 `+16`（Test_P16：
units 語意5 斷言、fill-to-cap、滿倉 BUY 151＋ED 不動、temp 停放→105→
騰位 claim0→104、DELETE 恆0（含 miss uid）、LEAVE 清 temp）；
`a1_audit --all` **59/0**；`npx tsc --noEmit` 0；golden / art /
e2e / e2e:p5 / e2e:field / build 全綠。

## Phase 17 — room picked-item tally＋ GET_MY_INVENTORY once-only（D8），2026-12-12

關閉 Phase 9 的 D8（兩個子項）。同批對 D15-2 做 data-dead 判死（見 Phase 15 章）。

### D8a — `KERM_GET_ITEM_COMPLETE_NOT` → 結果畫面行

- **GS 端**：GET_ITEM 直插入成功（`GSUserRoomCommon.cpp:2808`，guard
  `GetRoomUID()>0 && type != GIT_RESULT_ITEM`）與 temp claim 成功
  （`:3068`，guard 只有 room>0）→ `SendToCnRoom(ERM_GET_ITEM_COMPLETE_NOT,
  {unitUID, mapInsertedItem})`；event id **1524**（`EventID_Server.h:308`）、
  struct `KERM_GET_ITEM_COMPLETE_NOT{UidType; map<int,int>}`（`ServerPacket.h:745`）。
- **Room 端**：`DungeonRoom.cpp:8597`（S_PLAY / S_RESULT gate）→
  `RoomUserManager::AddItem` → `KRoomUser::AddItem(itemID, **1**)`——
  **map value 恆不讀**、每個 distinct itemID 每次 pickup 只 +1、
  templet 查無即丟（`RoomUser.cpp:489`）。
- **揭露**：settlement `ResultProcess.cpp:1776` `GetItemList` →
  `ERM_UPDATE_DUNGEON_UNIT_INFO_NOT.m_mapGetItem` → GS
  `GSUserDungeon.cpp:1447` → **`EGS_UPDATE_UNIT_INFO_NOT.m_mapItemObtained`**
  （`ClientPacket.h:1879`；我方 `wire8.h:200` struct 與 PUT/GET 早已備妥、
  只是從未填值——`a1` byte-order 本就一致）。
- **我方（單進程 port）**：`Session::m_itemTally`（session.h:335）＋
  `TallyPickedP17(touched)`（session.cpp:2942）：room gate（RS_PLAY/
  RS_RESULT）→ distinct itemID（`FindItem` templet 驗證）各 +1；呼叫點＝
  HandleGetItem 直插入成功（RT NOT 後）與 HandleGetTempItem claim 成功；
  `RunSettlement` 填 `up.m_mapItemObtained = u->m_itemTally`
  （session.cpp:4152）；LEAVE_ROOM 與 temp 一起清（session.cpp:3751，
  原 `KRoomUser.cpp:232` Reset）。
- `GIT_RESULT_ITEM`（結算畫面道具拾取）路徑我方不存在 → 不發即合原 guard。

### D8b — `m_setGetMyInventory` once-only

- 原 `GetSelectUnitInventoryInfo`（`Inventory.cpp:382`）→ 迴圈
  `[ST_EQUIP=1, ST_END=16)`、skip `ST_BANK(8)/ST_E_EQUIP(9)`、
  `GetInventoryInfo(bForce=false)`（`:430`）：cat 已在 set → 直接 return
  （map 空 → 不發 NOT）；不在 → **先 insert 再組包**（空 cat 也記為已發）。
- set 由 `KInventory::Clear()`（`Inventory.cpp:88`）清、`Init()` 內呼叫
  （`:116`）→ **SELECT_UNIT 時重置**（`GSUserFunction.cpp:4971`）。
- 我方：`Session::m_invSentCats`（session.h:341）；HandleSelectUnit 清
  （session.cpp:2836）；HandleGetMyInventory 同 bounds 迴圈＋先 mark 再發
  （空 cat 亦 mark → 第二通零 NOT）。

### Phase 17 test results (all green)

`./build/rewrite_testclient` → **0 FAIL**、PASS 尾行含 `+17`
（Test_P17_RoomTally：(a) 首次 GET_MY_INVENTORY 帶 category NOTs、
第二次 bare ACK 零 NOT；(b) wipe → 殺怪直撃（RT NOT）→ fill-to-cap →
第二撃 temp → claim ACK0 → END_GAME settlement 的
`UPDATE_UNIT_INFO_NOT.m_mapItemObtained` 含 direct id 且 **sum ≥ 2**
（run1 direct=109945 / claim=113570；run2 direct=130086 / claim=109945，
兩執行緒路徑都被計入））；`a1_audit --all` **59/0**；`npx tsc --noEmit` 0；
golden / art / e2e / e2e:p5 / e2e:field / build 全綠。

## Phase 18 — item_state 初值 derive（D14-6），2026-12-12

關閉 Phase 14 的 D14-6（item_state 初值顯示差／INSERT 預設 0）。

### 原版語意

- `KInventoryItem::CheckAndUpdateItemState`（`InventoryItem.cpp:370`，
  flag `SERV_NEW_ITEM_SYSTEM_2013_05` ON）：
  1. templet 查無 → `IS_NORMAL(1)`；
  2. `templet->m_vecRandomSocketGroupID` 非空 **且** `m_vecRandomSocket`
     空 → `IS_NOT_EVALUATED(2)`（「可 감정」道具）；
  3. 其餘 → `IS_NORMAL(1)`。
- 呼叫點＝kInfo ctor（`:105`，**每次 construction 都跑**——含 DB 載入）
  與 `SetRandomSocketOption`（`:367`，evaluate 成功／restore-eval 清空後
  重算）→ **stored `m_cItemState` 從不被信任**，永遠由 templet＋random
  sockets 推導。
- **全 server 無任何 gate 讀 item_state**（grep `GetItemState`/
  `m_cItemState`：僅 `GSUserInventory.cpp:8264` GET 顯示與
  `Inventory.cpp:20698` 讀取器；`CheckItemAbuser` 的 `iGetItemState`
  參數是 GIR_* 取得原因，不同物）→ 本項＝顯示＋DB 初值，零閘門風險。

### 我方實作

- **read-derive**：`DeriveItemState14(row)`（session.cpp，
  HandleGetMyInventory 前）——rsg templet（`rsgOff>=0 && nRsg>0`）＋
  `randomSockets.empty()` → 2，否則 1。用在兩個組包點：
  `HandleGetMyInventory`（cat NOT）與 `InvSlotFromRow`（RT NOT／BUY vec／
  GET vec 等全部 wire 資訊流）→ stored0 的舊列與 SQL fixture 也顯示推導值。
- **insert-derive**：`UnitDB::AddUnitItem`（unitdb.cpp，唯一 INSERT
  點）新增 `item_state` 綁定＝`FindItem(itemId)` rsg → 2 否則 1（新列
  random 恆空）。evaluate→`SetItemState(1)`、restore-eval→`SetItemState(2)`
  過渡保留（與推導一致，原版也 persist）。
- 資料實況：filler **30247 rsg={3010} → 2**、`10040201` rsg={1007,1003}
  → 2、`30155` rsg={1010} → 2；`77000/109945/130047` 無 rsg → 1
  （`/tmp/Item.lua` AddItemTemplet 區塊直查）。

### Phase 18 test results (all green)

`./build/rewrite_testclient` → **0 FAIL**、PASS 尾行含 `+18`
（Test_P18_ItemStateInit 12 斷言：raw SQL 列 stored0 → GET 顯示
rsg2／plain1（read-derive 蓋掉 stored）、debug BUY 兩件 → stored
2/1 ＋ wire 2/1（insert-derive）、買入列不混 legacy）；
`a1_audit --all` **59/0**；`npx tsc --noEmit` 0；golden / art /
e2e / e2e:p5 / e2e:field / build 全綠。

---

## Phase 19（D9 關閉：掉落 enchant roll＋掉落率事件——雙雙 verified-faithful）

**recon（D9 原文混了兩個 flag，實為兩件事）**：

- **D9a 掉落 enchant roll＝`SERV_ENCHANT_ITEM_DROP_EVENT`（flag :272 ON）**
  - 機制：`CreateItemProcess`（DungeonRoom.cpp:1419）非 GP 掉落 →
    `EnchantItemDropEventProcess`（:1428→KDropTable.cpp:4000）：時間窗
    `m_tBeginDate/EndDate`＋templet `m_bCanEnchant`＋UseLevel 區間 lottery
    → `sItemData.m_cEnchantLevel` → wire `KDropItemData.m_cEnchantLevel`
    （wire4.h:1592，TWHK flag on）。
  - **TW 設定整段被註解**：`ServerResource/TW/PaymentItemTable.lua:139`
    `DropTable:SetEnchantItemDropEvent{…}` 位於 `--[[`(:137) → `--]]`(:178)
    之內（default/CN/EU/JP/US 同名檔同結構）；sample 窗
    `'2013-01-26 12:00:00'`–`'13:00:00'`（一小時）即使解註解也早已過期。
  - 未配置 → `m_kEnchantItemDropEventInfo` 保持 default CTime（1970）→
    `EnchantItemDropEventProcess` 開窗檢查即 `return` → **原版掉落恆
    enchant=0＝我方現況，零改動**（`kDropItem.m_cEnchantLevel` 未設＝0、
    pickup 鏈 `d->enchant`→`PlanInsertP16` 恆0 ✓）。
- **D9b 掉落率概率事件＝`SERV_ITEM_DROP_EVENT`（flag :411 ON）＋
  `SERV_PC_BANG_DROP_EVENT`（:517 ON）＋ `SERV_DROP_EVENT_RENEWAL`
  （:239 ON → float rate 版 struct）**
  - 引擎：`KGameEventManager::CheckItemDropProbEvent` 掃
    `m_mapIngEventData[GET_ITEM_DROP]`（實例由 `SetEvent(vecEventList)`
    載入＝**admin-DB 運行期設定**，非 ship data）；無實例 → `false`
    → room rate 保持 `REE_DROP_EVENT_PROB_DEFAULT = 1`（Room.h:43）。
  - rate=1 在 `NpcDropItem`（KDropTable.cpp:1299-1310）的 rate 迴圈＝
    **恰一次 lottery roll＝我方掉落行為**（rate>1 才重複 roll／小數加權）。
  - TW ship 無實例：`EventData.lua`（2038 行）只有 `AddReward`(1163×)／
    `AddConnectEventUserGroup`／`AddNotifyMSGServerInfo`，無 drop-event
    實例 API。
  - 消費端：`DT_HENIR`→`HenirNpcDropItem`（DungeonRoom:6326）、
    `DT_SECRET`→`ExtraStageNpcDropItem`、battlefield `CheckDropEventCount`
    （BattleFieldRoom:4222）—— henir/secret/battlefield 模式我方不可達
    （D14-3 同域）；非模式的 `NormalNpcDropItem` 雖收 rate，但
    default=1 即無效果。`IsItemDropDungeon`（XSLDungeon:1191）只擋
    91620/91630 兩個 event item（我方 AllowedItemDrop 已同步只擋此二件）。
  - **修正**：我方 `EGS_DUNGEON_STAGE_LOAD_NOT.m_fItemDropEventProbRate`
    原送 `0.f` → 原版 no-event 值為 **`1.f`**（DungeonRoom ~:3940
    else-branch、kNot＝該 NOT 於 :3651 宣告）→ 改送 `1.f`；
    `m_bWithPlayPcBangEvent=false` 原本即對（原版 reset 值）；
    testclient P4 STAGE_LOAD_NOT 解析處加斷言（rate==1 && !pcbang）。

**驗收**：testclient×2 全綠（P4 新斷言）＋ a1 全綠 ＋ client 六件 exit0。

---

## Phase 20（enchant fidelity：D11-3 rate 表＋D13-7 sealed gate＋D13-2 判死）

**recon（三個 Phase 13/11 defer 一併關閉，全部因後續 phase 變可達／可證）**：

- **D11-3 enchant rate 表（`GetEnchantRate`）→ 已接上**
  - 真值：`XSLEnchantItemManager::GetEnchantRate`（:176）讀
    `m_mapEnchantRate`（lua `SetEnchantRate(level, percent)`）；唯一
    stat 消費點＝`GetEquippedStat` step6（Inventory.cpp:2364-2374）：
    `kAddStat.X += (int)(kItemBaseStat.X * fEnchantRate)`——**rate 乘在
    flat m_Stat 或 CalcCommonItemStat 輸出＋level-linked 折入之後**
    （step5→step-NEW→step6 順序），instance/random sockets（step7/8a）
    **不**乘 rate；miss → `fEnchantRate = 1.f`。
  - TW 表＝`EnchantTable.lua:276-296`：lv0..20 ＝
    1.00/1.03/1.06/1.09/1.16/1.23/1.30/1.45/1.60/1.75/2.15/2.55/2.95/
    3.35/3.75/4.25/4.75/5.25/5.75/6.75/8.75。
  - 我方＝`gen_phase13.py` 解析＋emit `Phase13::EnchantRateFor(lv)`
    （越界→1.f）＋ `GetEquippedAddStat` step6 改
    `add.X += (int)(item.X * rate)`；原 gen 註解「client display only、
    無 server reader」**為誤**（P11 當時 enchant 恆0 故未驗）。
  - 舊路 `XSLItemManager::GetItemLevel`（:1925，rate miss→0.f 算 item
    level）不在 stat fill 路徑，未搬（無 caller 於我方）。
- **D13-7 sealed gate → 已實作（＋ ordinal 修正）**
  - 原 `EnchantItem`（Inventory.cpp:12301）gate 序：lookup→**BANK_02**
    （:12336）→ **`IsSealedItem`→`ERR_ENCHANT_ITEM_14`**（:12341）→
    pcBang `IsDBUpdateItem==false`→`ERR_PC_BANG_00`（:12361）→ templet
    NULL `_01` → `canEnchant` `_03` → …。
  - **ordinal 修正**：`ERR_ENCHANT_ITEM_14`＝NetError_def.h:601 −5 ＝
    **596**（line−5 規則：BANK_02=575−5=570 ✓）；D13-7 舊註「586」實為
    `ERR_SEAL_ITEM_07`（SEAL handler 的 broken 錯，:591−5=586）——Phase13
    recon 當時誤配。
  - 我方＝`HandleEnchantItem` gate 重排為原序（BANK→seal→templet→
    canEnchant…）＋ `IsSealed14(target->sealData)`→596（`IsSealed14`
    定義前移至 handler 之前——原在 Phase14 anon ns，Handler 看不見）。
  - pcBang 半＝**data-dead**：690 只對 `NotDBUpdateItem` 標記品觸發
    （僅 pc-bang 權益授予時設，Inventory.cpp:364）→授予系統孤島
    （D14-2）；且 Item.lua **零** `m_bIsPcBang=true` templet → 無品可
    觸發 → 恆 pass 忠實（無碼）。
- **D13-2 `IsEnchantEvent` → verified-dead（無改動）**
  - TW `GameSysValTable.lua:205-206` `SetEnchantEventStart/EndTime`
    整行 `--` 註解 → `m_tEventEnchantStart/End` default CTime（1970）→
    `m_tEventEnchantEnd <= tNow` 恆 true 之反面＝window恆 false →
    `IsEnchantEvent()` 恆 false → `kProbEvent` 恆不走＝我方現況
    （HandleEnchantItem 註解已載「event window commented out」）。
    與 D9a 同型（配置註解→事件死）。

**實作**：
1. `gen_phase13.py`：`SetEnchantRate` 解析（0..20 sanity）→
   `EnchantRateFor` emit；`phase13_data.h` 再生成（+16/−2）。
2. `session.cpp`：`GetEquippedAddStat` step6 乘 rate（含 header 註解
   更新×2）；`IsSealed14` 前移；`HandleEnchantItem` gate 重排＋596。
3. `testclient.cpp`：P11 加 rate 正測（cw enchant1→404/551、
   fw enchant2→221/302、各自歸0還原 golden）；新 `Test_P20_EnchantFidelity`
   （BUY30155+214390+109950 → SEAL seal_data=101 → ENCHANT→**596**
   且 lv/stone 不動 → UNSEAL=1 → ENCHANT→iOK0 fee7320 result387/388
   lv1 stone99）；main 註冊＋PASS 尾行 `+18+20`。

**驗收**：testclient×2 皆0 FAIL、PASS `…+18+20`；a1 **59/0**；
tsc / golden / art / e2e / e2e:p5 / e2e:field / build 全 exit0。

## Phase 21（audit 終局：D5/D11-6/D15-1/D16-3/D16-4/D10-8/D13-3＋RepairItem 尾隙），2026-12-11

背景：四類盤點（未知／疑慮／硬編碼／缺失未實作）交叉確認後，把所有仍開放的
D-item 收斂成終局分類（**實作＋測試／有據關閉／鎖定孤島／文件化不可驗**），
補上 Phase 20 遺留的實作與測試，並全讀此前未讀的原版 `RepairItem` 門序。

### 本 phase 實作（server）

- **D5 EXP 三因子**：NPC_DIE grant 改 `iEXP=(int)(NpcExp×contrib×tf×lb)`，
  contrib=clamp(Σdmg/maxHP,1,1.5)/live；`NPC_EXP_RATE` data-dead 註記（gen
  未產該欄→恆0，慣例同 `NPC_DROP_RATE`）。取代 Phase9「維持 Phase4b 近似」
  的舊分歧（P4b 場景 tf=1/lb=1/contrib=1 → 期望值不變）。
- **D11-6 `KEGS_CHAR_LEVEL_UP_NOT`**：wire8 struct＋PUT/GET（序＝
  ClientPacket.cpp:7896：unitUID,level,base5,gameStat；wire headers 無
  `UCHAR` → `unsigned char`，同 wire4.h:217）。SELECT init
  `m_notifiedLevel=m_charLevel`；**fire＝`BroadcastToRoom(RESULT_DATA)` 之後、
  per-user `UPDATE_UNIT_INFO` 迴圈內 `u->SendEvent(out)` 之後**（原版
  GSUserDungeon:841 於結果套用後）：`m_charLevel > m_notifiedLevel` →
  uid/level/`GetUnitStat`→base5 欄/`FillRoomUserStat(1,0)`→gameStat →
  `BroadcastToRoom` → 推進 `m_notifiedLevel`＋stderr log。out-of-room 上升
  ＝D14-1 孤島不可達（已註）；a1 `A1_STRUCTS` 手動收錄新 struct。
- **D15-1 socket rate**：session.h `m_bonusExpRate/m_bonusEdRate`；
  `EquippedBonusRates(bIsDungeon,…)`＝ST_E_EQUIP 行（periodType1 且
  endurance≤0／enchant<0／`m_charLevel<useLevel` skip）→
  `TempletSocketsP12`＋`row.sockets`（＝**item_socket col10**，stone-insert
  `SetItemSocket` 持久化同一欄）→ `FindSocketData`（dungeonOnly/pvpOnly
  filter、`expPer/edPer>0` 才加）＋set 段 `FindSetTier` 同法；
  `FillRoomUserStat` roomType==1 填否則清零（ui 三點 >0 才寫
  `m_mapBonusRate[BT_SOCKET_OPT_EXP_RATE|ED_RATE]`，wire4 KRoomUserInfo 無
  AddBonusRate 欄→直接寫 map）。EXP grant：`sockExp=(int)(iEXP×r)`、
  `sockParty=(int)(bonus×r)`、min-1（`optBonus&&sum==0&&lb>0`）、
  `m_rewardEXP+=iEXP+sockExp`；ED pickup：socket 先
  （`sock=(int)(ed×rate)`、`rate>0&&sock==0→1`）party/diff 後，寫
  `mapGetED{m_iED=ground, m_iBonusED=bonus}`。
  - **data-dead 實證（正常玩法不可達）**：rate SocketData 共 **54 筆**
    （expPer/edPer>0；中性 exp 系列 60901..、dungeonOnly ed 系列
    20201..13361）——取得管道全滅：`kSockOptPool` 0/586、`kSocketGroup`
    0 列、phase15 set tiers 0、`Items` baked 0（1390 列掃）。stone→option
    彩池（`kSocketRandom`/`kSocketGroup`，enchant0 可達段）零 rate。
    → 玩家恆 rate=0；測試以 SQL fixture 注入 `[60901,13361]` 進
    equipped `item_socket`（＝stone-insert 同欄）模擬 DB 期帶洞裝備。
- **D16-3 pickup quantity**：全讀原版 → **兩條 GET_ITEM 建列路徑硬編
  `kItemInfo.m_iQuantity = 1`**（GSUserRoomCommon.cpp:2693 非 event／:4500
  EGB_TIME_ENCHANT 分支；`InsertItem` 只驗 `0<qty≤templet.m_Quantity`）→
  我方 `quantity=1` **忠實**（PORTING 舊註「硬編碼 QUANTITY →
  templet.quantity」前提為誤，本章修正）。`GetEnduranceToRestore`
  （InventoryItem.cpp:611）＝delta 佐證。
- **D16-4 unary drop**：舊 `IsGroupID(id<1000000)` 把5位 item id 誤判成
  group → `FindGroup` miss → `itemID=-1` 恆不掉；改 row 內 **groupIds
  set**（行內解析 `DropItemList`/`DropGroupList`，2128 rows 中 **1053**
  列含 <1e6 unary）。phase9 生成的 `IsGroupID` 保留但 session 不再引用。
- **D10-8 / D13-3**：無碼差（P10 `CompareUnitClassP10` ONE_CLASS 閘、
  session 多點 `m_tradeUID→652` 已在）——補測試（見下）。
- **RepairItem（Inventory.cpp:8347）門序全讀**：per-uid templet NULL→false、
  `_JIF(PT_ENDURANCE)`、cost=Σ`(int)(m_RepairED×GetEnduranceToRestore)`
  → `GetRepairItemDiscount`+title+buffs（title/global-buff＝孤島 D13-6 恆0）
  clamp≤1 → `cost×(1−discount)` floor0 → ED 檢查→false → APoint/VP 恆0
  （iRequiredVP 從未累積）→ IncreaseEndurance loop。我方序一致；**尾隙修正**
  ＝`vecUpdated` 只收實際回復列（原 `if(iEndurance<=0) continue;`
  :8454）——P13 舊期望「full row 仍回 vec」係照我方舊行為寫錯，改為
  vec==1（重傷 W2 再修 {W2,W1} → 只回 W2、只扣一次費）。

### 測試（testclient，PASS 尾行 `+21`）

- **D11-6**：`Test_P4_DungeonRun` VERIFY 後播 `exp=590`（lv2=600 下方、
  SELECT 前播→notified=1）→ run 跨級 → UPDATE_UNIT_INFO 斷言塊後
  `RecvEvent → EGS_CHAR_LEVEL_UP_NOT`（uid==unitUid、level≥2、baseHP>0、
  gameStat≥base）；server log `CHAR_LEVEL_UP_NOT uid=1 lv=2`。
- **D13-3**：P5b `CREATE_TRADE` 成立後 live trade 中送 `EGS_ENCHANT_ITEM_REQ`
  （zeroed req，gate 在 item lookup 前）→ ACK **652**（ERR_ITEM_14，
  NetError:657 line−5）。
- **D16-3**：P17 claim 後全背包 `SELECT COUNT(*) … quantity!=1` ==0
  （inventory 於 P17 起點已 wipe，殘列全是 qty1 fill＋兩次 pickup）。
- **D16-4**：P21 npc25（d0 fallback 列 `DropItemList={90070,60}`、無
  groups；30040 無 exact 列→`FindMonsterDrop` fallback d0）最多 **16 殺**
  （blank roll 無 DROP_ITEM_NOT → 1s SO_RCVTIMEO 界等待，跑完還原 5s）
  → 至少一次 DROP 含 **90070**（修前 0%、修後單殺60% → P(fail)=0.4^16）。
- **D15-1**（P21 集段）：**baseline 段**（rate=0）殺 npc21 lv47 →
  `m_iEXP>0 && m_iSocketOptEXP==0`；SQL 注入 `[60901,13361]` 進
  equipped item_socket（**注入在 join 前**——`FillRoomUserStat` 於 join
  快取 rate）→ **rate 段**新連線入房殺 npc21 lv47：
  `m_iSocketOptEXP == (int)(m_iEXP×0.01f)`（min-1 floor）＋ coin
  `GET_ITEM_NOT.mapGetED[uid].m_iBonusED == m_iED`（edPer=1.0 精確，
  solo party=0）。收尾還原 `item_socket='[]'`。
- **D10-8**：seed `exp=21337100`（`kTotalExpByLevel[47]`，TotalExpForLevel
  ＝index level−1）→ P5_EnterField 內 SELECT 過48（RecvUntil 跳過任何 NOT）
  → debug BUY **2148000**（useLevel48、uclass104、cond=ONE_CLASS）→
  equip (9,9) → **空 ACK 拒絕**（level48==useLevel 過級閘 → 唯一剩
  `CompareUnitClass` ONE_CLASS：`{unitClass2,down,base}={2}` vs 104）。
  **正臂**需三轉單位（104/105/113）＝class-change 孤島 → 不可達（文件化）。

### D-item 終局分類（master，盤點基線全覆蓋）

| 終局 | D-items |
|---|---|
| **實作＋測試（本 phase 收）** | **D5**（EXP 三因子）、**D11-6**（CHAR_LEVEL_UP_NOT）、**D15-1**（socket rate，＋data-dead 註記）、**D16-3**（quantity=1 忠實）、**D16-4**（groupIds 修復）、**D10-8**（ONE_CLASS reject 測試；positive=孤島）、**D13-3**（trade gate 652 測試）、**D4-RNG**（minstd42 序列 parity→P22 golden） |
| **先前 phase 已實作＋測試（勿重開）** | D6（fashion/PC 分類→P15）、D7（buy space 閘→P16；PricePvPPoint 未抽欄維持）、D8（tally→P17）、D9/D9a/D9b（→P19）、D10-1（裝備 stat→P11）、D11-2/D12-1（set→P15）、**D11-3**（enchant rate→P20）、**D13-7**（seal 596→P20）、**D13-2**（IsEnchantEvent verified-dead→P20）、D13-9（restore scroll→P14）、D14-6（item_state→P18）、D15-2（SetMaxLevel data-dead→P17）、D16-1/D16-2（claim/買斷原子性→P16 我方較嚴）、D3-temp（slot-full→P16）、D11-1（sockets 全套→P12，rate→P21）、D11-5（PVP resize→P11）、D12-3（EXPAND 全鏈→P14） |
| **有據關閉（等價/data-dead/flag 缺席）** | D1-StartSpirit（SpiritTable 行不在源 repo）、D1-quest drops／D2-event drops（無 QuestData.lua；quest drops 不做已註）、D2-SP（無 NewSkillTempletVer2）、D3-spirit 經濟（tutorial 免 spirit）、D4-class5–9 起始 skill、D5-GET_SKILL197、D6-passive/unseal/resStone、Phase4 skills D1–D6（無 SkillTemplet）、D10-3/4/5/6（等價/未用路徑）、D10-7（exe:1296782 m_RoomType=1）、D11-5b（Multiply 全空）、D11-7（auth-gated＋無 Valentine 條目）、D11-8（base＝TW/StatTable 同源 4198 條；A/B/C=HK 假設留註）、D11-9（LIF 缺列→log-free continue）、D12-2（appraise 恆空）、D12-4（pet aura 孤島）、D12-5（enchant0→rate1、lock pass）、D12-6（level-linked 無 fixture）、D12-7/D13-8（GM cheat 恆拒16）、D13-1（zeroed≡預設）、D13-4（abuser flag OFF）、D13-5（時序分歧狀態等價）、D13-6（折扣孤島：title/buff 恆0）、D14-4/5、D16-1/2 之外的 D16 已列上、D2/AttribNpc（無30040）、D4-stat（統計等價） |
| **鎖定孤島（僅文件化，不實作）** | guild/cash/post/wedding/square/battlefield/messenger/pet/riding/pshop/admin/second-PW＝鎖定不實作；D10-2（SQUARE NOT/titleID0）、D11-4（title/pet/skill/guild stat=0）、D14-1/2（out-of-room CHAR_LEVEL_UP、event kill 等）、D14-3（battlefield/henir 正測不可達）、D13-6 折扣 title/buff 段、D13-9 之外的 restore event |
| **文件化不可驗（測試面）** | D10-8 positive arm（三轉單位）、D12-7/D13-8 GM 正測、D11-7 Valentine 正測、quest13 drop 源（無 QuestData）、`PricePvPPoint` 閘（templet 未抽欄）、A1 dispatch-gap ~90 孤島 stub（Tier A–F 分類已鎖） |

（各 D-item 的原版行號與推理見其歸屬 phase 章；本表為終局狀態。）

### 驗收

testclient ×4（run3–7 交替）全 **0 FAIL**、PASS 尾行
`…+18+20+21`（run 683/675/671/679/673——差值＝P9 per-coin 條件斷言數）；
a1 **60/0**（含 `KEGS_CHAR_LEVEL_UP_NOT`）；`tsc / golden / art / e2e /
e2e:p5 / e2e:field / build` 全 exit0；server repo-root 重起後
`CHAR_LEVEL_UP_NOT uid=1 lv=2` log 實證。

## Phase 22 — KLottery RNG 序列 parity（boost minstd42），2026-12-13

關閉 Phase 9 遺留的 **D4-RNG** deviation（「分佈同、序列異」）：roulette RNG
從 `rand()/RAND_MAX*100` 換成原版 `Common/Lottery.cpp:118-124` 的
**boost::minstd_rand(42) + uniform_real<>(0,100)** 逐步對拍。另收三筆
stale note，並修正 Phase21 master 表三處分類錯置。

### 原版 RNG（讀源）

- `Lottery.cpp:119 static boost::minstd_rand generator(42u)`——**全 KLottery
  共用一個 process-wide generator**；`:154 KLottery::Seed` 重設（原 repo
  **零呼叫**，純 API parity，我方保留給 golden 用）。
- `Decision`/`DuplicateDecision`：`variate_generator<minstd_rand&,
  uniform_real<>>(generator, uniform_real<>(0,100))` → dRoulette ∈ [0,100)，
  walk `m_mapCase`（std::map 升冪）`dRoulette <= dAccumulate` 首中者勝，未中
  → CASE_BLANK；`AddCase`（:64-78）重複 id **併入首案**（prob 相加、參數覆
  寫）且 total 無條件累加——我方 `LotAdd` 同構。`AddMultiProbRate`（:281）
  rate≤0 no-op、total*rate>100 → rate=100/total、逐案縮放後重加總——
  `LotRate` 同構。
- **原版就用 rand() 的點（維持 rand() 不動）**：XSLDungeon:316/364 NPC
  rate/startpos、KDropTable:1250-1265 ED 幣（edProperty gate、boss
  `rand()%11+10`、normal `rand()%2+2`）、DungeonRoom:1418-1423 coin
  physics、Lottery.h:147 KLotterySameProb `rand()%n`、KDropTable:253 PVP
  group 選擇。
- Enchant（XSLEnchantItemManager:246 `KLottery::Decision`）、掉落、socket
  roll 全走同一 generator → 我方 `EnchantRollP13`/`LotDecide` 換一點全覆蓋。

### boost-1.55.0 精確語義（golden 的依據）

- `minstd_rand = linear_congruential_engine<uint32_t, 48271, 0, 2147483647>`：
  `operator()` 走 `const_mod::mult_add` → 非2冪、`m > (const_max-c)/a`、
  unsigned → `mult_general` = **`(uintmax_t(a)*x) % m`**（uintmax 可容 m²）
  再 `add(…,0)` no-op；`seed(x0)`：`x0 % m`、0→1；`min()=1`（c==0）、
  `max()=m-1=2147483646`。
- `uniform_real<>`（1.55 deprecated alias → `uniform_real_distribution`）：
  `generate_uniform_real` 依 `is_integral<result_type>`（uint32 → true）選
  **integral 分支**：`numerator=eng()-min`、`divisor=(max-min)+1=2147483646`、
  `result=numerator/divisor*(max_value-min_value)+min_value`，`result<max`
  才回（[0,100) 恆成立、**零 rejection**）。
- 每次 draw = 一次 LCG step → 同 seed 第 n draw 與 boost 第 n draw 相同。

### 實作

- **`server/lottery_rng.h`**（新）：`LotteryRng::{State,Seed,Next,
  Uniform0to100}`——上列語義逐行 port；檔頭註明 boost 檔案/分支推導與
  rand()-faithful 保留點清單。
- **`session.cpp` LotDecide**：r 改 `LotteryRng::Uniform0to100()`；**移除我方
  自加的 `total<=0` 早退**（原版 Decision 無 guard；zero-total 且
  roulette==0.0 的邊際行為對齊原版＝回第一案）；Phase9 註解升級（RNG
  parity＋AddCase/LotRate 語義補註）。
- **stale note 三筆**：BUY「no slot caps」→ Phase16 已上
  `IsEnoughSpaceP16`（BaseSlotSize 預算）；GET_ITEM「KERM deferred」→
  D8a＝Phase17 `TallyPickedP17` in-process（單進程無 GS↔CnRoom 內部包）；
  「GetEquippedStat deferred」→ Phase11 `EquippedBonusRates` 已收（SQUARE
  NOT/titleID0 仍 D10-2 孤島）。
- **Phase21 master 表修正**：D11-1（sockets 全套→P12＋rate→P21）、D11-5
  （PVP resize→P11）、D12-3（EXPAND 全鏈→P14）三筆移入「先前已實作＋測
  試」（原錯置鎖定孤島/漏列）；D12-3 另於 Phase12 defer 清單補 done 指向；
  D4-RNG 從「有據關閉」移入「實作＋測試」；「文件化不可驗」列移除 RNG
  序列一項。

### 測試（golden＝新驗收類）

- **`tools/lottery_golden.cpp` + `make lottery_golden`**：100 個
  `Uniform0to100()` vs **真 boost-1.55.0 參考序列**（exact double 相等）。
  參考生成＝真實 `boostorg/random@boost-1.55.0` headers 編出
  Lottery.cpp:119-124 同式（依賴 config/static_assert/integer/mpl/
  type_traits/utility/preprocessor@boost-1.55.0、assert@boost-1.56.0、
  detail@boost-1.55.0——`boost/pending/integer_log2.hpp` 屬 detail repo；
  只引三支 random 頭文件、不拉 umbrella 的 boost/math）→ **PASS 100/100**。
- testclient：run1 **679/0**、run2 **675/0**（RNG 換底後掉落/enchant/socket
  分佈不變、全綠）；a1 **60/0**；client `tsc`=0、`test:golden`=0、
  `test:art`7/7、`e2e`/`e2e:p5`/`e2e:field`=0、`build`=0。
- 驗收：`cd rewrite && make build/lottery_golden && ./build/lottery_golden`。

### Deviation 狀態更新

- **D4-RNG：closed**——序列 parity（同 headers、同 seed、同 draw 數即同
  值）；跨 process 的全域序列仍取決於呼叫順序（原/我方程式路徑不同、本就
  無法對齊）→ 屬架構註記，不再記 RNG deviation。
- 原版**確切** boost 版本無法從 repo 證實（VS2003-era sln、無 boost
  vendored）→ 取 2014-03 時點最近的 **1.55.0**（2013-10 發行）為準並如此
  註明。

## Phase 23 — 結算升級刷新鏈（party NOT ＋ gameEnd=false 補全），2026-12-13

### 原版真值（升級者 wire 序）

`CheckCharLevelUp`（`GSUserFunction.cpp:7405`）在 `ERM_UPDATE_DUNGEON_UNIT_INFO_NOT`
handler（`GSUserDungeon.cpp:722`–`1456`）內部、**handler 自身 tail 之前**執行
（呼叫點 `:841`；EXP/ED 套用在其上方 `:722` 起的區段）。升級者收到的完整序列：

| 順 | 封包 | 原版錨 | 說明 |
|---|---|---|---|
| 0 | `EGS_END_GAME_DUNGEON_RESULT_DATA_NOT` | `CenterServer/DungeonRoom.cpp:1767` | 先於一切（我方原本即正確） |
| 1 | `EGS_UPDATE_PARTY_USER_INFO_NOT` | `:7431 SendUpdatePartyUnitInfo` → `NewPartyListManager.cpp:728`(EPM) → `NewCnParty.cpp:1522` 廣播 | **全隊含自己**；欄位序 uid/state/stateCode/class/level＝`Common/ClientPacket.cpp:4110-4119` |
| 2 | `EGS_UPDATE_UNIT_INFO_NOT{m_bGameEnd=false}` | `:8363-8369`（`SERV_CHAR_LEVEL_UP_ITEM`，flag ON＝`active_flags_tw.txt:163`） | **僅自己**；只填 `m_kUnitInfo`（vec/mapItemObtained 空）＝BuildUnitInfo 全量 |
| 3 | `EGS_CHAR_LEVEL_UP_NOT` | `:8388`（room relay） | Phase 21 已收 |
| 4 | `EGS_UPDATE_UNIT_INFO_NOT{m_bGameEnd=true, m_mapItemObtained}` | `:1433 ERM_SET_UNIT_INFO_NOT`（內部房刷新，見下）＋ `:1444-1447` | 每成員一發（我方原有） |

非升級者只收 0 與 4。state 規則＝`GetUnitState`（`GSUserFunction.cpp:8501`，CUS 值表
`X2Lib/X2Unit.h:234-242`：NONE=0 FIELD_MAP=1 MARKET=2 PVP_LOBBY=3 PVP_WAIT=4
PVP_PLAY=5 TC_PLAY=6 **DUNGEON_PLAY=7** ARCADE_PLAY=8）：field→1＋`stateCode=mapID`；
dungeon 房→7（不看房態）；pvp→RS_WAIT→4 / RS_PLAY→5、其餘保持 1（原 switch 無
default 的 quirk）；`stateCode` 只在 FIELD_MAP 帶 mapID（`NewPartyListManager.cpp:728`）。

### 我方實作（`session.cpp RunSettlement`）

- 第二迴圈重排：升級分支（`u->m_charLevel > u->m_notifiedLevel`）前移至
  `gameEnd=true` 發送**之前**，依序＝① `P5BroadcastParty(EGS_UPDATE_PARTY_USER_INFO_NOT)`
  （`Members()` 含自己；state/stateCode 以同構 inline 填，語意同上表）→ ② 自發
  `UPDATE{gameEnd=false}`（`BuildUnitInfo(row)`，row 為套用 EXP 後的 fresh 值）→
  ③ 既有 `CHAR_LEVEL_UP_NOT` → ④ 迴圈末既有 `UPDATE{gameEnd=true}`。
  非升級者維持單發 ④。`P5Send/P5BroadcastParty` 模板於 RunSettlement 前 forward-declare
  （定義仍在 Phase-5 party 區）。
- 修復的落差：原我方序＝true 先、CHAR_LEVEL_UP 後，**party NOT 與 false 兩發完全缺席**
  （wire5.h `KEGS_UPDATE_PARTY_USER_INFO_NOT` 零 send site → 本相補上第一個）。

### 盤點與記錄

- **其他 `SendUpdatePartyUnitInfo` 呼叫點＝follow-up（本相不做）**：
  `GSUserField.cpp:525`、`GSUserSession.cpp:3425`（field-change 時的隊伍狀態刷新）、
  `GSUserFunction.cpp:19501 CheckJumpingCharLevelUp`（event/GM 跳級）。場上 field 狀態
  變化不會觸發我方 party NOT——待日後 field 流程需要時補。
- **`ERM_SET_UNIT_INFO_NOT`（`:1433`）＝單進程 collapse**：原版此包是 handler 尾端
  經 Center `SendToCnRoom` 的房內 `KRoomUserInfo` 重刷（房成員從 Room 讀快照）；我方
  房成員直接讀 live session 狀態，故只記錄、不發線路包。
- **160267 / `EI_CHAR_LEVEL_UP_ITEM` 鎖定（結案句）**：raw `Item.lua:296149` 有該
  templet，但 `gen_phase9.py wanted` 系統性排除 event items → `phase9_data.h` 0 筆 →
  我方 `USE_ITEM_IN_INVENTORY` 查無 → `ERR_ITEM_USE_00(501)`；原版靠 event 授予。
  **不 bake、不實作 USE、不列缺口**——僅此一句記錄。
- **同批核對 handler 其他分支（原 vs 我方 RunSettlement）**：
  - tutorial 再通關清零（`GSUserDungeon.cpp:726-737`：`IsTutorialDungeon` 且
    `m_mapDungeonClear` 已有該地牢 → packet ED/EXP 歸 0）：`IsTutorialDungeon`
    （`XSLDungeon.cpp:820`）只認 `DI_TUTORIAL_*`（`DungeonEnum.h:30` 起＝30030 段與
    battlefield tutorial），我方 stage 表僅 30040/30041/30042（`room.cpp:50-62`）
    → **tutorial 地牢不可達＝data-dead，忠實省略**。
  - anti-addiction 縮放（`:770-790`，`SERV_ANTI_ADDICTION_SYSTEM` 對 ED/EXP 乘
    `GetRewardRatio()`）：`rewrite/tools/active_flags_tw.txt` **0 出現＝TW 2014-03
    關閉**（原版該分支編譯不存在）→ 忠實省略。
  - `:738-744` 首通 +800 exp 於原版基準即整段註解 → 無東西可 port。
- **stale 註更新（本相衛生）**：`session.cpp` 三處——`HaveSpace14` 的「slot caps
  deferred」（Phase16 `IsEnoughSpaceP16`/`BaseSlotSize` 已有 caps）、GET_ITEM 的
  「no RESULT-state check」（我方已同構原版 `VERIFY_STATE(S_ROOM)` +
  `VERIFY_ROOM_STATE(S_PLAY,S_RESULT)`）、`SendUpdateChangeEquippedItem` 的
  「modifiers deferred」（Phase11 `FillRoomUserStat` 已收，titleID0＝D10-2/D11-4 鎖定）。

### 測試

- **P4**：結算段改三段序 `UPDATE{false}`→`CHAR_LEVEL_UP`→`UPDATE{true}`（原單段
  true 先會被 false 打破）。
- **P17**：`UPDATE_UNIT_INFO` 改 loop-until-`gameEnd=true`（跳過升級者的 false 前導）。
- **P5a（本相主測試落點）**：PLAY_START 後插入 party 結算測試——
  seed **先於 login**（`m_notifiedLevel` 在 SELECT 快照，之後 exp 只能升不能降）：
  A `exp=1899`（lv2，距 lv3=1900 差 1）、B `exp=83100`（lv13，距 lv14=104400 間距
  21300 安全）；結算 bonus＝kill EXP 的百分比（`settle.h ComposeExp`：clear/rank/mvp
  ＝`(base+party)*rate`，`base=u->m_rewardEXP` 來自殺怪）→ **P16 式 create+die 兩殺**
  （NPC lv6 在 LevelBalance n≤3 窗內、TypeFactor=1、無需 stage 流）種入 kill-time
  realtime apply（跨 1899→1900）；A 主導 END_GAME（`HandleEndGame`＝RS_PLAY+host 無
  殺怪閘）→ 雙方 play report → 雙方 RESULT_DATA → A **嚴格式四連**
  （party NOT{uidA,lv≥2,state==7,stateCode==0}→UPDATE{false,lv≥2}→CHAR_LEVEL_UP→
  UPDATE{true}）＋ B **skip-tolerant** 斷言（同 party NOT 欄位＋loop-until-gameEnd；
  迴圈迭代序不定，B 的 gameEnd=true 可能先於 A 的廣播）。
- **e2e.ts**：同 P17 改 loop-until-gameEnd。
- **a1**：`A1_STRUCTS` +`KEGS_UPDATE_PARTY_USER_INFO_NOT`（wire5 既有、PUT 序
  `wire5.cpp:456`＝ClientPacket.cpp:4110 同序）→ **61/0**。
- testclient 尾行 `+23`（本相有新用例）→ 全套 **691/0**；`lottery_golden` PASS
  100/100（無改動重驗）；client `tsc`/`test:golden`/`test:art`(7/7)/`e2e`/
  `e2e:p5`/`e2e:field`/`build` 全 exit 0。
