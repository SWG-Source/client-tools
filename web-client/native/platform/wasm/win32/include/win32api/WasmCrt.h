// ======================================================================
// WasmCrt.h - MSVC CRT names the client uses
// MSVC x64 semantics; implemented in sharedFoundation/src/linux/WasmCrt.cpp.
// Paths may be Win32 (Z:\..., backslashes) or POSIX; they go through the
// same path mapping as CreateFileA.
// ======================================================================
#ifndef INCLUDED_WasmCrt_H
#define INCLUDED_WasmCrt_H

#include <stdio.h>
#include <stddef.h>
#include <sys/types.h>
#include <sys/stat.h>   // musl: st_atime etc. are macros for st_atim.tv_sec (used by struct _stat below)

#include "WasmCrtNames.h"   // _MAX_PATH, _fileno, _isnan, _hypot, _strlwr, ...

// sys/stat.h (MSVC values equal the POSIX octal ones)
#define _S_IFMT   0xF000
#define _S_IFDIR  0x4000
#define _S_IFCHR  0x2000
#define _S_IFIFO  0x1000
#define _S_IFREG  0x8000
#define _S_IREAD  0x0100
#define _S_IWRITE 0x0080
#define _S_IEXEC  0x0040

// fcntl.h. The _O_ names carry the same bits as musl's O_ names, because
// source written for MSVC passes either spelling to _open (MemoryManager.cpp
// passes O_CREAT | O_TRUNC | O_WRONLY, which MSVC's fcntl.h defines as the
// _O_ values). The numbers differ from MSVC's; only the meaning crosses a
// boundary. _O_TEXT/_O_BINARY/hints use bits musl does not define.
#include <fcntl.h>
#define _O_RDONLY     O_RDONLY
#define _O_WRONLY     O_WRONLY
#define _O_RDWR       O_RDWR
#define _O_APPEND     O_APPEND
#define _O_CREAT      O_CREAT
#define _O_TRUNC      O_TRUNC
#define _O_EXCL       O_EXCL
#define _O_NOINHERIT  O_CLOEXEC
#define _O_TEXT       0x20000000
#define _O_BINARY     0x10000000
#define _O_SEQUENTIAL 0x04000000
#define _O_RANDOM     0x08000000
#define _O_SHORT_LIVED 0x01000000
#define _O_TEMPORARY  0x02000000
#define O_BINARY      _O_BINARY
#define O_TEXT        _O_TEXT
#define O_RAW         _O_BINARY

#ifdef __cplusplus
extern "C" {
#endif

// struct _stat as MSVC x64 (_stat64i32): 32-bit st_size, 64-bit times.
// The time members are spelled through musl's st_atime/st_mtime/st_ctime
// macros, so fileInfo.st_mtime works as in MSVC source.
struct _swg_time64 { long long tv_sec; };
struct _stat
{
	unsigned int   st_dev;
	unsigned short st_ino;
	unsigned short st_mode;
	short          st_nlink;
	short          st_uid;
	short          st_gid;
	unsigned int   st_rdev;
#if defined(__wasm64__)
	int            st_size;   // _off_t: a 32-bit long on x64 (LLP64)
#else
	long           st_size;
#endif
	struct _swg_time64 st_atim;
	struct _swg_time64 st_mtim;
	struct _swg_time64 st_ctim;
};

int    _stat(const char *path, struct _stat *buffer);
int    _fstat(int fd, struct _stat *buffer);
int    _access(const char *path, int mode);
int    _chmod(const char *path, int pmode);
int    _unlink(const char *path);
int    _creat(const char *path, int pmode);
long   _filelength(int fd);
int    _open(const char *path, int oflag, ...);
int    _read(int fd, void *buffer, unsigned int count);
int    _write(int fd, const void *buffer, unsigned int count);
int    _close(int fd);
long   _lseek(int fd, long offset, int origin);
long   _tell(int fd);
int    _eof(int fd);

#ifdef __cplusplus
}
#endif

#endif
