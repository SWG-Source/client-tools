// WASM platform layer: the Win32 clientAudio translation unit compiled unchanged.
// The native x64 build compiles this file with CLIENT_MILES_DEV_FACADE (verified build log), which selects the exit order
// Audio::remove -> SoundTemplateList::remove -> ClientMilesDevelopment::removeAudioCache -> SoundId::remove.
// The wasm client compiles it the same way. ClientMilesDevelopment::removeAudioCache is defined in Audio.cpp under
// SWG_MINIAUDIO (it releases the sample cache after the templates, as native). No header in this TU's include graph
// tests the define. Test: app/tests/audio_exit_order_test.
#define CLIENT_MILES_DEV_FACADE 1
#include "../win32/SetupClientAudio.cpp"
#undef CLIENT_MILES_DEV_FACADE
