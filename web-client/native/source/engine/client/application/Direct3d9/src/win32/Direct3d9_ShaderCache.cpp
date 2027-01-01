// ======================================================================
//
// Direct3d9_ShaderCache.cpp
// Persistent content-hashed disk cache for compiled DXBC shader bytecode.
//
// ======================================================================

#include "FirstDirect3d9.h"
#include "Direct3d9_ShaderCache.h"

#ifdef VSPS

#include <stdio.h>
#include <string.h>
#include <windows.h>

// ======================================================================

namespace Direct3d9_ShaderCacheNamespace
{
	const uint64 cms_fnv1a64OffsetBasis = 14695981039346656037ULL;
	const uint64 cms_fnv1a64Prime       = 1099511628211ULL;
	const uint32 cms_cacheMagic         = 0x43534753u; // 'SGSC'

	struct CacheHeader
	{
		uint32 magic;
		uint32 version;
		uint64 sourceHash;
		uint64 definesHash;
		uint64 profileHash;
		uint32 compilerFlags;
		uint32 bytecodeSize;
		uint64 payloadHash;
	};

	class ScopedCriticalSection
	{
	public:
		explicit ScopedCriticalSection(CRITICAL_SECTION & cs)
		: m_cs(cs)
		{
			EnterCriticalSection(&m_cs);
		}

		~ScopedCriticalSection()
		{
			LeaveCriticalSection(&m_cs);
		}

	private:
		ScopedCriticalSection(ScopedCriticalSection const &);
		ScopedCriticalSection & operator =(ScopedCriticalSection const &);

		CRITICAL_SECTION & m_cs;
	};

	LONG volatile    ms_lockState = 0; // 0 = uninit, 1 = initializing, 2 = initialized
	CRITICAL_SECTION ms_cs;
	bool             ms_directoryEnsured = false;
	char             ms_cacheDirectory[MAX_PATH] = "shader_cache";

	LONG volatile    ms_tempSequence = 0;
	LONG volatile    ms_hitCount = 0;
	LONG volatile    ms_missCount = 0;
	LONG volatile    ms_writeCount = 0;

	void ensureLockInitialized()
	{
		if (InterlockedCompareExchange(&ms_lockState, 0, 0) == 2)
			return;

		for (;;)
		{
			LONG const prev = InterlockedCompareExchange(&ms_lockState, 1, 0);
			if (prev == 0)
			{
				InitializeCriticalSection(&ms_cs);
				InterlockedExchange(&ms_lockState, 2);
				return;
			}
			if (prev == 2)
				return;
			Sleep(0);
		}
	}

	void copyBoundedString(char * dst, size_t dstSize, char const * src)
	{
		if (!dst || dstSize == 0)
			return;
		if (!src)
		{
			dst[0] = '\0';
			return;
		}
		size_t const len = strlen(src);
		size_t const copyLen = (len < dstSize - 1) ? len : (dstSize - 1);
		if (copyLen > 0)
			memcpy(dst, src, copyLen);
		dst[copyLen] = '\0';
	}

	void sanitizeProfile(char * dst, size_t dstSize, char const * src)
	{
		if (!dst || dstSize == 0)
			return;
		if (!src || src[0] == '\0')
		{
			copyBoundedString(dst, dstSize, "unknown");
			return;
		}

		size_t outIdx = 0;
		for (size_t i = 0; src[i] != '\0' && outIdx + 1 < dstSize; ++i)
		{
			char const c = src[i];
			bool const isAlphaNum =
				(c >= 'a' && c <= 'z') ||
				(c >= 'A' && c <= 'Z') ||
				(c >= '0' && c <= '9') ||
				(c == '_') ||
				(c == '-');
			dst[outIdx++] = isAlphaNum ? c : '_';
		}
		dst[outIdx] = '\0';
	}

	bool ensureDirectoryExistsLocked(char const * path)
	{
		if (!path || path[0] == '\0')
			return false;

		DWORD const attrs = GetFileAttributesA(path);
		if (attrs != INVALID_FILE_ATTRIBUTES)
			return (attrs & FILE_ATTRIBUTE_DIRECTORY) != 0;

		char partial[MAX_PATH];
		copyBoundedString(partial, sizeof(partial), path);

		size_t const len = strlen(partial);
		for (size_t i = 0; i < len; ++i)
		{
			if ((partial[i] == '\\' || partial[i] == '/') && i > 0)
			{
				// Skip drive prefix like "C:\"
				if (i == 2 && partial[1] == ':')
					continue;

				char const saved = partial[i];
				partial[i] = '\0';
				if (!CreateDirectoryA(partial, NULL))
				{
					DWORD const err = GetLastError();
					if (err != ERROR_ALREADY_EXISTS)
					{
						partial[i] = saved;
						return false;
					}
				}
				partial[i] = saved;
			}
		}

		if (!CreateDirectoryA(partial, NULL))
		{
			DWORD const err = GetLastError();
			if (err != ERROR_ALREADY_EXISTS)
				return false;
		}

		return true;
	}

