// emscripten.h shadow (shared-libs worker): see emscripten/em_asm.h. The real <emscripten.h> includes
// "emscripten/emscripten.h" by a relative path, which would bypass the shadow.
#pragma once
#include <emscripten/em_asm.h>
#include_next <emscripten.h>
