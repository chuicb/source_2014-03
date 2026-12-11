static const char* cvsid = "$Id: Serializer.cpp,v 1.3 2003/01/14 01:55:38 cvs Exp $";

#include "Serializer.h"
#include "SerBuffer.h"
#include "Byteorder.h"
#include <cassert>
#include <cstring>   // PORT: strlen


KSerializer::KSerializer()
    : m_tagsEnabled(false),
      m_buffer(0)
{
  // empty
}

KSerializer::~KSerializer()
{
    m_buffer = 0;
}

bool KSerializer::BeginWriting(KSerBuffer* pkBuf, bool tagging)
{
    assert(pkBuf != 0);
    m_tagsEnabled = tagging;
    m_buffer = pkBuf;
    return true;
}

bool KSerializer::EndWriting()
{
    m_buffer = 0;
    return true;
}

bool KSerializer::BeginReading(KSerBuffer* pkBuf, bool tagging)
{
    assert(pkBuf != 0);
    m_tagsEnabled = tagging;
    m_buffer = pkBuf;
    return true;
}

bool KSerializer::EndReading()
{
    m_buffer = 0;
    return true;
}

DWORD KSerializer::GetReadLength() const
{
	return m_buffer->GetReadLength();
}


bool KSerializer::Put(char x)
{
    return WriteNumber(x, eTAG_CHAR);
}

bool KSerializer::Get(char& x)
{
    return ReadNumber(x, eTAG_CHAR);
}

//{{ Begin 051226. kkurrung.
// PORT: wchar_t is 4 bytes on Linux; wire format is 2 bytes (UTF-16 code unit),
// identical to Windows behavior (no byte swap on little-endian host).
bool KSerializer::Put(wchar_t x)
{
    uint16_t v = static_cast<uint16_t>(x);
    return WriteNumber(v, eTAG_WCHAR);
}

bool KSerializer::Get(wchar_t& x)
{
    uint16_t v = 0;
    bool ret = ReadNumber(v, eTAG_WCHAR);
    x = static_cast<wchar_t>(v);
    return ret;
}
//}} 051226. End kkurrung.

bool KSerializer::Put(UCHAR x)
{
    return WriteNumber(x, eTAG_UCHAR);
}

bool KSerializer::Get(UCHAR& x)
{
    return ReadNumber(x, eTAG_UCHAR);
}

bool KSerializer::Put(short x)
{
    x = HTON_I16(x);
    return WriteNumber(x, eTAG_SHORT);
}

bool KSerializer::Get(short& x)
{
    bool ret = ReadNumber(x, eTAG_SHORT);
    x = NTOH_I16(x);
    return ret;
}

bool KSerializer::Put(USHORT x)
{
    x = HTON_I16(x);
    return WriteNumber(x, eTAG_USHORT);
}

bool KSerializer::Get(USHORT& x)
{
    bool ret = ReadNumber(x, eTAG_USHORT);
    x = NTOH_I16(x);
    return ret;
}

bool KSerializer::Put(int x)
{
    x = HTON_I32(x);
    return WriteNumber(x, eTAG_INT);
}

bool KSerializer::Get(int& x)
{
    bool ret = ReadNumber(x, eTAG_INT);
    x = NTOH_I32(x);
    return ret;
}

bool KSerializer::Put(DWORD x)
{
    x = HTON_I32(x);
    return WriteNumber(x, eTAG_DWORD);
}

bool KSerializer::Get(DWORD& x)
{
    bool ret = ReadNumber(x, eTAG_DWORD);
    x = NTOH_I32(x);
    return ret;
}

bool KSerializer::Put(INT64 x)
{
    x = HTON_I64(x);
    return WriteNumber(x, eTAG_INT64);
}

bool KSerializer::Get(INT64& x)
{
    bool ret = ReadNumber(x, eTAG_INT64);
    x = NTOH_I64(x);
    return ret;
}

bool KSerializer::Put(UINT64 x)
{
    x = HTON_I64(x);
    return WriteNumber(x, eTAG_UINT64);
}

bool KSerializer::Get(UINT64& x)
{
    bool ret = ReadNumber(x, eTAG_UINT64);
    x = NTOH_I64(x);
    return ret;
}