	uint64 computeCombinedKeyHash(Direct3d9_ShaderCache::CacheKey const & key)
	{
		uint64 h = cms_fnv1a64OffsetBasis;
		h = Direct3d9_ShaderCache::fnv1a64(&key.sourceHash, sizeof(key.sourceHash), h);
		h = Direct3d9_ShaderCache::fnv1a64(&key.definesHash, sizeof(key.definesHash), h);
		h = Direct3d9_ShaderCache::fnv1a64(&key.compilerFlags, sizeof(key.compilerFlags), h);
		h = Direct3d9_ShaderCache::hashString(key.profile, h);
		return h;
	}

	bool buildCacheFilePath(Direct3d9_ShaderCache::CacheKey const & key, char * outPath, size_t outPathSize, bool createDir)
	{
		if (!outPath || outPathSize == 0)
			return false;

		char dirCopy[MAX_PATH];
		{
			ensureLockInitialized();
			ScopedCriticalSection lock(ms_cs);
			if (createDir && !ms_directoryEnsured)
			{
				if (ensureDirectoryExistsLocked(ms_cacheDirectory))
					ms_directoryEnsured = true;
			}
			copyBoundedString(dirCopy, sizeof(dirCopy), ms_cacheDirectory);
		}

		char safeProfile[24];
		sanitizeProfile(safeProfile, sizeof(safeProfile), key.profile);

		uint64 const combinedHash = computeCombinedKeyHash(key);
		unsigned long const hi = static_cast<unsigned long>((combinedHash >> 32) & 0xFFFFFFFFULL);
		unsigned long const lo = static_cast<unsigned long>(combinedHash & 0xFFFFFFFFULL);

		int const written = _snprintf(outPath, outPathSize, "%s\\%s_%08lx%08lx.shbc", dirCopy, safeProfile, hi, lo);
		outPath[outPathSize - 1] = '\0';
		return (written > 0) && (static_cast<size_t>(written) < outPathSize);
	}

	bool readAllBytes(HANDLE fileHandle, void * buffer, DWORD byteCount)
	{
		uint8 * ptr = static_cast<uint8 *>(buffer);
		DWORD remaining = byteCount;
		while (remaining > 0)
		{
			DWORD bytesRead = 0;
			if (!ReadFile(fileHandle, ptr, remaining, &bytesRead, NULL) || bytesRead == 0)
				return false;
			ptr += bytesRead;
			remaining -= bytesRead;
		}
		return true;
	}

	bool writeAllBytes(HANDLE fileHandle, void const * buffer, DWORD byteCount)
	{
		uint8 const * ptr = static_cast<uint8 const *>(buffer);
		DWORD remaining = byteCount;
		while (remaining > 0)
		{
			DWORD bytesWritten = 0;
			if (!WriteFile(fileHandle, ptr, remaining, &bytesWritten, NULL) || bytesWritten == 0)
				return false;
			ptr += bytesWritten;
			remaining -= bytesWritten;
		}
		return true;
	}
}
using namespace Direct3d9_ShaderCacheNamespace;

// ======================================================================

void Direct3d9_ShaderCache::install()
{
	ensureLockInitialized();
	ScopedCriticalSection lock(ms_cs);
	ms_directoryEnsured = ensureDirectoryExistsLocked(ms_cacheDirectory);
}

// ----------------------------------------------------------------------

void Direct3d9_ShaderCache::remove()
{
	// Keep the critical section alive across potential late shutdown calls
	// while resetting the directory-ensured flag for clean re-installs.
	if (InterlockedCompareExchange(&ms_lockState, 0, 0) == 2)
	{
		ScopedCriticalSection lock(ms_cs);
		ms_directoryEnsured = false;
	}
}

// ----------------------------------------------------------------------

void Direct3d9_ShaderCache::setCacheDirectory(char const * directory)
{
	if (!directory || directory[0] == '\0')
		return;

	ensureLockInitialized();
	ScopedCriticalSection lock(ms_cs);
	copyBoundedString(ms_cacheDirectory, sizeof(ms_cacheDirectory), directory);
	ms_directoryEnsured = false;
}

