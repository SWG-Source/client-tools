// RegexServices.cpp 
// Compiles the native client's win32 RegexServices.cpp unchanged, x64 branch: PCRE memory goes through
// MemoryManager::allocate(size, owner, false, true) / MemoryManager::free(pointer, false), as natively.
// _ReturnAddress (an MSVC intrinsic) is the owner; the wasm Release allocator does not capture owners
// (SWG_WASM_NO_OWNER_CAPTURE, DO_TRACK 0, same rule as OsNewDel.cpp), so it is 0 there.
// _M_X64 is defined only after every header the TU needs. See app/tests/r3_sync_test.cpp.
#include "sharedRegex/FirstSharedRegex.h"
#include "sharedRegex/RegexServices.h"
#include "sharedMemoryManager/MemoryManager.h"
#include <intrin.h>
#if defined(SWG_WASM_NO_OWNER_CAPTURE) && !defined(_DEBUG)
#define _ReturnAddress() (static_cast<void *>(0))
#else
#define _ReturnAddress() __builtin_return_address(0)
#endif
#define _M_X64 1
#include "../win32/RegexServices.cpp"
