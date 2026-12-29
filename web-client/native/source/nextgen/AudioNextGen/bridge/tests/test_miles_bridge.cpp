// ======================================================================
//
// test_miles_bridge.cpp
//
// Standalone verification & unit-test harness for AudioNextGenMilesBridge.
// Strict VS2013 Update 5 (v120) / C++11 compatible. Zero external SDKs.
//
// Optional argv[1]: path to mock OpenAL shared library (e.g. libmock_openal.so)
// to exercise live bridge -> AudioNextGenBackend -> mock OpenAL paths.
//
// ======================================================================

#include "../AudioNextGenMilesBridge.h"

#include <cmath>
#include <cstdio>
#include <cstring>
#include <limits>
#include <stdint.h>

#if defined(_WIN32)
#  ifndef WIN32_LEAN_AND_MEAN
#    define WIN32_LEAN_AND_MEAN
#  endif
#  ifndef NOMINMAX
#    define NOMINMAX
#  endif
#  include <windows.h>
#else
#  include <dlfcn.h>
#endif

using namespace swg::nextgen::audio;
using namespace swg::nextgen::audio::bridge;

namespace
{

int g_pass = 0;
int g_fail = 0;

void check(bool cond, const char * name, const char * detail)
{
	if (cond)
	{
		++g_pass;
	}
	else
	{
		++g_fail;
		std::printf("  [FAIL] %s: %s\n", name, detail ? detail : "");
	}
}

bool nearf(float a, float b, float eps)
{
	return std::fabs(a - b) <= eps;
}

template <typename FnPtr>
bool assignSym(FnPtr & dst, void * sym)
{
	if (!sym)
		return false;
	std::memcpy(&dst, &sym, sizeof(dst));
	return true;
}

struct MockApi
{
	void * handle;
	void (*reset)();
	int  (*getPlayCount)();
	int  (*getStopCount)();
	int  (*getListenerOri)(float *);
	int  (*getListenerPos)(float *);
	int  (*getLastPlayingSourceId)();
	int  (*getSourceGainAndVel)(unsigned int, float *, float *);
	int  (*getSourceFilterVals)(unsigned int, float *, float *);
	int  (*getSourceFilterByBuffer)(int, float *, float *);
	void (*alSourceStop)(unsigned int);
	int  (*getSlotGains)(float *, int);
	int  (*getLastEffectFloat)(int, float *);

	MockApi()
		: handle(NULL)
		, reset(NULL)
		, getPlayCount(NULL)
		, getStopCount(NULL)
		, getListenerOri(NULL)
		, getListenerPos(NULL)
		, getLastPlayingSourceId(NULL)
		, getSourceGainAndVel(NULL)
		, getSourceFilterVals(NULL)
		, getSourceFilterByBuffer(NULL)
		, alSourceStop(NULL)
		, getSlotGains(NULL)
		, getLastEffectFloat(NULL)
	{}

