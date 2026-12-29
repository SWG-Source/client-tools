// ======================================================================
//
// Direct3d9_ShaderCache.h
// Persistent content-hashed disk cache for compiled DXBC shader bytecode.
//
// ======================================================================

#ifndef INCLUDED_Direct3d9_ShaderCache_H
#define INCLUDED_Direct3d9_ShaderCache_H

#ifdef VSPS

// ======================================================================

#include <stddef.h>
#include <vector>

// ======================================================================

class Direct3d9_ShaderCache
{
public:

	struct Macro
	{
		char const * name;
		char const * definition;
	};

	struct CacheKey
	{
		uint64 sourceHash;
		uint64 definesHash;
		uint32 compilerFlags;
		char   profile[24];
	};

	enum
	{
		cms_cacheVersion = 1,
		cms_maxBytecodeSize = 16 * 1024 * 1024
	};

public:

	static void   install();
	static void   remove();

	static void   setCacheDirectory(char const * directory);
	static char const * getCacheDirectory();

	static uint64 fnv1a64(void const * data, size_t size, uint64 seed = 14695981039346656037ULL);
	static uint64 hashString(char const * str, uint64 seed = 14695981039346656037ULL);
	static uint64 hashMacro(char const * name, char const * definition, uint64 seed);
	static uint64 hashMacros(Macro const * macros, uint64 seed = 14695981039346656037ULL);

	static CacheKey makeKey(
		void const * sourceData,
		size_t       sourceSize,
		char const * profile,
		uint64       definesHash,
		uint32       compilerFlags
	);

	static bool   load(CacheKey const & key, std::vector<uint8> & outBytecode);
	static bool   store(CacheKey const & key, void const * bytecode, size_t bytecodeSize);

	static long   getHitCount();
	static long   getMissCount();
	static long   getWriteCount();

private:

	Direct3d9_ShaderCache();
	Direct3d9_ShaderCache(Direct3d9_ShaderCache const &);
	Direct3d9_ShaderCache & operator =(Direct3d9_ShaderCache const &);
};

// ======================================================================

#endif
#endif
