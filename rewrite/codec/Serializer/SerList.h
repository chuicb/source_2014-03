#ifndef SERLIST_H
#define SERLIST_H "$Id: SerList.h,v 1.3 2003/01/14 05:44:39 cvs Exp $"

#include "SerDefs.h"
#include "SerSTL.h"

#include <list>

/**
 * SerializeHelper functions for list<>
 **/
namespace SerializeHelper
{
    // PORT: Ops partial specialization (was free functions)
    template <typename T>
    struct Ops<std::list<T> >
    {
        static SerializeTag ComputeTag() { return eTAG_LIST; }

        static bool PutInto(KSerializer& ser, const std::list<T>& obj)
        {
            return PutRange(ser, obj.begin(), obj.end(), (DWORD)obj.size());
        }

        static bool GetFrom(KSerializer& ser, std::list<T>& obj)
        {
            obj.clear();
            return GetRange(ser, std::back_inserter(obj), (T*)0);
        }
    };
}

#endif