	bool load(const char * path)
	{
		if (!path || !path[0])
			return false;
#if defined(_WIN32)
		HMODULE h = ::LoadLibraryA(path);
		if (!h)
			return false;
		handle = reinterpret_cast<void *>(h);
		const bool ok =
			assignSym(reset,                   reinterpret_cast<void *>(::GetProcAddress(h, "mock_al_reset"))) &&
			assignSym(getPlayCount,            reinterpret_cast<void *>(::GetProcAddress(h, "mock_al_get_play_count"))) &&
			assignSym(getStopCount,            reinterpret_cast<void *>(::GetProcAddress(h, "mock_al_get_stop_count"))) &&
			assignSym(getListenerOri,          reinterpret_cast<void *>(::GetProcAddress(h, "mock_al_get_listener_ori"))) &&
			assignSym(getListenerPos,          reinterpret_cast<void *>(::GetProcAddress(h, "mock_al_get_listener_pos"))) &&
			assignSym(getLastPlayingSourceId,  reinterpret_cast<void *>(::GetProcAddress(h, "mock_al_get_last_playing_source_id"))) &&
			assignSym(getSourceGainAndVel,     reinterpret_cast<void *>(::GetProcAddress(h, "mock_al_get_source_gain_and_vel"))) &&
			assignSym(getSourceFilterVals,     reinterpret_cast<void *>(::GetProcAddress(h, "mock_al_get_source_filter_vals"))) &&
			assignSym(getSourceFilterByBuffer, reinterpret_cast<void *>(::GetProcAddress(h, "mock_al_get_source_filter_by_buffer"))) &&
			assignSym(alSourceStop,            reinterpret_cast<void *>(::GetProcAddress(h, "alSourceStop"))) &&
			assignSym(getSlotGains,            reinterpret_cast<void *>(::GetProcAddress(h, "mock_al_get_slot_gains"))) &&
			assignSym(getLastEffectFloat,      reinterpret_cast<void *>(::GetProcAddress(h, "mock_al_get_last_effect_float")));
		return ok;
#else
		handle = ::dlopen(path, RTLD_NOW | RTLD_LOCAL);
		if (!handle)
			return false;
		const bool ok =
			assignSym(reset,                   ::dlsym(handle, "mock_al_reset")) &&
			assignSym(getPlayCount,            ::dlsym(handle, "mock_al_get_play_count")) &&
			assignSym(getStopCount,            ::dlsym(handle, "mock_al_get_stop_count")) &&
			assignSym(getListenerOri,          ::dlsym(handle, "mock_al_get_listener_ori")) &&
			assignSym(getListenerPos,          ::dlsym(handle, "mock_al_get_listener_pos")) &&
			assignSym(getLastPlayingSourceId,  ::dlsym(handle, "mock_al_get_last_playing_source_id")) &&
			assignSym(getSourceGainAndVel,     ::dlsym(handle, "mock_al_get_source_gain_and_vel")) &&
			assignSym(getSourceFilterVals,     ::dlsym(handle, "mock_al_get_source_filter_vals")) &&
			assignSym(getSourceFilterByBuffer, ::dlsym(handle, "mock_al_get_source_filter_by_buffer")) &&
			assignSym(alSourceStop,            ::dlsym(handle, "alSourceStop")) &&
			assignSym(getSlotGains,            ::dlsym(handle, "mock_al_get_slot_gains")) &&
			assignSym(getLastEffectFloat,      ::dlsym(handle, "mock_al_get_last_effect_float"));
		return ok;
#endif
	}