// ----------------------------------------------------------------------

char const * Direct3d9_ShaderCache::getCacheDirectory()
{
	ensureLockInitialized();
	ScopedCriticalSection lock(ms_cs);
	return ms_cacheDirectory;
}

// ----------------------------------------------------------------------

uint64 Direct3d9_ShaderCache::fnv1a64(void const * data, size_t size, uint64 seed)
{
	uint64 hash = seed;
	if (!data || size == 0)
		return hash;

	uint8 const * bytes = static_cast<uint8 const *>(data);
	for (size_t i = 0; i < size; ++i)
	{
		hash ^= static_cast<uint64>(bytes[i]);
		hash *= cms_fnv1a64Prime;
	}
	return hash;
}

// ----------------------------------------------------------------------

uint64 Direct3d9_ShaderCache::hashString(char const * str, uint64 seed)
{
	if (!str)
		return seed;
	return fnv1a64(str, strlen(str), seed);
}

// ----------------------------------------------------------------------

uint64 Direct3d9_ShaderCache::hashMacro(char const * name, char const * definition, uint64 seed)
{
	uint64 hash = seed;
	if (name)
		hash = hashString(name, hash);
	char const eq = '=';
	hash = fnv1a64(&eq, 1, hash);
	if (definition)
		hash = hashString(definition, hash);
	char const nul = '\0';
	hash = fnv1a64(&nul, 1, hash);
	return hash;
}

// ----------------------------------------------------------------------

uint64 Direct3d9_ShaderCache::hashMacros(Macro const * macros, uint64 seed)
{
	uint64 hash = seed;
	if (!macros)
		return hash;

	for (size_t i = 0; macros[i].name != NULL; ++i)
		hash = hashMacro(macros[i].name, macros[i].definition, hash);
	return hash;
}

// ----------------------------------------------------------------------

Direct3d9_ShaderCache::CacheKey Direct3d9_ShaderCache::makeKey(
	void const * sourceData,
	size_t       sourceSize,
	char const * profile,
	uint64       definesHash,
	uint32       compilerFlags)
{
	CacheKey key;
	key.sourceHash = fnv1a64(sourceData, sourceSize, cms_fnv1a64OffsetBasis);
	key.definesHash = definesHash;
	key.compilerFlags = compilerFlags;
	copyBoundedString(key.profile, sizeof(key.profile), profile ? profile : "");
	return key;
}

// ----------------------------------------------------------------------

bool Direct3d9_ShaderCache::load(CacheKey const & key, std::vector<uint8> & outBytecode)
{
	outBytecode.clear();

	char filePath[MAX_PATH];
	if (!buildCacheFilePath(key, filePath, sizeof(filePath), false))
	{
		InterlockedIncrement(&ms_missCount);
		return false;
	}

	HANDLE fileHandle = CreateFileA(
		filePath,
		GENERIC_READ,
		FILE_SHARE_READ | FILE_SHARE_DELETE,
		NULL,
		OPEN_EXISTING,
		FILE_ATTRIBUTE_NORMAL | FILE_FLAG_SEQUENTIAL_SCAN,
		NULL);

	if (fileHandle == INVALID_HANDLE_VALUE)
	{
		InterlockedIncrement(&ms_missCount);
		return false;
	}

	LARGE_INTEGER fileSize;
	if (!GetFileSizeEx(fileHandle, &fileSize) ||
		fileSize.QuadPart < static_cast<LONGLONG>(sizeof(CacheHeader)) ||
		fileSize.QuadPart > static_cast<LONGLONG>(sizeof(CacheHeader) + cms_maxBytecodeSize))
	{
		CloseHandle(fileHandle);
		InterlockedIncrement(&ms_missCount);
		return false;
	}

	CacheHeader header;
	if (!readAllBytes(fileHandle, &header, static_cast<DWORD>(sizeof(header))))
	{
		CloseHandle(fileHandle);
		InterlockedIncrement(&ms_missCount);
		return false;
	}

	uint64 const expectedProfileHash = hashString(key.profile, cms_fnv1a64OffsetBasis);
	if (header.magic != cms_cacheMagic ||
		header.version != cms_cacheVersion ||
		header.sourceHash != key.sourceHash ||
		header.definesHash != key.definesHash ||
		header.profileHash != expectedProfileHash ||
		header.compilerFlags != key.compilerFlags ||
		header.bytecodeSize == 0 ||
		header.bytecodeSize > cms_maxBytecodeSize ||
		(header.bytecodeSize & 3u) != 0u ||
		static_cast<LONGLONG>(sizeof(CacheHeader) + header.bytecodeSize) != fileSize.QuadPart)
	{
		CloseHandle(fileHandle);
		InterlockedIncrement(&ms_missCount);
		return false;
	}

	std::vector<uint8> buffer(static_cast<size_t>(header.bytecodeSize));
	if (!readAllBytes(fileHandle, &buffer[0], static_cast<DWORD>(header.bytecodeSize)))
	{
		CloseHandle(fileHandle);
		InterlockedIncrement(&ms_missCount);
		return false;
	}

	CloseHandle(fileHandle);

	uint64 const actualPayloadHash = fnv1a64(&buffer[0], buffer.size(), cms_fnv1a64OffsetBasis);
	if (actualPayloadHash != header.payloadHash)
	{
		InterlockedIncrement(&ms_missCount);
		return false;
	}

	outBytecode.swap(buffer);
	InterlockedIncrement(&ms_hitCount);
	return true;
}

