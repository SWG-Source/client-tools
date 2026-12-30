#pragma once
#include <stdint.h>

// Renderer ordering hints are int-sized, never converted back to pointers.
// Fold both halves so resources above 4 GiB contribute to the key.
inline int pointerSortKey(void const *pointer)
{
	uintptr_t bits = reinterpret_cast<uintptr_t>(pointer);
#if UINTPTR_MAX > UINT32_MAX
	bits ^= bits >> 32;
#endif
	return static_cast<int>(static_cast<uint32_t>(bits));
}
