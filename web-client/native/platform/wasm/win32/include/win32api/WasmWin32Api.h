// ======================================================================
//
// WasmWin32Api.h  (Win32 emulation layer for the WASM port; owner: win32 worker)
//
// The subset of the Win32 API (kernel32, user32, gdi32, advapi32, shell32,
// winmm) that the native client's win32 sources call, with Win32
// constants, structure layouts and ANSI ("A") semantics. Reached through
// <windows.h> (platform/wasm/win32/include). Implementations are in
// platform/wasm/win32/src; see NOTES-win32.md for each function's
// behaviour and its reference (Windows documentation / Wine).
//
// PlatformGlue.h (sharedFoundation/src/linux, now owned by this worker)
// keeps only the MSVC CRT helpers and includes this header, so every
// translation unit sees <windows.h> as on the native client (whose
// FirstPlatform.h includes WindowsWrapper.h -> <windows.h>).
//
// ======================================================================

#ifndef INCLUDED_WasmWin32Api_H
#define INCLUDED_WasmWin32Api_H

#include "WasmWin32Base.h"

#include <stdarg.h>
#include <string.h>
#include <ctype.h>     // winnt.h includes <ctype.h>

// Win32 exports have C linkage (as in the SDK headers); overloads that exist only
// because wasm wchar_t is 32-bit are C++ inlines after the extern "C" block.
extern "C" {

// ======================================================================
// Structured exception handling
//
// clang cannot compile SEH on a non-Windows target. The client's only
// __try blocks wrap code that does not raise a hardware exception in the
// normal case (Os::setThreadName's debugger-naming RaiseException, which
// RaiseException below completes as EXCEPTION_CONTINUE_EXECUTION would;
// Game.cpp DataLint). __try runs its block; the __except block never
// runs. A real fault is a wasm trap, which ends the module (see NOTES).

#define __try if (true)
#define __except(filter) else if (false)
#define __finally if (true)
#define __leave
#define GetExceptionInformation() (static_cast<EXCEPTION_POINTERS *>(0))
#define GetExceptionCode() (0UL)

#define EXCEPTION_EXECUTE_HANDLER     1
#define EXCEPTION_CONTINUE_SEARCH     0
#define EXCEPTION_CONTINUE_EXECUTION (-1)
#define EXCEPTION_MAXIMUM_PARAMETERS 15
#define EXCEPTION_NONCONTINUABLE 0x1

typedef struct _EXCEPTION_RECORD
{
	DWORD                     ExceptionCode;
	DWORD                     ExceptionFlags;
	struct _EXCEPTION_RECORD *ExceptionRecord;
	PVOID                     ExceptionAddress;
	DWORD                     NumberParameters;
	ULONG_PTR                 ExceptionInformation[EXCEPTION_MAXIMUM_PARAMETERS];
} EXCEPTION_RECORD, *PEXCEPTION_RECORD;

typedef struct _CONTEXT { DWORD ContextFlags; } CONTEXT, *PCONTEXT;

typedef struct _EXCEPTION_POINTERS
{
	PEXCEPTION_RECORD ExceptionRecord;
	PCONTEXT          ContextRecord;
} EXCEPTION_POINTERS, *PEXCEPTION_POINTERS, *LPEXCEPTION_POINTERS;

typedef LONG (WINAPI *PTOP_LEVEL_EXCEPTION_FILTER)(EXCEPTION_POINTERS *ExceptionInfo);
typedef PTOP_LEVEL_EXCEPTION_FILTER LPTOP_LEVEL_EXCEPTION_FILTER;

LPTOP_LEVEL_EXCEPTION_FILTER SetUnhandledExceptionFilter(LPTOP_LEVEL_EXCEPTION_FILTER filter);
void  RaiseException(DWORD code, DWORD flags, DWORD numberOfArguments, const ULONG_PTR *arguments);
BOOL  IsDebuggerPresent();
void  DebugBreak();

// ======================================================================
// Error codes (<winerror.h>)

#define ERROR_SUCCESS                0L
#define NO_ERROR                     0L
#define ERROR_INVALID_FUNCTION       1L
#define ERROR_FILE_NOT_FOUND         2L
#define ERROR_PATH_NOT_FOUND         3L
#define ERROR_ACCESS_DENIED          5L
#define ERROR_INVALID_HANDLE         6L
#define ERROR_NOT_ENOUGH_MEMORY      8L
#define ERROR_INVALID_DATA           13L
#define ERROR_OUTOFMEMORY            14L
#define ERROR_NO_MORE_FILES          18L
#define ERROR_NOT_SUPPORTED          50L
#define ERROR_FILE_EXISTS            80L
#define ERROR_INVALID_PARAMETER      87L
#define ERROR_BROKEN_PIPE            109L
#define ERROR_CALL_NOT_IMPLEMENTED   120L
#define ERROR_INSUFFICIENT_BUFFER    122L
#define ERROR_INVALID_NAME           123L
#define ERROR_MOD_NOT_FOUND          126L
#define ERROR_PROC_NOT_FOUND         127L
#define ERROR_DIR_NOT_EMPTY          145L
#define ERROR_ALREADY_EXISTS         183L
#define ERROR_ENVVAR_NOT_FOUND       203L
#define ERROR_MORE_DATA              234L
#define ERROR_NO_MORE_ITEMS          259L
#define ERROR_NOT_OWNER              288L
#define ERROR_TOO_MANY_POSTS         298L
#define ERROR_INVALID_WINDOW_HANDLE  1400L
#define ERROR_INVALID_MENU_HANDLE    1401L
#define ERROR_CLASS_ALREADY_EXISTS   1410L
#define ERROR_CLASS_DOES_NOT_EXIST   1411L
#define ERROR_HOTKEY_ALREADY_REGISTERED 1409L
#define ERROR_HOTKEY_NOT_REGISTERED  1419L
#define ERROR_CLIPBOARD_NOT_OPEN     1418L
#define ERROR_TIMEOUT                1460L
#define ERROR_BADKEY                 1010L
#define ERROR_KEY_DELETED            1018L
#define ERROR_NOACCESS               998L
#define ERROR_CANNOT_FIND_WND_CLASS  1407L
#define ERROR_CLASS_HAS_WINDOWS      1412L
#define ERROR_INVALID_INDEX          1413L
#define ERROR_INVALID_THREAD_ID      1444L
#define ERROR_NO_SYSTEM_RESOURCES    1450L
#define ERROR_RESOURCE_NAME_NOT_FOUND 1814L
#define ERROR_NOT_ENOUGH_QUOTA       1816L
#define WAIT_OBJECT_0                0x00000000UL
#define WAIT_ABANDONED               0x00000080UL
#define WAIT_TIMEOUT                 0x00000102UL
#define WAIT_FAILED                  0xFFFFFFFFUL
#define INFINITE                     0xFFFFFFFFUL
#define STILL_ACTIVE                 259UL

void SetLastError(DWORD errorCode);

// ======================================================================
// kernel32: process, module, environment

#define MAX_COMPUTERNAME_LENGTH 15
#define UNLEN 256

#define IDLE_PRIORITY_CLASS          0x00000040
#define BELOW_NORMAL_PRIORITY_CLASS  0x00004000
#define NORMAL_PRIORITY_CLASS        0x00000020
#define ABOVE_NORMAL_PRIORITY_CLASS  0x00008000
#define HIGH_PRIORITY_CLASS          0x00000080
#define REALTIME_PRIORITY_CLASS      0x00000100

#define THREAD_PRIORITY_LOWEST        (-2)
#define THREAD_PRIORITY_BELOW_NORMAL  (-1)
#define THREAD_PRIORITY_NORMAL         0
#define THREAD_PRIORITY_ABOVE_NORMAL   1
#define THREAD_PRIORITY_HIGHEST        2
#define THREAD_PRIORITY_TIME_CRITICAL  15
#define THREAD_PRIORITY_IDLE         (-15)

HANDLE GetCurrentProcess();
DWORD  GetCurrentProcessId();
HANDLE GetCurrentThread();
DWORD  GetCurrentThreadId();
BOOL   SetPriorityClass(HANDLE process, DWORD priorityClass);
DWORD  GetPriorityClass(HANDLE process);
BOOL   SetThreadPriority(HANDLE thread, int priority);
int    GetThreadPriority(HANDLE thread);
void   ExitThread(DWORD exitCode);
void   ExitProcess(UINT exitCode);
BOOL   TerminateProcess(HANDLE process, UINT exitCode);
BOOL   GetExitCodeProcess(HANDLE process, LPDWORD exitCode);
BOOL   GetExitCodeThread(HANDLE thread, LPDWORD exitCode);

DWORD   GetModuleFileNameA(HMODULE module, LPSTR fileName, DWORD size);
#define GetModuleFileName GetModuleFileNameA
HMODULE GetModuleHandleA(LPCSTR moduleName);
#define GetModuleHandle GetModuleHandleA
HMODULE LoadLibraryA(LPCSTR fileName);
#define LoadLibrary LoadLibraryA
BOOL    FreeLibrary(HMODULE module);
FARPROC GetProcAddress(HMODULE module, LPCSTR procName);

LPSTR GetCommandLineA();
#define GetCommandLine GetCommandLineA
DWORD GetEnvironmentVariableA(LPCSTR name, LPSTR buffer, DWORD size);
#define GetEnvironmentVariable GetEnvironmentVariableA
BOOL  SetEnvironmentVariableA(LPCSTR name, LPCSTR value);
#define SetEnvironmentVariable SetEnvironmentVariableA
BOOL  GetComputerNameA(LPSTR buffer, LPDWORD size);
#define GetComputerName GetComputerNameA

typedef ULONGLONG DWORDLONG;
typedef struct _MEMORYSTATUSEX
{
	DWORD     dwLength;
	DWORD     dwMemoryLoad;
	DWORDLONG ullTotalPhys;
	DWORDLONG ullAvailPhys;
	DWORDLONG ullTotalPageFile;
	DWORDLONG ullAvailPageFile;
	DWORDLONG ullTotalVirtual;
	DWORDLONG ullAvailVirtual;
	DWORDLONG ullAvailExtendedVirtual;
} MEMORYSTATUSEX, *LPMEMORYSTATUSEX;

typedef struct _MEMORYSTATUS
{
	DWORD  dwLength;
	DWORD  dwMemoryLoad;
	SIZE_T dwTotalPhys;
	SIZE_T dwAvailPhys;
	SIZE_T dwTotalPageFile;
	SIZE_T dwAvailPageFile;
	SIZE_T dwTotalVirtual;
	SIZE_T dwAvailVirtual;
} MEMORYSTATUS, *LPMEMORYSTATUS;

BOOL GlobalMemoryStatusEx(LPMEMORYSTATUSEX buffer);
void GlobalMemoryStatus(LPMEMORYSTATUS buffer);

typedef struct _SYSTEM_INFO
{
	WORD      wProcessorArchitecture;
	WORD      wReserved;
	DWORD     dwPageSize;
	LPVOID    lpMinimumApplicationAddress;
	LPVOID    lpMaximumApplicationAddress;
	DWORD_PTR dwActiveProcessorMask;
	DWORD     dwNumberOfProcessors;
	DWORD     dwProcessorType;
	DWORD     dwAllocationGranularity;
	WORD      wProcessorLevel;
	WORD      wProcessorRevision;
} SYSTEM_INFO, *LPSYSTEM_INFO;
void GetSystemInfo(LPSYSTEM_INFO info);


// ----------------------------------------------------------------------
// misc kernel32 / CRT

#define ZeroMemory(d, n)       memset((d), 0, (n))
#define FillMemory(d, n, f)    memset((d), (f), (n))
#define CopyMemory(d, s, n)    memcpy((d), (s), (n))
#define MoveMemory(d, s, n)    memmove((d), (s), (n))
#define SecureZeroMemory ZeroMemory
#define SEM_FAILCRITICALERRORS     0x0001
#define SEM_NOGPFAULTERRORBOX      0x0002
#define SEM_NOOPENFILEERRORBOX     0x8000
#define PROCESS_TERMINATE          0x0001
#define PROCESS_QUERY_INFORMATION  0x0400
#define PROCESS_ALL_ACCESS         0x001FFFFF
UINT   SetErrorMode(UINT mode);
HANDLE OpenProcess(DWORD access, BOOL inheritHandle, DWORD processId);

// ======================================================================
// kernel32: time

DWORD GetTickCount();
ULONGLONG GetTickCount64();
void  GetSystemTime(LPSYSTEMTIME time);
void  GetLocalTime(LPSYSTEMTIME time);
void  GetSystemTimeAsFileTime(LPFILETIME time);
BOOL  SystemTimeToFileTime(const SYSTEMTIME *systemTime, LPFILETIME fileTime);
BOOL  FileTimeToSystemTime(const FILETIME *fileTime, LPSYSTEMTIME systemTime);
DWORD timeGetTime();
UINT  timeBeginPeriod(UINT period);
UINT  timeEndPeriod(UINT period);
#define TIMERR_NOERROR 0

// ======================================================================
// kernel32: synchronization

typedef struct _CRITICAL_SECTION
{
	void *DebugInfo;          // emulation: owning pthread mutex (allocated by Initialize)
	LONG  LockCount;
	LONG  RecursionCount;
	HANDLE OwningThread;
	HANDLE LockSemaphore;
	ULONG_PTR SpinCount;
} CRITICAL_SECTION, *PCRITICAL_SECTION, *LPCRITICAL_SECTION;
#if defined(__wasm64__)
static_assert(sizeof(CRITICAL_SECTION) == 40, "Win64 CRITICAL_SECTION is 40 bytes");
#else
static_assert(sizeof(CRITICAL_SECTION) == 24, "Win32 CRITICAL_SECTION is 24 bytes on 32-bit Windows");
#endif

void InitializeCriticalSection(LPCRITICAL_SECTION section);
BOOL InitializeCriticalSectionAndSpinCount(LPCRITICAL_SECTION section, DWORD spinCount);
void EnterCriticalSection(LPCRITICAL_SECTION section);
BOOL TryEnterCriticalSection(LPCRITICAL_SECTION section);
void LeaveCriticalSection(LPCRITICAL_SECTION section);
void DeleteCriticalSection(LPCRITICAL_SECTION section);

typedef struct _SECURITY_ATTRIBUTES
{
	DWORD  nLength;
	LPVOID lpSecurityDescriptor;
	BOOL   bInheritHandle;
} SECURITY_ATTRIBUTES, *PSECURITY_ATTRIBUTES, *LPSECURITY_ATTRIBUTES;

HANDLE CreateSemaphoreA(LPSECURITY_ATTRIBUTES attributes, LONG initialCount, LONG maximumCount, LPCSTR name);
#define CreateSemaphore CreateSemaphoreA
BOOL   ReleaseSemaphore(HANDLE semaphore, LONG releaseCount, LPLONG previousCount);
HANDLE CreateEventA(LPSECURITY_ATTRIBUTES attributes, BOOL manualReset, BOOL initialState, LPCSTR name);
#define CreateEvent CreateEventA
BOOL   SetEvent(HANDLE event);
BOOL   ResetEvent(HANDLE event);
BOOL   PulseEvent(HANDLE event);
HANDLE CreateMutexA(LPSECURITY_ATTRIBUTES attributes, BOOL initialOwner, LPCSTR name);
#define CreateMutex CreateMutexA
BOOL   ReleaseMutex(HANDLE mutex);
DWORD  WaitForSingleObject(HANDLE handle, DWORD milliseconds);
DWORD  WaitForMultipleObjects(DWORD count, const HANDLE *handles, BOOL waitAll, DWORD milliseconds);
BOOL   DuplicateHandle(HANDLE sourceProcess, HANDLE source, HANDLE targetProcess, LPHANDLE target, DWORD access, BOOL inherit, DWORD options);
#define DUPLICATE_CLOSE_SOURCE 0x00000001
#define DUPLICATE_SAME_ACCESS  0x00000002
#define SYNCHRONIZE            0x00100000L


inline LONG InterlockedIncrement(LONG volatile *v)                   { return __atomic_add_fetch(v, 1, __ATOMIC_SEQ_CST); }
inline LONG InterlockedDecrement(LONG volatile *v)                   { return __atomic_sub_fetch(v, 1, __ATOMIC_SEQ_CST); }
inline LONG InterlockedExchange(LONG volatile *v, LONG x)            { return __atomic_exchange_n(v, x, __ATOMIC_SEQ_CST); }
inline LONG InterlockedExchangeAdd(LONG volatile *v, LONG x)         { return __atomic_fetch_add(v, x, __ATOMIC_SEQ_CST); }
inline LONG InterlockedCompareExchange(LONG volatile *v, LONG x, LONG c) { __atomic_compare_exchange_n(v, &c, x, false, __ATOMIC_SEQ_CST, __ATOMIC_SEQ_CST); return c; }
inline PVOID InterlockedCompareExchangePointer(PVOID volatile *v, PVOID x, PVOID c) { __atomic_compare_exchange_n(v, &c, x, false, __ATOMIC_SEQ_CST, __ATOMIC_SEQ_CST); return c; }
inline PVOID InterlockedExchangePointer(PVOID volatile *v, PVOID x)  { return __atomic_exchange_n(v, x, __ATOMIC_SEQ_CST); }

// ----------------------------------------------------------------------
// threads (CreateThread is implemented on pthreads; the handle is waitable)

typedef DWORD (WINAPI *LPTHREAD_START_ROUTINE)(LPVOID parameter);
HANDLE CreateThread(LPSECURITY_ATTRIBUTES attributes, SIZE_T stackSize, LPTHREAD_START_ROUTINE start, LPVOID parameter, DWORD creationFlags, LPDWORD threadId);
DWORD  ResumeThread(HANDLE thread);
#define CREATE_SUSPENDED 0x00000004

// ----------------------------------------------------------------------
// thread-local storage (kernel32) and the CRT thread entry points (<process.h>)

#define TLS_OUT_OF_INDEXES 0xFFFFFFFFUL
DWORD  TlsAlloc();
BOOL   TlsFree(DWORD index);
LPVOID TlsGetValue(DWORD index);
BOOL   TlsSetValue(DWORD index, LPVOID value);
DWORD  SuspendThread(HANDLE thread);
BOOL   TerminateThread(HANDLE thread, DWORD exitCode);
uintptr_t _beginthreadex(void *security, unsigned stackSize, unsigned (__stdcall *start)(void *), void *argument, unsigned initFlag, unsigned *threadId);
void   _endthreadex(unsigned exitCode);


// ======================================================================
// kernel32: file handles (moved from PlatformGlue; Win32 semantics)

#define GENERIC_READ      0x80000000UL
#define GENERIC_WRITE     0x40000000UL
#define CREATE_NEW        1
#define CREATE_ALWAYS     2
#define OPEN_EXISTING     3
#define OPEN_ALWAYS       4
#define TRUNCATE_EXISTING 5
#define FILE_ATTRIBUTE_NORMAL 0x00000080
#define FILE_SHARE_READ   0x00000001
#define FILE_BEGIN   0
#define FILE_CURRENT 1
#define FILE_END     2
#define INVALID_SET_FILE_POINTER 0xFFFFFFFFUL
#define INVALID_FILE_SIZE        0xFFFFFFFFUL

HANDLE CreateFileA(LPCSTR fileName, DWORD desiredAccess, DWORD shareMode, LPSECURITY_ATTRIBUTES securityAttributes, DWORD creationDisposition, DWORD flagsAndAttributes, HANDLE templateFile);
#define CreateFile CreateFileA
BOOL   WriteFile(HANDLE file, LPCVOID buffer, DWORD numberOfBytesToWrite, LPDWORD numberOfBytesWritten, LPVOID overlapped);
BOOL   ReadFile(HANDLE file, LPVOID buffer, DWORD numberOfBytesToRead, LPDWORD numberOfBytesRead, LPVOID overlapped);
DWORD  SetFilePointer(HANDLE file, LONG distanceToMove, PLONG distanceToMoveHigh, DWORD moveMethod);
DWORD  GetFileSize(HANDLE file, LPDWORD fileSizeHigh);
BOOL   CloseHandle(HANDLE object);
DWORD  GetLastError();
void   Sleep(DWORD milliseconds);
DWORD  SleepEx(DWORD milliseconds, BOOL alertable);
void   OutputDebugStringA(LPCSTR outputString);
#define OutputDebugString OutputDebugStringA
BOOL   QueryPerformanceCounter(LARGE_INTEGER *performanceCount);
BOOL   QueryPerformanceFrequency(LARGE_INTEGER *frequency);
int    MessageBoxA(HWND window, LPCSTR text, LPCSTR caption, UINT type);
#define MessageBox MessageBoxA
#define MB_OK              0x00000000U
#define MB_ICONEXCLAMATION 0x00000030U
#define IDOK 1

// ======================================================================
// kernel32: files and directories (path rules: NOTES-win32.md "Paths")

#define FILE_ATTRIBUTE_READONLY  0x00000001
#define FILE_ATTRIBUTE_HIDDEN    0x00000002
#define FILE_ATTRIBUTE_SYSTEM    0x00000004
#define FILE_ATTRIBUTE_DIRECTORY 0x00000010
#define FILE_ATTRIBUTE_ARCHIVE   0x00000020
#define INVALID_FILE_ATTRIBUTES  0xFFFFFFFFUL
#define FILE_SHARE_WRITE         0x00000002
#define FILE_SHARE_DELETE        0x00000004
#define FILE_FLAG_SEQUENTIAL_SCAN 0x08000000
#define FILE_FLAG_WRITE_THROUGH  0x80000000
#define GENERIC_EXECUTE          0x20000000UL
#define GENERIC_ALL              0x10000000UL

typedef struct _WIN32_FIND_DATAA
{
	DWORD    dwFileAttributes;
	FILETIME ftCreationTime;
	FILETIME ftLastAccessTime;
	FILETIME ftLastWriteTime;
	DWORD    nFileSizeHigh;
	DWORD    nFileSizeLow;
	DWORD    dwReserved0;
	DWORD    dwReserved1;
	CHAR     cFileName[MAX_PATH];
	CHAR     cAlternateFileName[14];
} WIN32_FIND_DATAA, WIN32_FIND_DATA, *PWIN32_FIND_DATA, *LPWIN32_FIND_DATA;

DWORD  GetCurrentDirectoryA(DWORD size, LPSTR buffer);
#define GetCurrentDirectory GetCurrentDirectoryA
BOOL   SetCurrentDirectoryA(LPCSTR path);
#define SetCurrentDirectory SetCurrentDirectoryA
BOOL   CreateDirectoryA(LPCSTR path, LPSECURITY_ATTRIBUTES attributes);
#define CreateDirectory CreateDirectoryA
BOOL   RemoveDirectoryA(LPCSTR path);
#define RemoveDirectory RemoveDirectoryA
BOOL   DeleteFileA(LPCSTR path);
#define DeleteFile DeleteFileA
BOOL   CopyFileA(LPCSTR existing, LPCSTR newName, BOOL failIfExists);
#define CopyFile CopyFileA
BOOL   MoveFileA(LPCSTR existing, LPCSTR newName);
#define MoveFile MoveFileA
BOOL   MoveFileEx(LPCSTR existing, LPCSTR newName, DWORD flags);
#define MOVEFILE_REPLACE_EXISTING 0x00000001
DWORD  GetFileAttributesA(LPCSTR path);
#define GetFileAttributes GetFileAttributesA
BOOL   SetFileAttributes(LPCSTR path, DWORD attributes);
DWORD  GetFullPathNameA(LPCSTR path, DWORD size, LPSTR buffer, LPSTR *filePart);
#define GetFullPathName GetFullPathNameA
DWORD  GetTempPath(DWORD size, LPSTR buffer);
HANDLE FindFirstFileA(LPCSTR pattern, LPWIN32_FIND_DATA data);
#define FindFirstFile FindFirstFileA
BOOL   FindNextFileA(HANDLE find, LPWIN32_FIND_DATA data);
#define FindNextFile FindNextFileA
BOOL   FindClose(HANDLE find);
BOOL   FlushFileBuffers(HANDLE file);
BOOL   SetEndOfFile(HANDLE file);
char  *_fullpath(char *absPath, const char *relPath, size_t maxLength);

// Translate a Win32 path (Z:\..., \..., relative, either separator) to the
// Emscripten FS path. Exported for other platform owners (PlatformGlue).
extern "C" int swg_win32_path_to_unix(const char *win32Path, char *unixPath, int unixPathSize);

// ======================================================================
// kernel32: pipes and processes (no executables exist in the browser)

typedef struct _STARTUPINFOA
{
	DWORD  cb;
	LPSTR  lpReserved;
	LPSTR  lpDesktop;
	LPSTR  lpTitle;
	DWORD  dwX, dwY, dwXSize, dwYSize, dwXCountChars, dwYCountChars, dwFillAttribute, dwFlags;
	WORD   wShowWindow;
	WORD   cbReserved2;
	LPBYTE lpReserved2;
	HANDLE hStdInput;
	HANDLE hStdOutput;
	HANDLE hStdError;
} STARTUPINFOA, STARTUPINFO, *LPSTARTUPINFO, *LPSTARTUPINFOA;

typedef struct _PROCESS_INFORMATION
{
	HANDLE hProcess;
	HANDLE hThread;
	DWORD  dwProcessId;
	DWORD  dwThreadId;
} PROCESS_INFORMATION, *PPROCESS_INFORMATION, *LPPROCESS_INFORMATION;

#define STARTF_USESHOWWINDOW 0x00000001
#define STARTF_USESTDHANDLES 0x00000100
#define CREATE_NEW_CONSOLE   0x00000010
#define CREATE_NO_WINDOW     0x08000000
#define DETACHED_PROCESS     0x00000008

BOOL CreateProcessA(LPCSTR applicationName, LPSTR commandLine, LPSECURITY_ATTRIBUTES processAttributes, LPSECURITY_ATTRIBUTES threadAttributes, BOOL inheritHandles, DWORD creationFlags, LPVOID environment, LPCSTR currentDirectory, LPSTARTUPINFO startupInfo, LPPROCESS_INFORMATION processInformation);
#define CreateProcess CreateProcessA
BOOL CreatePipe(PHANDLE readPipe, PHANDLE writePipe, LPSECURITY_ATTRIBUTES attributes, DWORD size);
BOOL PeekNamedPipe(HANDLE pipe, LPVOID buffer, DWORD bufferSize, LPDWORD bytesRead, LPDWORD totalBytesAvail, LPDWORD bytesLeftThisMessage);

// ======================================================================
// kernel32: memory

#define GMEM_FIXED    0x0000
#define GMEM_MOVEABLE 0x0002
#define GMEM_ZEROINIT 0x0040
#define GMEM_DDESHARE 0x2000
#define GHND (GMEM_MOVEABLE | GMEM_ZEROINIT)
#define GPTR (GMEM_FIXED | GMEM_ZEROINIT)
#define LMEM_FIXED 0x0000
#define LMEM_ZEROINIT 0x0040

HGLOBAL GlobalAlloc(UINT flags, SIZE_T bytes);

// memoryapi.h: VirtualAlloc/VirtualFree (Win32Kernel.cpp; native OsMemory uses them)
#define MEM_COMMIT     0x00001000
#define MEM_RESERVE    0x00002000
#define MEM_DECOMMIT   0x00004000
#define MEM_RELEASE    0x00008000
#define MEM_TOP_DOWN   0x00100000
LPVOID VirtualAlloc(LPVOID address, SIZE_T size, DWORD allocationType, DWORD protect);
BOOL VirtualFree(LPVOID address, SIZE_T size, DWORD freeType);
LPVOID  GlobalLock(HGLOBAL memory);
BOOL    GlobalUnlock(HGLOBAL memory);
HGLOBAL GlobalFree(HGLOBAL memory);
SIZE_T  GlobalSize(HGLOBAL memory);
HLOCAL  LocalAlloc(UINT flags, SIZE_T bytes);
HLOCAL  LocalFree(HLOCAL memory);

// ======================================================================
// kernel32: strings, code pages, locale

#define CP_ACP        0
#define CP_OEMCP      1
#define CP_UTF8       65001
#define MB_PRECOMPOSED   0x00000001
#define MB_ERR_INVALID_CHARS 0x00000008
#define WC_NO_BEST_FIT_CHARS 0x00000400

// lpWideCharStr is Win32 WCHAR (16-bit). wchar_t is 32-bit on wasm32, so
// the client's wchar_t buffers (Os.cpp WM_CHAR/WM_IME_CHAR) go through the
// wchar_t overload, which stores one UTF-16 unit per wchar_t element.
int MultiByteToWideChar(UINT codePage, DWORD flags, LPCSTR multiByte, int multiByteCount, LPWSTR wideChar, int wideCharCount);
int WideCharToMultiByte(UINT codePage, DWORD flags, LPCWSTR wideChar, int wideCharCount, LPSTR multiByte, int multiByteCount, LPCSTR defaultChar, LPBOOL usedDefaultChar);
UINT GetACP();
UINT GetOEMCP();
LANGID GetUserDefaultLangID();
LANGID GetSystemDefaultLangID();
LCID GetUserDefaultLCID();
LCID GetSystemDefaultLCID();
LANGID GetUserDefaultUILanguage();

#define FORMAT_MESSAGE_ALLOCATE_BUFFER 0x00000100
#define FORMAT_MESSAGE_IGNORE_INSERTS  0x00000200
#define FORMAT_MESSAGE_FROM_STRING     0x00000400
#define FORMAT_MESSAGE_FROM_HMODULE    0x00000800
#define FORMAT_MESSAGE_FROM_SYSTEM     0x00001000
DWORD FormatMessageA(DWORD flags, LPCVOID source, DWORD messageId, DWORD languageId, LPSTR buffer, DWORD size, va_list *arguments);
#define FormatMessage FormatMessageA

inline int lstrlenA(LPCSTR s) { return s ? static_cast<int>(strlen(s)) : 0; }
#define lstrlen lstrlenA
inline LPSTR lstrcpyA(LPSTR d, LPCSTR s) { return strcpy(d, s); }
#define lstrcpy lstrcpyA
inline LPSTR lstrcpynA(LPSTR d, LPCSTR s, int n) { if (n <= 0) return d; strncpy(d, s, static_cast<size_t>(n - 1)); d[n - 1] = '\0'; return d; }
#define lstrcpyn lstrcpynA
inline LPSTR lstrcatA(LPSTR d, LPCSTR s) { return strcat(d, s); }
#define lstrcat lstrcatA
int lstrcmpiA(LPCSTR a, LPCSTR b);
#define lstrcmpi lstrcmpiA
int lstrcmpA(LPCSTR a, LPCSTR b);
#define lstrcmp lstrcmpA

// ======================================================================
// advapi32: registry

#define HKEY_CLASSES_ROOT     (reinterpret_cast<HKEY>(static_cast<ULONG_PTR>(0x80000000UL)))
#define HKEY_CURRENT_USER     (reinterpret_cast<HKEY>(static_cast<ULONG_PTR>(0x80000001UL)))
#define HKEY_LOCAL_MACHINE    (reinterpret_cast<HKEY>(static_cast<ULONG_PTR>(0x80000002UL)))
#define HKEY_USERS            (reinterpret_cast<HKEY>(static_cast<ULONG_PTR>(0x80000003UL)))
#define HKEY_PERFORMANCE_DATA (reinterpret_cast<HKEY>(static_cast<ULONG_PTR>(0x80000004UL)))
#define HKEY_CURRENT_CONFIG   (reinterpret_cast<HKEY>(static_cast<ULONG_PTR>(0x80000005UL)))

typedef DWORD ACCESS_MASK;
typedef ACCESS_MASK REGSAM;
#define KEY_QUERY_VALUE        0x0001
#define KEY_SET_VALUE          0x0002
#define KEY_CREATE_SUB_KEY     0x0004
#define KEY_ENUMERATE_SUB_KEYS 0x0008
#define KEY_NOTIFY             0x0010
#define KEY_CREATE_LINK        0x0020
#define KEY_WOW64_64KEY        0x0100
#define KEY_WOW64_32KEY        0x0200
#define KEY_READ               0x20019
#define KEY_WRITE              0x20006
#define KEY_EXECUTE            0x20019
#define KEY_ALL_ACCESS         0xF003F

#define REG_NONE                    0
#define REG_SZ                      1
#define REG_EXPAND_SZ               2
#define REG_BINARY                  3
#define REG_DWORD                   4
#define REG_DWORD_LITTLE_ENDIAN     4
#define REG_DWORD_BIG_ENDIAN        5
#define REG_LINK                    6
#define REG_MULTI_SZ                7
#define REG_QWORD                   11

#define REG_OPTION_NON_VOLATILE 0x00000000L
#define REG_OPTION_VOLATILE     0x00000001L
#define REG_CREATED_NEW_KEY     0x00000001L
#define REG_OPENED_EXISTING_KEY 0x00000002L

LONG RegOpenKeyExA(HKEY key, LPCSTR subKey, DWORD options, REGSAM desired, PHKEY result);
#define RegOpenKeyEx RegOpenKeyExA
LONG RegOpenKey(HKEY key, LPCSTR subKey, PHKEY result);
LONG RegCreateKeyExA(HKEY key, LPCSTR subKey, DWORD reserved, LPSTR keyClass, DWORD options, REGSAM desired, LPSECURITY_ATTRIBUTES attributes, PHKEY result, LPDWORD disposition);
#define RegCreateKeyEx RegCreateKeyExA
LONG RegCreateKey(HKEY key, LPCSTR subKey, PHKEY result);
LONG RegCloseKey(HKEY key);
LONG RegDeleteKeyA(HKEY key, LPCSTR subKey);
#define RegDeleteKey RegDeleteKeyA
LONG RegDeleteValueA(HKEY key, LPCSTR valueName);
#define RegDeleteValue RegDeleteValueA
LONG RegQueryValueExA(HKEY key, LPCSTR valueName, LPDWORD reserved, LPDWORD type, LPBYTE data, LPDWORD dataSize);
#define RegQueryValueEx RegQueryValueExA
LONG RegSetValueExA(HKEY key, LPCSTR valueName, DWORD reserved, DWORD type, const BYTE *data, DWORD dataSize);
#define RegSetValueEx RegSetValueExA
LONG RegEnumKeyExA(HKEY key, DWORD index, LPSTR name, LPDWORD nameSize, LPDWORD reserved, LPSTR keyClass, LPDWORD classSize, PFILETIME lastWriteTime);
#define RegEnumKeyEx RegEnumKeyExA
LONG RegEnumValueA(HKEY key, DWORD index, LPSTR valueName, LPDWORD valueNameSize, LPDWORD reserved, LPDWORD type, LPBYTE data, LPDWORD dataSize);
#define RegEnumValue RegEnumValueA
LONG RegFlushKey(HKEY key);

BOOL GetUserNameA(LPSTR buffer, LPDWORD size);
#define GetUserName GetUserNameA

// ======================================================================
// user32: messages

#define WM_NULL              0x0000
#define WM_CREATE            0x0001
#define WM_DESTROY           0x0002
#define WM_MOVE              0x0003
#define WM_SIZE              0x0005
#define WM_ACTIVATE          0x0006
#define WM_SETFOCUS          0x0007
#define WM_KILLFOCUS         0x0008
#define WM_ENABLE            0x000A
#define WM_SETTEXT           0x000C
#define WM_GETTEXT           0x000D
#define WM_GETTEXTLENGTH     0x000E
#define WM_PAINT             0x000F
#define WM_CLOSE             0x0010
#define WM_QUERYENDSESSION   0x0011
#define WM_QUIT              0x0012
#define WM_ERASEBKGND        0x0014
#define WM_SYSCOLORCHANGE    0x0015
#define WM_ENDSESSION        0x0016
#define WM_SHOWWINDOW        0x0018
#define WM_SETTINGCHANGE     0x001A
#define WM_ACTIVATEAPP       0x001C
#define WM_CANCELMODE        0x001F
#define WM_SETCURSOR         0x0020
#define WM_MOUSEACTIVATE     0x0021
#define WM_GETMINMAXINFO     0x0024
#define WM_WINDOWPOSCHANGING 0x0046
#define WM_WINDOWPOSCHANGED  0x0047
#define WM_INPUTLANGCHANGEREQUEST 0x0050
#define WM_INPUTLANGCHANGE   0x0051
#define WM_DISPLAYCHANGE     0x007E
#define WM_GETICON           0x007F
#define WM_SETICON           0x0080
#define WM_NCCREATE          0x0081
#define WM_NCDESTROY         0x0082
#define WM_NCCALCSIZE        0x0083
#define WM_NCHITTEST         0x0084
#define WM_NCPAINT           0x0085
#define WM_NCACTIVATE        0x0086
#define WM_GETDLGCODE        0x0087
#define WM_NCMOUSEMOVE       0x00A0
#define WM_NCLBUTTONDOWN     0x00A1
#define WM_INPUT             0x00FF
#define WM_KEYFIRST          0x0100
#define WM_KEYDOWN           0x0100
#define WM_KEYUP             0x0101
#define WM_CHAR              0x0102
#define WM_DEADCHAR          0x0103
#define WM_SYSKEYDOWN        0x0104
#define WM_SYSKEYUP          0x0105
#define WM_SYSCHAR           0x0106
#define WM_SYSDEADCHAR       0x0107
#define WM_UNICHAR           0x0109
#define WM_KEYLAST           0x0109
#define WM_IME_STARTCOMPOSITION 0x010D
#define WM_IME_ENDCOMPOSITION   0x010E
#define WM_IME_COMPOSITION      0x010F
#define WM_IME_KEYLAST          0x010F
#define WM_INITDIALOG        0x0110
#define WM_COMMAND           0x0111
#define WM_SYSCOMMAND        0x0112
#define WM_TIMER             0x0113
#define WM_INITMENU          0x0116
#define WM_INITMENUPOPUP     0x0117
#define WM_MENUSELECT        0x011F
#define WM_ENTERIDLE         0x0121
#define WM_MOUSEFIRST        0x0200
#define WM_MOUSEMOVE         0x0200
#define WM_LBUTTONDOWN       0x0201
#define WM_LBUTTONUP         0x0202
#define WM_LBUTTONDBLCLK     0x0203
#define WM_RBUTTONDOWN       0x0204
#define WM_RBUTTONUP         0x0205
#define WM_RBUTTONDBLCLK     0x0206
#define WM_MBUTTONDOWN       0x0207
#define WM_MBUTTONUP         0x0208
#define WM_MBUTTONDBLCLK     0x0209
#define WM_MOUSEWHEEL        0x020A
#define WM_XBUTTONDOWN       0x020B
#define WM_XBUTTONUP         0x020C
#define WM_XBUTTONDBLCLK     0x020D
#define WM_MOUSEHWHEEL       0x020E
#define WM_MOUSELAST         0x020E
#define WM_ENTERMENULOOP     0x0211
#define WM_EXITMENULOOP      0x0212
#define WM_CAPTURECHANGED    0x0215
#define WM_ENTERSIZEMOVE     0x0231
#define WM_EXITSIZEMOVE      0x0232
#define WM_IME_SETCONTEXT    0x0281
#define WM_IME_NOTIFY        0x0282
#define WM_IME_CONTROL       0x0283
#define WM_IME_COMPOSITIONFULL 0x0284
#define WM_IME_SELECT        0x0285
#define WM_IME_CHAR          0x0286
#define WM_IME_REQUEST       0x0288
#define WM_IME_KEYDOWN       0x0290
#define WM_IME_KEYUP         0x0291
#define WM_MOUSELEAVE        0x02A3
#define WM_CUT               0x0300
#define WM_COPY              0x0301
#define WM_PASTE             0x0302
#define WM_HOTKEY            0x0312
#define WM_USER              0x0400
#define WM_APP               0x8000

#define WA_INACTIVE    0
#define WA_ACTIVE      1
#define WA_CLICKACTIVE 2

#define SIZE_RESTORED  0
#define SIZE_MINIMIZED 1
#define SIZE_MAXIMIZED 2

#define MK_LBUTTON  0x0001
#define MK_RBUTTON  0x0002
#define MK_SHIFT    0x0004
#define MK_CONTROL  0x0008
#define MK_MBUTTON  0x0010
#define MK_XBUTTON1 0x0020
#define MK_XBUTTON2 0x0040
#define WHEEL_DELTA 120
#define GET_WHEEL_DELTA_WPARAM(w) ((short)HIWORD(w))
#define GET_KEYSTATE_WPARAM(w)    (LOWORD(w))
#define GET_XBUTTON_WPARAM(w)     (HIWORD(w))
#define XBUTTON1 0x0001
#define XBUTTON2 0x0002

#define HTERROR       (-2)
#define HTTRANSPARENT (-1)
#define HTNOWHERE     0
#define HTCLIENT      1
#define HTCAPTION     2

#define MA_ACTIVATE         1
#define MA_ACTIVATEANDEAT   2
#define MA_NOACTIVATE       3
#define MA_NOACTIVATEANDEAT 4

#define SC_SIZE         0xF000
#define SC_MOVE         0xF010
#define SC_MINIMIZE     0xF020
#define SC_MAXIMIZE     0xF030
#define SC_NEXTWINDOW   0xF040
#define SC_CLOSE        0xF060
#define SC_KEYMENU      0xF100
#define SC_RESTORE      0xF120
#define SC_SCREENSAVE   0xF140
#define SC_MONITORPOWER 0xF170

#define PM_NOREMOVE 0x0000
#define PM_REMOVE   0x0001
#define PM_NOYIELD  0x0002

#define QS_KEY         0x0001
#define QS_MOUSEMOVE   0x0002
#define QS_MOUSEBUTTON 0x0004
#define QS_POSTMESSAGE 0x0008
#define QS_TIMER       0x0010
#define QS_PAINT       0x0020
#define QS_SENDMESSAGE 0x0040
#define QS_HOTKEY      0x0080
#define QS_MOUSE       (QS_MOUSEMOVE | QS_MOUSEBUTTON)
#define QS_INPUT       (QS_MOUSE | QS_KEY)
#define QS_ALLINPUT    (QS_INPUT | QS_POSTMESSAGE | QS_TIMER | QS_PAINT | QS_HOTKEY | QS_SENDMESSAGE)

typedef struct tagMSG
{
	HWND   hwnd;
	UINT   message;
	WPARAM wParam;
	LPARAM lParam;
	DWORD  time;
	POINT  pt;
} MSG, *PMSG, *LPMSG;
#if defined(__wasm64__)
static_assert(sizeof(MSG) == 48, "Win64 MSG layout");
#else
static_assert(sizeof(MSG) == 28, "Win32 MSG layout");
#endif

BOOL    PeekMessageA(LPMSG msg, HWND window, UINT filterMin, UINT filterMax, UINT removeMessage);
#define PeekMessage PeekMessageA
BOOL    GetMessageA(LPMSG msg, HWND window, UINT filterMin, UINT filterMax);
#define GetMessage GetMessageA
BOOL    TranslateMessage(const MSG *msg);
LRESULT DispatchMessageA(const MSG *msg);
#define DispatchMessage DispatchMessageA
BOOL    PostMessageA(HWND window, UINT message, WPARAM wParam, LPARAM lParam);
#define PostMessage PostMessageA
BOOL    PostThreadMessage(DWORD threadId, UINT message, WPARAM wParam, LPARAM lParam);
LRESULT SendMessageA(HWND window, UINT message, WPARAM wParam, LPARAM lParam);
#define SendMessage SendMessageA
void    PostQuitMessage(int exitCode);
BOOL    WaitMessage();
DWORD   GetQueueStatus(UINT flags);
DWORD   MsgWaitForMultipleObjects(DWORD count, const HANDLE *handles, BOOL waitAll, DWORD milliseconds, DWORD wakeMask);
DWORD   GetMessageTime();
DWORD   GetMessagePos();
LRESULT DefWindowProcA(HWND window, UINT message, WPARAM wParam, LPARAM lParam);
#define DefWindowProc DefWindowProcA
LRESULT CallWindowProcA(WNDPROC proc, HWND window, UINT message, WPARAM wParam, LPARAM lParam);
#define CallWindowProc CallWindowProcA
UINT_PTR SetTimer(HWND window, UINT_PTR id, UINT elapse, TIMERPROC proc);
BOOL    KillTimer(HWND window, UINT_PTR id);
UINT    RegisterWindowMessageA(LPCSTR name);
#define RegisterWindowMessage RegisterWindowMessageA

// ======================================================================
// user32: windows and classes

#define CS_VREDRAW         0x0001
#define CS_HREDRAW         0x0002
#define CS_DBLCLKS         0x0008
#define CS_OWNDC           0x0020
#define CS_CLASSDC         0x0040
#define CS_NOCLOSE         0x0200
#define CS_BYTEALIGNCLIENT 0x1000
#define CS_BYTEALIGNWINDOW 0x2000

#define WS_OVERLAPPED   0x00000000L
#define WS_POPUP        0x80000000L
#define WS_CHILD        0x40000000L
#define WS_MINIMIZE     0x20000000L
#define WS_VISIBLE      0x10000000L
#define WS_DISABLED     0x08000000L
#define WS_CLIPSIBLINGS 0x04000000L
#define WS_CLIPCHILDREN 0x02000000L
#define WS_MAXIMIZE     0x01000000L
#define WS_CAPTION      0x00C00000L
#define WS_BORDER       0x00800000L
#define WS_DLGFRAME     0x00400000L
#define WS_VSCROLL      0x00200000L
#define WS_HSCROLL      0x00100000L
#define WS_SYSMENU      0x00080000L
#define WS_THICKFRAME   0x00040000L
#define WS_MINIMIZEBOX  0x00020000L
#define WS_MAXIMIZEBOX  0x00010000L
#define WS_OVERLAPPEDWINDOW (WS_OVERLAPPED | WS_CAPTION | WS_SYSMENU | WS_THICKFRAME | WS_MINIMIZEBOX | WS_MAXIMIZEBOX)
#define WS_POPUPWINDOW  (WS_POPUP | WS_BORDER | WS_SYSMENU)
#define WS_EX_TOPMOST     0x00000008L
#define WS_EX_TOOLWINDOW  0x00000080L
#define WS_EX_WINDOWEDGE  0x00000100L
#define WS_EX_CLIENTEDGE  0x00000200L
#define WS_EX_APPWINDOW   0x00040000L
#define WS_EX_OVERLAPPEDWINDOW (WS_EX_WINDOWEDGE | WS_EX_CLIENTEDGE)
#define CW_USEDEFAULT ((int)0x80000000)

#define GWL_WNDPROC    (-4)
#define GWL_HINSTANCE  (-6)
#define GWL_HWNDPARENT (-8)
#define GWL_STYLE      (-16)
#define GWL_EXSTYLE    (-20)
#define GWL_USERDATA   (-21)
#define GWL_ID         (-12)
#define GWLP_WNDPROC   (-4)
#define GWLP_HINSTANCE (-6)
#define GWLP_USERDATA  (-21)
#define GCL_HICON      (-14)
#define GCL_HCURSOR    (-12)
#define GCLP_HICON     (-14)
#define GCLP_HCURSOR   (-12)

#define SW_HIDE            0
#define SW_SHOWNORMAL      1
#define SW_NORMAL          1
#define SW_SHOWMINIMIZED   2
#define SW_SHOWMAXIMIZED   3
#define SW_MAXIMIZE        3
#define SW_SHOWNOACTIVATE  4
#define SW_SHOW            5
#define SW_MINIMIZE        6
#define SW_SHOWMINNOACTIVE 7
#define SW_SHOWNA          8
#define SW_RESTORE         9
#define SW_SHOWDEFAULT     10

#define SWP_NOSIZE         0x0001
#define SWP_NOMOVE         0x0002
#define SWP_NOZORDER       0x0004
#define SWP_NOREDRAW       0x0008
#define SWP_NOACTIVATE     0x0010
#define SWP_FRAMECHANGED   0x0020
#define SWP_SHOWWINDOW     0x0040
#define SWP_HIDEWINDOW     0x0080
#define SWP_NOCOPYBITS     0x0100
#define SWP_NOOWNERZORDER  0x0200
#define SWP_NOSENDCHANGING 0x0400
#define SWP_ASYNCWINDOWPOS 0x4000
#define HWND_TOP       (reinterpret_cast<HWND>(0))
#define HWND_BOTTOM    (reinterpret_cast<HWND>(1))
#define HWND_TOPMOST   (reinterpret_cast<HWND>(-1))
#define HWND_NOTOPMOST (reinterpret_cast<HWND>(-2))
#define HWND_DESKTOP   (reinterpret_cast<HWND>(0))
#define HWND_BROADCAST (reinterpret_cast<HWND>(0xffff))

typedef struct tagWNDCLASSEXA
{
	UINT      cbSize;
	UINT      style;
	WNDPROC   lpfnWndProc;
	int       cbClsExtra;
	int       cbWndExtra;
	HINSTANCE hInstance;
	HICON     hIcon;
	HCURSOR   hCursor;
	HBRUSH    hbrBackground;
	LPCSTR    lpszMenuName;
	LPCSTR    lpszClassName;
	HICON     hIconSm;
} WNDCLASSEXA, WNDCLASSEX, *PWNDCLASSEX, *LPWNDCLASSEX;
#if defined(__wasm64__)
static_assert(sizeof(WNDCLASSEX) == 80, "Win64 WNDCLASSEXA layout");
#else
static_assert(sizeof(WNDCLASSEX) == 48, "Win32 WNDCLASSEXA layout");
#endif

typedef struct tagWNDCLASSA
{
	UINT      style;
	WNDPROC   lpfnWndProc;
	int       cbClsExtra;
	int       cbWndExtra;
	HINSTANCE hInstance;
	HICON     hIcon;
	HCURSOR   hCursor;
	HBRUSH    hbrBackground;
	LPCSTR    lpszMenuName;
	LPCSTR    lpszClassName;
} WNDCLASSA, WNDCLASS, *PWNDCLASS, *LPWNDCLASS;

typedef struct tagCREATESTRUCTA
{
	LPVOID    lpCreateParams;
	HINSTANCE hInstance;
	HMENU     hMenu;
	HWND      hwndParent;
	int       cy;
	int       cx;
	int       y;
	int       x;
	LONG      style;
	LPCSTR    lpszName;
	LPCSTR    lpszClass;
	DWORD     dwExStyle;
} CREATESTRUCTA, CREATESTRUCT, *LPCREATESTRUCT;

typedef struct tagWINDOWPOS
{
	HWND hwnd;
	HWND hwndInsertAfter;
	int  x;
	int  y;
	int  cx;
	int  cy;
	UINT flags;
} WINDOWPOS, *LPWINDOWPOS, *PWINDOWPOS;

typedef struct tagMINMAXINFO
{
	POINT ptReserved;
	POINT ptMaxSize;
	POINT ptMaxPosition;
	POINT ptMinTrackSize;
	POINT ptMaxTrackSize;
} MINMAXINFO, *PMINMAXINFO, *LPMINMAXINFO;

typedef struct tagNCCALCSIZE_PARAMS
{
	RECT       rgrc[3];
	PWINDOWPOS lppos;
} NCCALCSIZE_PARAMS, *LPNCCALCSIZE_PARAMS;

typedef struct tagWINDOWPLACEMENT
{
	UINT  length;
	UINT  flags;
	UINT  showCmd;
	POINT ptMinPosition;
	POINT ptMaxPosition;
	RECT  rcNormalPosition;
} WINDOWPLACEMENT, *PWINDOWPLACEMENT, *LPWINDOWPLACEMENT;

ATOM  RegisterClassExA(const WNDCLASSEX *windowClass);
#define RegisterClassEx RegisterClassExA
ATOM  RegisterClassA(const WNDCLASS *windowClass);
#define RegisterClass RegisterClassA
BOOL  UnregisterClassA(LPCSTR className, HINSTANCE instance);
#define UnregisterClass UnregisterClassA
HWND  CreateWindowExA(DWORD exStyle, LPCSTR className, LPCSTR windowName, DWORD style, int x, int y, int width, int height, HWND parent, HMENU menu, HINSTANCE instance, LPVOID param);
#define CreateWindowEx CreateWindowExA
#define CreateWindow(className, windowName, style, x, y, width, height, parent, menu, instance, param) \
	CreateWindowExA(0L, className, windowName, style, x, y, width, height, parent, menu, instance, param)
#define CreateWindowA CreateWindow
BOOL  DestroyWindow(HWND window);
BOOL  IsWindow(HWND window);
BOOL  IsWindowVisible(HWND window);
BOOL  IsIconic(HWND window);
BOOL  IsZoomed(HWND window);
BOOL  ShowWindow(HWND window, int command);
BOOL  UpdateWindow(HWND window);
BOOL  SetWindowPos(HWND window, HWND insertAfter, int x, int y, int cx, int cy, UINT flags);
BOOL  MoveWindow(HWND window, int x, int y, int width, int height, BOOL repaint);
BOOL  GetWindowRect(HWND window, LPRECT rect);
BOOL  GetClientRect(HWND window, LPRECT rect);
BOOL  ClientToScreen(HWND window, LPPOINT point);
BOOL  ScreenToClient(HWND window, LPPOINT point);
int   MapWindowPoints(HWND from, HWND to, LPPOINT points, UINT count);
BOOL  AdjustWindowRect(LPRECT rect, DWORD style, BOOL menu);
BOOL  AdjustWindowRectEx(LPRECT rect, DWORD style, BOOL menu, DWORD exStyle);
LONG  GetWindowLongA(HWND window, int index);
#define GetWindowLong GetWindowLongA
LONG  SetWindowLongA(HWND window, int index, LONG newLong);
#define SetWindowLong SetWindowLongA
// RT-06-01: the pointer-sized calls carry the full LONG_PTR / ULONG_PTR (64-bit on wasm64), as on Win64
LONG_PTR GetWindowLongPtrA(HWND window, int index);
#define GetWindowLongPtr GetWindowLongPtrA
LONG_PTR SetWindowLongPtrA(HWND window, int index, LONG_PTR newLong);
#define SetWindowLongPtr SetWindowLongPtrA
DWORD GetClassLong(HWND window, int index);
DWORD SetClassLong(HWND window, int index, LONG newLong);
ULONG_PTR GetClassLongPtrA(HWND window, int index);
#define GetClassLongPtr GetClassLongPtrA
ULONG_PTR SetClassLongPtrA(HWND window, int index, LONG_PTR newLong);
#define SetClassLongPtr SetClassLongPtrA
BOOL  SetWindowTextA(HWND window, LPCSTR text);
#define SetWindowText SetWindowTextA
int   GetWindowTextA(HWND window, LPSTR text, int maxCount);
#define GetWindowText GetWindowTextA
BOOL  GetWindowPlacement(HWND window, WINDOWPLACEMENT *placement);
BOOL  SetWindowPlacement(HWND window, const WINDOWPLACEMENT *placement);
HWND  GetForegroundWindow();
BOOL  SetForegroundWindow(HWND window);
HWND  GetActiveWindow();
HWND  SetActiveWindow(HWND window);
HWND  GetFocus();
HWND  SetFocus(HWND window);
HWND  GetDesktopWindow();
HWND  GetParent(HWND window);
HWND  FindWindowA(LPCSTR className, LPCSTR windowName);
#define FindWindow FindWindowA
DWORD GetWindowThreadProcessId(HWND window, LPDWORD processId);
BOOL  InvalidateRect(HWND window, const RECT *rect, BOOL erase);
BOOL  ValidateRect(HWND window, const RECT *rect);
BOOL  EnableWindow(HWND window, BOOL enable);
BOOL  FlashWindow(HWND window, BOOL invert);
BOOL  BringWindowToTop(HWND window);
BOOL  OpenIcon(HWND window);
BOOL  CloseWindow(HWND window);

// ======================================================================
// user32: keyboard (NOVIRTUALKEYCODE is ignored: the codes are always defined)

#define VK_LBUTTON    0x01
#define VK_RBUTTON    0x02
#define VK_CANCEL     0x03
#define VK_MBUTTON    0x04
#define VK_XBUTTON1   0x05
#define VK_XBUTTON2   0x06
#define VK_BACK       0x08
#define VK_TAB        0x09
#define VK_CLEAR      0x0C
#define VK_RETURN     0x0D
#define VK_SHIFT      0x10
#define VK_CONTROL    0x11
#define VK_MENU       0x12
#define VK_PAUSE      0x13
#define VK_CAPITAL    0x14
#define VK_KANA       0x15
#define VK_HANGUL     0x15
#define VK_JUNJA      0x17
#define VK_FINAL      0x18
#define VK_HANJA      0x19
#define VK_KANJI      0x19
#define VK_ESCAPE     0x1B
#define VK_CONVERT    0x1C
#define VK_NONCONVERT 0x1D
#define VK_ACCEPT     0x1E
#define VK_MODECHANGE 0x1F
#define VK_SPACE      0x20
#define VK_PRIOR      0x21
#define VK_NEXT       0x22
#define VK_END        0x23
#define VK_HOME       0x24
#define VK_LEFT       0x25
#define VK_UP         0x26
#define VK_RIGHT      0x27
#define VK_DOWN       0x28
#define VK_SELECT     0x29
#define VK_PRINT      0x2A
#define VK_EXECUTE    0x2B
#define VK_SNAPSHOT   0x2C
#define VK_INSERT     0x2D
#define VK_DELETE     0x2E
#define VK_HELP       0x2F
#define VK_LWIN       0x5B
#define VK_RWIN       0x5C
#define VK_APPS       0x5D
#define VK_SLEEP      0x5F
#define VK_NUMPAD0    0x60
#define VK_NUMPAD1    0x61
#define VK_NUMPAD2    0x62
#define VK_NUMPAD3    0x63
#define VK_NUMPAD4    0x64
#define VK_NUMPAD5    0x65
#define VK_NUMPAD6    0x66
#define VK_NUMPAD7    0x67
#define VK_NUMPAD8    0x68
#define VK_NUMPAD9    0x69
#define VK_MULTIPLY   0x6A
#define VK_ADD        0x6B
#define VK_SEPARATOR  0x6C
#define VK_SUBTRACT   0x6D
#define VK_DECIMAL    0x6E
#define VK_DIVIDE     0x6F
#define VK_F1         0x70
#define VK_F2         0x71
#define VK_F3         0x72
#define VK_F4         0x73
#define VK_F5         0x74
#define VK_F6         0x75
#define VK_F7         0x76
#define VK_F8         0x77
#define VK_F9         0x78
#define VK_F10        0x79
#define VK_F11        0x7A
#define VK_F12        0x7B
#define VK_F13        0x7C
#define VK_F14        0x7D
#define VK_F15        0x7E
#define VK_F16        0x7F
#define VK_F17        0x80
#define VK_F18        0x81
#define VK_F19        0x82
#define VK_F20        0x83
#define VK_F21        0x84
#define VK_F22        0x85
#define VK_F23        0x86
#define VK_F24        0x87
#define VK_NUMLOCK    0x90
#define VK_SCROLL     0x91
#define VK_LSHIFT     0xA0
#define VK_RSHIFT     0xA1
#define VK_LCONTROL   0xA2
#define VK_RCONTROL   0xA3
#define VK_LMENU      0xA4
#define VK_RMENU      0xA5
#define VK_BROWSER_BACK 0xA6
#define VK_VOLUME_MUTE 0xAD
#define VK_VOLUME_DOWN 0xAE
#define VK_VOLUME_UP   0xAF
#define VK_MEDIA_NEXT_TRACK 0xB0
#define VK_MEDIA_PREV_TRACK 0xB1
#define VK_MEDIA_STOP  0xB2
#define VK_MEDIA_PLAY_PAUSE 0xB3
#define VK_OEM_1      0xBA
#define VK_OEM_PLUS   0xBB
#define VK_OEM_COMMA  0xBC
#define VK_OEM_MINUS  0xBD
#define VK_OEM_PERIOD 0xBE
#define VK_OEM_2      0xBF
#define VK_OEM_3      0xC0
#define VK_OEM_4      0xDB
#define VK_OEM_5      0xDC
#define VK_OEM_6      0xDD
#define VK_OEM_7      0xDE
#define VK_OEM_8      0xDF
#define VK_OEM_102    0xE2
#define VK_PROCESSKEY 0xE5
#define VK_PACKET     0xE7
#define VK_ATTN       0xF6
#define VK_PLAY       0xFA
#define VK_ZOOM       0xFB
#define VK_OEM_CLEAR  0xFE

#define KL_NAMELENGTH 9
#define SM_SWAPBUTTON 23
#define KLF_ACTIVATE 0x00000001

#define MAPVK_VK_TO_VSC    0
#define MAPVK_VSC_TO_VK    1
#define MAPVK_VK_TO_CHAR   2
#define MAPVK_VSC_TO_VK_EX 3

#define MOD_ALT      0x0001
#define MOD_CONTROL  0x0002
#define MOD_SHIFT    0x0004
#define MOD_WIN      0x0008
#define MOD_NOREPEAT 0x4000

SHORT GetKeyState(int virtualKey);
SHORT GetAsyncKeyState(int virtualKey);
BOOL  GetKeyboardState(PBYTE keyState);
BOOL  SetKeyboardState(LPBYTE keyState);
BOOL  GetKeyboardLayoutNameA(LPSTR name);
#define GetKeyboardLayoutName GetKeyboardLayoutNameA
HKL   GetKeyboardLayout(DWORD threadId);
int   GetKeyboardLayoutList(int count, HKL *list);
HKL   LoadKeyboardLayout(LPCSTR id, UINT flags);
HKL   ActivateKeyboardLayout(HKL layout, UINT flags);
UINT  MapVirtualKeyA(UINT code, UINT mapType);
#define MapVirtualKey MapVirtualKeyA
UINT  MapVirtualKeyEx(UINT code, UINT mapType, HKL layout);
int   ToAscii(UINT virtualKey, UINT scanCode, const BYTE *keyState, LPWORD character, UINT flags);
int   ToUnicode(UINT virtualKey, UINT scanCode, const BYTE *keyState, LPWSTR buffer, int bufferSize, UINT flags);
SHORT VkKeyScanA(CHAR character);
#define VkKeyScan VkKeyScanA
int   GetKeyNameTextA(LONG lParam, LPSTR buffer, int size);
#define GetKeyNameText GetKeyNameTextA
BOOL  RegisterHotKey(HWND window, int id, UINT modifiers, UINT virtualKey);
BOOL  UnregisterHotKey(HWND window, int id);
UINT  GetDoubleClickTime();

// ======================================================================
// user32: mouse and cursor

#define IDC_ARROW       MAKEINTRESOURCE(32512)
#define IDC_IBEAM       MAKEINTRESOURCE(32513)
#define IDC_WAIT        MAKEINTRESOURCE(32514)
#define IDC_CROSS       MAKEINTRESOURCE(32515)
#define IDC_UPARROW     MAKEINTRESOURCE(32516)
#define IDC_SIZENWSE    MAKEINTRESOURCE(32642)
#define IDC_SIZENESW    MAKEINTRESOURCE(32643)
#define IDC_SIZEWE      MAKEINTRESOURCE(32644)
#define IDC_SIZENS      MAKEINTRESOURCE(32645)
#define IDC_SIZEALL     MAKEINTRESOURCE(32646)
#define IDC_NO          MAKEINTRESOURCE(32648)
#define IDC_HAND        MAKEINTRESOURCE(32649)
#define IDC_APPSTARTING MAKEINTRESOURCE(32650)
#define IDI_APPLICATION MAKEINTRESOURCE(32512)

typedef struct _ICONINFO
{
	BOOL    fIcon;
	DWORD   xHotspot;
	DWORD   yHotspot;
	HBITMAP hbmMask;
	HBITMAP hbmColor;
} ICONINFO, *PICONINFO;

typedef struct tagCURSORINFO
{
	DWORD   cbSize;
	DWORD   flags;
	HCURSOR hCursor;
	POINT   ptScreenPos;
} CURSORINFO, *PCURSORINFO, *LPCURSORINFO;
#define CURSOR_SHOWING 0x00000001

typedef struct tagTRACKMOUSEEVENT
{
	DWORD cbSize;
	DWORD dwFlags;
	HWND  hwndTrack;
	DWORD dwHoverTime;
} TRACKMOUSEEVENT, *LPTRACKMOUSEEVENT;
#define TME_LEAVE 0x00000002

HCURSOR LoadCursorA(HINSTANCE instance, LPCSTR name);
#define LoadCursor LoadCursorA
HICON   LoadIconA(HINSTANCE instance, LPCSTR name);
#define LoadIcon LoadIconA
HCURSOR SetCursor(HCURSOR cursor);
HCURSOR GetCursor();
int     ShowCursor(BOOL show);
BOOL    GetCursorPos(LPPOINT point);
BOOL    SetCursorPos(int x, int y);
BOOL    GetCursorInfo(PCURSORINFO info);
BOOL    ClipCursor(const RECT *rect);
BOOL    GetClipCursor(LPRECT rect);
HWND    SetCapture(HWND window);
BOOL    ReleaseCapture();
HWND    GetCapture();
BOOL    TrackMouseEvent(LPTRACKMOUSEEVENT track);
HCURSOR CreateCursor(HINSTANCE instance, int xHotSpot, int yHotSpot, int width, int height, const void *andPlane, const void *xorPlane);
HICON   CreateIconIndirect(PICONINFO info);
BOOL    DestroyCursor(HCURSOR cursor);
BOOL    DestroyIcon(HICON icon);
BOOL    SwapMouseButton(BOOL swap);

// ======================================================================
// user32: system metrics and parameters, monitors

#define SM_CXSCREEN       0
#define SM_CYSCREEN       1
#define SM_CXVSCROLL      2
#define SM_CYHSCROLL      3
#define SM_CYCAPTION      4
#define SM_CXBORDER       5
#define SM_CYBORDER       6
#define SM_CXDLGFRAME     7
#define SM_CYDLGFRAME     8
#define SM_CXICON        11
#define SM_CYICON        12
#define SM_CXCURSOR      13
#define SM_CYCURSOR      14
#define SM_CYMENU        15
#define SM_CXFULLSCREEN  16
#define SM_CYFULLSCREEN  17
#define SM_MOUSEPRESENT  19
#define SM_CXMIN         28
#define SM_CYMIN         29
#define SM_CXFRAME       32
#define SM_CYFRAME       33
#define SM_CXDOUBLECLK   36
#define SM_CYDOUBLECLK   37
#define SM_CXFIXEDFRAME   7
#define SM_CYFIXEDFRAME   8
#define SM_CXSIZEFRAME   32
#define SM_CYSIZEFRAME   33
#define SM_CMOUSEBUTTONS 43
#define SM_CXMAXIMIZED   61
#define SM_CYMAXIMIZED   62
#define SM_NETWORK       63
#define SM_MOUSEWHEELPRESENT 75
#define SM_XVIRTUALSCREEN  76
#define SM_YVIRTUALSCREEN  77
#define SM_CXVIRTUALSCREEN 78
#define SM_CYVIRTUALSCREEN 79
#define SM_CMONITORS       80
#define SM_REMOTESESSION 0x1000

#define SPI_GETSCREENSAVEACTIVE 0x0010
#define SPI_SETSCREENSAVEACTIVE 0x0011
#define SPI_GETWORKAREA         0x0030
#define SPI_GETSTICKYKEYS       0x003A
#define SPI_SETSTICKYKEYS       0x003B
#define SPI_GETTOGGLEKEYS       0x0034
#define SPI_SETTOGGLEKEYS       0x0035
#define SPI_GETFILTERKEYS       0x0032
#define SPI_SETFILTERKEYS       0x0033
#define SPI_GETWHEELSCROLLLINES 0x0068
#define SPI_GETKEYBOARDDELAY    0x0016
#define SPI_GETKEYBOARDSPEED    0x000A
#define SPI_GETMOUSE            0x0003
#define SPI_SETMOUSE            0x0004
#define SPI_GETMOUSESPEED       0x0070
#define SPI_GETLOWPOWERACTIVE   0x0053
#define SPI_SETLOWPOWERACTIVE   0x0055
#define SPI_GETPOWEROFFACTIVE   0x0054
#define SPI_SETPOWEROFFACTIVE   0x0056
#define SPIF_UPDATEINIFILE      0x0001
#define SPIF_SENDCHANGE         0x0002

typedef struct tagSTICKYKEYS { UINT cbSize; DWORD dwFlags; } STICKYKEYS, *LPSTICKYKEYS;
typedef struct tagTOGGLEKEYS { UINT cbSize; DWORD dwFlags; } TOGGLEKEYS, *LPTOGGLEKEYS;
typedef struct tagFILTERKEYS { UINT cbSize; DWORD dwFlags; DWORD iWaitMSec; DWORD iDelayMSec; DWORD iRepeatMSec; DWORD iBounceMSec; } FILTERKEYS, *LPFILTERKEYS;
#define SKF_STICKYKEYSON  0x00000001
#define SKF_HOTKEYACTIVE  0x00000004
#define SKF_CONFIRMHOTKEY 0x00000008
#define TKF_TOGGLEKEYSON  0x00000001
#define TKF_HOTKEYACTIVE  0x00000004
#define TKF_CONFIRMHOTKEY 0x00000008
#define FKF_FILTERKEYSON  0x00000001
#define FKF_HOTKEYACTIVE  0x00000004
#define FKF_CONFIRMHOTKEY 0x00000008

int  GetSystemMetrics(int index);
BOOL SystemParametersInfoA(UINT action, UINT param, PVOID data, UINT winIni);
#define SystemParametersInfo SystemParametersInfoA

#define MONITOR_DEFAULTTONULL    0x00000000
#define MONITOR_DEFAULTTOPRIMARY 0x00000001
#define MONITOR_DEFAULTTONEAREST 0x00000002
#define MONITORINFOF_PRIMARY     0x00000001
#define CCHDEVICENAME 32
typedef struct tagMONITORINFO { DWORD cbSize; RECT rcMonitor; RECT rcWork; DWORD dwFlags; } MONITORINFO, *LPMONITORINFO;
typedef struct tagMONITORINFOEXA { DWORD cbSize; RECT rcMonitor; RECT rcWork; DWORD dwFlags; CHAR szDevice[CCHDEVICENAME]; } MONITORINFOEXA, MONITORINFOEX, *LPMONITORINFOEX;
typedef BOOL (CALLBACK *MONITORENUMPROC)(HMONITOR, HDC, LPRECT, LPARAM);
HMONITOR MonitorFromWindow(HWND window, DWORD flags);
HMONITOR MonitorFromPoint(POINT point, DWORD flags);
HMONITOR MonitorFromRect(LPCRECT rect, DWORD flags);
BOOL     GetMonitorInfoA(HMONITOR monitor, LPMONITORINFO info);
#define GetMonitorInfo GetMonitorInfoA
BOOL     EnumDisplayMonitors(HDC dc, LPCRECT clip, MONITORENUMPROC proc, LPARAM data);

// ======================================================================
// user32: dialogs, menus, clipboard

#define MB_OKCANCEL         0x00000001U
#define MB_ABORTRETRYIGNORE 0x00000002U
#define MB_YESNOCANCEL      0x00000003U
#define MB_YESNO            0x00000004U
#define MB_RETRYCANCEL      0x00000005U
#define MB_ICONHAND         0x00000010U
#define MB_ICONERROR        0x00000010U
#define MB_ICONSTOP         0x00000010U
#define MB_ICONQUESTION     0x00000020U
#define MB_ICONWARNING      0x00000030U
#define MB_ICONASTERISK     0x00000040U
#define MB_ICONINFORMATION  0x00000040U
#define MB_DEFBUTTON1       0x00000000U
#define MB_DEFBUTTON2       0x00000100U
#define MB_APPLMODAL        0x00000000U
#define MB_SYSTEMMODAL      0x00001000U
#define MB_TASKMODAL        0x00002000U
#define MB_SETFOREGROUND    0x00010000U
#define MB_TOPMOST          0x00040000U
#define IDCANCEL 2
#define IDABORT  3
#define IDRETRY  4
#define IDIGNORE 5
#define IDYES    6
#define IDNO     7

#define MF_INSERT       0x00000000L
#define MF_ENABLED      0x00000000L
#define MF_STRING       0x00000000L
#define MF_UNCHECKED    0x00000000L
#define MF_BYCOMMAND    0x00000000L
#define MF_GRAYED       0x00000001L
#define MF_DISABLED     0x00000002L
#define MF_CHECKED      0x00000008L
#define MF_POPUP        0x00000010L
#define MF_SEPARATOR    0x00000800L
#define MF_BYPOSITION   0x00000400L
#define TPM_LEFTBUTTON  0x0000L
#define TPM_RIGHTBUTTON 0x0002L
#define TPM_LEFTALIGN   0x0000L
#define TPM_TOPALIGN    0x0000L
#define TPM_NONOTIFY    0x0080L
#define TPM_RETURNCMD   0x0100L

typedef struct tagTPMPARAMS { UINT cbSize; RECT rcExclude; } TPMPARAMS, *LPTPMPARAMS;

HMENU CreatePopupMenu();
HMENU CreateMenu();
BOOL  DestroyMenu(HMENU menu);
BOOL  AppendMenuA(HMENU menu, UINT flags, UINT_PTR idNewItem, LPCSTR newItem);
#define AppendMenu AppendMenuA
BOOL  InsertMenuA(HMENU menu, UINT position, UINT flags, UINT_PTR idNewItem, LPCSTR newItem);
#define InsertMenu InsertMenuA
int   GetMenuItemCount(HMENU menu);
HMENU GetSubMenu(HMENU menu, int position);
int   TrackPopupMenuEx(HMENU menu, UINT flags, int x, int y, HWND window, LPTPMPARAMS params);
BOOL  TrackPopupMenu(HMENU menu, UINT flags, int x, int y, int reserved, HWND window, const RECT *rect);
DWORD CheckMenuItem(HMENU menu, UINT id, UINT check);
HMENU GetSystemMenu(HWND window, BOOL revert);

#define CF_TEXT        1
#define CF_BITMAP      2
#define CF_OEMTEXT     7
#define CF_DIB         8
#define CF_UNICODETEXT 13
#define CF_LOCALE      16

BOOL   OpenClipboard(HWND owner);
BOOL   CloseClipboard();
BOOL   EmptyClipboard();
HANDLE SetClipboardData(UINT format, HANDLE memory);
HANDLE GetClipboardData(UINT format);
BOOL   IsClipboardFormatAvailable(UINT format);
HWND   GetClipboardOwner();

// ======================================================================
// gdi32 (window background and the few DC queries the client makes)

#define WHITE_BRUSH  0
#define LTGRAY_BRUSH 1
#define GRAY_BRUSH   2
#define DKGRAY_BRUSH 3
#define BLACK_BRUSH  4
#define NULL_BRUSH   5
#define HORZRES      8
#define VERTRES     10
#define BITSPIXEL   12
#define PLANES      14
#define LOGPIXELSX  88
#define LOGPIXELSY  90
#define VREFRESH   116

HGDIOBJ GetStockObject(int object);
BOOL    DeleteObject(HGDIOBJ object);
HDC     GetDC(HWND window);
int     ReleaseDC(HWND window, HDC dc);
int     GetDeviceCaps(HDC dc, int index);

typedef struct tagPAINTSTRUCT { HDC hdc; BOOL fErase; RECT rcPaint; BOOL fRestore; BOOL fIncUpdate; BYTE rgbReserved[32]; } PAINTSTRUCT, *LPPAINTSTRUCT;
HDC  BeginPaint(HWND window, LPPAINTSTRUCT paint);
BOOL EndPaint(HWND window, const PAINTSTRUCT *paint);

// ----------------------------------------------------------------------
// display settings (wingdi/winuser)

#define CCHFORMNAME 32
#define ENUM_CURRENT_SETTINGS  (static_cast<DWORD>(-1))
#define ENUM_REGISTRY_SETTINGS (static_cast<DWORD>(-2))
#define DM_BITSPERPEL       0x00040000L
#define DM_PELSWIDTH        0x00080000L
#define DM_PELSHEIGHT       0x00100000L
#define DM_DISPLAYFREQUENCY 0x00400000L
#define DISP_CHANGE_SUCCESSFUL 0
#define DISP_CHANGE_FAILED   (-1)
#define DISP_CHANGE_BADMODE  (-2)
#define CDS_FULLSCREEN 0x00000004
#define CDS_TEST       0x00000002

typedef struct _devicemodeA
{
	BYTE  dmDeviceName[CCHDEVICENAME];
	WORD  dmSpecVersion;
	WORD  dmDriverVersion;
	WORD  dmSize;
	WORD  dmDriverExtra;
	DWORD dmFields;
	union
	{
		struct { short dmOrientation; short dmPaperSize; short dmPaperLength; short dmPaperWidth; short dmScale; short dmCopies; short dmDefaultSource; short dmPrintQuality; };
		struct { POINT dmPosition; DWORD dmDisplayOrientation; DWORD dmDisplayFixedOutput; };
	};
	short dmColor;
	short dmDuplex;
	short dmYResolution;
	short dmTTOption;
	short dmCollate;
	BYTE  dmFormName[CCHFORMNAME];
	WORD  dmLogPixels;
	DWORD dmBitsPerPel;
	DWORD dmPelsWidth;
	DWORD dmPelsHeight;
	union { DWORD dmDisplayFlags; DWORD dmNup; };
	DWORD dmDisplayFrequency;
	DWORD dmICMMethod;
	DWORD dmICMIntent;
	DWORD dmMediaType;
	DWORD dmDitherType;
	DWORD dmReserved1;
	DWORD dmReserved2;
	DWORD dmPanningWidth;
	DWORD dmPanningHeight;
} DEVMODEA, DEVMODE, *PDEVMODE, *LPDEVMODE;
static_assert(sizeof(DEVMODEA) == 156, "Win32 DEVMODEA layout");

BOOL EnumDisplaySettingsA(LPCSTR deviceName, DWORD modeNum, LPDEVMODE devMode);
#define EnumDisplaySettings EnumDisplaySettingsA
LONG ChangeDisplaySettingsA(LPDEVMODE devMode, DWORD flags);
#define ChangeDisplaySettings ChangeDisplaySettingsA

// ======================================================================
// shell32

HINSTANCE ShellExecuteA(HWND window, LPCSTR operation, LPCSTR file, LPCSTR parameters, LPCSTR directory, INT showCommand);
#define ShellExecute ShellExecuteA

} // extern "C"

