// SmallFiles.cpp, [SharedFile] smallFilesEarly: the small files come beside the start, everything else waits for the world as before.
import test from 'node:test';
import assert from 'node:assert/strict';
import { source, definition, needsCompiler, run } from './native-cpp-unit.mjs';

const folder = 'source/engine/shared/library/sharedFile/src/shared/';
const text = source(folder + 'SmallFiles.cpp');

const code = early => `
#include <cstdio>
#include <algorithm>
#define IGNORE_RETURN(a) (void)(a)
enum { P_wait, P_list };
struct Set { void *requests; } ms_named;
bool ms_started, ms_early; int ms_limit = 1, ms_soundLimit, ms_animationLimit = 1, ms_namedLimit = 1, ms_phase = P_wait, ms_atOnce, ms_delay = 10000; double ms_startAt, ms_nextNamed;
double emscripten_get_now() { return 0; }
struct ConfigFile { static bool getKeyBool(char const *, char const *, bool) { return ${early}; } static int getKeyInt(char const *, char const *, int d) { return d; } };
int calls; struct OsFile { static void setPlaying() {} static bool setIdleWork(int (*)()) { ++calls; return true; } };
struct SmallFilesNamespace { static int work(); static int workOnAnimations() { printf("animations "); return -1; } static int workOnNamed() { printf("named "); return -1; } static int workOnSets() { printf("sets "); return 0; } };
int work() { return SmallFilesNamespace::work(); }
struct SmallFiles { static void startEarly(); static void start(); };
${definition(text, 'void SmallFiles::startEarly')}
${definition(text, 'void SmallFiles::start()')}
${definition(text, 'int SmallFilesNamespace::work()')}
int main() {
  SmallFiles::startEarly(); SmallFiles::startEarly();
  printf("%d %d: ", calls, ms_phase == P_list); if (calls) work(); puts("");
  SmallFiles::start(); SmallFiles::start();
  printf("%d: ", calls); work(); puts("");
}`;

test('only the small files begin early; the rest begins with the world, once', needsCompiler, () => {
  assert.deepEqual(run(code(true)).map(l => l.trim()), ['1 1: sets', '2: animations named sets']);
  assert.deepEqual(run(code(false)).map(l => l.trim()), ['0 0:', '1: animations named sets']);
});

test('it is begun when all archives are open', () => {
  const tree = source(folder + 'TreeFile.cpp');
  assert.match(tree, /SmallFiles::startEarly\(\);   \/\/ no archive comes after this/);
  assert.match(text, /getKeyBool\("SharedFile", "smallFilesEarly", false\)/);
});