	void close()
	{
		if (handle)
		{
#if defined(_WIN32)
			::FreeLibrary(reinterpret_cast<HMODULE>(handle));
#else
			::dlclose(handle);
#endif
			handle = NULL;
		}
	}
};

// ----------------------------------------------------------------------
// 1. Kill-switch default OFF & pure mapping tests
// ----------------------------------------------------------------------

void testKillSwitchDefaultOff()
{
	std::printf("[1] Kill-switch default OFF\n");

	MilesBridgeConfig cfg;
	check(!cfg.enabled, "default_cfg_disabled", "MilesBridgeConfig::enabled must default to false");
	check(cfg.outdoorFallbackRoomType == RT_plain, "default_outdoor_fallback", "expected RT_plain");

	AudioNextGenMilesBridge bridge;
	check(!bridge.isEnabled(), "ctor_disabled", "bridge must start disabled");
	check(!bridge.isInitialized(), "ctor_uninit", "bridge must start uninitialized");
	check(!bridge.isActive(), "ctor_inactive", "bridge must start inactive");

	// Calling initialize with default disabled config must NOT initialize backend
	check(!bridge.initialize(cfg), "init_disabled_returns_false", "disabled initialize should return false");
	check(!bridge.isInitialized(), "init_disabled_no_backend", "backend must stay uninitialized");
	check(!bridge.isActive(), "init_disabled_inactive", "bridge must remain inactive");

	// All runtime calls are safe no-ops when disabled
	const int16_t pcm[64] = { 0 };
	SampleBufferDesc sb;
	sb.data = pcm;
	sb.byteSize = static_cast<uint32_t>(sizeof(pcm));
	sb.sampleRateHz = 48000u;
	sb.format = SF_mono16;

	check(bridge.createBuffer(sb) == INVALID_MILES_BUFFER_HANDLE, "disabled_create_buf", "must return INVALID");
	check(!bridge.destroyBuffer(1u), "disabled_destroy_buf", "must return false");
	check(bridge.playSound2d(1u, SC_userInterface) == INVALID_MILES_VOICE_HANDLE, "disabled_play2d", "must return INVALID");
	check(bridge.playSound3d(1u, SC_item, Vec3(1.0f, 2.0f, 3.0f)) == INVALID_MILES_VOICE_HANDLE, "disabled_play3d", "must return INVALID");
	check(!bridge.setListener(Vec3(1.0f, 2.0f, 3.0f), Vec3(0.0f, 0.0f, 1.0f), Vec3(0.0f, 1.0f, 0.0f), 0.016f),
		"disabled_listener", "must return false");
	check(!bridge.stopVoice(1u), "disabled_stop", "must return false");
	check(!bridge.pauseVoice(1u, true), "disabled_pause", "must return false");
	check(!bridge.isVoicePlaying(1u), "disabled_playing", "must return false");
	check(!bridge.setVoiceVolume(1u, 0.5f), "disabled_vol", "must return false");
	check(!bridge.setVoicePitch(1u, 1.2f), "disabled_pitch", "must return false");
	check(!bridge.setVoiceOcclusion(1u, 0.5f), "disabled_occ", "must return false");
	check(!bridge.setVoiceObstruction(1u, 0.5f), "disabled_obs", "must return false");
	check(!bridge.isRoomTypeSupported(), "disabled_room_supported", "must return false");

	const RoomType rtBefore = bridge.getActiveRoomType();
	const RoomType rtAfter = bridge.onCellRoomTypeChanged(static_cast<int>(RT_cave), false);
	check(rtAfter == rtBefore, "disabled_cell_change_noop", "roomType must not change while disabled");
	check(bridge.getTelemetry().roomTransitionsTotal == 0u, "disabled_cell_transition_count", "expected 0");
}

void testPureRoomTypeResolution()
{
	std::printf("[2] Pure RoomType resolution (interior.iff 1:1 + outdoor fallback)\n");

	for (int r = 0; r < static_cast<int>(RT_notSupported); ++r)
	{
		const RoomType resolved = AudioNextGenMilesBridge::resolveCellRoomType(r, false, RT_forest);
		check(resolved == static_cast<RoomType>(r), "room_1to1", "interior RoomType must map 1:1");
	}
	check(AudioNextGenMilesBridge::resolveCellRoomType(static_cast<int>(RT_carpetedHallway), false, RT_plain)
		== RT_carpetedHallway, "carpeted_hallway_distinct", "must NOT collapse to RT_hallway");
	check(AudioNextGenMilesBridge::resolveCellRoomType(-1, false, RT_plain) == RT_generic,
		"negative_room_fallback", "expected RT_generic");
	check(AudioNextGenMilesBridge::resolveCellRoomType(static_cast<int>(RT_notSupported), false, RT_plain) == RT_generic,
		"not_supported_fallback", "expected RT_generic");
	check(AudioNextGenMilesBridge::resolveCellRoomType(999, false, RT_plain) == RT_generic,
		"overflow_room_fallback", "expected RT_generic");
	check(AudioNextGenMilesBridge::resolveCellRoomType(static_cast<int>(RT_sewerPipe), true, RT_plain) == RT_plain,
		"world_cell_plain", "isWorldCell=true must select outdoor fallback");
	check(AudioNextGenMilesBridge::resolveCellRoomType(static_cast<int>(RT_cave), true, RT_forest) == RT_forest,
		"world_cell_forest", "custom outdoor fallback RT_forest");
	check(AudioNextGenMilesBridge::resolveCellRoomType(static_cast<int>(RT_cave), true, RT_notSupported) == RT_plain,
		"world_cell_sanitized_fallback", "invalid outdoor fallback must sanitize to RT_plain");
}

// ----------------------------------------------------------------------
// 2. Live bridge tests via mock OpenAL shared library
// ----------------------------------------------------------------------

void testListenerAndCoordinateConversion(MockApi & mock, const char * mockPath)
{
	std::printf("[3] Live listener transform (LH Y-up -> OpenAL RH Y-up)\n");
	mock.reset();

	MilesBridgeConfig cfg;
	cfg.enabled = true;
	cfg.backendConfig.openAlDllPath = mockPath;
	cfg.backendConfig.enableEfxReverb = true;
	cfg.backendConfig.enableDoppler = true;
	cfg.backendConfig.maxVoices = 16u;

	AudioNextGenMilesBridge bridge;
	check(bridge.initialize(cfg), "listener_init", "expected init success");

	// SWG forward = +Z (0,0,1), up = +Y (0,1,0) -> OpenAL forward = -Z (0,0,-1), up = +Y (0,1,0)
	check(bridge.setListener(Vec3(10.0f, 5.0f, 20.0f), Vec3(0.0f, 0.0f, 1.0f), Vec3(0.0f, 1.0f, 0.0f), 0.0f),
		"listener_set_zero_dt", "zero dt sync should succeed");

	float pos[3] = { 0.0f, 0.0f, 0.0f };
	float ori[6] = { 0.0f, 0.0f, 0.0f, 0.0f, 0.0f, 0.0f };
	mock.getListenerPos(pos);
	mock.getListenerOri(ori);

	check(nearf(pos[0], 10.0f, 1e-4f) && nearf(pos[1], 5.0f, 1e-4f) && nearf(pos[2], -20.0f, 1e-4f),
		"listener_pos_rh", "Z must be negated for OpenAL RH");
	check(nearf(ori[0], 0.0f, 1e-4f) && nearf(ori[1], 0.0f, 1e-4f) && nearf(ori[2], -1.0f, 1e-4f),
		"listener_fwd_rh", "forward +Z must become -Z");
	check(nearf(ori[3], 0.0f, 1e-4f) && nearf(ori[4], 1.0f, 1e-4f) && nearf(ori[5], 0.0f, 1e-4f),
		"listener_up_rh", "up +Y must remain +Y");

	// NaN position must be rejected without corrupting listener state
	const float qnan = std::numeric_limits<float>::quiet_NaN();
	check(!bridge.setListener(Vec3(qnan, 0.0f, 0.0f), Vec3(0.0f, 0.0f, 1.0f), Vec3(0.0f, 1.0f, 0.0f), 0.016f),
		"listener_reject_nan", "NaN pos must be rejected");
	mock.getListenerPos(pos);
	check(nearf(pos[0], 10.0f, 1e-4f), "listener_pos_preserved_after_nan", "pos must stay intact");

	// Degenerate orientation keeps previous valid forward/up
	check(bridge.setListener(Vec3(11.0f, 5.0f, 20.0f), Vec3(0.0f, 0.0f, 0.0f), Vec3(0.0f, 0.0f, 0.0f), 0.1f),
		"listener_degenerate_ori_ok", "valid position with degenerate ori should succeed safely");
	mock.getListenerOri(ori);
	check(nearf(ori[2], -1.0f, 1e-4f) && nearf(ori[4], 1.0f, 1e-4f),
		"listener_ori_preserved", "previous valid orientation must be preserved");

	bridge.shutdown();
}

void testVoicesOcclusionAndMixSync(MockApi & mock, const char * mockPath)
{
	std::printf("[4] 2D/3D voices, pause/stop, volume/pitch, occlusion/obstruction, categories\n");
	mock.reset();

	MilesBridgeConfig cfg;
	cfg.enabled = true;
	cfg.backendConfig.openAlDllPath = mockPath;
	cfg.backendConfig.enableEfxReverb = true;
	cfg.backendConfig.maxVoices = 8u;

	AudioNextGenMilesBridge bridge;

	// Pre-init category volume sync must be pushed during initialize()
	check(bridge.setCategoryVolume(SC_backGroundMusic, 0.4f), "pre_init_cat_vol", "cached set ok");
	check(bridge.setCategoryMuted(SC_ambient, true), "pre_init_cat_mute", "cached mute ok");
	check(bridge.setMasterVolume(0.8f), "pre_init_master_vol", "cached master ok");
	check(!bridge.setCategoryVolume(SC_count, 0.5f), "invalid_cat_rejected", "SC_count must fail");
	check(!bridge.setCategoryVolume(static_cast<SoundCategory>(-1), 0.5f), "neg_cat_rejected", "-1 must fail");

	const float qnan = std::numeric_limits<float>::quiet_NaN();
	const float pinf = std::numeric_limits<float>::infinity();
	check(!bridge.setCategoryVolume(SC_weapon, qnan), "nan_cat_vol_rejected", "NaN must fail");
	check(!bridge.setMasterVolume(pinf), "inf_master_vol_rejected", "Inf must fail");

	check(bridge.initialize(cfg), "voice_init", "expected init success");
	bridge.update(0.016f);

	check(nearf(bridge.getMasterVolume(), 0.8f, 1e-4f), "master_vol_synced", "expected 0.8");
	check(nearf(bridge.getCategoryVolume(SC_backGroundMusic), 0.4f, 1e-4f), "cat_vol_synced", "expected 0.4");
	check(bridge.isCategoryMuted(SC_ambient), "cat_mute_synced", "ambient should be muted");
	check(nearf(bridge.getEffectiveCategoryGain(SC_ambient), 0.0f, 1e-5f), "cat_muted_gain_zero", "expected 0.0");

	// Bulk sync all 16 categories
	float allVols[SC_count];
	for (int c = 0; c < static_cast<int>(SC_count); ++c)
		allVols[c] = 0.25f + static_cast<float>(c) * 0.05f;
	bridge.syncAllCategoryVolumes(allVols);
	bridge.update(0.016f);
	for (int c = 0; c < static_cast<int>(SC_count); ++c)
	{
		check(nearf(bridge.getCategoryVolume(static_cast<SoundCategory>(c)), allVols[c], 1e-4f),
			"bulk_cat_sync", "all 16 categories must match");
	}

	// Create buffer
	const int16_t pcm[128] = { 0 };
	SampleBufferDesc sb;
	sb.data = pcm;
	sb.byteSize = static_cast<uint32_t>(sizeof(pcm));
	sb.sampleRateHz = 48000u;
	sb.format = SF_mono16;

	const MilesBufferHandle buf = bridge.createBuffer(sb);
	check(buf != INVALID_MILES_BUFFER_HANDLE, "create_buf_ok", "valid buffer expected");
	check(bridge.isValidBuffer(buf), "buf_is_valid", "buffer must be valid");

	// Invalid buffer descriptors rejected
	SampleBufferDesc badSb = sb;
	badSb.data = NULL;
	check(bridge.createBuffer(badSb) == INVALID_MILES_BUFFER_HANDLE, "bad_buf_null_data", "null data must fail");
	badSb = sb;
	badSb.byteSize = 0u;
	check(bridge.createBuffer(badSb) == INVALID_MILES_BUFFER_HANDLE, "bad_buf_zero_size", "0 bytes must fail");

	// 2D voice
	const MilesVoiceHandle v2d = bridge.playSound2d(buf, SC_userInterface, 0.7f, 1.1f, true, 5);
	check(v2d != INVALID_MILES_VOICE_HANDLE, "play2d_ok", "valid 2D voice expected");
	check(bridge.isVoicePlaying(v2d), "v2d_playing", "2D voice should be playing");
	check(!bridge.setVoicePosition(v2d, Vec3(1.0f, 2.0f, 3.0f)), "v2d_reject_pos", "2D voice rejects position");
	check(!bridge.setVoiceVelocity(v2d, Vec3(1.0f, 0.0f, 0.0f)), "v2d_reject_vel", "2D voice rejects velocity");

	// Pause / resume
	check(bridge.pauseVoice(v2d, true), "v2d_pause", "pause should succeed");
	check(bridge.isVoicePaused(v2d), "v2d_is_paused", "should report paused");
	check(!bridge.isVoicePlaying(v2d), "v2d_not_playing_when_paused", "paused voice is not playing");
	bridge.update(0.05f); // Must NOT falsely reclaim paused voice
	check(bridge.isValidVoice(v2d), "v2d_not_reclaimed_while_paused", "paused voice must stay alive");
	check(bridge.pauseVoice(v2d, false), "v2d_resume", "resume should succeed");
	check(bridge.isVoicePlaying(v2d), "v2d_playing_after_resume", "resumed voice should play");

	// 3D voice with independent occlusion & obstruction
	const MilesVoiceHandle v3d = bridge.playSound3d(
		buf, SC_weapon, Vec3(5.0f, 1.0f, 8.0f), 0.9f, 1.0f, 2.0f, 50.0f, 1.0f, true, 3);
	check(v3d != INVALID_MILES_VOICE_HANDLE, "play3d_ok", "valid 3D voice expected");
	check(bridge.setVoicePosition(v3d, Vec3(6.0f, 1.0f, 9.0f)), "v3d_set_pos", "3D pos update ok");
	check(bridge.setVoiceVelocity(v3d, Vec3(2.0f, 0.0f, 0.0f)), "v3d_set_vel", "3D vel update ok");
	check(bridge.setVoiceVolume(v3d, 0.6f), "v3d_set_vol", "3D vol update ok");
	check(bridge.setVoicePitch(v3d, 1.25f), "v3d_set_pitch", "3D pitch update ok");
	check(!bridge.setVoiceVolume(v3d, qnan), "v3d_reject_nan_vol", "NaN vol must fail");
	check(!bridge.setVoicePitch(v3d, pinf), "v3d_reject_inf_pitch", "Inf pitch must fail");
	check(!bridge.setVoiceOcclusion(v3d, qnan), "v3d_reject_nan_occ", "NaN occ must fail");
	check(!bridge.setVoiceObstruction(v3d, pinf), "v3d_reject_inf_obs", "Inf obs must fail");

	// Set occlusion then obstruction separately; verify occlusion is NOT clobbered
	check(bridge.setVoiceOcclusion(v3d, 0.9f), "v3d_set_occ", "occ ok");
	check(bridge.setVoiceObstruction(v3d, 0.8f), "v3d_set_obs", "obs ok");
	for (int i = 0; i < 40; ++i)
		bridge.update(0.05f);

	float fg = 1.0f;
	float fghf = 1.0f;
	// v3d is active with high occlusion + obstruction; backend filter gain must drop well below 0.35
	const int gotFilter = mock.getSourceFilterVals(1u, &fg, &fghf);
	check(gotFilter == 1, "mock_filter_present", "expected EFX filter on 3D source");
	check(fg < 0.35f && fghf < 0.25f, "occ_and_obs_combined",
		"separate occlusion & obstruction must combine without clobbering");

	// Stop & verify velocity/gain queries ran cleanly
	check(bridge.stopVoice(v2d), "stop_v2d", "stop should succeed");
	check(bridge.stopVoice(v3d), "stop_v3d", "stop should succeed");
	bridge.shutdown();
}

void testRoomTransitionsAndHandleLifecycle(MockApi & mock, const char * mockPath)
{
	std::printf("[5] Cell-change reverb transitions & generation-tagged handle lifecycle\n");
	mock.reset();

	MilesBridgeConfig cfg;
	cfg.enabled = true;
	cfg.outdoorFallbackRoomType = RT_plain;
	cfg.maxHandleTableSize = 4u;
	cfg.backendConfig.openAlDllPath = mockPath;
	cfg.backendConfig.enableEfxReverb = true;
	cfg.backendConfig.maxVoices = 4u;

	AudioNextGenMilesBridge bridge;
	check(bridge.initialize(cfg), "life_init", "expected init success");
	check(bridge.isRoomTypeSupported(), "efx_room_supported", "mock EFX active");

	// Interior transitions
	check(bridge.onCellRoomTypeChanged(static_cast<int>(RT_stoneCorridor), false) == RT_stoneCorridor,
		"cell_stone_corridor", "expected RT_stoneCorridor");
	check(bridge.getActiveRoomType() == RT_stoneCorridor, "active_stone_corridor", "roomType mismatch");
	const uint32_t t1 = bridge.getTelemetry().roomTransitionsTotal;
	check(t1 == 1u, "room_trans_count_1", "expected 1 transition");

	// Duplicate transition is a no-op
	bridge.onCellRoomTypeChanged(static_cast<int>(RT_stoneCorridor), false);
	check(bridge.getTelemetry().roomTransitionsTotal == 1u, "room_trans_dedup", "duplicate transition ignored");

	// Carpeted hallway stays distinct
	check(bridge.onCellRoomTypeChanged(static_cast<int>(RT_carpetedHallway), false) == RT_carpetedHallway,
		"cell_carpeted_hallway", "expected RT_carpetedHallway");

	// Return to world cell uses outdoor fallback
	check(bridge.onCellRoomTypeChanged(static_cast<int>(RT_sewerPipe), true) == RT_plain,
		"exit_to_world_cell_plain", "isWorldCell=true must map to RT_plain");

	// Custom outdoor fallback
	bridge.setOutdoorFallbackRoomType(RT_forest);
	check(bridge.onCellRoomTypeChanged(static_cast<int>(RT_cave), true) == RT_forest,
		"exit_to_world_cell_forest", "custom outdoor fallback RT_forest");

	// Create buffer & test handle generation reuse + double-stop safety
	const int16_t pcm[64] = { 0 };
	SampleBufferDesc sb;
	sb.data = pcm;
	sb.byteSize = static_cast<uint32_t>(sizeof(pcm));
	sb.sampleRateHz = 48000u;
	sb.format = SF_mono16;

	const MilesBufferHandle buf = bridge.createBuffer(sb);
	check(buf != INVALID_MILES_BUFFER_HANDLE, "life_buf_ok", "expected valid buffer");

	const MilesVoiceHandle v1 = bridge.playSound2d(buf, SC_item, 1.0f, 1.0f, true);
	check(v1 != INVALID_MILES_VOICE_HANDLE, "life_v1_ok", "expected v1");
	check(bridge.stopVoice(v1), "life_v1_stop_once", "first stop succeeds");

	// Double-stop must be rejected safely
	check(!bridge.stopVoice(v1), "life_v1_double_stop", "second stop must return false");
	check(bridge.getTelemetry().staleVoiceRejects >= 1u, "life_stale_counted", "stale reject counter bumped");

	// Reusing the freed slot must produce a NEW handle (different generation)
	const MilesVoiceHandle v2 = bridge.playSound2d(buf, SC_item, 1.0f, 1.0f, true);
	check(v2 != INVALID_MILES_VOICE_HANDLE && v2 != v1, "life_gen_bumped", "reused slot must have new generation");
	check(!bridge.stopVoice(v1), "life_old_handle_cannot_kill_new", "stale v1 must not stop v2");
	check(bridge.isVoicePlaying(v2), "life_v2_still_playing", "v2 must remain playing");

	// Natural completion reclamation via mock alSourceStop + bridge.update()
	const int playingSrc = mock.getLastPlayingSourceId();
	check(playingSrc > 0, "mock_playing_src_found", "expected playing OpenAL source id");
	mock.alSourceStop(static_cast<unsigned int>(playingSrc));
	bridge.update(0.016f);
	check(!bridge.isValidVoice(v2), "life_v2_reclaimed", "stopped backend voice must be reclaimed");
	check(bridge.getTelemetry().reclaimedVoicesTotal >= 1u, "life_reclaim_count", "reclaim counter bumped");

	// Handle table cap enforced (maxHandleTableSize = 4)
	MilesVoiceHandle h[5];
	for (int i = 0; i < 4; ++i)
	{
		h[i] = bridge.playSound2d(buf, SC_item, 0.5f, 1.0f, true);
		check(h[i] != INVALID_MILES_VOICE_HANDLE, "cap_slot_ok", "expected slot within cap");
	}
	h[4] = bridge.playSound2d(buf, SC_item, 0.5f, 1.0f, true);
	check(h[4] == INVALID_MILES_VOICE_HANDLE, "cap_slot_rejected", "5th voice exceeds maxHandleTableSize=4");

	// Live kill-switch toggle stops all active voices but preserves buffers
	bridge.setEnabled(false);
	check(!bridge.isActive(), "toggle_off_inactive", "should be inactive after setEnabled(false)");
	check(bridge.getTelemetry().liveVoiceHandles == 0u, "toggle_off_voices_cleared", "all voices stopped");
	check(bridge.getTelemetry().liveBufferHandles == 1u, "toggle_off_buf_kept", "buffer stays loaded");

	bridge.setEnabled(true);
	check(bridge.isActive(), "toggle_on_active", "should resume cleanly");
	check(!bridge.stopVoice(h[0]), "toggle_old_voice_stale", "pre-disable handle stays stale");

	// destroyBuffer retires both playing AND paused voices attached to it
	const MilesVoiceHandle vp = bridge.playSound2d(buf, SC_item, 0.5f, 1.0f, true);
	const MilesVoiceHandle vq = bridge.playSound2d(buf, SC_item, 0.5f, 1.0f, true);
	check(bridge.pauseVoice(vq, true), "destroy_buf_pause_vq", "pause vq ok");
	check(bridge.destroyBuffer(buf), "destroy_buf_ok", "destroyBuffer ok");
	check(!bridge.destroyBuffer(buf), "destroy_buf_double", "double destroyBuffer must fail");
	check(!bridge.isValidVoice(vp), "destroy_buf_retires_playing", "playing voice retired");
	check(!bridge.isValidVoice(vq), "destroy_buf_retires_paused", "paused voice retired");
	check(bridge.getTelemetry().liveVoiceHandles == 0u, "zero_voice_leaks", "expected 0 live voices");
	check(bridge.getTelemetry().liveBufferHandles == 0u, "zero_buf_leaks", "expected 0 live buffers");

	// Stale handles remain invalid across shutdown + re-initialize
	const MilesBufferHandle buf2 = bridge.createBuffer(sb);
	const MilesVoiceHandle preShutdownVoice = bridge.playSound2d(buf2, SC_weapon, 0.5f, 1.0f, true);
	bridge.shutdown();
	check(bridge.getTelemetry().liveVoiceHandles == 0u, "shutdown_zero_voices", "0 voices after shutdown");
	check(bridge.getTelemetry().liveBufferHandles == 0u, "shutdown_zero_bufs", "0 buffers after shutdown");

	check(bridge.initialize(cfg), "reinit_ok", "re-initialize should succeed");
	check(!bridge.isValidBuffer(buf2), "reinit_old_buf_stale", "pre-shutdown buffer stays stale");
	check(!bridge.isValidVoice(preShutdownVoice), "reinit_old_voice_stale", "pre-shutdown voice stays stale");

	bridge.shutdown();
}

} // anonymous namespace

int main(int argc, char ** argv)
{
	std::printf("=== AudioNextGenMilesBridge Unit Tests ===\n");

	testKillSwitchDefaultOff();
	testPureRoomTypeResolution();

	if (argc >= 2 && argv[1] && argv[1][0])
	{
		MockApi mock;
		if (mock.load(argv[1]))
		{
			testListenerAndCoordinateConversion(mock, argv[1]);
			testVoicesOcclusionAndMixSync(mock, argv[1]);
			testRoomTransitionsAndHandleLifecycle(mock, argv[1]);
			mock.close();
		}
		else
		{
			std::printf("  [FAIL] Could not load mock OpenAL library: %s\n", argv[1]);
			++g_fail;
		}
	}
	else
	{
		std::printf("  (No mock OpenAL path provided; skipped live mock tests.)\n");
	}

	std::printf("=== Summary: %d passed, %d failed ===\n", g_pass, g_fail);
	return (g_fail == 0) ? 0 : 1;
}
