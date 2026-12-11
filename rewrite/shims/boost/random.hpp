// Portable boost/random shim: only the three templates used by
// KncSecurity (SecurityAssociation.cpp, SADatabase.cpp).
#pragma once

#include <random>

namespace boost
{
    class mt19937
    {
    public:
        typedef unsigned int result_type;
        mt19937() : e_( 5489u ) {}
        explicit mt19937( result_type s ) : e_( s ) {}
        static result_type min() { return 0u; }
        static result_type max() { return 0xFFFFFFFFu; }
        result_type operator()() { return e_(); }
    private:
        std::mt19937 e_;
    };

    template <class T>
    class uniform_int
    {
    public:
        typedef T result_type;
        uniform_int( T a, T b ) : lo_( a ), hi_( b ) {}
        template <class Engine>
        T operator()( Engine& eng ) const
        {
            unsigned long long range =
                (unsigned long long)hi_ - (unsigned long long)lo_ + 1ull;
            return (T)( (unsigned long long)lo_ + (unsigned long long)( eng() % range ) );
        }
    private:
        T lo_, hi_;
    };

    template <class Engine, class Dist>
    class variate_generator
    {
    public:
        typedef typename Dist::result_type result_type;
        variate_generator( Engine& e, const Dist& d ) : eng_( e ), dist_( d ) {}
        result_type operator()() { return dist_( eng_ ); }
    private:
        Engine& eng_;
        Dist    dist_;
    };
}
