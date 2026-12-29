// SmallFiles.cpp: which files are followed, and which names are found in them (kept in memory before the game thread asks).
import test from 'node:test';
import assert from 'node:assert/strict';
import { source, definition, needsCompiler, run } from './native-cpp-unit.mjs';

const text = source('source/engine/shared/library/sharedFile/src/shared/SmallFiles.cpp');

test('names in a file are found, wrong and cut ones are not', needsCompiler, () => {
  const lines = run(`
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <strings.h>
#include <initializer_list>
typedef unsigned char byte;
int const cms_tableName = 128;
struct Set {} ms_named;
struct TreeFile { static bool findStoredFile(char const *name, int &archive, int &offset, int &bytes, int &unpacked) { archive = 1; offset = 7; bytes = strstr(name, "large") ? 9000 : 100; return !strstr(name, "missing"); } };
struct OsFile { static bool isKept(int, int) { return false; } };
struct SmallFilesNamespace {
  static bool isFollowed(char const *name);
  static void addNamed(byte const *data, int length, char const *folder, char const *extension, int largest);
  static void add(Set &, int, int, int) { puts("kept"); }
};
${definition(text, 'bool SmallFilesNamespace::isFollowed')}
${definition(text, 'void SmallFilesNamespace::addNamed').replace('IGNORE_RETURN', '').replace('if (TreeFile::findStoredFile', 'puts(name); if (TreeFile::findStoredFile')}
int main() {
  for (char const *name : { "shader/a.sht", "appearance/a.lod", "texture/a.dds", "sht", "" }) printf("%d", SmallFilesNamespace::isFollowed(name));
  puts("");
  char const all[] = "xxmesh/one.msh\\0Zmesh\\\\two.msh\\0mesh/three.mgn\\0mesh/large.msh\\0mesh/missing.msh\\0mesh/no_end.msh";
  int const length = sizeof(all) - 1;                 // without the last zero: the last name is cut off
  byte *exact = static_cast<byte *>(malloc(length));  // a read past the end stops the test
  memcpy(exact, all, length);
  SmallFilesNamespace::addNamed(exact, length, "mesh", ".msh", 4096);
  for (int cut = 0; cut < length; ++cut) { byte *part = static_cast<byte *>(malloc(cut + 1)); memcpy(part, all, cut); FILE *out = stdout; stdout = fopen("/dev/null", "w"); SmallFilesNamespace::addNamed(part, cut, "mesh", ".msh", 4096); fclose(stdout); stdout = out; free(part); }
  free(exact);
}`, ['-fsanitize=address,undefined']);
  assert.deepEqual(lines, ['11000', 'appearance/mesh/one.msh', 'kept', 'appearance/mesh\\two.msh', 'kept', 'appearance/mesh/large.msh', 'appearance/mesh/missing.msh']);
});

test('every new way of loading can be switched off in the settings', () => {
  const folder = 'source/engine/shared/library/';
  const loader = source(folder + 'sharedFile/src/shared/AsynchronousLoader.cpp'), ahead = source(folder + 'sharedFile/src/shared/FetchAhead.cpp');
  const portal = source(folder + 'sharedObject/src/shared/portal/PortalPropertyTemplate.cpp');
  assert.match(loader, /getKeyBool\("SharedFile", "asynchronousLoaderUnlisted", ms_loadNamedFiles\)/);
  assert.match(ahead, /getKeyBool\("SharedFile", "fetchAheadStart", true\)/);
  assert.match(portal, /getKeyBool\("SharedObject", "prefetchFloors", true\)/);
  assert.match(text, /getKeyInt\("SharedFile", "namedFilesMB", 24\)/);
  assert.match(text, /getKeyInt\("SharedFile", "smallFloorsKB", 16\)/);
  assert.match(text, /getKeyBool\("SharedFile", "smallFilesMoreKinds", true\)/);
});
