#!/usr/bin/env bash
# run-wasm64.sh (wasm64 worker): build and run the app/tests unit tests under node as wasm64 (Memory64), against
# the published build/current64 set (or LIBDIR). Same flags as the client (flags.sh with SWG_WASM64=1), the
# Win32 JS library linked, PROXY_TO_PTHREAD like the client. Output: logs/wasm64-tests/. Exit 0 = all pass.
# SWG_WASM64=0 runs the same tests as wasm32 against build/current for comparison.
set -u
export SWG_WASM64=${SWG_WASM64:-1}
# The tests compile against the frozen tree of the set they link (live src may need symbols the set lacks):
# SWG_SRC_TREE defaults to the set's BUILDINFO tree=.
if [ -z "${SWG_SRC_TREE:-}" ]; then
  _set=$(readlink -f "${LIBDIR:-${SWG_PORT_ROOT}/build/current64}")
  _t=$(sed -n 's/^tree=//p' "$_set/BUILDINFO" 2>/dev/null)
  [ -n "$_t" ] && [ -d "${SWG_PORT_ROOT}/.src-trees/$_t" ] && export SWG_SRC_TREE=${SWG_PORT_ROOT}/.src-trees/$_t
fi
source ${EMSDK}/emsdk_env.sh >/dev/null 2>&1
source ${SWG_PORT_ROOT}/flags.sh
[ "$SWG_WASM64" = 1 ] && V=64 || V=32
L=${LIBDIR:-$M/build/current$([ $V = 64 ] && echo 64)}; OUT=${OUT:-$M/logs/wasm${V}-tests}; mkdir -p $OUT
T=$M/app/tests
LIBS="$L/sharedFoundation.a $L/sharedMemoryManager.a $L/sharedDebug.a $L/sharedSynchronization.a $L/sharedThread.a $L/sharedLog.a $L/sharedFile.a $L/fileInterface.a $L/sharedCompression.a $L/zlib.a $L/archive.a $L/sharedRegex.a $L/sharedFoundation.a"
# Test-only include dirs: dinput.h, sharedRegex public headers (r3 tests).
TINC="-I$R/external/3rd/library/directx9/include -I$R/engine/shared/library/sharedRegex/include/public"
LINK="-O2 -sENVIRONMENT=node,worker -sEXIT_RUNTIME=1 -sPROXY_TO_PTHREAD=1 -sALLOW_MEMORY_GROWTH=1 -sSTACK_SIZE=1048576 -sDEFAULT_PTHREAD_STACK_SIZE=1048576 --js-library $R/wasm/win32/js/library_swg_win32.js -Wl,--start-group $LIBS -Wl,--end-group $LDFLAGS $SWG_CRT_WRAP $SWG_USERFS_LINK"
rc=0; summary=""
run() { # name sources...
  local n=$1; shift
  local extra; extra=$(sed -n 's|^// R3-LINK: ||p' "$1" 2>/dev/null)
  if em++ $CXXFLAGS $INC $TINC "$@" -o $OUT/$n.js $LINK $extra 2> $OUT/$n.build.log; then
    if timeout 300 node $OUT/$n.js > $OUT/$n.out 2>&1; then summary="$summary $n=PASS"; else summary="$summary $n=FAIL"; rc=1; fi
  else summary="$summary $n=BUILD-FAIL"; rc=1; grep -m5 "error" $OUT/$n.build.log; fi
}
emcc $CFLAGS -I$R/wasm/win32/include -O2 -c $T/crtnames_c_test.c -o $OUT/crtnames_c_test.o 2> $OUT/crtnames_c.build.log
run crtnames_test $T/crtnames_test.cpp $OUT/crtnames_c_test.o
for t in queue_test guard_test tick_test win32add_test crt_test snprintf_test thread_test wide_test crtlong_test crtformat_test sysparity_test mxcsr_ftz_test win32input_test mathoverload_test abi64_test textmanager_npos_test remotedebug_npos_test pipe_close_race_test win32kernel_handle_race_test debughelp_test crtpath_test voicechat_npos_test sys_lane_test acp_test camera_transition_test ${EXTRA_TESTS:-}; do run $t $T/$t.cpp; done
# imm32_test (P3 sweep, 21 Dec 2026): links the tree's clientUserInterface WasmImm32.cpp itself (all 19 exports via
# LoadLibraryA/GetProcAddress as IMEManager.cpp) with win32input_dom.js; proof row for the WasmImm32 wasm-only entry.
run imm32_test $T/imm32_test.cpp $R/engine/client/library/clientUserInterface/src/linux/WasmImm32.cpp
# joystick_test runs in its dedicated joystick runner (needs swg_input.h + joystick_pre.js).
# Tests with their own build script (<name>.sh: LIBDIR and SWG_SRC_TREE as here; exit 0 = pass).
for t in audio_movie_sync_test audio_exit_order_test audio_nextgen_fallback_test audio_speaker_device_test audio_movie_stream_test audio_resampler_phase_test audio_mp3_loop_seek_test audio_suspended_clock_test audio_device_fallback_test audio_eos_alter_order_test audio_movie_loop_test audio_movie_bus_test audio_block_edge_test; do
  if LIBDIR=$L OUT=$OUT bash $T/$t.sh > $OUT/$t.script.log 2>&1; then summary="$summary $t=PASS"; else summary="$summary $t=FAIL"; rc=1; fi
