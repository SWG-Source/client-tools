// emscripten/emscripten.h shadow (shared-libs worker): its own #include "em_asm.h" would bypass the
// em_asm.h shadow (see there), so the shadow is included first; the real em_asm.h is #pragma once.
#pragma once
#include <emscripten/em_asm.h>
#include_next <emscripten/emscripten.h>
