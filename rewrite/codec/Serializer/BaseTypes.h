#ifndef BASETYPES_H
#define BASETYPES_H "$Id: BaseTypes.h,v 1.3 2003/01/14 05:44:39 cvs Exp $"

// PORT: fixed-width types (Windows LLP64: long=32; Linux LP64: long=64).
#include <stdint.h>
typedef uint8_t             UCHAR;
typedef uint16_t            USHORT;
typedef uint32_t            DWORD;
typedef uint32_t            UINT;
typedef int64_t             INT64;
typedef uint64_t            UINT64;

#endif