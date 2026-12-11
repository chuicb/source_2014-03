// Portable stub of the original KNCSDK dbg/dbg.hpp (Windows/ATL based).
// Provides the macro surface used by KncSecurity/Serializer sources.
#pragma once

#include <ToString.h>   // shims/ToString.h (portable)

// ---- assertion-style control macros (same semantics as original) ----
#define _JIF( x, action )  do { if( !(x) ) { action; } } while(0)
#define JIF( x )           _JIF( x, return (void)0 )
#define LIF( x )           do { if( !(x) ) { } } while(0)
#define _LIF( x, action )  _JIF( x, action )

// ---- logging macros: evaluate chained expressions into a null sink ----
namespace dbg
{
    struct NullSink
    {
        template <class T> NullSink& operator<<( const T& ) { return *this; }
        template <class T> NullSink& operator<<( T* )       { return *this; }
    };
    inline NullSink& endl( NullSink& s ) { return s; }
    inline NullSink& ends( NullSink& s ) { return s; }
}

#define START_LOG( type, data )      ( ::dbg::NullSink() << data )  // no parens: mirrors original dbg::type << data splice
#define START_LOG_WITH_NAME( type )  ( ::dbg::NullSink() )
#define BUILD_LOG( data )            ( ::dbg::NullSink() )
#define BUILD_LOGc( data )           ( ::dbg::NullSink() )
#define END_LOG                      ( ::dbg::NullSink() )
#define EXCEPTION_LOG( data )        do { } while(0)
