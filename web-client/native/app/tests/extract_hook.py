#!/usr/bin/env python3
"""extract_hook.py GAME_CPP OUTDIR: pull the PERF-REC hook out of the tree's Game.cpp for perf_state_hook_test.

Two checks, one line each ('ok' or 'NOT OK'):
  decl  the weak extern "C" swg_perf_state declaration, inside an #ifdef __EMSCRIPTEN__ block
  call  inside Game::runGameLoopOnce, an #ifdef __EMSCRIPTEN__ ... #endif block holding `if (&swg_perf_state)`
Writes OUTDIR/decl.inc and OUTDIR/hook_body.inc (the lines between #ifdef and #endif, verbatim).
Exit 0 only if both are found."""
import re, sys
src = open(sys.argv[1], encoding='utf-8', errors='replace').read().split('\n')
out = sys.argv[2]
bad = 0

def blocks(lines, lo, hi):
    """(start, end) line indexes of top-level #ifdef __EMSCRIPTEN__ ... matching #endif within [lo, hi)."""
    i = lo
    while i < hi:
        if lines[i].strip() == '#ifdef __EMSCRIPTEN__':
            depth, j = 1, i + 1
            while j < hi and depth:
                s = lines[j].strip()
                if s.startswith('#if'): depth += 1
                elif s.startswith('#endif'): depth -= 1
                j += 1
            if depth == 0:
                yield i, j - 1
            i = j
        else:
            i += 1

DECL = re.compile(r'^extern "C" void swg_perf_state\(int loading, int hasPos, double x, double z, char const \* planet\) __attribute__\(\(weak\)\);$')
decl = [l.strip() for a, b in blocks(src, 0, len(src)) for l in src[a + 1:b] if DECL.match(l.strip())]
if len(decl) == 1:
    open(out + '/decl.inc', 'w').write(decl[0] + '\n')
    print('ok      decl: weak extern "C" swg_perf_state(int, int, double, double, char const *) under __EMSCRIPTEN__')
else:
    bad += 1
    print('NOT OK  decl: expected exactly one weak swg_perf_state declaration under __EMSCRIPTEN__, found %d' % len(decl))

start = next((i for i, l in enumerate(src) if re.match(r'^void Game::runGameLoopOnce\(', l)), None)
body = None
if start is not None:
    depth, i, opened = 0, start, False
    while i < len(src):
        depth += src[i].count('{') - src[i].count('}')
        opened = opened or '{' in src[i]
        if opened and depth == 0:
            break
        i += 1
    found = [(a, b) for a, b in blocks(src, start, i) if any(l.strip() == 'if (&swg_perf_state)' for l in src[a + 1:b])]
    if len(found) == 1:
        a, b = found[0]
        body = src[a + 1:b]
if body:
    open(out + '/hook_body.inc', 'w').write('\n'.join(body) + '\n')
    print('ok      call: one guarded `if (&swg_perf_state)` block inside Game::runGameLoopOnce under __EMSCRIPTEN__ (%d lines)' % len(body))
else:
    bad += 1
    print('NOT OK  call: no single __EMSCRIPTEN__ block with `if (&swg_perf_state)` inside Game::runGameLoopOnce')
sys.exit(1 if bad else 0)
