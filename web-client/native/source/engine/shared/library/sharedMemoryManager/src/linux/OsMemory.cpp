// OsMemory.cpp 
// Compiles the native client's win32 OsMemory.cpp unchanged over P13's VirtualAlloc/VirtualFree
// (Win32Kernel.cpp): reserve = VirtualAlloc(0, n, MEM_RESERVE, PAGE_READWRITE), commit =
// VirtualAlloc(addr, n, MEM_COMMIT, PAGE_READWRITE), free = VirtualFree(addr, 0, MEM_RELEASE).
// MemoryManager's system blocks are therefore zero-filled and 64 KiB aligned, as on Windows
// (the replaced Linux version used malloc). Replaces the SOE Linux malloc/free OsMemory.
//
// OsMemory::protect has no caller (SwgClient or engine). Its VirtualProtect is not provided by the
// Win32 emulation (wasm cannot enforce PAGE_NOACCESS), so here it fails cleanly with
// ERROR_CALL_NOT_IMPLEMENTED instead of leaving an undefined import. See app/tests/r3_sync_test.cpp.
#include "sharedMemoryManager/FirstSharedMemoryManager.h"
#include "sharedMemoryManager/OsMemory.h"

#ifndef MEM_COMMIT
#define MEM_COMMIT  0x00001000
#define MEM_RESERVE 0x00002000
#define MEM_RELEASE 0x00008000
#endif
#ifndef PAGE_READWRITE
#define PAGE_NOACCESS  0x01
#define PAGE_READWRITE 0x04
#endif

extern "C" LPVOID VirtualAlloc(LPVOID address, SIZE_T size, DWORD allocationType, DWORD protect);
extern "C" BOOL   VirtualFree(LPVOID address, SIZE_T size, DWORD freeType);

namespace OsMemoryWasmNamespace
{
	inline BOOL VirtualProtect(LPVOID, SIZE_T, DWORD, DWORD *)
	{
		SetLastError(120);   // ERROR_CALL_NOT_IMPLEMENTED
		return FALSE;
	}
}
using OsMemoryWasmNamespace::VirtualProtect;

#include "../win32/OsMemory.cpp"