bool KSerializer::Put(float x)
{
    x = HTON_F32(x);
    return WriteNumber(x, eTAG_FLOAT);
}

bool KSerializer::Get(float& x)
{
    bool ret = ReadNumber(x, eTAG_FLOAT);
    x = NTOH_F32(x);
    return ret;
}

bool KSerializer::Put(double x)
{
    x = HTON_F64(x);
    return WriteNumber(x, eTAG_DOUBLE);
}

bool KSerializer::Get(double& x)
{
    bool ret = ReadNumber(x, eTAG_DOUBLE);
    x = NTOH_F64(x);
    return ret;
}

bool KSerializer::Put(bool x)
{
    UCHAR val = x ? 1 : 0;
    return WriteNumber(val, eTAG_BOOL);
}

bool KSerializer::Get(bool& x)
{
    UCHAR val;
    bool ret = ReadNumber(val, eTAG_BOOL);
    x = (val == 1);
    return ret;
}

bool KSerializer::Put(const std::string& x)
{
    // tag
    if( !WriteTag(eTAG_STRING) )
        return false;

    DWORD size = (DWORD)x.size();
    if( !Put(size) )
        return false;
    // data (only if there is some)
    return (size == 0) || WriteBytes(x.data(), size);
}

bool KSerializer::Put(const char* x)
{
    // could just return Put(string(x)), but that makes a copy..
    assert(x != 0);
    // tag
    if( !WriteTag(eTAG_STRING) )
        return false;

    // size
    DWORD size = (DWORD)strlen(x);
    if( !Put(size) )
        return false;
    // data (only if there is some)
    return (size == 0) || WriteBytes(x, size);
}

bool KSerializer::Get(std::string& x)
{
    // erase contents
    x.erase();
    
    // tag
    if( !ReadAndCheckTag(eTAG_STRING) )
    return false;

    // size
    DWORD size;
    if( !Get(size) )
        return false;

    if( m_buffer != NULL && m_buffer->GetReadLength() < size )
        return false;

    // data (only if there is some)
    if( size == 0 )
        return true;
    // since we can't get a pointer to string's internal data, have to
    // use a temp buffer and copy it...
    char* tempString = new char[size];
    bool ok = ReadBytes(tempString, size);
    if (ok)
    x.assign(tempString, size);
    delete [] tempString;
    return ok;
}


//{{ Begin 051226. kkurrung.
// PORT: UTF-16LE conversion helpers (Windows wchar_t=16bit raw copy == UTF-16LE).
#include <vector>
static void WStringToUtf16LE( const std::wstring& in, std::vector<unsigned char>& out )
{
    out.clear();
    out.reserve( in.size() * 2 );
    for( size_t i = 0; i < in.size(); ++i )
    {
        uint32_t c = static_cast<uint32_t>( in[i] );
        if( c < 0x10000 )
        {
            out.push_back( static_cast<unsigned char>( c & 0xFF ) );
            out.push_back( static_cast<unsigned char>( ( c >> 8 ) & 0xFF ) );
        }
        else
        {
            c -= 0x10000;
            uint32_t hi = 0xD800 + ( c >> 10 );
            uint32_t lo = 0xDC00 + ( c & 0x3FF );
            out.push_back( static_cast<unsigned char>( hi & 0xFF ) );
            out.push_back( static_cast<unsigned char>( ( hi >> 8 ) & 0xFF ) );
            out.push_back( static_cast<unsigned char>( lo & 0xFF ) );
            out.push_back( static_cast<unsigned char>( ( lo >> 8 ) & 0xFF ) );
        }
    }
}

static void Utf16LEToWString( const unsigned char* p, size_t nBytes, std::wstring& out )
{
    out.clear();
    size_t n = nBytes / 2;
    out.reserve( n );
    for( size_t i = 0; i < n; ++i )
    {
        uint32_t u = static_cast<uint32_t>( p[i*2] ) | ( static_cast<uint32_t>( p[i*2+1] ) << 8 );
        if( u >= 0xD800 && u <= 0xDBFF && i + 1 < n )
        {
            uint32_t lo = static_cast<uint32_t>( p[(i+1)*2] ) | ( static_cast<uint32_t>( p[(i+1)*2+1] ) << 8 );
            if( lo >= 0xDC00 && lo <= 0xDFFF )
            {
                uint32_t c = 0x10000 + ( ( u - 0xD800 ) << 10 ) + ( lo - 0xDC00 );
                out.push_back( static_cast<wchar_t>( c ) );
                ++i;
                continue;
            }
        }
        out.push_back( static_cast<wchar_t>( u ) );
    }
}

