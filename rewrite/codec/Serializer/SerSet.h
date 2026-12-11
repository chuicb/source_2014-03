#ifndef SERSET_H
#define SERSET_H "$Id: SerSet.h,v 1.3 2003/01/14 05:44:39 cvs Exp $"

#include "SerDefs.h"
#include "SerSTL.h"

#include <set>
#include <iterator>  // PORT: matches Include_2010

/**
 * SerializeHelper functions for set<> and multiset<>
 **/
namespace SerializeHelper
{
    // PORT: Ops partial specialization (was free functions)
    template <typename T, typename COMPARE>
    struct Ops<std::set<T,COMPARE> >
    {
        static SerializeTag ComputeTag() { return eTAG_SET; }

        static bool PutInto(KSerializer& ser, const std::set<T,COMPARE>& obj)
        {
            return PutRange(ser, obj.begin(), obj.end(), (DWORD)obj.size());
        }

        static bool GetFrom(KSerializer& ser, std::set<T,COMPARE>& obj)
        {
            obj.clear();
            return GetRange(ser, std::inserter(obj, obj.end()), (T*)0);
        }
    };

    template <typename T, typename COMPARE>
    struct Ops<std::multiset<T,COMPARE> >
    {
        static SerializeTag ComputeTag() { return eTAG_MULTISET; }

        static bool PutInto(KSerializer& ser, const std::multiset<T,COMPARE>& obj)
        {
            return PutRange(ser, obj.begin(), obj.end(), (DWORD)obj.size());
        }

        static bool GetFrom(KSerializer& ser, std::multiset<T,COMPARE>& obj)
        {
            obj.clear();
            return GetRange(ser, std::inserter(obj, obj.end()), (T*)0);
        }
    };
}

#endif
