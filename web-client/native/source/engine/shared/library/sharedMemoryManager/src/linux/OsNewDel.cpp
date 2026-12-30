// ======================================================================
//
// OsNewDel.cpp  (Linux/Emscripten platform layer for the WASM port)
//
// Ported from the SOE 2002 Linux OsNewDel.cpp (swg-december-2011 initial
// commit 459fb9744); semantics match nextgen win32/OsNewDel.cpp:
//   - every operator new routes to MemoryManager::allocate with the caller's
//     return address as the owner, array flag, and leak-test flag;
//   - MM_notALeak allocations skip the leak test;
//   - every operator delete routes to MemoryManager::free with the array flag.
// The disabled (USE_LIBC_MALLOC_HOOKS 0) glibc malloc-hook block is omitted:
// it was compiled out in the original and glibc hooks do not exist here.
//
// Owner capture: __builtin_return_address(0). Under Emscripten this lowers to
// emscripten_return_address(), which needs -sUSE_OFFSET_CONVERTER at link
// time to return a real code address (see NOTES.md).
//
// Static construction order: the original uses init_priority(101) so the
// MemoryManager is constructed before (and destroyed after) every other
// static, the role #pragma init_seg(compiler) plays on Win32.
//
// ======================================================================

#include "sharedMemoryManager/FirstSharedMemoryManager.h"
#include "sharedMemoryManager/MemoryManager.h"
#include "sharedMemoryManager/OsNewDel.h"

#include <stdint.h>

static MemoryManager memoryManager __attribute__ ((init_priority (101)));

// ======================================================================

// Preserve the owner when debugging or using a tracking allocator.
// The non-debug wasm platform has DO_TRACK=0. It never consumes owner.
#if defined(SWG_WASM_NO_OWNER_CAPTURE) && defined(PLATFORM_WASM) && !defined(_DEBUG)
#define allocationOwner() (static_cast<MemoryManager::OwnerAddress>(0))
#else
#define allocationOwner() (reinterpret_cast<MemoryManager::OwnerAddress>(__builtin_return_address(0)))
#endif

// ----------------------------------------------------------------------

__attribute__((noinline)) void *operator new(size_t size, MemoryManagerNotALeak) throw(std::bad_alloc)
{
	return MemoryManager::allocate(size, allocationOwner(), false, false);
}

// ----------------------------------------------------------------------

__attribute__((noinline)) void *operator new(size_t size) throw(std::bad_alloc)
{
	return MemoryManager::allocate(size, allocationOwner(), false, true);
}

// ----------------------------------------------------------------------

__attribute__((noinline)) void *operator new[](size_t size) throw(std::bad_alloc)
{
	return MemoryManager::allocate(size, allocationOwner(), true, true);
}

// ----------------------------------------------------------------------

__attribute__((noinline)) void *operator new(size_t size, const char *file, int line) throw(std::bad_alloc)
{
	UNREF(file);
	UNREF(line);
	return MemoryManager::allocate(size, allocationOwner(), false, true);
}

// ----------------------------------------------------------------------

__attribute__((noinline)) void *operator new[](size_t size, const char *file, int line) throw(std::bad_alloc)
{
	UNREF(file);
	UNREF(line);
	return MemoryManager::allocate(size, allocationOwner(), true, true);
}

// ----------------------------------------------------------------------

void operator delete(void *pointer) throw()
{
	if (pointer)
		MemoryManager::free(pointer, false);
}

// ----------------------------------------------------------------------

void operator delete[](void *pointer) throw()
{
	if (pointer)
		MemoryManager::free(pointer, true);
}

// ----------------------------------------------------------------------

void operator delete(void *pointer, const char *file, int line) throw()
{
	UNREF(file);
	UNREF(line);

	if (pointer)
		MemoryManager::free(pointer, false);
}

// ----------------------------------------------------------------------

void operator delete[](void *pointer, const char *file, int line) throw()
{
	UNREF(file);
	UNREF(line);

	if (pointer)
		MemoryManager::free(pointer, true);
}

// ======================================================================