#if defined(__wasm64__) && defined(__cplusplus)
// wasm64 (LP64): native code that passes `unsigned long *` where the SDK takes LPDWORD (the same type on x64,
// where unsigned long is 32-bit). The call runs on 32-bit DWORDs; results are stored back into the caller's
// variables (zero-extended), so they hold the native values. User: blat194 blat.cpp:1241.
extern "C++" inline LONG RegQueryValueExA(HKEY key, LPCSTR valueName, LPDWORD reserved, unsigned long *type, LPBYTE data, unsigned long *dataSize)
{
	DWORD t = type ? static_cast<DWORD>(*type) : 0, n = dataSize ? static_cast<DWORD>(*dataSize) : 0;
	LONG const r = RegQueryValueExA(key, valueName, reserved, type ? &t : static_cast<LPDWORD>(0), data, dataSize ? &n : static_cast<LPDWORD>(0));
	if (type) *type = t;
	if (dataSize) *dataSize = n;
	return r;
}
#endif

#if defined(__SIZEOF_WCHAR_T__) && __SIZEOF_WCHAR_T__ == 2
// 16-bit wchar_t (native layout): the MSVC wide CRT is in WasmWide.h on
// wchar_t. If wchar_t is a distinct type from unsigned short (-fshort-wchar
// without the typedef), unsigned short (Unicode::unicode_char_t, WCHAR) and
// wchar_t callers both resolve: the forwarders below exist only then.
#include "WasmWide.h"
// C++ only: usable when windows.h is included inside extern "C" (blat), as the SDK headers are
extern "C++" {
namespace WasmWin32Detail
{
	template <class A, class B> struct Same { enum { value = 0 }; };
	template <class A> struct Same<A, A> { enum { value = 1 }; };
	template <bool, class T = void> struct EnableIf {};
	template <class T> struct EnableIf<true, T> { typedef T type; };
	template <class C, class R> struct OtherUnit : EnableIf<(Same<C, unsigned short>::value || Same<C, wchar_t>::value) && !Same<wchar_t, unsigned short>::value, R> {};
}
template <class C> inline typename WasmWin32Detail::OtherUnit<C, int>::type _wcsicmp(const C *a, const C *b) { return _wcsicmp(reinterpret_cast<const wchar_t *>(a), reinterpret_cast<const wchar_t *>(b)); }
template <class C> inline typename WasmWin32Detail::OtherUnit<C, int>::type _wcsnicmp(const C *a, const C *b, size_t n) { return _wcsnicmp(reinterpret_cast<const wchar_t *>(a), reinterpret_cast<const wchar_t *>(b), n); }
template <class C> inline typename WasmWin32Detail::EnableIf<WasmWin32Detail::Same<C, wchar_t>::value && !WasmWin32Detail::Same<wchar_t, WCHAR>::value, int>::type
MultiByteToWideChar(UINT codePage, DWORD flags, LPCSTR multiByte, int multiByteCount, C *wideChar, int wideCharCount)
{ return MultiByteToWideChar(codePage, flags, multiByte, multiByteCount, reinterpret_cast<LPWSTR>(wideChar), wideCharCount); }
template <class C> inline typename WasmWin32Detail::EnableIf<WasmWin32Detail::Same<C, wchar_t>::value && !WasmWin32Detail::Same<wchar_t, WCHAR>::value, int>::type
WideCharToMultiByte(UINT codePage, DWORD flags, const C *wideChar, int wideCharCount, LPSTR multiByte, int multiByteCount, LPCSTR defaultChar, LPBOOL usedDefaultChar)
{ return WideCharToMultiByte(codePage, flags, reinterpret_cast<LPCWSTR>(wideChar), wideCharCount, multiByte, multiByteCount, defaultChar, usedDefaultChar); }
} // extern "C++"
#else
// MSVC CRT wide-string functions on the native 16-bit wchar_t (Unicode::unicode_char_t
// is unsigned short; ui UIString.h calls these on it). Case folding as the MSVC CRT
// in the "C" locale: only A-Z/a-z fold.
int _wcsicmp(const unsigned short *a, const unsigned short *b);
int _wcsnicmp(const unsigned short *a, const unsigned short *b, size_t count);

