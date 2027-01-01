// A closed set of presentation recipes. No names, assets, offsets or
// permissions supplied by a project reach the engine as loader arguments.
#include "sharedFoundation/FirstSharedFoundation.h"
#include "sharedFile/MemoryFile.h"
#include "sharedFile/TreeFile.h"
#include "WasmResources.h"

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
	enum Status { Open = -3, Writing = -2, Failed = -1, Absent = 0, Staged = 1, Applied = 2, Verified = 3 };
	enum { First = WasmResources::Appearance, Count = WasmResources::Sound - First + 1, Custom = 255 };
	struct Binding
	{
		int status;
		int choice;
		int choices;
		unsigned char parameters[4];
	};

	Binding bindings[Count] =
	{
		{ Open, 0, 1 }, // 13 snowball.icons.ewok
		{ Open, 0, 2 }, // 14 tatooine01.amber, tatooine01.twilight
		{ Open, 0, 2 }, // 15 stars.ice, stars.amber
		{ Open, 0, 1 }, // 16 ornament09.simple
		{ Open, 0, 1 }, // 17 imperial.cap.detail
		{ Open, 0, 1 }, // 18 wave2.gentle
		{ Open, 0, 2 }, // 19 flourish.lavender, flourish.gold
		{ Open, 0, 2 }, // 20 backpack.soft, backpack.quiet
	};
	int sealed = 0;
	thread_local Object const *waveOwner = NULL;
	unsigned char const stars[][3] = {{184, 215, 255}, {255, 218, 168}};

	bool customParameters(int slot, unsigned char const *data, int length)
	{
		// The bytes after the discriminator are unsigned, positional and
		// exact. Do not admit a second representation for an existing preset.
		switch (slot)
		{
		case WasmResources::Texture:
		case WasmResources::Material:
		case WasmResources::Effects:
			if (length != (slot == WasmResources::Texture ? 4 : 3))
				return false;
			if (data[0] < 64 && data[1] < 64 && data[2] < 64)
				return false;
			if (slot == WasmResources::Texture)
				return data[3] >= 10 && data[3] <= 100;
			if (data[0] == 255 && data[1] == 255 && data[2] == 255)
				return false;
			return slot != WasmResources::Material || (memcmp(data, stars[0], 3) && memcmp(data, stars[1], 3));
		case WasmResources::Emote:
			return length == 1 && data[0] >= 1 && data[0] < 24;
		case WasmResources::Sound:
			return length == 1 && data[0] >= 1 && data[0] <= 99 && data[0] != 25 && data[0] != 50;
		default:
			return false;
		}
	}

	struct Fingerprint
	{
		unsigned users;
		char const *name;
		int length;
		char const *sha256;
	};
