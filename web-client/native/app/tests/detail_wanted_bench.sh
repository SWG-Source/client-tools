#!/usr/bin/env bash
# Run from the repository root with an activated Emscripten SDK, Node and Python 3.
# Optional CXX, EMXX and NODE select particular tools. Keep the CSV with the build revision.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
header="$here/../../source/engine/client/library/clientObject/src/shared/appearance/DetailWanted.h"
scratch=$(mktemp -d)
trap 'rm -r "$scratch"' EXIT
common=(-std=gnu++14 -O2 -DNDEBUG -fno-exceptions -fno-rtti -m64 -I"$(dirname "$header")" "$here/detail_wanted_bench.cpp")
"${CXX:-clang++}" "${common[@]}" -o "$scratch/host"
"${EMXX:-em++}" "${common[@]}" -o "$scratch/memory.cjs"
trial() {
	if [ "$1" = host ]; then
		"$scratch/host" "$2"
	else
		"${NODE:-node}" "$scratch/memory.cjs" "$2"
	fi
}
echo 'target,run,requests,repeats,trial,first,linear_us,current_us,checksum' > "$scratch/samples.csv"
for run in 0 1 2 3; do
	if (( run % 2 )); then
		trial memory "$run"
		trial host "$run"
	else
		trial host "$run"
		trial memory "$run"
	fi
done >> "$scratch/samples.csv"

python3 - "$scratch/samples.csv" <<'PY'
import csv, statistics, sys
with open(sys.argv[1], newline='') as stream:
    rows = list(csv.DictReader(stream))
sizes = [4, 16, 64, 65, 128, 512, 1024, 4096]
pairs = {(run, trial) for run in range(4) for trial in range(7)}
if len(rows) != 2 * len(sizes) * len(pairs):
    raise SystemExit('Missing measurements')
print('requests,x86_linear_us,x86_current_us,memory64_linear_us,memory64_current_us', file=sys.stderr)
for count in sizes:
    matches = [r for r in rows if int(r['requests']) == count]
    if len({(r['repeats'], r['checksum']) for r in matches}) != 1:
        raise SystemExit('Mismatched replay at %d requests' % count)
    values = []
    for target in ['x86_64', 'memory64']:
        group = [r for r in matches if r['target'] == target]
        if {(int(r['run']), int(r['trial'])) for r in group} != pairs:
            raise SystemExit('Missing pairs')
        for column in ['linear_us', 'current_us']:
            values.append(statistics.median(float(r[column]) for r in group))
    print(str(count) + ',' + ','.join('%.6f' % v for v in values), file=sys.stderr)
PY
cat "$scratch/samples.csv"
