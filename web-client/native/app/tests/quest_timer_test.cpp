// quest_timer_test: R2-W32-07. The seconds shown by the quest helper when the played time has
// passed the end of the timer. Native (SwgClient_r.exe 0x140fc39ba): cvttss2si rdx, then the low 32 bits.
// Argument "old" uses the cast without the fix (must fail).
#include <cstdio>
#include <cstdint>
#include <cstring>
__attribute__((noinline)) static unsigned oldCast(float f) { return static_cast<unsigned int>(f); }
__attribute__((noinline)) static unsigned newCast(float f) { return static_cast<unsigned int>(static_cast<long long>(f)); }
int main(int argc, char **argv)
{
	bool const old = argc > 1 && !strcmp(argv[1], "old");
	int n = 0, bad = 0;
	for (uint32_t past = 0; past <= 100000; ++past) for (int sign = 0; sign < 2; ++sign)
	{
		float const left = static_cast<float>(sign ? past : 0u - past);
		double const d = left;                       // exact; the reference uses no float cast out of range
		uint32_t const native = static_cast<uint32_t>(static_cast<uint64_t>(d));
		unsigned const got = old ? oldCast(left) : newCast(left);
		++n; if (got != native) ++bad;
	}
	printf("quest_timer_test: %d checks, %d failures\n", n, bad);
	return bad != 0;
}