// ----------------------------------------------------------------------

bool Direct3d9_ShaderCache::store(CacheKey const & key, void const * bytecode, size_t bytecodeSize)
{
	if (!bytecode || bytecodeSize == 0 || bytecodeSize > cms_maxBytecodeSize || (bytecodeSize & 3u) != 0u)
		return false;

	char filePath[MAX_PATH];
	if (!buildCacheFilePath(key, filePath, sizeof(filePath), true))
		return false;

	LONG const seq = InterlockedIncrement(&ms_tempSequence);
	char tempPath[MAX_PATH];
	int const written = _snprintf(
		tempPath,
		sizeof(tempPath),
		"%s.%lu.%lu.%ld.tmp",
		filePath,
		static_cast<unsigned long>(GetCurrentProcessId()),
		static_cast<unsigned long>(GetCurrentThreadId()),
		static_cast<long>(seq));
	tempPath[sizeof(tempPath) - 1] = '\0';
	if (written <= 0 || static_cast<size_t>(written) >= sizeof(tempPath))
		return false;

	HANDLE fileHandle = CreateFileA(
		tempPath,
		GENERIC_WRITE,
		0,
		NULL,
		CREATE_ALWAYS,
		FILE_ATTRIBUTE_NORMAL,
		NULL);

	if (fileHandle == INVALID_HANDLE_VALUE && GetLastError() == ERROR_PATH_NOT_FOUND)
	{
		ensureLockInitialized();
		{
			ScopedCriticalSection lock(ms_cs);
			ms_directoryEnsured = ensureDirectoryExistsLocked(ms_cacheDirectory);
		}
		fileHandle = CreateFileA(
			tempPath,
			GENERIC_WRITE,
			0,
			NULL,
			CREATE_ALWAYS,
			FILE_ATTRIBUTE_NORMAL,
			NULL);
	}

	if (fileHandle == INVALID_HANDLE_VALUE)
		return false;

	CacheHeader header;
	header.magic = cms_cacheMagic;
	header.version = cms_cacheVersion;
	header.sourceHash = key.sourceHash;
	header.definesHash = key.definesHash;
	header.profileHash = hashString(key.profile, cms_fnv1a64OffsetBasis);
	header.compilerFlags = key.compilerFlags;
	header.bytecodeSize = static_cast<uint32>(bytecodeSize);
	header.payloadHash = fnv1a64(bytecode, bytecodeSize, cms_fnv1a64OffsetBasis);

	bool ok = writeAllBytes(fileHandle, &header, static_cast<DWORD>(sizeof(header))) &&
		writeAllBytes(fileHandle, bytecode, static_cast<DWORD>(bytecodeSize));

	CloseHandle(fileHandle);

	if (!ok)
	{
		DeleteFileA(tempPath);
		return false;
	}

	if (!MoveFileExA(tempPath, filePath, MOVEFILE_REPLACE_EXISTING))
	{
		DeleteFileA(tempPath);
		return false;
	}

	InterlockedIncrement(&ms_writeCount);
	return true;
}

// ----------------------------------------------------------------------

long Direct3d9_ShaderCache::getHitCount()
{
	return static_cast<long>(InterlockedCompareExchange(&ms_hitCount, 0, 0));
}

// ----------------------------------------------------------------------

long Direct3d9_ShaderCache::getMissCount()
{
	return static_cast<long>(InterlockedCompareExchange(&ms_missCount, 0, 0));
}

// ----------------------------------------------------------------------

long Direct3d9_ShaderCache::getWriteCount()
{
	return static_cast<long>(InterlockedCompareExchange(&ms_writeCount, 0, 0));
}

// ======================================================================

#endif
