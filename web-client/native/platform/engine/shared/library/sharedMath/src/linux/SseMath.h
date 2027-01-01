// WASM platform layer: the win32 SseMath interface unchanged. Its prefetch()
// takes the non-MSVC branch (no-op; wasm has no prefetch instruction).
#include <xmmintrin.h>
#include "../win32/SseMath.h"
