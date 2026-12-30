// ======================================================================
//
// OsNewDel.h  (Linux/Emscripten platform layer for the WASM port)
//
// Ported from the SOE 2002 Linux OsNewDel.h (swg-december-2011 initial
// commit 459fb9744). Declarations are unchanged, including the dynamic
// exception specifications (the build is C++14, where they are legal);
// the vendored STLport's stl/_alloc.c redeclares the MM_notALeak overload
// with the same throw(std::bad_alloc) on non-Win32 platforms.
//
// ======================================================================

#ifndef INCLUDED_OsNewDel_H
#define INCLUDED_OsNewDel_H

#include <new>
#include <cstddef>

// ======================================================================

enum MemoryManagerNotALeak
{
	MM_notALeak
};

void *operator new(size_t size, MemoryManagerNotALeak) throw(std::bad_alloc);
void *operator new(size_t size) throw(std::bad_alloc);
void *operator new[](size_t size) throw(std::bad_alloc);
void *operator new(size_t size, char const *file, int line) throw(std::bad_alloc);
void *operator new[](size_t size, char const *file, int line) throw(std::bad_alloc);

void operator delete(void *pointer) throw();
void operator delete[](void *pointer) throw();
void operator delete(void *pointer, char const *file, int line) throw();
void operator delete[](void *pointer, char const *file, int line) throw();

// Placement new/delete come from <new> on this platform (the Win32 header
// defines them itself only because MSVC's <new> guard __PLACEMENT_NEW_INLINE
// may not have been seen).

// ======================================================================

#endif // INCLUDED_OsNewDel_H
