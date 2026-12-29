#!/usr/bin/env bash
# check-format64.sh [src tree] (wasm64 worker): the wasm64 printf/scanf gate, run by build-all.sh before a wasm64
# publish. Native x64 is LLP64 and wasm64 LP64, and wasm varargs place each argument at its own size, so a format
# whose argument size (or, for %l, native 32-bit value) differs prints different text on wasm64.
# 1. Audit copy of the tree with printf format attributes on SOE's variadics (tools/wasm64-audit/mktree.py; the real
#    headers have none, so a plain -Werror=format in the build would not see most call sites).
# 2. -Wformat syntax pass of every library (tools/wasm64-audit/scan.sh 64).
# 3. Fails on ANY argument size/value mismatch (classify.py), and on any -Wformat warning at all in the guarded files
#    (format64-guarded.txt: the files with wasm64 format fixes) unless listed in format64-allow.txt: -Wformat as an
#    error, wasm64 only, for the touched files. Output: build64/format-gate/{warnings.txt,mismatch.txt,guarded.txt}.
# 5. Fails on any -Wabsolute-value warning in any TU (abs-family overload/type mismatch; build64/format-gate/absval.txt).
# 6. Fails on any 32-bit (or narrower) value compared with the 64-bit all-ones constant (npos / size_t(-1)) in any TU
#    (-Wtautological-constant-out-of-range-compare; build64/format-gate/npos32.txt). Native x64 STLport (MSVC config,
#    _STLP_STATIC_CONST_INIT_BUG) has enum { npos = -1 }, equal to a 32-bit unsigned -1; ours has size_t npos 2^64-1,
#    so `unsigned idx = s.find(..); idx != npos` is always true on wasm64 (21 Dec 2026 online-connect abort in
#    TextManager::filterText). Fix with SWG_NPOS32 (patches/ TextManager.cpp, RemoteDebug.cpp).
# 4. Fails on any %l integer conversion given a type that is 8 bytes on native x64 too (size_t, ptrdiff_t, *_PTR,
#    time_t, sizeof, pointer difference, size()): native prints its low 32 bits, wasm64 the full value. clang -Wformat
#    cannot see these (types match on wasm64); tools/wasm64-audit/printf-long64.sh finds them with libclang.
#    Output: build64/format-gate/long64/hits.txt. Fix with SWG_W64_FMTL (same truncation as native).
# 7. Fails on any non-POD object passed through C varargs (-Werror=non-pod-varargs; build64/format-gate/nonpod.txt):
#    clang turns the call into a wasm trap where native x64 prints garbage (21 Dec 2026, b695767e6 sites).
set -uo pipefail
M=${SWG_PORT_ROOT}; A=$M/tools/wasm64-audit
T=$(readlink -f "${1:-$M/src}"); G=$M/build64/format-gate
mkdir -p $M/build64; exec 7>$M/build64/.format-gate.lock; flock 7   # one gate at a time: it owns $G
rm -rf $G; mkdir -p $G
python3 $A/mktree.py "$T" $G/tree >/dev/null || exit 2
( cd $G && SWG_SRC_TREE=$G/tree bash $A/scan.sh 64 $G/scan "-Wformat -Wabsolute-value -Wtautological-constant-out-of-range-compare -Werror=non-pod-varargs" > $G/scan.out 2>&1 ) || exit 2
# 7. Non-POD object (std::string, NetworkId, UILowerString...) passed through C varargs: clang compiles the call to a wasm
#    trap (`unreachable`); native x64 MSVC only prints garbage. -Werror makes each such TU fail the syntax pass; list them.
cat $G/scan/files/*.log 2>/dev/null | grep -F -- '[-Wnon-pod-varargs]' | grep ' error: ' | sort -u > $G/nonpod.txt
[ -s $G/nonpod.txt ] && { echo "nonpod gate: $(wc -l < $G/nonpod.txt) non-POD varargs calls (wasm traps)"; head -20 $G/nonpod.txt; exit 1; }
echo "nonpod gate: 0 non-POD varargs calls in all TUs"
grep -q "failed=0 " $G/scan.out || { echo "format gate: syntax pass had failures ($(tail -1 $G/scan.out))"; exit 2; }
grep -F -- '[-Wabsolute-value]' $G/scan/warnings.txt | grep -vF -f <(grep -v '^#' $M/format64-abs-allow.txt | cut -d'|' -f1) > $G/absval.txt
grep -F -- '[-Wtautological-constant-out-of-range-compare]' $G/scan/warnings.txt | grep -F 'constant 18446744073709551615 with expression of type' > $G/npos32.txt
grep -vF -e '[-Wabsolute-value]' -e '[-Wtautological-constant-out-of-range-compare]' $G/scan/warnings.txt > $G/warnings.txt
python3 $A/classify.py $G/warnings.txt $G/tree | sort -u > $G/mismatch.txt
python3 - $G $M <<'PY'
import os, re, sys
G, M = sys.argv[1], sys.argv[2]
pre = G + '/tree/'
guard = set(l.strip() for l in open(M + '/format64-guarded.txt') if l.strip())
allow = set(l.rstrip('\n') for l in open(M + '/format64-allow.txt') if l.strip() and not l.startswith('#'))
out = []
for w in open(G + '/warnings.txt'):
    m = re.match(r'^(.*?):\d+:\d+: warning: (.*)$', w.rstrip('\n'))
    if not m: continue
    f = os.path.normpath(m.group(1).replace(pre, ''))
    if f in guard and (f + '|' + m.group(2)) not in allow: out.append(w)
open(G + '/guarded.txt', 'w').writelines(out)
PY
JOBS=${JOBS:-8} bash $A/printf-long64.sh "$T" $G/long64 > $G/long64.out 2>&1 || exit 2
h=$(wc -l < $G/long64/hits.txt)
[ -s $G/long64/hits.txt.errors ] && { echo "format gate: libclang could not parse $(wc -l < $G/long64/hits.txt.errors) TUs"; head -3 $G/long64/hits.txt.errors; exit 2; }
echo "format gate: %l of an 8-byte native type: $h ($(tail -1 $G/long64.out))"
[ "$h" = 0 ] || { head -20 $G/long64/hits.txt; exit 1; }
n=$(wc -l < $G/mismatch.txt); g=$(wc -l < $G/guarded.txt)
echo "format gate: $n size/value mismatches, $g unallowed warnings in $(wc -l < $M/format64-guarded.txt) guarded files ($(wc -l < $G/warnings.txt) -Wformat warnings in all)"
[ "$n" = 0 ] && [ "$g" = 0 ] || { head -20 $G/mismatch.txt $G/guarded.txt; exit 1; }
# 5. -Wabsolute-value in every TU (Codex 11:42): integer abs/labs on a float, fabs on an integer, and the other
#    abs-family mismatches. MSVC's <math.h> overloads make abs(float) a float function; FirstPlatform.h restores them.
a=$(wc -l < $G/absval.txt)
echo "abs gate: $a -Wabsolute-value warnings in all TUs"
[ "$a" = 0 ] || { head -20 $G/absval.txt; exit 1; }
# 6. 32-bit index vs 64-bit npos (see the header): native compares equal, wasm64 never does. clang's warning misses the
#    member spellings (s.npos, p->npos: CuiVoiceChat*), so a libclang pass (tools/wasm64-audit/npos32.py) adds every
#    npos comparison whose other operand is an unsigned type of <= 4 bytes, any spelling (build64/format-gate/npos32-ast/).
JOBS=${JOBS:-8} bash $A/npos32.sh "$T" $G/npos32-ast > $G/npos32-ast.out 2>&1 || exit 2
[ -s $G/npos32-ast/hits.txt.errors ] && { echo "npos gate: libclang could not parse $(wc -l < $G/npos32-ast/hits.txt.errors) TUs"; head -3 $G/npos32-ast/hits.txt.errors; exit 2; }
q=$(wc -l < $G/npos32.txt); qa=$(wc -l < $G/npos32-ast/hits.txt)
echo "npos gate: $q clang + $qa libclang 32-bit comparisons with the 64-bit npos in all TUs ($(tail -1 $G/npos32-ast.out))"
[ "$q" = 0 ] && [ "$qa" = 0 ] || { head -20 $G/npos32.txt $G/npos32-ast/hits.txt; exit 1; }
