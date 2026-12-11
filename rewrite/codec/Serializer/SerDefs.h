#ifndef SERDEFS_H
#define SERDEFS_H "$Id: SerDefs.h,v 1.3 2003/01/14 05:44:39 cvs Exp $"

class KSerializer;              // fwd
namespace SerializeHelper
{
    // PORT: customization point rewritten from free functions to a class
    // template. The original free-function overloads are declared *after* the
    // KSerializer::Put/Get templates (in each packet header); MSVC resolves
    // those at instantiation, but ISO C++ two-phase lookup (GCC/Clang) only
    // considers declarations visible at the template definition point for
    // qualified names. Members of class templates ARE resolved at
    // instantiation, so Ops<T> keeps the original design standard-conforming.
    //
    //   Ops<T>::ComputeTag()      <- was SerializeHelper::ComputeTag(obj)
    //   Ops<T>::PutInto(ser,obj)  <- was SerializeHelper::PutInto(ser,obj)
    //   Ops<T>::GetFrom(ser,obj)  <- was SerializeHelper::GetFrom(ser,obj)
    //
    // SERIALIZE_DEFINE_TAG now declares the full explicit specialization;
    // SERIALIZE_DECLARE_PUTGET became a no-op (folded into DEFINE_TAG).
    template <typename T> struct Ops;   // primary template: intentionally undefined
}

/**
 * SerializeTag enumeration
 *
 * The enumeration must fit in a UCHAR.
 **/
enum SerializeTag
{
    // numeric
    eTAG_CHAR,
    eTAG_WCHAR,// 051226. kkurrung. unsigned short 와 같음.
    eTAG_UCHAR,
    eTAG_SHORT,
    eTAG_USHORT,
    eTAG_INT,
    eTAG_DWORD,
    eTAG_INT64,
    eTAG_UINT64,
    eTAG_FLOAT,
    eTAG_DOUBLE,
    eTAG_BOOL,

    // array-like types
    eTAG_STRING,
    eTAG_WSTRING,// 051226. kkurrung. 추가.
    eTAG_ARRAY,
    eTAG_RAWBYTES,

    // STL containers (including non-standard hashed varieties)
    eTAG_PAIR,
    eTAG_VECTOR,
    eTAG_LIST,
    eTAG_DEQUE,
    eTAG_SET,
    eTAG_MULTISET,
    eTAG_MAP,
    eTAG_MULTIMAP,

    // builtin classes
    eTAG_BUFFER,
    eTAG_KEYEDSERIALIZER,

    // any user-defined class
    eTAG_USERCLASS,

    // Add here, to avoid reordering.  Or, use eTagUserClass for all
    // application-specific classes to avoid any recompiling.
    eTAG_LAST // sentinel
}; // enum SerializeTag

// The following macros simplify the declaration and definition of the
// SerializeHelper functions (ComputeTag, PutInto, GetFrom).
//
// This is one of those rare occasions where (ab)using the
// preprocessor can make things more readable.

/**
 * Define the Ops<T> explicit specialization for the given type:
 * tag constant + PutInto/GetFrom member declarations (bodies come from
 * SERIALIZE_DEFINE_PUT / SERIALIZE_DEFINE_GET).
 * PORT: was free-function ComputeTag plus a separate DECLARE_PUTGET pair.
 **/
#define SERIALIZE_DEFINE_TAG(typ, tag) \
    template<> struct SerializeHelper::Ops<typ> { \
        static SerializeTag ComputeTag() { return tag; } \
        static bool PutInto(KSerializer& ser, const typ& obj); \
        static bool GetFrom(KSerializer& ser, typ& obj); \
    }

/**
 * PORT: no-op - PutInto/GetFrom are now declared by SERIALIZE_DEFINE_TAG.
 * (Invocation keeps the trailing semicolon harmlessly.)
 **/
#define SERIALIZE_DECLARE_PUTGET(typ) \
        struct SerializeHelper_OpsDeclared_

/**
 * Declare access for the given class as friend of Ops<typ>.
 * Must be put inside class declaration.
 **/
#define SERIALIZE_DECLARE_FRIEND(typ) \
        friend struct SerializeHelper::Ops<typ>

/**
 * Define (implement) PutInto() for given type.  Must be followed by
 * code block (i.e. this macro replaces the function header).
 *
 * Usage:
 *
 * SERIALIZE_DEFINE_PUT(Foo, obj, ser)
 * {
 *   // serialize obj (of type const Foo&) into ser (of type Serializer&)
 *   // return a bool
 * }
 **/
#define SERIALIZE_DEFINE_PUT(typ, obj, ser) \
        bool SerializeHelper::Ops<typ>::PutInto(KSerializer& ser, const typ& obj)

/**
 * Define (implement) GetFrom() for given type.  Must be followed by
 * code block (i.e. this macro replaces the function header).
 *
 * Usage:
 *
 * SERIALIZE_DEFINE_GET(Foo, obj, ser)
 * {
 *   // unserialize obj (of type Foo&) from ser (of type Serializer&)
 *   // return a bool
 * }
 **/
#define SERIALIZE_DEFINE_GET(typ, obj, ser) \
        bool SerializeHelper::Ops<typ>::GetFrom(KSerializer& ser, typ& obj)

#endif
