// Emscripten platform layer: Win32 StderrLogger (install/remove/update do nothing).
// SWG Source Linux redirected fd 2 into a pipe and copied it to the "stderr" log channel; the native client does not.
#include "../win32/StderrLogger.cpp"