// wchar_t (32-bit on wasm32) callers: one UTF-16 unit per wchar_t element.
int MultiByteToWideChar(UINT codePage, DWORD flags, LPCSTR multiByte, int multiByteCount, wchar_t *wideChar, int wideCharCount);
int WideCharToMultiByte(UINT codePage, DWORD flags, const wchar_t *wideChar, int wideCharCount, LPSTR multiByte, int multiByteCount, LPCSTR defaultChar, LPBOOL usedDefaultChar);
#endif

// ======================================================================
// wingdi.h / winuser.h drawing subset (lcdui: the Logitech G15 LCD
// renderer). There is no GDI in the browser: every call fails as GDI does
// without a device (NULL handle / 0 / FALSE, last error
// ERROR_NOT_SUPPORTED), which lcdui only reaches after lgLcd reports an
// LCD; WasmLgLcd reports none. Layouts are the 32-bit SDK's.

#ifndef UNREFERENCED_PARAMETER
#define UNREFERENCED_PARAMETER(P)          (void)(P)
#define DBG_UNREFERENCED_PARAMETER(P)      (void)(P)
#define DBG_UNREFERENCED_LOCAL_VARIABLE(V) (void)(V)
#endif
#ifndef __noop
#define __noop(...) ((void)0)   // MSVC intrinsic: arguments are not evaluated
#endif
#ifndef E_OUTOFMEMORY
#define E_OUTOFMEMORY static_cast<HRESULT>(0x8007000EL)
#endif
#ifndef ERROR_DEVICE_NOT_CONNECTED
#define ERROR_DEVICE_NOT_CONNECTED 1167L
#endif