#include "WasmResourcePins.inc"

	int load(int const &value)
	{
		return __atomic_load_n(&value, __ATOMIC_ACQUIRE);
	}

	bool transition(int &value, int from, int to)
	{
		return __atomic_compare_exchange_n(&value, &from, to, false, __ATOMIC_ACQ_REL, __ATOMIC_ACQUIRE);
	}

	bool matches(unsigned char const *bytes, int length, char const *expected)
	{
		AVSHA * const sha = av_sha_alloc();
		if (!sha || av_sha_init(sha, 256))
		{
			av_free(sha);
			return false;
		}
		unsigned char digest[32];
		av_sha_update(sha, bytes, length);
		av_sha_final(sha, digest);
		av_free(sha);
		char const digits[] = "0123456789abcdef";
		for (int i = 0; i < 32; ++i)
			if (digits[digest[i] >> 4] != expected[2*i] || digits[digest[i] & 15] != expected[2*i+1])
				return false;
		return expected[64] == 0;
	}

	// Preserve the exact number and cadence of samples. The WAV header,
	// duration, channel and sample rate are pinned by the input hash.
	constexpr int waveBytes = 23554;
	unsigned char wave[waveBytes];
	char const waveName[] = "sample/item_open_metal_can_cntner.wav";

	bool prepareWave(unsigned char const *original, int length, Binding const &binding)
	{
		int const choice = binding.choice;
		if (length != waveBytes || (choice != 1 && choice != 2 && choice != Custom))
			return false;
		int const amplitude = choice == Custom ? binding.parameters[0] : choice == 1 ? 50 : 25;
		memcpy(wave, original, 44);
		int peak = 0;
		int originalPeak = 0;
		uint64_t squares = 0;
		uint64_t originalSquares = 0;
		for (int i = 44; i < length; i += 2)
		{
			int const bits = original[i] | original[i+1] << 8;
			int const source = bits >= 32768 ? bits - 65536 : bits;
			int const sample = source * amplitude / 100;
			int const sourceMagnitude = source < 0 ? -source : source;
			if (sourceMagnitude > originalPeak)
				originalPeak = sourceMagnitude;
			originalSquares += sourceMagnitude * sourceMagnitude;
			int const magnitude = sample < 0 ? -sample : sample;
			if (magnitude > sourceMagnitude)
				return false;
			if (magnitude > peak)
				peak = magnitude;
			squares += magnitude * magnitude;
			uint16_t const output = static_cast<uint16_t>(sample);
			wave[i] = static_cast<unsigned char>(output);
			wave[i+1] = static_cast<unsigned char>(output >> 8);
		}
		// Exact peak and sum of squares for 11,755 frames. No resampling,
		// extra voices or work in the mixer or the audio callback.
		if (choice == Custom)
			return peak > 0 && peak == originalPeak * amplitude / 100 && peak < originalPeak &&
				squares > 0 && squares < originalSquares;
		return choice == 1 ? peak == 7155 && squares == 7962218617ULL :
			peak == 3577 && squares == 1989099779ULL;
	}

	constexpr int pictureBytes = 87528;
	char const pictureName[] = "texture/frn_all_painting_tato_s01.dds";
	bool preparePicture(unsigned char *bytes, int choice);

	bool checkFile(Fingerprint const &pin)
	{
		if (pin.length <= 0 || pin.length > 512 * 1024)
			return false;
		AbstractFile * const file = TreeFile::openForInspection(pin.name);
		bool valid = file && file->tell() == 0 && file->length() == pin.length;
		if (valid)
		{
			unsigned char * const bytes = new unsigned char[pin.length];
			valid = file->read(bytes, pin.length) == pin.length && matches(bytes, pin.length, pin.sha256);
			if (valid && !strcmp(pin.name, waveName))
				valid = prepareWave(bytes, pin.length, bindings[WasmResources::Sound - First]);
			if (valid && !strcmp(pin.name, pictureName) && bindings[WasmResources::Texture - First].choice == Custom)
				valid = pin.length == pictureBytes && preparePicture(bytes, Custom);
			delete [] bytes;
		}
		delete file;
		return valid;
	}

	// The entire 512x256 DDS, including its header and all ten BC1 levels.
	// Work in the encoded RGB565 space and leave selectors unchanged.
	int mixChannel(int source, int maximum, int light, int channel, int amount)
	{
		// Integer round-to-nearest. All intermediates fit in signed int.
		int const target = (light * channel * maximum + 32512) / 65025;
		return (source * (100 - amount) + target * amount + 50) / 100;
	}

	int tint(int color, int choice)
	{
		int const r = color >> 11;
		int const g = (color >> 5) & 63;
		int const b = color & 31;
		if (choice == Custom)
		{
			unsigned char const * const p = bindings[WasmResources::Texture - First].parameters;
			int const light = (77 * (r * 255 / 31) + 150 * (g * 255 / 63) + 29 * (b * 255 / 31) + 128) / 256;
			return (mixChannel(r, 31, light, p[0], p[3]) << 11) |
				(mixChannel(g, 63, light, p[1], p[3]) << 5) | mixChannel(b, 31, light, p[2], p[3]);
		}
		return ((choice == 1 ? r : r * 3 / 4) << 11) | ((g * 7 / 8) << 5) | (choice == 1 ? b * 2 / 3 : b);
	}

	bool preparePicture(unsigned char *bytes, int choice)
	{
		if (!matches(bytes, pictureBytes, "a2871b41311a25193e29ee2b750fd8a737f2d787f65535f95bccdeac3c26b19b"))
			return false;
		bool changed = false;
		for (int i = 128; i < pictureBytes; i += 8)
		{
			unsigned char * const b = bytes + i;
			int const x = b[0] | b[1] << 8;
			int const y = b[2] | b[3] << 8;
			int const u = tint(x, choice);
			int const v = tint(y, choice);
			// Never change BC1 mode or create transparent texels.
			if ((x > y) != (u > v))
				continue;
			if (x != u || y != v)
				changed = true;
			b[0] = static_cast<unsigned char>(u);
			b[1] = static_cast<unsigned char>(u >> 8);
			b[2] = static_cast<unsigned char>(v);
			b[3] = static_cast<unsigned char>(v >> 8);
		}
		if (choice == Custom)
			return changed;
		return matches(bytes, pictureBytes, choice == 1 ?
			"d96b5fd52f90db66bd82a0cbc443e73bb446a53146b469530a19b79c9b5f6442" :
			"b2185ed4307da4659f18be3ca8766f96cf4e30cbe9d34d4cf06a1c83ec8f0d72");
	}
}

extern "C" int swg_resources_revision_v1()
{
	return 2;
}

