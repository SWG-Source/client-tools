// ======================================================================
// ClientTerrainStaticBatches.h
// Browser build only. Terrain tiles are packed once into static vertex pages and kept until their chunk goes away.
// Per frame only the visible index blocks are joined. No GL calls here, only engine buffer objects.
// ======================================================================
#ifndef INCLUDED_ClientTerrainStaticBatches_H
#define INCLUDED_ClientTerrainStaticBatches_H
#if defined(PLATFORM_WASM)

#include "clientTerrain/ClientProceduralTerrainAppearance_ShaderSet.h"
#include "clientGraphics/ShaderPrimitiveSorter.h"
#include <vector>

class Camera;
class Sphere;

class ClientTerrainStaticBatches
{
public:
	typedef ClientProceduralTerrainAppearance::ShaderSet::Primitive Primitive;
	typedef std::vector<Primitive const *> Tiles;
	class Blocks; // what one ShaderSet owns: one block for each shader it has been drawn with
	class Record; // what one chunk owns: what queue() did for its sets when they were last drawn, side by side in the memory

	static void install();
	static void remove();
	static bool enabled();

	// Queue every tile of a set for this cell. tiles: the set's drawable tiles. stitch: changes when their fans change.
	// Returns false when the set has to take the original route. show = false: only pack it.
	static bool queue(Blocks *&blocks, Shader const *shader, Tiles const &tiles, unsigned stitch, bool show = true);

	// The same as queue() for a chunk's sets, for each that is known, without fetching the set and its blocks. The record
	// knows a set once learn() has seen it drawn from its blocks, and until something it depends on changes.
	static Record *makeRecord(int sets);
	static void deleteRecord(Record *record); // any thread
	static void forget(Record *record);       // fans, material or blocks of the chunk change, or it is drawn another way
	static void learn(Record &record, int set, Blocks *blocks, Shader const *shader, Tiles const &tiles, unsigned stitch, Sphere const &sphere);
	// Goes on from this set, in order, and returns the first one that is not known: the caller draws that one. sets: all done.
	static int queueKnown(Record &record, int set, Shader const *cloud, Camera const &camera);

	// Any thread. A set that entered the world is packed when a frame has time left, before it is first seen.
	static void wait(ClientProceduralTerrainAppearance::ShaderSet const *set, Shader const *shader, bool add);
	// Any thread. The pages are touched later, on the render thread.
	static void release(Blocks *blocks);

	static void draw(ShaderPrimitiveSorter::LightBitSet const &lights);
	static void clear();
};

#endif
#endif