#ifndef GetRValue
#define GetRValue(rgb) (static_cast<BYTE>(rgb))
#define GetGValue(rgb) (static_cast<BYTE>(static_cast<WORD>(rgb) >> 8))
#define GetBValue(rgb) (static_cast<BYTE>((rgb) >> 16))
#endif

typedef struct tagRGBQUAD { BYTE rgbBlue; BYTE rgbGreen; BYTE rgbRed; BYTE rgbReserved; } RGBQUAD, *LPRGBQUAD;
typedef struct tagBITMAPINFOHEADER
{
	DWORD biSize; LONG biWidth; LONG biHeight; WORD biPlanes; WORD biBitCount; DWORD biCompression;
	DWORD biSizeImage; LONG biXPelsPerMeter; LONG biYPelsPerMeter; DWORD biClrUsed; DWORD biClrImportant;
} BITMAPINFOHEADER, *LPBITMAPINFOHEADER, *PBITMAPINFOHEADER;
typedef struct tagBITMAPINFO { BITMAPINFOHEADER bmiHeader; RGBQUAD bmiColors[1]; } BITMAPINFO, *LPBITMAPINFO, *PBITMAPINFO;
typedef struct tagBITMAP { LONG bmType; LONG bmWidth; LONG bmHeight; LONG bmWidthBytes; WORD bmPlanes; WORD bmBitsPixel; LPVOID bmBits; } BITMAP, *PBITMAP, *LPBITMAP;
#define LF_FACESIZE 32
typedef struct tagLOGFONTA
{
	LONG lfHeight; LONG lfWidth; LONG lfEscapement; LONG lfOrientation; LONG lfWeight;
	BYTE lfItalic; BYTE lfUnderline; BYTE lfStrikeOut; BYTE lfCharSet; BYTE lfOutPrecision;
	BYTE lfClipPrecision; BYTE lfQuality; BYTE lfPitchAndFamily; CHAR lfFaceName[LF_FACESIZE];
} LOGFONTA, *PLOGFONTA, *LPLOGFONTA;
typedef struct tagLOGFONTW
{
	LONG lfHeight; LONG lfWidth; LONG lfEscapement; LONG lfOrientation; LONG lfWeight;
	BYTE lfItalic; BYTE lfUnderline; BYTE lfStrikeOut; BYTE lfCharSet; BYTE lfOutPrecision;
	BYTE lfClipPrecision; BYTE lfQuality; BYTE lfPitchAndFamily; WCHAR lfFaceName[LF_FACESIZE];
} LOGFONTW, *PLOGFONTW, *LPLOGFONTW;
typedef LOGFONTA LOGFONT; typedef PLOGFONTA PLOGFONT; typedef LPLOGFONTA LPLOGFONT;
typedef struct tagDRAWTEXTPARAMS { UINT cbSize; int iTabLength; int iLeftMargin; int iRightMargin; UINT uiLengthDrawn; } DRAWTEXTPARAMS, *LPDRAWTEXTPARAMS;
#if defined(__wasm64__)
static_assert(sizeof(RGBQUAD) == 4 && sizeof(BITMAPINFOHEADER) == 40 && sizeof(BITMAPINFO) == 44 && sizeof(BITMAP) == 32, "Win64 bitmap layouts");
#else
static_assert(sizeof(RGBQUAD) == 4 && sizeof(BITMAPINFOHEADER) == 40 && sizeof(BITMAPINFO) == 44 && sizeof(BITMAP) == 24, "Win32 bitmap layouts");
#endif
static_assert(sizeof(LOGFONTA) == 60 && sizeof(LOGFONTW) == 92 && sizeof(DRAWTEXTPARAMS) == 20, "Win32 LOGFONT/DRAWTEXTPARAMS layouts");

