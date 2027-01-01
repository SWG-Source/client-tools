// Final check of a signed, pinned requirement selected by the gateway.
// No mounting, extraction, substitutions, network access or path output.
#include "sharedFoundation/FirstSharedFoundation.h"
#include "sharedFile/ConfigSharedFile.h"
#include "sharedFile/TreeFile.h"
#include "WasmAdmission.h"
#include "WasmResources.h"
#include "zlib.h"

#include <emscripten/heap.h>
#include <stdint.h>
#include <string.h>

extern "C"
{
#include <libavutil/mem.h>
#include <libavutil/sha.h>
	int swg_painting_status_v1();
	int swg_resources_status_v1(int slot);
}

namespace
{
	enum Status
	{
		Invalid = -1, MissingSku = -2, Conflict = -3, Unavailable = -4, Mismatch = -5, ReadFailure = -6,
		Absent = 0, Staged = 1, Verified = 2,
		Open = 3, Writing = 4, Sealed = 5, Verifying = 6
	};
	enum
	{
		MaxName = 259, MaxMembers = 1024, Header = 8, Entry = 38,
		MaxPacket = Header + MaxMembers * (Entry + MaxName), MaxBytes = 512 * 1024 * 1024, Chunk = 64 * 1024
	};
	int state = Open;
	unsigned char *packet = NULL;
	int size = 0;

	bool transition(int from, int to)
	{
		return __atomic_compare_exchange_n(&state, &from, to, false, __ATOMIC_ACQ_REL, __ATOMIC_ACQUIRE);
	}

	void releasePacket()
	{
		av_free(packet);
		packet = NULL;
		size = 0;
	}

	unsigned little16(unsigned char const *p)
	{
		return unsigned(p[0]) | (unsigned(p[1]) << 8);
	}