done
# SYS sweep (21 Dec 2026): row-proof tests with their own runner script. Each runs in its own work dir $OUT/sys/<name>
# (net_winsock64_test empties its build dir) with OUT/LIBDIR/SWG_SRC_TREE as here, and <name>.out is copied to
# $OUT/<name>.out.
# HEAVY_RUN_CHILD=1: this runner already holds the heavy-run slot. STAGED= : crt_snprintf_msvc_test uses
# the WasmCrtSnprintf of the tree.
if [ "$V" = 64 ]; then
  for t in lglcd_test:$M/logs/p11/lglcd.sh stlport_mt_test:$T/stlport_mt_test.sh crt_snprintf_msvc_test:$T/crt_snprintf_msvc_test.sh \
           net_winsock64_test:$T/net_winsock64_test.sh osfile_errors_test:$T/run-osfile-errors64.sh \
           collision_twist_test:$T/run-collision-twist64.sh userfs_test:$T/run-userfs64.sh userfs_clean_test:$T/userfs_clean_test.sh userfs_flush_retry_test:$T/userfs_flush_retry_test.sh winsock_select_reuse_test:$T/winsock_select_reuse_test.sh texture_race_test:$T/texture_race_test.sh clock_matrix_test:$T/clock_matrix_test.sh \
           osfile_cache_test:$T/run-osfile-cache64.sh osfile_retry_test:$T/run-osfile-retry64.sh osfile_opfs_test:$T/run-osfile-opfs64.sh osfile_userfs_scan_test:$T/run-osfile-userfs-scan64.sh userfs_persist_test:$T/run-userfs-persist64.sh userfs_persist_grant_test:$T/userfs_persist_grant_test.sh userfs_reload_test:$T/run-userfs-reload64.sh \
           cui_input_test:$T/cui_input_test.sh \
           input_lane_test:$T/input_lane_test.sh varargs_nonpod_test:$T/varargs_nonpod_test.sh ui_scripts_test:$T/ui_scripts_test.sh nebula_order_test:$T/nebula_order_test.sh hpevent_test:$T/hpevent_test.sh inflate_fast_test:$T/inflate_fast_test.sh quest_timer_test:$T/quest_timer_test.sh terrain_options_test:$T/terrain_options_test.sh quest_capture_test:$T/quest_capture_test.sh crt_float_msvc_test:$T/crt_float_msvc_test.sh focus_ime_test:$T/focus_ime_test.sh pad_arrival_test:$T/pad_arrival_test.sh settings_poll_test:$T/settings_poll_test.sh skinning_hard_test:$T/skinning_hard_test.sh perf_state_hook_test:$T/perf_state_hook_test.sh asteroid_order_test:$T/asteroid_order_test.sh crt_textmode_test:$T/crt_textmode_test.sh find_order_test:$T/find_order_test.sh screenshot_capture_test:$T/screenshot_capture_test.sh sys2_lane_test:$T/sys2_lane_test.sh rt_sys2_test:$T/rt_sys2_test.sh \
           edition_settings_test:$T/edition_settings_test.sh terrain_chunk_lookup_test:$T/terrain_chunk_lookup_test.sh; do
    n=${t%%:*}; s=${t#*:}; d=$OUT/sys/$n; rm -rf $d; mkdir -p $d
    if LIBDIR=$L OUT=$d HEAVY_RUN_CHILD=1 STAGED= timeout 1200 bash $s > $OUT/$n.script.log 2>&1 && [ -s $d/$n.out ]; then
      summary="$summary $n=PASS"; else summary="$summary $n=FAIL"; rc=1; fi
    [ -f $d/$n.out ] && cp -p $d/$n.out $OUT/$n.out
  done
fi
echo "wasm$V tests ($L, tree ${SWG_SRC_TREE:-live src}):$summary"
exit $rc