#define BI_RGB 0L
#define BI_BITFIELDS 3L
#define DIB_RGB_COLORS 0
#define DIB_PAL_COLORS 1
#define SRCCOPY     0x00CC0020UL
#define SRCPAINT    0x00EE0086UL
#define SRCAND      0x008800C6UL
#define SRCINVERT   0x00660046UL
#define NOTSRCCOPY  0x00330008UL
#define BLACKNESS   0x00000042UL
#define WHITENESS   0x00FF0062UL
#define TRANSPARENT 1
#define OPAQUE      2
#define MM_TEXT     1
#define PS_SOLID 0
#define PS_DASH  1
#define PS_DOT   2
#define PS_NULL  5
#define WHITE_PEN 6
#define BLACK_PEN 7
#define NULL_PEN  8
#define OEM_FIXED_FONT      10
#define ANSI_FIXED_FONT     11
#define ANSI_VAR_FONT       12
#define SYSTEM_FONT         13
#define DEFAULT_GUI_FONT    17
#define FW_DONTCARE   0
#define FW_THIN     100
#define FW_LIGHT    300
#define FW_NORMAL   400
#define FW_MEDIUM   500
#define FW_SEMIBOLD 600
#define FW_BOLD     700
#define FW_HEAVY    900
#define DEFAULT_CHARSET     1
#define ANSI_CHARSET        0
#define OUT_DEFAULT_PRECIS  0
#define CLIP_DEFAULT_PRECIS 0
#define DEFAULT_QUALITY     0
#define NONANTIALIASED_QUALITY 3
#define ANTIALIASED_QUALITY 4
#define DEFAULT_PITCH       0
#define FF_DONTCARE         0
#define OBJ_PEN    1
#define OBJ_BRUSH  2
#define OBJ_DC     3
#define OBJ_FONT   6
#define OBJ_BITMAP 7
#define OBJ_REGION 8
#define OBJ_MEMDC 10
#define HGDI_ERROR (reinterpret_cast<HGDIOBJ>(static_cast<intptr_t>(-1)))
#define CLR_INVALID 0xFFFFFFFFUL
#define GDI_ERROR   0xFFFFFFFFL
#define NULLREGION  1
#define SIMPLEREGION 2
#define COMPLEXREGION 3
#define DI_MASK    0x0001
#define DI_IMAGE   0x0002
#define DI_NORMAL  0x0003
#define DI_COMPAT  0x0004
#define DI_DEFAULTSIZE 0x0008
#ifndef COLOR_WINDOW
#define COLOR_SCROLLBAR 0
#define COLOR_BACKGROUND 1
#define COLOR_WINDOW 5
#define COLOR_WINDOWTEXT 8
#define COLOR_BTNFACE 15
#endif
#define DT_TOP        0x00000000
#define DT_LEFT       0x00000000
#define DT_CENTER     0x00000001
#define DT_RIGHT      0x00000002
#define DT_VCENTER    0x00000004
#define DT_BOTTOM     0x00000008
#define DT_WORDBREAK  0x00000010
#define DT_SINGLELINE 0x00000020
#define DT_EXPANDTABS 0x00000040
#define DT_TABSTOP    0x00000080
#define DT_NOCLIP     0x00000100
#define DT_EXTERNALLEADING 0x00000200
#define DT_CALCRECT   0x00000400
#define DT_NOPREFIX   0x00000800
#define DT_INTERNAL   0x00001000
#define DT_EDITCONTROL 0x00002000
#define DT_PATH_ELLIPSIS 0x00004000
#define DT_END_ELLIPSIS  0x00008000
#define DT_MODIFYSTRING  0x00010000
#define DT_RTLREADING    0x00020000
#define DT_WORD_ELLIPSIS 0x00040000

