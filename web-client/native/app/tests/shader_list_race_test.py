#!/usr/bin/env python3
"""shader_list_race_test.py [SOURCE_TREE]

The list of all shaders (StaticShader::updateAll) under real threads. Takes the text of the list functions, of the ground's
createBlendedShader and of its updateAllShaders from the sources, puts small stand-ins around them, and lets three ground
threads and one game thread make and delete shaders while the list is walked through. Once with a change of the
settings while playing allowed and once without, each time with clang's thread sanitizer (races and lock order) and as it runs.
Needs clang++. Exit 0 = pass. It tests the locks, not the shaders, and it says nothing about crashes seen in the game.
"""
import pathlib
import re
import subprocess
import sys
import tempfile

TREE = pathlib.Path(sys.argv[1]) if len(sys.argv) > 1 else pathlib.Path(__file__).resolve().parents[2] / 'source'
LIB = TREE / 'engine/client/library'


def read(path):
    return (LIB / path).read_bytes().decode('latin1').replace('\r\n', '\n')


def function(text, head):
    start = text.index(head)
    return text[start:text.index('\n}\n', start) + 3]


shader = read('clientGraphics/src/shared/StaticShader.cpp')
cache = read('clientTerrain/src/shared/appearance/ClientProceduralTerrainAppearance_ShaderCache.cpp')
guarded = 'removeFromAll' in shader
state = next(m[0] for m in re.finditer(r'namespace\n\{\n.*?\n\}\n', shader, re.S) if 'ms_all' in m[0])
destructor = function(shader, 'StaticShader::~StaticShader()')
destructor = destructor[:destructor.index('\tif (m_shared)')] + '\tdelete m_graphicsData;\n}\n'
blended = function(cache, 'const Shader* ClientProceduralTerrainAppearance::ShaderCache::createBlendedShader')
blended = re.search(r'nodeListLock\.enter \(\);.*nodeListLock\.leave \(\);', blended, re.S)[0]
walk = re.search(r'ShaderCache::updateAllShaders \(\) const\n\{(.*?)\n\}', cache, re.S)
walk = walk[1] if walk else 'StaticShader::updateAll();'

PROGRAM = r'''
#include <atomic>
#include <cstdio>
#include <mutex>
#include <thread>
#include <vector>
#define DEBUG_FATAL(a, b)
struct RecursiveMutex { std::recursive_mutex m; void enter() { m.lock(); } void leave() { m.unlock(); } };
typedef RecursiveMutex Mutex;
namespace SceneChange
{
	enum { settings = 8 };
	std::mutex m;
	long told;
	int born() { std::lock_guard<std::mutex> l(m); return 1; }
	void gone(int &i) { std::lock_guard<std::mutex> l(m); i = 0; }
	void tell(int const &i, unsigned) { std::lock_guard<std::mutex> l(m); told += i; }
}
struct StaticShader;
struct Data { int key = 0; void update(StaticShader const &); int getTextureSortKey() { return key; } };
struct StaticShader
{
	Data *m_graphicsData; int m_sceneId; int m_textureSortKey; int texture; StaticShader *m_previous, *m_next;
	StaticShader(); ~StaticShader(); void addToAll(); void removeFromAll(); static void updateAll();
	void setTexture(int t) { texture = t; m_graphicsData->update(*this); }
};
void Data::update(StaticShader const &s) { key = s.texture; }
@STATE@
StaticShader::StaticShader() : m_graphicsData(new Data), m_textureSortKey(0), texture(0) { m_sceneId = SceneChange::born(); addToAll(); }
@LIST@
typedef StaticShader Shader;
struct ShaderCache
{
	mutable Mutex nodeListLock;
	std::vector<StaticShader *> list;
	Shader const *createNode(int d) { StaticShader *s = new StaticShader; s->setTexture(d); s->setTexture(d + 1); list.push_back(s); return s; }
	Shader const *createBlendedShader(int shaderData) { @BLENDED@ return shader; }
	void updateAllShaders() const { @WALK@ }
	void alter() { nodeListLock.enter(); while (list.size() > 200) { delete list.front(); list.erase(list.begin()); } nodeListLock.leave(); }
};
int main()
{
	bool const change = @CHANGE@;
	@LISTED@
	ShaderCache c;
	std::atomic<bool> end{false};
	std::atomic<long> made{0};
	std::vector<std::thread> t;
	for (int k = 0; k < 3; ++k)
		t.emplace_back([&, k] { while (!end) { c.createBlendedShader(k); if (++made % 64 == 0) std::this_thread::yield(); } });
	std::vector<StaticShader *> own(256);
	long walks = 0;
	for (int i = 0; i < 40000 || made < 40000; ++i)
	{
		int const k = (i * 7919) & 255;
		delete own[k];
		own[k] = new StaticShader;
		own[k]->setTexture(i);
		if (i % 50 == 0) c.alter();
		if (change && i % 400 == 0) { c.updateAllShaders(); ++walks; }
	}
	end = true;
	for (auto &x : t) x.join();
	long listed = 0, wrong = 0, alive = c.list.size(), limit = 10000000;
	for (auto *p : own) alive += p != 0;
	StaticShader *before = 0;
	for (StaticShader *i = ms_all; i && listed < limit; before = i, i = i->m_next, ++listed) wrong += i->m_previous != before;
	printf("made by the ground threads %ld, walks %ld, in the list %ld, alive %ld, wrong links %ld\n", made.load(), walks, listed, alive, wrong);
	return wrong || (listed ? listed != alive : change);
}
'''


def run(change):
    text = (PROGRAM.replace('@STATE@', state).replace('@BLENDED@', blended).replace('@WALK@', walk)
            .replace('@LIST@', destructor + ''.join(function(shader, 'void StaticShader::' + n + '()')
                                                    for n in ['addToAll', 'updateAll'] + ['removeFromAll'] * guarded))
            .replace('@CHANGE@', 'true' if change else 'false').replace('@LISTED@', 'ms_listed = change;' if guarded else ''))
    failed = 0
    with tempfile.TemporaryDirectory() as folder:
        folder = pathlib.Path(folder)
        (folder / 't.cpp').write_text(text)
        for name, options in (('thread sanitizer', ['-fsanitize=thread']), ('as it runs', [])):
            subprocess.run(['clang++', '-std=c++17', '-O1', '-g', '-pthread', *options, 't.cpp', '-o', 't'], cwd=folder, check=True)
            try:
                done = subprocess.run(['./t'], cwd=folder, capture_output=True, text=True, timeout=180, env={'TSAN_OPTIONS': 'detect_deadlocks=1'})
                good, out, err = done.returncode == 0, done.stdout.strip() or 'stopped: %d' % done.returncode, done.stderr
            except subprocess.TimeoutExpired as late:
                good, out, err = False, 'time limit', (late.stderr or b'').decode(errors='replace')
            found = {k: err.count(k) for k in ('data race', 'heap-use-after-free', 'lock-order-inversion') if k in err}
            failed += not good
            print('change %s, %s: %s %s %s' % ('allowed' if change else 'off', name, 'pass' if good else 'FAIL', out, found or ''))
    return failed


failures = run(True) + run(False)
print('shader_list_race_test: 4 checks, %d failures' % failures)
sys.exit(1 if failures else 0)