extern "C" int swg_resources_set_v1(int slot, unsigned char const *bytes, int length)
{
	if (slot < First || slot >= First + Count || load(sealed))
		return Failed;
	Binding &binding = bindings[slot - First];
	if (!transition(binding.status, Open, Writing))
		return Failed;
	uintptr_t const offset = reinterpret_cast<uintptr_t>(bytes);
	size_t const heap = emscripten_get_heap_size();
	unsigned char record[3 + sizeof(binding.parameters)] = {};
	if (bytes && length >= 3 && size_t(length) <= sizeof(record) && offset <= heap && heap - offset >= size_t(length))
		memcpy(record, bytes, length);
	bool const accepted = record[0] == 1 && record[1] == slot &&
		((length == 3 && record[2] > 0 && record[2] <= binding.choices) ||
		 (record[2] == Custom && customParameters(slot, record + 3, length - 3)));
	binding.choice = accepted ? record[2] : 0;
	if (binding.choice == Custom)
		memcpy(binding.parameters, record + 3, sizeof(binding.parameters));
	return transition(binding.status, Writing, accepted ? Staged : Failed) && accepted ? Staged : Failed;
}

extern "C" int swg_resources_status_v1(int slot)
{
	if (slot < First || slot >= First + Count)
		return Failed;
	int const status = load(bindings[slot - First].status);
	return status == Open || status == Writing ? Absent : status;
}

namespace WasmResources
{
	void seal()
	{
		__atomic_store_n(&sealed, 1, __ATOMIC_RELEASE);
		for (Binding &binding : bindings)
		{
			if (!transition(binding.status, Open, Absent))
				transition(binding.status, Writing, Failed);
		}
	}

	void install()
	{
		if (!load(sealed))
			seal();
		unsigned candidates = 0;
		for (int i = 0; i < Count; ++i)
			if (load(bindings[i].status) == Staged)
				candidates |= 1u << i;
		if (!candidates)
			return;

		// Verify effective mount winners before creating any named resource.
		// No alternate lookups, scan of the installation or network provider.
		for (Fingerprint const &pin : files)
		{
			if ((pin.users & candidates) && !checkFile(pin))
			{
				for (int i = 0; i < Count; ++i)
					if ((pin.users & candidates) & (1u << i))
						transition(bindings[i].status, Staged, Failed);
				candidates &= ~pin.users;
			}
		}
		// Verified is a source binding, not evidence of a rendered object.
		for (int i = 0; i < Count; ++i)
			if (candidates & (1u << i))
				transition(bindings[i].status, Staged, Verified);
	}

	int selection(Slot slot)
	{
		Binding const &binding = bindings[slot - First];
		int const state = load(binding.status);
		return state == Verified || state == Applied ? binding.choice : 0;
	}

	bool starTint(unsigned char (&rgb)[3])
	{
		int const choice = selection(Material);
		if (!choice)
			return false;
		memcpy(rgb, choice == Custom ? bindings[Material - First].parameters : stars[choice - 1], 3);
		return true;
	}

	bool flourishTint(float (&rgb)[3])
	{
		int const choice = selection(Effects);
		if (!choice)
			return false;
		float const presets[][3] = {{0.70f, 0.56f, 0.88f}, {0.88f, 0.66f, 0.42f}};
		for (int i = 0; i < 3; ++i)
			rgb[i] = choice == Custom ? bindings[Effects - First].parameters[i] / 255.f : presets[choice - 1][i];
		return true;
	}

	float wristBlend()
	{
		int const choice = selection(Emote);
		return choice == Custom ? bindings[Emote - First].parameters[0] / 100.f : choice ? 0.24f : 0.f;
	}

	void applied(Slot slot)
	{
		transition(bindings[slot - First].status, Verified, Applied);
	}

	void reject(Slot slot)
	{
		__atomic_store_n(&bindings[slot - First].status, Failed, __ATOMIC_RELEASE);
	}

	bool backpackSource(void const *bytes, unsigned length)
	{
		return bytes && length == waveBytes && matches(static_cast<unsigned char const *>(bytes), waveBytes,
			"42c821dd6608d376ad90e9e1e342cc5aafb511079385916b3fbb1f3acf831301");
	}

	void *backpackWave()
	{
		return wave;
	}

	WaveScope::WaveScope(Object const *owner) : previous(waveOwner)
	{
		waveOwner = owner;
	}

	WaveScope::~WaveScope()
	{
		waveOwner = previous;
	}

	bool WaveScope::matches(Object const *owner)
	{
		return owner && owner == waveOwner;
	}

	bool gallery(char const *filename, AbstractFile *&file)
	{
		int const choice = selection(Texture);
		if (!choice || !filename || strlen(filename) >= 260)
			return false;
		char canonical[260];
		TreeFile::fixUpFileName(filename, canonical);
		if (strcmp(canonical, pictureName))
			return false;

		if (file && file->length() == pictureBytes && file->tell() == 0)
		{
			unsigned char * const bytes = new unsigned char[pictureBytes];
			if (file->read(bytes, pictureBytes) == pictureBytes && preparePicture(bytes, choice))
			{
				delete file;
				file = new MemoryFile(bytes, pictureBytes);
				return true;
			}
			delete [] bytes;
			if (file->tell() != 0 && !file->seek(AbstractFile::SeekBegin, 0))
			{
				delete file;
				file = TreeFile::open(filename, AbstractFile::PriorityData, true);
			}
		}
		reject(Texture);
		return false;
	}
}