extern "C" {
HDC      CreateCompatibleDC(HDC dc);
BOOL     DeleteDC(HDC dc);
HBITMAP  CreateCompatibleBitmap(HDC dc, int width, int height);
HBITMAP  CreateDIBSection(HDC dc, const BITMAPINFO *info, UINT usage, void **bits, HANDLE section, DWORD offset);
HGDIOBJ  SelectObject(HDC dc, HGDIOBJ object);
int      GetObjectA(HGDIOBJ object, int size, LPVOID buffer);
DWORD    GetObjectType(HGDIOBJ object);
HFONT    CreateFontIndirectA(const LOGFONTA *font);
HPEN     CreatePen(int style, int width, COLORREF color);
HBRUSH   CreateSolidBrush(COLORREF color);
HRGN     CreateRectRgn(int left, int top, int right, int bottom);
int      SelectClipRgn(HDC dc, HRGN region);
COLORREF SetTextColor(HDC dc, COLORREF color);
COLORREF SetBkColor(HDC dc, COLORREF color);
int      SetBkMode(HDC dc, int mode);
int      SetMapMode(HDC dc, int mode);
BOOL     SetViewportOrgEx(HDC dc, int x, int y, LPPOINT previous);
BOOL     OffsetViewportOrgEx(HDC dc, int x, int y, LPPOINT previous);
BOOL     BitBlt(HDC dest, int x, int y, int width, int height, HDC source, int sourceX, int sourceY, DWORD rop);
BOOL     MoveToEx(HDC dc, int x, int y, LPPOINT previous);
BOOL     LineTo(HDC dc, int x, int y);
COLORREF SetPixel(HDC dc, int x, int y, COLORREF color);
BOOL     TextOutA(HDC dc, int x, int y, LPCSTR text, int count);
BOOL     GetTextExtentPoint32A(HDC dc, LPCSTR text, int count, LPSIZE size);
int      DrawTextA(HDC dc, LPCSTR text, int count, LPRECT rect, UINT format);
int      DrawTextExA(HDC dc, LPSTR text, int count, LPRECT rect, UINT format, LPDRAWTEXTPARAMS params);
int      FillRect(HDC dc, const RECT *rect, HBRUSH brush);
int      FrameRect(HDC dc, const RECT *rect, HBRUSH brush);
BOOL     InvertRect(HDC dc, const RECT *rect);
BOOL     DrawIconEx(HDC dc, int x, int y, HICON icon, int width, int height, UINT step, HBRUSH flickerFreeBrush, UINT flags);
BOOL     GdiFlush();
int      MulDiv(int number, int numerator, int denominator);
int      LoadStringA(HINSTANCE instance, UINT id, LPSTR buffer, int bufferMax);
HACCEL   LoadAcceleratorsA(HINSTANCE instance, LPCSTR name);
int      TranslateAcceleratorA(HWND window, HACCEL table, LPMSG message);
INT_PTR  DialogBoxParamA(HINSTANCE instance, LPCSTR templateName, HWND parent, DLGPROC proc, LPARAM init);
BOOL     EndDialog(HWND dialog, INT_PTR result);
}
#define GetObject GetObjectA
#define CreateFontIndirect CreateFontIndirectA
#define TextOut TextOutA
#define GetTextExtentPoint32 GetTextExtentPoint32A
#define DrawText DrawTextA
#define DrawTextEx DrawTextExA
#define LoadString LoadStringA
#define LoadAccelerators LoadAcceleratorsA
#define TranslateAccelerator TranslateAcceleratorA
#define DialogBoxParam DialogBoxParamA
#define DialogBoxA(i, t, p, f) DialogBoxParamA(i, t, p, f, 0)
#define DialogBox DialogBoxA

