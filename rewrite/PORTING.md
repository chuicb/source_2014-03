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
