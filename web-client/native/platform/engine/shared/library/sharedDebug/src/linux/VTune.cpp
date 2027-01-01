// wasm forwarder: compiles the native win32 VTune.cpp unchanged. LoadLibrary("VTuneAPI") fails in the browser,
// exactly as on a Windows machine without VTune installed, so pause/resume stay null (native no-op path).
#include "../win32/VTune.cpp"
