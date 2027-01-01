// ======================================================================
//
// WasmWin32Internal.h  (Win32 emulation layer; owner: win32 worker)
//
// Shared internals of the emulation sources (not for client code):
// the kernel handle table, the thread-local last error, path translation
// and the user32 <-> browser seam.
//
// ======================================================================

#ifndef INCLUDED_WasmWin32Internal_H
#define INCLUDED_WasmWin32Internal_H

#include "WasmWin32Api.h"

#include <pthread.h>
#include <stdio.h>

namespace WasmWin32
{
	// ------------------------------------------------------------------
	// kernel objects

	enum ObjectKind
	{
		OK_none,
		OK_file,
		OK_semaphore,
		OK_event,
		OK_mutex,
		OK_thread,
		OK_process,
		OK_pipeRead,
		OK_pipeWrite,
		OK_find,
		OK_mapping,
		OK_snapshotOther
	};

	struct Pipe;
	struct ThreadRecord;
	struct FindState;

	// One kernel object. Waitable objects share one process-wide mutex and
	// condition variable (WaitForMultipleObjects needs atomic multi-object
	// checks, as in Wine's server); waits are rare and short in the client.
	struct Object
	{
		ObjectKind     kind;
		int            references;    // handles + internal references
		char          *name;          // named sync objects (per module)
		// file
		FILE          *file;
		// semaphore
		LONG           count;
		LONG           maximum;
		// event
		bool           manualReset;
		bool           signaled;
		// mutex
		DWORD          ownerThread;
		int            recursion;
		// thread
		ThreadRecord  *thread;
		// pipe
		Pipe          *pipe;
		// find
		FindState     *find;
		// file mapping (read-only): own descriptor and size
		int            mapFd;
		unsigned long long mapSize;
		// file (W32-08): access and share mode of this open, the file identity, FILE_FLAG_DELETE_ON_CLOSE path
		DWORD          fileAccess;    // FILE_READ_DATA | FILE_WRITE_DATA | DELETE bits this open holds
		DWORD          fileShare;     // FILE_SHARE_* given to CreateFile
		unsigned long long fileDev;
		unsigned long long fileIno;
		char          *deleteOnClose; // FS path to unlink when the object is destroyed (malloc), or NULL
	};

	HANDLE  insertObject(Object *object);              // takes one reference
	Object *lookup(HANDLE handle, ObjectKind kind);    // no reference taken; NULL + ERROR_INVALID_HANDLE if wrong
	Object *lookupAny(HANDLE handle);
	void    signalChanged();                           // wake every waiter (caller holds waitLock())
	void    waitLock();
	void    waitUnlock();
	void    releaseObject(Object *object);             // drop one reference (caller holds waitLock())

	// ------------------------------------------------------------------
	// errors

	void setError(DWORD error);                        // thread-local Win32 last error
	DWORD errorFromErrno(int error);

	// ------------------------------------------------------------------
	// paths: Win32 path (Z:\a\b, \a\b, a\b, a/b) -> Emscripten FS path.
	// Returns false (ERROR_INVALID_NAME) for drives other than Z: and C:.

	bool toUnixPath(const char *win32Path, char *out, size_t outSize);
	void toWin32Path(const char *unixPath, char *out, size_t outSize);  // "/swg/x" -> "Z:\swg\x"

	// ------------------------------------------------------------------
	// time base shared by GetTickCount (15.625 ms steps)/timeGetTime (1 ms)/message times:
	// CLOCK_MONOTONIC, the same clock as QueryPerformanceCounter.

	unsigned long long monotonicMicroseconds();
	DWORD eventTickCount(double monotonicMs);

	// ------------------------------------------------------------------
	// the ANSI code page (CP_ACP; W32-20): 1252 on an en-US page, else the single-byte Windows code page of the
	// browser language or SWG_CODEPAGE (Win32Kernel.cpp "Code pages"). Names kept from the 1252-only layer.

	int  cp1252ToUnicode(unsigned char c);             // ACP byte -> Unicode
	int  unicodeToCp1252(unsigned int u);              // Unicode -> ACP byte, -1 if unmappable

	// ------------------------------------------------------------------
	// user32 state the kernel side needs

	DWORD mainWindowThread();
}

#endif
