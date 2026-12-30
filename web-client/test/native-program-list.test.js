// draw/Shaders.inc: a new entry in a material's list of programs has its own start values; "reads" says "not asked yet" (1), otherwise
// nobody asks the program which picture levels it can show.
import test from 'node:test';
import assert from 'node:assert/strict';
import { source, needsCompiler, run } from './native-cpp-unit.mjs';

const text = source('graphics/webgl/draw/Shaders.inc');

test('a program is entered by name and is asked what it reads', needsCompiler, () => {
  const from = text.indexOf('struct Pair { Pass const*p=nullptr;');
  let depth = 0, to = from;
  do { if (text[to] === '{') ++depth; if (text[to] === '}') --depth; ++to; } while (depth || text[to - 1] !== '}');
  const fill = text.split('\n').filter(l => l.includes('if(i.m_pass)for(auto*p:*i.m_pass)'));
  assert.equal(fill.length, 1);
  assert.match(text, /if\(pair->reads==1\)pair->reads=Demand::findReads/);
  assert.deepEqual(run(`
#include <vector>
#include <cstdio>
typedef unsigned GLuint; typedef int GLint;
namespace Web { struct Pass { int x; }; ${text.slice(from, to)}; }
struct I { std::vector<Web::Pass*> *m_pass; };
int main() {
  Web::Pass a{1}, b{2}; std::vector<Web::Pass*> v{&a, &b}; I i{&v}; std::vector<Web::Pair> passes;
  ${fill[0]}
  printf("%d %d %d\\n", int(passes.size()), passes[0].p == &a, passes[1].p == &b);
  for (auto &x : passes) printf("%llu %u %d %d\\n", x.reads, x.id, x.attempted, !x.cloud);
}`), ['2 1 1', '1 0 0 1', '1 0 0 1']);
});
