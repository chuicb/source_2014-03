#ifndef SERPAIR_H
#define SERPAIR_H "$Id: SerPair.h,v 1.3 2003/01/14 05:44:39 cvs Exp $"

#include "SerDefs.h"
#include "Serializer.h"

//#include <utility>

/**
 * SerializeHelper functions for pair<T1,T2>
 **/
namespace SerializeHelper
{
    // PORT: Ops partial specialization (was free functions)
    template <typename T1, typename T2>
    struct Ops<std::pair<T1,T2> >
    {
        static SerializeTag ComputeTag() { return eTAG_PAIR; }

        static bool PutInto(KSerializer& ser, const std::pair<T1,T2>& obj)
        {
            return ser.Put(obj.first) && ser.Put(obj.second);
        }

        static bool GetFrom(KSerializer& ser, std::pair<T1,T2>& obj)
        {
            return ser.Get(obj.first) && ser.Get(obj.second);
        }
    };
}

#endif