// ======================================================================
// Additions for the client libraries (2026-12-21, client-libs requests)

// windef.h
#ifndef far
#define far
#define near
#endif
#ifndef FAR
#define FAR
#define NEAR
#endif

// winbase.h: standard handles, file types, OpenFile
#define STD_INPUT_HANDLE  ((DWORD)-10)
#define STD_OUTPUT_HANDLE ((DWORD)-11)
#define STD_ERROR_HANDLE  ((DWORD)-12)
#define FILE_TYPE_UNKNOWN 0x0000
#define FILE_TYPE_DISK    0x0001
#define FILE_TYPE_CHAR    0x0002
#define FILE_TYPE_PIPE    0x0003
#define FILE_TYPE_REMOTE  0x8000
#define OFS_MAXPATHNAME 128
typedef struct _OFSTRUCT
{
	BYTE cBytes;
	BYTE fFixedDisk;
	WORD nErrCode;
	WORD Reserved1;
	WORD Reserved2;
	CHAR szPathName[OFS_MAXPATHNAME];
} OFSTRUCT, *LPOFSTRUCT, *POFSTRUCT;
#define HFILE_ERROR ((HFILE)-1)
#define OF_READ             0x00000000
#define OF_WRITE            0x00000001
#define OF_READWRITE        0x00000002
#define OF_SHARE_COMPAT     0x00000000
#define OF_SHARE_EXCLUSIVE  0x00000010
#define OF_SHARE_DENY_WRITE 0x00000020
#define OF_SHARE_DENY_READ  0x00000030
#define OF_SHARE_DENY_NONE  0x00000040
#define OF_PARSE            0x00000100
#define OF_DELETE           0x00000200
#define OF_VERIFY           0x00000400
#define OF_CANCEL           0x00000800
#define OF_CREATE           0x00001000
#define OF_PROMPT           0x00002000
#define OF_EXIST            0x00004000
#define OF_REOPEN           0x00008000

// time zones
typedef struct _TIME_ZONE_INFORMATION
{
	LONG       Bias;
	WCHAR      StandardName[32];
	SYSTEMTIME StandardDate;
	LONG       StandardBias;
	WCHAR      DaylightName[32];
	SYSTEMTIME DaylightDate;
	LONG       DaylightBias;
} TIME_ZONE_INFORMATION, *PTIME_ZONE_INFORMATION, *LPTIME_ZONE_INFORMATION;
#define TIME_ZONE_ID_INVALID  ((DWORD)0xFFFFFFFF)
#define TIME_ZONE_ID_UNKNOWN  0
#define TIME_ZONE_ID_STANDARD 1
#define TIME_ZONE_ID_DAYLIGHT 2

// libloaderapi.h
#define DONT_RESOLVE_DLL_REFERENCES   0x00000001
#define LOAD_LIBRARY_AS_DATAFILE      0x00000002
#define LOAD_WITH_ALTERED_SEARCH_PATH 0x00000008

// memoryapi.h / heapapi.h
#define PAGE_NOACCESS          0x01
#define PAGE_READONLY          0x02
#define PAGE_READWRITE         0x04
#define PAGE_WRITECOPY         0x08
#define SEC_IMAGE              0x01000000
#define SEC_RESERVE            0x04000000
#define SEC_COMMIT             0x08000000
#define FILE_MAP_COPY          0x0001
#define FILE_MAP_WRITE         0x0002
#define FILE_MAP_READ          0x0004
#define FILE_MAP_ALL_ACCESS    0x000F001F
#define HEAP_NO_SERIALIZE          0x00000001
#define HEAP_GENERATE_EXCEPTIONS   0x00000004
#define HEAP_ZERO_MEMORY           0x00000008
#define HEAP_REALLOC_IN_PLACE_ONLY 0x00000010

