#!/usr/bin/env bash
# terrain_chunk_lookup_test.sh: the ground's chunk requests are found by key, in the same order as with the old search. Stand-alone (g++), no game.
# TERRAIN_LOD_CPP tests another ClientProceduralTerrainAppearance_LevelOfDetail.cpp. Exit 0 = pass.
set -u
M=${SWG_PORT_ROOT:-$(cd "$(dirname "$0")/../.." && pwd)}; H=$(cd "$(dirname "$0")" && pwd); T=${SWG_SRC_TREE:-$M/src}; [ -d "$T/engine" ] || T=$M/source
CPP=${TERRAIN_LOD_CPP:-$T/engine/client/library/clientTerrain/src/shared/appearance/ClientProceduralTerrainAppearance_LevelOfDetail.cpp}
OUT=${OUT:-$M/logs/wasm64-tests}; mkdir -p "$OUT"; O=$(mktemp -d); trap 'rm -r "$O"' EXIT
sed 's/\r$//' "$CPP" | sed -n '/^class ChunkRequestTable$/,/^};/p;
  /^bool ClientProceduralTerrainAppearance::claimChunkRequest /,/^}/p;
  /^void ClientProceduralTerrainAppearance::finishChunkRequest /,/^}/p;
  /^[[:space:]]*float getInsertSeconds ()/,/^	}/p;
  /^[[:space:]]*bool haveSameParent (/,/^	}/p;
  /^void ClientProceduralTerrainAppearance::threadRoutine()/,/^}/p;/^void ClientProceduralTerrainAppearance::retrieveCompletedChunkCreationRequests ()/,/^}/p;/^void ClientProceduralTerrainAppearance::insertChunkCreationRequests (.*)$/,/^}/p' > $O/load.inc
{ if ! g++ -std=gnu++14 -pthread -w -O2 -I$O $H/terrain_chunk_lookup_test.cpp -o $O/t 2> $O/err; then grep -m3 error $O/err; false
  else timeout 30 "$O/t" same && timeout 30 "$O/t" load 40 16 100; fi && echo "terrain_chunk_lookup_test: OK" || echo "terrain_chunk_lookup_test: FAILED"; } > "$OUT/terrain_chunk_lookup_test.out" 2>&1
cat "$OUT/terrain_chunk_lookup_test.out"; tail -1 "$OUT/terrain_chunk_lookup_test.out" | grep -q ': OK$'
