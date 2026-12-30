// Compiles the real wasm SetupClientAudio TU (src tree forwarder -> upstream win32 source) against the stubs.
#include "engine/client/library/clientAudio/src/linux/SetupClientAudio.cpp"
void SetupClientAudio_install_entry() { SetupClientAudio::install(); }
