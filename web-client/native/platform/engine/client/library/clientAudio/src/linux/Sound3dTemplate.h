// WASM platform layer: the Win32 clientAudio header Sound3dTemplate.h is platform-neutral C++
// (no Miles/Windows types), so the wasm build uses the identical declaration.
// Header-level only; the WebAudio implementation is owned by the coordinator (see NOTES.md).
#include "../win32/Sound3dTemplate.h"
