#ifndef INCLUDED_WasmSoundTag_H
#define INCLUDED_WasmSoundTag_H

class SoundId;

// Game-thread only. The mixer sees an opaque ticket, never a widget or sound path.
namespace WasmSoundTag
{
	void backpackOpen(SoundId const & sound);
	void listenForCaption(bool visible);
	bool takeCaption();
}

#endif
