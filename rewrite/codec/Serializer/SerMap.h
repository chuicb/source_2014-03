#ifndef SERMAP_H
#define SERMAP_H "$Id: SerMap.h,v 1.3 2003/01/14 05:44:39 cvs Exp $"

#include "SerDefs.h"
#include "SerPair.h"
#include "SerSTL.h"

#include <map>

/**
 * SerializeHelper functions for map<> and multimap<>
 **/
namespace SerializeHelper
{
    // PORT: Ops partial specialization (was free functions)
    template <typename KEY, typename VALUE, typename COMPARE>
    struct Ops<std::map<KEY,VALUE,COMPARE> >
    {
        static SerializeTag ComputeTag() { return eTAG_MAP; }

        static bool PutInto(KSerializer& ser, const std::map<KEY,VALUE,COMPARE>& obj)
        {
            return PutRange(ser, obj.begin(), obj.end(), (DWORD)obj.size());
        }

        static bool GetFrom(KSerializer& ser, std::map<KEY,VALUE,COMPARE>& obj)
        {
            obj.clear();
            return GetRange(ser, std::inserter(obj, obj.end()), (std::pair<KEY,VALUE>*)0);
        }
    };

    template <typename KEY, typename VALUE, typename COMPARE>
    struct Ops<std::multimap<KEY,VALUE,COMPARE> >
    {
        static SerializeTag ComputeTag() { return eTAG_MULTIMAP; }

        static bool PutInto(KSerializer& ser, const std::multimap<KEY,VALUE,COMPARE>& obj)
        {
            return PutRange(ser, obj.begin(), obj.end(), (DWORD)obj.size());
        }

        static bool GetFrom(KSerializer& ser, std::multimap<KEY,VALUE,COMPARE>& obj)
        {
            obj.clear();
            return GetRange(ser, std::inserter(obj, obj.end()), (std::pair<KEY,VALUE>*)0);
        }
    };
}

#endif
