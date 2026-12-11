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