bool KSerializer::Put(const std::wstring& x)
{
    // tag
    if( !WriteTag(eTAG_WSTRING) )
        return false;

    // PORT: encode UTF-16LE (Windows raw wchar bytes == UTF-16LE)
    std::vector<unsigned char> utf16;
    WStringToUtf16LE( x, utf16 );
    DWORD size = (DWORD)utf16.size();
    if( !Put(size) )
        return false;
    // data (only if there is some)
    return (size == 0) || WriteBytes(utf16.data(), size );
}

#include <iostream>
bool KSerializer::Put(const wchar_t* x)
{
    // could just return Put(string(x)), but that makes a copy..
    assert(x != 0);
    // tag
    if( !WriteTag(eTAG_WSTRING) )
        return false;

    // size (PORT: UTF-16LE bytes)
    std::vector<unsigned char> utf16;
    WStringToUtf16LE( std::wstring(x), utf16 );
    DWORD size = (DWORD)utf16.size();
    if( !Put(size) )
        return false;
    // data (only if there is some)
    return (size == 0) || WriteBytes(utf16.data(), size);
}

bool KSerializer::Get(std::wstring& x)
{
    // erase contents
    x.erase();

    // tag
    if( !ReadAndCheckTag(eTAG_WSTRING) )
        return false;

    // size
    DWORD size;
    if( !Get(size) )
        return false;

    if( size % 2 != 0 )
        return false;

    if( m_buffer != NULL && m_buffer->GetReadLength() < size )
        return false;

    // data (only if there is some)
    if( size == 0 )
        return true;
    // since we can't get a pointer to string's internal data, have to
    // use a temp buffer and copy it...
    // PORT: decode UTF-16LE -> wchar_t (Linux 32-bit wchar)
    std::vector<unsigned char> utf16( size );
    bool ok = ReadBytes((char*)utf16.data(), size);
    if (ok)
        Utf16LEToWString( utf16.data(), size, x );
    return ok;
}
//}} 051226. End kkurrung.

/**
 * Raw byte arrays
 **/
bool KSerializer::PutRaw(const void* buf, DWORD len)
{
    assert(buf != 0);
    assert(len > 0);

    // note: no length field
    return WriteTag(eTAG_RAWBYTES) && WriteBytes(buf, len);
}
 
bool KSerializer::GetRaw(void* buf, DWORD len)
{
    assert(buf != 0);
    assert(len > 0);

    // note: no length field
    return ReadAndCheckTag(eTAG_RAWBYTES) && ReadBytes(buf, len);
}


/**
 * Write a tag
 *
 * If not in 'tagging' mode, then automatically succeeds.
 **/
bool KSerializer::WriteTag(const SerializeTag tag)
{
    assert((tag >= 0) && (tag <= 255)); // fit inside uint8

    UCHAR tmp = tag;
    return !m_tagsEnabled || WriteBytes(&tmp, 1);
}

/**
 * Read a tag, and check it against an expected value
 *
 * If not in 'tagging' mode, then automatically succeeds.
 **/
bool KSerializer::ReadAndCheckTag(SerializeTag expectedTag)
{
  UCHAR tmp;
  return !m_tagsEnabled || (ReadBytes(&tmp, 1) && (tmp == expectedTag));
}


/**
 * Write to the output Buffer
 **/
bool KSerializer::WriteBytes(const void* buf, DWORD len)
{
    assert(buf != 0);
    assert(len > 0);

    return m_buffer->Write(buf, len);
}

/**
 * Read from the input Buffer
 **/
bool KSerializer::ReadBytes(void* buf, DWORD len)
{
    assert(buf != 0);
    assert(len > 0);

    return m_buffer->Read(buf, len);
}
