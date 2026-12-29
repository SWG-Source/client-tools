// Exercise the actual clock's install, limit and shutdown with a deterministic counter and page timer.
import test from 'node:test';
import assert from 'node:assert/strict';
import { source, definition, needsCompiler, run } from './native-cpp-unit.mjs';

const folder = 'source/engine/shared/library/sharedFoundation/src/shared/';
const clock = source(folder + 'Clock.cpp');

test('the browser clock skips uncapped probes, pays only the remaining frame time and retires its timer', needsCompiler, () => {
  const lines = run(`
#include <cstdio>
#include <ctime>
#define __EMSCRIPTEN__
#define PRODUCTION 1
#define FATAL(b, args) ((void)0)
#define DEBUG_FATAL(b, args) do { if (b) throw "invalid clock limit"; } while (0)
using __int64 = long long; using LARGE_INTEGER = __int64; using DWORD = unsigned; using BOOL = bool; using real = float;
${source(folder + 'FrameWait.h')}
double now, late, ms_realTimeMilliseconds;
int naps, spins, timers, ms_timeZone;
bool ms_useSleep, ms_shutdown;
real configured, ms_realFrequency, ms_frameFrequency, ms_frameRateLimit;
__int64 ms_lastPoll;
unsigned long ms_applicationStartTime;
struct BrowserWait {
  double now() const { return ::now; }
  void nap(double ms) const { ++naps; ::now += ms + late; }
  void spin(double ms) const { ++spins; ::now += ms; }
  void raise() const { ++timers; }
  void lower() const { --timers; }
};
FrameWait<BrowserWait> *ms_frameWait;
double emscripten_get_now() { return now; }
bool QueryPerformanceFrequency(LARGE_INTEGER *p) { *p = 10000000; return true; }
bool QueryPerformanceCounter(LARGE_INTEGER *p) { *p = now * 10000; return true; }
void Sleep(DWORD) { throw "unexpected legacy sleep"; }
struct ConfigSharedFoundation { static real getFrameRateLimit() { return configured; } static real getMinFrameRate() { return 1; } };
struct ConfigFile { static bool getKeyBool(char const *, char const *, bool value) { return value; } };
struct ExitChain { static void add(void (*)(), char const *) {} };
struct FrameRule { static void setEnabled(bool) {} };
struct Thread { enum { kCritical }; void setPriority(int) {} void wait() {} } *ms_threadHandle;
void threadRoutine() {}
Thread *runNamedThread(char const *, void (*)()) { throw "unexpected recalibration"; }
struct { void enter() {} void leave() {} void signal() {} } ms_mutex, ms_shutdownEvent;
struct Clock {
  static void install(bool, bool); static void remove(); static void noFrameRateLimit();
  static void setFrameRateLimit(real); static void limitFrameRate();
  static void setMinFrameRate(real) {} static unsigned long timeSeconds() { return 0; }
};
${['install', 'remove', 'noFrameRateLimit', 'setFrameRateLimit', 'limitFrameRate'].map(name => definition(clock, 'void Clock::' + name + '(')).join('\n')}
void frame(double elapsed) {
  now = elapsed; ms_lastPoll = 0; naps = spins = 0;
  Clock::limitFrameRate();
  printf("%.3f %d %d %d\\n", now, naps, spins, timers);
}
int main() {
  late = 15;  // short waits would start a page timer
  Clock::install(true, true);
  printf("%d %d\\n", naps, timers);
  frame(2);
  late = 0;
  Clock::setFrameRateLimit(60);
  frame(17);
  frame(8);
  Clock::setFrameRateLimit(120);
  frame(5);
  Clock::noFrameRateLimit();
  frame(3);
  Clock::remove();

  configured = 60; late = 15; naps = 0;
  Clock::install(true, true);
  printf("%d %d\\n", naps, timers);
  Clock::setFrameRateLimit(0);
  frame(4);
  Clock::setFrameRateLimit(60);
  frame(1);
  frame(1);
  late = 0;
  Clock::setFrameRateLimit(120);  // do not charge the last late wake to a different limit
  frame(5);
  Clock::remove();
  printf("%d\\n", timers);
}`);
  assert.deepEqual(lines, [
    '0 0', '2.000 0 0 0',  // uncapped startup and frame
    '17.000 0 0 0', '16.667 1 1 0', '8.333 1 1 0', '3.000 0 0 0',
    '4 1', '4.000 0 0 0',  // coarse startup, then the in-game command disables the cap
    '31.517 1 0 0', '31.517 1 0 1',  // actual waits detect a coarse clock again
    '8.333 1 1 1', '0',  // assisted at a new limit, then shutdown
  ]);
});
