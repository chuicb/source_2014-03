// ---------------------------------------------------------------------------
// Phase 22 -- KLottery RNG sequence parity (PORTING D4-RNG upgrade).
//
// Original KncWX2Server/Common/Lottery.cpp:118-124:
//
//   #include <boost/random.hpp>
//   static boost::minstd_rand generator(42u);
//   int KLottery::Decision( double& dCheckRoulette ) const {
//       static boost::uniform_real<> uni_dist(0,100);
//       static boost::variate_generator<boost::minstd_rand&,
//           boost::uniform_real<> > uni(generator, uni_dist);
//       double dRoulette = (double)uni();
//       ...walk m_mapCase in ascending id, first accumulate >= roulette wins
//
// Faithful port of the exact boost-1.55.0 (2014-03 era) semantics, verified
// bit-for-bit against a reference binary built from the real boost headers
// (tools/lottery_golden.cpp embeds that generated sequence; build recipe in
// PORTING.md Phase 22):
//
//   boost/random/linear_congruential.hpp
//     minstd_rand = linear_congruential_engine<uint32_t, 48271, 0, 2147483647>
//     operator(): const_mod::mult_add(a, x, 0).  For these params the
//       power-of-two branch is false, (const_max-c)/a < m and is_signed is
//       false, so it resolves to mult_general = (uintmax_t(a) * x) % m
//       (uintmax_t holds m^2, first branch) followed by add(..., 0) = no-op.
//     seed(x0): x = x0 % m; (unsigned, so the negative adjustment is dead)
//       then if x == 0 -> x = 1   (increment == 0 branch).
//     min() = 1 (c == 0), max() = m - 1 = 2147483646.
//
//   boost/random/uniform_real_distribution.hpp
//     boost::uniform_real<> (1.55) is the deprecated alias inheriting
//     uniform_real_distribution; operator() calls
//     detail::generate_uniform_real(eng, min, max), which dispatches on
//     is_integral<Engine::result_type>::value -- uint32_t selects the
//     INTEGRAL branch:
//       numerator = eng() - min();              // uint32 subtract
//       divisor   = (max() - min()) + 1;        // 2147483646
//       result    = numerator / divisor * (max_value - min_value) + min_value;
//       retry while result >= max_value;        // unreachable for [0,100)
//
// One LCG step per roulette draw (no rejection in the integral branch for
// this range), so draw n == boost's draw n from the same seed.
//
// KLottery::Seed (Lottery.cpp:154) reseeds the same global generator; the
// original has no in-tree callers, but the API is kept for parity and used
// by tools/lottery_golden.cpp.  Sites where the ORIGINAL rolled plain
// rand() (XSLDungeon rate rolls, KDropTable ED split, DungeonRoom coin
// physics, KLotterySameProb) intentionally keep rand().
// ---------------------------------------------------------------------------
#ifndef REWRITE_SERVER_LOTTERY_RNG_H
#define REWRITE_SERVER_LOTTERY_RNG_H

#include <cstdint>

namespace LotteryRng
{

// Original: `static boost::minstd_rand generator(42u);` -- one process-wide
// generator shared by every KLottery instance.
inline std::uint32_t& State()
{
    static std::uint32_t s = 42u;
    return s;
}

// KLottery::Seed (Lottery.cpp:154): x = x0 % m; 0 -> 1.
inline void Seed( std::uint32_t x0 )
{
    std::uint32_t& s = State();
    s = x0 % 2147483647u;
    if( s == 0 )
        s = 1;
}

// linear_congruential_engine<uint32_t, 48271, 0, 2147483647>::operator()
inline std::uint32_t Next()
{
    std::uint32_t& s = State();
    s = static_cast<std::uint32_t>(
        ( static_cast<std::uint64_t>( 48271u ) * s ) % 2147483647u );
    return s;
}

// boost::uniform_real<>(0,100) through generate_uniform_real's integral
// branch -- the roulette every KLottery::Decision drew.
inline double Uniform0to100()
{
    for( ;; )
    {
        const double numerator = static_cast<double>( Next() - 1u ); // - min()
        const double divisor = 2147483646.0;                        // max-min+1
        const double result = numerator / divisor * 100.0;          // + min_value
        if( result < 100.0 )
            return result;
    }
}

}  // namespace LotteryRng

#endif  // REWRITE_SERVER_LOTTERY_RNG_H
