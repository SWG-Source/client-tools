// ======================================================================
// WasmCrtPath.cpp - Windows path rules for the CRT's POSIX-spelled file entry points.
//
// On native Windows every CRT file function (fopen, freopen, remove, rename, open/_open, access/_access, unlink,
// mkdir, rmdir) goes through the Win32 path layer, where '\' and '/' both separate: fopen("a\\b") opens a/b.
// musl takes '\' as an ordinary name character, so without this a native-code fopen("a\\b") would create a file
// literally named "a\b". The MSVC-spelled names (_open, _access, _unlink, _stat ...) already map their path in
// WasmCrt.cpp; these wrappers give the POSIX-spelled ones the same mapping through the one shared helper that
// CreateFile and _stat use, swg_win32_path_to_unix (Win32Kernel.cpp: '\' -> '/', repeated separators collapsed,
// C: -> /drive_c, Z: -> /, another letter X: -> /drive_x when the page mounted it, else refused). '..' keeps its ordinary meaning, as on Windows; nothing here
// adds a new way out of a directory.
//
// Bound at link time with -Wl,--wrap=<name> (flags.sh SWG_CRT_WRAP). This TU holds only the __wrap_ definitions,
// so an archive member is pulled (and __real_ referenced) only by a link that wraps; links without the flag are
// unchanged. Test: app/tests/crtpath_test.cpp.
// ======================================================================

#include <dirent.h>
#include <errno.h>
#include <pthread.h>
#include <string.h>
#include <fcntl.h>
#include <limits.h>
#include <stdarg.h>
#include <stdio.h>
#include <sys/stat.h>
#include <unistd.h>

extern "C" int swg_win32_path_to_unix(const char *win32Path, char *unixPath, int unixPathSize);

extern "C"
{
	FILE *__real_fopen(const char *name, const char *mode);
	FILE *__real_freopen(const char *name, const char *mode, FILE *stream);
	int   __real_fflush(FILE *stream);
	int   __real_remove(const char *name);
	int   __real_rename(const char *from, const char *to);
	int   __real_open(const char *name, int flags, ...);
	int   __real_access(const char *name, int mode);
	int   __real_unlink(const char *name);
	int   __real_mkdir(const char *name, mode_t mode);
	int   __real_rmdir(const char *name);
}

namespace
{
	// Same contract as WasmCrt.cpp mapPath: NULL -> EINVAL, "" or an unmappable path -> ENOENT.
	bool crtPath(const char *path, char *out, int size)
	{
		if (!path) { errno = EINVAL; return false; }
		if (!*path) { errno = ENOENT; return false; }
		if (!swg_win32_path_to_unix(path, out, size)) { errno = ENOENT; return false; }
		return true;
	}
}

// ----------------------------------------------------------------------
// FILES-20 (Claude FILES lane proposal, 2026-12-21): MSVC text mode. msvcr120 opens a stream in text mode unless the
// mode has 'b' (_fmode is never changed by the client): writes turn '\n' into "\r\n", reads turn "\r\n" into '\n'
// and stop at Ctrl-Z (0x1A). musl has no text mode, so chat logs, DataDrivenPage and IndentedFileWriter output were
// LF-only and "rt" readers kept the '\r'. A text-mode fopen now returns a musl cookie stream over the real (binary)
// stream: unbuffered itself, so ftell/fseek are the real stream's physical offsets (as MSVC's text-mode ftell).
// R2-FILES-02: each write is translated into the real stream's buffer, which is msvcr120's 4096 bytes (_INTERNAL_BUFSIZ);
// it reaches the file when that fills and at fflush, fseek, fclose and exit, as natively. (Flushing every write made each
// fprintf a blocking call proxied to the browser's main thread.) The cookie stream itself never holds bytes, so musl's
// fflush would not reach the real one: __wrap_fflush does.
// _fileno on a cookie stream (musl returns -1) answers the real stream's descriptor (swg_crt_text_fileno), so
// _filelength(_fileno(fp)) in ChatLogManager still works. freopen keeps binary semantics (not used in text mode).
namespace
{
	struct TextStream { FILE *real; FILE *self; TextStream *next; char buffer[4096 + 8]; };   // + musl's 8 ungetc bytes
	pthread_mutex_t s_textLock = PTHREAD_MUTEX_INITIALIZER;
	TextStream *s_text;