// winnls.h
#define NORM_IGNORECASE     0x00000001
#define NORM_IGNORENONSPACE 0x00000002
#define NORM_IGNORESYMBOLS  0x00000004
#define NORM_IGNOREKANATYPE 0x00010000
#define NORM_IGNOREWIDTH    0x00020000
#define SORT_STRINGSORT     0x00001000
#define CSTR_LESS_THAN      1
#define CSTR_EQUAL          2
#define CSTR_GREATER_THAN   3
#define SORT_DEFAULT        0x0
#define MAKELCID(lgid, srtid) ((DWORD)((((DWORD)((WORD)(srtid))) << 16) | ((DWORD)((WORD)(lgid)))))
#define LANGIDFROMLCID(lcid)  ((WORD)(lcid))
#define SORTIDFROMLCID(lcid)  ((WORD)((((DWORD)(lcid)) >> 16) & 0xf))
#ifndef LANG_CHINESE
#define LANG_CHINESE                0x04
#define LANG_JAPANESE               0x11
#define LANG_KOREAN                 0x12
#define SUBLANG_ENGLISH_US          0x01
#define SUBLANG_CHINESE_TRADITIONAL 0x01
#define SUBLANG_CHINESE_SIMPLIFIED  0x02
#define SUBLANG_KOREAN              0x01
#define SUBLANG_JAPANESE_JAPAN      0x01
#endif
#define LOCALE_SYSTEM_DEFAULT  0x0800
#define LOCALE_USER_DEFAULT    0x0400
#define LOCALE_INVARIANT       0x007f

// winuser.h
typedef struct tagWINDOWINFO
{
	DWORD cbSize;
	RECT  rcWindow;
	RECT  rcClient;
	DWORD dwStyle;
	DWORD dwExStyle;
	DWORD dwWindowStatus;
	UINT  cxWindowBorders;
	UINT  cyWindowBorders;
	ATOM  atomWindowType;
	WORD  wCreatorVersion;
} WINDOWINFO, *PWINDOWINFO, *LPWINDOWINFO;
#define WS_ACTIVECAPTION 0x0001
#ifndef SM_CXMINTRACK
#define SM_CXMINTRACK 34
#define SM_CYMINTRACK 35
#endif
#define KEYEVENTF_EXTENDEDKEY 0x0001
#define KEYEVENTF_KEYUP       0x0002
#define KEYEVENTF_UNICODE     0x0004
#define KEYEVENTF_SCANCODE    0x0008

// winreg.h: RegGetValue
#define RRF_RT_REG_NONE      0x00000001
#define RRF_RT_REG_SZ        0x00000002
#define RRF_RT_REG_EXPAND_SZ 0x00000004
#define RRF_RT_REG_BINARY    0x00000008
#define RRF_RT_REG_DWORD     0x00000010
#define RRF_RT_REG_MULTI_SZ  0x00000020
#define RRF_RT_REG_QWORD     0x00000040
#define RRF_RT_DWORD         (RRF_RT_REG_BINARY | RRF_RT_REG_DWORD)
#define RRF_RT_QWORD         (RRF_RT_REG_BINARY | RRF_RT_REG_QWORD)
#define RRF_RT_ANY           0x0000ffff
#define RRF_NOEXPAND         0x10000000
#define RRF_ZEROONFAILURE    0x20000000
#ifndef ERROR_MAPPED_ALIGNMENT
#define ERROR_MAPPED_ALIGNMENT 1132
#endif
#ifndef ERROR_INVALID_ADDRESS
#define ERROR_INVALID_ADDRESS 487
#endif
#ifndef ERROR_FILE_INVALID
#define ERROR_FILE_INVALID 1006
#endif
#ifndef ERROR_UNSUPPORTED_TYPE
#define ERROR_UNSUPPORTED_TYPE 1630
#endif
#ifndef ERROR_INVALID_FLAGS
#define ERROR_INVALID_FLAGS 1004
#endif
#ifndef ERROR_NOT_ENOUGH_MEMORY
#define ERROR_NOT_ENOUGH_MEMORY 8
#endif

// winver.h
typedef struct tagVS_FIXEDFILEINFO
{
	DWORD dwSignature;
	DWORD dwStrucVersion;
	DWORD dwFileVersionMS;
	DWORD dwFileVersionLS;
	DWORD dwProductVersionMS;
	DWORD dwProductVersionLS;
	DWORD dwFileFlagsMask;
	DWORD dwFileFlags;
	DWORD dwFileOS;
	DWORD dwFileType;
	DWORD dwFileSubtype;
	DWORD dwFileDateMS;
	DWORD dwFileDateLS;
} VS_FIXEDFILEINFO;
#define VS_FFI_SIGNATURE     0xFEEF04BDL
#define VS_FFI_STRUCVERSION  0x00010000L
#define VS_FFI_FILEFLAGSMASK 0x0000003FL
#define VS_FF_DEBUG          0x00000001L
#define VS_FF_PRERELEASE     0x00000002L
#define VS_FF_PATCHED        0x00000004L
#define VS_FF_PRIVATEBUILD   0x00000008L
#define VS_FF_INFOINFERRED   0x00000010L
#define VS_FF_SPECIALBUILD   0x00000020L
#define VOS_NT_WINDOWS32     0x00040004L
#define VFT_UNKNOWN          0x00000000L
#define VFT_APP              0x00000001L
#define VFT_DLL              0x00000002L
#define VS_VERSION_INFO      1
#define VS_FILE_INFO         MAKEINTRESOURCE(16)

// imm.h
#define GCS_COMPREADSTR      0x0001
#define GCS_COMPREADATTR     0x0002
#define GCS_COMPREADCLAUSE   0x0004
#define GCS_COMPSTR          0x0008
#define GCS_COMPATTR         0x0010
#define GCS_COMPCLAUSE       0x0020
#define GCS_CURSORPOS        0x0080
#define GCS_DELTASTART       0x0100
#define GCS_RESULTREADSTR    0x0200
#define GCS_RESULTREADCLAUSE 0x0400
#define GCS_RESULTSTR        0x0800
#define GCS_RESULTCLAUSE     0x1000
#define CS_INSERTCHAR        0x2000
#define CS_NOMOVECARET       0x4000
#define SCS_SETSTR           (GCS_COMPREADSTR | GCS_COMPSTR)
#define SCS_CHANGEATTR       (GCS_COMPREADATTR | GCS_COMPATTR)
#define SCS_CHANGECLAUSE     (GCS_COMPREADCLAUSE | GCS_COMPCLAUSE)
#define NI_OPENCANDIDATE     0x0010
#define NI_CLOSECANDIDATE    0x0011
#define NI_SELECTCANDIDATESTR 0x0012
#define NI_CHANGECANDIDATELIST 0x0013
#define NI_FINALIZECONVERSIONRESULT 0x0014
#define NI_COMPOSITIONSTR    0x0015
#define NI_SETCANDIDATE_PAGESTART 0x0016
#define NI_SETCANDIDATE_PAGESIZE  0x0017
#define CPS_COMPLETE         0x0001
#define CPS_CONVERT          0x0002
#define CPS_REVERT           0x0003
#define CPS_CANCEL           0x0004
#define IMN_CLOSESTATUSWINDOW    0x0001
#define IMN_OPENSTATUSWINDOW     0x0002
#define IMN_CHANGECANDIDATE      0x0003
#define IMN_CLOSECANDIDATE       0x0004
#define IMN_OPENCANDIDATE        0x0005
#define IMN_SETCONVERSIONMODE    0x0006
#define IMN_SETSENTENCEMODE      0x0007
#define IMN_SETOPENSTATUS        0x0008
#define IMN_SETCANDIDATEPOS      0x0009
#define IMN_SETCOMPOSITIONFONT   0x000A
#define IMN_SETCOMPOSITIONWINDOW 0x000B
#define IMN_SETSTATUSWINDOWPOS   0x000C
#define IMN_GUIDELINE            0x000D
#define IMN_PRIVATE              0x000E
#define ATTR_INPUT               0x00
#define ATTR_TARGET_CONVERTED    0x01
#define ATTR_CONVERTED           0x02
#define ATTR_TARGET_NOTCONVERTED 0x03
#define ATTR_INPUT_ERROR         0x04
#define ATTR_FIXEDCONVERTED      0x05
#define IME_CMODE_ALPHANUMERIC   0x0000
#define IME_CMODE_NATIVE         0x0001
#define IME_CMODE_CHINESE        IME_CMODE_NATIVE
#define IME_CMODE_HANGUL         IME_CMODE_NATIVE
#define IME_CMODE_JAPANESE       IME_CMODE_NATIVE
#define IME_CMODE_KATAKANA       0x0002
#define IME_CMODE_LANGUAGE       0x0003
#define IME_CMODE_FULLSHAPE      0x0008
#define IME_CMODE_ROMAN          0x0010
#define IME_SMODE_NONE           0x0000
#define ISC_SHOWUICANDIDATEWINDOW     0x00000001
#define ISC_SHOWUICOMPOSITIONWINDOW   0x80000000
#define ISC_SHOWUIGUIDELINE           0x40000000
#define ISC_SHOWUIALLCANDIDATEWINDOW  0x0000000F
#define ISC_SHOWUIALL                 0xC000000F
#define IGP_PROPERTY   0x00000004
#define IGP_CONVERSION 0x00000008
#define IGP_SENTENCE   0x0000000c
#define IGP_UI         0x00000010
#define IME_PROP_AT_CARET        0x00010000
#define IME_PROP_SPECIAL_UI      0x00020000
#define IME_PROP_UNICODE         0x00080000
#define CFS_DEFAULT        0x0000
#define CFS_RECT           0x0001
#define CFS_POINT          0x0002
#define CFS_FORCE_POSITION 0x0020
#define CFS_CANDIDATEPOS   0x0040
#define CFS_EXCLUDE        0x0080
typedef struct tagCANDIDATELIST
{
	DWORD dwSize;
	DWORD dwStyle;
	DWORD dwCount;
	DWORD dwSelection;
	DWORD dwPageStart;
	DWORD dwPageSize;
	DWORD dwOffset[1];
} CANDIDATELIST, *PCANDIDATELIST, *NPCANDIDATELIST, *LPCANDIDATELIST;
#define IME_CAND_UNKNOWN 0x0000
#define IME_CAND_READ    0x0001
#define IME_CAND_CODE    0x0002
#define IME_CAND_MEANING 0x0003
#define IME_CAND_RADICAL 0x0004
#define IME_CAND_STROKE  0x0005
typedef struct tagCOMPOSITIONFORM { DWORD dwStyle; POINT ptCurrentPos; RECT rcArea; } COMPOSITIONFORM, *PCOMPOSITIONFORM, *LPCOMPOSITIONFORM;
typedef struct tagCANDIDATEFORM { DWORD dwIndex; DWORD dwStyle; POINT ptCurrentPos; RECT rcArea; } CANDIDATEFORM, *PCANDIDATEFORM, *LPCANDIDATEFORM;

extern "C"
{
	HANDLE  GetStdHandle(DWORD stdHandle);
	DWORD   GetFileType(HANDLE file);
	HFILE   OpenFile(LPCSTR fileName, LPOFSTRUCT reOpenBuff, UINT style);
	DWORD   GetTimeZoneInformation(LPTIME_ZONE_INFORMATION info);
	HMODULE LoadLibraryExA(LPCSTR fileName, HANDLE file, DWORD flags);
	HANDLE  CreateFileMappingA(HANDLE file, LPSECURITY_ATTRIBUTES attributes, DWORD protect, DWORD maximumSizeHigh, DWORD maximumSizeLow, LPCSTR name);
	LPVOID  MapViewOfFile(HANDLE mapping, DWORD desiredAccess, DWORD offsetHigh, DWORD offsetLow, SIZE_T bytes);
	BOOL    UnmapViewOfFile(LPCVOID baseAddress);
	HANDLE  GetProcessHeap();
	LPVOID  HeapAlloc(HANDLE heap, DWORD flags, SIZE_T bytes);
	LPVOID  HeapReAlloc(HANDLE heap, DWORD flags, LPVOID memory, SIZE_T bytes);
	BOOL    HeapFree(HANDLE heap, DWORD flags, LPVOID memory);
	SIZE_T  HeapSize(HANDLE heap, DWORD flags, LPCVOID memory);
	UINT    GetSystemDirectoryA(LPSTR buffer, UINT size);
	UINT    GetWindowsDirectoryA(LPSTR buffer, UINT size);
	int     CompareStringA(LCID locale, DWORD flags, LPCSTR string1, int count1, LPCSTR string2, int count2);
	LPSTR   CharNextA(LPCSTR current);
	LPSTR   CharPrevA(LPCSTR start, LPCSTR current);
	int     wsprintfA(LPSTR buffer, LPCSTR format, ...);
	int     wvsprintfA(LPSTR buffer, LPCSTR format, va_list args);
	BOOL    GetWindowInfo(HWND hwnd, PWINDOWINFO info);
	int     GetClassNameA(HWND hwnd, LPSTR className, int maxCount);
	void    keybd_event(BYTE vk, BYTE scan, DWORD flags, ULONG_PTR extraInfo);
	LONG    RegGetValueA(HKEY key, LPCSTR subKey, LPCSTR value, DWORD flags, LPDWORD type, PVOID data, LPDWORD dataSize);
	UINT    GetCaretBlinkTime();
}
#define CreateFileMapping   CreateFileMappingA
#define LoadLibraryEx       LoadLibraryExA
#define GetSystemDirectory  GetSystemDirectoryA
#define GetWindowsDirectory GetWindowsDirectoryA
#define CompareString       CompareStringA
#define CharNext            CharNextA
#define CharPrev            CharPrevA
#define wsprintf            wsprintfA
#define wvsprintf           wvsprintfA
#define GetClassName        GetClassNameA
#define RegGetValue         RegGetValueA

// imm32 inside the browser: LoadLibrary("...\\imm32.dll") returns a module
// whose GetProcAddress asks this function (clientUserInterface WasmImm32.cpp).
extern "C" FARPROC swg_imm32_get_proc(const char *name);

// ======================================================================
// Browser seam (exports for the page and other platform owners; C linkage)

extern "C"
{
	// Window state the page/other owners can read (main-thread safe).
	HWND swg_win32_main_window();
	// The current ClipCursor rectangle (screen coordinates); returns 0 if none.
	int  swg_win32_get_clip_cursor(int *left, int *top, int *right, int *bottom);
}

// ======================================================================

#endif