	// Keep the wire language identical to outpost/required-assets.mjs.
	// The last component has exactly one dot and every component is nonempty.
	bool validName(char const *name)
	{
		char const * const slash = strchr(name, '/');
		if (!slash)
			return false;

		static char const * const roots[] = {
			"appearance", "object", "texture", "shader", "datatables", "string",
			"mesh", "skeleton", "animation", "effect", "ui", "terrain",
			"cockpit", "clientdata", "misc", "sample"
		};
		bool validRoot = false;
		for (auto root : roots)
			if (strlen(root) == size_t(slash - name) && !memcmp(name, root, slash - name))
				validRoot = true;
		if (!validRoot)
			return false;

		char const *start = slash + 1;
		for (char const *p = start; *p; ++p)
		{
			char const c = *p;
			if ((c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '_' || c == '-')
				continue;
			if (p == start)
				return false;
			if (c == '/')
			{
				start = p + 1;
				continue;
			}
			if (c != '.')
				return false;
			static char const * const extensions[] = {
				"iff", "stf", "dds", "tga", "msh", "apt", "lod", "sat", "skt",
				"mgn", "ans", "sht", "prt", "pob", "trn", "flr", "cdf", "wav"
			};
			for (auto extension : extensions)
				if (!strcmp(p + 1, extension))
					return true;
			return false;
		}
		return false;
	}

	// Only directly affected targets, not every unchanged dependency
	// inspected by the stock recipes.
	bool personalTarget(char const *name)
	{
		if (!strcmp(name, "texture/frn_all_painting_tato_s02.dds"))
			return swg_painting_status_v1() > 0;
		using namespace WasmResources;
		struct Target { Slot slot; char const *path; };
		static Target const targets[] = {
			{ Appearance, "object/tangible/item/shared_publish_gift_chapter_11_snow_balls.iff" },
			{ Appearance, "object/weapon/ranged/grenade/shared_snow_ball_weapon.iff" },
			{ Appearance, "object/weapon/ranged/grenade/shared_snow_blast_weapon.iff" },
			{ Appearance, "appearance/item_snowball.apt" },
			{ Appearance, "appearance/item_snowball_s02.apt" },
			{ Appearance, "appearance/lod/item_snowball.lod" },
			{ Appearance, "appearance/lod/item_snowball_s02.lod" },
			{ Texture, "texture/frn_all_painting_tato_s01.dds" },
			{ Material, "shader/stars.sht" },
			{ StaticMesh, "appearance/item_lifeday_ornament_09.apt" },
			{ StaticMesh, "appearance/lod/item_lifeday_ornament_09.lod" },
			{ StaticMesh, "appearance/mesh/item_lifeday_ornament_09_l1.msh" },
			{ Skin, "appearance/hat_imperial_s01_m.sat" },
			{ Skin, "appearance/mesh/hat_imperial_s01_m_l1.mgn" },
			{ Emote, "appearance/animation/all_b_emt_wave2.ans" },
			{ Effects, "appearance/pt_music_flourish_low_01.prt" },
			{ Effects, "appearance/pt_music_flourish_medium_01.prt" },
			{ Effects, "appearance/pt_music_flourish_high_01.prt" },
			{ Sound, "sample/item_open_metal_can_cntner.wav" }
		};
		for (auto const &target : targets)
			if (!strcmp(name, target.path))
				return swg_resources_status_v1(target.slot) > 0;
		return false;
	}

	// Opening a one-shot preloaded member would take its handle away from
	// the game and the next open might return a different source.
	bool couldConsumePreload(char const *name)
	{
		int const count = ConfigSharedFile::getNumberOfTreeFilePreloads();
		for (int i = 0; i < count; ++i)
		{
			char const *path = ConfigSharedFile::getTreeFilePreload(i);
			if (!path)
				continue;
			char fixed[512];
			if (strlen(path) >= sizeof(fixed))
				return true;
			TreeFile::fixUpFileName(path, fixed);
			if (!strcmp(name, fixed))
				return true;
		}
		return false;
	}

	// Reuse one small SHA buffer and keep at most one effective file open.
	struct Reader
	{
		AVSHA *sha = av_sha_alloc();
		unsigned char *buffer = static_cast<unsigned char *>(av_malloc(Chunk));

		~Reader()
		{
			av_free(buffer);
			av_free(sha);
		}

		// ZlibFile::read expands the entire member and zero-fills a short
		// decode. Take the same TreeFile-selected compressed bytes through
		// the cache API so a decoder error or trailing data always refuses.
		bool compressed(AbstractFile &file, int expected)
		{
			int const stored = file.getZlibCompressedLength();
			if (stored <= 0 || stored > MaxBytes)
				return false;
			struct Packed
			{
				unsigned char *bytes = NULL;
				~Packed() { delete [] bytes; }
			} packed;
			int length = 0;
			file.getZlibCompressedDataAndClose(packed.bytes, length);
			if (!packed.bytes || length != stored)
				return false;

			z_stream stream = {};
			stream.next_in = packed.bytes;
			stream.avail_in = length;
			if (inflateInit(&stream) != Z_OK)
				return false;
			int remaining = expected;
			bool exact = false;
			for (;;)
			{
				unsigned const before = stream.avail_in;
				stream.next_out = buffer;
				stream.avail_out = Chunk;
				int const status = inflate(&stream, Z_NO_FLUSH);
				int const produced = Chunk - stream.avail_out;
				if (produced > remaining || (status != Z_OK && status != Z_STREAM_END))
					break;
				if (produced)
					av_sha_update(sha, buffer, produced);
				remaining -= produced;
				if (status == Z_STREAM_END)
				{
					exact = !remaining && !stream.avail_in;
					break;
				}
				if (!produced && before == stream.avail_in)
					break;
			}
			return inflateEnd(&stream) == Z_OK && exact;
		}

		bool plain(AbstractFile &file, int expected)
		{
			for (int remaining = expected; remaining > 0; )
			{
				int const take = remaining > Chunk ? Chunk : remaining;
				if (file.read(buffer, take) != take)
					return false;
				av_sha_update(sha, buffer, take);
				remaining -= take;
			}
			return file.tell() == expected && file.length() == expected;
		}

		int check(char const *name, int expected, unsigned char const *digest)
		{
			if (personalTarget(name))
				return Conflict;
			if (couldConsumePreload(name))
				return Unavailable;
			int const available = TreeFile::getFileSize(name);
			if (available < 0)
				return Unavailable;
			if (available != expected)
				return Mismatch;
			if (!sha || !buffer || av_sha_init(sha, 256))
				return ReadFailure;

			struct Handle
			{
				AbstractFile *file;
				~Handle() { delete file; }
			} handle = { TreeFile::openForInspection(name) };
			AbstractFile * const file = handle.file;
			if (!file || !file->isOpen())
				return Unavailable;
			if (file->length() != expected)
				return Mismatch;
			if (file->tell() != 0)
				return ReadFailure;

			if (!(file->isZlibCompressed() ? compressed(*file, expected) : plain(*file, expected)))
				return ReadFailure;
			unsigned char actual[32];
			av_sha_final(sha, actual);
			return memcmp(actual, digest, sizeof(actual)) ? Mismatch : Verified;
		}
	};

	// Parse the whole private copy at staging. After the startup seal,
	// repeat that bounded walk with a real TreeFile reader attached.
	int inspect(Reader *reader, unsigned installed)
	{
		if (!packet || size < Header || memcmp(packet, "OPG1", 4) || packet[5])
			return Invalid;
		unsigned const required = packet[4];
		unsigned const count = little16(packet + 6);
		if (!(required & 1u) || required > 15 || !count || count > MaxMembers)
			return Invalid;
		if (reader && (required & ~(installed | 1u)))
			return MissingSku;

		char previous[MaxName + 1] = {};
		int offset = Header;
		uint64_t total = 0;
		for (unsigned i = 0; i < count; ++i)
		{
			if (size - offset < Entry)
				return Invalid;
			unsigned char const * const entry = packet + offset;
			int const length = little16(entry);
			unsigned const bytes = little16(entry + 2) | (little16(entry + 4) << 16);
			total += bytes;
			offset += Entry;
			if (length < 1 || length > MaxName || length > size - offset ||
				!bytes || bytes > MaxBytes || total > 8ULL * 1024 * 1024 * 1024)
				return Invalid;

			char name[MaxName + 1];
			memcpy(name, packet + offset, length);
			name[length] = 0;
			if (memchr(name, 0, length) || !validName(name) || strcmp(previous, name) >= 0)
				return Invalid;
			memcpy(previous, name, length + 1);
			offset += length;
			if (reader)
			{
				int const result = reader->check(name, int(bytes), entry + 6);
				if (result != Verified)
					return result;
			}
		}
		return offset != size ? Invalid : reader ? Verified : Staged;
	}
}

extern "C" int swg_admission_set_v1(unsigned char const *bytes, int length)
{
	// An invalid or duplicate attempt before main latches a refusal. Once
	// sealed, late writes cannot change the selection or its verdict.
	if (!transition(Open, Writing))
	{
		// A concurrent writer owns its copy until it publishes Staged.
		if (!transition(Writing, Invalid) && transition(Staged, Invalid))
			releasePacket();
		return Invalid;
	}

	uintptr_t const address = reinterpret_cast<uintptr_t>(bytes);
	size_t const heap = emscripten_get_heap_size();
	int result = Invalid;
	if (bytes && length >= Header && length <= MaxPacket && address <= heap && size_t(length) <= heap - address)
	{
		packet = static_cast<unsigned char *>(av_malloc(length));
		if (packet)
		{
			memcpy(packet, bytes, length);
			size = length;
			result = inspect(NULL, 0);
		}
		else
			result = ReadFailure;
	}
	if (result != Staged)
		releasePacket();
	if (transition(Writing, result))
		return result;
	releasePacket();
	return Invalid;
}

extern "C" int swg_admission_status_v1()
{
	int const status = __atomic_load_n(&state, __ATOMIC_ACQUIRE);
	if (status == Writing || status == Open)
		return Absent;
	return status == Sealed || status == Verifying ? Staged : status;
}

namespace WasmAdmission
{
	bool seal()
	{
		if (transition(Open, Absent))
			return true;
		if (transition(Writing, Invalid))
			return false;
		return transition(Staged, Sealed);
	}

	bool verify(unsigned installedSkuBits)
	{
		if (__atomic_load_n(&state, __ATOMIC_ACQUIRE) == Absent)
			return true;
		if (!transition(Sealed, Verifying))
			return false;
		int result = ReadFailure;
		try
		{
			Reader reader;
			result = inspect(&reader, installedSkuBits);
		}
		catch (...)
		{
			result = ReadFailure;
		}
		releasePacket();
		__atomic_store_n(&state, result, __ATOMIC_RELEASE);
		return result == Verified;
	}
}
