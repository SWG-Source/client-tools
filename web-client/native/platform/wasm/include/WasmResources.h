// Immutable presentation settings, local to this Web Client module.
#ifndef INCLUDED_WasmResources_H
#define INCLUDED_WasmResources_H

class AbstractFile;
class Object;

namespace WasmResources
{
	enum Slot
	{
		Appearance = 13, Texture, Material, StaticMesh, Skin, Emote, Effects, Sound
	};

	// seal() closes the transport before native startup. install() checks
	// the effective TreeFile mappings after the last archive and preload.
	void seal();
	void install();
	int selection(Slot slot);
	void applied(Slot slot);
	void reject(Slot slot);

	// These entry points take only the native loader's original inputs.
	bool gallery(char const *filename, AbstractFile *&file);
	bool starTint(unsigned char (&rgb)[3]);
	bool flourishTint(float (&rgb)[3]);
	float wristBlend();
	bool backpackSource(void const *bytes, unsigned length);
	void *backpackWave();

	// A social action resolves and constructs its animation synchronously.
	// Keep the owner only for that call. No object is retained by a clip.
	class WaveScope
	{
	public:
		explicit WaveScope(Object const *owner);
		~WaveScope();
		static bool matches(Object const *owner);
	private:
		WaveScope(WaveScope const &) = delete;
		WaveScope &operator=(WaveScope const &) = delete;
		Object const *previous;
	};
}

#endif
