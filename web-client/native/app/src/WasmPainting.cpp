// web.painting/1 · tatooine-gallery-02. Only the opaque color blocks of this
// one picture can change. The game still supplies its DDS header and frame.
#include "sharedFoundation/FirstSharedFoundation.h"
#include "sharedFile/MemoryFile.h"
#include "sharedFile/TreeFile.h"

#include <emscripten/heap.h>
#include <stdint.h>
#include <string.h>

extern "C"
{
#include <libavutil/mem.h>
#include <libavutil/sha.h>
}

namespace
{
	char const s_name[] = "texture/frn_all_painting_tato_s02.dds";
	unsigned char const s_baseSha256[32] =
	{
		0x70, 0x8b, 0x39, 0xf2, 0xbb, 0xcf, 0x5e, 0x57, 0xdb, 0xbc, 0x00, 0x46, 0x2c, 0xd5, 0x7e, 0x02,
		0xf6, 0xc4, 0x8f, 0xb2, 0xfb, 0x96, 0x24, 0xdd, 0xc2, 0xec, 0x4f, 0x67, 0x84, 0x16, 0xd6, 0xa2
	};
	// 512 x 512 down to 1 x 1. The last three levels each occupy one block.
	constexpr int headerBytes = 128;
	constexpr int colorBytes = 8 * (128*128 + 64*64 + 32*32 + 16*16 + 8*8 + 4*4 + 2*2 + 3);
	constexpr int fileBytes = headerBytes + colorBytes;
	static_assert(fileBytes == 174904, "Unexpected painting layout");

	// Written once before main, then immutable for the life of this module.
	enum Status { S_open = -3, S_writing = -2, S_failed = -1, S_disabled = 0, S_pending = 1, S_verified = 2, S_read = 3 };
	int s_status = S_open;
	unsigned char s_colors[colorBytes];

	bool transition(int from, int to)
	{
		return __atomic_compare_exchange_n(&s_status, &from, to, false, __ATOMIC_ACQ_REL, __ATOMIC_ACQUIRE);
	}

	bool opaque()
	{
		for (int i = 0; i < colorBytes; i += 8)
		{
			unsigned char const * const block = s_colors + i;
			if ((block[0] | block[1] << 8) > (block[2] | block[3] << 8))
				continue;
			// In three-color BC1 mode selector 3 is transparent. Check all
			// sixteen selectors, including padding in the two smallest levels.
			for (int row = 4; row < 8; ++row)
				if (block[row] & (block[row] >> 1) & 0x55)
					return false;
		}
		return true;
	}

	bool matchesBase(unsigned char const *bytes)
	{
		AVSHA * const sha = av_sha_alloc();
		if (!sha)
			return false;
		unsigned char digest[32];
		bool const initialized = av_sha_init(sha, 256) == 0;
		if (initialized)
		{
			av_sha_update(sha, bytes, fileBytes);
			av_sha_final(sha, digest);
		}
		av_free(sha);
		return initialized && memcmp(digest, s_baseSha256, sizeof(digest)) == 0;
	}

	// Read exactly what TreeFile selected, after SKU, writable file, archive
	// and preloading decisions. A successful read belongs to the caller.
	unsigned char *readPicture(AbstractFile *file)
	{
		if (!file || file->length() != fileBytes || file->tell() != 0)
			return NULL;
		unsigned char * const bytes = new unsigned char[fileBytes];
		if (file->read(bytes, fileBytes) == fileBytes)
			return bytes;
		delete [] bytes;
		return NULL;
	}
}

extern "C" int swg_painting_set_v1(unsigned char const *bytes, int length)
{
	uintptr_t const offset = reinterpret_cast<uintptr_t>(bytes);
	size_t const heap = emscripten_get_heap_size();
	if (!bytes || length != colorBytes || offset > heap || heap - offset < colorBytes ||
		!transition(S_open, S_writing))
		return 0;
	memmove(s_colors, bytes, colorBytes);
	if (!opaque())
	{
		memset(s_colors, 0, colorBytes);
		transition(S_writing, S_failed);
		return 0;
	}
	return transition(S_writing, S_pending) ? 1 : 0;
}

extern "C" int swg_painting_status_v1()
{
	int const status = __atomic_load_n(&s_status, __ATOMIC_ACQUIRE);
	return status == S_open || status == S_writing ? S_disabled : status;
}

namespace WasmPainting
{
	void seal()
	{
		if (!transition(S_open, S_disabled))
			transition(S_writing, S_failed);
	}

	// A player might never visit this scene. Check the mapping at graphics
	// startup, before acknowledging the profile or creating named textures.
	void install()
	{
		if (swg_painting_status_v1() != S_pending)
			return;
		AbstractFile * const file = TreeFile::open(s_name, AbstractFile::PriorityData, true);
		unsigned char * const bytes = readPicture(file);
		delete file;
		bool const verified = bytes && matchesBase(bytes);
		delete [] bytes;
		transition(S_pending, verified ? S_verified : S_failed);
	}

	bool apply(char const *name, AbstractFile *&file)
	{
		if (swg_painting_status_v1() < S_verified)
			return false;
		char canonical[260];
		if (!name || strlen(name) >= sizeof(canonical))
			return false;
		TreeFile::fixUpFileName(name, canonical);
		if (strcmp(canonical, s_name) != 0)
			return false;

		// Verify every load, including recreation after a graphics reset. On
		// mismatch keep the original stream available to the normal loader.
		unsigned char * const bytes = readPicture(file);
		if (!bytes || !matchesBase(bytes))
		{
			__atomic_store_n(&s_status, S_failed, __ATOMIC_RELEASE);
			delete [] bytes;
			if (file && file->tell() != 0 && !file->seek(AbstractFile::SeekBegin, 0))
			{
				delete file;
				file = TreeFile::open(name, AbstractFile::PriorityData, true);
			}
			return false;
		}
		memcpy(bytes + headerBytes, s_colors, colorBytes);
		delete file;
		file = new MemoryFile(bytes, fileBytes);
		transition(S_verified, S_read);
		return true;
	}
}
