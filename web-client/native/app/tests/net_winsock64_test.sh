#!/usr/bin/env bash
# net_winsock64_test.sh: wasm64 proof for the Winsock emulation in platform/wasm/winsock.
# Compiles WasmWinsock.cpp from the frozen tree SWG_SRC_TREE (flywheel/prove.sh) or, without it, from platform/
# (the file the next freeze takes), links it with the set's udplibrary/engine archives (LIBDIR, default
# build/current64) and runs the tree's (or platform's) wasm/winsock/test suites under node:
#   winsock_test  API semantics + unchanged UdpManager client/server through a fake relay
#   relay_test    one datagram through the real gateway relay (lib/udp-relay.js, read-only)
#   tcp_test      TCP/IOCP entry points and the unchanged win32 TcpClient through Connection (remote debug path)
# Output (summary line last): $OUT/net_winsock64_test.out when OUT is set (prove.sh harvests and stamps it into
# logs/wasm64-tests/net_winsock64_test.out); otherwise an unstamped ad-hoc log logs/wasm64-tests/net_winsock64_test/run.log,
# which ratchet.py does not accept as proof (stamps required).
# Exit 0 = all pass. Runs under heavy-run when available.
set -u
if [ -z "${HEAVY_RUN_CHILD:-}" ] && command -v heavy-run >/dev/null 2>&1; then
  HEAVY_RUN_CHILD=1 exec heavy-run --name net_winsock64_test -- bash "$0" "$@"
fi
export SWG_WASM64=1
source ${EMSDK}/emsdk_env.sh >/dev/null 2>&1
source ${SWG_PORT_ROOT}/flags.sh
P=${SWG_SRC_TREE:+$SWG_SRC_TREE/wasm/winsock}; P=${P:-$M/platform/wasm/winsock}
L=${LIBDIR:-$M/build/current64}
if [ -n "${OUT:-}" ]; then D=$OUT/build; LOG=${LOG:-$OUT/net_winsock64_test.out}
else D=$M/logs/wasm64-tests/net_winsock64_test; LOG=${LOG:-$D.run.log}; fi
rm -rf "$D"; mkdir -p "$D/lib" "$D/out"
# The rows this test closes need the network-lane port (stream sockets, WSAConnect/WSAEventSelect/IOCP semantics);
# a tree from before it would pass its own older tests without proving them.
if ! grep -q 'lpGQOS -> WSAEINVAL' "$P/test/tcp_test.cpp" || ! grep -q 'settleConnect' "$P/WasmWinsock.cpp"; then
  echo "net_winsock64_test: FAILED: $P predates the network port; nothing proved" > "$LOG"; tail -1 "$LOG"; exit 1
fi
(
  echo "net_winsock64_test: $(date -Is) tree=${SWG_SRC_TREE:-live platform/} set=$(readlink -f "$L") WasmWinsock.cpp sha256=$(sha256sum $P/WasmWinsock.cpp | cut -c1-16) library_swg_winsock.js sha256=$(sha256sum $P/library_swg_winsock.js | cut -c1-16)"
  em++ -std=gnu++14 $WASMFLAGS -fms-extensions -Wall -Wextra -Wno-unused-parameter $STLP -O2 \
    -I$R/wasm/include -I$R/wasm/win32/include -I$R/engine/shared/library/sharedFoundation/include/public \
    -c $P/WasmWinsock.cpp -o $D/WasmWinsock.o 2>$D/compile.log || { cat $D/compile.log; echo "net_winsock64_test: BUILD FAILED"; exit 1; }
  grep -E "WasmWinsock.cpp:[0-9]+:[0-9]+: (error|warning)" $D/compile.log | grep -v -E "macro-redefined|deprecated" | head
  emar rcs $D/lib/wasmWinsock.a $D/WasmWinsock.o
  cp $L/udplibrary.a $D/lib/udplibrary.a
  # Same suites as platform/wasm/winsock/test/build_test.sh, with the freshly built archive and the platform/
  # JS library. Headers come from $R/wasm/include, whose entries link to platform/wasm/include (adding
  # platform/wasm/include as well would make the emscripten.h shadows' #include_next find themselves).
  sed -e "s#^T=.*#T=$P/test#" -e "s#W=\$M/build/lib#W=$D/lib#" -e "s#\$R/wasm/winsock/library_swg_winsock.js#$P/library_swg_winsock.js#g" \
      $P/test/build_test.sh > $D/build_test.sh
  OUT=$D/out LIBDIR=$L bash $D/build_test.sh; rc=$?
  exit $rc
) > "$LOG" 2>&1
rc=$?
checks=$(grep -h -o -E '^[a-z_]+_test: [0-9]+ checks, [0-9]+ failures' "$LOG" | awk '{c+=$2; f+=$4} END {print c+0, f+0}')
set -- $checks
suites=$(grep -c -E '^[a-z_]+_test: ([0-9]+ checks, 0 failures|ok)$' "$LOG")
if [ $rc -eq 0 ] && [ "$2" = 0 ] && [ "$suites" -ge 3 ]; then
  echo "net_winsock64_test: $1 checks, 0 failures ($suites suites)" >> "$LOG"
else
  echo "net_winsock64_test: FAILED rc=$rc checks=$1 failing=$2 suites=$suites" >> "$LOG"; rc=1
fi
tail -1 "$LOG"
exit $rc
