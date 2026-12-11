// refvec — reference test-vector generator for the Elsword 2014-03 wire format.
// Uses the PORTED original codec (rewrite/codec) so vectors are byte-identical
// to what the original client/server emits.
//
// Outputs hex vectors to stdout; tests/verify.py checks an independent
// implementation against them.
#include <cstdio>
#include <cstring>
#include <string>
#include <vector>

#include "Serializer/Serializer.h"
#include "Serializer/SerBuffer.h"
#include "KncSecurity/SecureBuffer.h"
#include "KncSecurity/SADatabase.h"
#include "KncSecurity/SecurityAssociation.h"
#include "KncSecurity/KncSecurity.h"

using namespace KncSecurity;

static std::string Hex( const void* p, size_t n )
{
    static const char* d = "0123456789abcdef";
    const unsigned char* b = (const unsigned char*)p;
    std::string s;
    s.reserve( n * 2 );
    for( size_t i = 0; i < n; ++i ) { s.push_back( d[b[i] >> 4] ); s.push_back( d[b[i] & 0xF] ); }
    return s;
}

#define STEP(msg) do { fprintf(stderr, "STEP: %s\n", msg); fflush(stderr); } while(0)

int main()
{
    STEP("InitSecurity");
    InitSecurity();
    STEP("InitSecurity done");

    STEP("v1 start");
    // ---------- vector 1: serializer primitives ----------
    {
        KSerializer ks;
        KSerBuffer buf;
        ks.BeginWriting( &buf, false );
        ks.Put( (char)0x7F );
        ks.Put( (UCHAR)0xAB );
        ks.Put( (short)-2 );
        ks.Put( (USHORT)0x1234 );
        ks.Put( (int)-2 );
        ks.Put( (DWORD)0xDEADBEEF );
        ks.Put( (INT64)-3 );
        ks.Put( (UINT64)0x0123456789ABCDEFULL );
        ks.Put( (float)1.5f );
        ks.Put( true );
        ks.Put( std::string("abc") );
        ks.Put( std::wstring(L"가나다") );       // Hangul syllables
        ks.Put( std::wstring(L"") );
        ks.EndWriting();
        printf( "VEC_SER_PRIM %s\n", Hex( buf.GetData(), buf.GetLength() ).c_str() );
    }

    STEP("v2 start");
    // ---------- vector 2: KSerBuffer compress + KEvent-like nesting ----------
    {
        KSerializer ks;
        KSerBuffer inner;
        ks.BeginWriting( &inner, false );
        for( int i = 0; i < 100; ++i ) ks.Put( (DWORD)i );
        ks.EndWriting();
        inner.Compress();

        KSerBuffer outer;
        ks.BeginWriting( &outer, false );
        ks.Put( inner );   // [len][compress flag][bytes]
        ks.EndWriting();
        printf( "VEC_SER_BUFFER %s\n", Hex( outer.GetData(), outer.GetLength() ).c_str() );

        // round trip
        KSerBuffer rt;
        ks.BeginReading( &outer );
        ks.Get( rt );
        ks.EndReading();
        rt.UnCompress();
        printf( "  decompressed_len=%u\n", (unsigned)rt.GetLength() );
    }

    STEP("v3 start");
    // ---------- vector 3: secure buffer with DEFAULT SA (SPI 0) ----------
    // Deterministic: default keys are compile-time constants; IV is random per
    // packet so we print IV explicitly and encrypt twice with same IV by
    // crafting manually. Here we just dump one packet (IV shown).
    {
        KByteStream payload;
        const char msg[] = "ELSWIRETEST";
        payload.assign( (const unsigned char*)msg, sizeof(msg) - 1 );

        KSecureBuffer sec( (SpiType)0 );
        if( !sec.Create_notRWM( payload ) )
        {
            printf( "CREATE FAILED\n" );
            return 1;
        }
        const unsigned char* p = (const unsigned char*)sec.GetDataPtr();
        size_t n = sec.GetSize();
        printf( "VEC_SECURE_SPI0 len=%u hex=%s\n", (unsigned)n, Hex( p, n ).c_str() );
        printf( "  spi=%u seq=%u iv=%s icv=%s\n",
                (unsigned)( p[0] | ( p[1] << 8 ) ),
                (unsigned)( p[2] | ( p[3] << 8 ) | ( p[4] << 16 ) | ( p[5] << 24 ) ),
                Hex( p + 6, 8 ).c_str(),
                Hex( p + n - 10, 10 ).c_str() );

        // decrypt round-trip
        KSecureBuffer rx( (SpiType)0, p, (unsigned long)n );
        KByteStream out;
        if( !rx.GetPayload_notRWM( out, true, false ) )
        {
            printf( "DECRYPT FAILED\n" );
            return 1;
        }
        printf( "  roundtrip=%s (%.*s)\n", Hex( out.data(), out.size() ).c_str(),
                (int)out.size(), (const char*)out.data() );
    }

    STEP("v4 start");
    // ---------- vector 4: SA handshake payload (SPI + SA serialization) ----------
    {
        SpiType spi = 0;
        STEP("v4 CreateNewSA");
        const KSecurityAssociation* pkSA = GetSADB().CreateNewSA( spi );
        STEP("v4 CreateNewSA done");
        KSerializer ks;
        KSerBuffer buf;
        ks.BeginWriting( &buf, false );
        STEP("v4 put spi");
        ks.Put( spi );
        STEP("v4 put SA");
        ks.Put( *pkSA );
        STEP("v4 put done");
        ks.EndWriting();
        printf( "VEC_SA_HANDSHAKE spi=%u len=%u hex=%s\n",
                (unsigned)spi, (unsigned)buf.GetLength(),
                Hex( buf.GetData(), buf.GetLength() ).c_str() );
        printf( "  authkey=%s cryptokey=%s seq=%u last=%u mask=%u\n",
                Hex( pkSA->GetAuthKey().data(), pkSA->GetAuthKey().size() ).c_str(),
                Hex( pkSA->GetCipherKey().data(), pkSA->GetCipherKey().size() ).c_str(),
                (unsigned)pkSA->GetSequenceNum(), 0u, 0u );
    }

    STEP("ReleaseSecurity");
    ReleaseSecurity();
    STEP("done");
    return 0;
}
