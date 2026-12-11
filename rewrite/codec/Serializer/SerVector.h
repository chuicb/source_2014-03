#ifndef SERVECTOR_H
#define SERVECTOR_H "$Id: SerVector.h,v 1.3 2003/01/14 05:44:39 cvs Exp $"

#include "SerDefs.h"
#include "SerSTL.h"

#include <vector>

/**
 * SerializeHelper functions for vector<>
 **/
namespace SerializeHelper
{
    // PORT: Ops partial specialization (was free functions)
    template <typename T>
    struct Ops<std::vector<T> >
    {
        static SerializeTag ComputeTag() { return eTAG_VECTOR; }

        static bool PutInto(KSerializer& ser, const std::vector<T>& obj)
        {
            return PutRange(ser, obj.begin(), obj.end(), (DWORD)obj.size());
        }

        static bool GetFrom(KSerializer& ser, std::vector<T>& obj)
        {
            obj.clear();
            return GetRange(ser, std::back_inserter(obj), (T*)0);
        }
    };
}

#endif