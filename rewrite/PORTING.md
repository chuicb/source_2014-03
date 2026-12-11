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

1. `build/rewrite_server --port 9410 --version 20140313 --udp-port 9411 --channel 3`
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
