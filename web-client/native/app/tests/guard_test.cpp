// Function-local statics with MSVC 2013 semantics (WasmCxaGuard.cpp). Exit 0 = pass.
#include <stdio.h>
#include <pthread.h>
#include <unistd.h>


static int fails;
#define CHECK(c) do { if (!(c)) { fprintf(stderr, "FAIL %s:%d %s\n", __FILE__, __LINE__, #c); ++fails; } } while (0)

// 1. staticrec (Codex's case): recursion inside the constructor gets the partly built object
struct S; static int depth = 0;
S &get();
struct S { int x; S() : x(1) { if (++depth < 5) get().x = 2; } };
static bool installed = false; static S *inst = 0;
S &get() { if (!installed) { static S v; inst = &v; installed = true; } return *inst; }

// 2. two threads race for one static
static int raceCtors = 0;
struct Slow { int v; Slow() { __atomic_add_fetch(&raceCtors, 1, __ATOMIC_SEQ_CST); usleep(100000); v = 7; } };
static Slow &slow() { static Slow s; return s; }
static void *racer(void *out) { *static_cast<Slow **>(out) = &slow(); return 0; }

// 3. exception in the constructor, then a retry constructs again
static int throwCtors = 0;
struct Thrower { int v; Thrower() { if (++throwCtors == 1) throw 42; v = 3; } };
static Thrower &thrower() { static Thrower t; return t; }

// 4. destructor at exit, once
struct Dtor { ~Dtor() { fprintf(stderr, "guard_test: static destructor ran\n"); } };
static Dtor &dtor() { static Dtor d; return d; }

int main()
{
	S &s = get();
	CHECK(depth == 1 && s.x == 2);
	fprintf(stderr, "staticrec: depth=%d x=%d\n", depth, s.x);

	pthread_t a, b; Slow *pa = 0, *pb = 0;
	pthread_create(&a, 0, racer, &pa); pthread_create(&b, 0, racer, &pb);
	pthread_join(a, 0); pthread_join(b, 0);
	CHECK(raceCtors == 1 && pa == pb && pa && pa->v == 7);

	bool threw = false;
	try { thrower(); } catch (int) { threw = true; }
	CHECK(threw && throwCtors == 1);
	Thrower &t = thrower();
	CHECK(throwCtors == 2 && t.v == 3 && &thrower() == &t && throwCtors == 2);

	dtor(); dtor();
	fprintf(stderr, "guard_test %s (%d failures)\n", fails ? "FAILED" : "passed", fails);
	return fails ? 1 : 0;
}
