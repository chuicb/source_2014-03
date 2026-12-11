// Portable replacement for KNCSDK/Include/ToString.h.
// Identical macro surface; wide/narrow conversion helpers are self-contained
// (original pulls in KncUtil Windows conversion code).
#pragma once

#include <sstream>
#include <iostream>
#include <string>

#define DeclToStringW               public : virtual std::wostream& ToString( std::wostream& stm ) const
#define ImplToStringW( classname )  std::wostream& classname::ToString( std::wostream& stm_ ) const  // PORT: dropped ## (invalid token paste on GCC)
#define DeclToStringA               public : virtual std::ostream& ToString( std::ostream& stm ) const
#define ImplToStringA( classname )  std::ostream& classname::ToString( std::ostream& stm_ ) const  // PORT: dropped ##

#define DeclDump    void Dump() { ToString( std::cout ); }

#define DeclOstmOperatorW( classname )      std::wostream& operator<<( std::wostream& stm, const classname& kObj )
#define ImplOstmOperatorW( classname )      std::wostream& operator<<( std::wostream& stm_, const classname& kObj_ ) \
                                            { return kObj_.ToString( stm_ ); }
#define DeclOstmOperatorA( classname )      std::ostream& operator<<( std::ostream& stm, const classname& kObj )
#define ImplOstmOperatorA( classname )      std::ostream& operator<<( std::ostream& stm_, const classname& kObj_ ) \
                                            { return kObj_.ToString( stm_ ); }

namespace KncUtil
{
    // PORT: byte-wise stand-ins for the original Windows conversion helpers.
    inline std::wstring toWideString( const std::string& s )
    { return std::wstring( s.begin(), s.end() ); }
    inline std::string toNarrowString( const std::wstring& s )
    { return std::string( s.begin(), s.end() ); }
}

#define ImplOstmOperatorA2W( classname )    std::wostream& operator<<( std::wostream& stm_, const classname& kObj_ ) \
                                            { std::ostringstream stm; kObj_.ToString( stm ); return stm_ << KncUtil::toWideString( stm.str() ); }
#define ImplOstmOperatorW2A( classname )    std::ostream& operator<<( std::ostream& stm_, const classname& kObj_ ) \
                                            { std::wostringstream stm; kObj_.ToString( stm ); return stm_ << KncUtil::toNarrowString( stm.str() ); }

#define START_TOSTRINGW                     stm_ << L"-> " << std::endl
#define START_TOSTRINGA                     stm_ << "-> " << std::endl
#define TOSTRINGA( data )                   "    " #data " : " << data << std::endl
#define TOSTRINGW( data )                   L"    " L#data L" : " << data << std::endl
#define TOSTRINGWb( data )                  L"    " L#data L" : " << std::boolalpha << data << std::noboolalpha << std::endl
#define TOSTRINGWc( data )                  L"    " L#data L" : " << (int)data << std::endl