	ssize_t textRead(void *c, char *buf, size_t n)
	{
		FILE *const f = static_cast<TextStream *>(c)->real;
		size_t o = 0;
		while (o < n) {
			int ch = getc(f);
			if (ch == EOF) break;
			if (ch == 0x1A) { ungetc(ch, f); break; }   // Ctrl-Z: end of file in text mode, and it stays there
			if (ch == '\r') {
				int const next = getc(f);
				if (next == '\n') ch = '\n';
				else if (next != EOF) ungetc(next, f);
			}
			buf[o++] = static_cast<char>(ch);
		}
		return ferror(f) && !o ? -1 : static_cast<ssize_t>(o);
	}
	ssize_t textWrite(void *c, const char *buf, size_t n)
	{
		FILE *const f = static_cast<TextStream *>(c)->real;
		char out[1024];
		size_t done = 0;
		while (done < n) {
			size_t o = 0, used = 0;
			while (done + used < n && o + 2 <= sizeof(out)) {
				char const ch = buf[done + used++];
				if (ch == '\n') out[o++] = '\r';
				out[o++] = ch;
			}
			if (fwrite(out, 1, o, f) != o) return done ? static_cast<ssize_t>(done) : -1;
			done += used;
		}
		return static_cast<ssize_t>(done);   // buffered, as MSVC; a write error shows at the flush, fclose or next write
	}
	int textSeek(void *c, off_t *offset, int whence)
	{
		FILE *const f = static_cast<TextStream *>(c)->real;
		if (fseeko(f, *offset, whence) != 0) return -1;
		*offset = ftello(f);
		return *offset < 0 ? -1 : 0;
	}
	int textClose(void *c)
	{
		TextStream *const t = static_cast<TextStream *>(c);
		pthread_mutex_lock(&s_textLock);
		for (TextStream **p = &s_text; *p; p = &(*p)->next) if (*p == t) { *p = t->next; break; }
		pthread_mutex_unlock(&s_textLock);
		int const rc = fclose(t->real);
		delete t;
		return rc;
	}
	FILE *textOpen(FILE *real, const char *mode)
	{
		if (!real) return 0;
		TextStream *const t = new TextStream();
		t->real = real;
		setvbuf(real, t->buffer, _IOFBF, sizeof(t->buffer));   // before any I/O on it
		cookie_io_functions_t const io = { textRead, textWrite, textSeek, textClose };
		FILE *const self = fopencookie(t, mode, io);
		if (!self) return real;   // no wrapper: binary semantics, as before (t keeps the buffer the stream now uses)
		setvbuf(self, 0, _IONBF, 0);
		t->self = self;
		pthread_mutex_lock(&s_textLock);
		t->next = s_text; s_text = t;
		pthread_mutex_unlock(&s_textLock);
		return self;
	}
	bool textMode(const char *mode) { return mode && !strchr(mode, 'b'); }
}

// The descriptor behind a text-mode stream, or -1 if stream is not one (WasmCrt.cpp _fileno).
extern "C" int swg_crt_text_fileno(FILE *stream)
{
	int fd = -1;
	pthread_mutex_lock(&s_textLock);
	for (TextStream *t = s_text; t; t = t->next) if (t->self == stream) { fd = fileno(t->real); break; }
	pthread_mutex_unlock(&s_textLock);
	return fd;
}

// A text-mode stream's bytes wait in its real stream. fflush(NULL) needs nothing: the real streams are on musl's list.
extern "C" int __wrap_fflush(FILE *stream)
{
	FILE *real = 0;
	if (stream)
	{
		pthread_mutex_lock(&s_textLock);
		for (TextStream *t = s_text; t; t = t->next) if (t->self == stream) { real = t->real; break; }
		pthread_mutex_unlock(&s_textLock);
	}
	return __real_fflush(real ? real : stream);
}

// msvcr120 _fsopen: an empty name is an invalid parameter (EINVAL), not a missing file.
extern "C" FILE *__wrap_fopen(const char *name, const char *mode)
{
	if (name && !*name) { errno = EINVAL; return 0; }
	char p[PATH_MAX];
	if (!crtPath(name, p, sizeof(p))) return 0;
	if (textMode(mode)) {
		// The real stream is binary; 't' is not a musl mode character.
		char binary[16]; size_t o = 0;
		for (const char *m = mode; *m && o + 2 < sizeof(binary); ++m) if (*m != 't') binary[o++] = *m;
		binary[o++] = 'b'; binary[o] = 0;
		return textOpen(__real_fopen(p, binary), mode);
	}
	return __real_fopen(p, mode);
}

extern "C" FILE *__wrap_freopen(const char *name, const char *mode, FILE *stream)
{
	if (!name) return __real_freopen(0, mode, stream);   // mode change of the same file
	if (!*name) { errno = EINVAL; return 0; }
	char p[PATH_MAX];
	if (!crtPath(name, p, sizeof(p))) return 0;
	return __real_freopen(p, mode, stream);
}

extern "C" int __wrap_remove(const char *name)
{
	char p[PATH_MAX];
	if (!crtPath(name, p, sizeof(p))) return -1;
	return __real_remove(p);
}

extern "C" int __wrap_rename(const char *from, const char *to)
{
	char a[PATH_MAX], b[PATH_MAX];
	if (!crtPath(from, a, sizeof(a)) || !crtPath(to, b, sizeof(b))) return -1;
	return __real_rename(a, b);
}

extern "C" int __wrap_open(const char *name, int flags, ...)
{
	mode_t mode = 0;
	// O_TMPFILE includes O_DIRECTORY: test the whole value, or open(dir, O_DIRECTORY) (musl opendir) would read a missing mode.
	if ((flags & O_CREAT) || (flags & O_TMPFILE) == O_TMPFILE) { va_list a; va_start(a, flags); mode = static_cast<mode_t>(va_arg(a, int)); va_end(a); }
	char p[PATH_MAX];
	if (!crtPath(name, p, sizeof(p))) return -1;
	return __real_open(p, flags, mode);
}

extern "C" int __wrap_access(const char *name, int mode)
{
	char p[PATH_MAX];
	if (!crtPath(name, p, sizeof(p))) return -1;
	return __real_access(p, mode);
}

extern "C" int __wrap_unlink(const char *name)
{
	char p[PATH_MAX];
	if (!crtPath(name, p, sizeof(p))) return -1;
	return __real_unlink(p);
}

extern "C" int __wrap_mkdir(const char *name, mode_t mode)
{
	char p[PATH_MAX];
	if (!crtPath(name, p, sizeof(p))) return -1;
	return __real_mkdir(p, mode);
}

extern "C" int __wrap_rmdir(const char *name)
{
	char p[PATH_MAX];
	if (!crtPath(name, p, sizeof(p))) return -1;
	return __real_rmdir(p);
}
