#!/usr/bin/env bash
# quest_capture_test.sh: R2-BH-04. Takes ms_requiredFlags, the label list and the
# planet lines of captureLocation verbatim from SwgCuiQuestBuilder.cpp ($1, default the frozen tree's) and runs them
# with bounds checking on. Mustafar from no flags must give the label "Mustafar" and nothing else. Exit 0 = pass.
set -u
# integrator 22 Dec (coordinator): run-wasm64.sh counts PASS only with a non-empty $OUT/quest_capture_test.out; when OUT is set, rerun
# this script with its whole output in that file, print it too, and keep the exit code.
if [ -n "${OUT:-}" ] && [ -z "${_SWG_OUTFILE:-}" ]; then mkdir -p "$OUT"; _SWG_OUTFILE=1 bash "$0" "$@" > "$OUT/quest_capture_test.out" 2>&1; rc=$?; cat "$OUT/quest_capture_test.out"; exit $rc; fi
M=${SWG_PORT_ROOT}
F=${1:-${SWG_SRC_TREE:-$M/src}/game/client/library/swgClientUserInterface/src/shared/page/SwgCuiQuestBuilder.cpp}
O=$(mktemp -d); trap 'rm -rf $O' EXIT
python3 -I - "$F" > $O/t.cpp <<'PY'
import sys,re
s=open(sys.argv[1],encoding='latin1').read().replace('\r','')
a=s.index('int ms_requiredFlags[]'); b=s.index('};',s.index('ms_requiredFlagColors[]'))+2
i=s.index('if(currentScene.compare("kashyyyk")'); e=s.index('}',i)
print('#include <string>\n#include <cstdio>\n#include <cstring>\n'+s[a:b]+'\nstatic void capture(std::string const & currentScene, int & taskFlags)\n{\n'+s[i:e]+'\n}\n')
print(r'''int main(){ std::string r; int flags = 0, n = 0; capture("mustafar", flags);
 for (int i = 0; i < ms_totalRequiredFlags; ++i) if (flags & ms_requiredFlags[i]) { r += ms_requiredFlagColors[i]; ++n; }
 bool const ok = n == 1 && strstr(r.c_str(), "Mustafar"); int other = 0; capture("tatooine", other);
 printf("mustafar: flags 0x%x, labels [%s]\ntatooine: flags 0x%x\nquest_capture_test: 2 checks, %d failures\n", flags, r.c_str(), other, !ok + (other != 0)); return ok && !other ? 0 : 1; }''')
PY
clang++ -w -O1 -fsanitize=bounds -fno-sanitize-recover=bounds $O/t.cpp -o $O/t || { echo "quest_capture_test=BUILD-FAIL"; exit 1; }
$O/t 2>&1 | sed "s#$O/##"; exit ${PIPESTATUS[0]}
